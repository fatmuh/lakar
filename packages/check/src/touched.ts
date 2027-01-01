// Boards and nodes that changed between two resolved documents (input of check and execute bounds). Pure.
import { customIconNames, type ResolvedBoardNode as BoardNode, type ResolvedChildNode as ChildNode, type ResolvedDocument } from '@lakar/schema';

// Boards only (v20: free nodes on a page are not checked per board).
const boardsOf = (doc: ResolvedDocument): BoardNode[] => doc.pages.flatMap((p) => p.children.filter((c): c is BoardNode => c.type === 'board'));

type Root = ResolvedDocument['pages'][number]['children'][number];
const rootsOf = (doc: ResolvedDocument): Root[] => doc.pages.flatMap((p) => p.children);

/** Root content to compare: its node and the document icon drawings it uses (v25; replacing an SVG changes the look). */
function contentOf(doc: ResolvedDocument): (root: Root) => string {
  const icons = doc.icons;
  return (root) => JSON.stringify(icons ? [root, customIconNames(root).map((n) => icons[n])] : [root, []]);
}

/**
 * Touched page roots (board or free node v20): in `after` but not in `before`, or their JSON
 * (already resolved, so token changes are detected too) differs. Used for daemon render/icon invalidation.
 */
export function touchedRoots(before: ResolvedDocument, after: ResolvedDocument): string[] {
  const was = contentOf(before);
  const now = contentOf(after);
  const old = new Map(rootsOf(before).map((b) => [b.id, was(b)]));
  return rootsOf(after)
    .filter((b) => old.get(b.id) !== now(b))
    .map((b) => b.id);
}

/**
 * Touched boards: in `after` but not in `before`, or their JSON (already resolved, so
 * token changes are detected too) differs. Order of the `after` document.
 */
export function touchedBoards(before: ResolvedDocument, after: ResolvedDocument): string[] {
  const was = contentOf(before);
  const now = contentOf(after);
  const old = new Map(boardsOf(before).map((b) => [b.id, was(b)]));
  return boardsOf(after)
    .filter((b) => old.get(b.id) !== now(b))
    .map((b) => b.id);
}

type Info = { props: string; parent: string; index: number };

function index(roots: readonly Root[]): Map<string, Info> {
  const out = new Map<string, Info>();
  const walk = (parentId: string, children: readonly ChildNode[]) => {
    children.forEach((c, i) => {
      const { children: _c, ...props } = c as ChildNode & { children?: unknown };
      out.set(c.id, { props: JSON.stringify(props), parent: parentId, index: i });
      if (c.type === 'frame') walk(c.id, c.children);
    });
  };
  for (const r of roots) if ('children' in r) walk(r.id, r.children);
  return out;
}

/**
 * Descendant nodes in page roots `rootIds` (board or free node v20; `after` document) that are new, or whose
 * properties, parent, or index changed. Document order. The roots themselves are not reported: they are already in
 * the caller's rootIds list.
 */
export function changedNodeIds(before: ResolvedDocument, after: ResolvedDocument, rootIds: readonly string[]): string[] {
  const want = new Set(rootIds);
  const old = index(rootsOf(before));
  const now = index(rootsOf(after).filter((r) => want.has(r.id)));
  const out: string[] = [];
  for (const [id, info] of now) {
    const prev = old.get(id);
    if (!prev || prev.props !== info.props || prev.parent !== info.parent || prev.index !== info.index) out.push(id);
  }
  return out;
}
