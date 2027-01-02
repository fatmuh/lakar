// Reads what the importer needs from a font file (TTF, OTF, WOFF, WOFF2): which characters it covers, its license text
// and its variation axes. The bytes come from websites, so every offset is checked and unpacking has a size limit; a file
// that does not add up gives undefined.
import { brotliDecompressSync, inflateSync } from 'node:zlib';
import { fontType } from './assets.js';

/** Inclusive code point ranges, sorted and merged. */
export type CharRanges = [number, number][];
export type FontFormat = 'woff2' | 'woff' | 'truetype' | 'opentype';
export type FontFile = {
  format: FontFormat;
  chars: CharRanges;
  /** The file states an open license itself. */
  open: boolean;
  /** License text or address from the name table (short). */
  license?: string;
  axes: { tag: string; min: number; max: number }[];
};

const UNPACKED_MAX = 40 * 1024 * 1024;
/** How much all fonts of one import may unpack to together, bytes. A font of 100 bytes can unpack to 40 MB. */
export const FONTS_UNPACKED_MAX = 120 * 1024 * 1024;
export type UnpackBudget = { left: number };
const TABLES_MAX = 128;
const RANGES_MAX = 20_000;
const NOTE_MAX = 300;
/** Table names WOFF2 stores as a number. */
const WOFF2_TAGS =
  'cmap head hhea hmtx maxp name OS/2 post cvt  fpgm glyf loca prep CFF  VORG EBDT EBLC gasp hdmx kern LTSH PCLT VDMX vhea vmtx BASE GDEF GPOS GSUB EBSC JSTF MATH CBDT CBLC COLR CPAL SVG  sbix acnt avar bdat bloc bsln cvar fdsc feat fmtx fvar gvar hsty just lcar mort morx opbd prop trak Zapf Silf Glat Gloc Feat Sill'.match(/.{4}(?: |$)/g)!.map((t) => t.slice(0, 4));
const NEEDED = new Set(['cmap', 'name', 'fvar']);
const OPEN = /SIL Open Font|Open Font License|\bOFL\b|openfontlicense\.org|scripts\.sil\.org|Apache License|apache\.org\/licenses|Ubuntu Font Licen[cs]e|Creative Commons Zero|\bCC0\b|public domain|\bMIT License|opensource\.org\/licenses|GNU General Public License|Bitstream Vera/i;

type Tables = Map<string, Buffer>;
function unpack(how: typeof inflateSync | typeof brotliDecompressSync, packed: Buffer, budget: UnpackBudget): Buffer {
  const max = Math.min(UNPACKED_MAX, budget.left);
  if (max <= 0) throw new RangeError('too much font data');
  // Work that ends in an error counts as well.
  let used = max;
  try {
    const out = how(packed, { maxOutputLength: max });
    used = out.length;
    return out;
  } finally {
    budget.left -= used;
  }
}
const slice = (b: Buffer, at: number, length: number): Buffer => {
  if (at < 0 || length < 0 || at + length > b.length) throw new RangeError('font table outside the file');
  return b.subarray(at, at + length);
};

function sfntTables(b: Buffer): Tables {
  const out: Tables = new Map();
  const n = Math.min(b.readUInt16BE(4), TABLES_MAX);
  for (let i = 0; i < n; i++) {
    const at = 12 + i * 16;
    const tag = b.toString('latin1', at, at + 4);
    if (NEEDED.has(tag)) out.set(tag, slice(b, b.readUInt32BE(at + 8), b.readUInt32BE(at + 12)));
  }
  return out;
}

function woffTables(b: Buffer, budget: UnpackBudget): Tables {
  const out: Tables = new Map();
  const n = Math.min(b.readUInt16BE(12), TABLES_MAX);
  for (let i = 0; i < n; i++) {
    const at = 44 + i * 20;
    const tag = b.toString('latin1', at, at + 4);
    if (!NEEDED.has(tag)) continue;
    const packed = slice(b, b.readUInt32BE(at + 4), b.readUInt32BE(at + 8));
    const length = b.readUInt32BE(at + 12);
    out.set(tag, packed.length < length ? unpack(inflateSync, packed, budget) : packed);
  }
  return out;
}

function woff2Tables(b: Buffer, budget: UnpackBudget): Tables {
  // Font collections have another directory; sites do not use them.
  if (b.toString('latin1', 4, 8) === 'ttcf') throw new RangeError('font collection');
  const n = Math.min(b.readUInt16BE(12), TABLES_MAX);
  let at = 48;
  const number = (): number => {
    let v = 0;
    for (let i = 0; i < 5; i++) {
      const byte = b.readUInt8(at++);
      v = v * 128 + (byte & 127);
      if (byte < 128) return v;
    }
    throw new RangeError('bad number in font');
  };
  const list: { tag: string; length: number }[] = [];
  for (let i = 0; i < n; i++) {
    const flags = b.readUInt8(at++);
    const known = flags & 63;
    const tag = known === 63 ? b.toString('latin1', at, (at += 4)) : WOFF2_TAGS[known]!;
    const original = number();
    // glyf and loca are rebuilt unless the version is 3; every other table only when it is not 0.
    const version = flags >> 6;
    const changed = tag === 'glyf' || tag === 'loca' ? version !== 3 : version !== 0;
    list.push({ tag, length: changed ? number() : original });
  }
  const data = unpack(brotliDecompressSync, slice(b, at, b.readUInt32BE(20)), budget);
  const out: Tables = new Map();
  let from = 0;
  for (const t of list) {
    if (NEEDED.has(t.tag)) out.set(t.tag, slice(data, from, t.length));
    from += t.length;
  }
  return out;
}

/** Sort and merge ranges. */
export function mergeRanges(list: readonly (readonly [number, number])[]): CharRanges {
  const out: CharRanges = [];
  for (const [a, b] of [...list].sort((x, y) => x[0] - y[0])) {
    const last = out[out.length - 1];
    if (last && a <= last[1] + 1) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

export const covers = (ranges: CharRanges, code: number): boolean => {
  let lo = 0;
  let hi = ranges.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const [a, b] = ranges[mid]!;
    if (code < a) hi = mid - 1;
    else if (code > b) lo = mid + 1;
    else return true;
  }
  return false;
};

function charsOf(t: Buffer): CharRanges {
  const out: [number, number][] = [];
  const add = (a: number, b: number) => {
    const last = out[out.length - 1];
    if (last && a === last[1] + 1) last[1] = b;
    else if (out.length < RANGES_MAX) out.push([a, b]);
  };
  const n = Math.min(t.readUInt16BE(2), 64);
  // Unicode tables only; the widest format first.
  const tables = Array.from({ length: n }, (_x, i) => ({ platform: t.readUInt16BE(4 + i * 8), encoding: t.readUInt16BE(6 + i * 8), at: t.readUInt32BE(8 + i * 8) }))
    .filter((x) => x.platform === 0 || (x.platform === 3 && (x.encoding === 1 || x.encoding === 10 || x.encoding === 0)))
    .map((x) => ({ ...x, format: t.readUInt16BE(x.at) }));
  const best = [12, 4, 6].flatMap((f) => tables.filter((x) => x.format === f))[0];
  if (!best) return [];
  const { at, format } = best;
  if (format === 12) {
    const groups = Math.min(t.readUInt32BE(at + 12), RANGES_MAX);
    for (let i = 0; i < groups; i++) {
      const g = at + 16 + i * 12;
      const [a, b] = [t.readUInt32BE(g), t.readUInt32BE(g + 4)];
      if (a <= b && b <= 0x10ffff) add(a, b);
    }
  } else if (format === 6) {
    const first = t.readUInt16BE(at + 6);
    const count = t.readUInt16BE(at + 8);
    for (let i = 0; i < count; i++) if (t.readUInt16BE(at + 10 + i * 2)) add(first + i, first + i);
  } else {
    const segments = t.readUInt16BE(at + 6) / 2;
    const [ends, starts, deltas, offsets] = [at + 14, at + 16 + segments * 2, at + 16 + segments * 4, at + 16 + segments * 6];
    // Real tables list each letter once; overlapping segments would cost minutes.
    let steps = 0;
    for (let i = 0; i < segments; i++) {
      const [end, start, delta, offset] = [ends, starts, deltas, offsets].map((p) => t.readUInt16BE(p + i * 2)) as [number, number, number, number];
      for (let c = start; c <= end && c < 0xffff; c++) {
        if (++steps > 0x10000) return [];
        let glyph = c + delta;
        if (offset) {
          const p = offsets + i * 2 + offset + (c - start) * 2;
          const own = p + 2 <= t.length ? t.readUInt16BE(p) : 0;
          glyph = own ? own + delta : 0;
        }
        if (glyph & 0xffff) add(c, c);
      }
    }
  }
  // Symbol fonts keep their letters at U+F000; browsers also find them at the plain codes.
  if (best.platform === 3 && best.encoding === 0) for (const [a, b] of [...out]) if (a >= 0xf000 && b <= 0xf0ff) out.push([a - 0xf000, b - 0xf000]);
  return mergeRanges(out);
}

function licenseOf(t: Buffer): { open: boolean; license?: string } {
  const count = Math.min(t.readUInt16BE(2), 1000);
  const strings = t.readUInt16BE(4);
  const found = new Map<number, string>();
  for (let i = 0; i < count; i++) {
    const at = 6 + i * 12;
    const id = t.readUInt16BE(at + 6);
    if (id !== 0 && id !== 13 && id !== 14) continue;
    const wide = t.readUInt16BE(at) !== 1;
    const raw = Buffer.from(slice(t, strings + t.readUInt16BE(at + 10), t.readUInt16BE(at + 8)));
    const text = (wide ? raw.subarray(0, raw.length & ~1).swap16().toString('utf16le') : raw.toString('latin1')).replace(/[\s\x00-\x1f]+/g, ' ').trim();
    if (text && (wide || !found.has(id))) found.set(id, text);
  }
  const open = OPEN.test([...found.values()].join(' '));
  const note = found.get(13) ?? found.get(14) ?? found.get(0);
  return { open, ...(note ? { license: note.slice(0, NOTE_MAX) } : {}) };
}

function axesOf(t: Buffer): FontFile['axes'] {
  const [first, count, size] = [t.readUInt16BE(4), Math.min(t.readUInt16BE(8), 32), t.readUInt16BE(10)];
  return Array.from({ length: count }, (_x, i) => {
    const at = first + i * size;
    return { tag: t.toString('latin1', at, at + 4), min: t.readInt32BE(at + 4) / 65536, max: t.readInt32BE(at + 12) / 65536 };
  });
}

const FORMATS: Record<string, FontFormat> = { 'font/woff2': 'woff2', 'font/woff': 'woff', 'font/otf': 'opentype', 'font/ttf': 'truetype' };

export function readFontFile(bytes: Buffer, budget: UnpackBudget = { left: UNPACKED_MAX }): FontFile | undefined {
  const format = FORMATS[fontType(bytes) ?? ''];
  if (!format) return undefined;
  try {
    const t = format === 'woff2' ? woff2Tables(bytes, budget) : format === 'woff' ? woffTables(bytes, budget) : sfntTables(bytes);
    const cmap = t.get('cmap');
    if (!cmap) return undefined;
    const name = t.get('name');
    const fvar = t.get('fvar');
    return { format, chars: charsOf(cmap), ...(name ? licenseOf(name) : { open: false }), axes: fvar ? axesOf(fvar) : [] };
  } catch {
    return undefined;
  }
}

/** Ranges → CSS `unicode-range` of at most `max` characters; when too long, the smallest gaps are closed first. */
export function unicodeRangeCss(ranges: CharRanges, max = 8000): string {
  const hex = (n: number) => n.toString(16).toUpperCase();
  const text = (list: CharRanges) => list.map(([a, b]) => (a === b ? `U+${hex(a)}` : `U+${hex(a)}-${hex(b)}`)).join(',');
  let list = ranges;
  for (let gap = 2; text(list).length > max; gap *= 2) {
    const next: CharRanges = [];
    for (const [a, b] of list) {
      const last = next[next.length - 1];
      if (last && a - last[1] <= gap) last[1] = b;
      else next.push([a, b]);
    }
    list = next;
  }
  return text(list);
}
