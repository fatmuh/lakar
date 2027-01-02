// Presses one control the way a mouse would and waits until the page has come to rest. Only for the browser of Import from
// URL: nobody is there, nothing but reading reaches the network, and the clock decides how long everything takes.
import { CLOCK_EVENT, CLOCK_MARK } from '@lakar/codegen/capture-motion/clock';
import { FRAME, now, type Recording } from '../motion/record';
import { easeOf } from '../motion/shape';
import { factsOf, keepAddress } from './find';
import { judge } from './safety';
import type { Page } from './state';

export type Timing = { ms: number; delay: number; easing?: unknown };
export type Pressed = {
  /** `refused`: it is not there any more, or it says something else by now. `loads`: it asked the site for something, which it did not get. */
  how: 'done' | 'refused' | 'left' | 'asked' | 'loads' | 'error';
  /** Transitions by element, and how long scripts went on changing things. */
  times: Map<Element, Timing>;
  ran: number;
};

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const drawnOnce = () => Promise.race([new Promise<void>((r) => requestAnimationFrame(() => r())), wait(200)]);
/** Time a click gets to show what it does, in the page's time. */
const SETTLE_MS = 2200;
/** How long files that were asked for by a click are waited for, in real time. */
const LATE_MS = 1500;
/** How long a smooth scroll takes. */
const ROLL_MS = 450;

export class Hand {
  private touched = new Set<Element>();
  private changes = 0;
  private left = false;
  private asked = false;
  private failed = false;
  private loading = false;
  private times = new Map<Element, Timing>();
  private loads = false;
  /** Presses since something was refused: until then an error may come from that. */
  private since = Number.POSITIVE_INFINITY;
  /** What the page asks the site for by itself, again and again. */
  private polls = new Set<string>();
  private where = keepAddress();
  /** What a script changes all the time, whatever is clicked. */
  private noise = new Set<Element>();
  private listening = false;
  private watch = new MutationObserver((list) => this.take(list));
  private rolls: [Element, number, number][] = [];

  constructor(
    private rec: Recording,
    private page: Page,
    private end: number,
  ) {
    const all = { attributes: true, childList: true, characterData: true, subtree: true } as const;
    this.watch.observe(document, all);
    for (const { el } of page.items) if (el.shadowRoot) this.watch.observe(el.shadowRoot, all);
    (globalThis as { navigation?: EventTarget }).navigation?.addEventListener('navigate', this.stay);
    document.addEventListener(CLOCK_MARK, this.mark);
    this.rolls = [...page.scrolled.keys()].map((el) => [el, el.scrollLeft, el.scrollTop]);
    this.calm(true);
  }
  close(): void {
    this.watch.disconnect();
    (globalThis as { navigation?: EventTarget }).navigation?.removeEventListener('navigate', this.stay);
    document.removeEventListener(CLOCK_MARK, this.mark);
    this.calm(false);
  }
  calm(on: boolean): void {
    document.dispatchEvent(new CustomEvent(CLOCK_EVENT, { detail: `calm ${on ? 1 : 0}` }));
  }

  /** Another page, also one that a script only pretends to open. */
  private stay = (e: Event) => {
    const to = (e as Event & { destination?: { url: string; sameDocument: boolean } }).destination;
    if (!to) return;
    let same = false;
    try {
      const url = new URL(to.url);
      const own = new URL(this.where);
      same = to.sameDocument && url.origin === own.origin && url.pathname === own.pathname;
    } catch {
      // Not an address.
    }
    if (same) return;
    this.left = true;
    if (e.cancelable) e.preventDefault();
  };
  private mark = (e: Event) => {
    const what = String((e as CustomEvent).detail);
    if (what === 'asked') this.asked = true;
    // What goes wrong because nothing came back is our doing, not the page's.
    else if (what === 'failed') this.failed ||= this.since > 1;
    else if (/^asks\b/.test(what)) {
      this.since = 0;
      if (this.listening) this.polls.add(what);
      else if (what !== 'asks' && !this.polls.has(what)) this.loads = true;
    }
    else if (what === 'loading') this.loading = true;
  };
  private take(list: readonly MutationRecord[]): void {
    for (const r of list) {
      const el = r.target instanceof Element ? r.target : r.target.parentElement;
      if (!el || /^(head|script|style)$/.test(el.localName)) continue;
      if (this.listening) this.noise.add(r.target as Element);
      if (!this.noise.has(r.target as Element)) this.changes++;
      // Rules can speak of what stands next to the element that changed.
      this.touched.add(r.type === 'attributes' ? (el.parentElement ?? el) : el);
    }
  }

  /** Transitions jump to their end; how long they would have taken is kept. */
  private finish(): boolean {
    let any = false;
    for (const a of document.getAnimations()) {
      const effect = a.effect;
      if (!(effect instanceof KeyframeEffect) || (a.timeline && a.timeline !== document.timeline) || a.playState === 'finished' || a.playState === 'paused' || a.playState === 'idle') continue;
      const t = effect.getComputedTiming();
      const el = effect.target;
      try {
        if (!Number.isFinite(Number(t.endTime))) {
          a.pause();
          continue;
        }
        if (el) {
          const own = effect.getKeyframes()[0]?.easing;
          const ms = Number(t.duration) || 0, delay = Math.max(0, Number(t.delay) || 0);
          const had = this.times.get(el);
          if (!had || had.ms + had.delay < ms + delay) this.times.set(el, { ms, delay, easing: easeOf(a instanceof CSSTransition ? t.easing : own) });
          this.touched.add(el);
        }
        a.finish();
        any = true;
      } catch {
        // It cannot be finished; what shows is what there is.
      }
    }
    return any;
  }
  private scrolling(): boolean {
    let any = false;
    for (const r of this.rolls) {
      const [el, x, y] = r;
      if (Math.abs(el.scrollLeft - x) < 0.5 && Math.abs(el.scrollTop - y) < 0.5) continue;
      r[1] = el.scrollLeft;
      r[2] = el.scrollTop;
      this.touched.add(el);
      any = true;
    }
    return any;
  }

  /** Let time pass until nothing changes any more. Returns when the last change was, ms after the start. */
  async rest(max = SETTLE_MS, quiet = 180): Promise<number> {
    const from = this.rec.t, real = now();
    let last = from, own = from, rolls = 0, asked = 0;
    for (;;) {
      await drawnOnce();
      this.loading = false;
      for (let i = 0; i < 4; i++) this.rec.tick(FRAME, false);
      this.take(this.watch.takeRecords());
      const [finished, rolled] = [this.finish(), this.scrolling()];
      if (this.changes || finished) own = this.rec.t;
      if (rolled) rolls++;
      if (this.changes || finished || rolled) last = this.rec.t;
      this.changes = 0;
      if (this.left || now() > this.end || now() - real > 4000) break;
      if (this.rec.t - from >= max) break;
      if (this.rec.t - last < quiet) continue;
      // The answer to a click may still be on its way.
      if (!this.loading || (asked ||= now()) + LATE_MS < now()) break;
      await wait(40);
    }
    // The browser rolls smoothly in real time, whatever the page's clock says.
    return Math.max(rolls > 1 ? ROLL_MS : 0, own - from);
  }

  /** The page's own clock, ms. */
  get time(): number {
    return this.rec.t;
  }

  /** Find out what never stops. */
  async listen(): Promise<void> {
    this.listening = true;
    await this.rest(700, 700);
    this.listening = false;
    this.look();
  }

  /** One step of the page's own time, without hurry. True when something changed. */
  async step(ms: number): Promise<boolean> {
    await drawnOnce();
    for (let t = 0; t < ms; t += FRAME) this.rec.tick(FRAME, false);
    this.take(this.watch.takeRecords());
    const any = this.changes > 0 || this.scrolling();
    this.changes = 0;
    return this.finish() || any;
  }

  /** Look at the page as it is now. */
  look(): void {
    if (scrollY || scrollX) scrollTo({ top: 0, left: 0, behavior: 'instant' });
    this.page.look([...this.touched]);
    this.touched.clear();
  }

  /** Transitions since the last time this was asked. */
  took(): Map<Element, Timing> {
    const t = this.times;
    this.times = new Map();
    return t;
  }

  private begin(): void {
    this.left = this.asked = this.failed = this.loads = false;
    this.since++;
    this.times = new Map();
  }
  private async done(): Promise<Pressed> {
    const ran = await this.rest();
    this.look();
    // A script may have written another address over the page's own; the next control starts where this one did.
    if (location.href !== this.where) {
      try {
        history.replaceState(history.state, '', this.where);
      } catch {
        this.left = true;
      }
    }
    return { how: this.left ? 'left' : this.asked ? 'asked' : this.loads ? 'loads' : this.failed && this.since > 1 ? 'error' : 'done', times: this.times, ran };
  }

  async press(el: Element): Promise<Pressed> {
    this.begin();
    const r = el.getBoundingClientRect();
    const off = (el as HTMLButtonElement).disabled === true || el.getAttribute('aria-disabled') === 'true';
    // Looked at again every time: after the first click the same button may say "Confirm".
    if (!el.isConnected || r.width < 1 || r.height < 1 || el.checkVisibility?.({ visibilityProperty: true }) === false || !judge(factsOf(el)).ok) return { how: 'refused', times: this.times, ran: 0 };
    if (off) return { how: 'done', times: this.times, ran: 0 };
    const at = { bubbles: true, cancelable: true, composed: true, view: window, detail: 1, button: 0, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
    const pointer = { ...at, pointerId: 1, pointerType: 'mouse', isPrimary: true };
    el.dispatchEvent(new PointerEvent('pointerdown', { ...pointer, buttons: 1 }));
    if (el.isConnected) el.dispatchEvent(new MouseEvent('mousedown', { ...at, buttons: 1 }));
    if (el.isConnected) el.dispatchEvent(new PointerEvent('pointerup', pointer));
    if (el.isConnected) el.dispatchEvent(new MouseEvent('mouseup', at));
    if (el.isConnected) el.dispatchEvent(new MouseEvent('click', at));
    return this.done();
  }

  /** What closes most menus and dialogs: Escape, then a click beside them. */
  async dismiss(how: 'escape' | 'outside'): Promise<Pressed> {
    this.begin();
    if (how === 'escape') {
      const key = { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true, composed: true };
      const on = document.activeElement ?? document.body;
      on.dispatchEvent(new KeyboardEvent('keydown', key));
      on.dispatchEvent(new KeyboardEvent('keyup', key));
    } else {
      const at = { bubbles: true, cancelable: true, composed: true, view: window, clientX: 1, clientY: 1 };
      for (const t of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) document.body.dispatchEvent(t.startsWith('p') ? new PointerEvent(t, { ...at, pointerId: 1, pointerType: 'mouse', isPrimary: true }) : new MouseEvent(t, at));
    }
    return this.done();
  }
}
