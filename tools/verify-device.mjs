import fs from 'node:fs';
import { randomBytes } from 'node:crypto';

const HOST = process.argv[2];
if (!HOST) {
  console.error('Usage: node tools/verify-device.mjs <host> [port]');
  process.exit(2);
}

const LOG = process.cwd() + '/device-report.txt';
fs.writeFileSync(LOG, '');
const log = (...a) => { fs.appendFileSync(LOG, a.join(' ') + '\n'); };
process.env.DSH_ADB_HOME = process.cwd() + '/adbkeys';
const { AdbClient } = await import('../src/adb/transport.js');
const { SyncClient } = await import('../src/adb/sync.js');
const { loadOrCreateKey } = await import('../src/adb/keys.js');

const key = loadOrCreateKey();
const t0 = Date.now();
const PORT = Number(process.argv[3] || 5555);
const client = await AdbClient.connect({ host: HOST, port: PORT, privateKey: key.privateKey, publicKeyString: key.publicKeyString });
await client.handshake({ timeoutMs: 30000 });
log(`connected in ${Date.now() - t0}ms`);
log('banner: ' + client.banner);
log('maxPayload: ' + client.maxPayload);

const sh = async (cmd) => {
  const r = await client.shell(cmd);
  return { out: r.stdout.toString().trim(), exit: r.exitCode };
};
for (const c of ['getprop ro.product.model', 'getprop ro.build.version.release', 'getprop ro.build.version.sdk', 'getprop ro.adb.secure', 'wm size', 'pm list packages -3']) {
  const r = await sh(c);
  const lines = r.out.split('\n');
  log(`$ ${c}\n  ${lines.slice(0, 4).join('\n  ')}${lines.length > 4 ? `\n  ... (${lines.length} lines)` : ''}`);
}

const sync = await SyncClient.open(client);
const small = Buffer.from('hello from ios-dsh-adb\n');
const big = randomBytes(100 * 1024);
fs.writeFileSync('big.bin', big);
for (const [name, data] of [['small', small], ['big(100KB)', big]]) {
  const remote = `/data/local/tmp/dsh-${name.replace(/[^a-z0-9]/gi, '')}.bin`;
  const start = Date.now();
  await sync.push(remote, 0o644, data);
  const st = await sync.stat(remote);
  const back = await sync.pull(remote);
  log(`${name}: push ${data.length}B -> stat size=${st.size} mode=0o${st.mode.toString(8)} -> pull ${back.length}B match=${back.equals(data)} (${Date.now() - start}ms)`);
}
await client.close();
log('OK');
process.exit(0);
