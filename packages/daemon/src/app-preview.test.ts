// Aplikasi berjalan di canvas (spec-app-preview): halaman wadah, pemeriksaan alamat, dan gerbang workspace cloud.
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { createServer, type OutgoingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkApp, frameBlocker } from './app-preview.js';
import { buildServer, loadConfig } from './index.js';

const VIEWER = 'http://127.0.0.1:7466';
let root: string;
const closers: (() => Promise<unknown>)[] = [];
beforeAll(async () => void (root = await mkdtemp(join(tmpdir(), 'lakar-app-preview-'))));
afterEach(async () => void (await Promise.all(closers.splice(0).map((c) => c()))));
afterAll(async () => rm(root, { recursive: true, force: true }));

async function setup(over: object = {}) {
  const dataDir = await mkdtemp(join(root, 'data-'));
  const base = { ...loadConfig({}), unsplashKeyFile: '/nonexistent/lakar-test/u', pexelsKeyFile: '/nonexistent/lakar-test/p', port: 7466, dataDir };
  const { app } = buildServer({ config: { ...base, ...over }, render: { screenshot: async () => new Uint8Array(), measure: async () => ({ width: 1, height: 1, nodes: [], texts: [] }) } as never });
  closers.push(() => app.close());
  return app;
}
/** Aplikasi contoh; `hang` = menerima koneksi tetapi tidak pernah menjawab. */
async function serve(headers: OutgoingHttpHeaders = {}, hang = false, status: (path: string) => number = () => 200): Promise<{ url: string; hits: () => number }> {
  let hits = 0;
  const s = createServer((q, r) => {
    hits++;
    if (!hang) r.writeHead(status(q.url ?? '/'), headers).end('<h1>app</h1>');
  });
  await new Promise<void>((ok) => s.listen(0, '127.0.0.1', ok));
  closers.push(() => new Promise((ok) => (s.closeAllConnections(), s.close(ok))));
  return { url: `http://127.0.0.1:${(s.address() as AddressInfo).port}/`, hits: () => hits };
}

describe('frameBlocker', () => {
  const blocked = (h: Record<string, string>) => frameBlocker(new Headers(h), VIEWER);
  it.each([
    [{}, undefined],
    [{ 'x-frame-options': 'DENY' }, 'X-Frame-Options'],
    [{ 'x-frame-options': 'SAMEORIGIN' }, 'X-Frame-Options'],
    [{ 'content-security-policy': "default-src 'self'" }, undefined],
    [{ 'content-security-policy': "default-src 'self'; frame-ancestors 'none'" }, 'Content-Security-Policy'],
    [{ 'content-security-policy': "frame-ancestors 'self' https://a.example" }, 'Content-Security-Policy'],
    [{ 'content-security-policy': 'frame-ancestors http://127.0.0.1:*' }, undefined],
    [{ 'content-security-policy': 'frame-ancestors 127.0.0.1:7466' }, undefined],
    [{ 'content-security-policy': 'frame-ancestors http://127.0.0.1:1' }, 'Content-Security-Policy'],
    [{ 'content-security-policy': 'frame-ancestors *', 'x-frame-options': 'DENY' }, undefined],
    [{ 'content-security-policy': "frame-ancestors *, frame-ancestors 'none'" }, 'Content-Security-Policy'],
  ])('%j → %s', (headers, want) => expect(blocked(headers as Record<string, string>)).toBe(want));
});

describe('checkApp', () => {
  it('hidup, menolak bingkai, mati, dan lambat', async () => {
    expect(await checkApp((await serve()).url, VIEWER)).toEqual({ state: 'ok' });
    expect(await checkApp((await serve({ 'x-frame-options': 'DENY' })).url, VIEWER)).toEqual({ state: 'blocked', header: 'X-Frame-Options' });
    const dead = await serve();
    await Promise.all(closers.splice(0).map((c) => c()));
    expect(await checkApp(dead.url, VIEWER)).toEqual({ state: 'down' });
    // Kompilasi pertama dev server bisa lama: koneksi diterima berarti hidup.
    expect(await checkApp((await serve({}, true)).url, VIEWER, 100)).toEqual({ state: 'ok' });
  });
});

it('redirect: se-origin diikuti, pindah origin tidak diambil lakard', async () => {
  const other = await serve();
  const app = await serve({ location: '/login' }, false, (path) => (path === '/' ? 302 : 200));
  expect(await checkApp(app.url, VIEWER)).toEqual({ state: 'ok' });
  expect(app.hits()).toBe(2);
  const away = await serve({ location: other.url }, false, () => 302);
  expect(await checkApp(away.url, VIEWER)).toEqual({ state: 'ok' });
  expect(other.hits()).toBe(0);
});

describe('route', () => {
  it('index.html viewer: hanya wadah di port daemon ini yang boleh dibingkai, dan Lakar tidak bisa dibingkai; cloud: tidak ada', async () => {
    const viewerDir = await mkdtemp(join(root, 'viewer-'));
    await copyFile(fileURLToPath(new URL('../../viewer/index.html', import.meta.url)), join(viewerDir, 'index.html'));
    const local = await (await setup({ viewerDir })).inject('/app/');
    expect(local.headers['content-security-policy']).toBe("frame-ancestors 'none'");
    expect(local.body).toContain('content="frame-src http://127.0.0.1:7466/viewer/app-frame http://localhost:7466/viewer/app-frame"');
    expect((await (await setup({ viewerDir, cloudWorkspace: true })).inject('/app/')).body).toContain(`content="frame-src 'none'"`);
  });

  it('wadah: CSP hanya membuka skripnya sendiri dan hanya bisa dibingkai se-origin', async () => {
    const r = await (await setup()).inject('/viewer/app-frame');
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-security-policy']).toMatch(/default-src 'none'; script-src 'sha256-[^']+'; .*frame-ancestors 'self'/);
    expect(r.body).toContain('sandbox="allow-scripts allow-same-origin');
    expect(r.body).not.toContain('allow-top-navigation');
  });

  it('skrip sambungan: bisa dimuat dari origin lain dan memuat port daemon', async () => {
    const r = await (await setup()).inject({ url: '/viewer/app-bridge.js', headers: { origin: 'http://localhost:3000' } });
    expect(r.statusCode).toBe(200);
    expect(r.headers).toMatchObject({ 'content-type': 'text/javascript; charset=utf-8', 'access-control-allow-origin': '*', 'cross-origin-resource-policy': 'cross-origin' });
    expect(r.body).toContain('http://127.0.0.1:7466');
  });

  it('app-check: alamat salah, Lakar sendiri, dan origin asing ditolak tanpa mengambil alamat', async () => {
    const app = await setup();
    const target = await serve();
    const check = (url: string, headers = {}) => app.inject({ method: 'POST', url: '/viewer/app-check', payload: { url }, headers });
    expect((await check(target.url)).json()).toEqual({ ok: true, data: { state: 'ok' } });
    for (const url of ['file:///etc/passwd', 'http://u:p@localhost/', 'http://localhost:7466/app/', 'http://127.0.0.1:7466/']) expect((await check(url)).statusCode, url).toBe(400);
    expect((await check(target.url, { origin: 'https://evil.example' })).statusCode).toBe(403);
    expect(target.hits()).toBe(1);
  });

  it('workspace cloud: 501 tanpa mengambil alamat', async () => {
    const app = await setup({ cloudWorkspace: true });
    const target = await serve();
    const r = await app.inject({ method: 'POST', url: '/viewer/app-check', payload: { url: target.url } });
    expect([r.statusCode, r.json().error.code]).toEqual([501, 'NOT_SUPPORTED']);
    for (const url of ['/viewer/app-frame', '/viewer/app-bridge.js']) expect((await app.inject(url)).statusCode, url).toBe(501);
    expect(target.hits()).toBe(0);
  });
});
