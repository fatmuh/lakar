// pen.dev baseline report (md + json). The `RunRecord` type is also used by Lakar runs and round reports (round/).
import { summarize, type Summary } from './stats.js';

export type RunRecordStatus = 'success' | 'failed' | 'invalid' | 'aborted';

export type RunRecord = {
  runId: string;
  prompt: string;
  attempt: number;
  status: RunRecordStatus;
  reason: string | undefined;
  uri: string | undefined;
  /** Where the URI of the new document comes from: pen-newdoc.sh output or the harness get_app_state. */
  uriSource: string | undefined;
  wallMs: number | undefined;
  durationMs: number | undefined;
  durationApiMs: number | undefined;
  costUsd: number | undefined;
  numTurns: number | undefined;
  toolCalls: number | undefined;
  /** Diagnostics only. */
  firstToolUseMs: number | undefined;
  lastToolResultMs: number | undefined;
  spawnToFirstEventMs: number | undefined;
  frames: { id: string; name: string; width: number; height: number; png?: string; pngWidth?: number; pngHeight?: number }[];
  transcriptBytes: number | undefined;
  penPath: string | undefined;
  pngScaleMismatch: boolean;
  model: string | undefined;
  modelUsageKeys: string[];
  claudeCodeVersion: string | undefined;
  startedAt: string | undefined;
};

export type BaselineReport = {
  tool: string;
  date: string;
  status: 'lengkap' | 'tidak lengkap' | 'dibatalkan';
  protocolHash: string;
  /** Hash per prompt (`promptHash`) for the measured prompts; the baseline guard (a baseline without this field = a problem). */
  promptHashes?: Record<string, string>;
  model: string;
  modelUsageKeys: string[];
  claudeVersion: string | undefined;
  toolVersions: Record<string, string | undefined>;
  effort: string;
  wrapper: string;
  prompts: Record<string, string>;
  argv: string;
  env: { set: Record<string, string>; scrubbed: string[] };
  runsPerPrompt: number;
  runs: RunRecord[];
  notes: string[];
};

export type PromptSummary = { prompt: string; successes: number; attempts: number; wallMs: Summary; costUsd: Summary; failed: string[] };

export function summarizeRuns(runs: readonly RunRecord[], promptIds: readonly string[]): PromptSummary[] {
  return promptIds.map((p) => {
    const mine = runs.filter((r) => r.prompt === p);
    const ok = mine.filter((r) => r.status === 'success');
    return {
      prompt: p,
      successes: ok.length,
      attempts: mine.length,
      wallMs: summarize(ok.flatMap((r) => (r.wallMs === undefined ? [] : [r.wallMs]))),
      costUsd: summarize(ok.flatMap((r) => (r.costUsd === undefined ? [] : [r.costUsd]))),
      failed: mine.filter((r) => r.status !== 'success').map((r) => `${r.runId} (${r.status}: ${r.reason ?? '-'})`),
    };
  });
}

const sec = (ms: number | undefined) => (ms === undefined ? '–' : (ms / 1000).toFixed(1));
const usd = (x: number | undefined) => (x === undefined ? '–' : `$${x.toFixed(2)}`);
const kb = (b: number | undefined) => (b === undefined ? '–' : `${(b / 1024).toFixed(0)} KB`);
const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\n/g, ' ');

export function renderMarkdown(r: BaselineReport): string {
  const ids = Object.keys(r.prompts);
  const sums = summarizeRuns(r.runs, ids);
  const L: string[] = [];
  L.push(`# Time baseline: ${r.tool}`, '');
  L.push(`Status: **${r.status}** (target: ${r.runsPerPrompt} successful runs per prompt).`, '');
  L.push('## Summary', '');
  L.push('| Prompt | Successes / attempts | Median time (s) | Time range (s) | Median cost | Cost range |');
  L.push('|---|---|---|---|---|---|');
  for (const s of sums) {
    L.push(`| ${s.prompt} | ${s.successes} / ${s.attempts} | ${sec(s.wallMs.median)} | ${sec(s.wallMs.min)}–${sec(s.wallMs.max)} | ${usd(s.costUsd.median)} | ${usd(s.costUsd.min)}–${usd(s.costUsd.max)} |`);
  }
  L.push('');
  L.push('## Versions and protocol', '');
  L.push(`- Date: ${r.date}`);
  L.push(`- Protocol hash (sha256 wrapper.txt + prompts.json + protocol.json): \`${r.protocolHash}\``);
  if (r.promptHashes) for (const [id, h] of Object.entries(r.promptHashes)) L.push(`- Prompt ${id} hash (wrapper + config without promptIds + prompt; baseline guard): \`${h}\``);
  L.push(`- Model (pin \`--model\`): \`${r.model}\`; \`modelUsage\` keys: ${r.modelUsageKeys.map((k) => `\`${k}\``).join(', ') || '–'}`);
  L.push(`- Claude Code: ${r.claudeVersion ?? '–'}`);
  for (const [k, v] of Object.entries(r.toolVersions)) L.push(`- ${k}: ${v ?? '–'}`);
  L.push(`- Effort: ${r.effort}`);
  L.push(`- claude process env: ${Object.entries(r.env.set).map(([k, v]) => `\`${k}=${v}\``).join(', ') || '–'}; removed from the caller's env: ${r.env.scrubbed.map((k) => `\`${k}\``).join(', ') || '–'}`);
  L.push('');
  L.push('### claude arguments', '', '```', r.argv, '```', '');
  L.push('### Wrapper (bench/protocol/wrapper.txt, word for word)', '', '```', r.wrapper.trimEnd(), '```', '');
  for (const id of ids) L.push(`### Prompt ${id}`, '', '```', r.prompts[id]!, '```', '');
  L.push('## Run', '');
  L.push('| Run | Prompt | Status | Wall (s) | duration_ms | Cost | Turns | Tool calls | Frames | Transcript | .pen / PNG |');
  L.push('|---|---|---|---|---|---|---|---|---|---|---|');
  for (const x of r.runs) {
    const st = x.status + (x.reason ? ` (${x.reason})` : '') + (x.pngScaleMismatch ? ' png_scale_mismatch' : '');
    const frames = x.frames.map((f) => `${f.width}×${f.height}`).join(', ') || '0';
    const paths = [x.penPath, ...x.frames.flatMap((f) => (f.png ? [f.png] : []))].filter(Boolean).map((p) => `\`${p}\``).join('<br>') || '–';
    L.push(`| ${x.runId} | ${x.prompt} | ${cell(st)} | ${sec(x.wallMs)} | ${x.durationMs ?? '–'} | ${usd(x.costUsd)} | ${x.numTurns ?? '–'} | ${x.toolCalls ?? '–'} | ${frames} | ${kb(x.transcriptBytes)} | ${paths} |`);
  }
  L.push('');
  L.push('### Diagnostics (not gate time)', '');
  L.push('| Run | spawn → first event (s) | first tool_use (s) | last tool_result (s) |');
  L.push('|---|---|---|---|');
  for (const x of r.runs) L.push(`| ${x.runId} | ${sec(x.spawnToFirstEventMs)} | ${sec(x.firstToolUseMs)} | ${sec(x.lastToolResultMs)} |`);
  L.push('');
  const failed = sums.flatMap((s) => s.failed);
  L.push('## Failed / not counted runs', '');
  L.push(failed.length ? failed.map((f) => `- ${f}`).join('\n') : '- none');
  L.push('');
  L.push('## Measurement notes', '');
  for (const n of r.notes) L.push(`- ${n}`);
  L.push('');
  return L.join('\n');
}

export function renderJson(r: BaselineReport): string {
  return `${JSON.stringify({ ...r, summary: summarizeRuns(r.runs, Object.keys(r.prompts)) }, null, 2)}\n`;
}
