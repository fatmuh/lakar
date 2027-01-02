/// <reference lib="dom" />
// Live board geometry (editor-canvas story 4): each node's box is measured from its `[data-lakar-id]` element in the board's
// shadow root (liveBoard.ts) then mapped to a `GeoNode` tree (gesture.ts) in page coordinates. Tree structure,
// stored x/y, and flow/absolute rules come from the resolved document board (same as render layout.ts).
import { NODE_ATTR, SWITCH_ATTR } from '@lakar/render';
import type { BoardNode, ChildNode } from '@lakar/schema';
import type { GeoNode } from './gesture.js';

/** Element of node `id` in the shadow root of live board `host`. */
export function liveElement(host: HTMLElement, id: string): HTMLElement | undefined {
  return host.shadowRoot?.querySelector<HTMLElement>(`[${NODE_ATTR}="${CSS.escape(id)}"]`) ?? undefined;
}

/**
 * Size of node `id` on live board `boardId` in design coordinates (Design panel story 5: W/H hug/fill and Fixed from
 * measured size). The `[data-live-board]` host has its natural size and is scaled by `transform`, so scale = host screen width
 * ÷ `offsetWidth`. Node/board ids are alphanumeric (schema), so safe to use directly in attribute selectors.
 */
export function measureLiveSize(root: ParentNode, boardId: string, id: string): { w: number; h: number } | undefined {
  const host = root.querySelector<HTMLElement>(`[data-live-board="${boardId}"]`);
  const el = host?.shadowRoot?.querySelector(`[${NODE_ATTR}="${id}"]`);
  if (!host || !el) return undefined;
  const round = (n: number) => Math.round(n * 100) / 100;
  // HTML element: layout size without transforms (node rotation and camera scale do not inflate the box).
  const box = el as Partial<HTMLElement>;
  if (typeof box.offsetWidth === 'number' && typeof box.offsetHeight === 'number') return { w: round(box.offsetWidth), h: round(box.offsetHeight) };
  // SVG element (no offsetWidth): screen box divided by the host scale.
  const hr = host.getBoundingClientRect();
  const k = host.offsetWidth > 0 && hr.width > 0 ? hr.width / host.offsetWidth : 1;
  const r = el.getBoundingClientRect();
  return { w: round(r.width / k), h: round(r.height / k) };
}

/**
 * Page geometry (editor-canvas story 6): measured boards as is, boards not yet mounted become childless stubs
 * with the box from the document, so board actions (z order, align, select all) still know their position.
 */
export function pageGeometry(boards: readonly { id: string; name: string; x: number; y: number; width: number; height: number; free?: string | undefined }[], measured: (id: string) => GeoNode | undefined): GeoNode[] {
  return boards.map(
    (b) =>
      measured(b.id) ?? {
        id: b.id,
        // A free node (v20) not yet mounted: a stub of its node type (not a board) so actions do not treat it as a board.
        type: b.free ?? 'board',
        name: b.name,
        box: { x: b.x, y: b.y, w: b.width, h: b.height },
        parentId: undefined,
        absolute: true,
        x: b.x,
        y: b.y,
        layout: b.free ? (b.free === 'frame' ? 'none' : undefined) : 'column',
        children: [],
      },
  );
}

/** Marker of a stored `fill` size (to freeze it when the node moves out to the canvas). */
const fillOf = (n: { width?: unknown; height?: unknown }) => (n.width === 'fill' || n.height === 'fill' ? { w: n.width === 'fill', h: n.height === 'fill' } : undefined);

/**
 * Geometry tree of free node (v20) `node` at page position `at` from the live DOM `host` (the `mountRootNode` wrapper):
 * scale = host screen width ÷ `offsetWidth`; box relative to the host corner. Not mounted → undefined.
 */
export function measureRoot(host: HTMLElement, node: ChildNode, at: { x: number; y: number }, kinds?: ReadonlyMap<string, 'master' | 'instance'>): GeoNode | undefined {
  const els = new Map<string, Element>();
  for (const el of host.shadowRoot?.querySelectorAll(`[${NODE_ATTR}]`) ?? []) {
    const id = el.getAttribute(NODE_ATTR);
    if (id && !els.has(id)) els.set(id, el);
  }
  if (!els.has(node.id)) return undefined;
  const hr = host.getBoundingClientRect();
  const k = host.offsetWidth > 0 && hr.width > 0 ? hr.width / host.offsetWidth : 1;
  const boxOf = (el: Element) => {
    const r = el.getBoundingClientRect();
    return { x: at.x + (r.left - hr.left) / k, y: at.y + (r.top - hr.top) / k, w: r.width / k, h: r.height / k };
  };
  const g = geoChild(els, boxOf, kinds, node, undefined, 'none');
  if (!g) return undefined;
  return { ...g, absolute: true, x: at.x, y: at.y };
}

const stateHides = (n: ChildNode, el: Element): boolean =>
  (n as { stateStyles?: readonly { hidden?: boolean | undefined }[] }).stateStyles?.some((l) => l.hidden) === true && el.closest(`[${SWITCH_ATTR}]`) !== null && getComputedStyle(el).display === 'none';

/** Child node (or free node root, `parentId` undefined) → GeoNode from measured elements `els`. */
function geoChild(
  els: ReadonlyMap<string, Element>,
  boxOf: (el: Element) => { x: number; y: number; w: number; h: number },
  kinds: ReadonlyMap<string, 'master' | 'instance'> | undefined,
  n: ChildNode,
  parentId: string | undefined,
  parentLayout: 'row' | 'column' | 'grid' | 'none',
): GeoNode | undefined {
  const el = els.get(n.id);
  if (!el) return undefined;
  const absolute = parentLayout === 'none' || n.position === 'absolute';
  const layout = n.type === 'frame' ? (n.layout ?? 'none') : undefined;
  const g: GeoNode = {
    id: n.id,
    type: n.type,
    name: n.name,
    box: boxOf(el),
    parentId,
    absolute,
    x: absolute ? (n.x ?? 0) : 0,
    y: absolute ? (n.y ?? 0) : 0,
    layout,
    children: [],
  };
  const fill = fillOf(n as { width?: unknown; height?: unknown });
  if (fill) g.fill = fill;
  const st = n as { hidden?: unknown; locked?: unknown; flipX?: unknown; flipY?: unknown };
  // A layer its state hides cannot be picked either.
  if (st.hidden === true || stateHides(n, el)) g.hidden = true;
  if (st.locked === true) g.locked = true;
  if (st.flipX === true) g.flipX = true;
  if (st.flipY === true) g.flipY = true;
  if ((n as { transform?: unknown }).transform !== undefined && el instanceof HTMLElement && el.offsetWidth > 0 && el.offsetHeight > 0 && g.box.w > 0 && g.box.h > 0) {
    g.scale = { x: g.box.w / el.offsetWidth, y: g.box.h / el.offsetHeight };
  }
  const rot = (n as { rotation?: unknown }).rotation;
  if (typeof rot === 'number' && rot) g.rotation = rot;
  // Master/instance from the stored document (component epic story 4): an expanded instance root has the master node's type.
  const kind = kinds?.get(n.id);
  if (kind) g.component = kind;
  if (n.type === 'frame')
    for (const c of n.children) {
      const cg = geoChild(els, boxOf, kinds, c, n.id, layout ?? 'none');
      if (cg) g.children.push(cg);
    }
  return g;
}

/**
 * Geometry tree of board `board` (page position `at`) from the live DOM in `host`. Scale = board element screen width /
 * board width. Nodes without an element (not mounted) are skipped with their descendants. Board not mounted → undefined.
 */
export function measureBoard(host: HTMLElement, board: BoardNode, at: { x: number; y: number }, kinds?: ReadonlyMap<string, 'master' | 'instance'>): GeoNode | undefined {
  const els = new Map<string, Element>();
  for (const el of host.shadowRoot?.querySelectorAll(`[${NODE_ATTR}]`) ?? []) {
    const id = el.getAttribute(NODE_ATTR);
    if (id && !els.has(id)) els.set(id, el);
  }
  const boardEl = els.get(board.id);
  if (!boardEl) return undefined;
  const br = boardEl.getBoundingClientRect();
  const k = board.width > 0 && br.width > 0 ? br.width / board.width : 1;
  const boxOf = (el: Element) => {
    const r = el.getBoundingClientRect();
    return { x: at.x + (r.left - br.left) / k, y: at.y + (r.top - br.top) / k, w: r.width / k, h: r.height / k };
  };
  const child = (n: ChildNode, parentId: string, parentLayout: 'row' | 'column' | 'grid' | 'none'): GeoNode | undefined => geoChild(els, boxOf, kinds, n, parentId, parentLayout);
  const root: GeoNode = {
    id: board.id,
    type: 'board',
    name: board.name,
    // Height from the DOM: a `height:'hug'` board has no stored number (fixed board: same as its height).
    box: { x: at.x, y: at.y, w: board.width, h: typeof board.height === 'number' ? board.height : br.height / k },
    parentId: undefined,
    absolute: true,
    x: board.x,
    y: board.y,
    layout: 'column',
    children: [],
  };
  for (const c of board.children) {
    const cg = child(c, board.id, 'column');
    if (cg) root.children.push(cg);
  }
  return root;
}
