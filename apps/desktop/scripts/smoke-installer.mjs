#!/usr/bin/env node
// Smoke test for the Windows NSIS installer: upgrade over the running app (installer-hooks.nsh hook).
//
// 1. Install the previous version's installer (optional), then this build's installer, silently into a test directory.
// 2. Start lakar.exe (creates the MCP Node copy in %LOCALAPPDATA%\id.lakar.desktop\mcp and the daemon), a stdio MCP
//    server from an old config (lakar-node.exe in the install directory), an MCP server from the stable copy, and decoys:
//    lakar-node.exe in another directory and the runner's node.exe.
// 3. Reinstall silently (/S): it must succeed without a dialog; processes from the install directory stop, other
//    processes stay alive, the new files exist, and no *.old files are left.
// 4. Uninstall silently while the old-config MCP server is running: lakar-node.exe must be removed.
//
// Usage (Windows): node scripts/smoke-installer.mjs --installer <Lakar_x_x64-setup.exe> [--previous <setup.exe>]
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const installer = arg('--installer');
const previous = arg('--previous');
if (process.platform !== 'win32') throw new Error('smoke-installer.mjs only runs on Windows');
if (!installer) throw new Error('usage: smoke-installer.mjs --installer <setup.exe> [--previous <setup.exe>]');

const log = (m) => console.log(`smoke-installer: ${m}`);
function assert(cond, msg) {
  if (!cond) throw new Error(`FAILED: ${msg}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Long path (a runner may give TEMP in 8.3 form such as RUNNER~1) so path comparisons match.
const work = realpathSync.native(mkdtempSync(join(tmpdir(), 'lakar-installer-')));
// The space in the path tests how the hook quotes $INSTDIR.
const instDir = join(work, 'Lakar Smoke');
const appData = join(process.env.LOCALAPPDATA, 'id.lakar.desktop');
const stableNode = join(appData, 'mcp', 'lakar-node.exe');
const instNode = join(instDir, 'lakar-node.exe');
const mcpMain = join(instDir, 'resources', 'sidecar', 'mcp', 'dist', 'main.js');

/** Run the NSIS installer silently; `/D=` must be the last argument and unquoted. */
function runInstaller(exe, label) {
  const started = Date.now();
  const r = spawnSync(exe, ['/S', `/D=${instDir}`], { timeout: 240_000, windowsVerbatimArguments: true });
  log(`${label}: exit ${r.status} in ${Date.now() - started} ms`);
  assert(!r.error, `${label}: ${r.error?.message}`);
  assert(r.status === 0, `${label}: exit ${r.status}`);
  for (const f of ['lakar.exe', 'lakar-node.exe', 'uninstall.exe', join('resources', 'sidecar', 'daemon', 'dist', 'main.js')]) {
    assert(existsSync(join(instDir, f)), `${label}: ${f} is missing`);
  }
  const old = readdirSync(instDir).filter((f) => f.endsWith('.old'));
  assert(old.length === 0, `${label}: leftover ${old.join(', ')}`);
}

/** Process by PID → image path (null when it is gone). */
function imagePath(pid) {
  const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").ExecutablePath`], { encoding: 'utf8' });
  return out.trim() || null;
}

/** Long-running stdio process (the MCP server waits on stdin). */
function startHolder(exe, args, env = {}) {
  const child = spawn(exe, args, { env: { ...process.env, ...env }, stdio: ['pipe', 'ignore', 'ignore'] });
  child.on('error', (e) => log(`process ${exe}: ${e.message}`));
  return child;
}

async function waitFor(what, fn, ms = 90_000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn().catch(() => undefined);
    if (v) return v;
    if (Date.now() > end) throw new Error(`FAILED: ${what} did not happen within ${ms / 1000} s`);
    await sleep(500);
  }
}

const children = [];
try {
  if (previous) runInstaller(previous, 'install previous version');
  runInstaller(installer, 'install');

  // The app is running: daemon sidecar + MCP Node copy in app-data.
  const app = spawn(join(instDir, 'lakar.exe'), [], { stdio: 'ignore', detached: true });
  app.unref();
  const port = () => (existsSync(join(appData, 'port')) ? readFileSync(join(appData, 'port'), 'utf8').trim() : '7466');
  const conn = await waitFor('app lakard ready + /viewer/connections', async () => {
    const res = await fetch(`http://127.0.0.1:${port()}/viewer/connections`);
    const body = await res.json();
    return body.data?.mcp ? body.data : undefined;
  });
  log(`connections: ${JSON.stringify(conn.mcp)}`);
  assert(conn.mcp.command.toLowerCase() === stableNode.toLowerCase(), `the MCP command must be the stable copy ${stableNode}, got ${conn.mcp.command}`);
  assert(conn.mcp.args[0].toLowerCase() === mcpMain.toLowerCase(), `the MCP args must be ${mcpMain}`);

  // Old config (the installed lakar-node.exe) and new config (the stable copy), plus decoys.
  const env = { LAKAR_URL: conn.url };
  const oldMcp = startHolder(instNode, [mcpMain], env);
  const newMcp = startHolder(stableNode, [mcpMain], env);
  const decoyDir = join(work, 'decoy');
  mkdirSync(decoyDir);
  copyFileSync(instNode, join(decoyDir, 'lakar-node.exe'));
  const decoy = startHolder(join(decoyDir, 'lakar-node.exe'), ['-e', 'setInterval(() => {}, 1e6)']);
  const runnerNode = startHolder(process.execPath, ['-e', 'setInterval(() => {}, 1e6)']);
  children.push(oldMcp, newMcp, decoy, runnerNode);
  await sleep(2000);
  for (const c of [oldMcp, newMcp, decoy, runnerNode]) assert(c.exitCode === null && imagePath(c.pid), `test process PID ${c.pid} is not running`);

  runInstaller(installer, 'upgrade over the running app');

  assert(imagePath(oldMcp.pid) === null, 'the old-config MCP server (installed lakar-node.exe) must be stopped');
  assert(imagePath(app.pid) === null, 'lakar.exe must be stopped');
  const leftovers = execFileSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', `@(Get-CimInstance Win32_Process | ? { $_.ExecutablePath -like '${instDir.replace(/'/g, "''")}\\*' }).Count`],
    { encoding: 'utf8' },
  ).trim();
  assert(leftovers === '0', `${leftovers} processes from the install directory are still running`);
  assert(imagePath(newMcp.pid), 'the MCP server from the stable copy must stay alive');
  assert(imagePath(decoy.pid), 'lakar-node.exe outside the install directory must stay alive');
  assert(imagePath(runnerNode.pid), 'other node.exe processes must stay alive');
  log('upgrade: OK');

  // Uninstall while the old-config MCP server is running. `_?=` runs the uninstaller in place (synchronously).
  const oldMcp2 = startHolder(instNode, [mcpMain], env);
  children.push(oldMcp2);
  await sleep(1500);
  const un = spawnSync(join(instDir, 'uninstall.exe'), ['/S', `_?=${instDir}`], { timeout: 120_000, windowsVerbatimArguments: true });
  log(`uninstall: exit ${un.status}`);
  assert(un.status === 0, `uninstall exit ${un.status}`);
  assert(imagePath(oldMcp2.pid) === null, 'uninstall must stop the MCP server from the install directory');
  assert(!existsSync(instNode), 'lakar-node.exe must be removed on uninstall');
  assert(imagePath(newMcp.pid), 'uninstall without deleting app-data must not touch the stable copy');
  log('uninstall: OK');
} finally {
  for (const c of children) if (c.exitCode === null) c.kill();
  spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `Get-CimInstance Win32_Process -Filter "Name='lakar.exe'" | % { Stop-Process -Id $_.ProcessId -Force }`]);
}
