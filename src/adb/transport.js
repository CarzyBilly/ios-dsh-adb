import net from 'node:net';
import { privateEncrypt, constants } from 'node:crypto';
import {
  encodeFrame, FrameReader, A_CNXN, A_AUTH, A_OPEN, A_OKAY, A_CLSE, A_WRTE,
  AUTH_TOKEN, AUTH_SIGNATURE, AUTH_RSAPUBLICKEY, A_VERSION, MAX_PAYLOAD, commandName,
} from './frames.js';

// DER prefix of DigestInfo for SHA-1: SEQUENCE{ AlgorithmIdentifier, OCTET STRING }
export const SHA1_DIGEST_INFO_PREFIX = Buffer.from('3021300906052b0e03021a05000414', 'hex');

const HOST_BANNER = 'host::features=cmd,stat_v2,shell_v2';
const CONNECT_TIMEOUT_MS = 15000;

/**
 * A single ADB service stream (OPEN..CLSE), with per-write flow control.
 */
export class AdbStream {
  constructor(client, localId, service) {
    this.client = client;
    this.localId = localId;
    this.service = service;
    this.remoteId = null;
    this.closed = false;
    this.chunks = [];
    this.waiters = [];
    this.ackWaiters = [];
    this.openPromise = null;
    this._resolveOpen = null;
    this._rejectOpen = null;
    this.openPromise = new Promise((resolve, reject) => {
      this._resolveOpen = resolve;
      this._rejectOpen = reject;
    });
  }

  _onOkay() {
    if (this.remoteId === null) {
      this.remoteId = this._okayArg0;
      this._resolveOpen(this);
      return;
    }
    const w = this.ackWaiters.shift();
    if (w) w();
  }

  _onData(data) {
    this.chunks.push(data);
    const w = this.waiters.shift();
    if (w) w(false);
  }

  _onClose(error = null) {
    this.closed = true;
    this.closeError = error;
    if (this.remoteId === null) this._rejectOpen(new Error('stream closed while opening'));
    while (this.waiters.length) this.waiters.shift()(true);
    while (this.ackWaiters.length) this.ackWaiters.shift()();
  }

  async read() {
    if (this.chunks.length > 0) return this.chunks.shift();
    if (!this.closed) await new Promise((resolve) => this.waiters.push(resolve));
    if (this.chunks.length > 0) return this.chunks.shift();
    // A stream torn down by a transport error must surface that error rather
    // than look like a clean end of data.
    if (this.closeError) throw this.closeError;
    return null;
  }

  async readAll(onChunk) {
    for (;;) {
      const chunk = await this.read();
      if (chunk === null) break;
      if (onChunk) onChunk(chunk);
    }
  }

  async write(data) {
    let buf = Buffer.from(data);
    const limit = Math.min(this.client.maxPayload || MAX_PAYLOAD, MAX_PAYLOAD);
    while (buf.length > 0 && !this.closed) {
      const slice = buf.subarray(0, Math.min(buf.length, limit));
      buf = buf.subarray(slice.length);
      const ack = new Promise((resolve) => this.ackWaiters.push(resolve));
      this.client._send(A_WRTE, this.localId, this.remoteId, slice);
      await ack;
      if (this.closed && buf.length > 0) {
        throw this.closeError ?? new Error('stream closed during write');
      }
    }
    if (buf.length > 0) throw this.closeError ?? new Error('stream closed during write');
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    if (this.remoteId !== null) this.client._send(A_CLSE, this.localId, this.remoteId);
    this.client.streams.delete(this.localId);
  }
}

export class AdbClient {
  constructor(socket, privateKey, publicKeyString) {
    this.socket = socket;
    this.reader = new FrameReader(socket);
    this.privateKey = privateKey;
    this.publicKeyString = publicKeyString;
    this.streams = new Map();
    this.nextToken = 1;
    this.banner = null;
    this.features = new Set();
    this.maxPayload = MAX_PAYLOAD;
    this.authAttempts = 0;
    this._pump();
  }

  static connect({ host, port, privateKey, publicKeyString, timeout = CONNECT_TIMEOUT_MS }) {
    return new Promise((resolve, reject) => {
      const socket = net.createConnection({ host, port });
      const timer = setTimeout(() => {
        socket.destroy();
        reject(new Error(`connect timeout to ${host}:${port}`));
      }, timeout);
      socket.once('connect', () => {
        clearTimeout(timer);
        resolve(new AdbClient(socket, privateKey, publicKeyString));
      });
      socket.once('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });
  }

  _send(command, arg0 = 0, arg1 = 0, data = Buffer.alloc(0)) {
    this.socket.write(encodeFrame(command, arg0, arg1, data));
  }

  async _pump() {
    for (;;) {
      let frame;
      try {
        frame = await this.reader.read();
      } catch (err) {
        if (this._connected) this._connected.reject?.(err);
        this._failAllStreams(err);
        return;
      }
      try {
        this._handle(frame);
      } catch (err) {
        if (this._connected) this._connected.reject?.(err);
        this._failAllStreams(err);
        return;
      }
    }
  }

  _failAllStreams(err = new Error('adb connection lost')) {
    for (const s of this.streams.values()) s._onClose(err);
  }

  _handle(frame) {
    switch (frame.command) {
      case A_AUTH:
        this._onAuth(frame);
        break;
      case A_CNXN:
        this.banner = frame.data.toString('latin1').replace(/\0+$/, '');
        this.maxPayload = frame.arg1;
        for (const part of this.banner.split(';')) {
          if (!part.startsWith('features=')) continue;
          for (const f of part.slice('features='.length).split(',')) {
            if (f.trim()) this.features.add(f.trim());
          }
        }
        if (this._connected) this._connected.resolve(this);
        break;
      case A_OKAY: {
        const s = this.streams.get(frame.arg1);
        if (s) {
          s._okayArg0 = frame.arg0;
          s._onOkay();
        }
        break;
      }
      case A_WRTE: {
        const s = this.streams.get(frame.arg1);
        if (s) {
          this._send(A_OKAY, frame.arg1, frame.arg0);
          s._onData(frame.data);
        }
        break;
      }
      case A_CLSE: {
        const s = this.streams.get(frame.arg1);
        if (s) {
          s._onClose();
          this.streams.delete(frame.arg1);
        }
        break;
      }
      default:
        break;
    }
  }

  _onAuth(frame) {
    const type = frame.arg0;
    if (type === AUTH_TOKEN) {
      this.authAttempts += 1;
      if (this.authAttempts === 1) {
        // adbd calls RSA_verify(NID_sha1, token, ...), which treats the token
        // as the SHA-1 *digest* rather than as a message to hash. So the
        // signature is over DigestInfo(sha1) || token — passing the token
        // through sign('sha1', ...) would hash it a second time and the device
        // would silently fall back to asking for the public key.
        const digestInfo = Buffer.concat([SHA1_DIGEST_INFO_PREFIX, frame.data]);
        const signature = privateEncrypt(
          { key: this.privateKey, padding: constants.RSA_PKCS1_PADDING },
          digestInfo,
        );
        this._send(A_AUTH, AUTH_SIGNATURE, 0, signature);
      } else {
        // The device does not know this key yet: hand it over, then the user
        // must accept the RSA fingerprint prompt on the device.
        const payload = Buffer.from(this.publicKeyString + '\0', 'latin1');
        this._send(A_AUTH, AUTH_RSAPUBLICKEY, 0, payload);
        this.authPrompt = true;
        if (this._keyOffered) this._keyOffered.resolve();
      }
    }
  }

  /**
   * Send CNXN and wait until the device opens the transport (its CNXN reply).
   * If the key is unknown, the device asks for it and shows an approval dialog;
   * `keyOffered` resolves at that moment so a caller can tell the user to look
   * at the device, while the returned promise keeps waiting for the CNXN.
   */
  handshake({ timeoutMs = 60000, onKeyOffered = null } = {}) {
    this._connected = {};
    this._connected.promise = new Promise((resolve) => { this._connected.resolve = resolve; });
    this._keyOffered = {};
    this._keyOffered.promise = new Promise((resolve) => {
      this._keyOffered.resolve = () => { if (onKeyOffered) onKeyOffered(); resolve(); };
    });

    const banner = Buffer.from(HOST_BANNER + '\0', 'latin1');
    this._send(A_CNXN, A_VERSION, MAX_PAYLOAD, banner);

    return Promise.race([
      this._connected.promise,
      this._keyOffered.promise.then(() => this._connected.promise),
      new Promise((_, reject) => {
        const t = setTimeout(() => {
          // Leaving the socket open would keep the process alive for nothing.
          this.socket.destroy();
          reject(new Error('handshake timeout (did the device ask for approval?)'));
        }, timeoutMs);
        this._connected.promise.then(() => clearTimeout(t)).catch(() => {});
      }),
    ]);
  }

  async open(service, { timeoutMs = 20000 } = {}) {
    const localId = this.nextToken++;
    const s = new AdbStream(this, localId, service);
    this.streams.set(localId, s);
    this._send(A_OPEN, localId, 0, Buffer.from(service + '\0', 'latin1'));
    let timer;
    try {
      return await Promise.race([
        s.openPromise,
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            this.streams.delete(localId);
            reject(new Error(`timed out opening "${service}"`));
          }, timeoutMs);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Run a shell command. Uses the shell v2 protocol when the device offers it,
   * which is the only way to learn the exit status.
   */
  async shell(command, { useV2 = true } = {}) {
    const v2 = useV2 && this.features.has('shell_v2');
    const service = v2 ? `shell,v2,raw:${command}` : `shell:${command}`;
    const stream = await this.open(service);

    if (!v2) {
      const out = [];
      await stream.readAll((c) => out.push(c));
      return { stdout: Buffer.concat(out), stderr: Buffer.alloc(0), exitCode: null };
    }

    let pending = Buffer.alloc(0);
    const stdout = [];
    const stderr = [];
    let exitCode = null;
    for (;;) {
      const chunk = await stream.read();
      if (chunk === null) break;
      pending = Buffer.concat([pending, chunk]);
      while (pending.length >= 5) {
        const id = pending[0];
        const len = pending.readUInt32LE(1);
        if (pending.length < 5 + len) break;
        const data = pending.subarray(5, 5 + len);
        pending = pending.subarray(5 + len);
        if (id === 1) stdout.push(Buffer.from(data));
        else if (id === 2) stderr.push(Buffer.from(data));
        else if (id === 3) exitCode = data.length > 0 ? data[0] : 0;
      }
    }
    return { stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr), exitCode };
  }

  async close() {
    for (const s of this.streams.values()) await s.close();
    this.socket.end();
  }
}

export { commandName };
