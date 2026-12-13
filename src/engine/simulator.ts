import { MatchingEngine } from './matchingEngine.ts';
import {
  CommandType,
  MARKETS,
  OrderType,
  Side,
  type EngineCommand,
} from './types.ts';

/**
 * Freight Fleet & Shipper Load Spot-Market Simulator.
 * Client IDs 1001..1010 represent Shipper Dispatch Desks (load bids);
 * Client IDs 1011..1020 represent Carrier Fleets (truck asks);
 * Interactive user desk orders use clientId 9001+.
 */
export class MarketSimulator {
  private readonly engine: MatchingEngine;
  private enabled = false;
  private timer: NodeJS.Timeout | null = null;
  private fairPrices: number[];
  private mmOrderIds: number[][] = MARKETS.map(() => []);

  constructor(engine: MatchingEngine) {
    this.engine = engine;
    this.fairPrices = MARKETS.map((m) => m.basePriceTicks);
  }

  get isEnabled(): boolean {
    return this.enabled;
  }

  /**
   * Seeds deep realistic L2 liquidity across all 3 wholesale commodity contracts.
   */
  seedInitialBooks(levelsPerSide = 14): void {
    const now = Date.now();
    const commands: EngineCommand[] = [];

    for (const market of MARKETS) {
      const fair = this.fairPrices[market.id];
      const tick = market.tickSize;
      for (let lvl = 1; lvl <= levelsPerSide; lvl++) {
        // 2 resting orders per level for realistic orderCount & FIFO depth
        for (let k = 0; k < 2; k++) {
          const bidPrice = fair - lvl * tick;
          const bidQty = Math.max(2, Math.round(18 - lvl * 0.8 + ((lvl + k) % 5) * 3));
          const bidId = this.engine.allocateOrderId();
          commands.push({
            seq: 0,
            cmdType: CommandType.NEW_ORDER,
            timestamp: now,
            orderId: bidId,
            clientId: 1001 + ((lvl + k) % 10),
            symbolId: market.id,
            side: Side.Buy,
            orderType: OrderType.LIMIT,
            price: bidPrice,
            qty: bidQty,
          });
          this.mmOrderIds[market.id].push(bidId);

          const askPrice = fair + lvl * tick;
          const askQty = Math.max(2, Math.round(18 - lvl * 0.8 + ((lvl + k + 1) % 5) * 3));
          const askId = this.engine.allocateOrderId();
          commands.push({
            seq: 0,
            cmdType: CommandType.NEW_ORDER,
            timestamp: now,
            orderId: askId,
            clientId: 1011 + ((lvl + k) % 10),
            symbolId: market.id,
            side: Side.Sell,
            orderType: OrderType.LIMIT,
            price: askPrice,
            qty: askQty,
          });
          this.mmOrderIds[market.id].push(askId);
        }
      }
    }

    this.engine.processBatch(commands, { forceFsync: true });
  }

  start(intervalMs = 90): void {
    if (this.enabled) return;
    this.enabled = true;
    this.timer = setInterval(() => this.tick(), intervalMs);
  }

  stop(): void {
    this.enabled = false;
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private tick(): void {
    if (!this.enabled) return;

    // Generate 3-6 realistic institutional events per 90ms tick (~45-65 orders/sec live stream)
    const actions = 3 + Math.floor(Math.random() * 4);
    for (let i = 0; i < actions; i++) {
      const symbolId = Math.floor(Math.random() * MARKETS.length);
      const spec = MARKETS[symbolId];
      const book = this.engine.books[symbolId];

      // Mean-reverting random walk around base fair price
      const drift = (spec.basePriceTicks - this.fairPrices[symbolId]) * 0.02;
      const shock = (Math.random() - 0.5) * spec.tickSize * 2.4;
      this.fairPrices[symbolId] =
        Math.round((this.fairPrices[symbolId] + drift + shock) / spec.tickSize) * spec.tickSize;

      const fair = this.fairPrices[symbolId];
      const roll = Math.random();

      if (roll < 0.22 && book.orderIndex.size > 40) {
        // Cancel an old simulator quote (never cancel user clientId >= 9000)
        const tracked = this.mmOrderIds[symbolId];
        if (tracked.length > 0) {
          const idx = Math.floor(Math.random() * Math.min(tracked.length, 30));
          const oid = tracked[idx];
          tracked.splice(idx, 1);
          if (book.orderIndex.has(oid)) {
            this.engine.cancelOrder(symbolId, oid, 1001);
          }
        }
      } else if (roll < 0.44) {
        // Aggressive crossing IOC or Limit order that creates live trades on the tape
        const side = Math.random() < 0.5 ? Side.Buy : Side.Sell;
        const bestAsk = book.getBestAsk();
        const bestBid = book.getBestBid();
        const price =
          side === Side.Buy
            ? (bestAsk ?? fair + spec.tickSize) + spec.tickSize * Math.floor(Math.random() * 2)
            : (bestBid ?? fair - spec.tickSize) - spec.tickSize * Math.floor(Math.random() * 2);
        const qty = 1 + Math.floor(Math.random() * 8);
        this.engine.submitNewOrder({
          clientId: 1001 + Math.floor(Math.random() * 20),
          symbolId,
          side,
          orderType: OrderType.IOC,
          price: Math.max(spec.tickSize, price),
          qty,
        });
      } else {
        // Passive liquidity quote around fair value
        const side = Math.random() < 0.5 ? Side.Buy : Side.Sell;
        const offsetLevels = 1 + Math.floor(Math.random() * 12);
        const price =
          side === Side.Buy
            ? fair - offsetLevels * spec.tickSize
            : fair + offsetLevels * spec.tickSize;
        const qty = 2 + Math.floor(Math.random() * 18);
        const res = this.engine.submitNewOrder({
          clientId: 1001 + Math.floor(Math.random() * 20),
          symbolId,
          side,
          orderType: OrderType.LIMIT,
          price: Math.max(spec.tickSize, price),
          qty,
        });
        if (res.accepted && res.remainingQty > 0) {
          this.mmOrderIds[symbolId].push(res.orderId);
          if (this.mmOrderIds[symbolId].length > 180) {
            this.mmOrderIds[symbolId].shift();
          }
        }
      }
    }
  }
}
