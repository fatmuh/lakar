// HTML paste importer (AD-15, AD-5, AD-13, epic paste-vektor story 4): isolated page snapshot (`html-page.ts`)
// → Lakar NodeInput. Pure and deterministic (no IO; data URI image bytes are returned as pending assets).
// - Style: computed style → schema through the reverse tables of `@lakar/render` (`css-reverse.ts`).
// - Structure: flex/grid → typed auto layout; left-aligned stacked blocks → a column; otherwise `layout:'none'` with
//   fixed positions (looks exact, reported as `layout`).
// - Text → `text` node; `<img>` with raster data → rect + image fill; SVG (inline / data URI) → story 3 SVG importer.
// - What cannot be mapped is dropped and reported. Raw HTML/CSS never goes into a node (AD-1).
import { UI_FAMILY, UI_MONO_FAMILY } from './generic-names.js';
import { createHash } from 'node:crypto';
import {
  alignFromCss,
  blendFromCss,
  blurFromFilterCss,
  boxShadowsFromCss,
  clipPathFromCss,
  cssColorHex,
  cssPx,
  filtersFromCss,
  fontSettingsFromCss,
  fontWeightFromCss,
  fullGradientFromCss,
  gradientFromCss,
  gridPlacementFromCss,
  gridTemplateFromCss,
  gridTracksFromPx,
  isClearHex,
  justifyFromCss,
  letterSpacingFromCss,
  lineHeightFromCss,
  maskFromCss,
  parsePath,
  pathBounds,
  placedGradientFromCss,
  placementFromCss,
  radiusFromCss,
  rotationFromTransformCss,
  splitTopLevel,
  textAlignFromCss,
  textShadowsFromCss,
  transformFromCss,
} from '@lakar/render';
import { GRID_TRACKS_MAX, HTML_TAGS, TEXT_DECORATIONS, type DocumentFont } from '@lakar/schema';
import { rasterType } from '../assets.js';
import { RUN_SHIFT, type HtmlSnapshot, type SnapBox, type SnapElement, type SnapNode, type SnapRun, type SnapStyle, type SnapText } from './html-page.js';
import type { ControlsReport } from './clicks.js';
import type { Layers, LiveReport, MotionReport } from './motion.js';
import type { FontAsset, PageFonts } from './page-fonts.js';
import { PASTE_NAME_MAX, SvgImportError, importSvg } from './svg.js';

/** An imported node (NodeInput + `children`), committed as chained `add` ops by `paste.ts`. */
export type ImportedNode = { type: string; name: string; children?: ImportedNode[] } & Record<string, unknown>;

export type HtmlDropKind = 'element' | 'attribute' | 'request' | 'property' | 'value' | 'font' | 'layout';
export type HtmlDropped = { kind: HtmlDropKind; name: string; count: number; /** Font used instead (`kind: 'font'`). */ with?: string };
/** A font the import added to the document. `check` = its license is not known to be open. */
export type ImportedFont = { family: string; license: 'open' | 'check'; source?: string };
/** HTML import report (`report` in the paste route response). */
export type HtmlReport = { kind: 'html'; layers: number; autoLayout: number; texts: number; images: number; vectors: number; dropped: HtmlDropped[]; /** From the browser extension (spec-browser-capture), not pasted HTML. */ source?: 'capture'; /** Fonts added to the document. */ fonts?: ImportedFont[]; /** Repeated parts that became components, and the instances that follow them. */ components?: { masters: number; instances: number }; /** Playable import: how much of the motion came along. */ motion?: MotionReport; /** Playable import: what the controls of the page do here. */ controls?: ControlsReport; /** Playable import: drawings that stand still here but move on the page. */ live?: LiveReport[] };
export type PendingAsset = { sha: string; bytes: Buffer };
/** `x`/`y`/`width`/`height` = the root's box on the page (to center a hug root in its parent). */
/** Layers by `SnapElement.spot`. */
export type Spots = Map<string, ImportedNode>;
export type HtmlImport = { node: ImportedNode; report: HtmlReport; assets: PendingAsset[]; x: number; y: number; width: number; height: number; /** Captures only. */ spots?: Spots; /** Captures only. */ origins?: Map<ImportedNode, Origin>; /** Capture with motion: layers by recorded element. */ layers?: Layers; /** Document fonts the text uses, with their files. */ fonts?: Record<string, DocumentFont>; fontFiles?: FontAsset[] };
/** An imported node's original box on the page (captures), compared with the measured result in `settle.ts`. */
export type Origin = { box: SnapBox; text: boolean; lines: number; absolute: boolean; /** Text: the laid out width and the original font key. */ ink?: number; face?: string; /** The text keeps the page's own font, so its size is exact. */ exact?: boolean };
/** Registered families (daemon font registry). */
export type FontLookup = (family: string) => { family: string; weights: readonly number[]; styles: readonly string[]; unicodeRange?: Readonly<Record<string, string>> } | undefined;

/** HTML that cannot be imported (no visible elements or text). */
export class HtmlImportError extends Error {}

/** Lakar's default family (render `DEFAULT_FONT`): not written to nodes. */
export const DEFAULT_FAMILY = 'Inter';
export const MONO_FAMILY = 'JetBrains Mono';
const SANS_GENERIC = new Set(['sans-serif', 'system-ui', 'ui-sans-serif', '-apple-system', 'blinkmacsystemfont']);
const MONO_GENERIC = new Set(['monospace', 'ui-monospace']);
/** Replaced elements with no Lakar layer: they become a rect with their box paint and are reported. */
const BOX_ONLY = new Set(['iframe', 'video', 'audio', 'canvas', 'object', 'embed', 'input', 'textarea', 'select', 'progress', 'meter']);
const TAGS = new Set<string>(HTML_TAGS);
/** Tags that may only hold text (phrasing content); never put on a frame. */
const TEXT_ONLY_TAGS = /^(p|h[1-6])$/;
const TAG_NAMES: Record<string, string> = {
  nav: 'Nav',
  header: 'Header',
  footer: 'Footer',
  main: 'Main',
  section: 'Section',
  article: 'Article',
  aside: 'Aside',
  figure: 'Figure',
  figcaption: 'Caption',
  blockquote: 'Quote',
  ul: 'List',
  ol: 'List',
  li: 'List item',
  button: 'Button',
  a: 'Link',
  img: 'Image',
  svg: 'SVG',
  form: 'Form',
  p: 'Paragraph',
};
/** Length of a text layer's name taken from its content. */
const TEXT_NAME_MAX = 40;
const EPS = 0.5;

const r2 = (n: number) => {
  const v = Math.round(n * 100) / 100;
  return Object.is(v, -0) ? 0 : v;
};

class Report {
  readonly dropped: HtmlDropped[] = [];
  drop(kind: HtmlDropKind, name: string, count = 1) {
    const hit = this.dropped.find((d) => d.kind === kind && d.name === name);
    if (hit) hit.count += count;
    else this.dropped.push({ kind, name, count });
  }
}

type Ctx = { report: Report; fonts: FontLookup; assets: Map<string, Buffer>; /** Snapshot from the browser extension: text decoration and style ranges come along. */ capture?: boolean; origins?: Map<ImportedNode, Origin>; layers?: Layers; spots?: Spots; /** Fonts of the captured page; absent in older captures. */ pageFonts?: PageFonts; /** Natural image sizes (CSS px) by data URI, before downscaling. */ sizes?: ReadonlyMap<string, readonly [number, number]>; /** Gradient letters inherited from a parent with `background-clip: text`. */ ink?: Ink };
/** Letter paint of an ancestor: its background layers and its box on the page. */
type Ink = { style: SnapStyle; box: SnapBox };
type Layout = 'row' | 'column' | 'grid' | 'none';
/** Parent context for the size of flow children. */
type ParentCtx = { layout: Layout | 'root'; box: SnapBox; contentW: number; contentH: number; align: string; block: boolean; /** A row that broke into lines: what grows in it keeps its width, as `fill` never breaks. */ lines?: boolean; /** The row may break into lines. */ wraps?: boolean; /** The result is measured and corrected afterwards (captures). */ measured?: boolean; /** A column as high as what is in it: nothing is left to fill. */ snug?: boolean };

const px = (s: SnapStyle, k: string) => cssPx(s[k]) ?? 0;
const SIDES = ['top', 'right', 'bottom', 'left'] as const;
const borderW = (s: SnapStyle) => SIDES.map((d) => (/^(none|hidden)$/.test(s[`border-${d}-style`] ?? 'none') ? 0 : px(s, `border-${d}-width`)));
const padW = (s: SnapStyle) => SIDES.map((d) => px(s, `padding-${d}`));
/** Lakar padding = padding + border width (a Lakar stroke takes no layout space). */
const insets = (s: SnapStyle) => {
  const b = borderW(s);
  return padW(s).map((p, i) => r2(p + b[i]!)) as [number, number, number, number];
};
function paddingValue(p: readonly number[]): number | [number, number] | [number, number, number, number] | undefined {
  const [t, r, b, l] = p as [number, number, number, number];
  if (t === 0 && r === 0 && b === 0 && l === 0) return undefined;
  if (t === r && r === b && b === l) return t;
  if (t === b && r === l) return [t, r];
  return [t, r, b, l];
}
/** The declared value is a length (not auto or an intrinsic keyword). */
const isLength = (v: string | undefined) => !!v && !/^(auto|none|initial|inherit|unset|revert|normal|fit-content|max-content|min-content|stretch)$/.test(v.trim());
const isFull = (v: string | undefined) => v?.trim() === '100%';

function humanize(s: string): string | undefined {
  const w = s
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[-_]+/g, ' ')
    .trim()
    .toLowerCase();
  return w ? (w[0]!.toUpperCase() + w.slice(1)).slice(0, PASTE_NAME_MAX) : undefined;
}
function nameOf(el: SnapElement): string {
  const raw = el.label?.trim() || el.id?.trim();
  if (raw) return raw.slice(0, PASTE_NAME_MAX);
  return (el.cls && humanize(el.cls)) || TAG_NAMES[el.tag] || (/^h[1-6]$/.test(el.tag) ? 'Heading' : 'Frame');
}
const textName = (content: string) => content.replace(/\s+/g, ' ').trim().slice(0, TEXT_NAME_MAX) || 'Text';

/** Shared effects (opacity, blend, blur, backdrop, rotation) + reporting of properties with no equivalent. */
function effects(node: ImportedNode, el: SnapElement, ctx: Ctx): void {
  const s = el.style;
  const rep = ctx.report;
  const op = Number(s.opacity ?? '1');
  if (s.visibility === 'hidden' || s.visibility === 'collapse') node.opacity = 0;
  else if (Number.isFinite(op) && op < 1) node.opacity = r2(Math.max(0, op) * 100) / 100;
  const blend = s['mix-blend-mode'] ?? 'normal';
  if (blend !== 'normal') {
    if (blendFromCss(blend)) node.blend = blend;
    else rep.drop('value', 'mix-blend-mode');
  }
  if (ctx.capture) pageEffects(node, el, ctx);
  else plainEffects(node, s, rep);
  // Capture: the stacking order is already applied through the layer order (`paintOrder`).
  if (!ctx.capture && (s.position ?? 'static') !== 'static' && (s['z-index'] ?? 'auto') !== 'auto') rep.drop('property', 'z-index');
  if (!ctx.capture && s.position === 'relative' && ['top', 'left', 'right', 'bottom'].some((k) => (cssPx(s[k]) ?? 0) !== 0)) rep.drop('value', 'position');
  for (const h of el.handlers ?? []) rep.drop('attribute', h);
  for (const p of el.pseudo ?? []) rep.drop('property', p);
}

/** Pasted HTML: one blur and a rotation; the rest is reported. */
function plainEffects(node: ImportedNode, s: SnapStyle, rep: Report): void {
  const blur = blurFromFilterCss(s.filter ?? 'none');
  if (blur === undefined) rep.drop('property', 'filter');
  else if (blur > 0) node.blur = blur;
  const bb = blurFromFilterCss(s['backdrop-filter'] ?? 'none');
  if (bb === undefined) rep.drop('property', 'backdrop-filter');
  else if (bb > 0) node.backdropBlur = bb;
  const rot = rotationFromTransformCss(s.transform ?? 'none');
  if (rot === undefined) rep.drop('property', 'transform');
  else if (rot !== 0) node.rotation = rot;
  if ((s['outline-style'] ?? 'none') !== 'none') rep.drop('property', 'outline');
  if ((s['clip-path'] ?? 'none') !== 'none') rep.drop('property', 'clip-path');
  if ((s['mask-image'] ?? 'none') !== 'none') rep.drop('property', 'mask-image');
}

/** Captured page: filters, clip shape, mask and transform as typed values. */
function pageEffects(node: ImportedNode, el: SnapElement, ctx: Ctx): void {
  const s = el.style;
  const rep = ctx.report;
  const box = { w: el.box[2], h: el.box[3] };
  const filter = filtersFromCss(s.filter ?? 'none');
  if (!filter) rep.drop('property', 'filter');
  else {
    if (filter.blur) node.blur = filter.blur;
    if (filter.filters.length) node.filters = filter.filters;
  }
  const back = filtersFromCss(s['backdrop-filter'] ?? 'none');
  if (!back) rep.drop('property', 'backdrop-filter');
  else {
    if (back.blur) node.backdropBlur = back.blur;
    if (back.filters.length) node.backdropFilters = back.filters;
  }
  if (s['transform-origin'] === undefined) {
    // Older Lakar Capture: the box was measured with its transform applied, so only the rotation is taken from it.
    const rotation = rotationFromTransformCss(s.transform ?? 'none');
    if (rotation === undefined) rep.drop('property', 'transform');
    else if (rotation) node.rotation = rotation;
  }
  const t = s['transform-origin'] === undefined ? {} : transformFromCss(s.transform ?? 'none', s['transform-origin'], box);
  if (!t) rep.drop('property', 'transform');
  else {
    if (t.rotation) node.rotation = t.rotation;
    if (t.transform) node.transform = t.transform;
  }
  if ((s['clip-path'] ?? 'none') !== 'none') {
    const clip = clipPathFromCss(s['clip-path']!, box);
    if (clip) node.clipPath = clip;
    else rep.drop('property', 'clip-path');
  }
  if ((s['mask-image'] ?? 'none') !== 'none') {
    const mask = maskFromCss({ image: s['mask-image']!, ...opt('size', s['mask-size']), ...opt('position', s['mask-position']), ...opt('repeat', s['mask-repeat']), ...opt('composite', s['mask-composite']) }, box, (layer, size, position, repeat) => imageLayer(layer, size, position, repeat, box, ctx));
    if (mask) node.mask = mask;
    else rep.drop('property', 'mask-image');
  }
}
const opt = <K extends string>(k: K, v: string | undefined) => (v === undefined ? {} : { [k]: v }) as { [P in K]?: string };

/** One `url(…)` layer of a captured background or mask → image fill, with its size, position and repeat. */
function imageLayer(layer: string, size: string, position: string, repeat: string, box: { w: number; h: number }, ctx: Ctx): { type: 'image'; assetId: string; fit: 'cover' | 'contain' | 'fill' | 'tile'; placement?: Record<string, unknown> } | undefined {
  const url = urlOf(layer);
  const data = url?.startsWith('data:') ? decodeDataUri(url) : undefined;
  const sha = data && rasterAsset(data.bytes, ctx);
  if (!sha) return undefined;
  const real = ctx.sizes?.get(url!);
  const p = placementFromCss(size, position, repeat, box, real && { w: real[0], h: real[1] });
  const word = size.trim();
  if (word === 'cover' || word === 'contain') {
    const at = p?.position ?? [0, 0];
    const middle = at.every((v) => typeof v === 'object' && v.pct === 0.5);
    const again = word === 'contain' && p && p.repeat !== 'none';
    return { type: 'image', assetId: sha, fit: word, ...(middle && !again ? {} : { placement: { position: at, ...(again ? { repeat: p.repeat } : {}) } }) };
  }
  if (!p) return undefined;
  // The stored picture can be smaller or larger than the original, so its natural size is written out.
  if (!p.size && real) p.size = [r2(real[0]), r2(real[1])];
  const full = (v: unknown, n: number) => (typeof v === 'number' ? Math.abs(v - n) < 0.5 : typeof v === 'object' && v !== null && (v as { pct: number }).pct === 1);
  if (p.size && full(p.size[0], box.w) && full(p.size[1], box.h) && !p.position?.some((v) => typeof v === 'number' && v !== 0)) return { type: 'image', assetId: sha, fit: 'fill' };
  return { type: 'image', assetId: sha, fit: 'tile', placement: p };
}

/** Background layers of a captured element → fills, bottom first. `size`/`offset` move them for inherited letter paint. */
function backgroundFills(s: SnapStyle, box: { w: number; h: number }, ctx: Ctx, keep: (i: number) => boolean): Record<string, unknown>[] {
  const layers = splitTopLevel(s['background-image'] ?? 'none', ',');
  const list = (k: string, initial: string) => splitTopLevel(s[k] || initial, ',');
  const [sizes, positions, repeats] = [list('background-size', 'auto'), list('background-position', '0% 0%'), list('background-repeat', 'repeat')];
  const out: Record<string, unknown>[] = [];
  layers.slice(0, 32).forEach((layer, i) => {
    if (layer === 'none' || !keep(i)) return;
    const [size, position, repeat] = [sizes, positions, repeats].map((l) => l[i % l.length]!) as [string, string, string];
    if (urlOf(layer) === 'about:blank') return; // counted as a missing image
    const fill = urlOf(layer) !== undefined ? imageLayer(layer, size, position, repeat, box, ctx) : placedGradientFromCss(layer, size, position, repeat, box);
    if (fill) out.push(fill);
    else ctx.report.drop('value', 'background-image');
  });
  return out.reverse();
}
const clipsText = (s: SnapStyle, i = 0) => {
  const l = splitTopLevel(s['background-clip'] ?? 'border-box', ',');
  return l[i % l.length] === 'text';
};
const hasInk = (s: SnapStyle) => (s['background-image'] ?? 'none') !== 'none' && clipsText(s);

/** Data URI → bytes + MIME; not a data URI or broken → undefined. */
function decodeDataUri(src: string): { mime: string; bytes: Buffer } | undefined {
  const m = /^data:([^,]*?),(.*)$/s.exec(src.trim());
  if (!m) return undefined;
  const meta = m[1]!.split(';');
  const mime = (meta[0] || 'text/plain').toLowerCase();
  try {
    const bytes = meta.includes('base64') ? Buffer.from(m[2]!, 'base64') : Buffer.from(decodeURIComponent(m[2]!), 'utf8');
    return { mime, bytes };
  } catch {
    return undefined;
  }
}

/** Raster bytes → pending assetId (sha256); not a raster → undefined. */
function rasterAsset(bytes: Buffer, ctx: Ctx): string | undefined {
  if (!rasterType(bytes)) return undefined;
  const sha = createHash('sha256').update(bytes).digest('hex');
  ctx.assets.set(sha, bytes);
  return sha;
}

/** `url("…")` of one background-image layer. */
const urlOf = (layer: string) => /^url\((['"]?)(.*)\1\)$/s.exec(layer.trim())?.[2];

/** Box paint (frame/rect): fills, inside stroke, radius, shadows. */
function paint(node: ImportedNode, el: SnapElement, ctx: Ctx): void {
  const s = el.style;
  const rep = ctx.report;
  const box = { w: el.box[2], h: el.box[3] };
  const fills: Record<string, unknown>[] = [];
  const bg = cssColorHex(s['background-color'] ?? 'transparent');
  if (bg === undefined) rep.drop('value', 'background-color');
  else if (!isClearHex(bg) && !(ctx.capture && colorInText(s))) fills.push(ctx.capture ? pageColor(s, bg, el.box) : { type: 'solid', color: bg });
  const images = s['background-image'] ?? 'none';
  if (ctx.capture) fills.push(...backgroundFills(s, box, ctx, (i) => !clipsText(s, i)));
  else if (images !== 'none') {
    const layers = splitTopLevel(images, ',');
    const sizes = splitTopLevel(s['background-size'] ?? 'auto', ',');
    const repeats = splitTopLevel(s['background-repeat'] ?? 'repeat', ',');
    const own: Record<string, unknown>[] = [];
    layers.forEach((layer, i) => {
      const url = urlOf(layer);
      if (url !== undefined) {
        if (!url.startsWith('data:')) return; // network requests are reported from the log
        const data = decodeDataUri(url);
        const sha = data && rasterAsset(data.bytes, ctx);
        if (!sha) return rep.drop('value', 'background-image');
        const size = (sizes[i] ?? sizes[0] ?? 'auto').trim();
        const repeat = (repeats[i] ?? repeats[0] ?? 'repeat').trim();
        let fit: string | undefined;
        if (size === 'cover' || size === 'contain') fit = size;
        else if (size === '100% 100%') fit = 'fill';
        else if (/^auto( auto)?$/.test(size) && /^repeat( repeat)?$/.test(repeat)) fit = 'tile';
        if (!fit) {
          rep.drop('value', 'background-size');
          fit = 'cover';
        }
        own.push({ type: 'image', assetId: sha, fit });
        return;
      }
      const g = gradientFromCss(layer, box);
      if (g) own.push(g);
      else rep.drop('value', 'background-image');
    });
    // CSS: the first layer is on top; schema: fills[0] is at the bottom (the background color under all images).
    fills.push(...own.reverse());
  }
  if (fills.length) node.fills = fills;

  const bw = borderW(s);
  const active = SIDES.map((d, i) => ({ side: d, w: bw[i]!, color: cssColorHex(s[`border-${d}-color`] ?? '') })).filter((b) => b.w > 0);
  if (!ctx.capture && active.length) {
    const first = active[0]!;
    const same = active.filter((b) => b.w === first.w && b.color === first.color);
    if (same.length !== active.length) rep.drop('value', 'border');
    if (active.some((b) => !/^(solid)$/.test(s[`border-${b.side}-style`] ?? ''))) rep.drop('value', 'border-style');
    if (!first.color) rep.drop('value', 'border-color');
    else if (!isClearHex(first.color)) {
      node.stroke = { color: first.color, width: r2(first.w), align: 'inside', ...(same.length < 4 ? { sides: same.map((b) => b.side) } : {}) };
    }
  }
  const radius = radiusFromCss(
    ['border-top-left-radius', 'border-top-right-radius', 'border-bottom-right-radius', 'border-bottom-left-radius'].map((k) => s[k] ?? '0px'),
    box,
  );
  if (radius.lossy) rep.drop('value', 'border-radius');
  if (radius.radius !== undefined) node.radius = typeof radius.radius === 'number' ? Math.min(9999, radius.radius) : radius.radius;
  if (ctx.capture) pageBorder(node, el, active, ctx); // needs the radius
  const shadows = boxShadowsFromCss(s['box-shadow'] ?? 'none');
  if (shadows === undefined) rep.drop('value', 'box-shadow');
  else if (shadows.length) node.shadows = shadows;
}

type Side = { side: (typeof SIDES)[number]; w: number; color: string | undefined };
const LINE_STYLES: Record<string, 'solid' | 'dashed' | 'dotted'> = { solid: 'solid', dashed: 'dashed', dotted: 'dotted' };

/** Borders of a captured element. Sides that differ become thin layers of their own (`frame` only). */
function pageBorder(node: ImportedNode, el: SnapElement, active: readonly Side[], ctx: Ctx): void {
  const s = el.style;
  const rep = ctx.report;
  const seen = active.filter((b) => {
    if (!b.color) rep.drop('value', 'border-color');
    return b.color && !isClearHex(b.color);
  });
  const image = s['border-image-source'] ?? 'none';
  if (image !== 'none' && active.length) {
    const [, , bw, bh] = el.box;
    const g = fullGradientFromCss(image, { w: bw, h: bh });
    if (!g || node.type !== 'frame') return rep.drop('property', 'border-image');
    // The picture replaces the border color: each side shows its part of it.
    const strips = active.map((b): ImportedNode => {
      const across = b.side === 'top' || b.side === 'bottom';
      const [x, y] = [b.side === 'right' ? r2(bw - b.w) : 0, b.side === 'bottom' ? r2(bh - b.w) : 0];
      return { type: 'rect', name: `${b.side[0]!.toUpperCase()}${b.side.slice(1)} border`, position: 'absolute', x, y, width: across ? r2(bw) : r2(b.w), height: across ? r2(b.w) : r2(bh), fills: [{ ...g, placement: { size: [r2(bw), r2(bh)], position: [-x, -y], repeat: 'none' } }] };
    });
    node.extra = [...((node.extra as ImportedNode[] | undefined) ?? []), ...strips];
    return;
  }
  const lineOf = (b: Side) => s[`border-${b.side}-style`] ?? 'solid';
  const [, , w, h] = el.box;
  const size = (d: Side['side']) => active.find((b) => b.side === d)?.w ?? 0;
  // CSS triangle: an empty box drawn with its borders only.
  if (active.length && Math.abs(w - size('left') - size('right')) < 0.5 && Math.abs(h - size('top') - size('bottom')) < 0.5) {
    const colors = new Set(seen.map((b) => b.color));
    if (colors.size === 1 && seen.length < 4 && active.length > seen.length) {
      const p: [number, number] = [r2(size('left')), r2(size('top'))];
      const corner: Record<Side['side'], [number, number][]> = { top: [[0, 0], [r2(w), 0]], right: [[r2(w), 0], [r2(w), r2(h)]], bottom: [[r2(w), r2(h)], [0, r2(h)]], left: [[0, r2(h)], [0, 0]] };
      const points = SIDES.flatMap((d) => (seen.some((b) => b.side === d) ? corner[d] : [p])).filter((v, i, all) => i === 0 || v.join() !== all[i - 1]!.join());
      node.fills = [{ type: 'solid', color: [...colors][0] }];
      node.clipPath = { type: 'polygon', points };
      return;
    }
  }
  if (!seen.length) return;
  const first = seen[0]!;
  const alike = seen.every((b) => b.w === first.w && b.color === first.color && lineOf(b) === lineOf(first));
  const styled = (line: string) => {
    if (!LINE_STYLES[line]) rep.drop('value', 'border-style');
    const v = LINE_STYLES[line] ?? 'solid';
    return v === 'solid' ? {} : { style: v };
  };
  if (alike || node.type !== 'frame') {
    if (!alike) rep.drop('value', 'border');
    const same = seen.filter((b) => b.w === first.w && b.color === first.color);
    node.stroke = { color: first.color, width: r2(first.w), align: 'inside', ...(same.length < 4 ? { sides: same.map((b) => b.side) } : {}), ...styled(lineOf(first)) };
    return;
  }
  // Rounded corners cut the sides off, when nothing inside reaches past the box.
  const inside = (c: SnapNode) => c.box[0] >= el.box[0] - EPS && c.box[1] >= el.box[1] - EPS && c.box[0] + c.box[2] <= el.box[0] + w + EPS && c.box[1] + c.box[3] <= el.box[1] + h + EPS;
  if (node.radius !== undefined && el.children.every(inside)) node.clip = true;
  const edges: ImportedNode[] = seen.map((b) => {
    const across = b.side === 'top' || b.side === 'bottom';
    const name = `${b.side[0]!.toUpperCase()}${b.side.slice(1)} border`;
    const at = { position: 'absolute', x: b.side === 'right' ? r2(w - b.w) : 0, y: b.side === 'bottom' ? r2(h - b.w) : 0, width: across ? r2(w) : r2(b.w), height: across ? r2(b.w) : r2(h) };
    const line = styled(lineOf(b));
    return 'style' in line ? { type: 'rect', name, ...at, stroke: { color: b.color, width: r2(b.w), align: 'inside', sides: [b.side], ...line } } : { type: 'rect', name, ...at, fills: [{ type: 'solid', color: b.color }] };
  });
  node.extra = [...((node.extra as ImportedNode[] | undefined) ?? []), ...edges];
}

/** `outline` of a captured element → stroke outside the box, or a layer around it when there is a gap or a border. */
function pageOutline(node: ImportedNode, el: SnapElement, ctx: Ctx): void {
  const s = el.style;
  const line = s['outline-style'] ?? 'none';
  const width = px(s, 'outline-width');
  const color = cssColorHex(s['outline-color'] ?? '');
  if (line === 'none' || width <= 0 || (color && isClearHex(color))) return;
  const offset = px(s, 'outline-offset');
  const style = LINE_STYLES[line];
  if (!color || !style) return ctx.report.drop('property', 'outline');
  const stroke = { color, width: r2(width), ...(style === 'solid' ? {} : { style }) };
  if (!node.stroke && Math.abs(offset) < 0.01 && node.type !== 'text') {
    node.stroke = { ...stroke, align: 'outside' };
    return;
  }
  if (node.type !== 'frame' || node.clip) return ctx.report.drop('property', 'outline');
  const out = offset + width;
  const radius = typeof node.radius === 'number' ? Math.max(0, node.radius + out) : 0;
  const ring: ImportedNode = { type: 'rect', name: 'Outline', position: 'absolute', x: r2(-out), y: r2(-out), width: r2(el.box[2] + out * 2), height: r2(el.box[3] + out * 2), stroke: { ...stroke, align: 'inside' }, ...(radius ? { radius: r2(radius) } : {}) };
  node.extra = [...((node.extra as ImportedNode[] | undefined) ?? []), ring];
}

/** The background color takes the clip of the last background layer. */
const colorClip = (s: SnapStyle) => {
  const clips = splitTopLevel(s['background-clip'] ?? 'border-box', ',');
  return clips[(Math.max(1, splitTopLevel(s['background-image'] ?? 'none', ',').length) - 1) % clips.length];
};
const colorInText = (s: SnapStyle) => colorClip(s) === 'text';
const seeThrough = (hex: string | undefined) => hex !== undefined && hex.length === 9 && !isClearHex(hex);

/** A see-through color that stops at the inner edge of a see-through border, which would otherwise look twice as strong. */
function pageColor(s: SnapStyle, color: string, [, , w, h]: SnapBox): Record<string, unknown> {
  const [top, right, bottom, left] = borderW(s) as [number, number, number, number];
  if (colorClip(s) !== 'padding-box' || !seeThrough(color) || !(top + right + bottom + left) || !seeThrough(cssColorHex(s['border-top-color'] ?? ''))) return { type: 'solid', color };
  return { type: 'linear', angle: 180, stops: [{ offset: 0, color }, { offset: 1, color }], placement: { size: [r2(Math.max(1, w - left - right)), r2(Math.max(1, h - top - bottom))], position: [r2(left), r2(top)], repeat: 'none' } };
}

/** A box that shows as a frame (background, border, padding, shadow, clip). */
function hasBox(s: SnapStyle): boolean {
  const bg = cssColorHex(s['background-color'] ?? 'transparent');
  return (
    (bg !== undefined && !isClearHex(bg) && !colorInText(s)) ||
    ((s['background-image'] ?? 'none') !== 'none' && !clipsText(s)) ||
    (s['box-shadow'] ?? 'none') !== 'none' ||
    borderW(s).some((w) => w > 0) ||
    // Only captures carry the outline width.
    (px(s, 'outline-width') > 0 && (s['outline-style'] ?? 'none') !== 'none') ||
    padW(s).some((p) => p > 0)
  );
}

/** Text properties from an element's computed style (anonymous text uses its parent's style). */
function textNode(content: string, s: SnapStyle, ctx: Ctx, mixed: readonly string[] = [], box?: SnapBox): ImportedNode {
  const rep = ctx.report;
  // `font-size:0` (the inline-block spacing trick) is not valid in the schema (Positive): use 16 and report it.
  const fs = cssPx(s['font-size']);
  if (fs !== undefined && fs <= 0) rep.drop('value', 'font-size');
  const size = fs !== undefined && fs > 0 ? fs : 16;
  const node: ImportedNode = { type: 'text', name: textName(content), content, size: r2(size) };
  // Family: the first registered one or a generic sans/mono; a family that is not installed becomes Inter and is reported.
  const list = familiesOf(s);
  const known = (f: string): string | undefined => {
    const low = f.toLowerCase();
    if (SANS_GENERIC.has(low)) return DEFAULT_FAMILY;
    if (MONO_GENERIC.has(low)) return ctx.fonts(MONO_FAMILY) ? MONO_FAMILY : DEFAULT_FAMILY;
    return ctx.fonts(f)?.family;
  };
  let family: string | undefined;
  const picked = ctx.pageFonts?.assign(list, content).main;
  if (picked) family = picked.family;
  else for (const f of list) {
    family = known(f);
    if (family) break;
  }
  // The first family (the author's choice) is not installed: replaced by the next registered one or Inter, and reported.
  if (!picked && list[0] && !known(list[0])) rep.drop('font', list[0]);
  family ??= DEFAULT_FAMILY;
  const entry = ctx.fonts(family);
  if (family !== DEFAULT_FAMILY) node.family = family;
  const variations = ctx.capture ? fontSettingsFromCss(s['font-variation-settings']) : undefined;
  const w = variations?.wght ?? fontWeightFromCss(s['font-weight'] ?? '400') ?? 400;
  const weights = entry?.weights.length ? entry.weights : [400];
  // A page's own font keeps any weight; Lakar fonts have fixed ones.
  const weight = picked?.own ? Math.min(1000, Math.max(1, Math.round(w === variations?.wght ? w : Number(s['font-weight']) || w))) : weights.reduce((a, b) => (Math.abs(b - w) < Math.abs(a - w) ? b : a));
  if (weight !== 400) node.weight = weight;
  if (/^(italic|oblique)/.test(s['font-style'] ?? 'normal')) {
    if (picked?.own || !entry || entry.styles.includes('italic')) node.style = 'italic';
    else rep.drop('font', `${family} italic`);
  }
  const lh = lineHeightFromCss(s['line-height'] ?? 'normal');
  if (lh !== undefined) node.lineHeight = lh;
  const ls = letterSpacingFromCss(s['letter-spacing'] ?? 'normal', size);
  if (ls !== undefined) node.letterSpacing = ls;
  const indent = ctx.capture ? px(s, 'text-indent') : 0;
  if (Math.abs(indent) > 0.01 && Math.abs(indent) < 1000) node.indent = r2(indent);
  const align = textAlignFromCss(s['text-align'] ?? 'start');
  if (align) node.align = align;
  const color = cssColorHex((ctx.capture && s['-webkit-text-fill-color']) || s.color || 'rgb(0, 0, 0)');
  if (color === undefined) rep.drop('value', 'color');
  node.color = color ?? '#000000';
  if (ctx.capture) {
    const fills = color && isClearHex(color) ? inkFills(s, box, ctx) : undefined;
    // The schema takes eight letter fills; the top ones are what shows.
    if (fills && fills.length > 8) rep.drop('value', 'background-image', fills.length - 8);
    if (fills?.length) node.fills = fills.slice(-8);
    const edge = px(s, '-webkit-text-stroke-width');
    const edgeColor = cssColorHex(s['-webkit-text-stroke-color'] ?? '');
    if (edge > 0 && edgeColor && !isClearHex(edgeColor)) node.textStroke = { color: edgeColor, width: r2(edge) };
    const features = fontSettingsFromCss(s['font-feature-settings']);
    if (features) node.features = Object.fromEntries(Object.entries(features).map(([k, v]) => [k, Math.min(99, Math.max(0, Math.round(v)))]));
    const { wght: _weight, ital: _italic, ...axes } = variations ?? {};
    if (picked?.own && Object.keys(axes).length) node.variations = axes;
  }
  const ts = textShadowsFromCss(s['text-shadow'] ?? 'none');
  if (ts === undefined) rep.drop('value', 'text-shadow');
  else if (ts.length) node.shadows = ts;
  if (/tabular-nums/.test(s['font-variant-numeric'] ?? '')) node.numeric = 'tabular';
  const line = s['text-decoration-line'] ?? 'none';
  if (ctx.capture && (TEXT_DECORATIONS as readonly string[]).includes(line)) {
    if (line !== 'none') node.decoration = line;
  } else if (line !== 'none') rep.drop('property', 'text-decoration');
  if (!ctx.capture && (s['text-overflow'] ?? 'clip') !== 'clip') rep.drop('property', 'text-overflow');
  if (mixed.length) rep.drop('value', 'text styles');
  return node;
}

/** Gradient letters: the element's own clipped background, or the one inherited from a parent moved to this text's box. */
function inkFills(s: SnapStyle, box: SnapBox | undefined, ctx: Ctx): Record<string, unknown>[] | undefined {
  if (hasInk(s)) {
    const under = colorInText(s) ? cssColorHex(s['background-color'] ?? 'transparent') : undefined;
    return [...(under && !isClearHex(under) ? [{ type: 'solid', color: under }] : []), ...backgroundFills(s, { w: box?.[2] ?? 100, h: box?.[3] ?? 100 }, ctx, (i) => clipsText(s, i))];
  }
  const ink = ctx.ink;
  if (!ink || !box) return undefined;
  const [, , w, h] = ink.box;
  const size = (v: unknown, n: number) => (typeof v === 'number' ? v : typeof v === 'object' && v !== null ? (v as { pct: number }).pct * n : n);
  return backgroundFills(ink.style, { w, h }, ctx, (i) => clipsText(ink.style, i)).map((f) => {
    const p = (f.placement ?? {}) as { size?: [unknown, unknown]; position?: [unknown, unknown]; repeat?: string };
    const tile = [size(p.size?.[0], w), size(p.size?.[1], h)] as const;
    const at = ([w, h] as const).map((n, i) => {
      const v = p.position?.[i];
      return ink.box[i]! - box[i]! + (typeof v === 'number' ? v : typeof v === 'object' && v !== null ? (v as { pct: number }).pct * (n - tile[i]!) : 0);
    });
    return { ...f, placement: { size: tile.map(r2), position: at.map(r2), repeat: p.repeat ?? 'none' } };
  });
}

/** The background of a wrapped inline box, as a range style over all of its letters. */
function lineMarks(el: SnapElement, [above, beside]: readonly [number, number]): SnapRun[] {
  const s = el.style;
  const mark: SnapStyle = { 'background-color': s['background-color'] ?? 'transparent', 'padding-top': `${above}px`, 'padding-left': `${beside}px`, 'border-top-left-radius': s['border-top-left-radius'] ?? '0px' };
  const out: SnapRun[] = [];
  let at = 0;
  const plain = (to: number) => {
    if (to > at) out.push({ start: at, length: to - at, style: mark });
  };
  for (const r of el.text!.runs ?? []) {
    plain(r.start);
    const own = cssColorHex(r.style['background-color'] ?? 'transparent');
    out.push(own && !isClearHex(own) ? r : { ...r, style: { ...r.style, ...mark } });
    at = r.start + r.length;
  }
  plain(el.text!.content.length);
  return out;
}

/**
 * Text whose letters are all in styled ranges (`<p style="font-size:0"><span>…`): the range with most letters becomes the
 * style of the whole text, so its size and line height count for every line.
 */
function mainStyle(el: SnapElement, ctx: Ctx): void {
  const t = el.text;
  const runs = t?.runs;
  if (!ctx.pageFonts || !t || !runs?.length) return;
  let at = 0;
  for (const r of runs) {
    if (t.content.slice(at, r.start).trim()) return;
    at = r.start + r.length;
  }
  if (t.content.slice(at).trim()) return;
  const main = runs.reduce((a, b) => (b.length > a.length ? b : a)).style;
  const lift: SnapStyle = {};
  for (const k of ['font-family', 'font-size', 'font-weight', 'font-style', 'line-height', 'letter-spacing', 'color', '-webkit-text-fill-color']) if (main[k] !== undefined) lift[k] = main[k];
  if (!Object.keys(lift).length) return;
  const was = Object.fromEntries(Object.keys(lift).map((k) => [k, el.style[k]]).filter(([, v]) => v !== undefined)) as SnapStyle;
  el.style = { ...el.style, ...lift };
  t.runs = runs.map((r) => ({ ...r, style: { ...was, ...r.style } }));
}

/** Captured style ranges → schema `runs`: each range is mapped like a text node, and only its differences are written. */
function textRuns(node: ImportedNode, style: SnapStyle, runs: readonly SnapRun[], ctx: Ctx): void {
  const quiet: Ctx = { ...ctx, report: new Report(), ink: undefined };
  const DEFAULTS: Record<string, unknown> = { family: DEFAULT_FAMILY, weight: 400, style: 'normal', letterSpacing: 0, decoration: 'none' };
  const content = String(node.content);
  const out: { start: number; length: number; style: Record<string, unknown> }[] = [];
  const add = (start: number, length: number, css: SnapStyle, extra: Record<string, unknown>) => {
    const own = textNode(content.slice(start, start + length), css, quiet);
    const set: Record<string, unknown> = {};
    for (const k of ['family', 'weight', 'style', 'size', 'letterSpacing', 'color', 'decoration']) {
      const v = own[k] ?? DEFAULTS[k];
      if (v !== undefined && v !== (node[k] ?? DEFAULTS[k])) set[k] = v;
    }
    // A smaller line height (superscripts often have 0) keeps the line from growing; the schema wants more than 0.
    const line = cssPx(css['line-height'] ?? 'normal');
    if (ctx.pageFonts && line !== undefined && typeof node.lineHeight === 'number' && Math.abs(line - node.lineHeight) > 0.01) set.lineHeight = r2(Math.max(1, line));
    Object.assign(set, extra, own.fills && extra.ink ? { fills: own.fills } : {});
    delete set.ink;
    const last = out[out.length - 1];
    if (!Object.keys(set).length) return;
    if (last && last.start + last.length === start && JSON.stringify(last.style) === JSON.stringify(set)) last.length += length;
    else out.push({ start, length, style: set });
  };
  // Letters the main font lacks come from the next font in the list, so a styled range can hold several fonts.
  const split = (start: number, length: number, own: SnapStyle | undefined) => {
    if (length <= 0) return;
    const css = own ? { ...style, ...own } : style;
    const extra = own ? markStyle(own) : {};
    if (!ctx.pageFonts) return add(start, length, css, extra);
    for (const p of ctx.pageFonts.assign(familiesOf(css), content.slice(start, start + length)).parts) add(start + p.start, p.length, css, extra);
  };
  let at = 0;
  for (const r of runs) {
    if (ctx.pageFonts) split(at, r.start - at, undefined);
    split(r.start, r.length, r.style);
    at = r.start + r.length;
  }
  if (ctx.pageFonts) split(at, content.length - at, undefined);
  if (out.length) node.runs = out;
}
const familiesOf = (s: SnapStyle) => splitTopLevel(s['font-family'] ?? DEFAULT_FAMILY, ',').map((f) => f.replace(/^(["'])(.*)\1$/, '$2').trim()).filter(Boolean);

/** Inline background and baseline shift of a captured range. */
function markStyle(s: SnapStyle): Record<string, unknown> {
  // `ink`: the range has gradient letters of its own.
  const out: Record<string, unknown> = hasInk(s) ? { ink: true } : {};
  const color = cssColorHex(s['background-color'] ?? 'transparent');
  if (color && !isClearHex(color)) {
    out.background = color;
    const pad = [Math.max(0, px(s, 'padding-top')), Math.max(0, px(s, 'padding-left'))].map(r2);
    if (pad.some((v) => v > 0)) out.backgroundPadding = pad;
    const radius = px(s, 'border-top-left-radius');
    if (radius > 0) out.backgroundRadius = r2(radius);
  }
  const shift = Number(s[RUN_SHIFT] ?? 0);
  if (Number.isFinite(shift) && shift) out.baselineShift = r2(Math.max(-1000, Math.min(1000, shift)));
  return out;
}

type Item = { snap: SnapNode; node: ImportedNode; text: boolean; lines: number; absolute: boolean; /** Flex/grid child: `z-index` applies even when not positioned. */ flexItem?: boolean };

/** Size and position of a child in its parent context. */
function place(it: Item, pc: ParentCtx): void {
  const n = it.node;
  const b = it.snap.box;
  const el = it.snap.k === 'el' ? it.snap : undefined;
  const s = el?.style ?? {};
  const spec = el?.spec ?? {};
  // Fixed text width gets 0.02px of slack (snapshot boxes are rounded to 2 decimals) so lines do not break early.
  const fixedText = () => {
    // Where a row is full to the last pixel, more than its own width would send it to the next line.
    n.width = pc.wraps ? Math.floor(b[2] * 100) / 100 : r2(b[2] + 0.02);
    n.wrap = it.lines > 1 ? 'wrap' : 'auto';
  };
  if (it.absolute || pc.layout === 'none') {
    n.position = 'absolute';
    n.x = r2(b[0] - pc.box[0]);
    n.y = r2(b[1] - pc.box[1]);
    if (it.text) fixedText();
    else {
      n.width = r2(b[2]);
      n.height = r2(b[3]);
    }
    return;
  }
  // Images and vectors: fixed display size.
  if (n.type === 'rect' || n.type === 'path' || el?.tag === 'svg' || el?.tag === 'img') {
    n.width = r2(b[2]);
    n.height = r2(b[3]);
    return;
  }
  // `align-self: stretch` fills the line of a parent that does not stretch its children (capture: as it was measured).
  const selfStretch = pc.measured === true && !pc.block && !pc.lines && pc.align !== 'stretch' && s['align-self'] === 'stretch' && Math.abs(pc.layout === 'row' ? b[3] - pc.contentH : b[2] - pc.contentW) < EPS;
  const stretchedW = Math.abs(b[2] - pc.contentW) < EPS && (pc.align === 'stretch' || (pc.layout === 'column' && selfStretch));
  const grow = !pc.block && Number(s['flex-grow'] ?? '0') > 0;
  const selfStart = (pc.layout === 'row' || pc.layout === 'column') && !pc.block && pc.align === 'stretch' && alignFromCss(s['align-self'] ?? 'auto') === 'start';
  if (it.text) {
    if (isLength(spec.width) && !isFull(spec.width)) return fixedText();
    // Text has no maximum width of its own: one that stopped the text from filling its place becomes the width.
    const most = cssPx(s['max-width']);
    if (it.lines > 1 && most !== undefined && Math.abs(b[2] - most) < 1 && pc.contentW > most + EPS) return fixedText();
    if (selfStart && pc.layout === 'column') {
      if (it.lines > 1) fixedText();
      else n.width = 'hug';
      return;
    }
    if (pc.layout === 'grid') n.width = 'fill';
    else if (pc.layout === 'row') {
      if (grow) n.width = 'fill';
      else if (it.lines > 1) fixedText();
    } else if (pc.layout === 'column') {
      if (stretchedW) n.width = 'fill';
      else if (it.lines > 1) fixedText();
    } else if (it.lines > 1) fixedText();
    if (/^(nowrap|pre)$/.test(s['white-space'] ?? '') && n.width === 'fill') n.wrap = 'auto';
    return;
  }
  // Frames (and other box elements).
  const lenOrFill = (v: string | undefined, used: number, fullIsFill: boolean): number | 'fill' | undefined => {
    if (!isLength(v)) return undefined;
    return fullIsFill && isFull(v) ? 'fill' : r2(used);
  };
  if (pc.layout === 'row' || pc.layout === 'column') {
    const mainKey = pc.layout === 'row' ? 'width' : 'height';
    const crossKey = pc.layout === 'row' ? 'height' : 'width';
    const used = (k: string) => (k === 'width' ? b[2] : b[3]);
    const basis = s['flex-basis'] ?? 'auto';
    if (grow && pc.lines && pc.measured) n[mainKey] = Math.floor(used(mainKey) * 100) / 100;
    else if (grow) n[mainKey] = 'fill';
    else {
      const m = lenOrFill(spec[mainKey], used(mainKey), false) ?? (isLength(basis) && basis !== '0%' && basis !== '0px' ? r2(used(mainKey)) : undefined);
      if (m !== undefined) n[mainKey] = m;
    }
    // Derived block: width 100% is the same as auto (stretches).
    const c = lenOrFill(spec[crossKey], used(crossKey), true);
    // Held back by its maximum it is centred on the page, but one that fills starts at the edge.
    const held = c === 'fill' && /^(center|end)$/.test(pc.align) && used(crossKey) < (crossKey === 'width' ? pc.contentW : pc.contentH) - EPS;
    if (held) n[crossKey] = r2(used(crossKey));
    else if (c !== undefined && !(pc.block && c === 'fill')) n[crossKey] = c;
    else if (selfStart) n[crossKey] = 'hug';
    else if (selfStretch && !isLength(spec[crossKey])) n[crossKey] = 'fill';
    if (pc.layout === 'column' && pc.block && n.width === 'fill') delete n.width;
  } else if (pc.layout === 'grid') {
    for (const [k, used] of [
      ['width', b[2]],
      ['height', b[3]],
    ] as const) {
      const v = lenOrFill(spec[k], used, true);
      if (v !== undefined) n[k] = v;
    }
  }
  // Frame with layout `none`: absolute children give it no size, so its size is fixed (except a stretching `fill`).
  if (n.fixedSize) {
    if (n.width !== 'fill' && !(pc.layout === 'column' && pc.block && n.width === undefined)) n.width = r2(b[2]);
    if (n.height !== 'fill') n.height = r2(b[3]);
  }
  if (n.type === 'frame') {
    for (const [k, prop] of [
      ['minWidth', 'min-width'],
      ['maxWidth', 'max-width'],
      ['minHeight', 'min-height'],
      ['maxHeight', 'max-height'],
    ] as const) {
      const v = cssPx(s[prop]);
      const dim = k.endsWith('Width') ? 'width' : 'height';
      if (v !== undefined && v > 0 && typeof n[dim] !== 'number') n[k] = r2(v);
    }
    // Not measured: a width of its own makes the row break where it did, with room for letters that are a little wider here.
    if (pc.lines && !pc.measured && grow && n.width === 'fill') n.minWidth = Math.max(typeof n.minWidth === 'number' ? n.minWidth : 0, Math.floor(b[2] * 0.9));
    if (pc.snug && grow && n.height === 'fill' && b[3] > 0) n.minHeight = r2(b[3]);
  }
}

type LayoutResult = { props: Record<string, unknown>; ctx: ParentCtx } | { fail: string };

const isElement = (n: SnapNode): n is SnapElement => n.k === 'el';
const hasMargin = (n: SnapNode) => isElement(n) && SIDES.some((d) => (cssPx(n.style[`margin-${d}`]) ?? 0) !== 0);
const isOutOfFlow = (n: SnapNode) => isElement(n) && /^(absolute|fixed)$/.test(n.style.position ?? '');

function contentBox(el: SnapElement): { x: number; y: number; w: number; h: number; pad: [number, number, number, number] } {
  const pad = insets(el.style);
  return { x: el.box[0] + pad[3], y: el.box[1] + pad[0], w: el.box[2] - pad[1] - pad[3], h: el.box[3] - pad[0] - pad[2], pad };
}

function flexLayout(el: SnapElement, flow: readonly SnapNode[]): LayoutResult {
  const s = el.style;
  const dir = s['flex-direction'] ?? 'row';
  if (dir !== 'row' && dir !== 'column') return { fail: 'flex-direction' };
  // `flex-wrap: wrap` → frame `wrap:true` (v9); `wrap-reverse` stays outside the schema.
  const wrap = s['flex-wrap'] ?? 'nowrap';
  if (wrap !== 'nowrap' && wrap !== 'wrap') return { fail: 'flex-wrap' };
  // `align-content` distributes the lines and is outside the schema; it only matters with wrap (nowrap: a CSS no-op).
  if (wrap === 'wrap' && s['align-content'] !== undefined && !/^(normal|stretch)$/.test(s['align-content'])) return { fail: 'align-content' };
  const justify = justifyFromCss(s['justify-content'] ?? 'normal');
  if (!justify) return { fail: 'justify-content' };
  const align = alignFromCss(s['align-items'] ?? 'normal');
  if (!align) return { fail: 'align-items' };
  if (flow.some(hasMargin)) return { fail: 'margins' };
  for (const c of flow) {
    if (!isElement(c)) continue;
    const self = c.style['align-self'] ?? 'auto';
    if (self === 'auto' || self === 'normal') continue;
    const a = alignFromCss(self);
    // `align-self:start` in a stretch parent = hug cross size (fit-content at the start of the axis).
    if (a !== align && a !== 'stretch' && !(a === 'start' && align === 'stretch')) return { fail: 'align-self' };
  }
  const cb = contentBox(el);
  const gap = cssPx(dir === 'row' ? s['column-gap'] : s['row-gap']) ?? 0;
  // Cross-axis gap (gap between lines when wrapping) → rowGap/columnGap by direction.
  const crossGap = cssPx(dir === 'row' ? s['row-gap'] : s['column-gap']) ?? 0;
  const props: Record<string, unknown> = { layout: dir };
  if (wrap === 'wrap') props.wrap = true;
  if (gap > 0) props.gap = r2(gap);
  if (crossGap > 0) props[dir === 'row' ? 'rowGap' : 'columnGap'] = r2(crossGap);
  const pad = paddingValue(cb.pad);
  if (pad !== undefined) props.padding = pad;
  if (align !== 'stretch') props.align = align;
  if (justify !== 'start') props.justify = justify;
  const lines = dir === 'row' && wrap === 'wrap' && flow.some((c, i) => i > 0 && c.box[0] <= flow[i - 1]!.box[0]);
  return { props, ctx: { layout: dir, box: el.box, contentW: cb.w, contentH: cb.h, align, block: false, ...(lines ? { lines } : {}), ...(dir === 'row' && wrap === 'wrap' ? { wraps: true } : {}), ...(dir === 'column' && !isLength(el.spec?.height) ? { snug: true } : {}) } };
}

function gridLayout(el: SnapElement, flow: readonly SnapNode[], ctx: Ctx): LayoutResult {
  const s = el.style;
  if (!/^row/.test(s['grid-auto-flow'] ?? 'row') || /dense/.test(s['grid-auto-flow'] ?? '')) return { fail: 'grid-auto-flow' };
  if (flow.some(hasMargin)) return { fail: 'margins' };
  if (!/^(normal|stretch|legacy)$/.test(s['justify-items'] ?? 'normal')) return { fail: 'justify-items' };
  const align = alignFromCss(s['align-items'] ?? 'normal');
  if (!align) return { fail: 'align-items' };
  const justify = justifyFromCss(s['justify-content'] ?? 'normal');
  if (!justify) return { fail: 'justify-content' };
  const props: Record<string, unknown> = { layout: 'grid' };
  for (const [key, prop] of [
    ['gridTemplateColumns', 'grid-template-columns'],
    ['gridTemplateRows', 'grid-template-rows'],
  ] as const) {
    const written = el.spec[prop] ?? '';
    if (!isLength(written)) continue;
    const tracks = gridTemplateFromCss(written, GRID_TRACKS_MAX);
    if (tracks) props[key] = tracks;
    else {
      const used = gridTracksFromPx(s[prop] ?? '', GRID_TRACKS_MAX);
      if (!used) return { fail: prop };
      ctx.report.drop('value', prop);
      props[key] = used;
    }
  }
  for (const c of flow) {
    if (!isElement(c)) continue;
    if (!/^(auto|normal|stretch)$/.test(c.style['justify-self'] ?? 'auto')) return { fail: 'justify-self' };
    if (!/^(auto|normal)$/.test(c.style['align-self'] ?? 'auto') && alignFromCss(c.style['align-self'] ?? '') !== align) return { fail: 'align-self' };
    if (
      gridPlacementFromCss(c.style['grid-column-start'] ?? 'auto', c.style['grid-column-end'] ?? 'auto') === undefined ||
      gridPlacementFromCss(c.style['grid-row-start'] ?? 'auto', c.style['grid-row-end'] ?? 'auto') === undefined
    )
      return { fail: 'grid-area' };
  }
  const cg = cssPx(s['column-gap']) ?? 0;
  const rg = cssPx(s['row-gap']) ?? 0;
  if (cg > 0) props.columnGap = r2(cg);
  if (rg > 0) props.rowGap = r2(rg);
  const cb = contentBox(el);
  const pad = paddingValue(cb.pad);
  if (pad !== undefined) props.padding = pad;
  if (align !== 'stretch') props.align = align;
  if (justify !== 'start') props.justify = justify;
  return { props, ctx: { layout: 'grid', box: el.box, contentW: cb.w, contentH: cb.h, align, block: false } };
}

/** Block: flow children stacked vertically, left-aligned in the content, evenly spaced → a column with padding/gap from the boxes. */
function blockLayout(el: SnapElement, flow: readonly SnapNode[]): LayoutResult {
  const cb = contentBox(el);
  for (const c of flow) {
    if (!isElement(c)) continue;
    const d = c.style.display ?? 'block';
    if (/^inline/.test(d) || d === 'table-cell' || d === 'table-row') return { fail: 'inline content' };
  }
  let gap: number | undefined;
  for (let i = 0; i < flow.length; i++) {
    const b = flow[i]!.box;
    if (Math.abs(b[0] - cb.x) > EPS) return { fail: 'alignment' };
    if (b[0] + b[2] > cb.x + cb.w + EPS) return { fail: 'overflow' };
    if (i > 0) {
      const prev = flow[i - 1]!.box;
      const g = b[1] - (prev[1] + prev[3]);
      if (g < -EPS) return { fail: 'overlap' };
      if (gap === undefined) gap = g;
      else if (Math.abs(g - gap) > EPS) return { fail: 'uneven spacing' };
    }
  }
  const first = flow[0]!.box;
  const last = flow[flow.length - 1]!.box;
  const top = r2(first[1] - el.box[1]);
  const bottom = r2(el.box[1] + el.box[3] - (last[1] + last[3]));
  if (top < -EPS || bottom < -EPS) return { fail: 'overflow' };
  const props: Record<string, unknown> = { layout: 'column' };
  if (gap !== undefined && gap > EPS / 5) props.gap = r2(gap);
  const pad = paddingValue([Math.max(0, top), cb.pad[1], Math.max(0, bottom), cb.pad[3]]);
  if (pad !== undefined) props.padding = pad;
  return { props, ctx: { layout: 'column', box: el.box, contentW: cb.w, contentH: cb.h, align: 'stretch', block: true } };
}

/** Synthetic anonymous text for a boxed text element (box = the element's content box). */
function innerText(el: SnapElement): SnapText {
  const cb = contentBox(el);
  const at = el.text!.at;
  // A flex or grid box places its text as a whole; elsewhere the text spans the width and aligns inside it.
  const whole = /(flex|grid)$/.test(el.style.display ?? '') && (at?.[2] ?? 0) <= cb.w + EPS;
  const box: SnapBox = !at || at[3] > cb.h + EPS ? [cb.x, cb.y, cb.w, cb.h] : whole ? at : [cb.x, at[1], cb.w, at[3]];
  return { k: 'text', content: el.text!.content, box, lines: el.text!.lines };
}

/** Node for one element snapshot (without size/position; `place` sets those in the parent context). */
function elementNode(el: SnapElement, ctx: Ctx): { node: ImportedNode; text: boolean; lines: number } | undefined {
  const made = plainNode(el, ctx);
  if (made && el.ref && ctx.layers) ctx.layers.set(el.ref, [{ node: made.node }]);
  if (made && el.spot) ctx.spots?.set(el.spot, made.node);
  return made;
}

function plainNode(el: SnapElement, ctx: Ctx): { node: ImportedNode; text: boolean; lines: number } | undefined {
  const rep = ctx.report;
  const tag = TAGS.has(el.tag) ? el.tag : undefined;
  if (el.tag === 'img' || (el.img?.src && (el.tag === 'video' || el.tag === 'canvas' || (ctx.capture && !el.children.length && !el.text))) || (el.svgComplex && el.img?.raster)) {
    let data = el.img?.src ? decodeDataUri(el.img.src) : undefined;
    if (data?.mime === 'image/svg+xml' || !data) {
      // An SVG that would lose gradients/filters as a vector uses its replacement image (capture).
      const raster = el.img?.raster ? decodeDataUri(el.img.raster) : undefined;
      const probe: Ctx = raster ? { ...ctx, report: new Report() } : ctx;
      const xml = data && data.bytes.toString('utf8');
      const svg = xml && (ctx.capture && hasBox(el.style) ? boxedIcon({ ...el, svg: xml }, probe) : vectorNode(sizedSvg(xml, el), el, probe));
      if (svg && !(raster && probe.report.dropped.length)) return { node: svg, text: false, lines: 1 };
      if (raster) data = raster;
    }
    const node: ImportedNode = { type: 'rect', name: nameOf(el) };
    paint(node, el, ctx);
    const sha = data ? rasterAsset(data.bytes, ctx) : undefined;
    if (data && !sha) rep.drop('value', 'img src');
    if (sha) {
      const fitCss = el.style['object-fit'] ?? 'fill';
      if (ctx.capture) {
        node.fills = [...((node.fills as unknown[]) ?? []), { type: 'image', assetId: sha, ...objectFit(el, fitCss, ctx) }];
        effects(node, el, ctx);
        pageOutline(node, el, ctx);
        return { node, text: false, lines: 1 };
      }
      const fit = fitCss === 'cover' || fitCss === 'contain' || fitCss === 'fill' ? fitCss : 'contain';
      if (fit !== fitCss) rep.drop('value', 'object-fit');
      node.fills = [...((node.fills as unknown[]) ?? []), { type: 'image', assetId: sha, fit }];
    }
    effects(node, el, ctx);
    return { node, text: false, lines: 1 };
  }
  if (el.tag === 'svg') {
    if (ctx.capture && el.svg !== undefined && hasBox(el.style)) return { node: boxedIcon(el, ctx), text: false, lines: 1 };
    const svg = el.svg !== undefined ? vectorNode(el.svg, el, ctx) : undefined;
    if (svg) return { node: svg, text: false, lines: 1 };
    rep.drop('element', '<svg>');
    const node: ImportedNode = { type: 'rect', name: nameOf(el) };
    effects(node, el, ctx);
    return { node, text: false, lines: 1 };
  }
  if (el.field) return { node: fieldNode(el, el.field, ctx), text: false, lines: 1 };
  if (BOX_ONLY.has(el.tag)) {
    rep.drop('element', `<${el.tag}>`);
    const node: ImportedNode = { type: 'rect', name: nameOf(el) };
    paint(node, el, ctx);
    effects(node, el, ctx);
    return { node, text: false, lines: 1 };
  }
  if (ctx.capture && el.text) mainStyle(el, ctx);
  if (el.text && (!hasBox(el.style) || el.text.line) && (el.style['overflow-x'] ?? 'visible') === 'visible' && !(ctx.capture && !el.text.line && roomy(el))) {
    const node = textNode(el.text.content, el.style, ctx, el.text.runs ? [] : el.text.mixed, el.box);
    const runs = el.text.line ? lineMarks(el, el.text.line) : el.text.runs;
    if (runs || ctx.pageFonts) textRuns(node, el.style, runs ?? [], ctx);
    if (tag) node.tag = tag;
    effects(node, el, ctx);
    return { node, text: true, lines: el.text.lines };
  }
  const node = frameNode(el, ctx);
  // An empty decoration (shine, grain) would cover the page when its mask is lost: leave it out.
  if (ctx.capture && !node.mask && !el.children.length && !el.text && (el.style['mask-image'] ?? 'none') !== 'none') return undefined;
  return { node, text: false, lines: 1 };
}

/** `object-fit` and `object-position` of a captured picture, inside its padding. */
function objectFit(el: SnapElement, css: string, ctx: Ctx): { fit: string; placement?: Record<string, unknown> } {
  const c = contentBox(el);
  const padded = Math.abs(c.w - el.box[2]) > 0.01 || Math.abs(c.h - el.box[3]) > 0.01;
  const real = el.img?.src ? ctx.sizes?.get(el.img.src) : undefined;
  const word = /^(cover|contain|fill)$/.test(css) ? css : css === 'scale-down' && !(real && real[0] <= c.w && real[1] <= c.h) ? 'contain' : 'none';
  const k = !real ? 0 : word === 'cover' ? Math.max(c.w / real[0], c.h / real[1]) : word === 'contain' ? Math.min(c.w / real[0], c.h / real[1]) : 1;
  const size = word === 'fill' || !real ? [c.w, c.h] : [real[0] * k, real[1] * k];
  const pair = placementFromCss('auto', el.style['object-position'] ?? '50% 50%', 'no-repeat', { w: c.w, h: c.h }, { w: size[0]!, h: size[1]! })?.position ?? [0, 0];
  if (!padded && word === 'fill') return { fit: 'fill' };
  if (!padded && word !== 'none') return pair.every((v) => typeof v === 'object' && v.pct === 0.5) ? { fit: word } : { fit: word, placement: { position: pair } };
  if (!real && word !== 'fill') return { fit: word === 'none' ? 'contain' : word };
  const at = ([c.w, c.h] as const).map((n, i) => (typeof pair[i] === 'number' ? (pair[i] as number) : (pair[i] as { pct: number }).pct * (n - size[i]!)) + (i ? c.pad[0] : c.pad[3]));
  return { fit: 'fill', placement: { size: size.map(r2), position: at.map(r2), repeat: 'none' } };
}

/** A flex element taller than its text (a `min-h-11 items-center` link): stays a frame so its alignment comes along. */
function roomy(el: SnapElement): boolean {
  if (!/flex$/.test(el.style.display ?? '')) return false;
  const size = Number.parseFloat(el.style['font-size'] ?? '') || 16;
  const line = Number.parseFloat(el.style['line-height'] ?? '') || size * 1.2;
  return el.box[3] > el.text!.lines * line + 2;
}

/** An `<svg>` icon with its own background or padding (capture): a frame with that background and the vector in its content box. */
function boxedIcon(el: SnapElement, ctx: Ctx): ImportedNode {
  const node: ImportedNode = { type: 'frame', name: nameOf(el), fixedSize: true, clip: true };
  paint(node, el, ctx);
  effects(node, el, ctx);
  const c = contentBox(el);
  const size = { w: Math.max(1, c.w), h: Math.max(1, c.h) };
  const xml = withRoot(el.svg!, (tag) => rootSize(tag, size.w, size.h));
  // Effects and name are already set on the frame.
  const icon = vectorNode(xml, { ...el, style: {}, box: [c.x, c.y, size.w, size.h] }, ctx);
  if (!icon) ctx.report.drop('element', '<svg>');
  else node.children = [{ ...icon, position: 'absolute', x: r2(c.x - el.box[0]), y: r2(c.y - el.box[1]) }];
  return node;
}

/** Changes the first `<svg …>` tag. Looks for its `>` once, where a pattern would start again at every unclosed `<svg`. */
function withRoot(xml: string, change: (tag: string) => string): string {
  const at = xml.search(/<svg\b/i);
  const end = at < 0 ? 0 : xml.indexOf('>', at) + 1;
  return end ? xml.slice(0, at) + change(xml.slice(at, end)) + xml.slice(end) : xml;
}
const attrOf = (tag: string, name: string) => new RegExp(`\\s${name}\\s*=\\s*["']([^"']*)["']`, 'i').exec(tag)?.[1];
/** An `<svg …>` tag with a new display size; without a `viewBox` the old size becomes the viewBox so the content scales. */
function rootSize(tag: string, w: number, h: number, viewBox?: string): string {
  const old = [attrOf(tag, 'width'), attrOf(tag, 'height')].map((v) => (v && /^\s*[\d.]+(px)?\s*$/.test(v) ? Number.parseFloat(v) : 0));
  const box = viewBox ?? attrOf(tag, 'viewBox') ?? (old[0] && old[1] ? `0 0 ${old[0]} ${old[1]}` : undefined);
  const bare = tag.replace(/\s(width|height|viewBox)\s*=\s*("[^"]*"|'[^']*')/gi, '');
  return bare.replace(/^<svg/i, (t) => `${t}${box ? ` viewBox="${box}"` : ''} width="${r2(w)}" height="${r2(h)}"`);
}

/** SVG from an `<img>` at the size of its display box; `object-fit: cover` crops the viewBox at the center. */
function sizedSvg(xml: string, el: SnapElement): string {
  const [, , w, h] = el.box;
  if (w <= 0 || h <= 0) return xml;
  return withRoot(xml, (tag) => {
    const vb = attrOf(tag, 'viewBox')?.trim().split(/[\s,]+/).map(Number);
    if (el.style['object-fit'] !== 'cover' || vb?.length !== 4 || !(vb[2]! > 0 && vb[3]! > 0)) return rootSize(tag, w, h);
    const k = Math.max(w / vb[2]!, h / vb[3]!);
    return rootSize(tag, w, h, [vb[0]! + (vb[2]! - w / k) / 2, vb[1]! + (vb[3]! - h / k) / 2, w / k, h / k].join(' '));
  });
}

/** Form field (capture): a box with its value or placeholder as text. */
function fieldNode(el: SnapElement, field: { content: string; color: string }, ctx: Ctx): ImportedNode {
  const node: ImportedNode = { type: 'frame', name: nameOf(el) === 'Frame' ? 'Field' : nameOf(el), fixedSize: true, clip: true, layout: 'row' };
  paint(node, el, ctx);
  effects(node, el, ctx);
  const pad = paddingValue(insets(el.style));
  if (pad !== undefined) node.padding = pad;
  const multiline = el.tag === 'textarea';
  if (!multiline) node.align = 'center';
  const align = textAlignFromCss(el.style['text-align'] ?? 'start');
  if (align === 'center') node.justify = 'center';
  const label = textNode(field.content, { ...el.style, color: field.color }, ctx);
  if (multiline) label.width = 'fill';
  else label.wrap = 'auto';
  node.children = [label];
  return node;
}

/** Does a drawing reach outside its viewBox? Browsers cut it off there. */
function spills(node: ImportedNode): boolean {
  return (node.children ?? []).some((c) => {
    const box = c.viewBox as [number, number, number, number] | undefined;
    if (c.type !== 'path' || typeof c.d !== 'string' || !box) return false;
    try {
      const [x, y, w, h] = pathBounds(parsePath(c.d)) ?? [box[0], box[1], 0, 0];
      const half = (((c.stroke as { width?: number } | undefined)?.width ?? 0) as number) / 2;
      return x - half < box[0] - 0.5 || y - half < box[1] - 0.5 || x + w + half > box[0] + box[2] + 0.5 || y + h + half > box[1] + box[3] + 0.5;
    } catch {
      return false;
    }
  });
}

/** SVG (inline or data URI) → story 3 SVG importer, named after the element if it has a name. */
function vectorNode(xml: string, el: SnapElement, ctx: Ctx): ImportedNode | undefined {
  const explicit = el.label?.trim() || el.id?.trim() || (el.cls && humanize(el.cls));
  let imported;
  try {
    imported = importSvg(xml, explicit ? { name: explicit } : {});
  } catch (e) {
    if (e instanceof SvgImportError) return undefined;
    throw e;
  }
  for (const d of imported.dropped) ctx.report.drop(d.kind, d.kind === 'element' ? d.name : `svg ${d.name}`, d.count);
  for (const { node, refs, box } of ctx.layers ? (imported.refs ?? []) : []) for (const ref of refs) ctx.layers!.set(ref, [...(ctx.layers!.get(ref) ?? []), { node: node as ImportedNode, box }]);
  const node = imported.node as ImportedNode;
  node.width = r2(el.box[2]);
  node.height = r2(el.box[3]);
  if (ctx.capture && (el.style['overflow-x'] ?? 'hidden') !== 'visible' && spills(node)) node.clip = true;
  effects(node, el, ctx);
  return node;
}

/** A frame from a container element (or a boxed text element). */
function frameNode(el: SnapElement, ctx: Ctx): ImportedNode {
  const node: ImportedNode = { type: 'frame', name: nameOf(el) };
  // p/h1–h6 are for text only: frame children export as <div>, which is invalid inside <p>/<hN>. A boxed text element
  // gives that tag to the text inside it.
  const textTag = TEXT_ONLY_TAGS.test(el.tag);
  if (TAGS.has(el.tag) && !textTag) node.tag = el.tag;
  paint(node, el, ctx);
  if ((el.style['overflow-x'] ?? 'visible') !== 'visible' || (el.style['overflow-y'] ?? 'visible') !== 'visible') node.clip = true;
  effects(node, el, ctx);
  if (ctx.capture) {
    pageOutline(node, el, ctx);
    if (hasInk(el.style)) ctx = { ...ctx, ink: { style: el.style, box: el.box } };
  }
  const snaps: SnapNode[] = el.text ? [innerText(el)] : el.children;
  const items: Item[] = [];
  for (const c of snaps) {
    if (c.k === 'text') {
      // The background belongs to the frame here; its letters take it from `ctx.ink`.
      const style = ctx.capture && hasInk(el.style) ? { ...el.style, 'background-image': 'none' } : el.style;
      const t = textNode(c.content, style, ctx, [], c.box);
      if (el.text?.runs || ctx.pageFonts) textRuns(t, style, el.text?.runs ?? [], ctx);
      if (el.text && textTag) t.tag = el.tag;
      items.push({ snap: c, node: t, text: true, lines: c.lines, absolute: false });
      continue;
    }
    const made = elementNode(c, ctx);
    if (made) items.push({ snap: c, ...made, absolute: isOutOfFlow(c), flexItem: /(flex|grid)$/.test(el.style.display ?? '') });
  }
  const flow = items.filter((i) => !i.absolute).map((i) => i.snap);
  let result: LayoutResult;
  const display = el.style.display ?? 'block';
  if (!flow.length) result = { fail: '' };
  else if (/flex$/.test(display)) result = flexLayout(el, flow);
  else if (/grid$/.test(display)) result = gridLayout(el, flow, ctx);
  else result = blockLayout(el, flow);
  if (ctx.capture && !('fail' in result) && stacking(items).crossed()) result = { fail: 'overlap' };
  let pc: ParentCtx;
  if ('fail' in result) {
    if (result.fail) ctx.report.drop('layout', result.fail);
    pc = { layout: 'none', box: el.box, contentW: el.box[2], contentH: el.box[3], align: 'stretch', block: false };
    node.fixedSize = true;
  } else {
    Object.assign(node, result.props);
    pc = result.ctx;
  }
  for (const it of items) {
    if (pc.layout === 'grid' && isElement(it.snap)) {
      const col = gridPlacementFromCss(it.snap.style['grid-column-start'] ?? 'auto', it.snap.style['grid-column-end'] ?? 'auto');
      const row = gridPlacementFromCss(it.snap.style['grid-row-start'] ?? 'auto', it.snap.style['grid-row-end'] ?? 'auto');
      if (col && Object.keys(col).length) it.node.gridColumn = col;
      if (row && Object.keys(row).length) it.node.gridRow = row;
    }
    place(it, ctx.capture ? { ...pc, measured: true } : pc);
    if (!ctx.capture) continue;
    if (it.text) captureText(it, el, ctx);
    ctx.origins?.set(it.node, { box: it.snap.box, text: it.text, lines: it.lines, absolute: it.absolute, ...(it.text ? { ...inkOf(it, el), ...(exactFont(it.node, ctx, it.snap.k === 'el' ? it.snap.style : el.style) ? { exact: true } : {}) } : {}) });
  }
  const order = paintOrder(items, ctx.capture && pc.layout === 'none');
  if (ctx.capture && pc.layout !== 'none') order.forEach((it, i) => it.text && !it.absolute && order.slice(0, i).some((b) => b.absolute && overlaps(b.snap.box, it.snap.box)) && lift(it, ctx));
  node.children = [...order.map((i) => i.node), ...((node.extra as ImportedNode[] | undefined) ?? [])];
  return node;
}

const overlaps = (a: SnapBox, b: SnapBox) => a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3];

/**
 * Text in an auto layout is drawn under absolute layers, whatever the layer order says; a frame is not. Text with a
 * background layer behind it (a button made with ::before) therefore gets a frame of its own.
 */
function lift(it: Item, ctx: Ctx): void {
  const text = it.node;
  const frame: ImportedNode = { type: 'frame', name: text.name ?? 'Text', layout: 'column', ...(text.width === 'fill' ? { width: 'fill' } : {}), children: [text] };
  for (const k of ['gridColumn', 'gridRow'])
    if (text[k] !== undefined) {
      frame[k] = text[k];
      delete text[k];
    }
  ctx.origins?.set(frame, { box: it.snap.box, text: false, lines: 1, absolute: false });
  it.node = frame;
  it.text = false;
}

/**
 * Captured text was measured with the site's font and then shows in a Lakar font that can be wider: a single line must
 * not break, and a `normal` line height uses the original height.
 */
function captureText(it: Item, parent: SnapElement, ctx: Ctx): void {
  const n = it.node;
  const source = it.snap.k === 'el' ? it.snap : parent;
  // Lines cut off on the page: an ellipsis, or a fixed number of lines.
  // The limit can also sit on a clipping box around a single paragraph.
  const around = source !== parent && parent.children.length === 1 && (parent.style['overflow-y'] ?? 'visible') !== 'visible' ? parent.style['-webkit-line-clamp'] : undefined;
  const clamp = Number.parseInt(source.style['-webkit-line-clamp'] ?? '', 10) || Number.parseInt(around ?? '', 10);
  const most = source.text?.cut ? 1 : clamp > 0 && it.lines > clamp ? clamp : undefined;
  if (most) it.lines = most;
  if (it.lines === 1) n.wrap = 'auto';
  if (n.lineHeight === undefined && typeof n.size === 'number' && ctx.origins) {
    const h = it.snap.box[3] / it.lines;
    if (h >= n.size && h <= n.size * 2) n.lineHeight = r2(h);
  }
  hugLine(n);
  const style = source.style['text-wrap-style'];
  if (it.lines > 1 && (style === 'balance' || style === 'pretty')) n.wrapStyle = style;
  if (!most) return;
  n.maxLines = most;
  n.wrap = 'wrap';
  if (typeof n.width !== 'number') n.width = r2(it.snap.box[2] + 0.02);
}
/**
 * Does this text use a font that travels with the document? Measuring happens before those files are stored, so such text
 * is measured as a box of its original size, also when a few of its letters come from another font.
 */
function exactFont(n: ImportedNode, ctx: Ctx, generic?: SnapStyle): boolean {
  const own = (family: unknown) => typeof family === 'string' && !!ctx.pageFonts?.owns(family);
  if (generic && [UI_FAMILY, UI_MONO_FAMILY].some((f) => familiesOf(generic).includes(f))) return true;
  return own(n.family) || ((n.runs as { style: { family?: unknown } }[] | undefined) ?? []).some((r) => own(r.style.family));
}
/** Text width and font on the original page, to match the width of the replacement font. */
function inkOf(it: Item, parent: SnapElement): { ink?: number; face: string } {
  const own = it.snap.k === 'el' ? it.snap : parent;
  const ink = own.text ? own.text.w : it.snap.box[2];
  return { ...(ink ? { ink } : {}), face: [splitTopLevel(own.style['font-family'] ?? '', ',')[0], it.node.family, it.node.weight, it.node.size, it.node.letterSpacing, it.node.style].join('|') };
}
/** Left-aligned single-line text follows its content, not the original font's width. */
export function hugLine(n: ImportedNode): void {
  // Gradient letters span the whole box, so that box keeps its width.
  if (n.fills) return;
  if (n.wrap === 'auto' && typeof n.width === 'number' && (n.align === undefined || n.align === 'left')) n.width = 'hug';
}

type Painted = { level: number; box: SnapBox; text: boolean };

/**
 * CSS paint order: absolute children over plain flow children, unless `z-index` or a later positioned flow child says
 * otherwise (e.g. an `absolute` background picture under `relative z-10` content). Flow children keep their order.
 */
function paintOrder(items: readonly Item[], free = false): Item[] {
  return stacking(items).order(free);
}

function stacking(items: readonly Item[]): { order(free: boolean): Item[]; /** A flow child is drawn over a later one that it overlaps, which no auto layout can show. */ crossed(): boolean } {
  const own = (snap: SnapNode, flexItem: boolean): number => {
    const s = snap.k === 'el' ? snap.style : {};
    const positioned = (s.position ?? 'static') !== 'static';
    const z = positioned || flexItem ? Number.parseInt(s['z-index'] ?? 'auto', 10) : NaN;
    // A negative `z-index` (backgrounds made with ::before) stays below, whatever is inside.
    if (Number.isFinite(z) && z !== 0) return z < 0 ? z : z + 1;
    return positioned || Number.isFinite(z) || Number(s.opacity ?? '1') < 1 || (s.transform ?? 'none') !== 'none' ? 0.5 : 0;
  };
  const isolated = (s: SnapStyle) => ((s.position ?? 'static') !== 'static' && (s['z-index'] ?? 'auto') !== 'auto') || Number(s.opacity ?? '1') < 1 || (s.transform ?? 'none') !== 'none' || (s.filter ?? 'none') !== 'none';
  /** What an element paints, with the level of each part: inside anything that is no stacking context, `z-index` reaches out. */
  const paints = (el: SnapElement, level: number, out: Painted[]): Painted[] => {
    const shown = el.box[2] >= 1 && el.box[3] >= 1;
    if (shown && (el.text || el.img || el.svg || el.field || hasBox(el.style))) out.push({ level, box: el.box, text: !!el.text });
    for (const c of el.children) {
      if (c.k !== 'el') out.push({ level, box: c.box, text: true });
      else if (isolated(el.style)) paints(c, level, out);
      else paints(c, Math.max(level, own(c, /(flex|grid)$/.test(el.style.display ?? ''))), out);
    }
    return out;
  };
  const at = new Map(items.map((i, n) => [i, n]));
  const levels = new Map(items.map((i) => [i, own(i.snap, !!i.flexItem)]));
  const parts = new Map<Item, Painted[]>();
  const partsOf = (i: Item): Painted[] => {
    let p = parts.get(i);
    if (!p) parts.set(i, (p = i.snap.k === 'el' && levels.get(i)! >= 0 ? paints(i.snap, levels.get(i)!, []) : [{ level: levels.get(i)!, box: i.snap.box, text: true }]));
    return p;
  };
  const plain = (a: Item, b: Item) => levels.get(a)! - levels.get(b)! || at.get(a)! - at.get(b)!;
  const above = (a: Item, b: Item): number => {
    const [pa, pb] = [partsOf(a), partsOf(b)];
    const mixed = (p: Painted[], i: Item) => p.some((x) => x.level !== levels.get(i)!);
    if (!mixed(pa, a) && !mixed(pb, b)) return plain(a, b);
    // A layer has one place in the order. Where parts of it belong on both sides, hidden text weighs most, then area.
    const sum = meet(a, b, pa, pb);
    return sum.text || sum.all || plain(a, b);
  };
  const meet = (a: Item, b: Item, pa: readonly Painted[], pb: readonly Painted[]): { text: number; all: number } => {
    const sum = { text: 0, all: 0 };
    let left = 40_000;
    for (const x of pa)
      for (const y of pb) {
        if (--left < 0) break;
        const w = Math.min(x.box[0] + x.box[2], y.box[0] + y.box[2]) - Math.max(x.box[0], y.box[0]);
        const h = Math.min(x.box[1] + x.box[3], y.box[1] + y.box[3]) - Math.max(x.box[1], y.box[1]);
        if (w <= 0 || h <= 0) continue;
        const up = (x.level - y.level || at.get(a)! - at.get(b)!) > 0;
        sum.all += up ? w * h : -w * h;
        if ((up ? x : y).text) sum.text += up ? w * h : -w * h;
      }
    return sum;
  };
  return {
    order(free) {
      if (!free && !items.some((i) => i.absolute)) return [...items];
      const out = free ? [] : items.filter((i) => !i.absolute);
      for (const a of items.filter((i) => free || i.absolute).sort(plain)) {
        const k = out.findIndex((o) => above(o, a) > 0);
        out.splice(k < 0 ? out.length : k, 0, a);
      }
      return out;
    },
    crossed() {
      const flow = items.filter((i) => !i.absolute);
      return flow.some((a, i) => levels.get(a)! > 0 && flow.slice(i + 1).some((b) => {
        if (levels.get(b)! >= levels.get(a)!) return false;
        const sum = meet(a, b, partsOf(a), partsOf(b));
        return (sum.text || sum.all) > 1;
      }));
    },
  };
}

/** Node count and report details. */
function tally(node: ImportedNode, r: HtmlReport): void {
  r.layers++;
  if (node.type === 'text') r.texts++;
  if (node.type === 'path') r.vectors++;
  if (node.type === 'frame' && typeof node.layout === 'string' && node.layout !== 'none') r.autoLayout++;
  if (Array.isArray(node.fills) && node.fills.some((f) => (f as { type?: unknown }).type === 'image')) r.images++;
  for (const c of node.children ?? []) tally(c, r);
}

/** Removes the internal marker (`fixedSize`) and empty children. */
function finish(node: ImportedNode): void {
  delete node.fixedSize;
  delete node.extra;
  if (node.type !== 'frame') delete node.children;
  for (const c of node.children ?? []) finish(c);
}

/** Report name for a truncated snapshot (element/depth limit); the viewer gives its own reason. */
export const TRUNCATED_NAME = 'elements beyond the import limit';

const REQUEST_LABELS: Record<string, string> = { image: 'external image', stylesheet: 'external stylesheet', font: 'external font' };

/**
 * Imports an HTML snapshot → Lakar root node + report + pending assets. No visible element/text → HtmlImportError.
 * `name` = the root layer's name.
 */
export function importHtml(snap: HtmlSnapshot, opts: { name?: string; fonts: FontLookup; capture?: boolean; pageFonts?: PageFonts; sizes?: ReadonlyMap<string, readonly [number, number]>; /** The body becomes a layer of its own, also around a single element. */ keepBody?: boolean }): HtmlImport {
  const ctx: Ctx = { report: new Report(), fonts: opts.fonts, assets: new Map(), ...(opts.capture ? { capture: true, origins: new Map(), layers: new Map(), spots: new Map(), ...(opts.pageFonts ? { pageFonts: opts.pageFonts } : {}), ...(opts.sizes ? { sizes: opts.sizes } : {}) } : {}) };
  if (snap.scripts > 0) ctx.report.drop('element', '<script>', snap.scripts);
  const body = snap.body;
  const kids = body.children;
  let rootSnap: SnapElement | undefined;
  /** Root = body (the "HTML" frame or the body text): the body's declared height (`height:100%`) is not the content height. */
  let bodyRoot = false;
  let made: { node: ImportedNode; text: boolean; lines: number } | undefined;
  if (body.text && !(ctx.capture && hasBox(body.style))) {
    rootSnap = body;
    bodyRoot = true;
    made = { node: textNode(body.text.content, body.style, ctx, body.text.mixed, body.box), text: true, lines: body.text.lines };
    if (ctx.capture && (body.text.runs || ctx.pageFonts)) textRuns(made.node, body.style, body.text.runs ?? [], ctx);
  } else if (kids.length === 1 && isElement(kids[0]!) && !opts.keepBody) {
    rootSnap = kids[0];
    made = elementNode(rootSnap, ctx);
  } else if (kids.length || body.text) {
    rootSnap = { ...body, tag: 'div', label: 'HTML' };
    bodyRoot = true;
    made = { node: frameNode(rootSnap, ctx), text: false, lines: 1 };
  }
  if (!rootSnap || !made) throw new HtmlImportError('the HTML has no visible elements or text');
  for (const r of snap.requests) ctx.report.drop('request', REQUEST_LABELS[r.type] ?? 'network request');
  if (snap.truncated) ctx.report.drop('element', TRUNCATED_NAME);
  const node = made.node;
  // Root: fixed width; height only when fixed or layout `none` (otherwise hug, following the content).
  const b = rootSnap.box;
  if (made.text) {
    if (made.lines > 1) {
      node.width = r2(b[2] + 0.02);
      node.wrap = 'wrap';
    }
  } else {
    node.width = r2(b[2]);
    if (node.fixedSize || node.type !== 'frame' || (isLength(rootSnap.spec.height) && !bodyRoot)) node.height = r2(b[3]);
    else delete node.height;
    if (node.type === 'frame' && node.fixedSize === undefined && typeof node.height !== 'number' && rootSnap.style['min-height']) {
      const mh = cssPx(rootSnap.style['min-height']);
      if (mh) node.minHeight = r2(mh);
    }
  }
  delete node.position;
  delete node.x;
  delete node.y;
  const explicit = opts.name?.trim().slice(0, PASTE_NAME_MAX);
  if (explicit) node.name = explicit;
  ctx.origins?.set(node, { box: b, text: made.text, lines: made.lines, absolute: true });
  // The body itself is the outermost layer, whichever element that became.
  if (body.spot && !ctx.spots?.has(body.spot)) ctx.spots?.set(body.spot, node);
  finish(node);
  const report: HtmlReport = { kind: 'html', layers: 0, autoLayout: 0, texts: 0, images: 0, vectors: 0, dropped: ctx.report.dropped };
  tally(node, report);
  const fonts = ctx.pageFonts && keptFonts(node, ctx.pageFonts);
  if (fonts) {
    const list = Object.entries(fonts.fonts).map(([family, f]): ImportedFont => ({ family, license: f.license, ...(f.source ? { source: f.source } : {}) }));
    if (list.length) report.fonts = list;
    for (const w of ctx.pageFonts!.swapped()) report.dropped.push({ kind: 'font', name: w.from, count: 1, ...(w.to ? { with: w.to } : {}) });
  }
  return { node, report, assets: [...ctx.assets].map(([sha, bytes]) => ({ sha, bytes })), x: r2(b[0]), y: r2(b[1]), width: r2(b[2]), height: r2(b[3]), ...(ctx.origins ? { origins: ctx.origins } : {}), ...(ctx.layers?.size ? { layers: ctx.layers } : {}), ...(ctx.spots?.size ? { spots: ctx.spots } : {}), ...(fonts && Object.keys(fonts.fonts).length ? { fonts: fonts.fonts, fontFiles: fonts.files } : {}) };
}

/** Page fonts that some layer really uses, with only their files. */
function keptFonts(root: ImportedNode, page: PageFonts): { fonts: Record<string, DocumentFont>; files: FontAsset[] } {
  type Font = { family?: unknown; weight?: unknown; style?: unknown };
  const names = new Map<unknown, Set<string>>();
  const cut = (f: Font) => `${Number(f.weight ?? 400) >= 600 ? 700 : 400} ${String(f.style ?? 'normal')}`;
  const note = (f: Font) => names.set(f.family, (names.get(f.family) ?? new Set()).add(cut(f)));
  const visit = (n: ImportedNode) => {
    note(n as Font);
    for (const r of (n.runs as { style: Font }[] | undefined) ?? []) note({ family: r.style.family ?? n.family, weight: r.style.weight ?? n.weight, style: r.style.style ?? n.style });
    for (const c of n.children ?? []) visit(c);
  };
  visit(root);
  const { fonts, files } = page.used();
  const kept = Object.fromEntries(
    Object.entries(fonts)
      .filter(([family]) => names.has(family))
      .map(([family, f]) => {
        // The reader already left out site files nobody uses; system fonts come with all four cuts.
        const faces = f.source ? f.faces : f.faces.filter((x) => names.get(family)!.has(cut(x as Font)));
        return [family, { ...f, faces: faces.length ? faces : f.faces.slice(0, 1) }];
      }),
  );
  const ids = new Set(Object.values(kept).flatMap((f) => f.faces.map((x) => x.assetId)));
  return { fonts: kept, files: files.filter((f) => ids.has(f.sha)) };
}
