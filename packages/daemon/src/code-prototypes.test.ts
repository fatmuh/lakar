// Code prototype route tests (spec-code-prototype): write/update/read/delete through core ops, default position, atomic edits,
// agent undo, and (when Chromium is installed) screenshots in an isolated browser: JS runs, outside network blocked.
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser } from 'playwright-core';
import Fastify from 'fastify';
import { applyOps, transact } from '@lakar/core';
import { SCHEMA_VERSION, SESSION_HEADER, type LakarDocument } from '@lakar/schema';
import { chromiumInstalled } from '../../../tests/support/browser.ts';
import { decodePng } from './png.js';
import { prototypeHostAllowed, shootPrototype } from './code-prototype-page.js';
import { applyEdits, registerCodePrototypeRoutes } from './code-prototypes.js';
import { buildServer, loadConfig } from './index.js';

const config = loadConfig({});
const baseConfig = { ...config, unsplashKeyFile: '/nonexistent/lakar-test/unsplash-access-key', pexelsKeyFile: '/nonexistent/lakar-test/pexels-api-key' };
const shots: { html: string; opts: Record<string, unknown> }[] = [];
const fakeRender = {
  screenshot: async () => new Uint8Array(),
  measure: async () => ({ width: 1, height: 1, nodes: [], texts: [] }),
  shootPrototype: async (html: string, opts: Record<string, unknown>) => {
    shots.push({ html, opts });
    return { png: Buffer.from('png'), width: opts.width, height: opts.height, scrollHeight: 2000, console: ['error: x'] };
  },
} as never;

let root: string;
const closers: (() => Promise<unknown>)[] = [];
beforeAll(async () => void (root = await mkdtemp(join(tmpdir(), 'lakar-code-prototype-'))));
afterEach(async () => void (await Promise.all(closers.splice(0).map((c) => c()))));
afterAll(async () => rm(root, { recursive: true, force: true }));

async function setup() {
  const dataDir = await mkdtemp(join(root, 'data-'));
  const { app } = buildServer({ config: { ...baseConfig, port: 7466, dataDir }, render: fakeRender });
  closers.push(() => app.close());
  const post = async (url: string, payload: object = {}, headers: Record<string, string> = {}) => {
    const r = await app.inject({ method: 'POST', url, payload, headers });
    return { status: r.statusCode, body: r.json() };
  };
  const slug = (await post('/viewer/docs', { name: 'Coffee', board: { preset: 'mobile' } })).body.data.slug as string;
  const h = { [SESSION_HEADER]: (await post('/sessions', { client: 'claude-code' })).body.data.sessionId as string };
  await post('/docs/open', { slug }, h);
  const doc = async () => JSON.parse(await readFile(join(dataDir, 'docs', `${slug}.lakar.json`), 'utf8')) as LakarDocument;
  const call = (name: string, body: object = {}) => post(`/viewer/code-prototypes/${name}`, body, h);
  return { post, h, doc, call, board: (await doc()).pages[0]!.children[0]! };
}

describe('route /viewer/code-prototypes', () => {
  it('create from a board: placed right of the board, board width, one screen high, one rev, undoable', async () => {
    const { call, doc, board, post, h } = await setup();
    const before = (await doc()).rev;
    const r = await call('write', { html: '<h1>Hello</h1>', sourceId: board.id });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const b = board as unknown as { x: number; y: number; width: number };
    expect(r.body.data).toMatchObject({ created: true, rev: before + 1, prototype: { name: `${board.name} prototype`, x: b.x + b.width + 80, y: b.y, width: b.width, height: 812, sourceId: board.id, htmlLength: 14 } });
    expect(r.body.data.prototype.html).toBeUndefined();
    expect((await doc()).codePrototypes).toHaveLength(1);

    const two = await call('write', { html: '<p>2</p>', sourceId: board.id });
    expect(two.body.data.prototype.x).toBe(b.x + 2 * (b.width + 80));
    expect((await post('/viewer/undo', {}, h)).status).toBe(200);
    expect((await doc()).codePrototypes).toHaveLength(1);
  });

  it('export_code accepts a prototype id: one .tsx; flutter and running apps rejected; dtcg is still tokens', async () => {
    const { call, post, h } = await setup();
    const { id } = (await call('write', { html: '<h1>Hello</h1><script>go()</script>', name: 'Hero prototype' })).body.data.prototype;
    const r = await post('/viewer/export-code', { id }, h);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.data).toMatchObject({ id, name: 'Hero prototype', target: 'react', files: [{ path: 'Hero.tsx' }], warnings: [] });
    expect(r.body.data.files[0].contents).toContain('<h1>Hello</h1>');
    expect(r.body.data.files[0].bytes).toBe(Buffer.byteLength(r.body.data.files[0].contents));
    expect(await post('/viewer/export-code', { id, target: 'flutter' }, h)).toMatchObject({ status: 400, body: { error: { code: 'SCHEMA_INVALID' } } });
    expect((await post('/viewer/export-code', { id, target: 'dtcg' }, h)).body.data.files[0].path).toBe('tokens.json');
    const app = (await call('write', { url: 'http://localhost:3000' })).body.data.prototype;
    expect(await post('/viewer/export-code', { id: app.id }, h)).toMatchObject({ status: 400, body: { error: { code: 'SCHEMA_INVALID' } } });
  });

  it('no source board: desktop size in an empty spot; explicit x/y respected', async () => {
    const { call } = await setup();
    const a = await call('write', { html: '<p>a</p>', name: 'Landing' });
    expect(a.body.data.prototype).toMatchObject({ name: 'Landing', width: 1440, height: 800 });
    const b = await call('write', { html: '<p>b</p>', x: 5, y: 7, width: 390 });
    expect(b.body.data.prototype).toMatchObject({ x: 5, y: 7, width: 390, height: 844 });
  });

  it('update: edits change only the matching part, other fields stay; one failed edit = no commit', async () => {
    const { call, doc } = await setup();
    const { id } = (await call('write', { html: '<h1>Hello</h1><p>x</p><p>x</p>', name: 'A' })).body.data.prototype;
    const ok = await call('write', { id, edits: [{ oldText: 'Hello', newText: 'Hai' }] });
    expect(ok.body.data).toMatchObject({ created: false, prototype: { id, name: 'A' } });
    expect((await call('read', { id })).body.data.prototype.html).toBe('<h1>Hai</h1><p>x</p><p>x</p>');
    const rev = (await doc()).rev;
    for (const edits of [[{ oldText: 'Hai', newText: 'Z' }, { oldText: 'not there', newText: '' }], [{ oldText: '<p>x</p>', newText: '' }]]) {
      const bad = await call('write', { id, edits });
      expect(bad.status).toBe(400);
      expect(bad.body.error.code).toBe('SCHEMA_INVALID');
    }
    expect((await doc()).rev).toBe(rev);
    expect((await doc()).codePrototypes![0]!.html).toContain('Hai');
    expect((await call('write', { id, name: 'B' })).body.data.prototype).toMatchObject({ name: 'B', htmlLength: 28 });
  });

  it('bad input rejected without a commit', async () => {
    const { call, doc } = await setup();
    const rev = (await doc()).rev;
    for (const body of [{}, { html: '' }, { name: 'x' }, { html: 'a', edits: [{ oldText: 'a', newText: 'b' }] }, { html: 'é'.repeat(200_001) }, { html: 'a', width: 10 }, { html: 'a', extra: 1 }]) {
      const r = await call('write', body);
      expect(r.body.error?.code, JSON.stringify(body).slice(0, 80)).toBe('SCHEMA_INVALID');
    }
    for (const [name, body] of [['write', { id: 'Zzzzzzzz', html: 'a' }], ['write', { html: 'a', sourceId: 'Zzzzzzzz' }], ['read', { id: 'Zzzzzzzz' }], ['delete', { id: 'Zzzzzzzz' }], ['screenshot', { id: 'Zzzzzzzz' }]] as const) {
      const r = await call(name, body);
      expect(r.status, name).toBe(404);
      expect(r.body.error.code).toBe('NOT_FOUND');
    }
    expect((await doc()).rev).toBe(rev);
  });

  it('app url (spec-app-preview): name from host, readable, replaceable; kind stays; not screenshotted', async () => {
    const { call } = await setup();
    const p = (await call('write', { url: 'http://localhost:3000/shop', width: 390 })).body.data.prototype;
    expect(p).toMatchObject({ name: 'localhost:3000', url: 'http://localhost:3000/shop', width: 390, height: 844 });
    expect(p).not.toHaveProperty('htmlLength');
    expect((await call('write', { id: p.id, url: 'http://localhost:4000/' })).body.data.prototype.url).toBe('http://localhost:4000/');
    const html = (await call('write', { html: '<p>' })).body.data.prototype.id;
    shots.length = 0;
    for (const [name, body] of [['write', { id: p.id, html: '<p>' }], ['write', { id: p.id, edits: [{ oldText: 'a', newText: 'b' }] }], ['write', { id: html, url: 'http://localhost:3000/' }], ['write', { url: 'http://localhost:3000/', html: '<p>' }], ['write', { url: 'file:///etc/passwd' }], ['screenshot', { id: p.id }]] as const) {
      expect((await call(name, body)).body.error?.code, JSON.stringify(body)).toBe('SCHEMA_INVALID');
    }
    expect(shots).toEqual([]);
  });

  it('list without html, delete, and a session without document', async () => {
    const { call, doc, post } = await setup();
    expect((await call('read')).body.data.prototypes).toEqual([]);
    const { id } = (await call('write', { html: '<p>a</p>' })).body.data.prototype;
    const list = (await call('read')).body.data.prototypes;
    expect(list).toEqual([expect.objectContaining({ id, htmlLength: 8 })]);
    expect(list[0].html).toBeUndefined();
    expect((await call('delete', { id })).body.data).toMatchObject({ deleted: id });
    expect((await doc()).codePrototypes ?? []).toEqual([]);
    const s = { [SESSION_HEADER]: (await post('/sessions', { client: 'x' })).body.data.sessionId as string };
    expect((await post('/viewer/code-prototypes/write', { html: 'a' }, s)).body.error.code).toBe('NO_ACTIVE_DOC');
  });

  it('screenshot passes the prototype size, clicks, and scroll; local document = trusted', async () => {
    const { call } = await setup();
    const { id } = (await call('write', { html: '<p>a</p>', width: 1000 })).body.data.prototype;
    const r = await call('screenshot', { id, click: ['#faq'], scrollY: 300 });
    expect(r.body.data).toMatchObject({ id, width: 1000, height: 800, scrollHeight: 2000, console: ['error: x'], mimeType: 'image/png', png: Buffer.from('png').toString('base64') });
    expect(shots.at(-1)).toMatchObject({ html: '<p>a</p>', opts: { click: ['#faq'], scrollY: 300, trusted: true } });
  });
});

describe('room', () => {
  it('write through the room client on the latest replica; room content is not trusted for screenshots', async () => {
    const app = Fastify();
    closers.push(() => app.close());
    let doc = { schemaVersion: SCHEMA_VERSION, id: 'Doc00001', rev: 4, tokens: {}, pages: [{ id: 'Page0001', name: 'P', children: [] }] } as unknown as LakarDocument;
    const session = { id: 's', activeSlug: 'room-a' } as never;
    const trusted: boolean[] = [];
    registerCodePrototypeRoutes(app, {
      docs: new Map(),
      store: { read: async () => undefined } as never,
      docLocks: { run: async () => expect.unreachable('local document is not written') } as never,
      sessions: { require: () => session } as never,
      rooms: {
        doc: () => doc,
        get: () => ({
          client: {
            commit: async (build) => {
              const { ops } = build(doc);
              doc = { ...(await transact(doc, { sessionId: 's', description: 'x' }, (tx) => applyOps(tx, ops))).doc };
              return { doc } as never;
            },
          },
        }),
      },
      asset: async () => undefined,
      shooter: { shootPrototype: async (_html, o) => (trusted.push(o.trusted), { png: Buffer.from('x'), width: 1, height: 1, scrollHeight: 1, console: [] }) },
    });
    const post = async (name: string, payload: object) => (await app.inject({ method: 'POST', url: `/viewer/code-prototypes/${name}`, payload })).json();
    const w = await post('write', { html: '<p>a</p>', name: 'R' });
    expect(w.data).toMatchObject({ slug: 'room-a', rev: 5, created: true, prototype: { name: 'R' } });
    await post('screenshot', { id: w.data.prototype.id });
    expect(trusted).toEqual([false]);
    expect((await post('delete', { id: w.data.prototype.id })).data.rev).toBe(6);
  });
});

describe('applyEdits / prototypeHostAllowed', () => {
  it('sequential edits see earlier results and newText is literal', () => {
    expect(applyEdits('a b', [{ oldText: 'a', newText: 'c $& c' }, { oldText: ' b', newText: '!' }])).toBe('c $& c!');
    expect(() => applyEdits('aaa', [{ oldText: 'aa', newText: 'b' }])).toThrow(/more than once/);
  });
  it('only exact CDN origins', () => {
    expect(prototypeHostAllowed('https://cdn.jsdelivr.net/npm/gsap')).toBe(true);
    for (const u of ['http://cdn.jsdelivr.net/x', 'https://cdn.jsdelivr.net.evil.test/x', 'https://cdn.jsdelivr.net@evil.test/', 'http://127.0.0.1:7466/viewer/docs', 'file:///etc/passwd', 'x']) expect(prototypeHostAllowed(u), u).toBe(false);
  });
});

describe.skipIf(!chromiumInstalled(config.browsersPath))('shootPrototype (Chromium)', { timeout: 30_000 }, () => {
  let browser: Browser;
  beforeAll(async () => {
    process.env.PLAYWRIGHT_BROWSERS_PATH = config.browsersPath;
    browser = await (await import('playwright-core')).chromium.launch({ headless: true });
  });
  afterAll(async () => browser?.close());
  const base = { width: 300, height: 200, timeoutMs: 20_000, asset: async () => undefined, fetchFn: (async () => new Response('', { status: 500 })) as typeof fetch };
  const pixel = (png: Buffer, x: number, y: number) => {
    const p = decodePng(png);
    const i = (y * p.width + x) * p.channels;
    return [...p.pixels.subarray(i, i + 3)];
  };

  it('JS runs, clicks and scroll apply before the screenshot, page height reported', async () => {
    const html = `<style>body{margin:0;height:900px;background:#fff}button{height:40px}</style><button id=b>Go</button><script>b.onclick=()=>{document.body.style.background='rgb(0,0,255)'}</script>`;
    const r = await shootPrototype(browser, html, { ...base, click: ['#b'] });
    expect(pixel(r.png, 250, 150)).toEqual([0, 0, 255]);
    expect(r).toMatchObject({ width: 300, height: 200, scrollHeight: 900, console: [] });
    expect((await shootPrototype(browser, html, { ...base, fullPage: true })).height).toBe(900);
    await expect(shootPrototype(browser, html, { ...base, click: ['#nope'] })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('CDN via Node and document assets load; other hosts, cookies, and navigation rejected and reported', async () => {
    const asked: string[] = [];
    const fetchFn = (async (u: string) => {
      asked.push(String(u));
      return String(u).endsWith('/hop')
        ? new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/secret' } })
        : new Response(`document.body.style.background='rgb(0,128,0)'`, { headers: { 'content-type': 'text/javascript' } });
    }) as typeof fetch;
    const html = `<body style="margin:0"><img src="/assets/${'a'.repeat(64)}"><script src="https://unpkg.com/x.js"></script><script src="https://unpkg.com/hop"></script>
<script>fetch('http://127.0.0.1:7466/viewer/docs').catch(()=>{});try{document.cookie}catch{console.error('no cookie')}try{parent.document}catch{console.error('no parent')}console.error('origin '+self.origin);setTimeout(()=>{location.href='https://evil.test/'},50);throw new Error('boom')</script>`;
    const assets: string[] = [];
    const r = await shootPrototype(browser, html, { ...base, fetchFn, asset: async (sha) => (assets.push(sha), undefined) });
    expect(asked).toEqual(['https://unpkg.com/x.js', 'https://unpkg.com/hop']);
    expect(assets).toEqual(['a'.repeat(64)]);
    const log = r.console.join('\n');
    expect(log).toContain('origin null');
    expect(log).toContain('no cookie');
    expect(log).toContain('no parent');
    expect(log).toContain('boom');
    expect(log).toContain('blocked: https://unpkg.com/hop');
    expect(log).toMatch(/127\.0\.0\.1:7466/);
  });

  it('a redirected CDN module loads its relative imports from the final URL', async () => {
    const js = (body: string) => new Response(body, { headers: { 'content-type': 'text/javascript' } });
    const fetchFn = (async (u: string) => {
      const url = String(u);
      if (url === 'https://unpkg.com/lib') return new Response(null, { status: 302, headers: { location: '/lib@1/build/main.js' } });
      if (url === 'https://unpkg.com/lib@1/build/main.js') return js('import n from "./dep.js";export const named = n;export default "d" + n;');
      if (url === 'https://unpkg.com/lib@1/build/dep.js') return js('export default 7');
      return new Response('', { status: 404 });
    }) as typeof fetch;
    const r = await shootPrototype(browser, `<script type="module">import d, { named } from 'https://unpkg.com/lib';console.warn('got ' + d + named)</script>`, { ...base, fetchFn });
    expect(r.console).toEqual(['warning: got d77']);
  });

  it('a stuck script is cut off by the time limit', async () => {
    await expect(shootPrototype(browser, '<script>for(;;);</script>', { ...base, timeoutMs: 1500 })).rejects.toThrow();
    expect((await shootPrototype(browser, '<p>ok</p>', base)).png.length).toBeGreaterThan(100);
  });
});
