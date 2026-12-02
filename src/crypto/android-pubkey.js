// Android's custom RSA public key encoding (system/core/libcrypto_utils).
// 524 bytes, all little-endian:
//   uint32 modulus_size_words (=64 for 2048 bit)
//   uint32 n0inv (-1 / n[0] mod 2^32)
//   uint8  modulus[256]
//   uint8  rr[256]      (2^4096 mod n)
//   uint32 exponent
// adb sends this, base64 encoded, as the AUTH RSAPUBLICKEY payload and inside
// the pairing PeerInfo blob.

export const ANDROID_PUBKEY_MODULUS_SIZE = 256;
export const ANDROID_PUBKEY_ENCODED_SIZE = 3 * 4 + 2 * ANDROID_PUBKEY_MODULUS_SIZE; // 524
const MODULUS_SIZE_WORDS = ANDROID_PUBKEY_MODULUS_SIZE / 4;

function jwkToBigInt(b64url) {
  return BigInt('0x' + Buffer.from(b64url, 'base64url').toString('hex'));
}

function modInv(a, m) {
  let [old_r, r] = [a % m, m];
  let [old_s, s] = [1n, 0n];
  while (r !== 0n) {
    const q = old_r / r;
    [old_r, r] = [r, old_r - q * r];
    [old_s, s] = [s, old_s - q * s];
  }
  if (old_r !== 1n) throw new Error('not invertible');
  return ((old_s % m) + m) % m;
}

function modPow(base, exp, mod) {
  let result = 1n;
  base %= mod;
  while (exp > 0n) {
    if (exp & 1n) result = (result * base) % mod;
    base = (base * base) % mod;
    exp >>= 1n;
  }
  return result;
}

function writeU32LE(buf, offset, value) {
  buf.writeUInt32LE(Number(value & 0xffffffffn), offset);
}

function writeBigLE(buf, offset, value, size) {
  let v = value;
  for (let i = 0; i < size; i++) {
    buf[offset + i] = Number(v & 0xffn);
    v >>= 8n;
  }
}

function readBigLE(buf, offset, size) {
  let v = 0n;
  for (let i = size - 1; i >= 0; i--) v = (v << 8n) | BigInt(buf[offset + i]);
  return v;
}

export function encodeAndroidPublicKey(keyObject) {
  const jwk = keyObject.export({ format: 'jwk' });
  if (jwk.kty !== 'RSA') throw new Error('not an RSA key');
  const n = jwkToBigInt(jwk.n);
  const e = jwkToBigInt(jwk.e);
  if (n.toString(2).length > ANDROID_PUBKEY_MODULUS_SIZE * 8) throw new Error('modulus too large');

  const n0 = n & 0xffffffffn;
  const n0inv = (0x100000000n - modInv(n0, 0x100000000n)) & 0xffffffffn;
  const rr = modPow(2n, 4096n, n);

  const out = Buffer.alloc(ANDROID_PUBKEY_ENCODED_SIZE);
  writeU32LE(out, 0, BigInt(MODULUS_SIZE_WORDS));
  writeU32LE(out, 4, n0inv);
  writeBigLE(out, 8, n, ANDROID_PUBKEY_MODULUS_SIZE);
  writeBigLE(out, 8 + ANDROID_PUBKEY_MODULUS_SIZE, rr, ANDROID_PUBKEY_MODULUS_SIZE);
  writeU32LE(out, 8 + 2 * ANDROID_PUBKEY_MODULUS_SIZE, e);
  return out;
}

export function decodeAndroidPublicKey(buf) {
  if (buf.length < ANDROID_PUBKEY_ENCODED_SIZE) throw new Error('short android public key');
  const modulusWords = buf.readUInt32LE(0);
  const n0inv = buf.readUInt32LE(4);
  const n = readBigLE(buf, 8, ANDROID_PUBKEY_MODULUS_SIZE);
  const rr = readBigLE(buf, 8 + ANDROID_PUBKEY_MODULUS_SIZE, ANDROID_PUBKEY_MODULUS_SIZE);
  const e = buf.readUInt32LE(8 + 2 * ANDROID_PUBKEY_MODULUS_SIZE);
  return { modulusWords, n0inv, n, rr, e };
}

// The exact string adb puts in AUTH RSAPUBLICKEY and in PeerInfo:
// "<base64 key> <user>@<host>" — adb appends a NUL on the wire.
export function formatAdbPublicKey(keyObject, userHost = 'dsh-ios@localhost') {
  return `${encodeAndroidPublicKey(keyObject).toString('base64')} ${userHost}`;
}
