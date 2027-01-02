// Recorded motion → few clean keyframes. Pure: values over time (or over scroll positions) go in, steps with fitted
// easing come out. Used by the page recorder (`packages/viewer/extension/src/motion`), tested on its own.

export type Bezier = readonly [number, number, number, number];
/** Motion from one step to the next. */
export type Ease = 'linear' | { cubicBezier: [number, number, number, number] } | { steps: number; position: 'start' | 'end' };
/** One recorded moment: `t` in ms (or px scrolled), `v` the values that move together. */
export type Point = { t: number; v: readonly number[] };
export type Step = { t: number; v: number[]; ease?: Ease };
/** `error` = largest distance from the recording, in units of the tolerance (≤ 1 = within it). */
export type Fit = { steps: Step[]; error: number };

export const STEPS_MAX = 12;

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const r3 = (v: number) => Math.round(v * 1000) / 1000;

/** CSS `cubic-bezier()` at `x`. */
export function bezierAt([x1, y1, x2, y2]: Bezier, x: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const cx = 3 * x1, bx = 3 * (x2 - x1) - cx, ax = 1 - cx - bx;
  const cy = 3 * y1, by = 3 * (y2 - y1) - cy, ay = 1 - cy - by;
  let lo = 0, hi = 1, t = x;
  for (let i = 0; i < 40; i++) {
    const err = ((ax * t + bx) * t + cx) * t - x;
    if (Math.abs(err) < 1e-6) break;
    if (err > 0) hi = t;
    else lo = t;
    const der = (3 * ax * t + 2 * bx) * t + cx;
    const next = t - err / der;
    t = der > 1e-6 && next > lo && next < hi ? next : (lo + hi) / 2;
  }
  return ((ay * t + by) * t + cy) * t;
}

export function easeAt(e: Ease, x: number): number {
  if (e === 'linear') return clamp(x, 0, 1);
  if ('cubicBezier' in e) return bezierAt(e.cubicBezier, x);
  return clamp((Math.floor(x * e.steps) + (e.position === 'start' ? 1 : 0)) / e.steps, 0, 1);
}

/** Curves that sites use most: CSS keywords, Material, and the sine…expo, circ and back families. */
const KNOWN: readonly Bezier[] = [
  [0.25, 0.1, 0.25, 1], [0.42, 0, 1, 1], [0, 0, 0.58, 1], [0.42, 0, 0.58, 1], [0.4, 0, 0.2, 1], [0.22, 1, 0.36, 1],
  [0.61, 1, 0.88, 1], [0.5, 1, 0.89, 1], [0.33, 1, 0.68, 1], [0.25, 1, 0.5, 1], [0.16, 1, 0.3, 1], [0, 0.55, 0.45, 1], [0.34, 1.56, 0.64, 1],
  [0.12, 0, 0.39, 0], [0.11, 0, 0.5, 0], [0.32, 0, 0.67, 0], [0.5, 0, 0.75, 0], [0.64, 0, 0.78, 0], [0.7, 0, 0.84, 0], [0.36, 0, 0.66, -0.56],
  [0.37, 0, 0.63, 1], [0.45, 0, 0.55, 1], [0.65, 0, 0.35, 1], [0.76, 0, 0.24, 1], [0.83, 0, 0.17, 1], [0.87, 0, 0.13, 1], [0.68, -0.6, 0.32, 1.6],
];

type Curve = readonly (readonly [x: number, y: number])[];
const worst = (c: Curve, f: (x: number) => number, give = Infinity) => {
  let out = 0;
  for (const [x, y] of c) {
    out = Math.max(out, Math.abs(f(x) - y));
    if (out > give) break;
  }
  return out;
};

/** How far `f` leaves the values on both sides halfway between two samples: a curve may fit every sample and swing in between. */
const swing = (c: Curve, f: (x: number) => number) => {
  let out = 0;
  let [x0, y0] = [0, 0];
  for (const [x, y] of [...c, [1, 1] as const]) {
    const v = f((x0 + x) / 2), give = Math.abs(y - y0) / 2;
    out = Math.max(out, Math.min(y0, y) - give - v, v - Math.max(y0, y) - give);
    [x0, y0] = [x, y];
  }
  return out;
};

/** Best easing for a curve from (0,0) to (1,1); `near` = error that is good enough to stop. */
export function fitEase(curve: Curve, near: number): { ease: Ease; error: number } {
  let best: { ease: Ease; error: number } = { ease: 'linear', error: worst(curve, (x) => x) };
  if (best.error <= near || curve.length < 2) return best;
  const few = curve.length <= 24 ? curve : Array.from({ length: 24 }, (_, i) => curve[Math.round((i * (curve.length - 1)) / 23)]!);
  const ranked = KNOWN.map((b) => ({ b, e: worst(few, (x) => bezierAt(b, x)) })).sort((a, b) => a.e - b.e);
  for (const { b } of ranked.slice(0, 3)) {
    const error = Math.max(worst(curve, (x) => bezierAt(b, x), best.error), swing(curve, (x) => bezierAt(b, x)));
    if (error < best.error) best = { ease: { cubicBezier: [...b] }, error };
  }
  if (best.error <= near) return best;
  // Nelder–Mead on the two control points, from the closest known curves.
  // Steeper curves than these look right at the samples and are far off a frame later.
  const fix = (p: number[]): Bezier => [clamp(p[0]!, 0, 1), clamp(p[1]!, -0.8, 1.8), clamp(p[2]!, 0, 1), clamp(p[3]!, -0.8, 1.8)];
  const cost = (p: number[]) => few.reduce((s, [x, y]) => s + (bezierAt(fix(p), x) - y) ** 2, 0);
  for (const { b } of ranked.slice(0, 2)) {
    let simplex = [[...b], ...[0, 1, 2, 3].map((i) => b.map((v, k) => (k === i ? v + (v > 0.5 ? -0.15 : 0.15) : v)))].map((p) => ({ p, c: cost(p) }));
    for (let i = 0; i < 140; i++) {
      simplex.sort((a, z) => a.c - z.c);
      const last = simplex[4]!;
      if (last.c - simplex[0]!.c < 1e-9) break;
      const mid = [0, 1, 2, 3].map((k) => simplex.slice(0, 4).reduce((s, x) => s + x.p[k]!, 0) / 4);
      const at = (k: number) => {
        const p = mid.map((m, n) => m + k * (last.p[n]! - m));
        return { p, c: cost(p) };
      };
      const mirrored = at(-1);
      if (mirrored.c < simplex[0]!.c) {
        const far = at(-2);
        simplex[4] = far.c < mirrored.c ? far : mirrored;
      } else if (mirrored.c < simplex[3]!.c) simplex[4] = mirrored;
      else {
        const near2 = at(0.5);
        if (near2.c < last.c) simplex[4] = near2;
        else simplex = simplex.map((s, n) => (n ? { p: s.p.map((v, k) => (v + simplex[0]!.p[k]!) / 2), c: 0 } : s)).map((s, n) => (n ? { p: s.p, c: cost(s.p) } : s));
      }
    }
    simplex.sort((a, z) => a.c - z.c);
    const p = fix(simplex[0]!.p).map(r3) as [number, number, number, number];
    const error = Math.max(worst(curve, (x) => bezierAt(p, x), best.error), swing(curve, (x) => bezierAt(p, x)));
    if (error < best.error) best = { ease: { cubicBezier: p }, error };
    if (best.error <= near) break;
  }
  return best;
}

/** One segment from `points[i]` to `points[j]`: progress along the straight line between both, and what leaves that line. */
function segment(points: readonly Point[], i: number, j: number, tol: readonly number[], linear: boolean): { ease: Ease; error: number } {
  const a = points[i]!, b = points[j]!;
  const span = b.t - a.t;
  const d = b.v.map((v, k) => (v - a.v[k]!) / tol[k]!);
  const size = d.reduce((s, v) => s + v * v, 0);
  let off = 0;
  const curve: [number, number][] = [];
  for (let n = i + 1; n < j; n++) {
    const p = points[n]!;
    const q = p.v.map((v, k) => (v - a.v[k]!) / tol[k]!);
    const along = size > 1e-9 ? q.reduce((s, v, k) => s + v * d[k]!, 0) / size : 0;
    off = Math.max(off, ...q.map((v, k) => Math.abs(v - along * d[k]!)));
    curve.push([(p.t - a.t) / span, along]);
  }
  if (!curve.length) return { ease: 'linear', error: 0 };
  // Both ends (nearly) equal: nothing an easing could add.
  if (size < 0.25) return { ease: 'linear', error: Math.max(off, worst(curve, (x) => x) * Math.sqrt(size)) };
  const reach = Math.max(...d.map(Math.abs));
  const fit = linear ? { ease: 'linear' as Ease, error: worst(curve, (x) => x) } : off > 1 ? { ease: 'linear' as Ease, error: 0 } : fitEase(curve, 0.5 / reach);
  return { ease: fit.ease, error: Math.max(off, fit.error * reach) };
}

const pick = (points: readonly Point[], max: number) => (points.length <= max ? points : Array.from({ length: max }, (_, i) => points[Math.round((i * (points.length - 1)) / (max - 1))]!));

/**
 * Points → at most `max` steps. Each step reaches as far as one easing can follow; when that takes too many steps, the
 * tolerance grows, and `error` tells by how much. `linear` = no easing, for values that follow a scroll position.
 */
export function fitSteps(points: readonly Point[], tol: readonly number[], opts: { max?: number; linear?: boolean } = {}): Fit {
  const max = opts.max ?? STEPS_MAX;
  const list = pick(points, 400);
  const last = list.length - 1;
  if (last < 1) return { steps: list.map((p) => ({ t: p.t, v: [...p.v] })), error: 0 };
  for (let loose = 1; ; loose *= 1.7) {
    const wide = tol.map((t) => t * loose);
    const steps: Step[] = [];
    let error = 0;
    let i = 0;
    while (i < last && steps.length < max) {
      let j = i + 1;
      let hit: { ease: Ease; error: number } = { ease: 'linear', error: 0 };
      const whole = segment(list, i, last, wide, !!opts.linear);
      if (whole.error <= 1) [j, hit] = [last, whole];
      else {
        let lo = i + 1, hi = last;
        while (hi - lo > 1) {
          const mid = (lo + hi) >> 1;
          const s = segment(list, i, mid, wide, !!opts.linear);
          if (s.error <= 1) [lo, j, hit] = [mid, mid, s];
          else hi = mid;
        }
      }
      steps.push({ t: list[i]!.t, v: [...list[i]!.v], ease: hit.ease });
      error = Math.max(error, hit.error * loose);
      i = j;
    }
    if (i < last || steps.length >= max) {
      if (loose < 1e4) continue;
    }
    steps.push({ t: list[last]!.t, v: [...list[last]!.v] });
    return { steps, error };
  }
}

/** Value of fitted steps at `t`; before the first and after the last they hold. */
export function stepsAt(steps: readonly Step[], t: number): number[] {
  const first = steps[0]!, last = steps.at(-1)!;
  if (t <= first.t) return first.v;
  if (t >= last.t) return last.v;
  const n = steps.findIndex((s, i) => t >= s.t && t < steps[i + 1]!.t);
  const a = steps[n]!, b = steps[n + 1]!;
  const k = easeAt(a.ease ?? 'linear', (t - a.t) / (b.t - a.t));
  return a.v.map((v, i) => v + (b.v[i]! - v) * k);
}

/** Cut what does not move from both ends; undefined = nothing moves more than the tolerance. */
export function activePart(points: readonly Point[], tol: readonly number[], part = 0.12): Point[] | undefined {
  const near = (a: Point, b: Point, k: number) => a.v.every((v, i) => Math.abs(v - b.v[i]!) <= tol[i]! * k);
  const first = points[0], end = points.at(-1);
  if (!first || !end || points.every((p) => near(p, first, 1))) return undefined;
  let i = 0;
  while (i + 1 < points.length && near(points[i + 1]!, first, part)) i++;
  let j = points.length - 1;
  while (j > i + 1 && near(points[j - 1]!, end, part)) j--;
  return points.slice(i, j + 1);
}

/**
 * Shortest time after which an evenly sampled recording repeats, as a number of samples. `jump` = index of the sample
 * right after the values leap back (a marquee that starts over), if they do.
 */
export function findPeriod(points: readonly Point[], tol: readonly number[]): { lag: number; jump?: number } | undefined {
  const n = points.length;
  const dims = tol.map((_, i) => i);
  const delta = (a: number, b: number) => Math.max(...dims.map((k) => Math.abs(points[a]!.v[k]! - points[b]!.v[k]!) / tol[k]!));
  const moves = Array.from({ length: n - 1 }, (_, i) => delta(i, i + 1));
  const usual = [...moves].sort((a, b) => a - b)[Math.floor(moves.length * 0.9)] ?? 0;
  if (!Math.max(...moves, 0)) return undefined;
  const leaps = moves.flatMap((m, i) => (m > Math.max(5, usual * 6) ? [i + 1] : []));
  // One sample of travel may pass between a leap and the next frame.
  const room = Math.max(1.5, usual * 1.3);
  const repeats = (lag: number) => {
    if (n - lag < lag * 0.34 && leaps.length < 2) return false;
    const step = Math.max(1, Math.floor((n - lag) / 400));
    let moved = false;
    for (let i = 0; i + lag < n; i += step) {
      if (delta(i, i + lag) > room && !leaps.some((l) => Math.abs(l - i) <= 1 || Math.abs(l - i - lag) <= 1)) return false;
      moved ||= delta(i, i + Math.max(1, Math.floor(lag / 3))) > 1 || delta(i, i + Math.max(1, Math.floor(lag / 2))) > 1;
    }
    return moved;
  };
  const jump = leaps[0];
  if (leaps.length >= 2) {
    for (let k = 1; k < leaps.length; k++) if (repeats(leaps[k]! - leaps[0]!)) return { lag: leaps[k]! - leaps[0]!, jump: leaps[0]! };
    return undefined;
  }
  for (let lag = 6; lag < n * 0.76; lag++) {
    if (delta(0, lag) > room || delta(n - 1 - lag, n - 1) > room || delta((n - 1 - lag) >> 1, ((n - 1 - lag) >> 1) + lag) > room) continue;
    if (!repeats(lag)) continue;
    // The closest match around the first hit, so a slow start does not shorten the loop.
    let best = lag, least = Infinity;
    for (let l = lag; l < Math.min(n * 0.76, lag + Math.max(4, lag * 0.2)); l++) {
      let sum = 0;
      for (let i = 0; i + l < n; i += Math.max(1, Math.floor((n - l) / 60))) sum += delta(i, i + l) / Math.ceil((n - l) / Math.max(1, Math.floor((n - l) / 60)));
      if (sum < least) [best, least] = [l, sum];
    }
    return { lag: best, ...(jump !== undefined ? { jump } : {}) };
  }
  return undefined;
}

/**
 * One turn of a repeating recording, closed so that its end meets its start. `zero` = the time the loop is started at:
 * the turn begins at that phase, so things that move one after the other keep doing so. `turn` = its exact length;
 * `late` = how long after `zero` the turn begins, when it was moved to a leap nearby.
 */
export function onePeriod(points: readonly Point[], found: { lag: number; jump?: number }, zero = points[0]!.t): { points: Point[]; turn: number; late: number } {
  const { lag, jump } = found;
  const dt = points[1]!.t - points[0]!.t;
  // A turn rarely takes a whole number of frames: several turns together tell its length better.
  let best = lag;
  const many = Math.floor((points.length - 8) / lag);
  if (many > 1 && jump === undefined) {
    let least = Infinity;
    for (let l = many * lag - many; l <= many * lag + many && l < points.length - 4; l++) {
      let sum = 0, n = 0;
      for (let i = 0; i + l < points.length; i++, n++) sum += points[i]!.v.reduce((s, v, k) => s + Math.abs(v - points[i + l]!.v[k]!), 0);
      if (sum / n < least) [least, best] = [sum / n, l / many];
    }
  }
  const turn = best * dt;
  const phase = (t: number) => (((t - zero) % turn) + turn) % turn;
  const leap = jump === undefined ? undefined : phase(points[jump]!.t);
  // A loop that leaps back right at its start needs no leap inside.
  const shift = leap !== undefined && (leap < dt * 3 || turn - leap < dt * 3) ? leap : 0;
  const from = Math.max(0, points.findIndex((p) => { const at = phase(p.t - shift); return at < dt * 0.999 && (jump === undefined || p.t >= points[Math.min(jump, points.length - lag)]!.t || jump + lag > points.length); }));
  const start = Math.min(from, Math.max(0, points.length - lag));
  const out = points.slice(start, start + lag).map((p) => ({ t: p.t - points[start]!.t, v: p.v }));
  const [a, b] = [out.at(-2), out.at(-1)!];
  // After a leap the last value is where one more frame would have taken it.
  out.push({ t: turn, v: shift || leap === 0 ? b.v.map((v, k) => v + (v - (a ?? b).v[k]!)) : out[0]!.v });
  return { points: out.filter((p, i) => i === out.length - 1 || p.t < turn - dt * 0.2), turn, late: shift && shift < dt * 3 ? shift : 0 };
}

/**
 * Settled values at scroll positions → straight steps, with every corner moved to where the lines around it meet:
 * positions are only tried every few dozen pixels, corners lie anywhere.
 */
export function fitScroll(points: readonly Point[], tol: readonly number[], max = STEPS_MAX): Fit {
  const fit = fitSteps(points, tol, { max: max * 2, linear: true });
  const at = fit.steps.map((s) => points.findIndex((p) => p.t === s.t));
  const line = (i: number, j: number) => (t: number) => points[i]!.v.map((v, k) => v + ((points[j]!.v[k]! - v) * (t - points[i]!.t)) / (points[j]!.t - points[i]!.t));
  /** Where two lines meet, in the value that bends most. */
  const meet = (a: (t: number) => number[], b: (t: number) => number[]): number | undefined => {
    const [a0, a1, b0, b1] = [a(0), a(1), b(0), b(1)];
    const bend = tol.map((t, k) => Math.abs(a1[k]! - a0[k]! - (b1[k]! - b0[k]!)) / t);
    const k = bend.indexOf(Math.max(...bend));
    return bend[k]! > 1e-9 ? (b0[k]! - a0[k]!) / (a1[k]! - a0[k]! - (b1[k]! - b0[k]!)) : undefined;
  };
  const out: Step[] = [fit.steps[0]!];
  for (let n = 1; n < fit.steps.length - 1; n++) {
    const s = fit.steps[n]!;
    const here = at[n]!, next = at[n + 1]!;
    // A piece between two tried positions holds the corner of its neighbours.
    const short = next - here === 1 && n + 2 < fit.steps.length;
    const [from, to] = [at[n - 1]!, short ? at[n + 2]! : next];
    const start = short ? next : here;
    const [p, q] = [short || here - from < 2 ? here : here - 1, short || to - start < 2 ? start : start + 1];
    const a = p > from ? line(from, p) : undefined, b = to > q ? line(q, to) : undefined;
    const t = a && b && meet(a, b);
    if (a && t !== undefined && t >= points[p]!.t - 1e-6 && t <= points[q]!.t + 1e-6 && t > out.at(-1)!.t) {
      out.push({ t, v: a(t), ease: 'linear' });
      if (short) n++;
    } else out.push(s);
  }
  out.push(fit.steps.at(-1)!);
  const error = Math.max(...points.map((p) => Math.max(...stepsAt(out, p.t).map((v, k) => Math.abs(v - p.v[k]!) / tol[k]!))));
  const good = error <= Math.max(1, fit.error * 1.2) ? { steps: out, error } : fit;
  return good.steps.length <= max ? good : fitSteps(points, tol, { max, linear: true });
}

/** Time a value takes to catch up with its target (95 %), from the recording after a jump; 0 = at once. */
export function catchUpMs(points: readonly Point[]): number {
  const first = points[0], end = points.at(-1);
  if (!first || !end) return 0;
  const size = (p: Point) => Math.hypot(...p.v.map((v, k) => v - end.v[k]!));
  const whole = size(first);
  if (whole < 1e-6) return 0;
  const reached = points.find((p) => size(p) <= whole * 0.05);
  const ms = (reached ?? end).t - first.t;
  return ms <= 34 ? 0 : Math.round(ms);
}
