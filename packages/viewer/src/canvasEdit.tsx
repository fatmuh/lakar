/// <reference lib="dom" />
// Editor gestures on the live canvas (editor-canvas story 4, design section 05 "Editor"): click/Shift/Ctrl/double-click selects
// nodes by hit-testing the live DOM geometry (`[data-lakar-id]` in the shadow root), marquee, moving absolute nodes/boards,
// reordering flow children (including moving into another flow container), and 8-handle resize. During a gesture there is only
// a local preview (temporary DOM styles + overlay); one `onCommit(ops)` at the end of the gesture (AD-7). Escape cancels.
// After a commit the preview is held until the touched board is remounted from the new rev (no jump back).
// Mouse/pen only: touch pointers never get here (Canvas keeps the existing pan/pinch/tap).
import { copyName, layerNamer } from './layerNames.js';
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from 'react';
import { findBoard } from '@lakar/render';
import { findRoot } from '@lakar/schema';
import type { DocOp, ResolvedDocument } from '@lakar/schema';
import {
  boxFrom,
  committedBox,
  HANDLES,
  hitPath,
  indexGeo,
  isPageRoot,
  lockAxis,
  marqueeNested,
  marqueeSelect,
  moveOps,
  normAngle,
  pickTarget,
  posBadge,
  reorderHint,
  duplicateOps,
  hugOps,
  duplicateTarget,
  reparentOps,
  reparentPlan,
  resizeBox,
  resizeBoxMod,
  resizeOp,
  rotateDelta,
  scaleBox,
  SECTION_PAD,
  sectionDrop,
  sectionRegions,
  sizeBadge,
  toggleSelection,
  unionBox,
  type Box,
  type DropPlan,
  type GeoNode,
  type Handle,
  type Point,
} from './gesture';
import { normalizeEditedText, textEditPlan } from './editActions';
import { measure, SNAP_TOLERANCE_PX, snapCandidates, snapMove, snapResize, type Guide, type Measure, type Snap } from './snap';
import { heldStatus, rebaseNodes, rebaseReorderNode, rebaseResize } from './liveChanges';
import { Icon } from './icons';
import { liveElement, measureBoard, measureRoot, pageGeometry } from './liveGeometry';
import { CLICK_SLOP } from './sheet';
import { instanceRootOf, isComposite, type ComponentInfo } from './componentModel';
import type { Camera } from './viewState';

export type EditBoard = { id: string; name: string; x: number; y: number; width: number; height: number; section?: string | undefined; free?: string | undefined };

/** Temporary style changer: the original value of each property is saved once, `restore` puts them all back. */
function styleSaver() {
  const saved = new Map<HTMLElement, Map<string, string>>();
  return {
    set(el: HTMLElement, prop: string, value: string) {
      let m = saved.get(el);
      if (!m) saved.set(el, (m = new Map()));
      if (!m.has(prop)) m.set(prop, el.style.getPropertyValue(prop));
      el.style.setProperty(prop, value);
    },
    restore() {
      for (const [el, m] of saved) for (const [p, v] of m) (v ? el.style.setProperty(p, v) : el.style.removeProperty(p));
      saved.clear();
    },
  };
}
type Saver = ReturnType<typeof styleSaver>;

/** `mounts` = mount counts of the touched boards when the gesture started (remount mid-gesture → rebase, story 3). */
type Base = { pointer: number; c0: Point; p0: Point; moved: boolean; mounts?: Record<string, number> };
type Gesture =
  | (Base & { kind: 'press'; picked: GeoNode; ids: string[]; collapse: string | undefined })
  | (Base & { kind: 'marquee'; p: Point; picked: GeoNode | undefined; candidates: GeoNode[]; base: string[]; shift: boolean; nested: boolean })
  | (Base & { kind: 'move'; d: Point; nodes: GeoNode[]; saver: Saver; snap?: Snap; p?: Point; plan?: DropPlan; ghosts?: Ghost[] })
  | (Base & { kind: 'reorder'; p: Point; node: GeoNode; plan: DropPlan; saver: Saver; ghost: HTMLElement | undefined; /** Alt held: duplicate (the original is not dimmed). */ alt?: boolean })
  | (Base & { kind: 'resize'; handle: Handle; members: GeoNode[]; from: Box; to: Box; saver: Saver; p?: Point; snap?: Snap })
  /** Rotate (Figma: drag outside a selection corner): degree Δ against each member's stored rotation, around its centre. */
  | (Base & { kind: 'rotate'; members: GeoNode[]; center: Point; a0: number; delta: number; saver: Saver; p?: Point });

/**
 * Preview held after a commit (agent-on-canvas story 3): valid until every touched board is mounted from a
 * document with rev ≥ the commit `rev` (`heldStatus`). Remount from an older rev (an agent commit arrived first) →
 * `apply` re-applies the preview to the new DOM through `extra` (only elements in the shadow root, not the host).
 */
/**
 * `awaitNew`: duplicating page roots (free nodes v20). The original root does not change so it is not remounted; the preview
 * is released once the document reaches the commit rev and every new page root (copy, id not in `awaitNew`) is mounted.
 */
type Held = { key: number; mounts: Record<string, number>; boxes: Map<string, Box>; saver: Saver; rev?: number; apply: (s: Saver) => void; extra?: Saver; ghosts?: Ghost[]; awaitNew?: ReadonlySet<string> };
/** Visual copy of the original node at the start position during Alt+drag (Figma-style duplicate): the original looks still, the copy moves. */
type Ghost = { el: HTMLElement; box: Box };
/** Active modifiers of a gesture step (pointer or keyboard): Shift = lock axis/ratio, Alt = duplicate/from centre. */
type Mods = { shift: boolean; alt: boolean };
const dropGhosts = (gs: readonly Ghost[] | undefined) => gs?.forEach((g) => g.el.remove());
let heldSeq = 0;

/** Maximum time between two presses to count as a double-click. */
const DOUBLE_MS = 400;

const HANDLE_CURSOR: Record<Handle, string> = { n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize', ne: 'nesw-resize', sw: 'nesw-resize', nw: 'nwse-resize', se: 'nwse-resize' };

export function useCanvasEdit({
  section,
  cam,
  boards,
  doc,
  active,
  hoverable,
  canEdit,
  onRefuse,
  selection,
  onSelectIds,
  onCommit,
  components,
  pastedTag,
  onEnterPath,
  pathEditing,
  measuring,
  spaceHeld,
  onDuplicate,
  externalHover,
  peerSelections,
}: {
  /** Selections of other room peers (Figma style): outline + name tag in the peer color; not clickable. `locks` = nodes being edited by a peer. */
  peerSelections?: readonly { key: string; name: string; color: string; ids: readonly string[]; locks?: readonly string[] }[] | undefined;
  /** Highlight from outside the canvas (Layers row hover): drawn like canvas hover when that layer is not selected. */
  externalHover?: string | undefined;
  /** Commit an Alt+drag (`duplicate` ops with `ref` dup0…): the copies are selected on success; commit rev or undefined. */
  onDuplicate?: ((ops: DocOp[], description: string) => Promise<number | undefined>) | undefined;
  /** Component info of the latest stored document (components epic story 4): master/instance markers, tags, breadcrumb. */
  components?: ComponentInfo | undefined;
  /** "Pasted · name" label under a node from an HTML paste (design rkIyP Pasted Tag), while that node is selected. */
  pastedTag?: { id: string; label: string } | undefined;
  /** Double-click a path → point edit mode (vector story 5); false = not possible (e.g. rotated), a normal click applies. */
  onEnterPath?: ((id: string) => boolean) | undefined;
  /** Point edit or pen mode running: selection box, handles and hover are not drawn (overlay owned by pathTools). */
  pathEditing?: boolean | undefined;
  /** Alt held (design section 11 "Measure distance"): hovering another node draws distance measures to the selection. */
  measuring?: boolean | undefined;
  /** Space held mid move gesture (§D): two-way reparent suppressed — the node stays in its old parent. */
  spaceHeld?: boolean | undefined;
  section: RefObject<HTMLElement | null>;
  cam: Camera;
  boards: readonly EditBoard[];
  /** Latest resolved document (live mode); undefined = PNG path, gestures disabled. */
  doc: ResolvedDocument | undefined;
  /** Selection/hover through live geometry active (live, not a version preview). */
  active: boolean;
  /** Hover outline shown (Select tool without Space). */
  hoverable: boolean;
  /** Edit gestures (move/reorder/resize) allowed (editable, Select tool). */
  canEdit: boolean;
  /** Set while the board shows another state: layers are not where their own values say, so moving and resizing only calls this. */
  onRefuse?: (() => void) | undefined;
  selection: readonly string[];
  onSelectIds: (ids: string[]) => void;
  /** Commit one gesture through the ops route: the new commit rev, or undefined on failure. */
  onCommit: ((ops: DocOp[], description: string) => Promise<number | undefined>) | undefined;
}) {
  const hosts = useRef(new Map<string, HTMLDivElement>());
  const [mounts, setMounts] = useState<Record<string, number>>({});
  const mountsRef = useRef(mounts);
  mountsRef.current = mounts;
  /** Last mounted document rev per board (release of the held preview). */
  const mountRevs = useRef<Record<string, number>>({});
  const onMounted = useCallback((id: string, host: HTMLDivElement, rev?: number) => {
    hosts.current.set(id, host);
    if (rev !== undefined) mountRevs.current = { ...mountRevs.current, [id]: rev };
    setMounts((m) => ({ ...m, [id]: (m[id] ?? 0) + 1 }));
  }, []);
  const [gesture, setGestureState] = useState<Gesture | null>(null);
  const gRef = useRef<Gesture | null>(null);
  const setGesture = (g: Gesture | null) => {
    gRef.current = g;
    setGestureState(g);
  };
  const [held, setHeldState] = useState<Held | null>(null);
  const heldRef = useRef<Held | null>(null);
  const setHeld = useCallback((h: Held | null) => {
    const old = heldRef.current;
    if (old?.ghosts && old.ghosts !== h?.ghosts) dropGhosts(old.ghosts);
    heldRef.current = h;
    setHeldState(h);
  }, []);
  const [hover, setHover] = useState<string | undefined>(undefined);
  const lastDown = useRef<{ t: number; x: number; y: number } | undefined>(undefined);
  /** Last handle press (double-click an auto layout handle → Hug). */
  const lastHandle = useRef<{ t: number; x: number; y: number; handle: Handle } | undefined>(undefined);
  /** `startTextEdit` of the last render (called deferred from a double-click). */
  const startTextRef = useRef<(id: string) => boolean>(() => false);

  // Per-board geometry is cached per mount + board position/size (pan/zoom does not re-measure).
  const cache = useRef(new Map<string, { key: string; kinds: string; geo: GeoNode | undefined }>());
  const kinds = components?.kinds;
  // Content signature (not map identity): `componentInfo` is recreated on every document load, while master/instance
  // markers rarely change; without this every rev re-measures all boards.
  const kindsKey = useMemo(() => (kinds ? [...kinds].map(([id, k]) => `${id}:${k}`).join(',') : ''), [kinds]);
  const geometry = (): GeoNode[] => {
    if (!active || !doc) return [];
    // Board not mounted yet: a childless stub (pageGeometry), board actions still know its position.
    return pageGeometry(boards, (id) => {
      const b = boards.find((x) => x.id === id)!;
      const n = mounts[b.id] ?? 0;
      const key = `${n}:${b.x}:${b.y}:${b.width}:${b.height}`;
      let c = cache.current.get(b.id);
      // Master/instance markers follow the stored document (can change without a remount): re-measured when they change.
      if (!c || c.key !== key || c.kinds !== kindsKey) {
        const host = hosts.current.get(b.id);
        const rb = findBoard(doc, b.id);
        // Free node (v20): a non-board page root, measured from the `mountRootNode` wrapper.
        const fr = rb ? undefined : findRoot(doc, b.id)?.root;
        const geo = host && n > 0 ? (rb ? measureBoard(host, rb, { x: b.x, y: b.y }, kinds) : fr && fr.type !== 'board' ? measureRoot(host, fr, { x: b.x, y: b.y }, kinds) : undefined) : undefined;
        c = { key, kinds: kindsKey, geo };
        cache.current.set(b.id, c);
      }
      return c.geo;
    });
  };
  const geo = geometry();
  const index = indexGeo(geo);
  const boardOf = (id: string): string | undefined => {
    let n = index.get(id);
    while (n?.parentId) n = index.get(n.parentId);
    return n?.id;
  };

  const toPage = (clientX: number, clientY: number): Point => {
    const r = section.current?.getBoundingClientRect();
    return { x: (clientX - (r?.left ?? 0) - cam.x) / cam.z, y: (clientY - (r?.top ?? 0) - cam.y) / cam.z };
  };

  const endGhost = (g: Gesture | null) => {
    if (g?.kind === 'reorder') g.ghost?.remove();
    if (g?.kind === 'move') dropGhosts(g.ghosts);
  };
  /** Cancel the gesture: the preview is restored, no request. */
  const cancel = useCallback(() => {
    const g = gRef.current;
    if (!g) return false;
    if (g.kind === 'move' || g.kind === 'reorder' || g.kind === 'resize' || g.kind === 'rotate') g.saver.restore();
    endGhost(g);
    setGesture(null);
    return true;
  }, []);

  // A board under gesture was remounted (an agent wrote, story 3): the gesture is rebased on the new geometry (nodes are looked
  // up again by id, the preview re-applied), not cancelled; the op is computed on release from the latest values (AD-7).
  // A held preview is released once the touched board is mounted from the commit rev; an older mount → re-applied.
  // Boards no longer on the page (deleted) count as done.
  useEffect(() => {
    const g = gRef.current;
    if (g?.mounts && Object.entries(g.mounts).some(([b, n]) => (mounts[b] ?? 0) !== n)) rebase(g);
    const h = heldRef.current;
    if (!h) return;
    let status = heldStatus(h, mounts, mountRevs.current, new Set(boards.map((b) => b.id)));
    if (h.awaitNew && status === 'release') {
      // Page root copies: wait for the commit rev in the document and the mount of the new roots (not a remount of the original root).
      const known = h.awaitNew;
      const ready = h.rev !== undefined && (doc?.rev ?? -1) >= h.rev && boards.every((b) => known.has(b.id) || (mountRevs.current[b.id] ?? -1) >= h.rev!);
      if (!ready) status = 'keep';
    }
    if (status === 'release') {
      h.extra?.restore();
      setHeld(null);
    } else if (status === 'reapply') {
      h.extra?.restore();
      const extra = styleSaver();
      h.apply(extra);
      setHeld({ ...h, extra, mounts: Object.fromEntries(Object.keys(h.mounts).map((b) => [b, mounts[b] ?? 0])) });
    }
  }, [mounts, boards, held, doc?.rev]);
  useEffect(() => () => void cancel(), [cancel]);

  const mountsOf = (ids: readonly string[]): Record<string, number> => {
    const out: Record<string, number> = {};
    for (const id of ids) {
      const b = boardOf(id);
      if (b) out[b] = mountsRef.current[b] ?? 0;
    }
    return out;
  };

  /**
   * Commit one gesture; the preview is held until the touched boards are mounted from the commit rev (`apply` re-applies it
   * if an older mount arrives first), restored on failure.
   */
  const commit = (ops: DocOp[], description: string, ids: readonly string[], boxes: Map<string, Box>, saver: Saver, apply: (s: Saver) => void, opts: { fn?: typeof onCommit; ghosts?: Ghost[]; awaitNew?: boolean; /** Nodes whose root remount is awaited (replaces `ids` ∩ op). */ track?: readonly string[] } = {}) => {
    const fn = opts.fn ?? onCommit;
    if (!ops.length || !fn) {
      saver.restore();
      dropGhosts(opts.ghosts);
      return;
    }
    // Only boards actually changed by an op (members without an op do not trigger a remount).
    const opIds = new Set(ops.flatMap((o) => ('id' in o ? [o.id] : [])));
    const key = ++heldSeq;
    // Duplicating page roots: the original root is not awaited (it is not remounted) — see `Held.awaitNew`.
    const tracked = opts.track ?? ids.filter((id) => opIds.has(id) && !(opts.awaitNew && index.get(id) && isPageRoot(index.get(id)!)));
    const awaitNew = opts.awaitNew ? new Set(boards.map((b) => b.id)) : undefined;
    setHeld({ key, mounts: mountsOf(tracked), boxes, saver, apply, ...(opts.ghosts ? { ghosts: opts.ghosts } : {}), ...(awaitNew ? { awaitNew } : {}) });
    void fn(ops, description).then((rev) => {
      const cur = heldRef.current;
      if (rev !== undefined) {
        if (cur?.key === key) setHeld({ ...cur, rev });
        return;
      }
      saver.restore();
      if (cur?.key === key) {
        cur.extra?.restore();
        setHeld(null);
      } else dropGhosts(opts.ghosts);
    });
  };

  /** Running gesture after its board was remounted: rebase on the new geometry; nothing left → cancel. */
  const rebase = (g: Gesture) => {
    switch (g.kind) {
      case 'move': {
        const nodes = rebaseNodes(g.nodes, index, (n) => n.absolute);
        if (!nodes.length) break;
        g.saver.restore();
        const next = { ...g, nodes, saver: styleSaver(), mounts: mountsOf(nodes.map((n) => n.id)) };
        previewMove(next.nodes, next.d, next.saver);
        setGesture(next);
        return;
      }
      case 'resize': {
        const r = rebaseResize(g.members, index, g.handle, g.moved && g.p ? { x: g.p.x - g.p0.x, y: g.p.y - g.p0.y } : undefined);
        if (!r) break;
        g.saver.restore();
        const next = { ...g, ...r, saver: styleSaver(), mounts: mountsOf(r.members.map((n) => n.id)) };
        if (next.moved) previewResize(next, next.to, next.saver, true);
        setGesture(next);
        return;
      }
      case 'reorder': {
        const node = rebaseReorderNode(g.node, index);
        if (!node) break;
        g.saver.restore();
        const saver = styleSaver();
        if (!g.alt) dimNode(node.id, saver);
        setGesture(updateReorder({ ...g, node, saver, mounts: mountsOf([node.id]) }, g.p));
        return;
      }
      default:
        break;
    }
    cancel();
  };
  /** Dim the original element of the reordered node (preview). */
  const dimNode = (id: string, saver: Saver) => {
    const host = hostOf(id);
    const el = host && liveElement(host, id);
    if (el) saver.set(el, 'opacity', '0.35');
  };

  const hostOf = (id: string) => {
    const b = boardOf(id);
    return b ? hosts.current.get(b) : undefined;
  };
  /** Members without an ancestor that is also a member (a moved ancestor carries its descendants). */
  const topMost = (ids: readonly string[]): GeoNode[] => {
    const set = new Set(ids);
    return ids.flatMap((id) => {
      const n = index.get(id);
      if (!n) return [];
      for (let p = n.parentId; p; p = index.get(p)?.parentId) if (set.has(p)) return [];
      return [n];
    });
  };

  const startDrag = (g: Gesture & { kind: 'press' }, p: Point) => {
    const nodes = topMost(g.ids);
    const base = { pointer: g.pointer, c0: g.c0, p0: g.p0, moved: true };
    const single = nodes.length === 1 ? nodes[0]! : undefined;
    if (single && !single.absolute && single.parentId) {
      // Instance content (composite address, AD-12) cannot be reordered: only updated (override).
      if (isComposite(single.id)) {
        setGesture(null);
        return;
      }
      // Reorder inside a grid is not supported yet (deferred): a drop must not move a grid child to a flex ancestor.
      if (index.get(single.parentId)?.layout === 'grid') {
        setGesture(null);
        return;
      }
      const saver = styleSaver();
      const el = hostOf(single.id) && liveElement(hostOf(single.id)!, single.id);
      let ghost: HTMLElement | undefined;
      if (el && section.current) {
        ghost = dragGhost(el, single.box);
        section.current.appendChild(ghost);
        dimNode(single.id, saver);
      }
      setGesture(updateReorder({ ...base, kind: 'reorder', p, node: single, plan: { kind: 'none' }, saver, ghost, mounts: mountsOf([single.id]) }, p));
      return;
    }
    // Instance content (composite address) does not join move gestures: only updated through overrides (AD-12).
    const movable = nodes.filter((n) => n.absolute && !isComposite(n.id));
    if (!movable.length) {
      setGesture(null);
      return;
    }
    setGesture({ ...base, kind: 'move', d: { x: 0, y: 0 }, nodes: movable, saver: styleSaver(), mounts: mountsOf(movable.map((n) => n.id)) });
  };

  /** Drop plan for `node` at point `p` with delta `d` (§D): reparent by size; Space suppresses it both ways. */
  // A dragged root (free node) moves under the pointer: hit path without itself so the board below is found.
  const dropPlanFor = (node: GeoNode, p: Point, d: Point): DropPlan =>
    reparentPlan(hitPath(isPageRoot(node) ? geo.filter((r) => r.id !== node.id) : geo, p), node, { x: node.box.x + d.x, y: node.box.y + d.y, w: node.box.w, h: node.box.h }, p, spaceHeld);

  /** Reparent plan of a move gesture: only a single non-board node (multi-selection reparent deferred); stay/none → no plan. */
  const moveDropPlan = (g: Gesture & { kind: 'move' }, p: Point, d: Point): DropPlan | undefined => {
    const single = g.nodes.length === 1 ? g.nodes[0]! : undefined;
    if (!single || single.type === 'board') return undefined;
    const plan = dropPlanFor(single, p, d);
    return plan.kind === 'stay' || plan.kind === 'none' ? undefined : plan;
  };

  const updateReorder = (g: Gesture & { kind: 'reorder' }, p: Point): Gesture => {
    const d = { x: p.x - g.p0.x, y: p.y - g.p0.y };
    if (g.ghost) placeGhost(g.ghost, g.node.box, d, cam);
    const plan = dropPlanFor(g.node, p, d);
    // Alt (duplicate): the insert bar is computed with the original staying in place.
    return { ...g, p, plan: g.alt && plan.kind === 'flow' ? { ...plan, target: duplicateTarget(plan.container, p) } : plan };
  };
  /** Alt in a reorder gesture: the original shows fully (duplicate) ↔ dimmed (move). */
  const setReorderAlt = (g: Gesture & { kind: 'reorder' }, alt: boolean): Gesture & { kind: 'reorder' } => {
    if (!onDuplicate || alt === (g.alt ?? false)) return g;
    if (alt) g.saver.restore();
    else dimNode(g.node.id, g.saver);
    return { ...g, alt };
  };

  /** Move preview: absolute node elements are moved with left/top (board units), boards with an override box. */
  const previewMove = (nodes: readonly GeoNode[], d: Point, saver: Saver) => {
    for (const n of nodes) {
      // Page roots (boards, free nodes): their host is moved with an override box, not the element's left/top.
      if (isPageRoot(n)) continue;
      const host = hostOf(n.id);
      const el = host && liveElement(host, n.id);
      if (!el) continue;
      saver.set(el, 'left', `${n.x + d.x}px`);
      saver.set(el, 'top', `${n.y + d.y}px`);
    }
  };
  /** Rotate preview: CSS `rotate` property (composed before the node's `transform`, transform-origin centre 50%). */
  const previewRotate = (members: readonly GeoNode[], delta: number, s: Saver) => {
    for (const n of members) {
      const host = hostOf(n.id);
      const el = host && liveElement(host, n.id);
      if (el) s.set(el, 'rotate', `${delta}deg`);
    }
  };
  /** `withHost` false: only elements in the shadow root (re-applying a held preview; the host belongs to React). */
  const previewResize = (g: { members: readonly GeoNode[]; from: Box }, to: Box, s: Saver, withHost: boolean) => {
    for (const n of g.members) {
      const b = memberBox(g, n, to);
      const host = hostOf(n.id);
      const el = host && liveElement(host, n.id);
      if (!el) continue;
      s.set(el, 'width', `${b.w}px`);
      s.set(el, 'height', `${b.h}px`);
      if (n.type !== 'board') {
        s.set(el, 'flex', '0 0 auto');
        // Free node: the element is a flow child of the root wrapper (no left/top); the host follows its content size.
        if (n.absolute && !isPageRoot(n)) {
          s.set(el, 'left', `${n.x + b.x - n.box.x}px`);
          s.set(el, 'top', `${n.y + b.y - n.box.y}px`);
          s.set(el, 'right', 'auto');
          s.set(el, 'bottom', 'auto');
        }
      } else if (host && withHost) {
        s.set(host, 'width', `${b.w}px`);
        s.set(host, 'height', `${b.h}px`);
      }
    }
  };

  /** Preview box per node during the gesture (page coordinates). */
  const previewBoxes = new Map<string, Box>();
  if (gesture?.kind === 'move') for (const n of gesture.nodes) previewBoxes.set(n.id, { ...n.box, x: n.box.x + gesture.d.x, y: n.box.y + gesture.d.y });
  if (gesture?.kind === 'resize') for (const n of gesture.members) previewBoxes.set(n.id, memberBox(gesture, n, gesture.to));
  const boxOf = (id: string): Box | undefined => previewBoxes.get(id) ?? held?.boxes.get(id) ?? index.get(id)?.box;
  /** Box of the board being moved/resized (or held after a commit). */
  const boardBox = (id: string): Box | undefined => previewBoxes.get(id) ?? held?.boxes.get(id);

  /** Marquee candidates from the latest geometry (an agent can remount a board during a marquee): overlay = release result. */
  const marqueeCandidates = (g: { picked: GeoNode | undefined; nested?: boolean }): GeoNode[] => (g.nested ? geo : g.picked ? (index.get(g.picked.id)?.children ?? []) : geo);

  const onPointerDown = (e: ReactPointerEvent<HTMLElement>): boolean => {
    if (!active) return false;
    const target = e.target as HTMLElement;
    const p = toPage(e.clientX, e.clientY);
    const c0 = { x: e.clientX, y: e.clientY };
    const base = { pointer: e.pointerId, c0, p0: p, moved: false };
    const sel = selection.filter((id) => index.has(id));
    const handle = target.closest<HTMLElement>('[data-handle]')?.dataset.handle as Handle | undefined;
    // Double-click an auto layout handle/side (Figma parity): that handle's axis becomes Hug — the frame wraps the outermost children.
    const lastH = lastHandle.current;
    const doubleHandle = handle !== undefined && lastH !== undefined && lastH.handle === handle && e.timeStamp - lastH.t <= DOUBLE_MS && Math.hypot(e.clientX - lastH.x, e.clientY - lastH.y) <= 6;
    lastHandle.current = handle && !doubleHandle ? { t: e.timeStamp, x: e.clientX, y: e.clientY, handle } : undefined;
    if (onRefuse && canEdit && sel.length && (handle || target.closest('[data-rotate]'))) {
      onRefuse();
      return true;
    }
    if (doubleHandle && canEdit && sel.length === 1) {
      const ops = hugOps(index.get(sel[0]!), handle);
      if (ops.length && onCommitRef.current) {
        cancel();
        void onCommitRef.current(ops, `Hug contents of ${index.get(sel[0]!)!.name}`);
        return true;
      }
    }
    // Rotate zone outside selection corners: members rotate in place (CSS `rotate` property as preview, stacked
    // on the node's transform so stored flip/rotation stay; commit = rotation + Δ).
    if (target.closest('[data-rotate]') && canEdit && sel.length) {
      const members = topMost(sel).filter((n) => n.type !== 'board' && !n.id.includes('/'));
      const ub = unionBox(members.map((n) => n.box));
      if (ub && members.length) {
        const center = { x: ub.x + ub.w / 2, y: ub.y + ub.h / 2 };
        const a0 = (Math.atan2(p.y - center.y, p.x - center.x) * 180) / Math.PI;
        setGesture({ ...base, kind: 'rotate', members, center, a0, delta: 0, saver: styleSaver(), mounts: mountsOf(members.map((n) => n.id)) });
        return true;
      }
    }
    if (handle && canEdit && sel.length) {
      const members = topMost(sel);
      const from = unionBox(members.map((n) => n.box));
      if (from) {
        setGesture({ ...base, kind: 'resize', handle, members, from, to: from, saver: styleSaver(), mounts: mountsOf(members.map((n) => n.id)) });
        return true;
      }
    }
    const labelId = target.closest<HTMLElement>('[data-board-label]')?.dataset.boardLabel;
    const selSet = new Set(selection);
    const scope = new Set(selection.flatMap((id) => index.get(id)?.parentId ?? []));
    // Double-click is detected ourselves (pointerdown detail is always 0 in Chromium): two presses ≤ 400ms and ≤ 4px.
    const last = lastDown.current;
    const double = last !== undefined && e.timeStamp - last.t <= DOUBLE_MS && Math.hypot(e.clientX - last.x, e.clientY - last.y) <= 4;
    lastDown.current = double ? undefined : { t: e.timeStamp, x: e.clientX, y: e.clientY };
    const mode = e.ctrlKey || e.metaKey ? 'deep' : double ? 'enter' : 'scope';
    const picked = labelId ? index.get(labelId) : pickTarget(hitPath(geo, p), selSet, scope, mode);
    setHover(undefined);
    // Double-click text → inline edit. Starts after the native mouse events (mousedown focus does not blur it right away).
    if (double && !labelId && picked?.type === 'text' && canEdit) {
      e.preventDefault();
      const id = picked.id;
      onSelectIds([id]);
      setTimeout(() => startTextRef.current(id), 0);
      return true;
    }
    // Double-click a path → point edit mode (design J7AmQi); a single selected path.
    if (double && !labelId && picked?.type === 'path' && canEdit && onEnterPath && !onRefuse) {
      const id = picked.id;
      onSelectIds([id]);
      if (onEnterPath(id)) {
        e.preventDefault();
        return true;
      }
    }
    // Ctrl+drag (§D marquee modifiers) = nested marquee over the whole page: candidates are all boards, not the clicked
    // node — Ctrl+click without movement still selects the deepest node through the marquee click path in pointerup.
    const nested = e.ctrlKey || e.metaKey;
    if (!picked || (picked.type === 'board' && !selSet.has(picked.id) && !labelId) || (nested && !labelId)) {
      setGesture({ ...base, kind: 'marquee', p, picked, candidates: nested ? geo : (picked ? picked.children : geo), base: e.shiftKey ? [...selection] : [], shift: e.shiftKey, nested });
      return true;
    }
    let ids: string[];
    let collapse: string | undefined;
    if (e.shiftKey) {
      ids = toggleSelection(selection, picked.id);
      onSelectIds(ids);
      if (!ids.includes(picked.id)) ids = [];
    } else if (!selSet.has(picked.id)) {
      ids = [picked.id];
      onSelectIds(ids);
    } else {
      ids = [...selection];
      if (selection.length > 1) collapse = picked.id;
    }
    setGesture({ ...base, kind: 'press', picked, ids, collapse });
    return true;
  };

  /** Last hover position (no button): holding Ctrl/⌘ recomputes hover here without pointer movement. */
  const hoverPos = useRef<{ x: number; y: number; ui: boolean } | undefined>(undefined);
  /** Hover ("Hover Outline" design): the click target under the cursor; `deep` (Ctrl/⌘ held) = deepest layer, Figma parity. */
  const hoverAt = (clientX: number, clientY: number, ui: boolean, deep: boolean) => {
    const p = toPage(clientX, clientY);
    const scope = new Set(selection.flatMap((id) => index.get(id)?.parentId ?? []));
    const t = ui ? undefined : pickTarget(hitPath(geo, p), new Set(selection), scope, deep ? 'deep' : 'scope');
    const id = t && !selection.includes(t.id) ? t.id : undefined;
    if (id !== hover) setHover(id);
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLElement>): boolean => {
    const g = gRef.current;
    if (!g) {
      // Hover ("Hover Outline" design): the click target under the cursor.
      if (active && hoverable && e.pointerType !== 'touch' && e.buttons === 0) {
        const ui = (e.target as HTMLElement).closest('.canvas-overlay-ui, [data-handle], [data-rotate]') !== null;
        hoverPos.current = { x: e.clientX, y: e.clientY, ui };
        hoverAt(e.clientX, e.clientY, ui, e.ctrlKey || e.metaKey);
      }
      return false;
    }
    // Other pointers (e.g. a second finger) do not belong to this gesture: passed on to Canvas.
    if (g.pointer !== e.pointerId) return false;
    const p = toPage(e.clientX, e.clientY);
    const moved = g.moved || Math.hypot(e.clientX - g.c0.x, e.clientY - g.c0.y) > CLICK_SLOP;
    if (!moved) return true;
    step(g, p, { shift: e.shiftKey, alt: e.altKey });
    return true;
  };

  /** Visual copy of a node (not a board) at the start position: Alt+drag shows the original staying in place. */
  const makeGhosts = (nodes: readonly GeoNode[]): Ghost[] => {
    const out: Ghost[] = [];
    for (const n of nodes) {
      if (n.type === 'board') continue;
      const host = hostOf(n.id);
      const el = host && liveElement(host, n.id);
      if (!el || !section.current) continue;
      const ghost = dragGhost(el, n.box);
      ghost.classList.add('edit-dup-ghost');
      section.current.appendChild(ghost);
      placeGhost(ghost, n.box, { x: 0, y: 0 }, cam);
      out.push({ el: ghost, box: n.box });
    }
    return out;
  };

  /** One gesture step at page point `p` with modifiers `mods` (from pointermove or Shift/Alt on the keyboard). */
  const step = (g: Gesture, p: Point, mods: Mods) => {
    switch (g.kind) {
      case 'press':
        if (canEdit && onRefuse && !g.moved && g.ids.includes(g.picked.id)) onRefuse();
        if (canEdit && !onRefuse && g.ids.includes(g.picked.id)) {
          startDrag(g, p);
          // The first step is applied at this point right away (without one held frame), modifiers included.
          const next = gRef.current;
          if (next?.kind === 'move') step(next, p, mods);
        } else setGesture({ ...g, moved: true });
        break;
      case 'marquee':
        setGesture({ ...g, moved: true, p });
        break;
      case 'move': {
        let d = { x: p.x - g.p0.x, y: p.y - g.p0.y };
        // Shift (Figma): movement locked to the dominant axis; snap only on that axis.
        const lock = mods.shift ? lockAxis(d) : undefined;
        if (lock) d = lock.d;
        // Snapping (design section 11): the union box of the nodes at the candidate position snaps to siblings/parent/board.
        const moved = unionBox(g.nodes.map((n) => ({ ...n.box, x: n.box.x + d.x, y: n.box.y + d.y })));
        let snap: Snap | undefined;
        if (moved) {
          snap = snapMove(moved, snapCandidates(g.nodes, index), SNAP_TOLERANCE_PX / cam.z);
          d = { x: lock?.axis === 'y' ? d.x : d.x + snap.dx, y: lock?.axis === 'x' ? d.y : d.y + snap.dy };
        }
        // Alt (Figma): duplicate — a visual copy of the original stays at the start position while Alt is held.
        let ghosts = g.ghosts;
        if (mods.alt && onDuplicate && !ghosts) ghosts = makeGhosts(g.nodes);
        else if (!mods.alt && ghosts) {
          dropGhosts(ghosts);
          ghosts = undefined;
        }
        previewMove(g.nodes, d, g.saver);
        // Duplicates are not reparented (the copy stays in the original parent).
        setGesture({ ...g, d, snap, p, plan: ghosts ? undefined : moveDropPlan(g, p, d), ghosts });
        break;
      }
      case 'reorder':
        setGesture(updateReorder(setReorderAlt(g, mods.alt), p));
        break;
      case 'rotate': {
        const delta = rotateDelta(g.center, g.a0, p, g.members.length === 1 ? (g.members[0]!.rotation ?? 0) : 0, mods.shift);
        previewRotate(g.members, delta, g.saver);
        setGesture({ ...g, moved: true, delta, p });
        break;
      }
      case 'resize': {
        const dx = p.x - g.p0.x;
        const dy = p.y - g.p0.y;
        let to: Box;
        let snap: Snap | undefined;
        if (mods.shift || mods.alt) {
          // Shift = keep ratio, Alt = from centre (Figma); edge snap is skipped so ratio/centre do not shift.
          to = resizeBoxMod(g.from, g.handle, dx, dy, { aspect: mods.shift, center: mods.alt });
        } else {
          const raw = resizeBox(g.from, g.handle, dx, dy);
          // Snap only the edges moved by the handle (SNAP_RESIZE); dx/dy adjust that edge.
          snap = snapResize(raw, g.handle, snapCandidates(g.members, index), SNAP_TOLERANCE_PX / cam.z);
          to = applyResizeSnap(raw, g.handle, snap);
        }
        previewResize(g, to, g.saver, true);
        setGesture({ ...g, moved: true, to, p, snap });
        break;
      }
    }
  };

  const onPointerUp = (e: ReactPointerEvent<HTMLElement>): boolean => {
    const g = gRef.current;
    if (!g) return false;
    if (g.pointer !== e.pointerId) return false;
    setGesture(null);
    // The Alt+drag copy stays visible until the board is remounted (passed to the held preview in commit).
    const dupReorder = g.kind === 'reorder' && e.altKey && onDuplicate !== undefined && g.moved;
    if (!(g.kind === 'move' && g.ghosts && onDuplicate) && !dupReorder) endGhost(g);
    const p = toPage(e.clientX, e.clientY);
    switch (g.kind) {
      case 'press':
        if (!g.moved && g.collapse) onSelectIds([g.collapse]);
        break;
      case 'marquee': {
        if (!g.moved) {
          // Click without movement: board background → select the board (Shift: add/remove); empty area → clear.
          if (g.picked) onSelectIds(g.shift ? toggleSelection(selection, g.picked.id) : [g.picked.id]);
          else if (!g.shift) onSelectIds([]);
          break;
        }
        const rect = boxFrom(g.p0, g.p);
        const hits = (g.nested ? marqueeNested : marqueeSelect)(marqueeCandidates(g), rect);
        // Like Figma: Shift+drag adds the marquee result to the existing selection (`base`); without Shift base is empty.
        onSelectIds([...g.base, ...hits.filter((id) => !g.base.includes(id))]);
        break;
      }
      case 'move': {
        if (g.ghosts && onDuplicate) {
          // Alt+drag: the original stays, the copy goes to the release position (`duplicate` op + x/y patch), the copy becomes the selection.
          // Flow children (auto layout): the copy flows next to the original, without x/y (not made absolute).
          // Default names are renumbered (Figma: a copy of "Frame 1" = "Frame 2"); manual names stay.
          const nameFor = layerNamer(doc);
          const dup: DocOp[] = g.nodes.map((n, i) => {
            const name = copyName(n.name, nameFor);
            const named = name ? { name } : {};
            return n.absolute ? { op: 'duplicate', id: n.id, patch: { x: Math.round(n.x + g.d.x), y: Math.round(n.y + g.d.y), ...named }, ref: `dup${i}` } : name ? { op: 'duplicate', id: n.id, patch: named, ref: `dup${i}` } : { op: 'duplicate', id: n.id, ref: `dup${i}` };
          });
          const boxes = new Map(g.nodes.map((n) => [n.id, { ...n.box, x: n.box.x + g.d.x, y: n.box.y + g.d.y }] as const));
          const label = g.nodes.length === 1 ? `Duplicate ${g.nodes[0]!.name}` : `Duplicate ${g.nodes.length} layers`;
          commit(dup, label, g.nodes.map((n) => n.id), boxes, g.saver, (s) => previewMove(g.nodes, g.d, s), { fn: onDuplicate, ghosts: g.ghosts, awaitNew: g.nodes.some(isPageRoot) });
          break;
        }
        const ops = moveOps(g.nodes, g.d.x, g.d.y);
        const boxes = new Map(g.nodes.map((n) => [n.id, { ...n.box, x: n.box.x + g.d.x, y: n.box.y + g.d.y }] as const));
        let label = g.nodes.length === 1 ? `Move ${g.nodes[0]!.name}` : `Move ${g.nodes.length} layers`;
        const single = g.nodes.length === 1 ? g.nodes[0]! : undefined;
        // Reparent at the release point (§D): re-evaluated at the pointerup position, not the last move.
        const plan = single ? moveDropPlan(g, p, g.d) : undefined;
        if (single && plan && plan.kind !== 'stay' && plan.kind !== 'none') {
          const rep = reparentOps(single, { x: single.box.x + g.d.x, y: single.box.y + g.d.y, w: single.box.w, h: single.box.h }, plan);
          if (rep.length) {
            ops.length = 0;
            ops.push(...rep);
            label = plan.kind === 'page' ? `Move ${single.name} out to canvas` : `Move ${single.name} to ${plan.container.name}`;
          }
        } else if (!spaceHeld) {
          // Board section adoption (§D): update {section} when a board is released in another section's area/empty canvas.
          const name = sectionDrop(sectionRegions(boards, SECTION_PAD), p);
          for (const n of g.nodes) {
            if (n.type !== 'board') continue;
            if ((boards.find((b) => b.id === n.id)?.section ?? undefined) !== name) ops.push({ op: 'update', id: n.id, patch: { section: name ?? null } });
          }
        }
        commit(ops, label, g.nodes.map((n) => n.id), boxes, g.saver, (s) => previewMove(g.nodes, g.d, s));
        break;
      }
      case 'reorder': {
        const d = { x: p.x - g.p0.x, y: p.y - g.p0.y };
        const db = { x: g.node.box.x + d.x, y: g.node.box.y + d.y, w: g.node.box.w, h: g.node.box.h };
        // Drop outside a suitable flow container (§D): the child becomes absolute in a 'none' frame/board; empty canvas → goes back.
        const plan = reparentPlan(hitPath(geo, p), g.node, db, p, spaceHeld);
        if (dupReorder) {
          // Alt+drag an auto layout child (Figma parity): the copy is inserted at the release point, the original stays. The ghost stays
          // at the release point until the target container is remounted from the commit rev.
          g.saver.restore();
          const dup = duplicateOps(g.node, db, plan, p, copyName(g.node.name, layerNamer(doc)));
          const dest = plan.kind === 'flow' || plan.kind === 'absolute' ? plan.container.id : plan.kind === 'page' ? undefined : g.node.id;
          const ghosts = g.ghost ? [{ el: g.ghost, box: db }] : undefined;
          commit(dup, `Duplicate ${g.node.name}`, [], new Map(), styleSaver(), () => undefined, { fn: onDuplicate, ...(ghosts ? { ghosts } : {}), track: dest ? [dest] : [], awaitNew: dest === undefined });
          break;
        }
        const ops = reparentOps(g.node, db, plan);
        if (!ops.length) {
          g.saver.restore();
          break;
        }
        // The original stays dimmed until the board is remounted with the new order/position; failure → restored.
        const label = plan.kind === 'flow' ? `Reorder ${g.node.name}` : plan.kind === 'absolute' ? `Move ${g.node.name} to ${plan.container.name}` : plan.kind === 'page' ? `Move ${g.node.name} out to canvas` : `Move ${g.node.name}`;
        commit(ops, label, [g.node.id], plan.kind === 'absolute' || plan.kind === 'page' ? new Map([[g.node.id, db]]) : new Map(), g.saver, (s) => dimNode(g.node.id, s));
        break;
      }
      case 'rotate': {
        if (!g.moved || g.delta === 0) {
          g.saver.restore();
          break;
        }
        const ops: DocOp[] = g.members.map((n) => {
          const r = Math.round(normAngle((n.rotation ?? 0) + g.delta) * 100) / 100;
          return { op: 'update', id: n.id, patch: { rotation: r === 0 ? null : r } };
        });
        commit(ops, g.members.length === 1 ? `Rotate ${g.members[0]!.name}` : `Rotate ${g.members.length} layers`, g.members.map((n) => n.id), new Map(), g.saver, (s) => previewRotate(g.members, g.delta, s));
        break;
      }
      case 'resize': {
        if (!g.moved) {
          g.saver.restore();
          break;
        }
        const boxes = new Map<string, Box>();
        const ops: DocOp[] = [];
        for (const n of g.members) {
          const b = memberBox(g, n, g.to);
          boxes.set(n.id, b);
          const op = resizeOp(n, n.box, b);
          if (op) ops.push(op);
        }
        commit(ops, g.members.length === 1 ? `Resize ${g.members[0]!.name}` : `Resize ${g.members.length} layers`, g.members.map((n) => n.id), boxes, g.saver, (s) => previewResize(g, g.to, s, false));
        break;
      }
    }
    return true;
  };
  const onPointerCancel = (e: ReactPointerEvent<HTMLElement>): boolean => {
    const g = gRef.current;
    if (!g || g.pointer !== e.pointerId) return false;
    cancel();
    return true;
  };
  const onPointerLeave = () => {
    hoverPos.current = undefined;
    setHover(undefined);
  };

  // Ctrl/⌘ pressed or released while the cursor rests on the canvas (Figma parity): the hover highlight moves at once to the
  // deepest layer under the cursor, or back to the normal target, without moving the mouse.
  const hoverAtRef = useRef(hoverAt);
  hoverAtRef.current = hoverAt;
  const deepHover = active && hoverable;
  useEffect(() => {
    if (!deepHover) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Control' && e.key !== 'Meta') return;
      const h = hoverPos.current;
      if (!h || gRef.current) return;
      hoverAtRef.current(h.x, h.y, h.ui, e.ctrlKey || e.metaKey);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('keyup', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keyup', onKey);
    };
  }, [deepHover]);

  // Shift/Alt pressed or released mid move/resize without pointer movement: the step is redone at the last point,
  // so axis lock, ratio, from-centre and duplicate apply at once like in Figma.
  const stepRef = useRef(step);
  stepRef.current = step;
  const modGesture = gesture?.kind === 'move' || gesture?.kind === 'resize' || gesture?.kind === 'reorder' || gesture?.kind === 'rotate';
  useEffect(() => {
    if (!modGesture) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Shift' && e.key !== 'Alt') return;
      const g = gRef.current;
      if (!g || (g.kind !== 'move' && g.kind !== 'resize' && g.kind !== 'reorder' && g.kind !== 'rotate') || !g.p) return;
      if (e.key === 'Alt') e.preventDefault();
      stepRef.current(g, g.p, { shift: e.shiftKey, alt: e.altKey });
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('keyup', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keyup', onKey);
    };
  }, [modGesture]);
  // The Alt+drag copy follows the camera (zoom/pan mid-gesture or while waiting for the remount).
  useEffect(() => {
    const gs = [...(gesture?.kind === 'move' ? (gesture.ghosts ?? []) : []), ...(held?.ghosts ?? [])];
    for (const gh of gs) placeGhost(gh.el, gh.box, { x: 0, y: 0 }, cam);
  }, [cam, gesture, held]);

  // ---- Context menu (story 6) ----
  /**
   * Right-click at (clientX, clientY): the target is selected like a normal click (selection scope); an already selected node
   * keeps the multi-selection. Returns the selection for the menu (empty = no menu).
   */
  const contextSelect = (clientX: number, clientY: number): string[] => {
    if (!active) return [...selection];
    cancel();
    const p = toPage(clientX, clientY);
    const scope = new Set(selection.flatMap((id) => index.get(id)?.parentId ?? []));
    const picked = pickTarget(hitPath(geo, p), new Set(selection), scope, 'scope');
    if (!picked) {
      if (selection.length) onSelectIds([]);
      return [];
    }
    if (selection.includes(picked.id)) return [...selection];
    onSelectIds([picked.id]);
    return [picked.id];
  };

  // ---- Inline text editing (story 6, "Text editing" design UHOWY) ----
  // The live text element in the shadow root is made contentEditable: layout, wrap and font are exactly the canvas's.
  // Escape, Ctrl/⌘+Enter or blur = commit one `update {content}` op (like Figma); Enter/Shift+Enter = new line.
  const textRef = useRef<{ id: string; name: string; board: string; mount: number; el: HTMLElement; host: HTMLElement; original: string; saver: Saver; style: HTMLStyleElement; abort: AbortController; latest: { text: string; br: boolean } } | null>(null);
  const [textId, setTextId] = useState<string | undefined>(undefined);
  const [, setTextTick] = useState(0);
  const onCommitRef = useRef(onCommit);
  onCommitRef.current = onCommit;
  const finishText = useCallback((commitIt: boolean) => {
    const t = textRef.current;
    if (!t) return;
    textRef.current = null;
    setTextId(undefined);
    t.abort.abort();
    // The element is detached (an agent remounted the board): use the last typed content (recorded on every input).
    const src = t.el.isConnected ? { text: t.el.innerText, br: t.el.lastChild?.nodeName === 'BR' } : t.latest;
    const after = normalizeEditedText(src.text, src.br);
    t.el.removeAttribute('contenteditable');
    t.el.removeAttribute('data-lakar-editing');
    t.saver.restore();
    t.style.remove();
    if (t.el.isConnected) t.el.ownerDocument.getSelection()?.removeAllRanges();
    // Board remounted during editing (an agent wrote, story 3): the typed text is committed on top of the latest rev
    // (AD-7), not dropped; inline editing ends because its element has been replaced.
    const plan = commitIt ? textEditPlan(t.id, t.name, t.original, after) : undefined;
    const commitFn = onCommitRef.current;
    if (!plan || !commitFn) {
      t.el.textContent = t.original;
      return;
    }
    t.el.textContent = after;
    void commitFn(plan.ops, plan.label).then((rev) => {
      if (rev === undefined && t.el.isConnected) t.el.textContent = t.original;
    });
  }, []);
  useEffect(() => {
    const t = textRef.current;
    if (t && (mounts[t.board] ?? 0) !== t.mount) finishText(true);
  }, [mounts, finishText]);
  useEffect(() => () => finishText(false), [finishText]);

  /** Start inline editing of text `id` (live text on this page); false = not possible (not text, not mounted, not editable). */
  const startTextEdit = (id: string): boolean => {
    if (!canEdit || textRef.current) return false;
    const n = index.get(id);
    const board = boardOf(id);
    const host = n?.type === 'text' ? hostOf(id) : undefined;
    const el = host && liveElement(host, id);
    if (!n || !board || !host || !el) return false;
    cancel();
    setHover(undefined);
    const saver = styleSaver();
    saver.set(host, 'pointer-events', 'auto');
    for (const [p, v] of [['pointer-events', 'auto'], ['user-select', 'text'], ['-webkit-user-select', 'text'], ['outline', 'none'], ['cursor', 'text']] as const) saver.set(el, p, v);
    const style = el.ownerDocument.createElement('style');
    // Selected text highlight and caret per the design (Text Selection #3B82F655, Caret accent).
    style.textContent = '[data-lakar-editing]::selection{background:#3B82F655}[data-lakar-editing]{caret-color:var(--accent,#3B82F6)}';
    host.shadowRoot?.appendChild(style);
    el.setAttribute('data-lakar-editing', '');
    try {
      el.contentEditable = 'plaintext-only';
    } catch {
      el.contentEditable = 'true';
    }
    const abort = new AbortController();
    const signal = abort.signal;
    // Keys are not passed to canvas/Viewer shortcuts (Delete, arrows, Ctrl+A belong to the text).
    el.addEventListener(
      'keydown',
      (e) => {
        // Figma text style combos (Ctrl/⌘+B/I/U and <> with Ctrl/⌘/Alt/Shift): passed to the canvas
        // shortcuts — `textStyleOps` patches the node properties; other keys still belong to the text field.
        const cs = e.ctrlKey || e.metaKey;
        const styleKey = (cs && !e.altKey && /^[biu]$/i.test(e.key)) || ((cs || e.altKey) && (e.code === 'Comma' || e.code === 'Period'));
        if (styleKey) return;
        e.stopPropagation();
        if (e.isComposing) return;
        // Like Figma: Escape (or Ctrl/⌘+Enter) leaves editing and saves the text, the layer stays selected;
        // Enter/Shift+Enter = new line. The event is not passed to canvas shortcuts (Escape does not clear the selection).
        if (e.key === 'Escape' || (e.key === 'Enter' && (e.metaKey || e.ctrlKey))) {
          e.preventDefault();
          e.stopPropagation();
          finishText(true);
        } else if (e.key === 'Enter') {
          e.preventDefault();
          el.ownerDocument.execCommand('insertText', false, '\n');
        }
      },
      { signal },
    );
    el.addEventListener('keyup', (e) => e.stopPropagation(), { signal });
    el.addEventListener('pointerdown', (e) => e.stopPropagation(), { signal });
    el.addEventListener(
      'input',
      () => {
        const cur = textRef.current;
        if (cur?.el === el) cur.latest = { text: el.innerText, br: el.lastChild?.nodeName === 'BR' };
        setTextTick((v) => v + 1);
      },
      { signal },
    );
    // The window lost focus (alt-tab): editing continues; focus returns to the text when the window is active again.
    el.addEventListener('blur', () => el.ownerDocument.hasFocus() && finishText(true), { signal });
    textRef.current = { id, name: n.name, board, mount: mountsRef.current[board] ?? 0, el, host, original: el.textContent ?? '', saver, style, abort, latest: { text: el.innerText, br: el.lastChild?.nodeName === 'BR' } };
    setTextId(id);
    el.focus({ preventScroll: true });
    el.ownerDocument.execCommand('selectAll');
    return true;
  };
  startTextRef.current = startTextEdit;
  /** Box of the text being edited (grows while typing), page coordinates. */
  const textBox = (): Box | undefined => {
    const t = textRef.current;
    if (!t) return undefined;
    const b = boards.find((x) => x.id === t.board);
    const boardEl = liveElement(t.host, t.board);
    if (!b || !boardEl) return index.get(t.id)?.box;
    const br = boardEl.getBoundingClientRect();
    const k = b.width > 0 && br.width > 0 ? br.width / b.width : 1;
    const r = t.el.getBoundingClientRect();
    return { x: b.x + (r.left - br.left) / k, y: b.y + (r.top - br.top) / k, w: r.width / k, h: r.height / k };
  };

  // ---- Overlay ----
  const scr = (b: Box) => ({ left: cam.x + b.x * cam.z, top: cam.y + b.y * cam.z, width: Math.max(1, b.w * cam.z), height: Math.max(1, b.h * cam.z) });
  /** Smart guide style (page → screen coordinates): 1px `danger` line (Smart Guide design `xUDJD`). */
  const guideStyle = (g: Guide): CSSProperties =>
    g.orientation === 'v'
      ? { left: cam.x + g.at * cam.z, top: cam.y + g.from * cam.z, width: 1, height: Math.max(1, (g.to - g.from) * cam.z) }
      : { left: cam.x + g.from * cam.z, top: cam.y + g.at * cam.z, width: Math.max(1, (g.to - g.from) * cam.z), height: 1 };
  /** Distance label style (Distance Label `CVzUp`): pill at the midpoint of the measured segment. */
  const measureStyle = (m: Measure): CSSProperties =>
    m.axis === 'x'
      ? { left: cam.x + ((m.from + m.to) / 2) * cam.z, top: cam.y + m.at * cam.z }
      : { left: cam.x + m.at * cam.z, top: cam.y + ((m.from + m.to) / 2) * cam.z };
  const overlay: ReactNode[] = [];
  // Peer selections are drawn first (under ours). One outline per node, name tag on the first node.
  // Nodes locked by a peer (being edited) go first: thick outline and the "editing" tag sit there.
  // Several peers marking the same node → their tags line up in one row (the editor first), not stacked.
  const peerTags = new Map<string, { s: { left: number; top: number }; tags: { key: string; color: string; text: string; editing: boolean }[] }>();
  for (const p of peerSelections ?? []) {
    const locked = new Set(p.locks ?? []);
    const ids = [...locked, ...p.ids.filter((id) => !locked.has(id))];
    let tagged = false;
    for (const id of ids) {
      const b = boxOf(id);
      if (!b) continue;
      const s = scr(b);
      const isLocked = locked.has(id);
      overlay.push(<div key={`peer:${p.key}:${id}`} className={`peer-selection ${p.color}${isLocked ? ' locked' : ''}`} style={s} aria-hidden="true" />);
      if (!tagged) {
        tagged = true;
        const at = peerTags.get(id) ?? { s: { left: s.left, top: s.top }, tags: [] };
        at.tags.push({ key: p.key, color: p.color, text: isLocked ? `${p.name} · editing` : p.name, editing: isLocked });
        peerTags.set(id, at);
      }
    }
  }
  for (const [id, { s, tags }] of peerTags) {
    tags.sort((a, b) => Number(b.editing) - Number(a.editing));
    overlay.push(
      <span key={`peer-tags:${id}`} className="peer-selection-tags" style={{ left: s.left, top: s.top }} aria-hidden="true">
        {tags.map((t) => (
          <span key={t.key} className={`peer-selection-tag ${t.color}`}>
            {t.text}
          </span>
        ))}
      </span>,
    );
  }
  if (active && !pathEditing) {
    const reorder = gesture?.kind === 'reorder' ? gesture : undefined;
    const marquee = gesture?.kind === 'marquee' && gesture.moved ? gesture : undefined;
    const hoverBox = hover && hoverable && !gesture && !textId ? boxOf(hover) : undefined;
    if (hoverBox) overlay.push(<div key="hover" className="edit-hover" style={scr(hoverBox)} />);
    const layerBox = externalHover && externalHover !== hover && !selection.includes(externalHover) && !gesture ? boxOf(externalHover) : undefined;
    if (layerBox) overlay.push(<div key="layer-hover" className="edit-hover" style={scr(layerBox)} />);
    // Alt+hover distance measure (design GSpGv): selection stays accent, hover target plain outline, distances danger + pill
    // "Measuring to <name> · Alt". Empty selection or no distance → no overlay.
    if (hoverBox && measuring && hover) {
      const selBox = unionBox(
        selection.flatMap((id) => {
          const b = boxOf(id);
          return b ? [b] : [];
        }),
      );
      if (selBox) {
        measure(selBox, hoverBox).forEach((m, i) => {
          overlay.push(<div key={`mg:${i}`} className="snap-guide" style={guideStyle({ orientation: m.axis === 'x' ? 'h' : 'v', at: m.at, from: m.from, to: m.to })} />);
          overlay.push(
            <span key={`ml:${i}`} className="snap-label" style={measureStyle(m)}>
              {Math.round(m.value)}
            </span>,
          );
        });
        const hs = scr(hoverBox);
        overlay.push(
          <div key="measure-hint" className="measure-hint" style={{ left: hs.left + hs.width / 2, top: hs.top - 6 }}>
            Measuring to {index.get(hover)?.name ?? hover} · Alt
          </div>,
        );
      }
    }
    if (marquee) {
      const rect = boxFrom(marquee.p0, marquee.p);
      for (const id of (marquee.nested ? marqueeNested : marqueeSelect)(marqueeCandidates(marquee), rect)) {
        const b = boxOf(id);
        if (b) overlay.push(<div key={`mq:${id}`} className="edit-hover" style={scr(b)} />);
      }
      overlay.push(<div key="marquee" className="edit-marquee" style={scr(rect)} />);
    }
    /** Visual of the drop target container (§D): `edit-drop-target` outline; for flow also an insert bar + hint like reorder. */
    const dropVisuals = (plan: DropPlan, kp: string): ReactNode[] => {
      // `page`: going out to empty canvas — no target container to highlight.
      if (plan.kind === 'stay' || plan.kind === 'none' || plan.kind === 'page') return [];
      const c = plan.container.box;
      const out: ReactNode[] = [<div key={`${kp}target`} className="edit-drop-target" style={scr({ x: c.x - 4 / cam.z, y: c.y - 4 / cam.z, w: c.w + 8 / cam.z, h: c.h + 8 / cam.z })} />];
      if (plan.kind === 'flow') {
        const t = plan.target;
        const row = plan.container.layout === 'row';
        out.push(
          <div key={`${kp}bar`} className={`edit-drop-bar ${row ? 'row' : 'column'}`} style={scr(t.bar)}>
            <i />
            <i />
          </div>,
        );
        const bs = scr(t.bar);
        const cs = scr(c);
        out.push(
          <div key={`${kp}hint`} className="edit-drop-hint" style={row ? { left: bs.left + bs.width / 2, top: cs.top + cs.height + 10 } : { left: cs.left + cs.width / 2, top: bs.top + bs.height + 8 }}>
            <Icon name={row ? 'arrowLeftRight' : 'arrowUpDown'} size={10} />
            {reorderHint(t.position, plan.container.name)}
          </div>,
        );
      }
      return out;
    };
    const members = selection.flatMap((id) => {
      const b = boxOf(id);
      return b ? [{ id, b }] : [];
    });
    const bound = unionBox(members.map((m) => m.b));
    const tb = textId ? textBox() : undefined;
    if (tb) {
      // "Text Edit Box" design: 1.5px accent line, 0.75px outside the text box, without handles and badge.
      overlay.push(<div key="text-edit" className="edit-text-box" style={scr({ x: tb.x - 0.75 / cam.z, y: tb.y - 0.75 / cam.z, w: tb.w + 1.5 / cam.z, h: tb.h + 1.5 / cam.z })} />);
    } else if (reorder) {
      overlay.push(<div key="ghost" className="edit-ghost-slot" style={scr(reorder.node.box)} />);
      overlay.push(...dropVisuals(reorder.plan, ''));
    } else if (bound && members.length) {
      // Master/instance selection only: purple box, handles and badge (design xTIr4 "Selection" $component).
      const tone = members.every((m) => kinds?.has(m.id)) ? 'component' : undefined;
      if (members.length > 1) for (const m of members) overlay.push(<div key={`member:${m.id}`} className={`edit-member${tone ? ' component' : ''}`} style={scr(m.b)} />);
      overlay.push(
        // While moving, the badge shows the rounded position that will be committed (design fvbjN "664, 64").
        <SelectionBox
          key="selection"
          style={scr(bound)}
          handles={canEdit && !(gesture?.kind === 'move')}
          rotate={canEdit && gesture?.kind !== 'move' && members.every((m) => index.get(m.id)?.type !== 'board' && !m.id.includes('/'))}
          label={gesture?.kind === 'move' ? posBadge(members.length, bound) : gesture?.kind === 'rotate' && gesture.moved ? `${normAngle((gesture.members.length === 1 ? (gesture.members[0]!.rotation ?? 0) : 0) + gesture.delta).toFixed(0)}°` : sizeBadge(members.length, bound)}
          tone={tone}
        />,
      );
      // Preview of the reparent target container during a move (§D): board/'none' frame outline or flow container bar+hint.
      if (gesture?.kind === 'move' && gesture.plan) overlay.push(...dropVisuals(gesture.plan, 'm:'));
    }
    // Smart guides + distance labels during move/resize (design fvbjN): danger color to differ from accent.
    const snap = gesture && (gesture.kind === 'move' || gesture.kind === 'resize') ? gesture.snap : undefined;
    if (snap) {
      snap.guides.forEach((g, i) => overlay.push(<div key={`snap:${i}`} className="snap-guide" style={guideStyle(g)} />));
      snap.gaps.forEach((m, i) =>
        overlay.push(
          <span key={`gap:${i}`} className="snap-label" style={measureStyle(m)}>
            {Math.round(m.value)}
          </span>,
        ),
      );
    }
    if (components && !reorder && !marquee) overlay.push(...componentMarks(components, selection, index, boxOf, scr, onSelectIds));
    const pb = pastedTag && !gesture && selection.includes(pastedTag.id) ? boxOf(pastedTag.id) : undefined;
    if (pb) {
      const s = scr(pb);
      overlay.push(
        <span key="pasted-tag" className="change-tag pasted-tag" aria-hidden="true" style={{ left: s.left, top: s.top + s.height + 24 }}>
          <Icon name="clipboardPaste" size={10} />
          Pasted · {pastedTag!.label}
        </span>,
      );
    }
  }

  return {
    onMounted,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onPointerCancel,
    onPointerLeave,
    cancel,
    overlay,
    boardBox,
    dragging: gesture !== null && gesture.moved && gesture.kind !== 'marquee',
    /** Page geometry tree (edit actions story 6, editActions.ts). */
    scene: () => geo,
    /** Changes each time a board is remounted (new `scene` geometry): the owner of action availability recomputes. */
    sceneKey: boards.map((b) => `${b.id}:${mounts[b.id] ?? 0}`).join(','),
    contextSelect,
    startTextEdit,
    textEditing: textId !== undefined,
    /** Live node geometry (path point editing, pathTools.tsx). */
    nodeGeo: (id: string): GeoNode | undefined => index.get(id),
    /** Live node element in its board's shadow root (`d` preview). */
    liveEl: (id: string): HTMLElement | undefined => {
      const host = hostOf(id);
      return host ? liveElement(host, id) : undefined;
    },
  };
}

/** Component tag above a node (Component Tag design gNzrP): master = purple fill, instance = `component-soft` background. */
function ComponentTag({ kind, label, at }: { kind: 'master' | 'instance'; label: string; at: { left: number; top: number } }) {
  return (
    <div className={`component-tag ${kind}`} style={{ left: at.left, top: at.top - 18 }}>
      <Icon name={kind === 'master' ? 'component' : 'diamond'} size={10} />
      <span>{label}</span>
    </div>
  );
}

/**
 * Component markers (design section 08): master selected → master tag + a tag on each of its instances; instance selected → instance
 * tag; composite selection (instance content) → dashed outline + "<instance> · <master>" tag on the outermost instance and
 * an "Esc to exit instance" breadcrumb at the top left of the canvas.
 */
function componentMarks(
  info: ComponentInfo,
  selection: readonly string[],
  index: ReadonlyMap<string, GeoNode>,
  boxOf: (id: string) => Box | undefined,
  scr: (b: Box) => { left: number; top: number; width: number; height: number },
  onSelectIds: (ids: string[]) => void,
): ReactNode[] {
  const out: ReactNode[] = [];
  const masterName = (instanceId: string) => info.masterById.get(info.instances.get(instanceId)?.componentId as string)?.name ?? 'Component';
  const tagged = new Set<string>();
  const tag = (id: string, kind: 'master' | 'instance', label: string) => {
    const b = boxOf(id);
    if (!b || tagged.has(id)) return;
    tagged.add(id);
    out.push(<ComponentTag key={`tag:${id}`} kind={kind} label={label} at={scr(b)} />);
  };
  const roots = [...new Set(selection.filter(isComposite).map(instanceRootOf))];
  for (const r of roots) {
    const b = boxOf(r);
    if (!b) continue;
    out.push(<div key={`inst:${r}`} className="edit-instance-outline" style={scr(b)} />);
    tag(r, 'instance', `${index.get(r)?.name ?? info.stored.get(r)?.name ?? ''} · ${masterName(r)}`);
  }
  for (const id of selection) {
    const kind = info.kinds.get(id);
    if (kind === 'instance') tag(id, 'instance', masterName(id));
    else if (kind === 'master') {
      const m = info.masterById.get(id);
      tag(id, 'master', m?.name ?? '');
      for (const i of m?.instances ?? []) tag(i, 'instance', m!.name);
    }
  }
  const primary = selection[selection.length - 1];
  if (primary && isComposite(primary) && index.has(primary)) {
    const root = instanceRootOf(primary);
    out.push(
      <div key="instance-breadcrumb" className="instance-breadcrumb canvas-overlay-ui" role="navigation" aria-label="Instance">
        <button type="button" className="instance-breadcrumb-root" title="Select instance" onClick={() => onSelectIds([root])}>
          <Icon name="diamond" size={12} />
          <span>{index.get(root)?.name ?? info.stored.get(root)?.name ?? root}</span>
        </button>
        <Icon name="chevronRight" size={12} className="instance-breadcrumb-sep" />
        <span className="instance-breadcrumb-child">{index.get(primary)?.name}</span>
        <i className="instance-breadcrumb-divider" aria-hidden="true" />
        <span className="instance-breadcrumb-hint">Esc to exit instance</span>
      </div>,
    );
  }
  return out;
}

/** Apply the snap adjustment to box `to` from `resizeBox`: `e`/`s` grow the side, `w`/`n` move
 * the anchor side. `x`/`y` are computed from the anchor edge (not the raw delta) so the `w`/`h` ≥ 1 clamp does not
 * make the unmoved edge drift too. */
const applyResizeSnap = (to: Box, handle: Handle, s: Snap): Box => {
  const w = Math.max(1, to.w + (handle.includes('e') ? s.dx : 0) - (handle.includes('w') ? s.dx : 0));
  const h = Math.max(1, to.h + (handle.includes('s') ? s.dy : 0) - (handle.includes('n') ? s.dy : 0));
  return {
    x: handle.includes('w') ? to.x + to.w - w : to.x,
    y: handle.includes('n') ? to.y + to.h - h : to.y,
    w,
    h,
  };
};

/** Final box of a resize member as committed (`committedBox`): single = handle box, multi = scaled. */
const memberBox = (g: { members: readonly GeoNode[]; from: Box }, n: GeoNode, to: Box): Box => committedBox(n, g.members.length === 1 ? to : scaleBox(n.box, g.from, to));

/** Selection box ("Selection" design): 1.5px accent line, 8 white handles, size badge below. */
export function SelectionBox({ style, handles, label, tone, rotate }: { style: CSSProperties; handles: boolean; label: string; tone?: 'component' | undefined; rotate?: boolean | undefined }) {
  return (
    <div className={`selection${tone ? ` ${tone}` : ''}`} style={style}>
      {/* Selection sides can be dragged along their line (Figma parity), not only at the middle handle; corner handles sit on top. */}
      {/* Rotate zone (Figma): just outside each corner, under the corner handle. */}
      {handles && rotate && (['nw', 'ne', 'se', 'sw'] as const).map((h) => <i key={`rot-${h}`} className={`rotate-zone ${h}`} data-rotate={h} />)}
      {handles && (['n', 'e', 's', 'w'] as const).map((h) => <i key={`edge-${h}`} className={`edge ${h}`} data-handle={h} style={{ cursor: HANDLE_CURSOR[h] }} />)}
      {HANDLES.map((h) => (
        <i key={h} className={`handle ${h}${handles ? ' active' : ''}`} data-handle={handles ? h : undefined} style={handles ? { cursor: HANDLE_CURSOR[h] } : undefined} />
      ))}
      <span className="size-badge">{label}</span>
    </div>
  );
}

/** Node clone for the reorder drag preview ("Drag Preview" design: opacity 0.92 + shadow), in its own shadow root. */
function dragGhost(el: HTMLElement, box: Box): HTMLElement {
  const wrap = el.ownerDocument.createElement('div');
  wrap.className = 'edit-drag-preview';
  const shadow = wrap.attachShadow({ mode: 'open' });
  const style = el.ownerDocument.createElement('style');
  style.textContent = ':host{all:initial;display:block}';
  const inner = el.ownerDocument.createElement('div');
  inner.style.cssText = `position:relative;width:${box.w}px;height:${box.h}px;transform-origin:0 0`;
  const clone = el.cloneNode(true) as HTMLElement;
  Object.assign(clone.style, { position: 'absolute', left: '0', top: '0', right: 'auto', bottom: 'auto', margin: '0', width: `${box.w}px`, height: `${box.h}px`, opacity: '1' });
  inner.appendChild(clone);
  shadow.replaceChildren(style, inner);
  return wrap;
}
function placeGhost(ghost: HTMLElement, box: Box, d: Point, cam: Camera) {
  ghost.style.left = `${cam.x + (box.x + d.x) * cam.z}px`;
  ghost.style.top = `${cam.y + (box.y + d.y) * cam.z}px`;
  const inner = ghost.shadowRoot?.lastElementChild as HTMLElement | null;
  if (inner) inner.style.transform = `scale(${cam.z})`;
  ghost.style.width = `${box.w * cam.z}px`;
  ghost.style.height = `${box.h * cam.z}px`;
}
