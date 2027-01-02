// Fonts of an imported page (plan-import-exact-reader): reading font files, system font replacements, which family draws
// which letters, and the document op.
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { brotliCompressSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CaptureFont, CaptureFonts } from '@lakar/codegen/capture';
import { createDocument } from '@lakar/core';
import type { DocumentFont, LakarDocument } from '@lakar/schema';
import { covers, mergeRanges, readFontFile, unicodeRangeCss } from '../font-file.js';
import { systemFonts, type SystemFontLookup } from '../system-fonts.js';
import type { FontLookup, ImportedNode } from './html.js';
import { cleanFamily, fontOps, pageFonts } from './page-fonts.js';

const FIXTURES = new URL('../../../../tests/fixtures/import-page/fonts/', import.meta.url);
const SANS = join(dirname(createRequire(import.meta.url).resolve('@fontsource/dm-sans/metadata.json')), 'files', 'dm-sans-latin-400-normal.woff2');
let sans: Buffer;
let icons: Buffer;
let variable: Buffer;
beforeAll(async () => {
  [sans, icons, variable] = await Promise.all([readFile(SANS), readFile(new URL('icons.woff2', FIXTURES)), readFile(new URL('variable.woff2', FIXTURES))]);
});

const inter: FontLookup = (f) => (/^(inter|jetbrains mono)$/i.test(f) ? { family: /mono/i.test(f) ? 'JetBrains Mono' : 'Inter', weights: [400], styles: ['normal'], unicodeRange: { latin: 'U+0000-00FF' } } : undefined);
const face = (family: string, file: number, o: Partial<CaptureFont> = {}): CaptureFont => ({ family, weight: '400', style: 'normal', file, ...o });
const capture = (o: Partial<CaptureFonts>): CaptureFonts => ({ faces: [], files: [], system: {}, failed: [], ...o });
const open = (c: CaptureFonts, system: SystemFontLookup = () => undefined) => pageFonts(c, { host: 'site.test', system, registered: inter, fallback: { sans: 'Inter', mono: 'JetBrains Mono' } });

describe('font files', () => {
  it('tells format, letters and license from the file itself', () => {
    const f = readFontFile(sans)!;
    expect(f).toMatchObject({ format: 'woff2', open: true });
    expect(covers(f.chars, 65)).toBe(true);
    expect(covers(f.chars, 0x4e00)).toBe(false);
    expect(readFontFile(variable)!.open).toBe(false);
    expect(readFontFile(icons)!.chars.some(([a, b]) => a <= 0xe001 && b >= 0xe001)).toBe(true);
  });

  it('a broken or foreign file is refused', () => {
    expect(readFontFile(Buffer.from('<html></html>'))).toBeUndefined();
    expect(readFontFile(sans.subarray(0, 200))).toBeUndefined();
  });

  it('a table of overlapping segments, made to keep the reader busy, is given up at once', () => {
    const segments = 8000;
    const cmap = Buffer.alloc(12 + 16 + segments * 8);
    cmap.writeUInt16BE(1, 2);
    cmap.writeUInt16BE(3, 4);
    cmap.writeUInt16BE(1, 6);
    cmap.writeUInt32BE(12, 8);
    cmap.writeUInt16BE(4, 12);
    cmap.writeUInt16BE(segments * 2, 18);
    for (let i = 0; i < segments; i++) cmap.writeUInt16BE(0xfffe, 26 + i * 2);
    const head = Buffer.alloc(28);
    head.writeUInt32BE(0x00010000, 0);
    head.writeUInt16BE(1, 4);
    head.write('cmap', 12, 'latin1');
    head.writeUInt32BE(28, 20);
    head.writeUInt32BE(cmap.length, 24);
    const start = performance.now();
    expect(readFontFile(Buffer.concat([head, cmap]))?.chars ?? []).toEqual([]);
    expect(performance.now() - start).toBeLessThan(1000);
  });

  it('small files that unpack to huge ones share one limit', () => {
    const data = brotliCompressSync(Buffer.alloc(39 * 1024 * 1024));
    const bomb = Buffer.concat([Buffer.alloc(50), data]);
    bomb.write('wOF2', 0, 'latin1');
    bomb.writeUInt16BE(1, 12);
    bomb.writeUInt32BE(data.length, 20);
    bomb[48] = 1;
    expect(bomb.length).toBeLessThan(1000);
    const budget = { left: 50 * 1024 * 1024 };
    for (let i = 0; i < 20; i++) expect(readFontFile(bomb, budget)).toBeUndefined();
    expect(budget.left).toBe(0);
    expect(readFontFile(sans, budget)).toBeUndefined();
    expect(readFontFile(sans)).toBeDefined();
  });

  it('ranges are merged and written as CSS within the limit', () => {
    expect(mergeRanges([[10, 12], [1, 3], [4, 5], [11, 20]])).toEqual([[1, 5], [10, 20]]);
    expect(unicodeRangeCss([[65, 90], [97, 97]])).toBe('U+41-5A,U+61');
    const many = Array.from({ length: 5000 }, (_, i): [number, number] => [i * 3, i * 3]);
    expect(unicodeRangeCss(many, 400).length).toBeLessThanOrEqual(400);
  });
});

describe('system fonts', () => {
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'lakar-fonts-'));
    await writeFile(join(dir, 'LiberationSans-Regular.ttf'), 'regular');
    await writeFile(join(dir, 'LiberationSans-Bold.ttf'), 'bold');
    await writeFile(join(dir, 'Tinos-Bold.ttf'), 'bold only');
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  it('finds an installed font with the same letter widths', () => {
    const find = systemFonts([dir]);
    expect(find('Arial')).toMatchObject({ family: 'Liberation Sans', files: [{ weight: 400, style: 'normal' }, { weight: 700, style: 'normal' }] });
    expect(find('HELVETICA')?.family).toBe('Liberation Sans');
  });
  it('nothing without a regular file, for unknown names and for object property names', () => {
    const find = systemFonts([dir, '/nonexistent/fonts']);
    for (const f of ['Times New Roman', 'Comic Sans MS', 'constructor']) expect(find(f), f).toBeUndefined();
  });
});

describe('pageFonts', () => {
  it('each letter gets the first family in the list that has it', () => {
    const fonts = open(capture({ faces: [face('Site Icons', 0), face('Site Sans', 1)], files: [icons.toString('base64'), sans.toString('base64')] }));
    const r = fonts.assign(['Site Icons', 'Site Sans'], 'Go \ue001');
    expect(r.main.family).toBe('Site Sans');
    expect(r.parts.map((p) => [p.start, p.length, p.link.family])).toEqual([[0, 3, 'Site Sans'], [3, 1, 'Site Icons']]);
    expect(fonts.used().fonts).toMatchObject({ 'Site Icons': { license: 'open', source: 'site.test', faces: [{ format: 'woff2', weight: 400 }] } });
    expect(fonts.used().files).toHaveLength(2);
  });

  it('only fonts that were used are kept; an unknown license must be checked', () => {
    const fonts = open(capture({ faces: [face('A', 0), face('B', 1, { weight: '200 800' })], files: [sans.toString('base64'), variable.toString('base64')] }));
    fonts.assign(['B'], 'Text');
    expect(fonts.used().fonts).toMatchObject({ B: { license: 'check', faces: [{ weight: [200, 800] }] } });
    expect(Object.keys(fonts.used().fonts)).toEqual(['B']);
  });

  it('generic names the reader replaced become Lakar’s fonts without a report line', () => {
    const fonts = open(capture({}));
    expect(fonts.assign(['Lakar UI', 'sans-serif'], 'Go').main.family).toBe('Inter');
    expect(fonts.assign(['Lakar Mono'], 'Go').main.family).toBe('JetBrains Mono');
    expect(fonts.used().fonts).toEqual({});
  });

  it('names stay usable: no object property names, and long hosts are cut', () => {
    expect(cleanFamily('__proto__')).toBe('Site font');
    const fonts = pageFonts(capture({ faces: [face('Inter', 0)], files: [sans.toString('base64')] }), { host: `${'a'.repeat(200)}.test`, system: () => undefined, registered: inter, fallback: { sans: 'Inter', mono: 'JetBrains Mono' } });
    fonts.assign(['Inter'], 'Go');
    expect(Object.keys(fonts.used().fonts)[0]!.length).toBeLessThanOrEqual(80);
  });

  it('unicode-range on the page limits the face', () => {
    const fonts = open(capture({ faces: [face('Part', 0, { range: 'U+41-5A' })], files: [sans.toString('base64')] }));
    expect(fonts.assign(['Part'], 'ABc').parts.map((p) => p.link.family)).toEqual(['Part', 'Inter']);
    expect(fonts.used().fonts.Part!.faces[0]!.unicodeRange).toMatch(/^U\+41-5A,U\+9-D,/);
  });

  it('every weight accepts line breaks, once', () => {
    const fonts = open(capture({ faces: [face('W', 0, { range: 'U+41-5A' }), face('W', 0, { range: 'U+61-7A' }), face('W', 0, { weight: '700', range: 'U+0-7F' })], files: [sans.toString('base64')] }));
    fonts.assign(['W'], 'A\nb');
    expect(fonts.used().fonts.W!.faces.map((f) => f.unicodeRange!.includes('U+9-D'))).toEqual([true, false, false]);
  });

  it('a font that could not be loaded falls back and is reported; an absent system font is skipped silently', () => {
    const fonts = open(capture({ failed: ['Gone'], system: { 'not here': false } }));
    expect(fonts.assign(['Gone', 'Not Here', 'sans-serif'], 'Hi').main.family).toBe('Inter');
    expect(fonts.swapped()).toEqual([{ from: 'Gone' }]);
  });

  it('a system font becomes its installed replacement and is reported with it', () => {
    const system: SystemFontLookup = (f) => (f.toLowerCase() === 'arial' ? { family: 'Liberation Sans', files: [{ weight: 400, style: 'normal', bytes: sans }] } : undefined);
    const fonts = open(capture({ system: { arial: true } }), system);
    expect(fonts.assign(['Arial', 'sans-serif'], 'Hi').main.family).toBe('Liberation Sans');
    expect(fonts.swapped()).toEqual([{ from: 'Arial', to: 'Liberation Sans' }]);
  });

  it('a site font named like one of Lakar’s gets the host in its name; framework names are cleaned', () => {
    const fonts = open(capture({ faces: [face('Inter', 0)], files: [sans.toString('base64')] }));
    expect(fonts.assign(['Inter'], 'Hi').main.family).toBe('Inter (site.test)');
    expect(cleanFamily('__Inter_a1b2c3')).toBe('Inter');
    expect(cleanFamily('Bad"<name>;{}')).toBe('Badname');
  });
});

describe('fontOps', () => {
  const font = (id: string, o: Partial<DocumentFont> = {}): DocumentFont => ({ faces: [{ assetId: id.repeat(64), format: 'woff2', weight: 400, style: 'normal' }], license: 'open', source: 'site.test', ...o });
  const text = (family: string): ImportedNode => ({ type: 'text', content: 'x', family, runs: [{ start: 0, length: 1, style: { family } }] }) as unknown as ImportedNode;
  const doc = (fonts: Record<string, DocumentFont>): LakarDocument => ({ ...createDocument(), fonts });

  it('adds new fonts; the same font again needs no op', () => {
    expect(fontOps(text('A'), { A: font('a') }, doc({}))).toEqual([{ op: 'setFonts', fonts: { A: font('a') } }]);
    expect(fontOps(text('A'), { A: font('a') }, doc({ A: font('a') }))).toEqual([]);
    expect(fontOps(text('A'), undefined, doc({}))).toEqual([]);
  });

  it('adds missing faces to the same font from the same site', () => {
    const [op] = fontOps(text('A'), { A: font('b', { license: 'check' }) }, doc({ A: font('a') })) as unknown as [{ fonts: Record<string, DocumentFont> }];
    expect(op.fonts.A!.faces.map((f) => f.assetId[0])).toEqual(['a', 'b']);
    expect(op.fonts.A!.license).toBe('check');
  });

  it('another font with the same name gets its own name, in the text too', () => {
    const node = text('A');
    const [op] = fontOps(node, { A: font('b') }, doc({ a: font('a', { source: 'other.test' }) })) as unknown as [{ fonts: Record<string, DocumentFont> }];
    expect(Object.keys(op.fonts)).toEqual(['A (site.test)']);
    expect(node).toMatchObject({ family: 'A (site.test)', runs: [{ style: { family: 'A (site.test)' } }] });
  });
});
