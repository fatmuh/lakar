// Tracked snapshot of the judge rubric (`bench/rubric/v<ver>/`): the rubric sources (DESIGN.md Lampiran B, golden criteria A/B)
// are excluded from git, so their history is kept here with the rendered judge texts and their sha256 (`rubric.json`).
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BENCH_ROOT } from '../protocol.js';
import { sha256 } from '../sys.js';

export const RUBRIC_DIR = join(BENCH_ROOT, 'rubric');
export const RUBRIC_JSON = join(RUBRIC_DIR, 'rubric.json');
export const LAMPIRAN_B_HEADING = '## Lampiran B';
/** `Versi rubrik: 2 (2026-11-18)` or `Versi rubrik: 2.1 (2026-11-19)`. */
export const RUBRIC_VERSION_LINE = /^Versi rubrik:\s*(\d+(?:\.\d+)*)\s*\((\d{4}-\d{2}-\d{2})\)\s*$/;
export const RUBRIC_VERSION = /^\d+(?:\.\d+)*$/;

export type RubricJson = {
  version: string;
  date: string;
  /** sha256 of the judge text exactly as sent to the judge, per prompt. */
  judgeTextSha256: Record<string, string>;
  /** sha256 of the source files in the snapshot (`lampiran-b.md`, `golden-kriteria.md`). */
  sourceSha256: Record<string, string>;
};

/** The `## Lampiran B …` section of DESIGN.md (from the heading to the next `## ` heading or the end of the file), as is. */
export function lampiranB(designMd: string): string {
  const lines = designMd.split('\n');
  const i = lines.findIndex((l) => l.startsWith(LAMPIRAN_B_HEADING));
  if (i < 0) throw new Error('rubric: section "## Lampiran B" not found in DESIGN.md');
  let j = i + 1;
  while (j < lines.length && !/^## /.test(lines[j]!)) j++;
  return `${lines.slice(i, j).join('\n').trimEnd()}\n`;
}

/** Rubric version from the line `Versi rubrik: <v> (<date>)` in Lampiran B; undefined when there is none yet (v1). */
export function rubricVersionOf(designMd: string): { version: string; date: string } | undefined {
  for (const l of lampiranB(designMd).split('\n')) {
    const m = l.trim().match(RUBRIC_VERSION_LINE);
    if (m) return { version: m[1]!, date: m[2]! };
  }
  return undefined;
}

/** The `## <id> …` heading + "Kriteria target" block of the golden set per prompt, as is (with tags). */
export function goldenCriteriaBlocks(goldenMd: string, ids: readonly string[]): string {
  const lines = goldenMd.split('\n');
  const out: string[] = [];
  for (const id of ids) {
    const h = lines.findIndex((l) => l.startsWith(`## ${id} `));
    if (h < 0) throw new Error(`rubric: golden section "## ${id} " not found`);
    const k = lines.findIndex((l, i) => i > h && l.trim() === '**Kriteria target:**');
    if (k < 0) throw new Error(`rubric: Kriteria target ${id} not found`);
    out.push(lines[h]!, '', lines[k]!);
    for (let j = k + 1; j < lines.length && !lines[j]!.startsWith('---') && !/^## /.test(lines[j]!); j++) if (/^\d+\.\s/.test(lines[j]!)) out.push(lines[j]!);
    out.push('');
  }
  return `${out.join('\n').trimEnd()}\n`;
}

export type SnapshotInput = {
  designMd: string;
  goldenMd: string;
  /** Judge text per prompt (already past the leak + C7 guards). */
  judgeTexts: Record<string, string>;
  /** `--version`: required when DESIGN.md has no version line yet; when it has one, they must be the same. */
  version?: string;
  /** Date used when there is no version line (YYYY-MM-DD). */
  today: string;
};

export type SnapshotPlan = { version: string; dir: string; files: Record<string, string>; json: RubricJson };

/** Snapshot plan (pure): contents of the `v<ver>/` files and `rubric.json`. */
export function planSnapshot(i: SnapshotInput, root = RUBRIC_DIR): SnapshotPlan {
  const fromDoc = rubricVersionOf(i.designMd);
  if (i.version !== undefined && !RUBRIC_VERSION.test(i.version)) throw new Error(`--version ${JSON.stringify(i.version)} does not match ${RUBRIC_VERSION.source}`);
  if (fromDoc && i.version !== undefined && fromDoc.version !== i.version) throw new Error(`--version ${i.version} ≠ the line "Versi rubrik: ${fromDoc.version}" in DESIGN.md`);
  const version = fromDoc?.version ?? i.version;
  if (version === undefined) throw new Error('DESIGN.md Lampiran B has no line "Versi rubrik: <v> (<date>)"; use --version');
  const ids = Object.keys(i.judgeTexts).sort();
  const files: Record<string, string> = {
    'lampiran-b.md': lampiranB(i.designMd),
    'golden-kriteria.md': goldenCriteriaBlocks(i.goldenMd, ids),
  };
  for (const id of ids) files[`judge-text-${id}.md`] = i.judgeTexts[id]!;
  const json: RubricJson = {
    version,
    date: fromDoc?.date ?? i.today,
    judgeTextSha256: Object.fromEntries(ids.map((id) => [id, sha256(i.judgeTexts[id]!)])),
    sourceSha256: { 'lampiran-b.md': sha256(files['lampiran-b.md']!), 'golden-kriteria.md': sha256(files['golden-kriteria.md']!) },
  };
  return { version, dir: join(root, `v${version}`), files, json };
}

/**
 * Write the snapshot exclusively: the version dir does not exist → written; exists and identical → no-op; exists and different → error
 * (the rubric needs a new version). `rubric.json` always points to the version just written/verified.
 */
export function writeSnapshot(plan: SnapshotPlan, root = RUBRIC_DIR): 'written' | 'identical' {
  let how: 'written' | 'identical';
  if (existsSync(plan.dir)) {
    const have = readdirSync(plan.dir).sort();
    const want = Object.keys(plan.files).sort();
    const diff = [
      ...want.filter((f) => !have.includes(f) || readFileSync(join(plan.dir, f), 'utf8') !== plan.files[f]),
      ...have.filter((f) => !want.includes(f)),
    ];
    if (diff.length) throw new Error(`${plan.dir} already exists with different contents (${diff.join(', ')}); give the rubric a new version, not overwritten`);
    how = 'identical';
  } else {
    mkdirSync(plan.dir, { recursive: true });
    for (const [f, text] of Object.entries(plan.files)) writeFileSync(join(plan.dir, f), text, { flag: 'wx' });
    how = 'written';
  }
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, 'rubric.json'), `${JSON.stringify(plan.json, null, 2)}\n`);
  return how;
}

export function readRubricJson(path = RUBRIC_JSON): RubricJson | undefined {
  return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as RubricJson) : undefined;
}

/** Problems (pure): the current judge text sha ≠ `rubric.json`, or a different version. */
export function rubricShaProblems(current: { version: string | undefined; sha: Record<string, string> }, rubric: RubricJson | undefined): string[] {
  if (!rubric) return ['bench/rubric/rubric.json does not exist; run rubric-snapshot'];
  const out: string[] = [];
  if (current.version !== rubric.version) out.push(`rubric version ${current.version ?? '(no version line)'} ≠ rubric.json ${rubric.version}`);
  for (const [id, s] of Object.entries(current.sha)) {
    if (rubric.judgeTextSha256[id] !== s) out.push(`judge text sha256 ${id} ${s} ≠ rubric.json ${rubric.judgeTextSha256[id] ?? '(none)'}`);
  }
  return out;
}
