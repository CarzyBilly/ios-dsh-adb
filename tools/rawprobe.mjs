import net from 'node:net';
import { encodeFrame, A_CNXN, A_VERSION, MAX_PAYLOAD } from '../src/adb/frames.js';

const host = process.argv[2];
if (!host) {
  console.error('Usage: node tools/rawprobe.mjs <host> [port]');
  process.exit(2);
}
const port = Number(process.argv[3] || 5555);
const sock = net.createConnection({ host, port });
console.log('t0 connect');
sock.on('connect', () => {
  console.log('connected');
  const frame = encodeFrame(A_CNXN, A_VERSION, MAX_PAYLOAD, Buffer.from('host::\0', 'latin1'));
  console.log('sending CNXN', frame.length, 'bytes');
  sock.write(frame);
});
let total = 0;
sock.on('data', (d) => {
  total += d.length;
  console.log('DATA', d.length, 'bytes:', d.subarray(0, 64).toString('hex'));
  if (d.length >= 24) {
    const cmd = d.readUInt32LE(0);
    console.log('  cmd', cmd.toString(16), 'arg0', d.readUInt32LE(4), 'arg1', d.readUInt32LE(8), 'len', d.readUInt32LE(12));
  }
});
sock.on('end', () => console.log('END (peer closed) total', total));
sock.on('close', () => { console.log('CLOSED total', total); process.exit(0); });
sock.on('error', (e) => console.log('ERROR', e.code, e.message));
sock.setTimeout(10000, () => { console.log('TIMEOUT total', total); sock.destroy(); process.exit(0); });
