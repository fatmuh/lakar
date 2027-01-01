// Snapping, smart guide, and distance measure math (design section 11 "Editor ergonomics & import", screens
// fvbjN/GSpGv/pSUKZ): edges or centers of a moved/resized box snap to siblings under the same parent, the parent box,
// or other boards; distance labels only for candidates that snap and are disjoint on that axis; and the
// Alt+hover distance between two boxes. Pure like gesture.ts: no DOM/IO, all boxes in page coordinates
// (document units). Commit ops keep their shape — snap only adjusts the delta/position before the commit.
import type { Box, GeoNode, Handle } from './gesture.js';

/** Snap tolerance in screen pixels; the caller divides it by `cam.z` (document units). */
export const SNAP_TOLERANCE_PX = 6;

/** Smart guide line (page coordinates): `v` = vertical line at x=`at` from y `from` to `to`; `h` the other way. */
export type Guide = { orientation: 'v' | 'h'; at: number; from: number; to: number };

/** Distance segment on one axis (page coordinates): `from`→`to` on axis `axis`, drawn at position `at` on the other axis. */
export type Measure = { axis: 'x' | 'y'; from: number; to: number; at: number; value: number };

/** Snap result: position adjustment (`dx`/`dy`), shown guides, and distance labels of disjoint candidates that snap. */
export type Snap = { dx: number; dy: number; guides: Guide[]; gaps: Measure[] };

const AXES = ['x', 'y'] as const;
type Axis = (typeof AXES)[number];

const start = (b: Box, a: Axis) => (a === 'x' ? b.x : b.y);
const span = (b: Box, a: Axis) => (a === 'x' ? b.w : b.h);
const end = (b: Box, a: Axis) => start(b, a) + span(b, a);
const other = (a: Axis): Axis => (a === 'x' ? 'y' : 'x');

/** Align points of a box on `axis`: start edge, center, end edge (SNAP_CENTER). */
const aligns = (b: Box, a: Axis): readonly number[] => [start(b, a), start(b, a) + span(b, a) / 2, end(b, a)];

/** Smallest adjustment making one `moving` point coincide with a candidate align point (≤ `tol`; tie → first). */
function snapPoints(moving: readonly number[], targets: readonly Box[], tol: number, axis: Axis): { delta: number; at: number; target: Box } | undefined {
  let best: { delta: number; at: number; target: Box } | undefined;
  for (const t of targets) {
    for (const tp of aligns(t, axis)) {
      for (const mp of moving) {
        const d = tp - mp;
        if (Math.abs(d) <= tol && (best === undefined || Math.abs(d) < Math.abs(best.delta))) best = { delta: d, at: tp, target: t };
      }
    }
  }
  return best;
}

/** Candidates with an align point on line `at` (≤ `tol`): extend the guide and get distance labels. */
const alignedTo = (targets: readonly Box[], axis: Axis, at: number, tol: number): Box[] => targets.filter((t) => aligns(t, axis).some((p) => Math.abs(p - at) <= tol));

/** Distance of two boxes on one axis; `gap` = the boxes are disjoint on that axis (a gap, not overlap). */
function axisMeasure(a: Box, b: Box, axis: Axis): { from: number; to: number; at: number; value: number; gap: boolean } {
  // Segment from `maxStart` to `minEnd` (MEASURE): disjoint → gap between facing edges, overlap → intersection.
  const i0 = Math.max(start(a, axis), start(b, axis));
  const i1 = Math.min(end(a, axis), end(b, axis));
  // Midpoint of the perpendicular projection; without intersection = midpoint between facing edges (same formula).
  const perp = other(axis);
  const at = (Math.max(start(a, perp), start(b, perp)) + Math.min(end(a, perp), end(b, perp))) / 2;
  const from = Math.min(i0, i1);
  const to = Math.max(i0, i1);
  return { from, to, at, value: to - from, gap: i0 > i1 };
}

/** Alt+hover distance between boxes `a` and `b` per axis (MEASURE); disjoint axes (`gap`) only —
 * overlap is not a distance, so not labeled (e.g. equal heights do not show as a "distance"). */
export function measure(a: Box, b: Box): Measure[] {
  const out: Measure[] = [];
  for (const axis of AXES) {
    const m = axisMeasure(a, b, axis);
    if (m.gap && m.value !== 0) out.push({ axis, from: m.from, to: m.to, at: m.at, value: m.value });
  }
  return out;
}

/** Distance labels on disjoint axes between `moved` and each snapping candidate (GAP_LABEL, design "40"). */
function gapLabels(moved: Box, matched: ReadonlySet<Box>): Measure[] {
  const out: Measure[] = [];
  for (const t of matched) {
    for (const axis of AXES) {
      const m = axisMeasure(moved, t, axis);
      if (m.gap && m.value !== 0) out.push({ axis, from: m.from, to: m.to, at: m.at, value: m.value });
    }
  }
  return out;
}

/** Guides + labels from the snap result of both axes; `moved` = box after adjustment. */
function finish(moved: Box, mx: { at: number } | undefined, my: { at: number } | undefined, targets: readonly Box[], tol: number): { guides: Guide[]; gaps: Measure[] } {
  const guides: Guide[] = [];
  const matched = new Set<Box>();
  for (const axis of AXES) {
    const m = axis === 'x' ? mx : my;
    if (!m) continue;
    const aligned = alignedTo(targets, axis, m.at, tol);
    for (const t of aligned) matched.add(t);
    const perp = other(axis);
    const boxes = [moved, ...aligned];
    // Guide extent = union of the moving box + candidates coinciding on this line.
    guides.push({
      orientation: axis === 'x' ? 'v' : 'h',
      at: m.at,
      from: Math.min(...boxes.map((b) => start(b, perp))),
      to: Math.max(...boxes.map((b) => end(b, perp))),
    });
  }
  return { guides, gaps: gapLabels(moved, matched) };
}

/**
 * Move gesture snap: `moving` = union node box at the candidate position (before snap). Points checked per axis:
 * start edge, center, end edge of moving × candidates; the smallest |Δ| ≤ `tol` wins. No candidate ≤ tol → dx/dy zero.
 */
export function snapMove(moving: Box, targets: readonly Box[], tol: number): Snap {
  const mx = snapPoints(aligns(moving, 'x'), targets, tol, 'x');
  const my = snapPoints(aligns(moving, 'y'), targets, tol, 'y');
  const dx = mx?.delta ?? 0;
  const dy = my?.delta ?? 0;
  const moved = { ...moving, x: moving.x + dx, y: moving.y + dy };
  return { dx, dy, ...finish(moved, mx, my, targets, tol) };
}

/**
 * Resize gesture snap (SNAP_RESIZE): only edges moved by the handle (`e`/`w` x axis, `s`/`n` y axis; corner =
 * both axes) snap to candidate align points. `dx`/`dy` = adjustment of that edge: `e`/`s` adds to `w`/`h`,
 * `w`/`n` moves `x`/`y` while reducing `w`/`h`.
 */
export function snapResize(to: Box, handle: Handle, targets: readonly Box[], tol: number): Snap {
  const px = handle.includes('e') ? [end(to, 'x')] : handle.includes('w') ? [start(to, 'x')] : [];
  const py = handle.includes('s') ? [end(to, 'y')] : handle.includes('n') ? [start(to, 'y')] : [];
  const mx = px.length ? snapPoints(px, targets, tol, 'x') : undefined;
  const my = py.length ? snapPoints(py, targets, tol, 'y') : undefined;
  const dx = mx?.delta ?? 0;
  const dy = my?.delta ?? 0;
  const snapped: Box = {
    x: handle.includes('w') ? to.x + dx : to.x,
    y: handle.includes('n') ? to.y + dy : to.y,
    w: to.w + (handle.includes('e') ? dx : 0) - (handle.includes('w') ? dx : 0),
    h: to.h + (handle.includes('s') ? dy : 0) - (handle.includes('n') ? dy : 0),
  };
  return { dx, dy, ...finish(snapped, mx, my, targets, tol) };
}

/**
 * Snap candidates for node `moved` (SNAP_TARGETS): siblings under the same parent (not moved nodes/their descendants),
 * the parent box, and the board box; page level nodes (boards) → other boards. Cross parent selection = union.
 */
export function snapCandidates(moved: readonly GeoNode[], index: ReadonlyMap<string, GeoNode>): Box[] {
  const movedIds = new Set(moved.map((n) => n.id));
  const seen = new Set<string>();
  const out: Box[] = [];
  const add = (n: GeoNode | undefined) => {
    if (n && !movedIds.has(n.id) && !seen.has(n.id)) {
      seen.add(n.id);
      out.push(n.box);
    }
  };
  for (const n of moved) {
    const parent = n.parentId !== undefined ? index.get(n.parentId) : undefined;
    if (!parent) {
      // A board moved/resized: candidates are the other boards on the page.
      for (const g of index.values()) if (g.parentId === undefined) add(g);
      continue;
    }
    add(parent);
    for (const c of parent.children) add(c);
    // Board box (root of this node's tree).
    let root: GeoNode | undefined;
    for (let p = n.parentId; p !== undefined; p = root?.parentId) {
      root = index.get(p);
      if (!root) break;
    }
    add(root);
  }
  return out;
}
