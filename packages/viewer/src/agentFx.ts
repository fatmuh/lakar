/// <reference lib="dom" />
// Staggered reveal of new agent nodes on the live board (spec-progressive-live-build, replaces the 12 top node fade-in
// from spec-canvas-agent-effects). Web Animations API directly on elements in the board's shadow root: injects no CSS,
// does not change the document, and only opacity/translate/filter (no layout). Unit selection and the stagger schedule are in
// agentEffects.ts (pure).
import { BUILD_MIN_HEIGHT, buildDelay, buildSweepMs, REVEAL_SHELL_MS, revealSchedule, revealUnits, topmost, unionBox } from './agentEffects';

/** Easing, rise distance, and initial blur (research §2: g-build translateY 14px, Paper cubic-bezier(.16,1,.3,1)). */
export const FADE_EASING = 'cubic-bezier(.16,1,.3,1)';
export const FADE_RISE_PX = 12;
export const FADE_BLUR_PX = 4;

const ID_ATTR = 'data-lakar-id';
const NODE_SELECTOR = (id: string) => `[${ID_ATTR}="${CSS.escape(id)}"]`;

/** Reveal animations still running per board host (finished when a new reveal starts). */
const running = new WeakMap<HTMLElement, Animation[]>();

/** Nearest parent node in the board DOM (an element with `data-lakar-id` above it). */
function domParentId(el: Element): string | undefined {
  return el.parentElement?.closest(`[${ID_ATTR}]`)?.getAttribute(ID_ATTR) ?? undefined;
}

/** Direct child nodes: the nearest elements with an id below `el` (wrappers without an id are skipped). */
function nodeKids(el: Element): Element[] {
  const out: Element[] = [];
  const walk = (p: Element) => {
    for (const c of p.children) {
      if (c.hasAttribute(ID_ATTR)) out.push(c);
      else walk(c);
    }
  };
  walk(el);
  return out;
}

const SKELETON_STYLE = 'data-lakar-skeleton';

/**
 * Install (or remove when `css` is empty) the skeleton placeholder styles in the board's shadow root (spec-skeleton-live-build).
 * One `<style>` element per host, overwritten on each mount; the document and board DOM are not changed.
 */
export function applySkeletonStyle(host: HTMLElement, css: string): void {
  const root = host.shadowRoot;
  if (!root) return;
  let style = root.querySelector<HTMLStyleElement>(`style[${SKELETON_STYLE}]`);
  if (!css) {
    style?.remove();
    return;
  }
  if (!style) {
    style = host.ownerDocument.createElement('style');
    style.setAttribute(SKELETON_STYLE, '');
    root.appendChild(style);
  }
  if (style.textContent !== css) style.textContent = css;
}

/** Ids of the nodes in the DOM of board `host`. */
export const hasNode = (host: HTMLElement, id: string): boolean => !!host.shadowRoot?.querySelector(NODE_SELECTOR(id));

/** Finish reveals still running on board `host` (elements go straight to their final state). */
export function finishReveal(host: HTMLElement): void {
  for (const a of running.get(host) ?? []) {
    try {
      a.finish();
    } catch {
      // The element is detached (board remounted) or the animation is endless: ignore.
    }
  }
  running.delete(host);
}

/** Build line the caller must draw: board relative region (board px) and how long it takes to come down. */
export type BuildSweep = { rect: [number, number, number, number]; ms: number };

/** Element box relative to the host in board px (host zoom scale removed). */
function boxIn(host: HTMLElement, el: Element): [number, number, number, number] {
  const h = host.getBoundingClientRect();
  const r = el.getBoundingClientRect();
  const z = host.offsetWidth > 0 && h.width > 0 ? h.width / host.offsetWidth : 1;
  return [(r.left - h.left) / z, (r.top - h.top) / z, r.width / z, r.height / z];
}

/**
 * Play the staggered reveal for `ids` (new nodes of one or several executes) on board `host` (shadow root from
 * `mountLive`). New roots are split into units (`revealUnits`), units enter in order from the top (document order) with
 * opacity + rise + blur; a split container only fades opacity. A previous reveal on the same board is finished
 * first. Region tall enough → each unit's delay follows the descending build line (spec-agent-scan-build) and the line
 * is returned to be drawn; otherwise delay per index. Reduced motion → no animation.
 */
export function animateReveal(host: HTMLElement, ids: readonly string[], reduced: boolean): BuildSweep | undefined {
  const root = host.shadowRoot;
  if (reduced || !root || !ids.length) return undefined;
  const els = new Map<string, HTMLElement>();
  for (const id of ids) {
    const el = root.querySelector<HTMLElement>(NODE_SELECTOR(id));
    if (el && typeof el.animate === 'function') els.set(id, el);
  }
  if (!els.size) return undefined;
  // Document order (not `created` order): top units enter first.
  const present = [...root.querySelectorAll<HTMLElement>(`[${ID_ATTR}]`)].map((el) => el.getAttribute(ID_ATTR)!).filter((id) => els.has(id));
  const roots = topmost(present, (id) => {
    const el = els.get(id) ?? root.querySelector(NODE_SELECTOR(id));
    return el ? domParentId(el) : undefined;
  }).map((id) => els.get(id)!);
  const sizes = new Map<Element, number>();
  const size = (el: Element) => sizes.get(el) ?? sizes.set(el, el.querySelectorAll(`[${ID_ATTR}]`).length).get(el)!;
  const kidsOf = new Map<Element, Element[]>();
  const kids = (el: Element) => kidsOf.get(el) ?? kidsOf.set(el, nodeKids(el)).get(el)!;
  const { units, shells } = revealUnits<Element>(roots, kids, size);
  finishReveal(host);
  const { step, duration } = revealSchedule(units.length);
  // Measured before the animation starts (final position, without the rise offset).
  const boxes = units.map((el) => boxIn(host, el));
  const region = unionBox(boxes);
  const sweep: BuildSweep | undefined = units.length > 1 && region && region[3] >= BUILD_MIN_HEIGHT ? { rect: region, ms: buildSweepMs(region[3]) } : undefined;
  const delays = boxes.map((b, i) => (sweep ? buildDelay(b, sweep.rect, sweep.ms) : i * step));
  const anims: Animation[] = [];
  for (const { node, first } of shells) {
    const opacity = getComputedStyle(node).opacity || '1';
    anims.push(node.animate([{ opacity: 0 }, { opacity }], { duration: REVEAL_SHELL_MS, easing: FADE_EASING, delay: delays[first] ?? 0, fill: 'backwards' }));
  }
  units.forEach((el, i) => {
    const cs = getComputedStyle(el);
    const opacity = cs.opacity || '1';
    // The node's own filter (e.g. blur/drop-shadow from the document) is not overwritten: no entry blur for that element.
    const ownFilter = cs.filter && cs.filter !== 'none';
    const from: Keyframe = { opacity: 0, translate: `0 ${FADE_RISE_PX}px`, ...(ownFilter ? {} : { filter: `blur(${FADE_BLUR_PX}px)` }) };
    const to: Keyframe = { opacity, translate: '0 0', ...(ownFilter ? {} : { filter: 'blur(0px)' }) };
    anims.push(el.animate([from, to], { duration, easing: FADE_EASING, delay: delays[i]!, fill: 'backwards' }));
  });
  running.set(host, anims);
  return sweep;
}
