// Judge score aggregation, the Lakar gate (G0; G1 + mechanical R3/R7), and the provisional decisions per prompt and per round
// (DESIGN.md Lampiran B). Pure.
import { isGateRule, type FindingLevel } from '@lakar/schema';
import { median } from '../stats.js';
import type { JudgeRepRecord, Tool } from '../judge/run.js';
import { APPEAL_CRITERIA, JUDGE_CRITERIA, type JudgeCriterion } from '../judge/prompt.js';

export const TOOLS: readonly Tool[] = ['lakar', 'pendev'];
export const TOOL_LABEL: Record<Tool, string> = { lakar: 'Lakar', pendev: 'pen.dev' };
/** A range > 1 must be checked by Adam. */
export const RANGE_FLAG = 1;
export const TIME_GATE_FACTOR = 1.5;

export type Agg = { values: number[]; median: number | undefined; range: number | undefined; flag: boolean };
export type CriterionAgg = Agg & { evidence: { rep: number; skor: number; bukti: string }[] };
export type ToolScore = {
  criteria: Record<JudgeCriterion, CriterionAgg>;
  /** T: sum of the medians of all judge criteria (8 in rubric v2, max 16; undefined when there is no valid repetition). */
  total: number | undefined;
  slop: Agg & { items: { rep: number; butir: string[] }[] };
  emoji: Agg;
  focus: { rep: number; fokus: string }[];
};
export type PromptScore = { prompt: string; validReps: number; reps: JudgeRepRecord[]; tools: Record<Tool, ToolScore> };

function agg(values: number[]): Agg {
  const range = values.length ? Math.max(...values) - Math.min(...values) : undefined;
  return { values, median: median(values), range, flag: range !== undefined && range > RANGE_FLAG };
}

/** Aggregation per criterion per tool from `ok` repetitions (in repetition order; X/Y labels already mapped to tools). */
export function aggregateScores(prompt: string, reps: readonly JudgeRepRecord[]): PromptScore {
  const ok = reps.filter((r) => r.status === 'ok' && r.verdict).sort((a, b) => a.rep - b.rep);
  const tools = {} as Record<Tool, ToolScore>;
  for (const tool of TOOLS) {
    const views = ok.map((r) => ({ rep: r.rep, v: r.verdict![r.mapping.X === tool ? 'X' : 'Y'] }));
    const criteria = {} as Record<JudgeCriterion, CriterionAgg>;
    for (const c of JUDGE_CRITERIA) {
      criteria[c] = { ...agg(views.map((x) => x.v[c].skor)), evidence: views.map((x) => ({ rep: x.rep, skor: x.v[c].skor, bukti: x.v[c].bukti })) };
    }
    const medians = JUDGE_CRITERIA.map((c) => criteria[c].median);
    tools[tool] = {
      criteria,
      total: medians.every((m) => m !== undefined) ? medians.reduce((s, m) => s! + m!, 0) : undefined,
      slop: { ...agg(views.map((x) => x.v.slop.jumlah)), items: views.map((x) => ({ rep: x.rep, butir: x.v.slop.butir })) },
      emoji: agg(views.map((x) => x.v.emoji)),
      focus: views.map((x) => ({ rep: x.rep, fokus: x.v.fokus })),
    };
  }
  return { prompt, validReps: ok.length, reps: [...reps], tools };
}

export type GateInput = {
  promptId: string;
  /** `summary.gate` of the harness layout_check (undefined = no result). */
  layoutGate: number | undefined;
  /** Board size problems (empty = matches). */
  sizeProblems: string[];
  wallMs: number | undefined;
  baselineMedianMs: number | undefined;
  /**
   * G1 rounds only (A–E, `decideG1`): mechanical R3/R7 from the final layout_check findings (`technicalScores`).
   * `null` = a G1 round without layout_check findings (fails). Left out (G0, practice) = not counted.
   */
  technical?: TechnicalScores | null;
};
export type GateResult = { ok: boolean; reasons: string[]; timeRatio: number | undefined };

/** R3 rules (Lampiran B, technical quality section): LC-07, LC-11, LC-06. */
export const R3_RULES = ['LC-07', 'LC-11', 'LC-06'] as const;
/** R7 structural warnings: LC-03/13/14/17/18/21. */
export const R7_STRUCTURAL_RULES = ['LC-03', 'LC-13', 'LC-14', 'LC-17', 'LC-18', 'LC-21'] as const;
export const R3_ONE_MAX = 5;
export const R7_TWO_MAX_WARNINGS = 3;
export const R7_ONE_MAX_WARNINGS = 8;
export const R7_ONE_MAX_ERRORS = 2;
export const ADAM_FALSE_POSITIVE_FLAG = 'Adam to check: false positive?';

export type TechnicalScores = {
  R3: 0 | 1 | 2;
  R7: 0 | 1 | 2;
  /** Number of findings per R3 rule (a rule not in the catalog yet = 0). */
  r3Counts: Record<(typeof R3_RULES)[number], number>;
  /** Errors from rules that are not gates according to the `@lakar/schema` catalog (`isGateRule`). */
  nonGateErrors: number;
  /** Warnings from the R7 structural rules. */
  structuralWarnings: number;
  /** Flagged when non-gate errors > 0 (an R7 score of 1 only holds if Adam dismisses them as false positives). */
  flags: string[];
};

/**
 * Mechanical R3/R7 (pure) from the final `layout_check` findings on the Lakar board, per rule ID (Lampiran B, technical quality section).
 * R3 = 2 when LC-07, LC-11, LC-06 are all 0; 1 when the three add up to ≤ 5; 0 when > 5.
 * R7 = 2 when there are 0 non-gate errors and ≤ 3 structural warnings; 1 when ≤ 2 non-gate errors and ≤ 8 structural warnings
 * (non-gate errors > 0 are flagged "Adam to check: false positive?"); 0 otherwise.
 */
export function technicalScores(findings: readonly { rule: string; level: FindingLevel }[]): TechnicalScores {
  const count = (rule: string) => findings.filter((f) => f.rule === rule).length;
  const r3Counts = Object.fromEntries(R3_RULES.map((r) => [r, count(r)])) as TechnicalScores['r3Counts'];
  const r3Total = R3_RULES.reduce((s, r) => s + r3Counts[r], 0);
  const R3 = r3Total === 0 ? 2 : r3Total <= R3_ONE_MAX ? 1 : 0;
  const nonGateErrors = findings.filter((f) => f.level === 'error' && !isGateRule(f.rule)).length;
  const structuralWarnings = findings.filter((f) => f.level === 'warning' && (R7_STRUCTURAL_RULES as readonly string[]).includes(f.rule)).length;
  const R7 =
    nonGateErrors === 0 && structuralWarnings <= R7_TWO_MAX_WARNINGS ? 2 : nonGateErrors <= R7_ONE_MAX_ERRORS && structuralWarnings <= R7_ONE_MAX_WARNINGS ? 1 : 0;
  const flags = nonGateErrors > 0 ? [`${ADAM_FALSE_POSITIVE_FLAG} (${nonGateErrors} non-gate errors)`] : [];
  return { R3, R7, r3Counts, nonGateErrors, structuralWarnings, flags };
}

/**
 * The Lakar gate (automatic): layout_check gate = 0, board size, time ≤ 1.5 × baseline median. R3/R7 only when
 * `technical` is given (G1 rounds): R3 = 0 or R7 = 0 → fail. G0 and practice do not count R3/R7.
 */
export function lakarGate(g: GateInput): GateResult {
  const reasons: string[] = [];
  if (g.layoutGate === undefined) reasons.push('layout_check not available');
  else if (g.layoutGate > 0) reasons.push(`layout_check gate = ${g.layoutGate}`);
  reasons.push(...g.sizeProblems.map((p) => `size: ${p}`));
  if (g.technical === null) reasons.push('R3/R7 not measured (no layout_check findings)');
  else if (g.technical) {
    const t = g.technical;
    if (t.R3 === 0) reasons.push(`R3 = 0 (${R3_RULES.map((r) => `${r} ${t.r3Counts[r]}`).join(', ')}; > ${R3_ONE_MAX})`);
    if (t.R7 === 0) reasons.push(`R7 = 0 (${t.nonGateErrors} non-gate errors, ${t.structuralWarnings} structural warnings)`);
  }
  const timeRatio = g.wallMs !== undefined && g.baselineMedianMs ? g.wallMs / g.baselineMedianMs : undefined;
  if (timeRatio === undefined) reasons.push('time not measured');
  else if (timeRatio > TIME_GATE_FACTOR) reasons.push(`time ${(g.wallMs! / 1000).toFixed(1)} s > ${TIME_GATE_FACTOR} × baseline ${(g.baselineMedianMs! / 1000).toFixed(1)} s (ratio ${timeRatio.toFixed(2)})`);
  return { ok: reasons.length === 0, reasons, timeRatio };
}

export const NO_VALID_REPS = 'no valid judge repetition';

// Decision values are stored in the recorded round files and compared with them, so they stay Indonesian:
// Setara = on par, Lebih baik = better, Kalah = loses, tidak dapat dinilai = cannot be judged.
export type Decision = 'Setara' | 'Lebih baik' | 'Kalah' | 'tidak dapat dinilai';

/** Thresholds of decision rules v2 (Lampiran B, decision per prompt; frozen, never tuned after seeing scores). */
export const BETTER_MARGIN = 3;
export const EQUAL_TOLERANCE = 1;
export const APPEAL_VETO_GAP = 2;

export type DecisionInput = {
  gate: GateResult;
  lakarRunOk: boolean;
  pendevRunOk: boolean;
  score: Pick<PromptScore, 'validReps' | 'tools'> | undefined;
  /** Did pen.dev follow the binding brief: `boardSizeProblems` of the pen.dev frames (empty = matches). */
  pendevBrief: { sizeProblems: string[] };
};

/** Results of the structured checks behind a decision (used by the report; not computed again there). */
export type DecisionChecks = {
  total: { lakar: number; pendev: number };
  /** D = R9 + R10 (median). */
  appeal: { lakar: number | undefined; pendev: number | undefined };
  /** Reasons for losing on appeal (D_L ≤ D_P − 2, or R9/R10 with Lakar 0 vs pen.dev 2). */
  appealLoss: string[];
  /** Other reasons for losing (T_L < T_P − 1, or R1–R8 with Lakar 0 vs pen.dev 2). */
  otherLoss: string[];
  /** All criteria with a Lakar median of 0 while pen.dev has 2. */
  zeroVsTwo: JudgeCriterion[];
  /** pen.dev violations of the binding brief (frame size, median R1 = 0). */
  pendevBriefViolations: string[];
};

export type DecisionResult = { decision: Decision; why: string; checks?: DecisionChecks };

/** D = R9 + R10 (median); undefined when either median is missing. */
export function appealAxis(t: Pick<ToolScore, 'criteria'>): number | undefined {
  const m = APPEAL_CRITERIA.map((c) => t.criteria[c]?.median);
  return m.every((x) => x !== undefined) ? m.reduce((s, x) => s! + x!, 0) : undefined;
}

/**
 * Provisional decision, rules v2 (Lampiran B): the Lakar run/gate fails → Kalah; the pen.dev run fails → tidak dapat dinilai;
 * a reason to lose → Kalah, unless it is only about appeal and pen.dev broke the brief → Setara;
 * T_L ≥ T_P + 3 and D_L ≥ D_P → Lebih baik; otherwise Setara.
 */
export function decide(d: DecisionInput): DecisionResult {
  if (!d.lakarRunOk) return { decision: 'Kalah', why: 'the Lakar run failed' };
  // The Lakar gate does not depend on pen.dev: a failed gate → Kalah even when the pen.dev run also failed.
  if (!d.gate.ok) return { decision: 'Kalah', why: `gate failed: ${d.gate.reasons.join('; ')}` };
  if (!d.pendevRunOk) return { decision: 'tidak dapat dinilai', why: 'the pen.dev run failed' };
  if (!d.score || d.score.validReps === 0) return { decision: 'tidak dapat dinilai', why: NO_VALID_REPS };
  const L = d.score.tools.lakar;
  const P = d.score.tools.pendev;
  const DL = appealAxis(L);
  const DP = appealAxis(P);
  if (L.total === undefined || P.total === undefined || DL === undefined || DP === undefined) return { decision: 'tidak dapat dinilai', why: 'total score is incomplete' };
  const zeroVsTwo = JUDGE_CRITERIA.filter((c) => L.criteria[c].median === 0 && P.criteria[c].median === 2);
  const isAppeal = (c: JudgeCriterion) => (APPEAL_CRITERIA as readonly JudgeCriterion[]).includes(c);
  const appealLoss: string[] = [];
  if (DL <= DP - APPEAL_VETO_GAP) appealLoss.push(`appeal D ${DL} ≤ ${DP} − ${APPEAL_VETO_GAP}`);
  const appealZero = zeroVsTwo.filter(isAppeal);
  if (appealZero.length) appealLoss.push(`appeal ${appealZero.join(', ')}: Lakar 0 while pen.dev 2`);
  const otherLoss: string[] = [];
  if (L.total < P.total - EQUAL_TOLERANCE) otherLoss.push(`total ${L.total} < ${P.total} − ${EQUAL_TOLERANCE}`);
  const otherZero = zeroVsTwo.filter((c) => !isAppeal(c));
  if (otherZero.length) otherLoss.push(`${otherZero.join(', ')}: Lakar 0 while pen.dev 2`);
  const pendevBriefViolations = [...d.pendevBrief.sizeProblems.map((p) => `size: ${p}`), ...(P.criteria.R1?.median === 0 ? ['pen.dev R1 median = 0'] : [])];
  const checks: DecisionChecks = { total: { lakar: L.total, pendev: P.total }, appeal: { lakar: DL, pendev: DP }, appealLoss, otherLoss, zeroVsTwo, pendevBriefViolations };
  const td = `total ${L.total} vs ${P.total}, appeal ${DL} vs ${DP}`;
  if (otherLoss.length) return { decision: 'Kalah', why: [...otherLoss, ...appealLoss].join('; '), checks };
  if (appealLoss.length) {
    if (pendevBriefViolations.length)
      return { decision: 'Setara', why: `${appealLoss.join('; ')}, but pen.dev broke the binding brief (${pendevBriefViolations.join('; ')}); the appeal veto is neutralised, no upgrade to Lebih baik`, checks };
    return { decision: 'Kalah', why: appealLoss.join('; '), checks };
  }
  if (L.total >= P.total + BETTER_MARGIN && DL >= DP) return { decision: 'Lebih baik', why: `passed the gate, total ${L.total} ≥ ${P.total} + ${BETTER_MARGIN}, appeal ${DL} ≥ ${DP}`, checks };
  if (L.total >= P.total + BETTER_MARGIN) return { decision: 'Setara', why: `passed the gate, total ${L.total} ≥ ${P.total} + ${BETTER_MARGIN} but appeal ${DL} < ${DP}`, checks };
  return { decision: 'Setara', why: `passed the gate, ${td}, no reason to lose`, checks };
}

// Also stored in the recorded rounds: lolos = pass, gagal = fail, tidak dapat diputuskan = undecided.
export type G0Decision = 'lolos' | 'gagal' | 'tidak dapat diputuskan';
/** Prompts a G0 round must have (epic notes: only A and B). */
export const G0_PROMPTS: readonly string[] = ['A', 'B'];
const G0_PASS: readonly Decision[] = ['Setara', 'Lebih baik'];

/**
 * Provisional G0 decision (pure), until Adam confirms: a round with status `dibatalkan` → tidak dapat diputuskan;
 * any prompt is Kalah → gagal; A and B are both Setara/Lebih baik → lolos; anything else → tidak dapat diputuskan.
 */
export function decideG0(
  results: readonly { prompt: string; decision: Pick<DecisionResult, 'decision' | 'why'> }[],
  roundStatus: 'lengkap' | 'tidak lengkap' | 'dibatalkan',
): { decision: G0Decision; why: string } {
  if (roundStatus === 'dibatalkan') return { decision: 'tidak dapat diputuskan', why: 'the round was cancelled' };
  const lost = results.filter((r) => r.decision.decision === 'Kalah');
  if (lost.length) return { decision: 'gagal', why: `Kalah on prompt ${lost.map((r) => r.prompt).join(', ')}` };
  const byPrompt = new Map(results.map((r) => [r.prompt, r.decision.decision]));
  const missing = G0_PROMPTS.filter((p) => !byPrompt.has(p));
  if (missing.length) return { decision: 'tidak dapat diputuskan', why: `prompt ${missing.join(', ')} missing from the round` };
  const notPass = G0_PROMPTS.filter((p) => !G0_PASS.includes(byPrompt.get(p)!));
  if (notPass.length === 0) return { decision: 'lolos', why: `${G0_PROMPTS.map((p) => `${p} ${byPrompt.get(p)}`).join(', ')}` };
  return { decision: 'tidak dapat diputuskan', why: notPass.map((p) => `${p} ${byPrompt.get(p)}`).join(', ') };
}

export type G1Decision = G0Decision;
/** Prompts of a G1 round (Lampiran B: pass rule for G1). */
export const G1_PROMPTS: readonly string[] = ['A', 'B', 'C', 'D', 'E'];
/** G1: ≥ 4 of 5 prompts Setara/Lebih baik and ≥ 1 Lebih baik. */
export const G1_MIN_PASS = 4;
export const G1_MIN_BETTER = 1;

export type G1PromptInput = {
  prompt: string;
  decision: Pick<DecisionResult, 'decision' | 'why'>;
  /** Ratio of Lakar wall time to the pen.dev baseline median (time gate); undefined = not measured. */
  timeRatio: number | undefined;
  /** Lakar emoji: (a) the agent's tool_use input, (b) LC-01a + LC-01b, (c) judge median. undefined = not measured. */
  emoji: { agent: number | undefined; lint: number | undefined; judge: number | undefined };
};

/**
 * Provisional G1 decision (pure), until Adam confirms. A round with status `dibatalkan` → tidak dapat diputuskan.
 * Lolos: ≥ 4 of A–E Setara/Lebih baik, ≥ 1 Lebih baik, Lakar emoji (a)/(b)/(c) = 0 and time ratio ≤ 1.5 on every prompt.
 * Gagal: any emoji > 0 or ratio > 1.5, or the counts can no longer be reached even if every uncertain prompt
 * (missing/tidak dapat dinilai) ended up Lebih baik. Anything else (an uncertain prompt could still change the result, or
 * time/emoji not measured) → tidak dapat diputuskan.
 */
export function decideG1(results: readonly G1PromptInput[], roundStatus: 'lengkap' | 'tidak lengkap' | 'dibatalkan'): { decision: G1Decision; why: string } {
  if (roundStatus === 'dibatalkan') return { decision: 'tidak dapat diputuskan', why: 'the round was cancelled' };
  const by = new Map(results.map((r) => [r.prompt, r]));
  const fail: string[] = [];
  const unknown: string[] = [];
  let pass = 0;
  let better = 0;
  let open = 0;
  for (const p of G1_PROMPTS) {
    const r = by.get(p);
    if (!r) {
      open++;
      unknown.push(`prompt ${p} missing from the round`);
      continue;
    }
    const d = r.decision.decision;
    if (d === 'Setara' || d === 'Lebih baik') pass++;
    if (d === 'Lebih baik') better++;
    if (d === 'tidak dapat dinilai') {
      open++;
      unknown.push(`${p} tidak dapat dinilai`);
    }
    if (r.timeRatio === undefined) unknown.push(`${p} time not measured`);
    else if (r.timeRatio > TIME_GATE_FACTOR) fail.push(`${p} time ratio ${r.timeRatio.toFixed(2)} > ${TIME_GATE_FACTOR}`);
    const e = r.emoji;
    const parts = [
      ['(a)', e.agent],
      ['(b)', e.lint],
      ['(c)', e.judge],
    ] as const;
    const pos = parts.filter(([, v]) => v !== undefined && v > 0);
    if (pos.length) fail.push(`${p} Lakar emoji ${pos.map(([k, v]) => `${k} ${v}`).join(', ')}`);
    const miss = parts.filter(([, v]) => v === undefined);
    if (miss.length) unknown.push(`${p} emoji ${miss.map(([k]) => k).join('/')} not measured`);
  }
  const lost = G1_PROMPTS.filter((p) => by.get(p)?.decision.decision === 'Kalah');
  if (pass + open < G1_MIN_PASS) fail.push(`Setara/Lebih baik on at most ${pass + open} of ${G1_PROMPTS.length} < ${G1_MIN_PASS}${lost.length ? ` (Kalah on ${lost.join(', ')})` : ''}`);
  if (better + open < G1_MIN_BETTER) fail.push(`no prompt is Lebih baik`);
  if (fail.length) return { decision: 'gagal', why: fail.join('; ') };
  if (unknown.length) return { decision: 'tidak dapat diputuskan', why: unknown.join('; ') };
  return { decision: 'lolos', why: `${pass} of ${G1_PROMPTS.length} Setara/Lebih baik (${better} Lebih baik), emoji 0, time ratio ≤ ${TIME_GATE_FACTOR} on every prompt` };
}
