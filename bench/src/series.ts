// Pure series decisions (no IO): next runs, report status + CLI exit code, and the PNG scale check.
import type { BaselineReport, RunRecord } from './report.js';

export type SeriesRules = { promptIds: readonly string[]; runsPerPrompt: number; maxAttemptsPerPrompt: number };

const successes = (runs: readonly RunRecord[], p: string) => runs.filter((r) => r.prompt === p && r.status === 'success').length;
const attempts = (runs: readonly RunRecord[], p: string) => runs.filter((r) => r.prompt === p).length;

/** Prompts that still need runs: < runsPerPrompt successes and < maxAttemptsPerPrompt attempts. */
export function needsRun(runs: readonly RunRecord[], p: string, rules: SeriesRules): boolean {
  return successes(runs, p) < rules.runsPerPrompt && attempts(runs, p) < rules.maxAttemptsPerPrompt;
}

/** An `aborted`/`invalid` run stops the series (setup failure, not counted). */
export function isFatal(rec: RunRecord): boolean {
  return rec.status === 'aborted' || rec.status === 'invalid';
}

/**
 * Report status and CLI exit code.
 * 1 = series stopped (aborted/invalid), 2 = successes < runsPerPrompt for one of the prompts, 3 = there is a png_scale_mismatch, 0 = complete.
 */
export function seriesOutcome(runs: readonly RunRecord[], rules: SeriesRules, fatal: string | undefined): { status: BaselineReport['status']; exitCode: number } {
  const complete = rules.promptIds.every((p) => successes(runs, p) >= rules.runsPerPrompt);
  if (fatal) return { status: 'dibatalkan', exitCode: 1 };
  if (!complete) return { status: 'tidak lengkap', exitCode: 2 };
  if (runs.some((r) => r.pngScaleMismatch)) return { status: 'lengkap', exitCode: 3 };
  return { status: 'lengkap', exitCode: 0 };
}

/** true when there is no PNG or IHDR ≠ the frame size (scale 1). */
export function pngScaleMismatch(frame: { width: number; height: number }, png: { width: number; height: number } | undefined): boolean {
  return !png || png.width !== Math.round(frame.width) || png.height !== Math.round(frame.height);
}
