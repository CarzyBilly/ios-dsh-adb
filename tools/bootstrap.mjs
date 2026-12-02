#!/usr/bin/env node
// Install ios-dsh-adb in the DSH Go local engine on iPhone.
//
//   node bootstrap.mjs                      # uses the repository field in package.json
//   node bootstrap.mjs --repo owner/name    # explicit
//   node bootstrap.mjs --from ./x.tar.gz    # offline: install from a local archive
//   node bootstrap.mjs --dir ./ios-dsh-adb      # install location (default: ./ios-dsh-adb)
//
// Downloads the repository tarball, extracts it with a built-in tar reader (the
// iOS runtime has no child_process, so no system tar), then self-checks by
// running the SPAKE2 agreement test from the installed copy.
//
// See the project README for installing the Agent Skill.

import fs from 'node:fs';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) continue;
    const key = argv[i].slice(2);
    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--')) args[key] = true;
    else { args[key] = value; i++; }
  }
  return args;
}

function repoFromPackageJson() {
  try {
    const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    const url = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url;
    const m = /github\.com[/:]([^/]+)\/([^/.]+)/.exec(url ?? '');
    if (m) return `${m[1]}/${m[2]}`;
  } catch { /* ignore */ }
  return null;
}

/** Minimal ustar reader: regular files only, skips pax/global headers. */
function untar(buf) {
  const files = [];
  let off = 0;
  while (off + 512 <= buf.length) {
    const header = buf.subarray(off, off + 512);
    if (header.every((b) => b === 0)) break;

    const rawName = header.subarray(0, 100).toString('utf8').replace(/\0[\s\S]*$/, '');
    const sizeField = header.subarray(124, 136).toString('ascii').replace(/\0[\s\S]*$/, '').trim();
    const size = parseInt(sizeField || '0', 8) || 0;
    const type = String.fromCharCode(header[156] || 0x30);
    const prefix = header.subarray(345, 500).toString('utf8').replace(/\0[\s\S]*$/, '');
    const name = prefix ? `${prefix}/${rawName}` : rawName;
    const dataStart = off + 512;
    const data = buf.subarray(dataStart, dataStart + size);

    if (type === '0' || type === '\0' || type === '7') files.push({ path: name, data });
    off = dataStart + Math.ceil(size / 512) * 512;
  }
  return files;
}

async function selfCheck(dir) {
  const spakePath = path.join(dir, 'src', 'crypto', 'spake2.js');
  const { Spake2 } = await import('file://' + spakePath);
  const pw = Buffer.from('123456');
  const a = new Spake2('client', pw);
  const b = new Spake2('server', pw);
  const am = a.generateMsg();
  const bm = b.generateMsg();
  const ak = a.processMsg(bm);
  const bk = b.processMsg(am);
  if (!ak || !bk || !ak.equals(bk)) throw new Error('SPAKE2 self-check failed');
  if (!fs.existsSync(path.join(dir, 'bin', 'adb-wifi.mjs'))) throw new Error('CLI missing after install');
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const target = path.resolve(args.dir ?? 'ios-dsh-adb');
  const repo = args.repo ?? repoFromPackageJson();
  if (fs.existsSync(target)) throw new Error(`install directory already exists: ${target}`);

  let archive;
  if (args.from) {
    archive = fs.readFileSync(path.resolve(args.from));
    if (String(args.from).endsWith('.gz')) archive = gunzipSync(archive);
  } else {
    if (!repo) throw new Error('no repository configured; pass --repo owner/name');
    const url = `https://codeload.github.com/${repo}/tar.gz/refs/heads/main`;
    console.log(`downloading ${url}`);
    const res = await fetch(url, { headers: { 'user-agent': 'ios-dsh-adb-bootstrap' } });
    if (!res.ok) throw new Error(`download failed: HTTP ${res.status}`);
    archive = gunzipSync(Buffer.from(await res.arrayBuffer()));
  }

  const entries = untar(archive);
  if (entries.length === 0) throw new Error('archive looks empty');

  // GitHub tarballs wrap everything in a single "<repo>-<ref>/" directory.
  const roots = new Set(entries.map((e) => e.path.split('/')[0]));
  if (roots.size !== 1) throw new Error(`unexpected archive layout: ${[...roots].join(', ')}`);
  const rootPrefix = [...roots][0] + '/';

  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.mkdirSync(target);

  for (const entry of entries) {
    const rel = entry.path.slice(rootPrefix.length);
    if (!rel) continue;
    const abs = path.join(target, rel);
    if (!abs.startsWith(target + path.sep)) throw new Error(`refusing path traversal: ${entry.path}`);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, entry.data);
  }

  await selfCheck(target);

  console.log(`installed ${repo ?? 'archive'} -> ${target}`);
  console.log('self-check: SPAKE2 agreement OK, CLI present');

  const skillSource = path.join(target, 'skills', 'android-adb');
  if (fs.existsSync(skillSource)) {
    console.log('');
    console.log('Skill file:');
    console.log(`  ${skillSource}`);
    console.log('In DSH Go on your iPhone, copy this directory into the local engine\'s ~/.dsh/skills/.');
  }
}

main().catch((err) => {
  console.error(`bootstrap: ${err.message}`);
  process.exit(1);
});
