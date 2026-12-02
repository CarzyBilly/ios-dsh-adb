import { createHash, randomBytes } from 'node:crypto';
import {
  BASE, decodePoint, encodePoint, pointAdd, pointSub, scalarMult,
  bytesToBig, bigToBytes, scReduce, mod, L,
} from './ed25519.js';

// SPAKE2 exactly as BoringSSL implements it (crypto/curve25519/spake25519.cc),
// which is what adbd uses for wireless pairing.

// Points M and N, from the BoringSSL source comments.
export const M_ENCODED = Buffer.from('5ada7e4bf6ddd9adb6626d32131c6b5c51a1e347a3478f53cfcf441b88eed12e', 'hex');
export const N_ENCODED = Buffer.from('10e3df0ae37d8e7a99b5fe74b44672103dbddcbd06af680d71329a11693bc778', 'hex');

// adb passes the names with their trailing NUL byte (sizeof() of a string literal).
export const CLIENT_NAME = Buffer.from('adb pair client\0', 'latin1');
export const SERVER_NAME = Buffer.from('adb pair server\0', 'latin1');

export const SPAKE2_MAX_MSG_SIZE = 32; // sizeof(ctx->my_msg)
export const SPAKE2_KEY_SIZE = 64;     // SHA-512 output

const M_POINT = decodePoint(M_ENCODED);
const N_POINT = decodePoint(N_ENCODED);
if (!M_POINT || !N_POINT) throw new Error('SPAKE2 constants do not decode');

function sha512(...parts) {
  const h = createHash('sha512');
  for (const p of parts) h.update(p);
  return h.digest();
}

// BoringSSL adds l, 2l, 4l to the password scalar so that the three low bits
// are cleared (the omitted cofactor multiplication, patched unilaterally).
function applyPasswordScalarHack(scalar) {
  let s = scalar;
  if (s & 1n) s += L;
  if (s & 2n) s += 2n * L;
  if (s & 4n) s += 4n * L;
  if ((s & 7n) !== 0n) throw new Error('password scalar hack failed');
  return s;
}

function lengthPrefixed(h, buf) {
  const len = Buffer.alloc(8);
  let v = BigInt(buf.length);
  for (let i = 0; i < 8; i++) { len[i] = Number(v & 0xffn); v >>= 8n; }
  h.update(len);
  h.update(buf);
}

export class Spake2 {
  // role: 'client' (alice) or 'server' (bob)
  constructor(role, password) {
    if (role !== 'client' && role !== 'server') throw new Error('bad role');
    if (!password || password.length === 0) throw new Error('empty password');
    this.role = role;
    this.alice = role === 'client';
    this.myName = this.alice ? CLIENT_NAME : SERVER_NAME;
    this.theirName = this.alice ? SERVER_NAME : CLIENT_NAME;
    this.password = Buffer.from(password);
    this.msg = null;
    this.state = 'init';
  }

  generateMsg() {
    if (this.state !== 'init') throw new Error('generateMsg called twice');
    const priv = scReduce(randomBytes(64));
    // Multiply by the cofactor (8) so the peer's point has its cofactor cleared.
    this.privateScalar = (bytesToBig(priv) * 8n) & ((1n << 256n) - 1n);

    const P = scalarMult(this.privateScalar, BASE);

    const hash = sha512(this.password);
    this.passwordHash = hash;
    const pscalar = bytesToBig(scReduce(hash));
    const maskedScalar = applyPasswordScalarHack(pscalar);
    this.passwordScalar = maskedScalar;

    const maskPoint = this.alice ? M_POINT : N_POINT;
    const mask = scalarMult(maskedScalar, maskPoint);
    const Pstar = pointAdd(P, mask);
    this.msg = encodePoint(Pstar);
    this.state = 'msg_generated';
    return this.msg;
  }

  processMsg(theirMsg) {
    if (this.state !== 'msg_generated') throw new Error('processMsg before generateMsg');
    if (!theirMsg || theirMsg.length !== 32) return null;
    const Qstar = decodePoint(theirMsg);
    if (!Qstar) return null;

    const peerMaskPoint = this.alice ? N_POINT : M_POINT;
    const peerMask = scalarMult(this.passwordScalar, peerMaskPoint);
    const Q = pointSub(Qstar, peerMask);

    const dh = encodePoint(scalarMult(this.privateScalar, Q));

    const h = createHash('sha512');
    if (this.alice) {
      lengthPrefixed(h, this.myName);
      lengthPrefixed(h, this.theirName);
      lengthPrefixed(h, this.msg);
      lengthPrefixed(h, theirMsg);
    } else {
      lengthPrefixed(h, this.theirName);
      lengthPrefixed(h, this.myName);
      lengthPrefixed(h, theirMsg);
      lengthPrefixed(h, this.msg);
    }
    lengthPrefixed(h, dh);
    lengthPrefixed(h, this.passwordHash);

    this.state = 'key_generated';
    return h.digest();
  }
}

// Test helper: confirm the published M/N coordinates match the decoded points.
export function spake2ConstantsMatchComments() {
  const m = decodePoint(M_ENCODED);
  const n = decodePoint(N_ENCODED);
  const mOk = m.X === 31406539342727633121250288103050113562375374900226415211311216773867585644232n
    && m.Y === 21177308356423958466833845032658859666296341766942662650232962324899758529114n;
  const nOk = n.X === 49918732221787544735331783592030787422991506689877079631459872391322455579424n
    && n.Y === 54629554431565467720832445949441049581317094546788069926228343916274969994000n;
  return { mOk, nOk };
}
