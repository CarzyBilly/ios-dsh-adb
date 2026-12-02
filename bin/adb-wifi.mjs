#!/usr/bin/env node
// ios-dsh-adb — Wi-Fi ADB for DSH Go on iPhone.
//
//   pair   --host <ip:pairPort> --code <6 digits>
//   shell  --host <ip:port> [--json] -- <command>
//   push   --host <ip:port> --local <file> --remote <path> [--mode 644]
//   pull   --host <ip:port> --remote <path> [--local <file>]
//   stat   --host <ip:port> --remote <path>
//
// Exit codes: 0 success, 1 runtime failure, 2 usage error.

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { pairDevice } from '../src/pair/pairing.js';
import { AdbClient } from '../src/adb/transport.js';
import { SyncClient } from '../src/adb/sync.js';
import { loadOrCreateKey } from '../src/adb/keys.js';

const USAGE = `ios-dsh-adb — Connect to Android over Wi-Fi from DSH Go on iPhone

Usage:
  ios-dsh-adb pair  --host <ip:PAIRING_PORT> --code <123456>
  ios-dsh-adb shell --host <ip:PORT> [--json] -- <command>
  ios-dsh-adb push  --host <ip:PORT> --local <file> --remote <path> [--mode 644]
  ios-dsh-adb pull  --host <ip:PORT> --remote <path> [--local <file>]
  ios-dsh-adb stat  --host <ip:PORT> --remote <path>

Options:
  --host <ip:port>   device address (required)
  --key-dir <dir>    where the RSA key lives (default: ./adbkeys)
  --identity <s>     "user@host" shown in the device's approval dialog
  --json             machine-readable output (pull requires --local)
  --timeout <ms>     ADB handshake or pairing timeout (default: 60000)

Use a legacy TCP ADB port for shell and file operations (often 5555).
Android 11+ system Wireless debugging uses STLS for its main connection, which
this client does not support. The experimental "pair" command uses the port
shown in the pairing dialog.
`;

function parseHost(value) {
  const idx = value.lastIndexOf(':');
  if (idx === -1) throw new UsageError(`--host must be host:port, got "${value}"`);
  const host = value.slice(0, idx);
  const port = Number(value.slice(idx + 1));
  if (!host) throw new UsageError(`--host is missing the address: "${value}"`);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new UsageError(`--host has an invalid port: "${value}"`);
  }
  return { host, port };
}

class UsageError extends Error {}

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') { args._.push(...argv.slice(i + 1)); break; }
    if (a === '--json') { args.json = true; continue; }
    if (a === '-h' || a === '--help') { args.help = true; continue; }
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) {
        throw new UsageError(`--${key} needs a value`);
      }
      args[key] = value;
      i++;
      continue;
    }
    args._.push(a);
  }
  return args;
}

function require(args, name) {
  if (args[name] === undefined) throw new UsageError(`missing --${name}`);
  return args[name];
}

async function connect(args, key) {
  const { host, port } = parseHost(require(args, 'host'));
  const client = await AdbClient.connect({
    host,
    port,
    privateKey: key.privateKey,
    publicKeyString: key.publicKeyString,
  });
  await client.handshake({
    timeoutMs: args.timeout ? Number(args.timeout) : 60000,
    onKeyOffered: () => process.stderr.write('waiting for approval on the device...\n'),
  });
  return client;
}

export async function main(argvOverride = null) {
  const argv = argvOverride ?? process.argv.slice(2);
  if (argv.length === 0 || argv[0] === '-h' || argv[0] === '--help') {
    process.stdout.write(USAGE);
    return argv.length === 0 ? 2 : 0;
  }

  const command = argv[0];
  const known = ['pair', 'shell', 'push', 'pull', 'stat'];
  if (!known.includes(command)) {
    throw new UsageError(`unknown command "${command}"`);
  }

  const args = parseArgs(argv.slice(1));
  if (args.help) {
    process.stdout.write(USAGE);
    return 0;
  }

  const key = loadOrCreateKey({ dir: args['key-dir'], userHost: args.identity });

  if (command === 'pair') {
    const { host, port } = parseHost(require(args, 'host'));
    const result = await pairDevice({
      host,
      port,
      code: require(args, 'code'),
      privateKey: key.privateKey,
      userHost: args.identity ?? key.publicKeyString.split(' ')[1],
      timeoutMs: args.timeout ? Number(args.timeout) : 60000,
    });
    if (args.json) {
      process.stdout.write(JSON.stringify({ ok: true, device: result.deviceName }) + '\n');
    } else {
      process.stdout.write(`paired with ${result.deviceName}\n`);
    }
    return 0;
  }

  const client = await connect(args, key);
  try {
    if (command === 'shell') {
      const cmd = args._.join(' ');
      if (!cmd) throw new UsageError('shell needs a command after --');
      const res = await client.shell(cmd);
      if (args.json) {
        process.stdout.write(JSON.stringify({
          exit: res.exitCode,
          stdout: res.stdout.toString(),
          stderr: res.stderr.toString(),
        }) + '\n');
      } else {
        process.stdout.write(res.stdout);
        process.stderr.write(res.stderr);
      }
      // Android 9+ reports a real status; older devices pass null.
      return res.exitCode ?? 0;
    }

    const sync = await SyncClient.open(client);
    if (command === 'push') {
      const local = require(args, 'local');
      const data = fs.readFileSync(local);
      const mode = args.mode ? parseInt(args.mode, 8) : 0o644;
      const res = await sync.push(require(args, 'remote'), mode, data);
      if (args.json) process.stdout.write(JSON.stringify(res) + '\n');
      else process.stdout.write(`pushed ${res.bytes} bytes to ${res.path}\n`);
      return 0;
    }

    if (command === 'pull') {
      const data = await sync.pull(require(args, 'remote'));
      if (args.json && !args.local) throw new UsageError('--json with no --local would mix JSON and file bytes');
      if (args.local) {
        fs.mkdirSync(path.dirname(path.resolve(args.local)), { recursive: true });
        fs.writeFileSync(args.local, data);
        if (!args.json) process.stdout.write(`pulled ${data.length} bytes to ${args.local}\n`);
      } else {
        process.stdout.write(data);
      }
      if (args.json) process.stdout.write(JSON.stringify({ bytes: data.length }) + '\n');
      return 0;
    }

    const st = await sync.stat(require(args, 'remote'));
    if (args.json) process.stdout.write(JSON.stringify(st) + '\n');
    else process.stdout.write(`${args.remote}: mode=0o${(st.mode & 0o777).toString(8)} size=${st.size} mtime=${st.mtime}\n`);
    return 0;
  } finally {
    await client.close().catch(() => {});
  }
}

let entryPath;
if (process.argv[1]) {
  try { entryPath = fs.realpathSync(process.argv[1]); } catch { /* no file entry point */ }
}
const invokedDirectly = entryPath && import.meta.url === pathToFileURL(entryPath).href;
if (invokedDirectly) {
  main()
    .then((code) => process.exit(code ?? 0))
    .catch((err) => {
      if (err instanceof UsageError) {
        process.stderr.write(`ios-dsh-adb: ${err.message}\n\n${USAGE}`);
        process.exit(2);
      }
      process.stderr.write(`ios-dsh-adb: ${err.message}\n`);
      process.exit(1);
    });
}
