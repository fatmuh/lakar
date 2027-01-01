// Editor canvas gesture math (editor-canvas story 4, design section 05): box tree hit-testing, click target per
// selection scope, marquee, 8-handle resize, multi-selection scaling, flow child reorder index, and gesture result ops.
// Pure: no DOM and no IO. All boxes are in page coordinates (board.x + position on the board), document units.
import type { DocOp } from '@lakar/schema';

/** Round to an integer without -0. */
const rnd = (v: number): number => Math.round(v) + 0;

export type Box = { x: number; y: number; w: number; h: number };
export type Point = { x: number; y: number };
export type FlowLayout = 'row' | 'column';

/** Measured node. `layout` = its children's layout (board = column, frame = `layout ?? 'none'`; leaves without layout). */
export type GeoNode = {
  id: string;
  type: string;
  name: string;
  box: Box;
  parentId: string | undefined;
  /** A board or absolute node (`position:'absolute'` / child of a `none` frame): moved with x/y. */
  absolute: boolean;
  /** Stored x/y (board: position on the page; absolute child: relative to the parent; flow: 0). */
  x: number;
  y: number;
  layout: FlowLayout | 'grid' | 'none' | undefined;
  children: GeoNode[];
  /** Stored master or instance (components epic story 4); instance content = composite address (id contains `/`). */
  component?: 'master' | 'instance' | undefined;
  /** Stored `fill` size per axis: frozen to the measured size when the node becomes a free node (no parent). */
  fill?: { w: boolean; h: boolean } | undefined;
  /** Stored layer status (v20): hidden/locked are skipped by canvas hit-testing; flip for toggling. */
  hidden?: boolean | undefined;
  locked?: boolean | undefined;
  flipX?: boolean | undefined;
  flipY?: boolean | undefined;
  /** How much the layer's v26 `transform` stretches it: `box` is what shows, the stored size is `box / scale`. */
  scale?: { x: number; y: number } | undefined;
  /** Stored rotation (degrees) — start of a rotate gesture at a selection corner. */
  rotation?: number | undefined;
};

/** Normalise an angle to (-180, 180]. */
export const normAngle = (deg: number): number => {
  const a = (((deg + 180) % 360) + 360) % 360 - 180;
  return a === -180 ? 180 : a;
};

/**
 * Gesture rotation angle (Figma: cursor outside a selection corner): Δ from start angle `a0` to point `p` around `c`.
 * Shift = total rotation (`base` + Δ) rounded to multiples of 15°. The resulting Δ is rounded to 0.01°.
 */
export function rotateDelta(c: Point, a0: number, p: Point, base: number, snap: boolean): number {
  const a = (Math.atan2(p.y - c.y, p.x - c.x) * 180) / Math.PI;
  let d = normAngle(a - a0);
  if (snap) d = Math.round((base + d) / 15) * 15 - base;
  return Math.round(d * 100) / 100;
}

/** Not selectable on the canvas (Figma): hidden or locked — with descendants. */
export const isUnpickable = (n: GeoNode): boolean => n.hidden === true || n.locked === true;

/** Page root: a board or free node (v20) — its position is page coordinates, no parent. */
export const isPageRoot = (n: GeoNode): boolean => n.parentId === undefined;

/** Nodes whose content is not stored nodes: instances (root) and instance content (composite addresses, AD-12). */
export const isLockedContainer = (n: GeoNode): boolean => n.component === 'instance' || n.id.includes('/');

export type Handle = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';
export const HANDLES: readonly Handle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];

export const containsPoint = (b: Box, p: Point): boolean => p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h;
export const intersects = (a: Box, b: Box): boolean => a.x <= b.x + b.w && b.x <= a.x + a.w && a.y <= b.y + b.h && b.y <= a.y + a.h;
export const containsBox = (outer: Box, inner: Box): boolean => inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.w <= outer.x + outer.w && inner.y + inner.h <= outer.y + outer.h;

/** Box from two points (marquee). */
export const boxFrom = (a: Point, b: Point): Box => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) });

export function unionBox(boxes: readonly Box[]): Box | undefined {
  if (!boxes.length) return undefined;
  const x = Math.min(...boxes.map((b) => b.x));
  const y = Math.min(...boxes.map((b) => b.y));
  const r = Math.max(...boxes.map((b) => b.x + b.w));
  const btm = Math.max(...boxes.map((b) => b.y + b.h));
  return { x, y, w: r - x, h: btm - y };
}

/** id → node for the whole tree. */
export function indexGeo(roots: readonly GeoNode[]): Map<string, GeoNode> {
  const out = new Map<string, GeoNode>();
  const walk = (n: GeoNode) => {
    out.set(n.id, n);
    n.children.forEach(walk);
  };
  roots.forEach(walk);
  return out;
}

/**
 * Hit path from a board to the deepest node containing `p`. At each level the last child containing the point wins
 * (painted on top). Boards clip: children outside the board box are not hit.
 */
export function hitPath(boards: readonly GeoNode[], p: Point): GeoNode[] {
  const top = (list: readonly GeoNode[]) => {
    for (let i = list.length - 1; i >= 0; i--) if (!isUnpickable(list[i]!) && containsPoint(list[i]!.box, p)) return list[i];
    return undefined;
  };
  const path: GeoNode[] = [];
  let cur = top(boards);
  while (cur) {
    path.push(cur);
    cur = top(cur.children);
  }
  return path;
}

export type PickMode = 'scope' | 'deep' | 'enter';

/**
 * Click target from a hit path. `deep` (Ctrl/⌘) = deepest. `enter` (double-click) = child of the selected node on the path.
 * `scope` = the deepest node already selected or a sibling of a selected node (same parent); without one, a direct child of the board.
 */
export function pickTarget(path: readonly GeoNode[], selected: ReadonlySet<string>, scopeParents: ReadonlySet<string>, mode: PickMode): GeoNode | undefined {
  if (!path.length) return undefined;
  if (mode === 'deep') return path[path.length - 1];
  if (mode === 'enter') {
    for (let i = path.length - 1; i >= 0; i--) if (selected.has(path[i]!.id)) return path[i + 1] ?? path[i];
  }
  for (let i = path.length - 1; i >= 1; i--) {
    const n = path[i]!;
    if (selected.has(n.id) || (n.parentId !== undefined && scopeParents.has(n.parentId))) return n;
  }
  // Free node (v20) = its own top layer (like a direct board child); board → its direct children.
  if (path[0]!.type !== 'board') return path[0];
  return path[1] ?? path[0];
}

/** Shift-click: add when absent, remove when present. */
export const toggleSelection = (sel: readonly string[], id: string): string[] => (sel.includes(id) ? sel.filter((s) => s !== id) : [...sel, id]);

/**
 * Nodes picked by a marquee among `candidates`: a candidate that fully contains the marquee and has children → descend into
 * its children; otherwise intersecting candidates are picked (document order).
 */
export function marqueeSelect(candidates: readonly GeoNode[], rect: Box): string[] {
  const out: string[] = [];
  for (const c of candidates) {
    if (isUnpickable(c) || !intersects(c.box, rect)) continue;
    if (c.children.length && !isLockedContainer(c) && containsBox(c.box, rect)) out.push(...marqueeSelect(c.children, rect));
    else out.push(c.id);
  }
  return out;
}

/** Box after dragging handle `h` by (dx, dy); the opposite side stays, minimum size `min`. */
export function resizeBox(start: Box, h: Handle, dx: number, dy: number, min = 1): Box {
  let { x, y, w, h: hh } = start;
  if (h.includes('e')) w = Math.max(min, start.w + dx);
  if (h.includes('s')) hh = Math.max(min, start.h + dy);
  if (h.includes('w')) {
    w = Math.max(min, start.w - dx);
    x = start.x + start.w - w;
  }
  if (h.includes('n')) {
    hh = Math.max(min, start.h - dy);
    y = start.y + start.h - hh;
  }
  return { x, y, w, h: hh };
}

/**
 * Resize with Figma-like modifiers: `aspect` (Shift) keeps the start box w/h ratio, `center` (Alt) drags both
 * opposite sides at once so the box centre stays. Side handle + `aspect`: the other side scales too, symmetric
 * around its centre. Without modifiers the result equals `resizeBox`.
 */
export function resizeBoxMod(start: Box, h: Handle, dx: number, dy: number, { aspect = false, center = false }: { aspect?: boolean; center?: boolean } = {}, min = 1): Box {
  const k = center ? 2 : 1;
  const horiz = h.includes('e') || h.includes('w');
  const vert = h.includes('n') || h.includes('s');
  let w = start.w;
  let hh = start.h;
  if (h.includes('e')) w = start.w + k * dx;
  if (h.includes('w')) w = start.w - k * dx;
  if (h.includes('s')) hh = start.h + k * dy;
  if (h.includes('n')) hh = start.h - k * dy;
  w = Math.max(min, w);
  hh = Math.max(min, hh);
  if (aspect && start.w > 0 && start.h > 0) {
    const r = start.w / start.h;
    if (horiz && vert) {
      if (w / start.w >= hh / start.h) hh = Math.max(min, w / r);
      else w = Math.max(min, hh * r);
    } else if (horiz) hh = Math.max(min, w / r);
    else w = Math.max(min, hh * r);
  }
  const cx = start.x + start.w / 2;
  const cy = start.y + start.h / 2;
  if (center) return { x: cx - w / 2, y: cy - hh / 2, w, h: hh };
  const x = h.includes('w') ? start.x + start.w - w : h.includes('e') ? start.x : cx - w / 2;
  const y = h.includes('n') ? start.y + start.h - hh : h.includes('s') ? start.y : cy - hh / 2;
  return { x, y, w, h: hh };
}

/** Shift while moving (Figma): movement locked to the axis with the largest displacement. */
export function lockAxis(d: Point): { d: Point; axis: 'x' | 'y' } {
  return Math.abs(d.x) >= Math.abs(d.y) ? { d: { x: d.x, y: 0 }, axis: 'x' } : { d: { x: 0, y: d.y }, axis: 'y' };
}

/** Map member boxes from bounding box `from` to `to` (multi-selection resize). */
export function scaleBox(b: Box, from: Box, to: Box): Box {
  const sx = from.w > 0 ? to.w / from.w : 1;
  const sy = from.h > 0 ? to.h / from.h : 1;
  return { x: to.x + (b.x - from.x) * sx, y: to.y + (b.y - from.y) * sy, w: Math.max(1, b.w * sx), h: Math.max(1, b.h * sy) };
}

export const isFlowContainer = (n: GeoNode): boolean => n.layout === 'row' || n.layout === 'column';
/** Flow child (follows the row/column parent layout), can be reordered. */
export const isFlowChild = (n: GeoNode): boolean => !n.absolute;

/**
 * Drop target flow container: the deepest flow container on the hit path that is not the node itself or its descendant.
 * The path stops at the dragged node (anything below it is its descendants).
 */
export function dropContainer(path: readonly GeoNode[], draggedId: string): GeoNode | undefined {
  let found: GeoNode | undefined;
  for (const n of path) {
    if (n.id === draggedId) break;
    if (isFlowContainer(n) && !isLockedContainer(n)) found = n;
  }
  return found;
}

export type ReorderTarget = {
  containerId: string;
  /** Final index among container children after the node is released (meaning of `move` op `index`). */
  index: number;
  /** 1-based flow position (hint "Move to position N"). */
  position: number;
  /** Drop bar (page coordinates). */
  bar: Box;
  /** The drop changes nothing (same parent and index). */
  noop: boolean;
};

/** Ketebalan bar drop (desain "Drop Indicator": 3px). */
const BAR = 3;

/** Drop index in `container` for node `dragged` with cursor `p` (axis = container layout direction). */
export function reorderTarget(container: GeoNode, dragged: GeoNode, p: Point): ReorderTarget {
  const row = container.layout === 'row';
  const start = (b: Box) => (row ? b.x : b.y);
  const end = (b: Box) => (row ? b.x + b.w : b.y + b.h);
  const at = row ? p.x : p.y;
  const siblings = container.children.filter((c) => c.id !== dragged.id);
  const flow = siblings.filter(isFlowChild);
  const fi = flow.findIndex((c) => (start(c.box) + end(c.box)) / 2 > at);
  let index: number;
  let pos: number;
  if (fi >= 0) {
    const f = flow[fi]!;
    index = siblings.indexOf(f);
    const prev = flow[fi - 1];
    pos = prev ? (end(prev.box) + start(f.box)) / 2 : start(f.box) - BAR;
  } else {
    const last = flow[flow.length - 1];
    index = last ? siblings.indexOf(last) + 1 : siblings.length;
    pos = last ? end(last.box) + BAR : start(container.box) + BAR;
  }
  const c = container.box;
  const bar = row ? { x: pos - BAR / 2, y: c.y, w: BAR, h: c.h } : { x: c.x, y: pos - BAR / 2, w: c.w, h: BAR };
  const position = (fi >= 0 ? fi : flow.length) + 1;
  // No change when the node stays in the same container at the same flow order (absolute children not counted).
  const orig = container.children.filter(isFlowChild).findIndex((x) => x.id === dragged.id);
  return { containerId: container.id, index, position, bar, noop: orig >= 0 && orig + 1 === position };
}

/**
 * Nested marquee (Ctrl+drag, spec-figma-parity-next §D): descend into every intersecting container and pick
 * the deepest intersecting nodes — the opposite of `marqueeSelect`, which only descends when the rect is fully inside a container.
 */
export function marqueeNested(candidates: readonly GeoNode[], rect: Box): string[] {
  const out: string[] = [];
  for (const c of candidates) {
    if (isUnpickable(c) || !intersects(c.box, rect)) continue;
    // Free container: pick the deepest intersecting children; if none intersect, this container
    // itself is the deepest node hit by the rect.
    if (c.children.length && !isLockedContainer(c)) {
      const inner = marqueeNested(c.children, rect);
      if (inner.length) {
        out.push(...inner);
        continue;
      }
    }
    out.push(c.id);
  }
  return out;
}

/** The node is smaller than the container (Figma by-size rule: small objects become children, large ones stay sibling/top-level). */
export const fitsInside = (node: Box, container: Box): boolean => node.w <= container.w && node.h <= container.h;

/** Final drop plan of a move gesture (spec-figma-parity-next §D): two-way by-size reparent (absolute ↔ flow). */
export type DropPlan =
  /** No suitable container under the pointer (empty canvas): stay in the old parent. */
  | { kind: 'none' }
  /** Old parent with the same result ('none'/board child stays absolute): no reparent. */
  | { kind: 'stay' }
  /** Absolute child at the drop point ('none' frame or board). */
  | { kind: 'absolute'; container: GeoNode }
  /** Flow child at the reorder index of a flow container. */
  | { kind: 'flow'; container: GeoNode; target: ReorderTarget }
  /** Released on empty canvas (v20, Figma parity): leaves the parent and becomes a free node on the page. */
  | { kind: 'page' };

/**
 * Evaluate reparenting when `node` is released at point `p` with drop box `box` (size unchanged). A suitable container
 * = a board or frame on the hit path, not the node itself/its descendant, not an instance/instance content, not a grid (deferred).
 * Deepest first; a container that cannot hold the node (by-size) is skipped for an outer one.
 * A board counts as 'none' for cross reparenting (absolute child at the drop point). Own parent: for an absolute
 * node → `stay` (same result — an absolute child in a flow container does not join the flow when moved);
 * for a flow child → `flow` (reorder inside it). Boards are never reparented (page children, rule #131).
 * `suppress` (Space held): two-way reparent off — an absolute node is `stay` (x/y still change in the old parent),
 * a flow child stays in its flow parent (reordered while the pointer is still over it, otherwise `none`).
 */
export function reparentPlan(path: readonly GeoNode[], node: GeoNode, box: Box, p: Point, suppress = false): DropPlan {
  if (node.type === 'board') return { kind: 'none' };
  if (suppress) {
    if (node.absolute) return { kind: 'stay' };
    const parent = node.parentId ? path.find((n) => n.id === node.parentId) : undefined;
    return parent && isFlowContainer(parent) ? { kind: 'flow', container: parent, target: reorderTarget(parent, node, p) } : { kind: 'none' };
  }
  const stop = path.findIndex((n) => n.id === node.id);
  for (let i = (stop < 0 ? path.length : stop) - 1; i >= 0; i--) {
    const c = path[i]!;
    if (c.type !== 'board' && c.type !== 'frame') continue;
    if (isLockedContainer(c)) continue;
    const own = c.id === node.parentId;
    if (c.type === 'board') {
      if (own) return node.absolute ? { kind: 'stay' } : { kind: 'flow', container: c, target: reorderTarget(c, node, p) };
      if (fitsInside(box, c.box)) return { kind: 'absolute', container: c };
      continue;
    }
    if (c.layout === 'grid') {
      if (own) return { kind: 'stay' };
      continue;
    }
    if (isFlowContainer(c)) {
      // Own flow parent: a flow child reorders inside it; an absolute child stays absolute (same result —
      // in Figma an absolute child in auto layout does not join the flow when moved within its parent).
      if (own) return node.absolute ? { kind: 'stay' } : { kind: 'flow', container: c, target: reorderTarget(c, node, p) };
      if (fitsInside(box, c.box)) return { kind: 'flow', container: c, target: reorderTarget(c, node, p) };
      continue;
    }
    if (own) return { kind: 'stay' };
    if (fitsInside(box, c.box)) return { kind: 'absolute', container: c };
  }
  // Pointer on empty canvas (not over any board/node): the child leaves its parent and becomes a free node.
  if (node.parentId !== undefined && !isLockedContainer(node) && path.length === 0) return { kind: 'page' };
  return { kind: 'none' };
}

/**
 * Ops from a drop plan (§D): `absolute` = move to the new parent + position/x/y in its space; `flow` = move at the reorder
 * index (+ drop position/x/y for a formerly absolute node). `stay`/`none`/noop `flow` → no op.
 */
export function reparentOps(node: GeoNode, box: Box, plan: DropPlan): DocOp[] {
  if (plan.kind === 'absolute') {
    const c = plan.container;
    return [
      { op: 'move', id: node.id, parentId: c.id },
      { op: 'update', id: node.id, patch: { position: 'absolute', x: rnd(box.x - c.box.x), y: rnd(box.y - c.box.y) } },
    ];
  }
  if (plan.kind === 'flow') {
    if (plan.target.noop) return [];
    const ops: DocOp[] = [{ op: 'move', id: node.id, parentId: plan.target.containerId, index: plan.target.index }];
    if (node.absolute) ops.push({ op: 'update', id: node.id, patch: { position: null, x: null, y: null } });
    return ops;
  }
  if (plan.kind === 'page') {
    // Free node: page coordinates; `fill` frozen to the measured size, constraints removed (no parent).
    const patch: Record<string, unknown> = { position: 'absolute', x: rnd(box.x), y: rnd(box.y), constraints: null };
    if (node.fill?.w) patch.width = rnd(box.w / (node.scale?.x ?? 1));
    if (node.fill?.h) patch.height = rnd(box.h / (node.scale?.y ?? 1));
    return [
      { op: 'move', id: node.id, parentId: null },
      { op: 'update', id: node.id, patch },
    ];
  }
  return [];
}

/** Pseudo node (in no container): the copy's insert index is computed over all children, the original included. */
const NO_NODE = { id: '\u0000dup', box: { x: 0, y: 0, w: 0, h: 0 } } as GeoNode;

/** Insert target of an Alt+drag copy in a flow container: the original stays, so it is not excluded (`move` op index). */
export const duplicateTarget = (container: GeoNode, p: Point): ReorderTarget => ({ ...reorderTarget(container, NO_NODE, p), noop: false });

/**
 * Alt+drag duplicate ops with a drop plan (Figma parity; auto layout/frame/group child): `duplicate` with ref `dup0`
 * (copy after the original in the same parent), then the copy moves to the plan target — flow: insert index at point
 * `p`; absolute: x/y in container space; page: free node. `stay`/`none`: the copy stays next to the original.
 */
export function duplicateOps(node: GeoNode, box: Box, plan: DropPlan, p: Point, name?: string): DocOp[] {
  const ops: DocOp[] = [name ? { op: 'duplicate', id: node.id, patch: { name }, ref: 'dup0' } : { op: 'duplicate', id: node.id, ref: 'dup0' }];
  const copy = { ...node, id: '@dup0' };
  if (plan.kind === 'flow') {
    const t = duplicateTarget(plan.container, p);
    ops.push({ op: 'move', id: '@dup0', parentId: t.containerId, index: t.index });
    if (node.absolute) ops.push({ op: 'update', id: '@dup0', patch: { position: null, x: null, y: null } });
  } else if (plan.kind === 'absolute' || plan.kind === 'page') ops.push(...reparentOps(copy, box, plan));
  return ops;
}

/** Section frame padding on the canvas (spec-section-groups): used by `SectionLayer` in Canvas and the §D adoption area. */
export const SECTION_PAD = 40;

/** Section area on the canvas (§D): union of member board boxes + padding, same as the `SectionLayer` frame in Canvas. */
export type SectionRegion = { name: string; box: Box };
export function sectionRegions(boards: readonly { x: number; y: number; width: number; height: number; section?: string | undefined }[], pad: number): SectionRegion[] {
  const groups = new Map<string, Box>();
  for (const b of boards) {
    if (!b.section) continue;
    const g = groups.get(b.section);
    if (!g) groups.set(b.section, { x: b.x, y: b.y, w: b.width, h: b.height });
    else {
      const x = Math.min(g.x, b.x);
      const y = Math.min(g.y, b.y);
      groups.set(b.section, { x, y, w: Math.max(g.x + g.w, b.x + b.width) - x, h: Math.max(g.y + g.h, b.y + b.height) - y });
    }
  }
  return [...groups].map(([name, g]) => ({ name, box: { x: g.x - pad, y: g.y - pad, w: g.w + pad * 2, h: g.h + pad * 2 } }));
}

/** The section adopting drop point `p`: the last area (drawn on top) containing it; `undefined` = empty canvas. */
export function sectionDrop(regions: readonly SectionRegion[], p: Point): string | undefined {
  let found: string | undefined;
  for (const r of regions) if (containsPoint(r.box, p)) found = r.name;
  return found;
}

/** Move ops: absolute/board nodes by Δ (document units), rounded; unchanged nodes skipped. */
export function moveOps(nodes: readonly GeoNode[], dx: number, dy: number): DocOp[] {
  const ops: DocOp[] = [];
  for (const n of nodes) {
    if (!n.absolute) continue;
    const x = rnd(n.x + dx);
    const y = rnd(n.y + dy);
    if (x !== n.x || y !== n.y) ops.push({ op: 'update', id: n.id, patch: { x, y } });
  }
  return ops;
}

/**
 * Resize ops of one node from box `from` to `to`: numeric `width/height` (icon: `size` = longest side); x/y only
 * for absolute/board nodes. Keys whose rounded value is unchanged are not sent (`hug` width stays hug).
 */
export function resizeOp(n: GeoNode, from: Box, to: Box): DocOp | undefined {
  const patch: Record<string, number> = {};
  const k = n.scale ?? { x: 1, y: 1 };
  const w = Math.max(1, rnd(to.w / k.x));
  const h = Math.max(1, rnd(to.h / k.y));
  if (n.type === 'icon') {
    const size = Math.max(w, h);
    if (size !== rnd(Math.max(from.w / k.x, from.h / k.y))) patch.size = size;
  } else {
    if (w !== rnd(from.w / k.x)) patch.width = w;
    if (h !== rnd(from.h / k.y)) patch.height = h;
  }
  if (n.absolute) {
    // The layer is stretched around its centre, so its stored edge moves less than the edge that shows.
    const edge = (at: number, was: number, size: number, old: number, s: number) => at - was + ((size - old) * (1 - 1 / s)) / 2;
    const x = rnd(n.x + edge(to.x, from.x, to.w, from.w, k.x));
    const y = rnd(n.y + edge(to.y, from.y, to.h, from.h, k.y));
    if (x !== n.x) patch.x = x;
    if (y !== n.y) patch.y = y;
  }
  return Object.keys(patch).length ? { op: 'update', id: n.id, patch } : undefined;
}

/**
 * The box a resize really produces: a flow node keeps its position (only width/height committed), icons are
 * square (`size` = longest side). Used by the preview and held box so they equal the commit result.
 */
export function committedBox(n: GeoNode, b: Box): Box {
  const out = n.absolute ? { ...b } : { ...b, x: n.box.x, y: n.box.y };
  if (n.type === 'icon') out.w = out.h = Math.max(out.w, out.h);
  return out;
}

/** Reorder hint text ("Drop Hint" design). */
export const reorderHint = (position: number, parentName: string): string => `Move to position ${position} in ${parentName}`;

/** Size badge text: single `W × H`, multi `N selected · W × H`. */
export function sizeBadge(count: number, b: Box): string {
  const size = `${rnd(b.w)} × ${rnd(b.h)}`;
  return count > 1 ? `${count} selected · ${size}` : size;
}

/** Position badge text while moving (design section 11: the rounded position to be committed, `664, 64`). */
export function posBadge(count: number, b: Box): string {
  const pos = `${rnd(b.x)}, ${rnd(b.y)}`;
  return count > 1 ? `${count} selected · ${pos}` : pos;
}

/**
 * Double-click an auto layout handle (Figma "resize to fit" on auto layout): left/right side → width Hug, top/bottom →
 * height Hug, corner → both. Board (column) height only (board width is always fixed). Not auto layout → no op.
 */
export function hugOps(n: GeoNode | undefined, handle: Handle): DocOp[] {
  if (!n || (n.layout !== 'row' && n.layout !== 'column' && n.layout !== 'grid')) return [];
  if (n.type !== 'frame' && n.type !== 'board') return [];
  const patch: Record<string, unknown> = {};
  if ((handle.includes('e') || handle.includes('w')) && n.type !== 'board') patch.width = 'hug';
  if (handle.includes('n') || handle.includes('s')) patch.height = 'hug';
  return Object.keys(patch).length ? [{ op: 'update', id: n.id, patch }] : [];
}
