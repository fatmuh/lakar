// Browser extension capture importer (spec-browser-capture): clipboard content validation and result shape, without a browser.
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import type { CaptureData } from '@lakar/codegen/capture';
import type { BoardMeasure } from '@lakar/ports';
import type { ResolvedDocument } from '@lakar/schema';
import { importCapture } from './capture.js';
import type { FontLookup, ImportedNode } from './html.js';
import type { SnapElement } from './html-page.js';

const fonts: FontLookup = (f) => (f === 'Inter' ? { family: 'Inter', weights: [400, 600], styles: ['normal', 'italic'], unicodeRange: { latin: 'U+0000-00FF, U+2013-2022' } } : undefined);
const BASE = { display: 'block', position: 'static', color: 'rgb(0, 0, 0)', 'font-family': 'Inter', 'font-size': '16px', 'font-weight': '400', 'line-height': '20px', 'background-color': 'rgba(0, 0, 0, 0)', 'background-image': 'none' };
const el = (o: Partial<SnapElement> & { box: SnapElement['box'] }): SnapElement => ({ k: 'el', tag: 'div', style: {}, spec: {}, children: [], ...o });
const text = (content: string, box: SnapElement['box'], o: Partial<SnapElement> = {}): SnapElement => el({ tag: 'p', box, text: { content, lines: 1, mixed: [] }, ...o });
const data = (body: SnapElement, o: Partial<CaptureData> = {}): CaptureData => ({ v: 1, mode: 'page', url: 'https://example.test/a', title: 'Example', width: 800, height: 600, background: 'rgb(250, 250, 250)', base: BASE, body, scripts: 0, truncated: false, images: [], missing: 0, ...o });
const pack = (d: unknown) => gzipSync(JSON.stringify(d)).toString('base64');
const page = (children: SnapElement[], o: Partial<CaptureData> = {}) => pack(data(el({ tag: 'body', box: [0, 0, 800, 600], children }), o));
const all = (n: ImportedNode): ImportedNode[] => [n, ...(n.children ?? []).flatMap(all)];

describe('importCapture', () => {
  it('page → board the size of the page with its background colour and title', async () => {
    const r = await importCapture(page([text('Halo', [0, 0, 800, 20]), text('Dunia', [0, 20, 800, 20])]), { fonts });
    expect(r.node).toMatchObject({ type: 'board', name: 'Example', width: 800, height: 600, screen: 'app', fills: [{ type: 'solid', color: '#FAFAFA' }] });
    expect(all(r.node).filter((n) => n.type === 'text').map((n) => n.content)).toEqual(['Halo', 'Dunia']);
    expect(r.page).toEqual({ url: 'https://example.test/a', title: 'Example' });
    expect(r.report).toMatchObject({ kind: 'html', source: 'capture', texts: 2, dropped: [] });
    const ids = all(r.node).map((n) => n.id as string);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(/^[A-Za-z0-9]{8}$/);
  });

  it('a transparent element gets the background behind it; one with its own background does not', async () => {
    const one = (style: Record<string, string>) => pack(data(el({ tag: 'body', box: [0, 0, 800, 600], children: [el({ box: [10, 10, 200, 40], style, children: [text('A', [10, 10, 200, 20]), text('B', [10, 30, 200, 20])] })] }), { mode: 'element', background: 'rgb(20, 20, 20)' }));
    expect((await importCapture(one({}), { fonts })).node).toMatchObject({ type: 'frame', width: 200, fills: [{ color: '#141414' }] });
    expect((await importCapture(one({ 'background-color': 'rgb(255, 0, 0)' }), { fonts })).node).toMatchObject({ fills: [{ color: '#FF0000' }] });
  });

  it('style ranges within one text become runs', async () => {
    const t = text('ab cd', [0, 0, 100, 20]);
    t.text!.runs = [{ start: 3, length: 2, style: { color: 'rgb(255, 0, 0)', 'font-weight': '600' } }];
    const r = await importCapture(page([t, text('x', [0, 20, 100, 20])]), { fonts });
    expect(all(r.node).find((n) => n.content === 'ab cd')).toMatchObject({ runs: [{ start: 3, length: 2, style: { color: '#FF0000', weight: 600 } }] });
  });

  it('symbols and letters no font here can draw stay, are marked for a font of the computer, and are reported once', async () => {
    const t = text('★ new 日本', [0, 0, 100, 20]);
    t.text!.runs = [{ start: 2, length: 4, style: { color: 'rgb(255, 0, 0)' } }];
    const r = await importCapture(page([t, text('x', [0, 20, 100, 20])]), { fonts });
    const node = all(r.node).find((n) => n.type === 'text' && String(n.content).includes('new'))!;
    expect(node).toMatchObject({ content: '★ new 日本', fallback: 'system', runs: [{ start: 2, length: 3 }] });
    expect(all(r.node).find((n) => n.content === 'x')).not.toHaveProperty('fallback');
    expect(r.report.dropped).toEqual([{ kind: 'font', name: 'other letters and symbols', count: 3, with: 'a font of this computer' }]);
  });

  it('a capture from an older extension keeps its measured size: only the rotation is read from `transform`', async () => {
    const box = async (style: Record<string, string>) => all((await importCapture(page([el({ cls: 'tilt', box: [0, 0, 100, 50], style: { 'background-color': 'rgb(1, 2, 3)', ...style } }), text('x', [0, 60, 100, 20])]), { fonts })).node).find((n) => n.name === 'Tilt')!;
    const old = await box({ transform: 'matrix(0, 1, -1, 0, 0, 0)' });
    expect(old).toMatchObject({ rotation: 90 });
    expect(old).not.toHaveProperty('transform');
    expect(await box({ transform: 'matrix(2, 0, 0, 2, 0, 0)' })).not.toHaveProperty('transform');
    expect(await box({ transform: 'matrix(2, 0, 0, 2, 0, 0)', 'transform-origin': '0px 0px' })).toMatchObject({ transform: { origin: [0, 0] } });
  });

  it('a layer drawn over a later one keeps its place on top; auto layout gives way', async () => {
    const over = (z: string) => page([el({ cls: 'stack', box: [0, 0, 400, 100], style: { display: 'flex', 'flex-direction': 'column' }, children: [el({ cls: 'front', box: [0, 0, 400, 60], style: { 'background-color': 'rgb(1, 1, 1)', position: z ? 'relative' : 'static', 'z-index': z || 'auto' } }), el({ cls: 'behind', box: [0, 40, 400, 60], style: { 'background-color': 'rgb(2, 2, 2)', 'margin-top': '-20px' } })] })]);
    const stack = async (z: string) => all((await importCapture(over(z), { fonts })).node).find((n) => n.children?.some((c) => c.name === 'Behind'))!;
    expect((await stack('2')).children!.map((c) => c.name)).toEqual(['Behind', 'Front']);
    expect((await stack('2')).layout ?? 'none').toBe('none');
    expect((await stack('')).children!.map((c) => c.name)).toEqual(['Front', 'Behind']);
  });

  it('letter fills stay within what a document accepts', async () => {
    const many = Array.from({ length: 12 }, () => 'linear-gradient(90deg, rgb(255, 0, 0), rgb(0, 0, 255))').join(', ');
    const t = text('Shiny', [0, 0, 100, 20], { style: { 'background-image': many, 'background-clip': 'text', '-webkit-text-fill-color': 'rgba(0, 0, 0, 0)' } });
    const r = await importCapture(page([t, text('x', [0, 20, 100, 20])]), { fonts });
    expect(all(r.node).find((n) => n.content === 'Shiny')!.fills).toHaveLength(8);
  });

  it('images are used by reference; web addresses in styles are never passed on', async () => {
    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    const r = await importCapture(
      page([el({ tag: 'img', box: [0, 0, 10, 10], img: { src: 'capture:0' } }), el({ box: [0, 10, 10, 10], style: { 'background-image': 'url("https://example.test/secret.png")' } }), el({ tag: 'img', box: [0, 20, 10, 10], img: { src: 'capture:99' } })], { images: [{ src: png }], missing: 1 }),
      { fonts },
    );
    expect(r.assets).toHaveLength(1);
    expect(JSON.stringify(r)).not.toContain('rahasia');
    expect(r.report).toMatchObject({ images: 1 });
    expect(r.report.dropped).toContainEqual({ kind: 'request', name: 'external image', count: 1 });
  });

  it('absolute backdrop under z-indexed content even when the content is in a plain container', async () => {
    const r = await importCapture(
      page([el({ cls: 'body', box: [0, 0, 800, 40], children: [text('Title', [0, 0, 800, 20], { style: { position: 'relative', 'z-index': '2' } }), text('Sub', [0, 20, 800, 20])] }), el({ cls: 'backdrop', box: [0, 0, 800, 600], style: { position: 'absolute', 'background-color': 'rgb(1, 2, 3)' } })]),
      { fonts },
    );
    expect(r.node.children![0]!.children!.map((n) => n.name)).toEqual(['Backdrop', 'Body']);
  });

  it('a layer with a negative z-index stays at the back, and the label above it gets a frame of its own', async () => {
    const back = (z: string) => el({ cls: `back${z.slice(1)}`, box: [0, 0, 120, 40], style: { position: 'absolute', 'z-index': z, 'background-color': 'rgb(1, 2, 3)' } });
    const button = el({ tag: 'a', cls: 'button', box: [0, 0, 120, 40], style: { display: 'flex', position: 'relative', 'z-index': '0' }, children: [back('-1'), back('-2'), { k: 'text', content: 'Start', box: [10, 10, 100, 20], lines: 1 }] });
    const r = await importCapture(page([button, text('x', [0, 60, 100, 20])]), { fonts });
    const kids = all(r.node).find((n) => n.name === 'Button')!.children!;
    expect(kids.map((n) => n.type)).toEqual(['frame', 'frame', 'frame']);
    expect(kids.map((n) => n.name).slice(0, 2)).toEqual(['Back2', 'Back1']);
    expect(kids[2]).toMatchObject({ layout: 'column', children: [{ type: 'text', content: 'Start' }] });
  });

  it('rounded box with one thick side: the side is cut to the corners, unless something sticks out', async () => {
    const card = (kid: SnapElement['box']) =>
      el({ cls: 'card', box: [0, 0, 200, 80], style: { 'border-top-left-radius': '12px', 'border-top-right-radius': '12px', 'border-bottom-left-radius': '12px', 'border-bottom-right-radius': '12px', 'background-color': 'rgb(250, 250, 250)', ...Object.fromEntries(['top', 'right', 'bottom', 'left'].flatMap((s) => [[`border-${s}-width`, s === 'left' ? '6px' : '1px'], [`border-${s}-style`, 'solid'], [`border-${s}-color`, s === 'left' ? 'rgb(0, 0, 255)' : 'rgb(200, 200, 200)']])) }, children: [text('In', kid)] });
    const made = async (kid: SnapElement['box']) => all((await importCapture(page([card(kid), text('x', [0, 100, 100, 20])]), { fonts })).node).find((n) => n.name === 'Card')!;
    expect((await made([20, 20, 100, 20])).clip).toBe(true);
    expect((await made([20, -10, 100, 20])).clip).toBeUndefined();
  });

  it('SVG from <img> at its displayed box size; cover crops in the middle', async () => {
    const src = `data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100"><rect x="40" y="40" width="20" height="20"/></svg>').toString('base64')}`;
    const img = (box: SnapElement['box'], style: Record<string, string> = {}) => page([el({ tag: 'img', box, img: { src: 'capture:0' }, style }), text('x', [0, 400, 100, 20])], { images: [{ src }] });
    const shape = async (content: string) => all((await importCapture(content, { fonts })).node).find((n) => n.type === 'path');
    expect(await shape(img([0, 0, 200, 200]))).toMatchObject({ viewBox: [0, 0, 100, 100], width: 200, height: 200 });
    expect(await shape(img([0, 0, 200, 100], { 'object-fit': 'cover' }))).toMatchObject({ viewBox: [0, 25, 100, 50], width: 200, height: 100 });
  });

  it('svg icon with background and padding → frame with background and the vector in its content box', async () => {
    const icon = el({ tag: 'svg', box: [10, 10, 40, 40], svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>', style: { 'background-color': 'rgb(1, 2, 3)', 'padding-top': '10px', 'padding-right': '10px', 'padding-bottom': '10px', 'padding-left': '10px' } });
    const r = await importCapture(page([icon, text('x', [0, 60, 100, 20])]), { fonts });
    const box = all(r.node).find((n) => JSON.stringify(n.fills) === JSON.stringify([{ type: 'solid', color: '#010203' }]))!;
    expect(box).toMatchObject({ type: 'frame', width: 40, height: 40 });
    expect(box.children).toMatchObject([{ position: 'absolute', x: 10, y: 10, width: 20, height: 20 }]);
  });

  it('a flex link taller than its text stays a frame; a fitting one becomes text', async () => {
    const link = (h: number) => text('Menu', [0, 0, 80, h], { tag: 'a', style: { display: 'flex', 'align-items': 'center' } });
    const top = async (h: number) => (await importCapture(page([link(h), text('x', [0, 60, 100, 20])]), { fonts })).node.children![0]!.children![0]!;
    expect(await top(44)).toMatchObject({ type: 'frame', align: 'center', children: [{ type: 'text', content: 'Menu' }] });
    expect(await top(20)).toMatchObject({ type: 'text', content: 'Menu' });
  });

  it.each([
    ['not base64 gzip', 'AAAA'],
    ['gzip rusak', pack(data(el({ box: [0, 0, 1, 1] }))).slice(0, 60)],
    ['not an object', pack([1, 2])],
    ['no body', pack({ ...data(el({ box: [0, 0, 1, 1] })), body: undefined })],
    ['box is not numbers', pack(data({ ...el({ box: [0, 0, 1, 1] }), box: ['x', 0, 1, 1] } as unknown as SnapElement))],
    ['tag aneh', pack(data(el({ tag: '<script>', box: [0, 0, 1, 1] })))],
  ])('rejected: %s', async (_l, content) => {
    await expect(importCapture(content, { fonts })).rejects.toThrow(/capture/i);
  });

  it('newer version → message says to update Lakar', async () => {
    await expect(importCapture(pack({ ...data(el({ box: [0, 0, 1, 1] })), v: 2 }), { fonts })).rejects.toThrow(/perbarui Lakar/);
  });
});

describe('matching the original page', () => {
  type Box = [number, number, number, number];
  /** Fake measure: box per layer name (relative to the root); unnamed ones use 0. */
  const fake = (rounds: Record<string, Box & { lines?: number }>[], seen: ResolvedDocument[] = []) => {
    let i = 0;
    return async (doc: ResolvedDocument, boardId: string): Promise<BoardMeasure> => {
      seen.push(structuredClone(doc));
      const boxes = rounds[Math.min(i++, rounds.length - 1)]!;
      const board = doc.pages[0]!.children.find((b) => b.id === boardId)! as unknown as ImportedNode;
      const nodes = all(board).slice(1);
      const box = (n: ImportedNode) => boxes[n.name] ?? [0, 0, 0, 0];
      return {
        width: 800,
        height: 600,
        nodes: nodes.map((n) => ({ id: n.id as string, x: box(n)[0], y: box(n)[1], width: box(n)[2], height: box(n)[3] })),
        texts: nodes.filter((n) => n.type === 'text').map((n) => ({ id: n.id as string, lines: boxes[n.name]?.lines ?? 1, lineHeight: 20, ink: { x: box(n)[0], y: box(n)[1], width: box(n)[2], height: 20 } })),
      };
    };
  };
  const lined = (b: Box, lines: number) => Object.assign([...b] as Box, { lines });
  const row = () => page([el({ cls: 'baris', box: [0, 0, 400, 40], style: { display: 'flex', 'flex-direction': 'row', 'column-gap': '10px' }, children: [el({ cls: 'kiri', box: [0, 0, 100, 40], spec: { width: '100px' }, style: { 'background-color': 'rgb(1, 1, 1)' } }), el({ cls: 'kanan', box: [300, 0, 100, 40], spec: { width: '100px' }, style: { 'background-color': 'rgb(2, 2, 2)' } })] })]);

  it('child positions that cannot be explained → only that frame gets fixed positions, in place', async () => {
    const wrong = { Page: [0, 0, 400, 40], Baris: [0, 0, 400, 40], Kiri: [0, 0, 100, 40], Kanan: [110, 0, 100, 40] } satisfies Record<string, Box>;
    const r = await importCapture(row(), { fonts, measure: fake([wrong, { ...wrong, Kanan: [300, 0, 100, 40] }]) });
    const baris = all(r.node).find((n) => n.children?.some((c) => c.name === 'Kanan'))!;
    expect(baris).toMatchObject({ layout: 'none', width: 400, height: 40 });
    expect(baris).not.toHaveProperty('gap');
    expect(baris.children!.map((c) => [c.name, c.position, c.x, c.y])).toEqual([['Kiri', 'absolute', 0, 0], ['Kanan', 'absolute', 300, 0]]);
    expect(r.report.autoLayout).toBe(0);
  });

  it('match → auto layout kept and measured once', async () => {
    const seen: ResolvedDocument[] = [];
    const r = await importCapture(row(), { fonts, measure: fake([{ Page: [0, 0, 400, 40], Baris: [0, 0, 400, 40], Kiri: [0, 0, 100, 40], Kanan: [300, 0, 100, 40] }], seen) });
    expect(r.report.autoLayout).toBe(1);
    expect(seen).toHaveLength(1);
    // Paint is not measured.
    expect(JSON.stringify(seen[0]!.pages)).not.toContain('#010101');
  });

  it('wider replacement font → letter spacing tightened equally for all texts of the same style', async () => {
    const kids = [text('sepuluh ab', [0, 0, 100, 20]), text('sepuluh cd', [0, 20, 100, 20])];
    for (const k of kids) k.text!.w = 80;
    const wide = { Page: [0, 0, 800, 600], 'sepuluh ab': [0, 0, 84.8, 20], 'sepuluh cd': [0, 20, 84.8, 20] } satisfies Record<string, Box>;
    const r = await importCapture(page(kids), { fonts, measure: fake([wide]) });
    // (84,8 − 80) / (10 letters × 16px) = 0,03em.
    expect(all(r.node).filter((n) => n.type === 'text').map((n) => n.letterSpacing)).toEqual([-0.03, -0.03]);
  });

  it('text that still wraps more lines is tightened step by step', async () => {
    const t = text('long text', [0, 0, 100, 40]);
    t.text!.lines = 2;
    const wrapped = { Page: lined([0, 0, 800, 600], 1), 'long text': lined([0, 0, 100, 60], 3) };
    const fits = { ...wrapped, 'long text': lined([0, 0, 100, 40], 2) };
    const r = await importCapture(page([t, text('x', [0, 40, 800, 20])]), { fonts, measure: fake([wrapped, fits]) });
    expect(all(r.node).find((n) => n.content === 'long text')).toMatchObject({ letterSpacing: -0.015 });
  });

  it('measurement fails → the import still completes', async () => {
    const r = await importCapture(row(), { fonts, measure: async () => Promise.reject(new Error('browser died')) });
    expect(r.report).toMatchObject({ layers: 3, autoLayout: 1 });
  });
});
