// What v26 motion needs from the exported markup: layer ids that CSS and the script look for, marks on inner parts, and
// clipping that does not get in the way of scroll timelines. Exports without v26 motion never get here.
import { ANIMATION_PRESETS, type AnyNode, type KeyframesDef, type LakarDocument } from '@lakar/schema';
import { animationNeeds, motionSpecs, usesRichMotion, type CssDecl, type MotionNeeds } from '@lakar/render';
import type { CodeElement } from './tree.js';

export type MotionContext = {
  needs: (n: AnyNode) => MotionNeeds | undefined;
  /** Layers that need an id although they are not animated: hover sources and pointer areas. */
  ids: ReadonlySet<string>;
  /** Clip with `overflow: clip`. `hidden` makes a scroll container, and a view timeline would follow that one. */
  clip: boolean;
};

const keyframesOf = (doc: LakarDocument) => doc.keyframes as Readonly<Record<string, KeyframesDef>> | undefined;
const childrenOf = (n: AnyNode): readonly AnyNode[] => ('children' in n ? ((n as { children?: readonly AnyNode[] }).children ?? []) : []);

export const isRich = (doc: LakarDocument, node: AnyNode): boolean => usesRichMotion(node, keyframesOf(doc), ANIMATION_PRESETS);

/** Ids of the layers whose hover starts an animation further down, plus the root when it is the area of a pointer. */
function sourceIds(root: AnyNode): Set<string> {
  const ids = new Set<string>();
  const walk = (n: AnyNode, above: readonly string[]) => {
    for (const a of n.animations ?? []) {
      const up = a.trigger === 'hover' ? (a.hoverUp ?? 0) : 0;
      if (up > 0 && above.length) ids.add(above[Math.min(up, above.length) - 1]!);
      if (a.trigger === 'pointer' && a.pointer?.area === 'board') ids.add(root.id);
    }
    const next = [n.id, ...above];
    for (const c of childrenOf(n)) walk(c, next);
  };
  walk(root, []);
  return ids;
}

/** Ids of the layers that have animations, in document order. */
export const animatedIds = (n: AnyNode): string[] => [...(n.animations?.length ? [n.id] : []), ...childrenOf(n).flatMap(animatedIds)];

/** Whether a hover animation in `n` starts from a layer above `n`. */
export const hoversOutside = (n: AnyNode, depth = 0): boolean =>
  (n.animations ?? []).some((a) => a.trigger === 'hover' && (a.hoverUp ?? 0) > depth) || childrenOf(n).some((c) => hoversOutside(c, depth + 1));

/** Context for exporting `root`, or undefined when it has no v26 motion. `like`: a component of an export that has. */
export function motionContext(doc: LakarDocument, root: AnyNode, like?: Pick<MotionContext, 'clip'>): MotionContext | undefined {
  if (!like && !isRich(doc, root)) return undefined;
  return {
    needs: (n) => (n.animations?.length ? animationNeeds(n, keyframesOf(doc), ANIMATION_PRESETS) : undefined),
    ids: sourceIds(root),
    clip: like?.clip ?? motionSpecs(root, keyframesOf(doc), ANIMATION_PRESETS).some((s) => s.type === 'scroll' && s.source === 'view'),
  };
}

/** Finish one element for motion: its id, its clipping, and the animations that tell it apart from other instances. */
export function prepareMotion(m: MotionContext, e: CodeElement, n: AnyNode): void {
  if ((n.animations?.length || m.ids.has(n.id)) && !e.attrs.some(([k]) => k === 'data-lakar-id')) e.attrs.push(['data-lakar-id', n.id]);
  if (n.animations?.length) e.motion = JSON.stringify(n.animations);
  if (!m.clip || !e.decls.some(([p, v]) => p === 'overflow' && v === 'hidden')) return;
  const has = (prop: string) => e.decls.some(([p]) => p === prop);
  e.decls = [
    ...e.decls.map(([p, v]): CssDecl => (p === 'overflow' && v === 'hidden' ? [p, 'clip'] : [p, v])),
    // A scroll container may shrink below its content in a flex parent; `clip` has to be told.
    ...(has('min-width') ? [] : [['min-width', '0'] as CssDecl]),
    ...(has('min-height') ? [] : [['min-height', '0'] as CssDecl]),
  ];
}
