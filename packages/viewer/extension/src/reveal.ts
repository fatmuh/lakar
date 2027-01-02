// Parts a page shows only while they are in the window (`whileInView`, a class from an IntersectionObserver). By the time the
// page is read it is back at the top and they are hidden again, so the look they had is put back for the reading.
const PROPS = ['opacity', 'visibility', 'transform', 'translate', 'scale', 'filter'] as const;
type Look = Partial<Record<(typeof PROPS)[number], string>>;
const ELEMENTS_MAX = 20_000;
const HIDDEN_MAX = 3000;
const faint = (cs: CSSStyleDeclaration) => Number(cs.opacity) < 0.05 || cs.visibility === 'hidden';

/** The values an element is on its way to: where its transitions and animations end, or what it has now. */
function goal(el: Element, cs: CSSStyleDeclaration): Look {
  const look: Look = {};
  for (const p of PROPS) look[p] = cs.getPropertyValue(p);
  for (const a of el.getAnimations()) {
    if (a instanceof CSSAnimation || !(a.effect instanceof KeyframeEffect)) continue;
    const last = a.effect.getKeyframes().at(-1);
    for (const p of PROPS) if (typeof last?.[p] === 'string') look[p] = last[p];
  }
  return look;
}

/** Call once before scrolling; `look` after each step, `show` once the page is at the top again. */
export function watchHidden(): { look(): void; show(): () => void } {
  const hidden: Element[] = [];
  for (const el of [...document.body.querySelectorAll('*')].slice(0, ELEMENTS_MAX)) {
    if (hidden.length >= HIDDEN_MAX) break;
    if (el.clientWidth && el.clientHeight && faint(getComputedStyle(el))) hidden.push(el);
  }
  const seen = new Map<Element, Look>();
  return {
    look() {
      for (const el of hidden) {
        const r = el.getBoundingClientRect();
        if (r.bottom <= 0 || r.top >= innerHeight) continue;
        const look = goal(el, getComputedStyle(el));
        if (Number(look.opacity) > 0.05 && look.visibility !== 'hidden') seen.set(el, look);
      }
    },
    show() {
      const undo: (() => void)[] = [];
      for (const [el, look] of seen) {
        if (!(el instanceof HTMLElement || el instanceof SVGElement) || !faint(getComputedStyle(el)) || replaced(el)) continue;
        const before = el.getAttribute('style');
        el.style.setProperty('transition', 'none', 'important');
        for (const p of PROPS) if (look[p] !== undefined) el.style.setProperty(p, look[p], 'important');
        undo.push(() => (before === null ? el.removeAttribute('style') : el.setAttribute('style', before)));
      }
      return () => undo.forEach((f) => f());
    },
  };
}

/** Slides take turns in one place: when another one shows there now, this one is hidden on purpose. */
function replaced(el: Element): boolean {
  const r = el.getBoundingClientRect();
  return [...(el.parentElement?.children ?? [])].slice(0, 60).some((o) => {
    if (o === el || faint(getComputedStyle(o))) return false;
    const b = o.getBoundingClientRect();
    const w = Math.min(r.right, b.right) - Math.max(r.left, b.left);
    const h = Math.min(r.bottom, b.bottom) - Math.max(r.top, b.top);
    return w > 0 && h > 0 && w * h > 0.6 * r.width * r.height;
  });
}
