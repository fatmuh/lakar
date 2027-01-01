// Structural validation of board breakpoints (v19, spec-breakpoints): cross-board relations that a per-node schema
// cannot express. Pure, no IO; used by the stored document superRefine.

export type BreakpointStructureIssue = { path: (string | number)[]; message: string };

/** Page child (v20: board or free node); only `type:'board'` follows the breakpoint rules. */
type BoardLike = {
  id: string;
  type?: string;
  width?: unknown;
  children?: readonly unknown[];
  breakpoint?: { baseId: string } | undefined;
};

/** Maximum number of breakpoints per base on one page (guard for the cascade and the canvas). */
export const BREAKPOINTS_PER_BASE_MAX = 8;

/** Does the document have at least one breakpoint board? */
export function hasBreakpoints(doc: { pages: readonly { children: readonly BoardLike[] }[] }): boolean {
  return doc.pages.some((p) => p.children.some((b) => b.type === 'board' && b.breakpoint !== undefined));
}

/**
 * v19 invariants: the base is on the same page and is not a breakpoint; breakpoint content is not stored;
 * width is unique per base; the number of breakpoints per base is limited. An override that points at a missing layer is
 * on purpose not a structural error: it is stale, ignored at expansion, and reported as a diagnostic.
 */
export function breakpointIssues(doc: { pages: readonly { children: readonly BoardLike[] }[] }): BreakpointStructureIssue[] {
  const out: BreakpointStructureIssue[] = [];
  doc.pages.forEach((page, pi) => {
    const boards = page.children;
    const byId = new Map(boards.map((b) => [b.id, b] as const));
    const perBase = new Map<string, BoardLike[]>();
    for (const b of boards) {
      if (b.type !== 'board' || !b.breakpoint) continue;
      (perBase.get(b.breakpoint.baseId) ?? perBase.set(b.breakpoint.baseId, []).get(b.breakpoint.baseId)!).push(b);
    }
    boards.forEach((b, bi) => {
      const bp = b.type === 'board' ? b.breakpoint : undefined;
      if (!bp) return;
      const at = (key: string) => ['pages', pi, 'children', bi, 'breakpoint', key];
      const base = byId.get(bp.baseId);
      if (!base || base.type !== 'board') {
        out.push({ path: at('baseId'), message: `base board ${bp.baseId} is not on the same page` });
      } else if (base.breakpoint) {
        out.push({ path: at('baseId'), message: `a breakpoint base must be a regular board, not breakpoint ${bp.baseId}` });
      }
      if ((b.children?.length ?? 0) > 0) {
        out.push({ path: ['pages', pi, 'children', bi, 'children'], message: 'children of a breakpoint board must be empty; content is drawn live from the base board' });
      }
      for (const key of Object.keys((b.breakpoint as { overrides?: Record<string, unknown> }).overrides ?? {})) {
        if (key === bp.baseId) {
          out.push({ path: [...at('overrides'), key], message: 'board root overrides are not supported; change the visual properties of the breakpoint board directly' });
        }
      }
    });
    for (const [baseId, list] of perBase) {
      if (list.length > BREAKPOINTS_PER_BASE_MAX) {
        out.push({ path: ['pages', pi, 'children'], message: `base ${baseId} has ${list.length} breakpoints; the maximum is ${BREAKPOINTS_PER_BASE_MAX}` });
      }
      const widths = new Map<unknown, string>();
      for (const b of list) {
        const first = widths.get(b.width);
        if (first) out.push({ path: ['pages', pi, 'children', boards.indexOf(b), 'width'], message: `breakpoints ${b.id} and ${first} both have width ${b.width} for base ${baseId}` });
        else widths.set(b.width, b.id);
      }
    }
  });
  return out;
}
