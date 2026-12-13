import {
  CommandType,
  OrderType,
  Side,
  type OrderResult,
  type RingBufferStats,
} from './types.ts';

export interface CommandSlot {
  seq: number;
  cmdType: CommandType;
  timestamp: number;
  orderId: number;
  clientId: number;
  symbolId: number;
  side: Side;
  orderType: OrderType;
  price: number;
  qty: number;
  result: OrderResult | null;
}

/**
 * LMAX Disruptor-inspired pre-allocated power-of-2 Ring Buffer.
 * Enforces strict stage barrier progression:
 *   writeSeq (Ingress) -> walSeq (Durable WAL) -> matchSeq (Matching Core) -> publishSeq (Fan-Out)
 * Zero per-order slot object allocations on the hot path.
 */
export class DisruptorRingBuffer {
  readonly capacity: number;
  private readonly mask: number;
  private readonly slots: CommandSlot[];

  private writeSeq = 0;
  private walSeq = 0;
  private matchSeq = 0;
  private publishSeq = 0;

  private highWaterMark = 0;
  private totalPublished = 0;
  private backpressureCount = 0;

  constructor(capacity = 65536) {
    if (capacity <= 0 || (capacity & (capacity - 1)) !== 0) {
      throw new Error(`RingBuffer capacity must be a power of 2, got ${capacity}`);
    }
    this.capacity = capacity;
    this.mask = capacity - 1;
    this.slots = new Array<CommandSlot>(capacity);
    for (let i = 0; i < capacity; i++) {
      this.slots[i] = {
        seq: 0,
        cmdType: CommandType.NEW_ORDER,
        timestamp: 0,
        orderId: 0,
        clientId: 0,
        symbolId: 0,
        side: Side.Buy,
        orderType: OrderType.LIMIT,
        price: 0,
        qty: 0,
        result: null,
      };
    }
  }

  tryPublish(
    seq: number,
    cmdType: CommandType,
    timestamp: number,
    orderId: number,
    clientId: number,
    symbolId: number,
    side: Side,
    orderType: OrderType,
    price: number,
    qty: number,
  ): CommandSlot | null {
    const pending = this.writeSeq - this.publishSeq;
    if (pending >= this.capacity) {
      this.backpressureCount++;
      return null;
    }

    const slot = this.slots[this.writeSeq & this.mask];
    slot.seq = seq;
    slot.cmdType = cmdType;
    slot.timestamp = timestamp;
    slot.orderId = orderId;
    slot.clientId = clientId;
    slot.symbolId = symbolId;
    slot.side = side;
    slot.orderType = orderType;
    slot.price = price;
    slot.qty = qty;
    slot.result = null;

    this.writeSeq++;
    this.totalPublished++;
    const currentDepth = this.writeSeq - this.publishSeq;
    if (currentDepth > this.highWaterMark) {
      this.highWaterMark = currentDepth;
    }
    return slot;
  }

  /**
   * Stage 1 barrier: process slots from walSeq up to writeSeq.
   */
  drainWal(handler: (slot: CommandSlot) => void): number {
    let processed = 0;
    while (this.walSeq < this.writeSeq) {
      const slot = this.slots[this.walSeq & this.mask];
      handler(slot);
      this.walSeq++;
      processed++;
    }
    return processed;
  }

  /**
   * Stage 2 barrier: match slots from matchSeq up to walSeq (never overtakes WAL durability).
   */
  drainMatch(handler: (slot: CommandSlot) => void): number {
    let processed = 0;
    while (this.matchSeq < this.walSeq) {
      const slot = this.slots[this.matchSeq & this.mask];
      handler(slot);
      this.matchSeq++;
      processed++;
    }
    return processed;
  }

  /**
   * Stage 3 barrier: publish matched results from publishSeq up to matchSeq.
   */
  drainPublish(handler: (slot: CommandSlot) => void): number {
    let processed = 0;
    while (this.publishSeq < this.matchSeq) {
      const slot = this.slots[this.publishSeq & this.mask];
      handler(slot);
      slot.result = null;
      this.publishSeq++;
      processed++;
    }
    return processed;
  }

  getStats(): RingBufferStats {
    return {
      capacity: this.capacity,
      writeSeq: this.writeSeq,
      walSeq: this.walSeq,
      matchSeq: this.matchSeq,
      publishSeq: this.publishSeq,
      pendingCount: this.writeSeq - this.publishSeq,
      highWaterMark: this.highWaterMark,
      totalPublished: this.totalPublished,
      backpressureCount: this.backpressureCount,
    };
  }
}
