// Motion the page declares: CSS animations, CSS transitions and `element.animate()`. Their keyframes and timing are
// copied. Values are read from the page itself by seeking a copy, so percentages, variables and `calc()` are resolved.
import { type Ease, type Point, type Step } from '@lakar/codegen/capture-motion/reduce';
import { numbers, readLook, sizeOf, type Values, type Which } from './style';
import { channelsOf, checkSteps, easeOf, fitChannels, merge, type Frame, type Origin, type Part, type Size } from './shape';

export type Declared = {
  el: Element;
  which: Which;
  name: string;
  /** CSS transition (one property each). */
  transition: boolean;
  /** Quantities it sets. */
  names: Set<string>;
  size: Size;
  /** Sampled moments (0–1 of one turn) and the look at each. */
  times: number[];
  looks: Values[];
  /** The look without any animation, when one that follows the scroll moves the element through another property. */
  bare?: Values;
  /** Keyframes: offset, easing to the next one, quantities set there. Missing = only samples describe it. */
  keys?: { offset: number; ease: Ease; names: Set<string> }[];
  duration: number;
  delay: number;
  iterations: number | 'infinite';
  direction: PlaybackDirection;
  fill: FillMode;
  /** Adds to what moves the element otherwise (`animation-composition: add`). */
  adds: boolean;
};

const SETS: [RegExp, string][] = [
  [/^(transform|translate|rotate|scale)$/, 'm'],
  [/^(left|top|right|bottom|inset.*|margin.*)$/, 'at'],
  [/^(opacity|visibility)$/, 'opacity'],
  [/^filter$/, 'filter'],
  [/^(backgroundColor)$/, 'fill'],
  [/^fill$/, 'fill'],
  [/^color$/, 'color'],
  [/^(stroke|border.*Color)$/, 'strokeColor'],
  [/^boxShadow$/, 'shadows'],
  [/^border.*Radius$/, 'radius'],
  [/^(min|max)?[wW]idth$|^(min|max)?[iI]nlineSize$/, 'width'],
  [/^(min|max)?[hH]eight$|^(min|max)?[bB]lockSize$/, 'height'],
  [/^clipPath$/, 'clip'],
  [/^letterSpacing$/, 'letterSpacing'],
  [/^backgroundPosition[XY]?$/, 'fillPosition'],
  [/^strokeDash(offset|array)$/, 'trim'],
];
const FILTER = ['blur', 'brightness', 'contrast', 'saturate', 'grayscale', 'hueRotate'];
/** Set along with others and never seen on their own. */
const SILENT = /^(willChange|transformOrigin|perspective|perspectiveOrigin|transformStyle|pointerEvents|zIndex|display|cursor|outline.*|textDecoration.*|contentVisibility|animation.*|transition.*|webkit.*|overlay|caretColor|columnRuleColor|textEmphasisColor|floodColor|lightingColor|stopColor|accentColor|backfaceVisibility|backgroundSize|strokeWidth)$/;
const kebab = (s: string) => s.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

/** CSS property (as in `getKeyframes()`) → the quantity it changes. */
export function quantityOf(prop: string): string | undefined {
  return SETS.find(([p]) => p.test(prop))?.[1];
}
const expand = (names: Set<string>) => {
  if (names.delete('filter')) for (const f of FILTER) names.add(f);
  return names;
};

const META = new Set(['offset', 'computedOffset', 'easing', 'composite']);
const SAMPLES_MAX = 120;
const propsOf = (frames: ComputedKeyframe[]) => new Set(frames.flatMap((f) => Object.keys(f).filter((p) => !META.has(p))));

/** Copy an animation as it is now. Undefined when it changes nothing Lakar can show (then `lost` was told). */
export function readDeclared(a: Animation, lost: (css: string) => void): Declared | undefined {
  const effect = a.effect;
  if (!(effect instanceof KeyframeEffect) || !effect.target) return undefined;
  const el = effect.target;
  const which = (effect.pseudoElement ?? '') as Which;
  if (which && which !== '::before' && which !== '::after') return undefined;
  const frames = effect.getKeyframes();
  if (!frames.length) return undefined;
  const timing = effect.getTiming();
  const computed = effect.getComputedTiming();
  const duration = typeof computed.duration === 'number' ? computed.duration : 0;
  const scrolled = a.timeline !== null && a.timeline !== document.timeline;
  if (!scrolled && duration < 1) return undefined;
  const all = new Set<string>();
  let unknown = false;
  const keys = frames.map((f) => {
    const names = new Set<string>();
    for (const p of Object.keys(f)) {
      if (META.has(p)) continue;
      const q = quantityOf(p);
      if (q) names.add(q);
      else if (p.startsWith('--')) unknown = true;
      else if (!SILENT.test(p)) lost(kebab(p));
    }
    for (const n of expand(names)) all.add(n);
    return { offset: f.computedOffset, ease: easeOf(f.easing), names };
  });
  if (unknown) for (const n of ['m', 'at', 'opacity', 'fill', 'color', 'strokeColor', 'shadows', 'radius', 'width', 'height', 'clip', ...FILTER]) all.add(n);
  if (!all.size) return undefined;
  const turns = all.has('m') && frames.some((f) => /rotate|matrix/.test(String(f.transform ?? '')) || f.rotate !== undefined);
  // An easing over the whole turn is the same as one between two keyframes only when there are just two.
  const whole = scrolled ? 'linear' : (timing.easing ?? 'linear');
  const over = easeOf(whole);
  const simple = keys.length === 2 && keys[0]!.offset === 0 && keys[1]!.offset === 1;
  let copied = keys.every((k) => k.ease !== undefined);
  let eased: (Ease | undefined)[] = keys.map((k) => k.ease);
  if (over !== 'linear') {
    if (simple && over && keys[0]!.ease === 'linear') eased = [over, 'linear'];
    else copied = false;
  }
  const times: number[] = [];
  const offsets = [...new Set([0, ...keys.map((k) => k.offset), 1])].sort((x, y) => x - y);
  // A loop that starts part-way is cut there later, which needs its whole course.
  const cut = computed.iterations === Infinity && Number(computed.delay ?? 0) < 0;
  const between = copied && !cut ? Math.max(1, Math.min(turns ? 11 : 3, Math.floor(SAMPLES_MAX / offsets.length))) : Math.max(4, Math.floor(60 / (offsets.length - 1)));
  for (let i = 0; i < offsets.length - 1; i++) for (let k = 0; k <= between; k++) times.push(offsets[i]! + ((offsets[i + 1]! - offsets[i]!) * k) / (between + 1));
  times.push(1);
  const copy = new KeyframeEffect(effect);
  copy.updateTiming({ delay: 0, endDelay: 0, duration: 1000, iterations: 1, iterationStart: 0, direction: 'normal', fill: 'both', easing: whole });
  const probe = new Animation(copy, document.timeline);
  const looks: Values[] = [];
  let size: Size = { w: 0, h: 0 };
  // A keyframe that is left out is the element's own look, which this animation must not hide while it is read.
  // Others on the same element are in the way as well: each one is read on its own.
  const aside = a instanceof CSSTransition ? [] : el.getAnimations({ subtree: !!which }).flatMap((o) => (o.effect instanceof KeyframeEffect && !(o instanceof CSSTransition) && o.effect.target === el && (o.effect.pseudoElement ?? '') === which ? [[o, o.effect] as const] : []));
  const own = propsOf(frames);
  const apart = aside.some(([o, e]) => o !== a && o.timeline !== null && o.timeline !== document.timeline && ![...propsOf(e.getKeyframes())].some((p) => own.has(p)));
  let bare: Values | undefined;
  try {
    for (const [o] of aside) o.effect = null;
    if (apart && !scrolled) {
      probe.cancel();
      bare = numbers(readLook(el, which), sizeOf(el, which), el, lost);
    }
    probe.pause();
    const stands: DOMRect[] = [];
    for (const t of times) {
      probe.currentTime = t * 1000;
      const look = readLook(el, which);
      size = sizeOf(el, which);
      looks.push(numbers(look, size, el, lost));
      stands.push(el.getBoundingClientRect());
    }
    // Chromium reports percentages of the border box here, and draws percentages of the content box.
    if (!which && el instanceof HTMLElement && getComputedStyle(el).transformBox === 'content-box') {
      const plain = (m: readonly number[] | undefined) => m?.length === 6 && m.slice(0, 4).every((v, i) => Math.abs(v - [1, 0, 0, 1][i]!) < 1e-6);
      const home = stands[looks.findIndex(({ m }) => plain(m) && Math.hypot(m![4]!, m![5]!) < 0.01)];
      if (home) looks.forEach((v, i) => plain(v.m) && (looks[i] = { ...v, m: [1, 0, 0, 1, stands[i]!.left - home.left, stands[i]!.top - home.top] }));
    }
  } finally {
    probe.cancel();
    for (const [o, e] of aside) o.effect = e;
  }
  const name = a instanceof CSSAnimation ? a.animationName : a instanceof CSSTransition ? a.transitionProperty : a.id || [...all][0]!;
  const steady = copied && !unknown;
  return {
    el, which, name, transition: a instanceof CSSTransition, names: all, size, times, looks, ...(bare ? { bare } : {}),
    ...(steady ? { keys: keys.map((k, i) => ({ offset: k.offset, ease: eased[i]!, names: k.names })) } : {}),
    duration, delay: Number(computed.delay ?? 0), iterations: computed.iterations === Infinity ? 'infinite' : (computed.iterations ?? 1),
    direction: timing.direction ?? 'normal', fill: timing.fill === 'auto' ? 'none' : (timing.fill ?? 'none'),
    adds: frames.every((f) => (f.composite === 'auto' ? effect.composite : f.composite) !== 'replace'),
  };
}

const MOVES = new Set(['translate', 'rotate', 'scale', 'matrix']);

/** The same animation at the place where the page's scroll puts the element in its look at rest. */
export function placed(d: Declared, rest: Values): Declared {
  const { bare, ...one } = d;
  if (!bare?.m || !rest.m) return d;
  const by = new DOMMatrix([...rest.m]).multiply(new DOMMatrix([...bare.m]).inverse());
  const moved = (m: readonly number[]) => {
    const to = by.multiply(new DOMMatrix([...m]));
    return [...(m.length === 16 ? to.toFloat64Array() : [to.a, to.b, to.c, to.d, to.e, to.f])];
  };
  return { ...one, looks: d.looks.map((v) => (v.m ? { ...v, m: moved(v.m) } : v)) };
}

/** Keyframes of a declared animation relative to the look the layer has. */
export function partsOf(d: Declared, rest: Values, frame?: Frame): { parts: Part[]; origin?: Origin } {
  const { channels, origin } = channelsOf(d.times, d.looks, rest, d.size, d.names, frame);
  const fitted: { name: string; steps: Step[]; how: Part['how'] }[] = [];
  const rough = [];
  for (const c of channels) {
    const sets = (names: Set<string>) => (MOVES.has(c.name) ? names.has('m') || names.has('at') : names.has(c.name.split(' ')[0]!));
    const keys = d.keys?.filter((k) => sets(k.names));
    const steps = keys && stepsOf(c.points, keys);
    if (steps && checkSteps(c, steps)) fitted.push({ name: c.name, steps, how: 'exact' });
    else rough.push(c);
  }
  return { parts: merge([...fitted, ...fitChannels(rough)], 0, 1), ...(origin ? { origin } : {}) };
}

/** Values at the keyframes with their easing. Without a first or last keyframe the layer's own value stands there. */
function stepsOf(points: readonly Point[], keys: readonly { offset: number; ease: Ease }[]): Step[] | undefined {
  const at = (t: number) => points.find((p) => Math.abs(p.t - t) < 1e-9)?.v;
  const list: { offset: number; ease: Ease }[] = [...keys];
  if (!list.length) return undefined;
  if (list[0]!.offset > 0) list.unshift({ offset: 0, ease: list[0]!.ease });
  if (list.at(-1)!.offset < 1) list.push({ offset: 1, ease: 'linear' });
  const out: Step[] = [];
  for (const k of list) {
    const v = at(k.offset);
    if (!v) return undefined;
    // Two keyframes at one offset are a jump; the last one counts from there on.
    if (out.length && out.at(-1)!.t === k.offset) out.pop();
    out.push({ t: k.offset, v: [...v], ease: k.ease });
  }
  return out;
}

/**
 * A loop that starts part-way (negative delay) → the same loop cut at that point, as samples of one whole turn.
 * `turn` is its length in ms.
 */
export function shifted(d: Declared): { times: number[]; looks: Values[]; turn: number } {
  const both = d.direction === 'alternate' || d.direction === 'alternate-reverse';
  const back = d.direction === 'reverse' || d.direction === 'alternate-reverse';
  const turn = d.duration * (both ? 2 : 1);
  const start = ((((-d.delay % turn) + turn) % turn) / turn);
  const one = d.times.map((t, i) => ({ t: back ? 1 - t : t, v: d.looks[i]! }));
  if (back) one.reverse();
  const cycle = both ? [...one.map((p) => ({ t: p.t / 2, v: p.v })), ...[...one].reverse().slice(1).map((p) => ({ t: 1 - p.t / 2, v: p.v }))] : one;
  const at = (t: number): Values => {
    const i = Math.max(0, cycle.findIndex((_p, n) => n + 1 < cycle.length && t <= cycle[n + 1]!.t));
    const [a, b] = [cycle[i]!, cycle[i + 1] ?? cycle[i]!];
    const k = b.t > a.t ? (t - a.t) / (b.t - a.t) : 0;
    return Object.fromEntries(Object.entries(a.v).map(([n, v]) => [n, v.length === b.v[n]?.length ? v.map((x, j) => x + (b.v[n]![j]! - x) * k) : v]));
  };
  const points = [{ t: 0, v: at(start) }, ...cycle.filter((p) => p.t > start + 1e-6).map((p) => ({ t: p.t - start, v: p.v })), ...cycle.filter((p) => p.t < start - 1e-6).map((p) => ({ t: p.t - start + 1, v: p.v })), { t: 1, v: at(start) }];
  for (let i = 1; i < points.length; i++) if (points[i]!.t <= points[i - 1]!.t) points[i]!.t = points[i - 1]!.t + 1e-5;
  for (const p of points) p.t = Math.min(1, p.t);
  return { times: points.map((p) => p.t), looks: points.map((p) => p.v), turn };
}
