// Lakar Capture importer (spec-browser-capture): the browser extension's clipboard content → a NodeInput tree. The
// snapshot is already read in the user's browser, so the daemon renders nothing; the mapping is the same as HTML paste
// (`html.ts`). The content is untrusted: opened with size limits, then rebuilt field by field. Unknown parts are dropped.
import { gunzipSync } from 'node:zlib';
import { CAPTURE_IMAGE, CAPTURE_JSON_MAX, CAPTURE_VERSION } from '@lakar/codegen/capture';
import { cssColorHex, isClearHex } from '@lakar/render';
import type { BoardMeasure } from '@lakar/ports';
import type { DocumentFont, KeyframesDef, ResolvedDocument } from '@lakar/schema';
import { z } from 'zod';
import { DEFAULT_FAMILY, MONO_FAMILY, importHtml, type FontLookup, type HtmlReport, type ImportedNode, type PendingAsset } from './html.js';
import { CAPTURE_STYLE_PROPS, RUN_SHIFT, SNAPSHOT_DEPTH_MAX, SNAPSHOT_ELEMENTS_MAX, SPEC_PROPS, type HtmlSnapshot, type SnapBox, type SnapElement, type SnapNode, type SnapRun, type SnapStyle } from './html-page.js';
import { MOTION_MODES, PLAYABLE_SUFFIX, applyMotion, liveOf, parseRecording, withoutMotion, type Layers, type LiveReport, type MotionMode } from './motion.js';
import { pageFonts, type FontAsset, type PageFonts } from './page-fonts.js';
import { settleCapture } from './settle.js';
import { PASTE_NAME_MAX } from './svg.js';
import { systemFonts, type SystemFontLookup } from '../system-fonts.js';

/** A capture that is broken, of an unknown version, or empty. */
export class CaptureImportError extends Error {}

/** Maximum text + element nodes (elements are already limited by the snapshot script). */
const NODES_MAX = SNAPSHOT_ELEMENTS_MAX * 3;
const TEXT_MAX = 20_000;
const VALUE_MAX = 4_000;
const SVG_MAX = 2_000_000;
const PAGE_HEIGHT_MAX = 100_000;

const Fraction = z.number().finite().min(0).max(10).optional();
const Fonts = z.object({
  faces: z
    .array(
      z.object({
        family: z.string().min(1).max(200),
        weight: z.string().max(40),
        style: z.string().max(60),
        range: z.string().max(20_000).optional(),
        ascent: Fraction,
        descent: Fraction,
        gap: Fraction,
        size: Fraction,
        file: z.number().int().min(0).optional(),
        local: z.array(z.string().max(200)).max(20).optional(),
      }),
    )
    .max(400),
  files: z.array(z.string().regex(/^[A-Za-z0-9+/]*={0,2}$/)).max(400),
  system: z.record(z.string().max(200), z.boolean()),
  failed: z.array(z.string().max(200)).max(400),
});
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
  images: z.array(z.object({ src: z.string(), raster: z.string().optional(), size: z.tuple([z.number().finite().positive().max(1e6), z.number().finite().positive().max(1e6)]).optional().catch(undefined) })).max(SNAPSHOT_ELEMENTS_MAX),
  missing: z.number().int().min(0).catch(0),
  // Bad font data costs the fonts, not the page.
  fonts: Fonts.optional().catch(undefined),
  // The user's choice in the extension and what it recorded; anything unknown gives the still page.
  motion: z.enum(MOTION_MODES).optional().catch(undefined),
  recording: z.unknown().optional(),
});
type Images = z.infer<typeof Envelope>['images'];

const text = (v: unknown, max: number): string | undefined => (typeof v === 'string' && v ? v.slice(0, max) : undefined);
const count = (v: unknown): number => (typeof v === 'number' && Number.isInteger(v) && v > 0 ? Math.min(v, 10_000) : 1);

function boxOf(v: unknown): SnapBox {
  if (!Array.isArray(v) || v.length !== 4 || !v.every((n) => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) < 1e7)) throw new CaptureImportError('invalid element box in the capture');
  return [v[0], v[1], Math.max(0, v[2]), Math.max(0, v[3])];
}

type Glyphs = { count: number; /** Code points no font of the page or of Lakar can draw. */ kept: Set<number>; note(content: string, style: SnapStyle, runs?: readonly SnapRun[]): void };
/** CSS family list → names. */
const familyNames = (v: string | undefined) => (v ?? '').split(',').map((f) => f.trim().replace(/^(["'])(.*)\1$/, '$2')).filter(Boolean);

/** Finds letters, symbols and emoji that only a font of the viewing computer can draw. They stay as they are. */
function glyphsOf(fonts: FontLookup, page: PageFonts | undefined): Glyphs {
  const ranges = Object.values(fonts('Inter')?.unicodeRange ?? {}).flatMap((r) =>
    [...r.matchAll(/U\+([0-9a-f]+)(?:-([0-9a-f]+))?/gi)].map((m) => [Number.parseInt(m[1]!, 16), Number.parseInt(m[2] ?? m[1]!, 16)] as const),
  );
  const drawn = (code: number) => !ranges.length || ranges.some(([a, b]) => code >= a && code <= b);
  const self: Glyphs = {
    count: 0,
    kept: new Set(),
    note(content, style, runs = []) {
      const base = familyNames(style['font-family']);
      let at = 0;
      for (const ch of content) {
        const here = at;
        at += ch.length;
        const code = ch.codePointAt(0)!;
        if (/[\s\p{Cc}\p{Cf}\ufe00-\ufe0f]/u.test(ch)) continue;
        const run = page && runs.find((r) => here >= r.start && here < r.start + r.length)?.style['font-family'];
        if (page ? page.draws(run ? familyNames(run) : base, code) : drawn(code)) continue;
        self.count++;
        self.kept.add(code);
      }
    },
  };
  return self;
}

/** Text with such characters says so, which lets the board still be rendered and exported. */
function markFallback(node: ImportedNode, kept: ReadonlySet<number>): void {
  if (node.type === 'text' && [...String(node.content ?? '')].some((ch) => kept.has(ch.codePointAt(0)!))) node.fallback = 'system';
  for (const c of node.children ?? []) markFallback(c, kept);
}

/** Snapshot from capture JSON: only known fields, styles completed from `base`, image references resolved. */
function rebuild(raw: unknown, base: SnapStyle, images: Images, glyphs: Glyphs): SnapElement {
  let nodes = 0;
  const image = (ref: string) => (ref.startsWith(CAPTURE_IMAGE) ? images[Number(ref.slice(CAPTURE_IMAGE.length))] : undefined);
  const style = (own: unknown): SnapStyle => {
    const o = (own && typeof own === 'object' ? own : {}) as Record<string, unknown>;
    const out: SnapStyle = {};
    for (const k of CAPTURE_STYLE_PROPS) {
      const v = typeof o[k] === 'string' ? o[k].slice(0, VALUE_MAX) : base[k];
      if (v !== undefined) out[k] = v;
    }
    // Background images are stored as references; the original web address is never passed on.
    for (const key of ['background-image', 'mask-image'] as const) {
      if (!out[key]?.includes('url(')) continue;
      out[key] = out[key].replace(/url\((["']?)([^"')]*)\1\)/g, (_m, _q, ref: string) => {
        const hit = image(ref);
        return `url("${hit?.raster ?? hit?.src ?? 'about:blank'}")`;
      });
    }
    return out;
  };
  const visit = (v: unknown, depth: number, parent: SnapStyle): SnapNode => {
    if (!v || typeof v !== 'object' || ++nodes > NODES_MAX || depth > SNAPSHOT_DEPTH_MAX + 2) throw new CaptureImportError('the capture content is invalid or too large');
    const o = v as Record<string, unknown>;
    if (o.k === 'text') {
      const content = text(o.content, TEXT_MAX) ?? '';
      glyphs.note(content, parent);
      return { k: 'text', content, box: boxOf(o.box), lines: count(o.lines) };
    }
    if (o.k !== 'el' || typeof o.tag !== 'string' || !/^[a-z][a-z0-9-]{0,60}$/i.test(o.tag) || !Array.isArray(o.children)) throw new CaptureImportError('invalid element in the capture');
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
    if (typeof o.ref === 'string' && /^m\d{1,7}[ab]?$/.test(o.ref)) el.ref = o.ref;
    const t = o.text as Record<string, unknown> | undefined;
    if (t && typeof t.content === 'string') {
      const raw = t.content.slice(0, TEXT_MAX);
      const runs: SnapRun[] = [];
      for (const r of Array.isArray(t.runs) ? (t.runs as Record<string, unknown>[]).slice(0, 500) : []) {
        const from = runs.length ? runs[runs.length - 1]!.start + runs[runs.length - 1]!.length : 0;
        if (!r || !Number.isInteger(r.start) || !Number.isInteger(r.length) || (r.start as number) < from || (r.length as number) < 1 || (r.start as number) + (r.length as number) > raw.length) continue;
        const own: SnapStyle = {};
        for (const k of [...CAPTURE_STYLE_PROPS, RUN_SHIFT]) if (typeof (r.style as SnapStyle | undefined)?.[k] === 'string') own[k] = (r.style as SnapStyle)[k]!.slice(0, VALUE_MAX);
        runs.push({ start: r.start as number, length: r.length as number, style: own });
      }
      glyphs.note(raw, el.style, runs);
      const line = Array.isArray(t.line) && t.line.length === 2 && t.line.every((n) => typeof n === 'number' && n >= 0 && n < 1000) ? (t.line as [number, number]) : undefined;
      const at = Array.isArray(t.at) ? boxOf(t.at) : undefined;
      el.text = { content: raw, ...(at ? { at } : {}), ...(line ? { line } : {}), lines: count(t.lines), ...(typeof t.w === 'number' && t.w > 0 && t.w < 1e6 ? { w: t.w } : {}), ...(t.cut === true ? { cut: true as const } : {}), ...(runs.length ? { runs } : {}), mixed: Array.isArray(t.mixed) ? t.mixed.filter((m): m is string => typeof m === 'string').slice(0, 50) : [] };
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
    if (field && typeof field.content === 'string' && field.content) {
      const content = field.content.slice(0, TEXT_MAX);
      glyphs.note(content, el.style);
      el.field = { content, color: text(field.color, 200) ?? 'rgb(0, 0, 0)' };
    }
    if (Array.isArray(o.pseudo)) el.pseudo = o.pseudo.filter((p): p is string => p === '::before' || p === '::after');
    el.children = o.children.map((c) => visit(c, depth + 1, el.style));
    return el;
  };
  const root = visit(raw, 0, base);
  if (root.k !== 'el') throw new CaptureImportError('the capture has no elements');
  return root;
}

/** `RenderPort.measure` for a temporary board; `allowGlyphs` = characters outside the Lakar fonts that are kept. */
export type CaptureRender = (doc: ResolvedDocument, boardId: string, allowGlyphs: readonly number[]) => Promise<BoardMeasure>;
export type CaptureImport = { node: ImportedNode; report: HtmlReport; assets: PendingAsset[]; width: number; height: number; page: { url: string; title?: string }; /** Document fonts the layers use, with their files. */ fonts?: Record<string, DocumentFont>; fontFiles?: FontAsset[]; /** Keyframes the animations use. */ keyframes?: Record<string, KeyframesDef>; /** `both`: the same page standing still; `node` is the playable one. */ still?: ImportedNode; /** With motion: layer ids by recorded element, for checks. */ elements?: ReadonlyMap<string, string[]> };

/** Unique temporary IDs so `remapIdsDeep` can map the tree (the import uses one `insert` op, so no 1000 op limit). */
function label(node: ImportedNode): void {
  let n = 0;
  const walk = (x: ImportedNode) => {
    x.id = `c${(n++).toString(36).padStart(7, '0')}`;
    for (const c of x.children ?? []) walk(c);
  };
  walk(node);
}

const autoLayouts = (n: ImportedNode): number => (n.type === 'frame' && typeof n.layout === 'string' && n.layout !== 'none' ? 1 : 0) + (n.children ?? []).reduce((a, c) => a + autoLayouts(c), 0);
const installed = systemFonts();
const opt = (host: string | undefined) => (host ? { host } : {});
const hostOf = (url: string): string | undefined => {
  try {
    return new URL(url).hostname.slice(0, 253) || undefined;
  } catch {
    return undefined;
  }
};
const screenOf = (width: number) => (width >= 1024 ? 'landing' : width >= 600 ? 'app' : 'mobile');
/** Solid background color; transparent or unknown → undefined. */
const solid = (css: string | undefined) => {
  const hex = css ? cssColorHex(css) : undefined;
  return hex && !isClearHex(hex) ? hex : undefined;
};

/**
 * Capture clipboard content → root node. A full page becomes a board of the page's size; an element becomes a regular
 * layer, with the background that was behind it when the element itself is transparent.
 */
export async function importCapture(content: string, opts: { name?: string; fonts: FontLookup; measure?: CaptureRender; /** Installed replacements for common system fonts. */ systemFonts?: SystemFontLookup; /** Overrides the choice in the capture. */ motion?: MotionMode }): Promise<CaptureImport> {
  let json: unknown;
  try {
    json = JSON.parse(gunzipSync(Buffer.from(content, 'base64'), { maxOutputLength: CAPTURE_JSON_MAX }).toString('utf8'));
  } catch {
    throw new CaptureImportError('the capture content is broken or too large');
  }
  const version = (json as { v?: unknown } | null)?.v;
  if (typeof version === 'number' && version > CAPTURE_VERSION) throw new CaptureImportError('this capture was made by a newer extension; update Lakar, then paste again');
  const parsed = Envelope.safeParse(json);
  if (!parsed.success || parsed.data.v !== CAPTURE_VERSION) throw new CaptureImportError('unknown capture format');
  const c = parsed.data;
  const page = c.fonts && pageFonts(c.fonts, { ...opt(hostOf(c.url)), system: opts.systemFonts ?? installed, registered: opts.fonts, fallback: { sans: DEFAULT_FAMILY, mono: MONO_FAMILY } });
  const glyphs = glyphsOf(opts.fonts, page);
  const body = rebuild(c.body, c.base, c.images, glyphs);
  const sizes = new Map(c.images.flatMap((i) => (i.size ? [i.src, ...(i.raster ? [i.raster] : [])].map((src) => [src, i.size!] as const) : [])));
  const title = (opts.name ?? c.title.replace(/\s+/g, ' ').trim()).slice(0, PASTE_NAME_MAX).trim();
  const snap: HtmlSnapshot = { width: c.width, body, scripts: 0, truncated: c.truncated, requests: Array.from({ length: Math.min(c.missing, SNAPSHOT_ELEMENTS_MAX) }, (_x, i) => ({ type: 'image', url: String(i) })) };
  const imported = importHtml(snap, { ...(opts.name !== undefined && c.mode === 'element' ? { name: opts.name } : {}), fonts: opts.fonts, capture: true, ...(page ? { pageFonts: page } : {}), sizes });
  label(imported.node);
  if (glyphs.kept.size) markFallback(imported.node, glyphs.kept);
  // A failed measurement (browser gone, time limit) does not fail the paste: an unmatched result is still useful.
  const measure = opts.measure;
  if (measure && imported.origins) {
    const size = { width: imported.width, height: imported.height };
    await settleCapture(imported.node, imported.origins, size, (doc, boardId) => measure(doc, boardId, [...glyphs.kept]), page !== undefined).catch(() => 0);
  }
  const mode = opts.motion ?? c.motion ?? 'static';
  const recording = mode === 'static' ? undefined : (parseRecording(c.recording) ?? { animations: [], skipped: [{ name: 'motion', reason: 'nothing was recorded', count: 1 }], live: [] });
  const layers: Layers = imported.layers ?? new Map();
  const motion = recording && applyMotion(imported.node, layers, recording);
  const live = recording ? liveOf(recording, layers, (n) => imported.origins?.get(n)?.box, c.mode === 'page' ? { x: 0, y: 0 } : { x: imported.x, y: imported.y }) : [];
  const dropped = [...imported.report.dropped];
  if (glyphs.count) dropped.push({ kind: 'font', name: 'other letters and symbols', count: glyphs.count, with: 'a font of this computer' });
  const report: HtmlReport = { ...imported.report, autoLayout: autoLayouts(imported.node), dropped, source: 'capture' };
  const from = { url: c.url, ...(title ? { title } : {}) };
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
  if (motion) {
    report.motion = motion.report;
    report.live = live.map(({ node: n, live: l }): LiveReport => ({ nodeId: String((n === imported.node && c.mode === 'page' ? node.children![0]! : n).id), ...l }));
  }
  const still = mode === 'both' ? withoutMotion(node) : undefined;
  if (still) node.name = `${String(node.name).slice(0, PASTE_NAME_MAX - PLAYABLE_SUFFIX.length)}${PLAYABLE_SUFFIX}`;
  return { node, ...(motion ? { elements: new Map([...layers].map(([ref, list]) => [ref, list.map((l) => String(l.node.id))])) } : {}), ...(still ? { still } : {}), ...(motion && Object.keys(motion.keyframes).length ? { keyframes: motion.keyframes } : {}), report, assets: imported.assets, width, height, page: from, ...(imported.fonts ? { fonts: imported.fonts, fontFiles: imported.fontFiles ?? [] } : {}) };
}
