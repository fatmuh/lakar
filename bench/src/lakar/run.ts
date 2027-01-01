// Lakar adapter for rounds: lakard preflight, document snapshot, claude -p (measured time, same arguments as pen.dev),
// then outside the time: slug from the transcript, harness HTTP session → open → boards → layout-check → export at scale 1 per board.
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { LAKAR_VERSION, SCHEMA_VERSION, SLUG_PATTERN, errorMessage } from '@lakar/schema';
import { runClaude } from '../claude-runner.js';
import { copyExclusive } from '../pendev/artifacts.js';
import { readPngSizeFile } from '../png/codec.js';
import { applyMetrics, emptyRecord, RUNS_ROOT } from '../pendev/run.js';
import { REPO_ROOT, type ProtocolConfig } from '../protocol.js';
import type { RunRecord } from '../report.js';
import { pngScaleMismatch } from '../series.js';
import { computeMetrics, validateInit, type InitRules, type TimedLine } from '../stream-metrics.js';
import { systemdShow, type SystemdInfo } from '../sys.js';
import { toolEvents } from '../tool-events.js';
import { LAKAR_DOCS_LOG } from './archive.js';
import { LakardClient, type LakardBoard, type LakardStatus, type LayoutCheck } from './lakard-client.js';

export const LAKAR_SERVER = 'lakar';
export const LAKAR_MCP_CONFIG = join(REPO_ROOT, '.mcp.json');
export const LAKAR_ALLOWED_TOOLS = `mcp__${LAKAR_SERVER}`;
export const LAKAR_INIT_RULES: InitRules = { server: LAKAR_SERVER, requiredTools: [`mcp__${LAKAR_SERVER}__execute`], forbiddenCwdRoot: REPO_ROOT };
export const LAKARD_UNIT = 'lakard';

/** lakard preflight problems (pure): version = LAKAR_VERSION, pool.ready ≥ 1, `.mcp.json` exactly [lakar]. */
export function lakarPreflightProblems(status: Pick<LakardStatus, 'version' | 'pool'> | undefined, mcpServers: readonly string[]): string[] {
  const out: string[] = [];
  if (!status) out.push('GET /status failed');
  else {
    if (status.version !== LAKAR_VERSION) out.push(`lakard version ${status.version} ≠ LAKAR_VERSION ${LAKAR_VERSION}`);
    if (!status.pool || !(status.pool.ready >= 1)) out.push(`render pool is not ready (ready=${status.pool?.ready ?? '?'})`);
  }
  if (mcpServers.length !== 1 || mcpServers[0] !== LAKAR_SERVER) out.push(`.mcp.json must contain exactly the server [${LAKAR_SERVER}], got [${mcpServers.join(', ')}]`);
  return out;
}

export function mcpServerNames(path = LAKAR_MCP_CONFIG): string[] {
  return Object.keys(JSON.parse(readFileSync(path, 'utf8'))?.mcpServers ?? {});
}

export type DocEntry = { name: string; size: number; mtimeMs: number };

/** Snapshot of `<docsDir>/*.lakar.json` (name, size, mtime). */
export function snapshotLakarDocs(docsDir: string): DocEntry[] {
  if (!existsSync(docsDir)) return [];
  return readdirSync(docsDir)
    .filter((f) => f.endsWith('.lakar.json'))
    .sort()
    .map((name) => {
      const s = statSync(join(docsDir, name));
      return { name, size: s.size, mtimeMs: s.mtimeMs };
    });
}

export type DaemonState = { pid: number | undefined; startedAt: string | undefined; recreated: number | undefined; systemd: SystemdInfo };

function daemonState(status: LakardStatus | undefined, systemd: SystemdInfo): DaemonState {
  return { pid: status?.pid, startedAt: status?.startedAt, recreated: status?.pool?.recreated, systemd };
}

/**
 * Slug of the document the agent made (pure): the last `open_doc` (successful tool_result) followed by a successful `execute`.
 * `opened` = every slug the agent ever opened (in order).
 */
export function findCommittedSlug(lines: readonly TimedLine[], server = LAKAR_SERVER): { slug: string | undefined; opened: string[] } {
  const opened: string[] = [];
  let current: string | undefined;
  let committed: string | undefined;
  for (const ev of toolEvents(lines)) {
    if (ev.kind !== 'result') continue;
    const u = ev.use;
    if (!u || ev.block.is_error) continue;
    if (u.name === `mcp__${server}__open_doc` && typeof u.input?.slug === 'string') {
      current = u.input.slug;
      opened.push(u.input.slug);
    } else if (u.name === `mcp__${server}__execute` && current) committed = current;
  }
  return { slug: committed, opened };
}

/**
 * `open_doc` slugs (tool_use, before the result) in one stream line (pure, cheap parsing: only lines that contain
 * `open_doc`). Used for the immediate `lakar-docs.jsonl` log, so the archive can still clean up after a run that died.
 */
export function openDocSlugsInLine(line: string, server = LAKAR_SERVER): string[] {
  if (!line.includes('open_doc')) return [];
  const out: string[] = [];
  for (const ev of toolEvents([{ t: 0, line }])) {
    const s = ev.kind === 'use' && ev.use.name === `mcp__${server}__open_doc` ? ev.use.input?.slug : undefined;
    if (typeof s === 'string' && SLUG_PATTERN.test(s)) out.push(s);
  }
  return out;
}

/**
 * Binding board size: width always, height when not null (landing = free height). `heightMode: 'min'` = height ≥ the
 * requested one whatever the rubric version (viewport, content may scroll: D).
 */
export type BoardSpec = { width: number; height: number | null; heightMode?: 'min' };

/**
 * Size specs of the golden prompts (golden set "Ukuran mengikat"): A width 1440, B 390×844, C 1440×1024 (exact),
 * D width 390 with viewport 844 (height ≥ 844, always), E 1440×900 (exact). Other prompts: no spec.
 */
export const GOLDEN_BOARD_SPECS: Readonly<Record<string, BoardSpec>> = {
  A: { width: 1440, height: null },
  B: { width: 390, height: 844 },
  C: { width: 1440, height: 1024 },
  D: { width: 390, height: 844, heightMode: 'min' },
  E: { width: 1440, height: 900 },
};

/**
 * Binding size rule. `exact` = width and height exactly the same (rubric < 2.2). `mobile-min-height` (rubric ≥ 2.2) =
 * for mobile screen specs (fixed height, width ≤ 480) the same width and height ≥ the requested one (one long scrolling
 * board is valid); other specs stay exact. The same rule applies to Lakar (gate) and pen.dev (rule 4).
 */
export type SizeRule = 'exact' | 'mobile-min-height';

/** First rubric version with the symmetric mobile size rule (height ≥ the requested one). */
export const MOBILE_MIN_HEIGHT_RUBRIC = '2.2';
/** Maximum width of a spec that counts as a mobile screen. */
export const MOBILE_MAX_WIDTH = 480;

/** `a` ≥ `b` for dotted versions (`2.10` > `2.9`); an unreadable version → false. */
export function versionAtLeast(a: string | undefined, b: string): boolean {
  if (!a || !/^\d+(\.\d+)*$/.test(a)) return false;
  const x = a.split('.').map(Number);
  const y = b.split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d > 0;
  }
  return true;
}

/** Size rule for the rubric version frozen by a run (pure): < 2.2 or unknown → `exact`. */
export function sizeRuleFor(rubricVersion: string | undefined): SizeRule {
  return versionAtLeast(rubricVersion, MOBILE_MIN_HEIGHT_RUBRIC) ? 'mobile-min-height' : 'exact';
}

/** Board size problems against the spec (pure). No boards → a problem; no spec → only check that there is a board. */
export function boardSizeProblemsFor(spec: BoardSpec | undefined, boards: readonly { id: string; width: number; height: number }[], rule: SizeRule = 'exact'): string[] {
  if (!boards.length) return ['no boards'];
  if (!spec) return [];
  const out: string[] = [];
  const mobileMin = spec.heightMode === 'min' || (rule === 'mobile-min-height' && spec.height !== null && spec.width <= MOBILE_MAX_WIDTH);
  for (const b of boards) {
    if (spec.height === null) {
      if (b.width !== spec.width) out.push(`board ${b.id} width ${b.width} ≠ ${spec.width}`);
    } else if (mobileMin) {
      if (b.width !== spec.width || b.height < spec.height) out.push(`board ${b.id} ${b.width}×${b.height} ≠ ${spec.width}×≥${spec.height}`);
    } else if (b.width !== spec.width || b.height !== spec.height) out.push(`board ${b.id} ${b.width}×${b.height} ≠ ${spec.width}×${spec.height}`);
  }
  return out;
}

/**
 * Binding board sizes (gate): A all boards 1440 wide; B all boards 390×844 (rubric ≥ 2.2: 390 × ≥ 844);
 * C 1440×1024 and E 1440×900 exact; D 390 × ≥ 844 whatever the rubric version.
 */
export function boardSizeProblems(promptId: string, boards: readonly { id: string; width: number; height: number }[], rule: SizeRule = 'exact'): string[] {
  return boardSizeProblemsFor(GOLDEN_BOARD_SPECS[promptId], boards, rule);
}

export type LakarExtra = {
  slug: string | undefined;
  opened: string[];
  boards: LakardBoard[];
  layout: Pick<LayoutCheck, 'rev' | 'summary' | 'findings' | 'boards'> | undefined;
  docPath: string | undefined;
  historyPath: string | undefined;
  daemonBefore: DaemonState | undefined;
  daemonAfter: DaemonState | undefined;
  docsBefore: number;
};

export type LakarRunRecord = RunRecord & { lakar: LakarExtra };

export type RunLakarInput = {
  runId: string;
  prompt: string;
  promptId: string;
  outDir: string;
  config: ProtocolConfig;
  client?: LakardClient;
  /** For tests. */
  command?: string;
  prefixArgs?: string[];
  mcpConfig?: string;
  runsRoot?: string;
  systemd?: () => SystemdInfo;
};

/** One Lakar run. Preflight fails → `aborted` (claude is not called); old document → `invalid`. */
export async function runLakar(i: RunLakarInput): Promise<LakarRunRecord> {
  const client = i.client ?? new LakardClient();
  const sd = i.systemd ?? (() => systemdShow(LAKARD_UNIT, true));
  const runsRoot = i.runsRoot ?? RUNS_ROOT;
  const mcpConfig = i.mcpConfig ?? LAKAR_MCP_CONFIG;
  const rec: LakarRunRecord = {
    ...emptyRecord({ runId: i.runId, promptId: i.promptId, attempt: 1 }),
    lakar: { slug: undefined, opened: [], boards: [], layout: undefined, docPath: undefined, historyPath: undefined, daemonBefore: undefined, daemonAfter: undefined, docsBefore: 0 },
  };
  mkdirSync(i.outDir, { recursive: false });

  // 1. preflight per run + document snapshot
  let status: LakardStatus | undefined;
  try {
    status = await client.status();
  } catch (e) {
    rec.reason = `preflight: ${errorMessage(e)}`;
    return rec;
  }
  const problems = lakarPreflightProblems(status, mcpServerNames(mcpConfig));
  if (problems.length) {
    rec.reason = `preflight: ${problems.join('; ')}`;
    return rec;
  }
  const docsDir = join(status.dataDir, 'docs');
  const before = snapshotLakarDocs(docsDir);
  rec.lakar.docsBefore = before.length;
  writeFileSync(join(i.outDir, 'docs-before.json'), `${JSON.stringify(before, null, 1)}\n`);
  // 2. reconnect status before
  rec.lakar.daemonBefore = daemonState(status, sd());

  // 3. claude -p (measured time)
  const run = await runClaude({
    prompt: i.prompt,
    mcpConfig,
    allowedTools: LAKAR_ALLOWED_TOOLS,
    config: i.config,
    outDir: i.outDir,
    validateInit: (init) => validateInit(init, LAKAR_INIT_RULES),
    forbiddenCwdRoot: REPO_ROOT,
    ...(i.command ? { command: i.command } : {}),
    ...(i.prefixArgs ? { prefixArgs: i.prefixArgs } : {}),
    onLine: ({ t, line }) => {
      for (const slug of openDocSlugsInLine(line)) appendFileSync(join(i.outDir, LAKAR_DOCS_LOG), `${JSON.stringify({ t: Math.round(t), slug })}\n`);
    },
  });
  const m = computeMetrics(run.lines, LAKAR_INIT_RULES, { exitCode: run.exitCode, timedOut: run.timedOut });
  applyMetrics(rec, m, run, i.outDir, i.runId);

  // 2'. reconnect status after (before the harness work, so the harness exports do not get mixed in)
  let after: LakardStatus | undefined;
  try {
    after = await client.status();
  } catch {
    after = undefined;
  }
  rec.lakar.daemonAfter = daemonState(after, sd());
  if (m.status === 'invalid') return rec;

  // 4. slug from the transcript (outside the time)
  const found = findCommittedSlug(run.lines);
  rec.lakar.slug = found.slug;
  rec.lakar.opened = found.opened;
  const fail = (reason: string) => {
    if (rec.status === 'success') rec.status = 'failed';
    rec.reason = `${rec.reason ? `${rec.reason}; ` : ''}${reason}`;
  };
  if (!found.slug) {
    fail('no_doc: no open_doc was followed by a successful execute');
    return rec;
  }
  if (before.some((d) => d.name === `${found.slug}.lakar.json`)) {
    rec.status = 'invalid';
    // `isFinalRun` matches the prefix `dokumen lama` in stored runs.
    rec.reason = `dokumen lama: ${found.slug} already existed before the run`;
    return rec;
  }
  const docFile = join(docsDir, `${found.slug}.lakar.json`);
  if (!existsSync(docFile)) {
    fail(`document ${found.slug} does not exist in ${docsDir}`);
    return rec;
  }

  // 5. harness session → open → boards → layout-check → export at scale 1 per board; exclusive copies
  try {
    await client.createSession(LAKAR_VERSION, SCHEMA_VERSION);
    await client.openDoc(found.slug);
    const docDir = join(i.outDir, 'doc');
    mkdirSync(docDir);
    const docDest = join(docDir, `${found.slug}.lakar.json`);
    copyExclusive(docFile, docDest, runsRoot);
    rec.lakar.docPath = relative(REPO_ROOT, docDest);
    const hist = join(docsDir, `${found.slug}.history.jsonl`);
    if (existsSync(hist)) {
      const histDest = join(docDir, `${found.slug}.history.jsonl`);
      copyExclusive(hist, histDest, runsRoot);
      rec.lakar.historyPath = relative(REPO_ROOT, histDest);
    }
    const { boards } = await client.boards();
    rec.lakar.boards = boards;
    const lc = await client.layoutCheck();
    rec.lakar.layout = { rev: lc.rev, summary: lc.summary, findings: lc.findings, boards: lc.boards };
    writeFileSync(join(i.outDir, 'layout-check.json'), `${JSON.stringify(lc, null, 1)}\n`);
    rec.frames = boards.map((b) => ({ id: b.id, name: b.name, width: b.width, height: b.height }));
    if (boards.length) {
      const pngDir = join(i.outDir, 'png');
      mkdirSync(pngDir);
      for (const f of rec.frames) {
        const ex = await client.exportPng(f.id);
        const dest = join(pngDir, `${f.id}.png`);
        copyExclusive(ex.path, dest, runsRoot);
        const sz = readPngSizeFile(dest);
        Object.assign(f, { png: relative(REPO_ROOT, dest), pngWidth: sz.width, pngHeight: sz.height });
        if (pngScaleMismatch(f, sz)) rec.pngScaleMismatch = true;
      }
    } else if (rec.status === 'success') fail('no_frames');
  } catch (e) {
    fail(`post: ${errorMessage(e)}`);
  }
  return rec;
}
