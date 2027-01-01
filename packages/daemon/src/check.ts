// G0 check pipeline in the daemon (AD-8): per board → glyphScan (allowGlyphs) → RenderPort.measure → checkBoard.
// v20: the execute pipeline also measures touched free nodes (renderability + bounds), but LC rules stay
// per board — free nodes have no viewport/screen semantics of a board.
import { checkBoard, glyphScan, sortFindings } from '@lakar/check';
import type { BoardMeasure, RenderPort } from '@lakar/ports';
import { findRoot, summarizeFindings, type Finding, type FindingSummary, type ResolvedDocument } from '@lakar/schema';
import { boardLike } from './free-nodes.js';
import { notFound } from './errors.js';

export type BoardCheck = { id: string; name: string; summary: FindingSummary };
export type CheckRun = { boards: BoardCheck[]; findings: Finding[]; measures: Map<string, BoardMeasure>; byBoard: Map<string, Finding[]> };

async function runPipeline(
  render: RenderPort<ResolvedDocument>,
  resolved: ResolvedDocument,
  rootIds: readonly string[],
  heights: ReadonlyMap<string, number>,
  opts: { cap?: boolean; requireBoards: boolean },
): Promise<CheckRun> {
  const targets = rootIds.map((id) => {
    const root = findRoot(resolved, id)?.root;
    if (!root || (opts.requireBoards && root.type !== 'board')) throw notFound(`board ${id} does not exist`, 'use a board ID from execute created[]');
    const scan = boardLike(root);
    return { id, scan, check: root.type === 'board', allowGlyphs: glyphScan(scan).allowGlyphs };
  });
  const settled = await Promise.allSettled(targets.map((t) => render.measure(resolved, t.id, { allowGlyphs: t.allowGlyphs })));
  for (const r of settled) if (r.status === 'rejected') throw r.reason;

  const boards: BoardCheck[] = [];
  const findings: Finding[] = [];
  const measures = new Map<string, BoardMeasure>();
  const byBoard = new Map<string, Finding[]>();
  targets.forEach(({ id }, i) => measures.set(id, (settled[i] as PromiseFulfilledResult<BoardMeasure>).value));
  const known = new Map(heights);
  for (const [id, m] of measures) known.set(id, m.height);
  targets.forEach(({ id, scan, check }) => {
    if (!check) return;
    const measure = measures.get(id)!;
    const list = checkBoard({ doc: resolved, boardId: id, measure, heights: known, cap: opts.cap ?? true });
    byBoard.set(id, list);
    boards.push({ id, name: scan.name, summary: summarizeFindings(list) });
    findings.push(...list);
  });
  // Document order between boards is kept (results are arranged by rootIds); the stable sort only separates levels.
  return { boards, findings: sortFindings(findings), measures, byBoard };
}

/**
 * Render + check boards `boardIds`; boards are measured in parallel in the render pool (AD-18). Render errors (FONT_MISSING,
 * NOT_FOUND, ICON_UNKNOWN, RENDER_FAILED) are thrown as is: the first in board order.
 * Findings: errors then warnings, then document order (result order = `boardIds` order, not completion order).
 */
export async function runCheck(
  render: RenderPort<ResolvedDocument>,
  resolved: ResolvedDocument,
  boardIds: readonly string[],
  /** Measured heights of other `height:'hug'` boards (LC-12 collisions); sizes from this run override them. */
  heights: ReadonlyMap<string, number> = new Map(),
  /** `cap:false` = findings without the per-rule limit (fix_check); default = normal check. */
  opts: { cap?: boolean } = {},
): Promise<CheckRun> {
  return runPipeline(render, resolved, boardIds, heights, { ...opts, requireBoards: true });
}

/**
 * Render all touched page roots (boards + v20 free nodes) and run the check for boards only. Free nodes
 * are still measured so execute rejects a document that cannot be rendered and the bounds response carries their geometry.
 */
export async function runRootChecks(
  render: RenderPort<ResolvedDocument>,
  resolved: ResolvedDocument,
  rootIds: readonly string[],
  heights: ReadonlyMap<string, number> = new Map(),
  opts: { cap?: boolean } = {},
): Promise<CheckRun> {
  return runPipeline(render, resolved, rootIds, heights, { ...opts, requireBoards: false });
}
