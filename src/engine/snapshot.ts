import fs from 'node:fs';
import path from 'node:path';
import type { OrderType, Side } from './types.ts';
import { crc32 } from './wal.ts';

const SNAP_MAGIC = 0x4d534e50; // "MSNP"
const SNAP_VERSION = 1;
const HEADER_BYTES = 16; // magic(4) + version(2) + reserved(2) + payloadLen(4) + crc32(4)

export interface SnapshotOrderRecord {
  orderId: number;
  clientId: number;
  side: Side;
  orderType: OrderType;
  price: number;
  originalQty: number;
  remainingQty: number;
  timestamp: number;
  seq: number;
}

export interface BookSnapshotState {
  symbolId: number;
  tradeCount: number;
  totalVolumeLots: number;
  totalNotionalCents: number;
  lastPrice: number | null;
  orders: SnapshotOrderRecord[];
}

export interface EngineSnapshotPayload {
  seq: number;
  tradeSeq: number;
  nextAutoOrderId: number;
  totalCommands: number;
  totalTrades: number;
  books: BookSnapshotState[];
}

export interface SnapshotReadResult {
  snapshot: EngineSnapshotPayload;
  bytes: number;
  durationMs: number;
}

/**
 * Atomic Binary Snapshot writer/reader with IEEE 802.3 CRC32 verification.
 * Writes to `<path>.tmp`, fsyncs, and atomically renames over `<path>` so a SIGKILL
 * mid-write never corrupts the previous checkpoint.
 */
export class BinarySnapshot {
  static writeAtomic(filePath: string, payload: EngineSnapshotPayload): number {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });

    let totalOrders = 0;
    for (const b of payload.books) {
      totalOrders += b.orders.length;
    }

    // Engine header: 8*5 + 2 = 42 bytes
    // Per book header: 2 + 4 + 8 + 8 + 8 + 4 = 34 bytes
    // Per order: 4 + 4 + 1 + 1 + 8 + 4 + 4 + 8 + 8 = 42 bytes
    const payloadLen = 42 + payload.books.length * 34 + totalOrders * 42;
    const buf = Buffer.allocUnsafe(HEADER_BYTES + payloadLen);

    let p = HEADER_BYTES;
    buf.writeBigUInt64LE(BigInt(payload.seq), p); p += 8;
    buf.writeBigUInt64LE(BigInt(payload.tradeSeq), p); p += 8;
    buf.writeBigUInt64LE(BigInt(payload.nextAutoOrderId), p); p += 8;
    buf.writeBigUInt64LE(BigInt(payload.totalCommands), p); p += 8;
    buf.writeBigUInt64LE(BigInt(payload.totalTrades), p); p += 8;
    buf.writeUInt16LE(payload.books.length, p); p += 2;

    for (const book of payload.books) {
      buf.writeUInt16LE(book.symbolId, p); p += 2;
      buf.writeUInt32LE(book.tradeCount >>> 0, p); p += 4;
      buf.writeBigUInt64LE(BigInt(book.totalVolumeLots), p); p += 8;
      buf.writeBigUInt64LE(BigInt(book.totalNotionalCents), p); p += 8;
      buf.writeBigInt64LE(BigInt(book.lastPrice ?? -1), p); p += 8;
      buf.writeUInt32LE(book.orders.length >>> 0, p); p += 4;

      for (const ord of book.orders) {
        buf.writeUInt32LE(ord.orderId >>> 0, p); p += 4;
        buf.writeUInt32LE(ord.clientId >>> 0, p); p += 4;
        buf.writeUInt8(ord.side & 0xff, p); p += 1;
        buf.writeUInt8(ord.orderType & 0xff, p); p += 1;
        buf.writeBigUInt64LE(BigInt(ord.price), p); p += 8;
        buf.writeUInt32LE(ord.originalQty >>> 0, p); p += 4;
        buf.writeUInt32LE(ord.remainingQty >>> 0, p); p += 4;
        buf.writeBigUInt64LE(BigInt(ord.timestamp), p); p += 8;
        buf.writeBigUInt64LE(BigInt(ord.seq), p); p += 8;
      }
    }

    const checksum = crc32(buf, HEADER_BYTES, payloadLen);
    buf.writeUInt32BE(SNAP_MAGIC, 0);
    buf.writeUInt16BE(SNAP_VERSION, 4);
    buf.writeUInt16BE(0, 6);
    buf.writeUInt32BE(payloadLen >>> 0, 8);
    buf.writeUInt32BE(checksum, 12);

    const tmpPath = `${filePath}.tmp`;
    const fd = fs.openSync(tmpPath, 'w');
    try {
      let off = 0;
      while (off < buf.length) {
        off += fs.writeSync(fd, buf, off, buf.length - off);
      }
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmpPath, filePath);
    return buf.length;
  }

  static read(filePath: string): SnapshotReadResult | null {
    const t0 = performance.now();
    if (!fs.existsSync(filePath)) return null;

    const buf = fs.readFileSync(filePath);
    if (buf.length < HEADER_BYTES) return null;

    const magic = buf.readUInt32BE(0);
    const version = buf.readUInt16BE(4);
    const payloadLen = buf.readUInt32BE(8);
    const expectedCrc = buf.readUInt32BE(12);

    if (magic !== SNAP_MAGIC || version !== SNAP_VERSION) return null;
    if (HEADER_BYTES + payloadLen > buf.length) return null;

    const actualCrc = crc32(buf, HEADER_BYTES, payloadLen);
    if (actualCrc !== expectedCrc) return null;

    let p = HEADER_BYTES;
    const seq = Number(buf.readBigUInt64LE(p)); p += 8;
    const tradeSeq = Number(buf.readBigUInt64LE(p)); p += 8;
    const nextAutoOrderId = Number(buf.readBigUInt64LE(p)); p += 8;
    const totalCommands = Number(buf.readBigUInt64LE(p)); p += 8;
    const totalTrades = Number(buf.readBigUInt64LE(p)); p += 8;
    const bookCount = buf.readUInt16LE(p); p += 2;

    const books: BookSnapshotState[] = [];
    for (let b = 0; b < bookCount; b++) {
      const symbolId = buf.readUInt16LE(p); p += 2;
      const tradeCount = buf.readUInt32LE(p); p += 4;
      const totalVolumeLots = Number(buf.readBigUInt64LE(p)); p += 8;
      const totalNotionalCents = Number(buf.readBigUInt64LE(p)); p += 8;
      const lastPriceRaw = Number(buf.readBigInt64LE(p)); p += 8;
      const orderCount = buf.readUInt32LE(p); p += 4;

      const orders: SnapshotOrderRecord[] = new Array(orderCount);
      for (let i = 0; i < orderCount; i++) {
        const orderId = buf.readUInt32LE(p); p += 4;
        const clientId = buf.readUInt32LE(p); p += 4;
        const side = buf.readUInt8(p) as Side; p += 1;
        const orderType = buf.readUInt8(p) as OrderType; p += 1;
        const price = Number(buf.readBigUInt64LE(p)); p += 8;
        const originalQty = buf.readUInt32LE(p); p += 4;
        const remainingQty = buf.readUInt32LE(p); p += 4;
        const timestamp = Number(buf.readBigUInt64LE(p)); p += 8;
        const ordSeq = Number(buf.readBigUInt64LE(p)); p += 8;
        orders[i] = {
          orderId,
          clientId,
          side,
          orderType,
          price,
          originalQty,
          remainingQty,
          timestamp,
          seq: ordSeq,
        };
      }

      books.push({
        symbolId,
        tradeCount,
        totalVolumeLots,
        totalNotionalCents,
        lastPrice: lastPriceRaw >= 0 ? lastPriceRaw : null,
        orders,
      });
    }

    return {
      snapshot: {
        seq,
        tradeSeq,
        nextAutoOrderId,
        totalCommands,
        totalTrades,
        books,
      },
      bytes: buf.length,
      durationMs: Number(Math.max(0.001, performance.now() - t0).toFixed(3)),
    };
  }
}
