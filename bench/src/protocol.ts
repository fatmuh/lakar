// The frozen benchmark protocol (AD-13, C7): neutral wrapper + prompt text + claude arguments.
// Used by the pen.dev bench and the Lakar vs pen.dev rounds. The baseline guard uses the hash per prompt (`promptHash`):
// wrapper + config without `promptIds` + the text of that prompt. `protocolHash` (bytes of the three files) stays for info/legacy.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { errorMessage } from '@lakar/schema';

/** Root of the bench package (`bench/`), the same from `src/*.ts` (vitest) and `dist/*.js`. */
export const BENCH_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const REPO_ROOT = resolve(BENCH_ROOT, '..');
export const PROTOCOL_DIR = join(BENCH_ROOT, 'protocol');
export const GOLDEN_SET_PATH = join(REPO_ROOT, '_bmad-output/initiative-lakar/ux-lakar/golden-set.md');
export const PROTOCOL_FILES = ['wrapper.txt', 'prompts.json', 'protocol.json'] as const;
export const PLACEHOLDER = '{{PROMPT}}';
/** Frozen snapshot of the G0 protocol (`git show 925c66d:bench/protocol/*`), evidence for migrating the A/B baseline to hashes per prompt. */
export const LEGACY_G0_DIR = join(PROTOCOL_DIR, 'legacy', '907cb36f');
/** Scheme of the hash per prompt; changing this value invalidates all baselines. */
export const PROMPT_HASH_SCHEME = 'lakar-bench-prompt/1';

export const PROMPT_IDS = ['A', 'B', 'C', 'D', 'E'] as const;
export type PromptId = (typeof PROMPT_IDS)[number];

export type ProtocolConfig = {
  version: number;
  model: string;
  timeoutMs: number;
  runsPerPrompt: number;
  maxAttemptsPerPrompt: number;
  promptIds: PromptId[];
  /** Flags shared by all tools (without -p, --model, --mcp-config, --allowedTools). */
  claudeArgs: string[];
  /** Extra env for the claude process (the same for all tools). */
  env: Record<string, string>;
  /** Env variables with these prefixes are removed so a run does not inherit the caller's session (e.g. CLAUDE_EFFORT). */
  envScrubPrefixes: string[];
};

export type Protocol = {
  dir: string;
  wrapper: string;
  prompts: Record<PromptId, string>;
  config: ProtocolConfig;
  hash: string;
};

export function protocolHash(dir = PROTOCOL_DIR): string {
  const h = createHash('sha256');
  for (const f of PROTOCOL_FILES) h.update(readFileSync(join(dir, f)));
  return h.digest('hex');
}

/** Canonical JSON: sorted object keys (recursive), no spaces. */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  if (v && typeof v === 'object')
    return `{${Object.keys(v as Record<string, unknown>)
      .sort()
      .filter((k) => (v as Record<string, unknown>)[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${canonicalJson((v as Record<string, unknown>)[k])}`)
      .join(',')}}`;
  return JSON.stringify(v);
}

/**
 * Hash per prompt (pure): sha256 of the canonical JSON `{scheme, wrapper, config (protocol.json without promptIds), prompt}`.
 * Adding/removing another prompt does not change this prompt's hash; the wrapper or another config field changes all of them.
 */
export function promptHash(protocol: Pick<Protocol, 'wrapper' | 'prompts' | 'config'>, id: string): string {
  const prompt = (protocol.prompts as Record<string, string | undefined>)[id];
  if (typeof prompt !== 'string') throw new Error(`there is no prompt ${id}`);
  const { promptIds: _ids, ...config } = protocol.config;
  return createHash('sha256').update(canonicalJson({ scheme: PROMPT_HASH_SCHEME, wrapper: protocol.wrapper, config, prompt })).digest('hex');
}

/** Hash per prompt for `ids` (default: all `promptIds` of the protocol). */
export function promptHashes(protocol: Pick<Protocol, 'wrapper' | 'prompts' | 'config'>, ids: readonly string[] = protocol.config.promptIds): Record<string, string> {
  return Object.fromEntries(ids.map((id) => [id, promptHash(protocol, id)]));
}

export function loadProtocol(dir = PROTOCOL_DIR): Protocol {
  const wrapper = readFileSync(join(dir, 'wrapper.txt'), 'utf8');
  const prompts = JSON.parse(readFileSync(join(dir, 'prompts.json'), 'utf8')) as Record<PromptId, string>;
  const config = JSON.parse(readFileSync(join(dir, 'protocol.json'), 'utf8')) as ProtocolConfig;
  if (wrapper.split(PLACEHOLDER).length !== 2) throw new Error(`wrapper.txt must contain exactly one ${PLACEHOLDER}`);
  for (const id of config.promptIds) {
    if (!(PROMPT_IDS as readonly string[]).includes(id)) throw new Error(`protocol.json: promptIds ${id} is not one of ${PROMPT_IDS.join('/')}`);
    if (typeof prompts[id] !== 'string') throw new Error(`prompts.json has no prompt ${id}`);
  }
  return { dir, wrapper, prompts, config, hash: protocolHash(dir) };
}

/** The wrapper with the prompt inserted; trailing whitespace is removed. */
export function renderWith(wrapper: string, prompt: string): string {
  return wrapper.split(PLACEHOLDER).join(prompt).trimEnd();
}

export function renderPrompt(id: PromptId, protocol: Protocol = loadProtocol()): string {
  const prompt = protocol.prompts[id];
  if (prompt === undefined) throw new Error(`there is no prompt ${id}`);
  return renderWith(protocol.wrapper, prompt);
}

// ---------- golden set (only read by the C7 guard) ----------

function sectionLines(goldenText: string, startsWith: string): string[] {
  const lines = goldenText.split('\n');
  const i = lines.findIndex((l) => l.startsWith(startsWith));
  if (i < 0) return [];
  const out: string[] = [];
  for (let j = i + 1; j < lines.length && !lines[j]!.startsWith('## '); j++) out.push(lines[j]!);
  return out;
}

/** The **Prompt:** blockquote in the section `## <id> — …`, without the `> ` markers. */
export function extractGoldenPrompt(goldenText: string, id: string): string {
  const lines = sectionLines(goldenText, `## ${id} `);
  const k = lines.findIndex((l) => l.trim() === '**Prompt:**');
  if (k < 0) throw new Error(`golden set: Prompt block for ${id} not found`);
  const out: string[] = [];
  for (let j = k + 1; j < lines.length && lines[j]!.startsWith('>'); j++) out.push(lines[j]!.replace(/^> ?/, ''));
  if (!out.length) throw new Error(`golden set: the blockquote of prompt ${id} is empty`);
  return out.join('\n');
}

/** Forbidden texts: the "Kriteria target" items for each id, §Prosedur (procedure), §Risiko (risks). */
export function forbiddenSources(goldenText: string, ids: readonly string[]): string[] {
  const out: string[] = [];
  for (const id of ids) {
    const lines = sectionLines(goldenText, `## ${id} `);
    const k = lines.findIndex((l) => l.trim() === '**Kriteria target:**');
    if (k < 0) continue;
    for (let j = k + 1; j < lines.length && !lines[j]!.startsWith('---'); j++) if (lines[j]!.trim()) out.push(lines[j]!);
  }
  for (const head of ['## Prosedur', '## Risiko']) out.push(...sectionLines(goldenText, head).filter((l) => l.trim()));
  return out;
}

/** Normalised words: lower case, `[Rn]` tags/item numbers removed, punctuation turned into spaces. */
export function words(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/\[[a-z]\d*\]/g, ' ')
    .replace(/^\s*\d+\.\s/gm, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .split(' ')
    .filter(Boolean);
}

export const NGRAM = 6;
/** Whole sentences this short (below NGRAM) also count as forbidden phrases. */
export const MIN_SENTENCE_WORDS = 5;

/** Forbidden phrases: NGRAM-word n-grams + short whole sentences (≥ MIN_SENTENCE_WORDS) from `sources`. */
export function forbiddenPhrases(sources: string[]): Set<string> {
  const out = new Set<string>();
  for (const src of sources) {
    const w = words(src);
    for (let i = 0; i + NGRAM <= w.length; i++) out.add(w.slice(i, i + NGRAM).join(' '));
    for (const sentence of src.split(/[.;:!?]\s/)) {
      const sw = words(sentence);
      if (sw.length >= MIN_SENTENCE_WORDS && sw.length < NGRAM) out.add(sw.join(' '));
    }
  }
  return out;
}

export const FORBIDDEN_TOKENS: readonly RegExp[] = [
  /\[R[1-8]\]/,
  /\[G\]/,
  /layout_check/i,
  /\brubrik/i,
  /\bjuri\b/i,
  /\bkriteria/i,
  /\bgolden/i,
  /DESIGN\.md/i,
];

/** The "Kriteria target" items of these prompts are always forbidden, whatever prompt is checked. */
export const C7_CRITERIA_IDS: readonly string[] = PROMPT_IDS;

export type C7Result = { ok: boolean; problems: string[] };

/**
 * C7 guard (pure). Fails when: (a) a prompt in `prompts` ≠ the golden set blockquote;
 * (b) `rendered` contains a 6-word n-gram (or a whole sentence of ≥ 5 words) from Kriteria target / §Prosedur / §Risiko;
 * (c) `rendered` contains a forbidden token.
 */
export function checkC7(rendered: string, goldenText: string, prompts: Partial<Record<string, string>>): C7Result {
  const problems: string[] = [];
  const ids = Object.keys(prompts);
  if (!ids.length) problems.push('(a) no prompt was given to compare with the golden set');
  for (const id of ids) {
    let golden: string;
    try {
      golden = extractGoldenPrompt(goldenText, id);
    } catch (e) {
      problems.push(`(a) ${errorMessage(e)}`);
      continue;
    }
    if (prompts[id] !== golden) problems.push(`(a) prompt ${id} in prompts.json differs from the golden set blockquote`);
  }
  const sources = forbiddenSources(goldenText, [...new Set([...C7_CRITERIA_IDS, ...ids])]);
  // Without forbidden sources, check (b) would pass on nothing: the golden set structure changed → fail instead of passing silently.
  if (sources.length === 0) problems.push('(b) forbidden sources (Kriteria target / §Prosedur / §Risiko) not found in the golden set');
  const phrases = forbiddenPhrases(sources);
  const joined = ` ${words(rendered).join(' ')} `;
  for (const p of phrases) if (joined.includes(` ${p} `)) problems.push(`(b) forbidden phrase: "${p}"`);
  for (const re of FORBIDDEN_TOKENS) {
    const m = rendered.match(re);
    if (m) problems.push(`(c) forbidden token: "${m[0]}"`);
  }
  return { ok: problems.length === 0, problems };
}

/** C7 for the whole protocol: every rendered prompt, with prompts.json compared to the golden set. */
export function checkProtocolC7(protocol: Protocol, goldenText: string): C7Result {
  const problems: string[] = [];
  for (const id of protocol.config.promptIds) {
    const r = checkC7(renderPrompt(id, protocol), goldenText, { [id]: protocol.prompts[id] });
    problems.push(...r.problems.map((p) => `${id}: ${p}`));
  }
  return { ok: problems.length === 0, problems };
}
