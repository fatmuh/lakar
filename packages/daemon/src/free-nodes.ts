// Free nodes (v20, spec-free-canvas-nodes): non-board page children. Board lists (list_boards, check, board
// export) stay boards only; responses that describe page contents add a `freeNodes` field (AD-4: only adds
// fields) — omitted when the page has no free node, so responses for old documents are unchanged.
import type { ResolvedBoardNode, ResolvedDocument } from '@lakar/schema';
import { iconRefs } from '@lakar/render';

export type FreeNodeInfo = { id: string; name: string; type: string; page: string; x: number; y: number; width?: number; height?: number };

/** Free nodes of all pages (document order). */
export function freeNodes(doc: Pick<ResolvedDocument, 'pages'>): FreeNodeInfo[] {
  return doc.pages.flatMap((p) =>
    p.children
      .filter((c) => c.type !== 'board')
      .map((c) => {
        const n = c as { id: string; name: string; type: string; x?: unknown; y?: unknown; width?: unknown; height?: unknown };
        return {
          id: n.id,
          name: n.name,
          type: n.type,
          page: p.name,
          x: typeof n.x === 'number' ? n.x : 0,
          y: typeof n.y === 'number' ? n.y : 0,
          ...(typeof n.width === 'number' ? { width: n.width } : {}),
          ...(typeof n.height === 'number' ? { height: n.height } : {}),
        };
      }),
  );
}

/** `{freeNodes}` when there are free nodes; `{}` otherwise (old responses stay exactly the same). */
export function freeNodesField(doc: Pick<ResolvedDocument, 'pages'>): { freeNodes?: FreeNodeInfo[] } {
  const list = freeNodes(doc);
  return list.length ? { freeNodes: list } : {};
}

/**
 * Page children as "boards" for board-based walkers (glyph, icon, asset): boards as is; free nodes
 * are wrapped in a pseudo board with one child (no size) — render itself mounts free nodes without this wrapper.
 */
type PageRoot = ResolvedDocument['pages'][number]['children'][number];

export function boardLike(root: PageRoot): ResolvedBoardNode {
  if (root.type === 'board') return root;
  return { type: 'board', id: root.id, name: root.name, x: 0, y: 0, width: 0, height: 'hug', children: [root] } as unknown as ResolvedBoardNode;
}

/** Real/pseudo board for page root `rootId` (board or free node), or undefined. */
export function boardLikeRoot(doc: Pick<ResolvedDocument, 'pages'>, rootId: string): ResolvedBoardNode | undefined {
  for (const p of doc.pages) for (const r of p.children) if (r.id === rootId) return boardLike(r);
  return undefined;
}

/** Icon references in page root `rootId` (boards as is; free nodes through the pseudo wrapper). */
export function rootIconRefs(doc: Pick<ResolvedDocument, 'pages'>, rootId: string): ReturnType<typeof iconRefs> {
  const root = boardLikeRoot(doc, rootId);
  return root ? iconRefs(root) : [];
}
