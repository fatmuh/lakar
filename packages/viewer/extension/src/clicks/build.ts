// What was found out about the controls of a page → the part of the capture that describes it (`CaptureClicks`). Names say
// what someone would call the state; elements are named by `spot`, which is only put on those that are spoken of.
import { CAPTURE_CONTENT_MAX, packStyles, type CaptureAdded, type CaptureClicks, type CaptureControl, type CaptureFonts, type CaptureImage, type CaptureLink, type CaptureLook, type CaptureSwitch } from '@lakar/codegen/capture';
import type { SnapElement } from '@lakar/codegen/html-snapshot';
import { collectFonts } from '../fonts';
import { collectImages } from '../images';
import type { ImageAnswer } from '../messages';
import type { Explored, Group, Stop } from './explore';
import { here, type Control } from './find';
import { actOf, comesRound, unique, type Act } from './model';
import type { Piece } from './seize';
import { around, type Item, type Page } from './state';

const LINKS_MAX = 600;
const URL_MAX = 2000;
const MS_MAX = 1500;
const IMAGES_MAX = Math.round(CAPTURE_CONTENT_MAX * 0.35);

const clean = (s: string) => s.replace(/\s+/g, ' ').trim();
const title = (s: string) => clean(s).slice(0, 60);

export class Spots {
  private n = 0;
  of(node: SnapElement): string {
    return (node.spot ??= `k${++this.n}`);
  }
}

/** Duration, delay and easing of a change: what the page declares, else how long its scripts took. */
function timing(stop: Stop, els: readonly Element[]): { durationMs: number; delayMs?: number; easing?: unknown } {
  let best = els.map((e) => stop.times.get(e)).find((t) => t);
  for (let e: Element | null = els[0] ?? null, n = 0; e && !best && n < 4; e = around(e), n++) best = stop.times.get(e);
  const ms = Math.round(best ? best.ms : stop.ran < 90 ? 0 : Math.round(stop.ran / 50) * 50);
  return { durationMs: Math.min(MS_MAX, ms), ...(best && best.delay > 0 ? { delayMs: Math.min(MS_MAX, Math.round(best.delay)) } : {}), ...(best?.easing !== undefined ? { easing: best.easing } : {}) };
}

type Use = { c: Control; act: Act };

/** Names of the states of one switch. */
function statesOf(g: Group, uses: readonly Use[], kind: CaptureSwitch['kind']): string[] {
  const opened = g.stops.map((_, i) => uses.find((u) => 'to' in u.act && u.act.to === i && /\p{L}|\p{N}/u.test(u.c.name) && u.c.kind !== 'close')?.c.name);
  const names = g.stops.map((stop, i): string => {
    if (kind === 'slides') return `Slide ${i + 1}`;
    if (kind === 'tabs') return opened[i] ?? (i ? `State ${i + 1}` : 'Start');
    if (g.stops.length > 2 && uses.some((u) => 'back' in u.act && u.act.back !== undefined)) return opened[i] ?? (uses.some((u) => 'back' in u.act && u.act.back === i) ? 'Closed' : `Open ${i + 1}`);
    const shows = stop.state.news.length, hides = [...stop.state.changes.values()].filter((c) => c.hidden).length;
    if (!i) return g.stops[1] && hidesMore(g.stops[1]) ? 'Open' : 'Closed';
    return g.stops.length > 2 ? (opened[i] ?? `Open ${i}`) : hides > shows && hidesMore(stop) ? 'Closed' : 'Open';
  });
  return unique(names);
}
/** The click takes something away: the page was read with it open. */
function hidesMore(stop: Stop): boolean {
  if (stop.state.news.length) return false;
  let less = 0;
  for (const [item, c] of stop.state.changes) less += c.hidden ? 1 : c.cut && c.size ? Math.sign(item.node.box[3] - c.size[1]) : 0;
  return less > 0;
}

const TITLES = { slides: 'Carousel', tabs: 'Tabs', open: 'Menu' } as const;
function nameFor(uses: readonly Use[], kind: CaptureSwitch['kind']): string {
  if (kind === 'open') return title([...new Set(uses.filter((u) => u.c.kind !== 'close').map((u) => title(u.c.name)).filter(Boolean))].slice(0, 3).join(', ')) || TITLES.open;
  const el = uses[0]!.c.el;
  for (let e: Element | null = el, n = 0; e && e !== document.body && n < 6; e = around(e), n++) {
    const label = e === el ? null : e.getAttribute('aria-label');
    if (label && clean(label)) return title(label);
  }
  return TITLES[kind];
}

/** The address of a link as it can be kept. */
function addressOf(href: string): { hash: string } | { url: string } | undefined {
  const to = here(href);
  if (to.startsWith('#')) return { hash: to.slice(1) };
  return /^https?:\/\//i.test(to) && to.length <= URL_MAX ? { url: to } : undefined;
}
/** The layer a link to a place on the page means: the element itself, else the first one in or after it. */
function placeOf(page: Page, hash: string): Item | undefined {
  let id = hash;
  try {
    id = decodeURIComponent(hash);
  } catch {
    // Written as it is.
  }
  if (!id || id === 'top') return page.root;
  const el = document.getElementById(id) ?? document.getElementById(hash) ?? document.getElementsByName(id)[0];
  if (!el) return undefined;
  const own = page.item(el);
  if (own) return own;
  const top = el.getBoundingClientRect().top;
  const next = page.items.find((i) => (el.compareDocumentPosition(i.el) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0);
  // An empty anchor stands right before what it marks.
  return next && el.getClientRects().length && Math.abs(next.el.getBoundingClientRect().top - top) < innerHeight / 2 ? next : undefined;
}

export function linksOf(page: Page, read: Iterable<readonly [Element, SnapElement]>, spots: Spots, taken: ReadonlySet<Element> = new Set()): CaptureLink[] {
  const out: CaptureLink[] = [];
  for (const [el, node] of read) {
    if (out.length >= LINKS_MAX) break;
    const href = el.localName === 'a' ? el.getAttribute('href') : null;
    if (href === null || taken.has(el) || el.hasAttribute('download')) continue;
    const to = addressOf(href);
    if (!to) continue;
    if ('url' in to) out.push({ on: spots.of(node), url: to.url });
    else {
      // "#" alone is how links are written that only a script gives a meaning.
      const target = href.trim() === '#' ? undefined : placeOf(page, to.hash);
      if (target) out.push({ on: spots.of(node), to: spots.of(target.node) });
    }
  }
  return out;
}

/** Nothing when the page has no control that does anything, no link, and nothing was left out. */
export async function buildClicks(page: Page, found: Explored, read: Iterable<readonly [Element, SnapElement]>, ask: (url: string) => Promise<ImageAnswer>): Promise<{ clicks: CaptureClicks; /** Of the content that came. */ fonts?: CaptureFonts } | undefined> {
  const spots = new Spots();
  const switches: CaptureSwitch[] = [];
  const controls: CaptureControl[] = [];
  const pieces = new Map<Piece, number>();
  const added: CaptureAdded[] = [];
  const skipped = [...found.skipped.values()];
  const all = [...new Set(found.groups.flatMap((g) => g.stops.flatMap((s) => s.pieces)))];
  /** Every layer that stands for an element: the one that was read, and copies of it in other states. */
  const nodesOf = (el: Element): SnapElement[] => [page.item(el)?.node, ...all.map((p) => p.made.get(el))].filter((n): n is SnapElement => n !== undefined);
  const nearest = (el: Element): SnapElement[] => {
    const own = nodesOf(el);
    if (own.length) return own;
    // Its own box did not become a layer: what is in it, or what is just around it.
    for (const c of el.querySelectorAll('*')) if (nodesOf(c).length) return nodesOf(c);
    const up = page.near(el);
    const [a, b] = [el.getBoundingClientRect(), up?.el.getBoundingClientRect()];
    return up && b && b.width * b.height < a.width * a.height * 2.5 ? [up.node] : [];
  };
  const taken = new Set<Element>();

  for (const g of found.groups) {
    const uses: Use[] = [];
    for (const [c, moves] of g.moves) {
      const act = actOf(moves, g.stops.length);
      if (act) uses.push({ c, act });
      else if ([...moves].some(([a, b]) => a !== b)) skipped.push({ name: title(c.name) || 'control', reason: 'what it does follows no rule Lakar can keep', count: 1 });
    }
    if (!uses.length) continue;
    // "There and back" reads both ways; what the others close to is the closed state.
    for (const u of uses) if ('to' in u.act && u.act.back !== undefined && uses.some((o) => o !== u && 'to' in o.act && o.act.back === (u.act as { to: number }).to)) u.act = { to: u.act.back, back: u.act.to };
    const steps = uses.some((u) => u.c.kind === 'next' || u.c.kind === 'previous' || u.c.kind === 'dot') || (g.autoMs !== undefined && g.stops.length > 2);
    const opens = uses.filter((u) => u.c.kind !== 'close');
    const kind = steps ? 'slides' : uses.some((u) => u.c.kind === 'tab') || (opens.length > 1 && uses.every((u) => 'to' in u.act && u.act.back === undefined)) ? 'tabs' : 'open';
    const loop = g.loop || uses.some((u) => 'step' in u.act && comesRound(g.moves.get(u.c)!, g.stops.length));
    const names = statesOf(g, uses, kind);
    const states = g.stops.map((stop, i) => {
      const looks: CaptureLook[] = [];
      const shift = timing(stop, [...stop.times].sort((a, b) => b[1].ms - a[1].ms).slice(0, 1).map(([el]) => el));
      for (const [item, c] of stop.state.changes) {
        looks.push({
          on: spots.of(item.node),
          ...(c.props ? { props: c.props } : {}),
          ...(c.move ? { move: c.move } : {}),
          ...(c.move && c.own ? { own: true as const } : {}),
          ...(c.size ? { size: c.size } : {}),
          ...(c.hidden || c.swap ? { hidden: true as const } : {}),
          // What only makes room goes along with what needs the room.
          ...(c.own || c.props || c.hidden || c.swap || stop.times.has(item.el) ? timing(stop, [item.el]) : shift),
        });
      }
      const adds = stop.pieces.map((p) => {
        let n = pieces.get(p);
        if (n === undefined) {
          const before = p.instead ?? p.before;
          n = added.push({ parent: spots.of(p.up.node), ...(p.flow ? { flow: true as const } : {}), ...(before ? { before: spots.of(before.node) } : {}), ...(p.instead ? { instead: true as const } : {}), ...(p.space ? { space: p.space } : {}), ...timing(stop, [...p.made.keys()].slice(0, 1)), body: p.body }) - 1;
          pieces.set(p, n);
          if (!p.flow) lift(p, uses);
        }
        return n;
      });
      return { name: names[i]!, looks, adds };
    });
    const at = switches.push({ name: nameFor(uses, kind), kind, states, ...(loop ? { loop: true as const } : {}), ...(g.autoMs ? { autoMs: g.autoMs } : {}) }) - 1;
    for (const { c, act } of uses) {
      taken.add(c.el);
      for (const node of nearest(c.el)) controls.push({ on: spots.of(node), switch: at, ...act });
    }
    // Nothing on it closes it, so its own surface does.
    const closes = uses.some((u) => ('to' in u.act ? u.act.to === 0 || u.act.back === 0 : g.stops.length === 2));
    if (g.dismissed && !closes) for (const p of g.stops.flatMap((s) => s.pieces)) if (!p.flow) controls.push({ on: spots.of(p.body), switch: at, to: 0 });
  }

  const links = linksOf(page, [...read, ...[...pieces.keys()].flatMap((p) => [...p.made])], spots, taken);
  if (!switches.length && !links.length && !skipped.length) return undefined;
  const images: CaptureImage[] = [];
  let base: CaptureClicks['base'] = {};
  let fonts: CaptureFonts | undefined;
  if (added.length) {
    const around: SnapElement = { k: 'el', tag: 'div', box: [0, 0, 1, 1], style: {}, spec: {}, children: added.map((a) => a.body) };
    const got = await collectImages(around, ask, () => undefined);
    let size = 0;
    // Too many pictures: the later ones are empty places.
    for (const i of got.images) images.push((size += i.src.length + (i.raster?.length ?? 0)) > IMAGES_MAX ? { src: 'data:,' } : i);
    fonts = await collectFonts(around, ask).catch(() => undefined);
    base = packStyles(around);
  }
  return { clicks: { switches, added, base, images, controls, links, skipped: skipped.slice(0, 60) }, ...(fonts ? { fonts } : {}) };
}

/**
 * A dialog is pinned to the window, and the page was read from its top. On a board it opens where its button is, so
 * that whoever clicks it sees it.
 */
function lift(p: Piece, uses: readonly Use[]): void {
  const el = [...p.made.keys()][0];
  const from = uses[0]?.c.el;
  if (!el || !from || p.body.style.position !== 'fixed') return;
  for (let e: Element | null = from; e; e = around(e)) if (/^(fixed|sticky)$/.test(getComputedStyle(e).position)) return;
  const r = from.getBoundingClientRect();
  const middle = r.top + scrollY + r.height / 2;
  if (middle < innerHeight * 0.8) return;
  const most = Math.max(0, document.documentElement.scrollHeight - innerHeight);
  const by = Math.round(Math.min(most, middle - innerHeight / 2));
  const move = (n: SnapElement) => {
    n.box[1] += by;
    if (n.text?.at) n.text.at[1] += by;
    for (const c of n.children) if (c.k === 'el') move(c);
      else c.box[1] += by;
  };
  move(p.body);
}
