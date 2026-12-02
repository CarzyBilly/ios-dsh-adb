#!/usr/bin/env node
// Publish this repo to GitHub through the REST API — no git, no gh, no installs.
//
//   GITHUB_TOKEN=github_pat_xxx node tools/publish.mjs <owner> <repo> [--private] [--dry-run]
//
// The token needs, at minimum:
//   - fine-grained, "Contents: Read and write" on the target repo
//   - "Administration: Read and write" only if the repo does not exist yet
// Create the repo in the browser first and you can drop Administration entirely.
//
// Everything is one commit. Existing files with the same path are replaced;
// nothing is deleted. Private keys are refused.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const API = 'https://api.github.com';

// Never publish these.
const DENY = [
  /^adbkeys\//,
  /\.pem$/,
  /^\.git\//,
  /^node_modules\//,
  /^\.cli-test-/,
  /\.log$/,
  /^big\.bin$/,
  /^device-report\.txt$/,
  /\.tar$/,
];

const SKIP = new Set(['.DS_Store']);

function collect(dir = ROOT, prefix = '') {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (SKIP.has(entry.name) || DENY.some((re) => re.test(rel))) continue;
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collect(abs, rel));
    else if (entry.isFile()) out.push(rel);
  }
  return out.sort();
}

class HttpError extends Error {
  constructor(status, body) {
    super(`GitHub API ${status}: ${body}`);
    this.status = status;
  }
}

function makeClient(token) {
  return async function request(method, url, body) {
    const res = await fetch(url.startsWith('http') ? url : API + url, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        'user-agent': 'ios-dsh-adb-publish',
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON error page */ }
    if (!res.ok) throw new HttpError(res.status, (json?.message ?? text).slice(0, 300));
    return json;
  };
}

async function main() {
  const argv = process.argv.slice(2);
  const flags = new Set(argv.filter((a) => a.startsWith('--')));
  const [owner, repo] = argv.filter((a) => !a.startsWith('--'));
  const dryRun = flags.has('--dry-run');
  const token = process.env.GITHUB_TOKEN;

  const files = collect();
  const totalBytes = files.reduce((n, f) => n + fs.statSync(path.join(ROOT, f)).size, 0);

  console.log(`repository root : ${ROOT}`);
  console.log(`files to upload : ${files.length} (${(totalBytes / 1024).toFixed(1)} KiB)`);
  for (const f of files) console.log('  ' + f);

  if (files.some((f) => /^adbkeys\//.test(f) || /\.pem$/.test(f))) {
    throw new Error('refusing to publish: a private key is inside the repository');
  }
  if (!owner || !repo) {
    console.log('\nusage: GITHUB_TOKEN=... node tools/publish.mjs <owner> <repo> [--private] [--dry-run]');
    return dryRun ? 0 : 2;
  }
  if (!token) {
    throw new Error('set GITHUB_TOKEN (a token with Contents: read and write on this repo)');
  }
  if (dryRun) {
    console.log(`\n[dry run] would publish to ${owner}/${repo}`);
    return 0;
  }

  const api = makeClient(token);
  const branch = 'main';

  // 1. Make sure the repository exists.
  let repoInfo;
  try {
    repoInfo = await api('GET', `/repos/${owner}/${repo}`);
    console.log(`\nrepo exists: ${repoInfo.full_name} (${repoInfo.private ? 'private' : 'public'})`);
  } catch (err) {
    if (!(err instanceof HttpError) || err.status !== 404) throw err;
    console.log(`\nrepo ${owner}/${repo} not found, creating...`);
    repoInfo = await api('POST', '/user/repos', {
      name: repo,
      description: 'Wi-Fi ADB from an iPhone: pairing, shell and file transfer in pure Node',
      private: flags.has('--private'),
      auto_init: false,
    });
    console.log(`created: ${repoInfo.full_name}`);
  }

  // 2. Current head, if any.
  let parentSha = null;
  try {
    const ref = await api('GET', `/repos/${owner}/${repo}/git/ref/heads/${branch}`);
    parentSha = ref.object.sha;
    console.log(`existing head: ${parentSha.slice(0, 7)}`);
  } catch (err) {
    if (!(err instanceof HttpError) || err.status !== 409) throw err;
  }

  // 3. Blobs.
  const tree = [];
  for (const rel of files) {
    const content = fs.readFileSync(path.join(ROOT, rel));
    const blob = await api('POST', `/repos/${owner}/${repo}/git/blobs`, {
      content: content.toString('base64'),
      encoding: 'base64',
    });
    tree.push({ path: rel, mode: '100644', type: 'blob', sha: blob.sha });
    process.stdout.write(`  blob ${rel}\n`);
  }

  // 4. Tree, commit, ref.
  const treeRes = await api('POST', `/repos/${owner}/${repo}/git/trees`, { tree });
  const commit = await api('POST', `/repos/${owner}/${repo}/git/commits`, {
    message: 'ios-dsh-adb: Wi-Fi ADB client in pure Node\n\nPairing (TLS 1.3 + SPAKE2), shell with exit codes, and sync-based file transfer.\nVerified on a Mi Box 4 running Android 6.0.1.',
    tree: treeRes.sha,
    ...(parentSha ? { parents: [parentSha] } : {}),
  });

  if (parentSha) {
    await api('PATCH', `/repos/${owner}/${repo}/git/refs/heads/${branch}`, { sha: commit.sha, force: false });
  } else {
    await api('POST', `/repos/${owner}/${repo}/git/refs`, { ref: `refs/heads/${branch}`, sha: commit.sha });
  }

  console.log(`\npushed ${files.length} files in one commit: ${commit.sha.slice(0, 7)}`);
  console.log(`https://github.com/${owner}/${repo}`);
  return 0;
}

main()
  .then((code) => process.exit(code ?? 0))
  .catch((err) => {
    console.error(`publish: ${err.message}`);
    process.exit(1);
  });
