// The links of a page, as they can be kept on a board: to a place on the page or to another page. An address never carries
// what looks like a secret, and links that sign out, delete or end something are left out.
import type { CaptureData, CaptureLink, ClickReason } from '@lakar/codegen/capture';
import type { SnapElement } from '@lakar/codegen/html-snapshot';
import { allNames, here, nameOf } from './find';
import { endsThings, withoutSecrets } from './safety';
import type { Item, Page } from './state';

const LINKS_MAX = 600;
const URL_MAX = 2000;
const clean = (s: string) => s.replace(/\s+/g, ' ').trim();

/** Names of elements. Copies of one element in several states share a name, so what it does is said once. */
export class Spots {
  private n = 0;
  constructor(private twins: ReadonlyMap<SnapElement, readonly SnapElement[]> = new Map()) {}
  of(node: SnapElement): string {
    if (node.spot === undefined) {
      const spot = `k${++this.n}`;
      for (const t of this.twins.get(node) ?? [node]) t.spot ??= spot;
    }
    return node.spot!;
  }
}

/** Too much with everything the controls do: what they show goes, where the links lead stays. */
export const onlyLinks = (data: CaptureData): CaptureData =>
  data.clicks ? { ...data, clicks: { switches: [], added: [], base: {}, images: [], controls: [], links: data.clicks.links, skipped: [{ name: 'the controls of the page', reason: 'size', count: 1 }, ...data.clicks.skipped] } } : data;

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

/** `read`: every element with a layer. A link that is the whole text of a layer is that layer. */
export function linksOf(page: Page, read: Iterable<readonly [Element, SnapElement]>, spots: Spots, skip: (name: string, reason: ClickReason) => void, taken: ReadonlySet<Element> = new Set()): CaptureLink[] {
  const out = new Map<string, CaptureLink>();
  const told = new Set<Element>();
  const add = (el: Element, node: SnapElement | undefined) => {
    const href = el.getAttribute('href');
    if (href === null || taken.has(el) || el.hasAttribute('download')) return;
    const to = addressOf(href);
    if (!to) return;
    // "#" alone is how links are written that only a script gives a meaning.
    const target = 'url' in to ? undefined : href.trim() === '#' ? undefined : placeOf(page, to.hash);
    if (!('url' in to) && !target) return;
    const no = (reason: ClickReason) => {
      if (!told.has(el)) skip(nameOf(el), reason);
      told.add(el);
    };
    if (!node) return no('text');
    if ('url' in to) {
      if (endsThings(allNames(el).names, to.url)) return no('ends');
      const url = withoutSecrets(to.url);
      if (url === undefined) return no('secret');
      const on = spots.of(node);
      if (!out.has(on)) out.set(on, { on, url });
    } else {
      const on = spots.of(node);
      if (!out.has(on)) out.set(on, { on, to: spots.of(target!.node) });
    }
  };
  const all = [...read];
  const layers = new Set(all.map(([el]) => el));
  for (const [el, node] of all) {
    if (out.size >= LINKS_MAX) break;
    if (el.localName === 'a') add(el, node);
    if (!node.text || el.closest('a[href]')) continue;
    // Words of a text are no layers of their own.
    const words = clean(node.text.content).toLowerCase();
    for (const a of el.querySelectorAll('a[href]')) if (!layers.has(a) && clean(a.textContent ?? '')) add(a, clean((a as HTMLElement).innerText ?? a.textContent ?? '').toLowerCase() === words ? node : undefined);
  }
  return [...out.values()];
}
