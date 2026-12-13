import crypto from 'node:crypto';
import { LatencyHistogram } from './latencyHistogram.ts';
import { OrderBook, type TradeIdGenerator } from './orderBook.ts';
import { type CommandSlot, DisruptorRingBuffer } from './ringBuffer.ts';
import {
  CommandType,
  MARKETS,
  OrderType,
  Side,
  type EngineCommand,
  type EngineTelemetry,
  type L2Snapshot,
  type OpenOrderView,
  type OrderResult,
  type Trade,
} from './types.ts';
import { BinarySnapshot } from './snapshot.ts';
import { BinaryWAL, type WalReplayResult } from './wal.ts';

export interface MatchingEngineOptions {
  walPath?: string;
  walSyncOnWrite?: boolean;
  snapshotPath?: string;
  snapshotInterval?: number;
  ringBufferCapacity?: number;
  recentTradesLimit?: number;
  trackLatency?: boolean;
}

export interface SubmitNewOrderInput {
  orderId?: number;
  clientId: number;
  symbolId: number;
  side: Side;
  orderType: OrderType;
  price: number;
  qty: number;
  timestamp?: number;
}

/**
 * Single-threaded deterministic Matching Engine coordinating:
 * - 3 Wholesale Commodity OrderBooks (Red-Black Tree + Intrusive DLL + HashMap)
 * - LMAX Disruptor-style Ring Buffer (Ingress -> WAL -> Match -> Publish)
 * - Binary Append-Only WAL with CRC32
 * - O(1) Nanosecond Latency Histogram & Canonical SHA-256 State Hashing
 */
export class MatchingEngine implements TradeIdGenerator {
  readonly books: OrderBook[];
  readonly ringBuffer: DisruptorRingBuffer;
  readonly latency = new LatencyHistogram();
  private wal: BinaryWAL | null = null;
  readonly snapshotPath: string | null;
  private readonly snapshotInterval: number;
  private lastSnapshotSeq = 0;
  private lastSnapshotBytes = 0;
  private compactionCount = 0;

  private seq = 0;
  private tradeSeq = 0;
  private nextAutoOrderId = 1;
  private totalCommands = 0;
  private totalTrades = 0;
  private readonly startTimeMs = Date.now();
  private readonly recentTradesLimit: number;
  private readonly trackLatency: boolean;
  private recentTradesBySymbol: Trade[][];
  private allRecentTrades: Trade[] = [];

  // Rolling 1-second throughput window
  private readonly throughputWindowMs = 1000;
  private windowStartMs = Date.now();
  private windowOrders = 0;
  private windowTrades = 0;
  private lastOrdersPerSec = 0;
  private lastTradesPerSec = 0;

  constructor(options: MatchingEngineOptions = {}) {
    this.books = MARKETS.map((spec) => new OrderBook(spec));
    this.recentTradesBySymbol = MARKETS.map(() => []);
    this.ringBuffer = new DisruptorRingBuffer(options.ringBufferCapacity ?? 65536);
    this.recentTradesLimit = options.recentTradesLimit ?? 60;
    this.trackLatency = options.trackLatency ?? true;
    this.snapshotInterval = options.snapshotInterval ?? 25_000;
    this.snapshotPath =
      options.snapshotPath ?? (options.walPath !== undefined ? `${options.walPath}.snap` : null);

    if (options.walPath !== undefined) {
      this.wal = new BinaryWAL(options.walPath, {
        syncOnWrite: options.walSyncOnWrite ?? false,
      });
    }
  }

  nextTradeId(): number {
    return ++this.tradeSeq;
  }

  get currentSeq(): number {
    return this.seq;
  }

  get currentTradeId(): number {
    return this.tradeSeq;
  }

  allocateOrderId(): number {
    return this.nextAutoOrderId++;
  }

  submitNewOrder(input: SubmitNewOrderInput): OrderResult {
    const orderId = input.orderId ?? this.allocateOrderId();
    if (orderId >= this.nextAutoOrderId) {
      this.nextAutoOrderId = orderId + 1;
    }
    const timestamp = input.timestamp ?? Date.now();
    return this.submitCommand({
      seq: 0,
      cmdType: CommandType.NEW_ORDER,
      timestamp,
      orderId,
      clientId: input.clientId,
      symbolId: input.symbolId,
      side: input.side,
      orderType: input.orderType,
      price: input.price,
      qty: input.qty,
    });
  }

  cancelOrder(symbolId: number, orderId: number, clientId = 0, timestamp = Date.now()): OrderResult {
    return this.submitCommand({
      seq: 0,
      cmdType: CommandType.CANCEL_ORDER,
      timestamp,
      orderId,
      clientId,
      symbolId,
      side: Side.Buy,
      orderType: OrderType.LIMIT,
      price: 0,
      qty: 0,
    });
  }

  modifyOrder(
    symbolId: number,
    orderId: number,
    newPrice: number,
    newQty: number,
    clientId = 0,
    timestamp = Date.now(),
  ): OrderResult {
    return this.submitCommand({
      seq: 0,
      cmdType: CommandType.MODIFY_ORDER,
      timestamp,
      orderId,
      clientId,
      symbolId,
      side: Side.Buy,
      orderType: OrderType.LIMIT,
      price: newPrice,
      qty: newQty,
    });
  }

  submitCommand(cmd: EngineCommand): OrderResult {
    const startNs = this.trackLatency ? process.hrtime.bigint() : 0n;
    const seq = ++this.seq;
    cmd.seq = seq;

    const slot = this.ringBuffer.tryPublish(
      seq,
      cmd.cmdType,
      cmd.timestamp,
      cmd.orderId,
      cmd.clientId,
      cmd.symbolId,
      cmd.side,
      cmd.orderType,
      cmd.price,
      cmd.qty,
    );

    if (slot === null) {
      // Ring buffer full (backpressure) — execute directly after WAL if needed
      if (this.wal !== null) {
        this.wal.appendSync(cmd);
      }
      return this.executeSlotCommand(cmd, startNs);
    }

    // Stage 1: WAL Durability
    this.ringBuffer.drainWal((s) => {
      if (this.wal !== null) {
        this.wal.appendSync(s);
      }
    });

    // Stage 2: Deterministic Matching Core
    let lastResult!: OrderResult;
    this.ringBuffer.drainMatch((s) => {
      s.result = this.executeSlotCommand(s, startNs);
      lastResult = s.result;
    });

    // Stage 3: Release slot for fan-out
    this.ringBuffer.drainPublish(() => {
      // Slot consumed by publisher barrier
    });

    if (
      this.wal !== null &&
      this.snapshotInterval > 0 &&
      this.wal.getStats().recordsWritten >= this.snapshotInterval
    ) {
      this.saveSnapshotAndCompactWal();
    }

    return lastResult;
  }

  /**
   * High-throughput batch execution (used for bursts and benchmarks):
   * buffers WAL writes into one contiguous write syscall while running full Disruptor barrier flow.
   */
  processBatch(
    commands: readonly EngineCommand[],
    options?: { skipWal?: boolean; forceFsync?: boolean },
  ): { processed: number; trades: number } {
    const skipWal = options?.skipWal ?? false;
    let batchTrades = 0;

    for (let i = 0; i < commands.length; i++) {
      const cmd = commands[i];
      const seq = ++this.seq;
      cmd.seq = seq;
      if (cmd.orderId >= this.nextAutoOrderId) {
        this.nextAutoOrderId = cmd.orderId + 1;
      }

      const startNs = this.trackLatency ? process.hrtime.bigint() : 0n;
      const slot = this.ringBuffer.tryPublish(
        seq,
        cmd.cmdType,
        cmd.timestamp,
        cmd.orderId,
        cmd.clientId,
        cmd.symbolId,
        cmd.side,
        cmd.orderType,
        cmd.price,
        cmd.qty,
      );

      if (slot === null) {
        // Drain existing ring buffer chunk first
        this.drainPendingBatch(skipWal);
        this.ringBuffer.tryPublish(
          seq,
          cmd.cmdType,
          cmd.timestamp,
          cmd.orderId,
          cmd.clientId,
          cmd.symbolId,
          cmd.side,
          cmd.orderType,
          cmd.price,
          cmd.qty,
        );
      }

      // If ring buffer is getting close to full, flush a chunk
      if (this.ringBuffer.getStats().pendingCount >= this.ringBuffer.capacity - 4) {
        batchTrades += this.drainPendingBatch(skipWal, startNs);
      }
    }

    batchTrades += this.drainPendingBatch(skipWal, 0n, options?.forceFsync ?? false);
    if (
      !skipWal &&
      this.wal !== null &&
      this.snapshotInterval > 0 &&
      this.wal.getStats().recordsWritten >= this.snapshotInterval
    ) {
      this.saveSnapshotAndCompactWal();
    }
    return { processed: commands.length, trades: batchTrades };
  }

  private drainPendingBatch(
    skipWal: boolean,
    _refStartNs = 0n,
    forceFsync = false,
  ): number {
    const walBatch: EngineCommand[] = [];
    this.ringBuffer.drainWal((s) => {
      if (!skipWal && this.wal !== null) {
        walBatch.push({
          seq: s.seq,
          cmdType: s.cmdType,
          timestamp: s.timestamp,
          orderId: s.orderId,
          clientId: s.clientId,
          symbolId: s.symbolId,
          side: s.side,
          orderType: s.orderType,
          price: s.price,
          qty: s.qty,
        });
      }
    });

    if (walBatch.length > 0 && this.wal !== null) {
      this.wal.appendBatchSync(walBatch, forceFsync);
    }

    let tradesCount = 0;
    this.ringBuffer.drainMatch((s: CommandSlot) => {
      const t0 = this.trackLatency ? process.hrtime.bigint() : 0n;
      const res = this.executeSlotCommand(s, t0);
      s.result = res;
      tradesCount += res.trades.length;
    });

    this.ringBuffer.drainPublish(() => {});
    return tradesCount;
  }

  private executeSlotCommand(cmd: EngineCommand, startNs: bigint): OrderResult {
    this.totalCommands++;
    const book = this.books[cmd.symbolId];
    let result: OrderResult;

    if (book === undefined) {
      result = {
        accepted: false,
        seq: cmd.seq,
        orderId: cmd.orderId,
        status: 'REJECTED',
        rejectReason: 'INVALID_SYMBOL',
        filledQty: 0,
        remainingQty: 0,
        trades: [],
      };
    } else if (cmd.cmdType === CommandType.NEW_ORDER) {
      result = book.addOrder(
        cmd.orderId,
        cmd.clientId,
        cmd.side,
        cmd.orderType,
        cmd.price,
        cmd.qty,
        cmd.timestamp,
        cmd.seq,
        this,
      );
    } else if (cmd.cmdType === CommandType.CANCEL_ORDER) {
      result = book.cancelOrder(cmd.orderId, cmd.seq);
    } else {
      result = book.modifyOrder(
        cmd.orderId,
        cmd.price,
        cmd.qty,
        cmd.timestamp,
        cmd.seq,
        this,
      );
    }

    if (result.trades.length > 0) {
      this.totalTrades += result.trades.length;
      const symTrades = this.recentTradesBySymbol[cmd.symbolId];
      for (let i = 0; i < result.trades.length; i++) {
        const t = result.trades[i];
        symTrades.push(t);
        this.allRecentTrades.push(t);
      }
      if (symTrades.length > this.recentTradesLimit * 2) {
        this.recentTradesBySymbol[cmd.symbolId] = symTrades.slice(-this.recentTradesLimit);
      }
      if (this.allRecentTrades.length > this.recentTradesLimit * 2) {
        this.allRecentTrades = this.allRecentTrades.slice(-this.recentTradesLimit);
      }
    }

    if (this.trackLatency && startNs !== 0n) {
      const elapsedNs = Number(process.hrtime.bigint() - startNs);
      this.latency.recordNs(elapsedNs);
    }

    this.recordThroughputTick(1, result.trades.length);
    return result;
  }

  private recordThroughputTick(orders: number, trades: number): void {
    this.windowOrders += orders;
    this.windowTrades += trades;
    const now = Date.now();
    const elapsed = now - this.windowStartMs;
    if (elapsed >= this.throughputWindowMs) {
      this.lastOrdersPerSec = Math.round((this.windowOrders * 1000) / elapsed);
      this.lastTradesPerSec = Math.round((this.windowTrades * 1000) / elapsed);
      this.windowStartMs = now;
      this.windowOrders = 0;
      this.windowTrades = 0;
    }
  }

  /**
   * Atomically writes a CRC32-verified binary snapshot of all resting books & counters,
   * then truncates the active WAL so cold-start recovery stays bounded.
   */
  saveSnapshotAndCompactWal(targetPath?: string): {
    snapshotSeq: number;
    snapshotBytes: number;
    compactionCount: number;
  } {
    const outPath = targetPath ?? this.snapshotPath;
    if (outPath === null) {
      return { snapshotSeq: this.seq, snapshotBytes: 0, compactionCount: this.compactionCount };
    }

    const bytes = BinarySnapshot.writeAtomic(outPath, {
      seq: this.seq,
      tradeSeq: this.tradeSeq,
      nextAutoOrderId: this.nextAutoOrderId,
      totalCommands: this.totalCommands,
      totalTrades: this.totalTrades,
      books: this.books.map((b) => b.exportSnapshotState()),
    });

    this.lastSnapshotSeq = this.seq;
    this.lastSnapshotBytes = bytes;
    this.compactionCount++;

    if (this.wal !== null) {
      this.wal.truncateSync();
    }

    return {
      snapshotSeq: this.lastSnapshotSeq,
      snapshotBytes: this.lastSnapshotBytes,
      compactionCount: this.compactionCount,
    };
  }

  /**
   * Recovers from an optional CRC32-verified binary snapshot + delta WAL records (seq > snapshotSeq).
   */
  recoverFromDisk(walPath: string, snapPath?: string): WalReplayResult {
    const t0 = performance.now();
    for (const book of this.books) {
      book.clear();
    }
    this.recentTradesBySymbol = MARKETS.map(() => []);
    this.allRecentTrades = [];
    this.seq = 0;
    this.tradeSeq = 0;
    this.nextAutoOrderId = 1;
    this.totalCommands = 0;
    this.totalTrades = 0;
    this.latency.reset();

    const resolvedSnap = snapPath ?? `${walPath}.snap`;
    const snapRes = BinarySnapshot.read(resolvedSnap);
    let minSeqExclusive: number | undefined = undefined;

    if (snapRes !== null) {
      const s = snapRes.snapshot;
      this.seq = s.seq;
      this.tradeSeq = s.tradeSeq;
      this.nextAutoOrderId = s.nextAutoOrderId;
      this.totalCommands = s.totalCommands;
      this.totalTrades = s.totalTrades;
      this.lastSnapshotSeq = s.seq;
      this.lastSnapshotBytes = snapRes.bytes;
      for (const bSnap of s.books) {
        const book = this.books[bSnap.symbolId];
        if (book) {
          book.restoreSnapshotState(bSnap);
        }
      }
      minSeqExclusive = s.seq;
    }

    const walRes = BinaryWAL.replay(
      walPath,
      (cmd) => {
        this.seq = cmd.seq;
        if (cmd.orderId >= this.nextAutoOrderId) {
          this.nextAutoOrderId = cmd.orderId + 1;
        }
        this.executeSlotCommand(cmd, 0n);
      },
      minSeqExclusive !== undefined ? { minSeqExclusive } : undefined,
    );

    const totalMs = Math.max(0.001, performance.now() - t0);
    return {
      ...walRes,
      durationMs: Number(totalMs.toFixed(3)),
      usedSnapshot: snapRes !== null,
      snapshotSeq: snapRes !== null ? snapRes.snapshot.seq : 0,
    };
  }

  /**
   * Replays commands from a binary WAL file without re-appending to the WAL,
   * deterministically reconstructing exact in-memory order books and sequence state.
   */
  replayFromWal(walPath: string): WalReplayResult {
    for (const book of this.books) {
      book.clear();
    }
    this.recentTradesBySymbol = MARKETS.map(() => []);
    this.allRecentTrades = [];
    this.seq = 0;
    this.tradeSeq = 0;
    this.nextAutoOrderId = 1;
    this.totalCommands = 0;
    this.totalTrades = 0;
    this.latency.reset();

    return BinaryWAL.replay(walPath, (cmd) => {
      this.seq = cmd.seq;
      if (cmd.orderId >= this.nextAutoOrderId) {
        this.nextAutoOrderId = cmd.orderId + 1;
      }
      this.executeSlotCommand(cmd, 0n);
    });
  }

  computeStateHash(): string {
    const hasher = crypto.createHash('sha256');
    hasher.update(`ENGINE:${this.seq}:${this.tradeSeq}:${this.totalCommands}:${this.totalTrades}|`);
    for (const book of this.books) {
      book.writeCanonicalState(hasher);
    }
    return hasher.digest('hex');
  }

  getSnapshot(symbolId = 0, depthLevels = 12): L2Snapshot {
    const book = this.books[symbolId] ?? this.books[0];
    return book.getL2Depth(depthLevels);
  }

  getAllSnapshots(depthLevels = 12): L2Snapshot[] {
    return this.books.map((b) => b.getL2Depth(depthLevels));
  }

  getRecentTrades(symbolId?: number, limit = 40): Trade[] {
    const src =
      symbolId !== undefined
        ? (this.recentTradesBySymbol[symbolId] ?? [])
        : this.allRecentTrades;
    return src.slice(-limit).reverse();
  }

  getOpenOrders(clientId?: number, symbolId?: number): OpenOrderView[] {
    if (symbolId !== undefined) {
      const book = this.books[symbolId];
      return book ? book.getActiveOrders(clientId) : [];
    }
    const all: OpenOrderView[] = [];
    for (const book of this.books) {
      all.push(...book.getActiveOrders(clientId));
    }
    all.sort((a, b) => b.orderId - a.orderId);
    return all;
  }

  getTelemetry(): EngineTelemetry {
    let totalOpenOrders = 0;
    for (const b of this.books) {
      totalOpenOrders += b.orderIndex.size;
    }

    const now = Date.now();
    const elapsed = now - this.windowStartMs;
    const liveOps =
      elapsed > 100
        ? Math.max(this.lastOrdersPerSec, Math.round((this.windowOrders * 1000) / elapsed))
        : this.lastOrdersPerSec;
    const liveTps =
      elapsed > 100
        ? Math.max(this.lastTradesPerSec, Math.round((this.windowTrades * 1000) / elapsed))
        : this.lastTradesPerSec;

    return {
      seq: this.seq,
      tradeId: this.tradeSeq,
      totalCommands: this.totalCommands,
      totalTrades: this.totalTrades,
      totalOpenOrders,
      ordersPerSec: liveOps,
      tradesPerSec: liveTps,
      uptimeMs: now - this.startTimeMs,
      stateHash: this.computeStateHash(),
      latency: this.latency.getStats(),
      ringBuffer: this.ringBuffer.getStats(),
      wal: this.wal
        ? {
            ...this.wal.getStats(),
            snapshotSeq: this.lastSnapshotSeq,
            snapshotBytes: this.lastSnapshotBytes,
            compactionCount: this.compactionCount,
          }
        : {
            enabled: false,
            filePath: null,
            recordsWritten: 0,
            bytesWritten: 0,
            lastSyncMs: 0,
            crcVerified: true,
            snapshotSeq: this.lastSnapshotSeq,
            snapshotBytes: this.lastSnapshotBytes,
            compactionCount: this.compactionCount,
          },
    };
  }

  close(): void {
    if (this.wal !== null) {
      this.wal.close();
    }
  }
}
