// Story 12: warm render pool (AD-18), status/session/boards/inspect/export/skills endpoints, config.toml.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readdirSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { Page } from 'playwright-core';
import { LAKAR_VERSION, SCHEMA_VERSION } from '@lakar/schema';
import { INSPECT_MAX_BYTES, RenderPool, inspectFit, loadConfig, parseFlatToml, startDaemon, type RunningDaemon } from './index.js';
import { decodePng, readPngSize } from './png.js';
import { chromiumInstalled } from '../../../tests/support/browser.ts';
import { postJson, type LakardBody } from '../../../tests/support/http.ts';

// The test never uses a real Unsplash key: the default key file is redirected to a path that does not exist.
const baseConfig = { ...loadConfig({ LAKAR_CONFIG: '' }), unsplashKeyFile: '/nonexistent/lakar-test/unsplash-access-key' };
const browsersPath = process.env.LAKAR_BROWSERS_PATH || baseConfig.browsersPath;
const browserInstalled = chromiumInstalled(browsersPath);
const mainJs = fileURLToPath(new URL('../dist/main.js', import.meta.url));

type Body = LakardBody;

function client(base: () => string) {
  const call = (path: string, body: unknown, session?: string): Promise<{ status: number; body: Body }> => postJson(base(), path, body, session);
  const status = async () => ((await (await fetch(`${base()}/status`)).json()) as Body).data;
  const session = async () => (await call('/sessions', {})).body.data.sessionId as string;
  /** Session + document `slug` with one w×h board of colour `color`. */
  const boardDoc = async (slug: string, w: number, h: number, color: string, extra = '') => {
    const s = await session();
    await call('/docs/open', { slug }, s);
    const r = await call(
      '/execute',
      {
        code: `const b=add(null,{type:'board',name:'B ${slug}',x:0,y:0,width:${w},height:${h},screen:'mobile',fills:[{type:'solid',color:'${color}'}]}); ${extra}; b`,
        description: 'coloured board for the pool test',
      },
      s,
    );
    expect(r.status, JSON.stringify(r.body.error)).toBe(200);
    return { s, boardId: r.body.data.value as string, created: r.body.data.created as { id: string; name: string }[] };
  };
  return { call, status, session, boardDoc };
}

async function until<T>(fn: () => Promise<T>, pred: (v: T) => boolean, ms = 15_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (pred(v) || Date.now() > end) return v;
    await new Promise((r) => setTimeout(r, 100));
  }
}

const pixel = (png: Buffer, x: number, y: number) => {
  const img = decodePng(png);
  const i = (y * img.width + x) * img.channels;
  return [img.pixels[i], img.pixels[i + 1], img.pixels[i + 2]];
};

describe('config.toml (flat keys, env wins)', () => {
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'lakar-config-'));
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  it('parse: quoted strings, integers, comments; unknown key / section / wrong value → clear Error', () => {
    expect(parseFlatToml('# comment\nport = 7467 # x\ndata_dir = "/tmp/a b"\nbrowsers_path = \'/x\'\n\nrender_pages = 3', 'c.toml')).toEqual({
      port: '7467',
      data_dir: '/tmp/a b',
      browsers_path: '/x',
      render_pages: '3',
    });
    expect(() => parseFlatToml('prot = 1', 'c.toml')).toThrow(/c\.toml:1: unknown key "prot"/);
    expect(() => parseFlatToml('[lakard]\nport = 1', 'c.toml')).toThrow(/c\.toml:1: unrecognized line/);
    expect(() => parseFlatToml('port = abc', 'c.toml')).toThrow(/invalid value for port/);
    expect(() => parseFlatToml('port = 1\nport = 2', 'c.toml')).toThrow(/written twice/);
  });

  it('loadConfig: file used, LAKAR_* env wins, default pool 2 / 15000 ms, range 2..8', async () => {
    const f = join(dir, 'config.toml');
    await writeFile(f, 'port = 7467\nrender_pages = 4\nrender_timeout_ms = 9000\nexport_deadline_ms = 7000\ndata_dir = "/tmp/lakar-x"\n', 'utf8');
    expect(loadConfig({ LAKAR_CONFIG: f })).toMatchObject({ port: 7467, renderPages: 4, renderTimeoutMs: 9000, exportDeadlineMs: 7000, dataDir: '/tmp/lakar-x', configPath: f, host: '127.0.0.1' });
    expect(loadConfig({ LAKAR_CONFIG: f, LAKAR_PORT: '7468', LAKAR_RENDER_PAGES: '2', LAKAR_EXPORT_DEADLINE_MS: '8000' })).toMatchObject({ port: 7468, renderPages: 2, exportDeadlineMs: 8000 });
    const none = loadConfig({ LAKAR_CONFIG: '' });
    expect(none).toMatchObject({ renderPages: 2, renderTimeoutMs: 15000, exportDeadlineMs: 25000 });
    expect(() => loadConfig({ LAKAR_RENDER_PAGES: '1' })).toThrow(/invalid LAKAR_RENDER_PAGES.*2\.\.8/);
    expect(() => loadConfig({ LAKAR_RENDER_PAGES: '9' })).toThrow(/LAKAR_RENDER_PAGES/);
    expect(() => loadConfig({ LAKAR_RENDER_TIMEOUT_MS: 'x' })).toThrow(/LAKAR_RENDER_TIMEOUT_MS/);
    expect(() => loadConfig({ LAKAR_EXPORT_DEADLINE_MS: '99' })).toThrow(/invalid LAKAR_EXPORT_DEADLINE_MS/);
    expect(() => loadConfig({ LAKAR_CONFIG: join(dir, 'missing.toml') })).toThrow(/LAKAR_CONFIG points at a file that does not exist/);
    // Unsplash key: default ~/.config/lakar/unsplash-access-key; config/env override; utm_source validated.
    expect(none.unsplashKeyFile).toMatch(/\/\.config\/lakar\/unsplash-access-key$/);
    // The built-in default is tested with an empty config file so the machine's ~/.config/lakar/config.toml is not read.
    const empty = join(dir, 'empty.toml');
    await writeFile(empty, '', 'utf8');
    expect(loadConfig({ LAKAR_CONFIG: empty }).unsplashAppName).toBe('lakar');
    const u = join(dir, 'unsplash.toml');
    await writeFile(u, 'unsplash_key_file = "/tmp/k"\nunsplash_app_name = "lakar_studio"\n', 'utf8');
    expect(loadConfig({ LAKAR_CONFIG: u })).toMatchObject({ unsplashKeyFile: '/tmp/k', unsplashAppName: 'lakar_studio' });
    expect(loadConfig({ LAKAR_CONFIG: u, LAKAR_UNSPLASH_KEY_FILE: '/tmp/k2' }).unsplashKeyFile).toBe('/tmp/k2');
    expect(() => loadConfig({ LAKAR_CONFIG: '', LAKAR_UNSPLASH_APP_NAME: 'App Name!' })).toThrow(/invalid LAKAR_UNSPLASH_APP_NAME/);
  });

  it('lakard with a config.toml holding a wrong key (`prot = 1`) → exit 1 + unknown key message', async () => {
    const f = join(dir, 'wrong.toml');
    await writeFile(f, 'prot = 1\n', 'utf8');
    const child = spawn(process.execPath, [mainJs], { env: { ...process.env, LAKAR_CONFIG: f, LAKAR_PORT: '0', LAKAR_DATA_DIR: dir } });
    let stderr = '';
    child.stderr.on('data', (c) => (stderr += c));
    const code = await new Promise<number | null>((r) => child.on('exit', r));
    expect(code).toBe(1);
    expect(stderr).toMatch(/lakard: .*wrong\.toml:1: unknown key "prot"/);
  });
});

describe('inspectFit (32 KB limit)', () => {
  const tree = (n: number) => ({
    id: 'Bbbbbbbb',
    name: 'B',
    children: Array.from({ length: n }, (_, i) => ({ id: `F${i}`, name: `F${i}`, children: [{ id: `T${i}`, name: 'x'.repeat(200), children: [{ id: `U${i}`, name: 'u' }] }] })),
  });
  it('fits → depth as is; too large → depth lowered + truncated, childCount at the cut', () => {
    const small = inspectFit(tree(2), new Map([['F0', [0, 0, 1, 1]]]), 2);
    expect(small.truncated).toBe(false);
    expect((small.node.children as any[])[0]).toMatchObject({ bounds: [0, 0, 1, 1], children: [{ id: 'T0', childCount: 1 }] });
    const big = inspectFit(tree(300), new Map(), 3);
    expect(big.truncated).toBe(true);
    expect(big.depth).toBeLessThan(3);
    expect(Buffer.byteLength(JSON.stringify(big.node))).toBeLessThanOrEqual(INSPECT_MAX_BYTES);
  });
});

describe('RenderPool page2 (fake browser/page)', () => {
  type FakePage = { dpr: 1 | 2; closed: boolean; isClosed(): boolean; context(): { close(): Promise<void> }; on(): void };
  const fakePage = (dpr: 1 | 2): FakePage => {
    const p: FakePage = {
      dpr,
      closed: false,
      isClosed: () => p.closed,
      context: () => ({
        close: async () => {
          p.closed = true;
        },
      }),
      on: () => {},
    };
    return p;
  };
  const fakeBrowser = { isConnected: () => true, version: () => 'tiruan', on: () => {}, close: async () => {} };
  /** 1-slot pool; `gate2` holds the DPR 2 openPage until released. */
  const pool = (timeoutMs: number, gate2?: Promise<void>) => {
    const opened2: FakePage[] = [];
    const p = new RenderPool({
      size: 1,
      timeoutMs,
      launch: async () => fakeBrowser as never,
      openPage: async (_b, dpr) => {
        const page = fakePage(dpr);
        if (dpr === 2) {
          opened2.push(page);
          await (gate2 ?? new Promise((r) => setTimeout(r, 10)));
        }
        return page as never;
      },
    });
    return { p, opened2 };
  };

  it('parallel page2() in one lease → one DPR 2 page opened and shared; the next lease reuses it', async () => {
    const { p, opened2 } = pool(5_000);
    const [a, b] = await p.lease(async (l) => Promise.all([l.page2(), l.page2()]));
    expect(a).toBe(b);
    expect(opened2).toHaveLength(1);
    expect(await p.lease((l) => l.page2())).toBe(a);
    expect(opened2).toHaveLength(1);
    await p.close();
  });

  it('stale lease: slot discarded (time limit) while page2 opens → that page is closed, not stored in the slot', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { p, opened2 } = pool(50, gate);
    await expect(p.lease((l) => l.page2())).rejects.toMatchObject({ code: 'RENDER_FAILED', retryable: true });
    expect(opened2).toHaveLength(1);
    release();
    const stale = opened2[0]!;
    for (let i = 0; i < 50 && !stale.closed; i++) await new Promise((r) => setTimeout(r, 5));
    expect(stale.closed).toBe(true);
    // A new lease does not get the stale page: a new DPR 2 page is opened.
    const fresh = await p.lease((l) => l.page2());
    expect(fresh).not.toBe(stale);
    expect(opened2).toHaveLength(2);
    await p.close();
  });
});

describe.skipIf(!browserInstalled)('render pool (AD-18) + story 12 endpoints, real Chromium', () => {
  let d: RunningDaemon;
  let dataDir: string;
  let skillsDir: string;
  let delayMs = 0;
  let crashNext = false;
  let hangNext = false;
  const c = client(() => d.url);

  beforeAll(async () => {
    dataDir = await mkdtemp(join(tmpdir(), 'lakar-pool-test-'));
    skillsDir = await mkdtemp(join(tmpdir(), 'lakar-skills-test-'));
    await writeFile(join(skillsDir, 'core.md'), '# Lakar core\ntest content', 'utf8');
    d = await startDaemon(
      { ...baseConfig, port: 0, dataDir, browsersPath, renderTimeoutMs: 3000, renderPages: 2 },
      {
        skillsDir,
        onLease: async (page: Page) => {
          if (crashNext) {
            crashNext = false;
            const cdp = await page.context().newCDPSession(page);
            void cdp.send('Page.crash').catch(() => {});
            await new Promise((r) => setTimeout(r, 300));
          }
          if (hangNext) {
            hangNext = false;
            await new Promise((r) => setTimeout(r, 8000));
          }
          if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
        },
      },
    );
    await d.warmed;
  }, 60_000);
  afterAll(async () => {
    await d?.close();
    await rm(dataDir, { recursive: true, force: true });
    await rm(skillsDir, { recursive: true, force: true });
  });

  it('warm-up: pool status size 2 ready 2 idle 2, Chromium version; /status without a session has version, fonts, icons, sessions', async () => {
    const st = await c.status();
    expect(st.pool).toMatchObject({ size: 2, ready: 2, idle: 2, busy: 0, waiting: 0, recreated: 0, browserVersion: expect.any(String) });
    expect(st).toMatchObject({
      version: LAKAR_VERSION,
      schemaVersion: SCHEMA_VERSION,
      node: process.version,
      pid: process.pid,
      host: '127.0.0.1',
      port: Number(new URL(d.url).port),
      dataDir,
      fonts: { families: expect.arrayContaining(['Inter']), missing: [] },
      icons: { lucide: expect.any(String), 'simple-icons': expect.any(String) },
      sessions: { count: expect.any(Number), active: expect.any(Array) },
    });
    expect(st.uptimeSec).toBeGreaterThanOrEqual(0);
  });

  it('parallel: 2 sessions, 2 documents (390×844 red / 300×500 blue), concurrent screenshots → right size & colour, peakBusy 2', async () => {
    const red = await c.boardDoc('pool-red', 390, 844, '#FF0000');
    const blue = await c.boardDoc('pool-blue', 300, 500, '#0000FF');
    delayMs = 400;
    try {
      const [a, b] = await Promise.all([c.call('/screenshot', {}, red.s), c.call('/screenshot', {}, blue.s)]);
      expect(a.status, JSON.stringify(a.body.error)).toBe(200);
      expect(b.status, JSON.stringify(b.body.error)).toBe(200);
      const pa = Buffer.from(a.body.data.png, 'base64');
      const pb = Buffer.from(b.body.data.png, 'base64');
      expect(readPngSize(pa)).toEqual({ width: 390, height: 844 });
      expect(readPngSize(pb)).toEqual({ width: 300, height: 500 });
      expect(pixel(pa, 195, 422)).toEqual([255, 0, 0]);
      expect(pixel(pb, 150, 250)).toEqual([0, 0, 255]);
    } finally {
      delayMs = 0;
    }
    expect((await c.status()).pool.peakBusy).toBe(2);
    const sessions = (await c.status()).sessions;
    expect(sessions.active.find((x: any) => x.activeSlug === 'pool-red')).toMatchObject({ id: red.s.slice(0, 8), executes: 1, lastAt: expect.any(String) });
  }, 60_000);

  it('crash mid lease → 503 retryable RENDER_FAILED; next is 200; status size 2 ready 2 recreated ≥ 1', async () => {
    const { s } = await c.boardDoc('pool-crash', 200, 100, '#00FF00');
    const before = (await c.status()).pool.recreated as number;
    crashNext = true;
    const r = await c.call('/screenshot', {}, s);
    expect(r.status, JSON.stringify(r.body)).toBe(503);
    expect(r.body.error).toMatchObject({ code: 'RENDER_FAILED', retryable: true });
    const ok = await c.call('/screenshot', {}, s);
    expect(ok.status, JSON.stringify(ok.body.error)).toBe(200);
    const st = await until(c.status, (x) => x.pool.ready === 2 && x.pool.recreated > before);
    expect(st.pool).toMatchObject({ size: 2, ready: 2 });
    expect(st.pool.recreated).toBeGreaterThanOrEqual(before + 1);
  }, 60_000);

  it('host time limit: stuck lease > timeout → 503 retryable RENDER_FAILED, page recreated, next succeeds', async () => {
    const { s } = await c.boardDoc('pool-macet', 200, 100, '#00FFFF');
    const before = (await c.status()).pool.recreated as number;
    hangNext = true;
    const t0 = Date.now();
    const r = await c.call('/screenshot', {}, s);
    expect(r.status).toBe(503);
    expect(r.body.error).toMatchObject({ code: 'RENDER_FAILED', retryable: true });
    expect(r.body.error!.message).toMatch(/time limit of 3000 ms/);
    expect(Date.now() - t0).toBeLessThan(7000);
    const ok = await c.call('/screenshot', {}, s);
    expect(ok.status, JSON.stringify(ok.body.error)).toBe(200);
    const st = await until(c.status, (x) => x.pool.ready === 2 && x.pool.recreated > before);
    expect(st.pool.recreated).toBeGreaterThan(before);
    expect(st.pool.lastError).toMatch(/time limit/);
  }, 60_000);

  it('a document error (FONT_MISSING) does not discard the page', async () => {
    const before = (await c.status()).pool.recreated as number;
    const s = await c.session();
    await c.call('/docs/open', { slug: 'pool-font' }, s);
    const r = await c.call('/execute', { code: `const b=add(null,{type:'board',name:'F',x:0,y:0,width:100,height:50,screen:'app'}); add(b,{type:'text',name:'T',content:'a',size:12,family:'Roboto'})`, description: 'unregistered font family' }, s);
    expect(r.body.error!.code).toBe('FONT_MISSING');
    const st = await c.status();
    expect(st.pool).toMatchObject({ ready: 2, recreated: before });
  });

  it('version: POST /sessions with another version → 409 VERSION_MISMATCH + restart hint; same → sessionId + version; foreign key → 400', async () => {
    const bad = await c.call('/sessions', { client: 'lakar-mcp', version: '9.9.9' });
    expect(bad.status).toBe(409);
    expect(bad.body.error).toMatchObject({ code: 'VERSION_MISMATCH' });
    expect(bad.body.error!.message).toContain('9.9.9');
    expect(bad.body.error!.message).toContain(LAKAR_VERSION);
    expect(bad.body.error!.hint).toContain('systemctl --user restart lakard');
    expect(bad.body.error!.hint).toContain('scripts/release.sh');
    expect((await c.call('/sessions', { schemaVersion: 99 })).status).toBe(409);
    const good = await c.call('/sessions', { client: 'lakar-mcp', version: LAKAR_VERSION, schemaVersion: SCHEMA_VERSION });
    expect(good.body.data).toEqual({ sessionId: expect.any(String), version: LAKAR_VERSION, schemaVersion: SCHEMA_VERSION });
    expect((await c.call('/sessions', { x: 1 })).status).toBe(400);
  });

  it('list_boards: board + page + screen + wip + childCount', async () => {
    const s = await c.session();
    await c.call('/docs/open', { slug: 'pool-boards' }, s);
    await c.call(
      '/execute',
      {
        code: `const a=add(null,{type:'board',name:'Home',x:0,y:0,width:390,height:844,screen:'mobile'}); add(a,{type:'rect',name:'R',width:10,height:10}); add(null,{type:'board',name:'[WIP] Detail',x:500,y:0,width:390,height:844,screen:'mobile',expectedSize:{width:390,height:844}})`,
        description: 'two boards for the list',
      },
      s,
    );
    const r = await c.call('/boards', {}, s);
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ slug: 'pool-boards', rev: 1 });
    expect(r.body.data.boards).toEqual([
      { id: expect.any(String), name: 'Home', page: 'Page 1', screen: 'mobile', x: 0, y: 0, width: 390, height: 844, wip: false, childCount: 1 },
      { id: expect.any(String), name: '[WIP] Detail', page: 'Page 1', screen: 'mobile', x: 500, y: 0, width: 390, height: 844, expectedSize: { width: 390, height: 844 }, wip: true, childCount: 0 },
    ]);
    expect((await c.call('/boards', { x: 1 }, s)).status).toBe(400);
  });

  it('inspect: board with `Hello 👋` → 200 with bounds (allowGlyphs); tokens as is; depth; missing → NOT_FOUND', async () => {
    const s = await c.session();
    await c.call('/docs/open', { slug: 'pool-inspect' }, s);
    const r = await c.call(
      '/execute',
      {
        code: `setTokens({'colors.ink':'#111111'}); const b=add(null,{type:'board',name:'Greet',x:0,y:0,width:390,height:844,screen:'mobile'}); const f=add(b,{type:'frame',name:'Card',layout:'column',padding:16,width:300}); add(f,{type:'text',name:'Hello',content:'Hello 👋',size:16,color:{$token:'colors.ink'}}); b`,
        description: 'greeting board with emoji',
      },
      s,
    );
    expect(r.status, JSON.stringify(r.body.error)).toBe(200);
    const boardId = r.body.data.value as string;
    const ids = Object.fromEntries((r.body.data.created as { id: string; name: string }[]).map((x) => [x.name, x.id]));
    const i = await c.call('/inspect', { id: boardId }, s);
    expect(i.status, JSON.stringify(i.body.error)).toBe(200);
    expect(i.body.data).toMatchObject({ rev: 1, boardId, node: { id: boardId, type: 'board', bounds: [0, 0, 390, 844] } });
    const card = i.body.data.node.children[0];
    expect(card).toMatchObject({ id: ids.Card, bounds: [0, 0, 300, expect.any(Number)] });
    const hello = card.children[0];
    expect(hello).toMatchObject({ id: ids.Hello, content: 'Hello 👋', color: { $token: 'colors.ink' }, bounds: [16, 16, expect.any(Number), expect.any(Number)] });
    expect(hello.bounds[2]).toBeGreaterThan(0);
    const shallow = await c.call('/inspect', { id: boardId, depth: 0 }, s);
    expect(shallow.body.data.node).toMatchObject({ childCount: 1 });
    expect(shallow.body.data.node.children).toBeUndefined();
    expect((await c.call('/inspect', { id: ids.Hello }, s)).body.data.node).toMatchObject({ id: ids.Hello, bounds: hello.bounds });
    expect((await c.call('/inspect', { id: 'Zzzzzzzz' }, s)).status).toBe(404);
    expect((await c.call('/inspect', { id: boardId, depth: 7 }, s)).status).toBe(400);
  }, 60_000);

  it('screenshot nodeId → node shot (scale 1; scale 2 = 2× pixels); boardId + nodeId / scale 3 → SCHEMA_INVALID', async () => {
    const { s, boardId, created } = await c.boardDoc('pool-node', 390, 844, '#FFFFFF', `add(b,{type:'rect',name:'Box',width:120,height:80,fills:[{type:'solid',color:'#FF00FF'}]})`);
    const boxId = created.find((x) => x.name === 'Box')!.id;
    const r = await c.call('/screenshot', { nodeId: boxId }, s);
    expect(r.status, JSON.stringify(r.body.error)).toBe(200);
    expect(r.body.data).toMatchObject({ boardId, nodeId: boxId, width: 120, height: 80 });
    const png = Buffer.from(r.body.data.png, 'base64');
    expect(readPngSize(png)).toEqual({ width: 120, height: 80 });
    expect(pixel(png, 60, 40)).toEqual([255, 0, 255]);
    const both = await c.call('/screenshot', { boardId, nodeId: boxId }, s);
    expect(both.status).toBe(400);
    expect(both.body.error!.code).toBe('SCHEMA_INVALID');
    expect((await c.call('/screenshot', { nodeId: 'Zzzzzzzz' }, s)).status).toBe(404);
    // Zoom review (story 2.16): scale 2 = PNG 2× the node bounds pixels; other scales → SCHEMA_INVALID.
    const z = await c.call('/screenshot', { nodeId: boxId, scale: 2 }, s);
    expect(z.status, JSON.stringify(z.body.error)).toBe(200);
    expect(z.body.data).toMatchObject({ boardId, nodeId: boxId, width: 240, height: 160 });
    expect(readPngSize(Buffer.from(z.body.data.png, 'base64'))).toEqual({ width: 240, height: 160 });
    const zb = await c.call('/screenshot', { boardId, scale: 2 }, s);
    expect(zb.status, JSON.stringify(zb.body.error)).toBe(200);
    expect(readPngSize(Buffer.from(zb.body.data.png, 'base64'))).toEqual({ width: 780, height: 1688 });
    expect({ width: zb.body.data.width, height: zb.body.data.height }).toEqual({ width: 780, height: 1688 });
    const s3 = await c.call('/screenshot', { nodeId: boxId, scale: 3 }, s);
    expect(s3.status).toBe(400);
    expect(s3.body.error!.code).toBe('SCHEMA_INVALID');
  }, 60_000);

  it('export: scale 1 / 2 (real DPR) / node; scale 3 → 400; missing id → 404; write failure → EXPORT_FAILED', async () => {
    const { s, boardId, created } = await c.boardDoc('pool-export', 390, 844, '#FFFFFF', `add(b,{type:'text',name:'Title',content:'Hello Lakar',size:24})`);
    const titleId = created.find((x) => x.name === 'Title')!.id;
    const one = await c.call('/export', {}, s);
    expect(one.status, JSON.stringify(one.body.error)).toBe(200);
    const path1 = join(dataDir, 'exports', 'pool-export', `${boardId}-r1@1x.png`);
    expect(one.body.data).toEqual({ path: path1, id: boardId, name: 'B pool-export', rev: 1, scale: 1, width: 390, height: 844, bytes: (await stat(path1)).size });
    const two = await c.call('/export', { id: boardId, scale: 2 }, s);
    expect(two.status, JSON.stringify(two.body.error)).toBe(200);
    const path2 = join(dataDir, 'exports', 'pool-export', `${boardId}-r1@2x.png`);
    expect(two.body.data).toMatchObject({ path: path2, scale: 2, width: 780, height: 1688 });
    const img2 = decodePng(await readFile(path2));
    expect({ width: img2.width, height: img2.height }).toEqual({ width: 780, height: 1688 });
    // A real DPR 2 render (not upscale): the text area has a non-uniform 2×2 block.
    let mixed = 0;
    for (let y = 0; y < 80; y += 2) {
      for (let x = 0; x < 400; x += 2) {
        const at = (xx: number, yy: number) => img2.pixels[(yy * img2.width + xx) * img2.channels];
        const v = at(x, y);
        if (at(x + 1, y) !== v || at(x, y + 1) !== v || at(x + 1, y + 1) !== v) mixed++;
      }
    }
    expect(mixed).toBeGreaterThan(20);
    const node = await c.call('/export', { id: titleId }, s);
    expect(node.status, JSON.stringify(node.body.error)).toBe(200);
    const ins = await c.call('/inspect', { id: titleId, depth: 0 }, s);
    const [, , w, h] = ins.body.data.node.bounds as number[];
    expect(Math.abs(node.body.data.width - w!)).toBeLessThanOrEqual(1);
    expect(Math.abs(node.body.data.height - h!)).toBeLessThanOrEqual(1);
    expect(node.body.data).toMatchObject({ id: titleId, name: 'Title', scale: 1 });
    expect(readdirSync(join(dataDir, 'exports', 'pool-export')).filter((f) => f.endsWith('.tmp'))).toEqual([]);
    const bad = await c.call('/export', { scale: 3 }, s);
    expect(bad.status).toBe(400);
    expect(bad.body.error!.code).toBe('SCHEMA_INVALID');
    expect((await c.call('/export', { id: 'Zzzzzzzz' }, s)).status).toBe(404);
    // exports/<slug> is a file → mkdir fails → EXPORT_FAILED
    const s2 = await c.session();
    await c.call('/docs/open', { slug: 'pool-export-broken' }, s2);
    await c.call('/execute', { code: `add(null,{type:'board',name:'X',x:0,y:0,width:50,height:50,screen:'app'})`, description: 'small board, broken export' }, s2);
    await mkdir(join(dataDir, 'exports'), { recursive: true });
    await writeFile(join(dataDir, 'exports', 'pool-export-broken'), 'not a directory', 'utf8');
    const fail = await c.call('/export', {}, s2);
    expect(fail.status).toBe(500);
    expect(fail.body.error!.code).toBe('EXPORT_FAILED');
  }, 60_000);

  it('read_skill: no name → list; core → content; landing (file missing) / x / polish (split) → NOT_FOUND + list', async () => {
    const s = await c.session();
    const list = await c.call('/skills/read', {}, s);
    expect(list.body.data.skills).toEqual([
      { name: 'core', available: true },
      ...['design-process', 'landing', 'mobile', 'webapp', 'layout', 'typography', 'color', 'accessibility', 'ui', 'interface', 'writing', 'review', 'icons', 'api', 'selection', 'break-ui', 'variants', 'export-code', 'motion', 'states'].map((name) => ({ name, available: false })),
    ]);
    expect((await c.call('/skills/read', { name: 'core' }, s)).body.data).toEqual({ name: 'core', content: '# Lakar core\ntest content' });
    for (const name of ['landing', 'x']) {
      const r = await c.call('/skills/read', { name }, s);
      expect(r.status).toBe(404);
      expect(r.body.error!.code).toBe('NOT_FOUND');
      expect(r.body.error!.hint).toContain('core, design-process, landing, mobile, webapp, layout, typography, color, accessibility, ui, interface, writing, review, icons, api');
      expect(r.body.error!.hint).toContain('available: core');
    }
    // Old name `polish` (story 2.16): NOT_FOUND with a message about the split, not an alias.
    const old = await c.call('/skills/read', { name: 'polish' }, s);
    expect(old.status).toBe(404);
    expect(old.body.error!.code).toBe('NOT_FOUND');
    expect(old.body.error!.message).toBe('skill "polish" does not exist: the polish skill was split into layout, typography, color, accessibility, ui, interface, writing, review');
    expect(old.body.error!.hint).not.toContain('polish');
    expect((await c.call('/skills/read', {})).status).toBe(401);
  });
});

describe('missing Chromium', () => {
  it('empty browsersPath → lakard still listens; status ready 0 + lastError; screenshot 503 RENDER_FAILED', async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'lakar-nochrome-'));
    const empty = join(tmp, 'browsers');
    await mkdir(empty);
    const child = spawn(process.execPath, [mainJs], {
      env: { ...process.env, LAKAR_PORT: '0', LAKAR_DATA_DIR: tmp, LAKAR_BROWSERS_PATH: empty, LAKAR_CONFIG: '' },
    });
    try {
      const url = await new Promise<string>((resolve, reject) => {
        let out = '';
        child.stdout.on('data', (b: Buffer) => {
          out += b.toString();
          const m = /listening on (http:\/\/127\.0\.0\.1:\d+)/.exec(out);
          if (m) resolve(m[1]!);
        });
        child.on('exit', () => reject(new Error(`exited before listen: ${out}`)));
      });
      const c = client(() => url);
      const st = await until(c.status, (x) => !!x.pool.lastError);
      expect(st.pool).toMatchObject({ size: 2, ready: 0, lastError: expect.stringMatching(/failed to launch browser|Executable/) });
      // A document with a board written directly (execute would fail to render during check).
      await mkdir(join(tmp, 'docs'), { recursive: true });
      const doc = {
        schemaVersion: SCHEMA_VERSION,
        id: 'Dddddddd',
        rev: 1,
        tokens: {},
        pages: [{ id: 'Pppppppp', name: 'Page 1', children: [{ type: 'board', name: 'X', id: 'Bbbbbbbb', x: 0, y: 0, width: 50, height: 50, screen: 'app', children: [] }] }],
      };
      await writeFile(join(tmp, 'docs', 'nochrome.lakar.json'), JSON.stringify(doc), 'utf8');
      const s = await c.session();
      expect((await c.call('/docs/open', { slug: 'nochrome' }, s)).body.ok).toBe(true);
      const shot = await c.call('/screenshot', {}, s);
      expect(shot.status).toBe(503);
      expect(shot.body.error).toMatchObject({ code: 'RENDER_FAILED', retryable: true });
      const r = await c.call('/execute', { code: `add(null,{type:'board',name:'Y',x:100,y:0,width:50,height:50,screen:'app'})`, description: 'board without chromium installed' }, s);
      expect(r.status).toBe(503);
      expect(r.body.error).toMatchObject({ code: 'RENDER_FAILED', retryable: true });
    } finally {
      const exited = new Promise((r) => child.on('exit', r));
      child.kill('SIGTERM');
      await exited;
      await rm(tmp, { recursive: true, force: true });
    }
  }, 60_000);
});
