// Some sites never scroll the document: `<main style="height: 100vh; overflow: auto">` does. Read as it stands, such a
// page ends at the bottom of the window. For the reading that element and everything around it grow to their content, so
// the document scrolls instead and the rest of the reader needs no second way of scrolling.
const MARK = 'data-lakar-roll';
/** How much of the window the element covers at least; a smaller one is a part of the page, such as a list or a chat. */
const WIDE = 0.6, TALL = 0.6;
/** Less to scroll than this, in px, is not worth changing the page for. */
const MORE = 40;
const SIZES = ['height', 'min-height'] as const;

const area = (el: Element) => {
  const r = el.getBoundingClientRect();
  return Math.max(0, Math.min(r.right, innerWidth) - Math.max(r.left, 0)) * Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0));
};

/** The element that scrolls in place of the document. */
export function pageScroller(): HTMLElement | undefined {
  const doc = document.documentElement;
  if (!document.body || doc.scrollHeight > innerHeight + MORE) return undefined;
  let best: HTMLElement | undefined;
  for (const el of document.body.querySelectorAll<HTMLElement>('*')) {
    if (!(el instanceof HTMLElement) || el.scrollHeight <= el.clientHeight + MORE || el.clientHeight < innerHeight * TALL || el.clientWidth < innerWidth * WIDE) continue;
    const cs = getComputedStyle(el);
    if (!/^(auto|scroll)$/.test(cs.overflowY) || cs.visibility === 'hidden' || el.localName === 'textarea') continue;
    if (!best || area(el) > area(best)) best = el;
  }
  return best;
}

/** Sizes in percent have nothing to be a part of once the height around them follows the content. */
function inPercent(root: Element): { el: HTMLElement; height: number; of: Partial<Record<(typeof SIZES)[number], number>> }[] {
  const found: ReturnType<typeof inPercent> = [];
  for (const el of root.querySelectorAll<HTMLElement>('*')) {
    if (!(el instanceof HTMLElement) || !el.parentElement) continue;
    const map = el.computedStyleMap();
    const of: Partial<Record<(typeof SIZES)[number], number>> = {};
    for (const p of SIZES) {
      const v = map.get(p);
      if (v instanceof CSSUnitValue && v.unit === 'percent') of[p] = v.value / 100;
    }
    if (!Object.keys(of).length) continue;
    const around = getComputedStyle(el.parentElement);
    const inner = el.parentElement.clientHeight - Number.parseFloat(around.paddingTop) - Number.parseFloat(around.paddingBottom);
    for (const p of SIZES) if (of[p] !== undefined) of[p] *= inner;
    found.push({ el, height: el.offsetHeight, of });
  }
  return found;
}

/**
 * Let the document scroll what one element scrolls now. Returns the undo function, which also brings the element back to
 * where it was scrolled to. Without such an element, or when growing does not show its content, nothing changes.
 */
export function unroll(): () => void {
  const el = pageScroller();
  if (!el) return () => undefined;
  const at = { left: el.scrollLeft, top: el.scrollTop };
  const want = el.scrollHeight;
  const sized = inPercent(el);
  const sheet = new CSSStyleSheet();
  const marked: Element[] = [];
  // By attribute and sheet: the elements' own `style` stays the page's.
  const mark = (e: Element, css: string) => {
    e.setAttribute(MARK, String(marked.length));
    sheet.insertRule(`[${MARK}="${marked.length}"]{${css}}`);
    marked.push(e);
  };
  for (let e: HTMLElement | null = el; e; e = e.parentElement) {
    const cs = getComputedStyle(e);
    const sideways = cs.overflowX === 'visible' ? 'visible' : 'clip';
    // Never less than it was: what stands next to it was laid out for that height.
    let css = `height:auto!important;max-height:none!important;min-height:${e.getBoundingClientRect().height}px!important;overflow:${sideways} visible!important;contain:none!important;`;
    if (cs.position === 'fixed') css += 'position:absolute!important;';
    if (/^(fixed|absolute)$/.test(cs.position)) css += 'bottom:auto!important;';
    mark(e, css);
  }
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  // From the outside in: a fixed container may already give what is inside its size back.
  for (const { el: e, height, of } of sized) {
    if (Math.abs(e.offsetHeight - height) < 1) continue;
    mark(e, SIZES.map((p) => (of[p] === undefined ? '' : `${p}:${Math.min(of[p], height)}px!important;`)).join(''));
  }
  const undo = () => {
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter((s) => s !== sheet);
    for (const e of marked) e.removeAttribute(MARK);
    el.scrollTo({ ...at, behavior: 'instant' });
  };
  // Half of it is enough to be better off: content may be laid out a little shorter than before.
  if (document.documentElement.scrollHeight < Math.max(innerHeight + MORE, want / 2)) {
    undo();
    return () => undefined;
  }
  return undo;
}
