// Merge the `*.sig` files from the release.yml build matrix into `latest.json` for the static endpoint of
// tauri-plugin-updater (plugin.updater.endpoints in tauri.conf.json → GitHub Release "latest").
// The platform mapping follows Tauri's updater artifacts: NSIS `-setup.exe` over msi on Windows,
// one `.app.tar.gz` per architecture on macOS, and `.AppImage` (not .deb) on Linux. Other `.sig` files
// (e.g. `*.msi.sig`, `*.deb.sig`) are ignored on purpose: still uploaded to the Release, but not in latest.json.
// Usage: node make-latest-json.mjs --dir <sig-dir> --version <x.y.z> --tag <v*> --repo <owner/name>
//        [--notes-file <file>] [--out <file>]   (default --out: <dir>/latest.json)
// Fails when there is no `.sig` at all, or when an expected platform is missing or duplicated.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import process from 'node:process';

/** `.sig` suffix → Tauri platform; the url uses the artifact name (the sig name without `.sig`). */
const PLATFORMS = [
  { suffix: '_x64-setup.exe.sig', platform: 'windows-x86_64' },
  { suffix: '_x64.app.tar.gz.sig', platform: 'darwin-x86_64' },
  { suffix: '_aarch64.app.tar.gz.sig', platform: 'darwin-aarch64' },
  { suffix: '_amd64.AppImage.sig', platform: 'linux-x86_64' },
];

function usage() {
  return 'usage: make-latest-json.mjs --dir <dir> --version <x.y.z> --tag <tag> --repo <owner/repo> [--notes-file <file>] [--out <file>]';
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i];
    if (!key.startsWith('--')) fail(`unknown argument: ${key}`);
    args[key.slice(2)] = argv[i + 1];
    if (args[key.slice(2)] === undefined) fail(`argument ${key} needs a value`);
  }
  for (const k of ['dir', 'version', 'tag', 'repo']) {
    if (!args[k]) fail(`argument --${k} is required. ${usage()}`);
  }
  return args;
}

function fail(message) {
  console.error(`make-latest-json: ${message}`);
  process.exit(1);
}

const args = parseArgs(process.argv.slice(2));

let files;
try {
  files = readdirSync(args.dir);
} catch (e) {
  fail(`cannot read directory: ${args.dir} (${e.message})`);
}

const platforms = {};
const missing = [];
for (const { suffix, platform } of PLATFORMS) {
  const matches = files.filter((f) => f.endsWith(suffix));
  if (matches.length === 0) {
    missing.push(`${platform} (*${suffix})`);
    continue;
  }
  if (matches.length > 1) fail(`more than one sig for ${platform}: ${matches.join(', ')}`);
  const sigFile = matches[0];
  const signature = readFileSync(join(args.dir, sigFile), 'utf8').trim();
  if (!signature) fail(`empty sig: ${sigFile}`);
  platforms[platform] = {
    signature,
    url: `https://github.com/${args.repo}/releases/download/${args.tag}/${sigFile.slice(0, -'.sig'.length)}`,
  };
}
if (missing.length === PLATFORMS.length) fail(`no updater artifact .sig files in ${args.dir} (non-platform sigs such as .msi.sig/.deb.sig do not count)`);
if (missing.length > 0) fail(`missing updater platforms: ${missing.join('; ')}`);

let notes;
if (args['notes-file']) {
  try {
    notes = readFileSync(args['notes-file'], 'utf8').trim();
  } catch (e) {
    fail(`cannot read --notes-file: ${args['notes-file']} (${e.message})`);
  }
}

const latest = {
  version: args.version,
  ...(notes ? { notes } : {}),
  pub_date: new Date().toISOString(),
  platforms,
};

const out = args.out ?? join(args.dir, 'latest.json');
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, `${JSON.stringify(latest, null, 2)}\n`);
console.log(`latest.json → ${out} (${Object.keys(platforms).length} platforms)`);
