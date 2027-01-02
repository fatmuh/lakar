// Document corpus loader (spine model-dokumen AD-3): `tests/fixtures/docs/v<n>/*.lakar.json`. Shared by
// pure tests (`tests/doc-corpus.test.ts`) and render tests (`packages/render/test/corpus.test.ts`). No schema validation:
// the loader only makes sure the JSON is readable and the version folder matches `schemaVersion` in the file.
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

/** Akar korpus: `tests/fixtures/docs`. */
export const DOC_CORPUS_DIR = join(HERE, '..', 'fixtures', 'docs');
/** Corpus asset folder: `<sha256>.png`, referenced by `image` fills through `assetId`. */
export const DOC_CORPUS_ASSETS_DIR = join(DOC_CORPUS_DIR, 'assets');

export type CorpusDoc = {
  /** Version from the folder name `v<n>` (= `raw.schemaVersion`). */
  version: number;
  /** File name without `.lakar.json`. */
  name: string;
  /** Absolute path of the file. */
  path: string;
  /** JSON content as it is (not migrated). */
  raw: Record<string, unknown>;
};

const VERSION_DIR = /^v([1-9][0-9]*)$/;
const DOC_FILE = /\.lakar\.json$/;

/**
 * Read all `v<n>/*.lakar.json` under `root`, ordered by version then name. Throws an Error naming the path when the JSON
 * is broken, the content is not an object, or `schemaVersion` in the file ≠ `n` of its folder.
 */
export function loadDocCorpus(root: string = DOC_CORPUS_DIR): CorpusDoc[] {
  const out: CorpusDoc[] = [];
  const dirs = readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory() && VERSION_DIR.test(d.name))
    .map((d) => ({ dir: d.name, version: Number(VERSION_DIR.exec(d.name)![1]) }))
    .sort((a, b) => a.version - b.version);
  for (const { dir, version } of dirs) {
    const files = readdirSync(join(root, dir))
      .filter((f) => DOC_FILE.test(f))
      .sort();
    for (const file of files) {
      const path = join(root, dir, file);
      let raw: unknown;
      try {
        raw = JSON.parse(readFileSync(path, 'utf8'));
      } catch (e) {
        throw new Error(`corpus ${path}: broken JSON (${(e as Error).message})`);
      }
      if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error(`corpus ${path}: content must be a Lakar document JSON object`);
      const sv = (raw as Record<string, unknown>).schemaVersion;
      if (sv !== version) throw new Error(`corpus ${path}: schemaVersion ${JSON.stringify(sv)} does not match folder ${dir}`);
      out.push({ version, name: file.replace(DOC_FILE, ''), path, raw: raw as Record<string, unknown> });
    }
  }
  return out;
}

/** Versions 1..`latest` without a single fixture in the corpus. */
export function missingVersions(docs: readonly Pick<CorpusDoc, 'version'>[], latest: number): number[] {
  const have = new Set(docs.map((d) => d.version));
  return Array.from({ length: latest }, (_, i) => i + 1).filter((v) => !have.has(v));
}

type CorpusRoot = { id: string; name: string; type?: string };

/** All page roots (boards and v20 free nodes), for render/codegen harnesses that do mount free nodes. */
export function pageRootsOf(doc: { pages: readonly { name: string; children: readonly CorpusRoot[] }[] }): { page: string; id: string; name: string }[] {
  return doc.pages.flatMap((p) => p.children.map((b) => ({ page: p.name, id: b.id, name: b.name })));
}

/** All boards in the document (across pages), for check/rule harnesses that are per board. */
export function boardsOf(doc: { pages: readonly { name: string; children: readonly CorpusRoot[] }[] }): { page: string; id: string; name: string }[] {
  return doc.pages.flatMap((p) => p.children.filter((b) => b.type === undefined || b.type === 'board').map((b) => ({ page: p.name, id: b.id, name: b.name })));
}
