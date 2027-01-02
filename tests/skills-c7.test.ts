// C7 guard for skill text (`packages/skills/skills/*.md`): no phrases from the forbidden sources (golden set target
// criteria/§Prosedur/§Risiko, DESIGN.md §Lampiran B, bench prompts) and no forbidden tokens.
// This test is the only one that reads the forbidden sources; it prints nothing from them except a leaked phrase.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { C7_CRITERIA_IDS, GOLDEN_SET_PATH, PROTOCOL_DIR, forbiddenPhrases, forbiddenSources, loadProtocol, words } from '../bench/src/protocol.ts';
import { EFFECT_PROMPTS_PATH, EFFECT_PROMPTS_SHA256, loadPracticePrompts, POLISH_PROMPTS_PATH, POLISH_PROMPTS_SHA256 } from '../bench/src/practice/prompts.ts';

const ROOT = join(import.meta.dirname, '..');
const SKILLS = join(ROOT, 'packages/skills/skills');
const DESIGN_PATH = join(ROOT, '_bmad-output/initiative-lakar/ux-lakar/DESIGN.md');
const ALLOW_MISSING = process.env.LAKAR_C7_ALLOW_MISSING_SOURCES === '1';

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Frozen practice prompts (story 19: P1–P4; story 22: effect series P5/P6; story 23: polish series P7–P9): their text is a forbidden source, their product names are forbidden tokens. */
const practice = [...loadPracticePrompts().prompts, ...loadPracticePrompts(EFFECT_PROMPTS_PATH, EFFECT_PROMPTS_SHA256).prompts, ...loadPracticePrompts(POLISH_PROMPTS_PATH, POLISH_PROMPTS_SHA256).prompts];

/** Forbidden tokens in skills (scoring language in Indonesian and English, product names of golden prompts A–E and practice prompts, rubric labels R1–R10). */
export const SKILL_FORBIDDEN_TOKENS: readonly RegExp[] = [
  /rubrik|\bjuri\b|kriteria|golden|\bskor|benchmark|pen\.dev|pencil|Lampiran B/i,
  /\brubric|\bjury\b|\bjudging\b|\bcriteri(?:a|on)\b|\bscor(?:e|es|ed|ing)\b|Appendix B/i,
  /\bR(?:[1-9]|10)\b/,
  /\bKasku\b|\bGerak\b|\bArus\b|\bSinggah\b|\bGudangku\b/,
  new RegExp(practice.map((p) => `\\b${escapeRe(p.name)}\\b`).join('|'), 'i'),
];

type Sources = { texts: string[]; missing: string[] };

function loadSources(): Sources {
  const texts: string[] = [];
  const missing: string[] = [];
  if (existsSync(GOLDEN_SET_PATH)) texts.push(...forbiddenSources(readFileSync(GOLDEN_SET_PATH, 'utf8'), C7_CRITERIA_IDS));
  else missing.push(GOLDEN_SET_PATH);
  if (existsSync(DESIGN_PATH)) {
    const lines = readFileSync(DESIGN_PATH, 'utf8').split('\n');
    const i = lines.findIndex((l) => l.startsWith('## Lampiran B'));
    if (i < 0) missing.push(`${DESIGN_PATH} (## Lampiran B)`);
    else texts.push(...lines.slice(i).filter((l) => l.trim()));
  } else missing.push(DESIGN_PATH);
  const promptsPath = join(PROTOCOL_DIR, 'prompts.json');
  if (existsSync(promptsPath)) texts.push(...Object.values(loadProtocol().prompts).filter((p): p is string => typeof p === 'string'));
  else missing.push(promptsPath);
  texts.push(...practice.map((p) => p.text));
  return { texts, missing };
}

/** C7 problems in `text`: source phrases that appear + forbidden tokens. */
export function skillC7Problems(text: string, phrases: ReadonlySet<string>): string[] {
  const problems: string[] = [];
  const joined = ` ${words(text).join(' ')} `;
  for (const p of phrases) if (joined.includes(` ${p} `)) problems.push(`forbidden source phrase: "${p}"`);
  for (const re of SKILL_FORBIDDEN_TOKENS) {
    const m = text.match(re);
    if (m) problems.push(`forbidden token: "${m[0]}"`);
  }
  return problems;
}

const sources = loadSources();
if (sources.missing.length && ALLOW_MISSING) {
  console.warn(`[skills-c7] LAKAR_C7_ALLOW_MISSING_SOURCES=1: C7 sources missing, phrase check skipped for: ${sources.missing.join(', ')}`);
}
const phrases = forbiddenPhrases(sources.texts);
const skillFiles = existsSync(SKILLS) ? readdirSync(SKILLS).filter((f) => f.endsWith('.md')).sort() : [];

describe('C7: skill text is free of forbidden sources', () => {
  it('all forbidden sources are present (unless LAKAR_C7_ALLOW_MISSING_SOURCES=1)', () => {
    if (!ALLOW_MISSING) expect(sources.missing).toEqual([]);
    if (!sources.missing.length) expect(phrases.size).toBeGreaterThan(50);
  });

  it('21 skill files exist (design-process + 8 domains + selection + optional ones, no polish)', () => {
    expect(skillFiles).toEqual(['accessibility.md', 'api.md', 'break-ui.md', 'color.md', 'core.md', 'design-process.md', 'export-code.md', 'icons.md', 'interface.md', 'landing.md', 'layout.md', 'mobile.md', 'motion.md', 'review.md', 'selection.md', 'states.md', 'typography.md', 'ui.md', 'variants.md', 'webapp.md', 'writing.md']);
  });

  it.each(skillFiles)('%s has no source phrases or forbidden tokens', (f) => {
    const problems = skillC7Problems(readFileSync(join(SKILLS, f), 'utf8'), phrases);
    expect(problems.map((p) => `${f}: ${p}`)).toEqual([]);
  });

  it('the guard works: source n-grams and forbidden tokens in synthetic text are detected', () => {
    // Without any source (only possible with LAKAR_C7_ALLOW_MISSING_SOURCES=1) the phrase check cannot be proven; tokens are still checked.
    if (phrases.size > 0) {
      const [sample] = [...phrases].filter((p) => p.split(' ').length >= 6);
      expect(sample).toBeDefined();
      const synthetic = `Plain opening. ${sample!.toUpperCase()}. Plain closing.`;
      expect(skillC7Problems(synthetic, phrases)).toContain(`forbidden source phrase: "${sample}"`);
    } else expect(ALLOW_MISSING).toBe(true);
    expect(skillC7Problems('neutral text about coffee', phrases)).toEqual([]);
    for (const p of practice) {
      const practicePhrase = words(p.text).slice(4, 10).join(' ');
      expect(skillC7Problems(`Catatan: ${practicePhrase}.`, phrases), p.id).toContain(`forbidden source phrase: "${practicePhrase}"`);
    }
    expect(practice.map((p) => p.id)).toEqual(['P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'P7', 'P8', 'P9']);
    for (const t of ['final score', 'the rubric', 'skor akhir', 'lolos R3', 'naik di R9', 'R10 penuh', 'nilai juri', 'Kasku', 'Arus', 'Singgah', 'Gudangku', 'lihat pen.dev', ...practice.map((p) => `example ${p.name}`)]) expect(skillC7Problems(t, phrases).length, t).toBeGreaterThan(0);
    // The forbidden sources include the criteria and prompts C–E (C7_CRITERIA_IDS = A–E).
    expect([...C7_CRITERIA_IDS]).toEqual(['A', 'B', 'C', 'D', 'E']);
    if (!sources.missing.length) {
      const protocol = loadProtocol();
      for (const id of ['C', 'D', 'E'] as const) {
        const promptPhrase = words(protocol.prompts[id]).slice(3, 9).join(' ');
        expect(skillC7Problems(`Catatan: ${promptPhrase}.`, phrases), id).toContain(`forbidden source phrase: "${promptPhrase}"`);
      }
      expect(skillC7Problems('Catatan: sidebar 248 dengan 6 8 item ikon satu aktif.', phrases).length).toBeGreaterThan(0);
    }
  });
});
