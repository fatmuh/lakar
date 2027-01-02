// Index of pen.dev baselines per prompt: `bench/baseline-pendev.json` (G0, migrated A/B) + `bench/baseline-pendev-<IDS>-<date>.json`
// (story 11 and later). Each prompt uses the newest baseline (`date`) that covers it; the guard compares the hash per prompt
// (`promptHash`), the model, Claude Code and pen.dev desktop. A baseline without `promptHashes` = a problem (no fallback to the whole hash).
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { errorMessage } from '@lakar/schema';
import { BENCH_ROOT } from './protocol.js';

export const BASELINE_FILE = /^baseline-pendev(?:-[A-Z]+-\d{4}-\d{2}-\d{2})?\.json$/;
export const PENDEV_DESKTOP_KEY = 'pen.dev desktop (X-AppImage-Version)';

/** Base name of the `pendev-baseline` output per prompt (without extension): `baseline-pendev-CDE-2026-11-19`. */
export function baselineBaseName(ids: readonly string[], date: string): string {
  return `baseline-pendev-${ids.join('')}-${date}`;
}

/** First version in `claude --version` ("2.1.325 (Claude Code)" → "2.1.325"). */
export const claudeSemver = (v: string): string => v.trim().split(/\s+/)[0] ?? '';

/** Output paths of `pendev-baseline` per prompt in `benchRoot`. */
export function baselineOutputPaths(benchRoot: string, ids: readonly string[], date: string): { md: string; json: string } {
  const base = join(benchRoot, baselineBaseName(ids, date));
  return { md: `${base}.md`, json: `${base}.json` };
}

/** Outputs that already exist (exclusive: not empty → `pendev-baseline` exits 64, never overwrites). */
export function existingOutputs(out: { md: string; json: string }, exists: (f: string) => boolean): string[] {
  return [out.md, out.json].filter((f) => exists(f));
}

export type BaselineEntry = {
  prompt: string;
  promptHash: string;
  model: string | undefined;
  claude: string | undefined;
  pendevDesktop: string | undefined;
  medianWallMs: number | undefined;
  medianCostUsd: number | undefined;
  /** Path relative to the repo (`bench/<file>`). */
  source: string;
  date: string;
};

export type BaselineIndex = {
  byPrompt: Record<string, BaselineEntry>;
  /** Baselines that cover the same prompt but are older (recorded, not used). */
  superseded: BaselineEntry[];
  /** Prompts recorded in a file with successes < runsPerPrompt (not used). */
  incomplete: string[];
  /** File problems (no `promptHashes`, unreadable). Always a freeze problem. */
  fileProblems: string[];
  files: string[];
};

type BaselineJson = {
  date?: string;
  model?: string;
  claudeVersion?: string;
  toolVersions?: Record<string, string | undefined>;
  promptHashes?: Record<string, string>;
  runsPerPrompt?: number;
  summary?: { prompt: string; successes?: number; wallMs?: { median?: number }; costUsd?: { median?: number } }[];
};

/** Index per prompt from the contents of the baseline files (pure). The order of `files` does not matter: the newest `date` wins. */
export function indexBaselines(files: readonly { source: string; json?: unknown; error?: string }[]): BaselineIndex {
  const idx: BaselineIndex = { byPrompt: {}, superseded: [], incomplete: [], fileProblems: [], files: files.map((f) => f.source) };
  const all: BaselineEntry[] = [];
  for (const f of files) {
    if (f.error !== undefined) {
      idx.fileProblems.push(`${f.source}: could not be read (${f.error})`);
      continue;
    }
    const b = (f.json ?? {}) as BaselineJson;
    if (!b.promptHashes || typeof b.promptHashes !== 'object' || !Object.keys(b.promptHashes).length) {
      idx.fileProblems.push(`${f.source}: no promptHashes (the whole protocol hash is not used as a guard; migrate it or measure again)`);
      continue;
    }
    for (const [prompt, promptHash] of Object.entries(b.promptHashes)) {
      const s = b.summary?.find((x) => x.prompt === prompt);
      if (!s || (b.runsPerPrompt !== undefined && (s.successes ?? 0) < b.runsPerPrompt)) {
        idx.incomplete.push(`${f.source}: prompt ${prompt} successes ${s?.successes ?? 0} < ${b.runsPerPrompt ?? '?'}`);
        continue;
      }
      all.push({
        prompt,
        promptHash,
        model: b.model,
        claude: b.claudeVersion,
        pendevDesktop: b.toolVersions?.[PENDEV_DESKTOP_KEY],
        medianWallMs: s.wallMs?.median,
        medianCostUsd: s.costUsd?.median,
        source: f.source,
        date: b.date ?? '',
      });
    }
  }
  for (const e of all) {
    const cur = idx.byPrompt[e.prompt];
    if (!cur) idx.byPrompt[e.prompt] = e;
    else if (e.date > cur.date) {
      idx.superseded.push(cur);
      idx.byPrompt[e.prompt] = e;
    } else idx.superseded.push(e);
  }
  return idx;
}

/** Read all baseline files in `benchRoot` (`baseline-pendev.json` + `baseline-pendev-<IDS>-<date>.json`). */
export function loadBaselines(benchRoot = BENCH_ROOT): BaselineIndex {
  const names = existsSync(benchRoot) ? readdirSync(benchRoot).filter((f) => BASELINE_FILE.test(f)).sort() : [];
  return indexBaselines(
    names.map((n) => {
      const source = `bench/${n}`;
      try {
        return { source, json: JSON.parse(readFileSync(join(benchRoot, n), 'utf8')) as unknown };
      } catch (e) {
        return { source, error: errorMessage(e) };
      }
    }),
  );
}

export type BaselineCurrent = {
  /** Current hash per prompt (`promptHashes(protocol)`). */
  promptHashes: Record<string, string>;
  /** When given, also compared with the baseline per prompt (official rounds, `pendev-baseline`). */
  model?: string;
  claude?: string;
  /** `null` = checked and unreadable; `undefined` = not checked. */
  pendevDesktop?: string | null;
};

/** Baseline problems per prompt (pure): file problems, baseline not measured yet, prompt hash ≠ baseline, versions ≠ baseline. */
export function baselineProblems(index: BaselineIndex, current: BaselineCurrent, ids: readonly string[]): string[] {
  const out = [...index.fileProblems];
  const missing = ids.filter((id) => !index.byPrompt[id]);
  if (missing.length) out.push(`baseline ${missing.join(', ')} not measured yet`);
  for (const id of ids) {
    const b = index.byPrompt[id];
    if (!b) continue;
    const now = current.promptHashes[id];
    if (now !== b.promptHash) out.push(`prompt ${id} hash ${now ?? '(none)'} ≠ baseline ${b.promptHash} (${b.source})`);
    const cmp = (name: string, x: string | undefined, base: string | undefined) => {
      if (x !== base) out.push(`${name} ${id}: ${x ?? '(unreadable)'} ≠ baseline ${base ?? '(none)'} (${b.source}); the pen.dev baseline is not comparable`);
    };
    if (current.model !== undefined) cmp('model', current.model, b.model);
    if (current.claude !== undefined) cmp('claude', claudeSemver(current.claude), b.claude);
    if (current.pendevDesktop !== undefined) cmp('pen.dev desktop', current.pendevDesktop ?? undefined, b.pendevDesktop);
  }
  return out;
}

export type PendevBaselineArgs = { prompts: string[] | undefined; dryRun: boolean };

/** Arguments of `pendev-baseline [--prompts X,Y] [--dry-run]` (pure); `--prompts` is sorted by `promptIds`. */
export function parsePendevBaselineArgs(args: readonly string[], promptIds: readonly string[]): { ok: true; value: PendevBaselineArgs } | { ok: false; error: string } {
  let prompts: string[] | undefined;
  let dryRun = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === '--') continue;
    if (a === '--dry-run') {
      dryRun = true;
      continue;
    }
    let v: string;
    if (a === '--prompts') v = args[++i] ?? '';
    else if (a.startsWith('--prompts=')) v = a.slice('--prompts='.length);
    else return { ok: false, error: `unknown argument: ${a}` };
    const ids = v.split(',').map((x) => x.trim());
    const bad = ids.filter((x) => !promptIds.includes(x));
    if (bad.length) return { ok: false, error: `--prompts ${JSON.stringify(v)}: unknown prompt ${bad.map((x) => JSON.stringify(x)).join(', ')} (protocol: ${promptIds.join(', ')})` };
    if (new Set(ids).size !== ids.length) return { ok: false, error: `--prompts ${JSON.stringify(v)}: duplicate prompt` };
    prompts = promptIds.filter((x) => ids.includes(x));
  }
  return { ok: true, value: { prompts, dryRun } };
}

/** Prompts in `ids` without a valid baseline (problems per prompt; file problems do not count here). */
export function promptsWithoutValidBaseline(index: BaselineIndex, current: BaselineCurrent, ids: readonly string[]): string[] {
  const clean: BaselineIndex = { ...index, fileProblems: [] };
  return ids.filter((id) => baselineProblems(clean, current, [id]).length > 0);
}
