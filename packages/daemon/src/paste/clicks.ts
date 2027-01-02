// What the controls of an imported page do (plan-import-clicks) → switches, state looks and interactions on the imported
// layers. The capture says what the page looked like after each click; here every state is laid out the way a board does
// it, and only what the layout does not explain by itself becomes a shift or a size. The capture is untrusted page data:
// every field is rebuilt from known values with limits, and nothing else gets through.
import { CLICK_REASONS, CLICKS_MAX, type ClickReason } from '@lakar/codegen/capture';
import { KeyframeProps, STATE_STYLES_MAX, SWITCH_AUTO_MAX, SWITCH_AUTO_MIN, SWITCH_ID_PATTERN, SWITCH_NAME_MAX, SWITCH_STATES_MAX, SWITCHES_MAX, type StateStyle, type Switch } from '@lakar/schema';
import { z } from 'zod';
import type { SnapBox } from './html-page.js';
import type { HtmlImport, ImportedNode, Origin, Spots } from './html.js';
import { checkPublicHttpUrl } from '../url-security.js';
import { Ease, Ms, propsFor, Words } from './motion.js';
import { measureLook, type CaptureMeasure, type Rect } from './settle.js';
import { PASTE_NAME_MAX } from './svg.js';

export type ControlsReport = {
  /** Controls of the page that work on the board. */
  working: number;
  /** Links that open their page or go to their place. */
  links: number;
  skipped: { name: string; reason: string; count: number }[];
};

const SKIPPED_MAX = 40;
/** Laying out states: how often at most, and how long all of them together. */
const MEASURES_MAX = 60;
export const STATES_MS = 8_000;
/** What of it building the content that came may take; the rest is for laying out the states. */
const PIECES_SHARE = 0.6;
/** Shifts below this are rounding (px), and size differences a layout may have. */
const OFF = 1.5;
const ROOM = 3;

const Fin = z.number().finite().min(-1e6).max(1e6);
const Spot = z.string().regex(/^k\d{1,7}$/);
const Times = { durationMs: Ms.optional().catch(undefined), delayMs: Ms.optional().catch(undefined), easing: Ease.optional().catch(undefined) };
const Look = z.object({
  on: Spot,
  props: z.record(z.string(), z.unknown()).optional(),
  move: z.tuple([Fin, Fin]).optional(),
  own: z.literal(true).optional(),
  size: z.tuple([Fin.min(0), Fin.min(0)]).optional(),
  hidden: z.literal(true).optional(),
  ...Times,
});
type Look = z.infer<typeof Look>;
const Name = z.string().max(400).transform((s) => Words.safeParse(s.slice(0, 200)).data ?? '');
const State = z.object({ name: Name, looks: z.array(Look).max(CLICKS_MAX.looks), adds: z.array(z.number().int().min(0).max(CLICKS_MAX.pieces)).max(CLICKS_MAX.pieces) });
const Turn = z.object({ name: Name, kind: z.enum(['slides', 'tabs', 'open']), states: z.array(State).min(2).max(SWITCH_STATES_MAX), loop: z.literal(true).optional(), autoMs: z.number().finite().positive().optional() });
const Added = z.object({ parent: Spot, flow: z.literal(true).optional(), before: Spot.optional(), instead: z.literal(true).optional(), space: z.tuple([Fin.min(0), Fin.min(0)]).optional(), ...Times, body: z.unknown() });
const Picture = z.object({ src: z.string(), raster: z.string().optional(), size: z.tuple([z.number().finite().positive().max(1e6), z.number().finite().positive().max(1e6)]).optional().catch(undefined) });
const Control = z.object({ on: Spot, switch: z.number().int().min(0), to: z.number().int().min(0).optional(), back: z.number().int().min(0).optional(), step: z.enum(['next', 'previous']).optional() }).refine((c) => (c.to === undefined) !== (c.step === undefined));
const Link = z.object({ on: Spot, to: Spot.optional(), url: z.string().max(4_096).optional() });
const Skipped = z.object({ name: Name, reason: z.enum(Object.keys(CLICK_REASONS) as [ClickReason, ...ClickReason[]]), count: z.number().int().min(1).max(100_000) });
const Envelope = z.object({ base: z.record(z.string(), z.string().max(4_000)).catch({}), ...Object.fromEntries(['switches', 'added', 'images', 'controls', 'links', 'skipped'].map((k) => [k, z.array(z.unknown()).catch([])])) } as { base: z.ZodCatch<z.ZodRecord<z.ZodString, z.ZodString>> } & Record<'switches' | 'added' | 'images' | 'controls' | 'links' | 'skipped', z.ZodCatch<z.ZodArray<z.ZodUnknown>>>);

/** `switches`, `added` and `images` are spoken of by their place, so a bad one leaves an empty place. */
export type Clicks = {
  switches: (z.infer<typeof Turn> | undefined)[];
  added: (z.infer<typeof Added> | undefined)[];
  images: z.infer<typeof Picture>[];
  base: Record<string, string>;
  controls: z.infer<typeof Control>[];
  links: z.infer<typeof Link>[];
  skipped: z.infer<typeof Skipped>[];
  /** Entries that were not valid, or more than an import takes. */
  broken: number;
};
/** Nothing when this is no description of controls at all; one bad entry costs only itself. */
export function parseClicks(v: unknown): Clicks | undefined {
  const all = v && typeof v === 'object' && 'switches' in v ? Envelope.safeParse(v).data : undefined;
  if (!all) return undefined;
  let broken = 0;
  const read = <T>(list: readonly unknown[], max: number, one: z.ZodType<T>): (T | undefined)[] => {
    broken += Math.max(0, list.length - max);
    return list.slice(0, max).map((x) => {
      const r = one.safeParse(x);
      if (!r.success) broken++;
      return r.data;
    });
  };
  const kept = <T>(list: readonly (T | undefined)[]) => list.filter((x) => x !== undefined) as T[];
  const switches = read(all.switches, SWITCHES_MAX, Turn);
  const added = read(all.added, CLICKS_MAX.pieces, Added);
  return {
    switches,
    added,
    images: read(all.images, 5_000, Picture).map((i) => i ?? { src: 'data:,' }),
    base: all.base,
    controls: kept(read(all.controls, CLICKS_MAX.controls, Control)),
    links: kept(read(all.links, CLICKS_MAX.links, Link)),
    skipped: kept(read(all.skipped, CLICKS_MAX.skipped, Skipped)),
    broken,
  };
}

/** Content that only shows in some states, as layers of its own. */
type Shown = { at: number; outer: ImportedNode; inner: ImportedNode; flow: boolean; box: SnapBox; states: Set<number>; times: Times; spots: Spots };
type Times = { durationMs?: number | undefined; delayMs?: number | undefined; easing?: z.infer<typeof Ease> | undefined };
type Entry = { props: Record<string, unknown>; hidden?: true; times: Times };

export type ClicksContext = {
  /** The imported page, changed in place. */
  root: ImportedNode;
  spots: Spots;
  /** Name of the page's body in `spots`. */
  body?: string | undefined;
  origins: Map<ImportedNode, Origin>;
  /** Layers of one piece of added content; `large`: more than `room`. Measured until `until` at the latest. */
  piece: (at: number, room: number, until: number) => Promise<HtmlImport | 'large' | undefined>;
  /** When everything has to be done. */
  until?: number | undefined;
  /** Gives every layer its own id for measuring. */
  label: (root: ImportedNode) => void;
  size: { width: number; height: number };
  measure?: CaptureMeasure | undefined;
  /** Text keeps the fonts of the page. */
  flat: boolean;
  /** Layers that still fit in one import. */
  room: number;
  /** The result is a board; only a board can hold switches. */
  board: boolean;
};
export type AppliedClicks = {
  switches: Switch[];
  report: ControlsReport;
  /** The page gets taller in some state. */
  grows: boolean;
  /** Fills in the layer that each link on this page goes to, once the layers have their final ids. */
  aim: (idOf: (n: ImportedNode) => string) => void;
};

const r2 = (n: number) => Math.round(n * 100) / 100;
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const flowing = (n: ImportedNode | undefined) => n?.type === 'frame' && typeof n.layout === 'string' && n.layout !== 'none';
const sizeOf = (n: ImportedNode): number => 1 + (n.children ?? []).reduce((a, k) => a + sizeOf(k), 0);
const clean = (s: string, max: number) => s.replace(/\s+/g, ' ').trim().slice(0, max).trim();
const padsOf = (p: unknown): [number, number, number, number] => {
  const n = (v: unknown) => (num(v) ? v : 0);
  return Array.isArray(p) ? (p.length === 2 ? [n(p[0]), n(p[1]), n(p[0]), n(p[1])] : [n(p[0]), n(p[1]), n(p[2]), n(p[3])]) : [n(p), n(p), n(p), n(p)];
};
const inside = (a: SnapBox, b: SnapBox) => a[0] >= b[0] - 1 && a[1] >= b[1] - 1 && a[0] + a[2] <= b[0] + b[2] + 1 && a[1] + a[3] <= b[1] + b[3] + 1;
const overlaps = (a: SnapBox, b: SnapBox) => a[0] < b[0] + b[2] - 1 && b[0] < a[0] + a[2] - 1 && a[1] < b[1] + b[3] - 1 && b[1] < a[1] + a[3] - 1;
/** A public web address, as it may stand in a document. */
const webAddress = (url: string | undefined): string | undefined => {
  try {
    return checkPublicHttpUrl(url ?? '').href;
  } catch {
    return undefined;
  }
};

/** Waits for `p`, but not longer than `until`. */
export async function inTime<T>(p: Promise<T>, until: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  p.catch(() => undefined);
  try {
    return await Promise.race([p, new Promise<never>((_r, fail) => (timer = setTimeout(() => fail(new Error('there was no time left')), Math.max(0, until - Date.now()))))]);
  } finally {
    clearTimeout(timer);
  }
}

function idsFor(names: readonly { name: string; kind: string }[]): string[] {
  const used = new Set<string>();
  return names.map(({ name, kind }) => {
    const slug = name.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 26).replace(/-+$/, '');
    const base = SWITCH_ID_PATTERN.test(slug) ? slug : kind;
    let id = base;
    for (let n = 2; used.has(id); n++) id = `${base}-${n}`;
    used.add(id);
    return id;
  });
}

/** The same layers once more, for another place. */
function copyOf(got: HtmlImport): HtmlImport {
  const to = new Map<ImportedNode, ImportedNode>();
  const copy = (n: ImportedNode): ImportedNode => {
    const { children, ...own } = n;
    const c = { ...structuredClone(own), ...(children ? { children: children.map(copy) } : {}) } as ImportedNode;
    to.set(n, c);
    return c;
  };
  const node = copy(got.node);
  return { ...got, node, origins: new Map([...(got.origins ?? [])].flatMap(([n, o]) => (to.has(n) ? [[to.get(n)!, o] as const] : []))), spots: new Map([...(got.spots ?? [])].flatMap(([k, n]) => (to.has(n) ? [[k, to.get(n)!] as const] : []))) };
}

export async function applyClicks(clicks: Clicks, c: ClicksContext): Promise<AppliedClicks> {
  const report: ControlsReport = { working: 0, links: 0, skipped: [] };
  const skip = (name: string, reason: string, count = 1) => {
    const hit = report.skipped.find((s) => s.name === name && s.reason === reason);
    if (hit) hit.count += count;
    else report.skipped.push({ name, reason, count });
  };
  for (const s of clicks.skipped) skip(clean(s.name, 80) || 'control', CLICK_REASONS[s.reason], s.count);
  if (clicks.broken) skip('control', 'it was recorded in a form Lakar does not know', clicks.broken);
  const start = Date.now();
  const until = Math.min(start + STATES_MS, c.until ?? Number.POSITIVE_INFINITY);
  const piecesUntil = start + (until - start) * PIECES_SHARE;
  let { room } = c;
  const parents = new Map<ImportedNode, ImportedNode>();
  const adopt = (n: ImportedNode) => {
    for (const k of n.children ?? []) {
      parents.set(k, n);
      adopt(k);
    }
  };
  adopt(c.root);
  const page = (spot: string | undefined) => (spot === undefined ? undefined : c.spots.get(spot));
  /** Around a single element the body has no layer of its own: nothing is said about it then. */
  const ghost = [...c.spots].some(([k, n]) => k !== c.body && n === c.root) ? c.body : undefined;
  const held = new Map<ImportedNode, Map<string, Map<number, Entry>>>();
  /** The look of `node` in state `i` of switch `id`, to be added to. */
  const entry = (node: ImportedNode, id: string, i: number, times: Times): Entry => {
    const of = held.get(node) ?? held.set(node, new Map()).get(node)!;
    const states = of.get(id) ?? of.set(id, new Map()).get(id)!;
    return states.get(i) ?? states.set(i, { props: {}, times }).get(i)!;
  };

  // --- which switches can be had at all ---------------------------------------------------------------------------
  const made: Switch[] = [];
  const named = clicks.switches.map((s) => ({ name: clean(s?.name ?? '', 60) || { slides: 'Carousel', tabs: 'Tabs', open: 'Menu' }[s?.kind ?? 'open'], kind: s?.kind ?? 'open' }));
  const ids = idsFor(named);
  const shown: Shown[] = [];
  let all = c.board ? clicks.switches.flatMap((s, at) => (s ? [{ s, at, id: ids[at]!, name: named[at]!.name, controls: clicks.controls.filter((k) => k.switch === at) }] : [])) : [];
  if (!c.board) for (const s of named) skip(s.name, 'only a whole page can change when something is clicked');

  // --- content that came with a click -----------------------------------------------------------------------------
  /** How far a layer has moved on the page in one state, its ancestors included. */
  const movesOf = (looks: readonly Look[]) => {
    const own = new Map(looks.flatMap((l) => (l.move && l.on !== ghost && page(l.on) ? [[page(l.on)!, l.move] as const] : [])));
    return (n: ImportedNode): [number, number] => {
      let [x, y] = [0, 0];
      for (let e: ImportedNode | undefined = n; e; e = parents.get(e)) {
        const m = own.get(e);
        if (m) [x, y] = [x + m[0], y + m[1]];
      }
      return [x, y];
    };
  };
  /** Box of a layer on the page in the state `looks` tells of. */
  const boxIn = (looks: readonly Look[]) => {
    const moved = movesOf(looks);
    const sizes = new Map(looks.flatMap((l) => (l.size && page(l.on) ? [[page(l.on)!, l.size] as const] : [])));
    return (n: ImportedNode): SnapBox | undefined => {
      const b = c.origins.get(n)?.box;
      if (!b) return undefined;
      const [x, y] = moved(n);
      const [w, h] = sizes.get(n) ?? [b[2], b[3]];
      return [b[0] + x, b[1] + y, w, h];
    };
  };
  const built = new Map<number, HtmlImport | 'large' | undefined>();
  const late = new Set<number>();
  const uses = (a: number) => all.filter(({ s }) => s.states.some((st, i) => i > 0 && st.adds.includes(a))).length;
  for (const { s, at, name } of all) {
    const pieces = new Map<number, Set<number>>();
    s.states.forEach((st, i) => i && st.adds.forEach((a) => clicks.added[a] && pieces.set(a, (pieces.get(a) ?? new Set()).add(i))));
    for (const [a, states] of pieces) {
      const from = clicks.added[a]!;
      const up = page(from.parent);
      if (!up) continue;
      if (!built.has(a)) {
        if (Date.now() > piecesUntil) {
          late.add(at);
          break;
        }
        built.set(a, await c.piece(a, room - 1, piecesUntil));
      }
      const made = built.get(a);
      if (!made) continue;
      const layers = made === 'large' ? Number.POSITIVE_INFINITY : sizeOf(made.node) + 1;
      if (made === 'large' || layers > room) {
        skip(name, CLICK_REASONS.large);
        continue;
      }
      // Several switches can bring the same content: it is built once, and each gets a copy.
      const got = uses(a) > 1 ? copyOf(made) : made;
      room -= layers;
      for (const [n, o] of got.origins ?? []) c.origins.set(n, o);
      const inner = got.node;
      const box = got.origins?.get(inner)?.box ?? [got.x, got.y, got.width, got.height];
      const looks = s.states[[...states][0]!]!.looks;
      const piece: Shown = { at, outer: inner, inner, flow: false, box, states, times: from, spots: got.spots ?? new Map() };
      place(piece, from, up, looks);
      shown.push(piece);
      adopt(c.root);
    }
  }
  // Without its content a switch would show nothing where the page shows something.
  for (const { at, name } of all) if (late.has(at)) skip(name, CLICK_REASONS.time);
  for (const p of shown) if (late.has(p.at)) drop(p.outer);
  for (let i = shown.length - 1; i >= 0; i--) if (late.has(shown[i]!.at)) shown.splice(i, 1);
  all = all.filter((x) => !late.has(x.at));
  function place(p: Shown, from: NonNullable<Clicks['added'][number]>, up: ImportedNode, looks: readonly Look[]): void {
    const boxOf = boxIn(looks);
    const before = page(from.before);
    const gone = new Set(looks.flatMap((l) => (l.hidden && page(l.on) ? [page(l.on)!] : [])));
    /** The child of `host` that `n` is or is in. */
    const childOf = (host: ImportedNode, n: ImportedNode | undefined) => {
      let e = n;
      while (e && parents.get(e) !== host) e = parents.get(e);
      return e;
    };
    if (from.instead && before && before !== c.root) {
      const host = parents.get(before)!;
      const kids = (host.children ??= []);
      for (const k of ['gridColumn', 'gridRow'] as const) if (before[k] !== undefined) p.inner[k] = before[k];
      if (before.position === 'absolute' || !flowing(host)) {
        const around = boxOf(host) ?? [0, 0, 0, 0];
        Object.assign(p.inner, { position: 'absolute', x: r2(p.box[0] - around[0]), y: r2(p.box[1] - around[1]), ...(p.inner.type === 'text' ? { width: r2(p.box[2] + 0.02) } : {}) });
      } else {
        const was = c.origins.get(before)?.box;
        if (before.width === 'fill') p.inner.width = 'fill';
        else if (was && p.inner.type === before.type && Math.abs(was[2] - p.box[2]) < OFF) p.inner.width = before.width;
        else if (p.inner.type === 'text') p.inner.width = r2(p.box[2] + 0.02);
        p.flow = true;
      }
      kids.splice(kids.indexOf(before), 0, p.inner);
      return;
    }
    const around = boxOf(up);
    if (from.flow && around && up.type === 'frame' && up.layout === 'column') {
      const kids = (up.children ??= []);
      const next = childOf(up, before);
      const index = next ? kids.indexOf(next) : kids.length;
      const counts = (k: ImportedNode) => k.position !== 'absolute' && !gone.has(k) && !shown.some((o) => o.outer === k && ![...p.states].some((i) => o.states.has(i) && o.at === p.at));
      const gap = num(up.gap) ? up.gap : 0;
      const pad = padsOf(up.padding);
      const room = (n: number | undefined, beside: boolean) => Math.max(0, r2((n ?? 0) - (beside ? gap : 0)));
      const [above, below] = [room(from.space?.[0], kids.slice(0, index).some(counts)), room(from.space?.[1], kids.slice(index).some(counts))];
      const left = r2(p.box[0] - around[0] - pad[3]);
      const free = around[2] - pad[1] - pad[3];
      if (Math.abs(p.box[2] - free) < OFF) p.inner.width = 'fill';
      p.flow = true;
      if (above > 0.5 || below > 0.5 || left > 0.5) {
        p.outer = { type: 'frame', name: p.inner.name, layout: 'column', width: 'fill', padding: [above, 0, below, Math.max(0, left)], children: [p.inner] };
        if (p.inner.width !== 'fill') p.outer.align = 'start';
        c.origins.set(p.outer, { box: [around[0] + pad[3], p.box[1] - above, free, p.box[3] + above + below], text: false, lines: 1, absolute: false });
      }
      kids.splice(index, 0, p.outer);
      return;
    }
    // It floats, or nothing around it is a column: it lies on top, as deep in the page as nothing covers or cuts it.
    let host = up;
    for (let n: ImportedNode | undefined = up; n; n = parents.get(n)) {
      const holder = parents.get(n);
      const b = boxOf(n);
      if (n.type !== 'frame' || (n.clip && b && !inside(p.box, b))) host = holder ?? host;
      const later = holder?.children?.slice(holder.children.indexOf(n) + 1) ?? [];
      if (holder && later.some((k) => !gone.has(k) && !shown.some((o) => o.outer === k) && overlaps(p.box, boxOf(k) ?? [0, 0, 0, 0]))) host = holder;
    }
    const b = boxOf(host) ?? [0, 0, 0, 0];
    Object.assign(p.inner, { position: 'absolute', x: r2(p.box[0] - b[0]), y: r2(p.box[1] - b[1]), ...(p.inner.type === 'text' ? { width: r2(p.box[2] + 0.02) } : {}) });
    (host.children ??= []).push(p.inner);
  }

  // --- how every state looks --------------------------------------------------------------------------------------
  c.label(c.root);
  let measures = 0;
  let grows = false;
  const hiddenPieces = new Map(shown.map((p) => [p.outer, p]));
  const lay = async (edit: Parameters<typeof measureLook>[5]): Promise<Map<string, Rect> | undefined> => {
    if (!c.measure || measures >= MEASURES_MAX || Date.now() > until) return undefined;
    measures++;
    return inTime(measureLook(c.root, c.origins, c.size, c.measure, c.flat, edit), until).catch(() => undefined);
  };
  let rest: Map<string, Rect> | undefined;
  const idOf = (n: ImportedNode) => String(n.id);
  const order: ImportedNode[] = [];
  const list = (n: ImportedNode) => {
    order.push(n);
    n.children?.forEach(list);
  };
  list(c.root);
  const owned = new Set([...c.spots.values(), ...shown.flatMap((p) => [...p.spots.values()])]);

  for (const { s, at, id } of all) {
    for (const [i, st] of s.states.entries()) {
      if (!i) continue;
      const looks = st.looks.filter((l) => l.on !== ghost && page(l.on));
      const of = new Map(looks.map((l) => [page(l.on)!, l]));
      const here = shown.filter((p) => p.at === at && p.states.has(i));
      const timesOf = (n: ImportedNode): Times => {
        const own = of.get(n);
        if (own) return own;
        // What only makes room moves along with what needs it.
        return looks.find((l) => l.size ?? l.move) ?? {};
      };
      for (const [node, l] of of) {
        if (l.hidden) {
          entry(node, id, i, l).hidden = true;
          continue;
        }
        const type = String(node.type);
        const props = l.props && propsFor(type, l.props);
        if (props) Object.assign(entry(node, id, i, l).props, props);
        // A layer with a box of its own holds the text it colours.
        const words = type === 'text' || !l.props ? undefined : propsFor('text', Object.fromEntries(Object.entries(l.props).filter(([k]) => k === 'color' || k === 'letterSpacing')));
        if (words) for (const k of node.children ?? []) if (k.type === 'text' && !owned.has(k)) Object.assign(entry(k, id, i, l).props, words);
      }
      // Sizes that do not follow from what is inside.
      const sizes = new Map<ImportedNode, { width?: number; height?: number }>();
      const resize = (n: ImportedNode, k: 'width' | 'height', v: number) => sizes.set(n, { ...sizes.get(n), [k]: r2(Math.max(0, v)) });
      for (const [node, l] of of) {
        const was = c.origins.get(node)?.box;
        if (!l.size || l.hidden || !was || (node.type !== 'frame' && node.type !== 'rect')) continue;
        for (const [k, n] of [['width', 0], ['height', 1]] as const) if (num(node[k]) && Math.abs(l.size[n] - was[n + 2]!) > OFF) resize(node, k, l.size[n]);
      }
      const moves = (layout: boolean) => {
        for (const [node, l] of of) {
          if (!l.move || l.hidden) continue;
          // Without measuring, a stack is trusted to make room by itself.
          if (layout && !l.own && node.position !== 'absolute' && flowing(parents.get(node))) continue;
          entry(node, id, i, l).props.translate = l.move;
        }
      };
      const shifts = looks.some((l) => l.size !== undefined || (l.hidden && page(l.on)!.position !== 'absolute')) || here.some((p) => p.flow);
      const edit = (n: ImportedNode) => {
        const piece = hiddenPieces.get(n);
        if (piece && !here.includes(piece)) return 'gone';
        return of.get(n)?.hidden ? 'gone' : sizes.get(n);
      };
      let now: Map<string, Rect> | undefined;
      if (shifts) {
        rest ??= await lay((n) => (hiddenPieces.has(n) ? 'gone' : undefined));
        for (let round = 0; rest && round < 3; round++) {
          now = await lay(edit);
          if (!now || round === 2 || !fit(now)) break;
        }
      }
      /** Sizes the layout gets wrong are set, the inner ones first. True when there were any. */
      function fit(now: ReadonlyMap<string, Rect>): boolean {
        let any = false;
        const visit = (n: ImportedNode): boolean => {
          let wrong = false;
          for (const k of n.children ?? []) if (visit(k)) wrong = true;
          const [a, b, was] = [rest!.get(idOf(n)), now.get(idOf(n)), c.origins.get(n)?.box];
          if (wrong || !a || !b || !was || (n.type !== 'frame' && n.type !== 'rect')) return wrong;
          const want = of.get(n)?.size ?? [was[2], was[3]];
          for (const [k, i] of [['width', 0], ['height', 1]] as const) {
            if (Math.abs(b[k] - a[k] - (want[i] - was[i + 2]!)) <= ROOM) continue;
            resize(n, k, a[k] + want[i] - was[i + 2]!);
            any = wrong = true;
          }
          return wrong;
        };
        visit(c.root);
        return any;
      }
      if (rest && now) {
        const boxOf = boxIn(looks);
        for (const n of order) {
          const up = parents.get(n);
          const [a, b, a0, b0] = [now.get(idOf(n)), up && now.get(idOf(up)), rest.get(idOf(n)), up && rest.get(idOf(up))];
          if (!a || !b || !up) continue;
          let off: [number, number] | undefined;
          const piece = here.find((p) => p.inner === n && p.flow);
          if (piece) {
            // Against the nearest layer that was there before.
            const host = piece.outer === n ? up : parents.get(up)!;
            const [h, t] = [now.get(idOf(host)), boxOf(host)];
            if (h && t) off = [piece.box[0] - t[0] - (a.x - h.x), piece.box[1] - t[1] - (a.y - h.y)];
          } else if (a0 && b0) {
            const want = of.get(n)?.move ?? [0, 0];
            off = [want[0] - (a.x - b.x - (a0.x - b0.x)), want[1] - (a.y - b.y - (a0.y - b0.y))];
          }
          if (!off || Math.max(Math.abs(off[0]), Math.abs(off[1])) <= OFF) continue;
          entry(n, id, i, piece ? { durationMs: 0 } : timesOf(n)).props.translate = [r2(off[0]), r2(off[1])];
        }
        const [a, b] = [rest.get(idOf(c.root)), now.get(idOf(c.root))];
        if (a && b && b.height > a.height + OFF) grows = true;
      } else {
        moves(shifts);
        const [size, was] = [of.get(c.root)?.size ?? st.looks.find((l) => l.on === ghost)?.size, c.origins.get(c.root)?.box];
        if (size && was && size[1] > was[3] + OFF) grows = true;
      }
      for (const [n, v] of sizes) Object.assign(entry(n, id, i, timesOf(n)).props, v);
    }
    // Added content shows in its own states only.
    for (const p of shown) if (p.at === at) for (let i = 0; i < s.states.length; i++) if (!p.states.has(i)) entry(p.outer, id, i, p.times).hidden = true;
  }

  // --- what the controls do --------------------------------------------------------------------------------------
  let count = 0;
  const targets: { action: { kind: string; nodeId?: string }; to: ImportedNode }[] = [];
  const act = (node: ImportedNode, action: Record<string, unknown>): boolean => {
    const own = (node.interactions as { action: unknown }[] | undefined) ?? [];
    // The first one on a layer is the one that runs.
    if (own.length) return false;
    node.interactions = [{ id: `click${(count++).toString(36).padStart(3, '0')}`, trigger: 'click', action }];
    return true;
  };
  /** The layer of an element, and its copies in content that came. */
  const everywhere = (spot: string): ImportedNode[] => [...new Set([page(spot), ...shown.map((p) => p.spots.get(spot))].filter((n) => n !== undefined))];
  for (const { s, at, id, name, controls } of all) {
    const names = s.states.map((st, i) => clean(st.name, SWITCH_NAME_MAX) || `State ${i + 1}`);
    const states = names.map((n, i) => (names.indexOf(n) < i ? `${n.slice(0, SWITCH_NAME_MAX - 4)} ${i + 1}` : n));
    const auto = s.autoMs !== undefined ? Math.round(Math.min(SWITCH_AUTO_MAX, Math.max(SWITCH_AUTO_MIN, s.autoMs))) : undefined;
    const looks = [...held.values()].some((of) => [...(of.get(id)?.values() ?? [])].some((e) => e.hidden || Object.keys(e.props).length));
    if (!looks) {
      skip(name, 'what it changes did not become layers');
      continue;
    }
    let works = 0;
    for (const k of controls) {
      // Also in every copy of it that another switch shows instead.
      const nodes = everywhere(k.on);
      if ((k.to ?? 0) >= states.length || (k.back ?? 0) >= states.length) continue;
      const action = { kind: 'setSwitch', switchId: id, ...(k.to !== undefined ? { to: states[k.to] } : { step: k.step }) };
      let placed = false;
      for (const node of nodes) {
        if (!act(node, action)) continue;
        placed = true;
        if (k.back !== undefined && k.to !== undefined && k.back !== k.to) cover(node, { ...action, to: states[k.back] }, id, k.to, s.states.length, s.states[k.to]!.looks);
      }
      if (placed) works++;
      else skip(name, nodes.length ? 'another control is in the same place' : 'its button did not become a layer');
    }
    if (!works && auto === undefined) {
      for (const of of held.values()) of.delete(id);
      for (const p of shown) if (p.at === at) drop(p.outer);
      continue;
    }
    report.working += works;
    made.push({ id, name, states, ...(s.loop ? { loop: true } : {}), ...(auto !== undefined ? { autoMs: auto } : {}) });
    // The same movement was recorded as an animation: the switch does it now.
    if (auto !== undefined) for (const [node, of] of held) if (of.has(id) && Array.isArray(node.animations)) {
      const kept = (node.animations as { trigger?: string }[]).filter((a) => a.trigger !== 'load');
      if (kept.length) node.animations = kept;
      else delete node.animations;
    }
  }
  function drop(n: ImportedNode): void {
    const up = parents.get(n);
    if (up?.children) up.children = up.children.filter((k) => k !== n);
  }
  /** While `state` shows, a click on the control does something else: a clear layer lies over it then. */
  function cover(node: ImportedNode, action: Record<string, unknown>, id: string, state: number, states: number, looks: readonly Look[]): void {
    // Where the control is while that state shows.
    const boxOf = boxIn(looks);
    const box = boxOf(node);
    const host = node.type === 'frame' ? node : parents.get(node);
    const around = host && boxOf(host);
    if (!box || !around || !host || room < 1) return;
    room--;
    const clear: ImportedNode = { type: 'rect', name: 'Close', position: 'absolute', x: r2(box[0] - around[0]), y: r2(box[1] - around[1]), width: r2(box[2]), height: r2(box[3]), fills: [{ type: 'solid', color: '#00000000' }] };
    act(clear, action);
    (host.children ??= []).push(clear);
    parents.set(clear, host);
    for (let i = 0; i < states; i++) if (i !== state) entry(clear, id, i, { durationMs: 0 }).hidden = true;
  }

  for (const l of clicks.links) {
    const nodes = everywhere(l.on);
    const to = l.to === undefined ? undefined : page(l.to);
    const url = webAddress(l.url);
    if (!nodes.length || (!to && !url) || (to && !c.board)) continue;
    let placed = false;
    for (const n of nodes) {
      const action: Record<string, unknown> = to ? { kind: 'scrollTo' } : { kind: 'openLink', url };
      if (!act(n, action)) continue;
      placed = true;
      if (to) targets.push({ action: action as { kind: string }, to });
    }
    if (placed) report.links++;
  }

  // --- looks on the layers --------------------------------------------------------------------------------------
  const names = new Map(made.map((s) => [s.id, s.states]));
  for (const [node, of] of held) {
    const styles: StateStyle[] = [];
    for (const [id, states] of of) {
      const words = names.get(id);
      if (!words) continue;
      const same = new Map<string, StateStyle>();
      for (const [i, e] of [...states].sort((a, b) => a[0] - b[0])) {
        const props = Object.keys(e.props).length && !e.hidden ? KeyframeProps.safeParse(e.props).data : undefined;
        if (!props && !e.hidden) continue;
        const { durationMs, delayMs, easing } = e.times;
        const look = { ...(props ? { props } : {}), ...(e.hidden ? { hidden: true as const } : {}), ...(durationMs !== undefined ? { durationMs: Math.round(durationMs) } : {}), ...(delayMs ? { delayMs: Math.round(delayMs) } : {}), ...(easing !== undefined ? { easing } : {}) };
        const key = JSON.stringify(look);
        const hit = same.get(key);
        if (hit) hit.states.push(words[i]!);
        else same.set(key, { switch: id, states: [words[i]!], ...look } as StateStyle);
      }
      styles.push(...same.values());
    }
    if (styles.length > STATE_STYLES_MAX) skip(clean(String(node.name), PASTE_NAME_MAX), `a layer holds at most ${STATE_STYLES_MAX} looks`);
    if (styles.length) node.stateStyles = styles.slice(0, STATE_STYLES_MAX);
  }
  report.skipped = report.skipped.sort((a, b) => b.count - a.count).slice(0, SKIPPED_MAX);
  return { switches: made, report, grows, aim: (id) => targets.forEach((t) => void (t.action.nodeId = id(t.to))) };
}
