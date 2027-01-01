// What changes while the pointer is over something: `:hover` rules are switched on through an attribute, one element at
// a time; elements with pointer handlers get the events a pointer would send. No clicks, no key presses.
import type { Ease } from '@lakar/codegen/capture-motion/reduce';
import { now, type Recording } from './record';
import { easeOf, type Size } from './shape';
import { numbers, readLook, sizeOf, type Values, type Which } from './style';
import { quantityOf, readDeclared, type Declared } from './declared';

const MARK = 'data-lakar-h';
const TRIGGERS_MAX = 260;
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
  const clean = (s: string) => s.replaceAll(mark, '').trim();
  let trigger = clean(selector.slice(begin, end));
  if (!trigger || /[>+~]$/.test(trigger)) trigger += '*';
  const m = /::?(before|after)\s*$/.exec(selector);
  let subject = clean(m ? selector.slice(0, m.index) : selector);
  if (/::/.test(subject)) return undefined;
  subject = subject.replace(/(^|[\s>+~(,])(?=$|[\s>+~),])/g, (x, p: string) => (/[>+~]/.test(p) ? `${p}*` : x));
  if (!subject || /[>+~]$/.test(subject)) subject += '*';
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
const shown = (el: Element) => area(el) > 16 && (!(el instanceof HTMLElement) || el.offsetParent !== null || getComputedStyle(el).position === 'fixed');
/** Text and drawings below `el` follow its colour. */
const colored = (el: Element) => [el, ...el.querySelectorAll('*')].filter((c) => c.closest('svg') || [...c.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.nodeValue!.trim()));

export function readHovers(rec: Recording, until: number, part?: Element): HoverResult {
  const out: HoverResult = { changes: [], loops: [] };
  const { rules, undo } = switchRules();
  const undoMark = (el: Element) => el.removeAttribute(MARK);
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
    const list = [...on].filter(([el]) => el !== document.body && el !== document.documentElement && (!part || part.contains(el)) && shown(el)).sort(([a], [b]) => a.getBoundingClientRect().top - b.getBoundingClientRect().top);
    if (list.length > TRIGGERS_MAX) rec.skip('hover', 'too many places react to the pointer', list.length - TRIGGERS_MAX);
    const known = new Set(document.getAnimations());
    const fresh = () => document.getAnimations().filter((a) => !known.has(a));
    let left = Math.min(list.length, TRIGGERS_MAX);
    for (const [el, rules] of list.slice(0, TRIGGERS_MAX)) {
      if (now() > until) {
        rec.skip('hover', 'there was no time left to try every place', left);
        break;
      }
      left--;
      const subjects = new Map<string, { el: Element; which: Which }>();
      const add = (e: Element, which: Which) => subjects.size < PARTS_MAX && shown(e) && subjects.set(`${rec.ref(e)}${which}`, { el: e, which });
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
      for (const s of [...subjects.values()]) if (!s.which) for (const c of colored(s.el).slice(0, 30)) add(c, '');
      const size = (s: { el: Element; which: Which }) => sizeOf(s.el, s.which);
      const ignore = () => undefined;
      const before = [...subjects.values()].map((s) => ({ ...s, size: size(s), v: numbers(readLook(s.el, s.which), size(s), s.el, ignore) }));
      el.setAttribute(MARK, '');
      const timing = new Map<string, Map<string, Timing>>();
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
          if (d) out.loops.push({ on: el, d });
          a.cancel();
        }
      }
      for (const s of before) {
        const after = numbers(readLook(s.el, s.which), size(s), s.el, (css) => rec.skip(css, 'Lakar cannot animate this property'));
        if (JSON.stringify(after) === JSON.stringify(s.v)) continue;
        out.changes.push({ on: el, el: s.el, which: s.which, before: s.v, after, size: s.size, timing: timing.get(`${rec.ref(s.el)}${s.which}`) ?? new Map() });
      }
      rec.sample('hover', [...subjects.values()].filter((s) => !s.which).map((s) => s.el), { on: rec.ref(el) });
      undoMark(el);
      for (const a of fresh()) if (a instanceof CSSTransition) a.finish();
        else a.cancel();
    }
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

/** Elements whose scripts react to the pointer entering. */
export async function playHovers(rec: Recording, until: number, part?: Element): Promise<void> {
  const list = [...rec.marks.hover].filter((el) => el.isConnected && (!part || part.contains(el)) && shown(el) && area(el) < innerWidth * innerHeight * 1.5).sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top);
  let left = list.length;
  let idle = 0;
  for (const el of list) {
    // A page with handlers everywhere that change nothing is not worth all the time there is.
    if (now() > until || idle > 40) {
      if (now() > until) rec.skip('hover', 'there was no time left to try every place', left);
      break;
    }
    left--;
    const at = middle(el);
    const before = [...rec.tracks.values()].reduce((n, t) => n + t.list.length, rec.declared.length);
    await rec.pointerAt({ kind: 'hover', on: el }, () => enter(el, at), { quiet: 120, max: 1600, until });
    if ([...rec.tracks.values()].reduce((n, t) => n + t.list.length, rec.declared.length) === before) idle++;
    else idle = 0;
    await rec.pointerAt({ kind: 'end' }, () => leave(el, at), { quiet: 120, max: 1600, until, settle: true });
  }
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
