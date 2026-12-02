import { Spake2, spake2ConstantsMatchComments, M_ENCODED, N_ENCODED, CLIENT_NAME, SERVER_NAME } from '../src/crypto/spake2.js';
import { decodePoint } from '../src/crypto/ed25519.js';

let fail = 0;
const check = (name, cond, extra = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond || !extra ? '' : '  ' + extra}`);
  if (!cond) fail++;
};

// The published x/y coordinates in BoringSSL's comments must match the decoded
// constants. This validates point decoding for arbitrary (non-base) points.
const { mOk, nOk } = spake2ConstantsMatchComments();
check('M matches published coordinates', mOk);
check('N matches published coordinates', nOk);

// Both sides, same password -> same key.
const pw = Buffer.from('123456');
const alice = new Spake2('client', pw);
const bob = new Spake2('server', pw);
const aMsg = alice.generateMsg();
const bMsg = bob.generateMsg();
check('messages are 32 bytes', aMsg.length === 32 && bMsg.length === 32);
const aKey = alice.processMsg(bMsg);
const bKey = bob.processMsg(aMsg);
check('both derive a key', aKey && bKey);
check('keys agree', aKey.equals(bKey), `${aKey?.toString('hex')} vs ${bKey?.toString('hex')}`);
check('key is 64 bytes', aKey.length === 64);

// Wrong password -> keys differ.
const bob2 = new Spake2('server', Buffer.from('654321'));
const bMsg2 = bob2.generateMsg();
const alice2 = new Spake2('client', pw);
const aMsg2 = alice2.generateMsg();
const k1 = alice2.processMsg(bMsg2);
const k2 = bob2.processMsg(aMsg2);
check('wrong password yields different keys', k1 && k2 && !k1.equals(k2));

// Names include the trailing NUL byte, as in adb.
check('names are 16 bytes with NUL', CLIENT_NAME.length === 16 && SERVER_NAME.length === 16 && CLIENT_NAME[15] === 0);

// Fresh instances must not repeat a message.
const r1 = new Spake2('client', pw); r1.generateMsg();
const r2 = new Spake2('client', pw); r2.generateMsg();
check('messages are random per run', !r1.msg.equals(r2.msg));

// Malformed peer message is rejected rather than throwing.
const bad = new Spake2('client', pw); bad.generateMsg();
check('rejects wrong-length peer message', bad.processMsg(Buffer.alloc(31)) === null);
const bad2 = new Spake2('client', pw); bad2.generateMsg();
check('rejects off-curve peer message', bad2.processMsg(Buffer.alloc(32, 0xff)) === null);

console.log(fail === 0 ? '\nall spake2 checks passed' : `\n${fail} check(s) failed`);
process.exit(fail === 0 ? 0 : 1);
