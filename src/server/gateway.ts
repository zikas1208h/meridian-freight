import { type ChildProcess, fork } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SimpleWebSocketServer } from './wsServer.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT ?? 3000);
const HOST = process.env.HOST ?? '127.0.0.1';
const WAL_PATH =
  process.env.MERIDIAN_WAL_PATH ??
  path.resolve(__dirname, '../..', 'data', 'meridian.wal');
const ENGINE_ENTRY = path.resolve(__dirname, '../engine/engineProcess.ts');
const PUBLIC_DIR = path.resolve(__dirname, '../..', 'public');

type EngineStatus = 'STARTING' | 'ONLINE' | 'CRASHED' | 'RECOVERING';

interface CrashSnapshot {
  preCrashHash: string;
  preCrashSeq: number;
  preCrashOpenOrders: number;
  preCrashTrades: number;
  crashedAt: number;
}

let engineStatus: EngineStatus = 'STARTING';
let engineChild: ChildProcess | null = null;
let lastState: any = null;
let lastCrash: CrashSnapshot | null = null;
let lastRecoveryProof: any = null;
let intentionalStop = false;

interface PendingReq {
  resolve: (val: any) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

const pendingIpc = new Map<string, PendingReq>();
let nextReqSeq = 1;

function rejectAllPending(reason: string): void {
  for (const [id, p] of pendingIpc.entries()) {
    clearTimeout(p.timer);
    p.reject(new Error(reason));
    pendingIpc.delete(id);
  }
}

function sendToEngine(type: string, payload?: any, timeoutMs = 15000): Promise<any> {
  return new Promise((resolve, reject) => {
    if (!engineChild || !engineChild.connected || engineStatus !== 'ONLINE') {
      reject(new Error(`Engine is not online (status=${engineStatus})`));
      return;
    }
    const reqId = `req-${nextReqSeq++}`;
    const timer = setTimeout(() => {
      pendingIpc.delete(reqId);
      reject(new Error(`Engine IPC timeout for ${type}`));
    }, timeoutMs);

    pendingIpc.set(reqId, { resolve, reject, timer });
    engineChild.send({ reqId, type, payload });
  });
}

let wss: SimpleWebSocketServer;

function broadcastWs(eventType: string, payload: any): void {
  if (!wss) return;
  wss.broadcast(JSON.stringify({ type: eventType, payload }));
}

function spawnEngineProcess(): Promise<any> {
  return new Promise((resolve, reject) => {
    if (engineChild && engineChild.exitCode === null) {
      reject(new Error('Engine child process is already running'));
      return;
    }

    intentionalStop = false;
    engineStatus = lastCrash ? 'RECOVERING' : 'STARTING';

    const child = fork(ENGINE_ENTRY, [], {
      env: {
        ...process.env,
        MERIDIAN_WAL_PATH: WAL_PATH,
      },
      stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    });

    engineChild = child;
    let readyHandled = false;

    const startupTimer = setTimeout(() => {
      if (!readyHandled) {
        reject(new Error('Engine startup timeout'));
      }
    }, 15000);

    child.on('message', (msg: any) => {
      if (!msg || typeof msg !== 'object') return;

      if (msg.type === 'ENGINE_READY') {
        readyHandled = true;
        clearTimeout(startupTimer);
        engineStatus = 'ONLINE';
        lastState = msg.payload.state;

        if (lastCrash !== null) {
          const postCrashHash = msg.payload.stateHash;
          const postCrashSeq = msg.payload.seq;
          const hashMatch = postCrashHash === lastCrash.preCrashHash;
          lastRecoveryProof = {
            preCrashHash: lastCrash.preCrashHash,
            postCrashHash,
            hashMatch,
            preCrashSeq: lastCrash.preCrashSeq,
            postCrashSeq,
            preCrashOpenOrders: lastCrash.preCrashOpenOrders,
            postCrashOpenOrders: msg.payload.totalOpenOrders,
            preCrashTrades: lastCrash.preCrashTrades,
            postCrashTrades: msg.payload.totalTrades,
            replayInfo: msg.payload.replayInfo,
            recoveredAt: Date.now(),
          };
          lastCrash = null;
          broadcastWs('ENGINE_RECOVERED', {
            status: engineStatus,
            proof: lastRecoveryProof,
            state: lastState,
          });
        } else {
          broadcastWs('ENGINE_ONLINE', {
            status: engineStatus,
            state: lastState,
          });
        }

        resolve(msg.payload);
        return;
      }

      if (msg.type === 'SNAPSHOT') {
        lastState = msg.payload;
        broadcastWs('SNAPSHOT', {
          status: engineStatus,
          state: lastState,
          recoveryProof: lastRecoveryProof,
        });
        return;
      }

      if (msg.type === 'RESPONSE' && msg.reqId) {
        const p = pendingIpc.get(msg.reqId);
        if (p) {
          clearTimeout(p.timer);
          pendingIpc.delete(msg.reqId);
          if (msg.ok) {
            if (msg.payload?.state) {
              lastState = msg.payload.state;
            }
            p.resolve(msg.payload);
          } else {
            p.reject(new Error(msg.error ?? 'Engine error'));
          }
        }
      }
    });

    child.on('exit', (code, signal) => {
      if (engineChild === child) {
        engineChild = null;
      }
      rejectAllPending(`Engine exited (code=${code}, signal=${signal})`);
      if (!intentionalStop && engineStatus !== 'CRASHED') {
        engineStatus = 'CRASHED';
        broadcastWs('ENGINE_CRASHED', {
          status: engineStatus,
          code,
          signal,
          crashSnapshot: lastCrash,
        });
      }
    });
  });
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

function serveStatic(reqPath: string, res: http.ServerResponse): void {
  const cleanPath = reqPath === '/' ? '/index.html' : reqPath.split('?')[0];
  const resolved = path.resolve(PUBLIC_DIR, `.${cleanPath}`);
  if (!resolved.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  if (!fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
    res.writeHead(404);
    res.end('Not Found');
    return;
  }
  const ext = path.extname(resolved);
  res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] ?? 'application/octet-stream' });
  fs.createReadStream(resolved).pipe(res);
}

function readJsonBody(req: http.IncomingMessage): Promise<any> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > 1_000_000) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res: http.ServerResponse, status: number, data: unknown): void {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(data));
}

const server = http.createServer(async (req, res) => {
  const method = req.method ?? 'GET';
  const urlStr = req.url ?? '/';
  const pathname = urlStr.split('?')[0];

  try {
    if (pathname === '/api/health' && method === 'GET') {
      sendJson(res, 200, {
        ok: true,
        engineStatus,
        pid: engineChild?.pid ?? null,
        walPath: WAL_PATH,
        seq: lastState?.telemetry?.seq ?? 0,
        stateHash: lastState?.telemetry?.stateHash ?? null,
      });
      return;
    }

    if (pathname === '/api/state' && method === 'GET') {
      if (engineStatus === 'ONLINE') {
        const state = await sendToEngine('GET_FULL_STATE');
        sendJson(res, 200, {
          engineStatus,
          state,
          crashSnapshot: lastCrash,
          recoveryProof: lastRecoveryProof,
        });
      } else {
        sendJson(res, 200, {
          engineStatus,
          state: lastState,
          crashSnapshot: lastCrash,
          recoveryProof: lastRecoveryProof,
        });
      }
      return;
    }

    if (pathname === '/api/orders' && method === 'POST') {
      const body = await readJsonBody(req);
      const data = await sendToEngine('SUBMIT_ORDER', body);
      sendJson(res, 200, data);
      return;
    }

    if (pathname.startsWith('/api/orders/') && method === 'DELETE') {
      const orderId = Number(pathname.slice('/api/orders/'.length));
      const urlObj = new URL(urlStr, `http://${HOST}:${PORT}`);
      const symbolId = Number(urlObj.searchParams.get('symbolId') ?? 0);
      const data = await sendToEngine('CANCEL_ORDER', { orderId, symbolId, clientId: 9001 });
      sendJson(res, 200, data);
      return;
    }

    if (pathname.startsWith('/api/orders/') && method === 'PATCH') {
      const orderId = Number(pathname.slice('/api/orders/'.length));
      const body = await readJsonBody(req);
      const data = await sendToEngine('MODIFY_ORDER', {
        orderId,
        symbolId: Number(body.symbolId ?? 0),
        price: Number(body.price),
        qty: Number(body.qty),
        clientId: 9001,
      });
      sendJson(res, 200, data);
      return;
    }

    if (pathname === '/api/simulator' && method === 'POST') {
      const body = await readJsonBody(req);
      const data = await sendToEngine('TOGGLE_SIMULATOR', { enabled: Boolean(body.enabled) });
      sendJson(res, 200, data);
      return;
    }

    if (pathname === '/api/burst' && method === 'POST') {
      const body = await readJsonBody(req);
      const data = await sendToEngine('RUN_BURST', body, 30000);
      broadcastWs('BURST_COMPLETE', data);
      sendJson(res, 200, data);
      return;
    }

    if (pathname === '/api/bench/naive-race' && method === 'POST') {
      const body = await readJsonBody(req);
      const data = await sendToEngine('RUN_NAIVE_RACE', body, 30000);
      sendJson(res, 200, data);
      return;
    }

    if (pathname === '/api/chaos/kill' && method === 'POST') {
      if (!engineChild || engineStatus !== 'ONLINE') {
        sendJson(res, 409, { error: 'Engine is not currently online' });
        return;
      }

      // Freeze simulator and fetch exact deterministic snapshot & SHA-256 hash right before SIGKILL
      const freshState = await sendToEngine('PREPARE_CRASH');
      lastState = freshState;
      lastCrash = {
        preCrashHash: freshState.telemetry.stateHash,
        preCrashSeq: freshState.telemetry.seq,
        preCrashOpenOrders: freshState.telemetry.totalOpenOrders,
        preCrashTrades: freshState.telemetry.totalTrades,
        crashedAt: Date.now(),
      };

      const childToKill = engineChild;
      const exitPromise = new Promise<void>((resolve) => {
        childToKill.once('exit', () => resolve());
      });

      engineStatus = 'CRASHED';
      childToKill.kill('SIGKILL');
      await exitPromise;

      broadcastWs('ENGINE_CRASHED', {
        status: engineStatus,
        crashSnapshot: lastCrash,
      });

      sendJson(res, 200, {
        ok: true,
        engineStatus,
        crashSnapshot: lastCrash,
      });
      return;
    }

    if (pathname === '/api/chaos/recover' && method === 'POST') {
      if (engineChild && engineStatus === 'ONLINE') {
        sendJson(res, 409, { error: 'Engine is already online' });
        return;
      }
      broadcastWs('ENGINE_RECOVERING', { status: 'RECOVERING' });
      const readyPayload = await spawnEngineProcess();
      sendJson(res, 200, {
        ok: true,
        engineStatus,
        proof: lastRecoveryProof,
        replayInfo: readyPayload.replayInfo,
        stateHash: readyPayload.stateHash,
      });
      return;
    }

    if (pathname === '/api/wal/snapshot' && method === 'POST') {
      const data = await sendToEngine('TAKE_SNAPSHOT');
      broadcastWs('SNAPSHOT', {
        status: engineStatus,
        state: data.state,
        recoveryProof: lastRecoveryProof,
      });
      sendJson(res, 200, {
        ok: true,
        snapshotSeq: data.snapshotSeq,
        snapshotBytes: data.snapshotBytes,
        compactionCount: data.compactionCount,
        state: data.state,
      });
      return;
    }

    if (pathname === '/api/wal/reset' && method === 'POST') {
      intentionalStop = true;
      if (engineChild && engineChild.exitCode === null) {
        const childToStop = engineChild;
        const exitPromise = new Promise<void>((resolve) => {
          childToStop.once('exit', () => resolve());
        });
        try {
          await sendToEngine('SHUTDOWN_CLEAN');
        } catch {
          childToStop.kill('SIGKILL');
        }
        await exitPromise;
      }
      if (fs.existsSync(WAL_PATH)) {
        fs.unlinkSync(WAL_PATH);
      }
      if (fs.existsSync(`${WAL_PATH}.snap`)) {
        fs.unlinkSync(`${WAL_PATH}.snap`);
      }
      lastCrash = null;
      lastRecoveryProof = null;
      const readyPayload = await spawnEngineProcess();
      sendJson(res, 200, {
        ok: true,
        engineStatus,
        stateHash: readyPayload.stateHash,
        state: readyPayload.state,
      });
      return;
    }

    if (method === 'GET' && (pathname === '/v2' || pathname === '/v2/')) {
      res.writeHead(302, { Location: '/' });
      res.end();
      return;
    }

    if (method === 'GET' && !pathname.startsWith('/api/')) {
      serveStatic(pathname, res);
      return;
    }

    sendJson(res, 404, { error: 'Not found' });
  } catch (err) {
    sendJson(res, 500, {
      error: err instanceof Error ? err.message : String(err),
    });
  }
});

wss = new SimpleWebSocketServer(server, '/ws');
wss.onConnection((ws) => {
  ws.send(
    JSON.stringify({
      type: 'INIT',
      payload: {
        status: engineStatus,
        state: lastState,
        crashSnapshot: lastCrash,
        recoveryProof: lastRecoveryProof,
      },
    }),
  );
});

async function boot() {
  await spawnEngineProcess();
  server.listen(PORT, HOST, () => {
    const addr = server.address();
    const actualPort = typeof addr === 'object' && addr ? addr.port : PORT;
    console.log(
      `[MERIDIAN GATEWAY] Listening on http://${HOST}:${actualPort} (WAL: ${WAL_PATH})`,
    );
  });
}

function shutdown() {
  intentionalStop = true;
  if (wss) {
    wss.close();
  }
  if (engineChild && engineChild.exitCode === null) {
    engineChild.kill('SIGTERM');
  }
  server.close(() => process.exit(0));
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

boot().catch((err) => {
  console.error('[MERIDIAN GATEWAY] Boot failed:', err);
  process.exit(1);
});
