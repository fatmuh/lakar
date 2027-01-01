#!/usr/bin/env node
// Smoke test of the prepare-sidecar output, run exactly as the desktop app does: the bundled `lakar-node` runtime
// + `resources/sidecar/daemon` with the desktop env. Checks /status, /viewer/connections, /app/, then the bundled
// MCP server over stdio (status, read_skill, icon_search), and that the daemon stops cleanly when stdin is closed.
// Usage: node scripts/smoke-sidecar.mjs --target <rust-triple>
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const tauriDir = resolve(here, '..', 'src-tauri');
const sidecar = join(tauriDir, 'resources', 'sidecar');
const i = process.argv.indexOf('--target');
const target = i >= 0 ? process.argv[i + 1] : undefined;
if (!target) throw new Error('usage: smoke-sidecar.mjs --target <rust-triple>');
const node = join(tauriDir, 'binaries', `lakar-node-${target}${target.includes('windows') ? '.exe' : ''}`);
const daemonMain = join(sidecar, 'daemon', 'dist', 'main.js');
const mcpMain = join(sidecar, 'mcp', 'dist', 'main.js');

const log = (m) => console.log(`smoke-sidecar: ${m}`);
function assert(cond, msg) {
  if (!cond) throw new Error(`FAILED: ${msg}`);
}

const work = mkdtempSync(join(tmpdir(), 'lakar-smoke-'));
const config = join(work, 'config.toml');
writeFileSync(config, '# smoke\n');

const daemon = spawn(node, [daemonMain], {
  env: {
    ...process.env,
    LAKAR_PORT: '0',
    LAKAR_DATA_DIR: join(work, 'data'),
    LAKAR_CONFIG: config,
    LAKAR_BROWSER_CHANNEL: 'auto',
    LAKAR_VIEWER_DIR: join(sidecar, 'viewer'),
    LAKAR_MCP_ENTRY: mcpMain,
    LAKAR_EXIT_ON_STDIN_CLOSE: '1',
  },
  stdio: ['pipe', 'pipe', 'pipe'],
});
let output = '';
daemon.stdout.on('data', (d) => (output += d));
daemon.stderr.on('data', (d) => (output += d));
const exited = new Promise((res) => daemon.on('exit', (code) => res(code)));

try {
  const url = await new Promise((res, rej) => {
    const timer = setTimeout(() => rej(new Error(`daemon not ready within 60 s:\n${output}`)), 60_000);
    daemon.on('error', (e) => rej(e));
    daemon.on('exit', (code) => rej(new Error(`daemon exited (${code}):\n${output}`)));
    daemon.stdout.on('data', () => {
      const m = /listening on (http:\/\/127\.0\.0\.1:\d+)/.exec(output);
      if (m) {
        clearTimeout(timer);
        res(m[1]);
      }
    });
  });
  log(`daemon ${url}`);

  const status = await (await fetch(`${url}/status`)).json();
  assert(status.ok && status.data.node === `v${process.env.LAKAR_DESKTOP_NODE_VERSION || '26.13.1'}`, `/status: ${JSON.stringify(status).slice(0, 300)}`);
  assert(status.data.icons?.lucide && status.data.fonts?.missing?.length === 0, `icons/fonts incomplete: ${JSON.stringify({ icons: status.data.icons, fonts: status.data.fonts })}`);

  const conn = await (await fetch(`${url}/viewer/connections`)).json();
  assert(conn.ok && conn.data.mcp && resolve(conn.data.mcp.args[0]) === resolve(mcpMain), `/viewer/connections: ${JSON.stringify(conn)}`);
  assert(conn.data.mcp.env.LAKAR_URL === url, 'LAKAR_URL is not the daemon URL');

  // Write documents exactly as the app does (New file → first commit → restore): catches per-OS write regressions,
  // e.g. a directory fsync that Windows rejects.
  const post = async (path, body) => (await fetch(`${url}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
  const created = await post('/viewer/docs', { name: 'Smoke Test', board: { preset: 'desktop' } });
  assert(created.ok && created.data.slug === 'smoke-test' && created.data.rev === 1, `New file: ${JSON.stringify(created)}`);
  const doc = await (await fetch(`${url}/viewer/docs/smoke-test`)).json();
  assert(doc.ok && doc.data.doc.pages[0].children[0].width === 1440, `new document: ${JSON.stringify(doc).slice(0, 200)}`);
  const dup = await post('/viewer/docs/smoke-test/duplicate', {});
  assert(dup.ok, `Duplicate: ${JSON.stringify(dup)}`);
  log('New file + duplicate OK');

  const app = await fetch(`${url}/app/`);
  assert(app.ok && (app.headers.get('content-type') ?? '').startsWith('text/html'), `/app/ HTTP ${app.status}`);

  // Bundled stdio MCP → daemon: status, skills (the skill files are deployed), icons (the pruned lucide).
  const replies = await new Promise((res, rej) => {
    const mcp = spawn(node, [mcpMain], { env: { ...process.env, LAKAR_URL: url }, stdio: ['pipe', 'pipe', 'inherit'] });
    const got = new Map();
    let buf = '';
    const timer = setTimeout(() => {
      mcp.kill();
      rej(new Error(`MCP did not answer every request (got: ${[...got.keys()].join(',')})`));
    }, 60_000);
    mcp.stdout.on('data', (d) => {
      buf += d;
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        const msg = JSON.parse(line);
        if (msg.id !== undefined) got.set(msg.id, msg);
        if (got.size === 4) {
          clearTimeout(timer);
          mcp.stdin.end();
          res(got);
        }
      }
    });
    const send = (m) => mcp.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
    send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'smoke', version: '0' } } });
    send({ method: 'notifications/initialized' });
    const call = (id, name, args) => send({ id, method: 'tools/call', params: { name, arguments: args } });
    call(2, 'status', {});
    call(3, 'read_skill', { name: 'core' });
    call(4, 'icon_search', { query: 'arrow right' });
  });
  const text = (id) => {
    const r = replies.get(id);
    assert(!r.error && !r.result?.isError, `MCP id ${id}: ${JSON.stringify(r).slice(0, 400)}`);
    return r.result.content.map((c) => c.text ?? '').join('\n');
  };
  assert(text(2).includes('matches'), `MCP status: ${text(2).slice(0, 200)}`);
  assert(text(3).length > 500, 'read_skill core is empty');
  assert(/arrow-right/.test(text(4)), `icon_search: ${text(4).slice(0, 200)}`);
  log('MCP status, read_skill, icon_search OK');

  // Wait for the render pool to finish warming up (ready, or reporting an error such as no browser) before closing the
  // daemon: closing while a browser launch is in progress waits for that launch (existing pool behavior).
  // Without the render requirement (macOS x64 under Rosetta) a hanging launch is only logged and does not fail the release.
  const renderOptional = process.env.LAKAR_SMOKE_REQUIRE_RENDER === '0';
  let warming = false;
  let pool;
  // `auto` tries Chrome, Edge, then the system Chromium, each up to its own timeout: a slow runner can spend
  // more than a minute before the browser that works starts opening pages.
  const poolWaitS = renderOptional ? 60 : 180;
  const poolDeadline = Date.now() + poolWaitS * 1000;
  for (;;) {
    pool = (await (await fetch(`${url}/status`)).json()).data.pool;
    if (!pool || (pool.size > 0 && pool.ready === pool.size) || pool.lastError) break;
    if (renderOptional && Date.now() >= poolDeadline) {
      warming = true;
      log('render pool not warm within 60 s; skipped because LAKAR_SMOKE_REQUIRE_RENDER=0');
      break;
    }
    assert(Date.now() < poolDeadline, `render pool did not finish warming up within ${poolWaitS} s: ${JSON.stringify(pool)}\n${output}`);
    await new Promise((r) => setTimeout(r, 500));
  }
  log(`render pool: ${pool ? `${pool.ready}/${pool.size}${pool.browserVersion ? ` (browser ${pool.browserVersion})` : ''}${pool.lastError ? ` (${pool.lastError})` : ''}` : 'none'}`);
  if (process.env.LAKAR_SMOKE_REQUIRE_RENDER === '1') assert(pool && pool.ready === pool.size, 'render pool is not ready');

  daemon.stdin.end();
  const code = await Promise.race([exited, new Promise((r) => setTimeout(() => r('timeout'), warming ? 120_000 : 15_000))]);
  assert(code === 0, `daemon did not stop cleanly after stdin was closed (exit ${code}):\n${output}`);
  log('daemon stopped cleanly when stdin was closed');
  log('done');
} finally {
  if (daemon.exitCode === null) daemon.kill();
  rmSync(work, { recursive: true, force: true });
}
