// Tries the controls of a page one after the other and writes down where each click leads (plan-import-clicks). Controls
// that change the same things belong to one group: a carousel with its arrows and dots, a row of tabs. After each group the
// page is put back; what cannot be put back is left alone from then on.
import type { ClickReason, ClickSkipped } from '@lakar/codegen/capture';
import { now, type Recording } from '../motion/record';
import { findControls, type Control } from './find';
import { everyMs } from './model';
import { Hand, type Pressed, type Timing } from './press';
import { judge } from './safety';
import { PIECES_MAX, seize, shiftBoxes, type Piece } from './seize';
import { around, growth, positionOf, samePosition, type Item, type Page, type Position, type State } from './state';

/** Controls that are tried, states of one switch, and changes of one state. */
export const TRIES_MAX = 40;
export const STATES_MAX = 12;
const CHANGES_MAX = 600;
/** How long a carousel may take to move by itself, how long all of them are watched, in the page's time, and how many moves are kept. */
const ALONE_MS = 9000;
const WATCH_MS = 16_500;
const MOVES_MAX = 40;
/** How long watching may take in all, in real time. Some things only move while they show, so a second place may be worth it. */
const WATCHING_MS = 4500;

export type Stop = { state: State; at: Position; times: Map<Element, Timing>; ran: number; pieces: Piece[]; /** Close buttons in the content that came. */ inner: Control[] };
export type Group = {
  stops: Stop[];
  moves: Map<Control, Map<number, number>>;
  /** Everything that is different in any of its states. */
  keys: Set<Item | string>;
  loop: boolean;
  autoMs?: number;
  /** There were more states than are kept. */
  full?: boolean;
  /** Only Escape or a click beside it closes what was opened. */
  dismissed?: boolean;
};
export type Explored = { groups: Group[]; skipped: Map<string, ClickSkipped> };
/** What moved without being touched, and when. */
type Watched = { top: number; from: Position; moves: { at: number; to: Position }[] };

const RANK = { next: 0, tab: 1, dot: 1, toggle: 1, other: 1, previous: 2, close: 3 } as const;

/** What is not the same in both. */
const differing = (a: Position, b: Position) => [...new Set([...a.keys(), ...b.keys()])].filter((k) => {
  const only = (p: Position): Position => (p.has(k) ? new Map([[k, p.get(k)!]]) : new Map());
  return !samePosition(only(a), only(b));
});
/** Only what `keys` names. */
const only = (p: Position, keys: ReadonlySet<Item | string>): Position => new Map([...p].filter(([k]) => keys.has(k)));
/** The innermost element that holds all of them. */
function holderOf(els: readonly Element[]): Element | undefined {
  let holder: Element | null = els[0] ?? null;
  const inside = (e: Element | null) => {
    for (; e; e = around(e)) if (e === holder) return true;
    return false;
  };
  while (holder && !els.every(inside)) holder = around(holder);
  return holder ?? undefined;
}
const first = (): Stop => ({ state: { changes: new Map(), news: [] }, at: new Map(), times: new Map(), ran: 0, pieces: [], inner: [] });

export class Explorer {
  readonly out: Explored = { groups: [], skipped: new Map() };
  private tried = 0;
  private watched: Watched[] = [];
  private watching = 0;
  /** Parts that could not be put back: nothing is said about them any more. */
  private lost = new Set<Item>();
  private ended = false;
  private pieces = new Map<string, Piece>();
  private held = 0;
  private hand: Hand;
  /** Controls still to be tried, and those that did nothing where they were tried. */
  private todo: Control[] = [];
  private idle: Control[] = [];

  constructor(
    rec: Recording,
    private page: Page,
    private heard: ReadonlySet<Element>,
    private end: number,
  ) {
    this.hand = new Hand(rec, page, end);
  }

  private skip(name: string, why: ClickReason, count = 1): void {
    const words = name.slice(0, 60) || 'control without a name';
    const k = `${words}\n${why}`;
    const hit = this.out.skipped.get(k);
    if (hit) hit.count += count;
    else this.out.skipped.set(k, { name: words, reason: why, count });
  }
  private get over(): boolean {
    return this.ended || now() > this.end - 600 || this.tried >= TRIES_MAX;
  }

  /** `scripts`: the scripts of the site ran. */
  async run(scripts = true): Promise<Explored> {
    try {
      await this.still();
      const { todo, idle } = this;
      for (const c of findControls(this.page, this.heard)) {
        const v = judge(c.facts);
        if (v.ok) todo.push(c);
        else if (v.reason) this.skip(c.name, v.reason);
      }
      todo.sort((a, b) => RANK[a.kind] - RANK[b.kind]);
      while (todo.length && !this.over) {
        const c = todo.shift()!;
        const g = await this.group(c);
        if (!g) idle.push(c);
        else {
          await this.partners(g, c);
          if (g.stops.length > 1 && g.moves.size) this.out.groups.push(g);
        }
        this.page.release();
      }
      // What moved by itself and belongs to nobody stays as it is.
      const s = this.see();
      if (positionOf(s).size) this.page.hold(new Set(), s);
      await this.families();
      if (todo.length && !this.ended) this.skip(todo.length === 1 ? todo[0]!.name : `${todo.length} controls`, this.tried >= TRIES_MAX ? 'count' : 'time', todo.length);
      // Without its script a button does nothing, which says nothing about the page.
      const told = new Set([...this.out.skipped.values()].map((s) => s.name));
      const still = scripts ? [] : idle.filter((c) => !told.has(c.name.slice(0, 60)));
      if (still.length) this.skip(still.length === 1 ? still[0]!.name : `${still.length} controls`, 'scripts', still.length);
    } finally {
      this.hand.close();
    }
    return this.out;
  }

  /** What changes without being touched is not what a click does. */
  private async still(): Promise<void> {
    for (let i = 0; i < 2; i++) {
      await this.hand.listen();
      const s = this.page.state();
      for (const [item] of s.changes) this.page.restless.add(item);
      for (const n of s.news) if (!n.instead) this.page.growing.add(growth(n.el, n.up));
      this.page.accept(s);
    }
  }

  private news: State['news'] = [];
  /** What is different now. */
  private see(): State {
    const s = this.page.state(this.lost);
    this.news = s.news;
    return s;
  }
  /** The same after a press. A ring around the control that a script gave the focus is no state of its own: a mouse leaves none. */
  private async seen(): Promise<State> {
    const s = this.see();
    const on = document.activeElement;
    const keys = [...positionOf(s).keys()];
    if (!keys.length || !(on instanceof HTMLElement) || on === document.body || !keys.every((k) => typeof k !== 'string' && on.contains(k.el))) return s;
    on.blur();
    await this.hand.rest();
    this.hand.look();
    return this.see();
  }
  /** What was opened lies over the control, so nobody could click it now. */
  private covered(c: Control): boolean {
    const r = c.el.getBoundingClientRect();
    const [x, y] = [r.left + r.width / 2, r.top + r.height / 2];
    return this.news.some(({ el, flow, instead }) => {
      if (flow || instead || !el.isConnected || el.contains(c.el)) return false;
      const b = el.getBoundingClientRect();
      if (getComputedStyle(el).position === 'fixed' && b.width >= innerWidth * 0.9 && b.height >= innerHeight * 0.9) return getComputedStyle(el).pointerEvents !== 'none';
      return b.left < x && b.right > x && b.top < y && b.bottom > y;
    });
  }

  private index(g: Group, at: Position): number {
    return g.stops.findIndex((s) => samePosition(s.at, at));
  }

  /** Add the state the page is in now. Its content is read right away, while it shows. */
  private async add(g: Group, state: State, at: Position, p: Pressed, name: string): Promise<number | undefined> {
    if (state.changes.size > CHANGES_MAX) {
      this.skip(name, 'wide');
      return undefined;
    }
    const pictures = state.news.flatMap((n) => [...n.el.querySelectorAll('img'), ...(n.el instanceof HTMLImageElement ? [n.el] : [])]).filter((i) => !i.complete);
    // Nobody scrolls to them here.
    for (const i of pictures) i.loading = 'eager';
    if (pictures.length) await Promise.race([Promise.allSettled(pictures.slice(0, 40).map((i) => i.decode())), new Promise((r) => setTimeout(r, 900))]);
    const pieces: Piece[] = [];
    for (const n of state.news) {
      let piece = this.pieces.get(n.key);
      if (!piece) {
        const got = seize(n);
        if (!got) continue;
        if (got === 'large' || this.held + got.count > PIECES_MAX) {
          this.skip(name, 'large');
          return undefined;
        }
        this.held += got.count;
        const space = n.flow && !n.instead ? this.page.spaceAround(n, state.news) : undefined;
        piece = { ...got, ...(space ? { space } : {}) };
        // The capture has the page as it was read, without what could not be put back since.
        const [x, y] = this.page.drift(n.up);
        if (x || y) shiftBoxes(piece.body, -x, -y);
        this.pieces.set(n.key, piece);
      }
      pieces.push(piece);
    }
    const inner: Control[] = [];
    for (const n of state.news) for (const k of n.instead ? [] : findControls(this.page, this.heard, n.el, 40)) {
      const v = judge(k.facts);
      if (v.ok && k.kind === 'close') inner.push(k);
      else if (!v.ok && v.reason) this.skip(k.name, v.reason);
    }
    g.stops.push({ state, at, times: p.times, ran: p.ran, pieces, inner });
    for (const k of at.keys()) g.keys.add(k);
    return g.stops.length - 1;
  }

  /** Press `c` again and again from state `from` until it comes back to a state it was in, or does nothing. Returns the state it ends in. */
  private async follow(g: Group, c: Control, from: number, enough = false): Promise<number> {
    const moves = g.moves.get(c) ?? new Map<number, number>();
    let cur = from;
    this.tried++;
    for (let n = 0; n <= STATES_MAX + 1 && !this.ended; n++) {
      if (now() > this.end) break;
      if (moves.has(cur)) break;
      // Two steps the same way say enough about a control when all the states are known.
      if (enough && [...moves].filter(([a, b]) => a !== b).length >= 2) break;
      if (cur > 0 && this.covered(c)) break;
      const p = await this.hand.press(c.el);
      if (p.how === 'refused') break;
      if (p.how !== 'done') {
        this.skip(c.name, p.how === 'error' || p.how === 'loads' ? p.how : 'left');
        moves.clear();
        cur = -1;
        break;
      }
      const state = await this.seen();
      const at = positionOf(state);
      let to = this.index(g, at);
      if (to < 0) {
        if (this.gone()) {
          this.skip(c.name, 'gone');
          return -1;
        }
        // Something else moved as well: another switch of its own.
        if (n === 0 && g.stops.length > 1 && !differing(at, g.stops[cur]!.at).some((k) => g.keys.has(k))) {
          cur = await this.putBack(g, c, cur);
          break;
        }
        if (g.stops.length >= STATES_MAX) {
          g.full = true;
          cur = -1;
          break;
        }
        const got = await this.add(g, state, at, p, c.name);
        if (got === undefined) {
          moves.clear();
          cur = -1;
          break;
        }
        to = got;
      }
      moves.set(cur, to);
      if (to === cur) break;
      cur = to;
      if (cur === 0) break;
    }
    if (moves.size) g.moves.set(c, moves);
    else g.moves.delete(c);
    return cur;
  }

  /**
   * A press moved another set: it goes back to where it was. When nobody knows its way yet, it counts as it stands until
   * this group is done; its own controls bring it back later. Returns the state this group is in.
   */
  private async putBack(g: Group, by: Control, from: number): Promise<number> {
    // What opens something mostly closes it again.
    if ((await this.hand.press(by.el)).how === 'done' && this.index(g, positionOf(this.see())) === from) return from;
    for (const o of this.out.groups) {
      for (let n = 0; n < STATES_MAX; n++) {
        const at = only(positionOf(this.see()), o.keys);
        const way = this.wayHome(o, o.stops.findIndex((s) => samePosition(s.at, at)));
        if (!way || (await this.hand.press(way.el)).how !== 'done') break;
      }
    }
    let cur = this.index(g, positionOf(this.see()));
    if (cur >= 0) return cur;
    // Back to the start first, so that only the other set is different from the page as it was read.
    for (let n = 0, i = from; i > 0 && n < STATES_MAX; n++) {
      const way = this.wayHome(g, i);
      if (!way || way === by) break;
      await this.hand.press(way.el);
      i = g.moves.get(way)!.get(i)!;
    }
    const s = this.see();
    if ([...positionOf(s).keys()].some((k) => g.keys.has(k))) return -1;
    this.page.hold(g.keys, s);
    cur = this.index(g, positionOf(this.see()));
    return cur;
  }

  /** Explore what one control does. Nothing when it does nothing. */
  private async group(c: Control): Promise<Group | undefined> {
    const g: Group = { stops: [first()], moves: new Map(), keys: new Set(), loop: false };
    const slides = c.kind === 'next' || c.kind === 'dot' || c.kind === 'previous';
    if (slides) await this.watch(c);
    if (this.ended) return undefined;
    const reasons = this.out.skipped.size;
    let cur = await this.begin(g, c);
    if (cur === undefined) return undefined;
    cur = await this.follow(g, c, cur);
    if (g.stops.length === 1 && cur === 0) return this.out.skipped.size > reasons ? g : undefined;
    if (!g.moves.size) {
      await this.restore(g, c, cur);
      return g;
    }
    if (slides) this.watched.some((seen) => this.rhythm(g, seen));
    await this.inner(g, c, cur);
    return g;
  }

  /**
   * Something may stand elsewhere than where it began, because it moves by itself. What the control moves is brought back
   * to its start; everything else counts as it stands for the time of this group. Returns the state the group is in.
   */
  private async begin(g: Group, c: Control): Promise<number | undefined> {
    const was = this.see();
    const at = positionOf(was);
    if (!at.size) return 0;
    const reads = this.page.reads();
    // At the last slide "next" may do nothing where "previous" does.
    for (const p of [c, ...(c.kind === 'other' || c.kind === 'toggle' ? [] : this.near(g, c).slice(0, 4))]) {
      const pressed = await this.hand.press(p.el);
      if (pressed.how === 'refused') continue;
      if (pressed.how !== 'done') {
        if (p === c) this.skip(c.name, pressed.how === 'error' || pressed.how === 'loads' ? pressed.how : 'left');
        this.page.hold(new Set(), this.see());
        return undefined;
      }
      const is = this.see();
      const own = differing(at, positionOf(is));
      if (!own.length) continue;
      const elOf = (k: Item | string) => (typeof k === 'string' ? [...was.news, ...is.news].find((n) => n.key === k)?.up.el : k.el);
      const part = holderOf(own.flatMap((k) => elOf(k) ?? []));
      const keep = new Set<Item | string>(own);
      // What stood elsewhere is this control's only when the press changed something of it.
      if (own.some((k) => at.has(k))) for (const k of at.keys()) if (part?.contains(elOf(k) ?? null)) keep.add(k);
      const began = ![...at.keys()].some((k) => keep.has(k));
      this.page.hold(keep, was, reads);
      if (began && p === c) {
        const state = this.see();
        const to = await this.add(g, state, positionOf(state), pressed, c.name);
        if (to === undefined) break;
        g.moves.set(c, new Map([[0, to]]));
        return to;
      }
      g.moves.set(c, new Map()).set(p, new Map());
      g.full = true;
      const home = await this.restore(g, c, -1);
      g.moves.clear();
      delete g.full;
      if (home) return 0;
      this.skip(c.name, 'rule');
      return undefined;
    }
    return undefined;
  }

  /** What goes on by itself is watched before anything there is touched: a click may stop it for good. */
  private async watch(c: Control): Promise<void> {
    const top = Math.max(0, c.el.getBoundingClientRect().top + scrollY - innerHeight / 2);
    if (this.watched.some((w) => Math.abs(w.top - top) < innerHeight / 2) || this.watching > WATCHING_MS - 800) return;
    const there = () => top > innerHeight / 2 && scrollTo({ top, behavior: 'instant' });
    there();
    const real = now();
    const seen: Watched = { top, from: positionOf(this.see()), moves: [] };
    this.watched.push(seen);
    // The page's timers stand still while it comes to rest, so only the steps count.
    let passed = 0, last = 0, at = seen.from;
    this.hand.took();
    this.hand.calm(false);
    while (passed < WATCH_MS && passed - last < ALONE_MS && now() - real < Math.min(3500, WATCHING_MS - this.watching) && now() < this.end && seen.moves.length < MOVES_MAX) {
      const before = this.hand.time;
      const moved = await this.hand.step(200);
      passed += this.hand.time - before;
      if (!moved) continue;
      this.hand.calm(true);
      await this.hand.rest();
      this.hand.look();
      const to = positionOf(this.see());
      there();
      this.hand.calm(false);
      if (samePosition(to, at)) continue;
      seen.moves.push({ at: (last = passed), to });
      at = to;
    }
    this.hand.calm(true);
    // A menu that follows the scroll position goes back to where it was; that is not what a control does.
    scrollTo({ top: 0, behavior: 'instant' });
    await this.hand.rest();
    this.hand.look();
    this.watching += now() - real;
  }
  /** Of what was watched, only what the controls of this group move counts. A wait counts when its start and its end were seen. */
  private rhythm(g: Group, seen: Watched): boolean {
    let at = only(seen.from, g.keys);
    const times: number[] = [];
    for (const m of seen.moves) {
      const to = only(m.to, g.keys);
      if (samePosition(to, at)) continue;
      times.push(m.at);
      if (!to.size) g.loop = true;
      at = to;
    }
    const every = everyMs(times);
    if (every) g.autoMs = every;
    else g.loop = false;
    return every !== undefined;
  }

  /** Close buttons and the like inside content that `c` brought. */
  private async inner(g: Group, c: Control, cur: number): Promise<void> {
    const close = g.stops.length === 2 ? g.stops[1]!.inner.slice(0, 2) : [];
    let at = cur;
    for (const k of close) {
      if (this.over) break;
      if (at !== 1) at = await this.go(g, c, at);
      // The content may have been made anew since.
      if (at !== 1 || !k.el.isConnected) break;
      at = await this.follow(g, k, 1);
      if (at < 0) break;
    }
    await this.restore(g, c, at);
  }

  /** One press of a control whose way is known. Returns the state the page is in, -1 when it is none of them. */
  private async go(g: Group, c: Control, from: number): Promise<number> {
    if (from > 0 && this.covered(c)) return from;
    const p = await this.hand.press(c.el);
    if (p.how !== 'done') return -1;
    const to = this.index(g, positionOf(await this.seen()));
    if (to >= 0 && from >= 0) g.moves.get(c)?.set(from, to);
    return to;
  }

  /** The other controls of the same thing: arrows, dots, tabs. */
  private near(g: Group, c: Control): Control[] {
    const slides = c.kind === 'next' || c.kind === 'previous' || c.kind === 'dot' || c.kind === 'tab' || g.stops.length > 2;
    const area = this.areaOf(g, c);
    const belongs = (p: Control) => area?.contains(p.el) && (slides ? p.kind !== 'close' && p.kind !== 'toggle' : p.kind === c.kind && p.el.parentElement === c.el.parentElement && p.kind !== 'toggle');
    return this.closest(g, c, [...this.idle, ...this.todo].filter((p) => p !== c && p.el.isConnected && belongs(p))).slice(0, 16);
  }
  /** Of each kind only those nearest to this group, and none that stand with the controls of another one. */
  private closest(g: Group, c: Control, list: readonly Control[]): Control[] {
    const mine = [c.el, ...[...g.moves.keys()].map((k) => k.el), ...[...g.keys].flatMap((k) => (typeof k === 'string' ? [] : k.el))].filter((e) => e.isConnected);
    const others = this.out.groups.flatMap((o) => [...o.moves.keys()].map((k) => k.el));
    const near = list.flatMap((p) => {
      for (let e: Element | null = around(p.el); e; e = around(e)) {
        if (mine.some((m) => e!.contains(m))) return [{ p, part: e }];
        if (others.some((o) => e!.contains(o))) return [];
      }
      return [];
    });
    return near.filter(({ p, part }) => !near.some((o) => o.p.kind === p.kind && o.part !== part && part.contains(o.part))).map(({ p }) => p);
  }
  private async partners(g: Group, c: Control): Promise<void> {
    if (!g.moves.size || g.stops.length < 2) return;
    const { todo, idle } = this;
    const acts = (p: Control) => [...(g.moves.get(p) ?? [])].some(([a, b]) => a !== b);
    for (const p of this.near(g, c)) {
      if (this.over || this.at < 0) break;
      let end: number = this.at;
      if (!acts(p)) {
        // What did nothing where the page began (the first tab, "previous" on the first slide) may do something elsewhere.
        if (!idle.includes(p)) end = await this.follow(g, p, end, true);
        if (!acts(p) && end === 0) {
          end = await this.away(g, c);
          if (end > 0) end = await this.follow(g, p, end, true);
        }
      }
      // Further round than is kept: a few steps in, it shows what it does.
      if (!acts(p) && end < 0 && g.full && (await this.restore(g, c, end))) {
        end = await this.away(g, c);
        if (end > 0) end = await this.follow(g, p, end, true);
      }
      if (acts(p)) for (const list of [todo, idle]) if (list.includes(p)) list.splice(list.indexOf(p), 1);
      await this.restore(g, c, end);
    }
    for (const p of [...g.moves.keys()]) if ([...g.moves.get(p)!].every(([a, b]) => a === b)) g.moves.delete(p);
  }
  /** From the first state into another one; two steps away where that is possible, as one step back from there shows a way. */
  private async away(g: Group, c: Control): Promise<number> {
    const at = await this.go(g, c, 0);
    const more = at > 0 ? g.moves.get(c)?.get(at) : undefined;
    return more !== undefined && more > at ? this.go(g, c, at) : at;
  }
  /** The state the page was left in by the last `restore`. */
  private at = 0;

  /** The part of the page that holds the control and most of what it changes. */
  private areaOf(g: Group, c: Control): Element | undefined {
    let area: Element | null = c.el.parentElement;
    const changed = [...g.keys].filter((k): k is Item => typeof k !== 'string').map((k) => k.el).filter((e) => e.isConnected);
    const most = innerHeight * 1.5;
    while (area?.parentElement && area.parentElement !== document.body) {
      if (changed.length && changed.every((e) => area!.contains(e))) break;
      if (area.parentElement.getBoundingClientRect().height > most) break;
      area = area.parentElement;
    }
    return area ?? undefined;
  }

  /** Back to the page as it was read. */
  private async restore(g: Group, by: Control, from: number): Promise<boolean> {
    let cur = from;
    if (cur < 0 && !this.ended) {
      this.hand.look();
      cur = this.index(g, positionOf(this.see()));
    }
    const late = () => this.ended || now() > this.end + 1500;
    const home = async () => {
      for (let n = 0; cur > 0 && n < STATES_MAX + 2 && !late(); n++) {
        const way = this.wayHome(g, cur);
        if (!way) return;
        cur = await this.go(g, way, cur);
      }
    };
    await home();
    // A control that did nothing at the start may be the one that leads back: the first tab, "previous" on the first slide.
    if (cur !== 0 && !late() && by.kind !== 'toggle' && by.kind !== 'close') {
      const back = this.near(g, by).filter((p) => !g.moves.has(p)).sort((a, b) => Number(b.kind === 'previous') - Number(a.kind === 'previous'));
      for (const p of back.slice(0, 5)) {
        if (cur === 0 || late()) break;
        if (cur > 0) cur = await this.follow(g, p, cur);
        else {
          const before = positionOf(this.see());
          cur = await this.go(g, p, cur);
          // It belongs to something else, which goes back to where it was.
          if (cur < 0 && !differing(before, positionOf(this.see())).some((k) => g.keys.has(k))) await this.hand.press(p.el);
        }
        await home();
      }
    }
    // A state another group knows the way back from: in a row of questions the first was open, and is opened again.
    for (let n = 0; cur > 0 && n < 4 && !late(); n++) {
      const over = (i: number) => this.out.groups.flatMap((o) => this.wayHome(o, this.index(o, g.stops[i]!.at)) ?? [])[0];
      const way = over(cur) ?? [...g.moves].find(([, m]) => (m.get(cur) ?? 0) > 0 && m.get(cur) !== cur && over(m.get(cur)!))?.[0];
      if (!way) break;
      await this.hand.press(way.el);
      cur = this.index(g, positionOf(this.see()));
    }
    // There are more states than were kept, or a state came about that no single click leads to.
    const again = g.moves.has(by) || !g.moves.size ? [by, ...[...g.moves.keys()].filter((c) => c !== by)] : [...g.moves.keys()];
    for (const c of again.slice(0, 3)) {
      let was = positionOf(this.see());
      // When presses do nothing any more, or only add to the page, there is no way round.
      for (let n = 0, vain = 0; cur !== 0 && n < (g.full ? 24 : 2) && vain < 3 && !late(); n++) {
        cur = await this.go(g, c, cur);
        const is = positionOf(this.see());
        vain = is.size > was.size || samePosition(is, was) ? vain + 1 : 0;
        was = is;
        await home();
      }
    }
    for (const how of ['escape', 'outside'] as const) {
      if (cur === 0 || this.ended) break;
      await this.hand.dismiss(how);
      cur = this.index(g, positionOf(this.see()));
      if (cur === 0) g.dismissed = true;
    }
    this.at = cur;
    if (cur === 0) return true;
    if (!this.gone()) {
      const s = this.see();
      this.leave(s);
      for (const k of g.keys) if (typeof k !== 'string') this.lost.add(k);
    }
    return false;
  }
  /** The first control on the shortest known way from `cur` to the first state. */
  private wayHome(g: Group, cur: number): Control | undefined {
    if (cur <= 0) return undefined;
    let edge: { at: number; by?: Control }[] = [{ at: cur }];
    const seen = new Set([cur]);
    while (edge.length) {
      const next: typeof edge = [];
      for (const e of edge) for (const [c, moves] of g.moves) {
        const to = moves.get(e.at);
        if (to === undefined || seen.has(to) || !c.el.isConnected) continue;
        const by = e.by ?? c;
        if (to === 0) return by;
        seen.add(to);
        next.push({ at: to, by });
      }
      edge = next;
    }
    return undefined;
  }

  /** What is different now stays out of everything that follows. */
  private leave(s: State): void {
    for (const k of positionOf(s).keys()) if (typeof k !== 'string') this.lost.add(k);
    this.page.accept(s);
  }
  /** Most of the page is not there any more: nothing that follows would be true. */
  private gone(): boolean {
    if (this.ended) return true;
    const all = this.page.items.length;
    const shown = this.page.items.filter((i) => this.page.showsNow(i)).length;
    if (shown >= all * 0.4 || all < 8) return false;
    this.ended = true;
    return true;
  }

  /**
   * Things that open one at a time: in a row of menus or questions, opening the second closes the first. They share one
   * switch then. Two of a row tell for all of them.
   */
  private async families(): Promise<void> {
    const alike = new Map<string, [Control, Group][]>();
    for (const g of this.out.groups) {
      const [c] = [...g.moves.keys()];
      const moves = c && g.moves.get(c)!;
      // Clicked twice, it is where it was after none or after two clicks.
      if (!c || g.autoMs || g.stops.length > 3 || c.kind === 'next' || c.kind === 'previous' || moves!.get(0) !== 1 || moves!.get(1) === undefined || moves!.get(1) === 1) continue;
      const k = `${c.el.localName}|${c.el.getAttribute('role') ?? ''}|${c.el.getAttribute('class')?.replace(/\b\S*(?:active|open|current|selected)\S*/gi, '').trim() ?? ''}|${c.facts.declares}`;
      alike.set(k, [...(alike.get(k) ?? []), [c, g]]);
    }
    // A row is what shares the nearest part of the page that holds more than one of them.
    for (const list of alike.values()) {
      const rows = new Map<Element, [Control, Group][]>();
      for (const [c, g] of list) {
        let row = c.el.parentElement;
        const others = () => list.some(([o]) => o !== c && row!.contains(o.el));
        for (let n = 0; row && n < 6 && !others(); n++) row = row.parentElement;
        if (row && row !== document.body && others()) rows.set(row, [...(rows.get(row) ?? []), [c, g]]);
      }
      for (const row of rows.values()) {
        const few = row.slice(0, 24);
        if (few.length > 1 && (this.shares(few.map(([, g]) => g)) || (await this.exclusive(few)))) this.merge(few.map(([, g]) => g));
      }
    }
  }
  /** One was open from the start: closing it, and closing another one, leaves the page in the same state. */
  private shares(list: readonly Group[]): boolean {
    return list.slice(1).every((g) => g.stops.slice(1).some((s) => list[0]!.stops.slice(1).some((o) => samePosition(o.at, s.at))));
  }
  private async exclusive(row: readonly [Control, Group][]): Promise<boolean> {
    const [[x, a], [y, b]] = [row[0]!, row[1]!];
    if (row.some(([c, g]) => g.stops.length !== 2 || g.moves.get(c)!.get(1) !== 0) || this.ended || now() > this.end - 500) return false;
    if ((await this.go(a, x, 0)) !== 1) {
      await this.restore(a, x, -1);
      return false;
    }
    const p = await this.hand.press(y.el);
    if (p.how === 'done' && samePosition(positionOf(this.see()), b.stops[1]!.at)) {
      await this.restore(b, y, 1);
      return true;
    }
    // Both are open: close them in turn.
    await this.hand.press(y.el);
    await this.restore(a, x, -1);
    return false;
  }
  private merge(list: readonly Group[]): void {
    const all: Group = { stops: [first()], moves: new Map(), keys: new Set(), loop: false };
    for (const g of list) {
      const at = g.stops.map((s) => {
        const hit = this.index(all, s.at);
        return hit < 0 ? all.stops.push(s) - 1 : hit;
      });
      for (const k of g.keys) all.keys.add(k);
      for (const [c, moves] of g.moves) {
        const into = all.moves.get(c) ?? new Map<number, number>();
        for (const [f, t] of moves) into.set(at[f]!, at[t]!);
        all.moves.set(c, into);
      }
    }
    const place = this.out.groups.indexOf(list[0]!);
    this.out.groups[place] = all;
    this.out.groups = this.out.groups.filter((g) => g === all || !list.includes(g));
  }
}
