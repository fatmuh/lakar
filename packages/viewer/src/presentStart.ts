// Where Present starts when it is opened from the editor: what the user is looking at, not the first board of the file.
import type { LakarDocument } from '@lakar/schema';

type Loose = { id: string; type?: string; name?: string; children?: Loose[]; slots?: Record<string, Loose[]> };

const holds = (n: Loose, id: string): boolean =>
  n.id === id || [...(n.children ?? []), ...Object.values(n.slots ?? {}).flat()].some((k) => holds(k, id));

/**
 * The board of the last selected layer. With nothing on a board selected: the start of a flow on page `pageId`, else the
 * first board of that page. Undefined = Present decides (the first flow, or the first board of the file).
 */
export function presentStart(doc: LakarDocument, selection: readonly string[], pageId?: string): { id: string; name: string } | undefined {
  const boardsOf = (p: { children: readonly unknown[] }) => (p.children as Loose[]).filter((n) => n.type === 'board');
  const found = (b: Loose | undefined) => b && { id: b.id, name: b.name ?? '' };
  // A layer inside an instance has the address `<instance>/<layer>`.
  const picked = selection[selection.length - 1]?.split('/')[0];
  const board = picked === undefined ? undefined : doc.pages.flatMap(boardsOf).find((b) => holds(b, picked));
  if (board) return found(board);
  const page = doc.pages.find((p) => p.id === pageId);
  if (!page) return undefined;
  const here = boardsOf(page);
  const starts = (doc.flows ?? []).map((f) => f.startBoardId);
  return found(here.find((b) => b.id === starts.find((s) => here.some((h) => h.id === s))) ?? here[0]);
}
