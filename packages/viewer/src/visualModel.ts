// Design panel model for the v26 styles: filters, mask, clip shape, transform, fill position and size, highlight behind
// text, and the file's own fonts. Pure: stored nodes in, ops out (same rules as designModel.ts).
import type { DocOp, DocumentFont, DocumentFonts, LakarDocument } from '@lakar/schema';
import { opsFor, type DesignTarget, type FillLike, type Raw } from './designModel.js';
import { formatNumber, parseNumber, splitHex } from './designValues.js';

// ---------------------------------------------------------------------------
// Filters
// ---------------------------------------------------------------------------

export type FilterKey = 'filters' | 'backdropFilters';
export type FilterType = 'brightness' | 'contrast' | 'saturate' | 'grayscale' | 'sepia' | 'invert' | 'opacity' | 'hueRotate' | 'blur' | 'dropShadow';

/** Label, starting value (visible right away) and unit of each filter. */
export const FILTERS: Readonly<Record<FilterType, { label: string; unit: '%' | '°' | 'px' | ''; start: number }>> = {
  brightness: { label: 'Brightness', unit: '%', start: 1.2 },
  contrast: { label: 'Contrast', unit: '%', start: 1.2 },
  saturate: { label: 'Saturation', unit: '%', start: 1.4 },
  hueRotate: { label: 'Hue', unit: '°', start: 90 },
  grayscale: { label: 'Grayscale', unit: '%', start: 1 },
  sepia: { label: 'Sepia', unit: '%', start: 1 },
  invert: { label: 'Invert', unit: '%', start: 1 },
  opacity: { label: 'Opacity', unit: '%', start: 0.5 },
  blur: { label: 'Blur', unit: 'px', start: 4 },
  dropShadow: { label: 'Drop shadow', unit: '', start: 0 },
};
export const FILTER_TYPES = Object.keys(FILTERS) as FilterType[];

export const newFilter = (type: FilterType): Raw => (type === 'dropShadow' ? { type, x: 0, y: 4, blur: 6, color: '#00000040' } : { type, value: FILTERS[type].start });

/** `1.2` → `120%`, `90` → `90°`, `4` → `4px`. */
export const formatFilter = (type: FilterType, v: unknown): string => (typeof v === 'number' ? `${formatNumber(FILTERS[type].unit === '%' ? v * 100 : v)}${FILTERS[type].unit}` : '');
/** Typed text → stored value; undefined = not valid (the field goes back). */
export function parseFilter(type: FilterType, text: string): number | undefined {
  const t = text.trim().replace(/[%°]$/, '');
  if (FILTERS[type].unit === '°') return parseNumber(t);
  const n = parseNumber(t, { min: 0, ...(FILTERS[type].unit === '%' ? { max: 10_000 } : {}) });
  return n === undefined ? undefined : FILTERS[type].unit === '%' ? n / 100 : n;
}

const listOf = (v: unknown): Raw[] => (Array.isArray(v) ? (v as Raw[]) : []);
const withList = (key: FilterKey, list: Raw[]) => ({ [key]: list.length ? list : null });

export const addFilter = (targets: readonly DesignTarget[], key: FilterKey, type: FilterType = 'brightness'): DocOp[] => opsFor(targets, (t) => withList(key, [...listOf(t.stored[key]), newFilter(type)]));
export const removeFilter = (targets: readonly DesignTarget[], key: FilterKey, index: number): DocOp[] => opsFor(targets, (t) => withList(key, listOf(t.stored[key]).filter((_, i) => i !== index)));
/** Changes one filter; changing `type` starts from that filter's default value. */
export const editFilter = (targets: readonly DesignTarget[], key: FilterKey, index: number, change: Raw): DocOp[] =>
  opsFor(targets, (t) => {
    const list = listOf(t.stored[key]);
    const cur = list[index];
    if (!cur) return undefined;
    const next = change.type !== undefined && change.type !== cur.type ? newFilter(change.type as FilterType) : { ...cur, ...change };
    return withList(key, list.map((f, i) => (i === index ? next : f)));
  });

// ---------------------------------------------------------------------------
// Mask and clip shape
// ---------------------------------------------------------------------------

const KIND_LABEL: Readonly<Record<string, string>> = { linear: 'Linear gradient', radial: 'Radial gradient', conic: 'Conic gradient', image: 'Image' };

/** The node fades out towards the bottom. */
export const MASK_START: Raw = { layers: [{ type: 'linear', angle: 180, stops: [{ offset: 0, color: '#000000' }, { offset: 1, color: '#00000000' }] }] };
export function maskSummary(mask: unknown): string {
  const layers = listOf((mask as Raw | undefined)?.layers);
  return layers.length === 1 ? (KIND_LABEL[String(layers[0]!.type)] ?? 'Mask') : `${layers.length} layers`;
}

/** Edits the gradient of a mask that has a single layer. */
export const editMask = (targets: readonly DesignTarget[], edit: (layer: FillLike, resolved: FillLike) => FillLike | undefined): DocOp[] =>
  opsFor(targets, (t) => {
    const mask = t.stored.mask as Raw | undefined;
    const [layer, ...more] = listOf(mask?.layers);
    if (!layer || more.length) return undefined;
    const next = edit(layer, listOf((t.resolved.mask as Raw | undefined)?.layers)[0] ?? layer);
    return next ? { mask: { ...mask, layers: [next] } } : undefined;
  });

const pct = (x: number, y: number) => [{ pct: x }, { pct: y }];
export type ClipPreset = 'rectangle' | 'ellipse' | 'triangle' | 'diamond';
export const CLIP_PRESETS: Readonly<Record<ClipPreset, { label: string; value: Raw }>> = {
  rectangle: { label: 'Rectangle', value: { type: 'inset', top: { pct: 0.1 }, right: { pct: 0.1 }, bottom: { pct: 0.1 }, left: { pct: 0.1 } } },
  ellipse: { label: 'Ellipse', value: { type: 'ellipse', radius: pct(0.5, 0.5) } },
  triangle: { label: 'Triangle', value: { type: 'polygon', points: [pct(0.5, 0), pct(1, 1), pct(0, 1)] } },
  diamond: { label: 'Diamond', value: { type: 'polygon', points: [pct(0.5, 0), pct(1, 0.5), pct(0.5, 1), pct(0, 0.5)] } },
};
export function clipSummary(clip: unknown): string {
  const c = (clip ?? {}) as Raw;
  if (c.type === 'inset') return 'Rectangle';
  if (c.type === 'ellipse') return 'Ellipse';
  if (c.type === 'polygon') return `Polygon, ${listOf(c.points).length} points`;
  return 'Custom shape';
}

// ---------------------------------------------------------------------------
// Transform: a 2D matrix as scale, skew and move
// ---------------------------------------------------------------------------

export type Transform2d = { scaleX: number; scaleY: number; skewX: number; skewY: number; moveX: number; moveY: number };
const IDENTITY: Transform2d = { scaleX: 1, scaleY: 1, skewX: 0, skewY: 0, moveX: 0, moveY: 0 };
const DEG = 180 / Math.PI;
const fine = (n: number) => Math.round(n * 1e6) / 1e6 || 0;

/**
 * `matrix(a,b,c,d,e,f)` as the scale and skew that give exactly this matrix. undefined = it can't be shown that way: a
 * 3D matrix, a turned one (rotation has its own field), or one flattened to a line.
 */
export function readTransform(matrix: unknown): Transform2d | undefined {
  if (!Array.isArray(matrix) || matrix.length !== 6 || !matrix.every((n) => typeof n === 'number')) return undefined;
  const [a, b, c, d, e, f] = matrix as [number, number, number, number, number, number];
  if (Math.abs(a) < 1e-4 || Math.abs(d) < 1e-4) return undefined;
  if (Math.abs(b) > 1e-4 && Math.abs(a * c + b * d) < 1e-4) return undefined;
  return { scaleX: a, scaleY: d, skewX: Math.atan(c / d) * DEG, skewY: Math.atan(b / a) * DEG, moveX: e, moveY: f };
}
export function writeTransform(t: Transform2d): number[] {
  return [t.scaleX, t.scaleX * Math.tan(t.skewY / DEG), t.scaleY * Math.tan(t.skewX / DEG), t.scaleY, t.moveX, t.moveY].map(fine);
}
export const TRANSFORM_START: Raw = { matrix: writeTransform({ ...IDENTITY, scaleX: 1.1, scaleY: 1.1 }) };
export const is3d = (transform: unknown): boolean => listOf((transform as Raw | undefined)?.matrix).length === 16;

/** Changes one value and keeps the rest; layers whose transform can't be shown as scale and skew are left alone. */
export const editTransform = (targets: readonly DesignTarget[], change: Partial<Transform2d>): DocOp[] =>
  opsFor(targets, (t) => {
    const cur = t.stored.transform as Raw | undefined;
    const now = readTransform(cur?.matrix);
    return now ? { transform: { ...cur, matrix: writeTransform({ ...now, ...change }) } } : undefined;
  });
export const parseScale = (text: string): number | undefined => {
  const n = parseNumber(text.trim().replace(/%$/, ''));
  return n === undefined || n === 0 ? undefined : n / 100;
};
export const parseSkew = (text: string): number | undefined => parseNumber(text.trim().replace(/°$/, ''), { min: -89, max: 89 });

// ---------------------------------------------------------------------------
// Fill position and size
// ---------------------------------------------------------------------------

/** `24` (px) → `24`, `{pct: 0.5}` → `50%`, `'auto'` → `Auto`. */
export const formatBoxLength = (v: unknown): string =>
  typeof v === 'number' ? formatNumber(v) : v === 'auto' ? 'Auto' : typeof (v as Raw | undefined)?.pct === 'number' ? `${formatNumber((v as { pct: number }).pct * 100)}%` : '';
/** Typed text → stored length; empty = null (back to the default), undefined = not valid. */
export function parseBoxLength(text: string, size = false): number | { pct: number } | 'auto' | null | undefined {
  const t = text.trim();
  if (!t) return null;
  if (size && t.toLowerCase() === 'auto') return 'auto';
  const rules = size ? { min: 0 } : {};
  if (!t.endsWith('%')) return parseNumber(t, rules);
  const n = parseNumber(t.slice(0, -1), rules);
  return n === undefined ? undefined : { pct: n / 100 };
}

/** Where a fill sits without `position`: pictures that keep their proportions are centred, the rest starts top left. */
export const defaultPosition = (fill: FillLike): 0 | { pct: number } => (fill.type === 'image' && (fill.fit === undefined || fill.fit === 'cover' || fill.fit === 'contain') ? { pct: 0.5 } : 0);

/** Changes one part of `placement`; `null` takes a value away, and an empty placement is removed. */
export function editPlacement(fill: FillLike, change: { size?: [0 | 1, unknown]; position?: [0 | 1, unknown]; repeat?: string | null }): FillLike {
  const now = { ...((fill.placement as Raw | undefined) ?? {}) };
  const pair = (key: 'size' | 'position', [i, v]: [0 | 1, unknown], other: unknown) => {
    const cur = Array.isArray(now[key]) ? [...(now[key] as unknown[])] : [other, other];
    cur[i] = v ?? other;
    if (cur.every((x) => JSON.stringify(x) === JSON.stringify(other))) delete now[key];
    else now[key] = cur;
  };
  if (change.size) pair('size', change.size, 'auto');
  if (change.position) pair('position', change.position, defaultPosition(fill));
  if (change.repeat !== undefined) change.repeat === null ? delete now.repeat : (now.repeat = change.repeat);
  const { placement: _old, ...rest } = fill;
  return Object.keys(now).length ? { ...rest, placement: now } : rest;
}

// ---------------------------------------------------------------------------
// Text: gradient fill, highlight
// ---------------------------------------------------------------------------

/** First fill of a text: a gradient that starts in its own colour. */
export const addTextFill = (targets: readonly DesignTarget[]): DocOp[] =>
  opsFor(targets, (t) => {
    const fills = listOf(t.stored.fills);
    if (fills.length) return { fills: [...fills, { type: 'solid', color: '#000000' }] };
    const color = splitHex(t.resolved.color) ? t.stored.color : '#000000';
    return { fills: [{ type: 'linear', angle: 90, stops: [{ offset: 0, color }, { offset: 1, color: '#3B82F6' }] }] };
  });

type Run = { start: number; length: number; style: Raw };
const runsOf = (n: Raw): Run[] => listOf(n.runs) as unknown as Run[];
/** Colour behind the text: the first range that has one. */
export const highlightOf = (n: Raw): unknown => runsOf(n).find((r) => r.style.background !== undefined)?.style.background;

/**
 * Colour behind the text. Ranges that already have one change colour; otherwise it goes behind the whole text, without
 * touching the other styles of each range. `null` takes it away everywhere.
 */
export const setHighlight = (targets: readonly DesignTarget[], color: string | null): DocOp[] =>
  opsFor(targets, (t) => {
    const runs = runsOf(t.stored);
    if (color === null) {
      const next = runs
        .map((r) => {
          const { background, backgroundPadding, backgroundRadius, ...style } = r.style;
          return background === undefined ? r : { ...r, style };
        })
        .filter((r, i) => r === runs[i] || Object.keys(r.style).length > 0);
      return { runs: next.length ? next : null };
    }
    if (runs.some((r) => r.style.background !== undefined)) return { runs: runs.map((r) => (r.style.background === undefined ? r : { ...r, style: { ...r.style, background: color } })) };
    const length = typeof t.stored.content === 'string' ? t.stored.content.length : 0;
    const next: Run[] = [];
    let at = 0;
    const gap = (to: number) => to > at && next.push({ start: at, length: to - at, style: { background: color } });
    for (const r of runs) {
      gap(r.start);
      next.push({ ...r, style: { ...r.style, background: color } });
      at = r.start + r.length;
    }
    gap(length);
    return next.length ? { runs: next } : undefined;
  });

/** Typed line count; empty = null (no limit). */
export const parseMaxLines = (text: string): number | null | undefined => (text.trim() ? parseNumber(text, { int: true, min: 1, max: 1000 }) : null);

// ---------------------------------------------------------------------------
// The file's own fonts
// ---------------------------------------------------------------------------

export function fileFont(fonts: DocumentFonts | undefined, family: string | undefined): [string, DocumentFont] | undefined {
  return Object.entries(fonts ?? {}).find(([name]) => name.toLowerCase() === family?.toLowerCase());
}
/**
 * Removes a font from the file. Everything that uses it moves to an installed font in the same step (the one with the same
 * name when there is one, otherwise Inter) at the nearest weight, because text without an installed font cannot be exported.
 */
export function removeFontOps(doc: LakarDocument, name: string, installed: readonly { family: string; weights: readonly number[] }[]): DocOp[] {
  const same = (v: unknown) => typeof v === 'string' && v.toLowerCase() === name.toLowerCase();
  const to = installed.find((f) => same(f.family)) ?? installed.find((f) => f.family === 'Inter') ?? { family: 'Inter', weights: [100, 200, 300, 400, 500, 600, 700, 800, 900] };
  const nearest = (w: number) => to.weights.reduce((a, b) => (Math.abs(b - w) < Math.abs(a - w) ? b : a), to.weights[0] ?? 400);
  /** Style changes for `style`; `inherited` = the text around it uses the font. */
  const moved = (style: Raw, inherited = false): Raw | undefined => {
    const uses = same(style.family);
    if (!uses && !(inherited && style.family === undefined)) return undefined;
    const out: Raw = { ...(uses ? { family: to.family } : {}), ...(typeof style.weight === 'number' ? { weight: nearest(style.weight) } : {}) };
    const changed = Object.entries(out).filter(([k, v]) => style[k] !== v);
    return changed.length ? Object.fromEntries(changed) : undefined;
  };
  const ops: DocOp[] = [];
  const tokens: Raw = {};
  for (const [k, t] of Object.entries((doc.tokens ?? {}) as Record<string, { value?: unknown; modes?: Raw }>)) {
    const modes = Object.entries(t.modes ?? {});
    if (!same(t.value) && !modes.some(([, v]) => same(v))) continue;
    tokens[k] = { ...t, value: same(t.value) ? to.family : t.value, ...(t.modes ? { modes: Object.fromEntries(modes.map(([m, v]) => [m, same(v) ? to.family : v])) } : {}) };
  }
  if (Object.keys(tokens).length) ops.push({ op: 'setTokens', tokens });
  const walk = (n: Raw): void => {
    const patch: Raw = { ...(n.type === 'text' ? moved(n) : undefined) };
    const runs = runsOf(n);
    const next = runs.map((r) => {
      const m = moved(r.style, same(n.family));
      return m ? { ...r, style: { ...r.style, ...m } } : r;
    });
    if (next.some((r, i) => r !== runs[i])) patch.runs = next;
    const overrides = (n.overrides ?? {}) as Record<string, Raw>;
    const changed = Object.entries(overrides).flatMap(([id, o]) => {
      const m = o && typeof o === 'object' ? moved(o) : undefined;
      return m ? [[id, { ...o, ...m }] as const] : [];
    });
    if (changed.length) patch.overrides = { ...overrides, ...Object.fromEntries(changed) };
    if (Object.keys(patch).length) ops.push({ op: 'update', id: n.id as string, patch });
    for (const c of listOf(n.children)) walk(c as Raw);
    for (const list of Object.values((n.slots ?? {}) as Record<string, unknown>)) for (const c of listOf(list)) walk(c as Raw);
  };
  for (const p of doc.pages) for (const b of p.children) walk(b as unknown as Raw);
  return [...ops, { op: 'setFonts', fonts: { [name]: null } }];
}

/** Weights a file font has: a range (any number in it works) or a list. */
export function fileFontWeights(font: DocumentFont): { range: [number, number] } | { list: number[] } {
  const ranges = font.faces.flatMap((f) => (typeof f.weight === 'number' ? [] : f.weight));
  return ranges.length ? { range: [Math.min(...ranges), Math.max(...ranges)] } : { list: [...new Set(font.faces.map((f) => f.weight as number))].sort((a, b) => a - b) };
}
export const licenseTip = (font: DocumentFont): string => `${font.source ? `This font came from ${font.source}.` : 'This font was added to this file.'} Make sure you’re allowed to use it.`;
