// Generic runner for `claude -p --output-format stream-json`: a monotonic timestamp per line on arrival,
// the raw transcript byte-identical in stream.jsonl, timestamps in timing.json. Knows nothing about pen.dev.
import { spawn } from 'node:child_process';
import { createWriteStream, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import type { ProtocolConfig } from './protocol.js';
import { parseInit, type InitInfo, type TimedLine } from './stream-metrics.js';

export type BuildArgsInput = {
  prompt: string;
  config: Pick<ProtocolConfig, 'model' | 'claudeArgs'>;
  mcpConfig: string;
  allowedTools: string;
};

/** `claude` argv (without the program name). Only `--mcp-config` and `--allowedTools` differ between tools. */
export function buildArgs({ prompt, config, mcpConfig, allowedTools }: BuildArgsInput): string[] {
  return ['-p', prompt, '--model', config.model, ...config.claudeArgs, '--mcp-config', mcpConfig, '--allowedTools', allowedTools];
}

/** env of the claude process: the caller's env without variables that start with `envScrubPrefixes`, plus `config.env`. */
export function buildEnv(base: NodeJS.ProcessEnv, config: Pick<ProtocolConfig, 'env' | 'envScrubPrefixes'>): { env: Record<string, string>; scrubbed: string[] } {
  const env: Record<string, string> = {};
  const scrubbed: string[] = [];
  for (const [k, v] of Object.entries(base)) {
    if (v === undefined) continue;
    if (config.envScrubPrefixes.some((p) => k.startsWith(p))) scrubbed.push(k);
    else env[k] = v;
  }
  return { env: { ...env, ...config.env }, scrubbed: scrubbed.sort() };
}

/** Quote argv for printing (sh-compatible; empty string → ""). */
export function shellQuote(args: readonly string[]): string {
  return args.map((a) => (a === '' ? '""' : /^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`)).join(' ');
}

export type RunClaudeOptions = {
  /** Design agent: `buildArgs` builds argv from these three fields (required when `rawArgs` is not given). */
  prompt?: string;
  mcpConfig?: string;
  allowedTools?: string;
  /** Raw argv (without the program name) that replaces `buildArgs`, e.g. the judge with `--input-format stream-json`. */
  rawArgs?: string[];
  /** Written to the process's stdin, then stdin is closed (stream-json input). Without it stdin = 'ignore'. */
  stdin?: string | Buffer;
  config: ProtocolConfig;
  outDir: string;
  /** Called when the init event arrives; problems ≠ [] → the process is stopped at once. */
  validateInit?: (init: InitInfo) => string[];
  /** For tests: a program that stands in for `claude`, and the arguments before it. */
  command?: string;
  prefixArgs?: string[];
  /** Root that must not contain the run's cwd (default: not checked here). */
  forbiddenCwdRoot?: string;
  /** Called for every stdout line on arrival (e.g. immediate logging); hook errors are swallowed so the run does not die. */
  onLine?: (l: TimedLine) => void;
};

export type RunClaudeResult = {
  argv: string[];
  cwd: string;
  lines: TimedLine[];
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  killedForInvalidInit: string[] | undefined;
  startedAt: string;
  stdoutBytes: number;
  scrubbedEnv: string[];
};

const KILL_GRACE_MS = 5_000;

export async function runClaude(opts: RunClaudeOptions): Promise<RunClaudeResult> {
  let argv: string[];
  if (opts.rawArgs) argv = [...opts.rawArgs];
  else {
    if (opts.prompt === undefined || opts.mcpConfig === undefined || opts.allowedTools === undefined) throw new Error('runClaude: prompt, mcpConfig and allowedTools are required without rawArgs');
    argv = buildArgs({ prompt: opts.prompt, config: opts.config, mcpConfig: opts.mcpConfig, allowedTools: opts.allowedTools });
  }
  // The real path (macOS: /var → /private/var), so it equals the `process.cwd()` the claude process sees.
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'lakar-bench-')));
  if (opts.forbiddenCwdRoot) {
    const root = resolve(opts.forbiddenCwdRoot);
    if (cwd === root || cwd.startsWith(`${root}/`)) {
      rmSync(cwd, { recursive: true, force: true });
      throw new Error(`the run's cwd ${cwd} is under ${root}`);
    }
  }
  const { env, scrubbed } = buildEnv(process.env, opts.config);
  const stdoutFile = createWriteStream(join(opts.outDir, 'stream.jsonl'), { flags: 'wx' });
  const stderrFile = createWriteStream(join(opts.outDir, 'stderr.txt'), { flags: 'wx' });
  // A failed open/write (e.g. the file already exists, flag `wx`) is recorded and thrown after the process ends and
  // the cleanup has run, instead of an 'error' event without a listener that brings the whole harness down.
  const fileErrors: Error[] = [];
  for (const f of [stdoutFile, stderrFile]) f.on('error', (e) => fileErrors.push(e));
  // The transcript files must be open before spawning: a failed open (e.g. EEXIST) → stop without running a paid agent.
  await Promise.all([stdoutFile, stderrFile].map((f) => new Promise<void>((r) => (f.pending ? f.once('ready', () => r()).once('error', () => r()) : r()))));
  if (fileErrors.length) {
    for (const f of [stdoutFile, stderrFile]) f.destroy();
    rmSync(cwd, { recursive: true, force: true });
    throw new Error(`could not write the run transcript: ${fileErrors.map((e) => e.message).join('; ')}`);
  }
  const lines: TimedLine[] = [];
  let pending: Buffer[] = [];
  let stdoutBytes = 0;
  let timedOut = false;
  let killedForInvalidInit: string[] | undefined;
  let initSeen = false;
  const startedAt = new Date().toISOString();

  const t0 = performance.now();
  const child = spawn(opts.command ?? 'claude', [...(opts.prefixArgs ?? []), ...argv], { cwd, env, stdio: [opts.stdin === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
  if (opts.stdin !== undefined) {
    // EPIPE when the process exits first: ignored (the exit/transcript shows the result).
    child.stdin!.on('error', () => {});
    child.stdin!.end(opts.stdin);
  }

  const kill = () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.kill('SIGTERM');
    setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }, KILL_GRACE_MS).unref();
  };

  const onLine = (t: number, buf: Buffer) => {
    const line = buf.toString('utf8').replace(/\r$/, '');
    lines.push({ t, line });
    if (opts.onLine) {
      try {
        opts.onLine({ t, line });
      } catch {
        /* a caller's hook must not stop the run */
      }
    }
    if (initSeen || !opts.validateInit || !line.includes('"init"')) return;
    try {
      const ev = JSON.parse(line);
      if (ev?.type === 'system' && ev.subtype === 'init') {
        initSeen = true;
        const problems = opts.validateInit(parseInit(ev));
        if (problems.length) {
          killedForInvalidInit = problems;
          kill();
        }
      }
    } catch {
      /* non-JSON line: stored raw, ignored */
    }
  };

  child.stdout!.on('data', (chunk: Buffer) => {
    const t = performance.now() - t0;
    stdoutFile.write(chunk);
    stdoutBytes += chunk.length;
    let start = 0;
    for (let i = chunk.indexOf(10); i >= 0; i = chunk.indexOf(10, start)) {
      pending.push(chunk.subarray(start, i));
      onLine(t, Buffer.concat(pending));
      pending = [];
      start = i + 1;
    }
    if (start < chunk.length) pending.push(chunk.subarray(start));
  });
  child.stderr!.on('data', (chunk: Buffer) => stderrFile.write(chunk));

  const timer = setTimeout(() => {
    timedOut = true;
    kill();
  }, opts.config.timeoutMs);

  let exitCode: number | null;
  let signal: string | null;
  try {
    ({ exitCode, signal } = await new Promise<{ exitCode: number | null; signal: string | null }>((res, rej) => {
      child.on('error', rej);
      child.on('close', (code, sig) => res({ exitCode: code, signal: sig }));
    }));
    if (pending.length) onLine(performance.now() - t0, Buffer.concat(pending));
  } finally {
    // Always: timers cleared, streams closed, tmp cwd deleted (also on a spawn 'error').
    clearTimeout(timer);
    await Promise.all([new Promise((r) => stdoutFile.end(r)), new Promise((r) => stderrFile.end(r))]);
    rmSync(cwd, { recursive: true, force: true });
  }
  if (fileErrors.length) throw new Error(`could not write the run transcript: ${fileErrors.map((e) => e.message).join('; ')}`);

  writeFileSync(
    join(opts.outDir, 'timing.json'),
    `${JSON.stringify(
      {
        clock: 'performance.now() ms since spawn; t = when the chunk with the end of the line arrived',
        startedAt,
        exitCode,
        signal,
        timedOut,
        killedForInvalidInit: killedForInvalidInit ?? null,
        lines: lines.map((l, i) => ({ i, t: Math.round(l.t * 1000) / 1000, bytes: Buffer.byteLength(l.line) })),
      },
      null,
      1,
    )}\n`,
    { flag: 'wx' },
  );
  return { argv, cwd, lines, exitCode, signal, timedOut, killedForInvalidInit, startedAt, stdoutBytes, scrubbedEnv: scrubbed };
}
