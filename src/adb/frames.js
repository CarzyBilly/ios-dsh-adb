// ADB wire framing: a 24-byte little-endian header followed by a payload.

export const A_SYNC = 0x434e5953;
export const A_CNXN = 0x4e584e43;
export const A_OPEN = 0x4e45504f;
export const A_OKAY = 0x59414b4f;
export const A_CLSE = 0x45534c43;
export const A_WRTE = 0x45545257;
export const A_AUTH = 0x48545541;
export const A_STLS = 0x534c5453;

export const AUTH_TOKEN = 1;
export const AUTH_SIGNATURE = 2;
export const AUTH_RSAPUBLICKEY = 3;

export const A_VERSION_MIN = 0x01000000;
export const A_VERSION = 0x01000001; // skips data checksum validation
export const MAX_PAYLOAD = 256 * 1024;
export const TOKEN_SIZE = 20;

const CMD_NAMES = new Map([
  [A_SYNC, 'SYNC'], [A_CNXN, 'CNXN'], [A_OPEN, 'OPEN'], [A_OKAY, 'OKAY'],
  [A_CLSE, 'CLSE'], [A_WRTE, 'WRTE'], [A_AUTH, 'AUTH'], [A_STLS, 'STLS'],
]);

export function checksum(data) {
  let sum = 0;
  for (const b of data) sum = (sum + b) >>> 0;
  return sum;
}

export function encodeFrame(command, arg0, arg1, data = Buffer.alloc(0)) {
  const buf = Buffer.alloc(24 + data.length);
  const magic = (command ^ 0xffffffff) >>> 0;
  buf.writeUInt32LE(command >>> 0, 0);
  buf.writeUInt32LE(arg0 >>> 0, 4);
  buf.writeUInt32LE(arg1 >>> 0, 8);
  buf.writeUInt32LE(data.length, 12);
  buf.writeUInt32LE(checksum(data), 16);
  buf.writeUInt32LE(magic, 20);
  data.copy(buf, 24);
  return buf;
}

export function decodeHeader(header) {
  if (header.length !== 24) throw new Error('header must be 24 bytes');
  const command = header.readUInt32LE(0);
  const arg0 = header.readUInt32LE(4);
  const arg1 = header.readUInt32LE(8);
  const length = header.readUInt32LE(12);
  const crc = header.readUInt32LE(16);
  const magic = header.readUInt32LE(20);
  const expectedMagic = (command ^ 0xffffffff) >>> 0;
  return { command, arg0, arg1, length, checksum: crc, magic, ok: magic === expectedMagic };
}

export function commandName(command) {
  return CMD_NAMES.get(command) || `0x${command.toString(16)}`;
}

/**
 * Buffering packet reader over a duplex stream. Returns frames one at a time.
 */
export class FrameReader {
  constructor(stream) {
    this.stream = stream;
    this.buffer = Buffer.alloc(0);
    this.waiters = [];
    this.error = null;
    this.ended = false;
    stream.on('data', (chunk) => {
      this.buffer = Buffer.concat([this.buffer, chunk]);
      this.pump();
    });
    stream.on('error', (err) => { this.error = err; this.pump(); });
    stream.on('close', () => { this.ended = true; this.pump(); });
  }

  pump() {
    while (this.waiters.length > 0) {
      if (this.buffer.length >= 24) {
        const header = decodeHeader(this.buffer.subarray(0, 24));
        if (!header.ok) {
          this.error = new Error(`bad magic for ${commandName(header.command)}`);
          const w = this.waiters.shift();
          w.reject(this.error);
          continue;
        }
        if (this.buffer.length < 24 + header.length) break; // need more
        const data = Buffer.from(this.buffer.subarray(24, 24 + header.length));
        this.buffer = this.buffer.subarray(24 + header.length);
        const w = this.waiters.shift();
        w.resolve({ ...header, data });
        continue;
      }
      break;
    }
    // Surface terminal conditions to any remaining waiter.
    if (this.error) {
      while (this.waiters.length) this.waiters.shift().reject(this.error);
    } else if (this.ended) {
      while (this.waiters.length) {
        const w = this.waiters.shift();
        const err = new Error('connection closed');
        err.code = 'ECLOSED';
        w.reject(err);
      }
    }
  }

  read() {
    if (this.buffer.length >= 24) {
      const header = decodeHeader(this.buffer.subarray(0, 24));
      if (header.ok && this.buffer.length >= 24 + header.length) {
        const data = Buffer.from(this.buffer.subarray(24, 24 + header.length));
        this.buffer = this.buffer.subarray(24 + header.length);
        return Promise.resolve({ ...header, data });
      }
    }
    return new Promise((resolve, reject) => {
      this.waiters.push({ resolve, reject });
      this.pump();
    });
  }
}
