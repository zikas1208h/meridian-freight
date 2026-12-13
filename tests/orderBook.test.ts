import assert from 'node:assert/strict';
import test from 'node:test';
import { OrderBook, type TradeIdGenerator } from '../src/engine/orderBook.ts';
import { MARKETS, OrderType, Side } from '../src/engine/types.ts';

function makeGen(): TradeIdGenerator {
  let id = 0;
  return {
    nextTradeId: () => ++id,
  };
}

test('OrderBook enforces strict FIFO price-time priority and multi-level sweeps', () => {
  const book = new OrderBook(MARKETS[0]);
  const gen = makeGen();

  // Two asks at 8425000 (FIFO: order 1 before order 2), one ask at 8426000
  book.addOrder(1, 101, Side.Sell, OrderType.LIMIT, 8425000, 5, 1000, 1, gen);
  book.addOrder(2, 102, Side.Sell, OrderType.LIMIT, 8425000, 7, 1001, 2, gen);
  book.addOrder(3, 103, Side.Sell, OrderType.LIMIT, 8426000, 10, 1002, 3, gen);

  // Incoming buy limit for 14 lots at 8426000 should fill #1 (5), #2 (7), and 2 lots of #3
  const res = book.addOrder(4, 201, Side.Buy, OrderType.LIMIT, 8426000, 14, 1003, 4, gen);
  assert.equal(res.accepted, true);
  assert.equal(res.status, 'FILLED');
  assert.equal(res.filledQty, 14);
  assert.equal(res.trades.length, 3);
  assert.equal(res.trades[0].makerOrderId, 1);
  assert.equal(res.trades[0].qty, 5);
  assert.equal(res.trades[0].price, 8425000);
  assert.equal(res.trades[1].makerOrderId, 2);
  assert.equal(res.trades[1].qty, 7);
  assert.equal(res.trades[2].makerOrderId, 3);
  assert.equal(res.trades[2].qty, 2);
  assert.equal(res.trades[2].price, 8426000);

  // Best ask should now be 8426000 with 8 lots remaining
  const snap = book.getL2Depth(5);
  assert.equal(snap.bestAsk, 8426000);
  assert.equal(snap.asks[0].qty, 8);
  assert.equal(snap.bestBid, null);
});

test('OrderBook handles POST_ONLY, FOK, IOC, MARKET, and O(1) cancel correctly', () => {
  const book = new OrderBook(MARKETS[1]);
  const gen = makeGen();

  book.addOrder(10, 101, Side.Sell, OrderType.LIMIT, 542000, 5, 1000, 1, gen);
  book.addOrder(11, 102, Side.Sell, OrderType.LIMIT, 542500, 5, 1001, 2, gen);

  // POST_ONLY crossing best ask must reject without mutating book
  const postReject = book.addOrder(12, 201, Side.Buy, OrderType.POST_ONLY, 542000, 3, 1002, 3, gen);
  assert.equal(postReject.accepted, false);
  assert.equal(postReject.rejectReason, 'POST_ONLY_WOULD_CROSS');
  assert.equal(book.getBestAsk(), 542000);

  // POST_ONLY passive bid rests normally
  const postAccept = book.addOrder(13, 201, Side.Buy, OrderType.POST_ONLY, 541500, 4, 1003, 4, gen);
  assert.equal(postAccept.accepted, true);
  assert.equal(postAccept.status, 'RESTING');

  // FOK asking for 12 lots at 542500 (only 10 available) must reject atomically with 0 trades
  const fokReject = book.addOrder(14, 202, Side.Buy, OrderType.FOK, 542500, 12, 1004, 5, gen);
  assert.equal(fokReject.accepted, false);
  assert.equal(fokReject.rejectReason, 'FOK_INSUFFICIENT_LIQUIDITY');
  assert.equal(fokReject.trades.length, 0);
  assert.equal(book.orderIndex.has(10), true);
  assert.equal(book.orderIndex.has(11), true);

  // FOK asking for 8 lots at 542500 succeeds cleanly
  const fokOk = book.addOrder(15, 202, Side.Buy, OrderType.FOK, 542500, 8, 1005, 6, gen);
  assert.equal(fokOk.accepted, true);
  assert.equal(fokOk.status, 'FILLED');
  assert.equal(fokOk.filledQty, 8);

  // IOC buys remaining 2 lots at 542500 out of requested 6, cancels rest
  const iocRes = book.addOrder(16, 203, Side.Buy, OrderType.IOC, 543000, 6, 1006, 7, gen);
  assert.equal(iocRes.accepted, true);
  assert.equal(iocRes.status, 'PARTIAL');
  assert.equal(iocRes.filledQty, 2);
  assert.equal(iocRes.remainingQty, 0);
  assert.equal(book.getBestAsk(), null);

  // MARKET buy with empty ask book rejects cleanly
  const mktReject = book.addOrder(17, 204, Side.Buy, OrderType.MARKET, 0, 5, 1007, 8, gen);
  assert.equal(mktReject.accepted, false);
  assert.equal(mktReject.rejectReason, 'NO_LIQUIDITY');

  // O(1) cancel resting bid #13
  const cancelRes = book.cancelOrder(13, 9);
  assert.equal(cancelRes.accepted, true);
  assert.equal(cancelRes.status, 'CANCELLED');
  assert.equal(book.getBestBid(), null);
  assert.equal(book.orderIndex.size, 0);
});

test('OrderBook modifyOrder preserves FIFO on qty reduction and resets priority on price/increase change', () => {
  const book = new OrderBook(MARKETS[2]);
  const gen = makeGen();

  book.addOrder(1, 101, Side.Buy, OrderType.LIMIT, 618000, 10, 1000, 1, gen);
  book.addOrder(2, 102, Side.Buy, OrderType.LIMIT, 618000, 10, 1001, 2, gen);

  // Reduce order 1 qty from 10 to 4 at same price -> should stay AHEAD of order 2 in FIFO
  const modReduce = book.modifyOrder(1, 618000, 4, 1002, 3, gen);
  assert.equal(modReduce.accepted, true);
  assert.equal(modReduce.status, 'MODIFIED');

  // Sell 5 lots -> must fill all 4 of order #1 first, then 1 of order #2
  const sellRes = book.addOrder(3, 201, Side.Sell, OrderType.IOC, 618000, 5, 1003, 4, gen);
  assert.equal(sellRes.trades.length, 2);
  assert.equal(sellRes.trades[0].makerOrderId, 1);
  assert.equal(sellRes.trades[0].qty, 4);
  assert.equal(sellRes.trades[1].makerOrderId, 2);
  assert.equal(sellRes.trades[1].qty, 1);

  // Increase order #2 qty from 9 to 15 -> loses FIFO priority behind newly added order #4
  book.addOrder(4, 103, Side.Buy, OrderType.LIMIT, 618000, 5, 1004, 5, gen);
  book.modifyOrder(2, 618000, 15, 1005, 6, gen);

  const sellRes2 = book.addOrder(5, 202, Side.Sell, OrderType.IOC, 618000, 6, 1006, 7, gen);
  assert.equal(sellRes2.trades[0].makerOrderId, 4);
  assert.equal(sellRes2.trades[0].qty, 5);
  assert.equal(sellRes2.trades[1].makerOrderId, 2);
  assert.equal(sellRes2.trades[1].qty, 1);
});
