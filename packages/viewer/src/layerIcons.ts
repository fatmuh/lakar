// Layer type icons for the Layers tree (design/layer-icons.json, layer-icons board 04,
// spec-layer-type-icons): 20 16×16 glyphs, 1px `currentColor` stroke — one silhouette per node kind,
// like Figma Layers. `layerIconName` is the pure glyph selection rule (tested in layerIcons.test.ts);
// `LayerIcon` (in icons.tsx) renders the glyph. Color is set by CSS class `.type-icon`: default
// --text-secondary, selected --accent, agent --who; `component`/`instance` always --component,
// `missing` always --danger.

/** One glyph path: `fill` = the only filled shape (component); `dash` = dashed (instance-missing). */
export type Part = { d: string; paint?: 'stroke' | 'fill'; dash?: readonly number[] };

export type LayerIconName =
  | 'board'
  | 'board-mobile'
  | 'section'
  | 'frame'
  | 'frame-row'
  | 'frame-column'
  | 'frame-grid'
  | 'group'
  | 'text'
  | 'image'
  | 'icon'
  | 'rect'
  | 'ellipse'
  | 'ellipse-arc'
  | 'ellipse-ring'
  | 'path'
  | 'path-line'
  | 'component'
  | 'instance'
  | 'instance-missing';

export const PARTS: Record<LayerIconName, readonly Part[]> = {
  board: [{ d: 'M3 2.5h10A1.5 1.5 0 0 1 14.5 4v8A1.5 1.5 0 0 1 13 13.5h-10A1.5 1.5 0 0 1 1.5 12v-8A1.5 1.5 0 0 1 3 2.5ZM1.5 5.5h13' }],
  'board-mobile': [{ d: 'M6 1.5h4A1.5 1.5 0 0 1 11.5 3v10A1.5 1.5 0 0 1 10 14.5h-4A1.5 1.5 0 0 1 4.5 13v-10A1.5 1.5 0 0 1 6 1.5ZM7 12.5h2' }],
  section: [{ d: 'M2.5 2.5h5M3.5 5.5h9A1 1 0 0 1 13.5 6.5v6A1 1 0 0 1 12.5 13.5h-9A1 1 0 0 1 2.5 12.5v-6A1 1 0 0 1 3.5 5.5Z' }],
  frame: [{ d: 'M5.5 2.5v11M10.5 2.5v11M2.5 5.5h11M2.5 10.5h11' }],
  'frame-row': [{ d: 'M3.5 3.5h3v9h-3ZM9.5 3.5h3v9h-3Z' }],
  'frame-column': [{ d: 'M3.5 3.5h9v3h-9ZM3.5 9.5h9v3h-9Z' }],
  'frame-grid': [{ d: 'M3.5 3.5h3v3h-3ZM9.5 3.5h3v3h-3ZM3.5 9.5h3v3h-3ZM9.5 9.5h3v3h-3Z' }],
  group: [{ d: 'M2.5 4.5v-1a1 1 0 0 1 1-1h1M7 2.5h2M11.5 2.5h1a1 1 0 0 1 1 1v1M13.5 7v2M13.5 11.5v1a1 1 0 0 1-1 1h-1M9 13.5H7M4.5 13.5h-1a1 1 0 0 1-1-1v-1M2.5 9V7' }],
  text: [{ d: 'M2.5 5.5v-2h10v2M7.5 3.5v9M5.5 12.5h4' }],
  image: [{ d: 'M3.5 2.5h9A1 1 0 0 1 13.5 3.5v9A1 1 0 0 1 12.5 13.5h-9A1 1 0 0 1 2.5 12.5v-9A1 1 0 0 1 3.5 2.5ZM2.5 11.5L6 8l5.5 5.5M11.5 5.5a1 1 0 1 1-2 0a1 1 0 1 1 2 0Z' }],
  icon: [{ d: 'M8 2.4L9.5 6.34L13.71 6.55L10.43 9.19L11.53 13.25L8 10.95L4.47 13.25L5.57 9.19L2.29 6.55L6.5 6.34Z' }],
  rect: [{ d: 'M4.5 3.5h7A1 1 0 0 1 12.5 4.5v7A1 1 0 0 1 11.5 12.5h-7A1 1 0 0 1 3.5 11.5v-7A1 1 0 0 1 4.5 3.5Z' }],
  ellipse: [{ d: 'M13.5 8a5.5 5.5 0 1 1-11 0a5.5 5.5 0 1 1 11 0Z' }],
  'ellipse-arc': [{ d: 'M8 8V2.5A5.5 5.5 0 1 1 2.5 8Z' }],
  'ellipse-ring': [{ d: 'M13.5 8a5.5 5.5 0 1 1-11 0a5.5 5.5 0 1 1 11 0ZM10.5 8a2.5 2.5 0 1 1-5 0a2.5 2.5 0 1 1 5 0Z' }],
  path: [{ d: 'M2.5 11.5h2v2h-2ZM11.5 2.5h2v2h-2ZM3.5 11.5C3.5 6.5 6.5 3.5 11.5 3.5' }],
  'path-line': [{ d: 'M3.5 12.5l9-9' }],
  component: [{ d: 'M8 1L10.5 3.5L8 6L5.5 3.5Z M12.5 5.5L15 8L12.5 10.5L10 8Z M8 10L10.5 12.5L8 15L5.5 12.5Z M3.5 5.5L6 8L3.5 10.5L1 8Z', paint: 'fill' }],
  instance: [{ d: 'M8 2l6 6-6 6-6-6Z' }],
  'instance-missing': [{ d: 'M8 2l6 6-6 6-6-6Z', dash: [1.5, 1.75] }],
};

// ---------------------------------------------------------------------------
// Aturan pemilihan glyph (murni; mudah diuji)
// ---------------------------------------------------------------------------

/** Loose tree node shape for icon selection: properties are read as `unknown`, only the relevant ones. */
export type LayerIconNode = {
  type: string;
  screen?: unknown;
  layout?: unknown;
  fills?: unknown;
  stroke?: unknown;
  clip?: unknown;
  padding?: unknown;
  opacity?: unknown;
  blend?: unknown;
  blur?: unknown;
  backdropBlur?: unknown;
  rotation?: unknown;
  shadows?: unknown;
  filters?: unknown;
  backdropFilters?: unknown;
  mask?: unknown;
  clipPath?: unknown;
  transform?: unknown;
  inner?: unknown;
  sweepDeg?: unknown;
  d?: unknown;
  component?: unknown;
  children?: unknown;
};

/** Rect (or other node) with an image fill: `image` icon (same predicate as isImageNode in Viewer). */
export const hasImageFill = (n: { fills?: unknown }): boolean => Array.isArray(n.fills) && n.fills.some((f) => (f as { type?: unknown } | undefined)?.type === 'image');

const present = (v: unknown): boolean => (Array.isArray(v) ? v.length > 0 : v !== undefined && v !== null);

/** Empty `padding`: unset, `0`, or an all-0 tuple. A token reference = has padding. */
const noPadding = (p: unknown): boolean => {
  if (p === undefined || p === null) return true;
  if (typeof p === 'number') return p === 0;
  if (Array.isArray(p)) return p.every((v) => v === 0);
  return false;
};

/**
 * "group" frame (design: Lakar has no group type; Ctrl+G = plain frame): `layout` none/unset AND
 * no paint (fills/stroke), effects (opacity/blend/blur/backdropBlur/rotation/shadows), clip, padding.
 * `radius`/`tag`/sizing do not count — radius without paint/clip is invisible, tag is export metadata.
 */
export const isGroupFrame = (n: LayerIconNode): boolean =>
  (n.layout === undefined || n.layout === 'none') &&
  !present(n.fills) &&
  !present(n.stroke) &&
  !present(n.opacity) &&
  !present(n.blend) &&
  !present(n.blur) &&
  !present(n.backdropBlur) &&
  !present(n.rotation) &&
  !present(n.shadows) &&
  ![n.filters, n.backdropFilters, n.mask, n.clipPath, n.transform].some(present) &&
  n.clip !== true &&
  noPadding(n.padding);

const NUM = String.raw`[-+]?(?:\d*\.)?\d+(?:[eE][-+]?\d+)?`;
const D_TOKENS = new RegExp(`[A-Za-z]|${NUM}`, 'g');

/**
 * Is path `d` a single line segment? Shape: `M x y` then one line command `L`/`H`/`V` (absolute/relative)
 * and an optional closing `Z` — a two point pen result (`M0 0L100 0`). Multiple segments/curves → false.
 */
export function isStraightLineD(d: unknown): boolean {
  if (typeof d !== 'string') return false;
  const t = d.match(D_TOKENS);
  if (!t || (t[0] !== 'M' && t[0] !== 'm')) return false;
  const end = t[t.length - 1] === 'Z' || t[t.length - 1] === 'z' ? t.length - 1 : t.length;
  const cmd = t[3];
  if (cmd === 'L' || cmd === 'l') return end === 6;
  if (cmd === 'H' || cmd === 'h' || cmd === 'V' || cmd === 'v') return end === 5;
  return false;
}

/**
 * Glyph name for one Layers tree row. `kind` = master/instance marker from `componentInfo`
 * (composite addresses `I/…` are sliced by the caller); without `kind` derived from the node (`type:'instance'` →
 * instance, non-board `component` → master — stored tree fallback when resolve fails).
 * `masterExists` only means something for instances: `false` → `instance-missing` (stale reference).
 */
export function layerIconName(n: LayerIconNode, kind?: 'master' | 'instance' | undefined, masterExists?: boolean | undefined): LayerIconName {
  const k = kind ?? (n.type === 'instance' ? 'instance' : n.component !== undefined && n.type !== 'board' ? 'master' : undefined);
  if (k === 'master') return 'component';
  if (k === 'instance') return masterExists === false ? 'instance-missing' : 'instance';
  switch (n.type) {
    case 'board':
      if (hasImageFill(n) && !present(n.children)) return 'image';
      return n.screen === 'mobile' ? 'board-mobile' : 'board';
    case 'frame':
      if (n.layout === 'row') return 'frame-row';
      if (n.layout === 'column') return 'frame-column';
      if (n.layout === 'grid') return 'frame-grid';
      return isGroupFrame(n) ? 'group' : 'frame';
    case 'text':
      return 'text';
    case 'rect':
      return hasImageFill(n) ? 'image' : 'rect';
    case 'ellipse':
      if (typeof n.inner === 'number' && n.inner > 0) return 'ellipse-ring';
      if (typeof n.sweepDeg === 'number' && n.sweepDeg !== 360) return 'ellipse-arc';
      return 'ellipse';
    case 'path':
      return isStraightLineD(n.d) ? 'path-line' : 'path';
    case 'icon':
      return 'icon';
    default:
      return 'rect';
  }
}
