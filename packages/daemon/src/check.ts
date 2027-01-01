// Pipeline check G0 di daemon (AD-8): per board → glyphScan (allowGlyphs) → RenderPort.measure → checkBoard.
// v20: pipeline execute juga mengukur node bebas yang tersentuh (renderability + bounds), tetapi aturan LC tetap
// per-board — node bebas tidak punya viewport/semantik layar board.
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
    if (!root || (opts.requireBoards && root.type !== 'board')) throw notFound(`board ${id} tidak ada`, 'pakai ID board dari created[] execute');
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
  // Urutan dokumen antarboard terjaga (hasil disusun menurut rootIds); sort stabil hanya memisah level.
  return { boards, findings: sortFindings(findings), measures, byBoard };
}

/**
 * Render + check board `boardIds`; board diukur paralel di pool render (AD-18). Error render (FONT_MISSING,
 * NOT_FOUND, ICON_UNKNOWN, RENDER_FAILED) dilempar apa adanya: yang pertama menurut urutan board.
 * Temuan: error lalu warning, lalu urutan dokumen (urutan hasil = urutan `boardIds`, bukan urutan selesai).
 */
export async function runCheck(
  render: RenderPort<ResolvedDocument>,
  resolved: ResolvedDocument,
  boardIds: readonly string[],
  /** Tinggi terukur board `height:'hug'` lain (tabrakan LC-12); ukuran run ini menimpanya. */
  heights: ReadonlyMap<string, number> = new Map(),
  /** `cap:false` = temuan tanpa batas per aturan (fix_check); default = check biasa. */
  opts: { cap?: boolean } = {},
): Promise<CheckRun> {
  return runPipeline(render, resolved, boardIds, heights, { ...opts, requireBoards: true });
}

/**
 * Render semua akar halaman tersentuh (board + node bebas v20) dan jalankan check hanya untuk board. Node bebas
 * tetap diukur supaya execute menolak dokumen yang tidak renderable dan respons bounds memuat geometri mereka.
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
