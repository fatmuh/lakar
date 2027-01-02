// What v26 motion and v27 switches need from the exported markup: layer ids that CSS and the scripts look for, marks on
// inner parts, and clipping that does not get in the way of scroll timelines. Exports without them never get here.
import { ANIMATION_PRESETS, type AnyNode, type KeyframesDef, type LakarDocument } from '@lakar/schema';
import { animationNeeds, motionSpecs, usesRichMotion, type CssDecl, type MotionNeeds } from '@lakar/render';
import { anchorAttr, everySwitch, looksFor, looksHere, statesContext, switchesOf, type StatesContext } from './states.js';
import type { CodeElement, StoredIndex } from './tree.js';

export type MotionContext = {
  needs: (n: AnyNode) => MotionNeeds | undefined;
  /** Layers that need an id although they are not animated: hover sources and pointer areas. */
  ids: ReadonlySet<string>;
  /** Clip with `overflow: clip`. `hidden` makes a scroll container, and a view timeline would follow that one. */
  clip: boolean;
  /** Set when a board of the document has switches. */
  states?: StatesContext | undefined;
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

/** Ids of the layers that have animations, looks per state or a click, in document order. */
export const livelyIds = (n: AnyNode, m: MotionContext): string[] => [
  ...(n.animations?.length || looksHere(n, m.states?.switches).length || m.states?.clicks.has(n.id) ? [n.id] : []),
  ...childrenOf(n).flatMap((c) => livelyIds(c, m)),
];

/** Whether a hover animation in `n` starts from a layer above `n`. */
export const hoversOutside = (n: AnyNode, depth = 0): boolean =>
  (n.animations ?? []).some((a) => a.trigger === 'hover' && (a.hoverUp ?? 0) > depth) || childrenOf(n).some((c) => hoversOutside(c, depth + 1));

/**
 * Context for exporting `root`, or undefined when it has no v26 motion and no board of the document has switches. `like`: a
 * component of an export with a context; `stored`: the document's layers, for the exported layer itself.
 */
export function motionContext(doc: LakarDocument, root: AnyNode, like?: Pick<MotionContext, 'clip' | 'states'>, stored?: StoredIndex): MotionContext | undefined {
  const every = like ? (like.states?.every ?? []) : everySwitch(doc);
  const switches = like ? like.states?.switches : switchesOf(root);
  if (!like && !every.length && !isRich(doc, root)) return undefined;
  const states = every.length ? statesContext(doc, root, switches ?? [], every, stored) : undefined;
  return {
    needs: (n) => {
      const looks = looksFor(n, states);
      return n.animations?.length || looks.length ? animationNeeds({ ...n, stateStyles: looks } as AnyNode, keyframesOf(doc), ANIMATION_PRESETS) : undefined;
    },
    // The rules of a board with switches are tied to its id.
    ids: new Set([...sourceIds(root), ...(!like && switches ? [root.id] : [])]),
    clip: like?.clip ?? motionSpecs(root, keyframesOf(doc), ANIMATION_PRESETS).some((s) => s.type === 'scroll' && s.source === 'view'),
    ...(states ? { states } : {}),
  };
}

/** CSS properties a look writes, or combines with the layer's own value. */
const LOOK_PROPS = /^(opacity|filter|box-shadow|background|color|border|clip-path|transform|translate|rotate|scale|letter-spacing|pointer-events)/;
const SIZE_PROPS = /^(width|height|flex|align-self|(min|max)-(width|height))/;

/**
 * Finish one element for motion: its id, its clipping, and what tells it apart from other instances (animations, looks per
 * state, its click). `parent` = layout of the parent.
 */
export function prepareMotion(m: MotionContext, e: CodeElement, n: AnyNode, parent?: string): void {
  const looks = looksFor(n, m.states);
  const click = m.states?.clicks.get(n.id);
  if ((n.animations?.length || looks.length || click || m.ids.has(n.id)) && !e.attrs.some(([k]) => k === 'data-lakar-id')) e.attrs.push(['data-lakar-id', n.id]);
  if (n.animations?.length) e.motion = JSON.stringify(n.animations);
  if (looks.length || click) {
    // The CSS of a look is worked out from the layer's own values, so a copy shares it only when those are the same too.
    const sized = looks.some((l) => l.props?.width !== undefined || l.props?.height !== undefined);
    const own = looks.length ? e.decls.filter(([p]) => LOOK_PROPS.test(p) || (sized && SIZE_PROPS.test(p))) : [];
    e.motion = JSON.stringify([n.animations ?? [], looks, click ?? null, own, sized ? (parent ?? null) : null]);
  }
  const anchor = m.states && anchorAttr(m.states, n.id);
  if (anchor) e.attrs.push(anchor);
  if (!m.clip || !e.decls.some(([p, v]) => p === 'overflow' && v === 'hidden')) return;
  const has = (prop: string) => e.decls.some(([p]) => p === prop);
  e.decls = [
    ...e.decls.map(([p, v]): CssDecl => (p === 'overflow' && v === 'hidden' ? [p, 'clip'] : [p, v])),
    // A scroll container may shrink below its content in a flex parent; `clip` has to be told.
    ...(has('min-width') ? [] : [['min-width', '0'] as CssDecl]),
    ...(has('min-height') ? [] : [['min-height', '0'] as CssDecl]),
  ];
}
