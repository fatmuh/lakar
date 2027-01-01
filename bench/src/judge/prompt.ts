// Blind judge text, built at runtime from DESIGN.md (Lampiran B, the anti-pattern section) and golden-set.md (Kriteria target).
// Only the judge modules use this; the agent modules (claude-runner, lakar/*, pendev/*) do not import judge/* (C7).
// The text sent to the judge and the headings searched for stay Indonesian: they come from Indonesian sources, and the
// sha256 of the result is pinned in `bench/rubric/rubric.json`.
import { join } from 'node:path';
import { REPO_ROOT, forbiddenPhrases, words } from '../protocol.js';
import { rubricVersionOf } from './rubric.js';

export const DESIGN_MD_PATH = join(REPO_ROOT, '_bmad-output/initiative-lakar/ux-lakar/DESIGN.md');

/** Criteria the judge scores (R3/R7 are checked mechanically, not by the judge). R9/R10 = the appeal axis (rubric v2). */
export const JUDGE_CRITERIA = ['R1', 'R2', 'R4', 'R5', 'R6', 'R8', 'R9', 'R10'] as const;
/** Appeal axis D = R9 + R10 (rubric v2). */
export const APPEAL_CRITERIA = ['R9', 'R10'] as const satisfies readonly JudgeCriterion[];
export type JudgeCriterion = (typeof JUDGE_CRITERIA)[number];

/** Tool/product names that must not reach the judge. */
const TOOL_WORDS: readonly RegExp[] = [/pen\.dev/gi, /\blakar\b/gi, /\bpencil\b/gi, /\bpen\b/gi];

/** Leak guard: tool names, paths, file names or URIs in the text sent to the judge. */
const JUDGE_LEAK_PATTERNS: readonly RegExp[] = [
  /lakar/i,
  /pen\.dev/i,
  /pencil/i,
  /\bpen\b/i,
  /file:\/\//i,
  /(^|[\s`'"(])\/(root|opt|tmp|home|usr|var)\//m,
  /\bbench\//i,
  /\.(png|pen|json|jsonl|md)\b/i,
  /\bbytes?\b/i,
  // Internal design system/tool vocabulary: token references `{group.name}`, lint rule IDs, the node term "board".
  /\{[a-z]+\.[a-z0-9*-]+\}/i,
  /\bLC-\d/,
  /\bboards?\b/i,
];

export function judgeLeaks(text: string): string[] {
  return JUDGE_LEAK_PATTERNS.flatMap((re) => {
    const m = text.match(re);
    return m ? [`"${m[0].trim()}" (${re.source})`] : [];
  });
}

/** DESIGN.md token values (frontmatter `colors:` and `typography:`) → a visual description that can be checked from an image. */
export function parseDesignTokens(designMd: string): Map<string, string> {
  const out = new Map<string, string>();
  const fm = designMd.match(/^---\n([\s\S]*?)\n---/);
  if (!fm) throw new Error('judge text: DESIGN.md frontmatter not found');
  let group = '';
  for (const line of fm[1]!.split('\n')) {
    const g = line.match(/^([a-z]+):\s*(#.*)?$/);
    if (g) {
      group = g[1]!;
      continue;
    }
    if (/^\S/.test(line)) group = '';
    const m = line.match(/^ {2}'?([a-z0-9-]+)'?:\s*('[^']*'|\{[^}]*\}|[^#\s][^#]*?)\s*(#.*)?$/);
    if (!m) continue;
    const [, name, raw] = m as unknown as [string, string, string];
    if (group === 'colors') {
      const hex = raw.match(/#[0-9A-Fa-f]{6}/)?.[0];
      if (hex) out.set(name, name.startsWith('on-') ? `teks/ikon di atas aksen \`${hex}\`` : `\`${hex}\``);
    } else if (group === 'typography') {
      const size = raw.match(/fontSize:\s*'?([^,'}]+)'?/)?.[1]?.trim();
      const lh = raw.match(/lineHeight:\s*'?([^,'}]+)'?/)?.[1]?.trim();
      const w = raw.match(/fontWeight:\s*'?(\d+)'?/)?.[1];
      if (size) out.set(name, `(teks ${size}${lh ? `/${lh}` : ''}${w ? `, tebal ${w}` : ''})`);
    }
  }
  if (!out.size) throw new Error('judge text: DESIGN.md colour/typography tokens not found');
  return out;
}

/**
 * Neutralise internal design system vocabulary in the judge text (blindness): token names/references are replaced by their value
 * (hex colour, text size), node name conventions (`Name /`) and lint rule IDs (`LC-nn`) are removed, "board" → "artboard".
 * The judge still scores the same criteria from the images, without terms that only one tool knows.
 */
export function neutralizeInternalTerms(text: string, tokens: ReadonlyMap<string, string>): string {
  let out = text.replace(/ ?\(`[^`]*\/`\)/g, '').replace(/`([^`]+)`/g, (span, inner: string) => {
    const ref = inner.match(/^\{[a-z]+\.([a-z0-9-]+)\}$/);
    const name = ref ? ref[1]! : inner;
    const v = tokens.get(name);
    if (v) return v;
    if (ref) return '';
    if (/ \/$/.test(inner)) return '';
    return span;
  });
  out = out.replace(/ ?\(LC-\d+[a-z]?\)/g, '').replace(/\bLC-\d+[a-z]?(, ?| )?/g, '');
  out = out.replace(/\b([Bb])oard(s?)\b/g, (_m, b: string, pl: string) => `${b === 'B' ? 'A' : 'a'}rtboard${pl}`);
  return out;
}

/** Hyphenated token names (e.g. `accent-green`, `mobile-title`) that still appear in the judge text. */
export function tokenLeaks(text: string, tokens: ReadonlyMap<string, string>): string[] {
  return [...tokens.keys()].filter((k) => k.includes('-') && new RegExp(`(^|[^a-z0-9-])${k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^a-z0-9-])`).test(text));
}

/** Remove tool names (whole words), then tidy up double spaces. */
export function scrubToolNames(text: string): string {
  let out = text;
  for (const re of TOOL_WORDS) out = out.replace(re, '\u0000');
  // Only tidy around the removed words (indentation of the JSON block stays intact).
  return out.replace(/ ?\u0000 ?/g, (m) => (m.length === 3 ? ' ' : '')).replace(/\u0000/g, '');
}

function linesOf(text: string): string[] {
  return text.split('\n');
}

/** Lines after the heading `startsWith` up to the next heading of the same or a higher level. */
function section(text: string, startsWith: string): string[] {
  const lines = linesOf(text);
  const i = lines.findIndex((l) => l.startsWith(startsWith));
  if (i < 0) throw new Error(`judge text: section "${startsWith}" not found`);
  const level = startsWith.match(/^#+/)![0].length;
  const out: string[] = [];
  for (let j = i + 1; j < lines.length; j++) {
    const h = lines[j]!.match(/^(#+) /);
    if (h && h[1]!.length <= level) break;
    out.push(lines[j]!);
  }
  return out;
}

export type RubricParts = {
  /** The line `Versi rubrik: <v> (<date>)` in Lampiran B; undefined for rubric v1 (no version line yet). */
  version: string | undefined;
  /** The paragraph with the score rule Rn = 2/1/0. */
  scoreRule: string;
  /** Table header + rows R1, R2, R4, R5, R6, R8, R9, R10. */
  table: string[];
  /** "Setiap pelanggaran hanya dihitung di satu R." */
  oneR: string;
  /** Slop checklist 1–12. */
  slop: string[];
  /** Forbidden phrase items (per language). */
  phrases: string[];
  /** The judge procedure item about evidence. */
  evidence: string;
};

export function extractRubric(designMd: string): RubricParts {
  const crit = section(designMd, '### Kriteria perbandingan');
  const scoreRule = crit.find((l) => l.startsWith('Setiap kriteria golden set dipetakan'));
  if (!scoreRule) throw new Error('judge text: the Rn score rule paragraph was not found');
  const tableStart = crit.findIndex((l) => l.startsWith('| # |'));
  if (tableStart < 0) throw new Error('judge text: criteria table not found');
  const rows = crit.filter((l) => /^\| R\d+ \|/.test(l));
  if (rows.length !== JUDGE_CRITERIA.length)
    throw new Error(`judge text: the criteria table must have ${JUDGE_CRITERIA.length} rows (${JUDGE_CRITERIA.join(', ')}), got ${rows.length}`);
  const table = [crit[tableStart]!, crit[tableStart + 1]!, ...JUDGE_CRITERIA.map((r) => {
    const row = rows.find((l) => l.startsWith(`| ${r} |`));
    if (!row) throw new Error(`judge text: row ${r} not found`);
    return row;
  })];
  const oneR = crit.find((l) => /^Setiap pelanggaran hanya dihitung di/.test(l));
  if (!oneR) throw new Error('judge text: the sentence "Setiap pelanggaran hanya dihitung di satu R" was not found');

  const anti = section(designMd, '### Anti-pattern desain generik');
  const slop = anti.filter((l) => /^\d+\. /.test(l));
  if (slop.length !== 12) throw new Error(`judge text: the slop checklist must have 12 items, got ${slop.length}`);
  const fi = anti.findIndex((l) => l.startsWith('**Frasa terlarang**'));
  if (fi < 0) throw new Error('judge text: forbidden phrases not found');
  const phrases = [anti[fi]!];
  for (let j = fi + 1; j < anti.length && anti[j]!.startsWith('- '); j++) phrases.push(anti[j]!);
  if (phrases.length < 2) throw new Error('judge text: the forbidden phrase list is empty');

  const proc = section(designMd, '### Prosedur juri');
  const evidence = proc.find((l) => /^- Setiap skor wajib disertai bukti/.test(l));
  if (!evidence) throw new Error('judge text: the judge procedure item about evidence was not found');
  return { version: rubricVersionOf(designMd)?.version, scoreRule, table, oneR, slop, phrases, evidence: evidence.replace(/^- /, '') };
}

const DROP_TAGS = new Set(['G', 'T']);

/**
 * "Kriteria target" items of prompt `id` without `[G]`/`[T]` items/clauses: an item that starts with a G/T tag is dropped entirely;
 * a clause tagged G/T inside an item is dropped from the tag to the next tag or the end of the item. Items are renumbered.
 */
export function extractCriteria(goldenMd: string, id: string): string[] {
  const lines = section(goldenMd, `## ${id} `);
  const k = lines.findIndex((l) => l.trim() === '**Kriteria target:**');
  if (k < 0) throw new Error(`judge text: Kriteria target ${id} not found`);
  const items: string[] = [];
  for (let j = k + 1; j < lines.length && !lines[j]!.startsWith('---'); j++) {
    const m = lines[j]!.match(/^\d+\.\s+(.*)$/);
    if (m) items.push(m[1]!);
  }
  if (!items.length) throw new Error(`judge text: Kriteria target ${id} is empty`);
  const out: string[] = [];
  const tagOf = (s: string) => s.match(/^\[([A-Z])\d?\]/)?.[1];
  for (const item of items) {
    const lead = tagOf(item.trimStart());
    if (lead && DROP_TAGS.has(lead)) continue; // [G]/[T] items are dropped entirely
    const kept = item.split(/(?=\[[A-Z]\d?\])/).filter((p) => {
      const tag = tagOf(p);
      return !(tag && DROP_TAGS.has(tag));
    });
    const text = kept.join('').trim();
    if (text) out.push(text);
  }
  return out.map((t, i) => `${i + 1}. ${t}`);
}

export type JudgeTextParts = {
  /** The full text for the judge. */
  text: string;
  /** Only the rubric + criteria part (the source of the C7 guard; the prompt and the slop checklist shared with the product are not included). */
  secret: string;
  /** Rubric version (Lampiran B); undefined for v1. */
  rubricVersion: string | undefined;
};

export const JUDGE_JSON_SHAPE = `{
  "X": {
    "R1": {"skor": 0|1|2, "bukti": "elemen + lokasi"},
    "R2": {"skor": 0|1|2, "bukti": "..."},
    "R4": {"skor": 0|1|2, "bukti": "..."},
    "R5": {"skor": 0|1|2, "bukti": "..."},
    "R6": {"skor": 0|1|2, "bukti": "..."},
    "R8": {"skor": 0|1|2, "bukti": "..."},
    "R9": {"skor": 0|1|2, "bukti": "..."},
    "R10": {"skor": 0|1|2, "bukti": "..."},
    "slop": {"jumlah": <bilangan bulat ≥ 0>, "butir": ["<nomor checklist>: <bukti elemen + lokasi>", ...]},
    "emoji": <jumlah emoji yang terlihat, bilangan bulat ≥ 0>,
    "fokus": "<titik fokus yang Anda tunjuk: elemen + lokasi>"
  },
  "Y": { ...bentuk yang sama... }
}`;

/**
 * Replaces the golden criteria part for prompts without their own criteria (practice prompts, story 19): one neutral sentence.
 * The A/B texts do not use it (they stay byte-identical to `bench/rubric/rubric.json`).
 */
export const NO_CRITERIA_SENTENCE =
  'Prompt ini tidak punya daftar kriteria khusus. Nilai setiap R hanya dari deskripsi kolom 2, 1, dan 0 di tabel di atas, dengan prompt sebagai patokan isi yang diminta.';

/** Judge text for one golden prompt (criteria from the golden set). `promptText` = the prompt text without the wrapper. */
export function buildJudgeText(designMd: string, goldenMd: string, promptId: string, promptText: string): JudgeTextParts {
  return buildJudgeTextWith(designMd, extractCriteria(goldenMd, promptId), promptText);
}

/**
 * Judge text with optional criteria. `criteria` = numbered golden criteria items (A/B); `undefined` = a prompt without
 * its own criteria: the criteria part is replaced by `NO_CRITERIA_SENTENCE`.
 */
export function buildJudgeTextWith(designMd: string, criteria: readonly string[] | undefined, promptText: string): JudgeTextParts {
  const r = extractRubric(designMd);
  const criteriaPart = criteria ? ['## Kriteria golden untuk prompt ini', '', ...criteria] : [NO_CRITERIA_SENTENCE];
  const secretParts = [
    '## Aturan skor',
    '',
    r.scoreRule,
    '',
    ...r.table,
    '',
    r.oneR,
    '',
    ...criteriaPart,
    '',
    '## Bukti',
    '',
    r.evidence,
  ];
  const text = [
    'Anda adalah juri desain antarmuka. Anda menilai dua desain, "Desain X" dan "Desain Y", yang dibuat dari prompt yang sama. Nilai hanya dari gambar yang dilampirkan; tidak ada informasi lain tentang cara desain dibuat.',
    '',
    '## Prompt',
    '',
    promptText,
    '',
    ...secretParts,
    '',
    '## Checklist slop (dipakai untuk R8)',
    '',
    ...r.slop,
    '',
    ...r.phrases,
    '',
    '## Gambar',
    '',
    'Setiap desain dikirim sebagai potongan vertikal berurutan berlabel "Desain X, bagian i dari n" (lebar penuh, skala asli), ditambah satu gambar "overview" seluruh desain yang diperkecil. Bila desain terdiri dari beberapa artboard, artboard-artboard itu ditumpuk vertikal menjadi satu strip. Area abu-abu polos (#808080) di luar artboard dan jarak antar-artboard adalah latar netral penilaian, bukan bagian desain.',
    '',
    '## Format jawaban',
    '',
    'Nilai kedua desain secara terpisah dengan rubrik di atas (skor 0, 1, atau 2 per kriteria; setiap skor wajib disertai bukti yang menunjuk elemen dan lokasinya di gambar). `slop.jumlah` = banyaknya pelanggaran checklist slop yang terlihat dan `slop.butir` berisi tepat satu entri per pelanggaran. `emoji` = jumlah emoji yang terlihat di desain. `fokus` = titik fokus yang Anda tunjuk untuk R2.',
    '',
    'Kembalikan HANYA satu objek JSON valid (tanpa teks lain, tanpa blok kode) dengan bentuk persis berikut, tanpa kunci tambahan:',
    '',
    JUDGE_JSON_SHAPE,
  ].join('\n');
  const tokens = parseDesignTokens(designMd);
  const clean = (t: string) => neutralizeInternalTerms(scrubToolNames(t), tokens);
  const out = { text: clean(text), secret: clean(secretParts.join('\n')), rubricVersion: r.version };
  const leftover = tokenLeaks(out.text, tokens);
  if (leftover.length) throw new Error(`judge text: internal token terms left over: ${leftover.join(', ')}`);
  return out;
}

// ---------- judge C7 guard ----------

/**
 * C7 problems (pure): phrases (6-grams + short sentences) from the secret part of the judge text (rubric + criteria)
 * that appear in one of the `targets`.
 */
export function judgeC7Problems(secret: string, targets: readonly { name: string; text: string }[]): string[] {
  const phrases = forbiddenPhrases(secret.split('\n').filter((l) => l.trim()));
  if (!phrases.size) return ['(judge) the secret part of the judge text is empty'];
  const out: string[] = [];
  for (const t of targets) {
    const joined = ` ${words(t.text).join(' ')} `;
    for (const p of phrases) if (joined.includes(` ${p} `)) out.push(`${t.name}: judge phrase "${p}"`);
  }
  return out;
}
