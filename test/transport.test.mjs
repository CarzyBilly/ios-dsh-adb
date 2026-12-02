import { generateKeyPairSync, createPublicKey } from 'node:crypto';
import { encodeFrame, decodeHeader, checksum, FrameReader, A_CNXN } from '../src/adb/frames.js';
import { AdbClient } from '../src/adb/transport.js';
import { SyncClient } from '../src/adb/sync.js';
import { formatAdbPublicKey, encodeAndroidPublicKey } from '../src/crypto/android-pubkey.js';
import { FakeAdbDevice } from './helpers/fake-adb-device.mjs';

let fail = 0;
const check = (name, cond, extra = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond || !extra ? '' : '  ' + extra}`);
  if (!cond) fail++;
};

// ---------- framing -------------------------------------------------------
{
  const data = Buffer.from('hello');
  const frame = encodeFrame(A_CNXN, 1, 2, data);
  const h = decodeHeader(frame.subarray(0, 24));
  check('frame header decodes', h.command === A_CNXN && h.arg0 === 1 && h.arg1 === 2 && h.length === 5);
  check('magic is the command complement', h.ok && h.magic === ((A_CNXN ^ 0xffffffff) >>> 0));
  check('checksum is the byte sum', h.checksum === checksum(data));
  check('payload follows the header', frame.subarray(24).toString() === 'hello');

  const bad = Buffer.from(frame);
  bad[20] ^= 0xff;
  check('corrupt magic is detected', decodeHeader(bad.subarray(0, 24)).ok === false);
}

const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const publicKey = createPublicKey(privateKey);
const publicKeyString = formatAdbPublicKey(publicKey, 'tester@dsh');

// ---------- AUTH signature semantics -------------------------------------
// adbd verifies with RSA_verify(NID_sha1, token, ...): the token is the digest,
// so a signature produced by sign('sha1', token) must be rejected.
{
  const { privateEncrypt, publicDecrypt, constants, sign } = await import('node:crypto');
  const prefix = Buffer.from('3021300906052b0e03021a05000414', 'hex');
  const token = Buffer.from('0123456789abcdef0123', 'hex');
  const good = privateEncrypt({ key: privateKey, padding: constants.RSA_PKCS1_PADDING },
    Buffer.concat([prefix, token]));
  const bad = sign('sha1', token, { key: privateKey, padding: constants.RSA_PKCS1_PADDING });
  const recovered = publicDecrypt({ key: publicKey, padding: constants.RSA_PKCS1_PADDING }, good);
  check('signature is over DigestInfo || token', recovered.equals(Buffer.concat([prefix, token])));
  const recoveredBad = publicDecrypt({ key: publicKey, padding: constants.RSA_PKCS1_PADDING }, bad);
  check('double-hashed signature does not match DigestInfo', !recoveredBad.equals(Buffer.concat([prefix, token])));
}

// ---------- handshake with a known key -----------------------------------

{
  const device = new FakeAdbDevice({ knownKey: publicKey });
  const port = await device.listen();
  const client = await AdbClient.connect({ host: '127.0.0.1', port, privateKey, publicKeyString });
  await client.handshake();
  check('authenticates with a known key', client.banner?.startsWith('device::'), client.banner || 'no banner');
  check('parses device features', client.features.has('shell_v2') && client.features.has('cmd'));
  check('never asked for the public key', device.authRequests.length === 1 && device.authRequests[0] === 2);

  const res = await client.shell('echo hi');
  check('shell v2 returns stdout', res.stdout.toString() === 'ran:echo hi\n', JSON.stringify(res.stdout.toString()));
  check('shell v2 returns the exit code', res.exitCode === 0, String(res.exitCode));

  await client.close();
  await device.close();
}

// ---------- handshake with an unknown key --------------------------------
{
  const device = new FakeAdbDevice({ knownKey: createPublicKey(generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey) });
  const port = await device.listen();
  const client = await AdbClient.connect({ host: '127.0.0.1', port, privateKey, publicKeyString });
  await client.handshake();
  check('offers the public key when unknown', device.authRequests.includes(3), device.authRequests.join(','));
  check('offered key has the android encoding', device.offeredKey && device.offeredKey.modulusWords === 64);
  check('offered key text has user@host', / tester@dsh\0$/.test(device.offeredKeyText), JSON.stringify(device.offeredKeyText?.slice(-12)));
  await client.close();
  await device.close();
}

// ---------- exit status passthrough --------------------------------------
{
  const device = new FakeAdbDevice({
    knownKey: publicKey,
    shell: (cmd) => ({ stdout: '', stderr: '', exit: cmd === 'exit 3' ? 3 : 0 }),
  });
  const port = await device.listen();
  const client = await AdbClient.connect({ host: '127.0.0.1', port, privateKey, publicKeyString });
  await client.handshake();
  const res = await client.shell('exit 3');
  check('shell reports non-zero exit', res.exitCode === 3, String(res.exitCode));
  await client.close();
  await device.close();
}

// ---------- sync push / pull ---------------------------------------------
{
  let pushedFile = null;
  const device = new FakeAdbDevice({
    knownKey: publicKey,
    sync: {
      onPush: (path, mode, data) => { pushedFile = { path, mode, data }; },
      files: { '/remote/hello.txt': Buffer.from('pulled contents') },
    },
  });
  const port = await device.listen();
  const client = await AdbClient.connect({ host: '127.0.0.1', port, privateKey, publicKeyString });
  await client.handshake();
  const sync = await SyncClient.open(client);

  await sync.push('/data/local/tmp/x.bin', 0o644, Buffer.from('payload-bytes'));
  check('push delivers path', pushedFile?.path === '/data/local/tmp/x.bin', pushedFile?.path);
  check('push delivers mode', pushedFile?.mode === 0o644, String(pushedFile?.mode));
  check('push delivers data', pushedFile?.data.toString() === 'payload-bytes');

  const pulled = await sync.pull('/remote/hello.txt');
  check('pull returns file contents', pulled.toString() === 'pulled contents', pulled.toString());

  await sync.close();
  await client.close();
  await device.close();
}

console.log(fail === 0 ? '\nall transport checks passed' : `\n${fail} check(s) failed`);
process.exit(fail === 0 ? 0 : 1);
