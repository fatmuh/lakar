// Layers panel row drag (Figma parity): a row is dropped above/below another row (order within that row's parent) or
// in the middle of a container row (becomes its last child). Pure functions over page geometry (`GeoNode` from the canvas):
// produce a `move` op (+ position `update` when changing parent) that Viewer commits as one undo step.
import type { DocOp } from '@lakar/schema';
import { indexGeo, isLockedContainer, isPageRoot, reparentOps, type GeoNode } from './gesture.js';

/** Drop position relative to the target row. */
export type LayerDropZone = 'before' | 'after' | 'inside';

const rnd = (n: number) => Math.round(n);
const isFlow = (n: GeoNode) => n.layout === 'row' || n.layout === 'column' || n.layout === 'grid';
/** Containers that accept children through Layers: boards and ordinary frames (not instances/instance contents). */
export const acceptsChildren = (n: GeoNode): boolean => (n.type === 'board' || n.type === 'frame') && !isLockedContainer(n);
/** Draggable rows: stored nodes (not instance contents with composite addresses). */
export const draggableLayer = (id: string): boolean => !id.includes('/');

/**
 * Drop zone from the pointer position on the row (0 = top edge, 1 = bottom edge): containers have a middle `inside` zone
 * (25–75%), other rows split in two. A board is always `inside` for ordinary nodes (a board cannot be a node's sibling).
 */
export function dropZone(ratio: number, container: boolean): LayerDropZone {
  if (container) return ratio < 0.25 ? 'before' : ratio > 0.75 ? 'after' : 'inside';
  return ratio < 0.5 ? 'before' : 'after';
}

/**
 * Op to drop `dragId` on `targetId` at `zone`. undefined = not allowed (e.g. into itself, into
 * instance contents, a board into a node); [] = same final position (no write).
 */
export function layerDropOps(scene: readonly GeoNode[], dragId: string, targetId: string, zone: LayerDropZone): DocOp[] | undefined {
  const idx = indexGeo(scene as GeoNode[]);
  const n = idx.get(dragId);
  const t = idx.get(targetId);
  if (!n || !t || n.id === t.id || !draggableLayer(n.id) || !draggableLayer(t.id)) return undefined;
  // Page root order (boards and v20 free nodes): move(id, null, final index) among the page children.
  const pageOrder = (): DocOp[] => {
    const from = scene.indexOf(n);
    const to = scene.indexOf(t) + (zone === 'after' ? 1 : 0);
    const final = from < to ? to - 1 : to;
    return final === from ? [] : [{ op: 'move', id: n.id, parentId: null, index: final }];
  };
  if (n.type === 'board') {
    // Boards only at page level: ordered before/after other page roots.
    if (!isPageRoot(t) || zone === 'inside') return undefined;
    return pageOrder();
  }
  // Free node before/after a board: stays at page level (order), does not enter the board.
  if (isPageRoot(n) && isPageRoot(t) && zone !== 'inside') return pageOrder();
  if (isPageRoot(t) && t.type !== 'board' && zone !== 'inside') {
    // Before/after a free node: joins page level. Free node → order; board child → comes out as a free node.
    const ops = reparentOps(n, n.box, { kind: 'page' });
    const index = scene.indexOf(t) + (zone === 'after' ? 1 : 0);
    return ops.map((op) => (op.op === 'move' ? { ...op, index } : op));
  }
  let parent: GeoNode | undefined;
  let index: number | undefined;
  if (zone === 'inside' || t.type === 'board') {
    if (!acceptsChildren(t)) return undefined;
    parent = t;
  } else {
    parent = t.parentId ? idx.get(t.parentId) : undefined;
    if (!parent || !acceptsChildren(parent)) return undefined;
    index = parent.children.indexOf(t) + (zone === 'after' ? 1 : 0);
  }
  for (let p: GeoNode | undefined = parent; p; p = p.parentId ? idx.get(p.parentId) : undefined) if (p.id === n.id) return undefined;
  const same = parent.id === n.parentId;
  if (same) {
    const from = parent.children.indexOf(n);
    const final = index === undefined ? parent.children.length - 1 : from < index ? index - 1 : index;
    return final === from ? [] : [{ op: 'move', id: n.id, parentId: parent.id, index: final }];
  }
  const ops: DocOp[] = [{ op: 'move', id: n.id, parentId: parent.id, ...(index !== undefined ? { index } : {}) }];
  // Parent change: into auto layout → joins the flow; into a 'none' frame/board → absolute at its current visual position.
  if (isFlow(parent)) {
    if (n.absolute) ops.push({ op: 'update', id: n.id, patch: { position: null, x: null, y: null } });
  } else ops.push({ op: 'update', id: n.id, patch: { position: 'absolute', x: rnd(n.box.x - parent.box.x), y: rnd(n.box.y - parent.box.y) } });
  return ops;
}
