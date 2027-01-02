// Translator forest → core ops for `write_html`. All writes remain ordinary `add/duplicate/move/remove`;
// there is no HTML-specific node shape. Replace ordering proof: clones are duplicated and moved out of the target BEFORE
// the target is removed, so clones from the target's own subtree survive in one atomic transaction.
import { OPS_MAX, type AnyNode, type BoardNode, type DocOp, type FrameNode, type LakarDocument, type Page } from '@lakar/schema';
import { WriteHtmlError, type WriteNode } from './types.js';

export type WriteHtmlTarget =
  | { kind: 'page'; page: Page }
  | { kind: 'container'; parent: BoardNode | FrameNode }
  | { kind: 'replace'; node: AnyNode; parent: BoardNode | FrameNode; index: number };

type Found = { node: AnyNode; parent: BoardNode | FrameNode | null; index: number; page: Page };

function findIn(list: readonly AnyNode[], page: Page, parent: BoardNode | FrameNode | null, id: string): Found | undefined {
  for (let i = 0; i < list.length; i++) {
    const n = list[i]!;
    if (n.id === id) return { node: n, parent, index: i, page };
    if ((n.type === 'board' || n.type === 'frame') && 'children' in n) {
      const hit = findIn(n.children, page, n, id);
      if (hit) return hit;
    }
  }
  return undefined;
}

/** Find an ordinary stored node (not instance slot content) with its parent/index. */
export function findNode(doc: LakarDocument, id: string): Found | undefined {
  for (const page of doc.pages) {
    const hit = findIn(page.children, page, null, id);
    if (hit) return hit;
  }
  return undefined;
}

export type ResolveTargetOptions = { targetId?: string; mode: 'children' | 'replace'; activePageId?: string };

/**
 * Write target: the active document is implicit; `targetId` may be a document ID (active page), page, board/frame
 * (children), or non-board child node (replace). Instance contents are not supported in v1.
 */
export function resolveWriteTarget(doc: LakarDocument, opts: ResolveTargetOptions): WriteHtmlTarget {
  const page = doc.pages.find((p) => p.id === opts.activePageId) ?? doc.pages[0]!;
  if (opts.targetId === undefined || opts.targetId === doc.id) {
    if (opts.mode === 'replace') throw new WriteHtmlError('replace mode needs the targetId of the node to replace');
    return { kind: 'page', page };
  }
  const byPage = doc.pages.find((p) => p.id === opts.targetId);
  if (byPage) {
    if (opts.mode === 'replace') throw new WriteHtmlError('a page cannot be replaced; the replace target must be a child node');
    return { kind: 'page', page: byPage };
  }
  const hit = findNode(doc, opts.targetId);
  if (!hit) throw new WriteHtmlError(`target ${opts.targetId} does not exist in the active document`);
  if (opts.mode === 'children') {
    if (hit.node.type !== 'board' && hit.node.type !== 'frame') {
      throw new WriteHtmlError(`children target ${opts.targetId} is a ${hit.node.type}; it must be a page, board, or frame`);
    }
    return { kind: 'container', parent: hit.node as BoardNode | FrameNode };
  }
  if (hit.node.type === 'board') throw new WriteHtmlError('write_html cannot replace a board');
  if (!hit.parent) throw new WriteHtmlError('the target node has no writable ordinary parent');
  return { kind: 'replace', node: hit.node, parent: hit.parent, index: hit.index };
}

/** All clone node ids in the forest (pre-order). */
export function cloneIds(roots: readonly WriteNode[]): string[] {
  const out: string[] = [];
  const walk = (n: WriteNode) => {
    if (n.kind === 'clone') out.push(n.sourceId);
    else n.children.forEach(walk);
  };
  roots.forEach(walk);
  return out;
}

export type CreatedShape = { ref: string; write: WriteNode; children: CreatedShape[] };
export type WriteBoardInput = { name?: string; x?: number; y?: number; width?: number | 'hug'; height?: number | 'hug'; screen?: 'landing' | 'app' | 'mobile' };

const takeNode = (n: { children?: unknown } & Record<string, unknown>): Record<string, unknown> => {
  const { children: _children, ...rest } = n;
  return rest;
};

function autoBoardPosition(page: Page): { x: number; y: number } {
  let right = -Infinity;
  let y = 0;
  for (const b of page.children) {
    if (b.type !== 'board') continue;
    const r = b.x + b.width;
    if (r > right) {
      right = r;
      y = b.y;
    }
  }
  return right === -Infinity ? { x: 0, y: 0 } : { x: Math.round(right + 80), y };
}

function rootFixedSize(roots: readonly WriteNode[]): { width?: number; height?: number } {
  if (roots.length !== 1 || roots[0]!.kind !== 'node') return {};
  const n = roots[0]!.node;
  return {
    ...(typeof n.width === 'number' ? { width: n.width } : {}),
    ...(typeof n.height === 'number' ? { height: n.height } : {}),
  };
}

/**
 * Build ops. Every node/clone gets a `w<n>` ref so the `createdNodes` response can map input → real ID.
 * Children order: normal nodes/commit append and clones are moved to their destination parent in input pre-order.
 */
export function buildWriteHtmlOps(roots: readonly WriteNode[], target: WriteHtmlTarget, boardInput: WriteBoardInput = {}): { ops: DocOp[]; roots: CreatedShape[]; board?: CreatedShape } {
  const ops: DocOp[] = [];
  let seq = 0;
  const nextRef = () => `w${seq++}`;

  const shapeOf = (w: WriteNode): CreatedShape => ({
    ref: nextRef(),
    write: w,
    children: w.kind === 'node' ? w.children.map(shapeOf) : [],
  });
  const shapes = roots.map(shapeOf);

  const emitCloneInitial = (s: CreatedShape, temporaryParent: string | null) => {
    if (s.write.kind !== 'clone') return;
    ops.push({ op: 'duplicate', id: s.write.sourceId, ...(Object.keys(s.write.patch).length ? { patch: s.write.patch } : {}), ref: s.ref });
    // On replace, a copy is born inside the subtree about to be removed if its source is there. Move it out right away.
    ops.push({ op: 'move', id: `@${s.ref}`, parentId: temporaryParent });
  };
  const emitNode = (s: CreatedShape, parentId: string) => {
    if (s.write.kind === 'clone') {
      ops.push({ op: 'move', id: `@${s.ref}`, parentId });
      return;
    }
    ops.push({ op: 'add', parentId, node: takeNode(s.write.node), ref: s.ref });
    for (const c of s.write.children.length ? s.children : []) emitNode(c, `@${s.ref}`);
  };

  let contentParent: string;
  let boardShape: CreatedShape | undefined;
  if (target.kind === 'page') {
    const fixed = rootFixedSize(roots);
    const width = boardInput.width ?? fixed.width ?? 1440;
    const widthNum = typeof width === 'number' ? width : 1440;
    const auto = autoBoardPosition(target.page);
    const height = boardInput.height ?? fixed.height ?? 'hug';
    const boardNode = {
      type: 'board',
      name: boardInput.name ?? (roots[0]?.kind === 'node' ? roots[0].node.name.slice(0, 120) : 'HTML'),
      x: boardInput.x ?? auto.x,
      y: boardInput.y ?? auto.y,
      width: widthNum,
      height,
      screen: boardInput.screen ?? (widthNum <= 480 ? 'mobile' : widthNum <= 1024 ? 'app' : 'landing'),
    };
    boardShape = { ref: nextRef(), write: { kind: 'node', node: boardNode as never, children: [], sourcePath: '/board' }, children: shapes };
    ops.push({ op: 'add', parentId: target.page.id, node: boardNode, ref: boardShape.ref });
    contentParent = `@${boardShape.ref}`;
  } else if (target.kind === 'container') {
    contentParent = target.parent.id;
  } else {
    contentParent = target.parent.id;
  }

  if (target.kind === 'replace') {
    // Clone first → move temporarily to a parent outside the target → then remove the target (see module comment).
    const pre = (s: CreatedShape) => {
      if (s.write.kind === 'clone') emitCloneInitial(s, target.parent.id);
      else s.children.forEach(pre);
    };
    shapes.forEach(pre);
    ops.push({ op: 'remove', id: target.node.id });
    for (const s of shapes) emitNode(s, contentParent);
    // Put all replacement roots at the old target index, in order.
    shapes.forEach((s, i) => ops.push({ op: 'move', id: `@${s.ref}`, parentId: contentParent, index: target.index + i }));
  } else {
    // Without removal, clones are safely duplicated when met and moved straight to their destination.
    const emitFresh = (s: CreatedShape, parentId: string) => {
      if (s.write.kind === 'clone') {
        ops.push({ op: 'duplicate', id: s.write.sourceId, ...(Object.keys(s.write.patch).length ? { patch: s.write.patch } : {}), ref: s.ref });
        ops.push({ op: 'move', id: `@${s.ref}`, parentId });
        return;
      }
      ops.push({ op: 'add', parentId, node: takeNode(s.write.node), ref: s.ref });
      for (const c of s.children) emitFresh(c, `@${s.ref}`);
    };
    for (const s of shapes) emitFresh(s, contentParent);
  }

  if (ops.length > OPS_MAX) throw new WriteHtmlError(`HTML produces ${ops.length} ops; at most ${OPS_MAX} ops per write_html`);
  return { ops, roots: shapes, ...(boardShape ? { board: boardShape } : {}) };
}

export type CreatedNodeTree = { id: string; type: string; name: string; children?: CreatedNodeTree[] };

/** Materialise the commit refs map into an input→ID tree for the response. */
export function createdTree(shapes: readonly CreatedShape[], refs: Record<string, string>, lookup: (id: string) => { type: string; name: string } | undefined): CreatedNodeTree[] {
  const one = (s: CreatedShape): CreatedNodeTree => {
    const id = refs[s.ref]!;
    const found = lookup(id);
    const fallback = s.write.kind === 'node' ? { type: s.write.node.type, name: s.write.node.name } : { type: 'clone', name: 'Clone' };
    const kids = createdTree(s.children, refs, lookup);
    return { id, type: found?.type ?? fallback.type, name: found?.name ?? fallback.name, ...(kids.length ? { children: kids } : {}) };
  };
  return shapes.map(one);
}
