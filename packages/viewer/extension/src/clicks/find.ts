// Finds what could be a control on a page and reads the facts that decide whether it may be tried (`safety.ts`).
import { around, type Page } from './state';
import { kindOf, type ControlFacts, type Kind } from './safety';

const LIKELY = 'button, summary, [role="button"], [role="tab"], [aria-expanded], [aria-controls], [aria-haspopup], [data-bs-toggle], [data-toggle], [data-bs-slide], [data-bs-slide-to], [data-slide], [data-slide-to], [data-target], a:not([href]), a[href^="#"], a[href^="javascript:"], input[type="button"], input[type="submit"]';
const CONSENT = /cookie|consent|gdpr|ccpa|privacy-?(?:banner|notice|bar)|onetrust|cookiebot|didomi|usercentrics|osano|trustarc|quantcast/i;
const clean = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();

export type Control = { el: Element; facts: ControlFacts; kind: Kind; name: string };

/** Words someone reads or hears for an element. */
export function nameOf(el: Element): string {
  const by = clean(el.getAttribute('aria-labelledby')).split(' ').filter(Boolean).slice(0, 4);
  const root = el.getRootNode() as Document | ShadowRoot;
  const labelled = by.map((id) => clean(root.getElementById?.(id)?.textContent)).join(' ').trim();
  const shown = clean(((el as HTMLElement).innerText ?? el.textContent ?? '').slice(0, 300));
  const pictured = () => clean(el.querySelector('img[alt]')?.getAttribute('alt') ?? el.querySelector('svg title')?.textContent ?? el.querySelector('[aria-label]')?.getAttribute('aria-label'));
  return (clean(el.getAttribute('aria-label')) || labelled || shown || clean((el as HTMLInputElement).value) || clean(el.getAttribute('title')) || pictured()).slice(0, 200);
}
/** Everything that may warn: the label can say less than the text, and the other way round. */
const allNames = (el: Element) => [...new Set([clean(((el as HTMLElement).innerText ?? '').slice(0, 200)), clean(el.getAttribute('title')), clean(el.getAttribute('aria-label'))])].filter(Boolean);

function hintsOf(el: Element): string {
  const of = (e: Element) => [e.getAttribute('class'), e.id, e.getAttribute('data-testid'), e.getAttribute('data-test'), e.getAttribute('data-action'), e.getAttribute('data-icon'), e.getAttribute('name'), ...[...e.attributes].filter((a) => /^data-(?:bs-)?(?:toggle|slide|slide-to|dismiss|target)$/.test(a.name)).map((a) => `${a.name.slice(5)}-${a.value}`)];
  return [el, ...[...el.querySelectorAll('svg, i, img, use, span')].slice(0, 6)].flatMap((e) => [...of(e), e.localName === 'use' ? e.getAttribute('href') : '']).filter(Boolean).join(' ').slice(0, 1500);
}

const inConsent = (el: Element): boolean => {
  for (let e: Element | null = el; e && e !== document.body; e = around(e)) {
    if (CONSENT.test(`${e.id} ${e.getAttribute('class') ?? ''} ${e.getAttribute('aria-label') ?? ''}`)) return true;
    // A bar or a box that floats over the page and talks about cookies.
    if (/^(fixed|sticky)$/.test(getComputedStyle(e).position) || /^(alert)?dialog$/.test(e.getAttribute('role') ?? '')) {
      const words = (e.textContent ?? '').slice(0, 1500);
      if (/cookies?\b|gdpr|クッキー|쿠키|куки|çerez/i.test(words)) return true;
    }
  }
  return false;
};

/** Elements next to `el` that are built the same. */
function alike(el: Element): Element[] {
  const shape = (e: Element) => `${e.localName}|${e.childElementCount}|${e.getAttribute('role') ?? ''}`;
  const size = el.getBoundingClientRect();
  const same = (e: Element | undefined): e is Element => {
    if (!e || shape(e) !== shape(el)) return false;
    const r = e.getBoundingClientRect();
    return r.width > 0 && Math.abs(r.height - size.height) < 8;
  };
  // A row of dots or arrows is short.
  if ((el.parentElement?.childElementCount ?? 0) > 200) return [];
  const next = [...(el.parentElement?.children ?? [])].filter(same);
  if (next.length > 1) return next;
  // `<li><button></li>`, one in each.
  const box = el.parentElement;
  return box?.parentElement && box.childElementCount === 1 && box.parentElement.childElementCount <= 200 ? [...box.parentElement.children].filter((c) => c.localName === box.localName).map((c) => c.firstElementChild ?? undefined).filter(same) : next;
}

export function factsOf(el: Element): ControlFacts {
  const role = el.getAttribute('role')?.trim().toLowerCase();
  const name = nameOf(el);
  const also = allNames(el).filter((n) => n !== name);
  const link = el.closest('a[href]');
  const href = link?.getAttribute('href') ?? undefined;
  const r = el.getBoundingClientRect();
  const silent = !clean((el as HTMLElement).innerText);
  const group = silent ? alike(el) : [];
  const small = r.width <= 64 && r.height <= 44 && !el.querySelector('svg, img, i');
  const expands = ['aria-expanded', 'aria-controls', 'aria-haspopup', 'data-bs-toggle', 'data-toggle', 'data-bs-slide', 'data-bs-slide-to'].some((a) => el.hasAttribute(a) && el.getAttribute(a) !== 'modal');
  return {
    tag: el.localName,
    ...(role ? { role } : {}),
    ...(el.hasAttribute('type') ? { type: el.getAttribute('type')!.toLowerCase() } : {}),
    name,
    ...(also.length ? { also } : {}),
    hints: hintsOf(el),
    inForm: !!el.closest('form') || !!(el as HTMLButtonElement).form || el.hasAttribute('form') || el.hasAttribute('formaction'),
    editable: (el as HTMLElement).isContentEditable === true,
    ...(href !== undefined ? { href: here(href) } : {}),
    download: link?.hasAttribute('download') ?? false,
    consent: inConsent(el),
    declares: el.localName === 'summary' || role === 'tab' || expands,
    dots: group.length >= 2 && small,
    pair: group.length === 2 && !small,
  };
}

/** An address as it is followed: a place on this page stays `#…`. */
export function here(href: string): string {
  const raw = href.trim();
  if (raw.startsWith('#') || raw === '') return raw || '#';
  try {
    const url = new URL(raw, document.baseURI);
    const page = new URL(location.href);
    return url.hash && url.origin === page.origin && url.pathname === page.pathname && url.search === page.search ? url.hash : url.href;
  } catch {
    return raw;
  }
}

/** Every possible control that shows, in reading order. `heard` = elements that listen to clicks. */
export function findControls(page: Page, heard: ReadonlySet<Element>, root: Element = document.body, max = 400): Control[] {
  const found = new Set<Element>();
  const shown = (el: Element) => {
    const r = el.getBoundingClientRect();
    return r.width >= 4 && r.height >= 4 && (el.checkVisibility?.({ visibilityProperty: true }) ?? true);
  };
  const take = (el: Element) => {
    if (found.size < max * 3 && !found.has(el) && shown(el)) found.add(el);
  };
  const roots: (Element | ShadowRoot)[] = [root];
  for (const { el } of page.items) if (el.shadowRoot && root.contains(el)) roots.push(el.shadowRoot);
  for (const r of roots) for (const el of r.querySelectorAll(LIKELY)) take(el);
  const large = innerWidth * innerHeight * 0.4;
  for (const el of heard) {
    if (found.size >= max * 3) break;
    if (!el.isConnected || !root.contains(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.width * r.height > large || [...found].some((f) => el.contains(f) || f.contains(el))) continue;
    // One listener for many things: the dots themselves show a hand.
    const inner = [...el.querySelectorAll('*')].slice(0, 200).filter((c) => getComputedStyle(c).cursor === 'pointer' && getComputedStyle(c.parentElement!).cursor !== 'pointer');
    if (inner.length > 1) inner.slice(0, 30).forEach(take);
    else take(el);
  }
  // Of two around each other, the one that says what it is; else the inner one.
  const all = [...found];
  const list = all.filter((el) => !all.some((o) => o !== el && ((o.contains(el) && o.matches('button, summary, a, [role="button"], [role="tab"]')) || (el.contains(o) && !el.matches('button, summary, a, [role="button"], [role="tab"]')))));
  return list
    .map((el) => ({ el, at: el.getBoundingClientRect() }))
    .sort((a, b) => a.at.top - b.at.top || a.at.left - b.at.left)
    .slice(0, max)
    .map(({ el }) => {
      const facts = factsOf(el);
      return { el, facts, kind: kindOf(facts), name: facts.name };
    });
}
