/// <reference lib="dom" />
// Clicks and switches of an exported board (v27). Exported code carries the text of this file behind the text of
// `switch-driver.ts` (scripts/gen-motion-runtime.mjs), so the import below is the only one it may have.
import { startSwitches, type SwitchSpec } from './switch-driver.js';

/** What a click on a layer does. `none`: nothing, and the layers around it do not get the click either. */
export type ClickAction =
  | { readonly kind: 'setSwitch'; readonly switchId: string; readonly to?: string | undefined; readonly step?: 'next' | 'previous' | undefined }
  | { readonly kind: 'scrollTo'; readonly nodeId: string }
  | { readonly kind: 'openLink'; readonly url: string }
  | { readonly kind: 'none' };

/** Elements the browser or the page already made interactive. */
const INTERACTIVE = 'a[href], button, input, select, textarea, summary, label, [contenteditable], [role], [tabindex]';

/**
 * Make an exported board respond: `clicks` holds what each layer does, by its `data-lakar-id`. The innermost layer with
 * an action answers a click, and the keyboard reaches every layer with one. Returns how to stop.
 */
export function startStates(board: HTMLElement | null, switches: readonly SwitchSpec[], clicks: Readonly<Record<string, ClickAction>>): () => void {
  if (!board) return () => {};
  const driver = startSwitches(board, switches);
  const actions = new Map(Object.entries(clicks));

  /** Copies of a component share their ids, so the closest layer around the clicked one is meant. */
  const scrollTarget = (from: Element, id: string): Element | null => {
    const selector = `[data-lakar-anchor~="${id}"]`;
    for (let el: Element | null = from; el; el = el === board ? null : el.parentElement) {
      const hit = el.matches(selector) ? el : el.querySelector(selector);
      if (hit) return hit;
    }
    return null;
  };
  const scrollTo = (target: Element) => {
    const win = board.ownerDocument.defaultView;
    const html = board.ownerDocument.documentElement;
    // A hidden layer has no place to scroll to.
    if (!win || !target.getClientRects().length) return;
    let page: Element | null = board.parentElement;
    while (page && !(/auto|scroll/.test(win.getComputedStyle(page).overflowY) && page.scrollHeight > page.clientHeight)) page = page.parentElement;
    // The window scrolls what <html> would, and what <body> would as long as <html> leaves its overflow alone.
    const whole = page === html || (page === board.ownerDocument.body && win.getComputedStyle(html).overflowY === 'visible');
    const area = page && !whole ? page : undefined;
    const top = target.getBoundingClientRect().top - (area ? area.getBoundingClientRect().top + area.clientTop : 0);
    const reduced = typeof win.matchMedia === 'function' && win.matchMedia('(prefers-reduced-motion: reduce)').matches;
    (area ?? win).scrollBy({ top, behavior: reduced ? 'instant' : 'smooth' });
  };

  const onClick = (e: MouseEvent) => {
    if (e.defaultPrevented) return;
    for (let el = e.target as Element | null; el; el = el === board ? null : el.parentElement) {
      const action = actions.get(el.getAttribute('data-lakar-id') ?? '');
      if (!action) continue;
      if (action.kind === 'none') return;
      if (action.kind === 'openLink') board.ownerDocument.defaultView?.open(action.url, '_blank', 'noopener');
      else if (action.kind === 'scrollTo') {
        const target = scrollTarget(el, action.nodeId);
        if (target) scrollTo(target);
      } else if (action.step !== undefined) driver.step(action.switchId, action.step);
      else if (action.to !== undefined) driver.set(action.switchId, action.to);
      return;
    }
  };

  /** Layers that got a role, a place in the tab order and a cursor here, with how to take them away. */
  const reached = new Map<Element, () => void>();
  for (const el of board.querySelectorAll<HTMLElement>('[data-lakar-id]')) {
    const action = actions.get(el.getAttribute('data-lakar-id')!);
    if (!action || action.kind === 'none' || el.matches(INTERACTIVE)) continue;
    const cursor = el.style.cursor;
    el.setAttribute('role', 'button');
    el.setAttribute('tabindex', '0');
    if (!cursor) el.style.cursor = 'pointer';
    reached.set(el, () => {
      el.removeAttribute('role');
      el.removeAttribute('tabindex');
      if (!cursor) el.style.removeProperty('cursor');
      if (!el.getAttribute('style')) el.removeAttribute('style');
    });
  }
  const onKey = (e: KeyboardEvent) => {
    if (e.defaultPrevented || e.repeat || (e.key !== 'Enter' && e.key !== ' ') || !reached.has(e.target as Element)) return;
    // Space would scroll the page.
    e.preventDefault();
    (e.target as HTMLElement).click();
  };
  board.addEventListener('click', onClick);
  board.addEventListener('keydown', onKey);
  return () => {
    board.removeEventListener('click', onClick);
    board.removeEventListener('keydown', onKey);
    reached.forEach((undo) => undo());
    driver.stop();
  };
}
