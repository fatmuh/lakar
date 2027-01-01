// System reads for a round: systemd show, file/directory hashes, md5 of existing .pen files, git HEAD/status (read only),
// plus the lakard restart (user service) before a round, the newest dist mtime (proof that lakard loaded the current build), and
// the only pen-desktop restart (`restartPenDesktopAfterSeries`, Adam's permission: once per iteration/round that
// runs pen.dev, after the last pen.dev run; used by the practice series, the effects series and round).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { errorMessage } from '@lakar/schema';
import { REPO_ROOT } from './protocol.js';

export type SystemdInfo = { NRestarts?: string; ActiveEnterTimestamp?: string; MainPID?: string; ActiveState?: string; error?: string };

/** `systemctl [--user] show -p NRestarts,ActiveEnterTimestamp,MainPID,ActiveState <unit>` (read only). */
export function systemdShow(unit: string, user: boolean): SystemdInfo {
  try {
    const out = execFileSync('systemctl', [...(user ? ['--user'] : []), 'show', '-p', 'NRestarts,ActiveEnterTimestamp,MainPID,ActiveState', unit], { encoding: 'utf8' });
    const info: SystemdInfo = {};
    for (const l of out.split('\n')) {
      const i = l.indexOf('=');
      if (i > 0) (info as Record<string, string>)[l.slice(0, i)] = l.slice(i + 1);
    }
    return info;
  } catch (e) {
    return { error: errorMessage(e) };
  }
}

/** `systemctl --user restart <unit>` (used only for lakard; pen-* services do not go through here, see `restartPenDesktopAfterSeries`). */
export function restartUserUnit(unit: string): void {
  if (unit.startsWith('pen-')) throw new Error(`restarting ${unit} is not allowed`);
  execFileSync('systemctl', ['--user', 'restart', unit], { encoding: 'utf8' });
}

export const PEN_DESKTOP_UNIT = 'pen-desktop';
/** Time limit for pen-desktop to be active + the pencil MCP to answer after a restart (ms). */
export const PEN_DESKTOP_RESTART_TIMEOUT_MS = 120_000;

export type PenDesktopRestart = { ok: boolean; ms: number; detail: string };

export type PenDesktopRestartDeps = {
  /** `systemctl restart pen-desktop` (system unit). */
  restart: () => void;
  /** `systemctl is-active pen-desktop`. */
  isActive: () => string;
  /** One read call to the pencil MCP (e.g. `get_app_state`); throws on failure. Limited by the time left (it may hang). */
  probe: () => Promise<void>;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  timeoutMs?: number;
};

/**
 * Restart pen-desktop **after** the pen.dev series of one iteration/round is done (practice, effects, round; Adam's permission), then wait for
 * `is-active` and one successful read call to the pencil MCP, max 120 s (+ one wait interval). A probe that hangs
 * is cut off by the time left. Never throws: the result (success/failure, duration) goes in the report and judging still runs.
 * Not called with `--reuse-pendev`, `--dry-run`, or when that invocation had no pen.dev run.
 */
export async function restartPenDesktopAfterSeries(deps: PenDesktopRestartDeps): Promise<PenDesktopRestart> {
  const t0 = deps.now();
  const limit = deps.timeoutMs ?? PEN_DESKTOP_RESTART_TIMEOUT_MS;
  const elapsed = () => deps.now() - t0;
  try {
    deps.restart();
  } catch (e) {
    return { ok: false, ms: elapsed(), detail: `systemctl restart ${PEN_DESKTOP_UNIT} failed: ${errorMessage(e)}` };
  }
  let state = '';
  let lastErr = '';
  while (elapsed() <= limit) {
    state = deps.isActive();
    if (state === 'active') {
      try {
        await withTimeout(deps.probe(), limit - elapsed());
        return { ok: true, ms: elapsed(), detail: `${PEN_DESKTOP_UNIT} active; the pencil MCP answered a read call` };
      } catch (e) {
        lastErr = errorMessage(e);
      }
    }
    await deps.sleep(2_000);
  }
  return { ok: false, ms: elapsed(), detail: `the ${Math.round(limit / 1000)} s limit passed: is-active ${state || '?'}${lastErr ? `; pencil MCP: ${lastErr}` : ''}` };
}

/**
 * The pen-desktop restart step after a series (practice, effects, round): pen.dev reused → the reason, no restart;
 * this invocation had a pen.dev run → `restart()` once, with the result written to `file`; otherwise the result stored in
 * `file` by an earlier invocation (`--resume`) or the reason "no pen.dev run".
 */
export async function penDesktopRestartStep(o: {
  pendevRan: number;
  reusedFrom?: string | undefined;
  file: string;
  restart: () => Promise<PenDesktopRestart>;
}): Promise<{ result: PenDesktopRestart | string; ran: boolean }> {
  if (o.reusedFrom !== undefined) return { result: `pen.dev reused from ${o.reusedFrom}`, ran: false };
  if (o.pendevRan > 0) {
    const result = await o.restart();
    writeFileSync(o.file, `${JSON.stringify(result, null, 1)}\n`);
    return { result, ran: true };
  }
  let stored: PenDesktopRestart | undefined;
  try {
    stored = existsSync(o.file) ? (JSON.parse(readFileSync(o.file, 'utf8')) as PenDesktopRestart) : undefined;
  } catch {
    stored = undefined;
  }
  return { result: stored ?? 'no pen.dev run in this invocation', ran: false };
}

/** `p`, or reject after `ms` (the timer is cleared; it does not keep the process alive). */
async function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`the probe did not answer within ${Math.max(0, Math.round(ms / 1000))} s`)), Math.max(0, ms));
    timer.unref?.();
  });
  p.catch(() => undefined);
  try {
    return await Promise.race([p, limit]);
  } finally {
    clearTimeout(timer);
  }
}

/** Real dependencies of `restartPenDesktopAfterSeries` (the caller injects the probe: a pencil MCP client). */
export function penDesktopRestartDeps(probe: () => Promise<void>): PenDesktopRestartDeps {
  return {
    restart: () => execFileSync('systemctl', ['restart', PEN_DESKTOP_UNIT], { encoding: 'utf8' }),
    isActive: () => isActive(PEN_DESKTOP_UNIT, false),
    probe,
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    now: () => Date.now(),
  };
}

export function isActive(unit: string, user: boolean): string {
  try {
    return execFileSync('systemctl', [...(user ? ['--user'] : []), 'is-active', unit], { encoding: 'utf8' }).trim();
  } catch (e) {
    return String((e as { stdout?: string }).stdout ?? '').trim() || 'unknown';
  }
}

export const sha256 = (b: Uint8Array | string): string => createHash('sha256').update(b).digest('hex');
export const md5 = (b: Uint8Array): string => createHash('md5').update(b).digest('hex');

function walk(dir: string, filter: (path: string) => boolean, out: string[] = []): string[] {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const d of entries) {
    const p = join(dir, d.name);
    if (d.isDirectory()) walk(p, filter, out);
    else if (d.isFile() && filter(p)) out.push(p);
  }
  return out;
}

/** sha256 of a directory: sha256 over the sorted lines `<file sha256>  <relative path>`. */
export function sha256Dir(dir: string): string {
  const files = walk(dir, () => true).sort();
  return sha256(files.map((f) => `${sha256(readFileSync(f))}  ${relative(dir, f)}`).join('\n'));
}

/** mtime (ms) of the newest file in `dir` (recursive); undefined when there are no files. */
export function newestMtimeMs(dir: string): number | undefined {
  let max: number | undefined;
  for (const f of walk(dir, () => true)) {
    const m = statSync(f).mtimeMs;
    if (max === undefined || m > max) max = m;
  }
  return max;
}

/** The guarded .pen directories (md5 before/after a round). .pen contents are only read as bytes for the hash. */
const PEN_GUARD_DIRS = ['/root/.pencil/documents', join(REPO_ROOT, 'design'), '/root/comprice', '/opt/pen'];

/** md5 of every `.pen` in `dirs` (path → md5). */
export function md5PenFiles(dirs: readonly string[] = PEN_GUARD_DIRS): Record<string, string> {
  const out: Record<string, string> = {};
  for (const d of dirs) {
    if (!existsSync(d) || !statSync(d).isDirectory()) continue;
    for (const f of walk(d, (p) => p.endsWith('.pen'))) out[f] = md5(readFileSync(f));
  }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)));
}

/** Compare md5 before/after: existing files that changed or are missing (new files are ignored). */
export function comparePenHashes(before: Record<string, string>, after: Record<string, string>): { changed: string[]; removed: string[]; added: string[] } {
  const changed: string[] = [];
  const removed: string[] = [];
  for (const [p, h] of Object.entries(before)) {
    if (!(p in after)) removed.push(p);
    else if (after[p] !== h) changed.push(p);
  }
  return { changed, removed, added: Object.keys(after).filter((p) => !(p in before)) };
}

export function git(repo: string, args: string[]): string {
  return execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
}

/** `git status --porcelain [-- paths]` as is (the leading space of the status column is kept; only the final newline is removed). */
export function gitPorcelain(repo: string, paths: readonly string[] = []): string {
  return execFileSync('git', ['-C', repo, 'status', '--porcelain', ...(paths.length ? ['--', ...paths] : [])], { encoding: 'utf8' }).trimEnd();
}
