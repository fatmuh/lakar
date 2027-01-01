import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildJudgeText, buildJudgeTextWith, DESIGN_MD_PATH, judgeC7Problems, judgeLeaks, NO_CRITERIA_SENTENCE } from '../judge/prompt.js';
import { readRubricJson } from '../judge/rubric.js';
import { GOLDEN_SET_PATH, loadProtocol } from '../protocol.js';
import type { RoundRun } from '../round/report.js';
import { boardSizeProblems, boardSizeProblemsFor, sizeRuleFor } from '../lakar/run.js';
import { BENCH_ROOT } from '../protocol.js';
import { penDesktopRestartStep, restartPenDesktopAfterSeries, sha256, type PenDesktopRestartDeps } from '../sys.js';
import {
  beforeAfter,
  budgetProblem,
  comparisonMeta,
  reuseFor,
  reuseText,
  EFFECTS_SERIES,
  POLISH_RUNS,
  POLISH_SERIES,
  EFFECTS_RUNS,
  passMinOf,
  PRACTICE_RUNS,
  PRACTICE_SERIES,
  SERIES,
  emojiOf,
  estimateCost,
  BUDGET_USD,
  MAX_ITER,
  parsePracticeArgs,
  pendevReuseProblems,
  practiceDrift,
  practiceOutcome,
  practicePromptC7Problems,
  practiceRubricProblems,
  preparePracticeJudgeTexts,
  previousCosts,
  renderPractice,
  renderPracticeMarkdown,
  selectPrompts,
  type PracticeFrozen,
  type PracticePromptResult,
  type PracticeReport,
} from './main.js';
import { EFFECT_PROMPTS_PATH, EFFECT_PROMPTS_SHA256, loadPracticePrompts, POLISH_PROMPTS_PATH, POLISH_PROMPTS_SHA256, PRACTICE_DIR, PRACTICE_ID, PRACTICE_PROMPTS_PATH, PRACTICE_PROMPTS_SHA256 } from './prompts.js';

const HAVE_SOURCES = existsSync(DESIGN_MD_PATH) && existsSync(GOLDEN_SET_PATH);
const { prompts } = loadPracticePrompts();

describe('practice: arguments', () => {
  it('iter required, max 7; only, reuse-pendev (< iter), resume, dry-run', () => {
    expect(parsePracticeArgs(['--iter', '1'])).toEqual({ ok: true, value: { series: 'practice', iter: 1, only: undefined, reusePendev: undefined, resume: false, dryRun: false } });
    expect(parsePracticeArgs(['--', '--iter=2', '--only', 'P1,P3,P1', '--reuse-pendev', '1', '--resume', '--dry-run'])).toEqual({
      ok: true,
      value: { series: 'practice', iter: 2, only: ['P1', 'P3'], reusePendev: 1, resume: true, dryRun: true },
    });
    expect(parsePracticeArgs([]).ok).toBe(false);
    expect(parsePracticeArgs(['--iter', '0']).ok).toBe(false);
    expect(parsePracticeArgs(['--iter', String(MAX_ITER + 1)])).toMatchObject({ ok: false, error: expect.stringContaining('at most') });
    expect(parsePracticeArgs(['--iter', '2', '--reuse-pendev', '2']).ok).toBe(false);
    expect(parsePracticeArgs(['--iter', '1', '--only', 'A']).ok).toBe(false);
    expect(parsePracticeArgs(['--iter', '1', '--round', '1']).ok).toBe(false);
  });

  it('selectPrompts: subset --only, unknown ID = a problem', () => {
    expect(selectPrompts(prompts, undefined).prompts.map((p) => p.id)).toEqual(['P1', 'P2', 'P3', 'P4']);
    expect(selectPrompts(prompts, ['P3', 'P1']).prompts.map((p) => p.id)).toEqual(['P1', 'P3']);
    expect(selectPrompts(prompts, ['P9']).problems).toEqual(['prompt P9 is not in prompts.json']);
  });
});

describe('practice: reusing pen.dev, cost, budget', () => {
  it('incomplete source iteration → a problem per prompt (before spawning)', () => {
    const ok = { exists: true, status: 'success', wallMs: 100_000, strip: true };
    expect(pendevReuseProblems(1, ['P1', 'P2'], () => ok)).toEqual([]);
    const bad = pendevReuseProblems(1, ['P1', 'P2', 'P3', 'P4'], (id) =>
      id === 'P1' ? { ...ok, exists: false } : id === 'P2' ? { ...ok, status: 'failed' } : id === 'P3' ? { ...ok, strip: false } : { ...ok, exists: false, reusedFrom: 1 },
    );
    expect(bad).toEqual([
      'P1: there is no pen.dev run in iteration 1',
      'P2: the pen.dev run of iteration 1 has status failed, not success',
      'P3: there is no pen.dev strip in iteration 1',
      'P4: there is no pen.dev run in iteration 1 (iteration 1 reused iteration 1; use --reuse-pendev 1)',
    ]);
  });

  it('estimated remaining cost: final runs and complete judging do not count; reusing pen.dev = 0', () => {
    const ids = ['P1', 'P2', 'P3', 'P4'];
    expect(estimateCost({ prompts: ids, reusePendev: false, doneRuns: new Set(), doneJudge: new Set() })).toBe(11.2);
    expect(estimateCost({ prompts: ids, reusePendev: true, doneRuns: new Set(), doneJudge: new Set() })).toBe(7.6);
    expect(estimateCost({ prompts: ids, reusePendev: false, doneRuns: new Set(['P1-pendev', 'P1-lakar']), doneJudge: new Set(['P1']) })).toBe(8.4);
  });

  it('cumulative cost from earlier reports; budget $58.09 (max 8 iterations)', () => {
    expect(MAX_ITER).toBe(8);
    expect(BUDGET_USD).toBe(58.09);
    expect(parsePracticeArgs(['--iter', '8', '--reuse-pendev', '2'])).toMatchObject({ ok: true, value: { iter: 8, reusePendev: 2 } });
    expect(parsePracticeArgs(['--iter', '9'])).toMatchObject({ ok: false });
    const reports: Record<number, { cost: { iteration: number } }> = { 1: { cost: { iteration: 9.5 } }, 2: { cost: { iteration: 6.25 } } };
    expect(previousCosts(3, (j) => reports[j])).toEqual({ byIter: { 1: 9.5, 2: 6.25 }, total: 15.75 });
    expect(previousCosts(1, () => undefined)).toEqual({ byIter: {}, total: 0 });
    // an iteration without a report (stopped) uses the stored run costs; a report still comes first
    expect(previousCosts(4, (j) => reports[j], (j) => (j === 3 ? 2.66 : j === 1 ? 99 : undefined))).toEqual({ byIter: { 1: 9.5, 2: 6.25, 3: 2.66 }, total: 18.41 });
    expect(budgetProblem(15.75, 7.6)).toBeUndefined();
    expect(budgetProblem(23, 7.6)).toBeUndefined();
    expect(budgetProblem(45.18, 7.6)).toBeUndefined();
    expect(budgetProblem(48.09, 7.6)).toBeUndefined();
    expect(budgetProblem(50.5, 7.6)).toMatch(/budget: spent \$50\.50 \+ estimated remainder \$7\.60 > \$58\.09/);
    expect(budgetProblem(23, 7.6, 30)).toMatch(/budget: spent \$23\.00 \+ estimated remainder \$7\.60 > \$30/);
  });
});

const run = (wallMs: number, extra: Partial<RoundRun> = {}, gate = 0): RoundRun =>
  ({
    key: 'k',
    prompt: 'P1',
    tool: 'lakar',
    dir: 'd',
    record: { wallMs, frames: [], lakar: { layout: { summary: { gate, error: 0, warning: 0 } } } },
    reconnect: undefined,
    agentEmoji: { emoji: 0, glyphs: 0, samples: [] },
    lintEmoji: { lc01a: 0, lc01b: 0 },
    strip: undefined,
    previous: [],
    ...extra,
  }) as unknown as RoundRun;

const result = (id: string, decision: string, o: { lakarMs?: number; pendevMs?: number; judgeEmoji?: number; gate?: number; agentEmoji?: number } = {}): Pick<PracticePromptResult, 'id' | 'decision' | 'runs' | 'emoji'> => {
  const lakar = run(o.lakarMs ?? 100_000, o.agentEmoji ? { agentEmoji: { emoji: o.agentEmoji, glyphs: 0, samples: ['x'] } } : {}, o.gate ?? 0);
  const pendev = run(o.pendevMs ?? 100_000);
  return {
    id,
    decision: { decision: decision as never, why: '' },
    runs: { lakar, pendev },
    emoji: { lakar: emojiOf(lakar, { values: [], median: o.judgeEmoji ?? 0, range: 0, flag: false }, 'lakar'), pendev: emojiOf(pendev, undefined, 'pendev') },
  };
};

describe('practice: iteration result (AC)', () => {
  const ids = ['P1', 'P2', 'P3', 'P4'];
  it('passes: ≥ 3 of 4 Setara/Lebih baik, time ≤ 1.5×, emoji 0, gate 0', () => {
    const r = practiceOutcome([result('P1', 'Setara'), result('P2', 'Lebih baik'), result('P3', 'Kalah'), result('P4', 'Setara', { lakarMs: 150_000 })], ids);
    expect(r).toEqual({ pass: true, passCount: 3, total: 4, reasons: [] });
  });

  it('fails: 2 of 4, time > 1.5×, emoji (a)/(c), gate, missing prompt', () => {
    const r = practiceOutcome(
      [result('P1', 'Setara', { lakarMs: 151_000 }), result('P2', 'Kalah', { agentEmoji: 1 }), result('P3', 'Kalah', { judgeEmoji: 1, gate: 2 })],
      ids,
    );
    expect(r.pass).toBe(false);
    expect(r.reasons).toEqual([
      'prompts missing from this iteration: P4',
      'Setara/Lebih baik 1 of 3 (< 3)',
      'P1: Lakar time 151.0 s > 1.5 × pen.dev 100.0 s',
      'P2: Lakar emoji (a) 1 / (b) 0 / (c) 0',
      'P3: Lakar emoji (a) 0 / (b) 0 / (c) 1',
      'P3: layout_check gate 2',
    ]);
  });
});

describe('practice: guards', () => {
  const frozen: PracticeFrozen = {
    head: 'h',
    porcelain: '',
    protocolHash: 'p',
    wrapperSha256: 'w',
    promptsSha256: 's',
    model: 'm',
    claude: 'c',
    pendevDesktop: '1',
    lakard: { pid: 1 },
    skills: { 'core.md': 'a' },
    distSha: {},
    rubric: { version: '2.1', lampiranBSha256: 'l' },
    judge: { model: 'm', argv: 'x', textSha256: { P1: 'j' } },
    reusePendev: undefined,
  };
  it('drift on --resume: changed skills/prompts are recorded, the lakard pid is not', () => {
    expect(practiceDrift(frozen, { ...frozen, lakard: { pid: 2 } })).toEqual([]);
    expect(practiceDrift(frozen, { ...frozen, skills: { 'core.md': 'b' }, promptsSha256: 't' })).toEqual(['promptsSha256: s → t', 'skills: {"core.md":"a"} → {"core.md":"b"}']);
  });

  it.skipIf(!HAVE_SOURCES)('drifted rubric → a problem; the current rubric (= rubric.json = Lampiran B, ≥ 2.1) passes', () => {
    const design = readFileSync(DESIGN_MD_PATH, 'utf8');
    const rj = readRubricJson()!;
    expect(practiceRubricProblems(design, rj)).toEqual([]);
    expect(practiceRubricProblems(design, { ...rj, version: '2' })).toEqual(expect.arrayContaining([expect.stringContaining('rubric.json version 2 < 2.1')]));
    expect(practiceRubricProblems(design.replace(`Versi rubrik: ${rj.version}`, 'Versi rubrik: 9.9'), rj).length).toBeGreaterThan(0);
    expect(practiceRubricProblems(design, undefined)).toEqual(['bench/rubric/rubric.json does not exist']);
  });

  it.skipIf(!HAVE_SOURCES)('practice judge text: no golden criteria, neutral sentence, passes leak + C7; the A/B texts still = rubric.json', () => {
    const design = readFileSync(DESIGN_MD_PATH, 'utf8');
    const golden = readFileSync(GOLDEN_SET_PATH, 'utf8');
    const protocol = loadProtocol();
    const texts = preparePracticeJudgeTexts(protocol, prompts, design);
    for (const p of prompts) {
      const t = texts[p.id]!;
      expect(t.text).toContain(p.text);
      expect(t.text).toContain(NO_CRITERIA_SENTENCE);
      expect(t.text).not.toContain('## Kriteria golden untuk prompt ini');
      expect(t.text).toContain('| R10 |');
      expect(judgeLeaks(t.text)).toEqual([]);
      expect(t.rubricVersion).toBe(readRubricJson()!.version);
      expect(practicePromptC7Problems(renderPractice(protocol, p), golden)).toEqual([]);
    }
    // The guard works: a secret sentence in a fake skill is detected.
    const secretLine = texts.P1!.secret.split('\n').find((l) => l.startsWith('| R9 |'))!;
    expect(judgeC7Problems(texts.P1!.secret, [{ name: 'skill palsu', text: secretLine }]).length).toBeGreaterThan(0);
    // A/B are byte-identical to the rubric snapshot (buildJudgeText = buildJudgeTextWith + golden criteria).
    const rj = readRubricJson()!;
    for (const id of ['A', 'B'] as const) expect(sha256(buildJudgeText(design, golden, id, protocol.prompts[id]).text), id).toBe(rj.judgeTextSha256[id]);
    expect(buildJudgeTextWith(design, ['1. example'], 'x').text).toContain('## Kriteria golden untuk prompt ini\n\n1. example');
  });

  it.skipIf(!HAVE_SOURCES)('C7 practice prompts: golden criteria phrases and forbidden tokens are detected', () => {
    const golden = readFileSync(GOLDEN_SET_PATH, 'utf8');
    expect(practicePromptC7Problems('Desain sesuai rubrik juri.', golden)).toEqual(expect.arrayContaining([expect.stringContaining('forbidden token')]));
  });
});

describe('practice: report', () => {
  it('the markdown has the pass status, tables, cumulative cost and the .pen guard', () => {
    const r = result('P1', 'Setara');
    const res = {
      ...r,
      name: 'Rakit Kode',
      kind: 'landing',
      size: { width: 1440, height: null },
      judgeTextSha256: 'abc',
      pendevReusedFrom: 1,
      gate: { ok: true, reasons: [], timeRatio: 1 },
      sizeProblems: [],
      pendevSizeProblems: ['board x 1440×900 ≠ 1440×800'],
      score: undefined,
      pngs: { lakar: 'bench/practice/1/P1-lakar.png', pendev: 'bench/runs/practice/1/P1-pendev.png' },
      cost: { lakar: 1, pendev: 0.8, pendevCounted: false, judge: 0.7 },
    } as PracticePromptResult;
    const rep = {
      iter: 2,
      date: 'd',
      status: 'lengkap',
      statusReasons: [],
      frozen: {
        head: 'h',
        porcelain: '',
        protocolHash: 'p',
        wrapperSha256: 'w',
        promptsSha256: 's',
        model: 'm',
        claude: 'c',
        pendevDesktop: '1',
        lakard: {},
        skills: {},
        distSha: {},
        rubric: { version: '2.1', lampiranBSha256: 'l' },
        judge: { model: 'm', argv: 'x', textSha256: {} },
        reusePendev: 1,
      },
      wrapper: 'W {{PROMPT}}',
      argv: { lakar: 'a', pendev: 'b', judge: 'c' },
      results: [res],
      outcome: { pass: false, passCount: 1, total: 1, reasons: ['prompt tidak ada di iterasi ini: P2'] },
      cost: { pendev: 0, lakar: 1, judge: 0.7, iteration: 1.7, previous: { 1: 9 }, cumulative: 10.7, budget: 30 },
      penGuard: { files: 31, changed: [], removed: [], added: [] },
      lakardActiveAfter: 'active',
      notes: ['n'],
    } satisfies PracticeReport;
    const md = renderPracticeMarkdown(rep);
    expect(md).toContain('## Hasil iterasi: **belum lulus**');
    expect(md).toContain('| P1 Rakit Kode | landing (1440×bebas) |');
    expect(md).toContain('(iter 1)');
    expect(md).toContain('kumulatif **$10.70** dari anggaran $30');
    expect(md).toContain('`bench/practice/1/P1-lakar.png`');
    expect(md).toContain('31 file `.pen`');
  });
});

describe('practice: series (story 22)', () => {
  it('--series: default practice; effects; unknown is rejected', () => {
    expect(parsePracticeArgs(['--series', 'effects', '--iter', '2', '--reuse-pendev', '1'])).toEqual({
      ok: true,
      value: { series: 'effects', iter: 2, only: undefined, reusePendev: 1, resume: false, dryRun: false },
    });
    expect(parsePracticeArgs(['--series=effects', '--iter', '1', '--only', 'P6'])).toMatchObject({ ok: true, value: { series: 'effects', only: ['P6'] } });
    expect(parsePracticeArgs(['--series', 'effects', '--iter', '1', '--only', 'P1']).ok).toBe(false);
    expect(parsePracticeArgs(['--series', 'round', '--iter', '1'])).toMatchObject({ ok: false, error: expect.stringContaining('--series') });
  });

  it('effects series: max 3 iterations (the 4th is rejected), practice stays at max 8', () => {
    expect(parsePracticeArgs(['--series', 'effects', '--iter', '3', '--reuse-pendev', '1']).ok).toBe(true);
    expect(parsePracticeArgs(['--series', 'effects', '--iter', '4'])).toMatchObject({ ok: false, error: '--iter 4 > 3: the effects series has at most 3 iterations' });
    expect(parsePracticeArgs(['--iter', '9'])).toMatchObject({ ok: false, error: '--iter 9 > 8: practice has at most 8 iterations' });
  });

  it('the default config is identical to the old behaviour', () => {
    expect(PRACTICE_SERIES).toEqual({
      id: 'practice',
      title: 'Latihan skill',
      promptsPath: PRACTICE_PROMPTS_PATH,
      sha: PRACTICE_PROMPTS_SHA256,
      ids: PRACTICE_ID,
      maxIter: 8,
      budgetUsd: 58.09,
      passRule: { min: 3 },
      reportPrefix: 'practice',
      runsRoot: PRACTICE_RUNS,
      pngDir: PRACTICE_DIR,
      // The only deliberate change (story 20): pen-desktop also restarts after the pen.dev series in the practice series.
      restartPenDesktop: true,
      compareWithFirst: false,
    });
    expect(SERIES.practice).toBe(PRACTICE_SERIES);
    expect(passMinOf(PRACTICE_SERIES, 4)).toBe(3);
  });

  it('effects config: P5/P6 frozen, $15, every prompt must pass, separate report/runs/PNGs', () => {
    expect(EFFECTS_SERIES).toMatchObject({ id: 'effects', promptsPath: EFFECT_PROMPTS_PATH, sha: EFFECT_PROMPTS_SHA256, maxIter: 3, budgetUsd: 15, passRule: 'all', reportPrefix: 'effects', runsRoot: EFFECTS_RUNS, restartPenDesktop: true });
    expect(EFFECTS_SERIES.runsRoot.endsWith('bench/runs/practice-effects')).toBe(true);
    expect(EFFECTS_SERIES.pngDir.endsWith('bench/practice/effects')).toBe(true);
    expect(loadPracticePrompts(EFFECTS_SERIES.promptsPath, EFFECTS_SERIES.sha).prompts.map((p) => p.id)).toEqual(['P5', 'P6']);
    expect(passMinOf(EFFECTS_SERIES, 2)).toBe(2);
  });

  it('polish config: P7–P9 frozen, max 6 iterations, $34.58 cumulative, its own cost estimate, every prompt must pass, comparison with iteration 1, separate report/runs/PNGs', () => {
    expect(POLISH_SERIES).toMatchObject({ id: 'polish', promptsPath: POLISH_PROMPTS_PATH, sha: POLISH_PROMPTS_SHA256, maxIter: 6, budgetUsd: 34.58, passRule: 'all', reportPrefix: 'polish', runsRoot: POLISH_RUNS, restartPenDesktop: true, compareWithFirst: true });
    expect(POLISH_SERIES.costEstimate).toEqual({ pendev: 0.6, lakar: 1.15, judge: 0.8 });
    expect(parsePracticeArgs(['--series', 'polish', '--iter', '6', '--reuse-pendev', '1'])).toMatchObject({ ok: true, value: { series: 'polish', iter: 6, reusePendev: 1 } });
    expect(parsePracticeArgs(['--series', 'polish', '--iter', '7'])).toMatchObject({ ok: false, error: '--iter 7 > 6: the polish series has at most 6 iterations' });
    expect(POLISH_SERIES.runsRoot.endsWith('bench/runs/practice-polish')).toBe(true);
    expect(POLISH_SERIES.pngDir.endsWith('bench/practice/polish')).toBe(true);
    expect(SERIES.polish).toBe(POLISH_SERIES);
    expect(loadPracticePrompts(POLISH_SERIES.promptsPath, POLISH_SERIES.sha).prompts.map((p) => p.id)).toEqual(['P7', 'P8', 'P9']);
    expect(parsePracticeArgs(['--series', 'polish', '--iter', '2', '--reuse-pendev', '1', '--only', 'P8'])).toMatchObject({ ok: true, value: { series: 'polish', only: ['P8'], reusePendev: 1 } });
    expect(parsePracticeArgs(['--series', 'polish', '--iter', '1', '--only', 'P5']).ok).toBe(false);
  });

  it('practiceOutcome when all must pass: one Kalah prompt → not passing', () => {
    const ids = ['P5', 'P6'];
    expect(practiceOutcome([result('P5', 'Setara'), result('P6', 'Lebih baik')], ids, passMinOf(EFFECTS_SERIES, 2))).toEqual({ pass: true, passCount: 2, total: 2, reasons: [] });
    const r = practiceOutcome([result('P5', 'Setara'), result('P6', 'Kalah')], ids, passMinOf(EFFECTS_SERIES, 2));
    expect(r.pass).toBe(false);
    expect(r.reasons).toEqual(['Setara/Lebih baik 1 of 2 (< 2)']);
  });

  it('$15 budget: a full iteration 1 + iteration 2 with reuse fits; going over the rest → Abort', () => {
    const iter1 = estimateCost({ prompts: ['P5', 'P6'], reusePendev: false, doneRuns: new Set(), doneJudge: new Set() });
    const iter2 = estimateCost({ prompts: ['P5', 'P6'], reusePendev: true, doneRuns: new Set(), doneJudge: new Set() });
    expect(iter1).toBe(5.6);
    expect(iter2).toBe(3.8);
    expect(budgetProblem(0, iter1, EFFECTS_SERIES.budgetUsd)).toBeUndefined();
    expect(budgetProblem(9.5, iter2, EFFECTS_SERIES.budgetUsd)).toBeUndefined();
    expect(budgetProblem(11.5, iter2, EFFECTS_SERIES.budgetUsd)).toMatch(/budget: spent \$11\.50 \+ estimated remainder \$3\.80 > \$15/);
  });

  it('before (iteration 1) / after comparison', () => {
    const before = [{ ...result('P5', 'Kalah', { lakarMs: 200_000 }), score: undefined }];
    const now = [{ ...result('P5', 'Setara', { lakarMs: 120_000 }), score: undefined }, { ...result('P6', 'Setara'), score: undefined }];
    const c = beforeAfter(before, now);
    expect(c.map((x) => [x.id, x.before?.decision, x.after.decision, x.before?.ratio, x.after.ratio])).toEqual([
      ['P5', 'Kalah', 'Setara', 2, 1.2],
      ['P6', undefined, 'Setara', undefined, 1],
    ]);
  });
});

describe('story 24: reusing pen.dev per prompt, series cost, comparison for iterations ≥ 3', () => {
  it('--reuse-pendev: a number (all prompts) or a map per prompt; invalid IDs/iterations are rejected', () => {
    expect(parsePracticeArgs(['--series', 'polish', '--iter', '3', '--reuse-pendev', 'P8=1,P9=1'])).toMatchObject({ ok: true, value: { reusePendev: { P8: 1, P9: 1 } } });
    expect(parsePracticeArgs(['--series', 'polish', '--iter', '4', '--reuse-pendev', 'P7=3,P8=1,P9=1'])).toMatchObject({ ok: true, value: { reusePendev: { P7: 3, P8: 1, P9: 1 } } });
    expect(parsePracticeArgs(['--series', 'polish', '--iter', '3', '--reuse-pendev=2'])).toMatchObject({ ok: true, value: { reusePendev: 2 } });
    for (const bad of ['P8=3', 'P1=1', 'P8=1,P8=1', 'P8', 'P8=0', 'P8=x', ',']) expect(parsePracticeArgs(['--series', 'polish', '--iter', '3', '--reuse-pendev', bad]).ok, bad).toBe(false);
    expect(reuseFor(1, 'P7')).toBe(1);
    expect(reuseFor({ P8: 1 }, 'P7')).toBeUndefined();
    expect(reuseFor({ P8: 1 }, 'P8')).toBe(1);
    expect(reuseFor(undefined, 'P8')).toBeUndefined();
    expect(reuseText(1)).toBe('iterasi 1');
    expect(reuseText(undefined)).toBe('tidak');
    expect(reuseText({ P8: 1, P9: 1 })).toBe('P8 ← iterasi 1, P9 ← iterasi 1; prompt lain pen.dev baru');
  });

  it('cost estimate: pen.dev counts only for prompts without a source; polish series estimate', () => {
    const ids = ['P7', 'P8', 'P9'];
    const est = POLISH_SERIES.costEstimate!;
    // Polish iteration 3: new pen.dev for P7 + Lakar P7–P9 + judge = 0.6 + 3 × 1.15 + 3 × 0.8 = 6.45.
    expect(estimateCost({ prompts: ids, reusePendev: new Set(['P8', 'P9']), doneRuns: new Set(), doneJudge: new Set(), estimate: est })).toBe(6.45);
    expect(estimateCost({ prompts: ids, reusePendev: new Set(ids), doneRuns: new Set(), doneJudge: new Set(), estimate: est })).toBe(5.85);
    expect(budgetProblem(12.74, 6.45, POLISH_SERIES.budgetUsd)).toBeUndefined();
    // Story 2.16: iteration 5 (full reuse) from $22.58 spent = $28.43 ≤ $34.58; iteration 6 after that also fits.
    expect(budgetProblem(22.58, 5.85, POLISH_SERIES.budgetUsd)).toBeUndefined();
    expect(budgetProblem(28.43, 5.85, POLISH_SERIES.budgetUsd)).toBeUndefined();
    expect(budgetProblem(30, 5.85, POLISH_SERIES.budgetUsd)).toMatch(/> \$34\.58/);
  });

  it('frozen.reusePendev as a map: drift is detected; the frozen versions name the source per prompt', () => {
    const f = { reusePendev: { P8: 1, P9: 1 } } as unknown as PracticeFrozen;
    const base = { head: 'h', porcelain: '', protocolHash: 'p', wrapperSha256: 'w', promptsSha256: 's', model: 'm', claude: 'c', pendevDesktop: '1', lakard: {}, skills: {}, distSha: {}, rubric: { version: '2.2', lampiranBSha256: 'l' }, judge: { model: 'm', argv: 'x', textSha256: {} } };
    expect(practiceDrift({ ...base, ...f }, { ...base, reusePendev: { P8: 1 } })).toEqual(['reusePendev: {"P8":1,"P9":1} → {"P8":1}']);
  });

  it('comparisonMeta: rubric version of iteration 1 vs now + old vs new pen.dev wall time per prompt; the table is extended only when it is present', () => {
    const first = { frozen: { rubric: { version: '2.1' } }, results: [result('P7', 'Kalah', { pendevMs: 97_500 })] } as unknown as PracticeReport;
    const now = [result('P7', 'Setara', { pendevMs: 140_000 }), result('P8', 'Setara', { pendevMs: 200_000 })];
    const m = comparisonMeta(first, { rubricVersion: '2.2', results: now });
    expect(m).toEqual({ rubricFirst: '2.1', rubricNow: '2.2', pendevWall: { P7: { first: 97_500, now: 140_000 }, P8: { first: undefined, now: 200_000 } } });
  });
});

describe('story 24: symmetric size rule (rubric ≥ 2.2)', () => {
  const b = (id: string, width: number, height: number) => ({ id, width, height });
  it('sizeRuleFor: < 2.2 or unknown → exact; ≥ 2.2 → mobile height ≥ the requested one', () => {
    expect(sizeRuleFor(undefined)).toBe('exact');
    expect(sizeRuleFor('2')).toBe('exact');
    expect(sizeRuleFor('2.1')).toBe('exact');
    expect(sizeRuleFor('2.2')).toBe('mobile-min-height');
    expect(sizeRuleFor('2.10')).toBe('mobile-min-height');
    expect(sizeRuleFor('3')).toBe('mobile-min-height');
  });

  it('P7 390×844: pen.dev 390×1177 and Lakar 390×1320 are valid in 2.2, a problem in 2.1; another width or a height < 844 is still a problem; landing/app unchanged', () => {
    const p7 = { width: 390, height: 844 };
    const r22 = sizeRuleFor('2.2');
    const r21 = sizeRuleFor('2.1');
    expect(boardSizeProblemsFor(p7, [b('pen', 390, 1177)], r22)).toEqual([]);
    expect(boardSizeProblemsFor(p7, [b('lak', 390, 1320)], r22)).toEqual([]);
    expect(boardSizeProblemsFor(p7, [b('pen', 390, 1177)], r21)).toEqual(['board pen 390×1177 ≠ 390×844']);
    expect(boardSizeProblemsFor(p7, [b('x', 390, 800)], r22)).toEqual(['board x 390×800 ≠ 390×≥844']);
    expect(boardSizeProblemsFor(p7, [b('x', 400, 1000)], r22)).toEqual(['board x 400×1000 ≠ 390×≥844']);
    expect(boardSizeProblemsFor({ width: 1440, height: 900 }, [b('d', 1440, 1000)], r22)).toEqual(['board d 1440×1000 ≠ 1440×900']);
    expect(boardSizeProblemsFor({ width: 1440, height: null }, [b('l', 1440, 5000)], r22)).toEqual([]);
    expect(boardSizeProblemsFor(p7, [], r22)).toEqual(['no boards']);
  });

  it('rounds round-1/2 (frozen rubric < 2.2): the pen.dev B size violations stay exactly the same as in the stored reports', () => {
    for (const r of ['round-1', 'round-2']) {
      const j = JSON.parse(readFileSync(join(BENCH_ROOT, `${r}.json`), 'utf8')) as {
        frozen?: { judge?: { rubricVersion?: string } };
        results: { prompt: string; pendevSizeProblems?: string[]; runs: { pendev?: { record?: { frames?: { id: string; width: number; height: number }[] } } } }[];
      };
      const rule = sizeRuleFor(j.frozen?.judge?.rubricVersion);
      expect(rule, r).toBe('exact');
      for (const x of j.results) {
        if (!x.pendevSizeProblems) continue;
        expect(boardSizeProblems(x.prompt, x.runs.pendev?.record?.frames ?? [], rule), `${r} ${x.prompt}`).toEqual(x.pendevSizeProblems);
      }
    }
    const r2 = JSON.parse(readFileSync(join(BENCH_ROOT, 'round-2.json'), 'utf8'));
    expect(r2.results.find((x: { prompt: string }) => x.prompt === 'B').pendevSizeProblems).toEqual(['board rgCT3 390×1044 ≠ 390×844']);
  });

  it('the stored practice/effects/polish reports render again without a byte of change', () => {
    for (const prefix of ['practice', 'effects', 'polish'])
      for (let k = 1; k <= 8; k++) {
        const json = join(BENCH_ROOT, `${prefix}-${k}.json`);
        if (!existsSync(json)) continue;
        const md = readFileSync(join(BENCH_ROOT, `${prefix}-${k}.md`), 'utf8');
        expect(renderPracticeMarkdown(JSON.parse(readFileSync(json, 'utf8'))) === md, `${prefix}-${k}`).toBe(true);
      }
  });
});

describe('pen-desktop restart after the pen.dev series', () => {
  const fake = (o: { active?: string[]; probeFails?: number; restartThrows?: boolean; timeoutMs?: number }) => {
    let t = 0;
    let probes = 0;
    const calls: string[] = [];
    const states = [...(o.active ?? ['active'])];
    const deps: PenDesktopRestartDeps = {
      restart: () => {
        calls.push('restart');
        if (o.restartThrows) throw new Error('permission denied');
      },
      isActive: () => (states.length > 1 ? states.shift()! : states[0]!),
      probe: async () => {
        calls.push('probe');
        if (probes++ < (o.probeFails ?? 0)) throw new Error('not connected');
      },
      sleep: async (ms) => {
        t += ms;
      },
      now: () => t,
      ...(o.timeoutMs ? { timeoutMs: o.timeoutMs } : {}),
    };
    return { deps, calls };
  };

  it('succeeds: restart → wait for active → the MCP probe succeeds', async () => {
    const { deps, calls } = fake({ active: ['activating', 'activating', 'active'], probeFails: 1 });
    const r = await restartPenDesktopAfterSeries(deps);
    expect(r).toEqual({ ok: true, ms: 6_000, detail: 'pen-desktop active; the pencil MCP answered a read call' });
    expect(calls).toEqual(['restart', 'probe', 'probe']);
  });

  it('fails: the 120 s limit passed or the restart errored (does not throw)', async () => {
    const t1 = await restartPenDesktopAfterSeries(fake({ active: ['failed'] }).deps);
    expect(t1.ok).toBe(false);
    expect(t1.detail).toMatch(/the 120 s limit passed: is-active failed/);
    expect(t1.ms).toBeGreaterThan(120_000);
    const t2 = await restartPenDesktopAfterSeries(fake({ restartThrows: true }).deps);
    expect(t2).toMatchObject({ ok: false, detail: expect.stringContaining('permission denied') });
    const t3 = await restartPenDesktopAfterSeries(fake({ probeFails: 1000, timeoutMs: 10_000 }).deps);
    expect(t3.detail).toMatch(/pencil MCP: not connected/);
  });

  it('(P4) a hanging MCP probe → done within the limit (+ one interval) with ok:false, does not throw', async () => {
    const t0 = Date.now();
    let probes = 0;
    const r = await restartPenDesktopAfterSeries({
      restart: () => undefined,
      isActive: () => 'active',
      probe: () => {
        probes++;
        return new Promise<void>(() => undefined);
      },
      sleep: (ms) => new Promise((res) => setTimeout(res, Math.min(ms, 20))),
      now: () => Date.now(),
      timeoutMs: 150,
    });
    const took = Date.now() - t0;
    expect(r.ok).toBe(false);
    expect(r.detail).toMatch(/the 0 s limit passed: is-active active; pencil MCP: the probe did not answer/);
    expect(probes).toBeGreaterThanOrEqual(1);
    expect(took).toBeLessThan(150 + 2_000);
  });
});

describe('the pen-desktop restart step after a series (practice, effects, round)', () => {
  it('(P1/P2) there was a pen.dev run → one restart, result written; (P3) reused / no run → no restart, the stored result or a reason', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bench-pen-restart-'));
    try {
      const file = join(dir, 'pen-desktop-restart.json');
      let calls = 0;
      const restart = async () => {
        calls++;
        return { ok: true, ms: 15_000, detail: 'pen-desktop active; the pencil MCP answered a read call' };
      };
      expect(await penDesktopRestartStep({ pendevRan: 0, file, restart })).toEqual({ result: 'no pen.dev run in this invocation', ran: false });
      expect(await penDesktopRestartStep({ pendevRan: 2, reusedFrom: 'iteration 3', file, restart })).toEqual({ result: 'pen.dev reused from iteration 3', ran: false });
      expect(calls).toBe(0);
      const r = await penDesktopRestartStep({ pendevRan: 2, file, restart });
      expect(calls).toBe(1);
      expect(r).toEqual({ result: { ok: true, ms: 15_000, detail: 'pen-desktop active; the pencil MCP answered a read call' }, ran: true });
      expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(r.result);
      // --resume without a new pen.dev run: the result of the earlier invocation is used, no second restart.
      expect(await penDesktopRestartStep({ pendevRan: 0, file, restart })).toEqual({ result: r.result, ran: false });
      writeFileSync(file, '{rusak');
      expect((await penDesktopRestartStep({ pendevRan: 0, file, restart })).result).toBe('no pen.dev run in this invocation');
      expect(calls).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
