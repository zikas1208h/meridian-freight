import crypto from 'node:crypto';
import { PriceTree } from './priceTree.ts';
import type { BookSnapshotState, SnapshotOrderRecord } from './snapshot.ts';
import {
  OrderType,
  Side,
  type L2Level,
  type L2Snapshot,
  type MarketSpec,
  type OpenOrderView,
  type OrderNode,
  type OrderResult,
  type PriceLevel,
  type Trade,
} from './types.ts';

export interface TradeIdGenerator {
  nextTradeId(): number;
}

/**
 * Price-Time Priority Limit Order Book.
 * - Red-Black Tree for O(log M) price-level insert/delete and O(1) cached best bid/ask
 * - Intrusive Doubly-Linked List per price level for FIFO time priority & O(1) cancel
 * - HashMap<orderId, OrderNode> for O(1) order lookup
 */
export class OrderBook {
  readonly spec: MarketSpec;
  readonly bids = new PriceTree();
  readonly asks = new PriceTree();
  readonly orderIndex = new Map<number, OrderNode>();

  private lastPrice: number | null = null;
  private totalVolumeLots = 0;
  private totalNotionalCents = 0;
  private tradeCount = 0;
  private totalBidVolume = 0;
  private totalAskVolume = 0;

  constructor(spec: MarketSpec) {
    this.spec = spec;
  }

  getBestBid(): number | null {
    const lvl = this.bids.getBestMax();
    return lvl !== null ? lvl.price : null;
  }

  getBestAsk(): number | null {
    const lvl = this.asks.getBestMin();
    return lvl !== null ? lvl.price : null;
  }

  addOrder(
    orderId: number,
    clientId: number,
    side: Side,
    orderType: OrderType,
    price: number,
    qty: number,
    timestamp: number,
    seq: number,
    tradeIdGen: TradeIdGenerator,
  ): OrderResult {
    if (qty <= 0 || !Number.isSafeInteger(qty)) {
      return {
        accepted: false,
        seq,
        orderId,
        status: 'REJECTED',
        rejectReason: 'INVALID_QTY',
        filledQty: 0,
        remainingQty: 0,
        trades: [],
      };
    }

    if (orderType !== OrderType.MARKET && (price <= 0 || !Number.isSafeInteger(price))) {
      return {
        accepted: false,
        seq,
        orderId,
        status: 'REJECTED',
        rejectReason: 'INVALID_PRICE',
        filledQty: 0,
        remainingQty: 0,
        trades: [],
      };
    }

    if (this.orderIndex.has(orderId)) {
      return {
        accepted: false,
        seq,
        orderId,
        status: 'REJECTED',
        rejectReason: 'DUPLICATE_ORDER_ID',
        filledQty: 0,
        remainingQty: 0,
        trades: [],
      };
    }

    // POST_ONLY: reject immediately without mutation if it would cross the spread
    if (orderType === OrderType.POST_ONLY) {
      if (side === Side.Buy) {
        const bestAsk = this.asks.getBestMin();
        if (bestAsk !== null && price >= bestAsk.price) {
          return {
            accepted: false,
            seq,
            orderId,
            status: 'REJECTED',
            rejectReason: 'POST_ONLY_WOULD_CROSS',
            filledQty: 0,
            remainingQty: 0,
            trades: [],
          };
        }
      } else {
        const bestBid = this.bids.getBestMax();
        if (bestBid !== null && price <= bestBid.price) {
          return {
            accepted: false,
            seq,
            orderId,
            status: 'REJECTED',
            rejectReason: 'POST_ONLY_WOULD_CROSS',
            filledQty: 0,
            remainingQty: 0,
            trades: [],
          };
        }
      }
    }

    // FOK: pre-scan opposite book to guarantee full fill before mutating state
    if (orderType === OrderType.FOK) {
      if (!this.canFillCompletely(side, price, qty)) {
        return {
          accepted: false,
          seq,
          orderId,
          status: 'REJECTED',
          rejectReason: 'FOK_INSUFFICIENT_LIQUIDITY',
          filledQty: 0,
          remainingQty: 0,
          trades: [],
        };
      }
    }

    const trades: Trade[] = [];
    let remaining = qty;

    if (orderType !== OrderType.POST_ONLY) {
      const oppTree = side === Side.Buy ? this.asks : this.bids;
      const limitPrice =
        orderType === OrderType.MARKET
          ? side === Side.Buy
            ? Number.MAX_SAFE_INTEGER
            : 0
          : price;

      while (remaining > 0) {
        const bestNode =
          side === Side.Buy ? oppTree.getBestMinNode() : oppTree.getBestMaxNode();
        if (bestNode === null) break;

        const level = bestNode.level;
        if (side === Side.Buy ? level.price > limitPrice : level.price < limitPrice) {
          break;
        }

        let maker = level.head;
        while (maker !== null && remaining > 0) {
          const nextMaker = maker.next;
          const fillQty = remaining < maker.remainingQty ? remaining : maker.remainingQty;

          remaining -= fillQty;
          maker.remainingQty -= fillQty;
          level.totalQty -= fillQty;
          if (side === Side.Buy) {
            this.totalAskVolume -= fillQty;
          } else {
            this.totalBidVolume -= fillQty;
          }

          const tradeId = tradeIdGen.nextTradeId();
          const tradePrice = level.price;
          this.lastPrice = tradePrice;
          this.totalVolumeLots += fillQty;
          this.totalNotionalCents += tradePrice * fillQty;
          this.tradeCount++;

          trades.push({
            tradeId,
            symbolId: this.spec.id,
            price: tradePrice,
            qty: fillQty,
            aggressorSide: side,
            makerOrderId: maker.orderId,
            takerOrderId: orderId,
            makerClientId: maker.clientId,
            takerClientId: clientId,
            timestamp,
            seq,
          });

          if (maker.remainingQty === 0) {
            this.unlinkFromLevel(level, maker);
            this.orderIndex.delete(maker.orderId);
          }

          maker = nextMaker;
        }

        if (level.orderCount === 0) {
          oppTree.deleteNode(bestNode);
        }
      }
    }

    const filledQty = qty - remaining;

    if (orderType === OrderType.MARKET && filledQty === 0) {
      return {
        accepted: false,
        seq,
        orderId,
        status: 'REJECTED',
        rejectReason: 'NO_LIQUIDITY',
        filledQty: 0,
        remainingQty: 0,
        trades,
      };
    }

    if (remaining > 0 && (orderType === OrderType.LIMIT || orderType === OrderType.POST_ONLY)) {
      const ownTree = side === Side.Buy ? this.bids : this.asks;
      const level = ownTree.getOrInsert(price);
      const node: OrderNode = {
        orderId,
        clientId,
        symbolId: this.spec.id,
        side,
        orderType,
        price,
        originalQty: qty,
        remainingQty: remaining,
        timestamp,
        seq,
        prev: null,
        next: null,
        level,
      };
      this.appendToLevel(level, node);
      this.orderIndex.set(orderId, node);
      if (side === Side.Buy) {
        this.totalBidVolume += remaining;
      } else {
        this.totalAskVolume += remaining;
      }

      return {
        accepted: true,
        seq,
        orderId,
        status: filledQty > 0 ? 'PARTIAL' : 'RESTING',
        filledQty,
        remainingQty: remaining,
        trades,
      };
    }

    return {
      accepted: true,
      seq,
      orderId,
      status: remaining === 0 ? 'FILLED' : 'PARTIAL',
      filledQty,
      remainingQty: 0, // IOC/Market unfilled remainder is cancelled immediately
      trades,
    };
  }

  cancelOrder(orderId: number, seq: number): OrderResult {
    const node = this.orderIndex.get(orderId);
    if (node === undefined) {
      return {
        accepted: false,
        seq,
        orderId,
        status: 'REJECTED',
        rejectReason: 'ORDER_NOT_FOUND',
        filledQty: 0,
        remainingQty: 0,
        trades: [],
      };
    }

    const level = node.level!;
    const rem = node.remainingQty;
    level.totalQty -= rem;
    if (node.side === Side.Buy) {
      this.totalBidVolume -= rem;
    } else {
      this.totalAskVolume -= rem;
    }

    this.unlinkFromLevel(level, node);
    this.orderIndex.delete(orderId);

    if (level.orderCount === 0) {
      const tree = node.side === Side.Buy ? this.bids : this.asks;
      tree.deletePrice(level.price);
    }

    return {
      accepted: true,
      seq,
      orderId,
      status: 'CANCELLED',
      filledQty: node.originalQty - rem,
      remainingQty: 0,
      trades: [],
    };
  }

  /**
   * Modify an order:
   * - If price is unchanged and newQty < remainingQty: reduces qty in-place in O(1),
   *   preserving FIFO queue position (time priority).
   * - Otherwise: atomically cancels and re-inserts as a LIMIT order (resetting time priority).
   */
  modifyOrder(
    orderId: number,
    newPrice: number,
    newQty: number,
    timestamp: number,
    seq: number,
    tradeIdGen: TradeIdGenerator,
  ): OrderResult {
    const node = this.orderIndex.get(orderId);
    if (node === undefined) {
      return {
        accepted: false,
        seq,
        orderId,
        status: 'REJECTED',
        rejectReason: 'ORDER_NOT_FOUND',
        filledQty: 0,
        remainingQty: 0,
        trades: [],
      };
    }

    if (newQty <= 0 || !Number.isSafeInteger(newQty)) {
      return {
        accepted: false,
        seq,
        orderId,
        status: 'REJECTED',
        rejectReason: 'INVALID_QTY',
        filledQty: 0,
        remainingQty: node.remainingQty,
        trades: [],
      };
    }

    if (newPrice <= 0 || !Number.isSafeInteger(newPrice)) {
      return {
        accepted: false,
        seq,
        orderId,
        status: 'REJECTED',
        rejectReason: 'INVALID_PRICE',
        filledQty: 0,
        remainingQty: node.remainingQty,
        trades: [],
      };
    }

    // In-place downward quantity modification preserves FIFO time priority
    if (newPrice === node.price && newQty <= node.remainingQty) {
      const delta = node.remainingQty - newQty;
      if (delta > 0) {
        node.remainingQty = newQty;
        node.level!.totalQty -= delta;
        if (node.side === Side.Buy) {
          this.totalBidVolume -= delta;
        } else {
          this.totalAskVolume -= delta;
        }
      }
      return {
        accepted: true,
        seq,
        orderId,
        status: 'MODIFIED',
        filledQty: node.originalQty - node.remainingQty,
        remainingQty: node.remainingQty,
        trades: [],
      };
    }

    const clientId = node.clientId;
    const side = node.side;
    this.cancelOrder(orderId, seq);
    return this.addOrder(
      orderId,
      clientId,
      side,
      OrderType.LIMIT,
      newPrice,
      newQty,
      timestamp,
      seq,
      tradeIdGen,
    );
  }

  getL2Depth(levels = 12): L2Snapshot {
    const bids: L2Level[] = [];
    const asks: L2Level[] = [];

    let cumBid = 0;
    this.bids.iterateDesc(levels, (lvl) => {
      cumBid += lvl.totalQty;
      bids.push({
        price: lvl.price,
        qty: lvl.totalQty,
        cumulativeQty: cumBid,
        orderCount: lvl.orderCount,
      });
    });

    let cumAsk = 0;
    this.asks.iterateAsc(levels, (lvl) => {
      cumAsk += lvl.totalQty;
      asks.push({
        price: lvl.price,
        qty: lvl.totalQty,
        cumulativeQty: cumAsk,
        orderCount: lvl.orderCount,
      });
    });

    const bestBid = bids.length > 0 ? bids[0].price : null;
    const bestAsk = asks.length > 0 ? asks[0].price : null;
    const spread = bestBid !== null && bestAsk !== null ? bestAsk - bestBid : null;
    const midPrice =
      bestBid !== null && bestAsk !== null ? Math.round((bestBid + bestAsk) / 2) : null;
    const spreadBps =
      spread !== null && midPrice !== null && midPrice > 0
        ? Math.round((spread / midPrice) * 10000)
        : null;

    return {
      symbolId: this.spec.id,
      symbol: this.spec.symbol,
      bids,
      asks,
      bestBid,
      bestAsk,
      spread,
      spreadBps,
      midPrice,
      lastPrice: this.lastPrice,
      totalBidVolume: this.totalBidVolume,
      totalAskVolume: this.totalAskVolume,
      bidLevelsCount: this.bids.size,
      askLevelsCount: this.asks.size,
      openOrdersCount: this.orderIndex.size,
      totalVolumeLots: this.totalVolumeLots,
      totalNotionalCents: this.totalNotionalCents,
      tradeCount: this.tradeCount,
    };
  }

  getActiveOrders(clientId?: number, limit = 100): OpenOrderView[] {
    const out: OpenOrderView[] = [];
    for (const node of this.orderIndex.values()) {
      if (clientId !== undefined && node.clientId !== clientId) continue;
      out.push({
        orderId: node.orderId,
        clientId: node.clientId,
        symbolId: this.spec.id,
        symbol: this.spec.symbol,
        side: node.side,
        price: node.price,
        originalQty: node.originalQty,
        remainingQty: node.remainingQty,
        timestamp: node.timestamp,
        seq: node.seq,
      });
      if (out.length >= limit) break;
    }
    out.sort((a, b) => b.orderId - a.orderId);
    return out;
  }

  /**
   * Feeds canonical resting book state (bids descending, asks ascending, FIFO within each level)
   * into a SHA-256 hasher for deterministic WAL crash-recovery verification.
   */
  writeCanonicalState(hasher: crypto.Hash): void {
    hasher.update(
      `M:${this.spec.id}:${this.tradeCount}:${this.totalVolumeLots}:${this.totalNotionalCents}:${this.lastPrice ?? 0}|`,
    );

    const writeLevel = (sideTag: string, level: PriceLevel): void => {
      hasher.update(`${sideTag}@${level.price}:${level.totalQty}:${level.orderCount}[`);
      let curr = level.head;
      while (curr !== null) {
        hasher.update(`${curr.orderId}:${curr.clientId}:${curr.remainingQty},`);
        curr = curr.next;
      }
      hasher.update(']');
    };

    this.bids.iterateDesc(Number.MAX_SAFE_INTEGER, (lvl) => {
      writeLevel('B', lvl);
    });
    this.asks.iterateAsc(Number.MAX_SAFE_INTEGER, (lvl) => {
      writeLevel('A', lvl);
    });
  }

  exportSnapshotState(): BookSnapshotState {
    const orders: SnapshotOrderRecord[] = [];
    const pushLevel = (lvl: PriceLevel): void => {
      let curr = lvl.head;
      while (curr !== null) {
        orders.push({
          orderId: curr.orderId,
          clientId: curr.clientId,
          side: curr.side,
          orderType: curr.orderType,
          price: curr.price,
          originalQty: curr.originalQty,
          remainingQty: curr.remainingQty,
          timestamp: curr.timestamp,
          seq: curr.seq,
        });
        curr = curr.next;
      }
    };

    this.bids.iterateDesc(Number.MAX_SAFE_INTEGER, pushLevel);
    this.asks.iterateAsc(Number.MAX_SAFE_INTEGER, pushLevel);

    return {
      symbolId: this.spec.id,
      tradeCount: this.tradeCount,
      totalVolumeLots: this.totalVolumeLots,
      totalNotionalCents: this.totalNotionalCents,
      lastPrice: this.lastPrice,
      orders,
    };
  }

  restoreSnapshotState(snap: BookSnapshotState): void {
    this.clear();
    this.tradeCount = snap.tradeCount;
    this.totalVolumeLots = snap.totalVolumeLots;
    this.totalNotionalCents = snap.totalNotionalCents;
    this.lastPrice = snap.lastPrice;

    for (const o of snap.orders) {
      const tree = o.side === Side.Buy ? this.bids : this.asks;
      const level = tree.getOrInsert(o.price);
      const node: OrderNode = {
        orderId: o.orderId,
        clientId: o.clientId,
        symbolId: this.spec.id,
        side: o.side,
        orderType: o.orderType,
        price: o.price,
        originalQty: o.originalQty,
        remainingQty: o.remainingQty,
        timestamp: o.timestamp,
        seq: o.seq,
        prev: null,
        next: null,
        level,
      };
      this.appendToLevel(level, node);
      this.orderIndex.set(o.orderId, node);
      if (o.side === Side.Buy) {
        this.totalBidVolume += o.remainingQty;
      } else {
        this.totalAskVolume += o.remainingQty;
      }
    }
  }

  clear(): void {
    this.bids.clear();
    this.asks.clear();
    this.orderIndex.clear();
    this.lastPrice = null;
    this.totalVolumeLots = 0;
    this.totalNotionalCents = 0;
    this.tradeCount = 0;
    this.totalBidVolume = 0;
    this.totalAskVolume = 0;
  }

  private canFillCompletely(side: Side, limitPrice: number, qty: number): boolean {
    const oppTree = side === Side.Buy ? this.asks : this.bids;
    let available = 0;

    if (side === Side.Buy) {
      oppTree.iterateAsc(Number.MAX_SAFE_INTEGER, (level) => {
        if (level.price > limitPrice) return false;
        available += level.totalQty;
        if (available >= qty) return false;
      });
    } else {
      oppTree.iterateDesc(Number.MAX_SAFE_INTEGER, (level) => {
        if (level.price < limitPrice) return false;
        available += level.totalQty;
        if (available >= qty) return false;
      });
    }

    return available >= qty;
  }

  private appendToLevel(level: PriceLevel, node: OrderNode): void {
    node.prev = level.tail;
    node.next = null;
    if (level.tail !== null) {
      level.tail.next = node;
    } else {
      level.head = node;
    }
    level.tail = node;
    level.totalQty += node.remainingQty;
    level.orderCount++;
  }

  private unlinkFromLevel(level: PriceLevel, node: OrderNode): void {
    if (node.prev !== null) {
      node.prev.next = node.next;
    } else {
      level.head = node.next;
    }
    if (node.next !== null) {
      node.next.prev = node.prev;
    } else {
      level.tail = node.prev;
    }
    node.prev = null;
    node.next = null;
    node.level = null;
    level.orderCount--;
  }
}
