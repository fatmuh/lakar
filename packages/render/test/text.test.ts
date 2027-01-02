// Text + font tests: wrap/lines, weights, FONT_MISSING, and proof that Inter is really used (not a fallback).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseUnicodeRange, type FontFaceSource } from '../src/index.js';
import { boardDoc, browserInstalled, compareGolden, frame, freshPage, interFaces, render, start, stop, text } from './harness.js';

const LONG = 'Desain yang baik dimulai dari tata letak yang jujur dan teks yang terbaca.';

describe('glyph coverage: unicode-range parser', () => {
  it('U+X, U+X-Y, wildcard U+4??, spaces and invalid tokens', () => {
    expect(parseUnicodeRange('U+0000-00FF, U+0131,u+4??, U+1?, nope, U+20-10')).toEqual([
      [0, 0xff],
      [0x131, 0x131],
      [0x400, 0x4ff],
      [0x10, 0x1f],
    ]);
  });
});

describe.skipIf(!browserInstalled)('render text and fonts (Chromium, no daemon)', () => {
  beforeAll(start, 60_000);
  afterAll(stop);

  it('wrapped text: width 120 Inter 16/24 → ≥ 2 lines, height = lines × 24', async () => {
    const t = text(LONG, { width: 120, size: 16, lineHeight: 24 });
    const auto = text('Satu\nDua baris', { lineHeight: 24 });
    const { doc, boardId } = boardDoc([t, auto], { width: 240, height: 320 });
    const { result, png } = await render(doc, boardId, interFaces(400));
    if (!result.ok) throw new Error(JSON.stringify(result));
    await compareGolden('teks-wrap', png!);
    const m = result.measure.texts.find((x) => x.id === t.id)!;
    const b = result.measure.nodes.find((x) => x.id === t.id)!;
    expect(m.lines).toBeGreaterThanOrEqual(2);
    expect(m.lineHeight).toBe(24);
    expect(Math.abs(b.height - m.lines * 24)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(b.width - 120)).toBeLessThanOrEqual(0.5);
    // wrap auto: one line per \n, not wrapped
    expect(result.measure.texts.find((x) => x.id === auto.id)!.lines).toBe(2);
  });

  it('ink: hug text in a narrow column passes its bounds; trailing spaces add no ink; wrapped text does not widen', async () => {
    const hug = text('Upper body strength today', { lineHeight: 20 });
    const col = frame({ layout: 'column', width: 80 }, [hug]);
    const spaced = text('Hello   ', { lineHeight: 20 });
    const bare = text('Hello', { lineHeight: 20 });
    const wrapped = text(LONG, { width: 120, lineHeight: 24 });
    const empty = text('   ', { lineHeight: 20 });
    const { doc, boardId } = boardDoc([col, spaced, bare, wrapped, empty], { width: 440, height: 320 });
    const { result } = await render(doc, boardId, interFaces(400));
    if (!result.ok) throw new Error(JSON.stringify(result));
    const tm = (id: unknown) => result.measure.texts.find((x) => x.id === id)!;
    const nb = (id: unknown) => result.measure.nodes.find((x) => x.id === id)!;
    // hug in an 80 column: bounds stay 80, ink is much wider (white-space pre)
    expect(Math.abs(nb(hug.id).width - 80)).toBeLessThanOrEqual(0.5);
    expect(tm(hug.id).ink!.width).toBeGreaterThan(120);
    expect(Math.abs(tm(hug.id).ink!.height - 20)).toBeLessThanOrEqual(0.5);
    // trailing spaces: wider bounds, ink same as the text without spaces
    expect(nb(spaced.id).width).toBeGreaterThan(nb(bare.id).width + 5);
    expect(Math.abs(tm(spaced.id).ink!.width - tm(bare.id).ink!.width)).toBeLessThanOrEqual(0.5);
    // wrap: ink inside the bounds (wrapping spaces do not hang), height = lines × 24
    const w = tm(wrapped.id);
    const wb = nb(wrapped.id);
    expect(w.ink!.x).toBeGreaterThanOrEqual(wb.x - 0.5);
    expect(w.ink!.x + w.ink!.width).toBeLessThanOrEqual(wb.x + wb.width + 0.5);
    expect(Math.abs(w.ink!.height - w.lines * 24)).toBeLessThanOrEqual(1);
    // empty text: no ink
    expect(tm(empty.id).ink).toBeUndefined();
  });

  it('text weights: Inter 400 vs 700 with different widths', async () => {
    const a = text('Hamburgefonstiv', { size: 24, lineHeight: 32 });
    const b = text('Hamburgefonstiv', { size: 24, lineHeight: 32, weight: 700 });
    const { doc, boardId } = boardDoc([a, b], { width: 260, height: 80 });
    const { result, png } = await render(doc, boardId, [...interFaces(400), ...interFaces(700)]);
    if (!result.ok) throw new Error(JSON.stringify(result));
    await compareGolden('teks-bobot', png!);
    const wa = result.measure.nodes.find((x) => x.id === a.id)!.width;
    const wb = result.measure.nodes.find((x) => x.id === b.id)!.width;
    expect(wb - wa).toBeGreaterThan(2);
  });

  it('face not given → FONT_MISSING (no exception)', async () => {
    const { doc, boardId } = boardDoc([text('Hello', { weight: 700 }), text('Roboto', { family: 'Roboto' })]);
    const { result } = await render(doc, boardId, interFaces(400));
    expect(result).toMatchObject({ ok: false, code: 'FONT_MISSING' });
    if (result.ok || result.code !== 'FONT_MISSING') return;
    expect(result.missing).toEqual([
      { family: 'Inter', weight: 700, style: 'normal' },
      { family: 'Roboto', weight: 400, style: 'normal' },
    ]);
  });

  it('face URL 404 → FONT_MISSING, the next render still works', async () => {
    const bad: FontFaceSource[] = [{ family: 'Inter', weight: 500, style: 'normal', url: '/fonts/inter/missing.woff2' }];
    const { doc, boardId } = boardDoc([text('Hello', { weight: 500 })]);
    const { result } = await render(doc, boardId, bad);
    expect(result).toMatchObject({ ok: false, code: 'FONT_MISSING', missing: [{ family: 'Inter', weight: 500, style: 'normal' }] });
    const again = await render(doc, boardId, interFaces(500));
    expect(again.result.ok).toBe(true);
  });

  it('glyph coverage: → (U+2192) and ✓ (U+2713) outside latin+latin-ext → FONT_MISSING', async () => {
    const a = text('See it →');
    const b = text('Done ✓', { weight: 700 });
    const ok = text('Hello');
    const { doc, boardId } = boardDoc([a, b, ok]);
    const { result } = await render(doc, boardId, [...interFaces(400), ...interFaces(700)]);
    expect(result).toMatchObject({ ok: false, code: 'FONT_MISSING' });
    if (result.ok || result.code !== 'FONT_MISSING') return;
    expect(result.message).toContain('"→" U+2192');
    expect(result.message).toContain('"✓" U+2713');
    expect(result.message).toContain(String(a.id));
    expect(result.missing).toEqual([
      { family: 'Inter', weight: 400, style: 'normal' },
      { family: 'Inter', weight: 700, style: 'normal' },
    ]);
  });

  it('allowGlyphs: an allowed emoji is measured; one not allowed is still FONT_MISSING', async () => {
    const wave = text('Hello 👋');
    const heart = text('Suka ❤');
    const { doc, boardId } = boardDoc([wave, heart]);
    const allowed = await render(doc, boardId, interFaces(400), undefined, { allowGlyphs: [0x1f44b, 0x2764] });
    expect(allowed.result.ok, JSON.stringify(allowed.result)).toBe(true);
    if (!allowed.result.ok) return;
    expect(allowed.result.measure.nodes.find((n) => n.id === wave.id)!.width).toBeGreaterThan(20);
    const partial = await render(doc, boardId, interFaces(400), undefined, { allowGlyphs: [0x1f44b] });
    expect(partial.result).toMatchObject({ ok: false, code: 'FONT_MISSING' });
    if (partial.result.ok || partial.result.code !== 'FONT_MISSING') return;
    expect(partial.result.message).toContain('U+2764');
    expect(partial.result.message).not.toContain('U+1F44B');
  });

  it('glyph coverage: Łódź (latin-ext) → ok; a face without unicodeRange covers everything', async () => {
    const pl = text('Łódź');
    const b1 = boardDoc([pl]);
    const r1 = await render(b1.doc, b1.boardId, interFaces(400));
    expect(r1.result.ok, JSON.stringify(r1.result)).toBe(true);
    const arrow = text('See it →');
    const all: FontFaceSource[] = interFaces(400).map(({ unicodeRange: _u, ...f }) => f);
    const b2 = boardDoc([arrow]);
    const r2 = await render(b2.doc, b2.boardId, all);
    expect(r2.result.ok, JSON.stringify(r2.result)).toBe(true);
  });

  it('Inter is really used: width of "Hamburgefonstiv" 32px differs > 2px from a page without the face', async () => {
    const t = text('Hamburgefonstiv', { size: 32, lineHeight: 40 });
    const { doc, boardId } = boardDoc([t], { width: 400, height: 60 });
    const { result } = await render(doc, boardId, interFaces(400));
    if (!result.ok) throw new Error(JSON.stringify(result));
    const withInter = result.measure.nodes.find((x) => x.id === t.id)!.width;
    const p = await freshPage();
    try {
      const without = (await p.evaluate(`(async () => {
        const m = await import('/render/index.js');
        const el = m.mountBoard(${JSON.stringify(doc)}, ${JSON.stringify(boardId)}, document.getElementById('root'));
        await document.fonts.ready;
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        return m.measureBoard(el).nodes.find((n) => n.id === ${JSON.stringify(t.id)}).width;
      })()`)) as number;
      expect(Math.abs(withInter - without), `Inter ${withInter} vs without the face ${without}`).toBeGreaterThan(2);
    } finally {
      await p.close();
    }
  });
});
