import { generateKeyPairSync, createPublicKey, verify, X509Certificate } from 'node:crypto';
import { PairingCipher } from '../src/crypto/pairing-cipher.js';
import { createSelfSignedCertificate } from '../src/crypto/x509.js';
import {
  encodeAndroidPublicKey, decodeAndroidPublicKey, formatAdbPublicKey,
  ANDROID_PUBKEY_ENCODED_SIZE,
} from '../src/crypto/android-pubkey.js';

let fail = 0;
const check = (name, cond, extra = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond || !extra ? '' : '  ' + extra}`);
  if (!cond) fail++;
};

// --- Pairing cipher -------------------------------------------------------
{
  const material = Buffer.from('00'.repeat(64), 'hex');
  const a = new PairingCipher(material);
  const b = new PairingCipher(material);
  const msg = Buffer.from('hello adb pairing');
  const ct = a.encrypt(msg);
  check('ciphertext is plaintext + 16 byte tag', ct.length === msg.length + 16);
  check('roundtrip decrypts', b.decrypt(ct).equals(msg));
  // Second message uses sequence number 1 on both sides.
  const ct2 = a.encrypt(Buffer.from('second'));
  check('counter advances in lockstep', b.decrypt(ct2).toString() === 'second');

  // Replaying the first ciphertext now must fail: the counter moved on.
  const b2 = new PairingCipher(material);
  let replayRejected = false;
  b2.decrypt(ct);
  try { b2.decrypt(ct); } catch { replayRejected = true; }
  check('replayed ciphertext is rejected', replayRejected);

  let tamperRejected = false;
  const c = new PairingCipher(material);
  const ct3 = c.encrypt(Buffer.from('tamper me'));
  ct3[0] ^= 0xff;
  try { c.decrypt(ct3); } catch { tamperRejected = true; }
  check('tampered ciphertext is rejected', tamperRejected);
}

// --- X.509 ----------------------------------------------------------------
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
{
  const { der, pem } = createSelfSignedCertificate(privateKey, { commonName: 'adb-test' });
  const cert = new X509Certificate(pem);
  check('certificate parses', cert.subject.includes('CN=adb-test'), cert.subject);
  check('certificate carries our key',
    cert.publicKey.export({ type: 'spki', format: 'der' }).equals(publicKey.export({ type: 'spki', format: 'der' })));

  // X509Certificate.verify() checks the signature against a candidate key.
  check('self-signature verifies', cert.verify(publicKey));
  check('PEM has BEGIN/END markers', pem.startsWith('-----BEGIN CERTIFICATE-----') && pem.includes('-----END CERTIFICATE-----'));
}

// --- Android public key ---------------------------------------------------
{
  const encoded = encodeAndroidPublicKey(publicKey);
  check('encoded length is 524', encoded.length === ANDROID_PUBKEY_ENCODED_SIZE, String(encoded.length));
  const d = decodeAndroidPublicKey(encoded);
  check('modulus words is 64', d.modulusWords === 64);
  check('exponent is 65537', d.e === 65537);
  const jwk = publicKey.export({ format: 'jwk' });
  const n = BigInt('0x' + Buffer.from(jwk.n, 'base64url').toString('hex'));
  check('modulus roundtrips', d.n === n);
  check('n0inv satisfies n0inv * n[0] == -1 mod 2^32',
    ((BigInt(d.n0inv) * (n & 0xffffffffn)) & 0xffffffffn) === 0xffffffffn);
  check('rr == 2^4096 mod n', d.rr === modPowTest(2n, 4096n, n));

  const pub = formatAdbPublicKey(publicKey, 'tester@dsh');
  check('public key string has form "<b64> user@host"', /^[A-Za-z0-9+/]+=* tester@dsh$/.test(pub), pub.slice(0, 20) + '...');
  check('base64 decodes to 524 bytes', Buffer.from(pub.split(' ')[0], 'base64').length === 524);
}

function modPowTest(b, e, m) {
  let r = 1n; b %= m;
  while (e > 0n) { if (e & 1n) r = (r * b) % m; b = (b * b) % m; e >>= 1n; }
  return r;
}

console.log(fail === 0 ? '\nall crypto checks passed' : `\n${fail} check(s) failed`);
process.exit(fail === 0 ? 0 : 1);
