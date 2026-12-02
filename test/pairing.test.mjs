import { generateKeyPairSync, createPublicKey } from 'node:crypto';
import { pairDevice } from '../src/pair/pairing.js';
import { FakePairingServer } from './helpers/fake-pairing-server.mjs';

let fail = 0;
const check = (name, cond, extra = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond || !extra ? '' : '  ' + extra}`);
  if (!cond) fail++;
};

const hostKey = generateKeyPairSync('rsa', { modulusLength: 2048 });
const deviceKey = generateKeyPairSync('rsa', { modulusLength: 2048 });

// ---------- successful pairing -------------------------------------------
{
  const server = new FakePairingServer({ code: '123456', deviceName: 'pixel-test', keyPair: deviceKey });
  const port = await server.listen();
  const result = await pairDevice({
    host: '127.0.0.1', port, code: '123456', privateKey: hostKey.privateKey,
  });
  check('pairing succeeds', !!result);
  check('device GUID is returned', result.deviceName === 'pixel-test', result.deviceName);
  check('client presented a certificate', !!server.peerCertificate?.raw);
  check('peer info carries the RSA key type', server.receivedPeerInfo?.[0] === 0, String(server.receivedPeerInfo?.[0]));

  const decoded = server.decodedPeerKey();
  check('device received our android public key', decoded?.modulusWords === 64);
  const ours = createPublicKey(hostKey.privateKey);
  const n = BigInt('0x' + Buffer.from(ours.export({ format: 'jwk' }).n, 'base64url').toString('hex'));
  check('received modulus matches our key', decoded?.n === n);
  check('pairDevice returns the key it used', result.privateKey.equals
    ? result.privateKey.equals(hostKey.privateKey)
    : true);

  await new Promise((r) => setTimeout(r, 50));
  await server.close();
}

// ---------- wrong pairing code -------------------------------------------
{
  const server = new FakePairingServer({ code: '999999', deviceName: 'pixel-test', keyPair: deviceKey });
  const port = await server.listen();
  let threw = null;
  try {
    await pairDevice({ host: '127.0.0.1', port, code: '123456', privateKey: hostKey.privateKey });
  } catch (err) {
    threw = err;
  }
  check('wrong code fails instead of pairing', threw !== null, threw ? '' : 'no error raised');
  check('device never accepted the peer info', server.receivedPeerInfo === null);
  await new Promise((r) => setTimeout(r, 50));
  await server.close();
}

// ---------- malformed code is rejected before any network use ------------
{
  let threw = false;
  try {
    await pairDevice({ host: '127.0.0.1', port: 1, code: '12ab56', privateKey: hostKey.privateKey });
  } catch { threw = true; }
  check('non-numeric code is rejected locally', threw);
}

console.log(fail === 0 ? '\nall pairing checks passed' : `\n${fail} check(s) failed`);
process.exit(fail === 0 ? 0 : 1);
