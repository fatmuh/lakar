/// <reference lib="dom" />
// Render node icon (AD-9, AD-6): SVG dari data glyph yang diberikan pemanggil (daemon me-resolve dari
// katalog @lakar/icons). Render tidak mengimpor pustaka ikon; elemen dibuat dengan createElementNS dari
// daftar `[tag, attrs]`, tidak lewat innerHTML.
//
// Semantik gambar:
// - lucide (`kind: 'stroke'`): stroke = `color` (default #000000), stroke-width = `strokeWidth` dalam unit grid
//   24 (default 2), linecap/linejoin round, fill none; `filled: true` → bentuk diisi `color`. Atribut glyph
//   `fill="currentColor"` → `color`.
// - simple-icons (`kind: 'fill'`): fill = `color` (default warna brand); `strokeWidth`/`filled` diabaikan.
// - ikon dokumen (`lib: 'custom'`, v25): tiap path membawa paint sendiri; `currentColor` = `color` node (default warna
//   asli ikon), hex = warna tetap. `strokeWidth` node menimpa tebal semua stroke; `filled` diabaikan.
// - Kotak node = size×size; viewBox glyph dipetakan penuh; overflow terlihat (stroke tepi tidak terpotong).
import type { CustomIcon, IconGlyph, ResolvedBoardNode as BoardNode, ResolvedChildNode as ChildNode, ResolvedIconNode as IconNode } from '@lakar/schema';

import type { CssDecl, SvgSpec } from './css.js';
import { buildSvg, svgPaint } from './shape.js';

/** Default stroke lucide (sama dengan `strokeWidth` default lucide). */
export const DEFAULT_ICON_STROKE_WIDTH = 2;
/** Default warna ikon lucide (sama dengan teks). */
export const DEFAULT_ICON_COLOR = '#000000';

/** Elemen glyph yang boleh dibuat (bentuk SVG dasar saja). */
const TAGS = new Set(['path', 'circle', 'rect', 'line', 'ellipse', 'polyline', 'polygon', 'g']);
/** Atribut glyph yang boleh disalin (geometri + paint); handler `on*`/href tidak pernah disalin. */
const ATTR = /^(?:d|cx|cy|r|rx|ry|x|y|x1|x2|y1|y2|width|height|points|fill|stroke|stroke-width|stroke-linecap|stroke-linejoin|stroke-miterlimit|stroke-dasharray|stroke-dashoffset|fill-rule|clip-rule|fill-opacity|stroke-opacity|transform|opacity)$/;

/** Kunci ikon `lib/icon` (sama dengan `iconKey` @lakar/schema; render tidak boleh impor runtime). */
export const iconKey = (lib: string, icon: string): string => `${lib}/${icon}`;

export type IconRef = { lib: string; icon: string };

/** Daftar unik `{lib, icon}` node icon di board (urut kemunculan), setara `fontRequests`. */
export function iconRefs(board: BoardNode): IconRef[] {
  const out = new Map<string, IconRef>();
  const walk = (nodes: readonly ChildNode[]) => {
    for (const n of nodes) {
      if (n.type === 'icon') {
        const k = iconKey(n.lib, n.icon);
        if (!out.has(k)) out.set(k, { lib: n.lib, icon: n.icon });
      } else if (n.type === 'frame') walk(n.children);
    }
  };
  walk(board.children);
  return [...out.values()];
}

/** Ikon dokumen → glyph (bentuk yang sama dengan katalog, jadi render dan codegen memakai satu jalur). */
export function customIconGlyph(name: string, icon: CustomIcon): IconGlyph {
  return {
    lib: 'custom',
    icon: name,
    viewBox: icon.viewBox,
    kind: 'fill',
    nodes: icon.paths.map((p) => {
      const a: Record<string, string> = { d: p.d, fill: p.fill ?? 'none' };
      if (p.fillRule) a['fill-rule'] = p.fillRule;
      if (p.fillOpacity !== undefined) a['fill-opacity'] = String(p.fillOpacity);
      if (p.stroke) {
        a.stroke = p.stroke;
        a['stroke-width'] = String(p.strokeWidth ?? 1);
        if (p.strokeLinecap) a['stroke-linecap'] = p.strokeLinecap;
        if (p.strokeLinejoin) a['stroke-linejoin'] = p.strokeLinejoin;
        if (p.strokeMiterlimit !== undefined) a['stroke-miterlimit'] = String(p.strokeMiterlimit);
        if (p.strokeDasharray) a['stroke-dasharray'] = p.strokeDasharray.join(' ');
        if (p.strokeDashoffset !== undefined) a['stroke-dashoffset'] = String(p.strokeDashoffset);
        if (p.strokeOpacity !== undefined) a['stroke-opacity'] = String(p.strokeOpacity);
      }
      if (p.opacity !== undefined) a.opacity = String(p.opacity);
      return ['path', a] as const;
    }),
    ...(icon.color ? { brandColor: icon.color } : {}),
  };
}

/** Peta glyph berdasarkan `iconKey`: glyph katalog dari pemanggil ditambah ikon milik dokumen. */
export function glyphMap(glyphs: readonly IconGlyph[] | undefined, docIcons?: Readonly<Record<string, CustomIcon>> | undefined): Map<string, IconGlyph> {
  const out = new Map((glyphs ?? []).map((g) => [iconKey(g.lib, g.icon), g]));
  for (const [name, icon] of Object.entries(docIcons ?? {})) out.set(iconKey('custom', name), customIconGlyph(name, icon));
  return out;
}

/**
 * Spesifikasi `<svg>` glyph ikon (render dan codegen, AD-5): kotak penuh, viewBox glyph, overflow terlihat. Warna
 * ref token → `currentColor` + `color: var(--…)` di style svg (lihat `svgPaint`).
 */
export function iconSvgSpec(
  n: { readonly color?: unknown; readonly filled?: unknown; readonly strokeWidth?: unknown },
  glyph: IconGlyph,
  /** A colour animation sets `color` on the icon element, so the glyph has to draw with `currentColor`. */
  inheritColor = false,
): SvgSpec {
  const paint = (c: unknown, st: CssDecl[]) => (inheritColor ? 'currentColor' : svgPaint(c, st));
  const style: CssDecl[] = [
    ['overflow', 'visible'],
    ['display', 'block'],
  ];
  const attrs: [string, string][] = [
    ['viewBox', glyph.viewBox.join(' ')],
    ['width', '100%'],
    ['height', '100%'],
    ['aria-hidden', 'true'],
  ];
  let color: string;
  if (glyph.kind === 'stroke') {
    color = paint(n.color ?? DEFAULT_ICON_COLOR, style);
    const sw = typeof n.strokeWidth === 'number' ? n.strokeWidth : DEFAULT_ICON_STROKE_WIDTH;
    attrs.push(['fill', n.filled === true ? color : 'none'], ['stroke', color], ['stroke-width', String(sw)], ['stroke-linecap', 'round'], ['stroke-linejoin', 'round']);
  } else {
    color = paint(n.color ?? glyph.brandColor ?? DEFAULT_ICON_COLOR, style);
    attrs.push(['fill', color]);
  }
  /** Tebal stroke node menimpa tebal tiap path ikon dokumen. */
  const width = glyph.lib === 'custom' && typeof n.strokeWidth === 'number' ? String(n.strokeWidth) : undefined;
  const children: SvgSpec[] = [];
  for (const [tag, a] of glyph.nodes) {
    if (!TAGS.has(tag)) continue;
    const ca: [string, string][] = [];
    for (const [k, v] of Object.entries(a)) if (ATTR.test(k)) ca.push([k, v === 'currentColor' ? color : k === 'stroke-width' && width !== undefined ? width : v]);
    children.push({ tag, attrs: ca, style: [], children: [] });
  }
  return { tag: 'svg', attrs, style, children };
}

/** Resting colour of an icon whose glyph draws with `currentColor` (see `iconSvgSpec`). */
export const iconColor = (n: { readonly color?: unknown }, glyph: IconGlyph): unknown => n.color ?? (glyph.kind === 'stroke' ? undefined : glyph.brandColor) ?? DEFAULT_ICON_COLOR;

/** Div berukuran (diatur layout) berisi SVG glyph; glyph tidak ada → div kosong. */
export function renderIconElement(d: Document, n: IconNode, glyph: IconGlyph | undefined, nodeAttr: string, inheritColor = false): HTMLElement {
  const el = d.createElement('div');
  el.setAttribute(nodeAttr, n.id);
  if (glyph) el.appendChild(buildSvg(d, iconSvgSpec(n, glyph, inheritColor)));
  if (glyph && inheritColor) el.style.color = String(iconColor(n, glyph));
  return el;
}

