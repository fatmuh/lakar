// Frozen practice prompts (story 19): sha locked, free of n-grams from golden prompts A–E, free of forbidden C7 sources,
// and their product names are not in the golden set. The prompts are frozen before the skills change (anti-overfit).
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  CLOSING_SENTENCE,
  EFFECT_ID,
  EFFECT_PROMPTS_PATH,
  EFFECT_PROMPTS_SHA256,
  loadPracticePrompts,
  POLISH_ID,
  POLISH_PROMPTS_PATH,
  POLISH_PROMPTS_SHA256,
  PRACTICE_PROMPTS_PATH,
  PRACTICE_PROMPTS_SHA256,
  practicePromptProblems,
  withoutClosing,
} from '../bench/src/practice/prompts.ts';
import { extractGoldenPrompt, FORBIDDEN_TOKENS, forbiddenPhrases, forbiddenSources, GOLDEN_SET_PATH, words } from '../bench/src/protocol.ts';
import { sha256 } from '../bench/src/sys.ts';

const ALLOW_MISSING = process.env.LAKAR_C7_ALLOW_MISSING_SOURCES === '1';
const hasGolden = existsSync(GOLDEN_SET_PATH);
const GOLDEN_IDS = ['A', 'B', 'C', 'D', 'E'];

const hits = (text: string, phrases: ReadonlySet<string>) => {
  const joined = ` ${words(text).join(' ')} `;
  return [...phrases].filter((p) => joined.includes(` ${p} `));
};

describe('frozen practice prompts', () => {
  const { prompts } = loadPracticePrompts();

  it('(a) sha256 of prompts.json = the frozen constant; different content is rejected by the loader', () => {
    expect(sha256(readFileSync(PRACTICE_PROMPTS_PATH))).toBe(PRACTICE_PROMPTS_SHA256);
    expect(() => loadPracticePrompts(PRACTICE_PROMPTS_PATH, '0'.repeat(64))).toThrow(/practice prompts changed/);
    expect(prompts.map((p) => p.id)).toEqual(['P1', 'P2', 'P3', 'P4']);
    expect(practicePromptProblems(prompts)).toEqual([]);
    for (const p of prompts) expect(p.text.endsWith(` ${CLOSING_SENTENCE}`), p.id).toBe(true);
  });

  it('the golden-set source exists (unless LAKAR_C7_ALLOW_MISSING_SOURCES=1)', () => {
    if (!ALLOW_MISSING) expect(hasGolden).toBe(true);
  });

  it.skipIf(!hasGolden)('(b) without the standard closing sentence: no 6-word n-gram shared with prompts A–E', () => {
    const golden = readFileSync(GOLDEN_SET_PATH, 'utf8');
    const phrases = forbiddenPhrases(GOLDEN_IDS.map((id) => withoutClosing(extractGoldenPrompt(golden, id))));
    expect(phrases.size).toBeGreaterThan(100);
    for (const p of prompts) expect(hits(withoutClosing(p.text), phrases), p.id).toEqual([]);
    // Guard is alive: a copied piece of a golden prompt is detected.
    const sample = withoutClosing(extractGoldenPrompt(golden, 'C')).split(' ').slice(3, 12).join(' ');
    expect(hits(`Pembuka ${sample} penutup`, phrases).length).toBeGreaterThan(0);
  });

  it.skipIf(!hasGolden)('(c) no golden Kriteria/Prosedur/Risiko phrases and no forbidden tokens', () => {
    const golden = readFileSync(GOLDEN_SET_PATH, 'utf8');
    const phrases = forbiddenPhrases(forbiddenSources(golden, GOLDEN_IDS));
    expect(phrases.size).toBeGreaterThan(50);
    for (const p of prompts) {
      expect(hits(p.text, phrases), p.id).toEqual([]);
      for (const re of FORBIDDEN_TOKENS) expect(p.text.match(re)?.[0], `${p.id} ${re.source}`).toBeUndefined();
    }
  });

  it.skipIf(!hasGolden)('(d) practice product names are not in the golden set', () => {
    const golden = readFileSync(GOLDEN_SET_PATH, 'utf8').toLowerCase();
    for (const p of prompts) expect(golden.includes(p.name.toLowerCase()), p.name).toBe(false);
  });
});

// Effect series (story 22): P5/P6 are frozen in their own commit before the engine/skills/DESIGN.md change.
describe('frozen effect prompts (P5/P6)', () => {
  const { prompts } = loadPracticePrompts(EFFECT_PROMPTS_PATH, EFFECT_PROMPTS_SHA256);
  const earlier = loadPracticePrompts().prompts;

  it('(a) sha256 of effects/prompts.json = the frozen constant; ids P5/P6; standard closing sentence', () => {
    expect(sha256(readFileSync(EFFECT_PROMPTS_PATH))).toBe(EFFECT_PROMPTS_SHA256);
    expect(() => loadPracticePrompts(EFFECT_PROMPTS_PATH, '0'.repeat(64))).toThrow(/practice prompts changed/);
    expect(() => loadPracticePrompts(EFFECT_PROMPTS_PATH)).toThrow(/practice prompts changed/);
    expect(prompts.map((p) => p.id)).toEqual(['P5', 'P6']);
    for (const p of prompts) expect(EFFECT_ID.test(p.id), p.id).toBe(true);
    expect(practicePromptProblems(prompts)).toEqual([]);
    for (const p of prompts) expect(p.text.endsWith(` ${CLOSING_SENTENCE}`), p.id).toBe(true);
    expect(prompts.map((p) => [p.kind, p.size])).toEqual([
      ['landing', { width: 1440, height: null }],
      ['mobile', { width: 390, height: 844 }],
    ]);
  });

  it('(b0) without the standard closing sentence: no 6-word n-gram shared with P1–P4', () => {
    const phrases = forbiddenPhrases(earlier.map((p) => withoutClosing(p.text)));
    expect(phrases.size).toBeGreaterThan(100);
    for (const p of prompts) expect(hits(withoutClosing(p.text), phrases), p.id).toEqual([]);
    for (const p of prompts) expect(earlier.some((q) => q.name.toLowerCase() === p.name.toLowerCase()), p.name).toBe(false);
  });

  it.skipIf(!hasGolden)('(b) without the standard closing sentence: no 6-word n-gram shared with prompts A–E', () => {
    const golden = readFileSync(GOLDEN_SET_PATH, 'utf8');
    const phrases = forbiddenPhrases(GOLDEN_IDS.map((id) => withoutClosing(extractGoldenPrompt(golden, id))));
    for (const p of prompts) expect(hits(withoutClosing(p.text), phrases), p.id).toEqual([]);
  });

  it.skipIf(!hasGolden)('(c) no golden Kriteria/Prosedur/Risiko phrases and no forbidden tokens', () => {
    const golden = readFileSync(GOLDEN_SET_PATH, 'utf8');
    const phrases = forbiddenPhrases(forbiddenSources(golden, GOLDEN_IDS));
    for (const p of prompts) {
      expect(hits(p.text, phrases), p.id).toEqual([]);
      for (const re of FORBIDDEN_TOKENS) expect(p.text.match(re)?.[0], `${p.id} ${re.source}`).toBeUndefined();
    }
  });

  it.skipIf(!hasGolden)('(d) effect product names are not in the golden set', () => {
    const golden = readFileSync(GOLDEN_SET_PATH, 'utf8').toLowerCase();
    for (const p of prompts) expect(golden.includes(p.name.toLowerCase()), p.name).toBe(false);
  });
});

// Polish series (story 23): P7–P9 are frozen in their own commit before the skills/check/render change.
describe('frozen polish prompts (P7–P9)', () => {
  const { prompts } = loadPracticePrompts(POLISH_PROMPTS_PATH, POLISH_PROMPTS_SHA256);
  const earlier = [...loadPracticePrompts().prompts, ...loadPracticePrompts(EFFECT_PROMPTS_PATH, EFFECT_PROMPTS_SHA256).prompts];

  it('(a) sha256 of polish/prompts.json = the frozen constant; ids P7–P9; standard closing sentence', () => {
    expect(sha256(readFileSync(POLISH_PROMPTS_PATH))).toBe(POLISH_PROMPTS_SHA256);
    expect(() => loadPracticePrompts(POLISH_PROMPTS_PATH)).toThrow(/practice prompts changed/);
    expect(prompts.map((p) => p.id)).toEqual(['P7', 'P8', 'P9']);
    for (const p of prompts) expect(POLISH_ID.test(p.id), p.id).toBe(true);
    expect(practicePromptProblems(prompts)).toEqual([]);
    expect(prompts.map((p) => [p.kind, p.size])).toEqual([
      ['mobile', { width: 390, height: 844 }],
      ['dashboard', { width: 1440, height: 900 }],
      ['landing', { width: 1440, height: null }],
    ]);
  });

  it('(b0) without the standard closing sentence: no 6-word n-gram shared with P1–P6; new product names', () => {
    const phrases = forbiddenPhrases(earlier.map((p) => withoutClosing(p.text)));
    for (const p of prompts) expect(hits(withoutClosing(p.text), phrases), p.id).toEqual([]);
    for (const p of prompts) expect(earlier.some((q) => q.name.toLowerCase() === p.name.toLowerCase()), p.name).toBe(false);
  });

  it.skipIf(!hasGolden)('(b) without the standard closing sentence: no 6-word n-gram shared with prompts A–E', () => {
    const golden = readFileSync(GOLDEN_SET_PATH, 'utf8');
    const phrases = forbiddenPhrases(GOLDEN_IDS.map((id) => withoutClosing(extractGoldenPrompt(golden, id))));
    for (const p of prompts) expect(hits(withoutClosing(p.text), phrases), p.id).toEqual([]);
  });

  it.skipIf(!hasGolden)('(c) no golden Kriteria/Prosedur/Risiko phrases and no forbidden tokens', () => {
    const golden = readFileSync(GOLDEN_SET_PATH, 'utf8');
    const phrases = forbiddenPhrases(forbiddenSources(golden, GOLDEN_IDS));
    for (const p of prompts) {
      expect(hits(p.text, phrases), p.id).toEqual([]);
      for (const re of FORBIDDEN_TOKENS) expect(p.text.match(re)?.[0], `${p.id} ${re.source}`).toBeUndefined();
    }
  });

  it.skipIf(!hasGolden)('(d) polish product names are not in the golden set', () => {
    const golden = readFileSync(GOLDEN_SET_PATH, 'utf8').toLowerCase();
    for (const p of prompts) expect(golden.includes(p.name.toLowerCase()), p.name).toBe(false);
  });
});
