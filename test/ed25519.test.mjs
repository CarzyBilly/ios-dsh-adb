import { seedToPublicKey, encodePoint, decodePoint, scalarMultBase, BASE, L } from '../src/crypto/ed25519.js';

const hex = (b) => Buffer.from(b).toString('hex');
let fail = 0;
const check = (name, cond) => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}`); if (!cond) fail++; };

// RFC 8032 §7.1 test vectors 1 and 2 (public key derivation only).
const v1 = Buffer.from('9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60', 'hex');
check('RFC8032 #1', hex(seedToPublicKey(v1)) === 'd75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a');

const v2 = Buffer.from('4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb', 'hex');
check('RFC8032 #2', hex(seedToPublicKey(v2)) === '3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c');

// decode(encode(P)) is the identity on encodings.
let roundtrip = true;
for (const k of [1n, 2n, 3n, 1000n, L - 1n]) {
  const enc = encodePoint(scalarMultBase(k));
  const dec = decodePoint(enc);
  if (!dec || hex(encodePoint(dec)) !== hex(enc)) { roundtrip = false; break; }
}
check('decode/encode roundtrip', roundtrip);

check('L*B is the identity', hex(encodePoint(scalarMultBase(L))) === '01' + '00'.repeat(31));
check('(L+1)*B == B', hex(encodePoint(scalarMultBase(L + 1n))) === hex(encodePoint(BASE)));

// A decoding of a non-canonical / off-curve value must be rejected.
check('reject non-canonical y >= p', decodePoint(Buffer.alloc(32, 0xff)) === null);

console.log(fail === 0 ? '\nall ed25519 checks passed' : `\n${fail} check(s) failed`);
process.exit(fail === 0 ? 0 : 1);
