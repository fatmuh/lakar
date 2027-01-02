// Document corpus render test (spine model-dokumen AD-3): every page root (board and v20 free node) of every `tests/fixtures/docs/v<n>` fixture
// is rendered in Chromium after migration + resolveDocument (instance expansion + tokens) and must return `ok: true`. No pixel goldens.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resolveDocument, type ResolvedBoardNode, type ResolvedFrameNode } from '@lakar/schema';
import { vectorToSvg } from '../src/svg.js';
// Tests may use core through a relative path (the render manifest does NOT depend on @lakar/core).
import { parseDocument } from '../../core/src/index.js';
import { pageRootsOf, DOC_CORPUS_ASSETS_DIR, loadDocCorpus } from '../../../tests/support/doc-corpus.ts';
import { addAsset, browserInstalled, comparePngs, currentPage, interFaces, render, start, stop } from './harness.js';

const SVG_FIXTURES = join(import.meta.dirname, '..', '..', '..', 'tests', 'fixtures', 'svg', 'ikon-vektor');

const faces = [...[400, 500, 600, 700].flatMap((w) => interFaces(w, 'normal')), ...interFaces(400, 'italic')];

const cases = loadDocCorpus().flatMap((d) => {
  const doc = resolveDocument(parseDocument(d.raw));
  return pageRootsOf(doc).map((b) => ({ label: `v${d.version}/${d.name} › ${b.page} › ${b.name} (${b.id})`, doc, boardId: b.id }));
});

describe.skipIf(!browserInstalled)('document corpus: render every page root', () => {
  beforeAll(async () => {
    await start();
    for (const f of readdirSync(DOC_CORPUS_ASSETS_DIR).filter((n) => n.endsWith('.png'))) {
      const id = addAsset(readFileSync(join(DOC_CORPUS_ASSETS_DIR, f)));
      // Asset file name = sha256 of its content; fixtures refer to it by assetId.
      expect(`${id}.png`, `corpus asset ${f}`).toBe(f);
    }
  }, 60_000);
  afterAll(stop);

  it('the corpus has boards to render', () => {
    expect(cases.length).toBeGreaterThan(0);
    expect(cases.some((c) => c.label.includes('v20/free-nodes') && c.label.includes('FreeCard')), 'the v20 free node is part of the render corpus').toBe(true);
  });

  it.each(cases.map((c): [string, (typeof cases)[number]] => [c.label, c]))('%s', async (label, c) => {
    const { result } = await render(c.doc, c.boardId, faces);
    expect(result.ok, `${label}: ${JSON.stringify(result)}`).toBe(true);
  }, 30_000);

  it('v5 components: instance content renders with composite-address data-lakar-id (AD-12)', async () => {
    const c = cases.find((x) => x.label.startsWith('v5/komponen-kartu'))!;
    const { result } = await render(c.doc, c.boardId, faces);
    expect(result.ok).toBe(true);
    const ids = await currentPage().locator('[data-lakar-id]').evaluateAll((els, attr) => els.map((e) => e.getAttribute(attr)), 'data-lakar-id');
    expect(ids).toEqual(expect.arrayContaining(['InsCard1', 'InsCard1/TxtCard1', 'InsCard1/InsBadg0/TxtBadg1', 'TxtSlot1', 'InsBadg2/TxtBadg1']));
    expect(ids).not.toContain('InsCard2/InsBadg0');
  }, 30_000);

  // v6 vectors (AD-14): an icon renders the same as its source SVG, and the `vectorToSvg` export renders the same as Lakar.
  const v6 = () => cases.filter((x) => x.label.startsWith('v6/ikon-vektor'));
  /** Render raw SVG in a white box the size of the board and screenshot its element. */
  const renderSvg = async (svg: string, w: number, h: number): Promise<Buffer> => {
    const p = currentPage();
    await p.setViewportSize({ width: w, height: h });
    await p.evaluate(
      ([markup, ww, hh]) => {
        const root = document.getElementById('root')!;
        root.innerHTML = `<div id="svg-ref" style="width:${ww}px;height:${hh}px;background:#FFFFFF;overflow:hidden">${markup}</div>`;
        const s = root.querySelector('svg');
        if (s) s.style.display = 'block';
      },
      [svg, w, h] as const,
    );
    return p.locator('#svg-ref').screenshot({ type: 'png', scale: 'css', animations: 'disabled' });
  };
  const PARITY_TOL = 24;
  const PARITY_MAX = 0.01;

  it.each([
    ['BrdBel01', 'lonceng'],
    ['BrdCin01', 'cincin'],
    ['BrdZig01', 'zigzag'],
  ])('v6 vectors: board %s renders the same as source SVG %s.svg', async (boardId, file) => {
    const c = v6().find((x) => x.boardId === boardId)!;
    const { result, png } = await render(c.doc, c.boardId, faces);
    expect(result.ok).toBe(true);
    const source = readFileSync(join(SVG_FIXTURES, `${file}.svg`), 'utf8');
    const ref = await renderSvg(source, 96, 96);
    const r = await comparePngs(png!, ref, PARITY_TOL, PARITY_MAX);
    expect(r.ok, `${file}: ${r.reason ?? ''} ratio ${r.ratio}`).toBe(true);
  }, 30_000);

  it.each(['BrdBel01', 'BrdCin01', 'BrdZig01', 'BrdLen01'])('v6 vectors: the vectorToSvg export of the frames on board %s renders the same as Lakar', async (boardId) => {
    const c = v6().find((x) => x.boardId === boardId)!;
    const { result, png } = await render(c.doc, c.boardId, faces);
    expect(result.ok).toBe(true);
    const board = c.doc.pages.flatMap((p) => p.children).find((b) => b.id === boardId)! as ResolvedBoardNode;
    const frame = board.children[0] as ResolvedFrameNode;
    const out = vectorToSvg(frame);
    expect(out.dropped).toEqual([]);
    // Every typed attribute and every fixture `svg` entry comes out again in the exported SVG (story AC).
    const TYPED = { fillRule: 'fill-rule', strokeLinecap: 'stroke-linecap', strokeLinejoin: 'stroke-linejoin', strokeMiterlimit: 'stroke-miterlimit', strokeDasharray: 'stroke-dasharray' } as const;
    for (const p of frame.children as Record<string, unknown>[]) {
      for (const [prop, attr] of Object.entries(TYPED)) if (p[prop] !== undefined) expect(out.svg, `${String(p.id)} ${attr}`).toContain(` ${attr}="`);
      if (p.fillRule !== undefined) expect(out.svg).toContain(`fill-rule="${String(p.fillRule)}"`);
      if (p.strokeLinecap !== undefined) expect(out.svg).toContain(`stroke-linecap="${String(p.strokeLinecap)}"`);
      if (p.strokeLinejoin !== undefined) expect(out.svg).toContain(`stroke-linejoin="${String(p.strokeLinejoin)}"`);
      if (p.strokeMiterlimit !== undefined) expect(out.svg).toContain(`stroke-miterlimit="${String(p.strokeMiterlimit)}"`);
      for (const key of Object.keys((p.svg as object | undefined) ?? {})) expect(out.svg, `${String(p.id)} svg ${key}`).toContain(` ${key}="`);
    }
    const r = await comparePngs(png!, await renderSvg(out.svg, 96, 96), PARITY_TOL, PARITY_MAX);
    expect(r.ok, `${boardId}: ${r.reason ?? ''} ratio ${r.ratio}\n${out.svg}`).toBe(true);
  }, 30_000);
});
