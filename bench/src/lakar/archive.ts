// Archive of Lakar documents made by earlier bench rounds (story 14, follow-up review).
// The Lakar agent picks its own slug; a slug that existed before the run → `invalid` (`dokumen lama`). The next round
// with the same prompt will almost certainly pick the same slug (e.g. from the product name in the prompt), so before the runs
// the harness moves documents that agents created or opened in other bench rounds to the bench archive, then restarts lakard
// (lakard keeps copies of documents in memory per slug). The wrapper, prompts and product do not change.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync } from 'node:fs';
import { basename, join, relative } from 'node:path';
import { SLUG_PATTERN } from '@lakar/schema';
import { toolEvents } from '../tool-events.js';

/** A Lakar run dir inside a round dir: `<prompt>-lakar` or an earlier attempt `<prompt>-lakar.prev-<stamp>`. */
const LAKAR_RUN_DIR = /^[A-Za-z0-9]+-lakar(\.prev-.+)?$/;

/** Immediate slug log that `runLakar` writes whenever an `open_doc` shows up in the stream (survives even if the run dies). */
export const LAKAR_DOCS_LOG = 'lakar-docs.jsonl';

/** Origin of one slug: a bench run dir (`<root name>/<round>/<run dir>`), `terhenti` = an interrupted run without `run.json`. */
export type LakarSource = { slug: string; run: string; terhenti: boolean };

const validSlug = (s: unknown): s is string => typeof s === 'string' && SLUG_PATTERN.test(s);

function readJsonFile(f: string): unknown {
  try {
    return JSON.parse(readFileSync(f, 'utf8'));
  } catch {
    return undefined;
  }
}

/** Slugs in `docs-before.json` (an array of `{name}` `*.lakar.json`); missing/broken file → undefined. */
function docsBefore(dir: string): Set<string> | undefined {
  const f = join(dir, 'docs-before.json');
  if (!existsSync(f)) return undefined;
  const arr = readJsonFile(f);
  if (!Array.isArray(arr)) return undefined;
  const out = new Set<string>();
  for (const d of arr) {
    const name = (d as { name?: unknown } | null)?.name;
    if (typeof name === 'string' && name.endsWith('.lakar.json')) out.add(name.slice(0, -'.lakar.json'.length));
  }
  return out;
}

function readLines(f: string): string[] {
  if (!existsSync(f)) return [];
  try {
    return readFileSync(f, 'utf8').split('\n');
  } catch {
    return [];
  }
}

/** Slugs of an interrupted run: `lakar-docs.jsonl`, then `open_doc` tool_use in `stream.jsonl` (no result needed). */
function stalledSlugs(dir: string): string[] {
  const out: string[] = [];
  for (const line of readLines(join(dir, LAKAR_DOCS_LOG))) {
    if (!line.trim()) continue;
    try {
      const s = JSON.parse(line)?.slug;
      if (validSlug(s)) out.push(s);
    } catch {
      /* broken line (e.g. cut off when the process died): skipped */
    }
  }
  const lines = readLines(join(dir, 'stream.jsonl'))
    .filter((l) => l.includes('open_doc'))
    .map((line) => ({ t: 0, line }));
  for (const ev of toolEvents(lines)) {
    if (ev.kind === 'use' && ev.use.name === `mcp__lakar__open_doc` && validSlug(ev.use.input?.slug)) out.push(ev.use.input.slug);
  }
  return out;
}

/**
 * Origin of the slugs of Lakar documents that agents created/opened in bench Lakar run dirs (under every root: `runs/rounds/<round>`,
 * `runs/practice/<iter>`).
 * - Finished run (`run.json`): `lakar.slug` + `lakar.opened` (`open_doc` creates documents that do not exist yet); round dirs in
 *   `exclude` (the one in progress) are skipped.
 * - Interrupted run (no `run.json`, e.g. the process was stopped): needs `docs-before.json`; slugs from `lakar-docs.jsonl`
 *   ∪ `open_doc` tool_use in `stream.jsonl`. Also included in `exclude` round dirs.
 * Slugs in a run's `docs-before.json` are never attributed to that run. A string `exclude` = a round ID in the
 * first root (old behaviour); `{root, id}` = the dir `<root>/<id>` only. Sorted by slug then run, unique per (slug, run).
 */
export function benchLakarSources(roots: string | readonly string[], exclude: string | { root: string; id: string }): LakarSource[] {
  const list = typeof roots === 'string' ? [roots] : roots;
  const ex = typeof exclude === 'string' ? { root: list[0], id: exclude } : exclude;
  const out = new Map<string, LakarSource>();
  for (const root of list) {
    if (!existsSync(root)) continue;
    for (const round of readdirSync(root)) {
      const excluded = root === ex.root && round === ex.id;
      const rdir = join(root, round);
      if (!statSync(rdir).isDirectory()) continue;
      for (const d of readdirSync(rdir)) {
        if (!LAKAR_RUN_DIR.test(d)) continue;
        const dir = join(rdir, d);
        if (!statSync(dir).isDirectory()) continue;
        const run = `${basename(root)}/${round}/${d}`;
        const before = docsBefore(dir);
        const f = join(dir, 'run.json');
        let cands: unknown[];
        let terhenti: boolean;
        if (existsSync(f)) {
          if (excluded) continue;
          const rec = readJsonFile(f) as { lakar?: { slug?: unknown; opened?: unknown } } | undefined;
          if (!rec || typeof rec !== 'object') continue;
          // The immediate log/stream counts too: a run that failed after open_doc (e.g. timeout before the result) can still be traced.
          cands = [rec.lakar?.slug, ...(Array.isArray(rec.lakar?.opened) ? rec.lakar!.opened : []), ...(before ? stalledSlugs(dir) : [])];
          terhenti = false;
        } else {
          if (!before) continue;
          cands = stalledSlugs(dir);
          terhenti = true;
        }
        for (const s of cands) {
          if (!validSlug(s) || before?.has(s)) continue;
          const k = `${s}\0${run}`;
          if (!out.has(k)) out.set(k, { slug: s, run, terhenti });
        }
      }
    }
  }
  return [...out.values()].sort((a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : a.run < b.run ? -1 : a.run > b.run ? 1 : 0));
}

/** Slugs from `benchLakarSources` (sorted, unique). */
export function benchLakarSlugs(roots: string | readonly string[], exclude: string | { root: string; id: string }): string[] {
  return [...new Set(benchLakarSources(roots, exclude).map((x) => x.slug))].sort();
}

/** Archive plan text: `docs/<slug>.lakar.json ← <run> (interrupted)` for interrupted sources, otherwise just the path. */
export function describeLakarArchive(dataDir: string, items: readonly ArchiveItem[], sources: readonly LakarSource[]): string {
  if (!items.length) return '-';
  return items
    .map((x) => {
      const rel = relative(dataDir, x.from);
      const st = sources.filter((s) => s.slug === x.slug && s.terhenti).map((s) => `${s.run} (interrupted)`);
      return st.length ? `${rel} ← ${st.join(', ')}` : rel;
    })
    .join(', ');
}

export type ArchiveItem = { slug: string; from: string; to: string };

/** Move plan (pure with respect to the dir contents): document file + history + export dir of the slugs found in `dataDir`. */
export function planLakarArchive(dataDir: string, slugs: readonly string[], destDir: string): ArchiveItem[] {
  const out: ArchiveItem[] = [];
  for (const slug of slugs) {
    for (const name of [`${slug}.lakar.json`, `${slug}.history.jsonl`]) {
      const from = join(dataDir, 'docs', name);
      if (existsSync(from)) out.push({ slug, from, to: join(destDir, 'docs', name) });
    }
    const ex = join(dataDir, 'exports', slug);
    if (existsSync(ex)) out.push({ slug, from: ex, to: join(destDir, 'exports', slug) });
  }
  return out;
}

/** Move according to the plan (rename, never overwriting). A target that already exists → error before anything is moved. */
export function applyLakarArchive(items: readonly ArchiveItem[]): void {
  for (const it of items) if (existsSync(it.to)) throw new Error(`archive: target already exists: ${it.to}`);
  for (const it of items) {
    mkdirSync(join(it.to, '..'), { recursive: true });
    renameSync(it.from, it.to);
  }
}
