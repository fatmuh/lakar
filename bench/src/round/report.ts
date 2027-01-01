// Round reports: `bench/round-<round>.md|json` and the score reports (`bench/score-<id>.md|json`; official rounds ≥ 2:
// `bench/round-<n>/score-<id>.md|json`). Pure rendering (snapshot tests).
import { G0_RULES } from '@lakar/schema';
import type { JudgeRepRecord, Tool } from '../judge/run.js';
import { JUDGE_CRITERIA } from '../judge/prompt.js';
import type { LakarExtra } from '../lakar/run.js';
import type { RunRecord } from '../report.js';
import type { TextEmojiCount } from './emoji.js';
import type { Reconnect } from './reconnect.js';
import {
  ADAM_FALSE_POSITIVE_FLAG,
  appealAxis,
  G1_MIN_BETTER,
  G1_MIN_PASS,
  G1_PROMPTS,
  R3_ONE_MAX,
  R3_RULES,
  R7_ONE_MAX_ERRORS,
  R7_ONE_MAX_WARNINGS,
  R7_STRUCTURAL_RULES,
  R7_TWO_MAX_WARNINGS,
  TIME_GATE_FACTOR,
  TOOL_LABEL,
  TOOLS,
  type Agg,
  type DecisionResult,
  type G0Decision,
  type G1Decision,
  type GateResult,
  type PromptScore,
  type TechnicalScores,
} from './score.js';

/** R3/R7 catalog rules (Lampiran A: LC-03/06/07/11/13/14/17/18/21) that are not in `G0_RULES` yet, derived from `G0_RULES`. */
const R3R7_RULES = ['LC-03', 'LC-06', 'LC-07', 'LC-11', 'LC-13', 'LC-14', 'LC-17', 'LC-18', 'LC-21'] as const;
export function r3r7Missing(rules: Readonly<Record<string, unknown>> = G0_RULES): string {
  const missing = R3R7_RULES.filter((r) => !(r in rules));
  if (!missing.length) return 'all catalog rules LC-03/06/07/11/13/14/17/18/21 are already in `G0_RULES`.';
  return `rules ${missing.map((r, i) => (i === 0 ? r : r.slice(3))).join('/')} are not in \`G0_RULES\` yet.`;
}

/** The round's frozen `G0_RULES` (`frozen.g0Rules`, a JSON object); missing/unreadable → the current `G0_RULES`. */
export function frozenG0Rules(g0Rules: string | undefined): Readonly<Record<string, unknown>> {
  try {
    const v: unknown = g0Rules === undefined ? undefined : JSON.parse(g0Rules);
    if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>;
  } catch {
    // fall back to the current rules
  }
  return G0_RULES;
}

export const ROUND_ID = /^(uji-[1-9]\d*|[1-9]\d*)$/;
/** An official round (story 16): a plain numeric ID. */
export const isOfficialRound = (round: string): boolean => /^[1-9]\d*$/.test(round);
/** Code paths that must be clean (empty porcelain) in an official round: product + harness. */
export const OFFICIAL_CODE_PATHS: readonly string[] = ['packages', 'tools', 'scripts', 'bench/src', 'bench/protocol', 'bench/mcp', 'bench/package.json', 'package.json', 'pnpm-lock.yaml', '.mcp.json'];
const PROVISIONAL = 'provisional, waiting for Adam to confirm';
/** Cells/lines only Adam may fill in (an agent never does). Indonesian because `adamDecisions` matches it in recorded round reports. */
export const AWAITING_ADAM = 'menunggu konfirmasi Adam';
const C4_LINE = 'C4: G1 does not start until G0 has passed and Adam has confirmed it.';
const G1_LINE = 'Only Adam makes the final G1 decision; an agent never confirms or closes G1.';

export type RoundRun = {
  key: string;
  prompt: string;
  tool: Tool;
  dir: string;
  record: RunRecord & { lakar?: LakarExtra };
  reconnect: Reconnect | undefined;
  agentEmoji: TextEmojiCount | undefined;
  lintEmoji: { lc01a: number; lc01b: number } | undefined;
  strip: { path: string; width: number; height: number; boards: number } | undefined;
  /** Earlier attempts (aborted/invalid) moved aside on --resume. */
  previous: string[];
};

export type RoundPrompt = {
  prompt: string;
  /** Path of the score report (relative to the repo, `scoreReportBase`); without the field → `bench/score-<prompt>.md` (old reports). */
  scoreReport?: string;
  baselineMedianMs: number | undefined;
  /** Median cost of the pen.dev baseline (`bench/baseline-pendev.json`), reported only. */
  baselineCostUsd?: number | undefined;
  runs: Partial<Record<Tool, RoundRun>>;
  gate: GateResult | undefined;
  sizeProblems: string[];
  score: PromptScore | undefined;
  decision: DecisionResult;
  /** pen.dev frame size problems against the binding size (`boardSizeProblems`); empty = matches. */
  pendevSizeProblems?: string[];
  /** G1 round: the pen.dev baseline file used for this prompt (the newest baseline that covers it). */
  baselineSource?: string | undefined;
  /** G1 round: mechanical R3/R7 (`technicalScores`); null = no layout_check findings. Without the field = G0 (not counted). */
  technical?: TechnicalScores | null;
};

/** Result of the photo probe before the runs (official rounds). */
export type PhotoProbe = { query: string; provider: string; fallbackReason?: string; results: number; ms: number };

/** Rubric version + sha256 of the judge text per prompt (same as `bench/rubric/rubric.json`). */
export type JudgeTextInfo = { rubricVersion: string | undefined; textSha256: Record<string, string> };

export type FrozenVersions = {
  head: string;
  /** `git status --porcelain -- packages tools .mcp.json` (story 14). */
  porcelain: string;
  /** Official round: `git status --porcelain -- <OFFICIAL_CODE_PATHS>` (must be empty). */
  porcelainCode?: string;
  /** The full `git status --porcelain` (untracked/changed plan files are allowed). */
  porcelainAll?: string;
  protocolHash: string;
  /** G0: protocolHash of `bench/baseline-pendev.json`. Absent in G1 rounds (baseline source per prompt is in `promptBaselines`). */
  baselineProtocolHash?: string;
  /** Current hash per prompt (G1). */
  promptHashes?: Record<string, string>;
  /** Baseline used per prompt (G1); null = not measured yet. */
  promptBaselines?: Record<string, { promptHash: string; source: string; date: string } | null>;
  /** Baseline version per prompt (G1). */
  baselinesByPrompt?: Record<string, { model: string | undefined; claude: string | undefined; pendevDesktop: string | undefined } | null>;
  model: string;
  claude: string;
  lakard: { version?: string; schemaVersion?: number; pid?: number; startedAt?: string; browser?: string; node?: string };
  /** Installed `playwright-core` version (packages/daemon). */
  playwright?: string;
  /** lakard fonts (`/status.fonts`) + `@fontsource/*` package versions in `packages/daemon/package.json`. */
  fonts?: { families: string[]; missing: string[]; packages: Record<string, string> };
  /** sha256 per `packages/<name>/dist`. */
  distSha?: Record<string, string>;
  /** lakard photo provider (`/status.photos`) + the probe before the runs (official rounds). */
  photos?: { provider: string; keyFile: string; probe?: PhotoProbe };
  /** Reference `bench/baseline-pendev.json` (official rounds must match it). */
  baseline?: { model: string; claude: string; pendevDesktop: string | undefined };
  icons: Record<string, string>;
  skills: Record<string, string>;
  g0Rules: string;
  checkDist: string;
  pendevDesktop: string | undefined;
  pendevMcp: string | undefined;
  judge: { model: string; argv: string; rubricVersion?: string | undefined; textSha256?: Record<string, string> };
};

export type RoundReport = {
  round: string;
  date: string;
  status: 'lengkap' | 'tidak lengkap' | 'dibatalkan';
  statusReasons: string[];
  frozen: FrozenVersions;
  wrapper: string;
  prompts: Record<string, string>;
  argv: { lakar: string; pendev: string; judge: string };
  env: { set: Record<string, string>; scrubbed: string[] };
  convention: string[];
  definitions: string[];
  penGuard: { files: number; changed: string[]; removed: string[]; added: string[] } | undefined;
  lakardActiveAfter: string | undefined;
  /** pen-desktop restart after the last pen.dev run of this invocation (the result), or why it was not done. */
  penDesktopRestart?: { ok: boolean; ms: number; detail: string } | string | undefined;
  results: RoundPrompt[];
  /** Provisional G0 decision (`decideG0`), waiting for Adam to confirm. */
  g0: { decision: G0Decision; why: string };
  /** G1 round (A–E): provisional G1 decision (`decideG1`); when present, the report renders the G1 section instead of G0. */
  g1?: { decision: G1Decision; why: string };
  /** Strips of all four runs for Adam, with their commit status. */
  pngs: { prompt: string; tool: Tool; path: string | undefined; status: string }[];
  judgeCostUsd: number;
  /** Rubric version and sha256 of the judge texts (story 17). */
  judge?: JudgeTextInfo;
  notes: string[];
};

const sec = (ms: number | undefined) => (ms === undefined ? '–' : (ms / 1000).toFixed(1));
const usd = (x: number | undefined) => (x === undefined ? '–' : `$${x.toFixed(2)}`);
const ratio = (a: number | undefined, b: number | undefined) => (a === undefined || !b ? '–' : (a / b).toFixed(2));
const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\n/g, ' ');
const num = (x: number | undefined) => (x === undefined ? '–' : Number.isInteger(x) ? String(x) : x.toFixed(1));
const aggText = (a: Agg | undefined) => (a ? `${num(a.median)} (range ${num(a.range)})${a.flag ? ' **Adam to check**' : ''}` : '–');
/** Maximum judge score = 2 × the number of judge criteria. */
export const MAX_TOTAL = 2 * JUDGE_CRITERIA.length;
export const judgeInfoLines = (j: JudgeTextInfo | undefined): string[] =>
  j
    ? [`Rubric version: ${j.rubricVersion ?? '1 (no version line)'}`, ...Object.entries(j.textSha256).map(([id, s]) => `judge text sha256 ${id}: \`${s}\``)]
    : ['Rubric version: not recorded (report from before story 17)'];
const runStatus = (r: RoundRun | undefined) => (r ? `${r.record.status}${r.record.reason ? ` (${r.record.reason})` : ''}` : 'not run');

export function renderRoundMarkdown(r: RoundReport): string {
  const L: string[] = [];
  L.push(`# Round ${r.round}: Lakar vs pen.dev`, '');
  L.push(`Status: **${r.status}**${r.statusReasons.length ? ` (${r.statusReasons.join('; ')})` : ''}. Date: ${r.date}.`, '');
  L.push(`The decisions in this report are **${PROVISIONAL}**.`, '');
  L.push('## Summary', '');
  L.push(`| Prompt | Lakar time (s) | pen.dev time (s) | Lakar/pen.dev | Lakar/baseline | Lakar cost | pen.dev cost | Lakar gate | Lakar total (max ${MAX_TOTAL}) | pen.dev total | Lakar appeal | pen.dev appeal | Decision |`);
  L.push('|---|---|---|---|---|---|---|---|---|---|---|---|---|');
  for (const p of r.results) {
    const l = p.runs.lakar?.record;
    const d = p.runs.pendev?.record;
    const tl = p.score?.tools.lakar;
    const tp = p.score?.tools.pendev;
    L.push(
      `| ${p.prompt} | ${sec(l?.wallMs)} | ${sec(d?.wallMs)} | ${ratio(l?.wallMs, d?.wallMs)} | ${ratio(l?.wallMs, p.baselineMedianMs)} | ${usd(l?.costUsd)} | ${usd(d?.costUsd)} | ${p.gate ? (p.gate.ok ? 'pass' : 'fail') : '–'} | ${num(tl?.total)} | ${num(tp?.total)} | ${num(tl && appealAxis(tl))} | ${num(tp && appealAxis(tp))} | ${p.decision.decision} (${PROVISIONAL}) |`,
    );
  }
  L.push('');
  if (r.g1) renderG1Section(L, r, r.g1);
  else {
    L.push(`## G0 decision (${PROVISIONAL})`, '');
    L.push(`G0 decision: **${r.g0.decision}** (${PROVISIONAL}). Reason: ${r.g0.why}.`, '');
    L.push('| Prompt | Decision | Reason | pen.dev baseline median time (s) | pen.dev baseline median cost |');
    L.push('|---|---|---|---|---|');
    for (const p of r.results) L.push(`| ${p.prompt} | ${p.decision.decision} | ${cell(p.decision.why)} | ${sec(p.baselineMedianMs)} | ${usd(p.baselineCostUsd)} |`);
    L.push('');
    L.push('Rules: cancelled round → "tidak dapat diputuskan" (undecided); any prompt is Kalah → "gagal" (fail); A and B are both Setara/Lebih baik → "lolos" (pass); anything else → "tidak dapat diputuskan". Cost is only reported (C8).', '');
    L.push(`- ${C4_LINE}`, '');
  }
  for (const p of r.results) {
    L.push(`## Prompt ${p.prompt}`, '');
    L.push('### Time and cost', '');
    L.push('| Tool | Status | Wall (s) | duration_ms | Cost | Turns | Tool call | Board/frame | Run |');
    L.push('|---|---|---|---|---|---|---|---|---|');
    for (const t of TOOLS) {
      const run = p.runs[t];
      const x = run?.record;
      L.push(
        `| ${TOOL_LABEL[t]} | ${cell(runStatus(run))} | ${sec(x?.wallMs)} | ${x?.durationMs ?? '–'} | ${usd(x?.costUsd)} | ${x?.numTurns ?? '–'} | ${x?.toolCalls ?? '–'} | ${x?.frames.map((f) => `${f.width}×${f.height}`).join(', ') || '–'} | ${run ? `\`${run.dir}\`` : '–'} |`,
      );
    }
    L.push('');
    L.push(`- Lakar/pen.dev ratio (this round): ${ratio(p.runs.lakar?.record.wallMs, p.runs.pendev?.record.wallMs)}`);
    L.push(`- Lakar/pen.dev baseline median ratio (${sec(p.baselineMedianMs)} s): ${ratio(p.runs.lakar?.record.wallMs, p.baselineMedianMs)}`);
    L.push(`- pen.dev this round/pen.dev baseline median ratio: ${ratio(p.runs.pendev?.record.wallMs, p.baselineMedianMs)} (a drift indicator, not a gate)`);
    for (const t of TOOLS) if (p.runs[t]?.previous.length) L.push(`- Earlier ${TOOL_LABEL[t]} attempts (not counted): ${p.runs[t]!.previous.map((x) => `\`${x}\``).join(', ')}`);
    L.push('');
    const lk = p.runs.lakar?.record.lakar;
    L.push(`### Lakar ${r.g1 ? 'G1' : 'G0'} gate (automatic)`, '');
    L.push(`- Harness layout_check: ${lk?.layout ? `gate = ${lk.layout.summary.gate}, error ${lk.layout.summary.error}, warning ${lk.layout.summary.warning} (rev ${lk.layout.rev})` : '–'}`);
    L.push(`- Board size: ${lk?.boards.length ? lk.boards.map((b) => `${b.name} ${b.width}×${b.height}`).join(', ') : '–'}${p.sizeProblems.length ? ` → ${p.sizeProblems.join('; ')}` : ' → matches'}`);
    L.push(`- Time ≤ 1.5 × baseline median: ${p.gate?.timeRatio === undefined ? '–' : `ratio ${p.gate.timeRatio.toFixed(2)}`}`);
    if (r.g1) L.push(`- Mechanical R3/R7 (final layout_check findings per rule ID): ${technicalText(p.technical)}`);
    L.push(`- Result: ${p.gate ? (p.gate.ok ? '**pass**' : `**fail** (${p.gate.reasons.join('; ')})`) : '–'}`);
    if (r.g1) L.push(`- R3/R7 rules missing from the catalog count as 0 findings: ${r3r7Missing(frozenG0Rules(r.frozen?.g0Rules))}`);
    else L.push(`- R3/R7 are not counted in G0 (epic decision): ${r3r7Missing(frozenG0Rules(r.frozen?.g0Rules))}`);
    if (lk) L.push(`- Lakar document: slug \`${lk.slug ?? '–'}\` (opened by the agent: ${lk.opened.join(', ') || '–'}), copy \`${lk.docPath ?? '–'}\``);
    L.push('');
    L.push('### Emoji', '');
    L.push('| Tool | (a) in the agent\'s tool_use input | LC-01b glyphs in the input (separate) | (b) LC-01a / LC-01b layout_check | (c) judge (median, range) |');
    L.push('|---|---|---|---|---|');
    for (const t of TOOLS) {
      const run = p.runs[t];
      const lint = t === 'lakar' ? (run?.lintEmoji ? `${run.lintEmoji.lc01a} / ${run.lintEmoji.lc01b}` : '–') : 'not linted (EULA)';
      L.push(`| ${TOOL_LABEL[t]} | ${run?.agentEmoji ? `${run.agentEmoji.emoji}${run.agentEmoji.samples.length ? ` (${run.agentEmoji.samples.join(' ')})` : ''}` : '–'} | ${run?.agentEmoji?.glyphs ?? '–'} | ${lint} | ${aggText(p.score?.tools[t].emoji)} |`);
    }
    L.push('');
    L.push('### Reconnect (reported separately, not subtracted from the time)', '');
    L.push('| Tool | Count | affected tool_use→tool_result ms | Events |');
    L.push('|---|---|---|---|');
    for (const t of TOOLS) {
      const rc = p.runs[t]?.reconnect;
      const ev = rc ? [...rc.events.map((e) => `${e.kind}: ${e.detail}`), ...rc.toolErrors.map((e) => `${e.tool} (${e.ms ?? '?'} ms): ${e.snippet}`)].join('<br>') : '';
      L.push(`| ${TOOL_LABEL[t]} | ${rc?.count ?? '–'} | ${rc?.affectedMs ?? '–'} | ${cell(ev) || '–'} |`);
    }
    L.push('');
    L.push('### Judge scores (median of 3 repetitions)', '');
    if (p.score) {
      L.push(`Valid repetitions: ${p.score.validReps} of ${p.score.reps.length}. Details and evidence: \`${p.scoreReport ?? `bench/score-${p.prompt}.md`}\`.`, '');
      L.push('| Criterion | Lakar | pen.dev |');
      L.push('|---|---|---|');
      for (const c of JUDGE_CRITERIA) L.push(`| ${c} | ${aggText(p.score.tools.lakar.criteria[c])} | ${aggText(p.score.tools.pendev.criteria[c])} |`);
      L.push(`| **Total (sum of medians, max ${MAX_TOTAL})** | **${num(p.score.tools.lakar.total)}** | **${num(p.score.tools.pendev.total)}** |`);
      L.push(`| **Appeal D = R9 + R10 (max 4)** | **${num(appealAxis(p.score.tools.lakar))}** | **${num(appealAxis(p.score.tools.pendev))}** |`);
      L.push(`| Slop (judge) | ${aggText(p.score.tools.lakar.slop)} | ${aggText(p.score.tools.pendev.slop)} |`);
    } else L.push('The judge did not run (a strip is missing for one of the tools, or the round stopped).');
    L.push('');
    if (p.pendevSizeProblems) L.push(`Binding pen.dev brief (frame size): ${p.pendevSizeProblems.length ? p.pendevSizeProblems.join('; ') : 'matches'}.`, '');
    L.push(`### Decision: **${p.decision.decision}** (${PROVISIONAL})`, '', `Reason: ${p.decision.why}.`, '');
    L.push(`Strip: ${TOOLS.map((t) => (p.runs[t]?.strip ? `\`${p.runs[t]!.strip!.path}\` (${p.runs[t]!.strip!.width}×${p.runs[t]!.strip!.height}, ${p.runs[t]!.strip!.boards} board)` : `${TOOL_LABEL[t]} –`)).join(', ')}`, '');
  }
  L.push(`Total judge cost: ${usd(r.judgeCostUsd)}.`, '');
  const gateName = r.g1 ? 'G1' : 'G0';
  const gateDecision = r.g1 ?? r.g0;
  if (gateDecision.decision !== 'lolos') {
    L.push('## Direction review', '');
    L.push(`${gateName} **${gateDecision.decision}** (${PROVISIONAL}). Facts per prompt:`, '');
    for (const p of r.results) {
      const sc = p.score?.tools;
      const ch = p.decision.checks;
      L.push(`- **${p.prompt}** — ${p.decision.decision}: ${p.decision.why}.`);
      L.push(`  - Gate: ${p.gate ? (p.gate.ok ? 'pass' : `fail (${p.gate.reasons.join('; ')})`) : '–'}.`);
      L.push(`  - Total: Lakar ${num(sc?.lakar.total)} vs pen.dev ${num(sc?.pendev.total)}; appeal: Lakar ${num(ch?.appeal.lakar)} vs pen.dev ${num(ch?.appeal.pendev)}.`);
      L.push(`  - R with Lakar 0 vs pen.dev 2: ${ch ? ch.zeroVsTwo.join(', ') || 'none' : '–'}.`);
      L.push(`  - pen.dev brief violations: ${ch ? ch.pendevBriefViolations.join('; ') || 'none' : '–'}.`);
      L.push(`  - Lakar time/baseline median ratio: ${ratio(p.runs.lakar?.record.wallMs, p.baselineMedianMs)}; Lakar/pen.dev this round: ${ratio(p.runs.lakar?.record.wallMs, p.runs.pendev?.record.wallMs)}.`);
    }
    L.push('');
    L.push(`- ${r.g1 ? G1_LINE : C4_LINE}`);
    L.push(`- Options for Adam to decide (an agent does not choose):`);
    L.push(`  1. Fix the cause, then run a new official round \`--round ${isOfficialRound(r.round) ? Number(r.round) + 1 : '<n+1>'}\` for ${r.g1 ? r.results.map((p) => p.prompt).join(', ') : 'A and B'} (a new round, not a repeat of the runs; C8).`);
    L.push('  2. Reconsider the direction of Lakar\'s own editor.');
    L.push('');
  }
  L.push('## PNGs for Adam', '');
  L.push('| Prompt | Tool | Strip | Commit status |');
  L.push('|---|---|---|---|');
  for (const x of r.pngs) L.push(`| ${x.prompt} | ${TOOL_LABEL[x.tool]} | ${x.path ? `\`${x.path}\`` : '–'} | ${cell(x.status)} |`);
  L.push('');
  L.push('## Konfirmasi Adam', '');
  L.push(`Status: **${AWAITING_ADAM}**. Only Adam fills in this section; an agent never does.`, '');
  L.push('| Prompt | Provisional decision | Criteria with range > 1 | Adam\'s decision | Score corrections |');
  L.push('|---|---|---|---|---|');
  for (const p of r.results) {
    const flagged = p.score ? JUDGE_CRITERIA.flatMap((c) => TOOLS.filter((t) => p.score!.tools[t].criteria[c].flag).map((t) => `${c} ${TOOL_LABEL[t]}`)) : [];
    L.push(`| ${p.prompt} | ${p.decision.decision} | ${flagged.join(', ') || 'none'} | ${AWAITING_ADAM} | ${AWAITING_ADAM} |`);
  }
  L.push('');
  L.push(`Final ${gateName} decision: ${AWAITING_ADAM} (provisional: ${gateDecision.decision}).`, '');
  L.push('## Frozen versions', '');
  const f = r.frozen;
  const block = (s: string) => `**not empty**:\n\n\`\`\`\n${s}\n\`\`\``;
  L.push(`- git HEAD: \`${f.head}\`; \`git status --porcelain -- packages tools .mcp.json\`: ${f.porcelain ? block(f.porcelain) : 'empty'}`);
  if (f.porcelainCode !== undefined) L.push(`- \`git status --porcelain -- ${OFFICIAL_CODE_PATHS.join(' ')}\`: ${f.porcelainCode ? block(f.porcelainCode) : 'empty'}`);
  if (f.porcelainAll !== undefined) L.push(`- \`git status --porcelain\` in full: ${f.porcelainAll ? `\n\n\`\`\`\n${f.porcelainAll}\n\`\`\`\n` : 'empty'}`);
  if (f.promptHashes) {
    L.push(`- protocolHash (info, bytes of the three protocol files): \`${f.protocolHash}\`; the baseline guard = the hash per prompt`);
    for (const [id, h] of Object.entries(f.promptHashes)) {
      const b = f.promptBaselines?.[id];
      L.push(`- prompt ${id} hash: \`${h}\` (${b ? `baseline \`${b.source}\` ${b.date}: ${b.promptHash === h ? 'same' : `**different** \`${b.promptHash}\``}` : '**baseline not measured yet**'})`);
    }
  } else L.push(`- protocolHash: \`${f.protocolHash}\` (baseline: \`${f.baselineProtocolHash}\`, ${f.protocolHash === f.baselineProtocolHash ? 'same' : '**different**'})`);
  L.push(`- Agent and judge model: \`${f.model}\`; Claude Code: ${f.claude}`);
  if (f.baseline) L.push(`- pen.dev baseline (\`bench/baseline-pendev.json\`): model \`${f.baseline.model}\`, Claude Code ${f.baseline.claude}, pen.dev desktop ${f.baseline.pendevDesktop ?? '–'}`);
  if (f.baselinesByPrompt)
    for (const [id, b] of Object.entries(f.baselinesByPrompt))
      L.push(`- pen.dev baseline ${id}${f.promptBaselines?.[id] ? ` (\`${f.promptBaselines[id]!.source}\`)` : ''}: ${b ? `model \`${b.model ?? '–'}\`, Claude Code ${b.claude ?? '–'}, pen.dev desktop ${b.pendevDesktop ?? '–'}` : 'not measured yet'}`);
  L.push(`- lakard: version ${f.lakard.version ?? '–'}, schemaVersion ${f.lakard.schemaVersion ?? '–'}, pid ${f.lakard.pid ?? '–'}, startedAt ${f.lakard.startedAt ?? '–'}, Chromium ${f.lakard.browser ?? '–'}${f.lakard.node ? `, Node ${f.lakard.node}` : ''}`);
  if (f.playwright) L.push(`- playwright-core: ${f.playwright}`);
  if (f.fonts) L.push(`- Fonts (/status): ${f.fonts.families.join(', ') || '–'}; missing: ${f.fonts.missing.length ? f.fonts.missing.join(', ') : '[]'}; packages: ${Object.entries(f.fonts.packages).map(([k, v]) => `${k} ${v}`).join(', ') || '–'}`);
  if (f.photos) {
    const pr = f.photos.probe;
    L.push(`- Photos: provider ${f.photos.provider}, key ${f.photos.keyFile}, probe ${pr ? `\`${pr.query}\` → ${pr.provider}, ${pr.results} results, ${pr.ms} ms, fallbackReason ${pr.fallbackReason ?? '–'}` : 'not run'}`);
  }
  L.push(`- Icons (/status): ${Object.entries(f.icons).map(([k, v]) => `${k} ${v}`).join(', ') || '–'}`);
  for (const [k, v] of Object.entries(f.skills)) L.push(`- skill \`${k}\` sha256 \`${v}\``);
  L.push(`- \`G0_RULES\`: \`${f.g0Rules}\``);
  L.push(`- sha256 \`packages/check/dist\`: \`${f.checkDist}\``);
  // `packages/check/dist` is already printed above (`checkDist`); do not repeat it.
  if (f.distSha) for (const [k, v] of Object.entries(f.distSha)) if (k !== 'check') L.push(`- sha256 \`packages/${k}/dist\`: \`${v}\``);
  L.push(`- pen.dev desktop: ${f.pendevDesktop ?? '–'}; MCP server: ${f.pendevMcp ?? '–'}`);
  L.push(`- Judge: model \`${f.judge.model}\`; argv \`${f.judge.argv}\``);
  for (const x of judgeInfoLines(r.judge)) L.push(`- ${x}`);
  L.push('');
  L.push('## Protokol', '');
  L.push('### Wrapper (bench/protocol/wrapper.txt, word for word)', '', '```', r.wrapper.trimEnd(), '```', '');
  for (const [id, text] of Object.entries(r.prompts)) L.push(`### Prompt ${id}`, '', '```', text, '```', '');
  L.push('### claude arguments', '', 'Lakar:', '', '```', r.argv.lakar, '```', '', 'pen.dev:', '', '```', r.argv.pendev, '```', '', 'Judge:', '', '```', r.argv.judge, '```', '');
  L.push(`claude process env (agent and judge): ${Object.entries(r.env.set).map(([k, v]) => `\`${k}=${v}\``).join(', ') || '–'}; removed from the caller's env: ${r.env.scrubbed.map((k) => `\`${k}\``).join(', ') || '–'}`, '');
  L.push('### Round conventions', '');
  for (const c of r.convention) L.push(`- ${c}`);
  L.push('');
  L.push('### Time and reconnect definitions', '');
  for (const d of r.definitions) L.push(`- ${d}`);
  L.push('');
  L.push('## Guard for existing .pen files', '');
  if (r.penGuard) {
    L.push(`- ${r.penGuard.files} \`.pen\` files hashed with md5 before the round (\`~/.pencil/documents\`, \`/root/lakar/design\`, \`/root/comprice\`, \`/opt/pen\`).`);
    L.push(`- Changed: ${r.penGuard.changed.length ? r.penGuard.changed.map((x) => `\`${x}\``).join(', ') : 'none'}; missing: ${r.penGuard.removed.length ? r.penGuard.removed.map((x) => `\`${x}\``).join(', ') : 'none'}; new: ${r.penGuard.added.length}.`);
  } else L.push('- not checked (dry-run)');
  L.push(`- \`systemctl --user is-active lakard\` after the round: ${r.lakardActiveAfter ?? '–'}`);
  if (r.penDesktopRestart !== undefined) {
    const x = r.penDesktopRestart;
    L.push(typeof x === 'string' ? `- pen-desktop restart: not done (${cell(x)}).` : `- pen-desktop restart after the last pen.dev run: **${x.ok ? 'succeeded' : 'FAILED'}**, took ${sec(x.ms)} s (${cell(x.detail)}).`);
  }
  L.push('');
  if (r.notes.length) {
    L.push('## Notes', '');
    for (const n of r.notes) L.push(`- ${n}`);
    L.push('');
  }
  return L.join('\n');
}

/** R3/R7 summary of one prompt (G1). */
export function technicalText(t: TechnicalScores | null | undefined): string {
  if (t === undefined) return '–';
  if (t === null) return 'not measured (no layout_check findings) → gate fails';
  const r3 = R3_RULES.map((x) => `${x} ${t.r3Counts[x]}`).join(', ');
  return `R3 = ${t.R3} (${r3}), R7 = ${t.R7} (${t.nonGateErrors} non-gate errors, ${t.structuralWarnings} structural warnings)${t.flags.length ? ` **${t.flags.join('; ')}**` : ''}`;
}

function renderG1Section(L: string[], r: RoundReport, g1: NonNullable<RoundReport['g1']>): void {
  L.push(`## G1 decision (${PROVISIONAL})`, '');
  L.push(`G1 decision: **${g1.decision}** (${PROVISIONAL}). Reason: ${g1.why}.`, '');
  L.push('| Prompt | Decision | Reason | Time ratio (Lakar/baseline) | Lakar emoji (a) / (b) / (c) | R3 / R7 | pen.dev baseline (s, cost, source) |');
  L.push('|---|---|---|---|---|---|---|');
  for (const p of r.results) {
    const lk = p.runs.lakar;
    const emoji = [lk?.agentEmoji?.emoji, lk?.lintEmoji ? lk.lintEmoji.lc01a + lk.lintEmoji.lc01b : undefined, p.score?.tools.lakar.emoji.median].map(num).join(' / ');
    const t = p.technical;
    const tech = t ? `${t.R3} / ${t.R7}${t.flags.length ? ` (${ADAM_FALSE_POSITIVE_FLAG})` : ''}` : t === null ? 'not measured' : '–';
    L.push(
      `| ${p.prompt} | ${p.decision.decision} | ${cell(p.decision.why)} | ${p.gate?.timeRatio === undefined ? '–' : p.gate.timeRatio.toFixed(2)} | ${emoji} | ${tech} | ${sec(p.baselineMedianMs)}, ${usd(p.baselineCostUsd)}, ${p.baselineSource ? `\`${p.baselineSource}\`` : 'not measured yet'} |`,
    );
  }
  L.push('');
  L.push(
    `Rules (Lampiran B): cancelled round → "tidak dapat diputuskan" (undecided); "lolos" (pass) when ≥ ${G1_MIN_PASS} of ${G1_PROMPTS.length} prompts (${G1_PROMPTS.join(', ')}) are Setara/Lebih baik, ≥ ${G1_MIN_BETTER} Lebih baik, and Lakar emoji (a)/(b)/(c) = 0 and the time ratio ≤ ${TIME_GATE_FACTOR} on every prompt; "gagal" (fail) when there is emoji > 0, a ratio > ${TIME_GATE_FACTOR}, or those counts can no longer be reached; anything else (a prompt that is missing or cannot be judged and could still change the result, or time/emoji not measured) → "tidak dapat diputuskan". Cost is only reported (C8).`,
    '',
  );
  L.push(
    `- The Lakar G1 gate adds mechanical R3/R7: R3 = 2 when ${R3_RULES.join(', ')} are all 0, 1 when their total is ≤ ${R3_ONE_MAX}, 0 above that; R7 = 2 when there are 0 non-gate errors and ≤ ${R7_TWO_MAX_WARNINGS} structural warnings (${R7_STRUCTURAL_RULES.join('/')}), 1 when there are ≤ ${R7_ONE_MAX_ERRORS} non-gate errors (flagged "${ADAM_FALSE_POSITIVE_FLAG}") and ≤ ${R7_ONE_MAX_WARNINGS} structural warnings, 0 otherwise. R3 = 0 or R7 = 0 → the gate fails (Kalah).`,
  );
  L.push(`- ${G1_LINE}`, '');
}

const repStatus = (r: JudgeRepRecord) =>
  `${r.status}${r.retried ? ' (1 retry)' : ''}${r.attempts.some((a) => a.problems.length) ? `: ${r.attempts.map((a, i) => `attempt ${i + 1} ${a.status}${a.problems.length ? ` [${a.problems.slice(0, 3).join('; ')}]` : ''}`).join('; ')}` : ''}`;

export function renderScoreMarkdown(round: string, p: RoundPrompt): string {
  const L: string[] = [];
  L.push(`# Judge scores for prompt ${p.prompt} (round ${round})`, '');
  L.push(`Blind LLM judge, 3 repetitions with shuffled X/Y labels. Decision **${p.decision.decision}** (${PROVISIONAL}): ${p.decision.why}.`, '');
  const s = p.score;
  if (!s) {
    L.push('The judge did not run for this prompt.', '');
    return L.join('\n');
  }
  L.push(`Valid repetitions: ${s.validReps} of ${s.reps.length}.`, '');
  const reps = [...s.reps].sort((a, b) => a.rep - b.rep);
  L.push('## Scores per criterion', '');
  L.push(`| Criterion | Tool | ${reps.map((r) => `Repetition ${r.rep}`).join(' | ')} | Median | Range | Check |`);
  L.push(`|---|---|${reps.map(() => '---|').join('')}---|---|---|`);
  for (const c of JUDGE_CRITERIA) {
    for (const t of TOOLS) {
      const a = s.tools[t].criteria[c];
      const byRep = reps.map((r) => a.evidence.find((e) => e.rep === r.rep)?.skor ?? '–');
      L.push(`| ${c} | ${TOOL_LABEL[t]} | ${byRep.join(' | ')} | ${num(a.median)} | ${num(a.range)} | ${a.flag ? '**Adam to check**' : ''} |`);
    }
  }
  L.push(`| **Total** | Lakar | ${reps.map(() => '').join(' | ')} | **${num(s.tools.lakar.total)}** | | |`);
  L.push(`| **Total** | pen.dev | ${reps.map(() => '').join(' | ')} | **${num(s.tools.pendev.total)}** | | |`);
  for (const t of TOOLS) L.push(`| **Appeal (R9 + R10)** | ${TOOL_LABEL[t]} | ${reps.map(() => '').join(' | ')} | **${num(appealAxis(s.tools[t]))}** | | |`);
  L.push('');
  L.push('## Slop and emoji according to the judge', '');
  L.push('| Tool | Slop (median, range) | Visible emoji (median, range) |');
  L.push('|---|---|---|');
  for (const t of TOOLS) L.push(`| ${TOOL_LABEL[t]} | ${aggText(s.tools[t].slop)} | ${aggText(s.tools[t].emoji)} |`);
  L.push('');
  L.push('## Evidence per repetition', '');
  for (const t of TOOLS) {
    L.push(`### ${TOOL_LABEL[t]}`, '');
    for (const c of JUDGE_CRITERIA) {
      L.push(`**${c}**`, '');
      for (const e of s.tools[t].criteria[c].evidence) L.push(`- Repetition ${e.rep} (score ${e.skor}): ${e.bukti.replace(/\n/g, ' ')}`);
      L.push('');
    }
    L.push('**Focal point (R2)**', '');
    for (const x of s.tools[t].focus) L.push(`- Repetition ${x.rep}: ${x.fokus.replace(/\n/g, ' ')}`);
    L.push('', '**Slop**', '');
    for (const x of s.tools[t].slop.items) L.push(`- Repetition ${x.rep}: ${x.butir.length ? x.butir.map((b) => b.replace(/\n/g, ' ')).join(' · ') : 'none'}`);
    L.push('');
  }
  L.push('## X/Y mapping per repetition (revealed after judging)', '');
  L.push('| Repetition | Design X | Design Y | Status | Cost |');
  L.push('|---|---|---|---|---|');
  for (const r of reps) L.push(`| ${r.rep} | ${TOOL_LABEL[r.mapping.X]} | ${TOOL_LABEL[r.mapping.Y]} | ${cell(repStatus(r))} | ${usd(r.costUsd)} |`);
  L.push('');
  return L.join('\n');
}

export function renderRoundJson(r: RoundReport): string {
  return `${JSON.stringify(r, null, 2)}\n`;
}

export function renderScoreJson(round: string, p: RoundPrompt): string {
  return `${JSON.stringify({ round, prompt: p.prompt, provisional: PROVISIONAL, decision: p.decision, score: p.score }, null, 2)}\n`;
}
