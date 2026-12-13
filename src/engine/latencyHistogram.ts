import type { LatencyStats } from './types.ts';

const BUCKET_BOUNDS_NS: readonly { label: string; upperNs: number; upperUs: number }[] = [
  { label: '≤1µs', upperNs: 1_000, upperUs: 1 },
  { label: '≤2µs', upperNs: 2_000, upperUs: 2 },
  { label: '≤5µs', upperNs: 5_000, upperUs: 5 },
  { label: '≤10µs', upperNs: 10_000, upperUs: 10 },
  { label: '≤25µs', upperNs: 25_000, upperUs: 25 },
  { label: '≤50µs', upperNs: 50_000, upperUs: 50 },
  { label: '≤100µs', upperNs: 100_000, upperUs: 100 },
  { label: '≤250µs', upperNs: 250_000, upperUs: 250 },
  { label: '≤500µs', upperNs: 500_000, upperUs: 500 },
  { label: '≤1ms', upperNs: 1_000_000, upperUs: 1_000 },
  { label: '≤5ms', upperNs: 5_000_000, upperUs: 5_000 },
  { label: '>5ms', upperNs: Number.MAX_SAFE_INTEGER, upperUs: 10_000 },
];

// Fine-grained 1-microsecond linear buckets up to 2000µs (2ms) + coarse tail for exact percentiles
const FINE_SLOTS = 2000;

/**
 * O(1) nanosecond latency histogram with zero dynamic allocations on record().
 */
export class LatencyHistogram {
  private readonly uiBuckets = new Uint32Array(BUCKET_BOUNDS_NS.length);
  private readonly fineBuckets = new Uint32Array(FINE_SLOTS + 1);
  private count = 0;
  private sumNs = 0;
  private minNs = Number.MAX_SAFE_INTEGER;
  private maxNs = 0;

  recordNs(ns: number): void {
    const val = ns < 0 ? 0 : ns;
    this.count++;
    this.sumNs += val;
    if (val < this.minNs) this.minNs = val;
    if (val > this.maxNs) this.maxNs = val;

    const usIdx = Math.floor(val / 1000);
    this.fineBuckets[usIdx < FINE_SLOTS ? usIdx : FINE_SLOTS]++;

    for (let i = 0; i < BUCKET_BOUNDS_NS.length; i++) {
      if (val <= BUCKET_BOUNDS_NS[i].upperNs) {
        this.uiBuckets[i]++;
        break;
      }
    }
  }

  reset(): void {
    this.uiBuckets.fill(0);
    this.fineBuckets.fill(0);
    this.count = 0;
    this.sumNs = 0;
    this.minNs = Number.MAX_SAFE_INTEGER;
    this.maxNs = 0;
  }

  private quantileNs(q: number): number {
    if (this.count === 0) return 0;
    const target = Math.max(1, Math.ceil(this.count * q));
    let cumulative = 0;
    for (let i = 0; i < FINE_SLOTS; i++) {
      cumulative += this.fineBuckets[i];
      if (cumulative >= target) {
        return (i + 1) * 1000;
      }
    }
    return this.maxNs;
  }

  getStats(): LatencyStats {
    if (this.count === 0) {
      return {
        count: 0,
        minNs: 0,
        maxNs: 0,
        meanNs: 0,
        p50Ns: 0,
        p95Ns: 0,
        p99Ns: 0,
        p999Ns: 0,
        buckets: BUCKET_BOUNDS_NS.map((b) => ({
          label: b.label,
          upperUs: b.upperUs,
          count: 0,
        })),
      };
    }

    return {
      count: this.count,
      minNs: this.minNs,
      maxNs: this.maxNs,
      meanNs: Math.round(this.sumNs / this.count),
      p50Ns: this.quantileNs(0.5),
      p95Ns: this.quantileNs(0.95),
      p99Ns: this.quantileNs(0.99),
      p999Ns: this.quantileNs(0.999),
      buckets: BUCKET_BOUNDS_NS.map((b, idx) => ({
        label: b.label,
        upperUs: b.upperUs,
        count: this.uiBuckets[idx],
      })),
    };
  }
}
