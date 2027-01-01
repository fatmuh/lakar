#!/opt/node-26/bin/node
// Bench CLI. `pendev-baseline [--prompts X,Y] [--dry-run]`: preflight → interleaved series (e.g. C1 D1 E1 C2 …) only for the chosen
// prompts (default: prompts without a valid baseline) → bench/baseline-pendev-<IDS>-<date>.{md,json} (exclusive, with promptHashes).
// `pendev-smoke`: one cheap trial run (short neutral prompt) to prove that init loads the mcp__pencil__* tools; not part of the baseline.
// `round --round <uji-k|n> [--dry-run] [--resume]`: a Lakar vs pen.dev round + blind judge (see round/main.ts).
// `rejudge --from <uji-k|n> --label <slug> [--resume] [--dry-run]`: judge the strips of an existing round again, without agents (rejudge.ts).
// `rubric-snapshot [--version <v>]`: tracked snapshot of the judge rubric in bench/rubric/ (judge/rubric.ts).
// `practice [--series practice|effects|polish] --iter <k> [--only P1,P3] [--reuse-pendev <j>] [--resume] [--dry-run]`: skill practice on the frozen practice prompts
// (practice/main.ts; the `effects` series = P5/P6 visual effects, story 22); not the G0 gate.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { errorMessage } from '@lakar/schema';
import { buildArgs, buildEnv, shellQuote } from './claude-runner.js';
import { Abort, log, stamp } from './log.js';
import { baselineOutputPaths, existingOutputs, baselineProblems, loadBaselines, parsePendevBaselineArgs, promptsWithoutValidBaseline } from './baselines.js';
import { BENCH_ROOT, GOLDEN_SET_PATH, loadProtocol, promptHashes, REPO_ROOT, renderPrompt, type PromptId } from './protocol.js';
import { renderJson, renderMarkdown, summarizeRuns, type BaselineReport, type RunRecord } from './report.js';
import { isFatal, needsRun, seriesOutcome } from './series.js';
import {
  PENDEV_ALLOWED_TOOLS as ALLOWED_TOOLS,
  PENDEV_MCP_CONFIG as MCP_CONFIG,
  RUNS_ROOT,
  emptyRecord,
  penDesktopVersion,
  preflight,
  runOne,
  userEffortLevel,
  type Preflight,
} from './pendev/run.js';
import { prepareJudgeTexts, roundMain } from './round/main.js';
import { planSnapshot, writeSnapshot } from './judge/rubric.js';
import { DESIGN_MD_PATH } from './judge/prompt.js';
import { rejudgeMain } from './rejudge.js';
import { practiceMain } from './practice/main.js';

const SMOKE_PROMPT = 'Call the get_app_state tool once, then answer with one word: done.';

const NOTES = [
  'Gate time (AD-13): `wall` = monotonic timestamp when the `result` event line arrives − timestamp of the first stdout event. Every line is timestamped on arrival; the raw transcript is byte-identical in `stream.jsonl`, the timestamps are in `timing.json`.',
  'The offsets first `tool_use` → last `tool_result` and spawn → first event are diagnostics only, not gate time.',
  'Failed runs (is_error, subtype ≠ success, no result, timeout, exit ≠ 0, 0 frames) are not part of the median. Runs are not picked (C8): the interleaved order covers only the measured prompts (e.g. C1 D1 E1 C2 D2 E2 …), with the maximum attempts per prompt from protocol.json.',
  'The harness does `save`, the `.pen` copy (COPYFILE_EXCL), the frame list and Export PNG after `result`, outside the time. pen.dev keeps the document in the app, while Lakar writes files on every execute; this bias makes the pen.dev baseline slightly faster, so it is conservative for the 1.5× gate.',
  'Export uses `{scale:1}` (pen.dev default = 2, see `ExportOptions.scale` in execute.md from read_skill). Frame sizes come from `ctx.bounds` because a frame\'s `height` may be null (fit content).',
  'Every run uses a new document (`pen-newdoc.sh`), verified by the harness MCP client: same URI as get_app_state, different from earlier runs, absent before newdoc, not the golden document, 0 top-level nodes.',
  'claude cwd = a new empty tmp directory outside the repo (deleted after the run). claude process env: variables starting with CLAUDE*/AI_AGENT* from the caller\'s session are removed (e.g. CLAUDE_EFFORT), then `ENABLE_TOOL_SEARCH=false` is added so the MCP tools load directly even with `--tools ""` (the same for all tools).',
  'The init event is validated per run: only the MCP server `pencil` (connected), every tool starts with `mcp__pencil__`, `mcp__pencil__execute` is present, cwd is outside the repo. A violation = `invalid`, and the series stops.',
];

async function series(pre: Preflight, ids: readonly PromptId[], out: { md: string; json: string }): Promise<number> {
  const { protocol } = pre;
  // The series covers only the chosen prompts: the interleaved order, completeness (`seriesOutcome`) and the report use the chosen `promptIds`.
  const cfg = { ...protocol.config, promptIds: [...ids] };
  const seriesId = stamp();
  const dir = join(RUNS_ROOT, 'pendev');
  mkdirSync(dir, { recursive: true });
  const runs: RunRecord[] = [];
  const prevUris: string[] = [];
  const serverVersion: { v?: string } = {};
  const attempts = (p: string) => runs.filter((r) => r.prompt === p).length;
  const need = (p: string) => needsRun(runs, p, cfg);
  let fatal: string | undefined;

  outer: while (cfg.promptIds.some(need)) {
    for (const p of cfg.promptIds) {
      if (!need(p)) continue;
      const attempt = attempts(p) + 1;
      const runId = `${seriesId}-${p}${attempt}`;
      let rec: RunRecord;
      try {
        rec = await runOne({ pre, runId, prompt: renderPrompt(p as PromptId, protocol), promptId: p, attempt, outDir: join(dir, runId), prevUris }, serverVersion);
      } catch (e) {
        mkdirSync(join(dir, runId), { recursive: true });
        rec = { ...emptyRecord({ runId, promptId: p, attempt }), reason: `harness: ${errorMessage(e)}` };
      }
      runs.push(rec);
      writeFileSync(join(dir, runId, 'run.json'), `${JSON.stringify(rec, null, 1)}\n`);
      if (isFatal(rec)) {
        fatal = `${runId} ${rec.status}: ${rec.reason}`;
        break outer;
      }
    }
  }

  const outcome = seriesOutcome(runs, cfg, fatal);
  const ok = runs.filter((r) => r.status === 'success');
  const report: BaselineReport = {
    tool: 'pen.dev',
    date: new Date().toISOString(),
    status: outcome.status,
    protocolHash: protocol.hash,
    promptHashes: promptHashes(protocol, ids),
    model: cfg.model,
    modelUsageKeys: [...new Set(ok.flatMap((r) => r.modelUsageKeys))].sort(),
    claudeVersion: [...new Set(runs.flatMap((r) => (r.claudeCodeVersion ? [r.claudeCodeVersion] : [])))].join(', ') || pre.claudeVersion,
    toolVersions: { 'pen.dev desktop (X-AppImage-Version)': penDesktopVersion(), 'pen.dev MCP server (initialize serverInfo)': serverVersion.v },
    effort: `default (without \`--effort\`; ${userEffortLevel()}; the caller's CLAUDE_EFFORT is removed)`,
    wrapper: protocol.wrapper,
    prompts: Object.fromEntries(cfg.promptIds.map((p) => [p, protocol.prompts[p]])),
    argv: shellQuote(['claude', ...buildArgs({ prompt: '<rendered prompt>', config: cfg, mcpConfig: relative(REPO_ROOT, MCP_CONFIG), allowedTools: ALLOWED_TOOLS })]),
    env: { set: cfg.env, scrubbed: buildEnv(process.env, cfg).scrubbed },
    runsPerPrompt: cfg.runsPerPrompt,
    runs,
    notes: [...NOTES, ...(fatal ? [`Series stopped: ${fatal}`] : [])],
  };
  // Exclusive: old baselines (including the G0 bench/baseline-pendev.{md,json}) are never overwritten.
  writeFileSync(out.md, renderMarkdown(report), { flag: 'wx' });
  writeFileSync(out.json, renderJson(report), { flag: 'wx' });
  for (const s of summarizeRuns(runs, cfg.promptIds)) log(`${s.prompt}: ${s.successes}/${s.attempts} successful, median ${s.wallMs.median ?? '–'} ms, $${s.costUsd.median ?? '–'}`);
  log(`report: ${relative(REPO_ROOT, out.md)} (${report.status})`);
  return outcome.exitCode;
}

async function smoke(pre: Preflight): Promise<number> {
  const dir = join(RUNS_ROOT, 'pendev-smoke');
  mkdirSync(dir, { recursive: true });
  const runId = stamp();
  const rec = await runOne({ pre, runId, prompt: SMOKE_PROMPT, promptId: 'smoke', attempt: 1, outDir: join(dir, runId), prevUris: [] }, {});
  writeFileSync(join(dir, runId, 'run.json'), `${JSON.stringify(rec, null, 1)}\n`);
  const mf = join(dir, runId, 'metrics.json');
  const m = existsSync(mf) ? JSON.parse(readFileSync(mf, 'utf8')) : {};
  console.log(JSON.stringify({ runId, status: rec.status, reason: rec.reason, costUsd: rec.costUsd, wallMs: rec.wallMs, tools: m.init?.tools, mcpServers: m.init?.mcpServers, model: m.init?.model }, null, 1));
  // 0 frames is normal for the smoke run (the prompt draws nothing); what is checked is init.
  return rec.status === 'invalid' || rec.status === 'aborted' || m.initProblems?.length ? 1 : 0;
}

const USAGE =
  'usage: node bench/dist/cli.js pendev-baseline [--prompts X,Y] [--dry-run] | pendev-smoke | round --round <uji-k|n> [--dry-run] [--resume] | rejudge --from <uji-k|n> --label <slug> [--resume] [--dry-run] | rubric-snapshot [--version <v>] | practice [--series practice|effects|polish] --iter <k> [--only P1,P3] [--reuse-pendev <j>] [--resume] [--dry-run]';

/** `rubric-snapshot [--version <v>]`: write `bench/rubric/v<ver>/` (exclusive) and update `bench/rubric/rubric.json`. */
function rubricSnapshot(args: string[]): number {
  let version: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === '--') continue;
    if (a === '--version') version = args[++i];
    else if (a.startsWith('--version=')) version = a.slice('--version='.length);
    else {
      console.error(`rubric-snapshot: unknown argument: ${a}\n${USAGE}`);
      return 64;
    }
  }
  const protocol = loadProtocol();
  const texts = prepareJudgeTexts(protocol);
  const plan = planSnapshot({
    designMd: readFileSync(DESIGN_MD_PATH, 'utf8'),
    goldenMd: readFileSync(GOLDEN_SET_PATH, 'utf8'),
    judgeTexts: Object.fromEntries(Object.entries(texts).map(([id, t]) => [id, t.text])),
    ...(version !== undefined ? { version } : {}),
    today: new Date().toISOString().slice(0, 10),
  });
  const how = writeSnapshot(plan);
  log(`rubric v${plan.version}: ${relative(REPO_ROOT, plan.dir)} ${how}; bench/rubric/rubric.json → v${plan.version}`);
  for (const [id, s] of Object.entries(plan.json.judgeTextSha256)) console.log(`judge text sha256 ${id}: ${s}`);
  return 0;
}

async function main(args: string[]): Promise<number> {
  const [cmd, ...rest] = args;
  if (cmd === 'round') return roundMain(rest);
  if (cmd === 'rubric-snapshot') return rubricSnapshot(rest);
  if (cmd === 'rejudge') return rejudgeMain(rest);
  if (cmd === 'practice') return practiceMain(rest);
  if (cmd !== 'pendev-baseline' && cmd !== 'pendev-smoke') {
    console.error(USAGE);
    return 64;
  }
  if (cmd === 'pendev-baseline') return pendevBaseline(rest);
  const pre = preflight();
  const { protocol } = pre;
  console.log(`protocolHash ${protocol.hash}`);
  for (const p of protocol.config.promptIds) {
    const rendered = renderPrompt(p, protocol);
    const argv = ['claude', ...buildArgs({ prompt: rendered, config: protocol.config, mcpConfig: MCP_CONFIG, allowedTools: ALLOWED_TOOLS })];
    console.log(`\n=== ${p}: argv ===\n${shellQuote(argv)}\n=== ${p}: rendered prompt ===\n${rendered}`);
  }
  console.log(`\nextra env: ${JSON.stringify(protocol.config.env)}; removed: ${buildEnv(process.env, protocol.config).scrubbed.join(', ') || '-'}`);
  if (rest.includes('--dry-run')) return 0;
  return smoke(pre);
}

/**
 * `pendev-baseline [--prompts X,Y] [--dry-run]`: pen.dev baseline per prompt. Default = protocol prompts without a valid baseline
 * (not measured yet, or prompt hash/model/claude/pen.dev ≠ baseline). Exclusive output `bench/baseline-pendev-<IDS>-<date>.{md,json}`
 * (already exists → exit 64, also in a dry-run); the G0 `bench/baseline-pendev.{md,json}` is never overwritten.
 */
async function pendevBaseline(args: string[]): Promise<number> {
  const parsed = parsePendevBaselineArgs(args, loadProtocol().config.promptIds);
  if (!parsed.ok) {
    console.error(`pendev-baseline: ${parsed.error}\n${USAGE}`);
    return 64;
  }
  const pre = preflight();
  const cfg = pre.protocol.config;
  const hashes = promptHashes(pre.protocol);
  const index = loadBaselines();
  const current = { promptHashes: hashes, model: cfg.model, claude: pre.claudeVersion, pendevDesktop: penDesktopVersion() ?? null };
  const ids = (parsed.value.prompts ?? promptsWithoutValidBaseline(index, current, cfg.promptIds)) as PromptId[];
  console.log(`protocolHash ${pre.protocol.hash} (info; the baseline guard = the hash per prompt)`);
  for (const p of cfg.promptIds) {
    const b = index.byPrompt[p];
    const problems = baselineProblems({ ...index, fileProblems: [] }, current, [p]);
    console.log(`prompt ${p} hash ${hashes[p]}: ${b ? `baseline ${b.source} (${b.date})` : 'no baseline'}; ${problems.length ? `not valid (${problems.join('; ')})` : 'valid'}${ids.includes(p) ? ' → will be measured' : ''}`);
  }
  for (const b of index.superseded) console.log(`superseded baseline: ${b.prompt} in ${b.source} (${b.date})`);
  for (const f of index.fileProblems) console.log(`PROBLEM with a baseline file: ${f}`);
  for (const x of index.incomplete) console.log(`incomplete baseline (not used): ${x}`);
  if (!ids.length) {
    console.log('every prompt already has a valid baseline; nothing to measure (use --prompts to choose)');
    return 0;
  }
  const out = baselineOutputPaths(BENCH_ROOT, ids, new Date().toISOString().slice(0, 10));
  const exists = existingOutputs(out, existsSync);
  if (exists.length) {
    console.error(
      `pendev-baseline: the output already exists (${exists.map((f) => relative(REPO_ROOT, f)).join(', ')}); not overwritten. To measure the same set of prompts again on the same date, move that file away by hand first (e.g. after an incomplete series); the harness does not delete it.`,
    );
    return 64;
  }
  console.log(
    `\nplan: prompts ${ids.join(', ')}; interleaved series ${ids.map((p) => `${p}1`).join(' ')} ${ids.map((p) => `${p}2`).join(' ')} …, ${cfg.runsPerPrompt} successes per prompt (max ${cfg.maxAttemptsPerPrompt} attempts); output ${relative(REPO_ROOT, out.md)} + .json${parsed.value.dryRun ? ' (dry-run: nothing is spawned)' : ''}`,
  );
  for (const p of ids) {
    const rendered = renderPrompt(p, pre.protocol);
    const argv = ['claude', ...buildArgs({ prompt: rendered, config: cfg, mcpConfig: MCP_CONFIG, allowedTools: ALLOWED_TOOLS })];
    console.log(`\n=== ${p}: prompt hash ${hashes[p]} ===\n=== ${p}: argv ===\n${shellQuote(argv)}\n=== ${p}: rendered prompt ===\n${rendered}`);
  }
  console.log(`\nextra env: ${JSON.stringify(cfg.env)}; removed: ${buildEnv(process.env, cfg).scrubbed.join(', ') || '-'}`);
  if (parsed.value.dryRun) return 0;
  return series(pre, ids, out);
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (e) {
  if (e instanceof Abort) {
    log(`abort: ${e.message}`);
    process.exitCode = 1;
  } else throw e;
}
