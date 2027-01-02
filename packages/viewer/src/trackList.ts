// Pure model of the grid track editor (spec-design-batch item 2, design ui-polish-batch.pen T1eNQ8 + e1lVR): the Columns/Rows
// count fields of the Design panel become a per-axis track list. One row = one schema GridTrack (px number · `{fr}` ·
// `'auto'` · `{minmax:[min, max]}`), max GRID_TRACKS_MAX per axis. Every commit writes the whole axis array in
// one `update` op (one undo step); there are no per-column ops. The DOM part is in GridTracks.tsx.
import { gridTrackCss } from '@lakar/render';
import { GRID_TRACKS_MAX, type DocOp, type GridTrack } from '@lakar/schema';
import { opsFor, type DesignTarget, type TrackAxis } from './designModel.js';
import { sameValue } from './designValues.js';

export type TrackKind = 'px' | 'fr' | 'auto' | 'minmax';
export const TRACK_KINDS: readonly TrackKind[] = ['px', 'fr', 'auto', 'minmax'];
/** Track kind option descriptions (kind picker popover, design e1lVR card a). */
export const TRACK_KIND_HINT: Readonly<Record<TrackKind, string>> = {
  px: 'Fixed width',
  fr: 'Share of free space',
  auto: 'Fits its content',
  minmax: 'Clamp between min and max',
};
/** New track on Add: column `1fr`, row `auto` (design e1lVR spec note "One undo step"). */
export const NEW_TRACK: Readonly<Record<TrackAxis, GridTrack>> = { gridTemplateColumns: { fr: 1 }, gridTemplateRows: 'auto' };
/** The list scrolls after 8 rows (max-height 252). */
export const TRACK_ROWS_VISIBLE = 8;
/** 1rem = 16 px (same rule as the CSS variables import). */
const ROOT_PX = 16;

type Fr = { fr: number };
type MinMax = { minmax: [number | 'auto', number | Fr | 'auto'] };
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isFr = (v: unknown): v is Fr => isObj(v) && isNum(v.fr);
const isMinMax = (v: unknown): v is MinMax => isObj(v) && Array.isArray(v.minmax) && v.minmax.length === 2;

/** Stored track kind; unknown shape → undefined. */
export function trackKind(t: unknown): TrackKind | undefined {
  if (isNum(t)) return 'px';
  if (t === 'auto') return 'auto';
  if (isFr(t)) return 'fr';
  if (isMinMax(t)) return 'minmax';
  return undefined;
}

/** Track → CSS text (`200px`, `1fr`, `auto`, `minmax(120px, 1fr)`); unmappable → `?`. */
export const trackCss = (t: unknown): string => gridTrackCss(t) ?? '?';

/** Stored track list of axis `axis` (no template → empty). */
export const tracksOf = (n: Record<string, unknown>, axis: TrackAxis): GridTrack[] => (Array.isArray(n[axis]) ? (n[axis] as GridTrack[]) : []);

/** CSS preview line under the list (`1fr 200px minmax(120px, 1fr)`); empty → ''. */
export const templatePreview = (tracks: readonly unknown[]): string => tracks.map(trackCss).join(' ');

const round = (n: number, d = 2) => Math.round(n * 10 ** d) / 10 ** d;

/** One CSS size → px/fr/auto. A unitless number = `bare`. */
type Size = { px: number } | { fr: number } | { auto: true } | { bare: number };
function parseSize(raw: string): Size | undefined {
  const t = raw.trim().toLowerCase();
  if (t === 'auto') return { auto: true };
  const m = /^(-?(?:\d+\.?\d*|\.\d+))(px|fr|rem|em)?$/.exec(t);
  if (!m) return undefined;
  const n = Number(m[1]);
  if (!Number.isFinite(n)) return undefined;
  switch (m[2]) {
    case 'px':
      return { px: n };
    case 'fr':
      return { fr: n };
    case 'rem':
    case 'em':
      return { px: round(n * ROOT_PX) };
    default:
      return { bare: n };
  }
}

export type TrackParse = { track: GridTrack; note?: string } | { error: string };

const FR_ERROR = 'fr must be greater than 0.';
/** Negative px is clamped to 0 on commit (design e1lVR card c). */
const clampPx = (n: number) => Math.max(0, round(n));

/** minmax bound from text: min = px|auto (CSS forbids fr), max = px|fr|auto. */
function parseBound(raw: string, which: 'min' | 'max', bareAs: 'px' | 'fr'): { value: number | Fr | 'auto' } | { error: string } {
  const s = parseSize(raw);
  if (!s) return { error: `Type a number, ${which === 'min' ? 'px or auto' : 'px, fr or auto'}.` };
  if ('auto' in s) return { value: 'auto' };
  const fr = 'fr' in s ? s.fr : 'bare' in s && bareAs === 'fr' ? s.bare : undefined;
  if (fr !== undefined) {
    if (which === 'min') return { error: 'fr can’t be a minimum — use px or auto.' };
    if (!(fr > 0)) return { error: FR_ERROR };
    return { value: { fr: round(fr) } };
  }
  const px = 'px' in s ? s.px : (s as { bare: number }).bare;
  return { value: clampPx(px) };
}

/**
 * Value field text → track (design e1lVR card d "Type a unit to switch"): unitless number = the current kind
 * (`240` on px → 240, on fr → `{fr:240}`), `240px` → 240, `2fr` → `{fr:2}`, `auto`, `minmax(100px, 1fr)`,
 * `1.5rem` → 24. fr ≤ 0 → error; negative px clamped to 0; text that is not a number/unit → error (caller restores the value).
 */
export function parseTrackInput(text: string, current: GridTrack): TrackParse {
  const t = text.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!t) return { error: 'Type a size like 200px, 1fr, auto or minmax(120px, 1fr).' };
  const mm = /^minmax\((.+),(.+)\)$/.exec(t);
  if (mm) {
    const lo = parseBound(mm[1]!, 'min', 'px');
    if ('error' in lo) return lo;
    const hi = parseBound(mm[2]!, 'max', 'px');
    if ('error' in hi) return hi;
    return { track: { minmax: [lo.value as number | 'auto', hi.value] } };
  }
  const s = parseSize(t);
  if (!s) return { error: 'Not a size — use a number, px, fr, rem, auto or minmax(…).' };
  if ('auto' in s) return { track: 'auto' };
  const kind = trackKind(current);
  const asFr = 'fr' in s || ('bare' in s && kind === 'fr');
  const n = 'fr' in s ? s.fr : 'px' in s ? s.px : s.bare;
  if (asFr) return n > 0 ? { track: { fr: round(n) } } : { error: FR_ERROR };
  return n < 0 ? { track: 0, note: 'Clamped to 0.' } : { track: clampPx(n) };
}

/**
 * Replace a minmax bound (`side` 0 = min, 1 = max) from the min/max field text; a unitless number follows the current
 * bound kind (max `{fr}` → fr).
 */
export function parseMinMaxSide(text: string, current: GridTrack, side: 0 | 1): TrackParse {
  const cur: MinMax = isMinMax(current) ? current : { minmax: ['auto', { fr: 1 }] };
  const bound = parseBound(text, side === 0 ? 'min' : 'max', side === 1 && isFr(cur.minmax[1]) ? 'fr' : 'px');
  if ('error' in bound) return bound;
  const next: MinMax = { minmax: [...cur.minmax] as MinMax['minmax'] };
  next.minmax[side] = bound.value as never;
  return { track: next };
}

/**
 * Change the track kind (kind picker, design e1lVR card a): the number is kept where it fits; `1fr → px` does NOT use 1
 * but the measured track width (`renderedPx`, fallback 100). minmax from px/fr uses that value as a bound.
 */
export function switchKind(t: GridTrack, kind: TrackKind, renderedPx?: number): GridTrack {
  const cur = trackKind(t);
  if (cur === kind) return t;
  const measured = renderedPx !== undefined && Number.isFinite(renderedPx) && renderedPx >= 0 ? Math.round(renderedPx) : 100;
  switch (kind) {
    case 'auto':
      return 'auto';
    case 'px':
      if (isMinMax(t) && isNum(t.minmax[0])) return t.minmax[0];
      return measured;
    case 'fr':
      if (isMinMax(t) && isFr(t.minmax[1])) return { fr: t.minmax[1].fr };
      return { fr: 1 };
    case 'minmax':
      if (isNum(t)) return { minmax: [t, { fr: 1 }] };
      if (isFr(t)) return { minmax: ['auto', { fr: t.fr }] };
      return { minmax: ['auto', { fr: 1 }] };
  }
}

/** Warning (not error) for minmax min > max when both are px (design e1lVR card c). */
export function minMaxWarning(t: unknown): string | undefined {
  if (!isMinMax(t)) return undefined;
  const [lo, hi] = t.minmax;
  return isNum(lo) && isNum(hi) && lo > hi ? `Min is larger than max — the browser sizes this track at ${lo}px.` : undefined;
}

/**
 * ↑/↓ step of a value field: ±1, Shift ±10, Alt ±0.1 for fr. px clamped ≥ 0, fr ≥ 0.1 (fr must be > 0). `auto`/minmax
 * do not change (min/max fields have their own step through `stepBound`).
 */
export function stepTrack(t: GridTrack, dir: 1 | -1, mods: { shift?: boolean; alt?: boolean } = {}): GridTrack {
  if (isNum(t)) return clampPx(t + dir * (mods.shift ? 10 : 1));
  if (isFr(t)) return { fr: Math.max(0.1, round(t.fr + dir * (mods.alt ? 0.1 : mods.shift ? 10 : 1))) };
  return t;
}

export type TrackListPlan = { tracks: GridTrack[] | null } | { error: string };

/** Add a track at the end (`NEW_TRACK`); full (GRID_TRACKS_MAX) → error. */
export function addTrack(tracks: readonly GridTrack[], axis: TrackAxis): TrackListPlan {
  if (tracks.length >= GRID_TRACKS_MAX) return { error: `${GRID_TRACKS_MAX} tracks max` };
  return { tracks: [...tracks, structuredClone(NEW_TRACK[axis])] };
}

/**
 * Delete track `i`. Columns keep at least 1 (the last track cannot be removed); removing the last row → the row template
 * is cleared (`null`, "Auto" state).
 */
export function removeTrack(tracks: readonly GridTrack[], axis: TrackAxis, i: number): TrackListPlan {
  if (i < 0 || i >= tracks.length) return { error: 'No such track.' };
  if (tracks.length === 1) return axis === 'gridTemplateColumns' ? { error: 'A grid needs at least one column.' } : { tracks: null };
  return { tracks: tracks.filter((_, j) => j !== i) };
}

/** Replace track `i` with `t`. */
export const replaceTrack = (tracks: readonly GridTrack[], i: number, t: GridTrack): GridTrack[] => tracks.map((x, j) => (j === i ? t : x));

/** Op: write the whole axis array to every target (null = remove template). One `update` op per node = one commit. */
export function setTracksOps(targets: readonly DesignTarget[], axis: TrackAxis, tracks: readonly GridTrack[] | null): DocOp[] {
  if (tracks && (tracks.length < 1 || tracks.length > GRID_TRACKS_MAX)) return [];
  return opsFor(targets, () => ({ [axis]: tracks ? structuredClone([...tracks]) : null }));
}

/**
 * Axis list state for the selection: same on all targets → the list; different → mixed (design e1lVR card e: "Editing
 * applies one list to both") with the first target's list as the proposal.
 */
export function readTracks(targets: readonly DesignTarget[], axis: TrackAxis): { mixed: false; tracks: GridTrack[] } | { mixed: true; first: GridTrack[]; firstName: string } {
  const first = targets[0];
  if (!first) return { mixed: false, tracks: [] };
  const list = tracksOf(first.stored, axis);
  if (targets.some((t) => !sameValue(tracksOf(t.stored, axis), list))) return { mixed: true, first: list, firstName: first.name };
  return { mixed: false, tracks: list };
}

// ---------------------------------------------------------------------------
// Track bands on the canvas (design T1eNQ8 "Hovering a track row highlights its band")
// ---------------------------------------------------------------------------

/**
 * Computed track sizes from `getComputedStyle(el).gridTemplateColumns|Rows` (the browser returns a px list,
 * e.g. `"120px 200px 96.5px"`); a non-px value (no layout yet) → empty.
 */
export function computedTrackSizes(template: string): number[] {
  const parts = template.trim().split(/\s+/).filter(Boolean);
  const out: number[] = [];
  for (const p of parts) {
    const m = /^(-?\d*\.?\d+)px$/.exec(p);
    if (!m) return [];
    out.push(Number(m[1]));
  }
  return out;
}

/**
 * Bands of every track along the axis (content box local coordinates, unscaled CSS px): starting at `start`
 * (border + padding), tracks separated by `gap`.
 */
export function trackBands(sizes: readonly number[], gap: number, start: number): { offset: number; size: number }[] {
  let at = start;
  return sizes.map((size) => {
    const band = { offset: at, size };
    at += size + (Number.isFinite(gap) ? gap : 0);
    return band;
  });
}
