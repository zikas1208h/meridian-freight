import assert from 'node:assert/strict';
import test from 'node:test';
import { PriceTree } from '../src/engine/priceTree.ts';

function createRng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

test('PriceTree maintains Red-Black invariants, min/max cache, and sorted iteration across 50,000 randomized ops', () => {
  const tree = new PriceTree();
  const refPrices = new Set<number>();
  const rand = createRng(424242);

  for (let i = 0; i < 50_000; i++) {
    const price = 1000 + Math.floor(rand() * 2000);
    const op = rand();

    if (op < 0.6) {
      const lvl = tree.getOrInsert(price);
      lvl.totalQty += 1;
      refPrices.add(price);
    } else if (op < 0.9) {
      const deleted = tree.deletePrice(price);
      const existed = refPrices.delete(price);
      assert.equal(deleted, existed);
    } else {
      const found = tree.find(price);
      assert.equal(found !== null, refPrices.has(price));
    }

    // Periodically run full Red-Black structural invariant check
    if (i % 500 === 0 || i === 49_999) {
      const check = tree.verifyInvariants();
      assert.equal(check.valid, true, check.error);
      assert.equal(tree.size, refPrices.size);

      if (refPrices.size > 0) {
        let expectedMin = Infinity;
        let expectedMax = -Infinity;
        for (const p of refPrices) {
          if (p < expectedMin) expectedMin = p;
          if (p > expectedMax) expectedMax = p;
        }
        assert.equal(tree.getBestMin()?.price, expectedMin);
        assert.equal(tree.getBestMax()?.price, expectedMax);
      } else {
        assert.equal(tree.getBestMin(), null);
        assert.equal(tree.getBestMax(), null);
      }
    }
  }

  // Verify ascending and descending iteration match sorted reference set
  const asc: number[] = [];
  tree.iterateAsc(Number.MAX_SAFE_INTEGER, (lvl) => {
    asc.push(lvl.price);
  });
  const desc: number[] = [];
  tree.iterateDesc(Number.MAX_SAFE_INTEGER, (lvl) => {
    desc.push(lvl.price);
  });

  const expectedAsc = Array.from(refPrices).sort((a, b) => a - b);
  const expectedDesc = [...expectedAsc].reverse();
  assert.deepEqual(asc, expectedAsc);
  assert.deepEqual(desc, expectedDesc);
});
