// What the page looks like now, compared with how it was read. Every element that became part of the capture is an item;
// after a click its place, its paint and its text are compared with what they were, and content that was not there before
// is found. Values are numbers a state look can hold; what cannot be a value is a swap: the old layer hides, a copy shows.
import type { SnapElement } from '@lakar/codegen/html-snapshot';
import { align, numbers, propOf, readLook, relative, sizeOf, tolerance, type Look } from '../motion/style';

export type Box = { x: number; y: number; w: number; h: number };
export type Item = {
  el: Element;
  node: SnapElement;
  up?: Item;
  n: number;
  /** Nothing inside it is an item of its own. */
  leaf: boolean;
  /** Items inside it. */
  size: number;
  /** Way from `up` to this element, as child numbers, to find it again when a script rebuilds that part. */
  way: number[];
  text: string;
};
/** One item at one moment. Without a `box` it does not show. */
export type Read = { box?: Box; /** Against the item around it. */ x: number; y: number; look?: Look; paint: string; odd: string };
/** What is different from the page as it was read. */
export type Change = { hidden?: true; move?: [number, number]; /** It moved by itself, not because the content around it did. */ own?: true; size?: [number, number]; /** Its size is set and not the size of its content. */ cut?: true; props?: Record<string, unknown>; swap?: true };
/** Content that was not there when the page was read. `key` tells the same content again in another state. */
export type News = { el: Element; up: Item; before?: Item; /** A changed item it stands in for. */ instead?: Item; flow: boolean; key: string; box: Box };
export type State = { changes: Map<Item, Change>; news: News[] };

const SKIP = /^(head|style|link|meta|title|template|base|script|noscript)$/;
/** Elements whose content is not looked into. */
const WHOLE = /^(img|svg|iframe|video|audio|canvas|object|embed|input|textarea|select|progress|meter)$/;
const MOVED = 1;
const clean = (s: string) => s.replace(/\s+/g, ' ').trim();

export const around = (el: Element): Element | null => el.assignedSlot ?? el.parentElement ?? ((el.getRootNode() as Partial<ShadowRoot>).host || null);
const inside = (el: Element): Element[] => {
  const shadow = el.shadowRoot;
  if (shadow) return [...shadow.children];
  if (el.localName === 'slot') {
    const given = (el as HTMLSlotElement).assignedElements({ flatten: true });
    if (given.length) return given;
  }
  return [...el.children];
};
/** It has a box and the browser draws it (closed `<details>` and `display: none` do not). */
const drawn = (el: Element): boolean => el.isConnected && el.getClientRects().length > 0 && (typeof el.checkVisibility !== 'function' || el.checkVisibility());
/** Floating content that is there but cannot be seen: the same rule as the reader of the page. */
function unseen(el: Element, cs: CSSStyleDeclaration): boolean {
  if (!/^(absolute|fixed)$/.test(cs.position)) return false;
  if (cs.visibility === 'hidden' || Number(cs.opacity) === 0) return true;
  const r = el.getBoundingClientRect();
  return (r.width <= 1 && r.height <= 1 && cs.overflow !== 'visible') || (r.width > 0 && (r.right + scrollX <= 0 || r.bottom + scrollY <= 0 || r.left + scrollX >= document.documentElement.scrollWidth));
}
export const pageBox = (el: Element): Box => {
  const r = el.getBoundingClientRect();
  return { x: r.left + scrollX, y: r.top + scrollY, w: r.width, h: r.height };
};

/** Everything about a look except where it is and how large: compared as text. */
function paintOf(look: Look): string {
  const { at: _at, off: _off, width: _w, height: _h, m, ...rest } = look;
  const n = m ? m.split(' ').map(Number) : [1, 0, 0, 1];
  const turn = (n.length === 16 ? [...n.slice(0, 12), n[14]!, n[15]!] : n.slice(0, 4)).map((v) => Math.round(v * 1e4) / 1e4);
  return JSON.stringify([rest, turn.join(' ') === '1 0 0 1' ? '' : turn]);
}
const turnOf = (r: Read) => r.paint.slice(r.paint.lastIndexOf(',') + 1);

const bars = ['top', 'right', 'bottom', 'left'] as const;
/** What a state look has no value for. */
function oddOf(item: Item, cs: CSSStyleDeclaration): string {
  const { el, node } = item;
  const out: unknown[] = [cs.backgroundImage, cs.maskImage];
  if (el.localName === 'img') out.push((el as HTMLImageElement).currentSrc);
  else if (el.localName === 'svg') {
    out.push(el.innerHTML.length > 20_000 ? el.innerHTML.length : el.innerHTML);
    for (const e of [...el.querySelectorAll('*')].slice(0, 24)) {
      const s = getComputedStyle(e);
      out.push(s.transform, s.opacity, s.display, s.strokeDashoffset, s.fill, s.stroke, s.d);
    }
  } else if (!WHOLE.test(el.localName)) {
    out.push(textOf(item));
    if (node.text) out.push(Number(cs.fontWeight) >= 600 ? 'bold' : '', cs.textDecorationLine, cs.fontSize, cs.fontStyle);
    for (const s of bars) out.push(cs.getPropertyValue(`border-${s}-width`), Number.parseFloat(cs.getPropertyValue(`border-${s}-width`)) && s !== 'top' ? cs.getPropertyValue(`border-${s}-color`) : '');
    for (const p of ['::before', '::after']) {
      const s = getComputedStyle(el, p);
      if (!s.content || s.content === 'none' || s.content === 'normal') continue;
      out.push(p, s.content, s.display, s.opacity, s.transform, s.translate, s.rotate, s.scale, s.backgroundColor, s.width, s.height, s.borderBottomColor);
    }
  }
  return JSON.stringify(out);
}
/** The words that belong to this item and to no item inside it. */
const textOf = ({ el, node }: Item): string => clean(node.text ? ((el as HTMLElement).innerText ?? el.textContent ?? '') : [...el.childNodes].map((n) => (n.nodeType === 3 ? (n as Text).data : '')).join(' '));

export class Page {
  readonly items: Item[] = [];
  private of = new Map<Element, Item>();
  /** As the capture tells of it. */
  private told: Read[] = [];
  /** What a state is compared with: `told`, and what could not be put back since then. */
  private first: Read[] = [];
  /** For the time of one group: how parts of other sets stand that are not where they began. */
  private held = new Map<Item, Read>();
  private mute = new Set<Item>();
  private guests = new Set<Element>();
  private rolled: [Element, [number, number]][] = [];
  private now: Read[] = [];
  /** Content that was there from the start without being an item (words inside a text, for one). */
  private known = new WeakSet<Element>();
  /** Items that change all the time by themselves. */
  readonly restless = new Set<Item>();
  /** Kinds of content that keep coming by themselves (`growth`). */
  readonly growing = new Set<string>();

  /** `read`: every element of the capture with its snapshot, in document order. */
  constructor(read: ReadonlyMap<Element, SnapElement>, body: SnapElement) {
    const kept = new Set<SnapElement>();
    const walk = (n: SnapElement) => {
      kept.add(n);
      for (const c of n.children) if (c.k === 'el') walk(c);
    };
    walk(body);
    const places = new Map<Element, Map<Element, number>>();
    for (const [el, node] of read) {
      if (!kept.has(node) || !drawn(el)) continue;
      const item: Item = { el, node, n: this.items.length, leaf: true, size: 0, way: [], text: '' };
      let up = around(el);
      while (up && !this.of.has(up)) up = around(up);
      if (up) {
        item.up = this.of.get(up)!;
        item.up.leaf = false;
        item.way = wayTo(up, el, places);
      } else if (this.items.length) continue;
      for (let p = item.up; p; p = p.up) p.size++;
      this.items.push(item);
      this.of.set(el, item);
    }
    for (const { el } of this.items) if ((el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1) && el !== document.body && !/^visible/.test(getComputedStyle(el).overflow)) this.scrolled.set(el, [el.scrollLeft, el.scrollTop]);
    for (const item of this.items) item.text = clean((item.el.textContent ?? '').slice(0, 4000));
    this.told = this.first = this.read(() => true);
    this.now = this.first;
    for (const item of this.items) for (const el of this.strangers(item)) this.known.add(el);
  }

  item = (el: Element | null | undefined): Item | undefined => (el ? this.of.get(el) : undefined);
  /** The item `el` is in. */
  near(el: Element): Item | undefined {
    for (let e: Element | null = el; e; e = around(e)) {
      const hit = this.of.get(e);
      if (hit) return hit;
    }
    return undefined;
  }
  get root(): Item {
    return this.items[0]!;
  }
  boxOf = (item: Item): Box | undefined => this.now[item.n]?.box;
  private base = (item: Item): Read => this.held.get(item) ?? this.first[item.n]!;
  /** How far `item` was from where the capture has it before anything of this state happened. */
  drift(item: Item): [number, number] {
    const [a, b] = [this.told[item.n]!.box, this.base(item).box];
    return a && b ? [b.x - a.x, b.y - a.y] : [0, 0];
  }
  /** From now on everything but `keep` counts as it stands now (or stood in `reads`), until `release`. */
  hold(keep: ReadonlySet<Item | string>, state: State, reads: Read[] = this.now): void {
    const moved = positionOf(state);
    for (const item of this.items) {
      if (keep.has(item)) continue;
      const r = reads[item.n]!;
      if (r.box) this.held.set(item, r);
      else if (moved.has(item)) this.mute.add(item);
    }
    for (const n of state.news) if (!keep.has(n.instead ?? n.key)) this.guests.add(n.el);
    for (const [el, at] of this.scrolled) if (![...keep].some((k) => typeof k !== 'string' && el.contains(k.el))) {
      this.rolled.push([el, at]);
      this.scrolled.set(el, [el.scrollLeft, el.scrollTop]);
    }
  }
  release(): void {
    this.held.clear();
    this.mute.clear();
    this.guests.clear();
    for (const [el, at] of this.rolled.reverse()) this.scrolled.set(el, at);
    this.rolled = [];
  }
  /** Everything as it was last looked at. */
  reads = (): Read[] => this.now;
  showsNow = (item: Item): boolean => this.now[item.n]?.box !== undefined;

  /** Look at the page again. `touched`: parts where a script or a style changed something; the rest only has its place read. */
  look(touched: readonly Element[]): void {
    this.again();
    const all = touched.some((t) => t === document.documentElement || t === document.body || t.localName === 'html');
    const inThem = new Set<Element>(touched);
    const hit = new Map<Element, boolean>();
    const within = (el: Element | null): boolean => {
      if (!el) return false;
      let v = hit.get(el);
      if (v === undefined) hit.set(el, (v = inThem.has(el) || within(around(el))));
      return v;
    };
    this.now = this.read(all ? () => true : (i) => within(i.el));
  }

  private read(close: (i: Item) => boolean): Read[] {
    const out: Read[] = [];
    for (const item of this.items) {
      const was = this.now[item.n];
      const up = item.up && out[item.up.n];
      if (!drawn(item.el) || (up && !up.box)) {
        out.push({ x: 0, y: 0, paint: was?.paint ?? '', odd: was?.odd ?? '' });
        continue;
      }
      const r = pageBox(item.el);
      const { w, h } = sizeOf(item.el, '');
      const size = w || h ? { w, h } : { w: r.w, h: r.h };
      // Turned or scaled, the middle stays where it is.
      const box = { x: r.x + (r.w - size.w) / 2, y: r.y + (r.h - size.h) / 2, ...size };
      const read: Read = { box, x: box.x - (up?.box?.x ?? 0), y: box.y - (up?.box?.y ?? 0), paint: was?.paint ?? '', odd: was?.odd ?? '' };
      const moved = !was?.box || Math.abs(was.x - read.x) > MOVED || Math.abs(was.y - read.y) > MOVED || Math.abs(was.box.w - w) > MOVED || Math.abs(was.box.h - h) > MOVED;
      if (!was || moved || close(item)) {
        read.look = readLook(item.el);
        read.paint = paintOf(read.look);
        const cs = getComputedStyle(item.el);
        // The words of something that cannot be seen are not read by `innerText`; they did not change.
        read.odd = was && cs.visibility !== 'visible' ? was.odd : oddOf(item, cs);
      } else if (was.look) read.look = was.look;
      out.push(read);
    }
    return out;
  }

  /** Items whose element a script replaced by the same one: go on with the new element. */
  private again(): void {
    for (const item of this.items) {
      if (item.el.isConnected || !item.up?.el.isConnected) continue;
      let el: Element | undefined = item.up.el;
      for (const k of item.way) el = el && inside(el)[k];
      if (!el || this.of.has(el) || el.localName !== item.el.localName || clean((el.textContent ?? '').slice(0, 4000)) !== item.text) continue;
      this.of.delete(item.el);
      item.el = el;
      this.of.set(el, item);
    }
  }

  /** Elements under `item` that are drawn but belong to no item, each as the outermost one. */
  private strangers(item: Item): Element[] {
    const out: Element[] = [];
    if (WHOLE.test(item.el.localName) || item.node.text || !item.el.isConnected) return out;
    const visit = (el: Element) => {
      if (this.of.has(el) || SKIP.test(el.localName) || this.known.has(el) || this.guests.has(el)) return;
      const cs = getComputedStyle(el);
      if (cs.display === 'none') return;
      if (cs.display === 'contents') return inside(el).forEach(visit);
      if (!drawn(el) || unseen(el, cs)) return;
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) return inside(el).forEach(visit);
      out.push(el);
    };
    inside(item.el).forEach(visit);
    return out;
  }

  /** What is different now from the page as it was read, leaving out what moves by itself and what `without` names. */
  state(without: ReadonlySet<Item> = new Set()): State {
    const changes = new Map<Item, Change>();
    const news: News[] = [];
    const gone = new Set<Item>();
    const turned = new Set<Item>();
    for (const item of this.items) {
      const [was, is] = [this.base(item), this.now[item.n]!];
      if (this.mute.has(item) || (item.up && (gone.has(item.up) || without.has(item.up)))) {
        gone.add(item);
        continue;
      }
      if (item.up && turned.has(item.up)) turned.add(item);
      if (this.restless.has(item) || without.has(item) || !was.box) continue;
      if (!is.box) {
        gone.add(item);
        changes.set(item, { hidden: true });
        continue;
      }
      const c: Change = {};
      const warped = item.up !== undefined && turned.has(item.up);
      if (turnOf(was) !== turnOf(is)) turned.add(item);
      if (was.odd !== is.odd && (item.leaf || item.size <= 12)) {
        gone.add(item);
        changes.set(item, { swap: true });
        news.push(this.instead(item, is.box));
        continue;
      }
      const [dx, dy] = [is.x - was.x, is.y - was.y];
      if (!warped && (Math.abs(dx) > MOVED || Math.abs(dy) > MOVED)) {
        c.move = [round(dx), round(dy)];
        if (this.movedItself(item, was, is)) c.own = true;
      }
      if (!warped && (Math.abs(is.box.w - was.box.w) > MOVED || Math.abs(is.box.h - was.box.h) > MOVED)) {
        const told = this.told[item.n]!.box ?? was.box;
        c.size = [round(Math.max(0, told.w + is.box.w - was.box.w)), round(Math.max(0, told.h + is.box.h - was.box.h))];
        const cs = getComputedStyle(item.el);
        if (cs.overflowX !== 'visible' || cs.overflowY !== 'visible' || item.leaf) if (!item.node.text) c.cut = true;
      }
      if (was.paint !== is.paint && was.look && is.look) {
        const props = this.valuesOf(was, is, item);
        // It disappears along with what is around it.
        if (props.opacity === 0 && item.up && changes.get(item.up)?.props?.opacity === 0) delete props.opacity;
        if (Object.keys(props).length) c.props = props;
      }
      if (Object.keys(c).length) changes.set(item, c);
    }
    for (const item of this.items) {
      if (gone.has(item) || this.restless.has(item) || without.has(item) || !this.now[item.n]!.box) continue;
      for (const el of this.strangers(item)) if (!this.growing.has(growth(el, item))) news.push(this.newsOf(el, item));
    }
    // Two that are built the same are still two; lying on top of each other, they look like one.
    const same = new Map<string, number>();
    const floats = new Set<string>();
    for (const n of news) {
      if (!n.flow) continue;
      const nth = (same.get(n.key) ?? 0) + 1;
      same.set(n.key, nth);
      if (nth > 1) n.key += `#${nth}`;
    }
    return { changes, news: news.filter((n) => n.flow || (!floats.has(n.key) && floats.add(n.key))) };
  }

  /** Transform, offsets or the scroll position of what is around it: not the flow of the page. */
  private movedItself(item: Item, was: Read, is: Read): boolean {
    const shift = (l: Look | undefined) => {
      const m = l?.m ? l.m.split(' ').map(Number) : [];
      return m.length === 16 ? [m[12]!, m[13]!] : m.length === 6 ? [m[4]!, m[5]!] : [0, 0];
    };
    const [a, b] = [shift(was.look), shift(is.look)];
    if (Math.abs(a[0]! - b[0]!) > MOVED || Math.abs(a[1]! - b[1]!) > MOVED) return true;
    if (was.look?.at !== is.look?.at && getComputedStyle(item.el).position !== 'static') return true;
    for (let e = around(item.el); e && e !== around(item.up?.el ?? item.el); e = around(e)) {
      const s = this.scrolled.get(e);
      if (s && (Math.abs(s[0] - e.scrollLeft) > MOVED || Math.abs(s[1] - e.scrollTop) > MOVED)) return true;
    }
    return false;
  }
  /** Where the parts of the page that scroll on their own were. */
  readonly scrolled = new Map<Element, [number, number]>();

  private valuesOf(was: Read, is: Read, item: Item): Record<string, unknown> {
    const size = was.box!;
    const lost = () => undefined;
    const [rest, now] = [numbers(was.look!, size, item.el, lost), numbers(is.look!, size, item.el, lost)];
    align([rest, now]);
    const turn = relative([now], rest)[0]!;
    const same = relative([rest], rest)[0]!;
    const out: Record<string, unknown> = {};
    const add = (name: string, v: readonly number[], r: readonly number[] | undefined) => {
      const tol = tolerance(name, v, size);
      if (r && v.length === r.length && v.every((n, i) => Math.abs(n - r[i]!) <= (tol[i] ?? 0.5))) return;
      Object.assign(out, propOf(name, v));
    };
    for (const [name, v] of Object.entries(now)) if (!/^(m|at|off|width|height|shape)$/.test(name) && v) add(name, v, rest[name]);
    for (const [name, v] of Object.entries(turn)) if (name !== 'translate') add(name, v, same[name]);
    return out;
  }

  /** Go on from here: what is there now counts as the page as it was read. For what could not be put back. */
  accept(state: State): void {
    for (const n of state.news) this.known.add(n.el);
    this.first = this.now.map((r, n) => {
      const [held, first] = [this.held.get(this.items[n]!), this.first[n]!];
      if (!held) return { ...r };
      // Only what happened since it was held: the rest is another set's and goes back.
      if (!held.box || !r.box || !first.box) return first;
      this.held.set(this.items[n]!, r);
      const by = (k: keyof Box) => first.box![k] + r.box![k] - held.box![k];
      return { ...(held.paint === r.paint && held.odd === r.odd ? first : r), x: first.x + r.x - held.x, y: first.y + r.y - held.y, box: { x: by('x'), y: by('y'), w: by('w'), h: by('h') } };
    });
    for (const [el] of this.scrolled) this.scrolled.set(el, [el.scrollLeft, el.scrollTop]);
  }

  /** Space above and below content that came into the flow, when the things around it are stacked. */
  spaceAround(n: News, all: readonly News[] = []): [number, number] | undefined {
    const up = this.now[n.up.n]!.box!;
    const cs = getComputedStyle(n.up.el);
    const edge = (s: string) => Number.parseFloat(cs.getPropertyValue(`padding-${s}`)) + Number.parseFloat(cs.getPropertyValue(`border-${s}-width`)) || 0;
    const [top, bottom] = [n.box.y, n.box.y + n.box.h];
    let over = up.y + edge('top'), under = up.y + up.h - edge('bottom');
    const near = [...this.items.filter((i) => i.up === n.up).map((i) => ({ el: i.el, b: this.now[i.n]!.box })), ...all.filter((o) => o !== n && o.up === n.up && !o.instead).map((o) => ({ el: o.el, b: o.box as Box | undefined }))];
    for (const { el, b } of near) {
      if (!b || /^(absolute|fixed)$/.test(getComputedStyle(el).position)) continue;
      if (n.el.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_PRECEDING) over = Math.max(over, b.y + b.h);
      else under = Math.min(under, b.y);
    }
    if (over > top + 1 || under < bottom - 1) return undefined;
    return [Math.max(0, round(top - over)), Math.max(0, round(under - bottom))];
  }

  private instead(item: Item, box: Box): News {
    return { el: item.el, up: item.up ?? item, instead: item, flow: !/^(absolute|fixed)$/.test(getComputedStyle(item.el).position), key: `${item.n}|${this.now[item.n]!.odd}|${this.now[item.n]!.paint}`, box };
  }

  private newsOf(el: Element, up: Item): News {
    const box = pageBox(el);
    const at = this.now[up.n]!.box!;
    const flow = !/^(absolute|fixed)$/.test(getComputedStyle(el).position);
    // The next sibling in the page that is a layer, whether it shows now or not.
    let before: Item | undefined;
    for (let e: Element | null = el; e && e !== up.el && !before; e = around(e)) for (let s = e.nextElementSibling; s && !before; s = s.nextElementSibling) before = this.of.get(s) ?? this.firstIn(s, up);
    const words = clean(((el as HTMLElement).innerText ?? el.textContent ?? '').slice(0, 3000));
    const pictures = [...el.querySelectorAll('img')].slice(0, 20).map((i) => i.currentSrc).join(' ');
    return { el, up, ...(before ? { before } : {}), flow, key: [up.n, el.localName, el.id, words, pictures, Math.round(box.w / 2), Math.round(box.h / 2), ...(flow ? [] : [Math.round((box.x - at.x) / 2), Math.round((box.y - at.y) / 2)])].join('|'), box };
  }
  private firstIn(el: Element, up: Item): Item | undefined {
    for (const c of inside(el)) {
      const hit = this.of.get(c) ?? this.firstIn(c, up);
      if (hit) return hit.up === up ? hit : undefined;
    }
    return undefined;
  }
}

export const growth = (el: Element, up: Item): string => `${up.n}|${el.localName}|${el.getAttribute('class') ?? ''}`;

const round = (n: number) => Math.round(n * 100) / 100;
/** `places` remembers the number of each child, so a part with thousands of children is counted once. */
function wayTo(up: Element, el: Element, places: Map<Element, Map<Element, number>>): number[] {
  const way: number[] = [];
  for (let e: Element | null = el; e && e !== up; ) {
    const p: Element | null = around(e);
    if (!p) return [];
    let of = places.get(p);
    if (!of) places.set(p, (of = new Map(inside(p).map((c, i) => [c, i]))));
    way.unshift(of.get(e) ?? -1);
    e = p;
  }
  return way;
}

type Core = { hidden?: true; text?: string; move?: readonly number[]; size?: readonly number[] };
/**
 * The part of a state that says which position this is: not what only moved along with the content around it. By item, or
 * by the content that came.
 */
export type Position = ReadonlyMap<Item | string, Core>;
export function positionOf(state: State): Position {
  const out = new Map<Item | string, Core>();
  for (const [item, c] of state.changes) {
    const core: Core = { ...(c.hidden ? { hidden: true } : {}), ...(c.own && c.move ? { move: c.move } : {}), ...(c.cut && c.size ? { size: c.size } : {}), ...(c.props ? { text: JSON.stringify(c.props) } : {}) };
    if (Object.keys(core).length) out.set(item, core);
  }
  for (const n of state.news) out.set(n.instead ?? n.key, { text: n.key });
  return out;
}
/** The same position, give or take two pixels. */
export function samePosition(a: Position, b: Position): boolean {
  if (a.size !== b.size) return false;
  const near = (x: readonly number[] | undefined, y: readonly number[] | undefined) => x === y || (!!x && !!y && x.every((n, i) => Math.abs(n - y[i]!) <= 2));
  for (const [k, x] of a) {
    const y = b.get(k);
    if (!y || x.hidden !== y.hidden || x.text !== y.text || !near(x.move, y.move) || !near(x.size, y.size)) return false;
  }
  return true;
}
