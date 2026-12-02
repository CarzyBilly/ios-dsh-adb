// Diagnostic: probe a device for ADB over TCP and report what it answers.
import net from 'node:net';
import { encodeFrame, FrameReader, A_CNXN, A_AUTH, A_STLS, A_VERSION, MAX_PAYLOAD, commandName } from '../src/adb/frames.js';

const host = process.argv[2];
if (!host) {
  console.error('Usage: node tools/probe.mjs <host> [port,port,…]');
  process.exit(2);
}
const ports = (process.argv[3] || '5555').split(',').map(Number);

function probe(host, port, timeoutMs = 4000) {
  return new Promise((resolve) => {
    const started = Date.now();
    const sock = net.createConnection({ host, port });
    const done = (result) => { sock.destroy(); resolve(result); };
    const timer = setTimeout(() => done({ port, ok: false, error: 'timeout' }), timeoutMs);
    sock.once('connect', () => {
      clearTimeout(timer);
      done({ port, ok: true, ms: Date.now() - started });
    });
    sock.once('error', (err) => { clearTimeout(timer); done({ port, ok: false, error: err.code || err.message }); });
  });
}

const results = [];
for (const port of ports) {
  const r = await probe(host, port);
  results.push(r);
  console.log(`port ${port}: ${r.ok ? `open (${r.ms}ms)` : r.error}`);
}

const open = results.find((r) => r.ok);
if (!open) {
  console.log('\nno open ADB port; nothing else to do');
  process.exit(0);
}

// Speak ADB and print the first few frames.
const sock = net.createConnection({ host, port: open.port });
const reader = new FrameReader(sock);
await new Promise((resolve, reject) => {
  sock.once('connect', resolve);
  sock.once('error', reject);
});
console.log(`\nconnected to ${host}:${open.port}, sending CNXN`);
sock.write(encodeFrame(A_CNXN, A_VERSION, MAX_PAYLOAD, Buffer.from('host::features=cmd,shell_v2\0', 'latin1')));

const deadline = Date.now() + 8000;
while (Date.now() < deadline) {
  let frame;
  try {
    frame = await Promise.race([
      reader.read(),
      new Promise((r) => setTimeout(() => r(null), deadline - Date.now())),
    ]);
  } catch (err) {
    console.log('read error:', err.message);
    break;
  }
  if (!frame) break;
  const name = commandName(frame.command);
  let detail = '';
  if (frame.command === A_CNXN) detail = frame.data.toString('latin1').replace(/\0+$/, '');
  if (frame.command === A_AUTH) detail = `auth type=${frame.arg0} tokenLen=${frame.length}`;
  if (frame.command === A_STLS) detail = 'peer requires STLS (TLS), unsupported by this client';
  console.log(`<- ${name} arg0=${frame.arg0} arg1=${frame.arg1} len=${frame.length} ${detail}`);
  if (frame.command === A_CNXN) break;
}
sock.destroy();
process.exit(0);
