import { createHash } from 'node:crypto';

// Minimal ed25519 group arithmetic (extended coordinates, BigInt).
// Only what SPAKE2 needs: decode/encode points, add/sub, scalar mult,
// and the x25519-style 64-byte scalar reduction mod L.

export const P = (1n << 255n) - 19n;
export const L = (1n << 252n) + 27742317777372353535851937790883648493n;

const D = 37095705934669439343138083508754565189542113879843219016388785533085940283555n;
const D2 = (D * 2n) % P; // 2*d, used by the extended add formula
const SQRT_M1 = pow(2n, (P - 1n) / 4n);

export function mod(a) {
  const r = a % P;
  return r >= 0n ? r : r + P;
}

export function pow(b, e) {
  let r = 1n;
  b = mod(b);
  while (e > 0n) {
    if (e & 1n) r = (r * b) % P;
    b = (b * b) % P;
    e >>= 1n;
  }
  return r;
}

export function inv(a) {
  if (a % P === 0n) throw new Error('inverse of zero');
  return pow(a, P - 2n);
}

export function bytesToBig(bytes) {
  let n = 0n;
  for (let i = bytes.length - 1; i >= 0; i--) n = (n << 8n) | BigInt(bytes[i]);
  return n;
}

export function bigToBytes(n, len) {
  const out = Buffer.alloc(len);
  let v = n;
  for (let i = 0; i < len; i++) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return out;
}

// Extended point: {X, Y, Z, T} with x = X/Z, y = Y/Z, xy = T/Z.
export const IDENTITY = { X: 0n, Y: 1n, Z: 1n, T: 0n };

const BASE_Y = (4n * inv(5n)) % P;

function recoverX(y, sign) {
  // x^2 = (y^2 - 1) / (d*y^2 + 1)
  const y2 = (y * y) % P;
  const num = mod(y2 - 1n);
  const den = mod(D * y2 + 1n);
  if (den === 0n) return null;
  const x2 = (num * inv(den)) % P;
  let x = pow(x2, (P + 3n) / 8n);
  if ((x * x - x2) % P !== 0n) {
    x = (x * SQRT_M1) % P;
    if ((x * x - x2) % P !== 0n) return null;
  }
  if (x === 0n && sign === 1) return null;
  if ((x & 1n) !== BigInt(sign)) x = P - x;
  return x;
}

export function encodePoint(pt) {
  const zi = inv(pt.Z);
  const x = (pt.X * zi) % P;
  const y = (pt.Y * zi) % P;
  const out = bigToBytes(y, 32);
  if (x & 1n) out[31] |= 0x80;
  return out;
}

export function decodePoint(bytes) {
  if (bytes.length !== 32) return null;
  const copy = Buffer.from(bytes);
  const sign = (copy[31] >> 7) & 1;
  copy[31] &= 0x7f;
  const y = bytesToBig(copy);
  if (y >= P) return null;
  const x = recoverX(y, sign);
  if (x === null) return null;
  return { X: x, Y: y, Z: 1n, T: (x * y) % P };
}

export function pointAdd(p1, p2) {
  const A = mod((p1.Y - p1.X) * (p2.Y - p2.X));
  const B = mod((p1.Y + p1.X) * (p2.Y + p2.X));
  const C = mod(p1.T * D2 * p2.T);
  const Dd = mod(2n * p1.Z * p2.Z);
  const E = mod(B - A);
  const F = mod(Dd - C);
  const G = mod(Dd + C);
  const H = mod(B + A);
  return { X: mod(E * F), Y: mod(G * H), T: mod(E * H), Z: mod(F * G) };
}

export function pointNeg(pt) {
  return { X: mod(-pt.X), Y: pt.Y, Z: pt.Z, T: mod(-pt.T) };
}

export function pointSub(p1, p2) {
  return pointAdd(p1, pointNeg(p2));
}

export function pointDouble(pt) {
  const A = mod(pt.X * pt.X);
  const B = mod(pt.Y * pt.Y);
  const C = mod(2n * pt.Z * pt.Z);
  const H = mod(A + B);
  const xy = mod(pt.X + pt.Y);
  const E = mod(H - xy * xy);
  const G = mod(A - B);
  const F = mod(C + G);
  return { X: mod(E * F), Y: mod(G * H), T: mod(E * H), Z: mod(F * G) };
}

export function scalarMult(scalar, pt) {
  let acc = IDENTITY;
  let addend = pt;
  let k = scalar;
  while (k > 0n) {
    if (k & 1n) acc = pointAdd(acc, addend);
    addend = pointDouble(addend);
    k >>= 1n;
  }
  return acc;
}

export function scalarMultBase(scalar) {
  return scalarMult(scalar, BASE);
}

export const BASE = {
  X: 15112221349535400772501151409588531511454012693041857206046113283949847762202n,
  Y: BASE_Y,
  Z: 1n,
  T: mod(15112221349535400772501151409588531511454012693041857206046113283949847762202n * BASE_Y),
};

// x25519_sc_reduce: reduce a little-endian byte string (any length, 64 in
// BoringSSL's use) modulo L, returning a 32-byte little-endian scalar.
export function scReduce(bytes) {
  const n = bytesToBig(bytes) % L;
  return bigToBytes(n, 32);
}

// Standard ed25519 public key derivation, used only to validate the group
// arithmetic against RFC 8032 test vectors.
export function seedToPublicKey(seed) {
  const h = createHash('sha512').update(seed).digest();
  const a = Buffer.from(h.subarray(0, 32));
  a[0] &= 248;
  a[31] &= 127;
  a[31] |= 64;
  const A = scalarMultBase(bytesToBig(a));
  return encodePoint(A);
}
