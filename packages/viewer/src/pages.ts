// Page management (app 8): pure logic of the Pages panel, separate from the component so it can be tested in Node.
/**
 * Active page index. Pages are tracked by ID: stays the same after reorder/rename. `pageId` gone
 * (deleted) → neighbor: the previous page, or the next one when the first page was deleted. `lastIndex` =
 * active page index in the previous document. Without `pageId` (just opened) → `lastIndex` (from viewState).
 */
export function resolvePageIndex(pages: readonly { id: string }[], pageId: string | undefined, lastIndex: number): number {
  if (pages.length === 0) return 0;
  const clamp = (i: number) => Math.max(0, Math.min(i, pages.length - 1));
  if (pageId === undefined) return clamp(lastIndex);
  const i = pages.findIndex((p) => p.id === pageId);
  return i !== -1 ? i : clamp(lastIndex - 1);
}

/**
 * Final index of the page dragged from `from` and dropped in gap `gap` (0..n: before row `gap`).
 * `undefined` = position unchanged.
 */
export function dropTarget(from: number, gap: number): number | undefined {
  const to = gap > from ? gap - 1 : gap;
  return to === from ? undefined : to;
}
