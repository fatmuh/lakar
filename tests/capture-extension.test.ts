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
/** Only a viewBox: CSS fits it into the box. Its right half is filled. */
const FLUID = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><rect x="20" width="20" height="40"/></svg>';
const HTML = `<!doctype html><html><head><title>Sample page</title><style>
  body{margin:0;font:16px/24px Georgia,serif;background:#fff;color:#111}
  header{display:flex;gap:16px;align-items:center;padding:12px 24px;background:oklch(0.2 0.05 260);color:#fff}
  .hero{position:relative;height:200px}
  .hero .bg{position:absolute;inset:0;background:#0044cc}
  .hero .copy{padding:40px}
  .hero h1{position:relative;z-index:2;margin:0;color:#fff;font-size:32px;line-height:40px}
  .areas{display:grid;grid-template:"side main" 100px / 200px 1fr}
  .side{grid-area:side;background:#00aa55}.main{grid-area:main;background:#ffcc00;margin-left:-20px}
  .mask{width:20px;height:20px;background:#cc0066;-webkit-mask-image:url("/dot.svg");mask-image:url("/dot.svg")}
  .fluid{position:absolute;left:340px;top:14px;width:20px;height:20px;background:#ffcc00;mask:url("/fluid.svg") 50% 50% no-repeat,none}
  .badge{position:relative;width:100px;height:30px;background:#eee}
  .badge::after{content:"";position:absolute;right:0;top:0;width:10px;height:30px;background:#ff3300}
  .gone{position:absolute;opacity:0}
</style></head><body>
<svg style="display:none"><symbol id="box" viewBox="0 0 10 10"><rect width="10" height="10"/></symbol></svg>
<div style="display:none"><svg id="sprite" viewBox="0 0 40 40"><rect x="10" y="10" width="20" height="20" fill="var(--ink, red) /* ink */"/></svg></div>
<header><svg width="20" height="20" style="fill:#33ddff"><use href="#box"/></svg><b>Sample</b><svg style="position:absolute;left:300px;top:14px;width:20px;height:20px;--ink:#ffcc00"><use href="#sprite"/></svg><i class="fluid"></i></header>
<section class="hero"><div class="copy"><h1>Title <em style="color:#ffcc00">matters</em></h1></div><div class="bg"></div></section>
<div class="areas"><div class="main"></div><div class="side"></div></div>
<div class="mask"></div><div class="badge"></div><p class="gone">unseen words</p>
<form><input type="password" value="secret1234"><input placeholder="Search"></form>
</body></html>`;

/** The document never scrolls: `<main>` does. */
const INNER = `<!doctype html><html><head><title>Inner page</title><style>
  html,body{height:100%;margin:0;overflow:hidden;font:16px/24px Georgia,serif}
  .app{display:grid;grid-template-rows:60px 1fr;height:100vh;overflow:hidden}
  header{background:#224466}main{overflow-y:auto;height:100%}
  .hero{height:100%;background:#0044cc}.tall{height:1400px;background:#ffcc00}
  .card{width:200px;height:200px;background:#cc0066;border-radius:32px;corner-shape:squircle}
  ul{display:flex;margin:0;padding:0;list-style:none}li{display:flex}
</style></head><body><div class="app"><header></header><main><div class="hero"></div><div class="tall"><div class="card"></div><ul><li><b>One</b><span>&nbsp;·&nbsp;</span></li><li><b>Two</b></li></ul></div></main></div></body></html>`;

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
      if (req.url === '/dot.svg') res.setHeader('content-type', 'image/svg+xml').end(DOT);
      else if (req.url === '/fluid.svg') res.setHeader('content-type', 'image/svg+xml').end(FLUID);
      else res.setHeader('content-type', 'text/html; charset=utf-8').end(req.url === '/inner' ? INNER : HTML);
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    url = `http://127.0.0.1:${(server.address() as { port: number }).port}/account?token=abc#section`;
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

  async function open(at = url): Promise<Page> {
    const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
    await page.goto(at);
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
    expect(data.page).toEqual({ url: url.replace(/\?.*$/, ''), title: 'Sample page' });
    expect(c['text/plain']).not.toContain('token');
    expect(root).toMatchObject({ type: 'board', name: 'Sample page', width: 800 });
    const nodes = all(root);
    expect(JSON.stringify(root)).not.toMatch(/secret1234|unseen words/);
    expect(nodes.some((n) => n.content === '••••••••••')).toBe(true);
    expect(nodes.some((n) => n.content === 'Search')).toBe(true);
    expect(nodes.find((n) => n.content === 'Title matters')).toMatchObject({ runs: [{ start: 6, length: 7, style: { color: '#FFCC00' } }] });

    const shot = await fetch(`${d.url}/viewer/docs/capture-page/export`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ boardId: root.id, scale: 1 }) });
    expect(shot.status).toBe(200);
    const png = decodePng(Buffer.from(await shot.arrayBuffer()));
    const at = (x: number, y: number, p = png) => [0, 1, 2].map((k) => p.pixels[(y * p.width + x) * p.channels + k]!);
    const near = (got: number[], want: number[]) => got.every((v, i) => Math.abs(v - want[i]!) <= 6);
    for (const [what, x, y] of [
      ['oklch color', 400, 24],
      ['<use> icon', 34, 24],
      ['<use> of an <svg>, colored by a variable', 310, 24],
      ['around that icon', 302, 16],
      ['mask of an SVG without a size', 355, 24],
      ['its empty half', 344, 24],
      ['hero background', 700, 200],
      ['side grid area', 50, 298],
      ['main grid area', 500, 298],
      ['negative margin overlap', 190, 298],
      ['mask icon', 10, 358],
      ['::after', 95, 380],
      ['badge body', 50, 380],
    ] as const) {
      expect(near(at(x, y, source), [255, 255, 255]), `${what} is colored on the original page`).toBe(false);
      expect(near(at(x, y), at(x, y, source)), `${what}: ${at(x, y)} vs ${at(x, y, source)}`).toBe(true);
    }
    // Title over an absolute background: there are white pixels on its row.
    const title = Array.from({ length: 120 }, (_, i) => at(40 + i, 108));
    expect(title.some((p) => near(p, [255, 255, 255]))).toBe(true);
  }, 60_000);

  it('a page that scrolls inside an element is read to its end and given back as it was', async () => {
    const page = await open(new URL('/inner', url).href);
    await page.evaluate(() => document.querySelector('main')!.scrollTo(0, 300));
    const look = () => page.evaluate(() => ({ html: document.querySelector('.app')!.outerHTML, top: document.querySelector('main')!.scrollTop, tall: document.documentElement.scrollHeight, sheets: document.adoptedStyleSheets.length }));
    const before = await look();
    expect(before).toMatchObject({ top: 300, tall: 600 });
    await page.keyboard.press('Control+Enter');
    const c = await clip(page);
    await page.keyboard.press('Escape');
    await page.locator('lakar-capture').waitFor({ state: 'detached' });
    expect(await look()).toEqual(before);
    await page.close();
    const { root } = await paste('capture-inner', c['text/html']!);
    // Header 60, then a first part as tall as the element was (600 - 60), then 1400.
    expect(root).toMatchObject({ type: 'board', width: 800, height: 2000 });
    const nodes = all(root);
    expect(nodes.find((n) => JSON.stringify(n.fills)?.includes('#0044CC'))).toMatchObject({ height: 540 });
    // A squircle looks like a circle of about half its radius.
    expect(nodes.find((n) => JSON.stringify(n.fills)?.includes('#CC0066'))!.radius).toBeCloseTo(17.38, 1);
    expect(nodes.some((n) => n.content === '\u00a0·\u00a0')).toBe(true);
  }, 60_000);

  it('one element: click → an ordinary layer, not a board', async () => {
    const page = await open();
    await page.mouse.move(600, 24);
    await page.mouse.click(600, 24);
    const c = await clip(page);
    await page.close();
    const { mode, root } = await paste('capture-element', c['text/html']!);
    expect(mode).toBe('element');
    expect(root).toMatchObject({ type: 'frame', tag: 'header', layout: 'row', gap: 16 });
    expect(all(root).map((n) => n.content).filter(Boolean)).toEqual(['Sample']);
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
