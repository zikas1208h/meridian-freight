import { OrderType, Side } from './types.ts';

interface NaiveOrder {
  orderId: number;
  side: Side;
  price: number;
  qty: number;
  seq: number;
}

/**
 * Naive O(N log N) / O(N) array-backed order book used as the baseline in head-to-head
 * benchmarks against the custom RB-Tree + Intrusive DLL + HashMap matching engine.
 */
export class NaiveOrderBook {
  private bids: NaiveOrder[] = [];
  private asks: NaiveOrder[] = [];
  private seq = 0;

  addOrder(
    orderId: number,
    side: Side,
    orderType: OrderType,
    price: number,
    qty: number,
  ): number {
    let remaining = qty;
    let trades = 0;
    const seq = ++this.seq;

    if (side === Side.Buy) {
      while (remaining > 0 && this.asks.length > 0) {
        const bestAsk = this.asks[0];
        if (orderType !== OrderType.MARKET && bestAsk.price > price) break;
        const fill = remaining < bestAsk.qty ? remaining : bestAsk.qty;
        remaining -= fill;
        bestAsk.qty -= fill;
        trades++;
        if (bestAsk.qty === 0) {
          this.asks.shift();
        }
      }
      if (remaining > 0 && orderType === OrderType.LIMIT) {
        this.bids.push({ orderId, side, price, qty: remaining, seq });
        // Re-sort descending by price, ascending by seq (FIFO)
        this.bids.sort((a, b) => (b.price !== a.price ? b.price - a.price : a.seq - b.seq));
      }
    } else {
      while (remaining > 0 && this.bids.length > 0) {
        const bestBid = this.bids[0];
        if (orderType !== OrderType.MARKET && bestBid.price < price) break;
        const fill = remaining < bestBid.qty ? remaining : bestBid.qty;
        remaining -= fill;
        bestBid.qty -= fill;
        trades++;
        if (bestBid.qty === 0) {
          this.bids.shift();
        }
      }
      if (remaining > 0 && orderType === OrderType.LIMIT) {
        this.asks.push({ orderId, side, price, qty: remaining, seq });
        // Re-sort ascending by price, ascending by seq (FIFO)
        this.asks.sort((a, b) => (a.price !== b.price ? a.price - b.price : a.seq - b.seq));
      }
    }

    return trades;
  }

  cancelOrder(orderId: number): boolean {
    let idx = this.bids.findIndex((o) => o.orderId === orderId);
    if (idx !== -1) {
      this.bids.splice(idx, 1);
      return true;
    }
    idx = this.asks.findIndex((o) => o.orderId === orderId);
    if (idx !== -1) {
      this.asks.splice(idx, 1);
      return true;
    }
    return false;
  }

  get openCount(): number {
    return this.bids.length + this.asks.length;
  }
}
