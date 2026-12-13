import fs from 'node:fs';
import path from 'node:path';
import { MatchingEngine } from './matchingEngine.ts';
import { NaiveOrderBook } from './naiveOrderBook.ts';
import { MarketSimulator } from './simulator.ts';
import {
  CommandType,
  MARKETS,
  OrderType,
  Side,
  type EngineCommand,
} from './types.ts';
import type { WalReplayResult } from './wal.ts';

const walPath =
  process.env.MERIDIAN_WAL_PATH ??
  path.resolve(process.cwd(), 'data', 'meridian.wal');
const snapPath = `${walPath}.snap`;

const autoStartSim = process.env.MERIDIAN_SIM_AUTO !== '0';

const engine = new MatchingEngine({
  walPath,
  walSyncOnWrite: false,
  snapshotPath: snapPath,
  snapshotInterval: 25_000,
  ringBufferCapacity: 65536,
  recentTradesLimit: 80,
  trackLatency: true,
});

const simulator = new MarketSimulator(engine);

let replayInfo: WalReplayResult = {
  replayedCount: 0,
  totalBytes: 0,
  corruptedTailBytes: 0,
  durationMs: 0,
  throughputPerSec: 0,
  crcVerified: true,
};

let wasRecoveredFromWal = false;

const hasWal = fs.existsSync(walPath) && fs.statSync(walPath).size > 0;
const hasSnap = fs.existsSync(snapPath) && fs.statSync(snapPath).size > 0;

if (hasWal || hasSnap) {
  replayInfo = engine.recoverFromDisk(walPath, snapPath);
  wasRecoveredFromWal = true;
} else {
  simulator.seedInitialBooks(14);
}

if (autoStartSim) {
  simulator.start(95);
}

function sendIpc(msg: unknown): void {
  if (typeof process.send === 'function') {
    process.send(msg);
  }
}

function buildStatePayload(selectedSymbolId?: number) {
  return {
    markets: MARKETS,
    snapshots: engine.getAllSnapshots(12),
    recentTradesBySymbol: MARKETS.map((m) => engine.getRecentTrades(m.id, 35)),
    recentTradesAll: engine.getRecentTrades(undefined, 40),
    userOrders: engine.getOpenOrders(9001, selectedSymbolId),
    telemetry: engine.getTelemetry(),
    simulatorEnabled: simulator.isEnabled,
    replayInfo,
  };
}

// Push real-time snapshots to gateway at ~25Hz
const broadcastInterval = setInterval(() => {
  sendIpc({
    type: 'SNAPSHOT',
    payload: buildStatePayload(),
  });
}, 40);

interface IpcRequest {
  reqId?: string;
  type: string;
  payload?: any;
}

process.on('message', (msg: IpcRequest) => {
  if (!msg || typeof msg !== 'object') return;
  const reqId = msg.reqId;

  try {
    switch (msg.type) {
      case 'GET_FULL_STATE': {
        sendIpc({
          type: 'RESPONSE',
          reqId,
          ok: true,
          payload: buildStatePayload(msg.payload?.symbolId),
        });
        break;
      }

      case 'PREPARE_CRASH': {
        simulator.stop();
        clearInterval(broadcastInterval);
        sendIpc({
          type: 'RESPONSE',
          reqId,
          ok: true,
          payload: buildStatePayload(msg.payload?.symbolId),
        });
        break;
      }

      case 'SUBMIT_ORDER': {
        const p = msg.payload;
        const result = engine.submitNewOrder({
          clientId: p.clientId ?? 9001,
          symbolId: Number(p.symbolId ?? 0),
          side: Number(p.side) as Side,
          orderType: Number(p.orderType) as OrderType,
          price: Number(p.price),
          qty: Number(p.qty),
        });
        sendIpc({
          type: 'RESPONSE',
          reqId,
          ok: true,
          payload: { result, state: buildStatePayload() },
        });
        break;
      }

      case 'CANCEL_ORDER': {
        const p = msg.payload;
        const result = engine.cancelOrder(
          Number(p.symbolId ?? 0),
          Number(p.orderId),
          Number(p.clientId ?? 9001),
        );
        sendIpc({
          type: 'RESPONSE',
          reqId,
          ok: true,
          payload: { result, state: buildStatePayload() },
        });
        break;
      }

      case 'MODIFY_ORDER': {
        const p = msg.payload;
        const result = engine.modifyOrder(
          Number(p.symbolId ?? 0),
          Number(p.orderId),
          Number(p.price),
          Number(p.qty),
          Number(p.clientId ?? 9001),
        );
        sendIpc({
          type: 'RESPONSE',
          reqId,
          ok: true,
          payload: { result, state: buildStatePayload() },
        });
        break;
      }

      case 'TOGGLE_SIMULATOR': {
        const enable = Boolean(msg.payload?.enabled);
        if (enable) {
          simulator.start(95);
        } else {
          simulator.stop();
        }
        sendIpc({
          type: 'RESPONSE',
          reqId,
          ok: true,
          payload: { simulatorEnabled: simulator.isEnabled, state: buildStatePayload() },
        });
        break;
      }

      case 'RUN_BURST': {
        const count = Math.min(50_000, Math.max(100, Number(msg.payload?.count ?? 10_000)));
        const symbolId = Number(msg.payload?.symbolId ?? 0);
        const spec = MARKETS[symbolId] ?? MARKETS[0];
        const book = engine.books[spec.id];
        const refPrice = book.getBestBid() ?? spec.basePriceTicks;

        const cmds: EngineCommand[] = new Array(count);
        const now = Date.now();
        for (let i = 0; i < count; i++) {
          const oid = engine.allocateOrderId();
          const side = (i & 1) === 0 ? Side.Buy : Side.Sell;
          const offset = ((i % 21) - 10) * spec.tickSize;
          const price = Math.max(spec.tickSize, refPrice + offset);
          const orderType = i % 5 === 0 ? OrderType.IOC : OrderType.LIMIT;
          cmds[i] = {
            seq: 0,
            cmdType: CommandType.NEW_ORDER,
            timestamp: now,
            orderId: oid,
            clientId: 2001 + (i % 20),
            symbolId: spec.id,
            side,
            orderType,
            price,
            qty: 1 + (i % 10),
          };
        }

        const t0 = performance.now();
        const res = engine.processBatch(cmds, { forceFsync: true });
        const durationMs = Math.max(0.01, performance.now() - t0);
        const opsPerSec = Math.round((count / durationMs) * 1000);

        sendIpc({
          type: 'RESPONSE',
          reqId,
          ok: true,
          payload: {
            count,
            trades: res.trades,
            durationMs: Number(durationMs.toFixed(2)),
            opsPerSec,
            state: buildStatePayload(),
          },
        });
        break;
      }

      case 'RUN_NAIVE_RACE': {
        const count = Math.min(12_000, Math.max(1_000, Number(msg.payload?.count ?? 6_000)));
        const seedDepth = 1500;
        const orders: { orderId: number; side: Side; orderType: OrderType; price: number; qty: number }[] = [];
        for (let i = 0; i < seedDepth; i++) {
          const side = (i & 1) === 0 ? Side.Buy : Side.Sell;
          const price = side === Side.Buy ? 500000 - (i % 400) * 50 : 500500 + (i % 400) * 50;
          orders.push({ orderId: i + 1, side, orderType: OrderType.LIMIT, price, qty: 10 });
        }
        for (let i = 0; i < count; i++) {
          const side = (i & 1) === 0 ? Side.Buy : Side.Sell;
          const price = 500000 + ((i % 200) - 100) * 50;
          orders.push({
            orderId: seedDepth + i + 1,
            side,
            orderType: i % 4 === 0 ? OrderType.IOC : OrderType.LIMIT,
            price,
            qty: 5,
          });
        }

        // Run Custom RB-Tree Engine isolated instance (no WAL, pure matching data-structure race)
        const customEngine = new MatchingEngine({ trackLatency: false });
        const customT0 = performance.now();
        for (let i = 0; i < orders.length; i++) {
          const o = orders[i];
          customEngine.books[0].addOrder(
            o.orderId,
            1,
            o.side,
            o.orderType,
            o.price,
            o.qty,
            0,
            i + 1,
            customEngine,
          );
          if (i > seedDepth && i % 5 === 0) {
            customEngine.books[0].cancelOrder(orders[i - 100].orderId, i + 1);
          }
        }
        const customMs = Math.max(0.01, performance.now() - customT0);

        // Run Naive Array-Backed Book on identical sequence
        const naiveBook = new NaiveOrderBook();
        const naiveT0 = performance.now();
        for (let i = 0; i < orders.length; i++) {
          const o = orders[i];
          naiveBook.addOrder(o.orderId, o.side, o.orderType, o.price, o.qty);
          if (i > seedDepth && i % 5 === 0) {
            naiveBook.cancelOrder(orders[i - 100].orderId);
          }
        }
        const naiveMs = Math.max(0.01, performance.now() - naiveT0);

        const totalOps = orders.length + Math.floor(count / 5);
        sendIpc({
          type: 'RESPONSE',
          reqId,
          ok: true,
          payload: {
            totalOps,
            seedDepth,
            customMs: Number(customMs.toFixed(2)),
            customOpsPerSec: Math.round((totalOps / customMs) * 1000),
            naiveMs: Number(naiveMs.toFixed(2)),
            naiveOpsPerSec: Math.round((totalOps / naiveMs) * 1000),
            speedup: Number((naiveMs / customMs).toFixed(1)),
          },
        });
        break;
      }

      case 'TAKE_SNAPSHOT': {
        const snapRes = engine.saveSnapshotAndCompactWal();
        sendIpc({
          type: 'RESPONSE',
          reqId,
          ok: true,
          payload: { ...snapRes, state: buildStatePayload() },
        });
        break;
      }

      case 'SHUTDOWN_CLEAN': {
        clearInterval(broadcastInterval);
        simulator.stop();
        engine.close();
        sendIpc({ type: 'RESPONSE', reqId, ok: true, payload: { closed: true } });
        process.exit(0);
      }

      default:
        sendIpc({ type: 'RESPONSE', reqId, ok: false, error: `Unknown command: ${msg.type}` });
    }
  } catch (err) {
    sendIpc({
      type: 'RESPONSE',
      reqId,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
});

// Announce readiness immediately after replay/seed
sendIpc({
  type: 'ENGINE_READY',
  payload: {
    pid: process.pid,
    wasRecoveredFromWal,
    replayInfo,
    stateHash: engine.computeStateHash(),
    seq: engine.currentSeq,
    totalTrades: engine.getTelemetry().totalTrades,
    totalOpenOrders: engine.getTelemetry().totalOpenOrders,
    state: buildStatePayload(),
  },
});
