import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PORT = 39512;
const HOST = '127.0.0.1';
const BASE_URL = `http://${HOST}:${PORT}`;

const TOTAL_REQUESTS = 2_000;
const HTTP_CONCURRENCY = 25;
const WS_CLIENTS = 20;

function percentile(sorted: readonly number[], q: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * q) - 1));
  return Number(sorted[idx].toFixed(2));
}

async function waitForReady(logsRef: { text: string }) {
  for (let i = 0; i < 50; i++) {
    try {
      const r = await fetch(`${BASE_URL}/api/health`);
      if (r.ok) {
        const j = (await r.json()) as { engineStatus: string };
        if (j.engineStatus === 'ONLINE') return;
      }
    } catch {
      // waiting for server boot
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Gateway failed to become healthy:\n${logsRef.text}`);
}

async function runE2EBenchmark() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'meridian-e2e-bench-'));
  const walPath = path.join(tmpDir, 'bench.wal');
  const logsRef = { text: '' };

  const gw = spawn('node', ['src/server/gateway.ts'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(PORT),
      HOST,
      MERIDIAN_WAL_PATH: walPath,
      MERIDIAN_SIM_AUTO: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  gw.stdout.on('data', (d) => { logsRef.text += d.toString(); });
  gw.stderr.on('data', (d) => { logsRef.text += d.toString(); });

  const sockets: WebSocket[] = [];
  let wsFramesReceived = 0;

  try {
    await waitForReady(logsRef);

    // 1) Connect 20 concurrent RFC 6455 WebSocket clients
    await Promise.all(
      Array.from({ length: WS_CLIENTS }, () =>
        new Promise<void>((resolve, reject) => {
          const ws = new WebSocket(`ws://${HOST}:${PORT}/ws`);
          sockets.push(ws);
          const t = setTimeout(() => reject(new Error('WS connect timeout')), 5000);
          ws.onopen = () => {
            clearTimeout(t);
            resolve();
          };
          ws.onmessage = () => {
            wsFramesReceived++;
          };
          ws.onerror = (err) => {
            clearTimeout(t);
            reject(err);
          };
        }),
      ),
    );

    // Warmup 100 requests
    for (let i = 0; i < 100; i++) {
      await fetch(`${BASE_URL}/api/orders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientId: 9001,
          symbolId: i % 3,
          side: i & 1,
          orderType: 0,
          price: i % 3 === 0 ? 42000 : i % 3 === 1 ? 148000 : 126000,
          qty: 2,
        }),
      });
    }

    // 2) Concurrent HTTP POST /api/orders load test (TCP -> HTTP -> IPC -> WAL -> Match -> IPC -> HTTP)
    const latenciesMs: number[] = [];
    let nextIdx = 0;
    let errors = 0;

    const tStart = performance.now();
    await Promise.all(
      Array.from({ length: HTTP_CONCURRENCY }, async () => {
        while (true) {
          const i = nextIdx++;
          if (i >= TOTAL_REQUESTS) break;
          const sym = i % 3;
          const base = sym === 0 ? 42000 : sym === 1 ? 148000 : 126000;
          const tick = sym === 0 ? 100 : 200;
          const price = base + ((i % 15) - 7) * tick;
          const reqStart = performance.now();
          const res = await fetch(`${BASE_URL}/api/orders`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              clientId: 9001,
              symbolId: sym,
              side: i & 1,
              orderType: i % 5 === 0 ? 2 : 0,
              price,
              qty: 1 + (i % 5),
            }),
          });
          if (!res.ok) errors++;
          await res.arrayBuffer();
          latenciesMs.push(performance.now() - reqStart);
        }
      }),
    );
    const totalMs = performance.now() - tStart;
    latenciesMs.sort((a, b) => a - b);

    const throughputReqSec = Math.round((TOTAL_REQUESTS / totalMs) * 1000);
    const p50Ms = percentile(latenciesMs, 0.5);
    const p95Ms = percentile(latenciesMs, 0.95);
    const p99Ms = percentile(latenciesMs, 0.99);
    const maxMs = percentile(latenciesMs, 1.0);

    // 3) Snapshot + Delta Orders + SIGKILL + Cold Recovery Verification
    const snapRes = await fetch(`${BASE_URL}/api/wal/snapshot`, { method: 'POST' });
    const snapJson = (await snapRes.json()) as { ok: boolean; snapshotSeq: number; snapshotBytes: number };
    assert.equal(snapJson.ok, true);

    // Submit 50 delta orders after snapshot compaction
    for (let i = 0; i < 50; i++) {
      await fetch(`${BASE_URL}/api/orders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientId: 9001,
          symbolId: 0,
          side: i & 1,
          orderType: 0,
          price: 42000 + ((i % 5) - 2) * 100,
          qty: 2,
        }),
      });
    }

    const killRes = await fetch(`${BASE_URL}/api/chaos/kill`, { method: 'POST' });
    const killJson = (await killRes.json()) as { ok: boolean };
    assert.equal(killJson.ok, true);

    const recT0 = performance.now();
    const recRes = await fetch(`${BASE_URL}/api/chaos/recover`, { method: 'POST' });
    const recJson = (await recRes.json()) as {
      ok: boolean;
      proof: { hashMatch: boolean };
      replayInfo: { usedSnapshot?: boolean; replayedCount: number; durationMs: number };
    };
    const roundTripRecoveryMs = Number((performance.now() - recT0).toFixed(2));
    assert.equal(recJson.ok, true);
    assert.equal(recJson.proof.hashMatch, true);
    assert.equal(recJson.replayInfo.usedSnapshot, true);

    console.log('===================================================================');
    console.log('MERIDIAN FREIGHT — END-TO-END NETWORK BENCHMARK (HTTP + WS + IPC + WAL)');
    console.log('===================================================================');
    console.log(`Requests:         ${TOTAL_REQUESTS.toLocaleString()} (${HTTP_CONCURRENCY} concurrent HTTP workers)`);
    console.log(`WS Fan-out:       ${WS_CLIENTS} live WebSocket clients (${wsFramesReceived.toLocaleString()} frames received)`);
    console.log(`Elapsed:          ${totalMs.toFixed(2)} ms | Errors: ${errors}`);
    console.log(`E2E Throughput:   ${throughputReqSec.toLocaleString()} req/sec`);
    console.log(`E2E Latency (ms): p50=${p50Ms} | p95=${p95Ms} | p99=${p99Ms} | max=${maxMs}`);
    console.log(`Snapshot + Delta: snapSeq=${snapJson.snapshotSeq} (${snapJson.snapshotBytes}B), delta=${recJson.replayInfo.replayedCount}, recovery=${roundTripRecoveryMs}ms, SHA-256 Match=${recJson.proof.hashMatch}`);

    const report = {
      generatedAt: new Date().toISOString(),
      nodeVersion: process.version,
      platform: `${process.platform} ${process.arch}`,
      requests: TOTAL_REQUESTS,
      concurrency: HTTP_CONCURRENCY,
      wsClients: WS_CLIENTS,
      wsFramesReceived,
      errors,
      elapsedMs: Number(totalMs.toFixed(2)),
      throughputReqPerSec: throughputReqSec,
      latencyMs: { p50: p50Ms, p95: p95Ms, p99: p99Ms, max: maxMs },
      snapshotRecovery: {
        snapshotSeq: snapJson.snapshotSeq,
        snapshotBytes: snapJson.snapshotBytes,
        deltaReplayed: recJson.replayInfo.replayedCount,
        recoveryRoundTripMs: roundTripRecoveryMs,
        hashMatch: recJson.proof.hashMatch,
      },
    };

    const outDir = path.resolve(process.cwd(), 'benchmarks');
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, 'e2e-latest.json'), JSON.stringify(report, null, 2));
    console.log('\nSaved E2E report to benchmarks/e2e-latest.json');
  } finally {
    for (const s of sockets) {
      try {
        s.close();
      } catch {
        // ignore
      }
    }
    gw.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 250));
    if (gw.exitCode === null) gw.kill('SIGKILL');
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runE2EBenchmark().catch((err) => {
  console.error(err);
  process.exit(1);
});
