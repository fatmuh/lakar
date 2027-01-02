// Plays the animations Lakar is about to get against the places that were measured while the page moved, the motion of
// the parents included, so that a wrong one is found before it reaches a board. Pure: numbers in, verdicts out.
import { easeAt, type Ease } from '@lakar/codegen/capture-motion/reduce';

type Steps = readonly { offset: number; props: Record<string, unknown>; easing?: Ease }[];
/** One animation as it is sent to Lakar. */
export type Played = {
  trigger: 'load' | 'hover' | 'inView' | 'scroll' | 'pointer';
  steps: Steps;
  how: 'exact' | 'near' | 'rough';
  durationMs?: number; delayMs?: number; easing?: Ease; iterations?: number | 'infinite'; direction?: string; fillMode?: string;
  scroll?: { source: 'view' | 'page'; range: readonly [number, number] };
  pointer?: { axis: 'x' | 'y'; area: 'self' | 'board' };
  composition?: 'add'; origin?: readonly [number, number];
  /** The recorded phase it was made from. */
  phase?: number;
  /** Hover: the element under the pointer. */
  on?: string;
  /** The same motion as plain samples, for when the fitted keyframes are off. */
  plain?: Steps;
};
/** Where an element was at one moment. `l` = its distance from the top without transforms. */
export type Place = { x: number; top: number; w: number; h: number; o: number; l: number };
export type Sample = Place & { ref: string; kind: string; t: number; y: number; tall: number; phase?: number; /** Time since the page opened. */ abs?: number; on?: string; at?: readonly [number, number]; /** Hover: right before the pointer came. */ was?: Place };
/** An element as it is at rest. */
export type Part = {
  ref: string;
  /** Nearest element around it that is measured too. */
  up?: string;
  rest: Place & { tall: number };
  /** Turn and scale of everything around it: a, b, c, d. */
  lin: readonly number[];
  /** Its own transform (6 or 16 numbers) around `origin` (part of its size). */
  own: readonly number[];
  size: { w: number; h: number };
  origin: readonly [number, number];
  /** Page position of the middle of the box that is transformed: of the whole drawing for a part of one. */
  middle: readonly [number, number];
  /** Own opacity, and that of everything between it and `up`. */
  opacity: number;
  veil: number;
  /** The layer is the whole drawing, moved as one. */
  drawn?: boolean;
  /** It, or something around it, never stops moving. */
  loops?: boolean;
};
export type Window = { width: number; height: number };

// --- 3 × 3 matrices, row by row: what a flat layer needs, perspective included ------------------------------------------
type M3 = readonly number[];
const mul = (a: M3, b: M3): M3 => [0, 1, 2].flatMap((r) => [0, 1, 2].map((c) => a[r * 3]! * b[c]! + a[r * 3 + 1]! * b[c + 3]! + a[r * 3 + 2]! * b[c + 6]!));
const shift = (x: number, y: number): M3 => [1, 0, x, 0, 1, y, 0, 0, 1];
/** A CSS matrix of 6 or 16 numbers. */
const css = (m: readonly number[]): M3 => (m.length === 16 ? [m[0]!, m[4]!, m[12]!, m[1]!, m[5]!, m[13]!, m[3]!, m[7]!, m[15]!] : [m[0]!, m[2]!, m[4]!, m[1]!, m[3]!, m[5]!, 0, 0, 1]);
const linear = (m: readonly number[]): M3 => [m[0]!, m[2]!, 0, m[1]!, m[3]!, 0, 0, 0, 1];
function invert(m: M3): M3 | undefined {
  const [a, b, c, d, e, f, g, h, i] = m as [number, number, number, number, number, number, number, number, number];
  const det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
  if (Math.abs(det) < 1e-9) return undefined;
  return [e * i - f * h, c * h - b * i, b * f - c * e, f * g - d * i, a * i - c * g, c * d - a * f, d * h - e * g, b * g - a * h, a * e - b * d].map((v) => v / det);
}
const apply = (m: M3, [x, y]: readonly [number, number]): [number, number] => {
  const w = m[6]! * x + m[7]! * y + m[8]!;
  return [(m[0]! * x + m[1]! * y + m[2]!) / (w || 1e-9), (m[3]! * x + m[4]! * y + m[5]!) / (w || 1e-9)];
};

// --- One animation at one moment ----------------------------------------------------------------------------------------
const list = (v: unknown): number[] | undefined => (typeof v === 'number' ? [v] : Array.isArray(v) && v.every((n) => typeof n === 'number') ? (v as number[]) : undefined);
const SHOWN = new Set(['translate', 'rotate', 'scale', 'matrix', 'opacity', 'width', 'height']);

/** Values of the keyframes at `p` (0–1). */
export function poseAt(steps: Steps, p: number, over: Ease = 'linear'): Map<string, number[]> {
  const out = new Map<string, number[]>();
  for (const name of new Set(steps.flatMap((s) => Object.keys(s.props)))) {
    if (!SHOWN.has(name)) continue;
    const own = steps.filter((s) => s.props[name] !== undefined);
    let i = 0;
    while (i + 1 < own.length && own[i + 1]!.offset <= p) i++;
    const [a, b] = [own[i]!, own[i + 1]];
    let v = list(a.props[name]);
    const w = b && list(b.props[name]);
    if (v && w && p > a.offset) {
      const k = easeAt(a.easing ?? over, (p - a.offset) / (b.offset - a.offset));
      if (v.length !== w.length) [v] = [v.length < w.length ? w.map((_, n) => v![n] ?? v![0]!) : v];
      v = v.map((x, n) => x + ((w[n] ?? w[0]!) - x) * k);
    }
    if (v) out.set(name, v);
  }
  return out;
}

/** Progress of a timed animation `t` ms after its start; undefined = it has no effect then. */
export function progressAt(a: Played, t: number): number | undefined {
  const delay = a.delayMs ?? 0, span = Math.max(1, a.durationMs ?? 1);
  const turns = a.iterations === 'infinite' ? Infinity : (a.iterations ?? 1);
  const way = (n: number, p: number) => {
    const back = a.direction === 'reverse' || (a.direction === 'alternate' && n % 2 === 1) || (a.direction === 'alternate-reverse' && n % 2 === 0);
    return back ? 1 - p : p;
  };
  if (t < delay) return a.fillMode === 'backwards' || a.fillMode === 'both' ? way(0, 0) : undefined;
  const all = (t - delay) / span;
  if (all >= turns) return a.fillMode === 'forwards' || a.fillMode === 'both' ? way(Math.ceil(turns) - 1, turns % 1 || 1) : undefined;
  return way(Math.floor(all), all % 1);
}

const ORDER = { scroll: 0, pointer: 1, load: 2, inView: 2, hover: 3 } as const;
const near0 = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

export type Moment = { kind: string; t: number; y: number; on?: string; at?: readonly [number, number]; /** Hover: what the page's scripts do, not its style sheets. */ scripted?: boolean };

export class Replay {
  readonly parts: Map<string, Part>;
  /** What each element plays now. Changed while judging. */
  readonly plays = new Map<string, Played[]>();
  constructor(parts: Iterable<Part>, private readonly window: Window) {
    this.parts = new Map([...parts].map((p) => [p.ref, p]));
  }

  private progress(a: Played, part: Part, m: Moment): number | undefined {
    if (a.trigger === 'scroll') {
      const { source, range } = a.scroll!;
      const at = source === 'page' ? m.y : (m.y + this.window.height - part.rest.l) / (this.window.height + part.size.h || 1);
      return near0((at - range[0]) / (range[1] - range[0] || 1e-6), 0, 1);
    }
    if (a.trigger === 'pointer') {
      if (m.kind !== 'pointer' || !m.at) return 0.5;
      const k = a.pointer!.axis === 'x' ? 0 : 1;
      if (!m.on || (a.pointer!.area === 'self' && m.on === part.ref)) return m.at[k];
      const over = this.parts.get(m.on)?.rest;
      if (!over) return 0.5;
      if (a.pointer!.area === 'board') return near0(k ? (over.top + over.h * m.at[1] - m.y) / this.window.height : (over.x + over.w * m.at[0]) / this.window.width, 0, 1);
      // The pointer was over another element; Lakar measures it over the layer itself.
      const own = part.rest;
      const p = [(over.x + over.w * m.at[0] - own.x) / (own.w || 1), (over.top + over.h * m.at[1] - own.top) / (own.h || 1)];
      return p.every((v) => v >= 0 && v <= 1) ? p[k] : 0.5;
    }
    if (a.trigger === 'hover') return m.kind === 'hover' && a.on === m.on && (a.phase !== undefined) === !!m.scripted ? 1 : undefined;
    if (a.trigger === 'load') return m.kind === 'load' ? progressAt(a, m.t) : a.iterations === 'infinite' ? progressAt(a, 0) : undefined;
    // `inView`: it waits on its first step until it is seen.
    if (m.kind === 'load') return this.opens(part) ? progressAt(a, m.t) : progressAt({ ...a, fillMode: 'both' }, 0);
    return m.kind === 'stop' ? progressAt(a, m.t) : undefined;
  }
  /** In the window before anything is scrolled. */
  opens(part: Part): boolean {
    const { l, h } = part.rest;
    return Math.min(l + h, this.window.height) - Math.max(l, 0) >= Math.min(h * 0.15, this.window.height * 0.3) && h > 0;
  }

  /** Everything the element itself does at a moment. */
  private pose(part: Part, m: Moment): Map<string, number[]> {
    const out = new Map<string, number[]>();
    for (const a of [...(this.plays.get(part.ref) ?? [])].sort((x, y) => ORDER[x.trigger] - ORDER[y.trigger])) {
      const p = this.progress(a, part, m);
      if (p === undefined) continue;
      for (const [name, v] of poseAt(a.steps, p, a.easing)) {
        const was = out.get(name);
        if (!was || a.composition !== 'add') out.set(name, v);
        else if (name === 'matrix' && was.length === v.length) out.set(name, flatten(mul(css(was), css(v))));
        else if (name === 'scale') out.set(name, [was[0]! * v[0]!, (was[1] ?? was[0]!) * (v[1] ?? v[0]!)]);
        else out.set(name, was.map((n, i) => n + (v[i] ?? 0)));
      }
    }
    return out;
  }

  /** Where the element would stand, and how opaque. */
  place(ref: string, m: Moment): { box: [number, number, number, number]; o: number } | undefined {
    const first = this.parts.get(ref);
    if (!first) return undefined;
    let corners = this.corners(first, first.size.w, first.size.h);
    let o = 1;
    for (let part: Part | undefined = first; part; part = part.up === undefined ? undefined : this.parts.get(part.up)) {
      const pose = this.pose(part, m);
      o *= (pose.get('opacity')?.[0] ?? part.opacity) * part.veil;
      const move = this.move(part, pose);
      if (part === first && !part.drawn) {
        const [w, h] = [pose.get('width')?.[0] ?? this.filled(part, 'width', m), pose.get('height')?.[0] ?? this.filled(part, 'height', m)];
        if (w !== undefined || h !== undefined) corners = this.corners(part, w ?? part.size.w, h ?? part.size.h);
      }
      if (move) corners = corners.map((c) => apply(move, c));
    }
    const [xs, ys] = [corners.map((c) => c[0]), corners.map((c) => c[1])];
    return { box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)], o: near0(o, 0, 1) };
  }

  /** A layer as wide (or high) as the one around it grows with it. */
  private filled(part: Part, side: 'width' | 'height', m: Moment): number | undefined {
    const k = side === 'width' ? 'w' : 'h';
    const up = part.up === undefined ? undefined : this.parts.get(part.up);
    if (!up || up.drawn || Math.abs(up.size[k] - part.size[k]) > 1.5) return undefined;
    const size = this.pose(up, m).get(side)?.[0] ?? this.filled(up, side, m);
    return size === undefined ? undefined : part.size[k] + size - up.size[k];
  }

  /** Corners of an element on the page at rest, or of one that is larger or smaller to the right and the bottom. */
  private corners(part: Part, w: number, h: number): [number, number][] {
    const { rest, size } = part;
    const box = (right: number, bottom: number): [number, number][] => [[rest.x, rest.top], [right, rest.top], [right, bottom], [rest.x, bottom]];
    if (!part.drawn && part.own.length === 6 && size.w && size.h) {
      const turn = mul(linear(part.lin), linear(part.own));
      const at = (w: number, h: number) => ([[0, 0], [w, 0], [w, h], [0, h]] as const).map(([x, y]) => {
        const p = apply(turn, [x - size.w / 2, y - size.h / 2]);
        return [p[0] + part.middle[0], p[1] + part.middle[1]] as [number, number];
      });
      const own = at(size.w, size.h), xs = own.map((c) => c[0]), ys = own.map((c) => c[1]);
      if (Math.abs(Math.min(...xs) - rest.x) < 2 && Math.abs(Math.max(...xs) - rest.x - rest.w) < 2 && Math.abs(Math.min(...ys) - rest.top) < 2 && Math.abs(Math.max(...ys) - rest.top - rest.h) < 2) return at(w, h);
    }
    return box(rest.x + w * (size.w && !part.drawn ? rest.w / size.w : rest.w / (w || 1)), rest.top + h * (size.h && !part.drawn ? rest.h / size.h : rest.h / (h || 1)));
  }

  /** The way a layer moves everything that is in it, on the page. */
  private move(part: Part, pose: Map<string, number[]>): M3 | undefined {
    const [t, r, s, x] = ['translate', 'rotate', 'scale', 'matrix'].map((n) => pose.get(n));
    if (!t && !r && !s && !x) return undefined;
    const spin = this.plays.get(part.ref)?.find((a) => a.origin && a.steps.some((q) => q.props.rotate !== undefined || q.props.scale !== undefined || q.props.matrix !== undefined))?.origin ?? part.origin;
    const lin = linear(part.lin), own = part.drawn ? ([1, 0, 0, 1, 0, 0] as const) : part.own;
    // From the middle of the box to the point everything turns around.
    const away = apply(mul(lin, linear(own.length === 16 ? [own[0]!, own[1]!, own[4]!, own[5]!] : own)), [(spin[0] - 0.5) * part.size.w, (spin[1] - 0.5) * part.size.h]);
    const at = [part.middle[0] + away[0], part.middle[1] + away[1]] as const;
    const back = invert(mul(lin, css(own.length === 16 ? own : [...own.slice(0, 4), 0, 0])));
    if (!back) return undefined;
    let m: M3 = lin;
    if (t) m = mul(m, shift(t[0]!, t[1]!));
    if (r) {
      const a = (r[0]! * Math.PI) / 180;
      m = mul(m, [Math.cos(a), -Math.sin(a), 0, Math.sin(a), Math.cos(a), 0, 0, 0, 1]);
    }
    if (s) m = mul(m, [s[0]!, 0, 0, 0, s[1] ?? s[0]!, 0, 0, 0, 1]);
    m = mul(m, css(own.length === 16 ? own : [...own.slice(0, 4), 0, 0]));
    if (x) m = mul(m, css(x));
    return mul(mul(shift(at[0], at[1]), mul(m, back)), shift(-at[0], -at[1]));
  }
}
const flatten = (m: M3): number[] => [m[0]!, m[3]!, 0, m[6]!, m[1]!, m[4]!, 0, m[7]!, 0, 0, 1, 0, m[2]!, m[5]!, 0, m[8]!];

// --- The verdict --------------------------------------------------------------------------------------------------------
/** A little less than the 3 px and 0.05 that are promised, as browsers round places. */
export const EXACT = { px: 2.2, o: 0.045 };
export const NEAR = { px: 12, part: 0.05, o: 0.12 };
export type Verdict = 'exact' | 'near' | 'off';
/** Largest distance and how far the element travels. */
export type Off = { px: number; o: number; far: number; n: number };
const FRAME = 1000 / 60;
const SAMPLES_MAX = 50;
/** Samples while `plays` run, and some of the rest. */
const pick = (all: readonly Sample[], plays: readonly Played[]) => {
  if (all.length <= SAMPLES_MAX) return all;
  // Where the page itself changes is where a wrong one shows.
  const turns = new Set(all.filter((s, i) => i && s.kind === all[i - 1]!.kind && s.phase === all[i - 1]!.phase && (Math.abs(s.o - all[i - 1]!.o) > 0.03 || Math.abs(s.x - all[i - 1]!.x) + Math.abs(s.top - all[i - 1]!.top) + Math.abs(s.w - all[i - 1]!.w) + Math.abs(s.h - all[i - 1]!.h) > 2)).flatMap((s) => [s, all[all.indexOf(s) - 1]!]));
  const runs = (s: Sample) => turns.has(s) || (s.kind === 'load' || s.kind === 'stop') && plays.some((a) => s.t > (a.delayMs ?? 0) - 40 && s.t < (a.delayMs ?? 0) + (a.durationMs ?? 0) + 40);
  return [...few(all.filter(runs), SAMPLES_MAX * 2), ...few(all.filter((s) => !runs(s)), plays.every((a) => a.trigger === 'scroll' || a.trigger === 'pointer') ? SAMPLES_MAX * 3 : SAMPLES_MAX / 2)];
};
const few = <T>(all: readonly T[], n: number): readonly T[] => (all.length <= n ? all : Array.from({ length: n }, (_, i) => all[Math.round((i * (all.length - 1)) / (n - 1))]!));
const verdict = ({ px, o, far }: Off): Verdict => (px <= EXACT.px && o <= EXACT.o ? 'exact' : px <= Math.max(NEAR.px, far * NEAR.part) && o <= NEAR.o ? 'near' : 'off');

const KINDS = { load: ['load'], inView: ['stop', 'load'], scroll: ['back'], pointer: ['pointer'], hover: ['hover'] } as const;
export type Trigger = keyof typeof KINDS;
export const TRIGGERS: readonly Trigger[] = ['scroll', 'load', 'inView', 'pointer', 'hover'];

/** Compares samples with what `replay` plays. */
export class Judge {
  private readonly byRef = new Map<string, Sample[]>();
  private readonly at = new Map<string, Sample>();
  private readonly slides = new Map<string, number>();
  /** When each stop began, since the page opened. */
  private readonly begins = new Map<number, number>();
  constructor(private readonly replay: Replay, samples: readonly Sample[]) {
    for (const s of samples) {
      if (s.kind === 'stop' && s.phase !== undefined && s.abs !== undefined) this.begins.set(s.phase, s.abs - s.t);
      if (!this.replay.parts.has(s.ref)) continue;
      this.byRef.set(s.ref, [...(this.byRef.get(s.ref) ?? []), s]);
      this.at.set(`${s.ref} ${momentOf(s)}`, s);
      const by = this.slid(s);
      if (Math.abs(by) > 3) this.slides.set(`${momentOf(s)} ${by}`, (this.slides.get(`${momentOf(s)} ${by}`) ?? 0) + 1);
    }
  }
  private slid = (s: Sample) => Math.round(s.l - (s.was ?? this.replay.parts.get(s.ref)!.rest).l);

  /** Distance between page and replay at one sample: of the left, top, right and bottom edge, and the opacities. */
  private gap(s: Sample, t = s.t): { d: number[]; page: number; board: number; moved: number } | undefined {
    const part = this.replay.parts.get(s.ref)!;
    const m = { kind: s.kind, t, y: s.y, scripted: s.phase !== undefined, ...(s.on !== undefined ? { on: s.on } : {}), ...(s.at ? { at: s.at } : {}) };
    const [got, home] = [this.replay.place(s.ref, m), s.was ?? part.rest];
    const from = s.was ? this.replay.place(s.ref, { ...m, kind: 'before' }) : undefined;
    if (!got) return undefined;
    // Several things laid out elsewhere by the same distance: the page moved them, not a motion.
    const by = this.slid(s);
    const slid = (this.slides.get(`${momentOf(s)} ${by}`) ?? 0) >= 5 ? s.l - home.l : 0;
    const site = [s.x - home.x, s.top - home.top - slid, s.x + s.w - home.x - home.w, s.top + s.h - home.top - home.h - slid];
    const own = from?.box ?? [part.rest.x, part.rest.top, part.rest.x + part.rest.w, part.rest.top + part.rest.h];
    return { d: site.map((v, i) => v - (got.box[i]! - own[i]!)), page: s.o, board: s.was && from ? near0(got.o - from.o + s.was.o, 0, 1) : got.o, moved: Math.max(...site.map(Math.abs)) };
  }

  /** How far off an element is in everything that was made from one cause. */
  off(ref: string, trigger: Trigger, phases?: ReadonlySet<number>, on?: ReadonlySet<string>, runs: readonly Played[] = this.replay.plays.get(ref) ?? []): Off {
    const out: Off = { px: 0, o: 0, far: 0, n: 0 };
    const part = this.replay.parts.get(ref);
    if (!part) return out;
    // A reveal that takes longer than the stop it began in goes on in the next ones.
    const own = trigger === 'inView' ? [...(phases ?? [])].find((p) => this.begins.has(p)) : undefined;
    const begin = own === undefined ? undefined : this.begins.get(own)!;
    const last = Math.max(...runs.filter((a) => a.trigger === trigger).map((a) => (a.iterations === 'infinite' ? 0 : (a.delayMs ?? 0) + (a.durationMs ?? 0)))) + 200;
    const sinceOf = (s: Sample) => (begin === undefined || s.kind !== 'stop' || s.abs === undefined ? s.t : s.abs - begin);
    const goesOn = (s: Sample) => begin !== undefined && s.phase! > own! && sinceOf(s) <= last;
    const mine = (this.byRef.get(ref) ?? []).filter((s) => (KINDS[trigger] as readonly string[]).includes(s.kind) && (!phases || s.kind === 'load' || s.phase === undefined || phases.has(s.phase) || goesOn(s)) && (!on || on.has(`${s.phase !== undefined} ${s.on}`)) && !(trigger === 'inView' && s.kind === 'load' && !this.replay.opens(part)));
    // A row that runs for ever may be anywhere on its way: what counts is its speed.
    const lap = this.lapOf(ref, trigger);
    const starts = new Map<number | undefined, number[]>();
    for (const s of pick(mine, runs.filter((a) => a.trigger === trigger))) {
      // A loop can be anywhere on its way in the other places.
      if (part.loops && s.kind !== 'load' && s.kind !== 'hover' && !(trigger === 'inView' && phases && !this.around(part))) continue;
      // While the page is still finding its height, places say nothing about motion.
      if (s.kind === 'load' && Math.abs(s.tall - part.rest.tall) > 3) continue;
      if (s.kind === 'load' && (this.slides.get(`${momentOf(s)} ${this.slid(s)}`) ?? 0) >= 5) continue;
      const one = this.one(s, sinceOf(s), part, trigger, lap ? (d) => {
        const from = starts.get(s.phase) ?? d;
        // Before it is seen it may stand anywhere.
        if (s.o > 0.02) starts.set(s.phase, from);
        return d.map((v, i) => {
          const off = v - from[i]!, by = lap[i % 2]!;
          return by ? off - Math.round(off / by) * by : off;
        });
      } : undefined);
      if (!one) continue;
      out.n++;
      out.px = Math.max(out.px, one.px);
      out.o = Math.max(out.o, one.o);
      out.far = Math.max(out.far, one.far);
    }
    return out;
  }

  private around(part: Part): boolean {
    for (let p = part.up === undefined ? undefined : this.replay.parts.get(part.up); p; p = p.up === undefined ? undefined : this.replay.parts.get(p.up)) if (p.loops) return true;
    return false;
  }

  /** Inside something that changes its size then: only the board knows where that puts it. */
  private squeezed(ref: string, trigger: Trigger): boolean {
    for (let up = this.replay.parts.get(ref)?.up; up !== undefined; up = this.replay.parts.get(up)?.up) {
      for (const a of this.replay.plays.get(up) ?? []) for (const side of a.trigger === trigger ? (['width', 'height'] as const) : []) {
        const sizes = a.steps.flatMap((s) => (typeof s.props[side] === 'number' ? [s.props[side]] : []));
        if (sizes.length && Math.max(...sizes) - Math.min(...sizes) > 3) return true;
      }
    }
    return false;
  }

  /** Distance after which an endless row starts over, x and y. */
  private lapOf(ref: string, trigger: Trigger): number[] | undefined {
    for (const a of this.replay.plays.get(ref) ?? []) {
      if (a.trigger !== trigger || a.iterations !== 'infinite' || a.steps.length !== 2 || (a.direction ?? 'normal') !== 'normal') continue;
      const [x, y] = [list(a.steps[0]!.props.translate), list(a.steps[1]!.props.translate)];
      if (x && y) return [Math.abs(y[0]! - x[0]!), Math.abs(y[1]! - x[1]!)].map((v) => (v > 20 ? v : 0));
    }
    return undefined;
  }

  private one(s: Sample, since: number, part: Part, trigger: Trigger, from?: (d: number[]) => number[]): { px: number; o: number; far: number } | undefined {
    const timed = s.kind === 'load' || s.kind === 'stop';
    let best: { px: number; o: number; far: number } | undefined;
    // A frame earlier or later cannot be seen, and recording is no finer than that.
    for (const t of timed ? [since, since - FRAME, since + FRAME] : [since]) {
      const g = this.gap(s, t);
      if (!g) return best;
      let { d, board } = g;
      // Inside something that moves on the page and stands still here, only the element's own motion counts.
      const up = part.up === undefined ? undefined : this.at.get(`${part.up} ${momentOf(s)}`);
      if (up && !(this.replay.plays.get(part.up!) ?? []).some((a) => a.trigger === trigger)) {
        const u = this.gap(up, t);
        if (u && (Math.max(...u.d.map(Math.abs)) > EXACT.px || Math.abs(u.page - u.board) > EXACT.o)) {
          d = [d[0]! - u.d[0]!, d[1]! - u.d[1]!, d[2]! - u.d[0]!, d[3]! - u.d[1]!];
          board = u.board > 0.01 ? Math.min(1, (board * u.page) / u.board) : g.page;
        }
      }
      if (from) d = from(d);
      // What is invisible in both is in no wrong place.
      const px = Math.max(g.page, board) > 0.02 ? Math.max(...d.map(Math.abs)) : 0;
      const o = Math.abs(g.page - board);
      if (!best || px / EXACT.px + o / EXACT.o < best.px / EXACT.px + best.o / EXACT.o) best = { px, o, far: g.moved };
      if (best.px <= EXACT.px && best.o <= EXACT.o) break;
    }
    return best;
  }

  /**
   * Goes through every element from the outside in. Keeps what is right, tries the plain samples where the fitted
   * keyframes are not, and takes away what is still wrong or worse than standing still. `gone` is told about those.
   */
  settle(gone: (ref: string, a: Played, off: Off) => void, kept: (ref: string, trigger: Trigger, off: Off) => void = () => undefined): void {
    const depth = (ref: string): number => {
      let n = 0;
      for (let p = this.replay.parts.get(ref); p?.up !== undefined && n < 200; p = this.replay.parts.get(p.up)) n++;
      return n;
    };
    for (const ref of [...this.replay.plays.keys()].filter((r) => this.replay.parts.has(r)).sort((a, b) => depth(a) - depth(b))) {
      // What goes on top of something that turns out wrong is looked at again without it.
      const settled = new Map<Trigger, number>();
      const due = (trigger: Trigger) => this.replay.plays.get(ref)!.some((a) => a.trigger === trigger) && settled.get(trigger) !== this.replay.plays.get(ref)!.length;
      for (let round = 0; round < 3 && TRIGGERS.some(due); round++) for (const trigger of TRIGGERS.filter(due)) {
        const all = this.replay.plays.get(ref)!;
        const mine = all.filter((a) => a.trigger === trigger);
        if (!mine.length) continue;
        const others = all.filter((a) => a.trigger !== trigger);
        const phases = trigger === 'inView' && mine.every((a) => a.phase !== undefined) ? new Set(mine.map((a) => a.phase!)) : undefined;
        // Other places it reacts to are not what these say anything about.
        const on = trigger === 'hover' ? new Set(mine.map((a) => `${a.phase !== undefined} ${a.on}`)) : undefined;
        const measure = (list: readonly Played[]) => {
          this.replay.plays.set(ref, [...others, ...list]);
          return this.off(ref, trigger, phases, on, mine);
        };
        const still = measure([]);
        const tries: { list: Played[]; off: Off; v: Verdict }[] = [];
        for (const way of ways(mine)) {
          const off = measure(way);
          tries.push({ list: way, off, v: verdict(off) });
          if (tries.at(-1)!.v === 'exact' || !off.n) break;
        }
        const rank = { exact: 0, near: 1, off: 2 };
        const cost = (o: Off) => o.px / EXACT.px + o.o / EXACT.o;
        const best = tries.sort((a, b) => rank[a.v] - rank[b.v] || b.list.length - a.list.length || cost(a.off) - cost(b.off))[0]!;
        // What could not be looked at once is not known to be right. The opening and hover are always looked at, if they can be.
        const blind = !best.off.n && trigger !== 'load' && trigger !== 'hover';
        const keep = (best.v === 'exact' && !blind) || (best.v === 'near' && cost(best.off) < cost(still)) ? best : undefined;
        this.replay.plays.set(ref, [...others, ...(keep ? keep.list.map((a) => ({ ...a, how: this.squeezed(ref, trigger) ? ('rough' as const) : label(a, keep.v, keep.off.n) })) : [])]);
        settled.set(trigger, this.replay.plays.get(ref)!.length);
        if (keep) kept(ref, trigger, keep.off);
        for (const a of mine) if (!keep || !keep.list.some((k) => k.steps === a.steps || k.steps === a.plain)) gone(ref, a, best.off);
      }
    }
  }
}

const label = (a: Played, v: Verdict, n: number): Played['how'] => (n && v === 'near' ? 'rough' : a.how);
/** What may be right of several animations with one cause: all, all as plain samples, each one alone. */
function* ways(all: readonly Played[]): Generator<Played[]> {
  yield [...all];
  if (all.some((a) => a.plain)) yield all.map((a) => (a.plain ? { ...a, steps: a.plain } : a));
  // Before a late start it may look as it does at rest instead of as on its first step.
  const late = (a: Played) => (a.delayMs ?? 0) > 60 && a.fillMode === 'backwards';
  if (all.some(late)) yield all.map((a) => (late(a) ? { ...a, fillMode: 'none' } : a));
  if (all.length > 1 && all.length <= 6) for (const a of all) yield all.filter((b) => b !== a);
}
const momentOf = (s: Sample) => `${s.kind} ${s.phase ?? ''} ${s.t.toFixed(1)} ${s.y} ${s.on ?? ''} ${s.at?.join() ?? ''}`;
