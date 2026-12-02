import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { generateKeyPairSync, createPrivateKey, createPublicKey } from 'node:crypto';
import { formatAdbPublicKey } from '../crypto/android-pubkey.js';

export function defaultKeyDir() {
  if (process.env.DSH_ADB_HOME) return process.env.DSH_ADB_HOME;
  // Keep the key next to the project: on the iOS app home is a scratch path
  // that does not survive a restart, and a lost key means the device has to be
  // authorised again.
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, '../../adbkeys');
}

function paths(dir) {
  return { pem: path.join(dir, 'adbkey.pem'), pub: path.join(dir, 'adbkey.pub') };
}

/**
 * Load the host adb key, creating it on first use. One key is used both for the
 * pairing TLS certificate and for ADB AUTH, exactly as adb does.
 */
export function loadOrCreateKey({ dir = defaultKeyDir(), userHost } = {}) {
  const p = paths(dir);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  let privateKey;
  if (fs.existsSync(p.pem)) {
    privateKey = createPrivateKey(fs.readFileSync(p.pem));
  } else {
    privateKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
    fs.writeFileSync(p.pem, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  }
  const publicKey = createPublicKey(privateKey);
  let identity = userHost;
  if (!identity) {
    // os.userInfo() throws in some sandboxed runtimes (iOS app containers).
    let user = 'ios-dsh-adb';
    try { user = os.userInfo().username; } catch { /* keep the fallback */ }
    identity = `${user}@${os.hostname() || 'localhost'}`;
  }
  const publicKeyString = formatAdbPublicKey(publicKey, identity);
  if (!fs.existsSync(p.pub)) fs.writeFileSync(p.pub, publicKeyString, { mode: 0o600 });
  return { privateKey, publicKey, publicKeyString, dir, paths: p };
}
