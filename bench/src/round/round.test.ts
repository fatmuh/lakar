import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SCHEMA_VERSION } from '@lakar/schema';
import { newestMtimeMs } from '../sys.js';
import { EMPTY_MCP, type JudgeRepRecord } from '../judge/run.js';
import { encodePngRgb } from '../png/codec.js';
import { judgeImagesFromStripPng } from '../png/strip.js';
import { loadProtocol } from '../protocol.js';
import type { JudgeVerdict } from '../judge/parse.js';
import { emptyRecord } from '../pendev/run.js';
import type { TimedLine } from '../stream-metrics.js';
import { timedLines, toolResultEvent, toolUseEvent } from '../../../tests/support/stream.ts';
import { countAgentEmoji, countEmojiInText, countLintEmoji } from './emoji.js';
import {
  claudeSemver,
  conventionFor,
  copyPngExclusive,
  g1Input,
  isG1Protocol,
  photoProbeProblems,
  roundOrder,
  scoreReportBase,
  judgePrompt,
  ROUND_JUDGE_REUSE,
  staleJudgeTexts,
  frozenDrift,
  harnessErrorStatus,
  isFinalRun,
  officialFreezeProblems,
  parseRoundArgs,
  penBaseline,
  roundOutcome,
  roundStartProblem,
  type OfficialFreezeInput,
} from './main.js';
import { indexBaselines } from '../baselines.js';
import { LAKAR_INIT_RULES } from '../lakar/run.js';
import { validateInit } from '../stream-metrics.js';
import { lakarReconnect, pendevReconnect } from './reconnect.js';
import { AWAITING_ADAM, frozenG0Rules, isOfficialRound, r3r7Missing, renderRoundMarkdown, renderScoreMarkdown, ROUND_ID, type RoundPrompt, type RoundReport } from './report.js';
import { aggregateScores, appealAxis, decide, decideG0, decideG1, lakarGate, technicalScores, type Decision, type DecisionInput, type G1PromptInput, type GateResult, type PromptScore } from './score.js';

const L = (evs: unknown[]): TimedLine[] => timedLines(evs, 1000);

describe('round arguments and conventions', () => {
  it('the run order and conventions are derived from the protocol prompts', () => {
    expect(roundOrder(['A', 'B'])).toEqual([
      ['A', 'pendev'],
      ['A', 'lakar'],
      ['B', 'pendev'],
      ['B', 'lakar'],
    ]);
    expect(roundOrder(['A', 'B', 'C', 'D', 'E'])).toHaveLength(10);
    expect(conventionFor(['A', 'B'])[1]).toBe(
      'One round = A and B, run order A-pen.dev, A-Lakar, B-pen.dev, B-Lakar, then the judge 3× per prompt. One run per tool per prompt; runs are not repeated to pick a result (C8).',
    );
    expect(conventionFor(['A', 'B', 'C', 'D', 'E'])[1]).toContain('One round = A, B, C, D, and E, run order A-pen.dev, A-Lakar, B-pen.dev');
    expect(conventionFor(['A', 'B', 'C', 'D', 'E']).join('\n')).toContain('decideG1');
    expect(conventionFor(['A', 'B']).join('\n')).not.toContain('decideG1');
    expect(isG1Protocol(['A', 'B', 'C', 'D', 'E'])).toBe(true);
    expect(isG1Protocol(['A', 'B'])).toBe(false);
    expect(isG1Protocol(loadProtocol().config.promptIds)).toBe(true);
  });

  it('round ID: uji-<k> or a plain number', () => {
    for (const ok of ['uji-1', 'uji-12', '1', '16']) expect(ROUND_ID.test(ok), ok).toBe(true);
    for (const bad of ['round-1', '0', 'uji-0', 'uji-', '01', 'uji-1a', '']) expect(ROUND_ID.test(bad), bad).toBe(false);
  });

  it('parseRoundArgs', () => {
    expect(parseRoundArgs(['--round', 'uji-1', '--dry-run'])).toEqual({ ok: true, value: { round: 'uji-1', dryRun: true, resume: false } });
    expect(parseRoundArgs(['--', '--round', 'uji-1'])).toEqual({ ok: true, value: { round: 'uji-1', dryRun: false, resume: false } });
    expect(parseRoundArgs(['--round=uji-2', '--resume'])).toEqual({ ok: true, value: { round: 'uji-2', dryRun: false, resume: true } });
    expect(parseRoundArgs(['--round', 'round-1']).ok).toBe(false);
    expect(parseRoundArgs(['--round', '0']).ok).toBe(false);
    expect(parseRoundArgs([]).ok).toBe(false);
    expect(parseRoundArgs(['--round', 'uji-1', '--x']).ok).toBe(false);
  });
});

describe('emoji', () => {
  it('LC-01a definition: Emoji_Presentation / pictographic + VS16; © ® ™ excluded; glyphs separate', () => {
    expect(countEmojiInText('Hi 👋 ❤️ ✨ © ® ™ ★ → x')).toMatchObject({ emoji: 3, glyphs: 2 });
    expect(countEmojiInText('❤ without VS16').emoji).toBe(0);
  });

  it('(a) only from the agent\'s tool_use input, (b) from findings', () => {
    const lines = L([
      { type: 'assistant', message: { content: [{ type: 'text', text: 'I will 🎉' }, { type: 'tool_use', id: '1', name: 'x', input: { code: "text('🔥 Promo')", nested: ['✅'] } }] } },
      { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: '1', content: '😀' }] } },
    ]);
    expect(countAgentEmoji(lines)).toMatchObject({ emoji: 2, samples: ['🔥', '✅'] });
    expect(countLintEmoji([{ rule: 'LC-01a' }, { rule: 'LC-01a' }, { rule: 'LC-01b' }, { rule: 'LC-05' }])).toEqual({ lc01a: 2, lc01b: 1 });
  });
});

describe('reconnect', () => {
  const st = (pid: number, recreated: number, NRestarts = '0') => ({ pid, startedAt: `s${pid}`, recreated, systemd: { NRestarts } });
  const errLines = L([
    toolUseEvent('a', 'mcp__lakar__execute', {}),
    toolResultEvent('a', [{ type: 'text', text: 'RENDER_FAILED: page died' }], true),
    toolUseEvent('b', 'mcp__lakar__execute', {}),
    toolResultEvent('b', 'EXEC_ERROR biasa', true),
  ]);

  it('Lakar: pid changed, recreated +1, tool_result RENDER_FAILED counted separately', () => {
    const r = lakarReconnect(st(1, 0), st(2, 1, '1'), errLines);
    expect(r.events.map((e) => e.kind)).toEqual(['lakard pid', 'lakard startedAt', 'lakard NRestarts', 'Chromium page created again']);
    expect(r.toolErrors).toEqual([{ tool: 'mcp__lakar__execute', ms: 1000, snippet: 'RENDER_FAILED: page died' }]);
    // One lakard restart (3 signals) = 1, page created again = 1, one tool_result = 1.
    expect(r.count).toBe(3);
    expect(r.affectedMs).toBe(1000);
    expect(lakarReconnect(st(1, 0), st(1, 0), []).count).toBe(0);
  });

  it('pen.dev: NRestarts/ActiveEnterTimestamp changed and tool_result is_error', () => {
    const r = pendevReconnect({ NRestarts: '0', ActiveEnterTimestamp: 'a' }, { NRestarts: '1', ActiveEnterTimestamp: 'b' }, errLines);
    expect(r.events).toHaveLength(2);
    expect(r.count).toBe(1); // one restart of pen-desktop (NRestarts + ActiveEnterTimestamp)
    // Ordinary snippet errors (Lakar's RENDER_FAILED, EXEC_ERROR) are not pen.dev reconnects.
    expect(r.toolErrors).toHaveLength(0);
    const tr = L([
      toolUseEvent('p', 'mcp__pencil__execute', {}),
      toolResultEvent('p', "Error: Node 'x' not found!", true),
      toolUseEvent('q', 'mcp__pencil__execute', {}),
      toolResultEvent('q', 'MCP error -32000: Connection closed', true),
    ]);
    const r2 = pendevReconnect(undefined, undefined, tr);
    expect(r2.toolErrors.map((h) => h.tool)).toEqual(['mcp__pencil__execute']);
    expect(r2.affectedMs).toBe(1000);
  });

  it('Lakar: a successful tool_result that mentions RENDER_FAILED (e.g. read_skill api) is not a reconnect', () => {
    const ok = L([
      toolUseEvent('s', 'mcp__lakar__read_skill', { name: 'api' }),
      toolResultEvent('s', 'kode error: RENDER_FAILED, VERSION_MISMATCH'),
    ]);
    expect(lakarReconnect(undefined, undefined, ok).count).toBe(0);
  });
});

const verdictFor = (s: number): JudgeVerdict['X'] => ({
  R1: { skor: s as 0 | 1 | 2, bukti: `R1 ${s}` },
  R2: { skor: s as 0 | 1 | 2, bukti: 'b' },
  R4: { skor: s as 0 | 1 | 2, bukti: 'b' },
  R5: { skor: s as 0 | 1 | 2, bukti: 'b' },
  R6: { skor: s as 0 | 1 | 2, bukti: 'b' },
  R8: { skor: s as 0 | 1 | 2, bukti: 'b' },
  R9: { skor: s as 0 | 1 | 2, bukti: `R9 ${s}` },
  R10: { skor: s as 0 | 1 | 2, bukti: 'b' },
  slop: { jumlah: s, butir: Array.from({ length: s }, (_, i) => `${i + 1}: x`) },
  emoji: 0,
  fokus: 'hero',
});
const rep = (k: number, X: 'lakar' | 'pendev', lakar: number, pendev: number): JudgeRepRecord => ({
  prompt: 'A',
  rep: k,
  mapping: X === 'lakar' ? { X: 'lakar', Y: 'pendev' } : { X: 'pendev', Y: 'lakar' },
  status: 'ok',
  verdict: X === 'lakar' ? { X: verdictFor(lakar), Y: verdictFor(pendev) } : { X: verdictFor(pendev), Y: verdictFor(lakar) },
  attempts: [],
  retried: false,
  costUsd: 0.1,
});

describe('score aggregation', () => {
  it('X/Y labels are mapped to tools; median, range, flag > 1', () => {
    const s = aggregateScores('A', [rep(1, 'lakar', 2, 1), rep(2, 'pendev', 0, 1), rep(3, 'lakar', 2, 1)]);
    expect(s.tools.lakar.criteria.R1).toMatchObject({ values: [2, 0, 2], median: 2, range: 2, flag: true });
    expect(s.tools.pendev.criteria.R1).toMatchObject({ values: [1, 1, 1], median: 1, range: 0, flag: false });
    expect(s.tools.lakar.total).toBe(16);
    expect(s.tools.pendev.total).toBe(8);
    expect(appealAxis(s.tools.lakar)).toBe(4);
    expect(appealAxis(s.tools.pendev)).toBe(2);
    expect(s.tools.lakar.criteria.R1.evidence.map((e) => e.bukti)).toEqual(['R1 2', 'R1 0', 'R1 2']);
  });

  it('a failed repetition is not part of the median', () => {
    const failed: JudgeRepRecord = { ...rep(3, 'lakar', 0, 0), status: 'failed', verdict: undefined };
    const s = aggregateScores('A', [rep(1, 'lakar', 2, 1), rep(2, 'pendev', 2, 1), failed]);
    expect(s.validReps).toBe(2);
    expect(s.tools.lakar.criteria.R1.values).toEqual([2, 2]);
  });
});

const okGate: GateResult = { ok: true, reasons: [], timeRatio: 1 };
/** Synthetic scores: direct medians for R1, R2, R4, R5, R6, R8, R9, R10 (in order). */
function score(lakar: number[], pendev: number[]): PromptScore {
  const mk = (v: number[]) => {
    const keys = ['R1', 'R2', 'R4', 'R5', 'R6', 'R8', 'R9', 'R10'] as const;
    if (v.length !== keys.length) throw new Error('the score fixture needs 8 values');
    const criteria = Object.fromEntries(keys.map((k, i) => [k, { values: [v[i]!], median: v[i]!, range: 0, flag: false, evidence: [] }])) as any;
    return { criteria, total: v.reduce((a, b) => a + b, 0), slop: { values: [], median: undefined, range: undefined, flag: false, items: [] }, emoji: { values: [], median: undefined, range: undefined, flag: false }, focus: [] };
  };
  return { prompt: 'A', validReps: 3, reps: [], tools: { lakar: mk(lakar), pendev: mk(pendev) } };
}

describe('gate and provisional decisions', () => {
  it('gate: gate 1 / board B 390×900 / wall > 1.5× → fails with reasons', () => {
    expect(lakarGate({ promptId: 'B', layoutGate: 0, sizeProblems: [], wallMs: 150_000, baselineMedianMs: 131_343 }).ok).toBe(true);
    expect(lakarGate({ promptId: 'B', layoutGate: 1, sizeProblems: [], wallMs: 100_000, baselineMedianMs: 131_343 }).reasons).toEqual(['layout_check gate = 1']);
    expect(lakarGate({ promptId: 'B', layoutGate: 0, sizeProblems: ['board b 390×900 ≠ 390×844'], wallMs: 100_000, baselineMedianMs: 131_343 }).reasons).toEqual(['size: board b 390×900 ≠ 390×844']);
    const slow = lakarGate({ promptId: 'A', layoutGate: 0, sizeProblems: [], wallMs: 251_000, baselineMedianMs: 167_296 });
    expect(slow.ok).toBe(false);
    expect(slow.timeRatio).toBeCloseTo(1.5003, 3);
  });

  const noBrief = { sizeProblems: [] as string[] };
  const dec = (l: number[], p: number[], extra: Partial<DecisionInput> = {}) => decide({ gate: okGate, lakarRunOk: true, pendevRunOk: true, score: score(l, p), pendevBrief: noBrief, ...extra });

  // (a) I/O matrix of decision rules v2. Value order: R1 R2 R4 R5 R6 R8 | R9 R10.
  it('Kalah on appeal: D_L ≤ D_P − 2, pen.dev follows the brief → Kalah, reason "appeal"', () => {
    const r = dec([2, 2, 2, 2, 2, 2, 1, 0], [2, 1, 1, 1, 1, 1, 2, 1]);
    expect(r.checks).toMatchObject({ total: { lakar: 13, pendev: 10 }, appeal: { lakar: 1, pendev: 3 }, otherLoss: [], pendevBriefViolations: [] });
    expect(r).toMatchObject({ decision: 'Kalah', why: expect.stringMatching(/^appeal D 1 ≤ 3 − 2/) });
    // R9/R10 with Lakar 0 vs pen.dev 2 also loses on appeal, even with a D gap of only 1.
    expect(dec([2, 2, 2, 2, 2, 2, 0, 2], [2, 2, 2, 2, 2, 2, 2, 1])).toMatchObject({ decision: 'Kalah', why: expect.stringMatching(/appeal R9: Lakar 0 while pen.dev 2/) });
  });

  it('the reference breaks the brief (frame size / R1 median = 0) and Lakar only loses on appeal → Setara, never Lebih baik', () => {
    const size = dec([2, 2, 2, 2, 2, 2, 1, 0], [2, 1, 1, 1, 1, 1, 2, 1], { pendevBrief: { sizeProblems: ['board z 390×1109 ≠ 390×844'] } });
    expect(size).toMatchObject({ decision: 'Setara', why: expect.stringMatching(/pen\.dev broke the binding brief \(size: board z 390×1109/) });
    expect(size.checks!.pendevBriefViolations).toEqual(['size: board z 390×1109 ≠ 390×844']);
    const r1 = dec([2, 2, 2, 2, 2, 2, 0, 0], [0, 1, 1, 1, 1, 1, 2, 2]);
    expect(r1).toMatchObject({ decision: 'Setara', why: expect.stringMatching(/pen\.dev R1 median = 0/) });
    // A Lakar total far above (≥ +3) stays Setara, not Lebih baik.
    expect(r1.checks!.total.lakar - r1.checks!.total.pendev).toBeGreaterThanOrEqual(3);
  });

  it('another reason to lose + a violation by the reference → still Kalah', () => {
    const viol = { pendevBrief: { sizeProblems: ['frame x 390×1109 ≠ 390×844'] } };
    expect(dec([1, 1, 1, 1, 1, 1, 0, 0], [2, 2, 2, 1, 1, 1, 2, 2], viol)).toMatchObject({ decision: 'Kalah', why: expect.stringMatching(/^total 6 < 13 − 1/) });
    expect(dec([0, 2, 2, 2, 2, 2, 0, 0], [2, 1, 1, 1, 1, 1, 2, 2], viol)).toMatchObject({ decision: 'Kalah', why: expect.stringMatching(/^R1: Lakar 0 while pen\.dev 2/) });
  });

  it('Lebih baik needs T_L ≥ T_P + 3 and D_L ≥ D_P; without the appeal → Setara', () => {
    expect(dec([2, 2, 2, 2, 2, 2, 1, 1], [1, 1, 1, 1, 1, 2, 1, 1]).decision).toBe('Lebih baik');
    expect(dec([2, 2, 2, 2, 2, 2, 1, 1], [1, 1, 2, 2, 2, 2, 1, 1]).decision).toBe('Setara'); // only +2
    expect(dec([2, 2, 2, 2, 2, 2, 1, 0], [1, 1, 1, 1, 1, 1, 1, 1])).toMatchObject({ decision: 'Setara', why: expect.stringMatching(/appeal 1 < 2/) });
    expect(dec([2, 2, 2, 1, 1, 1, 1, 1], [2, 2, 2, 2, 1, 1, 1, 1]).decision).toBe('Setara'); // T −1
    expect(dec([2, 2, 1, 1, 1, 1, 1, 1], [2, 2, 2, 2, 1, 1, 1, 1]).decision).toBe('Kalah'); // T −2
  });

  it('Lakar gate fails → Kalah (unchanged); Lakar run fails → Kalah; pen.dev run fails → tidak dapat dinilai', () => {
    const failGate = { ok: false, reasons: ['layout_check gate = 1'], timeRatio: 1 };
    expect(dec([2, 2, 2, 2, 2, 2, 2, 2], [0, 0, 0, 0, 0, 0, 0, 0], { gate: failGate })).toMatchObject({ decision: 'Kalah', why: expect.stringMatching(/gate failed/) });
    expect(dec([2, 2, 2, 2, 2, 2, 2, 2], [0, 0, 0, 0, 0, 0, 0, 0], { lakarRunOk: false }).decision).toBe('Kalah');
    expect(decide({ gate: okGate, lakarRunOk: true, pendevRunOk: false, score: undefined, pendevBrief: noBrief }).decision).toBe('tidak dapat dinilai');
    // A failed Lakar gate stays Kalah even when the pen.dev run also failed.
    expect(decide({ gate: failGate, lakarRunOk: true, pendevRunOk: false, score: undefined, pendevBrief: noBrief })).toMatchObject({ decision: 'Kalah', why: expect.stringMatching(/gate failed/) });
  });
});

describe('report (snapshot)', () => {
  const sc = aggregateScores('B', [rep(1, 'lakar', 2, 1), rep(2, 'pendev', 0, 2), { ...rep(3, 'lakar', 0, 0), status: 'failed', verdict: undefined, retried: true, attempts: [{ dir: 'x', status: 'invalid_output', problems: ['not JSON'], costUsd: 0.1, wallMs: 1 }, { dir: 'y', status: 'invalid_output', problems: ['X.R1.skor must be 0, 1 or 2 (got 3)'], costUsd: 0.1, wallMs: 1 }] }]);
  const lakarRec = {
    ...emptyRecord({ runId: 'uji-1-B-lakar', promptId: 'B', attempt: 1 }),
    status: 'success' as const,
    wallMs: 120_000,
    costUsd: 0.7,
    numTurns: 9,
    toolCalls: 8,
    frames: [{ id: 'b1', name: 'Beranda', width: 390, height: 844, png: 'bench/runs/rounds/uji-1/B-lakar/png/b1.png', pngWidth: 390, pngHeight: 844 }],
    lakar: {
      slug: 'gerak-beranda',
      opened: ['gerak-beranda'],
      boards: [{ id: 'b1', name: 'Beranda', page: 'P', width: 390, height: 844, x: 0, y: 0, wip: false }],
      layout: { rev: 4, summary: { error: 0, warning: 1, gate: 0, info: 0 }, findings: [], boards: [] },
      docPath: 'bench/runs/rounds/uji-1/B-lakar/doc/gerak-beranda.lakar.json',
      historyPath: undefined,
      daemonBefore: undefined,
      daemonAfter: undefined,
      docsBefore: 10,
    },
  };
  const pendevRec = { ...emptyRecord({ runId: 'uji-1-B-pendev', promptId: 'B', attempt: 1 }), status: 'success' as const, wallMs: 130_000, costUsd: 0.6, frames: [{ id: 'F', name: 'Home', width: 390, height: 844 }] };
  const gate = lakarGate({ promptId: 'B', layoutGate: 0, sizeProblems: [], wallMs: 120_000, baselineMedianMs: 131_343 });
  const p: RoundPrompt = {
    prompt: 'B',
    baselineMedianMs: 131_343,
    runs: {
      lakar: { key: 'B-lakar', prompt: 'B', tool: 'lakar', dir: 'bench/runs/rounds/uji-1/B-lakar', record: lakarRec, reconnect: { count: 0, affectedMs: 0, events: [], toolErrors: [] }, agentEmoji: { emoji: 0, glyphs: 1, samples: [] }, lintEmoji: { lc01a: 0, lc01b: 0 }, strip: { path: 'bench/runs/rounds/uji-1/B-lakar.png', width: 390, height: 844, boards: 1 }, previous: [] },
      pendev: { key: 'B-pendev', prompt: 'B', tool: 'pendev', dir: 'bench/runs/rounds/uji-1/B-pendev', record: pendevRec, reconnect: { count: 1, affectedMs: 900, events: [], toolErrors: [{ tool: 'mcp__pencil__execute', ms: 900, snippet: 'error' }] }, agentEmoji: { emoji: 2, glyphs: 0, samples: ['🔥'] }, lintEmoji: undefined, strip: undefined, previous: [] },
    },
    gate,
    sizeProblems: [],
    score: sc,
    decision: decide({ gate, lakarRunOk: true, pendevRunOk: true, score: sc, pendevBrief: { sizeProblems: [] } }),
    pendevSizeProblems: [],
  };
  const report: RoundReport = {
    round: 'uji-1',
    date: '2026-11-18T00:00:00.000Z',
    status: 'lengkap',
    statusReasons: [],
    frozen: {
      head: 'abc',
      porcelain: '',
      protocolHash: 'h',
      baselineProtocolHash: 'h',
      model: 'claude-opus-5-5',
      claude: '2.1.325',
      lakard: { version: '0.1.0', schemaVersion: SCHEMA_VERSION },
      icons: { lucide: '1.74.0' },
      skills: { 'core.md': 'aa' },
      g0Rules: '{}',
      checkDist: 'cc',
      pendevDesktop: '1.2.23',
      pendevMcp: 'pencil 1.0.0',
      judge: { model: 'claude-opus-5-5', argv: 'claude -p' },
    },
    wrapper: 'W {{PROMPT}}',
    prompts: { B: 'prompt B' },
    argv: { lakar: 'a', pendev: 'b', judge: 'c' },
    env: { set: { ENABLE_TOOL_SEARCH: 'false' }, scrubbed: ['CLAUDE_EFFORT'] },
    convention: ['k'],
    definitions: ['d'],
    penGuard: { files: 3, changed: [], removed: [], added: ['/x.pen'] },
    lakardActiveAfter: 'active',
    results: [p],
    g0: decideG0([p], 'lengkap'),
    pngs: [
      { prompt: 'B', tool: 'lakar', path: 'bench/runs/rounds/uji-1/B-lakar.png', status: 'local (trial round, gitignored)' },
      { prompt: 'B', tool: 'pendev', path: undefined, status: 'no strip' },
    ],
    judgeCostUsd: 0.5,
    judge: { rubricVersion: '2', textSha256: { B: 'b2' } },
    notes: [],
  };

  it('the round md has every AC section', () => {
    const md = renderRoundMarkdown(report);
    for (const s of ['Lakar/pen.dev', 'Lakar/baseline', 'Lakar G0 gate', '### Emoji', '### Reconnect', 'Total (sum of medians, max 16)', 'Appeal D = R9 + R10', 'provisional, waiting for Adam to confirm', '## Frozen versions', 'R3/R7 are not counted', 'Rubric version: 2', 'judge text sha256 B: `b2`']) expect(md).toContain(s);
    expect(renderRoundMarkdown({ ...report, judge: undefined })).toContain('Rubric version: not recorded');
    expect(md).toMatchSnapshot();
  });

  it('the pen-desktop restart after the pen.dev run is in the report (the result, or why it was not done)', () => {
    expect(renderRoundMarkdown({ ...report, penDesktopRestart: { ok: true, ms: 14_200, detail: 'pen-desktop active; the pencil MCP answered a read call' } })).toContain(
      '- pen-desktop restart after the last pen.dev run: **succeeded**, took 14.2 s (pen-desktop active; the pencil MCP answered a read call).',
    );
    expect(renderRoundMarkdown({ ...report, penDesktopRestart: 'no pen.dev run in this invocation' })).toContain('- pen-desktop restart: not done (no pen.dev run in this invocation).');
    expect(renderRoundMarkdown(report)).not.toContain('pen-desktop restart');
  });

  it('official round: G0 decision after Summary; Direction review/PNGs/Konfirmasi Adam before Frozen versions; the confirmation is not filled in', () => {
    const official: RoundReport = {
      ...report,
      round: '1',
      frozen: {
        ...report.frozen,
        porcelainCode: '',
        porcelainAll: '?? plan.md',
        lakard: { ...report.frozen.lakard, node: 'v26.13.1' },
        playwright: '1.65.1',
        fonts: { families: ['Inter'], missing: [], packages: { '@fontsource/inter': '5.3.0' } },
        distSha: { check: 'c1', daemon: 'd1' },
        baseline: { model: 'claude-opus-5-5', claude: '2.1.325', pendevDesktop: '1.2.23' },
      },
      results: [{ ...p, prompt: 'A', baselineCostUsd: 0.84 }, { ...p, decision: { decision: 'Kalah', why: 'total 6 < 9 − 1' } }],
      g0: { decision: 'gagal', why: 'Kalah on prompt B' },
      pngs: [{ prompt: 'A', tool: 'lakar', path: 'bench/round-1/A-lakar.png', status: 'tracked, committed with the report' }],
    };
    const md = renderRoundMarkdown(official);
    const at = (h: string) => {
      const i = md.indexOf(h);
      expect(i, h).toBeGreaterThan(-1);
      return i;
    };
    expect(at('## Summary')).toBeLessThan(at('## G0 decision (provisional, waiting for Adam to confirm)'));
    expect(at('## G0 decision')).toBeLessThan(at('## Prompt A'));
    expect(at('## Prompt B')).toBeLessThan(at('## Direction review'));
    expect(at('## Direction review')).toBeLessThan(at('## PNGs for Adam'));
    expect(at('## PNGs for Adam')).toBeLessThan(at('## Konfirmasi Adam'));
    expect(at('## Konfirmasi Adam')).toBeLessThan(at('## Frozen versions'));
    expect(md).toContain('G1 does not start until G0 has passed and Adam has confirmed it');
    expect(md).toContain('`--round 2`');
    expect(md).toContain('$0.84');
    const konf = md.slice(at('## Konfirmasi Adam'), at('## Frozen versions'));
    expect(konf).toContain(`Status: **${AWAITING_ADAM}**`);
    expect(konf).toContain(`Final G0 decision: ${AWAITING_ADAM}`);
    for (const row of konf.split('\n').filter((l) => /^\| [AB] \|/.test(l))) expect(row.endsWith(`| ${AWAITING_ADAM} | ${AWAITING_ADAM} |`), row).toBe(true);
    expect(konf).toContain('R1 Lakar'); // range > 1 (fixture: R1 Lakar 2 and 0)
    for (const s of ['playwright-core: 1.65.1', 'missing: []', '@fontsource/inter 5.3.0', 'packages/daemon/dist', 'Node v26.13.1', 'pen.dev baseline', '?? plan.md']) expect(md).toContain(s);
    expect(md).toMatchSnapshot();
    // G0 passes → no direction review.
    expect(renderRoundMarkdown({ ...official, g0: { decision: 'lolos', why: 'A Lebih baik, B Setara' } })).not.toContain('## Direction review');
  });

  it('official round 2: photo + probe line in Frozen versions, pen.dev/baseline ratio, score path per round', () => {
    const r2: RoundReport = {
      ...report,
      round: '2',
      frozen: { ...report.frozen, lakard: { ...report.frozen.lakard, schemaVersion: 2 }, photos: { provider: 'wikimedia', keyFile: 'absent', probe: { query: 'mountain lake landscape', provider: 'wikimedia', fallbackReason: 'no-key', results: 3, ms: 812 } } },
      results: [{ ...p, scoreReport: 'bench/round-2/score-B.md' }],
    };
    const md = renderRoundMarkdown(r2);
    expect(md).toContain('- Photos: provider wikimedia, key absent, probe `mountain lake landscape` → wikimedia, 3 results, 812 ms, fallbackReason no-key');
    expect(md).toContain('schemaVersion 2');
    expect(md).toContain('Details and evidence: `bench/round-2/score-B.md`.');
    expect(md).toContain('- pen.dev this round/pen.dev baseline median ratio: 0.99 (a drift indicator, not a gate)');
    expect(renderRoundMarkdown(report)).toContain('Details and evidence: `bench/score-B.md`.');
    expect(renderRoundMarkdown(report)).not.toContain('- Photos:');
  });

  it('G1 round: the G1 decision section replaces G0, R3/R7 per prompt, hash per prompt in Frozen versions', () => {
    const tech = technicalScores([{ rule: 'LC-06', level: 'warning' }, { rule: 'LC-30', level: 'warning' }]);
    const gp: RoundPrompt = { ...p, technical: tech, baselineSource: 'bench/baseline-pendev.json' };
    // C: no baseline and no layout_check findings → the gate fails (time not measured, R3/R7 not measured) → Kalah.
    const cGate = lakarGate({ promptId: 'C', layoutGate: 0, sizeProblems: [], wallMs: 120_000, baselineMedianMs: undefined, technical: null });
    const cNoBaseline: RoundPrompt = {
      ...gp,
      prompt: 'C',
      baselineMedianMs: undefined,
      baselineCostUsd: undefined,
      baselineSource: undefined,
      technical: null,
      gate: cGate,
      decision: decide({ gate: cGate, lakarRunOk: true, pendevRunOk: true, score: sc, pendevBrief: { sizeProblems: [] } }),
    };
    expect(cGate.ok).toBe(false);
    const { baselineProtocolHash: _omit, ...frozenG1 } = report.frozen;
    const g1Report: RoundReport = {
      ...report,
      round: '3',
      frozen: {
        ...frozenG1,
        promptHashes: { B: 'hb', C: 'hc' },
        promptBaselines: { B: { promptHash: 'hb', source: 'bench/baseline-pendev.json', date: '2026-11-17' }, C: null },
        baselinesByPrompt: { B: { model: 'claude-opus-5-5', claude: '2.1.325', pendevDesktop: '1.2.23' }, C: null },
      },
      results: [gp, cNoBaseline],
      g1: { decision: 'tidak dapat diputuskan', why: 'prompt A missing from the round' },
    };
    const md = renderRoundMarkdown(g1Report);
    expect(md).toContain('## G1 decision (provisional, waiting for Adam to confirm)');
    expect(md).not.toContain('## G0 decision');
    expect(md).toContain('### Lakar G1 gate (automatic)');
    expect(md).not.toContain('R3/R7 are not counted in G0');
    expect(md).toContain('R3 = 1 (LC-07 0, LC-11 0, LC-06 1), R7 = 2 (0 non-gate errors, 0 structural warnings)');
    expect(md).toContain('not measured (no layout_check findings) → gate fails');
    expect(md).toContain('- prompt B hash: `hb` (baseline `bench/baseline-pendev.json` 2026-11-17: same)');
    expect(md).toContain('- prompt C hash: `hc` (**baseline not measured yet**)');
    expect(md).toContain('Final G1 decision: menunggu konfirmasi Adam (provisional: tidak dapat diputuskan)');
    expect(md).toContain('`--round 4` for B, C');
    expect(md).not.toContain('C4: G1 does not start');
    expect(md).toMatchSnapshot();
    // Flagged as a false positive for Adam when non-gate errors > 0.
    const flagged = renderRoundMarkdown({ ...g1Report, results: [{ ...gp, technical: technicalScores([{ rule: 'LC-12', level: 'error' }]) }] });
    expect(flagged).toContain('Adam to check: false positive?');
  });

  it('score md: 8 criteria × 2 tools, evidence per repetition, X/Y mapping after judging, failed repetitions listed', () => {
    const md = renderScoreMarkdown('uji-1', p);
    expect(md).toContain('round uji-1');
    expect(md.indexOf('X/Y mapping')).toBeGreaterThan(md.indexOf('Evidence per repetition'));
    expect(md).toContain('Adam to check');
    expect(md).toContain('failed (1 retry)');
    expect(md).toMatchSnapshot();
  });
});

describe('start guards and round status', () => {
  it('round md exists without --resume → 64; with --resume / --dry-run → continues', () => {
    expect(roundStartProblem({ mdExists: true, resume: false, dryRun: false })?.exitCode).toBe(64);
    expect(roundStartProblem({ mdExists: true, resume: true, dryRun: false })).toBeUndefined();
    expect(roundStartProblem({ mdExists: true, resume: false, dryRun: true })).toBeUndefined();
  });
  it('baseline problems per prompt (hash ≠, not measured yet) → abort (exit 1) before any run, in every non-dry-run round; a dry-run only prints', () => {
    const problems = ['prompt C hash aa ≠ baseline bb (bench/x.json)', 'baseline D, E not measured yet'];
    const r = roundStartProblem({ mdExists: false, resume: false, dryRun: false, baselineProblems: problems });
    expect(r).toMatchObject({ exitCode: 1 });
    expect(r!.message).toContain('prompt C hash aa ≠ baseline bb');
    expect(r!.message).toContain('baseline D, E not measured yet');
    expect(roundStartProblem({ mdExists: false, resume: true, dryRun: false, baselineProblems: problems })).toMatchObject({ exitCode: 1 });
    expect(roundStartProblem({ mdExists: false, resume: false, dryRun: true, baselineProblems: problems })).toBeUndefined();
    expect(roundStartProblem({ mdExists: false, resume: false, dryRun: false, baselineProblems: [] })).toBeUndefined();
  });
  it('existing .pen changed → dibatalkan exit 1; judge/run invalid → dibatalkan; complete → 0; incomplete → 2', () => {
    const none = { changed: [], removed: [] };
    expect(roundOutcome({ fatal: undefined, pen: { changed: ['/x.pen'], removed: [] }, allRuns: true, allReps: true })).toMatchObject({ status: 'dibatalkan', exitCode: 1 });
    expect(roundOutcome({ fatal: 'judge A repetition 1 invalid', pen: none, allRuns: true, allReps: false })).toMatchObject({ status: 'dibatalkan', exitCode: 1 });
    expect(roundOutcome({ fatal: undefined, pen: none, allRuns: true, allReps: true })).toMatchObject({ status: 'lengkap', exitCode: 0 });
    expect(roundOutcome({ fatal: undefined, pen: none, allRuns: true, allReps: false })).toMatchObject({ status: 'tidak lengkap', exitCode: 2 });
  });
  it('init Lakar berisi server pencil / tool Read → invalid', () => {
    const init = (servers: string[], tools: string[]) => ({ model: 'm', claudeCodeVersion: 'v', cwd: '/tmp/x', mcpServers: servers.map((name) => ({ name, status: 'connected' })), tools });
    expect(validateInit(init(['lakar'], ['mcp__lakar__execute']), LAKAR_INIT_RULES)).toEqual([]);
    expect(validateInit(init(['lakar', 'pencil'], ['mcp__lakar__execute']), LAKAR_INIT_RULES).length).toBeGreaterThan(0);
    expect(validateInit(init(['lakar'], ['mcp__lakar__execute', 'Read']), LAKAR_INIT_RULES).length).toBeGreaterThan(0);
  });
});

describe('resume (C8) and the .pen baseline', () => {
  it('final runs are used as is; only setup failures may run again', () => {
    expect(isFinalRun({ status: 'success', reason: undefined })).toBe(true);
    expect(isFinalRun({ status: 'failed', reason: 'no_frames' })).toBe(true);
    expect(isFinalRun({ status: 'invalid', reason: 'dokumen lama: kasku sudah ada sebelum run' })).toBe(true);
    expect(isFinalRun({ status: 'invalid', reason: 'init: tools outside mcp__lakar__*' })).toBe(false);
    expect(isFinalRun({ status: 'aborted', reason: 'newdoc: ...' })).toBe(false);
  });
  it('.pen baseline = the earliest pen-before snapshot; without a snapshot = now', () => {
    const snaps: Record<string, Record<string, string>> = { 'pen-before-20261118T040000Z.json': { a: '1' }, 'pen-before-20261118T050000Z.json': { a: '2' } };
    const r = penBaseline(['A-lakar', ...Object.keys(snaps).reverse()], (f) => snaps[f]!, { a: '3' });
    expect(r).toEqual({ baseline: { a: '1' }, from: 'pen-before-20261118T040000Z.json' });
    expect(penBaseline(['A-lakar'], () => ({}), { a: '3' })).toEqual({ baseline: { a: '3' }, from: undefined });
  });
  it('PNG not at scale 1 → exit 3 with a reason; also reported when the round is incomplete', () => {
    expect(roundOutcome({ fatal: undefined, pen: { changed: [], removed: [] }, allRuns: true, allReps: true, pngScaleMismatch: ['A-lakar'] })).toMatchObject({ status: 'lengkap', exitCode: 3, reasons: ['png_scale_mismatch: A-lakar'] });
    expect(roundOutcome({ fatal: undefined, pen: { changed: [], removed: [] }, allRuns: true, allReps: false, pngScaleMismatch: ['B-pendev'] })).toMatchObject({ status: 'tidak lengkap', exitCode: 2, reasons: ['runs or judge repetitions are incomplete', 'png_scale_mismatch: B-pendev'] });
  });
  it('harness error after the agent ran → failed (final, C8); before the agent → aborted (may run again)', () => {
    expect(harnessErrorStatus(true)).toBe('failed');
    expect(isFinalRun({ status: harnessErrorStatus(true), reason: 'harness: ENOSPC' })).toBe(true);
    expect(harnessErrorStatus(false)).toBe('aborted');
    expect(isFinalRun({ status: harnessErrorStatus(false), reason: 'harness: x' })).toBe(false);
  });
  it('--resume: frozen versions from the start of the round; differences are reported, the lakard pid/startedAt is ignored', () => {
    const f = {
      head: 'aaa', porcelain: '', protocolHash: 'h', baselineProtocolHash: 'h', model: 'm', claude: 'c1',
      lakard: { version: '0.1', schemaVersion: SCHEMA_VERSION, pid: 1, startedAt: 's1', browser: 'b' }, icons: { lucide: '1' }, skills: { 'core.md': 'x' },
      g0Rules: '[]', checkDist: 'd', pendevDesktop: 'p', pendevMcp: undefined, judge: { model: 'm', argv: 'claude -p' },
    };
    expect(frozenDrift(f, { ...f, lakard: { ...f.lakard, pid: 2, startedAt: 's2' } })).toEqual([]);
    expect(frozenDrift(f, { ...f, head: 'bbb', skills: { 'core.md': 'y' } })).toEqual(['head: aaa → bbb', 'skills: {"core.md":"x"} → {"core.md":"y"}']);
    const fp = { ...f, photos: { provider: 'wikimedia', keyFile: 'absent', probe: { query: 'q', provider: 'wikimedia', results: 3, ms: 900 } } };
    expect(frozenDrift(fp, { ...fp, photos: { ...fp.photos, probe: { ...fp.photos.probe, ms: 1200 } } })).toEqual([]);
    expect(frozenDrift(fp, { ...fp, photos: { ...fp.photos, provider: 'openverse' } })).toEqual(['photos: wikimedia → openverse']);
  });
});

describe('G0 decision (provisional)', () => {
  const r = (prompt: string, decision: Decision) => ({ prompt, decision: { decision, why: 'x' } });
  it('lolos / gagal / tidak dapat diputuskan (pass / fail / undecided)', () => {
    expect(decideG0([r('A', 'Lebih baik'), r('B', 'Setara')], 'lengkap').decision).toBe('lolos');
    expect(decideG0([r('A', 'Lebih baik'), r('B', 'Kalah')], 'lengkap')).toEqual({ decision: 'gagal', why: 'Kalah on prompt B' });
    expect(decideG0([r('A', 'Setara'), r('B', 'tidak dapat dinilai')], 'lengkap').decision).toBe('tidak dapat diputuskan');
    expect(decideG0([r('A', 'Setara'), r('B', 'Setara')], 'dibatalkan')).toEqual({ decision: 'tidak dapat diputuskan', why: 'the round was cancelled' });
    expect(decideG0([r('A', 'Kalah'), r('B', 'Setara')], 'dibatalkan').decision).toBe('tidak dapat diputuskan');
    expect(decideG0([r('A', 'Setara')], 'tidak lengkap').decision).toBe('tidak dapat diputuskan');
  });
});

describe('freezing official rounds', () => {
  const baselineJson = (promptHashes: Record<string, string>, date = '2026-11-17T00:00:00.000Z') => ({
    date,
    model: 'claude-opus-5-5',
    claudeVersion: '2.1.325',
    toolVersions: { 'pen.dev desktop (X-AppImage-Version)': '1.2.23' },
    promptHashes,
    runsPerPrompt: 3,
    summary: Object.keys(promptHashes).map((prompt) => ({ prompt, successes: 3, wallMs: { median: 100_000 }, costUsd: { median: 0.5 } })),
  });
  const base: OfficialFreezeInput = {
    porcelainCode: '',
    promptIds: ['A', 'B'],
    promptHashes: { A: 'ha', B: 'hb' },
    model: 'claude-opus-5-5',
    claude: '2.1.325 (Claude Code)',
    pendevDesktop: '1.2.23',
    baselines: indexBaselines([{ source: 'bench/baseline-pendev.json', json: baselineJson({ A: 'ha', B: 'hb' }) }]),
    lakard: { startedAt: '2026-11-18T06:00:00.000Z', fonts: { families: ['Inter'], missing: [] }, pool: { size: 2, ready: 2, recreated: 0 }, schemaVersion: SCHEMA_VERSION, photos: { provider: 'unsplash', keyFile: 'present', imported: 0 } },
    newestDistMtimeMs: Date.parse('2026-11-18T05:00:00.000Z'),
    checkLakardFresh: true,
    judgeText: { rubricVersion: '2', textSha256: { A: 'aa', B: 'bb' } },
    rubric: { version: '2', date: '2026-11-18', judgeTextSha256: { A: 'aa', B: 'bb' }, sourceSha256: {} },
  };
  it('a numeric ID = official; uji-<k> is not', () => {
    expect(isOfficialRound('1')).toBe(true);
    expect(isOfficialRound('uji-2')).toBe(false);
    expect(claudeSemver('2.1.325 (Claude Code)')).toBe('2.1.325');
  });
  it('clean → no problems', () => expect(officialFreezeProblems(base)).toEqual([]));
  it('dirty code / claude / pen / model / hash changed → problems', () => {
    expect(officialFreezeProblems({ ...base, porcelainCode: ' M bench/src/x.ts' })[0]).toContain('code is not frozen');
    expect(officialFreezeProblems({ ...base, claude: '2.1.326 (Claude Code)' })[0]).toContain('claude A: 2.1.326 ≠ baseline 2.1.325');
    expect(officialFreezeProblems({ ...base, pendevDesktop: '1.2.24' })[0]).toContain('pen.dev desktop A: 1.2.24');
    expect(officialFreezeProblems({ ...base, pendevDesktop: undefined })[0]).toContain('pen.dev desktop A: (unreadable)');
    expect(officialFreezeProblems({ ...base, model: 'm' })[0]).toContain('model A');
    expect(officialFreezeProblems({ ...base, promptHashes: { A: 'ha', B: 'x' } })).toEqual(['prompt B hash x ≠ baseline hb (bench/baseline-pendev.json)']);
  });
  it('hash per prompt: prompt without a baseline, baseline without promptHashes, the newest baseline wins', () => {
    const ae = { ...base, promptIds: ['A', 'B', 'C', 'D', 'E'], promptHashes: { A: 'ha', B: 'hb', C: 'hc', D: 'hd', E: 'he' } };
    expect(officialFreezeProblems(ae)).toEqual(['baseline C, D, E not measured yet']);
    const withCde = indexBaselines([
      { source: 'bench/baseline-pendev.json', json: baselineJson({ A: 'ha', B: 'hb' }) },
      { source: 'bench/baseline-pendev-CDE-2026-11-20.json', json: baselineJson({ C: 'hc', D: 'hd', E: 'he' }, '2026-11-20T00:00:00.000Z') },
    ]);
    expect(officialFreezeProblems({ ...ae, baselines: withCde })).toEqual([]);
    // Claude Code moved to a new version: the old baseline is still recorded, but the freeze fails until A–E are measured again.
    expect(officialFreezeProblems({ ...ae, baselines: withCde, claude: '2.1.400' }).filter((x) => x.startsWith('claude'))).toHaveLength(5);
    const remeasured = indexBaselines([
      { source: 'bench/baseline-pendev.json', json: baselineJson({ A: 'ha', B: 'hb' }) },
      { source: 'bench/baseline-pendev-ABCDE-2026-11-21.json', json: { ...baselineJson({ A: 'ha', B: 'hb', C: 'hc', D: 'hd', E: 'he' }, '2026-11-21T00:00:00.000Z'), claudeVersion: '2.1.400' } },
    ]);
    expect(officialFreezeProblems({ ...ae, baselines: remeasured, claude: '2.1.400 (Claude Code)' })).toEqual([]);
    expect(remeasured.superseded.map((x) => `${x.prompt} ${x.source}`)).toEqual(['A bench/baseline-pendev.json', 'B bench/baseline-pendev.json']);
    expect(remeasured.byPrompt.A!.source).toBe('bench/baseline-pendev-ABCDE-2026-11-21.json');
    // A baseline without promptHashes = a problem, with no fallback to the whole hash.
    const legacy = indexBaselines([{ source: 'bench/baseline-pendev.json', json: { ...baselineJson({}), promptHashes: undefined, protocolHash: '907cb36f' } }]);
    expect(officialFreezeProblems({ ...base, baselines: legacy })).toEqual([
      'bench/baseline-pendev.json: no promptHashes (the whole protocol hash is not used as a guard; migrate it or measure again)',
      'baseline A, B not measured yet',
    ]);
  });
  it('stale lakard (startedAt ≤ dist mtime) → a problem only when checked after the restart', () => {
    const stale = { ...base, newestDistMtimeMs: Date.parse('2026-11-18T07:00:00.000Z') };
    expect(officialFreezeProblems(stale)[0]).toContain('lakard is stale');
    expect(officialFreezeProblems({ ...stale, checkLakardFresh: false })).toEqual([]);
    expect(officialFreezeProblems({ ...base, newestDistMtimeMs: undefined })[0]).toContain('dist does not exist');
  });
  it('judge text sha ≠ bench/rubric/rubric.json (DESIGN.md changed after the snapshot) → problem', () => {
    expect(officialFreezeProblems({ ...base, judgeText: { rubricVersion: '2', textSha256: { A: 'aa', B: 'b-new' } } })).toEqual(['judge rubric: judge text sha256 B b-new ≠ rubric.json bb']);
    expect(officialFreezeProblems({ ...base, rubric: undefined })[0]).toContain('rubric.json does not exist');
  });
  it('missing fonts / pool not ready → problem', () => {
    expect(officialFreezeProblems({ ...base, lakard: { ...base.lakard!, fonts: { families: [], missing: ['Inter'] } } })).toEqual(['missing fonts: Inter']);
    expect(officialFreezeProblems({ ...base, lakard: { ...base.lakard!, pool: { size: 2, ready: 0, recreated: 0 } } })[0]).toContain('pool');
    expect(officialFreezeProblems({ ...base, lakard: undefined })[0]).toContain('lakard');
  });
  it('(f) lakard schemaVersion ≠ bench / (g) photo provider is not unsplash → problem', () => {
    expect(officialFreezeProblems({ ...base, lakard: { ...base.lakard!, schemaVersion: 1 } })).toEqual([`lakard schemaVersion 1 ≠ ${SCHEMA_VERSION} (bench)`]);
    expect(SCHEMA_VERSION).toBe(26);
    const g = (photos: NonNullable<OfficialFreezeInput['lakard']>['photos']) => officialFreezeProblems({ ...base, lakard: { ...base.lakard!, photos } });
    expect(g({ provider: 'wikimedia', keyFile: 'absent', imported: 0 })[0]).toContain('lakard photo provider wikimedia ≠ unsplash');
    expect(g(undefined)[0]).toContain('lakard photo provider (not in /status) ≠ unsplash');
  });
  it('photo probe: unsplash ok; wikimedia (unsplash-429), fallbackReason unsplash-*, 0 results, error → problem', () => {
    const res = (x: Partial<{ provider: string; fallbackReason: string; n: number }>) => ({
      res: { provider: x.provider ?? 'unsplash', ...(x.fallbackReason ? { fallbackReason: x.fallbackReason } : {}), query: 'q', results: Array.from({ length: x.n ?? 3 }, (_, i) => ({ ref: `unsplash:abcdef${i}` })), thumbnails: [] },
    });
    expect(photoProbeProblems(res({}))).toEqual([]);
    expect(photoProbeProblems(res({ provider: 'wikimedia', fallbackReason: 'unsplash-429' }))).toEqual(['photo probe: provider wikimedia ≠ unsplash (fallbackReason unsplash-429)']);
    expect(photoProbeProblems(res({ fallbackReason: 'unsplash-empty' }))).toEqual(['photo probe: fallbackReason unsplash-empty']);
    expect(photoProbeProblems(res({ n: 0 }))).toEqual(['photo probe: 0 results']);
    expect(photoProbeProblems({ error: 'EXEC_ERROR: photo search failed' })).toEqual(['photo probe failed: EXEC_ERROR: photo search failed']);
  });
  it('score path: official rounds ≥ 2 → bench/round-<n>/; round 1 and trial rounds → bench/score-', () => {
    expect(scoreReportBase('2')).toBe('bench/round-2/score-');
    expect(scoreReportBase('10')).toBe('bench/round-10/score-');
    expect(scoreReportBase('1')).toBe('bench/score-');
    expect(scoreReportBase('uji-3')).toBe('bench/score-');
  });
  it('mtime terbaru dir (rekursif)', () => {
    const d = mkdtempSync(join(tmpdir(), 'mtime-'));
    expect(newestMtimeMs(d)).toBeUndefined();
    writeFileSync(join(d, 'a.js'), 'a');
    utimesSync(join(d, 'a.js'), 1000, 1000);
    writeFileSync(join(d, 'b.js'), 'b');
    utimesSync(join(d, 'b.js'), 3000, 3000);
    expect(newestMtimeMs(d)).toBe(3_000_000);
  });
  it('exclusive copy of the Lakar PNG: new → copied; identical → skipped; different → error, never overwritten', () => {
    const d = mkdtempSync(join(tmpdir(), 'png-'));
    writeFileSync(join(d, 'src.png'), 'A');
    const dest = join(d, 'round-1', 'A-lakar.png');
    expect(copyPngExclusive(join(d, 'src.png'), dest)).toBe('copied');
    expect(copyPngExclusive(join(d, 'src.png'), dest)).toBe('identical');
    writeFileSync(join(d, 'src2.png'), 'B');
    expect(() => copyPngExclusive(join(d, 'src2.png'), dest)).toThrow('not overwritten');
  });
});

// ---------- resume with judge results from an old rubric (R1/R2) ----------

const verdictAll = (sc: number) =>
  Object.fromEntries([
    ...['R1', 'R2', 'R4', 'R5', 'R6', 'R8', 'R9', 'R10'].map((r) => [r, { skor: sc, bukti: `${r} evidence top left element` }]),
    ['slop', { jumlah: 0, butir: [] }],
    ['emoji', 0],
    ['fokus', 'judul atas'],
  ]);
/** Fake claude judge: init without tools/MCP; X 2, Y 1; every spawn is logged to $SPAWNS. */
const FAKE_JUDGE = `import fs from 'node:fs';let s='';process.stdin.on('data',(d)=>(s+=d));process.stdin.on('end',()=>{
fs.appendFileSync(process.env.SPAWNS,'1\\n');
const w=(e)=>process.stdout.write(JSON.stringify(e)+'\\n');w({type:'system',subtype:'init',cwd:process.cwd(),tools:[],mcp_servers:[]});
w({type:'result',subtype:'success',is_error:false,result:${JSON.stringify(JSON.stringify({ X: verdictAll(2), Y: verdictAll(1) }))},total_cost_usd:0.01});});`;

describe('round --resume with judge results from an old rubric', () => {
  const roots: string[] = [];
  afterEach(() => {
    delete process.env.SPAWNS;
    for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
  });
  const tmp = () => {
    const r = mkdtempSync(join(tmpdir(), 'bench-round-resume-'));
    roots.push(r);
    return r;
  };

  it('(R1) a stored judge-text.md that differs from the current judge text → listed (pure function); same/missing → empty', () => {
    const roundDir = tmp();
    mkdirSync(join(roundDir, 'judge', 'A'), { recursive: true });
    mkdirSync(join(roundDir, 'judge', 'B'), { recursive: true });
    writeFileSync(join(roundDir, 'judge', 'A', 'judge-text.md'), 'judge text A v2');
    writeFileSync(join(roundDir, 'judge', 'B', 'judge-text.md'), 'judge text B v2.1');
    const texts = { A: { text: 'judge text A v2.1' }, B: { text: 'judge text B v2.1' }, C: { text: 'judge text C v2.1' } };
    expect(staleJudgeTexts(roundDir, texts)).toEqual([join('judge', 'A', 'judge-text.md')]);
    expect(staleJudgeTexts(roundDir, { B: texts.B, C: texts.C })).toEqual([]);
    expect(staleJudgeTexts(join(roundDir, 'missing'), texts)).toEqual([]);
  });

  it('(R2) same text: an ok repetition without R9/R10 runs again (spawn +1), complete repetitions are reused', async () => {
    const root = tmp();
    const protocol = loadProtocol();
    writeFileSync(join(root, 'fake.mjs'), FAKE_JUDGE);
    writeFileSync(join(root, 'mcp-empty.json'), EMPTY_MCP);
    process.env.SPAWNS = join(root, 'spawns');
    const spawns = () => (existsSync(join(root, 'spawns')) ? readFileSync(join(root, 'spawns'), 'utf8').split('\n').filter(Boolean).length : 0);
    const png = (w: number, h: number, v: number) => encodePngRgb({ width: w, height: h, data: new Uint8Array(w * h * 3).fill(v) });
    const input = {
      prompt: 'B',
      jdir: join(root, 'judge', 'B'),
      text: 'judge text B (test)',
      images: { lakar: judgeImagesFromStripPng(png(4, 6, 200)), pendev: judgeImagesFromStripPng(png(4, 8, 30)) },
      emptyMcpConfig: join(root, 'mcp-empty.json'),
      config: { ...protocol.config, timeoutMs: 10_000 },
      forbiddenCwdRoot: join(root, 'forbidden'),
      reuse: ROUND_JUDGE_REUSE,
      command: process.execPath,
      prefixArgs: [join(root, 'fake.mjs')],
    };
    const first = await judgePrompt(input);
    expect(first.fatal).toBeUndefined();
    expect(spawns()).toBe(3);
    // Repetition 2 is from an old rubric: ok without R9/R10.
    const repFile = join(root, 'judge', 'B', 'rep-2', 'rep.json');
    const old = JSON.parse(readFileSync(repFile, 'utf8')) as JudgeRepRecord & { verdict: Record<string, Record<string, unknown>> };
    expect(old.status).toBe('ok');
    for (const l of ['X', 'Y']) {
      delete old.verdict[l]!.R9;
      delete old.verdict[l]!.R10;
    }
    writeFileSync(repFile, JSON.stringify(old));
    const again = await judgePrompt(input);
    expect(spawns()).toBe(4);
    expect(again.reps.map((r) => r.status)).toEqual(['ok', 'ok', 'ok']);
    expect(again.reps[1]!.verdict?.X?.R9).toBeDefined();
    // All three repetitions are complete now: reused without spawning.
    await judgePrompt(input);
    expect(spawns()).toBe(4);
    expect(ROUND_JUDGE_REUSE({ ...old, status: 'invalid' })).toBe(false);
    expect(ROUND_JUDGE_REUSE({ ...old, status: 'failed' })).toBe(true);
  }, 30_000);
});

describe('the list of R3/R7 rules not counted yet is derived from G0_RULES', () => {
  it('current G0_RULES: all R3/R7 rules (LC-03, 06, 07, 11, 13, 14, 17, 18, 21) are present', () => {
    expect(r3r7Missing()).toBe('all catalog rules LC-03/06/07/11/13/14/17/18/21 are already in `G0_RULES`.');
  });
  it('the report uses the round\'s frozen G0_RULES (before 1.23, without LC-11/LC-18); unreadable → the current rules', () => {
    const pre = JSON.stringify({ 'LC-01a': {}, 'LC-02a': {}, 'LC-05': {}, 'LC-12': {}, 'LC-20': {} });
    expect(r3r7Missing(frozenG0Rules(pre))).toBe('rules LC-03/06/07/11/13/14/17/18/21 are not in `G0_RULES` yet.');
    for (const bad of [undefined, '[]', 'not json']) expect(r3r7Missing(frozenG0Rules(bad))).toBe('all catalog rules LC-03/06/07/11/13/14/17/18/21 are already in `G0_RULES`.');
  });
  it('no catalog rules / all present', () => {
    expect(r3r7Missing({})).toBe('rules LC-03/06/07/11/13/14/17/18/21 are not in `G0_RULES` yet.');
    const all = Object.fromEntries(['LC-03', 'LC-06', 'LC-07', 'LC-11', 'LC-13', 'LC-14', 'LC-17', 'LC-18', 'LC-21'].map((r) => [r, 1]));
    expect(r3r7Missing(all)).toContain('all catalog rules');
  });
});

describe('mechanical R3/R7 (G1 round)', () => {
  const f = (rule: string, level: 'error' | 'warning', n = 1) => Array.from({ length: n }, () => ({ rule, level }));
  it('R3 from LC-07/LC-11/LC-06; R7 from non-gate errors + structural warnings', () => {
    expect(technicalScores(f('LC-07', 'warning', 6))).toMatchObject({ R3: 0, R7: 2 });
    expect(technicalScores(f('LC-06', 'warning', 2))).toMatchObject({ R3: 1, R7: 2 });
    expect(technicalScores([])).toMatchObject({ R3: 2, R7: 2, nonGateErrors: 0, structuralWarnings: 0, flags: [] });
    expect(technicalScores([...f('LC-07', 'warning', 2), ...f('LC-11', 'error', 2), ...f('LC-06', 'warning', 1)])).toMatchObject({ R3: 1 });
    expect(technicalScores([...f('LC-07', 'warning', 2), ...f('LC-11', 'error', 2), ...f('LC-06', 'warning', 2)])).toMatchObject({ R3: 0 });
    expect(technicalScores(f('LC-18', 'warning', 3))).toMatchObject({ R7: 2, structuralWarnings: 3 });
    expect(technicalScores(f('LC-18', 'warning', 4))).toMatchObject({ R7: 1, structuralWarnings: 4 });
    expect(technicalScores([...f('LC-03', 'warning', 4), ...f('LC-21', 'warning', 4)])).toMatchObject({ R7: 1, structuralWarnings: 8 });
    expect(technicalScores([...f('LC-13', 'warning', 5), ...f('LC-14', 'warning', 2), ...f('LC-17', 'warning', 2)])).toMatchObject({ R7: 0, structuralWarnings: 9 });
    // Non-structural warnings (e.g. LC-30) and gate errors (LC-02a) do not count in R7.
    expect(technicalScores([...f('LC-30', 'warning', 20), ...f('LC-02a', 'error', 3)])).toMatchObject({ R3: 2, R7: 2, nonGateErrors: 0 });
    // Non-gate errors: rules that are not gates in the @lakar/schema catalog (or not in the catalog yet).
    const two = technicalScores(f('LC-12', 'error', 2));
    expect(two).toMatchObject({ R7: 1, nonGateErrors: 2, flags: ['Adam to check: false positive? (2 non-gate errors)'] });
    expect(technicalScores(f('LC-13', 'error', 3))).toMatchObject({ R7: 0, nonGateErrors: 3 });
    expect(technicalScores([...f('LC-12', 'error', 1), ...f('LC-18', 'warning', 9)])).toMatchObject({ R7: 0 });
  });

  it('R3 = 0 or R7 = 0 → the G1 gate fails; without `technical` (G0, practice) not counted', () => {
    const g = { promptId: 'C', layoutGate: 0, sizeProblems: [], wallMs: 100_000, baselineMedianMs: 100_000 };
    expect(lakarGate(g)).toEqual({ ok: true, reasons: [], timeRatio: 1 });
    expect(lakarGate({ ...g, technical: technicalScores([]) }).ok).toBe(true);
    expect(lakarGate({ ...g, technical: technicalScores(f('LC-07', 'warning', 6)) }).reasons).toEqual(['R3 = 0 (LC-07 6, LC-11 0, LC-06 0; > 5)']);
    expect(lakarGate({ ...g, technical: technicalScores(f('LC-12', 'error', 3)) }).reasons).toEqual(['R7 = 0 (3 non-gate errors, 0 structural warnings)']);
    expect(lakarGate({ ...g, technical: null }).reasons).toEqual(['R3/R7 not measured (no layout_check findings)']);
    const gate = lakarGate({ ...g, technical: technicalScores(f('LC-07', 'warning', 6)) });
    expect(decide({ gate, lakarRunOk: true, pendevRunOk: true, score: undefined, pendevBrief: { sizeProblems: [] } }).decision).toBe('Kalah');
  });
});

describe('G1 decision (provisional)', () => {
  const ok = { agent: 0, lint: 0, judge: 0 };
  const r = (prompt: string, decision: Decision, x: Partial<G1PromptInput> = {}): G1PromptInput => ({ prompt, decision: { decision, why: 'x' }, timeRatio: 1.2, emoji: ok, ...x });
  const five = (ds: Decision[]) => ['A', 'B', 'C', 'D', 'E'].map((p, i) => r(p, ds[i]!));
  it('lolos: ≥ 4 Setara/Lebih baik, ≥ 1 Lebih baik, emoji 0, ratio ≤ 1.5', () => {
    expect(decideG1(five(['Lebih baik', 'Setara', 'Setara', 'Setara', 'Kalah']), 'lengkap').decision).toBe('lolos');
    expect(decideG1(five(['Lebih baik', 'Setara', 'Setara', 'Setara', 'Setara']), 'tidak lengkap').decision).toBe('lolos');
  });
  it('gagal: 2 Kalah, no Lebih baik, emoji > 0, ratio > 1.5', () => {
    expect(decideG1(five(['Lebih baik', 'Setara', 'Setara', 'Kalah', 'Kalah']), 'lengkap')).toEqual({ decision: 'gagal', why: 'Setara/Lebih baik on at most 3 of 5 < 4 (Kalah on D, E)' });
    expect(decideG1(five(['Setara', 'Setara', 'Setara', 'Setara', 'Setara']), 'lengkap')).toEqual({ decision: 'gagal', why: 'no prompt is Lebih baik' });
    const emoji = five(['Lebih baik', 'Setara', 'Setara', 'Setara', 'Setara']);
    emoji[2] = { ...emoji[2]!, emoji: { agent: 0, lint: 1, judge: 0 } };
    expect(decideG1(emoji, 'lengkap')).toEqual({ decision: 'gagal', why: 'C Lakar emoji (b) 1' });
    const slow = five(['Lebih baik', 'Setara', 'Setara', 'Setara', 'Setara']);
    slow[4] = { ...slow[4]!, timeRatio: 1.51 };
    expect(decideG1(slow, 'lengkap')).toEqual({ decision: 'gagal', why: 'E time ratio 1.51 > 1.5' });
    // Certain to fail even with an uncertain prompt: 2 Kalah + 1 tidak dapat dinilai.
    expect(decideG1(five(['Lebih baik', 'Setara', 'Kalah', 'Kalah', 'tidak dapat dinilai']), 'tidak lengkap').decision).toBe('gagal');
  });
  it('tidak dapat diputuskan: cancelled, missing prompt, a tidak dapat dinilai that could still change the result, time/emoji not measured', () => {
    expect(decideG1(five(['Lebih baik', 'Setara', 'Setara', 'Setara', 'Setara']), 'dibatalkan')).toEqual({ decision: 'tidak dapat diputuskan', why: 'the round was cancelled' });
    expect(decideG1(five(['Lebih baik', 'Setara', 'Setara', 'Setara', 'Setara']).slice(0, 4), 'tidak lengkap')).toEqual({ decision: 'tidak dapat diputuskan', why: 'prompt E missing from the round' });
    expect(decideG1(five(['Lebih baik', 'Setara', 'Setara', 'Kalah', 'tidak dapat dinilai']), 'lengkap')).toEqual({ decision: 'tidak dapat diputuskan', why: 'E tidak dapat dinilai' });
    expect(decideG1(five(['Setara', 'Setara', 'Setara', 'Setara', 'tidak dapat dinilai']), 'lengkap').decision).toBe('tidak dapat diputuskan');
    const t = five(['Lebih baik', 'Setara', 'Setara', 'Setara', 'Setara']);
    t[1] = { ...t[1]!, timeRatio: undefined };
    t[3] = { ...t[3]!, emoji: { agent: 0, lint: undefined, judge: undefined } };
    expect(decideG1(t, 'lengkap')).toEqual({ decision: 'tidak dapat diputuskan', why: 'B time not measured; D emoji (b)/(c) not measured' });
  });
  it('g1Input takes the gate ratio and Lakar emoji (a)/(b)/(c) from the round results', () => {
    const pr = {
      prompt: 'C',
      baselineMedianMs: 1,
      runs: { lakar: { agentEmoji: { emoji: 1, glyphs: 0, samples: [] }, lintEmoji: { lc01a: 2, lc01b: 3 } } },
      gate: { ok: true, reasons: [], timeRatio: 1.1 },
      sizeProblems: [],
      score: { tools: { lakar: { emoji: { median: 0 } } } },
      decision: { decision: 'Setara', why: 'x' },
    } as unknown as RoundPrompt;
    expect(g1Input(pr)).toEqual({ prompt: 'C', decision: { decision: 'Setara', why: 'x' }, timeRatio: 1.1, emoji: { agent: 1, lint: 5, judge: 0 } });
  });
});
