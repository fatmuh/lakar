// Reverse tables of the CSS mapping (AD-5, AD-15): CSS value (Chromium computed style, or the written value for grid
// tracks) → Lakar schema value. Used by the daemon's HTML paste importer; it sits next to `css.ts` so each mapping
// direction is written once. Pure: no IO, no DOM. Unmappable value → undefined (the caller
// reports it). Chromium computed format: colors `rgb()/rgba()`, lengths `px`, shadows "color x y blur spread".
import { ALIGN, JUSTIFY } from './css.js';
import { parseCssColor } from './css-vars.js';

const round = (n: number, d = 2): number => {
  const v = +n.toFixed(d);
  return Object.is(v, -0) ? 0 : v;
};

/** Split `s` at `sep` at the top level (outside parentheses and quotes). */
export function splitTopLevel(s: string, sep: ',' | ' '): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote = '';
  let cur = '';
  for (const ch of s) {
    if (quote) {
      if (ch === quote) quote = '';
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(') depth++;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    else if (depth === 0 && (sep === ' ' ? /\s/.test(ch) : ch === sep)) {
      out.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }
  out.push(cur.trim());
  // Space: empty tokens (repeated spaces) are dropped; comma: empty parts are kept (the caller rejects them).
  return sep === ' ' ? out.filter(Boolean) : out.length === 1 && out[0] === '' ? [] : out;
}

/** `Npx` length (or `0`) → px number; otherwise undefined. */
export function cssPx(v: string | undefined): number | undefined {
  if (v === undefined) return undefined;
  const m = /^(-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(px)?$/i.exec(v.trim());
  if (!m) return undefined;
  const n = Number(m[1]);
  if (!Number.isFinite(n) || (!m[2] && n !== 0)) return undefined;
  return round(n, 4);
}

/** CSS color → schema hex (`#RRGGBB`/`#RRGGBBAA`); `transparent` → `#00000000`; unmappable → undefined. */
export function cssColorHex(v: string | undefined): string | undefined {
  if (v === undefined) return undefined;
  const s = v.trim().toLowerCase();
  if (s === 'transparent') return '#00000000';
  return parseCssColor(s);
}

/** Hex with alpha 00 (invisible). */
export const isClearHex = (hex: string): boolean => /^#[0-9A-F]{6}00$/i.test(hex);

export type ShadowValue = { type?: 'inner'; x: number; y: number; blur: number; spread?: number; color: string };

function shadowList(v: string, withSpread: boolean): ShadowValue[] | undefined {
  const s = v.trim();
  if (s === 'none' || s === '') return [];
  const out: ShadowValue[] = [];
  for (const item of splitTopLevel(s, ',')) {
    const parts = splitTopLevel(item, ' ');
    let color: string | undefined;
    let inset = false;
    const lens: number[] = [];
    for (const p of parts) {
      if (p === 'inset') inset = true;
      else if (cssPx(p) !== undefined) lens.push(cssPx(p)!);
      else if (color === undefined && cssColorHex(p)) color = cssColorHex(p);
      else return undefined;
    }
    if (lens.length < 2 || lens.length > (withSpread ? 4 : 3) || (inset && !withSpread)) return undefined;
    const blur = lens[2] ?? 0;
    if (blur < 0) return undefined;
    const sh: ShadowValue = { x: lens[0]!, y: lens[1]!, blur, color: color ?? '#000000' };
    if (inset) sh.type = 'inner';
    if (withSpread && lens[3]) sh.spread = lens[3];
    if (!isClearHex(sh.color)) out.push(sh);
  }
  return out;
}

/** Computed `box-shadow` → schema shadows (same order; first on top). `none` → []; unmappable → undefined. */
export const boxShadowsFromCss = (v: string): ShadowValue[] | undefined => shadowList(v, true);

/** Computed `text-shadow` → schema drop shadows; unmappable → undefined. */
export const textShadowsFromCss = (v: string): ShadowValue[] | undefined => shadowList(v, false);

export type StopValue = { offset: number; color: string };
export type GradientFill = { type: 'linear'; angle: number; stops: StopValue[] } | { type: 'conic'; angle?: number; center?: [number, number]; stops: StopValue[] };

/** CSS gradient stops (`color [p%] [p%]`) → schema stops; missing positions are interpolated as in CSS. */
function parseStops(items: readonly string[]): StopValue[] | undefined {
  const raw: { color: string; at?: number }[] = [];
  for (const it of items) {
    const parts = splitTopLevel(it, ' ');
    const color = cssColorHex(parts[0]);
    if (!color) return undefined;
    const pos = parts.slice(1).map((p) => (/^-?\d*\.?\d+%$/.test(p) ? Number(p.slice(0, -1)) / 100 : NaN));
    if (pos.some((p) => !Number.isFinite(p))) return undefined;
    if (!pos.length) raw.push({ color });
    else for (const p of pos) raw.push({ color, at: p });
  }
  if (raw.length < 2) return undefined;
  if (raw[0]!.at === undefined) raw[0]!.at = 0;
  if (raw[raw.length - 1]!.at === undefined) raw[raw.length - 1]!.at = 1;
  // Monotonic positions (CSS: a position smaller than the previous one is raised), then fill the gaps evenly.
  let max = -Infinity;
  for (const r of raw) if (r.at !== undefined) r.at = max = Math.max(max, r.at);
  for (let i = 0; i < raw.length; i++) {
    if (raw[i]!.at !== undefined) continue;
    let j = i;
    while (raw[j]!.at === undefined) j++;
    const a = raw[i - 1]!.at!;
    const b = raw[j]!.at!;
    for (let k = i; k < j; k++) raw[k]!.at = a + ((b - a) * (k - i + 1)) / (j - i + 1);
  }
  if (raw.some((r) => r.at! < 0 || r.at! > 1)) return undefined;
  return raw.map((r) => ({ offset: round(r.at!, 4), color: r.color }));
}

/** CSS angle (`90deg`, `0.25turn`, `1.57rad`, `100grad`) → degrees. */
function angleDeg(s: string): number | undefined {
  const m = /^(-?\d*\.?\d+)(deg|turn|rad|grad)$/.exec(s.trim());
  if (!m) return undefined;
  const n = Number(m[1]);
  const k = m[2] === 'deg' ? 1 : m[2] === 'turn' ? 360 : m[2] === 'grad' ? 0.9 : 180 / Math.PI;
  return round(n * k, 4);
}

/** `to <side|corner>` direction → CSS angle; a corner depends on the box ratio (the 0%/100% lines pass through the box corners). */
function toDirection(words: string, box: { w: number; h: number }): number | undefined {
  const w = words.trim().split(/\s+/).sort().join(' ');
  const side: Record<string, number> = { top: 0, right: 90, bottom: 180, left: 270 };
  if (side[w] !== undefined) return side[w];
  const a = (Math.atan2(Math.max(box.h, 1e-9), Math.max(box.w, 1e-9)) * 180) / Math.PI;
  const corner: Record<string, number> = { 'right top': a, 'bottom right': 180 - a, 'bottom left': 180 + a, 'left top': 360 - a };
  return corner[w] !== undefined ? round(corner[w]!, 4) : undefined;
}

/** Position percentage (`50%`, `left`, `center`, …) → fraction 0..1. */
function positionFrac(s: string, axis: 'x' | 'y'): number | undefined {
  const k: Record<string, number> = axis === 'x' ? { left: 0, center: 0.5, right: 1 } : { top: 0, center: 0.5, bottom: 1 };
  if (k[s] !== undefined) return k[s];
  return /^-?\d*\.?\d+%$/.test(s) ? Number(s.slice(0, -1)) / 100 : undefined;
}

/**
 * One `background-image` gradient layer → schema fill: `linear-gradient` (angle or `to …`) and `conic-gradient`
 * (`from`, `at` percent). Radial/repeating/url → undefined (the caller reports or handles it).
 */
export function gradientFromCss(layer: string, box: { w: number; h: number }): GradientFill | undefined {
  const m = /^(linear|conic)-gradient\((.*)\)$/s.exec(layer.trim());
  if (!m) return undefined;
  const args = splitTopLevel(m[2]!, ',');
  if (m[1] === 'linear') {
    let angle = 180;
    const first = args[0] ?? '';
    if (first.startsWith('to ')) {
      const a = toDirection(first.slice(3), box);
      if (a === undefined) return undefined;
      angle = a;
      args.shift();
    } else if (angleDeg(first) !== undefined) {
      angle = angleDeg(first)!;
      args.shift();
    }
    const stops = parseStops(args);
    return stops ? { type: 'linear', angle, stops } : undefined;
  }
  const head = args[0] ?? '';
  let angle: number | undefined;
  let center: [number, number] | undefined;
  if (/^(from|at)\s/.test(head)) {
    const fm = /^(?:from\s+(\S+))?\s*(?:at\s+(\S+)(?:\s+(\S+))?)?$/.exec(head);
    if (!fm) return undefined;
    if (fm[1]) {
      angle = angleDeg(fm[1]);
      if (angle === undefined) return undefined;
    }
    if (fm[2]) {
      const x = positionFrac(fm[2], 'x');
      const y = positionFrac(fm[3] ?? 'center', 'y');
      if (x === undefined || y === undefined || x < 0 || x > 1 || y < 0 || y > 1) return undefined;
      center = [round(x, 4), round(y, 4)];
    }
    args.shift();
  }
  const stops = parseStops(args);
  if (!stops) return undefined;
  return { type: 'conic', ...(angle ? { angle } : {}), ...(center && (center[0] !== 0.5 || center[1] !== 0.5) ? { center } : {}), stops };
}

/**
 * Four computed `border-*-radius` corners (`8px`, `8px 4px`, `50%`) → schema radius (a number when equal, otherwise
 * `[tl, tr, br, bl]`). Percent is computed from the box; elliptical corners use the smaller axis (`lossy`).
 */
export function radiusFromCss(corners: readonly string[], box: { w: number; h: number }): { radius?: number | [number, number, number, number]; lossy: boolean } {
  let lossy = false;
  const px = (s: string, size: number) => (/^-?\d*\.?\d+%$/.test(s) ? (Number(s.slice(0, -1)) / 100) * size : cssPx(s));
  const vals = corners.map((c) => {
    const [a = '0px', b = a] = c.trim().split(/\s+/);
    const x = px(a, box.w);
    const y = px(b, box.h);
    if (x === undefined || y === undefined) {
      lossy = true;
      return 0;
    }
    if (Math.abs(x - y) > 0.5) lossy = true;
    return round(Math.max(0, Math.min(x, y)));
  });
  if (vals.length !== 4 || vals.every((v) => v === 0)) return { lossy };
  return { radius: vals.every((v) => v === vals[0]) ? vals[0]! : [vals[0]!, vals[1]!, vals[2]!, vals[3]!], lossy };
}

const invert = (m: Readonly<Record<string, string>>): Record<string, string> => Object.fromEntries(Object.entries(m).map(([k, v]) => [v, k]));

/** Computed `align-items` → schema `align` (inverse of `ALIGN`); `normal`/`stretch` → `stretch`. */
export function alignFromCss(v: string): string | undefined {
  const s = v.trim().replace(/^(safe|unsafe)\s+/, '');
  // `flow-start`/`flow-end`: Chromium computed serialization of `flex-start`/`flex-end` on align-self.
  const alias: Record<string, string> = { normal: 'stretch', start: 'start', 'self-start': 'start', 'flow-start': 'start', end: 'end', 'self-end': 'end', 'flow-end': 'end' };
  return invert(ALIGN)[s] ?? alias[s];
}

/** Computed `justify-content` → schema `justify` (inverse of `JUSTIFY`); `normal`/`start`/`left` → `start`. */
export function justifyFromCss(v: string): string | undefined {
  const s = v.trim().replace(/^(safe|unsafe)\s+/, '');
  const alias: Record<string, string> = { normal: 'start', start: 'start', left: 'start', 'flow-start': 'start', end: 'end', right: 'end', 'flow-end': 'end' };
  return invert(JUSTIFY)[s] ?? alias[s];
}

export type TrackValue = number | 'auto' | { fr: number } | { minmax: [number | 'auto', number | 'auto' | { fr: number }] };

/** One written track size (`120px`, `1fr`, `auto`, `0`). */
function trackSize(s: string): number | 'auto' | { fr: number } | undefined {
  if (s === 'auto') return 'auto';
  const fr = /^(\d*\.?\d+)fr$/.exec(s);
  if (fr) return Number(fr[1]) > 0 ? { fr: round(Number(fr[1]), 4) } : undefined;
  const px = cssPx(s);
  return px !== undefined && px >= 0 ? px : undefined;
}

/**
 * Written grid template (`repeat(3, 1fr)`, `200px minmax(0, 1fr) auto`) → schema tracks (reverse of `gridTemplateCss`).
 * Line names, `auto-fill`/`auto-fit`, percent, and other functions → undefined. At most `max` tracks.
 */
export function gridTemplateFromCss(v: string, max = 24): TrackValue[] | undefined {
  const s = v.trim();
  if (!s || s === 'none') return undefined;
  const out: TrackValue[] = [];
  const one = (tok: string): TrackValue | undefined => {
    const mm = /^minmax\((.*)\)$/.exec(tok);
    if (mm) {
      const [a, b, extra] = splitTopLevel(mm[1]!, ',');
      if (a === undefined || b === undefined || extra !== undefined) return undefined;
      const lo = trackSize(a);
      const hi = trackSize(b);
      if (lo === undefined || hi === undefined || typeof lo === 'object') return undefined;
      return { minmax: [lo, hi] };
    }
    return trackSize(tok);
  };
  for (const tok of splitTopLevel(s, ' ')) {
    const rep = /^repeat\((.*)\)$/.exec(tok);
    if (rep) {
      const [count, ...rest] = splitTopLevel(rep[1]!, ',');
      const n = /^\d+$/.test(count ?? '') ? Number(count) : NaN;
      if (!(n >= 1) || rest.length !== 1) return undefined;
      const inner = splitTopLevel(rest[0]!, ' ').map(one);
      if (inner.some((x) => x === undefined)) return undefined;
      // Check the limit before filling: `repeat(10000000, 1fr)` must not build millions of tracks.
      if (out.length + n * inner.length > max) return undefined;
      for (let i = 0; i < n; i++) out.push(...(inner as TrackValue[]));
    } else {
      const t = one(tok);
      if (t === undefined) return undefined;
      out.push(t);
    }
    if (out.length > max) return undefined;
  }
  return out.length ? out : undefined;
}

/** Computed template (used tracks, `258.6px 258.7px`) → px tracks; other than px → undefined. */
export function gridTracksFromPx(v: string, max = 24): number[] | undefined {
  const parts = splitTopLevel(v.trim(), ' ');
  if (!parts.length || parts.length > max) return undefined;
  const px = parts.map(cssPx);
  return px.every((x) => x !== undefined && x >= 0) ? (px as number[]).map((x) => round(x)) : undefined;
}

export type PlacementValue = { start?: number; end?: number; span?: number };

/** Computed `grid-*-start` + `grid-*-end` → schema placement (inverse of `gridLineCss`); `auto/auto` → {}; name → undefined. */
export function gridPlacementFromCss(start: string, end: string): PlacementValue | undefined {
  // Schema GridPlacement limits (line ±25, span ≤ 24); beyond that → undefined (the importer falls back to fixed position).
  const line = (s: string) => (/^-?\d+$/.test(s) && Number(s) !== 0 && Math.abs(Number(s)) <= 25 ? Number(s) : undefined);
  const span = (s: string) => {
    const m = /^span (\d+)$/.exec(s);
    return m && Number(m[1]) >= 1 && Number(m[1]) <= 24 ? Number(m[1]) : undefined;
  };
  const a = start.trim();
  const b = end.trim();
  const out: PlacementValue = {};
  if (a !== 'auto') {
    if (line(a) !== undefined) out.start = line(a)!;
    else if (span(a) !== undefined && b === 'auto') return { span: span(a)! };
    else return undefined;
  }
  if (b !== 'auto') {
    if (line(b) !== undefined) out.end = line(b)!;
    else if (span(b) !== undefined) out.span = span(b)!;
    else return undefined;
  }
  return out;
}

/** `mix-blend-mode` values with a schema `blend` equivalent (same CSS names). */
export const BLEND_MODES = [
  'normal',
  'multiply',
  'screen',
  'overlay',
  'darken',
  'lighten',
  'color-dodge',
  'color-burn',
  'hard-light',
  'soft-light',
  'difference',
  'exclusion',
  'hue',
  'saturation',
  'color',
  'luminosity',
] as const;

export const blendFromCss = (v: string): string | undefined => ((BLEND_MODES as readonly string[]).includes(v.trim()) ? v.trim() : undefined);

/** `filter`/`backdrop-filter` → schema blur (2σ, reverse of `effectDecls`); `none` → 0; other functions → undefined. */
export function blurFromFilterCss(v: string): number | undefined {
  const s = v.trim();
  if (s === 'none' || s === '') return 0;
  const m = /^blur\(([^)]*)\)$/.exec(s);
  const px = m ? cssPx(m[1]) : undefined;
  return px !== undefined && px >= 0 ? round(px * 2, 4) : undefined;
}

/** Computed `transform` → rotation in degrees (pure rotation matrix without translation/scale); `none` → 0; others undefined. */
export function rotationFromTransformCss(v: string): number | undefined {
  const s = v.trim();
  if (s === 'none') return 0;
  const m = /^matrix\(([^)]*)\)$/.exec(s);
  if (!m) return undefined;
  const n = m[1]!.split(',').map((x) => Number(x.trim()));
  if (n.length !== 6 || n.some((x) => !Number.isFinite(x))) return undefined;
  const [a, b, c, d, e, f] = n as [number, number, number, number, number, number];
  const eps = 1e-4;
  if (Math.abs(a - d) > eps || Math.abs(b + c) > eps || Math.abs(a * a + b * b - 1) > 1e-3 || Math.abs(e) > eps || Math.abs(f) > eps) return undefined;
  return round((Math.atan2(b, a) * 180) / Math.PI, 2);
}

/** Computed `font-weight` (1..1000) → nearest multiple of 100 (100..900). */
export function fontWeightFromCss(v: string): number | undefined {
  const n = Number(v.trim());
  if (!Number.isFinite(n) || n < 1 || n > 1000) return undefined;
  return Math.min(900, Math.max(100, Math.round(n / 100) * 100));
}

/** `letter-spacing` px → fraction of the font size (reverse of `letterSpacingCss`); `normal`/0 → undefined. */
export function letterSpacingFromCss(v: string, size: number): number | undefined {
  const px = cssPx(v);
  return px && size > 0 ? round(px / size, 4) : undefined;
}

/** Computed `line-height` px → schema lineHeight (inverse of `lineHeightCss`); `normal` → undefined. */
export function lineHeightFromCss(v: string): number | undefined {
  const px = cssPx(v);
  return px !== undefined && px > 0 ? round(px, 2) : undefined;
}

/** Computed `text-align` → schema text align; `start`/`left` → undefined (default). */
export function textAlignFromCss(v: string): 'center' | 'right' | 'justify' | undefined {
  const s = v.trim();
  if (s === 'center' || s === '-webkit-center') return 'center';
  if (s === 'right' || s === 'end' || s === '-webkit-right') return 'right';
  if (s === 'justify') return 'justify';
  return undefined;
}

// ---------------------------------------------------------------------------
// v26 properties: full gradients, layer placement, filters, clip shapes, masks and transforms. Used by the web page
// importer; plain HTML paste keeps using `gradientFromCss` above.
// ---------------------------------------------------------------------------

type Box = { w: number; h: number };
/** Length relative to a box: number = px, `{pct}` = fraction of the box. */
export type BoxLengthValue = number | { pct: number };
export type PlacementFill = { size?: [BoxLengthValue | 'auto', BoxLengthValue | 'auto']; position?: [BoxLengthValue, BoxLengthValue]; repeat?: 'both' | 'x' | 'y' | 'none' };
type GradientExtra = { repeating?: true; space?: 'oklab' | 'oklch' | 'srgb-linear'; stops: StopValue[] };
export type FullGradientFill =
  | ({ type: 'linear'; angle: number } & GradientExtra)
  | ({ type: 'radial'; center?: [number, number]; radius: [number, number] } & GradientExtra)
  | ({ type: 'conic'; angle?: number; center?: [number, number] } & GradientExtra);

const pctOf = (s: string): number | undefined => (/^-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?%$/i.test(s) ? Number(s.slice(0, -1)) / 100 : undefined);

/** `px`, `%` or `calc(p% ± npx)` → percent and px parts; anything else undefined. */
function lengthParts(s: string): { pct: number; px: number } | undefined {
  const v = s.trim();
  const p = pctOf(v);
  if (p !== undefined) return { pct: p, px: 0 };
  const px = cssPx(v);
  if (px !== undefined) return { pct: 0, px };
  const m = /^calc\(\s*(-?[\d.]+(?:e[+-]?\d+)?)(%|px)\s*([+-])\s*(-?[\d.]+(?:e[+-]?\d+)?)(%|px)\s*\)$/i.exec(v);
  if (!m || m[2] === m[5]) return undefined;
  const a = Number(m[1]);
  const b = Number(m[4]) * (m[3] === '-' ? -1 : 1);
  return m[2] === '%' ? { pct: a / 100, px: b } : { pct: b / 100, px: a };
}

/** CSS length → px against `size`. */
function lengthPx(s: string, size: number): number | undefined {
  const p = lengthParts(s);
  return p && p.pct * size + p.px;
}

/** CSS length → `BoxLength`; mixed percent+px resolves to px using `size`. */
export function boxLengthFromCss(s: string, size: number): BoxLengthValue | undefined {
  const p = lengthParts(s);
  if (!p) return undefined;
  if (!p.pct) return round(p.px, 3);
  return p.px ? round(p.pct * size + p.px, 3) : { pct: round(p.pct, 5) };
}

/** Position (`50% 20px`, `right 10px bottom 0px`, `center`) → two plain CSS lengths. */
function positionPair(v: string): [string, string] | undefined {
  const t = splitTopLevel(v.trim(), ' ');
  const word: Record<string, string> = { left: '0%', top: '0%', center: '50%', right: '100%', bottom: '100%' };
  const from = (side: string, off: string): string | undefined => {
    if (side === 'left' || side === 'top') return off;
    const p = lengthParts(off);
    return p && `calc(${(1 - p.pct) * 100}% + ${-p.px}px)`;
  };
  if (t.length === 1) return /^(top|bottom)$/.test(t[0]!) ? ['50%', word[t[0]!]!] : [word[t[0]!] ?? t[0]!, '50%'];
  if (t.length === 2) {
    const flip = /^(top|bottom)$/.test(t[0]!) || /^(left|right)$/.test(t[1]!);
    const [a, b] = flip ? [t[1]!, t[0]!] : [t[0]!, t[1]!];
    return [word[a] ?? a, word[b] ?? b];
  }
  if (t.length === 4) {
    const a = from(t[0]!, t[1]!);
    const b = from(t[2]!, t[3]!);
    if (!a || !b) return undefined;
    return /^(top|bottom)$/.test(t[0]!) ? [b, a] : [a, b];
  }
  return undefined;
}

/** Schema limit for stops (`ColorStop.offset`). */
const OFFSET_MAX = 100;
/** Most stops per gradient that are still practical to edit. */
const STOPS_MAX = 64;

/**
 * Gradient stops at %, px or angle positions (`unit` = gradient line length in that unit), including outside 0–1.
 * Color hints (`red, 30%, blue`) become a middle stop. Unmappable → undefined.
 */
function fullStops(items: readonly string[], at: (pos: string) => number | undefined): StopValue[] | undefined {
  const raw: { color?: string; at?: number }[] = [];
  for (const it of items) {
    const parts = splitTopLevel(it, ' ');
    const color = cssColorHex(parts[0]);
    const pos = (color ? parts.slice(1) : parts).map(at);
    if (pos.some((p) => p === undefined || !Number.isFinite(p)) || (!color && pos.length !== 1)) return undefined;
    if (!pos.length) raw.push({ color: color! });
    else for (const p of pos) raw.push({ ...(color ? { color } : {}), at: p! });
  }
  if (raw.length < 2 || raw.length > STOPS_MAX || !raw[0]!.color || !raw[raw.length - 1]!.color) return undefined;
  raw[0]!.at ??= 0;
  raw[raw.length - 1]!.at ??= 1;
  let max = -Infinity;
  for (const r of raw) if (r.at !== undefined) r.at = max = Math.max(max, r.at);
  for (let i = 0; i < raw.length; i++) {
    if (raw[i]!.at !== undefined) continue;
    let j = i;
    while (raw[j]!.at === undefined) j++;
    const [a, b] = [raw[i - 1]!.at!, raw[j]!.at!];
    for (let k = i; k < j; k++) raw[k]!.at = a + ((b - a) * (k - i + 1)) / (j - i + 1);
  }
  const mix = (a: string, b: string) => {
    const ch = (h: string) => [1, 3, 5, 7].map((i) => (h.length > i ? Number.parseInt(h.slice(i, i + 2), 16) : 255));
    const [p, q] = [ch(a), ch(b)];
    const hex = p.map((v, i) => Math.round((v + q[i]!) / 2).toString(16).padStart(2, '0').toUpperCase());
    return `#${hex.slice(0, 3).join('')}${hex[3] === 'FF' ? '' : hex[3]}`;
  };
  const out: StopValue[] = [];
  for (const [i, r] of raw.entries()) {
    const color = r.color ?? (raw[i - 1]?.color && raw[i + 1]?.color ? mix(raw[i - 1]!.color!, raw[i + 1]!.color!) : undefined);
    if (!color || Math.abs(r.at!) > OFFSET_MAX) return undefined;
    out.push({ offset: round(r.at!, 5), color });
  }
  return out;
}

/** Radial gradient radii in px: size keyword or lengths; `circle` uses one radius. */
function radialRadius(size: readonly string[], circle: boolean, c: { x: number; y: number }, box: Box): [number, number] | undefined {
  const dx = [Math.abs(c.x), Math.abs(box.w - c.x)];
  const dy = [Math.abs(c.y), Math.abs(box.h - c.y)];
  const word = size[0] ?? 'farthest-corner';
  if (/^(closest|farthest)-(side|corner)$/.test(word)) {
    const pick = word.startsWith('closest') ? Math.min : Math.max;
    const [rx, ry] = [pick(...dx), pick(...dy)];
    if (word.endsWith('side')) return circle ? [pick(rx, ry), pick(rx, ry)] : [rx, ry];
    if (circle) {
      const r = pick(...dx.flatMap((x) => dy.map((y) => Math.hypot(x, y))));
      return [r, r];
    }
    // Ellipses to a corner keep the `*-side` ratio, scaled by √2.
    return [rx * Math.SQRT2, ry * Math.SQRT2];
  }
  const rx = lengthPx(word, box.w);
  const ry = size[1] !== undefined ? lengthPx(size[1], box.h) : rx;
  return rx === undefined || ry === undefined || rx < 0 || ry < 0 ? undefined : [rx, ry];
}

/** Any single CSS gradient layer (`repeating-`, px, outside 0–100%, `in oklab`) → v26 fill. `box` = its tile box. */
export function fullGradientFromCss(layer: string, box: Box): FullGradientFill | undefined {
  const m = /^(?:-webkit-)?(repeating-)?(linear|radial|conic)-gradient\((.*)\)$/s.exec(layer.trim());
  if (!m || layer.trim().startsWith('-webkit-') || !(box.w > 0) || !(box.h > 0)) return undefined;
  const args = splitTopLevel(m[3]!, ',');
  let head = '';
  if (args[0] !== undefined && !cssColorHex(splitTopLevel(args[0], ' ')[0])) head = args.shift()!;
  const spaceWord = /(?:^|\s)in\s+([a-z0-9-]+)(?:\s+(?:shorter|longer|increasing|decreasing)\s+hue)?/.exec(head);
  if (spaceWord) head = head.replace(spaceWord[0], ' ').trim();
  const spaces: Record<string, FullGradientFill['space']> = { oklab: 'oklab', lab: 'oklab', oklch: 'oklch', lch: 'oklch', 'srgb-linear': 'srgb-linear' };
  const space = spaceWord ? spaces[spaceWord[1]!] : undefined;
  const extra = (stops: StopValue[]): GradientExtra => ({ stops, ...(m[1] ? { repeating: true as const } : {}), ...(space ? { space } : {}) });
  const centerOf = (at: string | undefined): { x: number; y: number } | undefined => {
    const pair = positionPair(at ?? 'center');
    const x = pair && lengthPx(pair[0], box.w);
    const y = pair && lengthPx(pair[1], box.h);
    return x === undefined || y === undefined ? undefined : { x, y };
  };
  const frac = (c: { x: number; y: number }): { center?: [number, number] } => {
    const v: [number, number] = [round(c.x / box.w, 5), round(c.y / box.h, 5)];
    return v[0] === 0.5 && v[1] === 0.5 ? {} : { center: v };
  };
  if (m[2] === 'linear') {
    const angle = !head ? 180 : head.startsWith('to ') ? toDirection(head.slice(3), box) : head === '0' ? 0 : angleDeg(head);
    if (angle === undefined) return undefined;
    const rad = (angle * Math.PI) / 180;
    const length = Math.abs(box.w * Math.sin(rad)) + Math.abs(box.h * Math.cos(rad));
    const stops = fullStops(args, (p) => (length > 0 ? lengthPx(p, length)! / length : undefined));
    return stops && { type: 'linear', angle, ...extra(stops) };
  }
  const [shape = '', at] = head.split(/(?:^|\s)at\s+/) as [string, string | undefined];
  const center = centerOf(at);
  if (!center) return undefined;
  if (m[2] === 'radial') {
    const words = splitTopLevel(shape, ' ');
    const size = words.filter((w) => w !== 'circle' && w !== 'ellipse');
    const circle = words.includes('circle') || (!words.includes('ellipse') && size.length === 1 && !/^(closest|farthest)/.test(size[0]!));
    const r = radialRadius(size, circle, center, box);
    if (!r) return undefined;
    const [rx, ry] = [Math.max(r[0], 0.01), Math.max(r[1], 0.01)];
    const stops = fullStops(args, (p) => lengthPx(p, rx)! / rx);
    return stops && { type: 'radial', ...frac(center), radius: [Math.max(1e-5, round(rx / box.w, 5)), Math.max(1e-5, round(ry / box.h, 5))], ...extra(stops) };
  }
  const from = /^from\s+(\S+)$/.exec(shape.trim());
  const angle = from ? (from[1] === '0' ? 0 : angleDeg(from[1]!)) : shape.trim() ? undefined : 0;
  if (angle === undefined) return undefined;
  const stops = fullStops(args, (p) => pctOf(p) ?? (p === '0' || p === '0px' ? 0 : angleDeg(p) !== undefined ? angleDeg(p)! / 360 : undefined));
  return stops && { type: 'conic', ...(angle ? { angle } : {}), ...frac(center), ...extra(stops) };
}

/**
 * `background-size`/`-position`/`-repeat` (or the mask pair) of one layer → `placement`. Only values that differ from
 * the CSS initial ones (auto, 0% 0%, repeat) are written. `cover`/`contain` leave `size` unset (that is `fit`).
 * `natural` is the picture's own size; without it (gradients) `auto` is the whole box. Unmappable → undefined.
 */
export function placementFromCss(size: string, position: string, repeat: string, box: Box, natural?: Box): PlacementFill | undefined {
  const out: PlacementFill = {};
  const s = splitTopLevel(size.trim() || 'auto', ' ');
  let tile = natural ?? box;
  if (!/^(cover|contain)$/.test(s[0]!)) {
    const [w, h] = [s[0]!, s[1] ?? 'auto'].map((v, i) => (v === 'auto' ? ('auto' as const) : boxLengthFromCss(v, i ? box.h : box.w)));
    if (w === undefined || h === undefined) return undefined;
    if (w !== 'auto' || h !== 'auto') out.size = [w, h];
    const px = (v: BoxLengthValue | 'auto', n: number) => (v === 'auto' ? undefined : typeof v === 'number' ? v : v.pct * n);
    const [tw, th] = [px(w, box.w), px(h, box.h)];
    const ratio = natural && natural.h > 0 ? natural.w / natural.h : undefined;
    tile = { w: tw ?? (th !== undefined && ratio ? th * ratio : tile.w), h: th ?? (tw !== undefined && ratio ? tw / ratio : tile.h) };
  } else if (natural && natural.w > 0 && natural.h > 0) {
    const k = Math[s[0] === 'cover' ? 'max' : 'min'](box.w / natural.w, box.h / natural.h);
    tile = { w: natural.w * k, h: natural.h * k };
  }
  const pair = positionPair(position.trim() || '0% 0%');
  // A percentage counts the space the tile leaves free.
  const x = pair && boxLengthFromCss(pair[0], box.w - tile.w);
  const y = pair && boxLengthFromCss(pair[1], box.h - tile.h);
  if (x === undefined || y === undefined) return undefined;
  const zero = (v: BoxLengthValue) => v === 0 || (typeof v === 'object' && v.pct === 0);
  if (!zero(x) || !zero(y)) out.position = [x, y];
  const r = splitTopLevel(repeat.trim() || 'repeat', ' ');
  const [rx, ry] = r[0] === 'repeat-x' ? [true, false] : r[0] === 'repeat-y' ? [false, true] : [r[0] !== 'no-repeat', (r[1] ?? r[0]) !== 'no-repeat'];
  out.repeat = rx && ry ? 'both' : rx ? 'x' : ry ? 'y' : 'none';
  return out;
}

export type FilterValue =
  | { type: 'brightness' | 'contrast' | 'saturate' | 'grayscale' | 'sepia' | 'invert' | 'opacity' | 'hueRotate' | 'blur'; value: number }
  | { type: 'dropShadow'; x: number; y: number; blur: number; color: string };

/**
 * `filter`/`backdrop-filter` → node `blur` (2σ, when it comes first) plus the filter list. Functions without effect are
 * dropped. `url()` or an unknown function → undefined.
 */
export function filtersFromCss(v: string, max = 8): { blur?: number; filters: FilterValue[] } | undefined {
  const s = v.trim();
  if (!s || s === 'none') return { filters: [] };
  const out: { blur?: number; filters: FilterValue[] } = { filters: [] };
  for (const fn of splitTopLevel(s, ' ')) {
    const m = /^([a-z-]+)\((.*)\)$/s.exec(fn);
    if (!m) return undefined;
    const arg = m[2]!.trim();
    if (m[1] === 'blur') {
      const px = arg ? cssPx(arg) : 0;
      if (px === undefined || px < 0) return undefined;
      if (!px) continue;
      if (!out.filters.length && out.blur === undefined) out.blur = round(px * 2, 4);
      else out.filters.push({ type: 'blur', value: px });
    } else if (m[1] === 'drop-shadow') {
      const sh = shadowList(arg, false);
      if (!sh) return undefined;
      for (const x of sh) out.filters.push({ type: 'dropShadow', x: x.x, y: x.y, blur: x.blur, color: x.color });
    } else if (m[1] === 'hue-rotate') {
      const a = !arg || arg === '0' ? 0 : angleDeg(arg);
      if (a === undefined) return undefined;
      if (a % 360) out.filters.push({ type: 'hueRotate', value: a });
    } else if (/^(brightness|contrast|saturate|grayscale|sepia|invert|opacity)$/.test(m[1]!)) {
      const n = arg ? (pctOf(arg) ?? Number(arg)) : 1;
      if (!Number.isFinite(n) || n < 0) return undefined;
      const idle = /^(grayscale|sepia|invert)$/.test(m[1]!) ? 0 : 1;
      if (n !== idle) out.filters.push({ type: m[1] as 'brightness', value: round(Math.min(n, 100), 4) });
    } else return undefined;
  }
  return out.filters.length > max ? undefined : out;
}

export type ClipPathValue =
  | { type: 'inset'; top: BoxLengthValue; right: BoxLengthValue; bottom: BoxLengthValue; left: BoxLengthValue; radius?: number | [number, number, number, number] }
  | { type: 'ellipse'; radius: [BoxLengthValue, BoxLengthValue]; center?: [BoxLengthValue, BoxLengthValue] }
  | { type: 'polygon'; points: [BoxLengthValue, BoxLengthValue][]; rule?: 'evenodd' }
  | { type: 'path'; d: string; rule?: 'evenodd' };

/** Basic-shape `clip-path` → schema `clipPath`; `url()`/`shape()` → undefined. The caller handles `none`. */
export function clipPathFromCss(v: string, box: Box): ClipPathValue | undefined {
  const s = v.trim().replace(/\s+(?:border|padding|content|margin|fill|stroke|view)-box$/, '');
  const m = /^([a-z]+)\((.*)\)$/s.exec(s);
  if (!m) return undefined;
  const body = m[2]!.trim();
  const len = (t: string, size: number) => boxLengthFromCss(t, size);
  const pairOf = (at: string): [BoxLengthValue, BoxLengthValue] | undefined => {
    const p = positionPair(at);
    const x = p && len(p[0], box.w);
    const y = p && len(p[1], box.h);
    return x === undefined || y === undefined ? undefined : [x, y];
  };
  switch (m[1]) {
    case 'inset': {
      const [edges = '', round_] = body.split(/\s*\bround\s+/) as [string, string | undefined];
      const e = splitTopLevel(edges, ' ');
      const [t, r = t, b = t, l = r] = e as [string, string?, string?, string?];
      const [top, right, bottom, left] = [len(t, box.h), len(r!, box.w), len(b!, box.h), len(l!, box.w)];
      if (top === undefined || right === undefined || bottom === undefined || left === undefined) return undefined;
      let radius: number | [number, number, number, number] | undefined;
      if (round_) {
        const c = splitTopLevel(round_.split('/')[0]!, ' ');
        const [a, bb = a, cc = a, d = bb] = c as [string, string?, string?, string?];
        radius = radiusFromCss([a, bb!, cc!, d!], box).radius;
      }
      return { type: 'inset', top, right, bottom, left, ...(radius !== undefined ? { radius } : {}) };
    }
    case 'circle':
    case 'ellipse': {
      const [size = '', at] = body.split(/(?:^|\s)at\s+/) as [string, string | undefined];
      const center = pairOf(at ?? 'center');
      if (!center) return undefined;
      const abs = (b: BoxLengthValue, n: number) => (typeof b === 'number' ? b : b.pct * n);
      const c = { x: abs(center[0], box.w), y: abs(center[1], box.h) };
      const words = splitTopLevel(size, ' ');
      let radius: [BoxLengthValue, BoxLengthValue] | undefined;
      if (m[1] === 'circle') {
        // Percent in circle() resolves against the box diagonal / √2.
        const word = words[0] ?? 'closest-side';
        const r = /^(closest|farthest)-side$/.test(word) ? radialRadius([word], true, c, box)?.[0] : lengthPx(word, Math.hypot(box.w, box.h) / Math.SQRT2);
        if (r !== undefined) radius = [round(r, 3), round(r, 3)];
      } else {
        const one = (word: string, axis: 0 | 1) => {
          if (/^(closest|farthest)-side$/.test(word)) return round(radialRadius([word], false, c, box)![axis], 3);
          return len(word, axis ? box.h : box.w);
        };
        const a = one(words[0] ?? 'closest-side', 0);
        const b = one(words[1] ?? words[0] ?? 'closest-side', 1);
        if (a !== undefined && b !== undefined) radius = [a, b];
      }
      if (!radius) return undefined;
      const mid = center.every((x) => typeof x === 'object' && x.pct === 0.5);
      return { type: 'ellipse', radius, ...(mid ? {} : { center }) };
    }
    case 'polygon': {
      const items = splitTopLevel(body, ',');
      const rule = /^(nonzero|evenodd)$/.test(items[0] ?? '') ? items.shift() : undefined;
      const points: [BoxLengthValue, BoxLengthValue][] = [];
      for (const it of items) {
        const [a, b, more] = splitTopLevel(it, ' ');
        const x = a === undefined ? undefined : len(a, box.w);
        const y = b === undefined ? undefined : len(b, box.h);
        if (x === undefined || y === undefined || more !== undefined) return undefined;
        points.push([x, y]);
      }
      return points.length < 3 || points.length > 400 ? undefined : { type: 'polygon', points, ...(rule === 'evenodd' ? { rule } : {}) };
    }
    case 'path': {
      const p = /^(?:(nonzero|evenodd)\s*,\s*)?(["'])(.*)\2$/s.exec(body);
      const d = p?.[3]?.trim();
      if (!d || d.length > 20_000 || !/^[MmLlHhVvCcSsQqTtAaZz0-9eE+\-.,\s]+$/.test(d)) return undefined;
      return { type: 'path', d, ...(p![1] === 'evenodd' ? { rule: 'evenodd' as const } : {}) };
    }
    default:
      return undefined;
  }
}

/** Mask properties of one element (computed values). */
export type MaskCss = { image: string; size?: string; position?: string; repeat?: string; composite?: string };
export type MaskValue<I> = { layers: (FullGradientFill & { placement?: PlacementFill } | I)[]; composite?: 'intersect' | 'subtract' | 'exclude' };

/** `mask-*` → schema mask. `url()` layers go to `image` (the caller owns assets). Unmappable → undefined. */
export function maskFromCss<I>(css: MaskCss, box: Box, image: (layer: string, size: string, position: string, repeat: string) => I | undefined, max = 8): MaskValue<I> | undefined {
  const layers = splitTopLevel(css.image, ',');
  const list = (v: string | undefined, initial: string) => splitTopLevel(v || initial, ',');
  const [sizes, positions, repeats, modes] = [list(css.size, 'auto'), list(css.position, '0% 0%'), list(css.repeat, 'repeat'), list(css.composite, 'add')];
  const at = (l: readonly string[], i: number) => l[i % l.length]!;
  // A `none` layer at the bottom is empty: it changes nothing, except that an intersection with it is empty too.
  while (layers.length > 1 && layers.at(-1) === 'none' && at(modes, layers.length - 2) !== 'intersect') layers.pop();
  if (!layers.length || layers.length > max) return undefined;
  // The schema stores a single composite mode; `add` is the default.
  const ops = new Set(layers.slice(0, -1).map((_l, i) => at(modes, i)));
  if (ops.size > 1) return undefined;
  const out: MaskValue<I>['layers'] = [];
  for (const [i, layer] of layers.entries()) {
    const [size, position, repeat] = [at(sizes, i), at(positions, i), at(repeats, i)];
    if (/^url\(/.test(layer)) {
      const own = image(layer, size, position, repeat);
      if (!own) return undefined;
      out.push(own);
      continue;
    }
    const g = placedGradientFromCss(layer, size, position, repeat, box);
    if (!g) return undefined;
    out.push(g);
  }
  const composite = [...ops][0];
  return { layers: out, ...(composite === 'intersect' || composite === 'subtract' || composite === 'exclude' ? { composite } : {}) };
}

/** A gradient with its tile: px and angles resolve against the tile; `placement` only when the tile ≠ the box. */
export function placedGradientFromCss(layer: string, size: string, position: string, repeat: string, box: Box): (FullGradientFill & { placement?: PlacementFill }) | undefined {
  const placement = placementFromCss(size, position, repeat, box);
  if (!placement) return undefined;
  const px = (v: BoxLengthValue | 'auto' | undefined, n: number) => (v === undefined || v === 'auto' ? n : typeof v === 'number' ? v : v.pct * n);
  const tile = { w: px(placement.size?.[0], box.w), h: px(placement.size?.[1], box.h) };
  const g = fullGradientFromCss(layer, tile);
  if (!g) return undefined;
  const full = Math.abs(tile.w - box.w) < 0.01 && Math.abs(tile.h - box.h) < 0.01;
  // Tile as large as the box: percent positions have no effect, px offsets do.
  const moved = placement.position?.some((p) => typeof p === 'number' && p !== 0);
  return full && !moved ? g : { ...g, placement };
}

export type TransformValue = { matrix: number[]; origin?: [BoxLengthValue, BoxLengthValue] };
export type TransformParts = { /** Pure translation (px), already part of the element box. */ move?: [number, number]; rotation?: number; transform?: TransformValue };

/**
 * Computed `transform` (`matrix()`/`matrix3d()`) + `transform-origin` → schema parts: pure rotation around the centre →
 * `rotation`; otherwise the matrix without its 2D translation, which is returned in `move`. `none` → {}; other → undefined.
 */
export function transformFromCss(v: string, origin: string | undefined, box: Box): TransformParts | undefined {
  const s = v.trim();
  if (!s || s === 'none') return {};
  const m = /^matrix(3d)?\(([^)]*)\)$/.exec(s);
  const n = m?.[2]!.split(',').map((x) => Number(x.trim()));
  if (!m || !n || n.length !== (m[1] ? 16 : 6) || n.some((x) => !Number.isFinite(x))) return undefined;
  const [ox, oy] = splitTopLevel(origin ?? '50% 50%', ' ').map((p, i) => lengthPx(p, i ? box.h : box.w));
  if (ox === undefined || oy === undefined) return undefined;
  const centered = Math.abs(ox - box.w / 2) < 0.51 && Math.abs(oy - box.h / 2) < 0.51;
  const at: { origin?: [BoxLengthValue, BoxLengthValue] } = centered ? {} : { origin: [round(ox, 3), round(oy, 3)] };
  if (m[1]) return { transform: { matrix: n.map((x) => round(x, 8)), ...at } };
  const [a, b, c, d, e, f] = n as [number, number, number, number, number, number];
  const near = (x: number, y: number) => Math.abs(x - y) < 1e-4;
  const move: { move?: [number, number] } = near(e, 0) && near(f, 0) ? {} : { move: [round(e, 3), round(f, 3)] };
  if (near(a, 1) && near(d, 1) && near(b, 0) && near(c, 0)) return move;
  if (centered && near(a, d) && near(b, -c) && Math.abs(a * a + b * b - 1) < 1e-3) return { ...move, rotation: round((Math.atan2(b, a) * 180) / Math.PI, 2) };
  return { ...move, transform: { matrix: [round(a, 6), round(b, 6), round(c, 6), round(d, 6), 0, 0], ...at } };
}

/** `font-feature-settings`/`font-variation-settings` → `{tag: value}`; `normal` → undefined. `skip` = axes that have their own property. */
export function fontSettingsFromCss(v: string | undefined, skip: readonly string[] = []): Record<string, number> | undefined {
  if (!v || v.trim() === 'normal') return undefined;
  const out: Record<string, number> = {};
  for (const it of splitTopLevel(v, ',').slice(0, 32)) {
    const m = /^["']([\x21-\x7e]{4})["'](?:\s+(\S+))?$/.exec(it.trim());
    if (!m || skip.includes(m[1]!)) continue;
    const n = m[2] === undefined || m[2] === 'on' ? 1 : m[2] === 'off' ? 0 : Number(m[2]);
    if (Number.isFinite(n)) out[m[1]!] = n;
  }
  return Object.keys(out).length ? out : undefined;
}
