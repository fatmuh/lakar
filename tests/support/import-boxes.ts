// Places every text of a page and of its import, so both can be compared box by box. The import is drawn with the real
// renderer, and the document's own fonts are loaded from the daemon's asset folder.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Browser, Page } from 'playwright-core';
import { NODE_ATTR } from '../../packages/render/src/index.ts';
import { resolveDocument, type LakarDocument } from '../../packages/schema/src/index.ts';

const RENDER_DIST = fileURLToPath(new URL('../../packages/render/dist/', import.meta.url));

export type TextBox = { text: string; x: number; y: number; width: number; lines: number };

/** Runs in the page: letters of every outermost text block, without spaces at the edges. */
const READ = `(root, pick) => {
  const at = root.getBoundingClientRect();
  return [...root.querySelectorAll(pick)].map((el) => {
    const range = document.createRange();
    const rects = [];
    let text = '';
    const walk = document.createTreeWalker(el, 4);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      text += n.data;
      for (const m of n.data.matchAll(/\\S+/gu)) {
        range.setStart(n, m.index);
        range.setEnd(n, m.index + m[0].length);
        for (const r of range.getClientRects()) if (r.width > 0) rects.push(r);
      }
    }
    // One line = boxes whose middles are within half a letter of each other.
    const lines = [];
    for (const r of rects) { const mid = r.top + r.height / 2; if (!lines.some((l) => Math.abs(l - mid) < 10)) lines.push(mid); }
    const first = Math.min(...lines);
    const left = Math.min(...rects.map((r) => r.left));
    return { text: text.replace(/\\s+/g, ' ').trim(), x: left - at.left, y: first - at.top, width: Math.max(...rects.map((r) => r.right)) - left, lines: lines.length };
  }).filter((t) => t.text);
}`;

/** Text boxes of elements matching `pick` on an open page. Transforms are left out, except on `moved` (plain shifts). */
export async function pageTexts(page: Page, pick: string, moved: string): Promise<TextBox[]> {
  await page.addStyleTag({ content: `*:not(${moved}){transform:none!important}*{perspective:none!important;animation:none!important}` });
  await page.evaluate('document.fonts.ready.then(() => 1)');
  return (await page.evaluate(`(${READ})(document.documentElement, ${JSON.stringify(pick)})`)) as TextBox[];
}

/** Text boxes of a board drawn by the renderer. */
export async function boardTexts(browser: Browser, doc: LakarDocument, boardId: string, dataDir: string, shot?: string): Promise<TextBox[]> {
  const page = await browser.newPage({ viewport: { width: 1000, height: 1700 } });
  try {
    await page.route('http://render.test/**', async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><style>*{box-sizing:border-box}body{margin:0}</style><div id="root"></div>' });
      if (path.startsWith('/assets/')) return route.fulfill({ body: await readFile(join(dataDir, path)).catch(() => Buffer.alloc(0)) });
      return route.fulfill({ contentType: 'text/javascript', body: await readFile(join(RENDER_DIST, path)) });
    });
    await page.goto('http://render.test/');
    const resolved = resolveDocument(doc);
    const fonts = Object.entries((doc as { fonts?: Record<string, { faces: { assetId: string; weight: unknown; style: string; unicodeRange?: string }[] }> }).fonts ?? {});
    const faces = fonts.flatMap(([family, f]) => f.faces.map((x) => ({ family, rule: `src:url(/assets/${x.assetId});font-weight:${Array.isArray(x.weight) ? x.weight.join(' ') : String(x.weight)};font-style:${x.style}${x.unicodeRange ? `;unicode-range:${x.unicodeRange}` : ''}` })));
    // A renderer that knows document fonts draws them under a name of its own.
    await page.evaluate(
      `(async () => { const { documentFamily } = await import('/index.js'); const style = document.createElement('style'); style.textContent = ${JSON.stringify(faces)}.map((f) => '@font-face{font-family:' + JSON.stringify(documentFamily ? documentFamily(${JSON.stringify(Object.fromEntries(fonts))}, f.family) : f.family) + ';' + f.rule + '}').join(''); document.head.append(style); })()`,
    );
    await page.evaluate(
      `(async () => { const { mountBoard } = await import('/index.js'); mountBoard(${JSON.stringify(resolved)}, ${JSON.stringify(boardId)}, document.getElementById('root'), { assetBase: '/assets/' }); await Promise.all([...document.fonts].map((f) => f.load().catch(() => {}))); await document.fonts.ready; })()`,
    );
    // Line limits, so this does not depend on how far the renderer is with them.
    const limits: [string, number][] = [];
    const visit = (n: { id?: string; maxLines?: number; children?: unknown[] }) => {
      if (n.id && n.maxLines) limits.push([n.id, n.maxLines]);
      for (const c of n.children ?? []) visit(c as never);
    };
    for (const p of resolved.pages) visit(p as never);
    await page.addStyleTag({ content: limits.map(([id, n]) => `[${NODE_ATTR}="${id}"]{display:-webkit-box!important;-webkit-box-orient:vertical;-webkit-line-clamp:${n};overflow:hidden}`).join('') });
    await page.addStyleTag({ content: '*{transform:none!important;rotate:none!important}' });
    if (shot) await page.screenshot({ path: shot, fullPage: true });
    return (await page.evaluate(`(${READ})(document.getElementById('root'), '[data-lakar-text]')`)) as TextBox[];
  } finally {
    await page.close();
  }
}
