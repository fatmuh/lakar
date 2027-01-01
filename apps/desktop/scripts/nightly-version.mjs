// Compute the nightly version for release.yml: `<B>-nightly.<T>`.
//   B = the highest stable tag `vX.Y.Z` with patch + 1  (e.g. v0.1.8 → 0.1.9)
//   T = UTC time, YYYYMMDDHHmm (a numeric identifier, to keep MSI/legal and semver happy)
// The result is always > the last stable (the pre-release x.y.z+1 is < x.y.z+1 but > x.y.z) and increases
// from night to night through T. Pre-release/`nightly` tags are ignored: only final releases raise B.
// Usage: node nightly-version.mjs --tags <file with one tag per line | - for stdin> --now <ISO>
import { readFileSync } from 'node:fs';
import process from 'node:process';

function usage() {
  return 'usage: nightly-version.mjs --tags <file|-> --now <ISO 8601>';
}

function fail(message) {
  console.error(`nightly-version: ${message}`);
  process.exit(1);
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i];
    if (!key.startsWith('--')) fail(`unknown argument: ${key}`);
    args[key.slice(2)] = argv[i + 1];
    if (args[key.slice(2)] === undefined) fail(`argument ${key} needs a value`);
  }
  for (const k of ['tags', 'now']) {
    if (!args[k]) fail(`argument --${k} is required. ${usage()}`);
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));

let raw;
try {
  raw = args.tags === '-' ? readFileSync(0, 'utf8') : readFileSync(args.tags, 'utf8');
} catch (e) {
  fail(`cannot read the tag list: ${args.tags} (${e.message})`);
}

// Final release tags only; pre-releases (v1.2.3-rc1) and `nightly` do not raise the baseline.
const STABLE = /^v(\d+)\.(\d+)\.(\d+)$/;
const tags = raw
  .split(/\r?\n/)
  .map((t) => t.trim())
  .map((t) => STABLE.exec(t))
  .filter((m) => m !== null)
  .map((m) => [Number(m[1]), Number(m[2]), Number(m[3])]);

if (tags.length === 0) fail('tidak ada tag stable vX.Y.Z di daftar — baseline tidak bisa diturunkan');

// Sort by semver, not lexically: v0.1.10 > v0.1.9.
tags.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
const [major, minor, patch] = tags[tags.length - 1];
const base = `${major}.${minor}.${patch + 1}`;

const now = new Date(args.now);
if (Number.isNaN(now.getTime())) fail(`--now is not a valid date: ${args.now}`);
const pad = (n) => String(n).padStart(2, '0');
const t = `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}`;

console.log(`${base}-nightly.${t}`);
