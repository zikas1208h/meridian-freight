import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MatchingEngine } from '../engine/matchingEngine.ts';
import { NaiveOrderBook } from '../engine/naiveOrderBook.ts';
import {
  CommandType,
  MARKETS,
  OrderType,
  Side,
  type EngineCommand,
} from '../engine/types.ts';

function createRng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

function generateOrders(count: number, seed = 1337): EngineCommand[] {
  const rand = createRng(seed);
  const spec = MARKETS[0];
  const cmds: EngineCommand[] = new Array(count);
  const activeIds: number[] = [];
  let nextId = 1;

  for (let i = 0; i < count; i++) {
    const roll = rand();
    if (roll < 0.15 && activeIds.length > 50) {
      const idx = Math.floor(rand() * activeIds.length);
      const oid = activeIds[idx];
      activeIds[idx] = activeIds[activeIds.length - 1];
      activeIds.pop();
      cmds[i] = {
        seq: 0,
        cmdType: CommandType.CANCEL_ORDER,
        timestamp: 1_700_000_000_000 + i,
        orderId: oid,
        clientId: 1001,
        symbolId: 0,
        side: Side.Buy,
        orderType: OrderType.LIMIT,
        price: 0,
        qty: 0,
      };
    } else {
      const oid = nextId++;
      const side = rand() < 0.5 ? Side.Buy : Side.Sell;
      const orderType = rand() < 0.8 ? OrderType.LIMIT : OrderType.IOC;
      const offsetTicks = Math.floor(rand() * 40) - 20;
      const price = spec.basePriceTicks + offsetTicks * spec.tickSize;
      if (orderType === OrderType.LIMIT) {
        activeIds.push(oid);
        if (activeIds.length > 4000) {
          activeIds.shift();
        }
      }
      cmds[i] = {
        seq: 0,
        cmdType: CommandType.NEW_ORDER,
        timestamp: 1_700_000_000_000 + i,
        orderId: oid,
        clientId: 1001 + (i % 20),
        symbolId: 0,
        side,
        orderType,
        price,
        qty: 1 + Math.floor(rand() * 10),
      };
    }
  }
  return cmds;
}

function nsToUs(ns: number): string {
  return (ns / 1000).toFixed(2);
}

async function runBenchmarks() {
  console.log('===================================================================');
  console.log('MERIDIAN EXCHANGE — SINGLE-CORE MATCHING ENGINE BENCHMARK SUITE');
  console.log(`Runtime: Node.js ${process.version} | Platform: ${process.platform} ${process.arch}`);
  console.log('===================================================================\n');

  // Warmup JIT
  {
    const warmupEngine = new MatchingEngine({ trackLatency: true });
    const warmupCmds = generateOrders(20_000, 99);
    warmupEngine.processBatch(warmupCmds, { skipWal: true });
  }

  // Benchmark 1: Pure Single-Core In-Memory Matching Engine (200,000 orders)
  const b1Count = 200_000;
  const b1Cmds = generateOrders(b1Count, 2026);
  const b1Engine = new MatchingEngine({ trackLatency: true, ringBufferCapacity: 65536 });

  const b1Start = performance.now();
  const b1Res = b1Engine.processBatch(b1Cmds, { skipWal: true });
  const b1Ms = performance.now() - b1Start;
  const b1Throughput = Math.round((b1Count / b1Ms) * 1000);
  const b1Lat = b1Engine.latency.getStats();

  console.log('1) Pure Single-Core Matching + Disruptor Ring Buffer (200,000 mixed orders)');
  console.log(`   Elapsed:     ${b1Ms.toFixed(2)} ms`);
  console.log(`   Throughput:  ${b1Throughput.toLocaleString()} orders/sec`);
  console.log(`   Trades:      ${b1Res.trades.toLocaleString()}`);
  console.log(
    `   Latency µs:  p50=${nsToUs(b1Lat.p50Ns)} | p95=${nsToUs(b1Lat.p95Ns)} | p99=${nsToUs(b1Lat.p99Ns)} | p99.9=${nsToUs(b1Lat.p999Ns)}\n`,
  );

  // Benchmark 2: End-to-End Matching + Binary WAL (CRC32) + Cold Replay & SHA-256 Verification (100,000 orders)
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'meridian-bench-'));
  const walPath = path.join(tmpDir, 'bench.wal');
  const b2Count = 100_000;
  const b2Cmds = generateOrders(b2Count, 7777);

  let b2WriteMs = 0;
  let b2Throughput = 0;
  let b2PreHash = '';
  let b2PostHash = '';
  let b2ReplayMs = 0;
  let b2ReplayThroughput = 0;
  let walSizeBytes = 0;

  let snapCompactMs = 0;
  let snapRecoveryMs = 0;
  let snapBytes = 0;
  let snapHashMatch = false;

  try {
    const b2Engine = new MatchingEngine({ walPath, snapshotInterval: 0, trackLatency: false });
    const b2Start = performance.now();
    b2Engine.processBatch(b2Cmds, { forceFsync: true });
    b2WriteMs = performance.now() - b2Start;
    b2Throughput = Math.round((b2Count / b2WriteMs) * 1000);
    b2PreHash = b2Engine.computeStateHash();

    walSizeBytes = fs.statSync(walPath).size;

    const replayEngine = new MatchingEngine({ trackLatency: false });
    const replayRes = replayEngine.replayFromWal(walPath);
    b2PostHash = replayEngine.computeStateHash();
    b2ReplayMs = replayRes.durationMs;
    b2ReplayThroughput = replayRes.throughputPerSec;

    // Also measure Atomic Binary Snapshot + WAL Compaction + Cold Disk Recovery
    const snapT0 = performance.now();
    const snapInfo = b2Engine.saveSnapshotAndCompactWal();
    snapCompactMs = Number((performance.now() - snapT0).toFixed(2));
    snapBytes = snapInfo.snapshotBytes;
    b2Engine.close();

    const snapRecoverEngine = new MatchingEngine({ trackLatency: false });
    const recRes = snapRecoverEngine.recoverFromDisk(walPath, `${walPath}.snap`);
    snapRecoveryMs = recRes.durationMs;
    snapHashMatch = snapRecoverEngine.computeStateHash() === b2PreHash;

    console.log('2) End-to-End Matching + Binary CRC32 WAL + Deterministic Replay (100,000 orders)');
    console.log(`   Write+Match: ${b2WriteMs.toFixed(2)} ms (${b2Throughput.toLocaleString()} orders/sec)`);
    console.log(`   WAL Size:    ${(walSizeBytes / (1024 * 1024)).toFixed(2)} MB (48 bytes/record)`);
    console.log(`   Cold Replay: ${b2ReplayMs.toFixed(2)} ms (${b2ReplayThroughput.toLocaleString()} events/sec)`);
    console.log(`   SHA-256 Match: ${b2PreHash === b2PostHash} (${b2PostHash.slice(0, 16)}...)`);
    console.log(
      `   Snapshot+Compact: ${snapCompactMs} ms (${(snapBytes / 1024).toFixed(1)} KB) | Snapshot Recovery: ${snapRecoveryMs} ms (SHA-256 Match: ${snapHashMatch})\n`,
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // Benchmark 3: Head-to-Head Naive Sorted Array vs. Custom RB-Tree + Intrusive DLL + HashMap
  const depths = [250, 1000, 5000, 10000];
  const opsCount = 4000;
  const raceResults: {
    depth: number;
    ops: number;
    customMs: number;
    customOpsSec: number;
    naiveMs: number;
    naiveOpsSec: number;
    speedup: number;
  }[] = [];

  console.log('3) Head-to-Head: Naive Sorted Array vs. Custom RB-Tree + Intrusive DLL (4,000 ops per depth)');
  console.log('   Depth  | Custom (ms) | Custom ops/s | Naive (ms)  | Naive ops/s | Speedup');
  console.log('   -------|-------------|--------------|-------------|-------------|--------');

  for (const depth of depths) {
    const customEngine = new MatchingEngine({ trackLatency: false });
    const naiveBook = new NaiveOrderBook();
    const book = customEngine.books[0];

    // Seed both books identically with `depth` resting levels/orders
    for (let i = 1; i <= depth; i++) {
      const side = (i & 1) === 0 ? Side.Buy : Side.Sell;
      const price = side === Side.Buy ? 500000 - i * 10 : 600000 + i * 10;
      book.addOrder(i, 1, side, OrderType.LIMIT, price, 10, 0, i, customEngine);
      naiveBook.addOrder(i, side, OrderType.LIMIT, price, 10);
    }

    const workload: { id: number; side: Side; type: OrderType; price: number; qty: number }[] = [];
    for (let i = 0; i < opsCount; i++) {
      const side = (i & 1) === 0 ? Side.Buy : Side.Sell;
      const price = side === Side.Buy ? 495000 - (i % 500) * 10 : 605000 + (i % 500) * 10;
      workload.push({
        id: depth + i + 1,
        side,
        type: OrderType.LIMIT,
        price,
        qty: 5,
      });
    }

    const cT0 = performance.now();
    for (let i = 0; i < workload.length; i++) {
      const w = workload[i];
      book.addOrder(w.id, 1, w.side, w.type, w.price, w.qty, 0, depth + i + 1, customEngine);
      if (i % 4 === 0) {
        book.cancelOrder(workload[i].id, depth + i + 1);
      }
    }
    const customMs = Math.max(0.01, performance.now() - cT0);

    const nT0 = performance.now();
    for (let i = 0; i < workload.length; i++) {
      const w = workload[i];
      naiveBook.addOrder(w.id, w.side, w.type, w.price, w.qty);
      if (i % 4 === 0) {
        naiveBook.cancelOrder(workload[i].id);
      }
    }
    const naiveMs = Math.max(0.01, performance.now() - nT0);

    const totalOps = opsCount + Math.floor(opsCount / 4);
    const customOpsSec = Math.round((totalOps / customMs) * 1000);
    const naiveOpsSec = Math.round((totalOps / naiveMs) * 1000);
    const speedup = Number((naiveMs / customMs).toFixed(1));

    raceResults.push({
      depth,
      ops: totalOps,
      customMs: Number(customMs.toFixed(2)),
      customOpsSec,
      naiveMs: Number(naiveMs.toFixed(2)),
      naiveOpsSec,
      speedup,
    });

    console.log(
      `   ${String(depth).padEnd(6)} | ${customMs.toFixed(2).padStart(11)} | ${customOpsSec
        .toLocaleString()
        .padStart(12)} | ${naiveMs.toFixed(2).padStart(11)} | ${naiveOpsSec
        .toLocaleString()
        .padStart(11)} | ${String(speedup + 'x').padStart(7)}`,
    );
  }

  const report = {
    generatedAt: new Date().toISOString(),
    nodeVersion: process.version,
    platform: `${process.platform} ${process.arch}`,
    pureMatching: {
      orders: b1Count,
      trades: b1Res.trades,
      elapsedMs: Number(b1Ms.toFixed(2)),
      throughputOpsPerSec: b1Throughput,
      p50Us: Number((b1Lat.p50Ns / 1000).toFixed(2)),
      p95Us: Number((b1Lat.p95Ns / 1000).toFixed(2)),
      p99Us: Number((b1Lat.p99Ns / 1000).toFixed(2)),
      p999Us: Number((b1Lat.p999Ns / 1000).toFixed(2)),
    },
    walAndReplay: {
      orders: b2Count,
      writeAndMatchMs: Number(b2WriteMs.toFixed(2)),
      writeThroughputOpsPerSec: b2Throughput,
      walSizeBytes,
      replayMs: Number(b2ReplayMs.toFixed(2)),
      replayThroughputEventsPerSec: b2ReplayThroughput,
      hashMatch: b2PreHash === b2PostHash,
      sha256: b2PostHash,
    },
    naiveVsCustomRace: raceResults,
  };

  const outDir = path.resolve(process.cwd(), 'benchmarks');
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'latest.json'), JSON.stringify(report, null, 2));
  console.log('\nSaved benchmark report to benchmarks/latest.json');
}

runBenchmarks().catch((err) => {
  console.error(err);
  process.exit(1);
});
