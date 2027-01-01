// Canvas edit actions (editor-canvas story 6, design section 05 "Context menu" and "Multi-select"): group, ungroup,
// duplicate, delete, z-order, align, distribute, nudge, select all, and text editing. Each action becomes one plan holding
// a list of `DocOp`s for one ops route request (AD-7); the inverse from the route response goes onto the undo stack (AD-8).
// Pure: no DOM and no IO. `scene` = the board geometry tree of the active page (gesture.ts, page coordinates).
import { copyName, isAutoTextName, textLayerName } from './layerNames.js';
import type { DocOp } from '@lakar/schema';
import { indexGeo, isUnpickable, moveOps, unionBox, type Box, type GeoNode } from './gesture.js';

/** Round to an integer without -0. */
const rnd = (v: number): number => Math.round(v) + 0;

export type AlignAction = 'align-left' | 'align-center' | 'align-right' | 'align-top' | 'align-middle' | 'align-bottom';
export type DistributeAction = 'distribute-h' | 'distribute-v';
/** Component actions (components epic story 4): make the selection a master, and detach instances. */
export type ComponentAction = 'create-component' | 'detach';
/** Status layer paritas Figma (v20): Show/Hide ⇧⌘H, Lock/Unlock ⇧⌘L, Flip horizontal ⇧H / vertical ⇧V. */
export type LayerStateAction = 'hide' | 'lock' | 'flip-h' | 'flip-v';
export const LAYER_STATE_ACTIONS: readonly LayerStateAction[] = ['hide', 'lock', 'flip-h', 'flip-v'];
/**
 * Figma parity (spec-canvas-shortcuts): `front`/`back` = z ends (besides `forward`/`backward` one step),
 * `wrap-frame` = wrap in a frame (group mechanics, name "Frame"), `auto-layout`/`unlayout` = `layout` row ↔ none,
 * `fit-content` = shrink the frame to the union of its children.
 */
export type EditAction =
  | 'group'
  | 'ungroup'
  | 'duplicate'
  | 'copy-png'
  | 'delete'
  | 'forward'
  | 'backward'
  | 'front'
  | 'back'
  | 'wrap-frame'
  | 'auto-layout'
  | 'unlayout'
  | 'fit-content'
  | 'tidy-up'
  | LayerStateAction
  | AlignAction
  | DistributeAction
  | ComponentAction;

export const ALIGN_ACTIONS: readonly AlignAction[] = ['align-left', 'align-center', 'align-right', 'align-top', 'align-middle', 'align-bottom'];
export const DISTRIBUTE_ACTIONS: readonly DistributeAction[] = ['distribute-h', 'distribute-v'];
export const EDIT_ACTIONS: readonly EditAction[] = [
  'group',
  'ungroup',
  'duplicate',
  'copy-png',
  'delete',
  'forward',
  'backward',
  'front',
  'back',
  'wrap-frame',
  'auto-layout',
  'unlayout',
  'fit-content',
  'tidy-up',
  ...LAYER_STATE_ACTIONS,
  ...ALIGN_ACTIONS,
  ...DISTRIBUTE_ACTIONS,
  'create-component',
  'detach',
];

/**
 * Plan of one action. `select`: selection after success — `ids` directly, or `refs` (`ref` names of add/duplicate ops
 * mapped through the route response `refs`). Without `select` the selection is kept.
 */
export type EditPlan = { ops: DocOp[]; label: string; select?: { ids?: string[]; refs?: string[] } };
/** Planning result: plan, a message for the user (action not applicable), or undefined (nothing to do). */
export type PlanResult = EditPlan | { error: string } | undefined;

/** `description` limit of the ops route. */
const LABEL_MAX = 200;
const label = (s: string): string => (s.length > LABEL_MAX ? `${s.slice(0, LABEL_MAX - 1)}…` : s);
const named = (verb: string, nodes: readonly GeoNode[]): string => label(nodes.length === 1 ? `${verb} ${nodes[0]!.name}` : `${verb} ${nodes.length} layers`);

/** Offset of a duplicated absolute node (document units) and distance of a duplicated board to the right of the original. */
export const DUPLICATE_OFFSET = 10;
export const BOARD_GAP = 40;

/** Selection members in the scene without an ancestor that is also selected (selection order kept). */
export function topMost(index: ReadonlyMap<string, GeoNode>, ids: readonly string[]): GeoNode[] {
  const set = new Set(ids);
  const seen = new Set<string>();
  return ids.flatMap((id) => {
    const n = index.get(id);
    if (!n || seen.has(id)) return [];
    seen.add(id);
    for (let p = n.parentId; p; p = index.get(p)?.parentId) if (set.has(p)) return [];
    return [n];
  });
}

/** Node siblings (document order): the parent's children, or the page boards for a board. */
function siblingsOf(scene: readonly GeoNode[], index: ReadonlyMap<string, GeoNode>, n: GeoNode): readonly GeoNode[] {
  return n.parentId ? (index.get(n.parentId)?.children ?? []) : scene;
}

/** Origin of an absolute node's x/y coordinates in its parent (page coordinates) = measured box − stored x/y. */
const originOf = (n: GeoNode) => ({ x: n.box.x - n.x, y: n.box.y - n.y });

const SAME_PARENT = 'Select layers in the same parent to group';

/**
 * Auto layout direction and gap from the arrangement of absolute members (Figma Shift+A parity): the larger spread of centres decides the
 * direction, members are ordered by position on that axis, gap = average space between neighbours (min 0, rounded).
 */
export function inferAutoLayout(boxes: readonly { x: number; y: number; w: number; h: number }[]): { layout: 'row' | 'column'; order: number[]; gap: number } {
  const cx = boxes.map((b) => b.x + b.w / 2);
  const cy = boxes.map((b) => b.y + b.h / 2);
  const spread = (v: number[]) => (v.length ? Math.max(...v) - Math.min(...v) : 0);
  const layout = spread(cy) > spread(cx) ? 'column' : 'row';
  const start = (b: { x: number; y: number }) => (layout === 'row' ? b.x : b.y);
  const size = (b: { w: number; h: number }) => (layout === 'row' ? b.w : b.h);
  const order = boxes.map((_, i) => i).sort((a, b) => start(boxes[a]!) - start(boxes[b]!) || a - b);
  const gaps = order.slice(1).map((i, k) => start(boxes[i]!) - (start(boxes[order[k]!]!) + size(boxes[order[k]!]!)));
  const gap = gaps.length ? Math.max(0, Math.round(gaps.reduce((a, b) => a + b, 0) / gaps.length)) : 0;
  return { layout, order, gap };
}

function planGroup(scene: readonly GeoNode[], index: ReadonlyMap<string, GeoNode>, ids: readonly string[], name = 'Group', layout: 'none' | 'row' = 'none', pageId?: string, nameFor?: (base: string) => string): PlanResult {
  const members = topMost(index, ids);
  if (!members.length) return undefined;
  if (members.some((m) => m.type === 'board')) return { error: `Boards can't be ${layout === 'row' ? 'auto-laid out' : 'grouped'}` };
  const parentId = members[0]!.parentId;
  // Free nodes on the page (v20): wrapped in a free frame on the same page (page coordinates).
  const atPage = members.every((m) => m.parentId === undefined);
  if (!atPage && (!parentId || members.some((m) => m.parentId !== parentId))) return { error: SAME_PARENT };
  const container: string | null = atPage ? (pageId ?? null) : parentId!;
  const siblings = siblingsOf(scene, index, members[0]!);
  const at = (m: GeoNode) => siblings.findIndex((s) => s.id === m.id);
  let ordered = [...members].sort((a, b) => at(a) - at(b));
  const u = unionBox(ordered.map((m) => m.box))!;
  const flow = ordered.some((m) => !m.absolute);
  const anchor = flow ? at(ordered[0]!) : at(ordered[ordered.length - 1]!);
  const memberIds = new Set(ordered.map((m) => m.id));
  const finalIndex = siblings.filter((s, i) => i < anchor && !memberIds.has(s.id)).length;
  // Figma default names: "Group N", and "Frame N" for frame/auto layout wraps (without `nameFor`: the base name).
  const nodeName = nameFor ? nameFor(name === 'Group' ? 'Group' : 'Frame') : name;
  const frame: Record<string, unknown> = { type: 'frame', name: nodeName, layout, width: Math.max(1, rnd(u.w)), height: Math.max(1, rnd(u.h)) };
  if (layout !== 'none' && !flow) {
    // Absolute members → auto layout like Figma: direction + gap from the arrangement, order by position, hug size.
    const inferred = inferAutoLayout(ordered.map((m) => m.box));
    ordered = inferred.order.map((i) => ordered[i]!);
    frame.layout = inferred.layout;
    if (inferred.gap) frame.gap = inferred.gap;
    delete frame.width;
    delete frame.height;
  }
  // Frame origin: the first absolute member gives the parent coordinate origin, so child x/y = old x/y − frame x/y (exact).
  let fx = rnd(u.x);
  let fy = rnd(u.y);
  if (!flow) {
    const o = originOf(ordered[0]!);
    fx = rnd(u.x - o.x);
    fy = rnd(u.y - o.y);
    Object.assign(frame, { position: 'absolute', x: fx, y: fy });
  }
  const ops: DocOp[] = [{ op: 'add', parentId: container, node: frame, ref: 'group' }];
  for (const m of ordered) {
    ops.push({ op: 'move', id: m.id, parentId: '@group' });
    // Auto layout: children become flow (`null` removes the absolute position); group: stay absolute relative to the new frame.
    const patch =
      layout === 'row'
        ? { position: null, x: null, y: null }
        : { position: 'absolute', x: flow ? rnd(m.box.x - u.x) : rnd(m.box.x - originOf(ordered[0]!).x) - fx, y: flow ? rnd(m.box.y - u.y) : rnd(m.box.y - originOf(ordered[0]!).y) - fy };
    ops.push({ op: 'update', id: m.id, patch });
  }
  ops.push({ op: 'move', id: '@group', parentId: container, index: finalIndex });
  return { ops, label: named(name === 'Group' ? 'Group' : name === 'Frame' ? 'Frame selection' : 'Add auto layout to', ordered), select: { refs: ['group'] } };
}

/**
 * Auto layout (Shift+A, Figma): one frame → `layout:'row'`; several/one non-frame → wrapped in a `layout:'row'` frame
 * named "Auto layout" (`planGroup` mechanics, children become flow). `unlayout` (Alt+Shift+A): `layout` → 'none'.
 */
function planAutoLayout(scene: readonly GeoNode[], index: ReadonlyMap<string, GeoNode>, ids: readonly string[], pageId?: string, nameFor?: (base: string) => string): PlanResult {
  const members = topMost(index, ids);
  if (!members.length) return undefined;
  if (members.length === 1 && members[0]!.type === 'frame') {
    // A frame already in auto layout: Shift+A is a no-op (Figma parity).
    if (members[0]!.layout === 'row' || members[0]!.layout === 'column' || members[0]!.layout === 'grid') return undefined;
    return { ops: [{ op: 'update', id: members[0]!.id, patch: { layout: 'row' } }], label: label(`Add auto layout to ${members[0]!.name}`) };
  }
  return planGroup(scene, index, ids, 'Auto layout', 'row', pageId, nameFor);
}

function planUnlayout(_scene: readonly GeoNode[], index: ReadonlyMap<string, GeoNode>, ids: readonly string[]): PlanResult {
  const frames = topMost(index, ids).filter((n) => n.type === 'frame' && (n.layout === 'row' || n.layout === 'column' || n.layout === 'grid'));
  if (!frames.length) return undefined;
  return { ops: frames.map((f) => ({ op: 'update', id: f.id, patch: { layout: 'none' } })), label: named('Remove auto layout from', frames) };
}

/** Z ends (Figma `]`/`[`): selected members move to the last index (front) / 0 (back) of each parent; already at the end → skip. */
function planZEdge(scene: readonly GeoNode[], index: ReadonlyMap<string, GeoNode>, ids: readonly string[], dir: 'front' | 'back'): PlanResult {
  const members = topMost(index, ids);
  if (!members.length) return undefined;
  const sel = new Set(members.map((m) => m.id));
  const ops: DocOp[] = [];
  for (const p of [...new Set(members.map((m) => m.parentId ?? ''))]) {
    const order = (p ? (index.get(p)?.children ?? []) : scene).map((n) => n.id);
    const parentId = p || null;
    const picked = order.filter((id) => sel.has(id));
    const rest = order.filter((id) => !sel.has(id));
    // Final index per member (relative order kept); members whose index is already the same are skipped.
    picked.forEach((id, k) => {
      const final = dir === 'front' ? rest.length + k : k;
      if (order.indexOf(id) !== final) ops.push({ op: 'move', id, parentId, index: final });
    });
  }
  return ops.length ? { ops, label: named(dir === 'front' ? 'Bring to front' : 'Send to back', members) } : undefined;
}

/** Fit content (Figma Ctrl+Alt+Shift+R): an absolute frame/board shrinks to the union of its children; children shift along. */
function planFitContent(_scene: readonly GeoNode[], index: ReadonlyMap<string, GeoNode>, ids: readonly string[]): PlanResult {
  const frames = topMost(index, ids).filter((n) => (n.type === 'frame' || n.type === 'board') && n.absolute && n.children.length > 0);
  if (!frames.length) return undefined;
  const ops: DocOp[] = [];
  for (const f of frames) {
    const u = unionBox(f.children.map((c) => c.box));
    if (!u) continue;
    const dx = rnd(u.x - f.box.x);
    const dy = rnd(u.y - f.box.y);
    if (dx === 0 && dy === 0 && rnd(u.w) === rnd(f.box.w) && rnd(u.h) === rnd(f.box.h)) continue;
    for (const c of f.children) {
      if (!c.absolute) continue;
      if (dx !== 0 || dy !== 0) ops.push({ op: 'update', id: c.id, patch: { x: rnd(c.x - dx), y: rnd(c.y - dy) } });
    }
    ops.push({ op: 'update', id: f.id, patch: { x: rnd(f.x + dx), y: rnd(f.y + dy), width: Math.max(1, rnd(u.w)), height: Math.max(1, rnd(u.h)) } });
  }
  return ops.length ? { ops, label: named('Resize to fit', frames) } : undefined;
}

function planUngroup(scene: readonly GeoNode[], index: ReadonlyMap<string, GeoNode>, ids: readonly string[]): PlanResult {
  // Empty frames are not ungrouped (not a silent delete labelled "Ungroup").
  // An expanded instance is of type frame, but its content is not stored nodes: cannot be ungrouped (detach first).
  const frames = topMost(index, ids).filter((n) => n.type === 'frame' && n.component !== 'instance' && n.parentId && n.children.length > 0);
  if (!frames.length) return undefined;
  // Per parent from the largest index: other frame indexes in the same parent do not shift.
  const at = (n: GeoNode) => siblingsOf(scene, index, n).findIndex((s) => s.id === n.id);
  const ordered = [...frames].sort((a, b) => (a.parentId === b.parentId ? at(b) - at(a) : a.parentId! < b.parentId! ? -1 : 1));
  const ops: DocOp[] = [];
  const lifted: string[] = [];
  for (const f of ordered) {
    const parent = index.get(f.parentId!)!;
    const i = at(f);
    const parentFlow = parent.layout === 'row' || parent.layout === 'column' || parent.layout === 'grid';
    const o = f.absolute ? originOf(f) : { x: parent.box.x, y: parent.box.y };
    f.children.forEach((c, k) => {
      ops.push({ op: 'move', id: c.id, parentId: parent.id, index: i + k });
      const staysFlow = !c.absolute && !f.absolute && parentFlow;
      if (!staysFlow) ops.push({ op: 'update', id: c.id, patch: { position: 'absolute', x: rnd(c.box.x - o.x), y: rnd(c.box.y - o.y) } });
      lifted.push(c.id);
    });
    ops.push({ op: 'remove', id: f.id });
  }
  return { ops, label: named('Ungroup', frames), select: { ids: lifted } };
}

function planDuplicate(index: ReadonlyMap<string, GeoNode>, ids: readonly string[], nameFor?: (base: string) => string): PlanResult {
  const members = topMost(index, ids);
  if (!members.length) return undefined;
  const refs: string[] = [];
  const ops: DocOp[] = members.map((m, k) => {
    const ref = `dup${k}`;
    refs.push(ref);
    // Default names are renumbered (Figma: a copy of "Frame 1" = "Frame 2"); manual names stay.
    const name = copyName(m.name, nameFor);
    const rename = name ? { name } : {};
    if (m.type === 'board') return { op: 'duplicate', id: m.id, patch: { x: rnd(m.x + m.box.w + BOARD_GAP), ...rename }, ref };
    if (m.absolute) return { op: 'duplicate', id: m.id, patch: { x: rnd(m.x + DUPLICATE_OFFSET), y: rnd(m.y + DUPLICATE_OFFSET), ...rename }, ref };
    return name ? { op: 'duplicate', id: m.id, patch: rename, ref } : { op: 'duplicate', id: m.id, ref };
  });
  return { ops, label: named('Duplicate', members), select: { refs } };
}

const STATE_KEY: Record<LayerStateAction, 'hidden' | 'locked' | 'flipX' | 'flipY'> = { hide: 'hidden', lock: 'locked', 'flip-h': 'flipX', 'flip-v': 'flipY' };

/**
 * Toggle layer status (Figma): Show/Hide and Lock/Unlock — all members already on → turn off, otherwise
 * turn all on (one commit). Flip toggles each member on its own. `false` is stored as the key removed.
 */
function planLayerState(index: ReadonlyMap<string, GeoNode>, ids: readonly string[], kind: LayerStateAction): PlanResult {
  const members = topMost(index, ids).filter((m) => m.type !== 'board');
  if (!members.length) return undefined;
  const key = STATE_KEY[kind];
  const flip = kind === 'flip-h' || kind === 'flip-v';
  const allOn = members.every((m) => m[key] === true);
  const ops: DocOp[] = members.map((m) => ({ op: 'update', id: m.id, patch: { [key]: (flip ? m[key] !== true : !allOn) ? true : null } }));
  const verb = kind === 'hide' ? (allOn ? 'Show' : 'Hide') : kind === 'lock' ? (allOn ? 'Unlock' : 'Lock') : kind === 'flip-h' ? 'Flip horizontal' : 'Flip vertical';
  return { ops, label: named(verb, members) };
}

function planDelete(index: ReadonlyMap<string, GeoNode>, ids: readonly string[]): PlanResult {
  const members = topMost(index, ids);
  if (!members.length) return undefined;
  return { ops: members.map((m) => ({ op: 'remove', id: m.id })), label: named('Delete', members), select: { ids: [] } };
}

/** One z step: selected members swap with an unselected sibling in front (forward) / behind (backward). */
function planZOrder(scene: readonly GeoNode[], index: ReadonlyMap<string, GeoNode>, ids: readonly string[], dir: 'forward' | 'backward'): PlanResult {
  const members = topMost(index, ids);
  if (!members.length) return undefined;
  const sel = new Set(members.map((m) => m.id));
  const parents = [...new Set(members.map((m) => m.parentId ?? ''))];
  const ops: DocOp[] = [];
  for (const p of parents) {
    const order = (p ? (index.get(p)?.children ?? []) : scene).map((n) => n.id);
    const parentId = p || null;
    if (dir === 'forward') {
      for (let i = order.length - 2; i >= 0; i--) {
        if (sel.has(order[i]!) && !sel.has(order[i + 1]!)) {
          [order[i], order[i + 1]] = [order[i + 1]!, order[i]!];
          ops.push({ op: 'move', id: order[i + 1]!, parentId, index: i + 1 });
        }
      }
    } else {
      for (let i = 1; i < order.length; i++) {
        if (sel.has(order[i]!) && !sel.has(order[i - 1]!)) {
          [order[i], order[i - 1]] = [order[i - 1]!, order[i]!];
          ops.push({ op: 'move', id: order[i - 1]!, parentId, index: i - 1 });
        }
      }
    }
  }
  if (!ops.length) return undefined;
  return { ops, label: named(dir === 'forward' ? 'Bring forward' : 'Send backward', members) };
}

/** Align reference box: bounding box of the selection (≥2), or the parent for a single non-board node. */
function alignReference(index: ReadonlyMap<string, GeoNode>, members: readonly GeoNode[]): Box | undefined {
  if (members.length >= 2) return unionBox(members.map((m) => m.box));
  const only = members[0];
  return only?.parentId ? index.get(only.parentId)?.box : undefined;
}

/** Move op for an absolute node/board to the target box (only changed axes). */
function shiftOp(n: GeoNode, dx: number, dy: number): DocOp | undefined {
  const patch: Record<string, number> = {};
  const x = rnd(n.x + dx);
  const y = rnd(n.y + dy);
  if (x !== n.x) patch.x = x;
  if (y !== n.y) patch.y = y;
  return Object.keys(patch).length ? { op: 'update', id: n.id, patch } : undefined;
}

function planAlign(index: ReadonlyMap<string, GeoNode>, ids: readonly string[], kind: AlignAction): PlanResult {
  const members = topMost(index, ids);
  const ref = alignReference(index, members);
  if (!ref) return undefined;
  const ops: DocOp[] = [];
  for (const n of members) {
    if (!n.absolute) continue;
    const b = n.box;
    let dx = 0;
    let dy = 0;
    if (kind === 'align-left') dx = ref.x - b.x;
    else if (kind === 'align-center') dx = ref.x + ref.w / 2 - (b.x + b.w / 2);
    else if (kind === 'align-right') dx = ref.x + ref.w - (b.x + b.w);
    else if (kind === 'align-top') dy = ref.y - b.y;
    else if (kind === 'align-middle') dy = ref.y + ref.h / 2 - (b.y + b.h / 2);
    else dy = ref.y + ref.h - (b.y + b.h);
    const op = shiftOp(n, dx, dy);
    if (op) ops.push(op);
  }
  if (!ops.length) return undefined;
  const title = { 'align-left': 'Align left', 'align-center': 'Align center', 'align-right': 'Align right', 'align-top': 'Align top', 'align-middle': 'Align middle', 'align-bottom': 'Align bottom' }[kind];
  return { ops, label: named(title, members) };
}

function planDistribute(index: ReadonlyMap<string, GeoNode>, ids: readonly string[], kind: DistributeAction): PlanResult {
  const nodes = topMost(index, ids).filter((n) => n.absolute);
  if (nodes.length < 3) return undefined;
  const h = kind === 'distribute-h';
  const start = (b: Box) => (h ? b.x : b.y);
  const size = (b: Box) => (h ? b.w : b.h);
  const sorted = [...nodes].sort((a, b) => start(a.box) - start(b.box) || a.id.localeCompare(b.id));
  const first = sorted[0]!;
  const last = sorted[sorted.length - 1]!;
  const span = start(last.box) + size(last.box) - start(first.box);
  const gap = (span - sorted.reduce((s, n) => s + size(n.box), 0)) / (sorted.length - 1);
  const ops: DocOp[] = [];
  let cursor = start(first.box) + size(first.box) + gap;
  for (const n of sorted.slice(1, -1)) {
    const d = cursor - start(n.box);
    const op = shiftOp(n, h ? d : 0, h ? 0 : d);
    if (op) ops.push(op);
    cursor += size(n.box) + gap;
  }
  if (!ops.length) return undefined;
  return { ops, label: named(h ? 'Distribute horizontally' : 'Distribute vertically', sorted) };
}

/**
 * Tidy up (Figma ⌃⌥T): selected absolute nodes in one parent are arranged in a neat grid. Rows are detected from the order of
 * y centres (a node joins the running row when its centre is within that row's vertical range), columns sorted by x. Horizontal
 * spacing = average space between nodes in a row (≥ 0, rounded), vertical spacing = average space between rows;
 * the grid's top left stays at the top left of the original selection.
 */
export function planTidyUp(index: ReadonlyMap<string, GeoNode>, ids: readonly string[]): PlanResult {
  const nodes = topMost(index, ids).filter((n) => n.absolute && !composite(n));
  if (nodes.length < 2 || new Set(nodes.map((n) => n.parentId ?? '')).size > 1) return undefined;
  const byY = [...nodes].sort((a, b) => a.box.y + a.box.h / 2 - (b.box.y + b.box.h / 2) || a.box.x - b.box.x);
  const rows: GeoNode[][] = [];
  let bottom = -Infinity;
  for (const n of byY) {
    const cy = n.box.y + n.box.h / 2;
    const row = rows[rows.length - 1];
    if (row && cy <= bottom) {
      row.push(n);
      bottom = Math.max(bottom, n.box.y + n.box.h);
    } else {
      rows.push([n]);
      bottom = n.box.y + n.box.h;
    }
  }
  for (const r of rows) r.sort((a, b) => a.box.x - b.box.x || a.id.localeCompare(b.id));
  const gapsX = rows.flatMap((r) => r.slice(1).map((n, i) => n.box.x - (r[i]!.box.x + r[i]!.box.w)));
  const rowTop = (r: readonly GeoNode[]) => Math.min(...r.map((n) => n.box.y));
  const rowBottom = (r: readonly GeoNode[]) => Math.max(...r.map((n) => n.box.y + n.box.h));
  const gapsY = rows.slice(1).map((r, i) => rowTop(r) - rowBottom(rows[i]!));
  const avg = (xs: readonly number[]) => (xs.length ? Math.max(0, Math.round(xs.reduce((s, v) => s + v, 0) / xs.length)) : 0);
  const gx = gapsX.length ? avg(gapsX) : 0;
  const gy = gapsY.length ? avg(gapsY) : gx;
  const left = Math.min(...nodes.map((n) => n.box.x));
  // Columns align across rows: width of column i = widest node in that column.
  const cols = Math.max(...rows.map((r) => r.length));
  const colW = Array.from({ length: cols }, (_, i) => Math.max(0, ...rows.map((r) => r[i]?.box.w ?? 0)));
  const ops: DocOp[] = [];
  let y = rowTop(rows[0]!);
  for (const r of rows) {
    let x = left;
    r.forEach((n, i) => {
      const op = shiftOp(n, x - n.box.x, y - n.box.y);
      if (op) ops.push(op);
      x += (rows.length > 1 ? colW[i]! : n.box.w) + gx;
    });
    y += Math.max(...r.map((n) => n.box.h)) + gy;
  }
  if (!ops.length) return undefined;
  return { ops, label: named('Tidy up', nodes) };
}

/** Composite address (instance content, AD-12): can only be updated/reset, not moved/deleted/duplicated. */
const composite = (n: GeoNode) => n.id.includes('/');
/** Actions that move/delete/copy stored nodes: disabled when the selection contains a composite address. */
const STRUCTURAL: ReadonlySet<EditAction> = new Set<EditAction>(['group', 'ungroup', 'duplicate', 'delete', 'forward', 'backward', 'front', 'back', 'wrap-frame', 'auto-layout', 'unlayout', 'fit-content']);
/** Name of the master made by Create component from several layers (wrapper frame). */
export const COMPONENT_FRAME_NAME = 'Component';
const EMPTY_COMPONENT = { props: [], slots: [] };

/** Ancestors of `n` in the scene (nearest parent first). */
function ancestors(index: ReadonlyMap<string, GeoNode>, n: GeoNode): GeoNode[] {
  const out: GeoNode[] = [];
  for (let p = n.parentId ? index.get(n.parentId) : undefined; p; p = p.parentId ? index.get(p.parentId) : undefined) out.push(p);
  return out;
}

/**
 * Create component (design ZHqtv): one non-board/non-instance node → `setComponent`; several nodes of one parent (or
 * one instance) → wrapped in a frame (group plan), named, then that frame becomes the master. One request.
 */
function planCreateComponent(scene: readonly GeoNode[], index: ReadonlyMap<string, GeoNode>, ids: readonly string[]): PlanResult {
  const members = topMost(index, ids);
  if (!members.length) return undefined;
  if (members.some((m) => m.type === 'board')) return { error: "Boards can't become components" };
  if (members.some((m) => composite(m) || ancestors(index, m).some((a) => composite(a) || a.component === 'instance'))) return { error: "Layers inside an instance can't become components" };
  // Masters cannot nest (AD-12): an existing master cannot become/be wrapped in a new master.
  if (members.some((m) => m.component === 'master')) return { error: 'This layer is already a component' };
  if (members.some((m) => ancestors(index, m).some((a) => a.component === 'master'))) return { error: "Layers inside a component can't become components" };
  const only = members.length === 1 ? members[0]! : undefined;
  if (only && only.component !== 'instance') {
    return { ops: [{ op: 'setComponent', id: only.id, component: EMPTY_COMPONENT }], label: label(`Create component ${only.name}`), select: { ids: [only.id] } };
  }
  const group = planGroup(scene, index, ids);
  if (group && 'error' in group && group.error === SAME_PARENT) return { error: 'Select layers in the same parent to create a component' };
  if (!group || 'error' in group) return group;
  return {
    ops: [...group.ops, { op: 'update', id: '@group', patch: { name: COMPONENT_FRAME_NAME } }, { op: 'setComponent', id: '@group', component: EMPTY_COMPONENT }],
    label: label(`Create component from ${members.length === 1 ? members[0]!.name : `${members.length} layers`}`),
    select: { refs: ['group'] },
  };
}

/** Detach (AD-12): one `detach` op with ref per selected instance; selection = the detached nodes. */
function planDetach(index: ReadonlyMap<string, GeoNode>, ids: readonly string[]): PlanResult {
  const instances = topMost(index, ids).filter((n) => n.component === 'instance' && !composite(n));
  if (!instances.length) return undefined;
  const refs = instances.map((_, k) => `det${k}`);
  return {
    ops: instances.map((n, k) => ({ op: 'detach', id: n.id, ref: refs[k]! })),
    label: label(instances.length === 1 ? `Detach ${instances[0]!.name}` : `Detach ${instances.length} instances`),
    select: { refs },
  };
}

/** Plan action `kind` for selection `ids` in `scene`. */
/** `pageId` = active page: target of the wrapper frame of free nodes (v20) on Group/Frame/Auto layout on the canvas. */
export function planAction(kind: EditAction, scene: readonly GeoNode[], ids: readonly string[], pageId?: string, nameFor?: (base: string) => string): PlanResult {
  const index = indexGeo(scene);
  if (STRUCTURAL.has(kind) && topMost(index, ids).some(composite)) return undefined;
  switch (kind) {
    case 'copy-png':
      // Not a document op: Viewer exports the node PNG to the clipboard (export route + navigator.clipboard).
      return undefined;
    case 'create-component':
      return planCreateComponent(scene, index, ids);
    case 'detach':
      return planDetach(index, ids);
    case 'group':
      return planGroup(scene, index, ids, 'Group', 'none', pageId, nameFor);
    case 'ungroup':
      return planUngroup(scene, index, ids);
    case 'duplicate':
      return planDuplicate(index, ids, nameFor);
    case 'delete':
      return planDelete(index, ids);
    case 'forward':
    case 'backward':
      return planZOrder(scene, index, ids, kind);
    case 'front':
    case 'back':
      return planZEdge(scene, index, ids, kind);
    case 'wrap-frame':
      return planGroup(scene, index, ids, 'Frame', 'none', pageId, nameFor);
    case 'auto-layout':
      return planAutoLayout(scene, index, ids, pageId, nameFor);
    case 'unlayout':
      return planUnlayout(scene, index, ids);
    case 'fit-content':
      return planFitContent(scene, index, ids);
    case 'distribute-h':
    case 'distribute-v':
      return planDistribute(index, ids, kind);
    case 'tidy-up':
      return planTidyUp(index, ids);
    case 'hide':
    case 'lock':
    case 'flip-h':
    case 'flip-v':
      return planLayerState(index, ids, kind);
    default:
      return planAlign(index, ids, kind);
  }
}

/**
 * Action availability for menus/panels: structural (the action applies to this selection), not "will change something" —
 * except z-order, disabled when the selection is already frontmost/backmost.
 */
export function actionState(scene: readonly GeoNode[], ids: readonly string[]): Record<EditAction, boolean> {
  const index = indexGeo(scene);
  const members = topMost(index, ids);
  const any = members.length > 0;
  const absolute = members.filter((m) => m.absolute);
  const parent = members[0]?.parentId;
  const canAlign = absolute.length > 0 && (members.length >= 2 || (members.length === 1 && parent !== undefined));
  const out = {} as Record<EditAction, boolean>;
  for (const a of ALIGN_ACTIONS) out[a] = canAlign;
  for (const a of DISTRIBUTE_ACTIONS) out[a] = absolute.length >= 3;
  const structural = any && !members.some(composite);
  out.group = structural && members.every((m) => m.type !== 'board' && m.parentId !== undefined && m.parentId === parent);
  out.ungroup = structural && members.some((m) => m.type === 'frame' && m.component !== 'instance' && m.parentId !== undefined && m.children.length > 0);
  out.duplicate = structural;
  // Copy as PNG (design 11): exactly one stored node — the daemon cannot render composite addresses (instance content).
  out['copy-png'] = members.length === 1 && !composite(members[0]!);
  out.delete = structural;
  out.forward = structural && planZOrder(scene, index, ids, 'forward') !== undefined;
  out.backward = structural && planZOrder(scene, index, ids, 'backward') !== undefined;
  out.front = structural && members.some((m) => planZEdge(scene, index, [m.id], 'front') !== undefined);
  out.back = structural && members.some((m) => planZEdge(scene, index, [m.id], 'back') !== undefined);
  out['wrap-frame'] = out.group;
  out['auto-layout'] = structural && (members.some((m) => m.type !== 'frame' || m.layout === 'none' || m.layout === undefined) || members.length > 1);
  out.unlayout = structural && members.some((m) => m.layout === 'row' || m.layout === 'column' || m.layout === 'grid');
  out['fit-content'] = structural && members.some((m) => (m.type === 'frame' || m.type === 'board') && m.absolute && m.children.length > 0);
  const create = planCreateComponent(scene, index, ids);
  out['create-component'] = create !== undefined && !('error' in create);
  out.detach = planDetach(index, ids) !== undefined;
  out['tidy-up'] = planTidyUp(index, ids) !== undefined;
  // Show/Hide, Lock, Flip: all child nodes (boards have no such state).
  const states = any && members.every((m) => m.type !== 'board');
  for (const a of LAYER_STATE_ACTIONS) out[a] = states;
  return out;
}

/** Nodes that can be nudged: the caller reads stored x/y from the current document (not possibly stale geometry). */
export type NudgeNode = { id: string; name: string; absolute: boolean; x: number; y: number };
/** Arrow nudge: Δ for absolute nodes/boards; flow nodes are ignored. */
export function nudgeOps(nodes: readonly NudgeNode[], dx: number, dy: number): EditPlan | undefined {
  const movable = nodes.filter((n) => n.absolute);
  const ops = moveOps(movable.map((n) => ({ id: n.id, type: '', name: n.name, box: { x: 0, y: 0, w: 0, h: 0 }, parentId: undefined, absolute: true, x: n.x, y: n.y, layout: undefined, children: [] })), dx, dy);
  if (!ops.length) return undefined;
  return { ops, label: label(movable.length === 1 ? `Nudge ${movable[0]!.name}` : `Nudge ${movable.length} layers`) };
}

/**
 * Nudge nodes from the selection: top members in the scene, x/y from the stored document (`stored`, not geometry that is stale
 * until the board remounts); an absolute node without stored x/y = 0; a node not in the document → geometry.
 */
export function nudgeNodes(scene: readonly GeoNode[], ids: readonly string[], stored: (id: string) => Record<string, unknown> | undefined): NudgeNode[] {
  return topMost(indexGeo(scene), ids).map((g) => {
    const s = stored(g.id);
    const num = (v: unknown, fallback: number) => (typeof v === 'number' ? v : s ? 0 : fallback);
    return { id: g.id, name: g.name, absolute: g.absolute, x: num(s?.x, g.x), y: num(s?.y, g.y) };
  });
}

/** Selection after a successful plan: `ids` directly, `refs` mapped through the response `refs`; undefined = unchanged. */
export function selectionAfter(plan: EditPlan, refs: Readonly<Record<string, string>>): string[] | undefined {
  const s = plan.select;
  if (s?.ids) return [...s.ids];
  if (s?.refs) return s.refs.flatMap((r) => (refs[r] ? [refs[r]!] : []));
  return undefined;
}

/** Keyboard event shape read by `shortcutAction`/`viewShortcut`. */
export type ShortcutKey = { key: string; code: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean };
const ALIGN_CODES: Record<string, EditAction> = { KeyA: 'align-left', KeyH: 'align-center', KeyD: 'align-right', KeyW: 'align-top', KeyV: 'align-middle', KeyS: 'align-bottom' };
const DISTRIBUTE_CODES: Record<string, EditAction> = { KeyH: 'distribute-h', KeyV: 'distribute-v' };
const ARROWS: Record<string, readonly [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

/** Figma parity text styles (spec-canvas-shortcuts): mapped to text node property patches by `textStyleOps`. */
export type TextStyleKey = 'bold' | 'italic' | 'underline' | 'size+' | 'size-' | 'weight+' | 'weight-' | 'spacing+' | 'spacing-' | 'leading+' | 'leading-' | 'align-left' | 'align-right';

/** Edit intents that are not direct `EditAction`s: selection navigation, rename, rotate, resize, and text styles. */
export type ShortcutIntent =
  | { action: EditAction }
  | { selectAll: true }
  | { selectInverse: true }
  | { selectSimilar: true }
  | { newSection: true }
  | { enter: true }
  | { parent: true }
  | { sibling: 1 | -1 }
  | { rename: true }
  | { gotoMain: true }
  | { multiVariant: true }
  | { copy: true }
  | { cut: true }
  | { pasteOver: true }
  | { pasteReplace: true }
  | { copyProps: true }
  | { pasteProps: true }
  | { swapFill: true }
  | { rotate: number }
  | { resize: readonly [number, number] }
  | { textStyle: TextStyleKey }
  | { nudge: readonly [number, number] };

/**
 * Action shortcuts (edit level): Delete/Backspace, Ctrl/⌘+G (Shift = ungroup, Ctrl+Backspace too), Ctrl/⌘+D,
 * Ctrl/⌘+Shift+C (Copy as PNG), Ctrl/⌘+] / [ one step and `]`/`[` or Ctrl/⌘+Shift+]/[ to the end,
 * Ctrl/⌘+Alt+G frame selection, Alt+A/H/D/W/V/S align, Alt+Shift+H/V distribute, Alt+Shift+A remove auto layout,
 * Ctrl/⌘+A select all, Ctrl/⌘+Shift+A inverse, Shift+A auto layout, Ctrl/⌘+Alt+Shift+R fit content,
 * Enter into / Shift+Enter or `\` to parent, Tab/Shift+Tab sibling, Ctrl/⌘+R rename,
 * Ctrl/⌘+Alt+Shift+K to master, Q multi-edit variants, Ctrl/⌘+Alt+arrows rotate 1° (+Shift 15°),
 * Ctrl/⌘+C/X internal copy/cut, Ctrl/⌘+Shift+V/R paste over/to replace, Ctrl/⌘+Alt+C/V copy/paste properties,
 * Shift+X swap fill↔stroke,
 * Ctrl/⌘+Alt+L/R text align, Alt+arrows resize 1px (Shift 10px),
 * Ctrl/⌘+B/I/U and <>/, for text styles, arrows (Shift = 10px) nudge. `code` is used for Alt/&lt;&gt; (safe on macOS).
 */
const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

export function shortcutAction(e: ShortcutKey, { mac = IS_MAC }: { mac?: boolean } = {}): ShortcutIntent | undefined {
  const mod = e.ctrlKey || e.metaKey;
  const k = e.key.toLowerCase();
  // Ctrl/⌘+Alt(+Shift): components (K/B, Shift+K = to master), frame selection (G), fit content (Shift+R), rotate (arrows).
  if (mod && e.altKey) {
    if (e.code === 'ArrowUp' || e.code === 'ArrowDown') return { rotate: (e.code === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 15 : 1) };
    // Figma parity (macOS): Ctrl+Alt+H/V = distribute spacing (alias of Alt+Shift+H/V); Ctrl/⌘+Alt+] / [ = frontmost/backmost.
    // macOS only: on Windows Ctrl+Alt+V is paste properties.
    if (mac && e.ctrlKey && !e.metaKey && !e.shiftKey && DISTRIBUTE_CODES[e.code]) return { action: DISTRIBUTE_CODES[e.code]! };
    if (!e.shiftKey && (e.code === 'BracketRight' || e.code === 'BracketLeft')) return { action: e.code === 'BracketRight' ? 'front' : 'back' };
    if (e.shiftKey) return e.code === 'KeyK' ? { gotoMain: true } : e.code === 'KeyR' ? { action: 'fit-content' } : undefined;
    if (e.code === 'Comma' || e.code === 'Period') return { textStyle: `weight${e.code === 'Comma' ? '-' : '+'}` };
    if (e.key === 'Enter') return undefined;
    // ⌃⌥T (Figma Tidy up; Windows Ctrl+Alt+T).
    if (e.code === 'KeyT' && e.ctrlKey && !e.metaKey) return { action: 'tidy-up' };
    // ⌥⌘A / Ctrl+Alt+A (Figma "Select matching layers").
    if (e.code === 'KeyA') return { selectSimilar: true };
    return e.code === 'KeyK'
      ? { action: 'create-component' }
      : e.code === 'KeyB'
        ? { action: 'detach' }
        : e.code === 'KeyG'
          ? { action: 'wrap-frame' }
          : e.code === 'KeyC'
            ? { copyProps: true }
            : e.code === 'KeyV'
              ? { pasteProps: true }
              : e.code === 'KeyL'
                ? { textStyle: 'align-left' }
                : e.code === 'KeyR'
                  ? { textStyle: 'align-right' }
                  : undefined;
  }
  if (!mod && !e.altKey && !e.shiftKey && (e.key === 'Delete' || e.key === 'Backspace')) return { action: 'delete' };
  if (mod && !e.altKey) {
    if (k === 'g') return { action: e.shiftKey ? 'ungroup' : 'group' };
    if (k === 'c' && e.shiftKey) return { action: 'copy-png' };
    if (k === 'a' && e.shiftKey) return { selectInverse: true };
    if (e.code === 'BracketRight' || e.code === 'BracketLeft') return { action: e.code === 'BracketRight' ? (e.shiftKey ? 'front' : 'forward') : e.shiftKey ? 'back' : 'backward' };
    if (e.key === 'Backspace') return { action: 'ungroup' };
    if (e.shiftKey) {
      // Ctrl/⌘+Shift+V paste over selection, Ctrl/⌘+Shift+R paste to replace (paritas Figma).
      if (e.code === 'KeyV') return { pasteOver: true };
      if (e.code === 'KeyR') return { pasteReplace: true };
      if (e.code === 'KeyH') return { action: 'hide' };
      if (e.code === 'KeyL') return { action: 'lock' };
      if (e.code === 'Comma' || e.code === 'Period') return { textStyle: `size${e.code === 'Comma' ? '-' : '+'}` };
      return undefined;
    }
    if (k === 'd') return { action: 'duplicate' };
    // Ctrl/⌘+C/X: internal clipboard ($lakar envelope in text/plain + image/png). Ctrl+V goes through the paste event.
    if (k === 'c') return { copy: true };
    if (k === 'x') return { cut: true };
    if (k === 'a') return { selectAll: true };
    if (k === 'r') return { rename: true };
    if (k === 'b') return { textStyle: 'bold' };
    if (k === 'i') return { textStyle: 'italic' };
    if (k === 'u') return { textStyle: 'underline' };
    return undefined;
  }
  if (e.altKey && !mod) {
    if (e.code === 'Comma' || e.code === 'Period') return { textStyle: `${e.shiftKey ? 'leading' : 'spacing'}${e.code === 'Comma' ? '-' : '+'}` };
    if (e.shiftKey && e.code === 'KeyA') return { action: 'unlayout' };
    // Alt+panah: resize 1px (Shift 10px) — →/↓ membesar, ←/↑ mengecil (paritas Figma).
    const rs = ARROWS[e.key];
    if (rs) return { resize: [rs[0] * (e.shiftKey ? 10 : 1), rs[1] * (e.shiftKey ? 10 : 1)] };
    const a = (e.shiftKey ? DISTRIBUTE_CODES : ALIGN_CODES)[e.code];
    return a ? { action: a } : undefined;
  }
  if (e.shiftKey && !mod) {
    if (e.key === 'Tab') return { sibling: -1 };
    if (e.code === 'KeyX') return { swapFill: true };
    if (e.code === 'KeyA') return { action: 'auto-layout' };
    if (e.code === 'KeyH') return { action: 'flip-h' };
    // ⇧S (Figma Section): selected boards go into a new section.
    if (e.code === 'KeyS') return { newSection: true };
    if (e.code === 'KeyV') return { action: 'flip-v' };
    if (e.key === 'Enter') return { parent: true };
    const big = ARROWS[e.key];
    if (big) return { nudge: [big[0] * 10, big[1] * 10] };
    return undefined;
  }
  if (e.key === 'Tab') return { sibling: 1 };
  if (e.key === 'Enter') return { enter: true };
  if (e.key === '\\') return { parent: true };
  if (e.key === ']') return { action: 'front' };
  if (e.key === '[') return { action: 'back' };
  if (e.code === 'KeyQ') return { multiVariant: true };
  const arrow = ARROWS[e.key];
  if (arrow) return { nudge: [arrow[0], arrow[1]] };
  return undefined;
}

/** View keys (still work when the document is read-only): panel tabs, comments/cursor, outline, shortcuts, present, focus cycle. */
export type ViewKey = 'tab' | 'toggle-proto' | 'present' | 'comments' | 'cursors' | 'outline' | 'shortcuts' | 'focus-cycle' | 'quick-actions';

/**
 * View level shortcuts (spec-canvas-shortcuts): Shift+E Design↔Prototype tab, Alt+Digit1..4 panel tab N,
 * Shift+C hide comment pins, Ctrl/⌘+Alt+\ agent cursor, Ctrl/⌘+Shift+? shortcuts panel,
 * Shift+Space or Ctrl/⌘+Alt+Enter present, F6 cycle region focus. `tab` carries index 0..3.
 */
export function viewShortcut(e: ShortcutKey): { view: ViewKey; tab?: number } | undefined {
  const mod = e.ctrlKey || e.metaKey;
  if (e.key === 'F6' && !mod && !e.altKey) return { view: 'focus-cycle' };
  if (mod && e.altKey && e.key === 'Enter' && !e.shiftKey) return { view: 'present' };
  if (mod && e.altKey && (e.key === '\\' || e.code === 'Backslash')) return { view: 'cursors' };
  if (mod && e.shiftKey && !e.altKey && e.code === 'KeyO') return { view: 'outline' };
  if (mod && e.shiftKey && !e.altKey && (e.key === '?' || e.code === 'Slash')) return { view: 'shortcuts' };
  // ⌘/ / Ctrl+/ (Figma Quick actions).
  if (mod && !e.shiftKey && !e.altKey && (e.key === '/' || e.code === 'Slash')) return { view: 'quick-actions' };
  if (e.shiftKey && !mod && !e.altKey) {
    if (e.code === 'KeyE') return { view: 'toggle-proto' };
    if (e.code === 'KeyC') return { view: 'comments' };
    if (e.code === 'KeyO') return { view: 'outline' };
    // ⇧I = quick insert in Figma → Assets tab (Lakar component panel).
    if (e.code === 'KeyI') return { view: 'tab', tab: 1 };
    if (e.code === 'Space') return { view: 'present' };
    return undefined;
  }
  if (e.altKey && !mod && !e.shiftKey && e.code.startsWith('Digit')) {
    const n = Number(e.code.slice(5));
    // Figma parity: ⌥1/2/3 = left sidebar tabs (Layers/Assets/Comments in Lakar).
    if (n >= 1 && n <= 3) return { view: 'tab', tab: n - 1 };
  }
  return undefined;
}

// --- Seleksi navigasi (paritas Figma) ---

/** Ctrl+Shift+A: invert the selection within `selectAllIds` scope (siblings of the primary board / boards when nothing is selected). */
export function selectInverseIds(scene: readonly GeoNode[], ids: readonly string[]): string[] {
  const sel = new Set(ids);
  return selectAllIds(scene, ids).filter((id) => !sel.has(id));
}

/** An unused new section name: "Section", then "Section 2", "Section 3", … */
export function nextSectionName(existing: Iterable<string | undefined>): string {
  const used = new Set([...existing].filter((x): x is string => typeof x === 'string'));
  if (!used.has('Section')) return 'Section';
  let i = 2;
  while (used.has(`Section ${i}`)) i++;
  return `Section ${i}`;
}

/**
 * ⌥⌘A (Figma "Select matching layers"): all nodes on the page whose signature (`sig`: type + main styles, from the
 * document) equals one of the selected nodes. Instance content (composite addresses) and hidden/locked layers
 * are skipped; boards only take part when the source is a board.
 */
export function selectSimilarIds(scene: readonly GeoNode[], ids: readonly string[], sig: (id: string) => string | undefined): string[] {
  const want = new Set(ids.map(sig).filter((x): x is string => x !== undefined));
  if (!want.size) return [...ids];
  const out: string[] = [];
  const walk = (n: GeoNode) => {
    if (isUnpickable(n) || n.id.includes('/')) return;
    const k = sig(n.id);
    if (k !== undefined && want.has(k)) out.push(n.id);
    if (n.component !== 'instance') n.children.forEach(walk);
  };
  scene.forEach(walk);
  return out;
}

/** Enter (Figma): one selected container (frame/board/instance with children) → the first child; otherwise undefined. */
export function enterChildId(scene: readonly GeoNode[], ids: readonly string[]): string | undefined {
  if (ids.length !== 1) return undefined;
  const n = indexGeo(scene).get(ids[0]!);
  return n && (n.type === 'frame' || n.type === 'board' || n.component === 'instance') && n.children.length ? n.children[0]!.id : undefined;
}

/** Shift+Enter or `\`: the parent of the primary (last selected) node; board → undefined (already the top). */
export function parentIdOf(scene: readonly GeoNode[], ids: readonly string[]): string | undefined {
  const index = indexGeo(scene);
  const primary = [...ids].reverse().map((id) => index.get(id)).find((n) => n !== undefined);
  return primary?.parentId;
}

/** Tab/Shift+Tab: next/previous sibling of the primary node; at the end → undefined (no wrap). */
export function siblingIdOf(scene: readonly GeoNode[], ids: readonly string[], dir: 1 | -1): string | undefined {
  const index = indexGeo(scene);
  const primary = [...ids].reverse().map((id) => index.get(id)).find((n) => n !== undefined);
  if (!primary) return undefined;
  const siblings = siblingsOf(scene, index, primary);
  const at = siblings.findIndex((s) => s.id === primary.id);
  return siblings[at + dir]?.id;
}

// --- Ops from stored values (rotate, text styles) ---

/** Node for `rotateOps`/`resizeOps`/`textStyleOps`: id + relevant stored properties (from `findNode`, not geometry). */
export type StyledNode = { id: string; name: string; type: string; rotation?: number; width?: number; height?: number; weight?: number; style?: string; decoration?: string; size?: number; lineHeight?: number; letterSpacing?: number; fills?: unknown[]; stroke?: unknown };

/** Alt+arrows (Figma parity): resize 1px/10px — →/↓ grows, ←/↑ shrinks; board/composite and non-numbers (hug/fill) are skipped. */
export function resizeOps(nodes: readonly StyledNode[], dw: number, dh: number): EditPlan | undefined {
  const sizable = nodes.filter((n) => n.type !== 'board' && !n.id.includes('/'));
  const ops: DocOp[] = [];
  const changed: StyledNode[] = [];
  for (const n of sizable) {
    const patch: Record<string, unknown> = {};
    if (dw !== 0 && typeof n.width === 'number') patch.width = Math.max(1, n.width + dw);
    if (dh !== 0 && typeof n.height === 'number') patch.height = Math.max(1, n.height + dh);
    if (Object.keys(patch).length) {
      ops.push({ op: 'update', id: n.id, patch });
      changed.push(n);
    }
  }
  if (!ops.length) return undefined;
  return { ops, label: label(changed.length === 1 ? `Resize ${changed[0]!.name}` : `Resize ${changed.length} layers`) };
}

/** Ctrl/⌘+Alt+arrows: `rotation += deg` on every selected node that can rotate (not a board/composite address). */
export function rotateOps(nodes: readonly StyledNode[], deg: number): EditPlan | undefined {
  const rotatable = nodes.filter((n) => n.type !== 'board' && !n.id.includes('/'));
  if (!rotatable.length) return undefined;
  return {
    ops: rotatable.map((n) => ({ op: 'update', id: n.id, patch: { rotation: (n.rotation ?? 0) + deg } })),
    label: label(rotatable.length === 1 ? `Rotate ${rotatable[0]!.name}` : `Rotate ${rotatable.length} layers`),
  };
}

/**
 * Shift+X (Figma parity): swap the first fill color (one that has `color`) with `stroke.color`.
 * Nodes without a color pair (empty/non-color fill or stroke) are skipped; board/composite skipped.
 */
export function swapFillOps(nodes: readonly StyledNode[]): EditPlan | undefined {
  const ops: DocOp[] = [];
  const changed: StyledNode[] = [];
  for (const n of nodes) {
    if (n.type === 'board' || n.id.includes('/') || !Array.isArray(n.fills) || typeof n.stroke !== 'object' || n.stroke === null) continue;
    const stroke = n.stroke as Record<string, unknown>;
    if (!('color' in stroke)) continue;
    const fi = n.fills.findIndex((f) => !!f && typeof f === 'object' && 'color' in (f as Record<string, unknown>));
    if (fi < 0) continue;
    const fills = [...n.fills] as Record<string, unknown>[];
    const fillColor = fills[fi]!.color;
    fills[fi] = { ...fills[fi]!, color: stroke.color };
    ops.push({ op: 'update', id: n.id, patch: { fills, stroke: { ...stroke, color: fillColor } } });
    changed.push(n);
  }
  if (!ops.length) return undefined;
  return { ops, label: label(changed.length === 1 ? `Swap fill and stroke on ${changed[0]!.name}` : `Swap fill and stroke on ${changed.length} layers`) };
}

const FONT_SIZES = [8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 32, 36, 40, 48, 56, 64, 72, 80, 96, 120, 144] as const;
const nextSize = (v: number, dir: 1 | -1): number => {
  if (dir > 0) return FONT_SIZES.find((s) => s > v) ?? v + 24;
  return [...FONT_SIZES].reverse().find((s) => s < v) ?? Math.max(1, v - 1);
};

/**
 * Figma text styles (Ctrl/⌘+B/I/U, Ctrl/⌘+Shift+<> size, Ctrl/⌘+Alt+<> weight, Alt+<> spacing, Alt+Shift+<> leading):
 * patch text node properties; token values (non-numbers) are skipped. Toggles: bold 400↔700, italic, underline.
 */
export function textStyleOps(nodes: readonly StyledNode[], key: TextStyleKey): EditPlan | undefined {
  const texts = nodes.filter((n) => n.type === 'text' && !n.id.includes('/'));
  const ops: DocOp[] = [];
  for (const t of texts) {
    const patch: Record<string, unknown> = {};
    if (key === 'bold') patch.weight = (t.weight ?? 400) >= 700 ? 400 : 700;
    else if (key === 'italic') patch.style = t.style === 'italic' ? 'normal' : 'italic';
    else if (key === 'underline') patch.decoration = t.decoration === 'underline' ? 'none' : 'underline';
    else if (key === 'align-left') patch.align = 'left';
    else if (key === 'align-right') patch.align = 'right';
    else if (key.startsWith('size')) patch.size = typeof t.size === 'number' ? nextSize(t.size, key === 'size+' ? 1 : -1) : undefined;
    else if (key.startsWith('weight')) {
      const w = (t.weight ?? 400) + (key === 'weight+' ? 100 : -100);
      patch.weight = Math.min(900, Math.max(100, w));
    } else if (key.startsWith('spacing')) patch.letterSpacing = typeof t.letterSpacing === 'number' || t.letterSpacing === undefined ? Math.round(((t.letterSpacing ?? 0) + (key === 'spacing+' ? 0.5 : -0.5)) * 100) / 100 : undefined;
    else if (key.startsWith('leading')) patch.lineHeight = typeof t.lineHeight === 'number' ? Math.max(1, t.lineHeight + (key === 'leading+' ? 4 : -4)) : undefined;
    if (Object.values(patch).every((v) => v === undefined)) continue;
    ops.push({ op: 'update', id: t.id, patch });
  }
  if (!ops.length) return undefined;
  const title = { bold: 'Bold', italic: 'Italic', underline: 'Underline' }[key as 'bold' | 'italic' | 'underline'] ?? 'Change text style';
  return { ops, label: label(texts.length === 1 ? `${title} ${texts[0]!.name}` : `${title} ${texts.length} text layers`) };
}

/** Ctrl+A: empty → all boards; primary board → its children (or that board when empty); node → all its siblings. */
export function selectAllIds(scene: readonly GeoNode[], ids: readonly string[]): string[] {
  const index = indexGeo(scene);
  const primary = [...ids].reverse().map((id) => index.get(id)).find((n) => n !== undefined);
  if (!primary) return scene.map((b) => b.id);
  if (primary.type === 'board') return primary.children.length ? primary.children.map((c) => c.id) : [primary.id];
  return siblingsOf(scene, index, primary).map((n) => n.id);
}

/** Commit inline text editing: same or empty content → no op (cancel). */
export function textEditPlan(id: string, name: string, before: string, after: string): EditPlan | undefined {
  if (after === before || after.trim() === '') return undefined;
  // Figma parity: a text layer name follows its content until renamed manually.
  const renamed = isAutoTextName(name, before) ? textLayerName(after) : name;
  const patch = renamed && renamed !== name ? { content: after, name: renamed } : { content: after };
  return { ops: [{ op: 'update', id, patch }], label: label(`Edit text ${name}`) };
}

/** Normalise `innerText` of a contentEditable element: CRLF → LF, one trailing `\n` left by `<br>` is dropped. */
export function normalizeEditedText(raw: string, endsWithBreak: boolean): string {
  const t = raw.replace(/\r\n?/g, '\n');
  return endsWithBreak && t.endsWith('\n') ? t.slice(0, -1) : t;
}
