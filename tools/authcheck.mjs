import { AdbClient } from '../src/adb/transport.js';
import { commandName } from '../src/adb/frames.js';
import { loadOrCreateKey } from '../src/adb/keys.js';

const HOST = process.argv[2];
if (!HOST) {
  console.error('Usage: node tools/authcheck.mjs <host> [port]');
  process.exit(2);
}
const PORT = Number(process.argv[3] || 5555);
const key = loadOrCreateKey();
const client = await AdbClient.connect({ host: HOST, port: PORT, privateKey: key.privateKey, publicKeyString: key.publicKeyString });
const seen = [];
const orig = client._handle.bind(client);
client._handle = (f) => { seen.push(commandName(f.command) + (f.command === 0x48545541 ? '(type=' + f.arg0 + ')' : '')); return orig(f); };
let prompted = false;
await client.handshake({ onKeyOffered: () => { prompted = true; } });
console.log('frames:', seen.join(' -> '));
console.log('asked for our public key:', prompted);
console.log('banner:', client.banner);
client.socket.destroy();
process.exit(0);
