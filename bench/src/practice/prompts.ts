// Practice prompts (story 19): four prompts outside A–E for iterating on the skills without touching the golden prompts (C7).
// Frozen before any skill change and before any run: the sha256 of `bench/practice/prompts.json` is locked in code, and the loader
// rejects different contents (against overfitting: prompts do not change after the results are seen).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BENCH_ROOT } from '../protocol.js';
import type { BoardSpec } from '../lakar/run.js';
import { sha256 } from '../sys.js';

export const PRACTICE_DIR = join(BENCH_ROOT, 'practice');
export const PRACTICE_PROMPTS_PATH = join(PRACTICE_DIR, 'prompts.json');
/** Frozen sha256 of `bench/practice/prompts.json` (do not change after iteration 1 has started). */
export const PRACTICE_PROMPTS_SHA256 = '582c5d117b05c93dff3b2335d0eb55f24b499e261ebc453c65eaaf32a453a1da';
/** Standard closing sentence of the golden prompts; every practice prompt ends with it. Part of the frozen prompts, so it stays Indonesian. */
export const CLOSING_SENTENCE =
  'Bahasa Indonesia. Kualitas setara desainer produk senior: hierarki tipografi jelas, spacing konsisten (grid 8px), kontras baik, auto/flex layout.';
export const PRACTICE_ID = /^P[1-9]$/;

// Effects series (story 22): two visual effects prompts (P5 landing, P6 mobile), frozen in their own commit before the engine,
// the skills or DESIGN.md changed. The same loader (`loadPracticePrompts(path, sha)`) rejects other contents.
export const EFFECT_PROMPTS_PATH = join(PRACTICE_DIR, 'effects', 'prompts.json');
/** Frozen sha256 of `bench/practice/effects/prompts.json` (do not change after iteration 1 of the effects series has started). */
export const EFFECT_PROMPTS_SHA256 = '5f0c23a7fb411f4fcf15e3f88f2e2f7b0f0f6b64f54d955e15fe22ecc834e441';
/** Prompt IDs of the effects series. */
export const EFFECT_ID = /^P[56]$/;

// Polish series (story 23): three hold-out prompts (P7 mobile, P8 dashboard, P9 landing) with list rows that carry a status,
// frozen in their own commit before the skills, check or render changed (iteration 1 = baseline with the old skills).
export const POLISH_PROMPTS_PATH = join(PRACTICE_DIR, 'polish', 'prompts.json');
/** Frozen sha256 of `bench/practice/polish/prompts.json` (do not change after iteration 1 of the polish series has started). */
export const POLISH_PROMPTS_SHA256 = 'b41ba79e9ca6818f388da5bd9a1718f6899a631c95ca360a8f60e48a7a2dd036';
/** Prompt IDs of the polish series. */
export const POLISH_ID = /^P[789]$/;

export type PracticeKind = 'landing' | 'mobile' | 'dashboard';
export type PracticePrompt = { id: string; name: string; kind: PracticeKind; text: string; size: BoardSpec };

/** Shape validation (pure). */
export function practicePromptProblems(list: unknown): string[] {
  if (!Array.isArray(list) || !list.length) return ['prompts.json must be a non-empty array'];
  const out: string[] = [];
  const ids = new Set<string>();
  for (const [i, p] of list.entries()) {
    const at = `prompt[${i}]`;
    if (!p || typeof p !== 'object') {
      out.push(`${at}: not an object`);
      continue;
    }
    const x = p as Record<string, unknown>;
    if (typeof x.id !== 'string' || !PRACTICE_ID.test(x.id)) out.push(`${at}: id ${JSON.stringify(x.id)} does not match ${PRACTICE_ID.source}`);
    else if (ids.has(x.id)) out.push(`${at}: duplicate id ${x.id}`);
    else ids.add(x.id);
    if (typeof x.name !== 'string' || !x.name.trim()) out.push(`${at}: name is empty`);
    if (!['landing', 'mobile', 'dashboard'].includes(x.kind as string)) out.push(`${at}: kind ${JSON.stringify(x.kind)} is not known`);
    if (typeof x.text !== 'string' || !x.text.endsWith(` ${CLOSING_SENTENCE}`)) out.push(`${at}: text must end with the standard closing sentence`);
    const s = x.size as Record<string, unknown> | undefined;
    if (!s || typeof s.width !== 'number' || !(s.height === null || typeof s.height === 'number')) out.push(`${at}: invalid size {width, height|null}`);
    if (typeof x.name === 'string' && typeof x.text === 'string' && !x.text.includes(`"${x.name}"`)) out.push(`${at}: the product name is not in text`);
  }
  return out;
}

/** Load the practice prompts; sha ≠ frozen or a wrong shape → throw (before anything is spawned). */
export function loadPracticePrompts(path = PRACTICE_PROMPTS_PATH, frozenSha = PRACTICE_PROMPTS_SHA256): { prompts: PracticePrompt[]; sha256: string } {
  const raw = readFileSync(path);
  const sha = sha256(raw);
  // `practice prompts changed` is asserted by tests/practice-prompts.test.ts.
  if (sha !== frozenSha) throw new Error(`practice prompts changed: sha256 ${path} ${sha} ≠ frozen ${frozenSha}`);
  const list = JSON.parse(raw.toString('utf8')) as unknown;
  const problems = practicePromptProblems(list);
  if (problems.length) throw new Error(`invalid practice prompts: ${problems.join('; ')}`);
  return { prompts: list as PracticePrompt[], sha256: sha };
}

/** Prompt text without the standard closing sentence (for the n-gram guard against the golden prompts). */
export function withoutClosing(text: string): string {
  return text.endsWith(CLOSING_SENTENCE) ? text.slice(0, -CLOSING_SENTENCE.length).trimEnd() : text;
}
