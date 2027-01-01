// v18 prototype transition presets for Present: WAAPI, no runtime/layout mutation. Typed v17 easing
// is compiled to a WAAPI string; legacy v13 strings pass through as is for compatibility.
import type { Transition } from '@lakar/schema';

export const DEFAULT_TRANSITION_MS = 300;

export function prototypeEasing(e: Transition['easing'] | undefined, fallback = 'cubic-bezier(0.42,0,0.58,1)'): string {
  if (e === undefined) return fallback;
  if (typeof e === 'string') {
    const named: Record<string, string> = {
      linear: 'linear', easeIn: 'cubic-bezier(0.42,0,1,1)', easeOut: 'cubic-bezier(0,0,0.58,1)', easeInOut: 'cubic-bezier(0.42,0,0.58,1)',
      easeInBack: 'cubic-bezier(0.36,0,0.66,-0.56)', easeOutBack: 'cubic-bezier(0.34,1.56,0.64,1)', easeInOutBack: 'cubic-bezier(0.68,-0.6,0.32,1.6)',
    };
    return named[e] ?? e;
  }
  if ('cubicBezier' in e) return `cubic-bezier(${e.cubicBezier.join(',')})`;
  return `steps(${e.steps}${e.position ? `,jump-${e.position}` : ''})`;
}

export const transitionDuration = (t: Transition | undefined): number => Math.max(1, t?.durationMs ?? DEFAULT_TRANSITION_MS);
export const transitionDirection = (t: Transition | undefined): 'left' | 'right' | 'up' | 'down' => t?.direction ?? 'left';

/** Start/end offset of one screen. Direction = motion direction: left means the screen moves left. */
export function directionVector(direction: 'left' | 'right' | 'up' | 'down'): { x: number; y: number } {
  if (direction === 'left') return { x: -1, y: 0 };
  if (direction === 'right') return { x: 1, y: 0 };
  if (direction === 'up') return { x: 0, y: -1 };
  return { x: 0, y: 1 };
}

const reduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

// Prototype animations still filling both must be cancelled when the same layer/host starts the next quick navigation;
// do not use getAnimations() since that would also cancel the document's own v17 layer animations.
const ACTIVE = new WeakMap<Element, Set<Animation>>();

/** Run one WAAPI when available; jsdom/old browser fallback = a timeout with the same duration. */
export function animateEl(el: Element | null | undefined, keyframes: Keyframe[] | PropertyIndexedKeyframes, options: KeyframeAnimationOptions): Animation | undefined {
  if (!el || typeof el.animate !== 'function') return undefined;
  try {
    for (const old of ACTIVE.get(el) ?? []) old.cancel();
    const animation = el.animate(keyframes, { fill: 'both', ...options });
    let set = ACTIVE.get(el);
    if (!set) ACTIVE.set(el, (set = new Set()));
    set.add(animation);
    const drop = () => set.delete(animation);
    animation.finished.then(drop, drop);
    return animation;
  } catch {
    return undefined;
  }
}

export function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function transitionPreset(kind: Transition['kind'], direction: 'left' | 'right' | 'up' | 'down'): {
  incoming: Keyframe[];
  outgoing: Keyframe[];
  incomingZ: number;
  outgoingZ: number;
} {
  const v = directionVector(direction);
  const inOffset = `translate(${-v.x * 100}%, ${-v.y * 100}%)`;
  const outOffset = `translate(${v.x * 100}%, ${v.y * 100}%)`;
  const identity = 'translate(0%, 0%)';
  const fadeIn: Keyframe[] = [{ opacity: 0 }, { opacity: 1 }];
  const fadeOut: Keyframe[] = [{ opacity: 1 }, { opacity: 0 }];
  const still: Keyframe[] = [{ opacity: 1 }, { opacity: 1 }];
  switch (kind) {
    case 'dissolve':
      return { incoming: fadeIn, outgoing: fadeOut, incomingZ: 2, outgoingZ: 1 };
    case 'moveIn':
      return { incoming: [{ transform: inOffset }, { transform: identity }], outgoing: still, incomingZ: 2, outgoingZ: 1 };
    case 'moveOut':
      return { incoming: still, outgoing: [{ transform: identity }, { transform: outOffset }], incomingZ: 1, outgoingZ: 2 };
    case 'push':
      return { incoming: [{ transform: inOffset }, { transform: identity }], outgoing: [{ transform: identity }, { transform: outOffset }], incomingZ: 2, outgoingZ: 1 };
    case 'slideOut':
      return { incoming: [{ opacity: 0.6 }, { opacity: 1 }], outgoing: [{ transform: identity, opacity: 1 }, { transform: outOffset, opacity: 1 }], incomingZ: 1, outgoingZ: 2 };
    case 'slide':
    case 'slideIn':
      return { incoming: [{ transform: inOffset, opacity: 1 }, { transform: identity, opacity: 1 }], outgoing: [{ opacity: 1 }, { opacity: 0.6 }], incomingZ: 2, outgoingZ: 1 };
    case 'smartAnimate':
    case 'instant':
    default:
      return { incoming: still, outgoing: fadeOut, incomingZ: 2, outgoingZ: 1 };
  }
}

/** Apply the preset to two board hosts. Reduced motion downgrades position moves to a crossfade. */
export function runTransitionPreset(incoming: Element | undefined, outgoing: Element | undefined, transition: Transition | undefined): number {
  const kind = transition?.kind ?? 'instant';
  if (kind === 'instant') return 0;
  const duration = reduced() ? Math.min(120, transitionDuration(transition)) : transitionDuration(transition);
  const ease = prototypeEasing(transition?.easing);
  let preset = transitionPreset(kind, transitionDirection(transition));
  if (reduced()) preset = { incoming: [{ opacity: 0 }, { opacity: 1 }], outgoing: [{ opacity: 1 }, { opacity: 0 }], incomingZ: 2, outgoingZ: 1 };
  // The outer board uses a centering+scale transform; the tween runs on its inner host so the base transform
  // is not overwritten by WAAPI keyframes. z-index stays on the outer board.
  const inTween = incoming?.querySelector('.present-host') ?? incoming;
  const outTween = outgoing?.querySelector('.present-host') ?? outgoing;
  if (incoming instanceof HTMLElement) incoming.style.zIndex = String(preset.incomingZ);
  if (outgoing instanceof HTMLElement) outgoing.style.zIndex = String(preset.outgoingZ);
  animateEl(inTween, preset.incoming, { duration, easing: ease });
  animateEl(outTween, preset.outgoing, { duration, easing: ease });
  return duration;
}
