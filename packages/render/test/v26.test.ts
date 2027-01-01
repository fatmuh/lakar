// v26 (spec-import-exact): the visual properties of real web pages. The fixture board is compared with the same page
// written by hand as plain HTML and CSS, and document fonts are measured through a font whose advance equals its weight.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resolveDocument, type DocumentFont, type ResolvedBoardNode, type ResolvedDocument } from '@lakar/schema';
import { parseDocument } from '../../core/src/index.js';
import { DOC_CORPUS_ASSETS_DIR, loadDocCorpus } from '../../../tests/support/doc-corpus.ts';
import { documentFaces, fontRequests } from '../src/index.js';
import { addAsset, ASSET_BASE, boardDoc, browserInstalled, comparePngs, currentPage, GOLDEN_TOLERANCE, interFaces, INTER_FILES, OUT_DIR, render, start, stop, text } from './harness.js';

const FIXTURES = join(import.meta.dirname, 'fixtures');
/** Plan acceptance: Lakar and the browser may differ in less than 0.5% of the pixels. */
const MAX_RATIO = 0.005;

const faces = [...[400, 700].flatMap((w) => interFaces(w))];
const doc = resolveDocument(parseDocument(loadDocCorpus().find((d) => d.version === 26 && d.name === 'web-page-styles')!.raw)) as ResolvedDocument;
const board = doc.pages[0]!.children[0] as ResolvedBoardNode;

/** The hand-written page, with Inter declared the way a site would. */
async function renderHtml(html: string, size: { width: number; height: number }): Promise<Buffer> {
  const p = currentPage();
  await p.setViewportSize(size);
  await p.evaluate(
    async ([markup, w, h]) => {
      document.getElementById('root')!.innerHTML = `<div id="ref" style="position:relative;overflow:hidden;background:#fff;width:${w}px;height:${h}px">${markup}</div>`;
      await document.fonts.ready;
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    },
    [html, size.width, size.height] as const,
  );
  return p.locator('#ref').screenshot({ type: 'png', scale: 'css', animations: 'disabled' });
}

const crop = (png: Buffer, x: number, y: number, w: number, h: number) =>
  currentPage()
    .evaluate(
      async ([b64, cx, cy, cw, ch]) => {
        const bmp = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob(), cx, cy, cw, ch);
        const c = new OffscreenCanvas(cw, ch);
        c.getContext('2d')!.drawImage(bmp, 0, 0);
        const bytes = new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer());
        return btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''));
      },
      [png.toString('base64'), x, y, w, h] as const,
    )
    .then((b64) => Buffer.from(b64, 'base64'));

describe.skipIf(!browserInstalled)('v26 styles look the same as plain HTML and CSS', () => {
  let ours: Buffer;
  let theirs: Buffer;
  beforeAll(async () => {
    await start();
    addAsset(readFileSync(join(DOC_CORPUS_ASSETS_DIR, 'e14414c7fc0f20c2a299aed9471ccf3f5056d94248f7a5948d8a067917faa153.png')));
    const { result, png } = await render(doc, board.id, faces);
    expect(result.ok, JSON.stringify(result)).toBe(true);
    ours = png!;
    theirs = await renderHtml(readFileSync(join(FIXTURES, 'v26-web-page-styles.html'), 'utf8'), { width: board.width, height: board.height as number });
    mkdirSync(OUT_DIR, { recursive: true });
    writeFileSync(join(OUT_DIR, 'v26-lakar.png'), ours);
    writeFileSync(join(OUT_DIR, 'v26-html.png'), theirs);
  }, 60_000);
  afterAll(stop);

  it('the whole board', async () => {
    const r = await comparePngs(ours, theirs, GOLDEN_TOLERANCE, MAX_RATIO);
    expect(r.ok, r.reason).toBe(true);
  });

  // One cell per property, so a small difference cannot hide in a large board.
  it.each(board.children.map((n): [string, number, number] => [n.name, Math.floor(n.x! / 240) * 240, Math.floor(n.y! / 150) * 150]))('%s', async (_name, x, y) => {
    const r = await comparePngs(await crop(ours, x, y, 240, 150), await crop(theirs, x, y, 240, 150), GOLDEN_TOLERANCE, MAX_RATIO);
    expect(r.ok, r.reason).toBe(true);
  });

  it('measurements ignore the visual transform, and a clamped text is as tall as its visible lines', async () => {
    const { result } = await render(doc, board.id, faces);
    if (!result.ok) throw new Error('render failed');
    const at = (name: string) => result.measure.nodes.find((n) => n.id === board.children.find((c) => c.name === name)!.id)!;
    const node = board.children.find((c) => c.name === '3D transform')!;
    expect(at('3D transform')).toMatchObject({ x: node.x, y: node.y, width: 200, height: 110 });
    expect(at('Two lines at most').height).toBe(44);
    const clamped = result.measure.texts.find((t) => t.id === at('Two lines at most').id)!;
    expect(clamped.lines).toBe(2);
  });
});

describe.skipIf(!browserInstalled)('v26 document fonts', () => {
  const font = (assetId: string, weight: number | [number, number]): DocumentFont => ({ license: 'open', faces: [{ assetId, format: 'woff2', weight, style: 'normal' }] });
  let variable: string;
  let regular: string;
  beforeAll(async () => {
    await start();
    variable = addAsset(readFileSync(join(FIXTURES, 'weight-font.woff2')), 'font/woff2');
    regular = addAsset(readFileSync(join(INTER_FILES, 'inter-latin-400-normal.woff2')), 'font/woff2');
  }, 60_000);
  afterAll(stop);

  async function widthOf(family: string, weight: number, fonts: Record<string, DocumentFont>, content = 'abcd') {
    const node = text(content, { family, weight, size: 100, lineHeight: 100 });
    const made = boardDoc([node], { width: 800, height: 200 });
    const d = { ...made.doc, fonts } as ResolvedDocument;
    const { faces: own, rest } = documentFaces(fontRequests(d.pages[0]!.children[0] as ResolvedBoardNode), d.fonts, ASSET_BASE);
    const { result, png } = await render(d, made.boardId, [...own, ...rest.flatMap((r) => interFaces(r.weight, r.style, r.family))]);
    return { result, png, width: result.ok ? result.measure.texts[0]!.ink!.width : undefined };
  }

  it('a variable font uses the exact weight, 510 included', async () => {
    const at = async (w: number) => (await widthOf('Site', w, { Site: font(variable, [200, 800]) })).width!;
    expect(await at(200)).toBeCloseTo(80, 0);
    expect(await at(510)).toBeCloseTo(204, 0);
    expect(await at(800)).toBeCloseTo(320, 0);
  });

  it('a missing weight uses the nearest file, made bold by the browser', async () => {
    const r400 = await widthOf('Site', 400, { Site: font(regular, 400) });
    const r700 = await widthOf('Site', 700, { Site: font(regular, 400) });
    expect(r700.result.ok).toBe(true);
    expect((await comparePngs(r400.png!, r700.png!, GOLDEN_TOLERANCE, 0)).ratio).toBeGreaterThan(0.001);
  });

  it('two documents with the same family name each get their own file, and the document wins over the installed font', async () => {
    const a = await widthOf('Inter', 400, { Inter: font(variable, [200, 800]) });
    const b = await widthOf('Inter', 400, { Inter: font(regular, 400) });
    const again = await widthOf('Inter', 400, { Inter: font(variable, [200, 800]) });
    expect(a.width).toBeCloseTo(160, 0);
    expect(b.width).not.toBeCloseTo(160, 0);
    expect(again.width).toBe(a.width);
  });

  it('a formatted range whose installed variant is missing still renders; the text font itself is required', async () => {
    const draw = (runs: unknown, weight = 400) => {
      const made = boardDoc([text('abcd', { weight, size: 40, lineHeight: 40, ...(runs ? { runs } : {}) })], { width: 200, height: 60 });
      return render(made.doc as ResolvedDocument, made.boardId, interFaces(400, 'normal', 'Inter'));
    };
    expect((await draw([{ start: 0, length: 2, style: { weight: 950 } }])).result.ok).toBe(true);
    expect((await draw([{ start: 0, length: 2, style: { family: 'Gone' } }])).result.ok).toBe(true);
    expect((await draw(undefined, 950)).result).toMatchObject({ ok: false, code: 'FONT_MISSING' });
  });

  it('a font file that is gone is reported as FONT_MISSING', async () => {
    const r = await widthOf('Site', 400, { Site: font('f'.repeat(64), 400) });
    expect(r.result).toMatchObject({ ok: false, code: 'FONT_MISSING', missing: [{ family: 'Site', weight: 400, style: 'normal' }] });
  });
});
