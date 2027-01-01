// Smart-animate prototype: pencocokan name-path murni datang dari @lakar/schema; di sini hanya pengukuran DOM
// dan tween WAAPI. Layout akhir tidak diubah; animasi adalah presentasi temporal dan dibersihkan browser.
import { matchPrototypeLayers, type PrototypeLayerMatch } from '@lakar/schema';
import { animateEl, prototypeEasing, transitionDuration } from './prototypeTransitions';
import type { Transition } from '@lakar/schema';

const reduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const esc = (id: string) => (typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(id) : id.replace(/"/g, '\\"'));

function boardShadow(stage: HTMLElement, boardId: string): ShadowRoot | undefined {
  return stage.querySelector<HTMLElement>(`.present-board[data-board-id="${esc(boardId)}"] .present-host`)?.shadowRoot ?? undefined;
}
function nodeAt(shadow: ShadowRoot | undefined, id: string): HTMLElement | undefined {
  return shadow?.querySelector<HTMLElement>(`[data-lakar-id="${esc(id)}"]`) ?? undefined;
}

/** Keyframes tween properti paint sederhana bila computed style berbeda dan representasinya compatible. */
function paintKeyframes(fromEl: HTMLElement, toEl: HTMLElement): PropertyIndexedKeyframes {
  const a = fromEl.ownerDocument.defaultView?.getComputedStyle(fromEl);
  const b = toEl.ownerDocument.defaultView?.getComputedStyle(toEl);
  const out: Record<string, string[]> = {};
  if (!a || !b) return out;
  for (const prop of ['opacity', 'backgroundColor', 'color', 'borderRadius', 'boxShadow'] as const) {
    if (a[prop] !== b[prop]) out[prop] = [a[prop], b[prop]];
  }
  return out;
}

/**
 * Jalankan tween untuk satu pasangan layer. Rect dipakai untuk FLIP position/size; di jsdom rect nol sehingga
 * hanya paint/opacity yang bergerak, tetapi perilaku tetap deterministik dan aman.
 */
function tweenPair(match: PrototypeLayerMatch, fromShadow: ShadowRoot | undefined, toShadow: ShadowRoot | undefined, duration: number, easing: string): boolean {
  const fromEl = nodeAt(fromShadow, match.from.id);
  const toEl = nodeAt(toShadow, match.to.id);
  if (!fromEl || !toEl) return false;
  const a = fromEl.getBoundingClientRect();
  const b = toEl.getBoundingClientRect();
  const dx = a.left - b.left;
  const dy = a.top - b.top;
  const sx = b.width ? a.width / b.width : 1;
  const sy = b.height ? a.height / b.height : 1;
  const keyframes: Keyframe[] = [{ transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`, transformOrigin: '0 0' }, { transform: 'translate(0px, 0px) scale(1, 1)', transformOrigin: '0 0' }];
  const paint = paintKeyframes(fromEl, toEl);
  for (const [k, v] of Object.entries(paint)) {
    (keyframes[0] as Record<string, unknown>)[k] = (v as unknown[])[0];
    (keyframes[1] as Record<string, unknown>)[k] = (v as unknown[])[1];
  }
  return animateEl(toEl, keyframes, { duration, easing }) !== undefined;
}

/** Smart animate dua board yang sudah ter-mount. Mengembalikan true bila minimal satu tween layer dibuat. */
export function runSmartAnimate(stage: HTMLElement, fromBoard: unknown, toBoard: unknown, fromId: string, toId: string, transition: Transition | undefined): boolean {
  if (reduced()) return false;
  const duration = reduced() ? Math.min(120, transitionDuration(transition)) : transitionDuration(transition);
  const easing = prototypeEasing(transition?.easing);
  const matching = matchPrototypeLayers(fromBoard as never, toBoard as never);
  const fromShadow = boardShadow(stage, fromId);
  const toShadow = boardShadow(stage, toId);
  let count = 0;
  for (const match of matching.matches) if (tweenPair(match, fromShadow, toShadow, duration, easing)) count++;
  // Unmatched tidak morph: outgoing fade out, incoming fade in.
  for (const item of matching.unmatchedFrom) animateEl(nodeAt(fromShadow, item.id), [{ opacity: 1 }, { opacity: 0 }], { duration, easing });
  for (const item of matching.unmatchedTo) animateEl(nodeAt(toShadow, item.id), [{ opacity: 0 }, { opacity: 1 }], { duration, easing });
  return count > 0;
}
