// Plays a page from its first frame and writes down everything that moves: what the page declares is copied
// (`declared.ts`), what its scripts do is measured frame by frame. Runs in the reader's own JavaScript world; with the
// clock of `@lakar/codegen/capture-motion/clock` in the page's world every frame is exactly as long as it says.
import { CLOCK_EVENT, CLOCK_MARK } from '@lakar/codegen/capture-motion/clock';
import { watchHidden } from '../reveal';
import { readDeclared, type Declared } from './declared';
import { readLook, sizeOf, type Look } from './style';
import type { Size } from './shape';

export const FRAME = 1000 / 60;
const TRACKS_MAX = 900;
const DECLARED_MAX = 2500;
const WATCHED_MAX = 300;
const PAGE_MAX = 40_000;
const REAL = ['mouse', 'pointer'].flatMap((k) => ['move', 'over', 'out', 'enter', 'leave'].map((t) => k + t));

export type Moment = { t: number; y: number; look: Look; size: Size };
export type Track = { el: Element; list: Moment[] };
export type Phase = { kind: 'load' | 'stop' | 'back' | 'again' | 'hover' | 'pointer' | 'end'; t: number; end: number; y: number; /** Hover and pointer: element under the pointer. */ on?: Element; /** Pointer: position in the area, 0–1. */ at?: [number, number] };
export type Kept = { d: Declared; at: number; phase: number; anim: Animation; /** Tied to the scroll position by the browser. */ scroll?: { y: number; p: number }[]; on?: Element; done?: boolean };
/** Where pinned (`fixed`, `sticky`) elements are on the page at scroll positions. */
export type Pin = { el: Element; list: { y: number; top: number }[] };
export type Truth = { kind: Phase['kind'] | 'rest'; t: number; y: number; on?: string; at?: [number, number]; ref: string; x: number; top: number; w: number; h: number; tall: number; /** Distance from the top without transforms. */ l: number; o: number };

/** Where the page's layout puts an element. */
function laidAt(el: Element): number {
  let top = 0;
  for (let e = (el instanceof HTMLElement ? el : el.closest('svg')?.parentElement) as HTMLElement | null; e; e = e.offsetParent as HTMLElement | null) top += e.offsetTop;
  return top;
}

export const now = () => performance.now();
const raf = () => Promise.race([new Promise<void>((r) => requestAnimationFrame(() => r())), new Promise<void>((r) => setTimeout(r, 200))]);

export class Recording {
  t = 0;
  clock = false;
  /** Virtual time the first content was there. */
  zero = 0;
  phases: Phase[] = [];
  tracks = new Map<Element, Track>();
  declared: Kept[] = [];
  pins = new Map<Element, Pin>();
  /** Quantities of an element that a declared animation sets, per phase. */
  owned = new Map<Element, Map<number, Set<string>>>();
  lost = new Map<string, { reason: string; count: number }>();
  marks = { hover: new Set<Element>(), move: new Set<Element>(), webgl: new Set<Element>(), page: false };
  endless = new Set<Element>();
  hidden?: ReturnType<typeof watchHidden>;
  lastChange = 0;
  truth: Truth[] | undefined;
  private lastTruth = -1e9;
  private real = 0;
  /** How long the browser takes to draw a frame, ms. */
  private paint = 16;
  private known = new WeakMap<Animation, Kept | null>();
  private active = new Set<Kept>();
  private watched = new Set<Element>();
  private variables = new Map<Element, { looks: Map<Element, string>; seen: number; moving?: Element[] }>();
  private watch = new MutationObserver((r) => this.buffer.push(...r));
  private buffer: MutationRecord[] = [];
  private names = new WeakMap<Element, string>();
  private seq = 0;
  private curtain?: CSSStyleSheet;
  private ready?: () => void;
  private opened: Promise<void>;
  /** While the scroll position or the pointer drives the page, transitions are only the way there. */
  private settling = false;

  private skips: (el: Element) => boolean;

  constructor(opts: { truth?: boolean; /** Nobody watches the page, so it need not be painted. */ unseen?: boolean; /** Elements that are not the page's. */ skip?: (el: Element) => boolean } = {}) {
    if (opts.truth) this.truth = [];
    this.skips = opts.skip ?? (() => false);
    document.addEventListener(CLOCK_MARK, (e) => this.onMark(e), true);
    // The real pointer (browsers send one move when a page opens) would be recorded as motion of the page.
    for (const t of REAL) addEventListener(t, this.block, true);
    (globalThis as { navigation?: EventTarget }).navigation?.addEventListener('navigate', this.stay);
    if (opts.unseen) this.veil(true);
    this.send('hold');
    this.real = now();
    this.watch.observe(document, { attributes: true, attributeOldValue: true, subtree: true, attributeFilter: ['style', 'class', 'transform', 'd', 'stroke-dashoffset', 'stroke-dasharray', 'opacity', 'fill', 'stroke', 'cx', 'cy', 'x', 'y', 'data-state', 'data-open', 'aria-expanded'] });
    const go = new Promise<void>((r) => (this.ready = r));
    this.opened = this.load(go);
  }

  /** Nobody watches while the page plays: an invisible page is not painted, which is most of the work on many sites. */
  private veil(on: boolean): void {
    const others = document.adoptedStyleSheets.filter((s) => s !== this.curtain);
    if (on && !this.curtain) {
      this.curtain = new CSSStyleSheet();
      this.curtain.replaceSync(':root { opacity: 0 !important }');
    }
    document.adoptedStyleSheets = on ? [...others, this.curtain!] : others;
  }

  /** A stable name for an element, used in what is sent to Lakar. */
  ref(el: Element): string {
    let name = this.names.get(el);
    if (!name) this.names.set(el, (name = `m${++this.seq}`));
    return name;
  }
  skip(name: string, reason: string, count = 1): void {
    const k = `${name}\n${reason}`;
    const hit = this.lost.get(k);
    if (hit) hit.count += count;
    else this.lost.set(k, { reason, count });
  }

  private send(cmd: string) {
    document.dispatchEvent(new CustomEvent(CLOCK_EVENT, { detail: cmd }));
  }
  private onMark(e: Event) {
    const what = (e as CustomEvent).detail;
    if (what === 'ready') this.clock = true;
    else if (what === 'page-move') this.marks.page = true;
    else if (e.target instanceof Element && (what === 'hover' || what === 'move' || what === 'webgl')) this.marks[what as 'hover'].add(e.target);
  }

  get phase(): number {
    return this.phases.length - 1;
  }
  enter(p: Omit<Phase, 't' | 'end' | 'y'>): Phase {
    this.leave();
    const next = { ...p, t: this.t, end: this.t, y: scrollY };
    this.phases.push(next);
    this.lastTruth = -1e9;
    return next;
  }
  private leave() {
    const last = this.phases.at(-1);
    if (last) last.end = this.t;
  }

  /** One frame of `ms`. Without the clock this is however much time has passed. */
  tick(ms = FRAME): void {
    if (this.clock) {
      this.send(`tick ${ms}`);
      this.t += ms;
    } else {
      const t = now();
      this.t += t - this.real;
      this.real = t;
    }
    this.look();
  }
  /** Let the browser draw (scroll events and observers need it), then pass `n` frames. */
  async frames(n = 1, ms = FRAME): Promise<void> {
    const t = now();
    await raf();
    this.paint += (Math.min(400, now() - t) - this.paint) * 0.2;
    const from = now();
    for (let i = 0; i < (this.clock ? n : 1) && now() - from < 250; i++) this.tick(ms);
  }
  /** Frames to pass per frame the browser draws: more where drawing is slow. */
  private per(least: number, most: number): number {
    return Math.max(least, Math.min(most, Math.round((least * this.paint) / 20)));
  }

  private look(): void {
    const changed = new Map<Element, string | null | undefined>();
    for (const a of document.getAnimations()) if (!this.known.has(a)) this.meet(a);
    for (const k of this.active) {
      const end = k.d.delay + k.d.duration * (k.d.iterations as number);
      const t = this.t - k.at;
      try {
        if (k.anim.playState === 'idle' || (k.anim.effect as KeyframeEffect | null)?.target?.isConnected === false) this.active.delete(k);
        else if (t >= end) {
          this.active.delete(k);
          k.done = true;
          k.anim.finish();
          if (this.tracks.has(k.d.el)) changed.set(k.d.el, undefined);
        } else {
          k.anim.currentTime = t;
          this.lastChange = this.t;
        }
      } catch {
        this.active.delete(k);
      }
    }
    this.buffer.push(...this.watch.takeRecords());
    let classes = false;
    for (const r of this.buffer.splice(0)) {
      const el = r.target as Element;
      if (this.skips(el)) continue;
      if (r.attributeName !== 'style') classes = true;
      if (!el.isConnected || el === document.documentElement || /^(head|script|style|link|meta|title)$/.test(el.localName)) {
        if (el === document.documentElement && r.attributeName === 'style') this.spread(el, r.oldValue, changed);
        continue;
      }
      if (!changed.has(el)) changed.set(el, r.attributeName === 'style' ? r.oldValue : undefined);
      if (r.attributeName === 'style') this.spread(el, r.oldValue, changed);
    }
    if (classes) for (const el of this.watched) if (!changed.has(el)) changed.set(el, undefined);
    for (const [el, old] of changed) this.note(el, old);
    if (changed.size) this.buffer.push(...this.watch.takeRecords().filter((r) => !changed.has(r.target as Element)));
    if (this.truth && this.t - this.lastTruth >= 150 && /^(load|stop)$/.test(this.phases.at(-1)?.kind ?? '')) this.sampleTruth();
  }

  /** A custom property on one element moves others below it. */
  private spread(el: Element, old: string | null, changed: Map<Element, string | null | undefined>) {
    const vars = (s: string | null) => (s ?? '').match(/--[\w-]+\s*:[^;]*/g)?.join(';') ?? '';
    if (vars(old) === vars(el.getAttribute('style'))) return;
    let v = this.variables.get(el);
    if (!v) {
      if (this.variables.size > 40) return;
      v = { looks: new Map([...el.querySelectorAll('*')].filter((c) => c instanceof HTMLElement && c.offsetWidth > 0).slice(0, 220).map((c) => [c, JSON.stringify(readLook(c))])), seen: 0 };
      this.variables.set(el, v);
    }
    v.seen++;
    for (const c of v.moving ?? v.looks.keys()) if (!changed.has(c) && c.isConnected) changed.set(c, undefined);
    if (v.seen === 12) v.moving = [...v.looks].filter(([c, was]) => this.tracks.has(c) || JSON.stringify(readLook(c)) !== was).map(([c]) => c);
  }

  /** Write down how an element looks now, if that is new. `old` = its style attribute before its first change. */
  note(el: Element, old?: string | null): void {
    let track = this.tracks.get(el);
    // A loop is known after a while, and is not what scrolling or the pointer changes.
    if (track && this.endless.has(el) && (this.settling || track.list.length > 2400)) return;
    const first = !track;
    if (!track) {
      if (this.tracks.size >= TRACKS_MAX) return;
      track = { el, list: [] };
      const from = this.variables.size ? [...this.variables.values()].find((v) => v.looks.has(el))?.looks.get(el) : undefined;
      if (from) track.list.push({ t: this.t - FRAME, y: scrollY, look: JSON.parse(from) as Look, size: sizeOf(el, '') });
      else if (old !== undefined && this.t > 0 && getComputedStyle(el).transitionDuration.split(',').every((s) => Number.parseFloat(s) === 0)) {
        const now = el.getAttribute('style');
        if (old === null) el.removeAttribute('style');
        else el.setAttribute('style', old);
        track.list.push({ t: this.t - FRAME, y: scrollY, look: readLook(el), size: sizeOf(el, '') });
        if (now === null) el.removeAttribute('style');
        else el.setAttribute('style', now);
      }
      this.tracks.set(el, track);
    }
    const look = readLook(el);
    const last = track.list.at(-1);
    if (last && Object.keys(look).every((k) => look[k] === last.look[k])) return;
    track.list.push({ t: this.t, y: scrollY, look, size: sizeOf(el, '') });
    if (!first || track.list.length > 1) if (!this.endless.has(el)) this.lastChange = this.t;
    if (!(el instanceof SVGPathElement)) return;
    const d = el.getAttribute('d');
    if (!this.outlines.has(el)) this.outlines.set(el, d);
    else if (this.outlines.get(el) !== d) this.redrawn.add(el);
  }
  private outlines = new Map<Element, string | null>();
  /** Lines and shapes that the page draws differently over time. */
  redrawn = new Set<Element>();

  /** An animation seen for the first time: copy it, then move it by hand. */
  private meet(a: Animation): void {
    this.known.set(a, null);
    const effect = a.effect;
    if (!(effect instanceof KeyframeEffect) || !effect.target || this.skips(effect.target)) return;
    const el = effect.target;
    const scrolled = a.timeline !== null && a.timeline !== document.timeline;
    const end = Number(effect.getComputedTiming().endTime);
    if (this.settling && !scrolled && Number.isFinite(end)) {
      a.finish();
      this.note(el);
      const track = this.tracks.get(el);
      if (track && a instanceof CSSTransition) this.slow.set(el, Math.max(this.slow.get(el) ?? 0, end));
      return;
    }
    let d: Declared | undefined;
    if (this.declared.length < DECLARED_MAX) {
      try {
        d = readDeclared(a, (css) => this.skip(css, 'Lakar cannot animate this property'));
      } catch {
        // An animation the browser will not copy is left alone.
      }
    }
    if (scrolled) {
      if (d) this.declared.push({ d, at: this.t, phase: this.phase, anim: a, scroll: [] });
      return;
    }
    const at = this.t - Math.max(0, Number(a.currentTime ?? 0) > 50 ? Number(a.currentTime) : 0);
    try {
      if (a.playState !== 'paused') {
        a.pause();
        a.currentTime = Math.max(0, this.t - at);
      } else return;
    } catch {
      return;
    }
    if (!d) {
      if (Number.isFinite(end)) this.active.add({ d: { delay: 0, duration: end, iterations: 1, el } as Declared, at, phase: this.phase, anim: a });
      return;
    }
    const kept: Kept = { d, at, phase: this.phase, anim: a, ...(this.phases.at(-1)?.on ? { on: this.phases.at(-1)!.on! } : {}) };
    this.known.set(a, kept);
    this.declared.push(kept);
    if (!d.which) {
      const own = this.owned.get(el) ?? new Map<number, Set<string>>();
      own.set(this.phase, new Set([...(own.get(this.phase) ?? []), ...d.names]));
      this.owned.set(el, own);
    }
    if (Number.isFinite(end)) {
      this.active.add(kept);
      this.lastChange = this.t;
    } else a.currentTime = Math.max(0, d.delay);
  }
  /** CSS transition time of elements that are driven by something else. */
  slow = new Map<Element, number>();

  private restless = new Map<Element, number>();

  get busy(): boolean {
    return this.active.size > 0;
  }

  /** Pass frames until nothing new has moved for `quiet` ms, for at least `min` and at most `max` (ms of the page's time). */
  async settle(o: { quiet: number; min?: number; max: number; until: number; per?: number }): Promise<void> {
    const from = this.t;
    this.lastChange = Math.min(this.lastChange, this.t);
    while (now() < o.until && this.t - from < o.max) {
      // The start needs the browser's own frames (observers, events); later the page's clock is enough.
      await this.frames(this.t - from > 600 ? this.per(8, 20) : this.per(o.per ?? 3, 6));
      if (this.t - from >= (o.min ?? 0) && this.t - Math.max(this.lastChange, from) >= o.quiet) return;
    }
    // What never comes to rest, place after place, moves by itself.
    if (this.settling && this.t - from >= o.max) for (const el of this.moving(this.t - 60)) {
      const n = (this.restless.get(el) ?? 0) + 1;
      this.restless.set(el, n);
      if (n >= 4) this.endless.add(el);
    }
  }

  private async load(go: Promise<void>): Promise<void> {
    this.enter({ kind: 'load' });
    let called = false;
    void go.then(() => (called = true));
    const end = now() + 20_000;
    // Files arrive in the computer's time, not in the page's: what waits for them should not look like a delay.
    while (document.readyState === 'loading' && now() < end) await this.frames(1, 4);
    this.zero = this.t;
    for (const el of document.body?.querySelectorAll('*') ?? []) {
      if (this.watched.size >= WATCHED_MAX) break;
      if (!(el instanceof HTMLElement) || !el.offsetWidth) continue;
      const cs = getComputedStyle(el);
      if (Number(cs.opacity) < 0.05 || cs.visibility === 'hidden') {
        this.watched.add(el);
        this.note(el);
      }
    }
    while (document.readyState !== 'complete' && now() < end) await this.frames(1, 8);
    const loaded = this.t;
    while (now() < end) {
      await this.frames(called ? (this.t - loaded > 3000 ? this.per(6, 16) : this.per(3, 8)) : 1);
      if (!called) continue;
      if (this.t - loaded > 1500 && this.t - this.lastChange > 700) break;
      if (this.t - loaded > 9000) break;
    }
  }

  private moving(since: number): Element[] {
    return [...this.tracks.values()].filter((t) => (t.list.at(-1)?.t ?? 0) >= since && t.list.filter((p) => p.t >= since - 400).length > 5).map((t) => t.el);
  }

  /** What still moves after the opening goes on by itself: pass time quickly to find out how it repeats. */
  async fastForward(ms: number, until: number): Promise<void> {
    for (const el of this.moving(this.t - 100)) this.endless.add(el);
    if (!this.endless.size) return;
    const end = this.t + ms;
    while (this.t < end && now() < until) await this.frames(this.clock ? this.per(20, 60) : 1);
  }

  /** Stay where a loop was found, to see it come round. */
  private async lap(until: number): Promise<void> {
    const end = this.t + 25_000, real = Math.min(until, now() + 1800), was = this.settling;
    this.settling = false;
    while (this.t < end && now() < real) await this.frames(this.clock ? this.per(20, 60) : 1);
    this.settling = was;
  }

  async record(budget: number, part?: Element): Promise<void> {
    const start = now();
    const share = (k: number) => start + budget * k;
    this.ready?.();
    await this.opened;
    await this.fastForward(18_000, now() + budget * 0.22);
    this.leave();
    this.send('mark');
    if (part) return;
    this.hidden = watchHidden();
    await this.down(share(0.45));
    await this.back(share(0.75));
  }

  private async down(until: number): Promise<void> {
    const step = Math.max(300, innerHeight * 0.7);
    for (let y = step; ; y += step) {
      const max = Math.min(PAGE_MAX, document.documentElement.scrollHeight) - innerHeight;
      if (y - step >= max || max <= 0) break;
      if (now() > until) {
        this.skip('scroll', 'the page is too long to play to the end');
        break;
      }
      scrollTo({ top: Math.min(y, max), behavior: 'instant' });
      this.enter({ kind: 'stop' });
      await this.settle({ quiet: 300, min: 400, max: 2600, until: until + 500 });
      if (this.t - this.phases.at(-1)!.t > 2000) {
        const before = this.endless.size;
        for (const el of this.moving(this.t - 60)) this.endless.add(el);
        // It only moves while it is on screen, so its loop has to be found here.
        if (this.endless.size > before) await this.lap(until);
      }
      this.hidden?.look();
    }
    this.enter({ kind: 'end' });
  }

  private async back(until: number): Promise<void> {
    const max = Math.max(0, Math.min(PAGE_MAX, document.documentElement.scrollHeight) - innerHeight);
    this.settling = true;
    for (const el of document.body.querySelectorAll('*')) {
      if (this.pins.size > 60) break;
      if (/^(fixed|sticky)$/.test(getComputedStyle(el).position)) this.pin(el);
    }
    const begin = now();
    let step = Math.max(50, Math.min(120, max / 90));
    for (let y = max; ; y -= step) {
      y = Math.max(0, y);
      if (now() > until && y > 0) {
        this.skip('scroll', 'the page is too long to play to the end');
        y = 0;
      }
      const from = this.t;
      scrollTo({ top: y, behavior: 'instant' });
      this.enter({ kind: 'back' });
      this.lastChange = this.t;
      await this.settle({ quiet: 60, min: 50, max: 1200, until: now() + 400, per: 4 });
      for (const t of this.tracks.values()) if ((t.list.at(-1)?.t ?? -1) >= from && /^(fixed|sticky)$/.test(getComputedStyle(t.el).position)) this.pin(t.el);
      for (const p of this.pins.values()) if (p.el.isConnected) p.list.push({ y: scrollY, top: this.topOf(p.el) });
      for (const k of this.declared) if (k.scroll) {
        const p = (k.anim.effect as KeyframeEffect | null)?.getComputedTiming().progress;
        if (typeof p === 'number') k.scroll.push({ y: scrollY, p });
      }
      if (this.truth) this.sampleTruth();
     
      if (y === 0) break;
      // Larger steps when there is not enough time left for small ones.
      const spent = (now() - begin) / Math.max(1, (max - y) / step + 1);
      step = Math.max(step, Math.min(innerHeight / 3, y / Math.max(4, (until - now()) / spent)));
    }
    // The same places once more, in another order: what only happened to change while scrolling looks different now.
    // A range shorter than the steps: go back to where it was crossed and take smaller ones.
    for (const k of this.declared.filter((k) => k.scroll && k.scroll.filter((s) => s.p > 0.001 && s.p < 0.999).length < 3).slice(0, 16)) {
      const all = k.scroll!.toSorted((a, b) => a.y - b.y);
      const i = all.findIndex((s, i) => i > 0 && Math.abs(s.p - all[i - 1]!.p) > 0.05);
      if (i < 0 || now() > until) continue;
      const last = all.findLastIndex((s, i) => i > 0 && Math.abs(s.p - all[i - 1]!.p) > 0.05);
      const [lo, hi] = [all[i - 1]!.y, all[last]!.y];
      for (let n = 1; n < 8; n++) {
        scrollTo({ top: lo + ((hi - lo) * n) / 8, behavior: 'instant' });
        await this.frames(1);
        const p = (k.anim.effect as KeyframeEffect | null)?.getComputedTiming().progress;
        if (typeof p === 'number') k.scroll!.push({ y: scrollY, p });
      }
    }
    // Things that changed at almost every step are looked at where they are on screen.
    const steps = this.phases.filter((p) => p.kind === 'back');
    const often = [...this.tracks.values()].filter((t) => t.el.isConnected && !this.endless.has(t.el) && !this.pins.has(t.el) && steps.filter((p) => t.list.some((m) => m.t > p.t && m.t <= p.end)).length > Math.max(5, steps.length / 4));
    const places = often.map((t) => Math.round(Math.max(0, Math.min(max, t.el.getBoundingClientRect().top + scrollY - innerHeight * 0.4)))).filter((y, i, all) => all.findIndex((o) => Math.abs(o - y) < innerHeight * 0.4) === i).slice(0, 5);
    for (const y of max > 200 ? [...places, ...[0.7, 0.2, 0.5, 0.05].map((k) => Math.round(max * k))] : []) {
      if (now() > until + 1500) break;
      scrollTo({ top: y, behavior: 'instant' });
      this.enter({ kind: 'again' });
      this.lastChange = this.t;
      await this.settle({ quiet: 120, min: 100, max: 1500, until: now() + 1200, per: 4 });
      // Still going after more than a second in one place: that is not the way to a new pose.
      if (this.t - this.phases.at(-1)!.t >= 1200) {
        const before = this.endless.size;
        for (const el of this.moving(this.t - 60)) this.endless.add(el);
        if (this.endless.size > before) await this.lap(until + 3000);
      }
    }
    scrollTo({ top: 0, behavior: 'instant' });
    this.enter({ kind: 'end' });
    await this.settle({ quiet: 120, min: 100, max: 1500, until: now() + 500, per: 4 });
    this.settling = false;
  }
  private pin(el: Element) {
    if (this.pins.has(el)) return;
    for (let p = el.parentElement; p; p = p.parentElement) if (this.pins.has(p)) return;
    const r = el.getBoundingClientRect();
    if (r.width && r.height) this.pins.set(el, { el, list: [] });
  }
  /** Distance from the top of the page, without the element's own transform. */
  private topOf(el: Element): number {
    const m = readLook(el).m!.split(' ').map(Number);
    return el.getBoundingClientRect().top + scrollY - (m.length === 6 ? m[5]! : 0);
  }

  /** Run `play` with the pointer over `on`; transitions are finished at once and only what remains is written down. */
  async pointerAt(p: Omit<Phase, 't' | 'end' | 'y'>, play: () => void, o: { quiet: number; max: number; until: number; settle?: boolean }): Promise<void> {
    this.settling = !!o.settle;
    this.enter(p);
    this.send('wake');
    play();
    this.lastChange = this.t;
    await this.settle({ quiet: o.quiet, min: o.quiet, max: o.max, until: o.until, per: 4 });
    if (this.truth) this.sampleTruth();
    this.leave();
    this.settling = false;
  }

  async top(): Promise<void> {
    scrollTo({ top: 0, behavior: 'instant' });
    this.enter({ kind: 'end' });
    await this.frames(2);
    // Canvases are read after this, so they get to paint.
    this.veil(false);
    this.send('paint');
    await this.settle({ quiet: 250, min: 300, max: 1500, until: now() + 1500 });
    this.leave();
  }
  private block = (e: Event) => {
    if (e.isTrusted) e.stopImmediatePropagation();
  };
  /** A script that opens another page while the pointer is tried out would end the recording. */
  private stay = (e: Event) => {
    if (e.cancelable && !(e as Event & { destination?: { sameDocument: boolean } }).destination?.sameDocument) e.preventDefault();
  };
  stop(): void {
    for (const t of REAL) removeEventListener(t, this.block, true);
    this.watch.disconnect();
  }
  /** Let the page run by itself again. */
  free(): void {
    (globalThis as { navigation?: EventTarget }).navigation?.removeEventListener('navigate', this.stay);
    this.veil(false);
    this.stop();
    this.send('free');
    for (const k of this.declared) if (!k.scroll && !k.done && k.anim.playState === 'paused') try {
      k.anim.play();
    } catch {
      // Its element is gone.
    }
  }

  /** Places of `els` as they are at this moment, for `scripts/import-motion-check.mjs`. */
  sample(kind: Truth['kind'], els: Iterable<Element>, more: Partial<Truth> = {}): void {
    if (!this.truth || this.truth.length > 80_000) return;
    for (const el of els) {
      if (!el.isConnected) continue;
      const r = el.getBoundingClientRect();
      if (!r.width && !r.height) continue;
      let o = 1;
      for (let e: Element | null = el; e && e !== document.documentElement; e = e.parentElement) o *= Number(getComputedStyle(e).opacity);
      this.truth.push({ kind, t: 0, y: scrollY, ...more, ref: this.ref(el), x: r.left + scrollX, top: r.top + scrollY, w: r.width, h: r.height, tall: document.documentElement.scrollHeight, l: laidAt(el), o: getComputedStyle(el).visibility === 'hidden' ? 0 : o });
    }
  }
  sampleRest(more: Iterable<Element>): void {
    if (this.truth) this.sample('rest', new Set([...this.moved(), ...more]));
  }
  moved = () => [...this.tracks.keys(), ...this.declared.filter((k) => !k.d.which).map((k) => k.d.el), ...this.pins.keys()];

  private sampleTruth(): void {
    this.lastTruth = this.t;
    const p = this.phases.at(-1);
    if (!p || p.kind === 'end' || !this.truth || this.truth.length > 60_000) return;
    const loops = this.declared.filter((k) => k.d.iterations === 'infinite' && !k.scroll);
    for (const k of loops) try { k.anim.currentTime = this.t - k.at; } catch { /* gone */ }
    this.sample(p.kind, new Set(this.moved().slice(0, 250)), { t: this.t - (p.kind === 'load' ? this.zero : p.t), ...(p.on ? { on: this.ref(p.on) } : {}), ...(p.at ? { at: p.at } : {}) });
    for (const k of loops) try { k.anim.currentTime = Math.max(0, k.d.delay); } catch { /* gone */ }
  }
}
