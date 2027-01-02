// Everything that was recorded → the animations Lakar gets, relative to the pose the page is read in. Called right
// before the layers are read, so both describe the same page.
import type { CaptureAnimation, CaptureRecording } from '@lakar/codegen/capture';
import { activePart, catchUpMs, findPeriod, fitScroll, fitSteps, onePeriod, type Point } from '@lakar/codegen/capture-motion/reduce';
import { partsOf, placed, shifted } from './declared';
import { follow, wayTo, type HoverResult, type Timing } from './hover';
import { FRAME, type Kept, type Moment, type Recording } from './record';
import { channelsOf, flip, merge, near, type Channel, type Frame, type How, type Origin, type OutStep } from './shape';
import { Judge, Replay, type Part, type Played, type Sample } from './replay';
import { repeatOf, ringOf, steady, turnsOf, type Ring } from './strip';
import { numbers, readLook, sizeOf, tolerance, type Values, type Which } from './style';

const px = (s: string) => Number.parseFloat(s) || 0;
const PLAIN_MAX = 40;
const MOVES = /^(translate|rotate|scale|matrix)$/;
const reason = {
  end: 'the page ends up looking different from where this motion leaves it',
  back: 'it changes back and forth while scrolling',
  on: 'it keeps changing without repeating',
  far: 'what Lakar would play is too far from what the page does',
  time: 'it starts at a time of its own, not when it is seen',
  jump: 'it jumps to its place in one step while the page is put together',
  own: 'it changes by itself while the page is scrolled or the pointer moves',
};

type Draft = Omit<CaptureAnimation, 'ref'> & { score: number; parts: string; phase?: number; on?: string; plain?: OutStep[] };

export function buildRecording(rec: Recording, hover: HoverResult, part?: Element): { recording: CaptureRecording; refs: (el: Element, pseudo?: string) => string | undefined } {
  const byTarget = new Map<string, Draft[]>();
  const wanted = new Map<Element, string>();
  const pseudo = new Set<string>();
  const ignore = () => undefined;
  rec.sampleRest([...hover.changes.flatMap((h) => [h.el, h.on]), ...rec.phases.flatMap((p) => (p.on ? [p.on] : (p.group ?? [])))]);
  // For the check: also what moved and got no animation has to be found among the layers.
  if (rec.tell) for (const el of rec.moved()) wanted.set(el, rec.ref(el));
  const rests = new Map<string, { v: Values; frame?: Frame; origin: Origin; turned: boolean }>();
  const restOf = (el: Element, which: Which = '') => {
    const k = rec.ref(el) + which;
    let r = rests.get(k);
    if (!r) {
      const size = sizeOf(el, which);
      const look = readLook(el, which);
      const frame = frameOf(el);
      const cs = getComputedStyle(el, which || undefined);
      const o = cs.transformOrigin.split(' ').map(px);
      const v = numbers(look, size, el, ignore);
      const [a, b, c, d] = v.m!;
      rests.set(k, (r = { v, ...(frame ? { frame } : {}), origin: [o[0]! / (size.w || 1), o[1]! / (size.h || 1)], turned: v.m!.length === 16 || Math.abs(a! - 1) + Math.abs(b!) + Math.abs(c!) + Math.abs(d! - 1) > 1e-3 }));
    }
    return r;
  };
  const scoreOf = (el: Element) => {
    const r = el.getBoundingClientRect();
    return Math.min(r.width * r.height, innerWidth * innerHeight) * (r.top + scrollY < innerHeight ? 3 : 1);
  };
  const add = (el: Element, which: Which, list: (Omit<Draft, 'score' | 'parts'> & { names: string[] })[], origin?: Origin) => {
    if (!list.length || (part && !part.contains(el))) return;
    const ref = rec.ref(el) + (which ? which[2]! : '');
    wanted.set(el, rec.ref(el));
    if (which) pseudo.add(ref);
    const at = byTarget.get(ref) ?? [];
    const redrawn = rec.redrawn.has(el);
    if (redrawn && !at.length) rec.skip(names(el), 'Lakar cannot change the outline of a drawing');
    for (const { names, ...a } of list) {
      const spins = names.some((n) => n === 'rotate' || n === 'scale' || n === 'matrix');
      const o = origin ?? restOf(el, which).origin;
      const off = spins && (Math.abs(o[0] - 0.5) > 0.002 || Math.abs(o[1] - 0.5) > 0.002);
      at.push({ ...a, ...(redrawn ? { how: 'rough' as const } : {}), ...(off ? { origin: [Math.round(o[0] * 1e4) / 1e4, Math.round(o[1] * 1e4) / 1e4] as Origin } : {}), score: scoreOf(el), parts: names.join(' ') });
    }
    byTarget.set(ref, at);
  };
  /** What to point at: the element, or something around it that is not much larger. */
  const from = (on: Element) => {
    const out: string[] = [];
    const size = areaOf(on);
    for (let e: Element | null = on; e && e !== document.body && out.length < 8 && areaOf(e) <= size * 4; e = e.parentElement) {
      out.push(rec.ref(e));
      wanted.set(e, rec.ref(e));
    }
    return out;
  };

  // --- Scroll position: what follows it, and what is pinned -----------------------------------------------------------
  const scrubbed = new Map<Element, Set<string>>();
  const toggled = new Map<Element, { channels: Channel[]; fast: number }>();
  const pinned = new Set<Element>();
  const backs = rec.phases.flatMap((p, i) => (p.kind === 'back' ? [i] : []));
  const settled = backs.map((i) => rec.phases[i]!);
  const maxY = Math.max(0, ...settled.map((p) => p.y));
  const tall = document.documentElement.scrollHeight;
  for (const { el, list } of rec.pins.values()) {
    if (!el.isConnected || list.length < 4) continue;
    const sorted = [...list].sort((a, b) => a.y - b.y).filter((p, i, all) => !i || p.y > all[i - 1]!.y);
    const home = sorted[0]!.top;
    const points = sorted.map((p): Point => ({ t: p.y, v: [0, p.top - home] }));
    if (points.every((p) => Math.abs(p.v[1]!) < 1)) continue;
    pinned.add(el);
    const fit = fitScroll(points, [0.6, 0.6]);
    const steps = fit.steps.map((s) => ({ ...s }));
    // Windows of another height scroll further: what is still pinned at the end stays pinned.
    const [a, b] = [steps.at(-2)!, steps.at(-1)!];
    if (Math.abs((b.v[1]! - a.v[1]!) / (b.t - a.t) - 1) < 0.01) {
      b.v = [0, b.v[1]! + tall - b.t];
      b.t = tall;
    }
    const [lo, hi] = [steps[0]!.t, b.t];
    const how: How = fit.error <= 1.6 ? 'near' : 'rough';
    const parts = merge([{ name: 'translate', steps, how }], lo, hi - lo);
    add(el, '', parts.map((p) => ({ how: p.how, names: p.names, trigger: 'scroll', steps: flip(p.steps), scroll: { source: 'page', range: [Math.round(hi), Math.round(lo)] } })));
  }
  const inPinned = (el: Element) => [...pinned].some((p) => p.contains(el));
  /** Range in px of scrolling → part of the trip across the window, when it lies within that trip. */
  const place = (el: Element, lo: number, hi: number): { source: 'view' | 'page'; range: [number, number] } => {
    if (el instanceof HTMLElement && !inPinned(el)) {
      let top = 0, around = 0;
      const up = el.offsetParent as HTMLElement | null;
      for (let e: HTMLElement | null = up; e; e = e.offsetParent as HTMLElement | null) around += e.offsetTop;
      top = around + el.offsetTop;
      const p = (y: number) => (y + innerHeight - top) / (innerHeight + el.offsetHeight || 1);
      const r: [number, number] = [p(lo), p(hi)];
      // At the very top or bottom of the page the window's height decides where the trip starts.
      // Inside something scaled or moved the layer is laid out elsewhere than the element.
      const plain = !up || Math.abs(up.getBoundingClientRect().top + scrollY - around) < 2;
      if (plain && r[0] >= -0.02 && r[1] <= 1.02 && lo > 1 && hi < maxY - 1) return { source: 'view', range: [Math.round(r[0] * 1e4) / 1e4, Math.round(r[1] * 1e4) / 1e4] };
    }
    return { source: 'page', range: [Math.round(lo * 10) / 10, Math.round(hi * 10) / 10] };
  };
  const scrollAnimation = (el: Element, steps: OutStep[], lo: number, hi: number, startsAtRest: boolean, extra: { how: How; names: string[]; smoothMs?: number; adds?: boolean; plain?: OutStep[] | undefined }) => {
    const at = place(el, lo, hi);
    // At rest Lakar shows the end of a scroll animation, so the end is the pose the layer has.
    const range: [number, number] = startsAtRest ? [at.range[1], at.range[0]] : at.range;
    const moves = extra.names.includes('translate') && (pinned.has(el) || extra.adds);
    return { how: extra.how, names: extra.names, ...(extra.plain ? { plain: startsAtRest ? flip(extra.plain) : extra.plain } : {}), trigger: 'scroll' as const, steps: startsAtRest ? flip(steps) : steps, scroll: { source: at.source, range, ...(extra.smoothMs ? { smoothMs: Math.min(5000, Math.round(extra.smoothMs)) } : {}) }, ...(moves ? { composition: 'add' as const } : {}) };
  };

  const values = (el: Element, m: Moment) => {
    const v = numbers(m.look, m.size, el, ignore);
    // `fixed` and `sticky` take over the position: that is in the pin already.
    if (pinned.has(el)) v.at = [0, 0];
    return v;
  };
  const home = (el: Element) => {
    const r = restOf(el).v;
    return pinned.has(el) ? { ...r, at: [0, 0] } : r;
  };
  const drop = (el: Element, phases: readonly number[]) => {
    const own = rec.owned.get(el);
    const out = new Set<string>();
    if (own) for (const i of phases) for (const n of own.get(i) ?? []) out.add(n);
    return out;
  };
  const without = (channels: Channel[], own: ReadonlySet<string>) => channels.filter((c) => !(own.size && (own.has(c.name.split(' ')[0]!) || (MOVES.test(c.name) && (own.has('m') || own.has('at'))))));

  const again = rec.phases.filter((p) => p.kind === 'again');
  const downStops = rec.phases.filter((p) => p.kind === 'stop' && p.end > p.t);
  const alone = new Set<Element>();
  /** Already under way at `t`, so what starts there is not the cause. */
  const under = (el: Element, list: readonly Moment[], t: number) => alone.has(el) || rec.aside.has(el) || list.filter((m) => m.t > t - 120 && m.t <= t).length > 3;
  const lookAt = (list: readonly Moment[], t: number) => {
    let hit: Moment | undefined;
    for (const m of list) if (m.t <= t + 0.01) hit = m;
      else break;
    return hit;
  };
  /**
   * Takes the looks of the second visits off the end of each channel. Returns the channels that look different there than
   * on the way: the scroll position is not what changes them.
   */
  const straying = (channels: readonly Channel[], count: number) => {
    const out = new Set<string>();
    for (const c of channels) for (const p of c.points.splice(count)) {
      const i = c.points.findIndex((q) => q.t >= p.t);
      if (i < 1) continue;
      const [a, b] = [c.points[i - 1]!, c.points[i]!];
      // Between two steps anything in their range is right.
      if (p.v.some((x, k) => x < Math.min(a.v[k]!, b.v[k]!) - c.tol[k]! * 6 || x > Math.max(a.v[k]!, b.v[k]!) + c.tol[k]! * 6)) out.add(c.name);
    }
    return out;
  };

  /** Things of a row that jump ahead one by one: the row says when. */
  const inRing = new Set<Element>();
  for (const el of rec.endless) for (const axis of [0, 1] as const) if (el.isConnected && rec.tracks.has(el)) for (const i of ringOf(el, axis)?.items ?? []) inRing.add(i.el);
  for (const { el, list } of rec.tracks.values()) {
    if (!el.isConnected || rec.endless.has(el) || inRing.has(el) || settled.length < 3) continue;
    const start = settled[0]!.t;
    if (!list.some((m) => m.t > start && m.t <= settled.at(-1)!.end)) continue;
    const ys: number[] = [];
    const looks: Values[] = [];
    // What changes while it is far outside the window does not follow the scroll position.
    const r = el.getBoundingClientRect();
    const inReach = inPinned(el) || getComputedStyle(el).position === 'fixed' ? () => true : (y: number) => r.bottom + scrollY > y - innerHeight && r.top + scrollY < y + innerHeight * 2;
    let n = 0;
    for (const p of settled) {
      while (n + 1 < list.length && list[n + 1]!.t <= p.end + 0.01) n++;
      if (list[n]!.t > p.end + 0.01 ) continue;
      ys.unshift(p.y);
      looks.unshift(values(el, list[n]!));
    }
    if (ys.length < 3) continue;
    const visits = again.flatMap((p) => {
      const m = lookAt(list, p.end);
      return m ? [{ y: p.y, v: values(el, m) }] : [];
    });
    const { channels, origin } = channelsOf([...ys, ...visits.map((v) => v.y)], [...looks, ...visits.map((v) => v.v)], home(el), list[n]!.size, undefined, restOf(el).frame);
    const follows: Channel[] = [];
    const jumps: Channel[] = [];
    const strays = straying(channels, ys.length);
    if (rec.idle.has(el)) for (const c of channels) strays.add(c.name);
    if (strays.size) {
      rec.skip(names(el), reason.own);
      alone.add(el);
    }
    for (const c of channels) {
      if (strays.has(c.name)) continue;
      const kinds: number[][] = [];
      for (const p of c.points) if (!kinds.some((k) => near(k, p.v, c.tol, 1.5))) kinds.push([...p.v]);
      if (kinds.length > 1 && !c.points.some((p, i) => i > 0 && inReach(p.t) && !near(p.v, c.points[i - 1]!.v, c.tol, 1))) continue;
      if (kinds.length >= 4) follows.push(c);
      else if (kinds.length > 1) jumps.push(c);
    }
    const smooth = (names: ReadonlySet<string>) => {
      let most = 0;
      for (const p of settled) {
        const steps = list.filter((m) => m.t > p.t && m.t <= p.end);
        if (steps.length < 4) continue;
        const ch = channelsOf(steps.map((m) => m.t), steps.map((m) => values(el, m)), values(el, steps.at(-1)!), steps[0]!.size, names, restOf(el).frame).channels[0];
        if (ch) most = Math.max(most, catchUpMs(ch.points));
      }
      return Math.max(most, rec.slow.get(el) ?? 0);
    };
    if (follows.length) {
      scrubbed.set(el, new Set(follows.map((c) => c.name)));
      const smoothMs = smooth(new Set(['m', 'at', ...follows.map((c) => c.name)]));
      // Channels that follow the same stretch of the page share one animation.
      const spans = new Map<string, { lo: number; hi: number; list: { c: Channel; part: Point[] }[] }>();
      for (const c of follows) {
        const part = activePart(c.points, c.tol, 0.5) ?? c.points;
        const k = `${part[0]!.t} ${part.at(-1)!.t}`;
        const s = spans.get(k) ?? { lo: part[0]!.t, hi: part.at(-1)!.t, list: [] };
        s.list.push({ c, part });
        spans.set(k, s);
      }
      for (const s of spans.values()) {
        const fits = s.list.map(({ c, part }) => ({ name: c.name, c, fit: fitScroll(part, c.tol) }));
        const starts = fits.every(({ c, fit }) => near(fit.steps[0]!.v, c.rest, c.tol, 3)) && !fits.every(({ c, fit }) => near(fit.steps.at(-1)!.v, c.rest, c.tol, 3));
        for (const p of merge(fits.map(({ name, fit }) => ({ name, steps: fit.steps, how: fit.error <= 1.6 && visits.length ? 'near' : 'rough' })), s.lo, s.hi - s.lo)) add(el, '', [scrollAnimation(el, p.steps, s.lo, s.hi, starts, { how: p.how, names: p.names, plain: samplesOf(s.list.map(({ c, part }) => ({ name: c.name, points: part })), p.names, s.lo, s.hi), ...(smoothMs ? { smoothMs } : {}) })], origin);
      }
    }
    // What switches at a scroll position does so on the way down too. Otherwise it goes by time, like a small film.
    const held = downStops.flatMap((p) => {
      const m = inReach(p.y) ? lookAt(list, p.end) : undefined;
      return m ? [{ y: p.y, v: values(el, m) }] : [];
    });
    const down = jumps.length && held.length ? channelsOf([...ys, ...held.map((h) => h.y)], [...looks, ...held.map((h) => h.v)], home(el), list[n]!.size, undefined, restOf(el).frame).channels : [];
    const places = jumps.filter((c) => {
      const all = down.find((d) => d.name === c.name);
      const other = all?.points.slice(ys.length).some((p) => {
        const i = all.points.slice(0, ys.length).findIndex((q) => q.t >= p.t);
        const beside = i < 0 ? [all.points[ys.length - 1]!] : i ? [all.points[i - 1]!, all.points[i]!] : [all.points[0]!];
        return !beside.some((b) => near(b.v, p.v, c.tol, 1.5)) && all.points.slice(0, ys.length).some((q) => near(q.v, p.v, c.tol, 1.5));
      });
      if (other) rec.skip(names(el), reason.own);
      return !other;
    });
    if (places.length) toggled.set(el, { channels: places, fast: rec.slow.get(el) ?? 0 });
  }

  // --- What happens under the pointer, settled at the end ---------------------------------------------------------------
  type Found = Parameters<typeof add>[2][number];
  const reacts: { on: Element; el: Element; which: Which; list: Found[]; origin: Origin | undefined; phase?: number }[] = [];
  const react = (on: Element, el: Element, which: Which, list: Found[], origin?: Origin, phase?: number) => {
    if (list.length) reacts.push({ on, el, which, list: list.map((a) => ({ ...a, on: rec.ref(on), ...(phase !== undefined ? { phase } : {}) })), origin, ...(phase !== undefined ? { phase } : {}) });
  };

  /** It was in plain sight at an earlier stop and did not move: being seen is not what starts it. */
  const seenBefore = (el: Element, phase: number) => {
    const r = el.getBoundingClientRect();
    const [top, bottom] = [r.top + scrollY, r.bottom + scrollY];
    return !inPinned(el) && r.height > 0 && rec.phases.some((p, i) => i < phase && p.kind === 'stop' && p.end > p.t && top >= p.y && bottom <= p.y + innerHeight * 0.85);
  };

  // --- Declared animations --------------------------------------------------------------------------------------------
  const zero = rec.zero;
  const revealed = new Map<Element, Set<string>>();
  const many = new Map<string, number>();
  // One loop after the other on the same element: something else decides which, often by chance.
  const restarts = new Map<Kept, boolean>();
  const loopsOf = new Map<string, Kept[]>();
  for (const k of rec.declared) if (k.d.iterations === 'infinite' && !k.scroll && rec.phases[k.phase]?.kind !== 'hover') {
    const at = `${rec.ref(k.d.el)}${k.d.which}`;
    loopsOf.set(at, [...(loopsOf.get(at) ?? []), k]);
  }
  for (const list of loopsOf.values()) {
    const first = Math.min(...list.map((k) => k.at));
    if (list.some((k) => k.at > first + 300 && list.some((o) => o.at < k.at - 300 && [...k.d.names].some((n) => o.d.names.has(n))))) list.forEach((k, i) => restarts.set(k, !i));
  }
  for (const k of rec.declared) {
    // What the next stop sets off is seen in the last frame of this one.
    const edge = rec.phases[k.phase], after = rec.phases[k.phase + 1];
    const number = edge?.kind === 'stop' && after?.kind === 'stop' && k.at > edge.end - FRAME * 1.5 ? k.phase + 1 : k.phase;
    const phase = rec.phases[number];
    let { d } = k;
    if (!d.el.isConnected || !phase || phase.kind === 'end' || phase.kind === 'pointer') continue;
    const key = `${rec.ref(d.el)}${d.which}${d.name}${d.transition ? phase.kind : ''}${phase.kind === 'hover' ? number : ''}`;
    const times = (many.get(key) ?? 0) + 1;
    many.set(key, times);
    if (times > (d.transition ? 1 : 2)) continue;
    const rest = restOf(d.el, d.which);
    d = placed(d, rest.v);
    if (k.scroll) {
      const inside = k.scroll.filter((s) => s.p > 0.001 && s.p < 0.999).sort((a, b) => a.y - b.y);
      const [a, b] = [inside[0], inside.at(-1)];
      if (!a || !b || a === b || Math.abs(b.p - a.p) < 1e-3) {
        if (k.scroll.length) rec.skip(d.name, 'its scroll range is too short to measure');
        continue;
      }
      const perPx = (b.p - a.p) / (b.y - a.y);
      const [y0, y1] = [a.y - a.p / perPx, a.y + (1 - a.p) / perPx];
      const { parts, origin } = partsOf(d, rest.v, rest.frame);
      const { channels } = channelsOf(d.times, d.looks, rest.v, d.size, d.names, rest.frame);
      const back = d.direction === 'reverse';
      const starts = channels.every((c) => near(c.points[back ? c.points.length - 1 : 0]!.v, c.rest, c.tol, 3));
      for (const p of parts) add(d.el, d.which, [scrollAnimation(d.el, back ? flip(p.steps) : p.steps, Math.min(y0, y1), Math.max(y0, y1), starts, { how: p.how, names: p.names, adds: d.adds })], origin);
      continue;
    }
    const loop = d.iterations === 'infinite';
    if (loop && restarts.has(k)) {
      if (restarts.get(k)) rec.skip(d.name, reason.own);
      continue;
    }
    const cut = loop && d.delay < 0 ? shifted(d) : undefined;
    const { parts, origin } = partsOf(cut ? (({ keys: _keys, ...x }) => ({ ...x, times: cut.times, looks: cut.looks }))(d) : d, rest.v, rest.frame);
    if (!parts.length) continue;
    const since = phase.kind === 'load' ? zero : phase.t;
    const late = k.at - since;
    const trigger = phase.kind === 'load' || (loop && phase.kind === 'back') ? ('load' as const) : phase.kind === 'hover' ? ('hover' as const) : ('inView' as const);
    if ((phase.kind === 'back' || phase.kind === 'again') && !loop) continue;
    if (!loop && trigger !== 'hover') {
      const turns = d.iterations as number;
      const odd = Math.ceil(turns) % 2 === 1;
      const atStart = (d.direction === 'reverse') || (d.direction === 'alternate' && !odd) || (d.direction === 'alternate-reverse' && odd);
      const { channels } = channelsOf(d.times, d.looks, rest.v, d.size, d.names, rest.frame);
      const last = channels.every((c) => near(c.points[atStart ? 0 : c.points.length - 1]!.v, c.rest, c.tol, 4));
      const held = d.fill === 'forwards' || d.fill === 'both' || d.transition;
      if (held && !last && !channels.every((c) => scrubbed.get(d.el)?.has(c.name))) {
        rec.skip(d.name, reason.end);
        continue;
      }
    }
    if (trigger === 'inView' && !loop && seenBefore(d.el, number)) {
      rec.skip(names(d.el), reason.time);
      continue;
    }
    if (trigger === 'inView') {
      const s = revealed.get(d.el) ?? new Set<string>();
      for (const p of parts) for (const n of p.names) s.add(n);
      revealed.set(d.el, s);
    }
    if (trigger === 'hover') {
      if (k.on) react(k.on, d.el, d.which, parts.map((p) => ({
        how: p.how, names: p.names, trigger, from: from(k.on!), steps: p.steps, durationMs: Math.max(1, Math.round(d.duration)), delayMs: Math.max(0, Math.round(d.delay + (late > 60 ? late : 0))),
        // What a script starts under the pointer it also takes back; a style sheet's animation just ends.
        ...(d.transition || (!(k.anim instanceof CSSAnimation) && d.iterations === 1 && /forwards|both/.test(d.fill)) ? { revert: true, easing: 'linear' as const } : { iterations: d.iterations, direction: d.direction, fillMode: d.fill }),
      })), origin, number);
      continue;
    }
    add(d.el, d.which, parts.map((p) => ({
      phase: number, how: p.how, names: p.names, trigger, steps: p.steps, durationMs: Math.max(1, Math.round(cut ? cut.turn : d.duration)),
      delayMs: Math.max(0, Math.round(d.delay > 0 ? d.delay : 0) + (late > 60 && !(loop && phase.kind !== 'load') ? Math.round(late) : 0)),
      iterations: d.iterations, direction: cut ? 'normal' : d.direction, ...(d.adds && p.names.every((n) => n === 'translate') ? { composition: 'add' as const } : {}),
      // Transitions and delayed entrances show their first step until they start.
      fillMode: d.transition || (late > 60 && !loop) ? 'backwards' : d.fill === 'both' || d.fill === 'backwards' ? 'backwards' : d.fill === 'forwards' ? 'none' : d.fill,
      // At rest a loop stands on its first step, which is the pose the page was read in.
      ...(loop ? { posterTimeMs: Math.max(0, Math.round(d.delay)) + (late > 60 && phase.kind === 'load' ? Math.round(late) : 0) } : {}),
    })), origin);
  }

  // --- Measured motion ------------------------------------------------------------------------------------------------
  /** Looks between two moments, with what stood still filled in. */
  const series = (list: readonly Moment[], a: number, b: number): Moment[] => {
    const out: Moment[] = [];
    const before = [...list].reverse().find((m) => m.t <= a);
    if (before) out.push({ ...before, t: a });
    for (const m of list) {
      if (m.t <= a || m.t > b) continue;
      const last = out.at(-1);
      if (last && m.t - last.t > FRAME * 1.6) out.push({ ...last, t: m.t - FRAME });
      out.push(m);
    }
    return out;
  };
  const even = (points: readonly Point[], end: number): Point[] => {
    const out: Point[] = [];
    let i = 0;
    for (let t = points[0]!.t; t <= end; t += FRAME) {
      while (i + 1 < points.length && points[i + 1]!.t <= t + 0.5) i++;
      out.push({ t, v: points[i]!.v });
    }
    return out;
  };
  const quietEnd = (phase: number) => rec.phases[phase]!.end;
  const seen = (p: { kind: string }) => p.kind === 'stop' || p.kind === 'again';
  const downEnd = Math.max(0, ...rec.phases.filter(seen).map((p) => p.end));

  const timed = (n: number, el: Element, list: readonly Moment[], a: number, b: number, trigger: 'load' | 'inView', own: ReadonlySet<string>, skip: ReadonlySet<string>) => {
    const s = series(list, a, b);
    if (s.length < 2) return;
    const rest = restOf(el);
    const found = channelsOf(s.map((m) => m.t), s.map((m) => values(el, m)), home(el), s.at(-1)!.size, undefined, rest.frame);
    const channels = without(found.channels, own).filter((c) => !skip.has(c.name));
    const windows: { part: Point[]; c: Channel }[][] = [];
    for (const c of channels) {
      // Recording of a loop may stop before the phase does.
      const end = Math.min(b, list.findLast((m) => m.t <= b)?.t ?? b);
      // Something else may happen to it once, like fading in as it starts to run.
      const once = c.name !== 'translate' && activePart(c.points, c.tol);
      if (rec.endless.has(el) && c.points.at(-1)!.t > end - 300 && !(once && once.at(-1)!.t - once[0]!.t < 1500 && end - once.at(-1)!.t > Math.max(1000, (once.at(-1)!.t - once[0]!.t) * 3))) {
        endlessOf(n, el, c, end, trigger, found.origin);
        continue;
      }
      const part = activePart(c.points, c.tol);
      if (!part) continue;
      // One jump to another place or size is the page being put together: on a board it would push the rest around.
      if (part.at(-1)!.t - part[0]!.t < FRAME * 1.5 && /^(translate|width|height)$/.test(c.name)) {
        rec.skip(names(el), reason.jump);
        continue;
      }
      if (trigger === 'inView' && seenBefore(el, n)) {
        rec.skip(names(el), reason.time);
        continue;
      }
      if (!near(part.at(-1)!.v, c.rest, c.tol, 4)) {
        if (!scrubbed.get(el)?.has(c.name)) rec.skip(names(el), reason.end);
        continue;
      }
      // What starts and stops within a few frames of each other belongs together.
      const mate = windows.find((w) => Math.abs(w[0]!.part[0]!.t - part[0]!.t) < FRAME * 3.5 && Math.abs(w[0]!.part.at(-1)!.t - part.at(-1)!.t) < FRAME * 6.5);
      if (mate) mate.push({ part, c });
      else windows.push([{ part, c }]);
    }
    for (const w of windows) {
      const lo = Math.min(...w.map((x) => x.part[0]!.t)), hi = Math.max(...w.map((x) => x.part.at(-1)!.t));
      const cut = w.map(({ c }) => ({ ...c, points: c.points.filter((p) => p.t >= lo - 0.01 && p.t <= hi + 0.01) }));
      const span = Math.max(1, hi - lo);
      const fitted = fitAll(cut);
      for (const p of merge(fitted, lo, span)) {
        if (trigger === 'inView') revealed.set(el, new Set([...(revealed.get(el) ?? []), ...p.names]));
        const plain = samplesOf(cut, p.names, lo, hi);
        add(el, '', [{ phase: n, ...(plain ? { plain } : {}), how: p.how, names: p.names, trigger, steps: p.steps, durationMs: Math.max(1, Math.round(span)), delayMs: Math.max(0, Math.round(lo - a)), iterations: 1, direction: 'normal', fillMode: 'backwards' }], found.origin);
      }
    }
  };
  /** Rows whose things jump ahead one by one, with those things. */
  const rings = new Map<Element, HTMLElement[]>();
  const endlessOf = (n: number, el: Element, c: Channel, end: number, trigger: 'load' | 'inView', origin?: Origin) => {
    const all = even(c.points, end);
    // The opening may be different from what goes on for ever: look for the repetition in the later part.
    const tail = all.slice(Math.min(Math.floor(all.length * 0.15), 120));
    // Places it was really seen at: in between it did not stand still, nobody looked.
    const moves = c.points.filter((p, i) => p.t >= tail[0]!.t && i > 0 && p.v.some((v, k) => v !== c.points[i - 1]!.v[k]));
    const run = c.name === 'translate' ? steady(moves, (p) => p.v) : [];
    const { span: lap, ring, go } = run.length > 8 && run.at(-1)!.t - run[0]!.t > 500 ? lapOf(el, run, c) : none;
    const found = tail.length > 30 ? findPeriod(tail, c.tol) : undefined;
    const spun = c.name === 'rotate' && tail.length > 60 ? fitSteps(tail, c.tol, { linear: true, max: 3 }) : undefined;
    let wait = 0;
    let steps, span = 0, direction: 'normal' | 'alternate' = 'normal', how: How;
    if (spun && spun.error <= 1.5 && spun.steps.length === 2) {
      // A steady turn never returns to an old value, only to an old angle.
      const perMs = (tail.at(-1)!.v[0]! - tail[0]!.v[0]!) / (tail.at(-1)!.t - tail[0]!.t);
      span = Math.abs(360 / perMs);
      const from = c.points[0]!.v[0]!;
      steps = [{ t: 0, v: [from], ease: 'linear' as const }, { t: span, v: [from + 360 * Math.sign(perMs)] }];
      how = 'near';
    } else if (found) {
      const { points: one, turn, late } = onePeriod(tail, found, c.points[0]!.t);
      const fit = fitSteps(one, c.tol);
      steps = fit.steps;
      span = turn;
      wait = Math.round(late);
      how = fit.error <= 1.6 ? 'near' : 'rough';
    } else if (lap) {
      // A steady run: its repeated content says after how far it can start over. It begins where the page was read.
      span = lap;
      const k = run.at(-1)!.t - run[0]!.t;
      const by = run.at(-1)!.v.map((v, i) => ((v - run[0]!.v[i]!) * span) / k);
      const from = c.rest;
      steps = [{ t: 0, v: [...from], ease: 'linear' as const }, { t: span, v: from.map((v, i) => v + by[i]!) }];
      how = 'near';
      if (ring) {
        const turns = turnsOf(ring, go);
        if (!turns) return rec.skip(names(el), reason.on);
        rings.set(el, ring.items.map((i) => i.el));
        ring.items.forEach((item, i) => {
          const far = go * -ring.by;
          const to = (v: number): number[] => (by.some((n, k) => k === 1 && Math.abs(n) > Math.abs(by[0]!)) ? [0, v] : [v, 0]);
          add(item.el, '', [{ phase: n, how: 'near', names: ['translate'], trigger, durationMs: Math.round(span), delayMs: 0, iterations: 'infinite', direction: 'normal', fillMode: 'both', posterTimeMs: 0, steps: [
            { offset: 0, props: { translate: to(0) }, easing: { steps: 1, position: 'end' } }, { offset: turns[i]!, props: { translate: to(far) } }, { offset: 1, props: { translate: to(far) } },
          ] }]);
        });
      }
    } else {
      // A first jump into place is not part of the motion.
      const jump = all.findIndex((p, i) => i > 0 && i < all.length * 0.3 && p.v.some((x, k) => Math.abs(x - all[i - 1]!.v[k]!) > c.tol[k]! * 120));
      const one = all.slice(Math.max(0, jump)).slice(0, Math.round(5000 / FRAME)).map((p) => ({ t: p.t - all[0]!.t, v: p.v }));
      if (one.length < 30) return;
      steps = fitSteps(one, c.tol).steps;
      span = one.at(-1)!.t;
      direction = 'alternate';
      how = 'rough';
    }
    if (!(span > 30) || span > 600_000) return rec.skip(names(el), reason.on);
    for (const p of merge([{ name: c.name, steps, how }], 0, span)) add(el, '', [{ phase: n, how: p.how, names: p.names, trigger, steps: p.steps, durationMs: Math.round(span), delayMs: wait, iterations: 'infinite', direction, fillMode: 'both', posterTimeMs: wait }], origin);
  };
  const fitAll = (channels: readonly Channel[]) => {
    const out = [];
    const joint = channels.length > 1 ? fitSteps(channels[0]!.points.map((p, i) => ({ t: p.t, v: channels.flatMap((c) => c.points[i]?.v ?? c.points.at(-1)!.v) })), channels.flatMap((c) => c.tol)) : undefined;
    let at = 0;
    for (const c of channels) {
      const k = at;
      at += c.tol.length;
      if (joint && joint.error <= 1.2 && joint.steps.length <= 4) out.push({ name: c.name, how: 'near' as How, steps: joint.steps.map((s) => ({ ...s, v: s.v.slice(k, at) })) });
      else {
        const f = fitSteps(c.points, c.tol);
        out.push({ name: c.name, how: (f.error <= 1.6 ? 'near' : 'rough') as How, steps: f.steps });
      }
    }
    return out;
  };

  /** End of the stretch in which a loop kept going: many stop while they are off screen. */
  const runEnd = (list: readonly Moment[], a: number) => {
    let end = a;
    for (const m of list) if (m.t > end && m.t <= downEnd) {
      if (m.t - end > 1500 && end > a) break;
      end = m.t;
    }
    return end;
  };
  const loadEnd = rec.phases[0] ? quietEnd(0) : 0;
  for (const { el, list } of rec.tracks.values()) {
    if (!el.isConnected) continue;
    if (inRing.has(el)) continue;
    const follows = scrubbed.get(el) ?? new Set<string>();
    if (list.some((m) => m.t <= loadEnd)) timed(0, el, list, zero, loadEnd, 'load', drop(el, [0]), new Set());
    const done = new Set<string>(revealed.get(el));
    if (rec.endless.has(el) && !list.some((m) => m.t <= loadEnd - 200 && m.t > zero)) {
      // It ran whenever it was on screen: the longest run tells most.
      let best: { a: number; b: number; i: number } | undefined;
      rec.phases.forEach((p, i) => {
        // The first look at the next stop is written down as the last one here.
        if (!seen(p) || list.filter((m) => m.t > p.t && m.t < p.end - 1).length < 3) return;
        const b = runEnd(list, p.t);
        if (!best || b - p.t > best.b - best.a) best = { a: p.t, b, i };
      });
      if (best) timed(best.i, el, list, best.a, best.b, 'inView', drop(el, [best.i]), follows);
    }
    rec.phases.forEach((p, i) => {
      if (rec.endless.has(el) || p.kind !== 'stop' || !list.some((m) => m.t > p.t && m.t <= p.end)) return;
      // One that was still going when the page was scrolled on ends in one of the next stops.
      let b = p.end;
      for (let k = i + 1; rec.phases[k]?.kind === 'stop' && list.some((m) => m.t > b - 120 && m.t <= b) && list.some((m) => m.t > b && m.t <= b + 120) && b - p.t < 4000; k++) b = rec.phases[k]!.end;
      timed(i, el, list, p.t, b, 'inView', drop(el, [i]), new Set([...follows, ...done]));
      for (const n of revealed.get(el) ?? []) done.add(n);
    });
  }
  // What switches once at a scroll position and was not an entrance.
  for (const [el, { channels, fast }] of toggled) {
    const mine = channels.filter((c) => !revealed.get(el)?.has(c.name));
    for (const c of mine) {
      const turns = c.points.flatMap((p, i) => (i && !near(p.v, c.points[i - 1]!.v, c.tol, 1.5) ? [i] : []));
      if (turns.length !== 1) {
        rec.skip(names(el), reason.back);
        continue;
      }
      const i = turns[0]!;
      const [a, b] = [c.points[i - 1]!, c.points[i]!];
      const starts = near(a.v, c.rest, c.tol, 3);
      if (!starts && !near(b.v, c.rest, c.tol, 3)) continue;
      const [p] = merge([{ name: c.name, steps: [{ t: a.t, v: [...a.v], ease: 'linear' }, { t: b.t, v: [...b.v] }], how: 'rough' }], a.t, b.t - a.t);
      if (p) add(el, '', [scrollAnimation(el, p.steps, a.t, b.t, starts, { how: 'rough', names: p.names, ...(fast ? { smoothMs: fast } : {}) })]);
    }
  }

  // --- Hover ----------------------------------------------------------------------------------------------------------
  const hovered = new Set<string>();
  for (const h of hover.changes) {
    if (!h.el.isConnected || !h.on.isConnected) continue;
    const frame = restOf(h.el, h.which).frame;
    const { channels, origin } = channelsOf([0, 1], [h.before, h.after], h.before, h.size, undefined, frame);
    const groups = new Map<string, { t: Timing | undefined; list: Channel[] }>();
    for (const c of channels) {
      const q = MOVES.test(c.name) ? (h.timing.get('m') ?? h.timing.get('at')) : ['blur', 'brightness', 'contrast', 'saturate', 'grayscale', 'hueRotate'].includes(c.name) ? h.timing.get('filter') : h.timing.get(c.name.split(' ')[0]!);
      hovered.add(`${rec.ref(h.on)} ${rec.ref(h.el)}${h.which} ${c.name}`);
      const k = JSON.stringify(q ?? null);
      const g = groups.get(k) ?? { t: q, list: [] };
      g.list.push(c);
      groups.set(k, g);
    }
    for (const g of groups.values()) for (const p of merge(g.list.map((c) => ({ name: c.name, how: 'exact' as How, steps: [{ t: 0, v: [...c.points[0]!.v], ease: 'linear' as const }, { t: 1, v: [...c.points[1]!.v] }] })), 0, 1)) {
      react(h.on, h.el, h.which, [{ how: 'exact', names: p.names, trigger: 'hover', revert: true, from: from(h.on), steps: p.steps, durationMs: Math.max(1, Math.round(g.t?.duration ?? 1)), delayMs: Math.max(0, Math.round(g.t?.delay ?? 0)), easing: g.t?.ease ?? 'linear' }], origin);
    }
  }
  for (const { on, d } of hover.loops) {
    const rest = restOf(d.el, d.which);
    const { parts, origin } = partsOf(d, rest.v, rest.frame);
    react(on, d.el, d.which, parts.map((p) => ({ how: p.how, names: p.names, trigger: 'hover' as const, from: from(on), steps: p.steps, durationMs: Math.max(1, Math.round(d.duration)), delayMs: Math.max(0, Math.round(d.delay)), iterations: d.iterations, direction: d.direction, fillMode: d.fill })), origin);
  }
  rec.phases.forEach((phase, i) => {
    if (phase.kind !== 'hover') return;
    for (const { el, list } of rec.tracks.values()) {
      if (!el.isConnected || rec.endless.has(el) || !list.some((m) => m.t > phase.t && m.t <= phase.end) || under(el, list, phase.t)) continue;
      const on = rec.overOf(phase, el);
      if (!on?.isConnected) continue;
      const s = series(list, phase.t, phase.end);
      if (s.length < 2) continue;
      const frame = restOf(el).frame;
      const found = channelsOf(s.map((m) => m.t), s.map((m) => values(el, m)), values(el, s[0]!), s[0]!.size, undefined, frame);
      for (const c of without(found.channels, drop(el, [i]))) {
        const id = `${rec.ref(on)} ${rec.ref(el)} ${c.name}`;
        const part = activePart(c.points, c.tol);
        if (!part || hovered.has(id)) continue;
        hovered.add(id);
        const [a, b] = [part[0]!, part.at(-1)!];
        // The way back is the same curve, so only the end and one easing are kept.
        const one = fitSteps(part, c.tol, { max: 2 });
        const [p] = merge([{ name: c.name, how: one.error <= 1.6 ? 'near' : 'rough', steps: [{ t: a.t, v: [...a.v], ease: 'linear' }, { t: b.t, v: [...b.v] }] }], a.t, b.t - a.t);
        if (p) react(on, el, '', [{ how: p.how, names: p.names, trigger: 'hover', revert: true, from: from(on), steps: p.steps, durationMs: Math.max(1, Math.round(b.t - a.t)), delayMs: Math.max(0, Math.round(a.t - phase.t - FRAME)), easing: one.steps.length === 2 ? (one.steps[0]!.ease ?? 'linear') : 'easeOut' }], found.origin, i);
      }
    }
  });
  // What was tried on two things counts for everything built the same.
  for (const r of [...reacts]) for (const like of r.phase === undefined ? [] : (rec.alike.get(r.on) ?? [])) {
    const way = wayTo(r.on, r.el);
    const el = way && like.isConnected ? follow(like, way) : undefined;
    if (!el) continue;
    const [a, b] = [restOf(r.el, r.which).v, restOf(el, r.which).v];
    const same = r.list.filter((d) => d.names.every((n) => MOVES.test(n) || n === 'opacity' || JSON.stringify(a[n]) === JSON.stringify(b[n])));
    if (same.length) react(like, el, r.which, same.map((d) => ({ ...d, from: from(like) })), r.origin, r.phase);
  }
  const byElement = new Map<string, typeof reacts>();
  for (const r of reacts) byElement.set(rec.ref(r.el) + r.which, [...(byElement.get(rec.ref(r.el) + r.which) ?? []), r]);
  for (const list of byElement.values()) {
    // The pointer is over everything around it at once: the innermost one wins.
    const inside = list.filter((r) => r.on.contains(r.el)).sort((a, b) => (a.on === b.on ? 0 : a.on.contains(b.on) ? -1 : 1));
    for (const r of inside) add(r.el, r.which, r.list, r.origin);
    const beside = list.filter((r) => !r.on.contains(r.el));
    if (!beside.length || inside.length) continue;
    const ends = new Set(beside.map((r) => JSON.stringify(r.list.map((d) => d.steps.at(-1)))));
    if (ends.size > 1) rec.skip(names(beside[0]!.el), 'it reacts differently to several places');
    else add(beside[0]!.el, beside[0]!.which, beside[0]!.list, beside[0]!.origin);
  }

  // --- Pointer --------------------------------------------------------------------------------------------------------
  const sweeps = new Map<Element | undefined, number[]>();
  rec.phases.forEach((p, i) => p.kind === 'pointer' && sweeps.set(p.on, [...(sweeps.get(p.on) ?? []), i]));
  const followed = new Set<Element>();
  for (const [on, phases] of sweeps) {
    const first = rec.phases[phases[0]!]!, last = rec.phases[phases.at(-1)!]!;
    for (const { el, list } of rec.tracks.values()) {
      if (!el.isConnected || rec.endless.has(el) || followed.has(el) || !list.some((m) => m.t > first.t && m.t <= last.end) || under(el, list, first.t)) continue;
      const at = (i: number) => [...list].reverse().find((m) => m.t <= rec.phases[i]!.end + 0.01) ?? list[0]!;
      const mid = phases.filter((i) => rec.phases[i]!.at![0] === 0.5 && rec.phases[i]!.at![1] === 0.5);
      const center = values(el, at(mid[1] ?? mid[0]!));
      // The middle is visited several times; what looks different there each time moves for another reason.
      const middles = mid.slice(1).map((i) => values(el, at(i)));
      if (middles.length > 2 && channelsOf(middles.map((_v, i) => i), middles, center, list[0]!.size, undefined, restOf(el).frame).channels.some((c) => c.points.some((p) => !near(p.v, c.rest, c.tol, 6)))) {
        rec.skip(names(el), reason.own);
        continue;
      }
      const axes = (['x', 'y'] as const).map((axis, k) => {
        const own = phases.slice(1).filter((i) => rec.phases[i]!.at![1 - k] === 0.5);
        const byP = new Map(own.map((i) => [rec.phases[i]!.at![k]!, i]));
        const ps = [...byP.keys()].sort((a, b) => a - b);
        const looks = ps.map((p) => values(el, at(byP.get(p)!)));
        return { axis, ...channelsOf(ps, looks, center, list[0]!.size, undefined, restOf(el).frame) };
      });
      // What follows the scroll position may still be on its way after the page was scrolled to the thing under the pointer.
      for (const a of axes) a.channels = a.channels.filter((c) => !scrubbed.get(el)?.has(c.name));
      const used = axes.filter((a) => a.channels.length);
      if (!used.length) continue;
      followed.add(el);
      let smoothMs = rec.slow.get(el) ?? 0;
      for (const i of phases) {
        const steps = list.filter((m) => m.t > rec.phases[i]!.t && m.t <= rec.phases[i]!.end);
        if (steps.length < 4) continue;
        const ch = channelsOf(steps.map((m) => m.t), steps.map((m) => values(el, m)), values(el, steps.at(-1)!), steps[0]!.size).channels[0];
        if (ch) smoothMs = Math.max(smoothMs, catchUpMs(ch.points));
      }
      const two = used.length > 1;
      // Two turns on one element do not add up in browsers; matrices do.
      const turns = two && used.every((a) => a.channels.some((c) => c.name === 'rotate' || c.name === 'matrix'));
      used.forEach(({ axis, channels, origin }, n) => {
        let list = channels;
        if (turns) {
          const moves = channels.filter((c) => MOVES.test(c.name));
          list = [...channels.filter((c) => !MOVES.test(c.name)), asMatrix(moves)];
        }
        for (const c of list) {
          if (!MOVES.test(c.name) && two && n > 0 && used[0]!.channels.some((o) => o.name === c.name)) continue;
          const fit = fitSteps(c.points, c.tol, { linear: true, max: 5 });
          const steps = fit.steps.map((s) => ({ ...s, v: c.name === 'matrix' && n > 0 && s.v.length === 16 ? flatView(s.v) : s.v }));
          for (const p of merge([{ name: c.name, steps, how: fit.error <= 2 ? 'near' : 'rough' }], 0, 1)) add(el, '', [{ how: p.how, names: p.names, trigger: 'pointer', steps: p.steps, pointer: { axis, area: on ? 'self' : 'board', ...(smoothMs ? { smoothMs: Math.min(5000, Math.round(smoothMs)) } : {}) }, ...(two && p.names.every((m) => MOVES.test(m)) ? { composition: 'add' as const } : {}) }], origin);
        }
      });
      if (on && on !== el) for (const a of byTarget.get(rec.ref(el)) ?? []) if (a.trigger === 'pointer') {
        // The area is another element: Lakar measures the layer itself.
        a.how = 'rough';
      }
    }
  }

  // --- Result ---------------------------------------------------------------------------------------------------------
  const around = new Map<Element, { lin: DOMMatrix; loops: boolean }>();
  const loops = new Set<Element>([...rec.endless, ...rec.declared.filter((k) => k.d.iterations === 'infinite' && !k.scroll && !k.d.which).map((k) => k.d.el)]);
  /** Turn and scale of `el` and everything around it. */
  const world = (el: Element | null): { lin: DOMMatrix; loops: boolean } => {
    if (!el || el === document.documentElement) return { lin: new DOMMatrix(), loops: false };
    let w = around.get(el);
    if (!w) {
      const up = world(el.parentElement);
      const m = readLook(el).m!.split(' ').map(Number);
      const own = m.length === 16 ? [m[0]!, m[1]!, m[4]!, m[5]!] : m.length === 6 ? m.slice(0, 4) : [1, 0, 0, 1];
      around.set(el, (w = { lin: up.lin.multiply(new DOMMatrix([...own, 0, 0])), loops: up.loops || loops.has(el) }));
    }
    return w;
  };
  const places = new Map(rec.truth.filter((s) => s.kind === 'rest').map((s) => [s.ref, s]));
  const measured = new Map<Element, string>();
  for (const el of [...rec.moved(), ...reacts.map((r) => r.el), ...reacts.map((r) => r.on)]) if (el.isConnected && places.has(rec.ref(el))) measured.set(el, rec.ref(el));
  const parts: Part[] = [];
  for (const [el, ref] of measured) {
    const rest = places.get(ref)!;
    let up = el.parentElement;
    let veil = 1;
    for (; up && !measured.has(up); up = up.parentElement) veil *= Number(getComputedStyle(up).opacity);
    const cs = getComputedStyle(el);
    const hidden = cs.visibility !== 'visible' && el.parentElement && getComputedStyle(el.parentElement).visibility === cs.visibility;
    const own = restOf(el);
    const svg = own.frame && topOf(el);
    const box = svg ? svg.getBoundingClientRect() : undefined;
    const { lin } = world(svg ?? el.parentElement);
    if (up) rest.up = measured.get(up)!;
    parts.push({
      ref, ...(up ? { up: measured.get(up)! } : {}), rest, lin: [lin.a, lin.b, lin.c, lin.d], own: own.v.m!, size: own.frame?.size ?? sizeOf(el, ''), origin: svg ? [0.5, 0.5] : own.origin,
      middle: box ? [box.left + scrollX + box.width / 2, box.top + scrollY + box.height / 2] : [rest.x + rest.w / 2, rest.top + rest.h / 2],
      opacity: hidden ? Number(cs.opacity) : own.v.opacity![0]!, veil, ...(svg ? { drawn: true } : {}), loops: world(el).loops,
    });
  }
  rec.log('built');
  if (rec.tell) for (const el of loops) if (el.isConnected && el.childElementCount && [...byTarget.keys()].filter((r) => parts.some((p) => p.ref === r && p.loops)).length) console.log(`LKLOOP ${rec.ref(el)} ${names(el)} ${rec.endless.has(el)} holds ${[...measured.keys()].filter((e) => el.contains(e)).length}`);
  const replay = new Replay(parts, { width: innerWidth, height: innerHeight });
  // The jumps of the things in a row are right when the row is.
  const turning = new Set([...rings.values()].flat().map((e) => rec.ref(e)));
  for (const [ref, list] of byTarget) if (replay.parts.has(ref) && !turning.has(ref)) replay.plays.set(ref, list as Played[]);
  const byRef = new Map([...measured].map(([el, ref]) => [ref, el]));
  new Judge(replay, rec.truth as Sample[]).settle((ref, a, off) => {
    if (rec.tell) console.log(`LKGONE ${ref} ${a.trigger} ${names(byRef.get(ref)!)} [${a.phase ?? ''} ${a.delayMs ?? 0}+${a.durationMs ?? 0} ${a.iterations ?? ''}] ${Math.round(off.px)} px ${off.o.toFixed(2)} of ${Math.round(off.far)}, ${off.n} samples: ${JSON.stringify(a.steps).slice(0, 160)}`);
    rec.skip(names(byRef.get(ref)!), reason.far);
  }, (ref, trigger, off) => rec.tell && console.log(`LKKEPT ${ref} ${trigger} ${off.px.toFixed(2)} ${off.o.toFixed(3)} ${off.n}`));
  // For the check: which stop a reveal was copied from.
  if (rec.tell) for (const [ref, list] of replay.plays) {
    const a = list.find((a) => a.trigger === 'inView' && a.phase !== undefined);
    if (a) places.get(ref)!.plays = a.phase!;
  }
  rec.log('checked');
  for (const ref of byTarget.keys()) if (replay.parts.has(ref) && !turning.has(ref)) byTarget.set(ref, replay.plays.get(ref) as Draft[]);
  // The jumps only make sense in a row that runs.
  for (const [el, items] of rings) if (!byTarget.get(rec.ref(el))?.some((a) => a.iterations === 'infinite')) for (const i of items) byTarget.delete(rec.ref(i));

  const order = { scroll: 0, pointer: 1, load: 2, inView: 2, hover: 3 } as const;
  const animations: (CaptureAnimation & { score: number })[] = [];
  for (const [ref, list] of byTarget) {
    // Later ones win: what follows the page's scroll lies below what plays once and then lets go.
    list.sort((a, b) => order[a.trigger] - order[b.trigger]);
    for (const { parts: _parts, phase: _phase, on: _on, plain: _plain, ...a } of list) animations.push({ ref, ...a });
  }
  animations.sort((a, b) => b.score - a.score);
  const live: CaptureRecording['live'] = [];
  for (const el of document.querySelectorAll('canvas, video')) {
    const r = el.getBoundingClientRect();
    if (r.width < 8 || r.height < 8 || (part && !part.contains(el))) continue;
    live.push({ ref: rec.ref(el), kind: el instanceof HTMLVideoElement ? 'video' : rec.marks.webgl.has(el) ? 'webgl' : 'canvas' });
    wanted.set(el, rec.ref(el));
  }
  const skipped = [...rec.lost].map(([k, { reason, count }]) => ({ name: k.slice(0, k.indexOf('\n')).slice(0, 80), reason, count })).slice(0, 60);
  return {
    recording: { animations: animations.slice(0, 4000).map(({ score: _score, ...a }) => a), skipped, live: live.slice(0, 40) },
    refs: (el, p) => {
      if (!p) return wanted.get(el);
      const ref = rec.ref(el) + p[2]!;
      return pseudo.has(ref) ? ref : undefined;
    },
  };
}

const none = { span: 0, go: 1 } as { span: number; ring?: Ring; go: number };
/** How long a steadily moving row takes until it looks as it did at the start; 0 = it never does, or is not steady. */
function lapOf(el: Element, run: readonly Point[], c: Channel): { span: number; ring?: Ring; go: number } {
  const fit = fitSteps(run, c.tol, { linear: true, max: 2 });
  if (fit.error > 2 || fit.steps.length !== 2) return none;
  const [a, b] = [run[0]!, run.at(-1)!];
  const axis = Math.abs(b.v[0]! - a.v[0]!) >= Math.abs(b.v[1]! - a.v[1]!) ? 0 : 1;
  const speed = Math.abs(b.v[axis]! - a.v[axis]!) / (b.t - a.t);
  if (!(speed > 0)) return none;
  const go = Math.sign(b.v[axis]! - a.v[axis]!);
  const ring = ringOf(el, axis);
  const by = ring?.turned ? undefined : repeatOf(el, axis);
  return by ? { span: by / speed, go } : ring ? { span: ring.by / speed, ring, go } : none;
}

const areaOf = (el: Element) => {
  const r = el.getBoundingClientRect();
  return r.width * r.height;
};
/** The recorded values themselves as keyframes, for when a fitted curve is not close enough. */
function samplesOf(list: readonly { name: string; points: readonly Point[] }[], names: readonly string[], lo: number, hi: number): OutStep[] | undefined {
  const mine = list.filter((c) => names.includes(c.name));
  const some = (p: readonly Point[]) => (p.length <= PLAIN_MAX ? p : Array.from({ length: PLAIN_MAX }, (_, i) => p[Math.round((i * (p.length - 1)) / (PLAIN_MAX - 1))]!));
  const parts = merge(mine.map((c) => ({ name: c.name, how: 'near' as How, steps: some(c.points).map((p) => ({ t: p.t, v: [...p.v], ease: 'linear' as const })) })), lo, hi - lo || 1);
  return parts.length === 1 ? parts[0]!.steps : undefined;
}

const names = (el: Element) => `${el.localName}${el.classList[0] ? `.${el.classList[0]}` : ''}`.slice(0, 60);

function topOf(el: Element): SVGSVGElement | undefined {
  let top = (el as SVGElement).ownerSVGElement;
  while (top?.ownerSVGElement) top = top.ownerSVGElement;
  return top ?? undefined;
}

/** An element inside a drawing: how its coordinates map to the drawing's box. */
function frameOf(el: Element): Frame | undefined {
  const own = (el as SVGElement).ownerSVGElement;
  if (!own) return undefined;
  let top = own;
  while (top.ownerSVGElement) top = top.ownerSVGElement;
  const parent = el.parentElement as unknown as SVGGraphicsElement;
  const m = parent === (top as unknown) ? top.getCTM() : parent.getCTM?.();
  const cs = getComputedStyle(top);
  return { toBox: m ? new DOMMatrix([m.a, m.b, m.c, m.d, m.e, m.f]) : new DOMMatrix(), size: { w: px(cs.width), h: px(cs.height) } };
}

/** translate, rotate and scale at each point → one matrix channel (or the matrix itself). */
function asMatrix(moves: readonly Channel[]): Channel {
  const given = moves.find((c) => c.name === 'matrix');
  if (given) return given;
  const points = moves[0]!.points.map((p, i): Point => {
    const v = (n: string) => moves.find((c) => c.name === n)?.points[i]?.v;
    const m = new DOMMatrix();
    const [t, r, s] = [v('translate'), v('rotate'), v('scale')];
    if (t) m.translateSelf(t[0]!, t[1]!);
    if (r) m.rotateSelf(r[0]!);
    if (s) m.scaleSelf(s[0]!, s[1]!);
    return { t: p.t, v: [m.a, m.b, m.c, m.d, m.e, m.f] };
  });
  return { name: 'matrix', points, tol: tolerance('matrix', points[0]!.v, { w: 200, h: 200 }), rest: [1, 0, 0, 1, 0, 0] };
}

/** The second matrix of a pair leaves the depth to the first one: both would apply it. */
function flatView(v: readonly number[]): number[] {
  const m = [...v];
  const d = m[11]!;
  if (!d) return m;
  // view · R = m, with only -1/p below the diagonal: take the view off again.
  for (let c = 0; c < 4; c++) m[c * 4 + 3] = c === 3 ? 1 : 0;
  return m;
}
