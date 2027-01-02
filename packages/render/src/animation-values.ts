// Typed animation values at one point in time: CSS easing and per-property interpolation. Used by the poster pose
// (SVG/export) and by the keyframes compiler (to fill steps that leave a property out). Pure, no DOM.
import type { AnimationEasing, KeyframeProps, KeyframeStep } from '@lakar/schema';

export const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

function cubicBezier(p1: number, p2: number, p3: number, p4: number, x: number): number {
  // A few Newton steps, then bisection; enough for the standard CSS easings.
  const cx = 3 * p1, bx = 3 * (p3 - p1) - cx, ax = 1 - cx - bx;
  const cy = 3 * p2, by = 3 * (p4 - p2) - cy, ay = 1 - cy - by;
  const fx = (t: number) => ((ax * t + bx) * t + cx) * t;
  const fy = (t: number) => ((ay * t + by) * t + cy) * t;
  let t = clamp01(x);
  for (let i = 0; i < 6; i++) {
    const err = fx(t) - x;
    const der = (3 * ax * t + 2 * bx) * t + cx;
    if (Math.abs(err) < 1e-5 || Math.abs(der) < 1e-5) break;
    t = clamp01(t - err / der);
  }
  let lo = 0, hi = 1;
  for (let i = 0; i < 24 && Math.abs(fx(t) - x) > 1e-5; i++) {
    if (fx(t) < x) lo = t; else hi = t;
    t = (lo + hi) / 2;
  }
  return fy(t);
}

/** Control points of the named easings. */
export const NAMED_BEZIER: Readonly<Record<string, readonly [number, number, number, number]>> = {
  easeIn: [0.42, 0, 1, 1],
  easeOut: [0, 0, 0.58, 1],
  easeInOut: [0.42, 0, 0.58, 1],
  easeInBack: [0.36, 0, 0.66, -0.56],
  easeOutBack: [0.34, 1.56, 0.64, 1],
  easeInOutBack: [0.68, -0.6, 0.32, 1.6],
};

export function easeValue(e: AnimationEasing, t: number): number {
  t = clamp01(t);
  if (typeof e === 'object' && 'steps' in e) {
    const n = Math.max(1, Math.round(e.steps));
    if (e.position === 'start') return Math.min(1, (Math.floor(t * n) + 1) / n);
    return Math.floor(t * n) / n;
  }
  if (e === 'linear') return t;
  const p = typeof e === 'object' ? e.cubicBezier : (NAMED_BEZIER[e] ?? NAMED_BEZIER.easeOut!);
  return cubicBezier(p[0], p[1], p[2], p[3], t);
}

type Rgba = [number, number, number, number];
/** `#RRGGBB[AA]` → channels 0–255 plus alpha 0–1; anything else (a token ref, say) → undefined. */
export function hexRgba(v: unknown): Rgba | undefined {
  const m = typeof v === 'string' ? /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})?$/i.exec(v) : null;
  return m ? [parseInt(m[1]!, 16), parseInt(m[2]!, 16), parseInt(m[3]!, 16), m[4] ? parseInt(m[4], 16) / 255 : 1] : undefined;
}
const hex2 = (n: number) => Math.round(Math.min(255, Math.max(0, n))).toString(16).padStart(2, '0').toUpperCase();

/** Premultiplied-alpha mix, the same as CSS sRGB interpolation. */
function mixColor(a: unknown, b: unknown, t: number): unknown {
  const x = hexRgba(a), y = hexRgba(b);
  if (!x || !y) return t < 0.5 ? a : b;
  const alpha = clamp01(lerp(x[3], y[3], t));
  const ch = (i: 0 | 1 | 2) => (alpha === 0 ? 0 : lerp(x[i] * x[3], y[i] * y[3], t) / alpha);
  return `#${hex2(ch(0))}${hex2(ch(1))}${hex2(ch(2))}${alpha < 1 ? hex2(alpha * 255) : ''}`;
}

type Shadow = NonNullable<KeyframeProps['shadows']>[number];
function mixShadows(a: readonly Shadow[], b: readonly Shadow[], t: number): Shadow[] {
  const blank = (s: Shadow): Shadow => ({ ...(s.type ? { type: s.type } : {}), x: 0, y: 0, blur: 0, spread: 0, color: `${s.color.slice(0, 7)}00` });
  return Array.from({ length: Math.max(a.length, b.length) }, (_, i) => {
    const x = a[i] ?? blank(b[i]!), y = b[i] ?? blank(a[i]!);
    if ((x.type ?? 'drop') !== (y.type ?? 'drop')) return t < 0.5 ? x : y;
    return {
      ...(x.type ? { type: x.type } : {}),
      x: lerp(x.x, y.x, t),
      y: lerp(x.y, y.y, t),
      blur: Math.max(0, lerp(x.blur, y.blur, t)),
      spread: lerp(x.spread ?? 0, y.spread ?? 0, t),
      color: mixColor(x.color, y.color, t) as string,
    };
  });
}

/** `matrix()` (6 numbers) → `matrix3d()` (16 numbers). */
export const matrix16 = (m: readonly number[]): number[] => (m.length === 16 ? [...m] : [m[0]!, m[1]!, 0, 0, m[2]!, m[3]!, 0, 0, 0, 0, 1, 0, m[4]!, m[5]!, 0, 1]);

type Axis = { x: number; y: number; z: number; angle: number };
const COLORS = new Set<string>(['fill', 'color', 'strokeColor']);

function mixItem(a: unknown, b: unknown, t: number): unknown {
  if (typeof a === 'number' && typeof b === 'number') return lerp(a, b, t);
  const pa = (a as { pct?: unknown })?.pct, pb = (b as { pct?: unknown })?.pct;
  if (typeof pa === 'number' && typeof pb === 'number') return { pct: lerp(pa, pb, t) };
  // Zero px and zero percent are the same length.
  if (typeof pa === 'number' && b === 0) return { pct: lerp(pa, 0, t) };
  if (a === 0 && typeof pb === 'number') return { pct: lerp(0, pb, t) };
  return t < 0.5 ? a : b;
}

/** Value between `a` and `b` for one keyframe property. */
export function mixProp(prop: string, a: unknown, b: unknown, t: number): unknown {
  if (COLORS.has(prop)) return mixColor(a, b, t);
  if (prop === 'shadows') return mixShadows(a as Shadow[], b as Shadow[], t);
  if (prop === 'rotate') {
    if (typeof a === 'number' && typeof b === 'number') return lerp(a, b, t);
    if (typeof a === 'number') return { x: 0, y: 0, z: 1, angle: lerp(a, (b as Axis).angle, t) };
    if (typeof b === 'number') return { x: 0, y: 0, z: 1, angle: lerp((a as Axis).angle, b, t) };
    const x = a as Axis, y = b as Axis;
    return { x: lerp(x.x, y.x, t), y: lerp(x.y, y.y, t), z: lerp(x.z, y.z, t), angle: lerp(x.angle, y.angle, t) };
  }
  if (prop === 'matrix' && (a as number[]).length !== (b as number[]).length) return mixProp(prop, matrix16(a as number[]), matrix16(b as number[]), t);
  if (Array.isArray(a) || Array.isArray(b)) {
    const n = Array.isArray(a) ? a.length : (b as unknown[]).length;
    const at = (v: unknown, i: number) => (Array.isArray(v) ? v[i] : v);
    return Array.from({ length: n }, (_, i) => mixItem(at(a, i), at(b, i), t));
  }
  return mixItem(a, b, t);
}

const read = (s: KeyframeStep, prop: string): unknown => (s.props as Record<string, unknown>)[prop];

/**
 * Value of `prop` at `progress` (0–1, before easing). Each segment uses the easing of the step it starts from, or the
 * animation's `easing`. Outside the steps that set the property → undefined (the node's own value applies).
 */
export function sampleProp(steps: readonly KeyframeStep[], prop: string, progress: number, easing: AnimationEasing): unknown {
  const keyed = steps.filter((s) => read(s, prop) !== undefined).sort((x, y) => x.offset - y.offset);
  if (!keyed.length || progress < keyed[0]!.offset || progress > keyed[keyed.length - 1]!.offset) return undefined;
  let prev = keyed[0]!, next = keyed[keyed.length - 1]!;
  for (const s of keyed) {
    if (s.offset <= progress) prev = s;
    if (s.offset >= progress) {
      next = s;
      break;
    }
  }
  const a = read(prev, prop), b = read(next, prop);
  if (prev.offset === next.offset || a === b) return a;
  return mixProp(prop, a, b, easeValue(prev.easing ?? easing, (progress - prev.offset) / (next.offset - prev.offset)));
}
