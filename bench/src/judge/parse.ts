// Strict parser for the judge's answer: one JSON object {X:{…}, Y:{…}} with all `JUDGE_CRITERIA` (8 in rubric v2), slop, emoji, focus. The keys are Indonesian because the frozen judge text asks for them.
import { errorMessage } from '@lakar/schema';
import { JUDGE_CRITERIA, type JudgeCriterion } from './prompt.js';

export type CriterionScore = { skor: 0 | 1 | 2; bukti: string };
export type DesignVerdict = Record<JudgeCriterion, CriterionScore> & {
  slop: { jumlah: number; butir: string[] };
  emoji: number;
  fokus: string;
};
export type JudgeVerdict = { X: DesignVerdict; Y: DesignVerdict };

export type ParseResult = { ok: true; verdict: JudgeVerdict } | { ok: false; problems: string[] };

const DESIGN_KEYS = [...JUDGE_CRITERIA, 'slop', 'emoji', 'fokus'];

/** JSON text from the answer: the whole answer, or the contents of one ```json``` block (no other text is accepted). */
function jsonText(text: string): string {
  const t = text.trim();
  const fence = t.match(/^```(?:json)?\s*\n([\s\S]*?)\n?```$/);
  return fence ? fence[1]!.trim() : t;
}

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const isCount = (x: unknown): x is number => typeof x === 'number' && Number.isInteger(x) && x >= 0;
const nonEmpty = (x: unknown): x is string => typeof x === 'string' && x.trim().length > 0;

function exactKeys(o: Record<string, unknown>, keys: readonly string[], where: string, out: string[]): void {
  const have = Object.keys(o);
  const missing = keys.filter((k) => !have.includes(k));
  const extra = have.filter((k) => !keys.includes(k));
  if (missing.length) out.push(`${where}: missing keys ${missing.join(', ')}`);
  if (extra.length) out.push(`${where}: extra keys ${extra.join(', ')}`);
}

function checkDesign(d: unknown, label: string, out: string[]): void {
  if (!isObj(d)) {
    out.push(`${label}: not an object`);
    return;
  }
  exactKeys(d, DESIGN_KEYS, label, out);
  for (const r of JUDGE_CRITERIA) {
    const c = d[r];
    if (!isObj(c)) {
      if (c !== undefined) out.push(`${label}.${r}: not an object`);
      continue;
    }
    exactKeys(c, ['skor', 'bukti'], `${label}.${r}`, out);
    if (c.skor !== 0 && c.skor !== 1 && c.skor !== 2) out.push(`${label}.${r}.skor must be 0, 1 or 2 (got ${JSON.stringify(c.skor)})`);
    if (!nonEmpty(c.bukti)) out.push(`${label}.${r}.bukti is empty`);
  }
  const s = d.slop;
  if (isObj(s)) {
    exactKeys(s, ['jumlah', 'butir'], `${label}.slop`, out);
    if (!isCount(s.jumlah)) out.push(`${label}.slop.jumlah must be a whole number ≥ 0`);
    if (!Array.isArray(s.butir) || !s.butir.every(nonEmpty)) out.push(`${label}.slop.butir must be an array of non-empty strings`);
    else if (isCount(s.jumlah) && s.butir.length !== s.jumlah) out.push(`${label}.slop.butir (${s.butir.length}) ≠ slop.jumlah (${s.jumlah})`);
  } else if (s !== undefined) out.push(`${label}.slop: not an object`);
  if (d.emoji !== undefined && !isCount(d.emoji)) out.push(`${label}.emoji must be a whole number ≥ 0`);
  if (d.fokus !== undefined && !nonEmpty(d.fokus)) out.push(`${label}.fokus is empty`);
}

/** Strict validation of the judge's answer (the `result` text). */
export function parseJudgeOutput(text: string | undefined): ParseResult {
  if (text === undefined || !text.trim()) return { ok: false, problems: ['the answer is empty'] };
  let v: unknown;
  try {
    v = JSON.parse(jsonText(text));
  } catch (e) {
    return { ok: false, problems: [`not JSON: ${errorMessage(e)}`] };
  }
  const problems: string[] = [];
  if (!isObj(v)) return { ok: false, problems: ['the JSON root is not an object'] };
  exactKeys(v, ['X', 'Y'], 'akar', problems);
  checkDesign(v.X, 'X', problems);
  checkDesign(v.Y, 'Y', problems);
  return problems.length ? { ok: false, problems } : { ok: true, verdict: v as JudgeVerdict };
}
