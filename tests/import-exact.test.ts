// Exact import (plan-import-exact-reader): the sample site, with every case of the plan, through the real lakard, its
// isolated Chromium and the built reader. Checked: each text sits where it was and needs no extra line, fonts and v26
// properties arrive, and the extension reads the same layers. Network isolation: `import-isolation.test.ts`.
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readCapture } from '../packages/codegen/src/capture.ts';
import { loadConfig, startDaemon, type RunningDaemon } from '../packages/daemon/src/index.ts';
import type { LakarDocument } from '../packages/schema/src/index.ts';
import { bundleEntry } from '../packages/viewer/scripts/extension-bundle.mjs';
import { chromiumInstalled } from './support/browser.ts';
import { postJson } from './support/http.ts';
import { boardTexts, pageTexts } from './support/import-boxes.ts';
import { CDN, SITE, siteFile } from './support/import-page.ts';

const baseConfig = { ...loadConfig({}), unsplashKeyFile: '/nonexistent/lakar-test/unsplash-access-key', pexelsKeyFile: '/nonexistent/lakar-test/pexels-api-key' };
const browsersPath = process.env.LAKAR_BROWSERS_PATH || baseConfig.browsersPath;

type Node = { id: string; type: string; name: string; children?: Node[] } & Record<string, unknown>;
type Doc = { pages: { id: string; children: Node[] }[]; fonts?: Record<string, { license: string; faces: { unicodeRange?: string }[] }> };
const all = (n: Node): Node[] => [n, ...(n.children ?? []).flatMap(all)];
const byText = (root: Node, text: string) => all(root).find((n) => n.content === text)!;
const byName = (root: Node, name: string) => all(root).find((n) => n.name === name)!;
/** Layers without ids, as both ways of importing should give them. */
const shape = (n: Node): unknown => {
  const { id: _id, children, ...rest } = n;
  return { ...rest, ...(children ? { children: children.map(shape) } : {}) };
};

describe.skipIf(!chromiumInstalled(browsersPath))('Exact import of a whole page', () => {
  let d: RunningDaemon;
  let tmp: string;
  let browser: Browser;
  const asked: string[] = [];

  beforeAll(async () => {
    tmp = await mkdtemp(join(tmpdir(), 'lakar-import-exact-'));
    await Promise.all([bundleEntry('page', join(tmp, 'viewer')), bundleEntry('content', tmp)]);
    d = await startDaemon(
      { ...baseConfig, port: 0, dataDir: join(tmp, 'data'), viewerDir: join(tmp, 'viewer'), browsersPath, importScripts: 'on' },
      {
        pageFetch: async (url) => ({ html: (await siteFile('/'))!.body.toString(), finalUrl: url, status: 200, contentType: 'text/html', title: 'Exact import', bytes: 1 }),
        resourceFetch: async (url) => {
          asked.push(url);
          const u = new URL(url);
          const f = u.origin === SITE || u.origin === CDN ? await siteFile(u.pathname) : undefined;
          if (!f) throw new Error('blocked');
          return { body: f.body, finalUrl: url, status: 200, contentType: f.type };
        },
      },
    );
    await d.warmed;
    process.env.PLAYWRIGHT_BROWSERS_PATH = browsersPath;
    const { chromium } = await import('playwright-core');
    browser = await chromium.launch({ headless: true, args: ['--font-render-hinting=none', '--force-color-profile=srgb', '--disable-lcd-text', '--enable-unsafe-swiftshader'] });
  }, 90_000);

  afterAll(async () => {
    await browser?.close();
    await d?.close();
    if (tmp) await rm(tmp, { recursive: true, force: true });
  });

  const read = async (slug: string) => JSON.parse(await readFile(join(tmp, 'data', 'docs', `${slug}.lakar.json`), 'utf8')) as Doc;
  async function importUrl(slug: string, body: Record<string, unknown>) {
    await postJson(d.url, '/viewer/docs', { name: slug });
    const before = await read(slug);
    const r = await postJson(d.url, `/viewer/docs/${slug}/import-url`, { url: `${SITE}/`, width: 1000, ...body });
    expect(r.status, JSON.stringify(r.body.error)).toBe(200);
    const doc = await read(slug);
    return { before, data: r.body.data, doc, board: doc.pages[0]!.children.find((n) => n.id === r.body.data.boardId)! };
  }
  /** The sample site as imported once, for every test that only looks at it. */
  let site: ReturnType<typeof importUrl> | undefined;
  const imported = () => (site ??= importUrl('exact-url', {}));
  async function openSite() {
    const page = await browser.newPage({ viewport: { width: 1000, height: 900 }, reducedMotion: 'reduce' });
    await page.route('**/*', async (route) => {
      const f = await siteFile(new URL(route.request().url()).pathname);
      return f ? route.fulfill({ contentType: f.type, body: f.body, headers: { 'access-control-allow-origin': '*' } }) : route.abort();
    });
    // What `chrome.dom` gives the extension.
    await page.addInitScript(`{ const roots = new WeakMap(), attach = Element.prototype.attachShadow;
      Element.prototype.attachShadow = function (init) { const r = attach.call(this, init); roots.set(this, r); return r; };
      globalThis.rootOf = (el) => roots.get(el) ?? null; }`);
    await page.goto(`${SITE}/`);
    await page.waitForTimeout(900);
    return page;
  }

  it('keeps every text in place, with its fonts, and undoes in one step', async () => {
    const { before, data, doc, board } = await imported();
    const page = await openSite();
    const wanted = await pageTexts(page, 'header a, h1, h2, section p, li, blockquote, .layered, .links, #boxes > div:not(.depth, .crossed), .card3d', '.moved');
    await page.close();
    const got = await boardTexts(browser, doc as unknown as LakarDocument, board.id, join(tmp, 'data'));
    expect(wanted.length).toBeGreaterThan(30);
    const wrong: unknown[] = [];
    for (const w of wanted) {
      const g = got.find((t) => t.text === w.text || t.text.endsWith(` ${w.text}`));
      const node = g && all(board).find((n) => typeof n.content === 'string' && n.content.replace(/\s+/g, ' ').trim() === g.text);
      // Space around highlighted words belongs to the renderer; text may sit that much further left without it.
      const pad = Math.max(0, ...((node?.runs as { style: { backgroundPadding?: number[] } }[] | undefined) ?? []).map((r) => r.style.backgroundPadding?.[1] ?? 0));
      const lines = g && Math.min(g.lines, (node?.maxLines as number | undefined) ?? g.lines);
      // List markers are part of the imported text, not of the element measured on the page.
      const offX = g && g.text === w.text ? Math.abs(g.x - w.x) - pad : 0;
      if (!g || lines! > w.lines || Math.abs(g.y - w.y) > 2 || offX > 2) wrong.push({ want: w, got: g });
    }
    expect(wrong).toEqual([]);

    expect(Object.fromEntries(Object.entries(doc.fonts!).map(([k, f]) => [k, f.license]))).toMatchObject({ 'Site Sans': 'open', 'Site Variable': 'check', 'Site Icons': 'open' });
    expect(doc.fonts!['Site Sans']!.faces.length).toBe(2);
    await postJson(d.url, '/viewer/docs/exact-url/ops', { ops: data.inverse, description: 'undo' }).then((r) => expect(r.status, JSON.stringify(r.body.error)).toBe(200));
    const undone = await read('exact-url');
    expect(undone.pages).toEqual(before.pages);
    expect(undone.fonts ?? {}).toEqual(before.fonts ?? {});
  }, 90_000);

  it('maps styles to the document: runs, paint, shapes, transforms and motion-free state', async () => {
    const { board } = await imported();
    expect(byText(board, 'Bring order to every project your team ships')).toMatchObject({ runs: [{ start: 0, length: 44, style: { background: '#CFE3FF', backgroundPadding: [2, 8], backgroundRadius: 6 } }] });
    expect(byText(board, 'Gradient heading')).toMatchObject({ fills: [{ type: 'linear', angle: 90 }] });
    expect(byText(board, 'Gradient heading').runs).toBeUndefined();
    expect(byText(board, 'Inherited two').fills).toMatchObject([{ placement: { size: [300, 58], position: [0, -32] } }]);
    expect(byText(board, 'Sale → now')).toMatchObject({ family: 'Site Sans', runs: [{ start: 5, length: 2 }] });
    expect(byText(board, 'Only these words shine2').runs).toMatchObject([{ start: 5, length: 11, style: { fills: [{ type: 'linear' }] } }, { start: 22, length: 1, style: { size: 11, lineHeight: 1 } }]);
    expect(byName(board, 'chart').clip).toBe(true);
    expect(all(board).find((n) => n.maxLines === 2)).toBeDefined();
    expect(all(board).find((n) => n.maxLines === 1)).toBeDefined();
    expect(byText(board, 'Balanced lines look calmer in short headings like this')).toMatchObject({ wrapStyle: 'balance' });
    expect(byText(board, 'Feature 0123')).toMatchObject({ features: { tnum: 1, ss01: 1 } });
    // A link underlined by its border wraps with the text around it.
    expect(byText(board, 'Some words before a link that wraps to the next line').runs).toMatchObject([{ start: 18, style: { decoration: 'underline' } }]);
    // Backgrounds with a negative z-index stay below the words.
    expect(byName(board, 'Layered').children!.map((n) => n.name)).toEqual(['Before', 'After', 'Get started']);
    expect(byName(board, 'Layered').children![2]).toMatchObject({ type: 'frame', children: [{ type: 'text', content: 'Get started' }] });
    const box = (name: string) => byName(board, name);
    expect(box('Tilt')).toMatchObject({ rotation: 12, width: 120, height: 60 });
    expect(box('Skew')).toMatchObject({ width: 120, height: 60, transform: { origin: [0, 0] } });
    expect(box('Moved').transform).toBeUndefined();
    expect(box('Clip')).toMatchObject({ clipPath: { type: 'polygon' } });
    expect(box('Masked')).toMatchObject({ mask: { layers: [{ type: 'linear' }] } });
    expect(box('Filtered').filters).toMatchObject([{ type: 'grayscale' }, { type: 'brightness' }, { type: 'dropShadow' }]);
    expect(box('Dashed')).toMatchObject({ stroke: { style: 'dashed', width: 2 } });
    expect(box('Outline')).toMatchObject({ x: -5, y: -5, width: 130, height: 70 });
    expect(box('Photo').fills).toMatchObject([{ type: 'solid' }, { type: 'image', placement: { size: [40, 20], position: [70, 5] } }]);
    expect(box('Dots').fills).toMatchObject([{ type: 'radial', placement: { size: [10, 10], repeat: 'both' } }]);
    expect(box('Oklab').fills).toMatchObject([{ type: 'linear', space: 'oklab' }]);
    // The background of a wrapped inline box is drawn per line.
    expect(byText(board, 'Each line of these highlighted words has its own background').runs).toMatchObject([{ start: 0, style: { background: '#FDE68A', backgroundPadding: [2, 6] } }]);
    expect(byText(board, 'The first line of this paragraph starts a little further in than the ones below it')).toMatchObject({ indent: 24 });
    expect(byText(board, 'One line only on wide screens')).toBeDefined();
    expect(byText(board, 'Done ✓ 日本')).toMatchObject({ fallback: 'system' });
    expect(box('Edge').children).toHaveLength(4);
    expect(box('Edge').children![0]).toMatchObject({ height: 2, fills: [{ type: 'linear', placement: { size: [120, 60] } }] });
    expect(box('Crossed').children!.map((n) => n.name)).toEqual(['Behind', 'Front']);
    expect(byText(board, 'Seen while scrolling').opacity ?? 1).toBe(1);
    expect(byText(board, 'Ready')).toBeDefined();
    // Scripts ran: both canvases, text a script wrote, and a closed shadow root.
    expect(byName(board, 'flat').fills).toMatchObject([{ type: 'image' }]);
    expect(all(board).filter((n) => n.type === 'rect' && n.width === 100 && n.height === 60)).toHaveLength(2);
    expect(byText(board, 'Written by a script')).toBeDefined();
    expect(byText(board, 'Inside a closed root')).toBeDefined();
    // The chart keeps the turned line and its opacity, and loses the invisible one.
    const lines = all(byName(board, 'chart')).filter((n) => n.type === 'path');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({ opacity: 0.5, stroke: { color: '#2563EB' } });
    expect(lines[0]!.fills).toBeUndefined();
  }, 90_000);

  it('layers copied to another file bring their fonts along', async () => {
    const { doc, board } = await imported();
    await postJson(d.url, '/viewer/docs', { name: 'copied-fonts' });
    const to = (await read('copied-fonts')).pages[0]!.id;
    const paste = (fonts: unknown) => postJson(d.url, '/viewer/docs/copied-fonts/paste', { kind: 'lakar', content: JSON.stringify({ $lakar: 2, nodes: [byText(board, 'Sale → now')], fonts }), parentId: to });
    expect((await paste({ 'Site Sans': doc.fonts!['Site Sans'], Gone: { ...doc.fonts!['Site Sans'], faces: [{ ...doc.fonts!['Site Sans']!.faces[0], assetId: 'f'.repeat(64) }] }, Bad: 1 })).status).toBe(200);
    const copy = await read('copied-fonts');
    expect(copy.fonts).toEqual({ 'Site Sans': doc.fonts!['Site Sans'] });
    expect(all({ children: copy.pages[0]!.children } as Node).find((n) => n.content === 'Sale → now')).toMatchObject({ family: 'Site Sans' });
  }, 90_000);

  it('reads the site in the theme and window size it was asked for', async () => {
    const { board } = await importUrl('exact-dark', { colorScheme: 'dark', height: 700 });
    expect(board.fills).toMatchObject([{ color: '#0B1220' }]);
  }, 90_000);

  it('gives the same layers and fonts through the extension', async () => {
    const viaUrl = await imported();
    const page = await openSite();
    await page.evaluate(() => {
      const w = globalThis as unknown as { chrome: unknown; clip: Record<string, string> };
      w.chrome = { dom: { openOrClosedShadowRoot: (globalThis as unknown as { rootOf: unknown }).rootOf }, runtime: { sendMessage: async (m: { url?: string }) => {
        if (!m?.url) return undefined;
        const r = await fetch(m.url).catch(() => undefined);
        if (!r?.ok) return undefined;
        const b = new Uint8Array(await r.arrayBuffer());
        return { ok: true, mime: r.headers.get('content-type') ?? '', data: btoa(Array.from(b, (c) => String.fromCharCode(c)).join('')) };
      } } };
      w.clip = {};
      const set = DataTransfer.prototype.setData;
      DataTransfer.prototype.setData = function (type: string, value: string) {
        w.clip[type] = value;
        set.call(this, type, value);
      };
    });
    await page.evaluate(await readFile(join(tmp, 'content.js'), 'utf8'));
    await page.keyboard.press('Control+Enter');
    await page.waitForFunction(() => !!(globalThis as unknown as { clip: Record<string, string> }).clip['text/html'], undefined, { timeout: 30_000 });
    const html = (await page.evaluate(() => (globalThis as unknown as { clip: Record<string, string> }).clip['text/html']))!;
    await page.close();
    await postJson(d.url, '/viewer/docs', { name: 'same-extension' });
    const before = await read('same-extension');
    const r = await postJson(d.url, '/viewer/docs/same-extension/paste', { kind: 'capture', content: readCapture(html)!.payload, parentId: before.pages[0]!.id });
    expect(r.status, JSON.stringify(r.body.error)).toBe(200);
    const doc = await read('same-extension');
    const board = doc.pages[0]!.children.find((n) => n.id === r.body.data.nodeId)!;
    expect(shape(board.children![0]!)).toEqual(shape(viaUrl.board.children![0]!));
    expect(doc.fonts).toEqual(viaUrl.doc.fonts);
  }, 90_000);
});
