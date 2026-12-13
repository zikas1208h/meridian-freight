import crypto from 'node:crypto';
import type http from 'node:http';
import type { Duplex } from 'node:stream';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

export class WsClient {
  private readonly socket: Duplex;
  private closed = false;
  private recvBuffer: Buffer = Buffer.alloc(0);
  private readonly onClosed: () => void;

  constructor(socket: Duplex, onClosed: () => void) {
    this.socket = socket;
    this.onClosed = onClosed;

    socket.on('data', (chunk: Buffer) => this.handleIncomingData(chunk));
    socket.on('close', () => this.cleanup());
    socket.on('error', () => this.cleanup());
  }

  get isOpen(): boolean {
    return !this.closed && !this.socket.destroyed && this.socket.writable;
  }

  send(text: string): void {
    if (!this.isOpen) return;
    const payload = Buffer.from(text, 'utf8');
    this.writeFrame(0x1, payload);
  }

  close(code = 1000): void {
    if (this.closed) return;
    const payload = Buffer.allocUnsafe(2);
    payload.writeUInt16BE(code, 0);
    this.writeFrame(0x8, payload);
    this.cleanup();
  }

  private writeFrame(opcode: number, payload: Buffer): void {
    if (!this.isOpen) return;
    const len = payload.length;
    let header: Buffer;

    if (len < 126) {
      header = Buffer.allocUnsafe(2);
      header[0] = 0x80 | (opcode & 0x0f);
      header[1] = len;
    } else if (len < 65536) {
      header = Buffer.allocUnsafe(4);
      header[0] = 0x80 | (opcode & 0x0f);
      header[1] = 126;
      header.writeUInt16BE(len, 2);
    } else {
      header = Buffer.allocUnsafe(10);
      header[0] = 0x80 | (opcode & 0x0f);
      header[1] = 127;
      header.writeBigUInt64BE(BigInt(len), 2);
    }

    try {
      this.socket.write(Buffer.concat([header, payload]));
    } catch {
      this.cleanup();
    }
  }

  private handleIncomingData(chunk: Buffer): void {
    this.recvBuffer =
      this.recvBuffer.length === 0 ? chunk : Buffer.concat([this.recvBuffer, chunk]);

    while (this.recvBuffer.length >= 2) {
      const b0 = this.recvBuffer[0];
      const b1 = this.recvBuffer[1];
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (this.recvBuffer.length < 4) return;
        payloadLen = this.recvBuffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (this.recvBuffer.length < 10) return;
        const bigLen = this.recvBuffer.readBigUInt64BE(2);
        payloadLen = Number(bigLen);
        offset = 10;
      }

      const maskLen = masked ? 4 : 0;
      const totalLen = offset + maskLen + payloadLen;
      if (this.recvBuffer.length < totalLen) return;

      let payload = this.recvBuffer.subarray(offset + maskLen, totalLen);
      if (masked) {
        const maskKey = this.recvBuffer.subarray(offset, offset + 4);
        const unmasked = Buffer.allocUnsafe(payloadLen);
        for (let i = 0; i < payloadLen; i++) {
          unmasked[i] = payload[i] ^ maskKey[i & 3];
        }
        payload = unmasked;
      }

      this.recvBuffer = this.recvBuffer.subarray(totalLen);

      if (opcode === 0x8) {
        // Close frame
        this.writeFrame(0x8, Buffer.alloc(0));
        this.cleanup();
        return;
      } else if (opcode === 0x9) {
        // Ping -> Pong with identical payload
        this.writeFrame(0xA, payload);
      }
    }
  }

  private cleanup(): void {
    if (this.closed) return;
    this.closed = true;
    if (!this.socket.destroyed) {
      this.socket.destroy();
    }
    this.onClosed();
  }
}

/**
 * Zero-dependency RFC 6455 WebSocket Server attached to an existing Node.js http.Server.
 */
export class SimpleWebSocketServer {
  readonly clients = new Set<WsClient>();
  private connectionListeners: ((client: WsClient) => void)[] = [];

  constructor(server: http.Server, wsPath = '/ws') {
    server.on('upgrade', (req, socket, _head) => {
      const urlPath = (req.url ?? '/').split('?')[0];
      if (urlPath !== wsPath) {
        socket.destroy();
        return;
      }

      const key = req.headers['sec-websocket-key'];
      if (typeof key !== 'string' || key.length === 0) {
        socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
        socket.destroy();
        return;
      }

      const acceptKey = crypto
        .createHash('sha1')
        .update(key + WS_GUID)
        .digest('base64');

      if ('setNoDelay' in socket && typeof socket.setNoDelay === 'function') {
        socket.setNoDelay(true);
      }

      socket.write(
        [
          'HTTP/1.1 101 Switching Protocols',
          'Upgrade: websocket',
          'Connection: Upgrade',
          `Sec-WebSocket-Accept: ${acceptKey}`,
          '\r\n',
        ].join('\r\n'),
      );

      const client = new WsClient(socket, () => {
        this.clients.delete(client);
      });
      this.clients.add(client);

      for (const listener of this.connectionListeners) {
        listener(client);
      }
    });
  }

  onConnection(cb: (client: WsClient) => void): void {
    this.connectionListeners.push(cb);
  }

  broadcast(text: string): void {
    for (const client of this.clients) {
      if (client.isOpen) {
        client.send(text);
      }
    }
  }

  close(): void {
    for (const client of this.clients) {
      client.close();
    }
    this.clients.clear();
  }
}
