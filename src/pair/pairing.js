import tls from 'node:tls';
import net from 'node:net';
import { createPublicKey, generateKeyPairSync } from 'node:crypto';
import { Spake2 } from '../crypto/spake2.js';
import { PairingCipher } from '../crypto/pairing-cipher.js';
import { createSelfSignedCertificate } from '../crypto/x509.js';
import { formatAdbPublicKey } from '../crypto/android-pubkey.js';

// Wireless pairing, host side. Mirrors adb's pairing_connection:
//   1. TLS 1.3 with self-signed certs, any peer certificate accepted
//   2. export 64 bytes of keying material, append it to the pairing code
//   3. SPAKE2 over that extended password
//   4. exchange PeerInfo blobs encrypted with AES-128-GCM

const EXPORT_LABEL = 'adb-label\u0000'; // adb passes sizeof() of the literal: includes the NUL
const EXPORT_LENGTH = 64;
const PEER_INFO_SIZE = 8192;
const PEER_INFO_RSA_KEY = 0;
const PEER_INFO_DEVICE_GUID = 1;
const PACKET_SPAKE2_MSG = 0;
const PACKET_PEER_INFO = 1;

function header(type, payloadLength) {
  const h = Buffer.alloc(6);
  h[0] = 1; // version
  h[1] = type;
  h.writeUInt32BE(payloadLength, 2);
  return h;
}

/**
 * Buffered byte reader over a TLS socket. A per-read `once('data')` listener
 * loses anything that arrives between two reads, so keep one buffer instead.
 */
function createReader(socket) {
  let buffer = Buffer.alloc(0);
  let ended = false;
  let failure = null;
  const waiters = [];

  const pump = () => {
    while (waiters.length > 0) {
      const w = waiters[0];
      if (buffer.length >= w.n) {
        waiters.shift();
        const out = buffer.subarray(0, w.n);
        buffer = buffer.subarray(w.n);
        w.resolve(out);
        continue;
      }
      if (failure) { waiters.shift(); w.reject(failure); continue; }
      if (ended) { waiters.shift(); w.reject(new Error('pairing connection closed by the device')); continue; }
      break;
    }
  };

  socket.on('data', (d) => { buffer = Buffer.concat([buffer, d]); pump(); });
  socket.on('end', () => { ended = true; pump(); });
  socket.on('error', (e) => { failure = e; pump(); });
  socket.on('close', () => { ended = true; pump(); });

  return {
    read(n) {
      return new Promise((resolve, reject) => {
        waiters.push({ n, resolve, reject });
        pump();
      });
    },
  };
}

function writeAll(socket, buf) {
  return new Promise((resolve, reject) => {
    socket.write(buf, (err) => (err ? reject(err) : resolve()));
  });
}

/**
 * Pair with an Android device over Wi-Fi.
 *
 * @param {object} opts
 * @param {string} opts.host    device address
 * @param {number} opts.port    the port shown next to the pairing code
 * @param {string} opts.code    the six digit pairing code
 * @param {import('node:crypto').KeyObject} [opts.privateKey] RSA-2048 key to use
 * @param {string} [opts.userHost] identity advertised to the device
 * @param {number} [opts.timeoutMs]
 */
export async function pairDevice({
  host, port, code, privateKey = null, userHost = 'dsh-ios@localhost', timeoutMs = 60000,
}) {
  if (!/^\d{6}$/.test(String(code))) throw new Error('pairing code must be six digits');

  const key = privateKey ?? generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
  const publicKey = createPublicKey(key);
  const { pem: certPem } = createSelfSignedCertificate(key, { commonName: 'adb' });
  const keyPem = key.export({ type: 'pkcs8', format: 'pem' });

  const socket = tls.connect({
    host,
    port,
    key: keyPem,
    cert: certPem,
    rejectUnauthorized: false,
    minVersion: 'TLSv1.3',
    maxVersion: 'TLSv1.3',
    servername: net.isIP(host) ? undefined : host,
  });

  let timer = null;
  const expired = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`pairing timed out after ${timeoutMs} ms`)), timeoutMs);
  });

  const run = async () => {
    await new Promise((resolve, reject) => {
      socket.once('secureConnect', resolve);
      socket.once('error', reject);
    });

    // Both peers append the same exporter output, which binds the PAKE to this
    // exact TLS session.
    const exported = socket.exportKeyingMaterial(EXPORT_LENGTH, EXPORT_LABEL);
    if (!exported || exported.length !== EXPORT_LENGTH) {
      throw new Error('could not export keying material from the pairing TLS session');
    }

    const reader = createReader(socket);
    const password = Buffer.concat([Buffer.from(String(code), 'latin1'), exported]);
    const spake = new Spake2('client', password);
    const myMsg = spake.generateMsg();

    await writeAll(socket, Buffer.concat([header(PACKET_SPAKE2_MSG, myMsg.length), myMsg]));

    const peerHeader = await reader.read(6);
    if (peerHeader[0] !== 1) throw new Error(`unsupported pairing packet version ${peerHeader[0]}`);
    if (peerHeader[1] !== PACKET_SPAKE2_MSG) throw new Error(`unexpected pairing packet type ${peerHeader[1]}`);
    const peerMsg = await reader.read(peerHeader.readUInt32BE(2));

    const keyMaterial = spake.processMsg(peerMsg);
    if (!keyMaterial) throw new Error('SPAKE2 exchange failed (wrong pairing code?)');
    const cipher = new PairingCipher(keyMaterial);

    // Send our PeerInfo: ADB_RSA_PUB_KEY followed by "<base64 key> user@host".
    const peerInfo = Buffer.alloc(PEER_INFO_SIZE);
    peerInfo[0] = PEER_INFO_RSA_KEY;
    Buffer.from(formatAdbPublicKey(publicKey, userHost), 'latin1').copy(peerInfo, 1);
    const sealed = cipher.encrypt(peerInfo);
    await writeAll(socket, Buffer.concat([header(PACKET_PEER_INFO, sealed.length), sealed]));

    const infoHeader = await reader.read(6);
    if (infoHeader[0] !== 1) throw new Error(`unsupported pairing packet version ${infoHeader[0]}`);
    if (infoHeader[1] !== PACKET_PEER_INFO) throw new Error(`unexpected pairing packet type ${infoHeader[1]}`);
    const sealedPeer = await reader.read(infoHeader.readUInt32BE(2));

    let plain;
    try {
      plain = cipher.decrypt(sealedPeer);
    } catch {
      throw new Error('could not decrypt the device PeerInfo (pairing code mismatch?)');
    }
    if (plain.length !== PEER_INFO_SIZE) throw new Error(`unexpected PeerInfo size ${plain.length}`);
    const type = plain[0];
    if (type !== PEER_INFO_DEVICE_GUID) {
      throw new Error(`device returned unknown PeerInfo type ${type}`);
    }
    const deviceName = plain.subarray(1).toString('latin1').replace(/\0+$/, '');

    return {
      deviceName,
      privateKey: key,
      publicKeyString: formatAdbPublicKey(publicKey, userHost),
    };
  };

  try {
    return await Promise.race([run(), expired]);
  } finally {
    clearTimeout(timer);
    socket.destroy();
  }
}

export const PAIRING_PACKET = {
  SPAKE2_MSG: PACKET_SPAKE2_MSG,
  PEER_INFO: PACKET_PEER_INFO,
  EXPORT_LABEL,
  EXPORT_LENGTH,
  PEER_INFO_SIZE,
  PEER_INFO_RSA_KEY,
  PEER_INFO_DEVICE_GUID,
};
