// Recorded looks → steps of a Lakar animation: every quantity that moves becomes a channel of numbers, channels that
// move together share their steps.
import { easeAt, fitSteps, stepsAt, type Ease, type Point, type Step } from '@lakar/codegen/capture-motion/reduce';
import { align, propOf, relative, tolerance, type Values } from './style';

export type Size = { w: number; h: number };
export type How = 'exact' | 'near' | 'rough';
export type OutStep = { offset: number; props: Record<string, unknown>; easing?: Ease };
export type Part = { steps: OutStep[]; how: How; names: string[] };
/** Values over time, one list per quantity; `rest` = the value the layer has when nothing plays. */
export type Channel = { name: string; points: Point[]; tol: number[]; rest: readonly number[] };

/** What a layer inside an `<svg>` moves around: its picture is as large as the whole drawing. */
export type Frame = { toBox: DOMMatrix; size: Size };
export type Origin = [number, number];

const near = (a: readonly number[], b: readonly number[], tol: readonly number[], k = 1) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]!) <= tol[i]! * k);
const restOf: Record<string, readonly number[]> = { translate: [0, 0], rotate: [0], scale: [1, 1] };
const IDENTITY = [1, 0, 0, 1, 0, 0];

/** Moves inside a drawing → moves of a box as large as the drawing, around the point that stays in place. */
function inBox(list: Values[], rest: Values, frame: Frame): { list: Values[]; rest: Values; origin?: Origin } {
  const back = new DOMMatrix([...rest.m!]).inverse();
  const box = list.map((v) => frame.toBox.multiply(new DOMMatrix([...v.m!])).multiply(back).multiply(frame.toBox.inverse()));
  let at: [number, number] = [frame.size.w / 2, frame.size.h / 2];
  // The fixed point of the strongest turn or scale.
  let most = 1e-3;
  for (const m of box) {
    const det = (1 - m.a) * (1 - m.d) - m.b * m.c;
    if (Math.abs(det) <= most) continue;
    most = Math.abs(det);
    at = [((1 - m.d) * m.e + m.c * m.f) / det, (m.b * m.e + (1 - m.a) * m.f) / det];
  }
  const moved = box.map((m, i): Values => {
    const p = m.transformPoint(new DOMPoint(...at));
    return { ...list[i]!, m: [m.a, m.b, m.c, m.d, p.x - at[0], p.y - at[1]], at: [0, 0] };
  });
  return { list: moved, rest: { ...rest, m: IDENTITY, at: [0, 0] }, origin: [at[0] / (frame.size.w || 1), at[1] / (frame.size.h || 1)] };
}

/** Looks at moments `times` → channels, without those that stay at the value the layer has anyway. `only` = quantities to keep. */
export function channelsOf(times: readonly number[], looks: readonly Values[], rest: Values, size: Size, only?: ReadonlySet<string>, frame?: Frame): { channels: Channel[]; origin?: Origin } {
  let list = looks.map((v) => ({ ...v }));
  let base: Values = { ...rest };
  align([...list, base]);
  let origin: Origin | undefined;
  if (frame) ({ list, rest: base, origin } = inBox(list, base, frame) as { list: Values[]; rest: Values; origin: Origin });
  const grows = (n: string) => list.some((v) => v[n] && base[n] && Math.abs(v[n]![0]! - base[n]![0]!) > 0.8);
  if (base.off && (!only || only.has('width') || only.has('height')) && (grows('width') || grows('height'))) {
    const k = [grows('width'), grows('height')];
    const place = (v: Values): Values => ({ ...v, at: v.at!.map((n, i) => (k[i] && v.off ? v.off[i]! : n)) });
    list = list.map(place);
    base = place(base);
  }
  const wants = (n: string) => !only || only.has(n) || only.has(n.split(' ')[0]!);
  const out: Channel[] = [];
  const add = (name: string, values: (number[] | undefined)[], home: readonly number[]) => {
    const first = values.find(Boolean);
    if (!first) return;
    const points = times.map((t, i) => ({ t, v: values[i] ?? [...home] }));
    if (points.some((p) => p.v.some((x) => !Number.isFinite(x))) || home.some((x) => !Number.isFinite(x))) return;
    if (points.some((p) => p.v.length !== first.length) || home.length !== first.length) return;
    const tol = tolerance(name, first, size);
    if (points.every((p) => near(p.v, home, tol, 0.8))) return;
    out.push({ name, points, tol, rest: home });
  };
  if (wants('m') || wants('at') || only?.has('width') || only?.has('height')) {
    const moved = relative(list, base);
    for (const n of new Set(moved.flatMap((v) => Object.keys(v)))) add(n, moved.map((v) => v[n]), restOf[n] ?? (moved[0]![n]!.length === 16 ? [...new DOMMatrix().toFloat64Array()] : IDENTITY));
  }
  for (const n of new Set(list.flatMap((v) => Object.keys(v)))) {
    if (n === 'm' || n === 'at' || n === 'off' || n === 'shape' || !wants(n)) continue;
    const home = base[n] ?? list.find((v) => v[n])![n]!;
    add(n, list.map((v) => v[n]), home);
  }
  // A transparent colour has no hue of its own: fade the colour it fades to.
  for (const c of out) if (/^(fill|color|strokeColor)$/.test(c.name)) {
    const solid = c.points.find((p) => p.v[3]! > 0.02)?.v;
    if (solid) for (const p of c.points) if (p.v[3]! <= 0.02) p.v = [...solid.slice(0, 3), p.v[3]!];
  }
  return { channels: out, ...(origin && out.some((c) => /^(rotate|scale|matrix)$/.test(c.name)) ? { origin } : {}) };
}

const sameEase = (a: Ease | undefined, b: Ease | undefined) => JSON.stringify(a ?? 'linear') === JSON.stringify(b ?? 'linear');
const key = (n: number) => Math.round(n * 1e5) / 1e5;

/** Steps per channel → as few keyframe lists as possible; two channels share one unless an easing differs at one step. */
export function merge(list: readonly { name: string; steps: readonly Step[]; how: How }[], from: number, span: number): Part[] {
  const parts: { at: Map<number, { props: Record<string, unknown>; ease?: Ease | undefined }>; how: How; names: string[] }[] = [];
  const rank = { exact: 0, near: 1, rough: 2 };
  for (const c of list) {
    const steps = c.steps.map((s, i) => ({ o: key(Math.min(1, Math.max(0, (s.t - from) / (span || 1)))), v: s.v, ease: i === c.steps.length - 1 ? undefined : (s.ease ?? 'linear') }));
    for (let i = 1; i < steps.length; i++) if (steps[i]!.o <= steps[i - 1]!.o) steps[i]!.o = key(steps[i - 1]!.o + 1e-5);
    if (steps.at(-1)!.o > 1) continue;
    let part = parts.find((p) => steps.every((s) => !p.at.has(s.o) || s.ease === undefined || p.at.get(s.o)!.ease === undefined || sameEase(p.at.get(s.o)!.ease, s.ease)));
    if (!part) parts.push((part = { at: new Map(), how: 'exact', names: [] }));
    for (const s of steps) {
      const at = part.at.get(s.o) ?? { props: {} };
      Object.assign(at.props, propOf(c.name, s.v));
      at.ease ??= s.ease;
      part.at.set(s.o, at);
    }
    part.names.push(c.name);
    if (rank[c.how] > rank[part.how]) part.how = c.how;
  }
  return parts.map((p) => ({ how: p.how, names: p.names, steps: [...p.at].sort(([a], [b]) => a - b).map(([offset, s]) => ({ offset, props: s.props, ...(s.ease && s.ease !== 'linear' ? { easing: s.ease } : {}) })) }));
}

/** Fit each channel over the whole span. Channels that one curve describes together get the same steps. */
export function fitChannels(channels: readonly Channel[], opts: { max?: number; linear?: boolean } = {}): { name: string; steps: Step[]; how: How }[] {
  const how = (e: number): How => (e <= 1.6 ? 'near' : 'rough');
  if (channels.length > 1) {
    const points = channels[0]!.points.map((p, i) => ({ t: p.t, v: channels.flatMap((c) => c.points[i]!.v) }));
    const all = fitSteps(points, channels.flatMap((c) => c.tol), opts);
    if (all.error <= 1.2 && all.steps.length <= 4) {
      let at = 0;
      return channels.map((c) => {
        const k = at;
        at += c.tol.length;
        return { name: c.name, how: 'near' as How, steps: all.steps.map((s) => ({ ...s, v: s.v.slice(k, k + c.tol.length) })) };
      });
    }
  }
  return channels.map((c) => {
    const f = fitSteps(c.points, c.tol, opts);
    return { name: c.name, steps: f.steps, how: how(f.error) };
  });
}

/** Given steps (values at keyframes, easing copied) against what was measured between them. */
export function checkSteps(c: Channel, steps: readonly Step[]): boolean {
  return c.points.every((p) => near(stepsAt(steps, p.t), p.v, c.tol, 1.6));
}

/** The same steps read from the end to the start. */
export function flip(steps: readonly OutStep[]): OutStep[] {
  const back = (e: Ease | undefined): Ease | undefined => {
    if (!e || e === 'linear') return e;
    if ('cubicBezier' in e) return { cubicBezier: [1 - e.cubicBezier[2], 1 - e.cubicBezier[3], 1 - e.cubicBezier[0], 1 - e.cubicBezier[1]].map((n) => Math.round(n * 1e4) / 1e4) as [number, number, number, number] };
    return { steps: e.steps, position: e.position === 'start' ? 'end' : 'start' };
  };
  const n = steps.length;
  return steps.map((_, i) => {
    const s = steps[n - 1 - i]!;
    const easing = i < n - 1 ? back(steps[n - 2 - i]!.easing) : undefined;
    return { offset: key(1 - s.offset), props: s.props, ...(easing ? { easing } : {}) };
  });
}

/** CSS easing text → a Lakar easing; `linear(…)` and other kinds → undefined. */
export function easeOf(css: string | undefined): Ease | undefined {
  const s = (css ?? 'linear').trim();
  const named: Record<string, Ease> = { linear: 'linear', ease: { cubicBezier: [0.25, 0.1, 0.25, 1] }, 'ease-in': { cubicBezier: [0.42, 0, 1, 1] }, 'ease-out': { cubicBezier: [0, 0, 0.58, 1] }, 'ease-in-out': { cubicBezier: [0.42, 0, 0.58, 1] }, 'step-start': { steps: 1, position: 'start' }, 'step-end': { steps: 1, position: 'end' } };
  if (named[s]) return named[s];
  const b = /^cubic-bezier\(([^)]+)\)$/.exec(s);
  if (b) {
    const n = b[1]!.split(',').map(Number);
    return n.length === 4 && n.every(Number.isFinite) ? { cubicBezier: n as [number, number, number, number] } : undefined;
  }
  const t = /^steps\(\s*(\d+)\s*(?:,\s*(?:jump-)?(start|end))?\s*\)$/.exec(s);
  return t ? { steps: Number(t[1]), position: (t[2] as 'start' | 'end') ?? 'end' } : undefined;
}
export { easeAt, near };
