// The `rejudge --from <uji-k|n> --label <slug> [--resume] [--dry-run]` command: judges the PNG strips of an existing round again
// with the current judge rubric, without a design agent (no lakard, no pen.dev, no touching `.pen`). Only the judge's
// `claude -p` is spawned (3 repetitions per prompt, X/Y labels shuffled with `crypto`). Raw output goes to
// `bench/runs/rejudge/<label>/` (gitignored); the tracked report is `bench/rejudge-<label>.md|json`.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { errorMessage } from '@lakar/schema';
import { shellQuote } from './claude-runner.js';
import { buildJudgeArgs, EMPTY_MCP, JUDGE_REPS, type DesignImages, type JudgeRepRecord, type Tool } from './judge/run.js';
import { APPEAL_CRITERIA, JUDGE_CRITERIA } from './judge/prompt.js';
import { readRubricJson, rubricShaProblems, type RubricJson } from './judge/rubric.js';
import { boardSizeProblems, sizeRuleFor } from './lakar/run.js';
import { Abort, log } from './log.js';
import { RUNS_ROOT } from './pendev/run.js';
import { judgeImagesFromStripPng } from './png/strip.js';
import { BENCH_ROOT, loadProtocol, REPO_ROOT, type ProtocolConfig } from './protocol.js';
import { judgePrompt, judgeTextInfo, prepareJudgeTexts, type JudgeTexts } from './round/main.js';
import { AWAITING_ADAM, MAX_TOTAL, ROUND_ID, type JudgeTextInfo } from './round/report.js';
import { aggregateScores, appealAxis, decide, TOOL_LABEL, TOOLS, type Agg, type DecisionResult, type GateResult, type PromptScore } from './round/score.js';
import { git, gitPorcelain } from './sys.js';

export const REJUDGE_LABEL = /^[a-z0-9][a-z0-9-]{0,63}$/;
export const REJUDGE_USAGE = 'usage: node bench/dist/cli.js rejudge --from <uji-k|n> --label <slug> [--resume] [--dry-run]';

export type RejudgeArgs = { from: string; label: string; resume: boolean; dryRun: boolean };

/** CLI arguments (pure). */
export function parseRejudgeArgs(args: readonly string[]): { ok: true; value: RejudgeArgs } | { ok: false; error: string } {
  let from: string | undefined;
  let label: string | undefined;
  let resume = false;
  let dryRun = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === '--') continue;
    if (a === '--from') from = args[++i];
    else if (a.startsWith('--from=')) from = a.slice('--from='.length);
    else if (a === '--label') label = args[++i];
    else if (a.startsWith('--label=')) label = a.slice('--label='.length);
    else if (a === '--resume') resume = true;
    else if (a === '--dry-run') dryRun = true;
    else return { ok: false, error: `unknown argument: ${a}` };
  }
  if (from === undefined) return { ok: false, error: '--from is required (source round ID: uji-<k> or a number)' };
  if (!ROUND_ID.test(from)) return { ok: false, error: `--from ${JSON.stringify(from)} does not match ${ROUND_ID.source}` };
  if (label === undefined) return { ok: false, error: '--label is required' };
  if (!REJUDGE_LABEL.test(label)) return { ok: false, error: `--label ${JSON.stringify(label)} does not match ${REJUDGE_LABEL.source}` };
  return { ok: true, value: { from, label, resume, dryRun } };
}

/** One prompt from the source round report (`bench/round-<from>.json`), read only. */
export type RejudgeSource = {
  prompt: string;
  lakarRunOk: boolean;
  pendevRunOk: boolean;
  gate: GateResult | undefined;
  pendevFrames: { id: string; width: number; height: number }[];
  strips: Record<Tool, string>;
  sourceDecision: { decision: string; why: string } | undefined;
  sourceTotals: Record<Tool, number | undefined>;
  /** Rubric version frozen by the source round: sets the binding size rule (`sizeRuleFor`). */
  sourceRubricVersion?: string | undefined;
};

type SourceJson = {
  frozen?: { judge?: { rubricVersion?: string } };
  results?: {
    prompt: string;
    gate?: GateResult;
    decision?: { decision: string; why: string };
    score?: { tools?: Record<Tool, { total?: number }> };
    runs?: Partial<Record<Tool, { record?: { status?: string; frames?: { id: string; width: number; height: number }[] }; strip?: { path?: string } }>>;
  }[];
};

/** Sources per prompt + problems (missing paths). Problems ≠ [] → exit ≠ 0 before anything is spawned. */
export function loadRejudgeSources(from: string, benchRoot: string, repoRoot: string): { sources: RejudgeSource[]; problems: string[] } {
  const jsonPath = join(benchRoot, `round-${from}.json`);
  if (!existsSync(jsonPath)) return { sources: [], problems: [`the source round report does not exist: ${relative(repoRoot, jsonPath)}`] };
  const src = JSON.parse(readFileSync(jsonPath, 'utf8')) as SourceJson;
  const problems: string[] = [];
  const sources: RejudgeSource[] = [];
  if (!src.results?.length) problems.push(`${relative(repoRoot, jsonPath)}: results is empty`);
  for (const r of src.results ?? []) {
    const strips = {} as Record<Tool, string>;
    for (const t of TOOLS) {
      const p = r.runs?.[t]?.strip?.path;
      if (!p) problems.push(`${r.prompt}-${t}: strip not recorded in ${relative(repoRoot, jsonPath)}`);
      else if (!existsSync(join(repoRoot, p))) problems.push(`${r.prompt}-${t}: strip PNG does not exist: ${p}`);
      else strips[t] = p;
    }
    sources.push({
      prompt: r.prompt,
      lakarRunOk: r.runs?.lakar?.record?.status === 'success',
      pendevRunOk: r.runs?.pendev?.record?.status === 'success',
      gate: r.gate,
      pendevFrames: r.runs?.pendev?.record?.frames ?? [],
      strips,
      sourceDecision: r.decision,
      sourceTotals: { lakar: r.score?.tools?.lakar?.total, pendev: r.score?.tools?.pendev?.total },
      ...(src.frozen?.judge?.rubricVersion ? { sourceRubricVersion: src.frozen.judge.rubricVersion } : {}),
    });
  }
  return { sources, problems };
}

/** Adam's decision per prompt from the "## Konfirmasi Adam" table of the round report (4th column); not filled in → left out. */
export function adamDecisions(md: string): Record<string, string> {
  const lines = md.split('\n');
  const i = lines.findIndex((l) => l.startsWith('## Konfirmasi Adam'));
  if (i < 0) return {};
  const out: Record<string, string> = {};
  for (let j = i + 1; j < lines.length && !/^## /.test(lines[j]!); j++) {
    const l = lines[j]!;
    if (!/^\| [A-Z] \|/.test(l)) continue;
    const cells = l.split(/(?<!\\)\|/).slice(1, -1).map((c) => c.trim());
    const v = cells[3]?.replace(/\*\*/g, '').trim();
    if (cells[0] && v && v !== AWAITING_ADAM) out[cells[0]] = v;
  }
  return out;
}

export type RejudgePrompt = {
  prompt: string;
  strips: Record<Tool, string>;
  gate: GateResult | undefined;
  pendevSizeProblems: string[];
  score: PromptScore | undefined;
  decision: DecisionResult;
  sourceDecision: { decision: string; why: string } | undefined;
  sourceTotals: Record<Tool, number | undefined>;
  adamDecision: string | undefined;
  costUsd: number;
};

export type Calibration = { applies: boolean; pass: boolean; reasons: string[]; flags: string[] };

export type RejudgeReport = {
  label: string;
  from: string;
  date: string;
  status: 'lengkap' | 'tidak lengkap' | 'dibatalkan';
  statusReasons: string[];
  source: { roundJson: string; roundMd: string | undefined };
  model: string;
  claude: string;
  head: string;
  judge: JudgeTextInfo & { rubricJsonVersion: string | undefined; matchesRubricJson: boolean; argv: string };
  prompts: RejudgePrompt[];
  calibration: Calibration;
  judgeCostUsd: number;
  outDir: string;
  notes: string[];
};

/** The round used for calibration (pass threshold set before the run; uji-1 = hold-out, reported only). */
export const CALIBRATION_FROM = '1';

/**
 * Calibration pass threshold (pure, story 17 plan): round 1, 6/6 valid repetitions; A ∈ {Kalah, Setara} with D_P > D_L;
 * B = Setara with D_P ≥ D_L and the pen.dev brief violation detected; R9/R10 evidence not empty.
 * A range > 1 on R9/R10 is only flagged for Adam.
 */
export function calibrationCheck(from: string, prompts: readonly RejudgePrompt[]): Calibration {
  if (from !== CALIBRATION_FROM) return { applies: false, pass: false, reasons: [`round ${from} = hold-out; reported only (no pass threshold)`], flags: [] };
  const reasons: string[] = [];
  const flags: string[] = [];
  const by = new Map(prompts.map((p) => [p.prompt, p]));
  for (const id of ['A', 'B']) {
    const p = by.get(id);
    if (!p?.score) {
      reasons.push(`${id}: no score`);
      continue;
    }
    if (p.score.validReps !== JUDGE_REPS) reasons.push(`${id}: valid repetitions ${p.score.validReps} of ${JUDGE_REPS}`);
    const DL = appealAxis(p.score.tools.lakar);
    const DP = appealAxis(p.score.tools.pendev);
    const d = p.decision.decision;
    if (id === 'A') {
      if (d !== 'Kalah' && d !== 'Setara') reasons.push(`A: decision ${d} ∉ {Kalah, Setara}`);
      if (!(DL !== undefined && DP !== undefined && DP > DL)) reasons.push(`A: pen.dev D ${DP ?? '–'} is not > Lakar D ${DL ?? '–'}`);
    } else {
      if (d !== 'Setara') reasons.push(`B: decision ${d} ≠ Setara`);
      if (!(DL !== undefined && DP !== undefined && DP >= DL)) reasons.push(`B: pen.dev D ${DP ?? '–'} is not ≥ Lakar D ${DL ?? '–'}`);
      if (!p.decision.checks?.pendevBriefViolations.length) reasons.push('B: pen.dev brief violation not detected');
    }
    for (const t of TOOLS)
      for (const c of APPEAL_CRITERIA) {
        const a = p.score.tools[t].criteria[c];
        if (a.evidence.length !== p.score.validReps || a.evidence.some((e) => !e.bukti.trim())) reasons.push(`${id}: ${c} ${TOOL_LABEL[t]} evidence is empty`);
        if (a.flag) flags.push(`${id} ${c} ${TOOL_LABEL[t]} range ${a.range}`);
      }
  }
  return { applies: true, pass: reasons.length === 0, reasons, flags };
}

const usd = (x: number | undefined) => (x === undefined ? '–' : `$${x.toFixed(2)}`);
const num = (x: number | undefined) => (x === undefined ? '–' : Number.isInteger(x) ? String(x) : x.toFixed(1));
const aggText = (a: Agg | undefined) => (a ? `${num(a.median)} (range ${num(a.range)})${a.flag ? ' **Adam to check**' : ''}` : '–');
const one = (s: string) => s.replace(/\n/g, ' ').replace(/\|/g, '\\|');

export function renderRejudgeMarkdown(r: RejudgeReport): string {
  const L: string[] = [];
  L.push(`# Judge rerun \`${r.label}\` (source: round ${r.from})`, '');
  L.push(`Status: **${r.status}**${r.statusReasons.length ? ` (${r.statusReasons.join('; ')})` : ''}. Date: ${r.date}.`, '');
  L.push('The PNG strips of the source round were judged again with the current judge rubric. No design agent ran: the run status and the Lakar gate come from the source report. The decisions below are the output of the judge and the decision rules, waiting for Adam to review them.', '');
  L.push('## Source and versions', '');
  L.push(`- Source: \`${r.source.roundJson}\`${r.source.roundMd ? ` (Adam's decisions from \`${r.source.roundMd}\`)` : ''}`);
  for (const p of r.prompts) L.push(`- Strip ${p.prompt}: ${TOOLS.map((t) => `${TOOL_LABEL[t]} \`${p.strips[t]}\``).join(', ')}`);
  L.push(`- Judge model: \`${r.model}\`; Claude Code: ${r.claude}; git HEAD: \`${r.head}\``);
  L.push(`- Rubric version: ${r.judge.rubricVersion ?? '1 (no version line)'} (\`bench/rubric/rubric.json\`: version ${r.judge.rubricJsonVersion ?? '–'}, ${r.judge.matchesRubricJson ? 'same' : '**different**'})`);
  for (const [id, s] of Object.entries(r.judge.textSha256)) L.push(`- judge text sha256 ${id}: \`${s}\``);
  L.push(`- Judge argv: \`${r.judge.argv}\``);
  L.push(`- Raw artifacts (gitignored): \`${r.outDir}/\` (judge texts, X/Y mapping, transcript per repetition)`, '');
  L.push('## Summary', '');
  L.push(`| Prompt | Lakar T (max ${MAX_TOTAL}) | pen.dev T | Lakar D (max 4) | pen.dev D | Decision v${r.judge.rubricVersion ?? '1'} | Source decision | Adam's decision | pen.dev brief violations |`);
  L.push('|---|---|---|---|---|---|---|---|---|');
  for (const p of r.prompts) {
    const t = p.score?.tools;
    L.push(
      `| ${p.prompt} | ${num(t?.lakar.total)} | ${num(t?.pendev.total)} | ${num(t && appealAxis(t.lakar))} | ${num(t && appealAxis(t.pendev))} | **${p.decision.decision}** | ${p.sourceDecision ? `${p.sourceDecision.decision} (T ${num(p.sourceTotals.lakar)} vs ${num(p.sourceTotals.pendev)})` : '–'} | ${p.adamDecision ?? '–'} | ${one(p.decision.checks?.pendevBriefViolations.join('; ') || (p.pendevSizeProblems.join('; ') || 'none'))} |`,
    );
  }
  L.push('');
  L.push('## Calibration', '');
  if (r.calibration.applies) {
    L.push(`Pass threshold (set before the run): **${r.calibration.pass ? 'pass' : 'fail'}**.`, '');
    L.push('- Conditions: 6/6 valid repetitions; A ∈ {Kalah, Setara} with pen.dev D > Lakar D; B = Setara with pen.dev D ≥ Lakar D and the pen.dev brief violation detected; R9/R10 evidence not empty.');
    if (r.calibration.reasons.length) for (const x of r.calibration.reasons) L.push(`- Not met: ${x}`);
  } else L.push(`${r.calibration.reasons.join('; ')}.`);
  L.push(`- R9/R10 with range > 1 (flagged for Adam, does not fail the calibration): ${r.calibration.flags.join(', ') || 'none'}`, '');
  for (const p of r.prompts) {
    L.push(`## Prompt ${p.prompt}`, '');
    L.push(`- Lakar gate (from the source): ${p.gate ? (p.gate.ok ? 'pass' : `fail (${p.gate.reasons.join('; ')})`) : '–'}`);
    L.push(`- Binding pen.dev brief (frame size): ${p.pendevSizeProblems.length ? p.pendevSizeProblems.join('; ') : 'matches'}`);
    L.push(`- Decision v${r.judge.rubricVersion ?? '1'}: **${p.decision.decision}**. Reason: ${p.decision.why}.`);
    const ch = p.decision.checks;
    if (ch) {
      L.push(`- Loses on appeal: ${ch.appealLoss.join('; ') || 'none'}; loses for other reasons: ${ch.otherLoss.join('; ') || 'none'}; R with Lakar 0 vs pen.dev 2: ${ch.zeroVsTwo.join(', ') || 'none'}`);
      L.push(`- pen.dev brief violations: ${ch.pendevBriefViolations.join('; ') || 'none'}`);
    }
    L.push(`- Source decision: ${p.sourceDecision ? `${p.sourceDecision.decision} (${p.sourceDecision.why})` : '–'}; Adam's decision: ${p.adamDecision ?? '–'}`, '');
    const s = p.score;
    if (!s) {
      L.push('The judge did not run for this prompt.', '');
      continue;
    }
    const reps = [...s.reps].sort((a, b) => a.rep - b.rep);
    L.push(`### Scores (valid repetitions ${s.validReps} of ${s.reps.length})`, '');
    L.push(`| Criterion | Tool | ${reps.map((x) => `Repetition ${x.rep}`).join(' | ')} | Median (range) |`);
    L.push(`|---|---|${reps.map(() => '---|').join('')}---|`);
    for (const c of JUDGE_CRITERIA)
      for (const t of TOOLS) {
        const a = s.tools[t].criteria[c];
        L.push(`| ${c} | ${TOOL_LABEL[t]} | ${reps.map((x) => a.evidence.find((e) => e.rep === x.rep)?.skor ?? '–').join(' | ')} | ${aggText(a)} |`);
      }
    for (const t of TOOLS) L.push(`| **T** | ${TOOL_LABEL[t]} | ${reps.map(() => '').join(' | ')} | **${num(s.tools[t].total)}** |`);
    for (const t of TOOLS) L.push(`| **D = R9 + R10** | ${TOOL_LABEL[t]} | ${reps.map(() => '').join(' | ')} | **${num(appealAxis(s.tools[t]))}** |`);
    for (const t of TOOLS) L.push(`| Slop | ${TOOL_LABEL[t]} | ${reps.map(() => '').join(' | ')} | ${aggText(s.tools[t].slop)} |`);
    L.push('');
    L.push('### R9/R10 evidence per repetition', '');
    for (const t of TOOLS)
      for (const c of APPEAL_CRITERIA) {
        L.push(`**${c} ${TOOL_LABEL[t]}**`, '');
        for (const e of s.tools[t].criteria[c].evidence) L.push(`- Repetition ${e.rep} (score ${e.skor}): ${e.bukti.replace(/\n/g, ' ')}`);
        L.push('');
      }
    L.push('### Evidence for the other criteria per repetition', '');
    for (const t of TOOLS) {
      L.push(`**${TOOL_LABEL[t]}**`, '');
      for (const c of JUDGE_CRITERIA.filter((x) => !(APPEAL_CRITERIA as readonly string[]).includes(x)))
        for (const e of s.tools[t].criteria[c].evidence) L.push(`- ${c}, repetition ${e.rep} (score ${e.skor}): ${e.bukti.replace(/\n/g, ' ')}`);
      L.push('');
    }
    L.push('### X/Y mapping per repetition (revealed after judging)', '');
    L.push('| Repetition | Design X | Design Y | Status | Cost |');
    L.push('|---|---|---|---|---|');
    for (const x of reps) L.push(`| ${x.rep} | ${TOOL_LABEL[x.mapping.X]} | ${TOOL_LABEL[x.mapping.Y]} | ${x.status}${x.retried ? ' (1 retry)' : ''} | ${usd(x.costUsd)} |`);
    L.push('');
  }
  L.push('## Cost', '');
  L.push(`Total judge cost: ${usd(r.judgeCostUsd)} (${r.prompts.map((p) => `${p.prompt} ${usd(p.costUsd)}`).join(', ')}). No design agent cost.`, '');
  if (r.notes.length) {
    L.push('## Notes', '');
    for (const n of r.notes) L.push(`- ${n}`);
    L.push('');
  }
  return L.join('\n');
}

export type RejudgeOptions = {
  args: RejudgeArgs;
  config: ProtocolConfig;
  judgeTexts: JudgeTexts;
  rubric: RubricJson | undefined;
  claudeVersion: string;
  head: string;
  /** Default: the real `bench/`, repo and `bench/runs`. Replaced in tests. */
  benchRoot?: string;
  repoRoot?: string;
  runsRoot?: string;
  /** For tests: a program that stands in for `claude`. */
  command?: string;
  prefixArgs?: string[];
};

/** Judge texts limited to the prompts of the source round (pure; order follows `prompts`). */
export function sourceJudgeTexts(texts: JudgeTexts, prompts: readonly string[]): JudgeTexts {
  return Object.fromEntries(prompts.filter((p) => texts[p]).map((p) => [p, texts[p]!]));
}

/** Core of `rejudge` (testable with a fake `claude`). Returns the exit code. */
export async function runRejudge(o: RejudgeOptions): Promise<number> {
  const { from, label, resume, dryRun } = o.args;
  const benchRoot = o.benchRoot ?? BENCH_ROOT;
  const repoRoot = o.repoRoot ?? REPO_ROOT;
  const outDir = join(o.runsRoot ?? RUNS_ROOT, 'rejudge', label);
  const mdPath = join(benchRoot, `rejudge-${label}.md`);
  const jsonPath = join(benchRoot, `rejudge-${label}.json`);

  const { sources, problems } = loadRejudgeSources(from, benchRoot, repoRoot);
  if (problems.length) {
    console.error(`rejudge: the source is incomplete:\n  ${problems.join('\n  ')}`);
    return 1;
  }
  // Judge texts and the sha check cover only the prompts of the source round (e.g. A/B): other protocol prompts (C–E) without a
  // snapshot in rubric.json do not block rejudge.
  const sourceTexts = sourceJudgeTexts(o.judgeTexts, sources.map((s) => s.prompt));
  const info = judgeTextInfo(sourceTexts);
  const shaProblems = rubricShaProblems({ version: info.rubricVersion, sha: info.textSha256 }, o.rubric);
  const missing = sources.filter((s) => !o.judgeTexts[s.prompt]).map((s) => s.prompt);
  if (missing.length) {
    console.error(`rejudge: no judge text for prompt ${missing.join(', ')}`);
    return 1;
  }
  const emptyMcp = join(outDir, 'mcp-empty.json');
  const judgeArgv = shellQuote(['claude', ...buildJudgeArgs(o.config.model, relative(repoRoot, emptyMcp))]);
  console.log(`rejudge ${label} (source: round ${from})`);
  console.log(`judge rubric: version ${info.rubricVersion ?? '1 (no version line)'}; bench/rubric/rubric.json: ${shaProblems.length ? `DIFFERENT (${shaProblems.join('; ')})` : `same (version ${o.rubric?.version})`}`);
  console.log('judge text preflight: leak guard + judge C7 pass');
  for (const s of sources) console.log(`${s.prompt}: strip ${TOOLS.map((t) => `${TOOL_LABEL[t]} ${s.strips[t]}`).join(', ')}; judge text sha256 ${info.textSha256[s.prompt]}`);
  console.log(`\n=== judge argv (stdin: one stream-json message with text + images; ${JUDGE_REPS} repetitions per prompt) ===\n${judgeArgv}`);
  if (dryRun) {
    for (const s of sources) console.log(`\n=== judge text ${s.prompt} ===\n${o.judgeTexts[s.prompt]!.text}`);
    if (existsSync(outDir) || existsSync(mdPath)) console.log(`\nnote: label ${label} already exists (${relative(repoRoot, existsSync(outDir) ? outDir : mdPath)}); a run without --resume will be refused`);
    return shaProblems.length ? 1 : 0;
  }
  if (shaProblems.length) {
    console.error(`rejudge: judge texts ≠ bench/rubric/rubric.json; run rubric-snapshot first:\n  ${shaProblems.join('\n  ')}`);
    return 1;
  }
  if ((existsSync(outDir) || existsSync(mdPath)) && !resume) {
    console.error(`rejudge: label ${label} already exists (${relative(repoRoot, existsSync(outDir) ? outDir : mdPath)}); use --resume or a new label`);
    return 64;
  }
  // --resume with a changed judge text (e.g. a newer rubric version) is refused before anything is written: the old report is not overwritten.
  const changed = sources
    .map((s) => ({ f: join(outDir, s.prompt, 'judge-text.md'), text: o.judgeTexts[s.prompt]!.text }))
    .filter(({ f, text }) => existsSync(f) && readFileSync(f, 'utf8') !== text)
    .map(({ f }) => f);
  if (changed.length) {
    console.error(`rejudge: the judge text differs from the run with label ${label} (${changed.map((f) => relative(repoRoot, f)).join(', ')}); use a new label`);
    return 1;
  }
  mkdirSync(outDir, { recursive: true });
  if (!existsSync(emptyMcp)) writeFileSync(emptyMcp, EMPTY_MCP);

  const mdSource = join(benchRoot, `round-${from}.md`);
  const adam = existsSync(mdSource) ? adamDecisions(readFileSync(mdSource, 'utf8')) : {};
  const prompts: RejudgePrompt[] = [];
  const notes: string[] = [];
  let fatal: string | undefined;
  for (const s of sources) {
    // The size rule of the source round (round-1/2: exact), not of the current rubric: old decisions do not shift.
    const pendevSizeProblems = boardSizeProblems(s.prompt, s.pendevFrames, sizeRuleFor(s.sourceRubricVersion));
    let reps: JudgeRepRecord[] = [];
    if (!fatal) {
      try {
        const images = {} as Record<Tool, DesignImages>;
        for (const t of TOOLS) images[t] = judgeImagesFromStripPng(readFileSync(join(repoRoot, s.strips[t])));
        const j = await judgePrompt({
          prompt: s.prompt,
          jdir: join(outDir, s.prompt),
          text: o.judgeTexts[s.prompt]!.text,
          images,
          emptyMcpConfig: emptyMcp,
          config: o.config,
          forbiddenCwdRoot: REPO_ROOT,
          reuse: (r) => r.status === 'ok',
          ...(o.command ? { command: o.command } : {}),
          ...(o.prefixArgs ? { prefixArgs: o.prefixArgs } : {}),
        });
        reps = j.reps;
        fatal = j.fatal;
      } catch (e) {
        fatal = `judge ${s.prompt}: harness: ${errorMessage(e)}`;
      }
    }
    const score = reps.length ? aggregateScores(s.prompt, reps) : undefined;
    const decision = decide({
      gate: s.gate ?? { ok: false, reasons: ['the source has no Lakar gate'], timeRatio: undefined },
      lakarRunOk: s.lakarRunOk,
      pendevRunOk: s.pendevRunOk,
      score,
      pendevBrief: { sizeProblems: pendevSizeProblems },
    });
    prompts.push({
      prompt: s.prompt,
      strips: s.strips,
      gate: s.gate,
      pendevSizeProblems,
      score,
      decision,
      sourceDecision: s.sourceDecision,
      sourceTotals: s.sourceTotals,
      adamDecision: adam[s.prompt],
      costUsd: reps.reduce((x, r) => x + r.costUsd, 0),
    });
  }
  const failed = prompts.flatMap((p) => p.score?.reps.filter((r) => r.status !== 'ok').map((r) => `${p.prompt} repetition ${r.rep} ${r.status}`) ?? []);
  if (failed.length) notes.push(`Invalid judge repetitions (not counted): ${failed.join(', ')}. \`--resume\` runs every repetition again that is not \`ok\`.`);
  const complete = prompts.every((p) => p.score?.validReps === JUDGE_REPS);
  const status: RejudgeReport['status'] = fatal ? 'dibatalkan' : complete ? 'lengkap' : 'tidak lengkap';
  const report: RejudgeReport = {
    label,
    from,
    date: new Date().toISOString(),
    status,
    statusReasons: fatal ? [`stopped: ${fatal}`] : complete ? [] : ['judge repetitions are incomplete'],
    source: { roundJson: relative(repoRoot, join(benchRoot, `round-${from}.json`)), roundMd: existsSync(mdSource) ? relative(repoRoot, mdSource) : undefined },
    model: o.config.model,
    claude: o.claudeVersion,
    head: o.head,
    judge: { ...info, rubricJsonVersion: o.rubric?.version, matchesRubricJson: shaProblems.length === 0, argv: judgeArgv },
    prompts,
    calibration: calibrationCheck(from, prompts),
    judgeCostUsd: prompts.reduce((x, p) => x + p.costUsd, 0),
    outDir: relative(repoRoot, outDir),
    notes,
  };
  writeFileSync(mdPath, renderRejudgeMarkdown(report));
  writeFileSync(jsonPath, `${JSON.stringify(report, null, 2)}\n`);
  for (const p of prompts) log(`${p.prompt}: ${p.decision.decision} (${p.decision.why})`);
  log(`report: ${relative(repoRoot, mdPath)} (${status}${report.calibration.applies ? `; calibration ${report.calibration.pass ? 'pass' : 'fail'}` : ''})`);
  return fatal ? 1 : complete ? 0 : 2;
}

/** CLI: preflight without lakard/pen.dev (protocol, judge texts + leaks + C7, rubric.json, claude --version), then `runRejudge`. */
export async function rejudgeMain(argv: string[]): Promise<number> {
  const parsed = parseRejudgeArgs(argv);
  if (!parsed.ok) {
    console.error(`rejudge: ${parsed.error}\n${REJUDGE_USAGE}`);
    return 64;
  }
  const protocol = loadProtocol();
  // Only the prompts of the source round (A/B for G0 rounds): C–E texts without a snapshot are not built or checked here.
  const sourceIds = loadRejudgeSources(parsed.value.from, BENCH_ROOT, REPO_ROOT).sources.map((s) => s.prompt);
  const judgeTexts = prepareJudgeTexts(protocol, sourceIds.filter((p) => (protocol.config.promptIds as readonly string[]).includes(p)));
  let claudeVersion: string;
  try {
    claudeVersion = execFileSync('claude', ['--version'], { encoding: 'utf8' }).trim();
  } catch {
    throw new Abort('claude is not in PATH');
  }
  return runRejudge({ args: parsed.value, config: protocol.config, judgeTexts, rubric: readRubricJson(), claudeVersion, head: `${git(REPO_ROOT, ['rev-parse', 'HEAD'])}${gitPorcelain(REPO_ROOT, ['bench/src', 'packages']) ? ' (+ uncommitted changes in bench/src or packages)' : ''}` });
}
