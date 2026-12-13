import assert from 'node:assert/strict';
import test from 'node:test';
import { DisruptorRingBuffer } from '../src/engine/ringBuffer.ts';
import { CommandType, OrderType, Side } from '../src/engine/types.ts';

test('DisruptorRingBuffer enforces WAL -> Match -> Publish barriers and handles wrap-around epochs', () => {
  const rb = new DisruptorRingBuffer(16);

  // Fill to capacity (16) and verify 17th triggers backpressure
  for (let i = 1; i <= 16; i++) {
    const slot = rb.tryPublish(
      i,
      CommandType.NEW_ORDER,
      1000 + i,
      i,
      100,
      0,
      Side.Buy,
      OrderType.LIMIT,
      50000,
      5,
    );
    assert.ok(slot !== null);
  }

  const overflow = rb.tryPublish(
    17,
    CommandType.NEW_ORDER,
    1017,
    17,
    100,
    0,
    Side.Buy,
    OrderType.LIMIT,
    50000,
    5,
  );
  assert.equal(overflow, null);
  assert.equal(rb.getStats().backpressureCount, 1);

  // Match barrier cannot advance before WAL barrier
  const matchBeforeWal = rb.drainMatch(() => {});
  assert.equal(matchBeforeWal, 0);

  // Drain WAL -> Match -> Publish across multiple wrap-around cycles
  const walOrder: number[] = [];
  const matchOrder: number[] = [];
  const pubOrder: number[] = [];

  assert.equal(rb.drainWal((s) => walOrder.push(s.seq)), 16);
  assert.equal(rb.drainMatch((s) => matchOrder.push(s.seq)), 16);
  assert.equal(rb.drainPublish((s) => pubOrder.push(s.seq)), 16);

  // Now publish 40 more items in chunks to wrap around capacity=16 multiple times
  for (let round = 0; round < 5; round++) {
    for (let k = 0; k < 8; k++) {
      const seq = 17 + round * 8 + k;
      const slot = rb.tryPublish(
        seq,
        CommandType.NEW_ORDER,
        2000 + seq,
        seq,
        101,
        1,
        Side.Sell,
        OrderType.LIMIT,
        542000,
        3,
      );
      assert.ok(slot !== null);
    }
    rb.drainWal((s) => walOrder.push(s.seq));
    rb.drainMatch((s) => matchOrder.push(s.seq));
    rb.drainPublish((s) => pubOrder.push(s.seq));
  }

  assert.equal(walOrder.length, 56);
  assert.deepEqual(walOrder, matchOrder);
  assert.deepEqual(matchOrder, pubOrder);
  assert.equal(rb.getStats().pendingCount, 0);
  assert.equal(rb.getStats().highWaterMark, 16);
});
