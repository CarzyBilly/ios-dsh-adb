// adb sync protocol (file push/pull/stat), v1 flavour.
//
// One sync stream per operation: a real device (Android 6 Mi Box tested) stops
// serving the stream after a completed SEND, so reusing a stream deadlocks.

const MAX_DATA = 64 * 1024;

class SyncReader {
  constructor(stream) {
    this.stream = stream;
    this.buf = Buffer.alloc(0);
  }

  async fill(n) {
    while (this.buf.length < n) {
      const chunk = await this.stream.read();
      if (chunk === null) throw new Error('sync stream closed');
      this.buf = Buffer.concat([this.buf, chunk]);
    }
    const out = this.buf.subarray(0, n);
    this.buf = this.buf.subarray(n);
    return out;
  }

  async status() {
    const head = await this.fill(8);
    const id = head.toString('latin1', 0, 4);
    const len = head.readUInt32LE(4);
    const message = len > 0 ? await this.fill(len) : Buffer.alloc(0);
    return { id, message };
  }
}

function sendHeader(stream, id, payload = Buffer.alloc(0)) {
  const head = Buffer.alloc(8);
  head.write(id, 0, 4, 'latin1');
  head.writeUInt32LE(payload.length, 4);
  return stream.write(Buffer.concat([head, payload]));
}

export class SyncClient {
  constructor(client) {
    this.client = client;
  }

  static async open(client) {
    return new SyncClient(client);
  }

  async _withStream(fn) {
    const stream = await this.client.open('sync:');
    const reader = new SyncReader(stream);
    try {
      return await fn(stream, reader);
    } finally {
      await stream.close();
    }
  }

  async push(remotePath, mode, data) {
    return this._withStream(async (stream, reader) => {
      const header = Buffer.from(`${remotePath},${mode}`, 'latin1');
      // v1 sends no acknowledgement for SEND: the device goes straight to
      // reading DATA frames. Waiting for one here deadlocks the transfer.
      await sendHeader(stream, 'SEND', header);
      let offset = 0;
      while (offset < data.length) {
        const chunk = data.subarray(offset, offset + MAX_DATA);
        await sendHeader(stream, 'DATA', chunk);
        offset += chunk.length;
      }
      // DONE is 8 bytes: the id plus the mtime, carried in the length field.
      await sendHeader(stream, 'DONE');
      const final = await reader.status();
      if (final.id !== 'OKAY') {
        throw new Error(`push ${remotePath} failed: ${final.id} ${final.message.toString()}`);
      }
      return { path: remotePath, bytes: data.length };
    });
  }

  async pull(remotePath) {
    return this._withStream(async (stream, reader) => {
      await sendHeader(stream, 'RECV', Buffer.from(remotePath, 'latin1'));
      const chunks = [];
      for (;;) {
        const head = await reader.fill(8);
        const id = head.toString('latin1', 0, 4);
        const len = head.readUInt32LE(4);
        if (id === 'DATA') {
          chunks.push(Buffer.from(await reader.fill(len)));
        } else if (id === 'DONE') {
          break;
        } else if (id === 'FAIL') {
          throw new Error(`pull ${remotePath} failed: ${(await reader.fill(len)).toString()}`);
        } else {
          throw new Error(`pull ${remotePath}: unexpected ${id}`);
        }
      }
      return Buffer.concat(chunks);
    });
  }

  async stat(remotePath) {
    return this._withStream(async (stream, reader) => {
      await sendHeader(stream, 'STAT', Buffer.from(remotePath, 'latin1'));
      // A STAT reply is a fixed 16 bytes: id, mode, size, mtime. The field after
      // the id is the mode, not a length.
      const body = await reader.fill(16);
      const id = body.toString('latin1', 0, 4);
      if (id === 'STAT') {
        const mode = body.readUInt32LE(4);
        const size = body.readUInt32LE(8);
        const mtime = body.readUInt32LE(12);
        // Older adbd answers a missing path with an all-zero STAT instead of FAIL.
        if (mode === 0) throw new Error(`stat ${remotePath}: no such file or directory`);
        return { mode, size, mtime };
      }
      if (id === 'FAIL') {
        throw new Error(`stat ${remotePath}: ${body.subarray(8).toString('latin1')}`);
      }
      throw new Error(`stat ${remotePath}: unexpected ${id}`);
    });
  }

  // Kept for API compatibility; each operation now owns its own stream.
  async close() {}
}
