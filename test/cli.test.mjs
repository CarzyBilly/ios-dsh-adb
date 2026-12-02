import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { generateKeyPairSync } from 'node:crypto';
import { FakeAdbDevice } from './helpers/fake-adb-device.mjs';
import { main as cliMain } from '../bin/adb-wifi.mjs';

let fail = 0;
const check = (name, cond, extra = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond || !extra ? '' : '  ' + extra}`);
  if (!cond) fail++;
};

const keyDir = fs.mkdtempSync(path.join(process.cwd(), '.cli-test-'));
const prevHome = process.env.DSH_ADB_HOME;
process.env.DSH_ADB_HOME = keyDir;

const commands = [];
const device = new FakeAdbDevice({
  autoApprove: true,
  shell: (cmd) => { commands.push(cmd); return { stdout: `out:${cmd}\n`, stderr: '', exit: 0 }; },
  sync: {
    onPush: (p, m, d) => { commands.push(`push:${p}:${d.length}`); },
    files: { '/sdcard/x.txt': Buffer.from('from device') },
  },
});
const port = await device.listen();

try {
  const code = await cliMain(['shell', '--host', `127.0.0.1:${port}`, '--json', '--', 'echo hi']);
  check('shell subcommand exits 0', code === 0, String(code));
  check('shell subcommand reached the device', commands.includes('echo hi'), commands.join(','));

  const localFile = path.join(keyDir, 'upload.bin');
  fs.writeFileSync(localFile, 'uploaded!');
  const pushCode = await cliMain(['push', '--host', `127.0.0.1:${port}`, '--local', localFile, '--remote', '/sdcard/up.bin']);
  check('push subcommand exits 0', pushCode === 0, String(pushCode));
  check('push reached the device', commands.some((c) => c.startsWith('push:/sdcard/up.bin:9')), commands.join(','));

  const outFile = path.join(keyDir, 'download.txt');
  const pullCode = await cliMain(['pull', '--host', `127.0.0.1:${port}`, '--remote', '/sdcard/x.txt', '--local', outFile]);
  check('pull subcommand exits 0', pullCode === 0, String(pullCode));
  check('pulled file written', fs.readFileSync(outFile, 'utf8') === 'from device');

  check('key files created', fs.existsSync(path.join(keyDir, 'adbkey.pem')) && fs.existsSync(path.join(keyDir, 'adbkey.pub')));
} finally {
  if (prevHome === undefined) delete process.env.DSH_ADB_HOME; else process.env.DSH_ADB_HOME = prevHome;
  await new Promise((r) => setTimeout(r, 50));
  await device.close();
  fs.rmSync(keyDir, { recursive: true, force: true });
}

console.log(fail === 0 ? '\nall cli checks passed' : `\n${fail} check(s) failed`);
process.exit(fail === 0 ? 0 : 1);
