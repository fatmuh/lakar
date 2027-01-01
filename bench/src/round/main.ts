// The `round --round <uji-k|n> [--dry-run] [--resume]` command: one round of all protocol prompts (`promptIds`, A–E),
// Lakar vs pen.dev, then a blind judge 3× per prompt, then `bench/round-<round>.md|json` and the score reports (`scoreReportBase`: `bench/score-<id>` or
// `bench/round-<n>/score-<id>` for official rounds ≥ 2).
import { constants, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { G0_RULES, LAKAR_VERSION, SCHEMA_VERSION, errorMessage } from '@lakar/schema';
import { buildArgs, buildEnv, shellQuote } from '../claude-runner.js';
import { assignLabels, buildJudgeArgs, buildJudgeBlocks, EMPTY_MCP, JUDGE_REPS, runJudgeRep, type Assignment, type DesignImages, type JudgeRepRecord, type Tool } from '../judge/run.js';
import { buildJudgeText, DESIGN_MD_PATH, JUDGE_CRITERIA, judgeC7Problems, judgeLeaks } from '../judge/prompt.js';
import { readRubricJson, rubricShaProblems, type RubricJson } from '../judge/rubric.js';
import { boardSizeProblems, sizeRuleFor, LAKAR_ALLOWED_TOOLS, LAKAR_MCP_CONFIG, LAKARD_UNIT, lakarPreflightProblems, mcpServerNames, runLakar } from '../lakar/run.js';
import { LakardClient, type LakardStatus, type PhotoSearchResult } from '../lakar/lakard-client.js';
import { Abort, log, sleep, stamp } from '../log.js';
import { emptyRecord, PENDEV_ALLOWED_TOOLS, PENDEV_MCP_CONFIG, penDesktopVersion, preflight, runOne, RUNS_ROOT, type Preflight } from '../pendev/run.js';
import { encodePngRgb } from '../png/codec.js';
import { buildStrip, judgeImages } from '../png/strip.js';
import { baselineProblems, claudeSemver, loadBaselines, type BaselineEntry, type BaselineIndex } from '../baselines.js';
import { BENCH_ROOT, GOLDEN_SET_PATH, PROTOCOL_DIR, PROTOCOL_FILES, REPO_ROOT, promptHashes, renderPrompt, type PromptId, type Protocol, type ProtocolConfig } from '../protocol.js';
import type { RunRecord } from '../report.js';
import type { TimedLine } from '../stream-metrics.js';
import {
  comparePenHashes,
  git,
  gitPorcelain,
  isActive,
  md5PenFiles,
  newestMtimeMs,
  PEN_DESKTOP_RESTART_TIMEOUT_MS,
  penDesktopRestartDeps,
  penDesktopRestartStep,
  restartPenDesktopAfterSeries,
  restartUserUnit,
  sha256,
  sha256Dir,
  systemdShow,
  type PenDesktopRestart,
  type SystemdInfo,
} from '../sys.js';
import { PencilClient } from '../pendev/pencil-client.js';
import { applyLakarArchive, benchLakarSources, describeLakarArchive, planLakarArchive } from '../lakar/archive.js';
import { countAgentEmoji, countLintEmoji } from './emoji.js';
import { lakarReconnect, pendevReconnect } from './reconnect.js';
import { isOfficialRound, OFFICIAL_CODE_PATHS, renderRoundJson, renderRoundMarkdown, renderScoreJson, renderScoreMarkdown, ROUND_ID, type FrozenVersions, type JudgeTextInfo, type PhotoProbe, type RoundPrompt, type RoundReport, type RoundRun } from './report.js';
import { aggregateScores, decide, decideG0, decideG1, G1_PROMPTS, lakarGate, NO_VALID_REPS, technicalScores, type G1PromptInput } from './score.js';

/** Run order of a round: per protocol prompt, pen.dev then Lakar (A-pen.dev, A-Lakar, B-pen.dev, …). */
export function roundOrder(promptIds: readonly PromptId[]): [PromptId, Tool][] {
  return promptIds.flatMap((p): [PromptId, Tool][] => [
    [p, 'pendev'],
    [p, 'lakar'],
  ]);
}

/** G1 round (mechanical R3/R7 + `decideG1`): the protocol holds all prompts A–E. Old A/B rounds stay G0. */
export function isG1Protocol(promptIds: readonly string[]): boolean {
  return G1_PROMPTS.every((p) => promptIds.includes(p));
}
const SKILLS_DIR = join(REPO_ROOT, 'packages/skills/skills');
const MCP_SERVER_TS = join(REPO_ROOT, 'packages/mcp/src/server.ts');
const CHECK_DIST = join(REPO_ROOT, 'packages/check/dist');
const PACKAGES_DIR = join(REPO_ROOT, 'packages');
const DAEMON_PKG = join(PACKAGES_DIR, 'daemon/package.json');
const PLAYWRIGHT_PKG = join(PACKAGES_DIR, 'daemon/node_modules/playwright-core/package.json');

export { claudeSemver };

export type OfficialFreezeInput = {
  /** `git status --porcelain -- <OFFICIAL_CODE_PATHS>`. */
  porcelainCode: string;
  /** Prompts of the round (the protocol's `promptIds`). */
  promptIds: readonly string[];
  /** Current hash per prompt (`promptHashes(protocol)`). */
  promptHashes: Record<string, string>;
  model: string;
  claude: string;
  pendevDesktop: string | undefined;
  /** pen.dev baseline per prompt (`loadBaselines`): a prompt without a valid baseline = a problem. */
  baselines: BaselineIndex;
  /** lakard `/status`: startedAt, fonts, pool, schemaVersion (f), photos (g). */
  lakard: Pick<LakardStatus, 'startedAt' | 'fonts' | 'pool' | 'schemaVersion' | 'photos'> | undefined;
  /** mtime (ms) of the newest file in `packages/*\/dist`. */
  newestDistMtimeMs: number | undefined;
  /** (c) is checked only after the required restart (before the restart or in a dry-run, lakard may be older than the build). */
  checkLakardFresh: boolean;
  /** (e) current rubric version + judge text sha256, compared with `bench/rubric/rubric.json`. */
  judgeText: JudgeTextInfo;
  rubric: RubricJson | undefined;
};

/**
 * Freeze check for official rounds (pure). Any problem → Abort before any run.
 * (a) clean code, (b) per prompt: a baseline exists, and the prompt hash/model/claude/pen.dev = the baseline that covers that prompt
 * (C9: no upgrade or downgrade; a baseline without `promptHashes` = a problem),
 * (c) lakard startedAt > newest dist mtime (after the restart), (d) fonts complete and pool ready,
 * (e) judge text sha256 and rubric version = `bench/rubric/rubric.json` (tracked snapshot),
 * (f) lakard `schemaVersion` = bench `SCHEMA_VERSION`, (g) lakard photo provider = `unsplash` (Unsplash key installed, Adam's decision in plan 1.24).
 */
export function officialFreezeProblems(i: OfficialFreezeInput): string[] {
  const out: string[] = [];
  if (i.porcelainCode) out.push(`code is not frozen: git status --porcelain -- ${OFFICIAL_CODE_PATHS.join(' ')} is not empty:\n${i.porcelainCode}`);
  out.push(...baselineProblems(i.baselines, { promptHashes: i.promptHashes, model: i.model, claude: i.claude, pendevDesktop: i.pendevDesktop ?? null }, i.promptIds));
  if (!i.lakard) out.push('could not read lakard /status');
  else {
    if (i.checkLakardFresh) {
      const started = Date.parse(i.lakard.startedAt);
      if (i.newestDistMtimeMs === undefined) out.push('packages/*/dist does not exist: the build has not run');
      else if (!(started > i.newestDistMtimeMs))
        out.push(`lakard is stale: startedAt ${i.lakard.startedAt} is not newer than the newest dist file ${new Date(i.newestDistMtimeMs).toISOString()}`);
    }
    if (!i.lakard.fonts) out.push('no fonts in /status');
    else if (i.lakard.fonts.missing.length) out.push(`missing fonts: ${i.lakard.fonts.missing.join(', ')}`);
    if (!((i.lakard.pool?.ready ?? 0) >= 1)) out.push(`render pool is not ready (ready=${i.lakard.pool?.ready ?? '?'})`);
    if (i.lakard.schemaVersion !== SCHEMA_VERSION) out.push(`lakard schemaVersion ${i.lakard.schemaVersion ?? '(none)'} ≠ ${SCHEMA_VERSION} (bench)`);
    if (i.lakard.photos?.provider !== EXPECTED_PHOTO_PROVIDER)
      out.push(`lakard photo provider ${i.lakard.photos?.provider ?? '(not in /status)'} ≠ ${EXPECTED_PHOTO_PROVIDER} (Adam's decision in plan 1.24: Unsplash key installed)`);
  }
  out.push(...rubricShaProblems({ version: i.judgeText.rubricVersion, sha: i.judgeText.textSha256 }, i.rubric).map((p) => `judge rubric: ${p}`));
  return out;
}

/** The photo provider that must be active in official rounds (g). */
export const EXPECTED_PHOTO_PROVIDER = 'unsplash';
/** Photo rate limit probe before paid runs: a neutral query (unrelated to prompts A/B). */
export const PHOTO_PROBE = { query: 'mountain lake landscape', limit: 3, preview: true } as const;

/**
 * Problems in the photo probe result (pure). Passes when the provider is `unsplash`, there is ≥ 1 result, and `fallbackReason` does not
 * start with `unsplash-`. Error → a problem. No automatic retry (plan 1.18, provider from plan 1.24).
 */
export function photoProbeProblems(r: { res: PhotoSearchResult } | { error: string }): string[] {
  if ('error' in r) return [`photo probe failed: ${r.error}`];
  const out: string[] = [];
  const { res } = r;
  if (res.provider !== EXPECTED_PHOTO_PROVIDER) out.push(`photo probe: provider ${res.provider} ≠ ${EXPECTED_PHOTO_PROVIDER}${res.fallbackReason ? ` (fallbackReason ${res.fallbackReason})` : ''}`);
  else if (res.fallbackReason?.startsWith(`${EXPECTED_PHOTO_PROVIDER}-`)) out.push(`photo probe: fallbackReason ${res.fallbackReason}`);
  if (!res.results.length) out.push('photo probe: 0 results');
  return out;
}

/** Start of the score report path (relative to the repo): official rounds ≥ 2 → `bench/round-<n>/score-`; round 1 and trial rounds (uji) → `bench/score-`. */
export function scoreReportBase(round: string): string {
  return isOfficialRound(round) && Number(round) >= 2 ? `bench/round-${round}/score-` : 'bench/score-';
}

/** Existing `packages/<name>/dist` dirs (sorted by name). */
export function distDirs(): [string, string][] {
  return readdirSync(PACKAGES_DIR)
    .sort()
    .map((n) => [n, join(PACKAGES_DIR, n, 'dist')] as [string, string])
    .filter(([, d]) => existsSync(d));
}

export function newestDistMtime(): number | undefined {
  const ms = distDirs().map(([, d]) => newestMtimeMs(d)).filter((x): x is number => x !== undefined);
  return ms.length ? Math.max(...ms) : undefined;
}

/**
 * Copy a Lakar strip to `bench/round-<n>/` exclusively: the target exists with the same contents → skipped (resume);
 * different contents → error (never overwrites).
 */
export function copyPngExclusive(src: string, dest: string): 'copied' | 'identical' {
  if (existsSync(dest)) {
    if (sha256(readFileSync(dest)) === sha256(readFileSync(src))) return 'identical';
    throw new Error(`${dest} already exists with different contents; not overwritten`);
  }
  mkdirSync(join(dest, '..'), { recursive: true });
  copyFileSync(src, dest, constants.COPYFILE_EXCL);
  return 'copied';
}

export type RoundArgs = { round: string; dryRun: boolean; resume: boolean };

/** CLI arguments (pure). `undefined` + a message = wrong usage (exit 64). */
export function parseRoundArgs(args: readonly string[]): { ok: true; value: RoundArgs } | { ok: false; error: string } {
  let round: string | undefined;
  let dryRun = false;
  let resume = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === '--') continue; // `pnpm bench:round -- --round …` passes `--` through as is
    if (a === '--round') round = args[++i];
    else if (a.startsWith('--round=')) round = a.slice('--round='.length);
    else if (a === '--dry-run') dryRun = true;
    else if (a === '--resume') resume = true;
    else return { ok: false, error: `unknown argument: ${a}` };
  }
  if (round === undefined) return { ok: false, error: '--round is required (uji-<k> for a trial round, a number for an official round)' };
  if (!ROUND_ID.test(round)) return { ok: false, error: `round ID ${JSON.stringify(round)} does not match ${ROUND_ID.source}` };
  return { ok: true, value: { round, dryRun, resume } };
}

/**
 * Guards at the start of a round (pure): the round md exists without --resume → 64; baseline problems per prompt (not measured yet,
 * prompt hash ≠ baseline, file without `promptHashes`) → 1 for every non-dry-run round (a dry-run only prints them).
 */
export function roundStartProblem(i: { mdExists: boolean; resume: boolean; dryRun: boolean; baselineProblems?: readonly string[] }): { exitCode: 64 | 1; message: string } | undefined {
  if (i.mdExists && !i.resume && !i.dryRun) return { exitCode: 64, message: 'the round md already exists; use --resume to continue this round' };
  if (!i.dryRun && i.baselineProblems?.length)
    return { exitCode: 1, message: `invalid pen.dev baseline per prompt (pendev-baseline is needed for these prompts):\n  ${i.baselineProblems.join('\n  ')}` };
  return undefined;
}

/** Final status of a round (pure): fatal (run/judge invalid/aborted) or existing .pen files changed/missing → dibatalkan (cancelled, exit 1). */
export function roundOutcome(i: {
  fatal: string | undefined;
  pen: { changed: string[]; removed: string[] };
  allRuns: boolean;
  /** Every prompt that can be judged (both runs have a strip) has complete judge repetitions. Prompts without a strip are decided without the judge. */
  allReps: boolean;
  /** Runs whose PNG ≠ the board/frame size (not at scale 1) → exit 3, as in the baseline series. */
  pngScaleMismatch?: string[];
}): { status: RoundReport['status']; reasons: string[]; exitCode: number } {
  const reasons: string[] = [];
  if (i.fatal) reasons.push(`stopped: ${i.fatal}`);
  if (i.pen.changed.length || i.pen.removed.length) reasons.push(`existing .pen files changed/missing: ${[...i.pen.changed, ...i.pen.removed].join(', ')}`);
  if (reasons.length) return { status: 'dibatalkan', reasons, exitCode: 1 };
  const mm = i.pngScaleMismatch ?? [];
  const mmReason = mm.length ? [`png_scale_mismatch: ${mm.join(', ')}`] : [];
  if (i.allRuns && i.allReps) return { status: 'lengkap', reasons: mmReason, exitCode: mm.length ? 3 : 0 };
  return { status: 'tidak lengkap', reasons: ['runs or judge repetitions are incomplete', ...mmReason], exitCode: 2 };
}

/**
 * Stored runs that are used as is (C8): `success`/`failed`, and `invalid` because of `dokumen lama` (an old document; the stored
 * reason text) — the agent already did all its work, so it is not repeated to pick a result. Only setup failures before the agent worked
 * (`aborted`, invalid init) may run again through `--resume`.
 */
export function isFinalRun(rec: Pick<RunRecord, 'status' | 'reason'>): boolean {
  return rec.status === 'success' || rec.status === 'failed' || (rec.status === 'invalid' && /^dokumen lama/.test(rec.reason ?? ''));
}

/** The round's `.pen` md5 baseline: the earliest `pen-before-*.json` snapshot (stamped names, sorted), or `current`. */
export function penBaseline(files: readonly string[], read: (f: string) => Record<string, string>, current: Record<string, string>): { baseline: Record<string, string>; from: string | undefined } {
  const first = [...files].filter((f) => /^pen-before-.*\.json$/.test(f)).sort()[0];
  return first ? { baseline: read(first), from: first } : { baseline: current, from: undefined };
}

/** Texts that must not contain judge phrases (C7): protocol, skills, MCP server, rendered agent prompts. */
export function c7Targets(protocol: Protocol): { name: string; text: string }[] {
  const out: { name: string; text: string }[] = [];
  for (const f of PROTOCOL_FILES) out.push({ name: `bench/protocol/${f}`, text: readFileSync(join(PROTOCOL_DIR, f), 'utf8') });
  if (existsSync(SKILLS_DIR)) for (const f of readdirSync(SKILLS_DIR).filter((x) => x.endsWith('.md')).sort()) out.push({ name: `packages/skills/skills/${f}`, text: readFileSync(join(SKILLS_DIR, f), 'utf8') });
  out.push({ name: 'packages/mcp/src/server.ts', text: readFileSync(MCP_SERVER_TS, 'utf8') });
  // `prompt agen` is asserted by tests/judge-c7.test.ts.
  for (const id of protocol.config.promptIds) out.push({ name: `prompt agen ${id} (hasil render)`, text: renderPrompt(id, protocol) });
  return out;
}

export type JudgeTexts = Record<string, { text: string; secret: string; sha256: string; rubricVersion: string | undefined }>;

/** Rubric version + sha256 per prompt from the prepared judge texts. */
export function judgeTextInfo(texts: JudgeTexts): JudgeTextInfo {
  const versions = [...new Set(Object.values(texts).map((t) => t.rubricVersion))];
  return { rubricVersion: versions[0], textSha256: Object.fromEntries(Object.entries(texts).map(([id, t]) => [id, t.sha256])) };
}

/** Judge text per prompt (default: all `promptIds`) + the leak and C7 guards. Failure → Abort before anything is spawned. */
export function prepareJudgeTexts(protocol: Protocol, ids: readonly string[] = protocol.config.promptIds): JudgeTexts {
  if (!existsSync(DESIGN_MD_PATH)) throw new Abort(`DESIGN.md does not exist (${DESIGN_MD_PATH}); the judge text cannot be built`);
  if (!existsSync(GOLDEN_SET_PATH)) throw new Abort(`golden-set.md does not exist (${GOLDEN_SET_PATH})`);
  const design = readFileSync(DESIGN_MD_PATH, 'utf8');
  const golden = readFileSync(GOLDEN_SET_PATH, 'utf8');
  const out: JudgeTexts = {};
  const targets = c7Targets(protocol);
  for (const id of ids as readonly PromptId[]) {
    const t = buildJudgeText(design, golden, id, protocol.prompts[id]);
    const leaks = judgeLeaks(t.text);
    if (leaks.length) throw new Abort(`judge text ${id} leaks: ${leaks.join('; ')}`);
    const c7 = judgeC7Problems(t.secret, targets);
    if (c7.length) throw new Abort(`judge C7 ${id} failed:\n  ${c7.join('\n  ')}`);
    out[id] = { ...t, sha256: sha256(t.text) };
  }
  return out;
}

/** Transcript + timestamps from the run dir (stream.jsonl + timing.json). */
export function loadTimedLines(dir: string): TimedLine[] {
  const sf = join(dir, 'stream.jsonl');
  const tf = join(dir, 'timing.json');
  if (!existsSync(sf) || !existsSync(tf)) return [];
  const raw = readFileSync(sf, 'utf8').split('\n');
  if (raw.at(-1) === '') raw.pop();
  const timing = JSON.parse(readFileSync(tf, 'utf8')).lines as { i: number; t: number }[];
  return raw.map((line, i) => ({ t: timing[i]?.t ?? 0, line: line.replace(/\r$/, '') }));
}

/** Prompt list for text: "A and B", "A, B, C, D, and E". */
export function promptList(ids: readonly string[]): string {
  return ids.length <= 2 ? ids.join(' and ') : `${ids.slice(0, -1).join(', ')}, and ${ids.at(-1)}`;
}

/** Round conventions (written in the report); the order and freeze lines are derived from the protocol prompts. */
export function conventionFor(promptIds: readonly PromptId[]): string[] {
  const order = roundOrder(promptIds)
    .map(([p, t]) => `${p}-${t === 'pendev' ? 'pen.dev' : 'Lakar'}`)
    .join(', ');
  return [
    'Round IDs are checked with `^(uji-[1-9]\\d*|[1-9]\\d*)$`: `uji-<k>` = a trial round, a plain number = an official round (story 16).',
    `One round = ${promptList(promptIds)}, run order ${order}, then the judge 3× per prompt. One run per tool per prompt; runs are not repeated to pick a result (C8).`,
    ...CONVENTION_REST,
    ...(isG1Protocol(promptIds)
      ? [
          'pen.dev baseline per prompt (`bench/baseline-pendev.json` + `bench/baseline-pendev-<IDS>-<date>.json`, the newest baseline per prompt wins): the hash per prompt (wrapper + config without `promptIds` + prompt text) must be the same for every non-dry-run round; a prompt without a baseline = abort before any run.',
          'G1 rounds (A–E): the Lakar gate adds mechanical R3/R7 from the final layout_check findings per rule ID (R3 = 0 or R7 = 0 → the gate fails); the round decision is `decideG1`.',
        ]
      : []),
  ];
}

const CONVENTION_REST = [
  'A round whose md already exists is refused without `--resume`. `--resume` reuses `success`/`failed` runs and finished judge repetitions; `aborted`/`invalid` runs (setup failures) are moved to `<key>.prev-<stamp>`, run again, and are listed as earlier attempts.',
  'Before the runs, Lakar documents that agents created or opened in other bench rounds (`run.json` → `lakar.slug`/`lakar.opened`; interrupted runs without `run.json` through `docs-before.json` + `lakar-docs.jsonl`/`stream.jsonl`; slugs in that run\'s `docs-before.json` do not count) are moved from the lakard dataDir to `bench/runs/lakar-archive/<round>-<stamp>/`, then lakard is restarted (it keeps copies of documents in memory), so the slugs an agent picks do not clash (`dokumen lama`). Non-bench documents are not touched; the wrapper and prompts do not change.',
  'The frozen versions are recorded once at the start of the round (`frozen.json`); `--resume` uses them and reports the differences.',
  'Artifacts in `bench/runs/rounds/<round>/` (gitignored): a run dir per `<prompt>-<tool>`, the strip `<prompt>-<tool>.png`, and `judge/<prompt>/rep-<k>/` (X/Y mapping, judge transcript).',
  'Official rounds (numeric ID) are strictly frozen before the runs: `git status --porcelain` of the product + harness code is empty; per prompt, the prompt hash, model, Claude Code and pen.dev desktop = the pen.dev baseline that covers that prompt; lakard is always restarted and `startedAt` must be newer than the newest `packages/*/dist` file; fonts complete and pool ready; judge text sha256 = `bench/rubric/rubric.json`; lakard `schemaVersion` = bench; photo provider `unsplash`. After lakard restarts, one `POST /photos/search` probe (neutral query, no automatic retry) must be answered by Unsplash with ≥ 1 result; failure → abort before `frozen.json` and the runs. Lakar strips are copied to `bench/round-<n>/` (tracked); pen.dev strips and `.pen` files stay local in `bench/runs/` (EULA). Official rounds ≥ 2 write scores to `bench/round-<n>/score-<prompt>.md|json`; round 1 and trial rounds to `bench/score-<prompt>.md|json`.',
];

const DEFINITIONS = [
  'Time (AD-13): `wall` = monotonic timestamp when the `result` event line arrives − timestamp of the first stdout event, the same for both tools. The tool_use/tool_result offsets and spawn → first event are diagnostics only.',
  'The time gate uses the pen.dev baseline median of that prompt (the newest baseline that covers it, `bench/baseline-pendev*.json`): Lakar ≤ 1.5 × baseline median. The Lakar/pen.dev ratio of this round is only reported.',
  'Harness work after `result` is outside the time: pen.dev `save` + copying the `.pen` + Export `{scale:1}`; Lakar\'s own HTTP session → `/docs/open` → `/boards` → `/layout-check` → `/export {scale:1}` per board. An agent that calls save/export itself has that time counted (the normal flow of the tool).',
  'Lakar reconnects: lakard restarted (pid/startedAt/systemd user `NRestarts` changed), the Chromium page was created again (`pool.recreated` went up), or a tool_result with `is_error` contains `RENDER_FAILED`, `VERSION_MISMATCH`, "lakard tidak menjawab", or a broken transport pattern. pen.dev reconnects: pen-desktop `NRestarts`/`ActiveEnterTimestamp` changed, or a tool_result with `is_error` matches a broken transport pattern (not connected, disconnect, connection closed, ECONNREFUSED/ECONNRESET/EPIPE, socket hang up, MCP error -32000). Ordinary snippet errors are not reconnects. Reported separately, not subtracted from the time.',
  'Emoji: (a) in the string values of the agent\'s tool_use input (Emoji_Presentation, or pictographic + VS16; © ® ™ excluded; LC-01b glyphs counted separately), (b) LC-01a/LC-01b layout_check findings (Lakar only; pen.dev is not linted, EULA), (c) emoji visible to the judge (median).',
  'PNG normalisation: top-level boards/frames (document order) are composited on #808080, stacked vertically 48 px apart on #808080, and encoded again as RGB with only IHDR/IDAT/IEND. The judge gets full-width tiles (height ≤ 1000 for widths > 600, ≤ 1568 for narrower ones) + one overview with its long side ≤ 1568.',
  'Judge: `claude -p --input-format stream-json` without tools/MCP (init must have `tools=[]`, `mcp_servers=[]`), one message with the judge text + neutrally labelled images; X/Y labels are shuffled per repetition with `crypto` and both assignments must appear. The JSON answer is validated strictly; invalid → 1 retry, then `failed`.',
];

/** Frozen version fields compared on `--resume` (the date and the lakard pid/startedAt may differ because of a restart). */
export function frozenDrift(first: FrozenVersions, now: FrozenVersions): string[] {
  const pick = (f: FrozenVersions) => ({
    head: f.head,
    porcelain: f.porcelain,
    protocolHash: f.protocolHash,
    promptHashes: JSON.stringify(f.promptHashes),
    model: f.model,
    claude: f.claude,
    lakard: `${f.lakard.version}/${f.lakard.schemaVersion}/${f.lakard.browser ?? ''}`,
    icons: JSON.stringify(f.icons),
    skills: JSON.stringify(f.skills),
    g0Rules: f.g0Rules,
    checkDist: f.checkDist,
    pendevDesktop: f.pendevDesktop,
    judge: JSON.stringify(f.judge),
    porcelainCode: f.porcelainCode,
    lakardNode: f.lakard.node,
    playwright: f.playwright,
    fonts: JSON.stringify(f.fonts),
    distSha: JSON.stringify(f.distSha),
    photos: f.photos?.provider,
  });
  const a = pick(first);
  const b = pick(now);
  return (Object.keys(a) as (keyof typeof a)[]).filter((k) => a[k] !== b[k]).map((k) => `${k}: ${a[k] || '(empty)'} → ${b[k] || '(empty)'}`);
}

/**
 * Run status when the harness throws (C8): if claude already ran (a transcript exists), the run is final as `failed`,
 * not `aborted`, which may be repeated through `--resume`.
 */
export function harnessErrorStatus(agentRan: boolean): 'failed' | 'aborted' {
  return agentRan ? 'failed' : 'aborted';
}

/** Wait for lakard to come back after a restart: a new pid and a ready render pool (≤ 90 s). */
export async function waitLakard(client: LakardClient, oldPid: number, timeoutMs = 90_000): Promise<LakardStatus> {
  const until = Date.now() + timeoutMs;
  let last = 'no answer yet';
  while (Date.now() < until) {
    try {
      const st = await client.status();
      if (st.pid !== oldPid && (st.pool?.ready ?? 0) >= 1) return st;
      last = `pid ${st.pid}, pool ready ${st.pool?.ready ?? '?'}`;
    } catch (e) {
      last = errorMessage(e);
    }
    await sleep(500);
  }
  throw new Abort(`lakard is not ready ${timeoutMs / 1000} s after the restart (${last})`);
}

export function runRecordPath(dir: string): string {
  return join(dir, 'run.json');
}

export type StoredRun = RunRecord & { lakar?: RoundRun['record']['lakar']; pendevSystemd?: { before: SystemdInfo; after: SystemdInfo } };

/** Build a RoundRun from the run dir (also used on --resume). */
export function roundRunFrom(roundDir: string, key: string, prompt: string, tool: Tool, rec: StoredRun, previous: string[]): RoundRun {
  const dir = join(roundDir, key);
  const lines = loadTimedLines(dir);
  const lakar = rec.lakar;
  return {
    key,
    prompt,
    tool,
    dir: relative(REPO_ROOT, dir),
    record: rec,
    reconnect: lines.length || lakar || rec.pendevSystemd
      ? tool === 'lakar'
        ? lakarReconnect(lakar?.daemonBefore, lakar?.daemonAfter, lines)
        : pendevReconnect(rec.pendevSystemd?.before, rec.pendevSystemd?.after, lines)
      : undefined,
    agentEmoji: lines.length ? countAgentEmoji(lines) : undefined,
    lintEmoji: lakar?.layout ? countLintEmoji(lakar.layout.findings) : undefined,
    strip: undefined,
    previous,
  };
}

/** PNG strip from the run's frames/boards (document order). Written to `<roundDir>/<key>.png`. */
export function writeStrip(roundDir: string, run: RoundRun): DesignImages | undefined {
  const pngs = run.record.frames.flatMap((f) => (f.png ? [join(REPO_ROOT, f.png)] : []));
  if (!pngs.length || pngs.length !== run.record.frames.length) return undefined;
  const strip = buildStrip(pngs.map((p) => readFileSync(p)));
  const path = join(roundDir, `${run.key}.png`);
  writeFileSync(path, encodePngRgb(strip));
  run.strip = { path: relative(REPO_ROOT, path), width: strip.width, height: strip.height, boards: pngs.length };
  return judgeImages(strip);
}

/** Predicate for reusing stored judge repetitions in `round` (`--resume`): all except `invalid`. */
export const ROUND_JUDGE_REUSE = (old: JudgeRepRecord): boolean => old.status !== 'invalid';

/**
 * Stored `judge/<P>/judge-text.md` files in the round dir whose contents differ from the current judge text (e.g. the rubric moved to a
 * new version since the round started). Pure (read only); paths relative to `roundDir`.
 */
export function staleJudgeTexts(roundDir: string, judgeTexts: Readonly<Record<string, { text: string }>>): string[] {
  return Object.entries(judgeTexts)
    .map(([p, t]) => ({ rel: join('judge', p, 'judge-text.md'), text: t.text }))
    .filter(({ rel, text }) => existsSync(join(roundDir, rel)) && readFileSync(join(roundDir, rel), 'utf8') !== text)
    .map(({ rel }) => rel);
}

/**
 * Write the judge text to `<jdir>/judge-text.md` (exclusively): missing → written; identical → skipped (resume);
 * different → error (the judge text changed in the middle of a round).
 */
export function writeJudgeTextExclusive(jdir: string, text: string): 'written' | 'identical' {
  const f = join(jdir, 'judge-text.md');
  mkdirSync(jdir, { recursive: true });
  if (existsSync(f)) {
    if (readFileSync(f, 'utf8') === text) return 'identical';
    throw new Error(`${relative(REPO_ROOT, f)} already exists with different contents (the judge text changed since the start); not overwritten`);
  }
  writeFileSync(f, text, { flag: 'wx' });
  return 'written';
}

export type JudgePromptInput = {
  prompt: string;
  /** Judge dir of this prompt (`…/judge/<P>`). */
  jdir: string;
  text: string;
  images: Record<Tool, DesignImages>;
  emptyMcpConfig: string;
  config: ProtocolConfig;
  forbiddenCwdRoot: string;
  /** Stored repetitions to reuse; the rest are moved to `rep-<k>.prev-<stamp>` and run again. */
  reuse: (r: JudgeRepRecord) => boolean;
  /** For tests: a program that stands in for `claude`. */
  command?: string;
  prefixArgs?: string[];
};

/**
 * Blind judge 3× for one prompt (used by `round` and `rejudge`): the judge text is copied to `judge-text.md`, the X/Y assignments
 * shuffled with `crypto` are stored once (`assignments.json`), then the repetitions run or are reused. An `invalid` repetition → stop.
 */
export async function judgePrompt(i: JudgePromptInput): Promise<{ reps: JudgeRepRecord[]; fatal: string | undefined }> {
  writeJudgeTextExclusive(i.jdir, i.text);
  const assignFile = join(i.jdir, 'assignments.json');
  let assignments: Assignment[];
  if (existsSync(assignFile)) assignments = JSON.parse(readFileSync(assignFile, 'utf8'));
  else {
    assignments = assignLabels(JUDGE_REPS);
    writeFileSync(assignFile, `${JSON.stringify(assignments, null, 1)}\n`, { flag: 'wx' });
  }
  const reps: JudgeRepRecord[] = [];
  for (let k = 1; k <= JUDGE_REPS; k++) {
    const repDir = join(i.jdir, `rep-${k}`);
    const repFile = join(repDir, 'rep.json');
    if (existsSync(repFile)) {
      const old = JSON.parse(readFileSync(repFile, 'utf8')) as JudgeRepRecord;
      // An `ok` repetition from an old rubric (missing criteria, e.g. no R9/R10) is not reused: it runs again with the current text.
      const coversCriteria = old.status !== 'ok' || (['X', 'Y'] as const).every((l) => JUDGE_CRITERIA.every((c) => old.verdict?.[l]?.[c] !== undefined));
      if (i.reuse(old) && coversCriteria) {
        reps.push(old);
        continue;
      }
      renameSync(repDir, `${repDir}.prev-${stamp()}`);
    } else if (existsSync(repDir)) renameSync(repDir, `${repDir}.prev-${stamp()}`);
    const mapping = assignments[k - 1]!;
    const blocks = buildJudgeBlocks(i.text, { X: i.images[mapping.X], Y: i.images[mapping.Y] });
    log(`judge ${i.prompt} repetition ${k}: start`);
    const rep = await runJudgeRep({
      prompt: i.prompt,
      rep: k,
      mapping,
      blocks,
      dir: repDir,
      emptyMcpConfig: i.emptyMcpConfig,
      config: i.config,
      forbiddenCwdRoot: i.forbiddenCwdRoot,
      ...(i.command ? { command: i.command } : {}),
      ...(i.prefixArgs ? { prefixArgs: i.prefixArgs } : {}),
    });
    log(`judge ${i.prompt} repetition ${k}: ${rep.status}${rep.retried ? ' (retried 1×)' : ''}, $${rep.costUsd.toFixed(3)}`);
    reps.push(rep);
    if (rep.status === 'invalid') return { reps, fatal: `judge ${i.prompt} repetition ${k} invalid: ${rep.attempts.at(-1)?.problems.join('; ')}` };
  }
  return { reps, fatal: undefined };
}

/**
 * Photo rate limit probe (official rounds, not dry-run): one `POST /photos/search` through a new `LakardClient` session.
 * A problem → Abort (no automatic retry; a manual retry is only allowed before the runs, plan 1.21).
 */
export async function runPhotoProbe(client = new LakardClient()): Promise<PhotoProbe> {
  const t0 = Date.now();
  let r: { res: PhotoSearchResult } | { error: string };
  try {
    await client.createSession(LAKAR_VERSION, SCHEMA_VERSION);
    r = { res: await client.photoSearch({ ...PHOTO_PROBE }) };
  } catch (e) {
    r = { error: errorMessage(e) };
  }
  const ms = Date.now() - t0;
  const problems = photoProbeProblems(r);
  if (problems.length) throw new Abort(`the photo probe before the runs failed (${ms} ms; no automatic retry, nothing has run yet): ${problems.join('; ')}`);
  const res = (r as { res: PhotoSearchResult }).res;
  return { query: PHOTO_PROBE.query, provider: res.provider, ...(res.fallbackReason ? { fallbackReason: res.fallbackReason } : {}), results: res.results.length, ms };
}

/** `decideG1` input per prompt from the round results (pure): decision, gate time ratio, Lakar emoji (a)/(b)/(c). */
export function g1Input(p: RoundPrompt): G1PromptInput {
  const lakar = p.runs.lakar;
  return {
    prompt: p.prompt,
    decision: p.decision,
    timeRatio: p.gate?.timeRatio,
    emoji: {
      agent: lakar?.agentEmoji?.emoji,
      lint: lakar?.lintEmoji ? lakar.lintEmoji.lc01a + lakar.lintEmoji.lc01b : undefined,
      judge: p.score?.tools.lakar.emoji.median,
    },
  };
}

export async function roundMain(argv: string[]): Promise<number> {
  const parsed = parseRoundArgs(argv);
  if (!parsed.ok) {
    console.error(`round: ${parsed.error}\nusage: node bench/dist/cli.js round --round <uji-k|n> [--dry-run] [--resume]`);
    return 64;
  }
  const { round, dryRun, resume } = parsed.value;
  const mdPath = join(BENCH_ROOT, `round-${round}.md`);
  const early = roundStartProblem({ mdExists: existsSync(mdPath), resume, dryRun });
  if (early) {
    console.error(`round: ${relative(REPO_ROOT, mdPath)}: ${early.message}`);
    return early.exitCode;
  }

  // ---------- combined preflight ----------
  const pre: Preflight = preflight();
  const { protocol } = pre;
  const cfg = protocol.config;
  const g1 = isG1Protocol(cfg.promptIds);
  const hashes = promptHashes(protocol);
  const baselines = loadBaselines();
  const baseOf = (p: string): BaselineEntry | undefined => baselines.byPrompt[p];
  const startBaselineProblems = baselineProblems(baselines, { promptHashes: hashes }, cfg.promptIds);
  const hashProblem = roundStartProblem({ mdExists: false, resume, dryRun, baselineProblems: startBaselineProblems });
  if (hashProblem) throw new Abort(hashProblem.message);
  log(startBaselineProblems.length ? `baseline per prompt: ${startBaselineProblems.join('; ')} (dry-run: only printed)` : `hash per prompt = baseline (${cfg.promptIds.join(', ')})`);
  const client = new LakardClient();
  let status: LakardStatus | undefined;
  try {
    status = await client.status();
  } catch (e) {
    throw new Abort(`lakard: ${errorMessage(e)}`);
  }
  const lp = lakarPreflightProblems(status, mcpServerNames());
  if (lp.length) throw new Abort(`Lakar preflight: ${lp.join('; ')}`);
  log(`lakard ${status.version} (schema ${status.schemaVersion}), pool ready ${status.pool?.ready}; .mcp.json = [lakar]`);
  const judgeTexts = prepareJudgeTexts(protocol);
  const judgeInfo = judgeTextInfo(judgeTexts);
  const rubric = readRubricJson();
  const roundDir = join(RUNS_ROOT, 'rounds', round);
  const stale = staleJudgeTexts(roundDir, judgeTexts);
  const staleMessage = stale.length
    ? `the judge text differs from the one stored in round ${round} (${stale.map((f) => relative(REPO_ROOT, join(roundDir, f))).join(', ')}): the old judge repetitions cannot continue with this text; start a new round, or judge the strips of this round again with \`rejudge --from ${round} --label <label>\``
    : undefined;
  log('judge texts: no tool names or paths; judge C7 passes (protocol, skills, MCP server, agent prompts)');
  log(`judge rubric: version ${judgeInfo.rubricVersion ?? '1 (no version line)'}; ${Object.entries(judgeInfo.textSha256).map(([id, x]) => `sha256 ${id} ${x.slice(0, 12)}…`).join(', ')}`);
  const head = git(REPO_ROOT, ['rev-parse', 'HEAD']);
  const porcelain = gitPorcelain(REPO_ROOT, ['packages', 'tools', '.mcp.json']);
  const official = isOfficialRound(round);
  const porcelainCode = official ? gitPorcelain(REPO_ROOT, OFFICIAL_CODE_PATHS) : undefined;
  const porcelainAll = official ? gitPorcelain(REPO_ROOT) : undefined;
  const freezeInput = (st: LakardStatus, checkLakardFresh: boolean): OfficialFreezeInput => ({
    porcelainCode: porcelainCode ?? '',
    promptIds: cfg.promptIds,
    promptHashes: hashes,
    model: protocol.config.model,
    claude: pre.claudeVersion,
    pendevDesktop: penDesktopVersion(),
    baselines,
    lakard: st,
    newestDistMtimeMs: newestDistMtime(),
    checkLakardFresh,
    judgeText: judgeInfo,
    rubric,
  });

  const emptyMcpPath = join(RUNS_ROOT, 'rounds', round, 'judge', 'mcp-empty.json');
  const argvFor = (mcp: string, allowed: string, prompt = '<rendered prompt>') => shellQuote(['claude', ...buildArgs({ prompt, config: cfg, mcpConfig: mcp, allowedTools: allowed })]);
  const judgeArgv = shellQuote(['claude', ...buildJudgeArgs(cfg.model, relative(REPO_ROOT, emptyMcpPath))]);
  const order = roundOrder(cfg.promptIds);
  console.log(`round ${round}\nprotocolHash ${protocol.hash} (info; the guard = the hash per prompt)`);
  console.log(`plan: ${cfg.promptIds.length} prompts (${cfg.promptIds.join(', ')}), ${order.length} runs (${order.map(([p, t]) => `${p}-${t}`).join(', ')}) + judge ${JUDGE_REPS}× per prompt; decision ${g1 ? 'G1 (`decideG1`, gate + mechanical R3/R7)' : 'G0 (`decideG0`)'}`);
  for (const p of cfg.promptIds) {
    const b = baseOf(p);
    console.log(`prompt ${p} hash ${hashes[p]}: ${b ? `baseline ${b.source} (${b.date}) ${b.promptHash === hashes[p] ? '= baseline' : `≠ baseline ${b.promptHash}`}; median ${b.medianWallMs === undefined ? '–' : (b.medianWallMs / 1000).toFixed(1)} s` : 'baseline not measured yet'}`);
  }
  for (const b of baselines.superseded) console.log(`superseded baseline: ${b.prompt} in ${b.source} (${b.date})`);
  for (const x of baselines.incomplete) console.log(`incomplete baseline (not used): ${x}`);
  if (startBaselineProblems.length) console.log(`PROBLEMS with the baseline per prompt (non-dry-run → abort before any run):\n  ${startBaselineProblems.join('\n  ')}`);
  console.log(`agent C7: pass; judge C7: pass\ngit HEAD ${head}; porcelain packages/tools/.mcp.json: ${porcelain ? `NOT EMPTY\n${porcelain}` : 'empty'}`);
  for (const p of cfg.promptIds) {
    const rendered = renderPrompt(p, protocol);
    console.log(`\n=== ${p}: Lakar argv ===\n${argvFor(LAKAR_MCP_CONFIG, LAKAR_ALLOWED_TOOLS, rendered)}`);
    console.log(`=== ${p}: pen.dev argv ===\n${argvFor(PENDEV_MCP_CONFIG, PENDEV_ALLOWED_TOOLS, rendered)}`);
  }
  console.log(`\n=== judge argv (stdin: one stream-json message with text + images) ===\n${judgeArgv}`);
  const shaProblems = rubricShaProblems({ version: judgeInfo.rubricVersion, sha: judgeInfo.textSha256 }, rubric);
  console.log(`\njudge rubric: version ${judgeInfo.rubricVersion ?? '1 (no version line)'}; ${Object.entries(judgeInfo.textSha256).map(([id, x]) => `sha256 ${id} ${x}`).join('; ')}; bench/rubric/rubric.json: ${shaProblems.length ? `DIFFERENT (${shaProblems.join('; ')})` : 'same'}`);
  console.log(`\nextra env: ${JSON.stringify(cfg.env)}; removed: ${buildEnv(process.env, cfg).scrubbed.join(', ') || '-'}`);
  console.log(`\nround conventions:\n${conventionFor(cfg.promptIds).map((c) => `- ${c}`).join('\n')}`);
  // Lakar documents made by other bench rounds: moved to the bench archive before the runs so the slugs an agent picks do not clash
  // (`dokumen lama` → invalid). Non-bench documents are not touched.
  const archiveDir = join(RUNS_ROOT, 'lakar-archive', `${round}-${stamp()}`);
  const archiveSources = benchLakarSources([join(RUNS_ROOT, 'rounds'), join(RUNS_ROOT, 'practice'), join(RUNS_ROOT, 'practice-effects'), join(RUNS_ROOT, 'practice-polish')], { root: join(RUNS_ROOT, 'rounds'), id: round });
  const archivePlan = planLakarArchive(status.dataDir, [...new Set(archiveSources.map((x) => x.slug))], archiveDir);
  console.log(`\narchive of old bench Lakar documents (before the runs, then restart lakard): ${describeLakarArchive(status!.dataDir, archivePlan, archiveSources)}`);
  const preFreeze = official ? officialFreezeProblems(freezeInput(status, false)) : [];
  if (official) {
    const distMs = newestDistMtime();
    const fresh = distMs !== undefined && Date.parse(status.startedAt) > distMs;
    console.log(
      `\nofficial round: freeze check\n` +
        `- git status --porcelain -- ${OFFICIAL_CODE_PATHS.join(' ')}: ${porcelainCode ? `NOT EMPTY\n${porcelainCode}` : 'empty'}\n` +
        `- claude ${claudeSemver(pre.claudeVersion)}; pen.dev desktop ${penDesktopVersion() ?? '?'}; model ${cfg.model}; baseline per prompt: ${cfg.promptIds.map((p) => { const b = baseOf(p); return b ? `${p} claude ${b.claude ?? '?'}/pen.dev ${b.pendevDesktop ?? '?'}/model ${b.model ?? '?'}/hash ${b.promptHash === hashes[p] ? '=' : '≠'}` : `${p} not measured yet`; }).join('; ')}\n` +
        `- missing fonts: ${JSON.stringify(status.fonts?.missing ?? null)}; pool ready ${status.pool?.ready ?? '?'}\n` +
        `- lakard schemaVersion ${status.schemaVersion} (bench ${SCHEMA_VERSION}); photo provider ${status.photos?.provider ?? '(not in /status)'} (required: ${EXPECTED_PHOTO_PROVIDER}), key ${status.photos?.keyFile ?? '?'}\n` +
        `- plan: restart lakard (required for official rounds${archivePlan.length ? ', after archiving' : ''}), then startedAt must be > the newest dist mtime ${distMs === undefined ? '(no dist)' : new Date(distMs).toISOString()} (lakard now: startedAt ${status.startedAt}, ${fresh ? 'already newer' : 'older; the restart will load this build'})\n` +
        `- photo probe plan (after lakard restarts, before frozen.json/runs): one POST /photos/search ${JSON.stringify(PHOTO_PROBE)} through a new session; needs provider ${EXPECTED_PHOTO_PROVIDER}, ≥ 1 result, fallbackReason not ${EXPECTED_PHOTO_PROVIDER}-*; failure → abort without retry${dryRun ? ' (dry-run: not done)' : ''}\n` +
        `- problems: ${preFreeze.length ? `\n  ${preFreeze.join('\n  ')}` : 'none'}`,
    );
  }
  // pen-desktop restart: once after the last pen.dev run of this invocation, before strips/judging.
  console.log(`\npen-desktop restart: once after the last pen.dev run of this invocation (if any pen.dev run happened), before strips/judging; wait for active + the pencil MCP to answer (max ${PEN_DESKTOP_RESTART_TIMEOUT_MS / 1000} s); the result goes in the report${dryRun ? ' (dry-run: not done)' : ''}`);
  if (staleMessage) console.log(`\nPROBLEM: ${staleMessage}`);
  if (dryRun) return 0;
  if (staleMessage) throw new Abort(staleMessage);
  if (preFreeze.length) throw new Abort(`the official round is not frozen:\n  ${preFreeze.join('\n  ')}`);
  if (porcelain) throw new Abort(`the product is not frozen: git status --porcelain -- packages tools .mcp.json is not empty:\n${porcelain}`);
  const archiveNotes: string[] = [];
  let photoProbe: PhotoProbe | undefined;
  // Official round: restarting lakard is required (even when the archive plan is empty), so lakard loads the current build. One restart only.
  if (archivePlan.length || official) {
    if (archivePlan.length) {
      applyLakarArchive(archivePlan);
      log(`archive: ${archivePlan.length} old bench document entries moved to ${relative(REPO_ROOT, archiveDir)}`);
    }
    log('restarting lakard');
    const oldPid = status.pid;
    restartUserUnit(LAKARD_UNIT);
    status = await waitLakard(client, oldPid);
    const lp2 = lakarPreflightProblems(status, mcpServerNames());
    if (lp2.length) throw new Abort(`Lakar preflight after the restart: ${lp2.join('; ')}`);
    if (official) {
      const post = officialFreezeProblems(freezeInput(status, true));
      if (post.length) throw new Abort(`the official round is not frozen after restarting lakard:\n  ${post.join('\n  ')}`);
      log(`lakard restarted from the current build (startedAt ${status.startedAt}); the official freeze check passes`);
      photoProbe = await runPhotoProbe();
      log(`photo probe: ${photoProbe.provider}, ${photoProbe.results} results, ${photoProbe.ms} ms${photoProbe.fallbackReason ? `, fallbackReason ${photoProbe.fallbackReason}` : ''}`);
    }
    archiveNotes.push(
      archivePlan.length
        ? `Before the runs: Lakar documents made by other bench rounds were moved to \`${relative(REPO_ROOT, archiveDir)}\` (${[...new Set(archivePlan.map((x) => x.slug))].join(', ')}), then lakard was restarted (pid ${oldPid} → ${status.pid}) so the agent's slugs do not clash with old documents. This restart was before the runs, so it is not a reconnect.`
        : `Before the runs: lakard was restarted (pid ${oldPid} → ${status.pid}, required for official rounds) to load the current build; there was nothing to archive. This restart was before the runs, so it is not a reconnect.`,
    );
  }

  // ---------- round ----------
  mkdirSync(join(roundDir, 'judge'), { recursive: true });
  if (!existsSync(emptyMcpPath)) writeFileSync(emptyMcpPath, EMPTY_MCP);
  // Resume: the .pen baseline = the earliest snapshot of this round, so changes from an earlier invocation are still detected.
  const penNow = md5PenFiles();
  const pb = penBaseline(readdirSync(roundDir), (f) => JSON.parse(readFileSync(join(roundDir, f), 'utf8')), penNow);
  const penBefore = pb.baseline;
  writeFileSync(join(roundDir, `pen-before-${stamp()}.json`), `${JSON.stringify(penNow, null, 1)}\n`);
  log(`md5 ${Object.keys(penBefore).length} existing .pen files recorded${pb.from ? ` (baseline from ${pb.from})` : ''}`);
  const notes: string[] = [...archiveNotes];
  const mcpVersionFile = join(roundDir, 'pendev-mcp-version.txt');
  const serverVersion: { v?: string } = existsSync(mcpVersionFile) ? { v: readFileSync(mcpVersionFile, 'utf8').trim() } : {};
  // The frozen versions are recorded once at the start of the round (before the runs); --resume uses that record and reports the differences.
  const frozenNow: FrozenVersions = {
    head,
    porcelain,
    protocolHash: protocol.hash,
    promptHashes: hashes,
    promptBaselines: Object.fromEntries(cfg.promptIds.map((p) => [p, baseOf(p) ? { promptHash: baseOf(p)!.promptHash, source: baseOf(p)!.source, date: baseOf(p)!.date } : null])),
    model: cfg.model,
    claude: pre.claudeVersion,
    ...(official ? { porcelainCode: porcelainCode ?? '', porcelainAll: porcelainAll ?? '' } : {}),
    lakard: { version: status.version, schemaVersion: status.schemaVersion, pid: status.pid, startedAt: status.startedAt, browser: status.pool?.browserVersion, node: status.node },
    playwright: existsSync(PLAYWRIGHT_PKG) ? JSON.parse(readFileSync(PLAYWRIGHT_PKG, 'utf8')).version : undefined,
    fonts: {
      families: status.fonts?.families ?? [],
      missing: status.fonts?.missing ?? [],
      packages: Object.fromEntries(Object.entries((JSON.parse(readFileSync(DAEMON_PKG, 'utf8')).dependencies ?? {}) as Record<string, string>).filter(([k]) => k.startsWith('@fontsource/')).sort(([a], [b]) => a.localeCompare(b))),
    },
    distSha: Object.fromEntries(distDirs().map(([n, d]) => [n, sha256Dir(d)])),
    ...(status.photos ? { photos: { provider: status.photos.provider, keyFile: status.photos.keyFile, ...(photoProbe ? { probe: photoProbe } : {}) } } : {}),
    baselinesByPrompt: Object.fromEntries(cfg.promptIds.map((p) => [p, baseOf(p) ? { model: baseOf(p)!.model, claude: baseOf(p)!.claude, pendevDesktop: baseOf(p)!.pendevDesktop } : null])),
    icons: status.icons ?? {},
    skills: Object.fromEntries(readdirSync(SKILLS_DIR).filter((f) => f.endsWith('.md')).sort().map((f) => [f, sha256(readFileSync(join(SKILLS_DIR, f)))])),
    g0Rules: JSON.stringify(G0_RULES),
    checkDist: existsSync(CHECK_DIST) ? sha256Dir(CHECK_DIST) : 'none',
    pendevDesktop: penDesktopVersion(),
    pendevMcp: undefined,
    judge: { model: cfg.model, argv: judgeArgv, rubricVersion: judgeInfo.rubricVersion, textSha256: judgeInfo.textSha256 },
  };
  const frozenFile = join(roundDir, 'frozen.json');
  const startedIso = new Date().toISOString();
  let frozenFirst: { date: string; frozen: FrozenVersions };
  if (existsSync(frozenFile)) {
    frozenFirst = JSON.parse(readFileSync(frozenFile, 'utf8'));
    const drift = frozenDrift(frozenFirst.frozen, frozenNow);
    notes.push(`Report generated again ${startedIso} (--resume); frozen versions and date are from the start of the round ${frozenFirst.date}.${drift.length ? ` Different on --resume: ${drift.join('; ')}.` : ' No version differences on --resume.'}`);
  } else {
    frozenFirst = { date: startedIso, frozen: frozenNow };
    writeFileSync(frozenFile, `${JSON.stringify(frozenFirst, null, 1)}\n`, { flag: 'wx' });
  }
  const prevUris: string[] = [];
  const runs = new Map<string, RoundRun>();
  let fatal: string | undefined;
  let pendevRan = 0;

  for (const [p, tool] of order) {
    const key = `${p}-${tool}`;
    const dir = join(roundDir, key);
    const previous: string[] = readdirSync(roundDir)
      .filter((x) => x.startsWith(`${key}.prev-`))
      .sort()
      .map((d) => relative(REPO_ROOT, join(roundDir, d)));
    if (existsSync(runRecordPath(dir))) {
      const rec = JSON.parse(readFileSync(runRecordPath(dir), 'utf8')) as StoredRun;
      if (isFinalRun(rec)) {
        log(`${key}: reused (${rec.status})`);
        if (rec.uri) prevUris.push(rec.uri);
        runs.set(key, roundRunFrom(roundDir, key, p, tool, rec, previous));
        if (rec.status === 'invalid') {
          fatal = `${key} ${rec.status}: ${rec.reason}`;
          break;
        }
        continue;
      }
    }
    if (existsSync(dir)) {
      if (!resume) throw new Abort(`${relative(REPO_ROOT, dir)} already exists without a finished result; use --resume`);
      const moved = `${dir}.prev-${stamp()}`;
      renameSync(dir, moved);
      previous.push(relative(REPO_ROOT, moved));
      log(`${key}: previous attempt moved to ${relative(REPO_ROOT, moved)}`);
    }
    const runId = `${round}-${key}`;
    const prompt = renderPrompt(p, protocol);
    let rec: StoredRun;
    log(`${key}: start`);
    if (tool === 'pendev') {
      const before = systemdShow('pen-desktop', false);
      pendevRan++;
      try {
        rec = await runOne({ pre, runId, prompt, promptId: p, attempt: 1, outDir: dir, prevUris }, serverVersion);
      } catch (e) {
        mkdirSync(dir, { recursive: true });
        rec = { ...emptyRecord({ runId, promptId: p, attempt: 1 }), status: harnessErrorStatus(existsSync(join(dir, 'stream.jsonl'))), reason: `harness: ${errorMessage(e)}` };
      }
      rec.pendevSystemd = { before, after: systemdShow('pen-desktop', false) };
      if (serverVersion.v) writeFileSync(mcpVersionFile, `${serverVersion.v}\n`);
    } else {
      try {
        rec = await runLakar({ runId, prompt, promptId: p, outDir: dir, config: cfg, client });
      } catch (e) {
        mkdirSync(dir, { recursive: true });
        rec = { ...emptyRecord({ runId, promptId: p, attempt: 1 }), status: harnessErrorStatus(existsSync(join(dir, 'stream.jsonl'))), reason: `harness: ${errorMessage(e)}` };
      }
    }
    writeFileSync(runRecordPath(dir), `${JSON.stringify(rec, null, 1)}\n`);
    runs.set(key, roundRunFrom(roundDir, key, p, tool, rec, previous));
    if (rec.status === 'aborted' || rec.status === 'invalid') {
      fatal = `${key} ${rec.status}: ${rec.reason}`;
      log(`round stopped: ${fatal}`);
      break;
    }
  }

  // ---------- restart pen-desktop: after the last pen.dev run, before strips/judging ----------
  const step = await penDesktopRestartStep({
    pendevRan,
    file: join(roundDir, 'pen-desktop-restart.json'),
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
  const penDesktopRestart: PenDesktopRestart | string = step.result;
  if (step.ran && typeof penDesktopRestart !== 'string') {
    log(`pen-desktop restart: ${penDesktopRestart.ok ? 'succeeded' : 'FAILED'} (${(penDesktopRestart.ms / 1000).toFixed(1)} s; ${penDesktopRestart.detail})`);
    if (!penDesktopRestart.ok) notes.push(`pen-desktop restart FAILED: ${penDesktopRestart.detail}. Judging still ran.`);
  }

  // ---------- strips + judging ----------
  const results: RoundPrompt[] = [];
  const judgeablePrompts = new Set<string>();
  const pngCopies = new Map<string, string>();
  let judgeCost = 0;
  // Binding size rule from the rubric version frozen for this round (old reports rendered again stay exact).
  const sizeRule = sizeRuleFor(frozenFirst.frozen.judge?.rubricVersion);
  for (const p of cfg.promptIds) {
    const r: Partial<Record<Tool, RoundRun>> = { lakar: runs.get(`${p}-lakar`), pendev: runs.get(`${p}-pendev`) };
    const images: Partial<Record<Tool, DesignImages>> = {};
    for (const t of ['lakar', 'pendev'] as const) {
      const run = r[t];
      if (!run) continue;
      try {
        const im = writeStrip(roundDir, run);
        if (im) images[t] = im;
      } catch (e) {
        notes.push(`strip ${run.key} failed: ${errorMessage(e)}`);
      }
      // Official round: Lakar strips are copied to bench/round-<n>/ (tracked). pen.dev strips/.pen files stay local (EULA).
      if (official && t === 'lakar' && run.strip) {
        const dest = join(BENCH_ROOT, `round-${round}`, `${run.key}.png`);
        try {
          const how = copyPngExclusive(join(REPO_ROOT, run.strip.path), dest);
          log(`PNG ${relative(REPO_ROOT, dest)}: ${how}`);
          pngCopies.set(run.key, relative(REPO_ROOT, dest));
        } catch (e) {
          // No overwriting: the round is cancelled (the judge does not run), but the report and the .pen guard are still written.
          fatal ??= `Lakar PNG ${run.key}: ${errorMessage(e)}`;
          log(`round stopped: ${fatal}`);
        }
      }
    }
    const lakarRec = r.lakar?.record;
    const sizeProblems = lakarRec?.lakar ? boardSizeProblems(p, lakarRec.lakar.boards, sizeRule) : [];
    // G1 round: mechanical R3/R7 from the final layout_check findings on the Lakar board (G0/practice do not count them).
    const technical = g1 && lakarRec ? (lakarRec.lakar?.layout ? technicalScores(lakarRec.lakar.layout.findings) : null) : undefined;
    const gate = lakarRec
      ? lakarGate({ promptId: p, layoutGate: lakarRec.lakar?.layout?.summary.gate, sizeProblems, wallMs: lakarRec.wallMs, baselineMedianMs: baseOf(p)?.medianWallMs, ...(technical !== undefined ? { technical } : {}) })
      : undefined;

    const pendevRec = r.pendev?.record;
    const pendevSizeProblems = pendevRec ? boardSizeProblems(p, pendevRec.frames, sizeRule) : [];
    let reps: JudgeRepRecord[] = [];
    const judgeable = Boolean(images.lakar && images.pendev);
    if (judgeable) judgeablePrompts.add(p);
    const judgeSkipped = Boolean(fatal) && judgeable;
    if (!fatal && judgeable) try {
      const j = await judgePrompt({
        prompt: p,
        jdir: join(roundDir, 'judge', p),
        text: judgeTexts[p]!.text,
        images: { lakar: images.lakar!, pendev: images.pendev! },
        emptyMcpConfig: emptyMcpPath,
        config: cfg,
        forbiddenCwdRoot: REPO_ROOT,
        reuse: ROUND_JUDGE_REUSE,
      });
      reps = j.reps;
      fatal ??= j.fatal;
    } catch (e) {
      // The report and the .pen guard still run when the judge phase fails (the paid design runs are already done).
      fatal = `judge ${p}: harness: ${errorMessage(e)}`;
      log(`round stopped: ${fatal}`);
    }
    // Judge repetitions that were not used (invalid init, or interrupted before rep.json) are still listed in the report.
    const jdirAll = join(roundDir, 'judge', p);
    const prevReps = existsSync(jdirAll) ? readdirSync(jdirAll).filter((d) => /^rep-\d+\.prev-/.test(d)).sort() : [];
    if (prevReps.length) notes.push(`Judge ${p}: earlier repetition attempts not used (invalid init or interrupted before rep.json): ${prevReps.map((d) => `\`${relative(REPO_ROOT, join(jdirAll, d))}\``).join(', ')}.`);
    judgeCost += reps.reduce((s, x) => s + x.costUsd, 0);
    const score = reps.length ? aggregateScores(p, reps) : undefined;
    const decided = !r.lakar
      ? { decision: 'tidak dapat dinilai' as const, why: 'the Lakar run did not happen (the round stopped early)' }
      : decide({
          gate: gate ?? { ok: false, reasons: ['there is no Lakar run'], timeRatio: undefined },
          lakarRunOk: lakarRec?.status === 'success',
          pendevRunOk: r.pendev?.record.status === 'success',
          score,
          pendevBrief: { sizeProblems: pendevSizeProblems },
        });
    // The judge was skipped because the round stopped: that is the reason, not "no valid judge repetition".
    const decision = judgeSkipped && !reps.length && decided.why === NO_VALID_REPS ? { ...decided, why: `judging did not run: the round was stopped (${fatal})` } : decided;
    results.push({
      prompt: p,
      scoreReport: `${scoreReportBase(round)}${p}.md`,
      baselineMedianMs: baseOf(p)?.medianWallMs,
      baselineCostUsd: baseOf(p)?.medianCostUsd,
      ...(g1 ? { baselineSource: baseOf(p)?.source, technical: technical ?? null } : {}),
      runs: r,
      gate,
      sizeProblems,
      score,
      decision,
      pendevSizeProblems,
    });
  }

  // ---------- .pen guard + status ----------
  const penAfter = md5PenFiles();
  const cmp = comparePenHashes(penBefore, penAfter);
  const allRuns = order.every(([p, t]) => runs.has(`${p}-${t}`));
  const allReps = results.filter((x) => judgeablePrompts.has(x.prompt)).every((x) => x.score && x.score.reps.length === JUDGE_REPS);
  const mismatch = [...runs.values()].filter((x) => x.record.pngScaleMismatch).map((x) => x.key);
  const outcome = roundOutcome({ fatal, pen: cmp, allRuns, allReps, pngScaleMismatch: mismatch });
  const roundStatus = outcome.status;
  const statusReasons = outcome.reasons;
  const failedReps = results.flatMap((x) => x.score?.reps.filter((y) => y.status !== 'ok').map((y) => `${x.prompt} repetition ${y.rep} ${y.status}`) ?? []);
  if (failedReps.length) notes.push(`Invalid judge repetitions (not replaced): ${failedReps.join(', ')}.`);

  const frozen: FrozenVersions = { ...frozenFirst.frozen, pendevMcp: serverVersion.v };
  if (status.version !== LAKAR_VERSION || status.schemaVersion !== SCHEMA_VERSION) notes.push(`lakard ${status.version}/${status.schemaVersion} ≠ bench ${LAKAR_VERSION}/${SCHEMA_VERSION}`);
  const report: RoundReport = {
    round,
    date: frozenFirst.date,
    status: roundStatus,
    statusReasons,
    frozen,
    wrapper: protocol.wrapper,
    prompts: Object.fromEntries(cfg.promptIds.map((p) => [p, protocol.prompts[p]])),
    argv: { lakar: argvFor(relative(REPO_ROOT, LAKAR_MCP_CONFIG), LAKAR_ALLOWED_TOOLS), pendev: argvFor(relative(REPO_ROOT, PENDEV_MCP_CONFIG), PENDEV_ALLOWED_TOOLS), judge: judgeArgv },
    env: { set: cfg.env, scrubbed: buildEnv(process.env, cfg).scrubbed },
    convention: conventionFor(cfg.promptIds),
    definitions: DEFINITIONS,
    penGuard: { files: Object.keys(penBefore).length, changed: cmp.changed, removed: cmp.removed, added: cmp.added },
    lakardActiveAfter: isActive(LAKARD_UNIT, true),
    penDesktopRestart,
    results,
    g0: decideG0(results, roundStatus),
    ...(g1 ? { g1: decideG1(results.map(g1Input), roundStatus) } : {}),
    pngs: results.flatMap((x) =>
      (['lakar', 'pendev'] as const).map((t) => {
        const run = x.runs[t];
        const key = `${x.prompt}-${t}`;
        if (!run?.strip) return { prompt: x.prompt, tool: t, path: undefined, status: run ? 'no strip' : 'not run' };
        if (t === 'pendev') return { prompt: x.prompt, tool: t, path: run.strip.path, status: `local, not committed (EULA); \`.pen\` in \`${run.dir}/\`` };
        const copy = pngCopies.get(key);
        return copy
          ? { prompt: x.prompt, tool: t, path: copy, status: `tracked, committed with the report (copy of \`${run.strip.path}\`)` }
          : { prompt: x.prompt, tool: t, path: run.strip.path, status: official ? 'local; copying to bench/round-<n>/ failed' : 'local (trial round, gitignored)' };
      }),
    ),
    judgeCostUsd: judgeCost,
    judge: judgeInfo,
    notes,
  };
  writeFileSync(mdPath, renderRoundMarkdown(report));
  writeFileSync(join(BENCH_ROOT, `round-${round}.json`), renderRoundJson(report));
  const scoreBase = join(REPO_ROOT, scoreReportBase(round));
  mkdirSync(join(scoreBase, '..'), { recursive: true });
  for (const p of results) {
    writeFileSync(`${scoreBase}${p.prompt}.md`, renderScoreMarkdown(round, p));
    writeFileSync(`${scoreBase}${p.prompt}.json`, renderScoreJson(round, p));
    log(`${p.prompt}: ${p.decision.decision} (${p.decision.why})`);
  }
  log(`report: ${relative(REPO_ROOT, mdPath)} (${roundStatus})`);
  return outcome.exitCode;
}
