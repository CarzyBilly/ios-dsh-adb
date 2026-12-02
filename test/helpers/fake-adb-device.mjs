import net from 'node:net';
import { createPublicKey, publicDecrypt, constants, randomBytes } from 'node:crypto';
import {
  encodeFrame, FrameReader, A_CNXN, A_AUTH, A_OPEN, A_OKAY, A_CLSE, A_WRTE,
  AUTH_TOKEN, AUTH_SIGNATURE, AUTH_RSAPUBLICKEY, A_VERSION, MAX_PAYLOAD,
} from '../../src/adb/frames.js';
import { decodeAndroidPublicKey } from '../../src/crypto/android-pubkey.js';
import { SHA1_DIGEST_INFO_PREFIX } from '../../src/adb/transport.js';

const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };

export function keyObjectFromAndroidPubkey(decoded) {
  const nBytes = Buffer.alloc(256);
  let v = decoded.n;
  for (let i = 255; i >= 0; i--) { nBytes[i] = Number(v & 0xffn); v >>= 8n; }
  const eBytes = Buffer.alloc(4);
  let ev = BigInt(decoded.e);
  for (let i = 3; i >= 0; i--) { eBytes[i] = Number(ev & 0xffn); ev >>= 8n; }
  let eTrim = eBytes;
  while (eTrim.length > 1 && eTrim[0] === 0) eTrim = eTrim.subarray(1);
  return createPublicKey({
    key: { kty: 'RSA', n: nBytes.toString('base64url'), e: eTrim.toString('base64url') },
    format: 'jwk',
  });
}

/**
 * A stand-in for adbd: enough of the protocol to exercise the host client with
 * no device attached.
 */
export class FakeAdbDevice {
  constructor({ knownKey = null, shell = null, sync = null, autoApprove = true } = {}) {
    this.knownKey = knownKey;
    this.shell = shell;
    this.sync = sync;
    this.autoApprove = autoApprove;
    this.offeredKey = null;
    this.authRequests = [];
    this.connections = 0;
    this.server = net.createServer((sock) => this._onConnection(sock));
  }

  listen() {
    return new Promise((resolve) => {
      this.server.listen(0, '127.0.0.1', () => resolve(this.server.address().port));
    });
  }

  close() {
    return new Promise((resolve) => this.server.close(resolve));
  }

  _onConnection(sock) {
    this.connections += 1;
    const reader = new FrameReader(sock);
    const send = (cmd, a0, a1, data = Buffer.alloc(0)) => sock.write(encodeFrame(cmd, a0, a1, data));
    const streams = new Map();

    const cnxn = () => {
      const banner = 'device::ro.product.name=fake;features=shell_v2,cmd,stat_v2\0';
      send(A_CNXN, A_VERSION, MAX_PAYLOAD, Buffer.from(banner, 'latin1'));
    };

    const serveShell = (service, hostId, devId) => {
      const v2 = service.startsWith('shell,v2');
      const cmd = service.slice(service.indexOf(':') + 1);
      const result = this.shell ? this.shell(cmd) : { stdout: `ran:${cmd}\n`, stderr: '', exit: 0 };
      const packet = (id, payload) => {
        const head = Buffer.alloc(5);
        head[0] = id;
        head.writeUInt32LE(payload.length, 1);
        return Buffer.concat([head, payload]);
      };
      if (v2) {
        if (result.stdout) send(A_WRTE, devId, hostId, packet(1, Buffer.from(result.stdout)));
        if (result.stderr) send(A_WRTE, devId, hostId, packet(2, Buffer.from(result.stderr)));
        send(A_WRTE, devId, hostId, packet(3, Buffer.from([result.exit ?? 0])));
      } else if (result.stdout) {
        send(A_WRTE, devId, hostId, Buffer.from(result.stdout));
      }
      send(A_CLSE, devId, hostId);
    };

    const serveSync = (hostId, devId) => {
      const scratch = this.sync ?? {};
      const state = { buf: Buffer.alloc(0), file: null };
      const emit = (id, payload) =>
        send(A_WRTE, devId, hostId, Buffer.concat([Buffer.from(id, 'latin1'), u32(payload.length), payload]));

      const handle = (id, payload) => {
        if (id === 'SEND') {
          const [path, mode] = payload.toString('latin1').split(',');
          state.file = { path, mode: Number(mode), chunks: [] };
          // No acknowledgement in v1: the device waits for DATA next.
        } else if (id === 'DATA') {
          if (state.file) state.file.chunks.push(Buffer.from(payload));
        } else if (id === 'DONE') {
          if (scratch.onPush && state.file) {
            scratch.onPush(state.file.path, state.file.mode, Buffer.concat(state.file.chunks));
          }
          state.file = null;
          emit('OKAY', Buffer.alloc(0));
        } else if (id === 'RECV') {
          const path = payload.toString('latin1');
          const content = scratch.files?.[path] ?? Buffer.from('fake contents of ' + path);
          for (let off = 0; off < content.length; off += 64 * 1024) {
            emit('DATA', content.subarray(off, off + 64 * 1024));
          }
          emit('DONE', Buffer.alloc(0));
        } else if (id === 'STAT') {
          // Fixed 16-byte reply: id, mode, size, mtime.
          const body = Buffer.alloc(16);
          body.write('STAT', 0, 4, 'latin1');
          body.writeUInt32LE(0o100644, 4);
          body.writeUInt32LE(1234, 8);
          body.writeUInt32LE(0, 12);
          send(A_WRTE, devId, hostId, body);
        } else if (id === 'QUIT') {
          send(A_CLSE, devId, hostId);
        }
      };

      return (data) => {
        state.buf = Buffer.concat([state.buf, data]);
        while (state.buf.length >= 8) {
          const id = state.buf.toString('latin1', 0, 4);
          const len = state.buf.readUInt32LE(4);
          if (state.buf.length < 8 + len) break;
          const payload = state.buf.subarray(8, 8 + len);
          state.buf = state.buf.subarray(8 + len);
          handle(id, payload);
        }
      };
    };

    (async () => {
      for (;;) {
        let frame;
        try { frame = await reader.read(); } catch { return; }
        switch (frame.command) {
          case A_CNXN: {
            this.hostBanner = frame.data.toString('latin1').replace(/\0+$/, '');
            if (this.knownKey) {
              this.token = randomBytes(20);
              send(A_AUTH, AUTH_TOKEN, 0, this.token);
            } else {
              cnxn();
            }
            break;
          }
          case A_AUTH: {
            this.authRequests.push(frame.arg0);
            if (frame.arg0 === AUTH_SIGNATURE) {
              // Mirror adbd's RSA_verify(NID_sha1, token): the token is the digest.
              let ok = false;
              if (this.knownKey) {
                try {
                  const recovered = publicDecrypt(
                    { key: this.knownKey, padding: constants.RSA_PKCS1_PADDING }, frame.data);
                  ok = recovered.equals(Buffer.concat([SHA1_DIGEST_INFO_PREFIX, this.token]));
                } catch { ok = false; }
              }
              if (ok) cnxn();
              else { this.token = randomBytes(20); send(A_AUTH, AUTH_TOKEN, 0, this.token); }
            } else if (frame.arg0 === AUTH_RSAPUBLICKEY) {
              const text = frame.data.toString('latin1');
              this.offeredKeyText = text;
              this.offeredKey = decodeAndroidPublicKey(Buffer.from(text.replace(/\0+$/, '').split(' ')[0], 'base64'));
              if (this.autoApprove) cnxn();
            }
            break;
          }
          case A_OPEN: {
            const hostId = frame.arg0;
            const service = frame.data.toString('latin1').replace(/\0+$/, '');
            const devId = 1000 + hostId;
            let onData = null;
            if (service.startsWith('shell')) onData = () => {};
            else if (service === 'sync:') onData = serveSync(hostId, devId);
            streams.set(devId, { hostId, service, onData });
            send(A_OKAY, devId, hostId);
            if (service.startsWith('shell')) serveShell(service, hostId, devId);
            break;
          }
          case A_WRTE: {
            const st = streams.get(frame.arg1);
            if (st) {
              send(A_OKAY, frame.arg1, st.hostId);
              if (st.onData) st.onData(frame.data);
            }
            break;
          }
          default:
            break;
        }
      }
    })();
  }
}
