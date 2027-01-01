// Stock photo integration: real daemon + Chromium + local fake provider. execute with photo('<ref>') imports
// the photo before the snippet, the screenshot shows it, and the render page never requests a host other than 127.0.0.1.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from 'playwright-core';
import { PhotoService, SafeNet, loadConfig, startDaemon, type RunningDaemon } from './index.js';
import { decodePng } from './png.js';
import { chromiumInstalled } from '../../../tests/support/browser.ts';
import { postJson } from '../../../tests/support/http.ts';
import { UNSPLASH, UNSPLASH_RGB, startFakeProviders, type FakeProviders } from '../../../tests/support/photos.ts';

// The test never uses a real Unsplash key: the default key file is redirected to a path that does not exist.
const baseConfig = { ...loadConfig({}), unsplashKeyFile: '/nonexistent/lakar-test/unsplash-access-key' };
const browsersPath = process.env.LAKAR_BROWSERS_PATH || baseConfig.browsersPath;
const browserInstalled = chromiumInstalled(browsersPath);

let d: RunningDaemon;
let fake: FakeProviders;
let tmp: string;
const external: string[] = [];
const routed = new WeakSet<Page>();
let lastPage: Page | undefined;

/** onLease: record and abort every render page request to a host other than 127.0.0.1. */
async function guard(page: Page): Promise<void> {
  lastPage = page;
  if (routed.has(page)) return;
  routed.add(page);
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.hostname === '127.0.0.1') return route.continue();
    external.push(url.toString());
    return route.abort();
  });
}

const call = async (path: string, body: unknown, session?: string) => (await postJson(d.url, path, body, session));

describe.skipIf(!browserInstalled)('stock photos: execute → import → offline render', () => {
  let s: string;

  beforeAll(async () => {
    fake = await startFakeProviders();
    tmp = await mkdtemp(join(tmpdir(), 'lakar-photo-render-'));
    const unsplashKeyFile = join(tmp, 'unsplash-access-key');
    await writeFile(unsplashKeyFile, 'TESTKEYabcdef0123456789\n');
    await chmod(unsplashKeyFile, 0o600);
    const keyFile = join(tmp, 'missing');
    const dataDir = join(tmp, 'data');
    const photos = new PhotoService({ dataDir, keyFile, unsplashKeyFile, net: new SafeNet(fake.netOptions()) });
    d = await startDaemon({ ...baseConfig, port: 0, dataDir, browsersPath, pexelsKeyFile: keyFile, unsplashKeyFile }, { photos, onLease: guard });
    await d.warmed;
    s = (await call('/sessions', {})).body.data.sessionId as string;
    await call('/docs/open', { slug: 'photo-test' }, s);
  }, 60_000);

  afterAll(async () => {
    await d?.close();
    await fake?.close();
    if (tmp) await rm(tmp, { recursive: true, force: true });
  });

  it('/status.photos and POST /photos/search (candidates + base64 thumbnails)', async () => {
    const st = await fetch(`${d.url}/status`).then((r) => r.json() as Promise<{ data: { photos: unknown } }>);
    expect(st.data.photos).toEqual({ provider: 'unsplash', keyFile: 'present', imported: 0 });
    const r = await call('/photos/search', { query: 'chef portrait', limit: 3 }, s);
    expect(r.status, JSON.stringify(r.body.error)).toBe(200);
    expect(r.body.data).toMatchObject({ provider: 'unsplash', query: 'chef portrait', tried: [{ provider: 'unsplash', query: 'chef portrait' }], results: [{ ref: `unsplash:${UNSPLASH.a}` }, { ref: `unsplash:${UNSPLASH.b}` }] });
    expect(r.body.data.thumbnails).toHaveLength(2);
    expect(Buffer.from(r.body.data.thumbnails[0].data, 'base64').subarray(1, 4).toString()).toBe('PNG');
    for (const bad of [{}, { query: '' }, { query: 'x'.repeat(101) }, { query: 'x', limit: 13 }, { query: 'x', orientation: 'miring' }, { query: 'x', url: 'https://a' }]) {
      expect((await call('/photos/search', bad, s)).body.error?.code, JSON.stringify(bad)).toBe('SCHEMA_INVALID');
    }
  });

  it('execute photo(literal Unsplash ref) → remote asset on the card (served by the daemon from the render cache); render without outside requests; outside fetch from the page fails', async () => {
    const code = [
      "const b = add(null, {type:'board', name:'Photo', x:0, y:0, width:390, height:844, screen:'mobile'});",
      `const p = photo('unsplash:${UNSPLASH.a}');`,
      "const k = add(b, {type:'frame', name:'Kartu', layout:'column', gap:8, padding:16, width:'fill'});",
      "add(k, {type:'rect', name:'Image / Kamar', width:200, height:120, fills:[{type:'image', assetId:p.assetId, fit:'cover'}]});",
      "add(k, {type:'text', name:'Kredit', content:p.credit, size:12, lineHeight:16});",
      'p',
    ].join('\n');
    const r = await call('/execute', { code, description: 'card with a room photo' }, s);
    expect(r.status, JSON.stringify(r.body.error)).toBe(200);
    expect(r.body.data.value).toMatchObject({ assetId: expect.stringMatching(/^[a-f0-9]{64}$/), credit: 'Photo: Sari Dewi / Unsplash' });
    // download_location is triggered once for this document (keyed, only to api.unsplash.com).
    expect(fake.requests.filter((x) => x.host === 'api.unsplash.com' && x.path.includes('/download'))).toHaveLength(1);
    // The asset is served (from the render cache); the sidecar metadata is not.
    const assetId = r.body.data.value.assetId as string;
    expect((await fetch(`${d.url}/assets/${assetId}`)).status).toBe(200);
    for (const path of ['/assets/meta', `/assets/meta%2F${assetId}.json`, `/assets/${assetId}.json`]) expect((await fetch(`${d.url}${path}`)).status, path).toBe(404);
    const boardId = r.body.data.created[0].id as string;
    const shot = await call('/screenshot', { boardId }, s);
    expect(shot.status).toBe(200);
    const img = decodePng(Buffer.from(shot.body.data.png, 'base64'));
    // Rect 200×120 at (16,16): its center = the test photo colour.
    const at = (x: number, y: number) => [...img.pixels.subarray((y * img.width + x) * img.channels, (y * img.width + x) * img.channels + 3)];
    const [r0, g0, b0] = at(116, 76);
    expect(Math.abs(r0! - UNSPLASH_RGB[0]) + Math.abs(g0! - UNSPLASH_RGB[1]) + Math.abs(b0! - UNSPLASH_RGB[2])).toBeLessThan(12);
    expect(shot.body.data.photos).toBeUndefined();
    expect(external).toEqual([]);

    // Importing the same ref again in the same document: no network request (no repeated download trigger).
    fake.requests.length = 0;
    const again = await call('/execute', { code: `photo('unsplash:${UNSPLASH.a}').assetId`, description: 'read the room photo again' }, s);
    expect(again.status).toBe(200);
    expect(fake.requests).toEqual([]);

    // The render page cannot reach outside hosts. Since CSP hardening, fetch even stops before
    // the network route is called (route/resolver guard stays as the backup layer); outside hosts are never recorded going out.
    const page = lastPage!;
    const viaRoute = await page.evaluate(() => fetch('https://images.pexels.com/').then(() => 'ok', () => 'failed'));
    expect(viaRoute).toBe('failed');
    expect(external).toEqual([]);
  }, 60_000);

  it('cold render cache + image network failure → photo colour placeholder; screenshot/export carry the photos.placeholders note', async () => {
    const externalBefore = external.length;
    fake.mode.unsplashImages = 503;
    try {
      const code = [
        "const b = add(null, {type:'board', name:'Photo 2', x:500, y:0, width:390, height:844, screen:'mobile'});",
        `const p = photo('unsplash:${UNSPLASH.b}');`,
        "add(b, {type:'rect', name:'Image / Chef', width:200, height:120, fills:[{type:'image', assetId:p.assetId, fit:'cover'}]});",
        'p.assetId',
      ].join('\n');
      const r = await call('/execute', { code, description: 'photo card while the image network fails' }, s);
      expect(r.status, JSON.stringify(r.body.error)).toBe(200);
      const boardId = r.body.data.created[0].id as string;
      const shot = await call('/screenshot', { boardId }, s);
      expect(shot.status).toBe(200);
      expect(shot.body.data.photos).toMatchObject({ placeholders: [r.body.data.value] });
      const img = decodePng(Buffer.from(shot.body.data.png, 'base64'));
      const at = (x: number, y: number) => [...img.pixels.subarray((y * img.width + x) * img.channels, (y * img.width + x) * img.channels + 3)];
      const [r0, g0, b0] = at(100, 60);
      expect(Math.abs(r0! - UNSPLASH_RGB[0]) + Math.abs(g0! - UNSPLASH_RGB[1]) + Math.abs(b0! - UNSPLASH_RGB[2])).toBeLessThan(12);
      const ex = await call('/export', { id: boardId }, s);
      expect(ex.body.data.photos).toMatchObject({ placeholders: [r.body.data.value] });
    } finally {
      fake.mode.unsplashImages = 'ok';
    }
    expect(external.length).toBe(externalBefore);
  }, 60_000);

  it('dynamic ref → NOT_FOUND + editId; unknown ref → NOT_FOUND; bad format → SCHEMA_INVALID', async () => {
    const dyn = await call('/execute', { code: "const x = 'unsplash:' + 'Kq3wLm8xT0b'; photo(x)", description: 'photo with a dynamic ref' }, s);
    expect(dyn.body.error).toMatchObject({ code: 'NOT_FOUND', editId: expect.any(String) });
    expect(dyn.body.error!.hint).toMatch(/literal/);
    const unknown = await call('/execute', { code: "photo('unsplash:Missing123')", description: 'photo with a foreign ref' }, s);
    expect(unknown.body.error).toMatchObject({ code: 'NOT_FOUND', editId: expect.any(String) });
    const bad = await call('/execute', { code: "photo('foo')", description: 'photo with a bad ref' }, s);
    expect(bad.body.error?.code).toBe('SCHEMA_INVALID');
  }, 30_000);
});
