// The `practice [--series practice|effects|polish] --iter <k> [--only P1,P3] [--reuse-pendev <j>] [--resume] [--dry-run]` command
// (story 19): Lakar vs pen.dev on frozen practice prompts (not A–E), with the same runner, wrapper and rubric v2.1 judge
// as `round`. Practice is not the G0 gate: it writes `bench/practice-<k>.md|json` for iterating on the skills, and Lakar strips
// in `bench/practice/<k>/`. The `effects` series (story 22): P5/P6 visual effects, `bench/effects-<k>.md|json`, Lakar strips in
// `bench/practice/effects/<k>/`, runs in `bench/runs/practice-effects/<k>/`. Both series (practice and effects) restart pen-desktop
// after the last pen.dev run of the iteration.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { errorMessage } from '@lakar/schema';
import { buildArgs, shellQuote } from '../claude-runner.js';
import { buildJudgeArgs, EMPTY_MCP, JUDGE_REPS, type DesignImages, type JudgeRepRecord, type Tool } from '../judge/run.js';
import { buildJudgeTextWith, DESIGN_MD_PATH, JUDGE_CRITERIA, judgeC7Problems, judgeLeaks } from '../judge/prompt.js';
import { lampiranB, readRubricJson, rubricVersionOf, type RubricJson } from '../judge/rubric.js';
import { applyLakarArchive, benchLakarSources, describeLakarArchive, planLakarArchive } from '../lakar/archive.js';
import { LakardClient, type LakardStatus } from '../lakar/lakard-client.js';
import { boardSizeProblemsFor, sizeRuleFor, versionAtLeast, LAKAR_ALLOWED_TOOLS, LAKAR_MCP_CONFIG, LAKARD_UNIT, lakarPreflightProblems, mcpServerNames, runLakar } from '../lakar/run.js';
import { Abort, log, stamp } from '../log.js';
import { emptyRecord, PENDEV_ALLOWED_TOOLS, PENDEV_MCP_CONFIG, penDesktopVersion, preflight, runOne, RUNS_ROOT } from '../pendev/run.js';
import { readPngSizeFile } from '../png/codec.js';
import { judgeImagesFromStripPng } from '../png/strip.js';
import { BENCH_ROOT, FORBIDDEN_TOKENS, forbiddenPhrases, forbiddenSources, GOLDEN_SET_PATH, REPO_ROOT, renderWith, words, type Protocol } from '../protocol.js';
import {
  c7Targets,
  copyPngExclusive,
  distDirs,
  harnessErrorStatus,
  isFinalRun,
  judgePrompt,
  newestDistMtime,
  roundRunFrom,
  runRecordPath,
  waitLakard,
  writeStrip,
  type StoredRun,
} from '../round/main.js';
import type { RoundRun } from '../round/report.js';
import { aggregateScores, appealAxis, decide, lakarGate, NO_VALID_REPS, TIME_GATE_FACTOR, TOOL_LABEL, TOOLS, type Agg, type DecisionResult, type GateResult, type PromptScore } from '../round/score.js';
import { PencilClient } from '../pendev/pencil-client.js';
import {
  comparePenHashes,
  git,
  gitPorcelain,
  isActive,
  md5PenFiles,
  PEN_DESKTOP_RESTART_TIMEOUT_MS,
  penDesktopRestartDeps,
  penDesktopRestartStep,
  restartPenDesktopAfterSeries,
  restartUserUnit,
  sha256,
  sha256Dir,
  systemdShow,
  type PenDesktopRestart,
} from '../sys.js';
import { EFFECT_ID, EFFECT_PROMPTS_PATH, EFFECT_PROMPTS_SHA256, loadPracticePrompts, POLISH_ID, POLISH_PROMPTS_PATH, POLISH_PROMPTS_SHA256, PRACTICE_DIR, PRACTICE_ID, PRACTICE_PROMPTS_PATH, PRACTICE_PROMPTS_SHA256, type PracticePrompt } from './prompts.js';

export const PRACTICE_RUNS = join(RUNS_ROOT, 'practice');
export const ROUNDS_RUNS = join(RUNS_ROOT, 'rounds');
/** Effects series runs (story 22): raw artifacts, plus pen.dev strips and .pen files kept local (EULA). */
export const EFFECTS_RUNS = join(RUNS_ROOT, 'practice-effects');
/** Polish series runs (story 23): raw artifacts, plus pen.dev strips and .pen files kept local (EULA). */
export const POLISH_RUNS = join(RUNS_ROOT, 'practice-polish');
/** Maximum iterations (story 19 plan, Plan Change Log 2026-11-18: iterations 4–6, confirmation iteration 7, then iteration 8 = a full repeat of iteration 7, which was void because of a harness defect): there is no iteration 9. */
export const MAX_ITER = 8;
/** Cumulative budget for paid runs across all practice iterations (USD): $48.09 spent on iterations 1–7 + $10 for iteration 8. */
export const BUDGET_USD = 58.09;
/** Upper cost estimate per prompt (USD, from round 1 + judge calibration): pen.dev run, Lakar run, judge 3×. */
export const COST_ESTIMATE = { pendev: 0.9, lakar: 1.1, judge: 0.8 } as const;
export type CostEstimate = { readonly pendev: number; readonly lakar: number; readonly judge: number };
/** Polish series estimate (plan 1.24, from polish-1/2: pen.dev P7 ≈ $0.6; Lakar +10% for the webapp skill). */
export const POLISH_COST_ESTIMATE: CostEstimate = { pendev: 0.6, lakar: 1.15, judge: 0.8 };
/** Minimum judge rubric version (decision rules v2 need ≥ 2.1); the current version = `bench/rubric/rubric.json` = Appendix B (Lampiran B). */
export const PRACTICE_RUBRIC_MIN = '2.1';
/** An iteration passes when Lakar is Setara/Lebih baik (on par/better) on ≥ PASS_MIN of all prompts. */
export const PASS_MIN = 3;
const SKILLS_DIR = join(REPO_ROOT, 'packages/skills/skills');
const PEN_RESTART_LIMIT_S = PEN_DESKTOP_RESTART_TIMEOUT_MS / 1000;
const PASS_DECISIONS = ['Setara', 'Lebih baik'];
export const PRACTICE_USAGE = 'usage: node bench/dist/cli.js practice [--series practice|effects|polish] --iter <k> [--only P1,P3] [--reuse-pendev <j>] [--resume] [--dry-run]';

export type SeriesId = 'practice' | 'effects' | 'polish';

/**
 * Practice series configuration. `practice` (default, story 19) = exactly the old behaviour: P1–P4, max 8 iterations, $58.09, pass
 * at ≥ 3 of 4, report `bench/practice-<k>`. `effects` (story 22) = P5/P6, max 3 iterations, $15, every prompt must pass,
 * report `bench/effects-<k>`. The practice and effects series restart pen-desktop after an iteration that ran pen.dev.
 */
export type SeriesConfig = {
  id: SeriesId;
  /** Report title. Indonesian in the series below: recorded reports are rendered again byte for byte. */
  title: string;
  promptsPath: string;
  sha: string;
  ids: RegExp;
  maxIter: number;
  budgetUsd: number;
  /** Pass: Setara/Lebih baik on ≥ `min` prompts, or on every prompt (`all`). */
  passRule: { min: number } | 'all';
  /** Report `bench/<reportPrefix>-<k>.md|json`. */
  reportPrefix: string;
  /** Runs of an iteration in `<runsRoot>/<k>/`. */
  runsRoot: string;
  /** Tracked Lakar strips in `<pngDir>/<k>/<P>-lakar.png`. */
  pngDir: string;
  /** Restart pen-desktop after the last pen.dev run of the iteration (Adam's permission; practice and effects series). */
  restartPenDesktop: boolean;
  /** Reports of iterations > 1 include a comparison with iteration 1 (before the change). */
  compareWithFirst: boolean;
  /** Cost estimate per prompt (default `COST_ESTIMATE`). */
  costEstimate?: CostEstimate;
};

export const PRACTICE_SERIES: SeriesConfig = {
  id: 'practice',
  title: 'Latihan skill',
  promptsPath: PRACTICE_PROMPTS_PATH,
  sha: PRACTICE_PROMPTS_SHA256,
  ids: PRACTICE_ID,
  maxIter: MAX_ITER,
  budgetUsd: BUDGET_USD,
  passRule: { min: PASS_MIN },
  reportPrefix: 'practice',
  runsRoot: PRACTICE_RUNS,
  pngDir: PRACTICE_DIR,
  restartPenDesktop: true,
  compareWithFirst: false,
};

/** Effects series (story 22): max 3 iterations, $15 budget, P5 and P6 must both pass. */
export const EFFECTS_SERIES: SeriesConfig = {
  id: 'effects',
  title: 'Seri efek',
  promptsPath: EFFECT_PROMPTS_PATH,
  sha: EFFECT_PROMPTS_SHA256,
  ids: EFFECT_ID,
  maxIter: 3,
  budgetUsd: 15,
  passRule: 'all',
  reportPrefix: 'effects',
  runsRoot: EFFECTS_RUNS,
  pngDir: join(PRACTICE_DIR, 'effects'),
  restartPenDesktop: true,
  compareWithFirst: true,
};

/**
 * Polish series (story 23 + 24 + 2.16): iteration 1 = baseline with the old skills/check, iteration 2 = after story 23 (reuses pen.dev
 * from iteration 1); iterations 3–4 = story 24 ($17.50 → series total ≤ $30.24, $22.58 spent); iterations 5–6 = story 2.16 (domain skills,
 * `--reuse-pendev 1`; decided at the 2026-11-19 plan checkpoint, delegated by Adam: max 6 iterations, cumulative budget
 * $34.58 = $22.58 spent after iteration 4 + $12 for story 2.16; iteration 6 only if iteration 5 is worse than polish-4 or
 * the time ratio is > 1.5). P7–P9 must all pass.
 */
export const POLISH_SERIES: SeriesConfig = {
  id: 'polish',
  title: 'Seri polish',
  promptsPath: POLISH_PROMPTS_PATH,
  sha: POLISH_PROMPTS_SHA256,
  ids: POLISH_ID,
  maxIter: 6,
  budgetUsd: 34.58,
  costEstimate: POLISH_COST_ESTIMATE,
  passRule: 'all',
  reportPrefix: 'polish',
  runsRoot: POLISH_RUNS,
  pngDir: join(PRACTICE_DIR, 'polish'),
  restartPenDesktop: true,
  compareWithFirst: true,
};

export const SERIES: Record<SeriesId, SeriesConfig> = { practice: PRACTICE_SERIES, effects: EFFECTS_SERIES, polish: POLISH_SERIES };

/** Minimum number of Setara/Lebih baik (pure). */
export const passMinOf = (series: Pick<SeriesConfig, 'passRule'>, total: number): number => (series.passRule === 'all' ? total : series.passRule.min);

/**
 * Reusing pen.dev: one iteration number for all prompts (`--reuse-pendev 1`), or a map per prompt
 * (`--reuse-pendev P8=1,P9=1`): prompts outside the map run pen.dev again.
 */
export type ReuseSpec = number | Record<string, number>;

/** Source iteration of pen.dev for prompt `id` (pure); undefined = a new pen.dev run. */
export const reuseFor = (spec: ReuseSpec | undefined, id: string): number | undefined => (typeof spec === 'number' ? spec : spec?.[id]);

/** Reuse text for reports and logs (pure). Indonesian because recorded reports are rendered again byte for byte. */
export const reuseText = (spec: ReuseSpec | undefined): string =>
  spec === undefined ? 'tidak' : typeof spec === 'number' ? `iterasi ${spec}` : `${Object.entries(spec).map(([id, j]) => `${id} ← iterasi ${j}`).join(', ')}; prompt lain pen.dev baru`;

export type PracticeArgs = { series: SeriesId; iter: number; only: string[] | undefined; reusePendev: ReuseSpec | undefined; resume: boolean; dryRun: boolean };

const posInt = (s: string | undefined) => (s !== undefined && /^[1-9]\d*$/.test(s) ? Number(s) : undefined);

/** CLI arguments (pure). */
export function parsePracticeArgs(args: readonly string[]): { ok: true; value: PracticeArgs } | { ok: false; error: string } {
  let iterRaw: string | undefined;
  let seriesRaw: string | undefined;
  let onlyRaw: string | undefined;
  let reuseRaw: string | undefined;
  let resume = false;
  let dryRun = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === '--') continue;
    const eq = (name: string) => (a.startsWith(`${name}=`) ? a.slice(name.length + 1) : undefined);
    if (a === '--series') seriesRaw = args[++i];
    else if (eq('--series') !== undefined) seriesRaw = eq('--series');
    else if (a === '--iter') iterRaw = args[++i];
    else if (eq('--iter') !== undefined) iterRaw = eq('--iter');
    else if (a === '--only') onlyRaw = args[++i];
    else if (eq('--only') !== undefined) onlyRaw = eq('--only');
    else if (a === '--reuse-pendev') reuseRaw = args[++i];
    else if (eq('--reuse-pendev') !== undefined) reuseRaw = eq('--reuse-pendev');
    else if (a === '--resume') resume = true;
    else if (a === '--dry-run') dryRun = true;
    else return { ok: false, error: `unknown argument: ${a}` };
  }
  if (seriesRaw !== undefined && !Object.hasOwn(SERIES, seriesRaw)) return { ok: false, error: `--series ${JSON.stringify(seriesRaw)}: choose ${Object.keys(SERIES).join('|')}` };
  const series = SERIES[(seriesRaw ?? 'practice') as SeriesId];
  const iter = posInt(iterRaw);
  if (iter === undefined) return { ok: false, error: '--iter is required (whole number ≥ 1)' };
  if (iter > series.maxIter)
    return { ok: false, error: series.id === 'practice' ? `--iter ${iter} > ${MAX_ITER}: practice has at most ${MAX_ITER} iterations` : `--iter ${iter} > ${series.maxIter}: the ${series.id} series has at most ${series.maxIter} iterations` };
  let only: string[] | undefined;
  if (onlyRaw !== undefined) {
    only = onlyRaw.split(',').map((x) => x.trim()).filter(Boolean);
    if (!only.length || only.some((x) => !series.ids.test(x))) return { ok: false, error: `--only ${JSON.stringify(onlyRaw)}: expected a list of practice prompt IDs (e.g. ${series.id === 'practice' ? 'P1,P3' : series.id === 'polish' ? 'P7' : 'P5'})` };
    only = [...new Set(only)];
  }
  let reusePendev: ReuseSpec | undefined;
  if (reuseRaw !== undefined) {
    const n = posInt(reuseRaw);
    if (n !== undefined) {
      if (n >= iter) return { ok: false, error: `--reuse-pendev ${n} must be an iteration before ${iter}` };
      reusePendev = n;
    } else {
      const map: Record<string, number> = {};
      const parts = reuseRaw.split(',').map((x) => x.trim()).filter(Boolean);
      if (!parts.length) return { ok: false, error: `--reuse-pendev ${JSON.stringify(reuseRaw)}: expected a source iteration number or a map per prompt (e.g. P8=1,P9=1)` };
      for (const part of parts) {
        const m = /^([A-Za-z0-9]+)=([^=]+)$/.exec(part);
        const j = m ? posInt(m[2]) : undefined;
        if (!m || j === undefined) return { ok: false, error: `--reuse-pendev ${JSON.stringify(reuseRaw)}: expected a source iteration number or a map per prompt (e.g. P8=1,P9=1)` };
        const id = m[1]!;
        if (!series.ids.test(id)) return { ok: false, error: `--reuse-pendev: ${id} is not a prompt ID of the ${series.id} series` };
        if (id in map) return { ok: false, error: `--reuse-pendev: ${id} is listed twice` };
        if (j >= iter) return { ok: false, error: `--reuse-pendev ${id}=${j} must be an iteration before ${iter}` };
        map[id] = j;
      }
      reusePendev = map;
    }
  }
  return { ok: true, value: { series: series.id, iter, only, reusePendev, resume, dryRun } };
}

/** Prompts to run (pure): all of them, or the `--only` subset (an unknown ID → a problem). */
export function selectPrompts(all: readonly PracticePrompt[], only: readonly string[] | undefined): { prompts: PracticePrompt[]; problems: string[] } {
  if (!only) return { prompts: [...all], problems: [] };
  const unknown = only.filter((id) => !all.some((p) => p.id === id));
  return { prompts: all.filter((p) => only.includes(p.id)), problems: unknown.map((id) => `prompt ${id} is not in prompts.json`) };
}

export type PendevSource = { exists: boolean; status: string | undefined; wallMs: number | undefined; strip: boolean; reusedFrom?: number };

/**
 * Plan for reusing pen.dev (pure): every prompt needs a `success` pen.dev run with a wall time and a strip in the source
 * iteration (reuse is not chained). Any problem → Abort before anything is spawned.
 */
export function pendevReuseProblems(from: number, ids: readonly string[], read: (id: string) => PendevSource): string[] {
  const out: string[] = [];
  for (const id of ids) {
    const s = read(id);
    if (!s.exists) out.push(`${id}: there is no pen.dev run in iteration ${from}${s.reusedFrom ? ` (iteration ${from} reused iteration ${s.reusedFrom}; use --reuse-pendev ${s.reusedFrom})` : ''}`);
    else if (s.status !== 'success') out.push(`${id}: the pen.dev run of iteration ${from} has status ${s.status ?? '?'}, not success`);
    else {
      if (s.wallMs === undefined) out.push(`${id}: the pen.dev run of iteration ${from} has no wall time`);
      if (!s.strip) out.push(`${id}: there is no pen.dev strip in iteration ${from}`);
    }
  }
  return out;
}

/**
 * Estimated remaining cost of the iteration (pure): runs that are not final yet + incomplete judging. `reusePendev`: true = all
 * prompts reuse pen.dev, or the set of prompt IDs that do.
 */
export function estimateCost(i: {
  prompts: readonly string[];
  reusePendev: boolean | ReadonlySet<string>;
  doneRuns: ReadonlySet<string>;
  doneJudge: ReadonlySet<string>;
  estimate?: CostEstimate;
}): number {
  const e = i.estimate ?? COST_ESTIMATE;
  let usd = 0;
  for (const p of i.prompts) {
    const reused = typeof i.reusePendev === 'boolean' ? i.reusePendev : i.reusePendev.has(p);
    if (!reused && !i.doneRuns.has(`${p}-pendev`)) usd += e.pendev;
    if (!i.doneRuns.has(`${p}-lakar`)) usd += e.lakar;
    if (!i.doneJudge.has(p)) usd += e.judge;
  }
  return Math.round(usd * 100) / 100;
}

/**
 * Cost of earlier iterations from `bench/practice-<j>.json` (j < k). An iteration without a report (e.g. stopped before judging)
 * uses `fallback(j)` = the sum of the stored run/judge costs; with neither, the iteration is skipped.
 */
export function previousCosts(
  iter: number,
  read: (j: number) => { cost?: { iteration?: number } } | undefined,
  fallback: (j: number) => number | undefined = () => undefined,
): { byIter: Record<number, number>; total: number } {
  const byIter: Record<number, number> = {};
  for (let j = 1; j < iter; j++) {
    const c = read(j)?.cost?.iteration ?? fallback(j);
    if (typeof c === 'number') byIter[j] = c;
  }
  return { byIter, total: Object.values(byIter).reduce((s, x) => s + x, 0) };
}

/** Budget (pure): spent + estimated remainder > budget → a problem (the iteration does not start or continue). */
export function budgetProblem(spent: number, estimate: number, budget = BUDGET_USD): string | undefined {
  return spent + estimate > budget ? `budget: spent $${spent.toFixed(2)} + estimated remainder $${estimate.toFixed(2)} > $${budget}` : undefined;
}

export type PracticeEmoji = { agent: number | undefined; glyphs: number | undefined; lint: number | undefined; judge: number | undefined };

export type PracticePromptResult = {
  id: string;
  name: string;
  kind: string;
  size: PracticePrompt['size'];
  judgeTextSha256: string | undefined;
  runs: Partial<Record<Tool, RoundRun>>;
  /** Iteration the pen.dev run comes from when reused (`--reuse-pendev`). */
  pendevReusedFrom: number | undefined;
  gate: GateResult | undefined;
  sizeProblems: string[];
  pendevSizeProblems: string[];
  score: PromptScore | undefined;
  decision: DecisionResult;
  emoji: Record<Tool, PracticeEmoji>;
  pngs: Record<Tool, string | undefined>;
  cost: { lakar: number | undefined; pendev: number | undefined; pendevCounted: boolean; judge: number };
};

/** Emoji per tool (pure): (a) the agent's tool_use input, with LC-01b glyphs counted apart, (b) layout_check LC-01a+LC-01b (Lakar), (c) the judge. */
export function emojiOf(run: RoundRun | undefined, judge: Agg | undefined, tool: Tool): PracticeEmoji {
  return {
    agent: run?.agentEmoji?.emoji,
    glyphs: run?.agentEmoji?.glyphs,
    lint: tool === 'lakar' && run?.lintEmoji ? run.lintEmoji.lc01a + run.lintEmoji.lc01b : undefined,
    judge: judge?.median,
  };
}

export type PracticeOutcome = { pass: boolean; passCount: number; total: number; reasons: string[] };

/**
 * Does the iteration pass (pure, AC of story 19): all practice prompts present; Lakar Setara/Lebih baik on ≥ 3; and on every prompt Lakar
 * time ≤ 1.5 × pen.dev, Lakar emoji (a)/(b)/(c) = 0, and layout_check gate = 0.
 */
export function practiceOutcome(results: readonly Pick<PracticePromptResult, 'id' | 'decision' | 'runs' | 'emoji'>[], expectedIds: readonly string[], passMin = PASS_MIN): PracticeOutcome {
  const reasons: string[] = [];
  const missing = expectedIds.filter((id) => !results.some((r) => r.id === id));
  if (missing.length) reasons.push(`prompts missing from this iteration: ${missing.join(', ')}`);
  const passCount = results.filter((r) => PASS_DECISIONS.includes(r.decision.decision)).length;
  if (passCount < passMin) reasons.push(`Setara/Lebih baik ${passCount} of ${results.length} (< ${passMin})`);
  for (const r of results) {
    const l = r.runs.lakar?.record;
    const p = r.runs.pendev?.record;
    if (l?.wallMs === undefined || p?.wallMs === undefined) reasons.push(`${r.id}: time not measured`);
    else if (l.wallMs > TIME_GATE_FACTOR * p.wallMs) reasons.push(`${r.id}: Lakar time ${(l.wallMs / 1000).toFixed(1)} s > ${TIME_GATE_FACTOR} × pen.dev ${(p.wallMs / 1000).toFixed(1)} s`);
    const e = r.emoji.lakar;
    if (e.agent !== 0 || e.lint !== 0 || e.judge !== 0) reasons.push(`${r.id}: Lakar emoji (a) ${e.agent ?? '–'} / (b) ${e.lint ?? '–'} / (c) ${e.judge ?? '–'}`);
    const g = l?.lakar?.layout?.summary.gate;
    if (g !== 0) reasons.push(`${r.id}: layout_check gate ${g ?? '–'}`);
  }
  return { pass: reasons.length === 0, passCount, total: results.length, reasons };
}

export type PracticeFrozen = {
  head: string;
  porcelain: string;
  protocolHash: string;
  wrapperSha256: string;
  promptsSha256: string;
  model: string;
  claude: string;
  pendevDesktop: string | undefined;
  lakard: { version?: string; schemaVersion?: number; pid?: number; startedAt?: string; browser?: string; node?: string };
  skills: Record<string, string>;
  distSha: Record<string, string>;
  rubric: { version: string | undefined; lampiranBSha256: string };
  judge: { model: string; argv: string; textSha256: Record<string, string> };
  reusePendev: ReuseSpec | undefined;
};

/** Frozen fields compared on --resume (the lakard pid/startedAt may differ because of a restart). */
export function practiceDrift(first: PracticeFrozen, now: PracticeFrozen): string[] {
  const pick = (f: PracticeFrozen) => ({
    head: f.head,
    porcelain: f.porcelain,
    protocolHash: f.protocolHash,
    wrapperSha256: f.wrapperSha256,
    promptsSha256: f.promptsSha256,
    model: f.model,
    claude: f.claude,
    pendevDesktop: f.pendevDesktop ?? '',
    skills: JSON.stringify(f.skills),
    distSha: JSON.stringify(f.distSha),
    rubric: JSON.stringify(f.rubric),
    judge: JSON.stringify(f.judge.textSha256),
    reusePendev: typeof f.reusePendev === 'object' ? JSON.stringify(f.reusePendev) : String(f.reusePendev ?? ''),
  });
  const a = pick(first);
  const b = pick(now);
  return (Object.keys(a) as (keyof typeof a)[]).filter((k) => a[k] !== b[k]).map((k) => `${k}: ${a[k] || '(empty)'} → ${b[k] || '(empty)'}`);
}

/** Lakar summary of one prompt for the before/after comparison. */
export type LakarSnapshot = { decision: string; t: number | undefined; d: number | undefined; wallMs: number | undefined; ratio: number | undefined };
export type BeforeAfter = { id: string; before: LakarSnapshot | undefined; after: LakarSnapshot };

type SnapshotSource = Pick<PracticePromptResult, 'id' | 'decision' | 'score' | 'runs'>;

/** Lakar summary from a prompt result (pure). */
export function lakarSnapshot(r: Omit<SnapshotSource, 'id'>): LakarSnapshot {
  const l = r.runs.lakar?.record.wallMs;
  const p = r.runs.pendev?.record.wallMs;
  const tl = r.score?.tools.lakar;
  return { decision: r.decision.decision, t: tl?.total, d: tl ? appealAxis(tl) : undefined, wallMs: l, ratio: l !== undefined && p ? l / p : undefined };
}

/** Compare iteration 1 (before the change) with this iteration (pure). */
export function beforeAfter(first: readonly SnapshotSource[] | undefined, now: readonly SnapshotSource[]): BeforeAfter[] {
  return now.map((r) => {
    const b = first?.find((x) => x.id === r.id);
    return { id: r.id, before: b ? lakarSnapshot(b) : undefined, after: lakarSnapshot(r) };
  });
}

export type PracticeReport = {
  /** Series (left out for the default `practice` series so old reports do not change). */
  series?: SeriesId;
  iter: number;
  date: string;
  status: 'lengkap' | 'tidak lengkap' | 'dibatalkan';
  statusReasons: string[];
  frozen: PracticeFrozen;
  wrapper: string;
  argv: { lakar: string; pendev: string; judge: string };
  results: PracticePromptResult[];
  outcome: PracticeOutcome;
  cost: { pendev: number; lakar: number; judge: number; iteration: number; previous: Record<number, number>; cumulative: number; budget: number };
  penGuard: { files: number; changed: string[]; removed: string[]; added: string[] };
  lakardActiveAfter: string;
  notes: string[];
  /** Practice and effects series: result of restarting pen-desktop after the last pen.dev run; a string = why it was not done. */
  penDesktopRestart?: PenDesktopRestart | string;
  /** Effects series, iterations > 1: Lakar in iteration 1 vs this iteration. */
  comparison?: BeforeAfter[];
  /** Iterations ≥ 3 (story 24): rubric version of iteration 1 vs this one, and pen.dev wall time per prompt (old vs new). */
  comparisonMeta?: ComparisonMeta;
};

export type ComparisonMeta = { rubricFirst: string | undefined; rubricNow: string | undefined; pendevWall: Record<string, { first: number | undefined; now: number | undefined }> };

/** Comparison metadata for iterations ≥ 3 (pure): frozen rubric version + pen.dev wall time, iteration 1 vs now, per prompt. */
export function comparisonMeta(
  first: Pick<PracticeReport, 'frozen' | 'results'> | undefined,
  now: { rubricVersion: string | undefined; results: readonly Pick<PracticePromptResult, 'id' | 'runs'>[] },
): ComparisonMeta {
  const pendevWall: ComparisonMeta['pendevWall'] = {};
  for (const r of now.results) pendevWall[r.id] = { first: first?.results.find((x) => x.id === r.id)?.runs.pendev?.record.wallMs, now: r.runs.pendev?.record.wallMs };
  return { rubricFirst: first?.frozen.rubric.version, rubricNow: now.rubricVersion, pendevWall };
}

const sec = (ms: number | undefined) => (ms === undefined ? '–' : (ms / 1000).toFixed(1));
const usd = (x: number | undefined) => (x === undefined ? '–' : `$${x.toFixed(2)}`);
const num = (x: number | undefined) => (x === undefined ? '–' : Number.isInteger(x) ? String(x) : x.toFixed(1));
const ratio = (a: number | undefined, b: number | undefined) => (a === undefined || !b ? '–' : (a / b).toFixed(2));
const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\n/g, ' ');
const aggText = (a: Agg | undefined) => (a ? `${num(a.median)} (rentang ${num(a.range)})${a.flag ? ' **periksa**' : ''}` : '–');
const sizeText = (s: PracticePrompt['size']) => `${s.width}×${s.height ?? 'bebas'}`;
const boardsText = (r: RoundRun | undefined) => (r?.record.frames.length ? r.record.frames.map((f) => `${f.width}×${f.height}`).join(', ') : '–');

// Every string in here stays Indonesian: a test renders the recorded practice/effects/polish reports again and compares them byte for byte.
export function renderPracticeMarkdown(r: PracticeReport): string {
  const series = SERIES[r.series ?? 'practice'];
  const L: string[] = [];
  L.push(`# ${series.title}, iterasi ${r.iter}: Lakar vs pen.dev`, '');
  L.push(`Status: **${r.status}**${r.statusReasons.length ? ` (${r.statusReasons.join('; ')})` : ''}. Tanggal: ${r.date}.`, '');
  L.push('Latihan bukan gerbang G0. Prompt latihan beku (bukan A–E), runner, pembungkus, dan juri rubrik yang sama dengan putaran; keputusan memakai aturan v2 dengan baseline waktu = wall pen.dev prompt yang sama.', '');
  L.push(`## Hasil iterasi: **${r.outcome.pass ? 'lulus' : 'belum lulus'}**`, '');
  const expected = series.id === 'practice' ? 4 : series.id === 'polish' ? 3 : 2; // number of frozen prompts in the series (P1–P4 / P5–P6 / P7–P9), not the number that ran (--only)
  const rule = series.passRule === 'all' ? `semua ${expected} prompt` : `≥ ${series.passRule.min} dari ${expected}`;
  L.push(`- Lakar Setara/Lebih baik: ${r.outcome.passCount} dari ${r.outcome.total} (syarat ${rule}; di setiap prompt waktu ≤ ${TIME_GATE_FACTOR} × pen.dev, emoji Lakar 0, layout_check gate 0).`);
  for (const x of r.outcome.reasons) L.push(`- Belum terpenuhi: ${x}`);
  L.push('');
  L.push('## Ringkasan', '');
  L.push('| Prompt | Jenis (ukuran) | Waktu Lakar (dtk) | Waktu pen.dev (dtk) | Rasio | Biaya Lakar | Biaya pen.dev | Gerbang Lakar | T Lakar | T pen.dev | D Lakar | D pen.dev | Emoji Lakar (a/b/c) | Keputusan |');
  L.push('|---|---|---|---|---|---|---|---|---|---|---|---|---|---|');
  for (const p of r.results) {
    const l = p.runs.lakar?.record;
    const d = p.runs.pendev?.record;
    const tl = p.score?.tools.lakar;
    const tp = p.score?.tools.pendev;
    const e = p.emoji.lakar;
    L.push(
      `| ${p.id} ${p.name} | ${p.kind} (${sizeText(p.size)}) | ${sec(l?.wallMs)} | ${sec(d?.wallMs)}${p.pendevReusedFrom ? ` (iter ${p.pendevReusedFrom})` : ''} | ${ratio(l?.wallMs, d?.wallMs)} | ${usd(l?.costUsd)} | ${usd(d?.costUsd)} | ${p.gate ? (p.gate.ok ? 'lolos' : 'gagal') : '–'} | ${num(tl?.total)} | ${num(tp?.total)} | ${num(tl && appealAxis(tl))} | ${num(tp && appealAxis(tp))} | ${num(e.agent)}/${num(e.lint)}/${num(e.judge)} | **${p.decision.decision}** |`,
    );
  }
  L.push('');
  L.push('## Biaya', '');
  L.push(`- Iterasi ini: pen.dev ${usd(r.cost.pendev)} (run dipakai ulang tidak dihitung lagi), Lakar ${usd(r.cost.lakar)}, juri ${usd(r.cost.judge)}; total **${usd(r.cost.iteration)}**.`);
  L.push(`- Iterasi sebelumnya: ${Object.entries(r.cost.previous).map(([j, c]) => `iter ${j} ${usd(c)}`).join(', ') || '–'}; kumulatif **${usd(r.cost.cumulative)}** dari anggaran $${r.cost.budget}.`, '');
  if (r.penDesktopRestart !== undefined) {
    const x = r.penDesktopRestart;
    L.push('## Restart pen-desktop', '');
    L.push(typeof x === 'string' ? `- Tidak dijalankan: ${x}.` : `- Restart pen-desktop sesudah run pen.dev terakhir: **${x.ok ? 'berhasil' : 'GAGAL'}**, durasi ${sec(x.ms)} dtk (${cell(x.detail)}).`, '');
  }
  if (r.comparison && r.comparisonMeta) {
    const m = r.comparisonMeta;
    L.push('## Sebelum (iterasi 1) vs sesudah (Lakar)', '');
    L.push(`Rubrik juri iterasi 1: versi ${m.rubricFirst ?? '?'}; iterasi ini: versi ${m.rubricNow ?? '?'}${m.rubricFirst !== m.rubricNow ? ' (aturan ukuran mengikat bisa berbeda; lihat Versi beku)' : ''}.`, '');
    L.push('| Prompt | Keputusan iter 1 | Keputusan sekarang | T iter 1 → sekarang | D iter 1 → sekarang | Rasio waktu iter 1 → sekarang | Rubrik iter 1 → sekarang | Wall pen.dev iter 1 → sekarang (dtk) |');
    L.push('|---|---|---|---|---|---|---|---|');
    const rt = (x: number | undefined) => (x === undefined ? '–' : x.toFixed(2));
    for (const c of r.comparison) {
      const w = m.pendevWall[c.id];
      L.push(
        `| ${c.id} | ${c.before?.decision ?? '–'} | ${c.after.decision} | ${num(c.before?.t)} → ${num(c.after.t)} | ${num(c.before?.d)} → ${num(c.after.d)} | ${rt(c.before?.ratio)} → ${rt(c.after.ratio)} | ${m.rubricFirst ?? '?'} → ${m.rubricNow ?? '?'} | ${sec(w?.first)} → ${sec(w?.now)} |`,
      );
    }
    L.push('');
  } else if (r.comparison) {
    L.push('## Sebelum (iterasi 1) vs sesudah (Lakar)', '');
    L.push('| Prompt | Keputusan iter 1 | Keputusan sekarang | T iter 1 → sekarang | D iter 1 → sekarang | Rasio waktu iter 1 → sekarang |');
    L.push('|---|---|---|---|---|---|');
    const rt = (x: number | undefined) => (x === undefined ? '–' : x.toFixed(2));
    for (const c of r.comparison)
      L.push(`| ${c.id} | ${c.before?.decision ?? '–'} | ${c.after.decision} | ${num(c.before?.t)} → ${num(c.after.t)} | ${num(c.before?.d)} → ${num(c.after.d)} | ${rt(c.before?.ratio)} → ${rt(c.after.ratio)} |`);
    L.push('');
  }
  for (const p of r.results) {
    L.push(`## ${p.id}: ${p.name} (${p.kind}, ${sizeText(p.size)})`, '');
    L.push('| Alat | Status | Wall (dtk) | Biaya | Turns | Tool call | Board/frame | Run | PNG |');
    L.push('|---|---|---|---|---|---|---|---|---|');
    for (const t of TOOLS) {
      const run = p.runs[t];
      const rec = run?.record;
      L.push(
        `| ${TOOL_LABEL[t]} | ${rec ? `${rec.status}${rec.reason ? ` (${cell(rec.reason)})` : ''}` : 'tidak dijalankan'} | ${sec(rec?.wallMs)} | ${usd(rec?.costUsd)}${t === 'pendev' && p.pendevReusedFrom ? ` (iter ${p.pendevReusedFrom}, dipakai ulang)` : ''} | ${rec?.numTurns ?? '–'} | ${rec?.toolCalls ?? '–'} | ${boardsText(run)} | ${run ? `\`${run.dir}\`` : '–'} | ${p.pngs[t] ? `\`${p.pngs[t]}\`` : '–'} |`,
      );
    }
    L.push('');
    const g = p.gate;
    L.push(`- Gerbang Lakar: ${g ? (g.ok ? 'lolos' : `gagal (${g.reasons.join('; ')})`) : '–'}; rasio waktu Lakar/pen.dev ${num(g?.timeRatio)}; layout_check gate ${p.runs.lakar?.record.lakar?.layout?.summary.gate ?? '–'} (error ${p.runs.lakar?.record.lakar?.layout?.summary.error ?? '–'}, warning ${p.runs.lakar?.record.lakar?.layout?.summary.warning ?? '–'})`);
    L.push(`- Ukuran: Lakar ${p.sizeProblems.length ? p.sizeProblems.join('; ') : 'sesuai'}; pen.dev ${p.pendevSizeProblems.length ? p.pendevSizeProblems.join('; ') : 'sesuai'}`);
    L.push(`- Emoji: ${TOOLS.map((t) => `${TOOL_LABEL[t]} (a) ${num(p.emoji[t].agent)}, glyph ${num(p.emoji[t].glyphs)}, (b) ${t === 'lakar' ? num(p.emoji[t].lint) : 'tidak dilint (EULA)'}, (c) ${num(p.emoji[t].judge)}`).join('; ')}`);
    L.push(`- Teks juri sha256: \`${p.judgeTextSha256 ?? '–'}\`; biaya juri ${usd(p.cost.judge)}`);
    L.push(`- Keputusan: **${p.decision.decision}**. Alasan: ${p.decision.why}.`, '');
    const s = p.score;
    if (s) {
      L.push(`Skor juri (median ${s.validReps} ulangan valid dari ${s.reps.length}):`, '');
      L.push('| Kriteria | Lakar | pen.dev |');
      L.push('|---|---|---|');
      for (const c of JUDGE_CRITERIA) L.push(`| ${c} | ${aggText(s.tools.lakar.criteria[c])} | ${aggText(s.tools.pendev.criteria[c])} |`);
      L.push(`| **T** | **${num(s.tools.lakar.total)}** | **${num(s.tools.pendev.total)}** |`);
      L.push(`| **D = R9 + R10** | **${num(appealAxis(s.tools.lakar))}** | **${num(appealAxis(s.tools.pendev))}** |`);
      L.push(`| Slop | ${aggText(s.tools.lakar.slop)} | ${aggText(s.tools.pendev.slop)} |`, '');
      L.push('Bukti R9/R10 per ulangan:', '');
      for (const t of TOOLS)
        for (const c of ['R9', 'R10'] as const)
          for (const e of s.tools[t].criteria[c].evidence) L.push(`- ${TOOL_LABEL[t]} ${c} ulangan ${e.rep} (${e.skor}): ${cell(e.bukti)}`);
      L.push('');
    }
  }
  L.push('## Versi beku', '');
  const f = r.frozen;
  L.push(`- git HEAD \`${f.head}\`; porcelain packages/tools/bench/src: ${f.porcelain ? `\n\n\`\`\`\n${f.porcelain}\n\`\`\`\n` : 'kosong'}`);
  L.push(`- prompts.json sha256 \`${f.promptsSha256}\` (beku \`${series.sha}\`, ${f.promptsSha256 === series.sha ? 'sama' : '**berbeda**'})`);
  L.push(`- protocolHash \`${f.protocolHash}\`; pembungkus sha256 \`${f.wrapperSha256}\``);
  L.push(`- Model agen dan juri \`${f.model}\`; Claude Code ${f.claude}; pen.dev desktop ${f.pendevDesktop ?? '?'}`);
  L.push(`- lakard ${f.lakard.version ?? '?'} (schema ${f.lakard.schemaVersion ?? '?'}), pid ${f.lakard.pid ?? '?'}, startedAt ${f.lakard.startedAt ?? '?'}, Chromium ${f.lakard.browser ?? '?'}`);
  for (const [k, v] of Object.entries(f.skills)) L.push(`- skill \`${k}\` sha256 \`${v}\``);
  for (const [k, v] of Object.entries(f.distSha)) L.push(`- sha256 \`packages/${k}/dist\`: \`${v}\``);
  L.push(`- Rubrik juri: versi ${f.rubric.version ?? '?'}; sha256 Lampiran B \`${f.rubric.lampiranBSha256}\``);
  L.push(`- Pakai ulang pen.dev: ${reuseText(f.reusePendev)}`);
  L.push(`- Argv Lakar: \`${r.argv.lakar}\``);
  L.push(`- Argv pen.dev: \`${r.argv.pendev}\``);
  L.push(`- Argv juri: \`${r.argv.judge}\``, '');
  L.push('### Pembungkus (bench/protocol/wrapper.txt)', '', '```', r.wrapper.trimEnd(), '```', '');
  L.push('## Penjaga .pen lama', '');
  L.push(`- ${r.penGuard.files} file \`.pen\` di-md5 sebelum iterasi. Berubah: ${r.penGuard.changed.join(', ') || 'tidak ada'}; hilang: ${r.penGuard.removed.join(', ') || 'tidak ada'}; baru: ${r.penGuard.added.length}.`);
  L.push(`- \`systemctl --user is-active lakard\` sesudah iterasi: ${r.lakardActiveAfter}`, '');
  if (r.notes.length) {
    L.push('## Catatan', '');
    for (const n of r.notes) L.push(`- ${n}`);
    L.push('');
  }
  return `${L.join('\n').trimEnd()}\n`;
}

export function renderPracticeJson(r: PracticeReport): string {
  return `${JSON.stringify(r, null, 1)}\n`;
}

/** The rendered prompt text (frozen wrapper + practice prompt). */
export const renderPractice = (protocol: Protocol, p: PracticePrompt): string => renderWith(protocol.wrapper, p.text);

/** C7 for a rendered practice prompt (pure): phrases from the Criteria/Procedure/Risks of golden A–E and forbidden tokens. */
export function practicePromptC7Problems(rendered: string, goldenMd: string): string[] {
  const phrases = forbiddenPhrases(forbiddenSources(goldenMd, ['A', 'B', 'C', 'D', 'E']));
  if (!phrases.size) return ['forbidden sources not found in the golden set'];
  const joined = ` ${words(rendered).join(' ')} `;
  const out = [...phrases].filter((p) => joined.includes(` ${p} `)).map((p) => `forbidden phrase "${p}"`);
  for (const re of FORBIDDEN_TOKENS) {
    const m = rendered.match(re);
    if (m) out.push(`forbidden token "${m[0]}"`);
  }
  return out;
}

/**
 * Rubric guard (pure): the current version is accepted when the Lampiran B version = rubric.json (≥ 2.1, decision rules v2) and
 * the Lampiran B sha = the snapshot. The version is recorded in `frozen.json` and sets the size rule (`sizeRuleFor`).
 */
export function practiceRubricProblems(designMd: string, rubric: RubricJson | undefined): string[] {
  const out: string[] = [];
  const v = rubricVersionOf(designMd)?.version;
  if (!rubric) return ['bench/rubric/rubric.json does not exist'];
  if (!versionAtLeast(rubric.version, PRACTICE_RUBRIC_MIN)) out.push(`rubric.json version ${rubric.version} < ${PRACTICE_RUBRIC_MIN}`);
  if (v !== rubric.version) out.push(`Lampiran B version ${v ?? '(no version line)'} ≠ rubric.json ${rubric.version}`);
  const s = sha256(lampiranB(designMd));
  if (s !== rubric.sourceSha256['lampiran-b.md']) out.push(`sha256 Lampiran B ${s} ≠ rubric.json ${rubric.sourceSha256['lampiran-b.md'] ?? '(none)'}`);
  return out;
}

export type PracticeJudgeTexts = Record<string, { text: string; secret: string; sha256: string; rubricVersion: string | undefined }>;

/** Judge text per practice prompt (without golden criteria) + the leak and C7 guards. Failure → Abort. */
export function preparePracticeJudgeTexts(protocol: Protocol, prompts: readonly PracticePrompt[], designMd: string): PracticeJudgeTexts {
  const targets = [...c7Targets(protocol), ...prompts.map((p) => ({ name: `practice prompt ${p.id} (rendered)`, text: renderPractice(protocol, p) }))];
  const out: PracticeJudgeTexts = {};
  for (const p of prompts) {
    const t = buildJudgeTextWith(designMd, undefined, p.text);
    const leaks = judgeLeaks(t.text);
    if (leaks.length) throw new Abort(`judge text ${p.id} leaks: ${leaks.join('; ')}`);
    const c7 = judgeC7Problems(t.secret, targets);
    if (c7.length) throw new Abort(`judge C7 ${p.id} failed:\n  ${c7.join('\n  ')}`);
    out[p.id] = { ...t, sha256: sha256(t.text) };
  }
  return out;
}

/** Sum of the run costs (`<P>-<tool>/run.json`) + judge costs (`judge/<P>/rep-k/rep.json`) stored in one iteration; nothing stored → undefined. */
function storedIterationCost(dir: string): number | undefined {
  if (!existsSync(dir)) return undefined;
  let usd = 0;
  let found = false;
  for (const d of readdirSync(dir)) {
    const rec = readJson<StoredRun>(runRecordPath(join(dir, d)));
    if (typeof rec?.costUsd === 'number') ((usd += rec.costUsd), (found = true));
  }
  const judgeDir = join(dir, 'judge');
  if (existsSync(judgeDir))
    for (const p of readdirSync(judgeDir))
      for (const k of [1, 2, 3]) {
        const rep = readJson<JudgeRepRecord>(join(judgeDir, p, `rep-${k}`, 'rep.json'));
        if (typeof rep?.costUsd === 'number') ((usd += rep.costUsd), (found = true));
      }
  return found ? Math.round(usd * 100) / 100 : undefined;
}

function readJson<T>(f: string): T | undefined {
  return existsSync(f) ? (JSON.parse(readFileSync(f, 'utf8')) as T) : undefined;
}

export async function practiceMain(argv: string[]): Promise<number> {
  const parsed = parsePracticeArgs(argv);
  if (!parsed.ok) {
    console.error(`practice: ${parsed.error}\n${PRACTICE_USAGE}`);
    return 64;
  }
  const { iter, only, reusePendev, resume, dryRun } = parsed.value;
  const series = SERIES[parsed.value.series];
  const mdPath = join(BENCH_ROOT, `${series.reportPrefix}-${iter}.md`);
  const iterDir = join(series.runsRoot, String(iter));
  if ((existsSync(mdPath) || existsSync(join(iterDir, 'frozen.json'))) && !resume && !dryRun) {
    console.error(`practice: ${relative(REPO_ROOT, mdPath)} or ${relative(REPO_ROOT, iterDir)} already exists; use --resume (only aborted/invalid runs are repeated)`);
    return 64;
  }

  // ---------- preflight ----------
  let all: PracticePrompt[];
  let promptsSha: string;
  try {
    ({ prompts: all, sha256: promptsSha } = loadPracticePrompts(series.promptsPath, series.sha));
  } catch (e) {
    throw new Abort(errorMessage(e));
  }
  const sel = selectPrompts(all, only);
  if (sel.problems.length) throw new Abort(sel.problems.join('; '));
  const prompts = sel.prompts;
  log(`practice prompts frozen: sha256 ${promptsSha.slice(0, 12)}… = constant; ${prompts.map((p) => p.id).join(', ')}`);
  // Reuse pen.dev per prompt (`--reuse-pendev j` = all; `P8=1,P9=1` = a map). Prompts without a source run pen.dev
  // again: only then must pen-desktop be running (the .pen md5 guard always runs).
  const reuseIter = (id: string) => reuseFor(reusePendev, id);
  const reuseDirFor = (id: string) => {
    const j = reuseIter(id);
    return j ? join(series.runsRoot, String(j)) : undefined;
  };
  const freshPendev = prompts.filter((p) => !reuseIter(p.id)).map((p) => p.id);
  if (reusePendev !== undefined && typeof reusePendev === 'object') {
    const stray = Object.keys(reusePendev).filter((id) => !prompts.some((p) => p.id === id));
    if (stray.length) throw new Abort(`--reuse-pendev: ${stray.join(', ')} not among the prompts being run`);
  }
  const pre = preflight({ requirePenDesktop: freshPendev.length > 0 });
  const { protocol } = pre;
  const cfg = protocol.config;
  if (!existsSync(DESIGN_MD_PATH)) throw new Abort(`DESIGN.md does not exist (${DESIGN_MD_PATH})`);
  if (!existsSync(GOLDEN_SET_PATH)) throw new Abort(`golden-set.md does not exist (${GOLDEN_SET_PATH})`);
  const designMd = readFileSync(DESIGN_MD_PATH, 'utf8');
  const goldenMd = readFileSync(GOLDEN_SET_PATH, 'utf8');
  const rubric = readRubricJson();
  const rp = practiceRubricProblems(designMd, rubric);
  if (rp.length) throw new Abort(`the judge rubric has drifted: ${rp.join('; ')}`);
  log(`judge rubric ${rubric!.version}; Lampiran B = snapshot`);
  for (const p of prompts) {
    const c7 = practicePromptC7Problems(renderPractice(protocol, p), goldenMd);
    if (c7.length) throw new Abort(`C7 practice prompt ${p.id}: ${c7.join('; ')}`);
  }
  const judgeTexts = preparePracticeJudgeTexts(protocol, prompts, designMd);
  log('practice judge texts: no tool names or paths; judge C7 passes (protocol, skills, MCP server, A/B and practice prompts)');
  const client = new LakardClient();
  let status: LakardStatus;
  try {
    status = await client.status();
  } catch (e) {
    throw new Abort(`lakard: ${errorMessage(e)}`);
  }
  const lp = lakarPreflightProblems(status, mcpServerNames());
  if (lp.length) throw new Abort(`Lakar preflight: ${lp.join('; ')}`);

  // Reusing pen.dev: every source iteration is complete for its prompts, or Abort before spawning.
  const reuseGroups = new Map<number, string[]>();
  for (const p of prompts) {
    const j = reuseIter(p.id);
    if (j) reuseGroups.set(j, [...(reuseGroups.get(j) ?? []), p.id]);
  }
  const reuseProblems: string[] = [];
  for (const [j, ids] of reuseGroups) {
    const dir = join(series.runsRoot, String(j));
    const srcFrozen = readJson<{ frozen: PracticeFrozen }>(join(dir, 'frozen.json'));
    reuseProblems.push(
      ...pendevReuseProblems(j, ids, (id) => {
        const rec = readJson<StoredRun>(join(dir, `${id}-pendev`, 'run.json'));
        const chained = reuseFor(srcFrozen?.frozen.reusePendev, id);
        return { exists: Boolean(rec), status: rec?.status, wallMs: rec?.wallMs, strip: existsSync(join(dir, `${id}-pendev.png`)), ...(chained ? { reusedFrom: chained } : {}) };
      }),
    );
  }
  if (reuseProblems.length) throw new Abort(`the pen.dev source iteration is incomplete:\n  ${reuseProblems.join('\n  ')}`);

  // Cost: earlier iterations + already spent in this one (resume) + estimated remainder ≤ budget.
  const prev = previousCosts(iter, (j) => readJson(join(BENCH_ROOT, `${series.reportPrefix}-${j}.json`)), (j) => storedIterationCost(join(series.runsRoot, String(j))));
  const doneRuns = new Set<string>();
  let spentHere = 0;
  for (const p of prompts)
    for (const t of TOOLS) {
      if (t === 'pendev' && reuseDirFor(p.id)) continue;
      const rec = readJson<StoredRun>(runRecordPath(join(iterDir, `${p.id}-${t}`)));
      if (rec && isFinalRun(rec)) {
        doneRuns.add(`${p.id}-${t}`);
        spentHere += rec.costUsd ?? 0;
      }
    }
  const doneJudge = new Set<string>();
  for (const p of prompts) {
    const reps = [1, 2, 3].map((k) => readJson<JudgeRepRecord>(join(iterDir, 'judge', p.id, `rep-${k}`, 'rep.json')));
    spentHere += reps.reduce((s, x) => s + (x?.costUsd ?? 0), 0);
    if (reps.every((x) => x && x.status !== 'invalid')) doneJudge.add(p.id);
  }
  const costEst = series.costEstimate ?? COST_ESTIMATE;
  const estimate = estimateCost({ prompts: prompts.map((p) => p.id), reusePendev: new Set(prompts.filter((p) => reuseIter(p.id)).map((p) => p.id)), doneRuns, doneJudge, estimate: costEst });
  const budget = budgetProblem(prev.total + spentHere, estimate, series.budgetUsd);

  const head = git(REPO_ROOT, ['rev-parse', 'HEAD']);
  const porcelain = gitPorcelain(REPO_ROOT, ['packages', 'tools', 'bench/src', 'bench/protocol', '.mcp.json']);
  const emptyMcpPath = join(iterDir, 'judge', 'mcp-empty.json');
  const argvFor = (mcp: string, allowed: string, prompt = '<rendered prompt>') => shellQuote(['claude', ...buildArgs({ prompt, config: cfg, mcpConfig: mcp, allowedTools: allowed })]);
  const judgeArgv = shellQuote(['claude', ...buildJudgeArgs(cfg.model, relative(REPO_ROOT, emptyMcpPath))]);
  const archiveDir = join(RUNS_ROOT, 'lakar-archive', `${series.reportPrefix}-${iter}-${stamp()}`);
  const archiveSources = benchLakarSources([ROUNDS_RUNS, PRACTICE_RUNS, EFFECTS_RUNS, POLISH_RUNS], { root: series.runsRoot, id: String(iter) });
  const archivePlan = planLakarArchive(status.dataDir, [...new Set(archiveSources.map((x) => x.slug))], archiveDir);

  console.log(`${series.id === 'practice' ? 'practice' : `practice series ${series.id}`} iteration ${iter}${reusePendev !== undefined ? ` (pen.dev reused: ${reuseText(reusePendev)})` : ''}`);
  console.log(`prompts.json sha256 ${promptsSha} (frozen: same); protocolHash ${protocol.hash}; rubric ${rubric!.version} (Lampiran B = snapshot)`);
  console.log(`C7 practice prompts: pass; judge C7: pass\ngit HEAD ${head}; porcelain packages/tools/bench: ${porcelain ? `NOT EMPTY\n${porcelain}` : 'empty'}`);
  for (const p of prompts) {
    const rendered = renderPractice(protocol, p);
    console.log(`\n=== ${p.id} ${p.name} (${p.kind}, ${sizeText(p.size)}) ===`);
    console.log(`judge text sha256 ${judgeTexts[p.id]!.sha256}`);
    console.log(`Lakar argv:\n${argvFor(LAKAR_MCP_CONFIG, LAKAR_ALLOWED_TOOLS, rendered)}`);
    const rd = reuseDirFor(p.id);
    console.log(rd ? `pen.dev: reused from ${relative(REPO_ROOT, join(rd, `${p.id}-pendev`))}` : `new pen.dev run; pen.dev argv:\n${argvFor(PENDEV_MCP_CONFIG, PENDEV_ALLOWED_TOOLS, rendered)}`);
  }
  console.log(`\n=== judge argv (stdin: one stream-json message with text + images) ===\n${judgeArgv}`);
  console.log(
    `\ncost: earlier iterations ${Object.entries(prev.byIter).map(([j, c]) => `${j}: $${c.toFixed(2)}`).join(', ') || '–'}; spent in this iteration $${spentHere.toFixed(2)}; estimated remainder $${estimate.toFixed(2)} (per prompt: pen.dev $${costEst.pendev}, Lakar $${costEst.lakar}, judge $${costEst.judge}); budget $${series.budgetUsd}: ${budget ?? 'enough'}`,
  );
  if (series.restartPenDesktop)
    console.log(
      !freshPendev.length
        ? '\npen-desktop restart: no (pen.dev reused)'
        : `\nnew pen.dev runs: ${freshPendev.join(', ')} (pen-desktop preflight required; the .pen md5 guard runs)\npen-desktop restart: once after the last pen.dev run of this iteration, before judging; wait for active + the pencil MCP to answer (max ${PEN_RESTART_LIMIT_S} s); the result goes in the report${dryRun ? ' (dry-run: not done)' : ''}`,
    );
  console.log(`\narchive of old bench Lakar documents (then restart lakard, required): ${describeLakarArchive(status.dataDir, archivePlan, archiveSources)}`);
  if (dryRun) return 0;
  if (budget) throw new Abort(budget);

  // ---------- archive + restart lakard (required) ----------
  if (archivePlan.length) {
    applyLakarArchive(archivePlan);
    log(`archive: ${archivePlan.length} old bench document entries moved to ${relative(REPO_ROOT, archiveDir)}`);
  }
  const oldPid = status.pid;
  log('restarting lakard');
  restartUserUnit(LAKARD_UNIT);
  status = await waitLakard(client, oldPid);
  const lp2 = lakarPreflightProblems(status, mcpServerNames());
  if (lp2.length) throw new Abort(`Lakar preflight after the restart: ${lp2.join('; ')}`);
  const distMs = newestDistMtime();
  if (distMs === undefined || !(Date.parse(status.startedAt) > distMs))
    throw new Abort(`lakard is stale: startedAt ${status.startedAt} is not newer than the newest dist file ${distMs === undefined ? '(no dist)' : new Date(distMs).toISOString()}`);
  log(`lakard restarted (pid ${oldPid} → ${status.pid}), startedAt ${status.startedAt} > newest dist`);
  const notes: string[] = [
    archivePlan.length
      ? `Before the runs: other bench Lakar documents were moved to \`${relative(REPO_ROOT, archiveDir)}\` (${[...new Set(archivePlan.map((x) => x.slug))].join(', ')}), then lakard was restarted (pid ${oldPid} → ${status.pid}).`
      : `Before the runs: lakard was restarted (pid ${oldPid} → ${status.pid}); there was nothing to archive.`,
  ];

  // ---------- frozen ----------
  mkdirSync(join(iterDir, 'judge'), { recursive: true });
  if (!existsSync(emptyMcpPath)) writeFileSync(emptyMcpPath, EMPTY_MCP);
  const frozenNow: PracticeFrozen = {
    head,
    porcelain,
    protocolHash: protocol.hash,
    wrapperSha256: sha256(protocol.wrapper),
    promptsSha256: promptsSha,
    model: cfg.model,
    claude: pre.claudeVersion,
    pendevDesktop: penDesktopVersion(),
    lakard: { version: status.version, schemaVersion: status.schemaVersion, pid: status.pid, startedAt: status.startedAt, browser: status.pool?.browserVersion, node: status.node },
    skills: Object.fromEntries(readdirSync(SKILLS_DIR).filter((f) => f.endsWith('.md')).sort().map((f) => [f, sha256(readFileSync(join(SKILLS_DIR, f)))])),
    distSha: Object.fromEntries(distDirs().map(([n, d]) => [n, sha256Dir(d)])),
    rubric: { version: rubric!.version, lampiranBSha256: sha256(lampiranB(designMd)) },
    judge: { model: cfg.model, argv: judgeArgv, textSha256: Object.fromEntries(Object.entries(judgeTexts).map(([id, t]) => [id, t.sha256])) },
    reusePendev,
  };
  const frozenFile = join(iterDir, 'frozen.json');
  let frozenFirst: { date: string; frozen: PracticeFrozen };
  const startedIso = new Date().toISOString();
  if (existsSync(frozenFile)) {
    frozenFirst = JSON.parse(readFileSync(frozenFile, 'utf8'));
    const drift = practiceDrift(frozenFirst.frozen, frozenNow);
    notes.push(`Report generated again ${startedIso} (--resume); frozen versions are from the start of the iteration ${frozenFirst.date}.${drift.length ? ` Different on --resume: ${drift.join('; ')}.` : ' No version differences.'}`);
  } else {
    frozenFirst = { date: startedIso, frozen: frozenNow };
    writeFileSync(frozenFile, `${JSON.stringify(frozenFirst, null, 1)}\n`, { flag: 'wx' });
  }
  if (frozenFirst.frozen.promptsSha256 !== series.sha) throw new Abort(`frozen.json: prompts sha ${frozenFirst.frozen.promptsSha256} ≠ frozen`);

  const penBefore = md5PenFiles();
  writeFileSync(join(iterDir, `pen-before-${stamp()}.json`), `${JSON.stringify(penBefore, null, 1)}\n`);
  log(`md5 ${Object.keys(penBefore).length} existing .pen files recorded`);

  // ---------- runs: per prompt, pen.dev first, then Lakar ----------
  const prevUris: string[] = [];
  const runs = new Map<string, RoundRun>();
  const mcpVersion: { v?: string } = {};
  let fatal: string | undefined;
  let pendevRan = 0;
  outer: for (const p of prompts) {
    for (const tool of ['pendev', 'lakar'] as const) {
      const key = `${p.id}-${tool}`;
      const reuseDir = tool === 'pendev' ? reuseDirFor(p.id) : undefined;
      if (reuseDir) {
        const rec = readJson<StoredRun>(runRecordPath(join(reuseDir, key)))!;
        if (rec.uri) prevUris.push(rec.uri);
        runs.set(key, roundRunFrom(reuseDir, key, p.id, tool, rec, []));
        continue;
      }
      const dir = join(iterDir, key);
      const previous = readdirSync(iterDir).filter((x) => x.startsWith(`${key}.prev-`)).sort().map((d) => relative(REPO_ROOT, join(iterDir, d)));
      const stored = readJson<StoredRun>(runRecordPath(dir));
      if (stored && isFinalRun(stored)) {
        log(`${key}: reused (${stored.status})`);
        if (stored.uri) prevUris.push(stored.uri);
        runs.set(key, roundRunFrom(iterDir, key, p.id, tool, stored, previous));
        if (stored.status === 'invalid') {
          fatal = `${key} invalid: ${stored.reason}`;
          break outer;
        }
        continue;
      }
      if (existsSync(dir)) {
        const moved = `${dir}.prev-${stamp()}`;
        renameSync(dir, moved);
        previous.push(relative(REPO_ROOT, moved));
        log(`${key}: previous attempt moved to ${relative(REPO_ROOT, moved)}`);
      }
      const runId = `${series.reportPrefix}-${iter}-${key}`;
      const rendered = renderPractice(protocol, p);
      let rec: StoredRun;
      log(`${key}: start`);
      if (tool === 'pendev') {
        pendevRan++;
        const before = systemdShow('pen-desktop', false);
        try {
          rec = await runOne({ pre, runId, prompt: rendered, promptId: p.id, attempt: 1, outDir: dir, prevUris }, mcpVersion);
        } catch (e) {
          mkdirSync(dir, { recursive: true });
          rec = { ...emptyRecord({ runId, promptId: p.id, attempt: 1 }), status: harnessErrorStatus(existsSync(join(dir, 'stream.jsonl'))), reason: `harness: ${errorMessage(e)}` };
        }
        rec.pendevSystemd = { before, after: systemdShow('pen-desktop', false) };
      } else {
        try {
          rec = await runLakar({ runId, prompt: rendered, promptId: p.id, outDir: dir, config: cfg, client });
        } catch (e) {
          mkdirSync(dir, { recursive: true });
          rec = { ...emptyRecord({ runId, promptId: p.id, attempt: 1 }), status: harnessErrorStatus(existsSync(join(dir, 'stream.jsonl'))), reason: `harness: ${errorMessage(e)}` };
        }
      }
      writeFileSync(runRecordPath(dir), `${JSON.stringify(rec, null, 1)}\n`);
      runs.set(key, roundRunFrom(iterDir, key, p.id, tool, rec, previous));
      if (rec.status === 'aborted' || rec.status === 'invalid') {
        fatal = `${key} ${rec.status}: ${rec.reason}`;
        log(`iteration stopped: ${fatal}`);
        break outer;
      }
    }
  }

  // ---------- restart pen-desktop (practice and effects series): after the last pen.dev run, before judging ----------
  let penDesktopRestart: PenDesktopRestart | string | undefined;
  if (series.restartPenDesktop) {
    const step = await penDesktopRestartStep({
      pendevRan,
      reusedFrom: !freshPendev.length && reusePendev !== undefined ? reuseText(reusePendev) : undefined,
      file: join(iterDir, 'pen-desktop-restart.json'),
      restart: () => {
        log('restarting pen-desktop (after the last pen.dev run)');
        return restartPenDesktopAfterSeries(
          penDesktopRestartDeps(async () => {
            const c = await PencilClient.connect(pre.server);
            try {
              await c.appState();
            } finally {
              await c.close().catch(() => undefined);
            }
          }),
        );
      },
    });
    penDesktopRestart = step.result;
    if (step.ran && typeof penDesktopRestart !== 'string') {
      log(`pen-desktop restart: ${penDesktopRestart.ok ? 'succeeded' : 'FAILED'} (${(penDesktopRestart.ms / 1000).toFixed(1)} s; ${penDesktopRestart.detail})`);
      if (!penDesktopRestart.ok) notes.push(`pen-desktop restart FAILED: ${penDesktopRestart.detail}. Judging still ran.`);
    }
  }

  // ---------- strips + judging + decisions ----------
  const results: PracticePromptResult[] = [];
  let judgeCost = 0;
  // Binding size rule from the rubric version frozen for this iteration (the same for Lakar and pen.dev).
  const sizeRule = sizeRuleFor(frozenFirst.frozen.rubric.version);
  for (const p of prompts) {
    const reuseDir = reuseDirFor(p.id);
    const r: Partial<Record<Tool, RoundRun>> = { lakar: runs.get(`${p.id}-lakar`), pendev: runs.get(`${p.id}-pendev`) };
    const images: Partial<Record<Tool, DesignImages>> = {};
    const pngs: Record<Tool, string | undefined> = { lakar: undefined, pendev: undefined };
    for (const t of TOOLS) {
      const run = r[t];
      if (!run) continue;
      try {
        if (t === 'pendev' && reuseDir) {
          const path = join(reuseDir, `${run.key}.png`);
          images.pendev = judgeImagesFromStripPng(readFileSync(path));
          const sz = readPngSizeFile(path);
          run.strip = { path: relative(REPO_ROOT, path), width: sz.width, height: sz.height, boards: run.record.frames.length };
        } else {
          const im = writeStrip(iterDir, run);
          if (im) images[t] = im;
        }
      } catch (e) {
        notes.push(`strip ${run.key} failed: ${errorMessage(e)}`);
      }
      if (t === 'pendev') pngs.pendev = run.strip?.path;
      if (t === 'lakar' && run.strip) {
        const dest = join(series.pngDir, String(iter), `${p.id}-lakar.png`);
        try {
          log(`PNG ${relative(REPO_ROOT, dest)}: ${copyPngExclusive(join(REPO_ROOT, run.strip.path), dest)}`);
          pngs.lakar = relative(REPO_ROOT, dest);
        } catch (e) {
          fatal ??= `Lakar PNG ${run.key}: ${errorMessage(e)}`;
        }
      }
    }
    const lakarRec = r.lakar?.record;
    const pendevRec = r.pendev?.record;
    const sizeProblems = lakarRec?.lakar ? boardSizeProblemsFor(p.size, lakarRec.lakar.boards, sizeRule) : [];
    const pendevSizeProblems = pendevRec ? boardSizeProblemsFor(p.size, pendevRec.frames, sizeRule) : [];
    const gate = lakarRec ? lakarGate({ promptId: p.id, layoutGate: lakarRec.lakar?.layout?.summary.gate, sizeProblems, wallMs: lakarRec.wallMs, baselineMedianMs: pendevRec?.wallMs }) : undefined;
    let reps: JudgeRepRecord[] = [];
    if (!fatal && images.lakar && images.pendev)
      try {
        const j = await judgePrompt({
          prompt: p.id,
          jdir: join(iterDir, 'judge', p.id),
          text: judgeTexts[p.id]!.text,
          images: { lakar: images.lakar, pendev: images.pendev },
          emptyMcpConfig: emptyMcpPath,
          config: cfg,
          forbiddenCwdRoot: REPO_ROOT,
          reuse: (old) => old.status !== 'invalid',
        });
        reps = j.reps;
        fatal ??= j.fatal;
      } catch (e) {
        fatal = `judge ${p.id}: harness: ${errorMessage(e)}`;
        log(`iteration stopped: ${fatal}`);
      }
    const jc = reps.reduce((s, x) => s + x.costUsd, 0);
    judgeCost += jc;
    const score = reps.length ? aggregateScores(p.id, reps) : undefined;
    const decided: DecisionResult = !r.lakar
      ? { decision: 'tidak dapat dinilai', why: 'the Lakar run did not happen (the iteration stopped early)' }
      : decide({ gate: gate!, lakarRunOk: lakarRec?.status === 'success', pendevRunOk: pendevRec?.status === 'success', score, pendevBrief: { sizeProblems: pendevSizeProblems } });
    const decision = !reps.length && fatal && decided.why === NO_VALID_REPS ? { ...decided, why: `judging did not run: the iteration was stopped (${fatal})` } : decided;
    results.push({
      id: p.id,
      name: p.name,
      kind: p.kind,
      size: p.size,
      judgeTextSha256: judgeTexts[p.id]?.sha256,
      runs: r,
      pendevReusedFrom: reuseIter(p.id),
      gate,
      sizeProblems,
      pendevSizeProblems,
      score,
      decision,
      emoji: { lakar: emojiOf(r.lakar, score?.tools.lakar.emoji, 'lakar'), pendev: emojiOf(r.pendev, score?.tools.pendev.emoji, 'pendev') },
      pngs,
      cost: { lakar: lakarRec?.costUsd, pendev: pendevRec?.costUsd, pendevCounted: !reuseDir, judge: jc },
    });
  }

  // ---------- .pen guard + report ----------
  const cmp = comparePenHashes(penBefore, md5PenFiles());
  const outcome = practiceOutcome(results, all.map((p) => p.id), passMinOf(series, all.length));
  const sum = (f: (x: PracticePromptResult) => number | undefined) => results.reduce((s, x) => s + (f(x) ?? 0), 0);
  const cost = { pendev: sum((x) => (x.cost.pendevCounted ? x.cost.pendev : 0)), lakar: sum((x) => x.cost.lakar), judge: judgeCost };
  const iterationCost = cost.pendev + cost.lakar + cost.judge;
  const statusReasons: string[] = [];
  if (fatal) statusReasons.push(`stopped: ${fatal}`);
  if (cmp.changed.length || cmp.removed.length) statusReasons.push(`existing .pen files changed/missing: ${[...cmp.changed, ...cmp.removed].join(', ')}`);
  const complete = results.every((x) => x.score?.reps.length === JUDGE_REPS) && prompts.length === all.length;
  if (!statusReasons.length && !complete) {
    if (prompts.length !== all.length) statusReasons.push(`--only ${prompts.map((p) => p.id).join(',')}: not all prompts`);
    for (const x of results) if (x.score?.reps.length !== JUDGE_REPS) statusReasons.push(`${x.id} without complete judging: ${x.decision.decision} (${x.decision.why})`);
  }
  const firstReport = series.compareWithFirst && iter > 1 ? readJson<PracticeReport>(join(BENCH_ROOT, `${series.reportPrefix}-1.json`)) : undefined;
  const report: PracticeReport = {
    ...(series.id === 'practice' ? {} : { series: series.id }),
    iter,
    date: frozenFirst.date,
    status: fatal || cmp.changed.length || cmp.removed.length ? 'dibatalkan' : complete ? 'lengkap' : 'tidak lengkap',
    statusReasons,
    frozen: frozenFirst.frozen,
    wrapper: protocol.wrapper,
    argv: { lakar: argvFor(relative(REPO_ROOT, LAKAR_MCP_CONFIG), LAKAR_ALLOWED_TOOLS), pendev: argvFor(relative(REPO_ROOT, PENDEV_MCP_CONFIG), PENDEV_ALLOWED_TOOLS), judge: judgeArgv },
    results,
    outcome,
    cost: { ...cost, iteration: iterationCost, previous: prev.byIter, cumulative: prev.total + iterationCost, budget: series.budgetUsd },
    penGuard: { files: Object.keys(penBefore).length, changed: cmp.changed, removed: cmp.removed, added: cmp.added },
    lakardActiveAfter: isActive(LAKARD_UNIT, true),
    notes,
    ...(penDesktopRestart !== undefined ? { penDesktopRestart } : {}),
    ...(series.compareWithFirst && iter > 1 ? { comparison: beforeAfter(firstReport?.results, results) } : {}),
    ...(series.compareWithFirst && iter >= 3 ? { comparisonMeta: comparisonMeta(firstReport, { rubricVersion: frozenFirst.frozen.rubric.version, results }) } : {}),
  };
  writeFileSync(mdPath, renderPracticeMarkdown(report));
  writeFileSync(join(BENCH_ROOT, `${series.reportPrefix}-${iter}.json`), renderPracticeJson(report));
  for (const x of results) log(`${x.id}: ${x.decision.decision} (${x.decision.why})`);
  log(`report: ${relative(REPO_ROOT, mdPath)} (${report.status}; ${outcome.pass ? 'pass' : 'not yet passing'}; cost $${iterationCost.toFixed(2)}, cumulative $${report.cost.cumulative.toFixed(2)})`);
  if (report.status === 'dibatalkan') return 1;
  if (report.status !== 'lengkap') return 2;
  return 0;
}
