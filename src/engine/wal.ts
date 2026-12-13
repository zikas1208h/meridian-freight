import fs from 'node:fs';
import path from 'node:path';
import {
  CommandType,
  OrderType,
  Side,
  type EngineCommand,
  type WalStats,
} from './types.ts';

const WAL_MAGIC = 0x4d45; // "ME"
const HEADER_BYTES = 9; // magic(2) + cmdType(1) + payloadLen(2) + crc32(4)
const PAYLOAD_BYTES = 39; // seq(8) + timestamp(8) + orderId(4) + clientId(4) + symbolId(1) + side(1) + orderType(1) + price(8) + qty(4)
export const WAL_RECORD_BYTES = HEADER_BYTES + PAYLOAD_BYTES; // 48 bytes fixed binary record

// Precomputed IEEE 802.3 CRC32 lookup table
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[i] = c >>> 0;
}

export function crc32(buf: Buffer, offset = 0, length = buf.length - offset): number {
  let crc = 0xffffffff;
  const end = offset + length;
  for (let i = offset; i < end; i++) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export interface WalReplayResult {
  replayedCount: number;
  totalBytes: number;
  corruptedTailBytes: number;
  durationMs: number;
  throughputPerSec: number;
  crcVerified: boolean;
  usedSnapshot?: boolean;
  snapshotSeq?: number;
}

/**
 * Append-only binary Write-Ahead Log with per-record IEEE 802.3 CRC32 checksums.
 * Fixed 44-byte binary framing enables deterministic crash replay and torn-write detection.
 */
export class BinaryWAL {
  readonly filePath: string;
  private fd: number;
  private recordsWritten = 0;
  private bytesWritten = 0;
  private lastSyncMs = 0;
  private readonly singleRecordBuf = Buffer.allocUnsafe(WAL_RECORD_BYTES);
  private batchBuf = Buffer.allocUnsafe(WAL_RECORD_BYTES * 4096);
  private readonly syncOnWrite: boolean;

  constructor(filePath: string, options?: { syncOnWrite?: boolean }) {
    this.filePath = filePath;
    this.syncOnWrite = options?.syncOnWrite ?? false;
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    this.fd = fs.openSync(filePath, 'a+');
    const stat = fs.fstatSync(this.fd);
    this.bytesWritten = stat.size;
    this.recordsWritten = Math.floor(stat.size / WAL_RECORD_BYTES);
  }

  private encodeInto(buf: Buffer, offset: number, cmd: EngineCommand): void {
    buf.writeUInt16BE(WAL_MAGIC, offset);
    buf.writeUInt8(cmd.cmdType, offset + 2);
    buf.writeUInt16BE(PAYLOAD_BYTES, offset + 3);

    const pOff = offset + HEADER_BYTES;
    buf.writeBigUInt64LE(BigInt(cmd.seq), pOff);
    buf.writeBigUInt64LE(BigInt(cmd.timestamp), pOff + 8);
    buf.writeUInt32LE(cmd.orderId >>> 0, pOff + 16);
    buf.writeUInt32LE(cmd.clientId >>> 0, pOff + 20);
    buf.writeUInt8(cmd.symbolId & 0xff, pOff + 24);
    buf.writeUInt8(cmd.side & 0xff, pOff + 25);
    buf.writeUInt8(cmd.orderType & 0xff, pOff + 26);
    buf.writeBigUInt64LE(BigInt(cmd.price), pOff + 27);
    buf.writeUInt32LE(cmd.qty >>> 0, pOff + 35);

    const checksum = crc32(buf, pOff, PAYLOAD_BYTES);
    buf.writeUInt32BE(checksum, offset + 5);
  }

  appendSync(cmd: EngineCommand): void {
    this.encodeInto(this.singleRecordBuf, 0, cmd);
    const written = fs.writeSync(this.fd, this.singleRecordBuf, 0, WAL_RECORD_BYTES);
    if (this.syncOnWrite) {
      const t0 = performance.now();
      fs.fsyncSync(this.fd);
      this.lastSyncMs = performance.now() - t0;
    }
    this.recordsWritten++;
    this.bytesWritten += written;
  }

  appendBatchSync(commands: readonly EngineCommand[], forceFsync = false): void {
    if (commands.length === 0) return;
    const needed = commands.length * WAL_RECORD_BYTES;
    if (needed > this.batchBuf.length) {
      this.batchBuf = Buffer.allocUnsafe(needed);
    }

    for (let i = 0; i < commands.length; i++) {
      this.encodeInto(this.batchBuf, i * WAL_RECORD_BYTES, commands[i]);
    }

    const t0 = performance.now();
    let offset = 0;
    while (offset < needed) {
      offset += fs.writeSync(this.fd, this.batchBuf, offset, needed - offset);
    }
    if (forceFsync || this.syncOnWrite) {
      fs.fsyncSync(this.fd);
    }
    this.lastSyncMs = performance.now() - t0;
    this.recordsWritten += commands.length;
    this.bytesWritten += needed;
  }

  flushSync(): void {
    const t0 = performance.now();
    fs.fsyncSync(this.fd);
    this.lastSyncMs = performance.now() - t0;
  }

  truncateSync(): void {
    if (this.fd < 0) return;
    const t0 = performance.now();
    // Windows rejects ftruncateSync on O_APPEND ('a+') descriptors with EPERM,
    // so close -> truncateSync -> reopen 'a+' safely across Windows & POSIX.
    fs.closeSync(this.fd);
    fs.truncateSync(this.filePath, 0);
    this.fd = fs.openSync(this.filePath, 'a+');
    this.recordsWritten = 0;
    this.bytesWritten = 0;
    this.lastSyncMs = performance.now() - t0;
  }

  close(): void {
    if (this.fd >= 0) {
      try {
        fs.fsyncSync(this.fd);
      } catch {
        // ignore if already closed
      }
      fs.closeSync(this.fd);
      this.fd = -1;
    }
  }

  getStats(): WalStats {
    return {
      enabled: true,
      filePath: this.filePath,
      recordsWritten: this.recordsWritten,
      bytesWritten: this.bytesWritten,
      lastSyncMs: Number(this.lastSyncMs.toFixed(3)),
      crcVerified: true,
      snapshotSeq: 0,
      snapshotBytes: 0,
      compactionCount: 0,
    };
  }

  /**
   * Replays all valid CRC32-verified records from a binary WAL file.
   * Stops cleanly if a partial/corrupted tail record (torn write) is encountered.
   * When minSeqExclusive is supplied (snapshot checkpoint), skips already-snapshotted records.
   */
  static replay(
    filePath: string,
    onRecord: (cmd: EngineCommand) => void,
    options?: { minSeqExclusive?: number },
  ): WalReplayResult {
    const t0 = performance.now();
    if (!fs.existsSync(filePath)) {
      return {
        replayedCount: 0,
        totalBytes: 0,
        corruptedTailBytes: 0,
        durationMs: 0,
        throughputPerSec: 0,
        crcVerified: true,
      };
    }

    const buf = fs.readFileSync(filePath);
    const totalBytes = buf.length;
    let offset = 0;
    let replayedCount = 0;
    let corruptedTailBytes = 0;

    const cmd: EngineCommand = {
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
    };

    while (offset + HEADER_BYTES <= totalBytes) {
      const magic = buf.readUInt16BE(offset);
      const cmdType = buf.readUInt8(offset + 2) as CommandType;
      const payloadLen = buf.readUInt16BE(offset + 3);
      const expectedCrc = buf.readUInt32BE(offset + 5);

      if (magic !== WAL_MAGIC || payloadLen !== PAYLOAD_BYTES) {
        corruptedTailBytes = totalBytes - offset;
        break;
      }

      const recordEnd = offset + HEADER_BYTES + payloadLen;
      if (recordEnd > totalBytes) {
        corruptedTailBytes = totalBytes - offset;
        break;
      }

      const pOff = offset + HEADER_BYTES;
      const actualCrc = crc32(buf, pOff, payloadLen);
      if (actualCrc !== expectedCrc) {
        corruptedTailBytes = totalBytes - offset;
        break;
      }

      cmd.seq = Number(buf.readBigUInt64LE(pOff));
      cmd.timestamp = Number(buf.readBigUInt64LE(pOff + 8));
      cmd.orderId = buf.readUInt32LE(pOff + 16);
      cmd.clientId = buf.readUInt32LE(pOff + 20);
      cmd.symbolId = buf.readUInt8(pOff + 24);
      cmd.side = buf.readUInt8(pOff + 25) as Side;
      cmd.orderType = buf.readUInt8(pOff + 26) as OrderType;
      cmd.price = Number(buf.readBigUInt64LE(pOff + 27));
      cmd.qty = buf.readUInt32LE(pOff + 35);
      cmd.cmdType = cmdType;

      if (options?.minSeqExclusive === undefined || cmd.seq > options.minSeqExclusive) {
        onRecord(cmd);
        replayedCount++;
      }
      offset = recordEnd;
    }

    if (offset < totalBytes && corruptedTailBytes === 0) {
      corruptedTailBytes = totalBytes - offset;
    }

    const durationMs = Math.max(0.001, performance.now() - t0);
    const throughputPerSec = Math.round((replayedCount / durationMs) * 1000);

    return {
      replayedCount,
      totalBytes,
      corruptedTailBytes,
      durationMs: Number(durationMs.toFixed(3)),
      throughputPerSec,
      crcVerified: true,
    };
  }
}
