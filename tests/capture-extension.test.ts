// Lakar Capture extension end to end (spec-browser-capture): the real extension script runs on a sample
// page, its clipboard content is pasted through the daemon, then the resulting positions and colors are compared with the original page.
// `chrome.*` is faked because the headless shell does not load extensions.
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readCapture } from '../packages/codegen/src/capture.ts';
import { loadConfig, startDaemon, type RunningDaemon } from '../packages/daemon/src/index.ts';
import { decodePng } from '../packages/daemon/src/png.ts';
import { bundleEntry } from '../packages/viewer/scripts/extension-bundle.mjs';
import { chromiumInstalled } from './support/browser.ts';
import { postJson } from './support/http.ts';

const baseConfig = { ...loadConfig({}), unsplashKeyFile: '/nonexistent/lakar-test/unsplash-access-key', pexelsKeyFile: '/nonexistent/lakar-test/pexels-api-key' };
const browsersPath = process.env.LAKAR_BROWSERS_PATH || baseConfig.browsersPath;

const DOT = '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><circle cx="10" cy="10" r="10"/></svg>';
const HTML = `<!doctype html><html><head><title>Halaman contoh</title><style>
  body{margin:0;font:16px/24px Georgia,serif;background:#fff;color:#111}
  header{display:flex;gap:16px;align-items:center;padding:12px 24px;background:oklch(0.2 0.05 260);color:#fff}
  .hero{position:relative;height:200px}
  .hero .bg{position:absolute;inset:0;background:#0044cc}
  .hero .copy{padding:40px}
  .hero h1{position:relative;z-index:2;margin:0;color:#fff;font-size:32px;line-height:40px}
  .areas{display:grid;grid-template:"side main" 100px / 200px 1fr}
  .side{grid-area:side;background:#00aa55}.main{grid-area:main;background:#ffcc00;margin-left:-20px}
  .mask{width:20px;height:20px;background:#cc0066;-webkit-mask-image:url("/titik.svg");mask-image:url("/titik.svg")}
  .badge{position:relative;width:100px;height:30px;background:#eee}
  .badge::after{content:"";position:absolute;right:0;top:0;width:10px;height:30px;background:#ff3300}
  .gone{position:absolute;opacity:0}
</style></head><body>
<svg style="display:none"><symbol id="kotak" viewBox="0 0 10 10"><rect width="10" height="10"/></symbol></svg>
<header><svg width="20" height="20" style="fill:#33ddff"><use href="#kotak"/></svg><b>Contoh</b></header>
<section class="hero"><div class="copy"><h1>Judul <em style="color:#ffcc00">penting</em></h1></div><div class="bg"></div></section>
<div class="areas"><div class="main"></div><div class="side"></div></div>
<div class="mask"></div><div class="badge"></div><p class="gone">tersembunyi</p>
<form><input type="password" value="rahasia123"><input placeholder="Cari"></form>
</body></html>`;

type Node = { id: string; type: string; name: string; children?: Node[] } & Record<string, unknown>;
const all = (n: Node): Node[] => [n, ...(n.children ?? []).flatMap(all)];

describe.skipIf(!chromiumInstalled(browsersPath))('Lakar Capture: real page → clipboard → layers', () => {
  let d: RunningDaemon;
  let tmp: string;
  let browser: Browser;
  let server: Server;
  let url: string;
  let script: string;

  beforeAll(async () => {
    tmp = await mkdtemp(join(tmpdir(), 'lakar-capture-'));
    await bundleEntry('content', tmp);
    script = await readFile(join(tmp, 'content.js'), 'utf8');
    d = await startDaemon({ ...baseConfig, port: 0, dataDir: join(tmp, 'data'), browsersPath });
    await d.warmed;
    server = createServer((req, res) => {
      if (req.url === '/titik.svg') res.setHeader('content-type', 'image/svg+xml').end(DOT);
      else res.setHeader('content-type', 'text/html; charset=utf-8').end(HTML);
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    url = `http://127.0.0.1:${(server.address() as { port: number }).port}/akun?token=abc#bagian`;
    process.env.PLAYWRIGHT_BROWSERS_PATH = browsersPath;
    const { chromium } = await import('playwright-core');
    browser = await chromium.launch({ headless: true });
  }, 90_000);

  afterAll(async () => {
    await browser?.close();
    await new Promise((r) => server?.close(r));
    await d?.close();
    if (tmp) await rm(tmp, { recursive: true, force: true });
  });

  async function open(): Promise<Page> {
    const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
    await page.goto(url);
    await page.evaluate(() => {
      const w = globalThis as unknown as { chrome: unknown; clip: Record<string, string> };
      w.chrome = { runtime: { sendMessage: async () => undefined } };
      w.clip = {};
      const set = DataTransfer.prototype.setData;
      DataTransfer.prototype.setData = function (type: string, value: string) {
        w.clip[type] = value;
        set.call(this, type, value);
      };
    });
    await page.evaluate(script);
    return page;
  }
  const clip = async (page: Page): Promise<Record<string, string>> => {
    await page.waitForFunction(() => !!(globalThis as unknown as { clip: Record<string, string> }).clip['text/html'], undefined, { timeout: 20_000 });
    return page.evaluate(() => (globalThis as unknown as { clip: Record<string, string> }).clip);
  };
  async function paste(slug: string, html: string) {
    await postJson(d.url, '/viewer/docs', { name: slug });
    const read = async () => JSON.parse(await readFile(join(tmp, 'data', 'docs', `${slug}.lakar.json`), 'utf8')) as { pages: { id: string; children: Node[] }[] };
    const got = readCapture(html)!;
    const r = await postJson(d.url, `/viewer/docs/${slug}/paste`, { kind: 'capture', content: got.payload, parentId: (await read()).pages[0]!.id });
    expect(r.status, JSON.stringify(r.body.error)).toBe(200);
    return { mode: got.mode, data: r.body.data, root: (await read()).pages[0]!.children.find((n) => n.id === r.body.data.nodeId)! };
  }

  it('full page: new board, same positions and colors, private content left out', async () => {
    const page = await open();
    await page.keyboard.press('Control+Enter');
    const c = await clip(page);
    await page.keyboard.press('Escape');
    await page.locator('lakar-capture').waitFor({ state: 'detached' });
    const source = decodePng(await page.screenshot({ fullPage: true }));
    await page.close();
    const { mode, data, root } = await paste('capture-page', c['text/html']!);
    expect(mode).toBe('page');
    expect(data.page).toEqual({ url: url.replace(/\?.*$/, ''), title: 'Halaman contoh' });
    expect(c['text/plain']).not.toContain('token');
    expect(root).toMatchObject({ type: 'board', name: 'Halaman contoh', width: 800 });
    const nodes = all(root);
    expect(JSON.stringify(root)).not.toMatch(/rahasia123|tersembunyi/);
    expect(nodes.some((n) => n.content === '••••••••••')).toBe(true);
    expect(nodes.some((n) => n.content === 'Cari')).toBe(true);
    expect(nodes.find((n) => n.content === 'Judul penting')).toMatchObject({ runs: [{ start: 6, length: 7, style: { color: '#FFCC00' } }] });

    const shot = await fetch(`${d.url}/viewer/docs/capture-page/export`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ boardId: root.id, scale: 1 }) });
    expect(shot.status).toBe(200);
    const png = decodePng(Buffer.from(await shot.arrayBuffer()));
    const at = (x: number, y: number, p = png) => [0, 1, 2].map((k) => p.pixels[(y * p.width + x) * p.channels + k]!);
    const near = (got: number[], want: number[]) => got.every((v, i) => Math.abs(v - want[i]!) <= 6);
    for (const [what, x, y] of [
      ['warna oklch', 400, 24],
      ['ikon <use>', 34, 24],
      ['latar hero', 700, 200],
      ['grid area samping', 50, 298],
      ['grid area utama', 500, 298],
      ['tumpang tindih margin negatif', 190, 298],
      ['ikon mask', 10, 358],
      ['::after', 95, 380],
      ['badan lencana', 50, 380],
    ] as const) {
      expect(near(at(x, y, source), [255, 255, 255]), `${what} is colored on the original page`).toBe(false);
      expect(near(at(x, y), at(x, y, source)), `${what}: ${at(x, y)} vs ${at(x, y, source)}`).toBe(true);
    }
    // Title over an absolute background: there are white pixels on its row.
    const title = Array.from({ length: 120 }, (_, i) => at(40 + i, 108));
    expect(title.some((p) => near(p, [255, 255, 255]))).toBe(true);
  }, 60_000);

  it('one element: click → an ordinary layer, not a board', async () => {
    const page = await open();
    await page.mouse.move(600, 24);
    await page.mouse.click(600, 24);
    const c = await clip(page);
    await page.close();
    const { mode, root } = await paste('capture-elemen', c['text/html']!);
    expect(mode).toBe('element');
    expect(root).toMatchObject({ type: 'frame', tag: 'header', layout: 'row', gap: 16 });
    expect(all(root).map((n) => n.content).filter(Boolean)).toEqual(['Contoh']);
  }, 60_000);

  it('Escape closes the picker without copying', async () => {
    const page = await open();
    await page.locator('lakar-capture').waitFor({ state: 'attached' });
    await page.keyboard.press('Escape');
    await page.locator('lakar-capture').waitFor({ state: 'detached' });
    expect(await page.evaluate(() => (globalThis as unknown as { clip: object }).clip)).toEqual({});
    await page.close();
  }, 30_000);
});
