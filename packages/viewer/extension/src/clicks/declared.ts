// What a page says about its own controls, read without clicking (Lakar Capture runs in the person's own browser): links,
// `<details>`, tabs and buttons that name the part they open (`aria-controls`). Each part is shown the way the page's own
// style shows it, measured and put back in one go, so neither the person nor a script of the page sees anything of it.
import type { CaptureData } from '@lakar/codegen/capture';
import type { SnapElement } from '@lakar/codegen/html-snapshot';
import type { ImageAnswer } from '../messages';
import { now } from '../motion/record';
import { buildClicks, linksOf, Spots } from './build';
import { joinFonts } from './capture';
import { STATES_MAX, TRIES_MAX, type Explored, type Group, type Stop } from './explore';
import { factsOf, nameOf, type Control } from './find';
import type { Kind } from './safety';
import { PIECES_MAX, seize, type Piece } from './seize';
import { Page, positionOf } from './state';

/** Longest time the page stands still for this, ms. */
const DECLARED_MS = 2500;
const SHOWN = 'data-lakar-shown';
const SHEET = `*,*::before,*::after{transition:none!important}
details[${SHOWN}=open]::details-content{content-visibility:visible!important;display:block!important;height:auto!important;opacity:1!important}
details[${SHOWN}=closed]::details-content{content-visibility:hidden!important;height:auto!important}
[${SHOWN}=yes],[${SHOWN}=full]{display:block!important;visibility:visible!important;opacity:1!important}
[${SHOWN}=full]{height:auto!important;max-height:none!important;transform:none!important}
[${SHOWN}=no]{display:none!important}`;

const controlOf = (el: Element, kind: Kind): Control => ({ el, kind, name: nameOf(el), facts: factsOf(el) });
const tokens = (el: Element) => (el.getAttribute('class') ?? '').split(/\s+/).filter(Boolean);
const seen = (el: Element) => {
  const r = el.getBoundingClientRect();
  return r.width > 1 && r.height > 1 && el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
};

/** Changes attributes and remembers what they were. */
class Undo {
  private was: [Element, string, string | null][] = [];
  set(el: Element, name: string, value: string | null): void {
    const old = el.getAttribute(name);
    if (old === value) return;
    this.was.push([el, name, old]);
    if (value === null) el.removeAttribute(name);
    else el.setAttribute(name, value);
  }
  back(): void {
    for (const [el, name, old] of this.was.reverse()) if (old === null) el.removeAttribute(name);
      else el.setAttribute(name, old);
    this.was = [];
  }
}

/** The names and attributes that tell the active one of a row from the others, given to another one. */
function exchange(undo: Undo, active: Element, other: Element, row: readonly Element[]): void {
  if (active === other) return;
  const rest = row.filter((e) => e !== active);
  const only = tokens(active).filter((t) => !rest.some((e) => tokens(e).includes(t)));
  const missing = tokens(rest[0] ?? other).filter((t) => rest.every((e) => tokens(e).includes(t)) && !tokens(active).includes(t));
  const named = (el: Element, less: readonly string[], more: readonly string[]) => [...tokens(el).filter((t) => !less.includes(t)), ...more].join(' ') || null;
  const [a, b] = [named(active, only, missing), named(other, missing, only)];
  undo.set(active, 'class', a);
  undo.set(other, 'class', b);
  for (const k of ['aria-selected', 'aria-hidden', 'aria-expanded', 'data-state', 'data-active', 'data-selected', 'hidden']) {
    const [x, y] = [active.getAttribute(k), other.getAttribute(k)];
    undo.set(active, k, y);
    undo.set(other, k, x);
  }
}
function show(undo: Undo, panel: Element): void {
  if (seen(panel)) return;
  undo.set(panel, 'hidden', null);
  if (!seen(panel)) undo.set(panel, SHOWN, 'yes');
  if (!seen(panel)) undo.set(panel, SHOWN, 'full');
}
function hide(undo: Undo, panel: Element): void {
  if (seen(panel)) undo.set(panel, SHOWN, 'no');
}

type Plan = { controls: Control[]; /** One per state after the first. */ states: (() => void)[]; /** Where each control leads, from each state. */ moves: (control: number, from: number) => number };

/** What the page declares, as states to look at. */
function plans(page: Page, undo: Undo): Plan[] {
  const out: Plan[] = [];
  const byId = (el: Element): Element | undefined => {
    const id = el.getAttribute('aria-controls')?.trim().split(/\s+/)[0];
    const to = id ? (el.getRootNode() as Document | ShadowRoot).getElementById?.(id) : null;
    // An empty one is filled by a script when it opens: what would be in it is not known.
    const filled = to && (/\S/.test(to.textContent ?? '') || to.querySelector('img,svg,video,canvas'));
    return filled && page.near(to) && !to.contains(el) && !el.contains(to) ? to : undefined;
  };
  const taken = new Set<Element>();
  // `<details>`: each one for itself; of those that share a `name` one is open at most.
  const rows = new Map<unknown, { el: HTMLDetailsElement; summary: Element }[]>();
  for (const { el } of page.items) {
    const summary = el.localName === 'details' ? [...el.children].find((c) => c.localName === 'summary') : undefined;
    if (!summary || !seen(summary)) continue;
    const key = el.getAttribute('name') || el;
    rows.set(key, [...(rows.get(key) ?? []), { el: el as HTMLDetailsElement, summary }]);
  }
  for (const all of rows.values()) {
    const row = all.slice(0, STATES_MAX - 1);
    const open = row.findIndex((d) => d.el.open);
    /** Which one is open in each state; -1: none. */
    const stands = [open, ...[-1, ...row.keys()].filter((i) => i !== open)];
    out.push({
      controls: row.map((d) => controlOf(d.summary, 'toggle')),
      states: stands.slice(1).map((i) => () => {
        if (open >= 0) undo.set(row[open]!.el, SHOWN, 'closed');
        if (i >= 0) undo.set(row[i]!.el, SHOWN, 'open');
      }),
      moves: (c, from) => stands.indexOf(stands[from] === c ? -1 : c),
    });
    for (const d of row) taken.add(d.summary);
  }
  const lists = new Set(page.items.flatMap(({ el }) => (el.getAttribute('role') === 'tab' ? (el.closest('[role="tablist"]') ?? []) : [])));
  for (const list of lists) {
    const tabs = [...list.querySelectorAll('[role="tab"]')].filter((t) => t.closest('[role="tablist"]') === list && seen(t)).slice(0, STATES_MAX);
    const panels = tabs.map(byId);
    const on = tabs.findIndex((t, i) => t.getAttribute('aria-selected') === 'true' && panels[i] && seen(panels[i]));
    if (tabs.length < 2 || on < 0) continue;
    const known = tabs.map((_t, i) => i).filter((i) => panels[i]);
    if (known.length < 2 || new Set(known.map((i) => panels[i])).size < known.length) continue;
    const order = [on, ...known.filter((i) => i !== on)];
    out.push({
      controls: order.map((i) => controlOf(tabs[i]!, 'tab')),
      states: order.slice(1).map((i) => () => {
        exchange(undo, tabs[on]!, tabs[i]!, tabs);
        exchange(undo, panels[on]!, panels[i]!, known.map((k) => panels[k]!));
        hide(undo, panels[on]!);
        show(undo, panels[i]!);
      }),
      moves: (c) => c,
    });
    for (const t of tabs) taken.add(t);
  }
  for (const { el } of page.items) {
    if (taken.has(el) || !el.hasAttribute('aria-expanded') || !/^(button|a|div|span)$/.test(el.localName) || el.hasAttribute('href')) continue;
    const panel = byId(el);
    if (!panel || !seen(el)) continue;
    out.push({
      controls: [controlOf(el, 'toggle')],
      states: [() => {
        const open = seen(panel);
        undo.set(el, 'aria-expanded', String(!open));
        if (open) hide(undo, panel);
        else show(undo, panel);
      }],
      moves: (_c, from) => 1 - from,
    });
  }
  return out.slice(0, TRIES_MAX);
}

function look(page: Page): Explored {
  const found: Explored = { groups: [], skipped: new Map() };
  const undo = new Undo();
  const end = now() + DECLARED_MS;
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(SHEET);
  const before = document.adoptedStyleSheets;
  document.adoptedStyleSheets = [...before, sheet];
  let held = 0;
  try {
    for (const plan of plans(page, undo)) {
      if (now() > end) break;
      const first: Stop = { state: { changes: new Map(), news: [] }, at: new Map(), times: new Map(), ran: 0, pieces: [], inner: [] };
      const g: Group = { stops: [first], moves: new Map(), keys: new Set(), loop: plan.states.length === 1 };
      for (const enter of plan.states) {
        try {
          enter();
          page.look([document.body]);
          const state = page.state();
          const pieces: Piece[] = [];
          for (const n of state.news) {
            const got = seize(n);
            if (!got) continue;
            if (got === 'large' || (held += got.count) > PIECES_MAX) break;
            const space = n.flow && !n.instead ? page.spaceAround(n, state.news) : undefined;
            pieces.push({ ...got, ...(space ? { space } : {}) });
          }
          g.stops.push({ ...first, state, at: positionOf(state), pieces });
        } finally {
          undo.back();
        }
      }
      // A state that looks like the first one means the page shows this some other way.
      if (g.stops.slice(1).some((s) => !s.at.size)) continue;
      plan.controls.forEach((c, i) => g.moves.set(c, new Map(g.stops.map((_s, from) => [from, plan.moves(i, from)]))));
      found.groups.push(g);
    }
  } finally {
    undo.back();
    document.adoptedStyleSheets = before;
  }
  return found;
}

/** The capture with what the page declares, or nothing when it declares nothing. `whole`: the page, not one element of it. */
export async function declaredClicks(data: CaptureData, made: ReadonlyMap<Element, SnapElement>, whole: boolean, ask: (url: string) => Promise<ImageAnswer>): Promise<CaptureData | undefined> {
  const page = new Page(made, whole ? data.body : ((data.body.children[0] as SnapElement | undefined) ?? data.body));
  if (!page.items.length) return undefined;
  if (!whole) {
    const links = linksOf(page, made, new Spots()).filter((l) => l.url !== undefined);
    return links.length ? { ...data, clicks: { switches: [], added: [], base: {}, images: [], controls: [], links, skipped: [] } } : undefined;
  }
  const got = await buildClicks(page, look(page), made, ask);
  if (!got) return undefined;
  const fonts = joinFonts(data.fonts, got.fonts);
  return { ...data, ...(fonts ? { fonts } : {}), clicks: got.clicks };
}
