import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { MatchingEngine } from '../src/engine/matchingEngine.ts';
import {
  CommandType,
  MARKETS,
  OrderType,
  Side,
  type EngineCommand,
} from '../src/engine/types.ts';

function createRng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

test('Binary WAL deterministic crash replay reconstructs exact SHA-256 state hash and survives torn-write tail corruption', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'meridian-wal-test-'));
  const walPath = path.join(tmpDir, 'test.wal');

  try {
    const engine1 = new MatchingEngine({ walPath, trackLatency: false });
    const rand = createRng(987654321);
    const activeIds: number[] = [];
    const commands: EngineCommand[] = [];

    for (let i = 0; i < 10_000; i++) {
      const symbolId = Math.floor(rand() * MARKETS.length);
      const spec = MARKETS[symbolId];
      const roll = rand();

      if (roll < 0.15 && activeIds.length > 0) {
        const oid = activeIds[Math.floor(rand() * activeIds.length)];
        commands.push({
          seq: 0,
          cmdType: CommandType.CANCEL_ORDER,
          timestamp: 1_700_000_000_000 + i,
          orderId: oid,
          clientId: 1001,
          symbolId,
          side: Side.Buy,
          orderType: OrderType.LIMIT,
          price: 0,
          qty: 0,
        });
      } else if (roll < 0.25 && activeIds.length > 0) {
        const oid = activeIds[Math.floor(rand() * activeIds.length)];
        commands.push({
          seq: 0,
          cmdType: CommandType.MODIFY_ORDER,
          timestamp: 1_700_000_000_000 + i,
          orderId: oid,
          clientId: 1001,
          symbolId,
          side: Side.Buy,
          orderType: OrderType.LIMIT,
          price: spec.basePriceTicks + (Math.floor(rand() * 20) - 10) * spec.tickSize,
          qty: 1 + Math.floor(rand() * 12),
        });
      } else {
        const oid = engine1.allocateOrderId();
        activeIds.push(oid);
        const side = rand() < 0.5 ? Side.Buy : Side.Sell;
        const typeRoll = rand();
        const orderType =
          typeRoll < 0.72
            ? OrderType.LIMIT
            : typeRoll < 0.85
              ? OrderType.IOC
              : typeRoll < 0.93
                ? OrderType.POST_ONLY
                : OrderType.FOK;
        const price = spec.basePriceTicks + (Math.floor(rand() * 24) - 12) * spec.tickSize;
        commands.push({
          seq: 0,
          cmdType: CommandType.NEW_ORDER,
          timestamp: 1_700_000_000_000 + i,
          orderId: oid,
          clientId: 1001 + (i % 15),
          symbolId,
          side,
          orderType,
          price,
          qty: 1 + Math.floor(rand() * 15),
        });
      }
    }

    engine1.processBatch(commands, { forceFsync: true });
    const preCrashHash = engine1.computeStateHash();
    const preCrashSeq = engine1.currentSeq;
    const preCrashTrades = engine1.getTelemetry().totalTrades;
    engine1.close();

    // Simulate power-loss torn write: append 17 garbage bytes at end of WAL
    fs.appendFileSync(walPath, Buffer.from([0xde, 0xad, 0xbe, 0xef, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]));

    // Replay into a brand-new MatchingEngine instance
    const engine2 = new MatchingEngine({ trackLatency: false });
    const replayRes = engine2.replayFromWal(walPath);

    assert.equal(replayRes.replayedCount, 10_000);
    assert.equal(replayRes.corruptedTailBytes, 17);
    assert.equal(replayRes.crcVerified, true);
    assert.equal(engine2.currentSeq, preCrashSeq);
    assert.equal(engine2.getTelemetry().totalTrades, preCrashTrades);
    assert.equal(engine2.computeStateHash(), preCrashHash);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Binary Snapshot + WAL Compaction + Delta WAL + torn-write tail reconstructs exact SHA-256 state hash', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'meridian-snap-test-'));
  const walPath = path.join(tmpDir, 'snap.wal');
  const snapPath = `${walPath}.snap`;

  try {
    const engine1 = new MatchingEngine({
      walPath,
      snapshotPath: snapPath,
      snapshotInterval: 0, // explicit compaction in test
      trackLatency: false,
    });
    const rand = createRng(11223344);
    const activeIds: number[] = [];

    const makeBatch = (count: number, startIdx: number): EngineCommand[] => {
      const batch: EngineCommand[] = [];
      for (let i = 0; i < count; i++) {
        const symbolId = Math.floor(rand() * MARKETS.length);
        const spec = MARKETS[symbolId];
        const roll = rand();
        if (roll < 0.15 && activeIds.length > 0) {
          const oid = activeIds[Math.floor(rand() * activeIds.length)];
          batch.push({
            seq: 0,
            cmdType: CommandType.CANCEL_ORDER,
            timestamp: 1_700_000_000_000 + startIdx + i,
            orderId: oid,
            clientId: 1001,
            symbolId,
            side: Side.Buy,
            orderType: OrderType.LIMIT,
            price: 0,
            qty: 0,
          });
        } else {
          const oid = engine1.allocateOrderId();
          activeIds.push(oid);
          batch.push({
            seq: 0,
            cmdType: CommandType.NEW_ORDER,
            timestamp: 1_700_000_000_000 + startIdx + i,
            orderId: oid,
            clientId: 1001 + (i % 15),
            symbolId,
            side: rand() < 0.5 ? Side.Buy : Side.Sell,
            orderType: rand() < 0.78 ? OrderType.LIMIT : OrderType.IOC,
            price: spec.basePriceTicks + (Math.floor(rand() * 20) - 10) * spec.tickSize,
            qty: 1 + Math.floor(rand() * 12),
          });
        }
      }
      return batch;
    };

    // Phase 1: 6,000 commands -> snapshot & compact WAL
    engine1.processBatch(makeBatch(6_000, 0), { forceFsync: true });
    const snapRes = engine1.saveSnapshotAndCompactWal();
    assert.equal(snapRes.snapshotSeq, 6_000);
    assert.ok(snapRes.snapshotBytes > 0);
    assert.equal(fs.statSync(walPath).size, 0);

    // Phase 2: 4,000 delta commands appended to compacted WAL
    engine1.processBatch(makeBatch(4_000, 6_000), { forceFsync: true });
    const preCrashHash = engine1.computeStateHash();
    const preCrashSeq = engine1.currentSeq;
    const preCrashTrades = engine1.getTelemetry().totalTrades;
    engine1.close();

    // Append torn-write garbage tail to delta WAL
    fs.appendFileSync(walPath, Buffer.from([0xff, 0x00, 0xaa, 0xbb, 0x11, 0x22]));

    // Phase 3: Cold recovery from Snapshot + Delta WAL
    const engine2 = new MatchingEngine({ trackLatency: false });
    const rec = engine2.recoverFromDisk(walPath, snapPath);

    assert.equal(rec.usedSnapshot, true);
    assert.equal(rec.snapshotSeq, 6_000);
    assert.equal(rec.replayedCount, 4_000);
    assert.equal(rec.corruptedTailBytes, 6);
    assert.equal(engine2.currentSeq, preCrashSeq);
    assert.equal(engine2.getTelemetry().totalTrades, preCrashTrades);
    assert.equal(engine2.computeStateHash(), preCrashHash);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
