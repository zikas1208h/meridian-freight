export const Side = {
  Buy: 0,
  Sell: 1,
} as const;
export type Side = (typeof Side)[keyof typeof Side];

export const OrderType = {
  LIMIT: 0,
  MARKET: 1,
  IOC: 2,
  FOK: 3,
  POST_ONLY: 4,
} as const;
export type OrderType = (typeof OrderType)[keyof typeof OrderType];

export const CommandType = {
  NEW_ORDER: 1,
  CANCEL_ORDER: 2,
  MODIFY_ORDER: 3,
} as const;
export type CommandType = (typeof CommandType)[keyof typeof CommandType];

export interface MarketSpec {
  id: number;
  symbol: string;
  name: string;
  unit: string;
  origin: string;
  destination: string;
  originCode: string;
  destCode: string;
  distanceKm: number;
  equipment: string;
  originCoord: readonly [number, number]; // [lat, lon]
  destCoord: readonly [number, number];   // [lat, lon]
  waypoints: readonly (readonly [number, number])[]; // highway route [lat, lon]
  basePriceTicks: number;
  tickSize: number;
}

export const MARKETS: readonly MarketSpec[] = [
  {
    id: 0,
    symbol: 'CAI-ALX-40FT',
    name: 'Cairo -> Alexandria Port (40ft Dry Container)',
    unit: 'Truckload',
    origin: 'Cairo Logistics Hub',
    destination: 'Alexandria Port',
    originCode: 'CAI',
    destCode: 'ALX',
    distanceKm: 220,
    equipment: '40ft Dry Container',
    originCoord: [30.0444, 31.2357],
    destCoord: [31.2001, 29.9187],
    waypoints: [
      [30.0444, 31.2357],
      [30.11, 30.88],
      [30.42, 30.35],
      [30.78, 30.02],
      [31.03, 29.84],
      [31.2001, 29.9187],
    ],
    basePriceTicks: 42000, // $420.00 / truckload
    tickSize: 100, // $1.00
  },
  {
    id: 1,
    symbol: 'RUH-JED-RFR',
    name: 'Riyadh -> Jeddah Port (20T Reefer Cold-Chain)',
    unit: 'Reefer',
    origin: 'Riyadh Dry Port',
    destination: 'Jeddah Islamic Port',
    originCode: 'RUH',
    destCode: 'JED',
    distanceKm: 950,
    equipment: '20T Reefer Cold-Chain',
    originCoord: [24.7136, 46.6753],
    destCoord: [21.4858, 39.1925],
    waypoints: [
      [24.7136, 46.6753],
      [24.06, 45.26],
      [23.90, 42.92],
      [22.15, 41.30],
      [21.28, 40.41],
      [21.42, 39.82],
      [21.4858, 39.1925],
    ],
    basePriceTicks: 148000, // $1,480.00 / reefer load
    tickSize: 200, // $2.00
  },
  {
    id: 2,
    symbol: 'DXB-DAM-FLT',
    name: 'Jebel Ali -> Dammam (Heavy Flatbed)',
    unit: 'Flatbed',
    origin: 'Jebel Ali Port',
    destination: 'King Abdulaziz Port',
    originCode: 'DXB',
    destCode: 'DAM',
    distanceKm: 860,
    equipment: 'Heavy Flatbed',
    originCoord: [25.0112, 55.0612],
    destCoord: [26.4207, 50.0888],
    waypoints: [
      [25.0112, 55.0612],
      [24.42, 54.48],
      [24.11, 52.73],
      [24.13, 51.55],
      [24.72, 50.65],
      [25.38, 49.59],
      [26.05, 49.90],
      [26.4207, 50.0888],
    ],
    basePriceTicks: 126000, // $1,260.00 / flatbed load
    tickSize: 200, // $2.00
  },
] as const;

export const MARKET_BY_SYMBOL: ReadonlyMap<string, MarketSpec> = new Map(
  MARKETS.map((m) => [m.symbol, m]),
);

export interface OrderNode {
  orderId: number;
  clientId: number;
  symbolId: number;
  side: Side;
  orderType: OrderType;
  price: number; // integer cents (priceTicks)
  originalQty: number;
  remainingQty: number;
  timestamp: number;
  seq: number;
  prev: OrderNode | null;
  next: OrderNode | null;
  level: PriceLevel | null;
}

export interface PriceLevel {
  price: number;
  totalQty: number;
  orderCount: number;
  head: OrderNode | null;
  tail: OrderNode | null;
}

export interface Trade {
  tradeId: number;
  symbolId: number;
  price: number;
  qty: number;
  aggressorSide: Side;
  makerOrderId: number;
  takerOrderId: number;
  makerClientId: number;
  takerClientId: number;
  timestamp: number;
  seq: number;
}

export type EngineRejectReason =
  | 'INVALID_SYMBOL'
  | 'INVALID_QTY'
  | 'INVALID_PRICE'
  | 'DUPLICATE_ORDER_ID'
  | 'POST_ONLY_WOULD_CROSS'
  | 'FOK_INSUFFICIENT_LIQUIDITY'
  | 'NO_LIQUIDITY'
  | 'ORDER_NOT_FOUND';

export interface OrderResult {
  accepted: boolean;
  seq: number;
  orderId: number;
  status: 'FILLED' | 'PARTIAL' | 'RESTING' | 'CANCELLED' | 'MODIFIED' | 'REJECTED';
  rejectReason?: EngineRejectReason;
  filledQty: number;
  remainingQty: number;
  trades: Trade[];
}

export interface EngineCommand {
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
}

export interface L2Level {
  price: number;
  qty: number;
  cumulativeQty: number;
  orderCount: number;
}

export interface L2Snapshot {
  symbolId: number;
  symbol: string;
  bids: L2Level[];
  asks: L2Level[];
  bestBid: number | null;
  bestAsk: number | null;
  spread: number | null;
  spreadBps: number | null;
  midPrice: number | null;
  lastPrice: number | null;
  totalBidVolume: number;
  totalAskVolume: number;
  bidLevelsCount: number;
  askLevelsCount: number;
  openOrdersCount: number;
  totalVolumeLots: number;
  totalNotionalCents: number;
  tradeCount: number;
}

export interface OpenOrderView {
  orderId: number;
  clientId: number;
  symbolId: number;
  symbol: string;
  side: Side;
  price: number;
  originalQty: number;
  remainingQty: number;
  timestamp: number;
  seq: number;
}

export interface LatencyStats {
  count: number;
  minNs: number;
  maxNs: number;
  meanNs: number;
  p50Ns: number;
  p95Ns: number;
  p99Ns: number;
  p999Ns: number;
  buckets: { label: string; upperUs: number; count: number }[];
}

export interface RingBufferStats {
  capacity: number;
  writeSeq: number;
  walSeq: number;
  matchSeq: number;
  publishSeq: number;
  pendingCount: number;
  highWaterMark: number;
  totalPublished: number;
  backpressureCount: number;
}

export interface WalStats {
  enabled: boolean;
  filePath: string | null;
  recordsWritten: number;
  bytesWritten: number;
  lastSyncMs: number;
  crcVerified: boolean;
  snapshotSeq: number;
  snapshotBytes: number;
  compactionCount: number;
}

export interface EngineTelemetry {
  seq: number;
  tradeId: number;
  totalCommands: number;
  totalTrades: number;
  totalOpenOrders: number;
  ordersPerSec: number;
  tradesPerSec: number;
  uptimeMs: number;
  stateHash: string;
  latency: LatencyStats;
  ringBuffer: RingBufferStats;
  wal: WalStats;
}
