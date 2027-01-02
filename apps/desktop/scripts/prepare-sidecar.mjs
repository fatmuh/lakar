#!/usr/bin/env node
// Prepare the desktop app sidecar before `tauri build`:
//   src-tauri/resources/sidecar/{daemon,mcp,viewer}  — output of `pnpm deploy --prod` (node-linker hoisted, no symlinks)
//   src-tauri/binaries/lakar-node-<target>[.exe]      — official Node runtime, SHA256 checked against SHASUMS256.txt
// Prerequisite: `pnpm build` in the repo root (dist of daemon, mcp, render, viewer).
// Usage: node scripts/prepare-sidecar.mjs [--target <rust-triple>] [--skip-deploy] [--skip-node]
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// The app's minimum macOS (bundle.macOS.minimumSystemVersion in tauri.conf.json) must be >= the minos of this Node binary
// (`otool -l <node> | grep minos`; Node 26.13.1 darwin-arm64 and darwin-x64 = 13.5). Raise both together.
const NODE_VERSION =process.env.LAKAR_DESKTOP_NODE_VERSION || '26.13.1';

/** Rust target triple → official Node distribution name. */
const NODE_DIST = {
  'x86_64-pc-windows-msvc': { platform: 'win-x64', ext: 'zip', bin: 'node.exe' },
  'aarch64-pc-windows-msvc': { platform: 'win-arm64', ext: 'zip', bin: 'node.exe' },
  'x86_64-apple-darwin': { platform: 'darwin-x64', ext: 'tar.gz', bin: 'bin/node' },
  'aarch64-apple-darwin': { platform: 'darwin-arm64', ext: 'tar.gz', bin: 'bin/node' },
  'x86_64-unknown-linux-gnu': { platform: 'linux-x64', ext: 'tar.xz', bin: 'bin/node' },
  'aarch64-unknown-linux-gnu': { platform: 'linux-arm64', ext: 'tar.xz', bin: 'bin/node' },
};

const here = dirname(fileURLToPath(import.meta.url));
const desktopDir = resolve(here, '..');
const repoRoot = resolve(desktopDir, '../..');
const tauriDir = join(desktopDir, 'src-tauri');
const sidecarDir = join(tauriDir, 'resources', 'sidecar');
const binDir = join(tauriDir, 'binaries');

function arg(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
const flag = (name) => process.argv.includes(name);

function hostTriple() {
  const out = execFileSync('rustc', ['-vV'], { encoding: 'utf8' });
  const m = /^host:\s*(\S+)/m.exec(out);
  if (!m) throw new Error('could not read the host target from `rustc -vV`');
  return m[1];
}

function log(msg) {
  console.log(`prepare-sidecar: ${msg}`);
}

/** Run pnpm (Windows needs a shell for pnpm.cmd; arguments are quoted because the shell joins them). */
function pnpm(args) {
  const win = process.platform === 'win32';
  const argv = win ? args.map((a) => (/[\s"]/.test(a) ? `"${a.replaceAll('"', '\\"')}"` : a)) : args;
  execFileSync('pnpm', argv, { cwd: repoRoot, stdio: 'inherit', shell: win });
}

/** Drop files the daemon never reads at runtime (saves ~60 MB and thousands of installer files). */
function prune(nodeModules) {
  const lucide = join(nodeModules, 'lucide-static');
  if (existsSync(lucide)) {
    rmSync(join(lucide, 'font'), { recursive: true, force: true });
    rmSync(join(lucide, 'sprite.svg'), { force: true });
    // The daemon reads dist/esm/lucide-static.mjs and resolves the package's `main` entry (packages/icons/src/data.ts
    // `packageRoot`); the other dist files are removed.
    const main = JSON.parse(readFileSync(join(lucide, 'package.json'), 'utf8')).main;
    const keep = new Set(['esm/lucide-static.mjs', ...(typeof main === 'string' ? [main.replace(/^\.\//, '').replace(/^dist\//, '')] : [])]);
    const dist = join(lucide, 'dist');
    const walk = (dir, rel) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const r = rel ? `${rel}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          if ([...keep].some((k) => k.startsWith(`${r}/`))) walk(join(dir, entry.name), r);
          else rmSync(join(dir, entry.name), { recursive: true, force: true });
        } else if (!keep.has(r)) rmSync(join(dir, entry.name), { force: true });
      }
    };
    if (existsSync(dist)) walk(dist, '');
  }
  // .bin shims can be symlinks (the daemon does not use them, and Tauri resources must not contain symlinks);
  // pnpm metadata is not needed at runtime.
  for (const meta of ['.bin', '.pnpm', '.modules.yaml', '.pnpm-workspace-state-v1.json']) {
    rmSync(join(nodeModules, meta), { recursive: true, force: true });
  }
}

function deploy(pkg, name) {
  const out = join(sidecarDir, name);
  log(`pnpm deploy ${pkg} → ${out}`);
  pnpm(['--filter', pkg, 'deploy', '--prod', '--config.node-linker=hoisted', out]);
  for (const f of ['pnpm-lock.yaml', 'pnpm-workspace.yaml', 'README.md']) rmSync(join(out, f), { force: true });
  prune(join(out, 'node_modules'));
}

function assertBuilt() {
  for (const rel of ['packages/daemon/dist/main.js', 'packages/mcp/dist/main.js', 'packages/render/dist/index.js', 'packages/viewer/dist/index.html']) {
    if (!existsSync(join(repoRoot, rel))) throw new Error(`${rel} does not exist yet; run \`pnpm build\` in the repo root first`);
  }
}

function prepareResources() {
  assertBuilt();
  rmSync(sidecarDir, { recursive: true, force: true });
  mkdirSync(sidecarDir, { recursive: true });
  deploy('@lakar/daemon', 'daemon');
  deploy('@lakar/mcp', 'mcp');
  cpSync(join(repoRoot, 'packages/viewer/dist'), join(sidecarDir, 'viewer'), { recursive: true });
  // The skill files must be included (packages/skills `files`), otherwise read_skill fails in the app.
  if (!existsSync(join(sidecarDir, 'daemon/node_modules/@lakar/skills/skills'))) {
    throw new Error('the skill files were not deployed (check "files" in packages/skills/package.json)');
  }
}

async function download(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(300_000) });
  if (!res.ok) throw new Error(`download of ${url} failed: HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

async function prepareNode(target) {
  const dist = NODE_DIST[target];
  if (!dist) throw new Error(`target ${target} is not supported (supported: ${Object.keys(NODE_DIST).join(', ')})`);
  const suffix = target.includes('windows') ? '.exe' : '';
  const outFile = join(binDir, `lakar-node-${target}${suffix}`);
  const marker = `${outFile}.version`;
  if (existsSync(outFile) && existsSync(marker) && readFileSync(marker, 'utf8').trim() === NODE_VERSION) {
    log(`Node ${NODE_VERSION} for ${target} is already there`);
    return;
  }
  const base = `https://nodejs.org/dist/v${NODE_VERSION}`;
  const archive = `node-v${NODE_VERSION}-${dist.platform}.${dist.ext}`;
  log(`downloading ${base}/${archive}`);
  const sums = (await download(`${base}/SHASUMS256.txt`)).toString('utf8');
  const expected = sums
    .split('\n')
    .map((l) => l.trim().split(/\s+/))
    .find(([, file]) => file === archive)?.[0];
  if (!expected) throw new Error(`${archive} is not in SHASUMS256.txt`);
  const data = await download(`${base}/${archive}`);
  const actual = createHash('sha256').update(data).digest('hex');
  if (actual !== expected) throw new Error(`SHA256 mismatch for ${archive}: ${actual} ≠ ${expected}`);

  const work = mkdtempSync(join(tmpdir(), 'lakar-node-'));
  try {
    const file = join(work, archive);
    writeFileSync(file, data);
    const inner = `node-v${NODE_VERSION}-${dist.platform}/${dist.bin}`;
    // tar reads tar.gz and tar.xz; on Windows use the built-in bsdtar (System32), which also reads zip.
    // GNU tar from Git Bash may come first in PATH and does not know zip.
    const tar = process.platform === 'win32' ? join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
    execFileSync(tar, ['-xf', archive, inner], { cwd: work, stdio: 'inherit' });
    mkdirSync(binDir, { recursive: true });
    cpSync(join(work, inner), outFile);
    if (!suffix) chmodSync(outFile, 0o755);
    writeFileSync(marker, `${NODE_VERSION}\n`);
    log(`Node ${NODE_VERSION} → ${outFile} (${(statSync(outFile).size / 1048576).toFixed(1)} MB)`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (!flag('--skip-deploy')) prepareResources();
if (!flag('--skip-node')) await prepareNode(arg('--target') || hostTriple());
log('done');
