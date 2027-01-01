// Pure evaluator of the `ignoredStyles` feedback (spec-ignored-styles-feedback): update patches are evaluated on the
// FINAL resolved document against the final parent context. The rules are deliberately conservative — only keys that
// are certainly not written by the renderer or forcibly overridden by the layout model. No IO/DOM.
import type { ResolvedDocument } from '@lakar/schema';
import { frameLayout, textWrapMode, type ParentLayout } from './css.js';

export type IgnoredStyleReason =
  | 'container-not-grid'
  | 'container-layout-none'
  | 'container-not-flex'
  | 'negative-gap-grid'
  | 'parent-not-grid'
  | 'absolute-item'
  | 'parent-always-absolute'
  | 'text-wrap-height'
  | 'simple-icon-fill'
  | 'custom-icon-filled';

/** One update property with no visual effect on the final state. */
export type IgnoredStyle = {
  nodeId: string;
  property: string;
  reason: IgnoredStyleReason;
  hint: string;
};

/** Update op patch recorded by core. */
export type UpdatePatchLike = { id: string; patch: Record<string, unknown> };

type NodeLike = {
  id: string;
  type: string;
  children?: NodeLike[];
  layout?: unknown;
  wrap?: unknown;
  width?: unknown;
  [key: string]: unknown;
};

type Hit = { node: NodeLike; parent: NodeLike | null };

/** id → node + parent index of the resolved document (instances already expanded, composite ids indexed too). */
function indexNodes(doc: ResolvedDocument): Map<string, Hit> {
  const out = new Map<string, Hit>();
  const walk = (node: NodeLike, parent: NodeLike | null) => {
    out.set(node.id, { node, parent });
    for (const child of node.children ?? []) walk(child, node);
  };
  for (const page of doc.pages) for (const board of page.children as unknown as NodeLike[]) walk(board, null);
  return out;
}

const parentLayout = (parent: NodeLike | null): ParentLayout | undefined => {
  if (!parent) return undefined;
  if (parent.type === 'board') return 'column';
  if (parent.type === 'frame') return frameLayout(parent);
  return undefined;
};

function hint(property: string, reason: IgnoredStyleReason, layout?: string): string {
  switch (reason) {
    case 'container-not-grid':
      return `${property} ignored: frame layout is "${layout}"; grid templates only apply when layout is "grid"`;
    case 'container-layout-none':
      return `${property} ignored: frame layout is "none"; spacing and alignment only apply when layout is row, column, or grid`;
    case 'container-not-flex':
      return `${property} ignored: wrapping only applies to flex layouts row and column`;
    case 'negative-gap-grid':
      return `${property} ignored: negative gap is only supported in flex row/column layouts; CSS grid gaps cannot be negative`;
    case 'parent-not-grid':
      return `${property} ignored: parent layout is "${layout}"; grid placement only applies to flow children of a grid parent`;
    case 'absolute-item':
      return `${property} ignored: absolute nodes are outside grid placement`;
    case 'parent-always-absolute':
      return `${property} ignored: children of a frame with layout "none" are always positioned absolutely`;
    case 'text-wrap-height':
      return `${property} ignored: wrapping text height is content-driven; set wrap to "fixed" or "auto" to control height`;
    case 'simple-icon-fill':
      return `${property} ignored: simple-icons glyphs are fill-based; strokeWidth and filled only apply to stroke icons`;
    case 'custom-icon-filled':
      return `${property} ignored: custom icons keep the fill of their SVG; filled only applies to lucide icons`;
  }
}

const CONTAINER_FLOW_KEYS = new Set(['gap', 'columnGap', 'rowGap', 'align', 'justify']);
const GRID_TEMPLATE_KEYS = new Set(['gridTemplateColumns', 'gridTemplateRows']);
const GRID_ITEM_KEYS = new Set(['gridColumn', 'gridRow']);

/**
 * Reason why one patch key certainly has no effect on the final `node`, or `undefined` when it has an effect or it is not
 * certain enough. The patch value is only used for value dependent cases (negative gap); removing a key that is
 * unused anyway also counts as no effect.
 */
function ignoredReason(node: NodeLike, parent: NodeLike | null, property: string, value: unknown): { reason: IgnoredStyleReason; layout?: string } | undefined {
  if (node.type === 'frame') {
    const layout = frameLayout(node);
    if (GRID_TEMPLATE_KEYS.has(property) && layout !== 'grid') return { reason: 'container-not-grid', layout };
    if (CONTAINER_FLOW_KEYS.has(property) && layout === 'none') return { reason: 'container-layout-none', layout };
    if (property === 'wrap' && layout !== 'row' && layout !== 'column') return { reason: 'container-not-flex', layout };
    if (property === 'gap' && layout === 'grid' && typeof value === 'number' && value < 0) return { reason: 'negative-gap-grid', layout };
  }

  if (node.type !== 'board') {
    const layout = parentLayout(parent);
    if (GRID_ITEM_KEYS.has(property)) {
      // The renderer treats ALL children of a none parent as absolute, even without a position key.
      if (node.position === 'absolute' || layout === 'none') return { reason: 'absolute-item' };
      if (layout !== 'grid') return { reason: 'parent-not-grid', layout };
    }
    if (property === 'position' && parent?.type === 'frame' && layout === 'none') return { reason: 'parent-always-absolute', layout };
  }

  if (node.type === 'text' && property === 'height' && textWrapMode(node) === 'wrap') return { reason: 'text-wrap-height' };
  if (node.type === 'icon' && node.lib === 'simple-icons' && (property === 'strokeWidth' || property === 'filled')) return { reason: 'simple-icon-fill' };
  if (node.type === 'icon' && node.lib === 'custom' && property === 'filled') return { reason: 'custom-icon-filled' };
  return undefined;
}

/**
 * Computes the update patch properties that certainly have no effect on the final resolved document. Repeated updates are
 * collapsed to one entry per `(nodeId, property)`; nodes already removed/not rendered are conservatively skipped.
 */
export function ignoredStylesForUpdates(doc: ResolvedDocument, updates: readonly UpdatePatchLike[]): IgnoredStyle[] {
  if (!updates.length) return [];
  const index = indexNodes(doc);
  const seen = new Set<string>();
  const out: IgnoredStyle[] = [];
  for (const update of updates) {
    const hit = index.get(update.id);
    if (!hit) continue;
    for (const [property, value] of Object.entries(update.patch)) {
      if (value === undefined) continue;
      const key = `${update.id}\0${property}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const ignored = ignoredReason(hit.node, hit.parent, property, value);
      if (!ignored) continue;
      out.push({ nodeId: update.id, property, reason: ignored.reason, hint: hint(property, ignored.reason, ignored.layout) });
    }
  }
  return out;
}
