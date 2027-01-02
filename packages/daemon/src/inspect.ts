// Material for read endpoints (story 12): find nodes in the document, list boards, and the `inspect` tree with bounds.
import type { BoardMeasure } from '@lakar/ports';

/** Minimal node used here (structural: applies to stored and resolved documents). */
type AnyTree = { id: string; name: string; children?: readonly AnyTree[] };
type DocLike<B extends AnyTree> = { pages: readonly { id: string; name: string; children: readonly B[] }[] };

/** JSON limit of the inspect `node`; larger → depth is lowered until it fits (`truncated: true`). */
export const INSPECT_MAX_BYTES = 32 * 1024;
export const INSPECT_DEPTH_DEFAULT = 2;
export const INSPECT_DEPTH_MAX = 6;
/** Name prefix of boards still being worked on. */
export const WIP_PREFIX = '[WIP] ';

/**
 * Number of unresolved comment threads (`status:'open'`) per pinned node (spec-collab-backlog-gaps):
 * used by `get_page_tree`/`inspect` for the additive `commentCount`. Free pins (no `nodeId`) are not counted.
 */
export function openCommentCounts(doc: { comments?: readonly { nodeId?: string; status: string }[] | undefined }): Map<string, number> {
  const out = new Map<string, number>();
  for (const t of doc.comments ?? []) if (t.status === 'open' && t.nodeId) out.set(t.nodeId, (out.get(t.nodeId) ?? 0) + 1);
  return out;
}

export type Located<B extends AnyTree> = { board: B; node: AnyTree; pageName: string };

/** Node `id` (board or descendant) with its owning board. */
export function locateNode<B extends AnyTree>(doc: DocLike<B>, id: string): Located<B> | undefined {
  const walk = (n: AnyTree): AnyTree | undefined => {
    if (n.id === id) return n;
    for (const c of n.children ?? []) {
      const hit = walk(c);
      if (hit) return hit;
    }
    return undefined;
  };
  for (const p of doc.pages) {
    for (const b of p.children) {
      const node = walk(b);
      if (node) return { board: b, node, pageName: p.name };
    }
  }
  return undefined;
}

export type BoundsTuple = [number, number, number, number];

/** Rounded bounds relative to the board from measurement: board = [0,0,w,h]. */
export function boundsMap(boardId: string, m: BoardMeasure): Map<string, BoundsTuple> {
  const out = new Map<string, BoundsTuple>([[boardId, [0, 0, Math.round(m.width), Math.round(m.height)]]]);
  for (const n of m.nodes) if (!out.has(n.id)) out.set(n.id, [Math.round(n.x), Math.round(n.y), Math.round(n.width), Math.round(n.height)]);
  return out;
}

/** Stored properties (tokens as is) + bounds + nested children down to `depth` (deeper → childCount). */
function inspectTree(node: AnyTree, bounds: ReadonlyMap<string, BoundsTuple>, depth: number, comments: ReadonlyMap<string, number>): Record<string, unknown> {
  const { children, ...props } = node;
  const out: Record<string, unknown> = { ...props };
  const b = bounds.get(node.id);
  if (b) out.bounds = b;
  // Additive: only when this node has open comment threads.
  const c = comments.get(node.id);
  if (c) out.commentCount = c;
  if (Array.isArray(children)) {
    if (depth > 0) out.children = children.map((ch) => inspectTree(ch, bounds, depth - 1, comments));
    else out.childCount = children.length;
  }
  return out;
}

/** Inspect tree that fits `maxBytes` (depth lowered when needed). `comments` = {@link openCommentCounts}. */
export function inspectFit(
  node: AnyTree,
  bounds: ReadonlyMap<string, BoundsTuple>,
  depth: number,
  maxBytes = INSPECT_MAX_BYTES,
  comments: ReadonlyMap<string, number> = new Map(),
): { node: Record<string, unknown>; depth: number; truncated: boolean } {
  for (let d = depth; d >= 0; d--) {
    const tree = inspectTree(node, bounds, d, comments);
    if (d === 0 || Buffer.byteLength(JSON.stringify(tree)) <= maxBytes) return { node: tree, depth: d, truncated: d < depth };
  }
  /* c8 ignore next */
  throw new Error('unreachable');
}
