// What changes while the pointer is over something: `:hover` rules are switched on through an attribute, one element at
// a time; elements with pointer handlers get the events a pointer would send. No clicks, no key presses.
import type { Ease } from '@lakar/codegen/capture-motion/reduce';
import { now, type Recording } from './record';
import { easeOf, type Size } from './shape';
import { numbers, readLook, sizeOf, type Values, type Which } from './style';
import { quantityOf, readDeclared, type Declared } from './declared';

const MARK = 'data-lakar-h';
const TRIGGERS_MAX = 1200;
const PARTS_MAX = 60;

export type Timing = { duration: number; delay: number; ease: Ease };
/** One element that looks different while the pointer is on `on`. */
export type HoverChange = { on: Element; el: Element; which: Which; before: Values; after: Values; size: Size; /** By quantity; `''` = everything else. */ timing: Map<string, Timing> };
export type HoverResult = { changes: HoverChange[]; loops: { on: Element; d: Declared }[] };

type HoverRule = { trigger: string; subject: string; which: Which };

/** Split at commas outside parentheses and brackets. */
function parts(s: string): string[] {
  const out: string[] = [];
  let depth = 0, from = 0;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\') i++;
    else if (/[([]/.test(s[i]!)) depth++;
    else if (/[)\]]/.test(s[i]!)) depth--;
    else if (s[i] === ',' && depth === 0) {
      out.push(s.slice(from, i));
      from = i + 1;
    }
  }
  return [...out, s.slice(from)].map((x) => x.trim()).filter(Boolean);
}

/** `.card:hover .icon` (with `:hover` already replaced by the mark) → the element to point at, and the one that changes. */
export function readSelector(selector: string): HoverRule | undefined {
  const mark = `[${MARK}]`;
  const at = selector.lastIndexOf(mark);
  if (at < 0) return undefined;
  const walk = (i: number, by: -1 | 1, stop: RegExp) => {
    let depth = 0;
    for (; i >= 0 && i < selector.length; i += by) {
      const c = selector[i]!;
      if (selector[i - 1] === '\\') continue;
      if (c === (by < 0 ? ')' : '(') || c === (by < 0 ? ']' : '[')) depth++;
      else if (c === (by < 0 ? '(' : ')') || c === (by < 0 ? '[' : ']')) {
        if (depth === 0) return i;
        depth--;
      } else if (depth === 0 && stop.test(c)) return i;
    }
    return i;
  };
  // The list item around the mark (also inside `:is(…)`), and the end of the compound the mark is part of.
  const begin = walk(at - 1, -1, /,/) + 1;
  const end = walk(at + mark.length, 1, /[\s>+~,]/);
  if (/:not\($/.test(selector.slice(0, begin))) return undefined;
  // A mark that stands alone (`:hover > .icon`) means any element.
  const clean = (s: string) => s.replace(/(^|[\s>+~(,])\[data-lakar-h\]/g, '$1*').replaceAll(mark, '').trim();
  const trigger = clean(selector.slice(begin, end));
  const m = /::?(before|after)\s*$/.exec(selector);
  const before = m ? selector.slice(0, m.index) : selector;
  const subject = clean(/(^|[\s>+~])$/.test(before) ? `${before}*` : before);
  if (/::/.test(subject)) return undefined;
  return { trigger, subject, which: m ? (`::${m[1]}` as Which) : '' };
}

/** Turn every `:hover` in the page's style sheets into the mark. Returns what the rules say, and how to undo it. */
function switchRules(): { rules: HoverRule[]; undo: () => void } {
  const rules: HoverRule[] = [];
  const undo: (() => void)[] = [];
  let count = 0;
  const visit = (list: CSSRuleList, parent: string) => {
    for (const r of list) {
      if (++count > 60_000) return;
      let own = parent;
      if (r instanceof CSSStyleRule) {
        const was = r.selectorText;
        const full = was.includes('&') ? was.replaceAll('&', `:is(${parent || ':root'})`) : parent ? `:is(${parent}) ${was}` : was;
        own = full;
        if (/(?<!\\):hover/.test(was)) {
          try {
            r.selectorText = was.replace(/(?<!\\):hover/g, `[${MARK}]`);
            undo.push(() => (r.selectorText = was));
          } catch {
            continue;
          }
        }
        if (/(?<!\\):hover/.test(full)) for (const s of parts(full.replace(/(?<!\\):hover/g, `[${MARK}]`))) {
          const rule = readSelector(s);
          if (rule) rules.push(rule);
        }
      } else if (r instanceof CSSMediaRule && !matchMedia(r.conditionText).matches) continue;
      const inner = (r as CSSGroupingRule).cssRules;
      if (inner?.length) visit(inner, own);
    }
  };
  for (const s of [...document.styleSheets, ...document.adoptedStyleSheets]) {
    try {
      if (!s.disabled && (!s.media.mediaText || matchMedia(s.media.mediaText).matches)) visit(s.cssRules, '');
    } catch {
      // A style sheet from another site that may not be read.
    }
  }
  return { rules, undo: () => undo.forEach((f) => f()) };
}

const query = (root: ParentNode, sel: string): Element[] => {
  try {
    return [...root.querySelectorAll(sel)];
  } catch {
    return [];
  }
};
const area = (el: Element) => {
  const r = el.getBoundingClientRect();
  return r.width * r.height;
};
/** Large and near the top of the page comes first. */
const weight = (el: Element) => {
  const r = el.getBoundingClientRect();
  return Math.min(r.width * r.height, innerWidth * innerHeight) / (1 + Math.max(0, r.top + scrollY) / innerHeight);
};
const shown = (el: Element) => area(el) > 16 && (!(el instanceof HTMLElement) || el.offsetParent !== null || getComputedStyle(el).position === 'fixed');
/** Text and drawings below `el` follow its colour. */
const colored = (el: Element) => [el, ...el.querySelectorAll('*')].filter((c) => c.closest('svg') || [...c.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.nodeValue!.trim()));

export function readHovers(rec: Recording, until: number, part?: Element): HoverResult {
  const out: HoverResult = { changes: [], loops: [] };
  const { rules, undo } = switchRules();
  try {
    const seen = new Set<string>();
    const on = new Map<Element, { subject: string; which: Which }[]>();
    for (const r of rules) {
      const k = `${r.trigger}|${r.subject}|${r.which}`;
      if (seen.has(k) || /^(\*|html|body|:root)$/.test(r.trigger)) continue;
      seen.add(k);
      for (const el of query(document, r.trigger).slice(0, 400)) {
        if (!on.has(el)) on.set(el, []);
        on.get(el)!.push(r);
      }
    }
    const places = [...on].filter(([el]) => el !== document.body && el !== document.documentElement && (!part || part.contains(el)) && shown(el)).sort(([a], [b]) => weight(b) - weight(a));
    if (places.length > TRIGGERS_MAX) rec.skip('hover', 'too many places react to the pointer', places.length - TRIGGERS_MAX);
    const known = new Set(document.getAnimations());
    const fresh = () => document.getAnimations().filter((a) => !known.has(a));
    type Target = { el: Element; which: Which };
    const ignore = () => undefined;
    const keyOf = (s: Target) => `${rec.ref(s.el)}${s.which}`;
    const subjectsOf = (el: Element, rules: readonly Omit<HoverRule, 'trigger'>[]): Target[] => {
      const out = new Map<string, Target>();
      const add = (e: Element, which: Which) => out.size < PARTS_MAX && shown(e) && out.set(keyOf({ el: e, which }), { el: e, which });
      for (const r of rules) {
        let hit = false;
        try {
          hit = el.matches(r.subject);
        } catch {
          continue;
        }
        if (hit) add(el, r.which);
        for (const e of query(el, r.subject).slice(0, PARTS_MAX)) add(e, r.which);
        if (/[+~]/.test(r.subject)) for (const e of query(el.parentElement ?? el, r.subject).slice(0, 12)) add(e, r.which);
      }
      for (const s of [...out.values()]) if (!s.which) for (const c of colored(s.el).slice(0, 30)) add(c, '');
      return [...out.values()];
    };
    type Place = { on: Element; list: Target[] };
    /** Switch on the rules of several places that have nothing to do with each other, and write down what changes. */
    const play = (group: readonly Place[], alone: boolean): Place[] => {
      const look = (s: Target) => {
        const size = sizeOf(s.el, s.which);
        return { ...s, size, v: numbers(readLook(s.el, s.which), size, s.el, ignore) };
      };
      const before = group.map((g) => g.list.map(look));
      const was = rec.places(group.flatMap((g) => g.list.flatMap((s) => (s.which ? [] : [s.el]))));
      for (const g of group) g.on.setAttribute(MARK, '');
      const owner = new Map(group.flatMap((g) => g.list.map((s) => [keyOf(s), g.on] as const)));
      const timing = new Map<string, Map<string, Timing>>();
      const loops: HoverResult['loops'] = [];
      for (const a of fresh()) {
        const effect = a.effect as KeyframeEffect | null;
        if (!effect?.target) continue;
        const k = `${rec.ref(effect.target)}${effect.pseudoElement ?? ''}`;
        const t = effect.getComputedTiming();
        if (a instanceof CSSTransition) {
          const q = quantityOf(a.transitionProperty.replace(/-([a-z])/g, (_x, c: string) => c.toUpperCase()));
          const own = timing.get(k) ?? new Map<string, Timing>();
          const one = { duration: Number(t.duration), delay: Number(t.delay ?? 0), ease: easeOf(effect.getTiming().easing) ?? { cubicBezier: [0.25, 0.1, 0.25, 1] as [number, number, number, number] } };
          if (q) own.set(q, one);
          timing.set(k, own);
          a.finish();
        } else if (a instanceof CSSAnimation) {
          const d = readDeclared(a, (css) => rec.skip(css, 'Lakar cannot animate this property'));
          const from = owner.get(k) ?? group.find((g) => g.on.contains(effect.target))?.on;
          if (d && from) loops.push({ on: from, d });
          a.cancel();
        }
      }
      const again: Place[] = [];
      group.forEach((g, i) => {
        const changes: HoverChange[] = [];
        for (const s of before[i]!) {
          const size = sizeOf(s.el, s.which);
          const after = numbers(readLook(s.el, s.which), size, s.el, (css) => rec.skip(css, 'Lakar cannot animate this property'));
          if (JSON.stringify(after) === JSON.stringify(s.v)) continue;
          changes.push({ on: g.on, el: s.el, which: s.which, before: s.v, after, size: s.size, timing: timing.get(keyOf(s)) ?? new Map() });
        }
        // What changes its size pushes others around, so it is looked at on its own.
        if (!alone && changes.some((c) => ['width', 'height', 'at'].some((n) => JSON.stringify(c.before[n]) !== JSON.stringify(c.after[n])))) return again.push(g);
        out.changes.push(...changes);
        out.loops.push(...loops.filter((l) => l.on === g.on));
        rec.sample('hover', g.list.flatMap((s) => (s.which ? [] : [s.el])), { on: rec.ref(g.on) }, was);
        return undefined;
      });
      for (const g of group) g.on.removeAttribute(MARK);
      for (const a of fresh()) if (a instanceof CSSTransition) a.finish();
        else a.cancel();
      return again;
    };
    // Places that neither lie in each other nor change the same things can be tried at the same time.
    const groups: { list: Place[]; on: Set<Element>; around: Set<Element>; used: Set<string> }[] = [];
    for (const [el, rules] of places.slice(0, TRIGGERS_MAX)) {
      if (now() > until) break;
      const one: Place = { on: el, list: subjectsOf(el, rules) };
      if (!one.list.length) continue;
      const above = chain(el);
      let g = groups.find((g) => g.list.length < 60 && !g.around.has(el) && !above.some((e) => g.on.has(e)) && !one.list.some((s) => g.used.has(keyOf(s))));
      if (!g) groups.push((g = { list: [], on: new Set(), around: new Set(), used: new Set() }));
      g.list.push(one);
      g.on.add(el);
      for (const e of above) g.around.add(e);
      for (const s of one.list) g.used.add(keyOf(s));
    }
    let done = places.slice(0, TRIGGERS_MAX).length - groups.reduce((n, g) => n + g.list.length, 0);
    const alone: Place[] = [];
    for (const g of groups) {
      if (now() > until) break;
      const again = play(g.list, false);
      alone.push(...again);
      done += g.list.length - again.length;
    }
    for (const g of alone) {
      if (now() > until) break;
      play([g], true);
      done++;
    }
    const left = Math.min(places.length, TRIGGERS_MAX) - done;
    if (now() > until && left > 0) rec.skip('hover', 'there was no time left to try every place', left);
  } finally {
    undo();
    for (const a of document.getAnimations()) if (a instanceof CSSTransition && a.playState !== 'finished' && Number(a.currentTime ?? 0) === 0) a.finish();
  }
  return out;
}

const send = (el: Element, kind: 'pointer' | 'mouse', type: string, at: { x: number; y: number }, bubbles: boolean, from: Element | null = null) => {
  const init = { bubbles, cancelable: bubbles, composed: true, view: null, clientX: at.x, clientY: at.y, screenX: at.x, screenY: at.y, relatedTarget: from };
  el.dispatchEvent(kind === 'pointer' ? new PointerEvent(`pointer${type}`, { ...init, pointerType: 'mouse', isPrimary: true, pointerId: 1 }) : new MouseEvent(`mouse${type}`, init));
};
const both = (el: Element, type: string, at: { x: number; y: number }, bubbles: boolean) => {
  send(el, 'pointer', type, at, bubbles);
  send(el, 'mouse', type, at, bubbles);
};
const chain = (el: Element) => {
  const out: Element[] = [];
  for (let e: Element | null = el; e; e = e.parentElement) out.push(e);
  return out;
};
export function enter(el: Element, at: { x: number; y: number }): void {
  both(el, 'over', at, true);
  for (const e of chain(el).reverse()) both(e, 'enter', at, false);
  both(el, 'move', at, true);
}
export function leave(el: Element, at: { x: number; y: number }): void {
  both(el, 'out', at, true);
  for (const e of chain(el)) both(e, 'leave', at, false);
}
const middle = (el: Element) => {
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
};

/** Same elements with the same classes inside: parts of a page that are made by the same code. */
function build(el: Element): string {
  const one = (e: Element) => `${e.localName}.${[...e.classList].sort().join('.')}`;
  const inside = [...el.querySelectorAll('*')].filter((e) => !e.closest('svg') || e.localName === 'svg').slice(0, 40);
  return `${one(el)}|${el.parentElement ? one(el.parentElement) : ''}|${inside.map(one).join(' ')}`;
}
/** The way from `top` down to `el`, as places among the children. */
export function wayTo(top: Element, el: Element): number[] | undefined {
  const out: number[] = [];
  for (let e = el; e !== top; e = e.parentElement) {
    if (!e.parentElement) return undefined;
    out.unshift([...e.parentElement.children].indexOf(e));
  }
  return out;
}
export const follow = (top: Element, way: readonly number[]): Element | undefined => way.reduce<Element | undefined>((e, i) => e?.children[i], top);

/** Elements whose scripts react to the pointer entering. Of those that are built the same, two are tried for all. */
export async function playHovers(rec: Recording, until: number, part?: Element): Promise<void> {
  const list = [...rec.marks.hover].filter((el) => el.isConnected && (!part || part.contains(el)) && shown(el) && area(el) < innerWidth * innerHeight * 1.5).sort((a, b) => weight(b) - weight(a));
  if (!list.length && rec.marks.hover.size && !part && ![...rec.marks.hover].some((el) => el.isConnected)) rec.skip('hover', 'the page replaced these parts while it was played', rec.marks.hover.size);
  const kinds = new Map<string, Element[]>();
  for (const el of list) {
    const k = build(el);
    kinds.set(k, [...(kinds.get(k) ?? []), el]);
  }
  /** What the pointer changed in each element it was on, by the way there; `undefined` = nothing. */
  const what = new Map<Element, string | undefined>();
  const strangers = new Map<Element, number>();
  let lately: readonly Element[] = [];
  /** The pointer on every element of `group` at once; false = something outside them changed, so nobody knows by which. */
  const play = async (group: readonly Element[], whole: boolean): Promise<boolean> => {
    const at = group.map(middle);
    const t0 = now(), p0 = rec.t;
    const count = new Map([...rec.tracks.values()].map((t) => [t.el, t.list.length]));
    const known = rec.declared.length;
    // The part of the page around each place: what lies in none of them moves for another reason.
    const parts = group.map((g) => chain(g).slice(0, 7).findLast((a) => a !== document.body && area(a) < innerWidth * innerHeight * 1.2) ?? g);
    await rec.pointerAt({ kind: 'hover', ...(group.length > 1 ? { group, parts } : { on: group[0]! }) }, () => group.forEach((el, i) => enter(el, at[i]!)), { quiet: 120, idle: 80, max: 1600, until });
    // What is still on its way back from the last try says nothing about this one.
    const late = (e: Element) => lately.some((g) => g.contains(e)) && !group.some((g) => g.contains(e));
    const moved = new Set([...rec.tracks.values()].filter((t) => !rec.endless.has(t.el) && !rec.aside.has(t.el) && t.list.length > (count.get(t.el) ?? 1)).map((t) => t.el));
    for (const k of rec.declared.slice(known)) if (!rec.aside.has(k.d.el)) moved.add(k.d.el);
    for (const e of moved) if (late(e)) moved.delete(e);
    lately = group;
    const runs = (e: Element) => [...rec.endless].some((r) => r !== e && r.contains(e)) && !group.some((g) => g.contains(e));
    for (const e of moved) if (!parts.some((p) => p.contains(e)) || runs(e)) {
      rec.aside.add(e);
      moved.delete(e);
    }
    const outside = [...moved].filter((e) => !group.some((g) => g.contains(e)));
    if (rec.tell && outside.length) console.log(`LKOUT ${group.length} ${outside.map((e) => `${rec.ref(e)} ${e.localName}.${e.classList[0] ?? ''} ${strangers.get(e) ?? 0}`).join(', ').slice(0, 200)}`);
    const phase = rec.phases.at(-1)!;
    const byWhich = (e: Element) => (group.length > 1 ? rec.overOf(phase, e) : group[0]);
    const clear = group.length === 1 || outside.every((e) => byWhich(e));
    // What answers to things that have nothing to do with each other answers to everything.
    if (whole && group.length > 1) for (const e of outside) {
      strangers.set(e, (strangers.get(e) ?? 0) + 1);
      if (strangers.get(e)! >= 2) rec.aside.add(e);
    }
    if (clear) for (const el of group) what.set(el, [...moved].map((e) => (el.contains(e) ? wayTo(el, e)!.join('.') : byWhich(e) === el ? `outside ${rec.ref(e)}` : '')).filter(Boolean).sort().join(' ') || (moved.has(el) ? 'self' : undefined));
    else rec.forget();
    await rec.pointerAt({ kind: 'end' }, () => group.forEach((el, i) => leave(el, at[i]!)), { quiet: 200, ...(moved.size ? {} : { idle: 20 }), max: 1600, until, settle: true, step: 50 });
    if (rec.tell) console.log(`LKPLAY ${group.length} ${clear} ${Math.round(now() - t0)} ms page ${Math.round(rec.t - p0)} moved ${[...moved].slice(0, 6).map((e) => rec.ref(e))}`);
    return clear;
  };
  /** Try all of `els`, those that have nothing to do with each other at the same time. */
  const playEach = async (els: readonly Element[]): Promise<void> => {
    const groups: { list: Element[]; around: Set<Element> }[] = [];
    for (const el of els) {
      const above = chain(el);
      // Neighbours in one menu or list often answer together.
      const near = new Set(above.slice(0, 4));
      let g = groups.find((g) => g.list.length < 24 && !g.around.has(el) && !g.list.some((o) => el.contains(o) || o.contains(el)) && !above.slice(1, 4).some((e) => g.around.has(e)));
      if (!g) groups.push((g = { list: [], around: new Set() }));
      g.list.push(el);
      for (const e of near) g.around.add(e);
    }
    // Where something outside changed, halves tell which of them it was.
    const waiting = groups.map((g) => g.list);
    for (let n = 0, list = waiting.shift(); list && now() <= until; list = waiting.shift()) {
      if (await play(list, n++ < groups.length)) continue;
      const half = Math.ceil(list.length / 2);
      waiting.push(list.slice(0, half), list.slice(half));
    }
  };
  const all = [...kinds.values()];
  // What moves while nothing is touched is not moved by the pointer.
  const before = new Map([...rec.tracks.values()].map((t) => [t.el, t.list.length]));
  const known = rec.declared.length;
  await rec.pointerAt({ kind: 'end' }, () => undefined, { quiet: 1500, max: 1500, until: Math.min(until, now() + 1500) });
  for (const t of rec.tracks.values()) if (t.list.length > (before.get(t.el) ?? 1)) rec.idle.add(t.el);
  for (const k of rec.declared.slice(known)) rec.idle.add(k.d.el);
  for (const el of rec.idle) rec.aside.add(el);
  await playEach(all.map((same) => same[0]!));
  if (rec.tell) console.log(`LKKINDS ${all.map((same) => `${same.length}${what.has(same[0]!) ? (what.get(same[0]!) === undefined ? '-' : '+') : '?'} ${same[0]!.localName}.${same[0]!.classList[0] ?? ''}`).join(', ').slice(0, 280)}`);
  // Where the first one did nothing, the others do nothing either. Kinds with many elements are checked first.
  await playEach(all.filter((same) => same.length > 1 && what.get(same[0]!) !== undefined).sort((a, b) => b.length - a.length).map((same) => same[1]!));
  const rest: Element[] = [];
  let spared = 0;
  for (const [first, second, ...others] of all) {
    if (what.has(first!) && what.get(first!) === undefined) {
      spared += others.length + (second ? 1 : 0);
      continue;
    }
    if (!others.length || !what.has(first!) || !what.has(second!)) continue;
    if (what.get(first!) !== what.get(second!) || what.get(first!)?.includes('outside')) rest.push(...others);
    else {
      spared += others.length;
      if (what.get(first!) !== undefined) rec.alike.set(first!, others);
    }
  }
  await playEach(rest);
  rec.log(`hover kinds ${all.length}, differing ${rest.length}`);
  const left = list.length - what.size - spared;
  if (left > 0) rec.skip('hover', 'there was no time left to try every place', left);
}

const SWEEP = [0, 0.25, 0.5, 0.75, 1];
/** Move the pointer across the window, or across elements that follow it, one axis at a time. */
export async function playPointer(rec: Recording, until: number, part?: Element): Promise<void> {
  const sweep = async (on: Element | undefined) => {
    const area = () => on?.getBoundingClientRect() ?? new DOMRect(0, 0, innerWidth, innerHeight);
    const go = async (px: number, py: number) => {
      const r = area();
      const at = { x: r.left + r.width * Math.min(0.999, px), y: r.top + r.height * Math.min(0.999, py) };
      const el = on ?? document.body;
      await rec.pointerAt({ kind: 'pointer', ...(on ? { on } : {}), at: [px, py] }, () => both(el, 'move', at, true), { quiet: 80, max: 1800, until: Math.min(until, now() + 900), settle: true });
    };
    if (on) enter(on, middle(on));
    await go(0.5, 0.5);
    for (const p of SWEEP) await go(p, 0.5);
    await go(0.5, 0.5);
    for (const p of SWEEP) await go(0.5, p);
    await go(0.5, 0.5);
    if (on) await rec.pointerAt({ kind: 'end' }, () => leave(on, middle(on)), { quiet: 80, max: 1200, until, settle: true });
  };
  if (rec.marks.page && !part) await sweep(undefined);
  const list = [...rec.marks.move].filter((el) => el.isConnected && (!part || part.contains(el)) && shown(el)).slice(0, 24);
  for (const el of list) {
    if (now() > until) {
      rec.skip('pointer', 'there was no time left to try every place');
      break;
    }
    el.scrollIntoView({ block: 'center', behavior: 'instant' });
    await rec.frames(2);
    await sweep(el);
  }
  // Back to the middle, where the page looks as if no pointer was there.
  if (rec.marks.page && list.length && !part) await rec.pointerAt({ kind: 'end' }, () => both(document.body, 'move', { x: innerWidth / 2, y: innerHeight / 2 }, true), { quiet: 80, max: 1800, until: now() + 900, settle: true });
}
