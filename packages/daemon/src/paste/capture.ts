// Importer Lakar Capture (spec-browser-capture): isi clipboard ekstensi browser → pohon NodeInput. Snapshot sudah dibaca di
// browser pengguna, jadi daemon tidak merender apa pun; pemetaannya sama dengan paste HTML (`html.ts`).
// Isinya tidak tepercaya: dibuka dengan batas ukuran, lalu disusun ulang field demi field. Yang tidak dikenal dibuang.
import { gunzipSync } from 'node:zlib';
import { CAPTURE_IMAGE, CAPTURE_JSON_MAX, CAPTURE_VERSION } from '@lakar/codegen/capture';
import { cssColorHex, isClearHex } from '@lakar/render';
import type { BoardMeasure } from '@lakar/ports';
import type { ResolvedDocument } from '@lakar/schema';
import { z } from 'zod';
import { importHtml, type FontLookup, type HtmlReport, type ImportedNode, type PendingAsset } from './html.js';
import { SNAPSHOT_DEPTH_MAX, SNAPSHOT_ELEMENTS_MAX, SPEC_PROPS, STYLE_PROPS, type HtmlSnapshot, type SnapBox, type SnapElement, type SnapNode, type SnapRun, type SnapStyle } from './html-page.js';
import { settleCapture } from './settle.js';
import { PASTE_NAME_MAX } from './svg.js';

/** Capture rusak, versi tidak dikenal, atau kosong. */
export class CaptureImportError extends Error {}

/** Node teks + elemen maksimum (elemen sudah dibatasi skrip snapshot). */
const NODES_MAX = SNAPSHOT_ELEMENTS_MAX * 3;
const TEXT_MAX = 20_000;
const VALUE_MAX = 4_000;
const SVG_MAX = 2_000_000;
const PAGE_HEIGHT_MAX = 100_000;

const Envelope = z.object({
  v: z.number(),
  mode: z.enum(['page', 'element']),
  url: z.string().max(4096),
  title: z.string().max(1000),
  width: z.number().finite().min(1).max(20_000),
  height: z.number().finite().min(0),
  background: z.string().max(200).optional(),
  base: z.record(z.string(), z.string().max(VALUE_MAX)),
  body: z.unknown(),
  scripts: z.number().int().min(0).catch(0),
  truncated: z.boolean().catch(false),
  images: z.array(z.object({ src: z.string(), raster: z.string().optional() })).max(SNAPSHOT_ELEMENTS_MAX),
  missing: z.number().int().min(0).catch(0),
});
type Images = z.infer<typeof Envelope>['images'];

const text = (v: unknown, max: number): string | undefined => (typeof v === 'string' && v ? v.slice(0, max) : undefined);
const count = (v: unknown): number => (typeof v === 'number' && Number.isInteger(v) && v > 0 ? Math.min(v, 10_000) : 1);

function boxOf(v: unknown): SnapBox {
  if (!Array.isArray(v) || v.length !== 4 || !v.every((n) => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) < 1e7)) throw new CaptureImportError('kotak elemen capture tidak sah');
  return [v[0], v[1], Math.max(0, v[2]), Math.max(0, v[3])];
}

type Glyphs = { symbols: number; letters: number; /** Code point yang dipertahankan walau tidak ada di font Lakar. */ kept: Set<number>; clean(content: string, runs?: readonly SnapRun[]): { content: string; runs: SnapRun[] } };

/**
 * Karakter di luar font Lakar menggagalkan ekspor seluruh board (FONT_MISSING). Simbol dan emoji dibuang; huruf aksara
 * lain dipertahankan karena isinya penting. Keduanya dilaporkan.
 */
function glyphsOf(fonts: FontLookup): Glyphs {
  const ranges = Object.values(fonts('Inter')?.unicodeRange ?? {}).flatMap((r) =>
    [...r.matchAll(/U\+([0-9a-f]+)(?:-([0-9a-f]+))?/gi)].map((m) => [Number.parseInt(m[1]!, 16), Number.parseInt(m[2] ?? m[1]!, 16)] as const),
  );
  const drawn = (ch: string) => !ranges.length || /\s/.test(ch) || ranges.some(([a, b]) => ch.codePointAt(0)! >= a && ch.codePointAt(0)! <= b);
  const self: Glyphs = {
    symbols: 0,
    letters: 0,
    kept: new Set(),
    clean(content, runs = []) {
      let out = '';
      let changed = false;
      /** Posisi lama → posisi baru, untuk menggeser rentang gaya. */
      const shift: number[] = [];
      for (const ch of content) {
        for (let i = 0; i < ch.length; i++) shift.push(out.length);
        if (drawn(ch)) out += ch;
        else if (/[\p{L}\p{M}\p{N}]/u.test(ch) && !/[\ufe00-\ufe0f]/.test(ch)) {
          self.letters++;
          self.kept.add(ch.codePointAt(0)!);
          out += ch;
        } else {
          // Penyambung emoji tak terlihat tidak dihitung.
          if (!/[\u200b-\u200f\u2060\ufe00-\ufe0f\ufeff]/.test(ch)) self.symbols++;
          changed = true;
        }
      }
      if (!changed) return { content, runs: [...runs] };
      shift.push(out.length);
      return { content: out, runs: runs.map((r) => ({ ...r, start: shift[r.start]!, length: shift[r.start + r.length]! - shift[r.start]! })).filter((r) => r.length > 0) };
    },
  };
  return self;
}

/** Snapshot dari JSON capture: hanya field yang dikenal, gaya dilengkapi dari `base`, rujukan gambar dibuka. */
function rebuild(raw: unknown, base: SnapStyle, images: Images, glyphs: Glyphs): SnapElement {
  let nodes = 0;
  const image = (ref: string) => (ref.startsWith(CAPTURE_IMAGE) ? images[Number(ref.slice(CAPTURE_IMAGE.length))] : undefined);
  const style = (own: unknown): SnapStyle => {
    const o = (own && typeof own === 'object' ? own : {}) as Record<string, unknown>;
    const out: SnapStyle = {};
    for (const k of STYLE_PROPS) {
      const v = typeof o[k] === 'string' ? o[k].slice(0, VALUE_MAX) : base[k];
      if (v !== undefined) out[k] = v;
    }
    // Gambar latar tersimpan sebagai rujukan; alamat asli di web tidak pernah diteruskan.
    if (out['background-image']?.includes('url(')) {
      out['background-image'] = out['background-image'].replace(/url\((["']?)([^"')]*)\1\)/g, (_m, _q, ref: string) => {
        const hit = image(ref);
        return `url("${hit?.raster ?? hit?.src ?? 'about:blank'}")`;
      });
    }
    return out;
  };
  const visit = (v: unknown, depth: number): SnapNode => {
    if (!v || typeof v !== 'object' || ++nodes > NODES_MAX || depth > SNAPSHOT_DEPTH_MAX + 2) throw new CaptureImportError('isi capture tidak sah atau terlalu besar');
    const o = v as Record<string, unknown>;
    if (o.k === 'text') return { k: 'text', content: glyphs.clean(text(o.content, TEXT_MAX) ?? '').content, box: boxOf(o.box), lines: count(o.lines) };
    if (o.k !== 'el' || typeof o.tag !== 'string' || !/^[a-z][a-z0-9-]{0,60}$/i.test(o.tag) || !Array.isArray(o.children)) throw new CaptureImportError('elemen capture tidak sah');
    const spec: SnapStyle = {};
    for (const k of SPEC_PROPS) {
      const s = text((o.spec as Record<string, unknown> | undefined)?.[k], VALUE_MAX);
      if (s) spec[k] = s;
    }
    const el: SnapElement = { k: 'el', tag: o.tag.toLowerCase(), box: boxOf(o.box), style: style(o.style), spec, children: [] };
    for (const k of ['id', 'cls', 'label'] as const) {
      const s = text(o[k], 200);
      if (s) el[k] = s;
    }
    const t = o.text as Record<string, unknown> | undefined;
    if (t && typeof t.content === 'string') {
      const raw = t.content.slice(0, TEXT_MAX);
      const runs: SnapRun[] = [];
      for (const r of Array.isArray(t.runs) ? (t.runs as Record<string, unknown>[]).slice(0, 500) : []) {
        const from = runs.length ? runs[runs.length - 1]!.start + runs[runs.length - 1]!.length : 0;
        if (!r || !Number.isInteger(r.start) || !Number.isInteger(r.length) || (r.start as number) < from || (r.length as number) < 1 || (r.start as number) + (r.length as number) > raw.length) continue;
        const own: SnapStyle = {};
        for (const k of STYLE_PROPS) if (typeof (r.style as SnapStyle | undefined)?.[k] === 'string') own[k] = (r.style as SnapStyle)[k]!.slice(0, VALUE_MAX);
        runs.push({ start: r.start as number, length: r.length as number, style: own });
      }
      const done = glyphs.clean(raw, runs);
      el.text = { content: done.content, lines: count(t.lines), ...(typeof t.w === 'number' && t.w > 0 && t.w < 1e6 ? { w: t.w } : {}), ...(done.runs.length ? { runs: done.runs } : {}), mixed: Array.isArray(t.mixed) ? t.mixed.filter((m): m is string => typeof m === 'string').slice(0, 50) : [] };
    }
    const img = o.img as Record<string, unknown> | undefined;
    if (img && typeof img === 'object') {
      const hit = typeof img.src === 'string' ? (image(img.src) ?? (img.src.startsWith('data:') ? { src: img.src } : undefined)) : undefined;
      const raster = typeof img.raster === 'string' ? image(img.raster)?.src : hit && 'raster' in hit ? hit.raster : undefined;
      el.img = { ...(hit ? { src: hit.src } : {}), ...(raster ? { raster } : {}) };
    }
    const svg = text(o.svg, SVG_MAX);
    if (svg) el.svg = svg;
    if (o.svgComplex === true) el.svgComplex = true;
    const field = o.field as Record<string, unknown> | undefined;
    if (field && typeof field.content === 'string' && field.content) el.field = { content: glyphs.clean(field.content.slice(0, TEXT_MAX)).content || ' ', color: text(field.color, 200) ?? 'rgb(0, 0, 0)' };
    if (Array.isArray(o.pseudo)) el.pseudo = o.pseudo.filter((p): p is string => p === '::before' || p === '::after');
    el.children = o.children.map((c) => visit(c, depth + 1));
    return el;
  };
  const root = visit(raw, 0);
  if (root.k !== 'el') throw new CaptureImportError('capture tidak berisi elemen');
  return root;
}

/** `RenderPort.measure` untuk board sementara; `allowGlyphs` = huruf di luar font Lakar yang dipertahankan. */
export type CaptureRender = (doc: ResolvedDocument, boardId: string, allowGlyphs: readonly number[]) => Promise<BoardMeasure>;
export type CaptureImport = { node: ImportedNode; report: HtmlReport; assets: PendingAsset[]; width: number; height: number; page: { url: string; title?: string } };

/** ID sementara unik supaya `remapIdsDeep` bisa memetakan pohon (impor memakai satu op `insert`, tanpa batas 1000 op). */
function label(node: ImportedNode): void {
  let n = 0;
  const walk = (x: ImportedNode) => {
    x.id = `c${(n++).toString(36).padStart(7, '0')}`;
    for (const c of x.children ?? []) walk(c);
  };
  walk(node);
}

const autoLayouts = (n: ImportedNode): number => (n.type === 'frame' && typeof n.layout === 'string' && n.layout !== 'none' ? 1 : 0) + (n.children ?? []).reduce((a, c) => a + autoLayouts(c), 0);
const screenOf = (width: number) => (width >= 1024 ? 'landing' : width >= 600 ? 'app' : 'mobile');
/** Warna latar padat; transparan atau tidak dikenal → undefined. */
const solid = (css: string | undefined) => {
  const hex = css ? cssColorHex(css) : undefined;
  return hex && !isClearHex(hex) ? hex : undefined;
};

/**
 * Isi clipboard capture → node akar. Halaman penuh menjadi board seukuran halaman; elemen menjadi layer biasa, dengan
 * latar yang tadinya ada di belakangnya bila elemen itu sendiri transparan.
 */
export async function importCapture(content: string, opts: { name?: string; fonts: FontLookup; measure?: CaptureRender }): Promise<CaptureImport> {
  let json: unknown;
  try {
    json = JSON.parse(gunzipSync(Buffer.from(content, 'base64'), { maxOutputLength: CAPTURE_JSON_MAX }).toString('utf8'));
  } catch {
    throw new CaptureImportError('isi capture rusak atau terlalu besar');
  }
  const version = (json as { v?: unknown } | null)?.v;
  if (typeof version === 'number' && version > CAPTURE_VERSION) throw new CaptureImportError('capture ini dibuat ekstensi yang lebih baru; perbarui Lakar lalu tempel lagi');
  const parsed = Envelope.safeParse(json);
  if (!parsed.success || parsed.data.v !== CAPTURE_VERSION) throw new CaptureImportError('bentuk capture tidak dikenal');
  const c = parsed.data;
  const glyphs = glyphsOf(opts.fonts);
  const body = rebuild(c.body, c.base, c.images, glyphs);
  const title = (opts.name ?? c.title.replace(/\s+/g, ' ').trim()).slice(0, PASTE_NAME_MAX).trim();
  const snap: HtmlSnapshot = { width: c.width, body, scripts: 0, truncated: c.truncated, requests: Array.from({ length: Math.min(c.missing, SNAPSHOT_ELEMENTS_MAX) }, (_x, i) => ({ type: 'image', url: String(i) })) };
  const imported = importHtml(snap, { ...(opts.name !== undefined && c.mode === 'element' ? { name: opts.name } : {}), fonts: opts.fonts, capture: true });
  label(imported.node);
  // Gagal ukur (browser mati, batas waktu) tidak menggagalkan paste: hasil tanpa pencocokan tetap berguna.
  const measure = opts.measure;
  if (measure && imported.origins) {
    const size = { width: imported.width, height: imported.height };
    await settleCapture(imported.node, imported.origins, size, (doc, boardId) => measure(doc, boardId, [...glyphs.kept])).catch(() => 0);
  }
  const dropped = [...imported.report.dropped];
  if (glyphs.symbols) dropped.push({ kind: 'font', name: 'symbols and emoji', count: glyphs.symbols });
  if (glyphs.letters) dropped.push({ kind: 'font', name: 'letters outside Latin', count: glyphs.letters });
  const report: HtmlReport = { ...imported.report, autoLayout: autoLayouts(imported.node), dropped, source: 'capture' };
  const page = { url: c.url, ...(title ? { title } : {}) };
  const background = solid(c.background);
  let node = imported.node;
  let { width, height } = imported;
  if (c.mode === 'page') {
    width = Math.round(c.width);
    height = Math.min(PAGE_HEIGHT_MAX, Math.max(1, Math.round(Math.max(c.height, imported.y + imported.height))));
    const root: ImportedNode = { ...imported.node, name: 'Page', position: 'absolute', x: imported.x, y: imported.y };
    node = { type: 'board', name: title || 'Captured page', x: 0, y: 0, width, height, screen: screenOf(width), fills: [{ type: 'solid', color: background ?? '#FFFFFF' }], children: [root] };
  } else if (background && node.type === 'frame' && !node.fills) node.fills = [{ type: 'solid', color: background }];
  label(node);
  return { node, report, assets: imported.assets, width, height, page };
}
