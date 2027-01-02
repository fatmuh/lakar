// Tries the controls of a page one after the other and writes down where each click leads (plan-import-clicks). Controls
// that change the same things belong to one group: a carousel with its arrows and dots, a row of tabs. After each group the
// page is put back; what cannot be put back is left alone from then on.
import { now, type Recording } from '../motion/record';
import { findControls, type Control } from './find';
import { everyMs } from './model';
import { Hand, type Pressed, type Timing } from './press';
import { judge } from './safety';
import { PIECES_MAX, seize, type Piece } from './seize';
import { growth, positionOf, samePosition, type Item, type Page, type Position, type State } from './state';

/** Controls that are tried, states of one switch, and changes of one state. */
export const TRIES_MAX = 40;
export const STATES_MAX = 12;
const CHANGES_MAX = 600;
/** How long a carousel may take to move by itself, in the page's time. */
const ALONE_MS = 9000;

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
export type Explored = { groups: Group[]; skipped: Map<string, { name: string; reason: string; count: number }> };

const WHY = {
  time: 'there was no time left',
  left: 'it opens another page or window',
  error: 'the page showed an error when it was clicked',
  large: 'what it opens is too large',
  wide: 'it changes too much of the page at once',
  gone: 'it replaces the whole page, so nothing after it was tried',
} as const;
const RANK = { next: 0, tab: 1, dot: 1, toggle: 1, other: 1, previous: 2, close: 3 } as const;

/** What is not the same in both. */
const differing = (a: Position, b: Position) => [...new Set([...a.keys(), ...b.keys()])].filter((k) => {
  const only = (p: Position): Position => (p.has(k) ? new Map([[k, p.get(k)!]]) : new Map());
  return !samePosition(only(a), only(b));
});
const first = (): Stop => ({ state: { changes: new Map(), news: [] }, at: new Map(), times: new Map(), ran: 0, pieces: [], inner: [] });

export class Explorer {
  readonly out: Explored = { groups: [], skipped: new Map() };
  private tried = 0;
  private watched = 0;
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

  private skip(name: string, why: string, count = 1): void {
    const words = name.slice(0, 60) || 'control without a name';
    const k = `${words}\n${why}`;
    const hit = this.out.skipped.get(k);
    if (hit) hit.count += count;
    else this.out.skipped.set(k, { name: words, reason: why, count });
  }
  private get over(): boolean {
    return this.ended || now() > this.end - 600 || this.tried >= TRIES_MAX;
  }

  async run(): Promise<Explored> {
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
        if (!g) {
          idle.push(c);
          continue;
        }
        await this.partners(g, c);
        if (g.stops.length > 1 && g.moves.size) this.out.groups.push(g);
      }
      await this.families();
      if (todo.length && !this.ended) this.skip(todo.length === 1 ? todo[0]!.name : `${todo.length} controls`, WHY.time, todo.length);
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
      this.skip(name, WHY.wide);
      return undefined;
    }
    const pictures = state.news.flatMap((n) => [...n.el.querySelectorAll('img'), ...(n.el instanceof HTMLImageElement ? [n.el] : [])]).filter((i) => !i.complete);
    if (pictures.length) await Promise.race([Promise.allSettled(pictures.slice(0, 40).map((i) => i.decode())), new Promise((r) => setTimeout(r, 900))]);
    const pieces: Piece[] = [];
    for (const n of state.news) {
      let piece = this.pieces.get(n.key);
      if (!piece) {
        const got = seize(n);
        if (!got) continue;
        if (got === 'large' || this.held + got.count > PIECES_MAX) {
          this.skip(name, WHY.large);
          return undefined;
        }
        this.held += got.count;
        const space = n.flow && !n.instead ? this.page.spaceAround(n, state.news) : undefined;
        piece = { ...got, ...(space ? { space } : {}) };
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
        this.skip(c.name, p.how === 'error' ? WHY.error : WHY.left);
        this.check();
        moves.clear();
        cur = -1;
        break;
      }
      const state = this.see();
      const at = positionOf(state);
      let to = this.index(g, at);
      if (to < 0) {
        if (this.gone()) {
          this.skip(c.name, WHY.gone);
          return -1;
        }
        // Something else moved as well: another switch of its own.
        if (n === 0 && g.stops.length > 1 && !differing(at, g.stops[cur]!.at).some((k) => g.keys.has(k))) {
          await this.hand.press(c.el);
          cur = this.index(g, positionOf(this.see()));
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

  /** Explore what one control does. Nothing when it does nothing. */
  private async group(c: Control): Promise<Group | undefined> {
    const g: Group = { stops: [first()], moves: new Map(), keys: new Set(), loop: false };
    let cur = 0;
    if ((c.kind === 'next' || c.kind === 'dot' || c.kind === 'previous') && this.watched++ < 4) cur = await this.alone(g, c);
    if (this.ended) return undefined;
    const reasons = this.out.skipped.size;
    cur = await this.follow(g, c, cur < 0 ? 0 : cur);
    if (g.stops.length === 1 && cur === 0) return this.out.skipped.size > reasons ? g : undefined;
    if (!g.moves.size) {
      await this.restore(g, c, cur);
      return g;
    }
    await this.inner(g, c, cur);
    return g;
  }

  /** A carousel that goes on by itself is watched before it is touched. */
  private async alone(g: Group, c: Control): Promise<number> {
    const top = c.el.getBoundingClientRect().top + scrollY - innerHeight / 2;
    if (top > innerHeight / 2) scrollTo({ top, behavior: 'instant' });
    const real = now();
    const at: number[] = [];
    let passed = 0, cur = 0;
    this.hand.took();
    this.hand.calm(false);
    while (passed < ALONE_MS * (at.length ? at.length + 1 : 1) && now() - real < 3500 && now() < this.end && g.stops.length < STATES_MAX) {
      const moved = await this.hand.step(200);
      passed += 200;
      if (!moved) continue;
      this.hand.calm(true);
      const ran = await this.hand.rest();
      this.hand.look();
      const state = this.see();
      const pos = positionOf(state);
      let to = this.index(g, pos);
      if (to < 0) {
        const got = await this.add(g, state, pos, { how: 'done', times: this.hand.took(), ran }, c.name);
        if (got === undefined) break;
        to = got;
      }
      if (top > innerHeight / 2) scrollTo({ top, behavior: 'instant' });
      this.hand.calm(false);
      if (to === cur) continue;
      at.push(passed);
      cur = to;
      if (cur === 0) break;
    }
    this.hand.calm(true);
    scrollTo({ top: 0, behavior: 'instant' });
    // The first wait began before anyone was looking, so it only counts when there is no other.
    const every = everyMs(at) ?? (at.length === 1 && at[0]! >= 500 ? Math.round(at[0]! / 100) * 100 : undefined);
    if (every) {
      g.autoMs = every;
      if (cur === 0) g.loop = true;
    } else if (at.length) {
      // It moves, but not evenly: not something a timer can do.
      for (const s of g.stops) for (const k of s.at.keys()) if (typeof k !== 'string') this.page.restless.add(k);
      g.stops = [first()];
      g.keys.clear();
      return 0;
    }
    return cur;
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
    if (p.how !== 'done') {
      this.check();
      return -1;
    }
    const to = this.index(g, positionOf(this.see()));
    if (to >= 0 && from >= 0) g.moves.get(c)?.set(from, to);
    return to;
  }

  /** The other controls of the same thing: arrows, dots, tabs. */
  private near(g: Group, c: Control): Control[] {
    const slides = c.kind === 'next' || c.kind === 'previous' || c.kind === 'dot' || c.kind === 'tab' || g.stops.length > 2;
    const area = this.areaOf(g, c);
    const belongs = (p: Control) => area?.contains(p.el) && (slides ? p.kind !== 'close' && p.kind !== 'toggle' : p.kind === c.kind && p.el.parentElement === c.el.parentElement && p.kind !== 'toggle');
    return [...this.idle, ...this.todo].filter((p) => p !== c && p.el.isConnected && belongs(p)).slice(0, 16);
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
    if (cur > 0 && by.kind !== 'toggle' && by.kind !== 'close') {
      const back = this.near(g, by).filter((p) => !g.moves.has(p)).sort((a, b) => Number(b.kind === 'previous') - Number(a.kind === 'previous'));
      for (const p of back.slice(0, 5)) {
        if (cur <= 0 || late()) break;
        cur = await this.follow(g, p, cur);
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
    const again = g.moves.has(by) ? [by, ...[...g.moves.keys()].filter((c) => c !== by)] : [...g.moves.keys()];
    for (const c of again.slice(0, 3)) for (let n = 0; cur !== 0 && n < (g.full ? 24 : 2) && !late(); n++) {
      cur = await this.go(g, c, cur);
      await home();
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

  /** After a click that went wrong: what is different now stays out of everything that follows. */
  private check(): void {
    if (this.gone()) return;
    this.hand.look();
    this.leave(this.see());
  }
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
