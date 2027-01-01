// Document storage in <data>/docs: <slug>.lakar.json and <slug>.history.jsonl. Only the daemon
// touches this directory (AD-1). Kill-safe (R1):
// - document write: tmp → fsync → rename → directory fsync;
// - commit: history first (append + fsync), THEN the document; document write fails → history truncated back;
// - open: leftover tmp deleted, history reconciled (partial/broken lines and entries with `rev > doc.rev` dropped),
//   migrated document written back.
// File management (app 1): rename/archive/unarchive move the document then its history (atomic rename per file);
// the archive is <data>/docs/archive with the same naming.
// Snapshots (app 3): document content per rev in <dir>/.snapshots/<slug>/r<rev>.lakar.json (dir = docs or
// docs/archive), written atomically after a successful commit; a write failure is only logged. Retention is the last
// SNAPSHOT_KEEP revs, and total bytes of a document's snapshot folder at most SNAPSHOT_MAX_BYTES (oldest snapshots dropped first; the
// newest is always kept). Rename/archive/unarchive move the folder, remove deletes it.
import { mkdir, open, readFile, readdir, rename, rm, stat, truncate, type FileHandle } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { migrateDocument, parseDocument, type MigrationRegistry } from '@lakar/core';
import { LakarError, SLUG_PATTERN, errorMessage, type HistoryEntry, type LakarDocument } from '@lakar/schema';

export type DocStoreOptions = {
  /** Migration registry (default: core's official registry). */
  migrations?: MigrationRegistry;
  /** Replacement migration step (write-back tests only): raw → current version document. */
  migrate?: (raw: unknown) => unknown;
  /** Logger for non-fatal problems (snapshot failed to write/move). Default `console.warn`. */
  log?: (message: string) => void;
  /** Number of snapshots kept per document (default `SNAPSHOT_KEEP`). */
  snapshotKeep?: number;
  /** Limit of total snapshot bytes per document (default `SNAPSHOT_MAX_BYTES`). */
  snapshotMaxBytes?: number;
  /** Maximum autosave checkpoint pins per document (default `AUTOSAVE_PIN_KEEP`). */
  autosavePinKeep?: number;
  /**
   * Override the document directory (default `<dataDir>/docs`). Used by the file transport (`lakar --file`): the store
   * points straight at the directory holding the `.lakar.json`, whatever its parent is called.
   */
  docsDir?: string;
  /**
   * Fixed document file name instead of `<slug>.lakar.json` — file transport (`lakar --file`) on
   * a file whose name is not a valid slug (e.g. `My Design.lakar.json`): slug = sanitized name,
   * the file on disk keeps its name. History uses the original name too
   * (`<name without .lakar.json>.history.jsonl`); the snapshot folder stays `.snapshots/<slug>/`.
   */
  docFile?: string;
};

/** Snapshot retention: last revs per document. */
export const SNAPSHOT_KEEP = 200;
/** Snapshot retention: total bytes of a document's snapshot folder (200 MB). */
export const SNAPSHOT_MAX_BYTES = 200 * 1024 * 1024;
/** Autosave checkpoint pins per document (FIFO; named version pins are never evicted). 50 checkpoints ≈ 25 hours of work split by 30-minute pauses. */
export const AUTOSAVE_PIN_KEEP = 50;
const SNAPSHOTS_DIR = '.snapshots';
const SNAPSHOT_FILE = /^r(\d+)\.lakar\.json$/;

const DOC_SUFFIX = '.lakar.json';
const HISTORY_SUFFIX = '.history.jsonl';
const VERSIONS_SUFFIX = '.versions.json';
/** File display name sidecar (case-sensitive, e.g. `My Landing`); the slug stays lowercase kebab-case. */
const NAME_SUFFIX = '.name.json';
/** Maximum length of the file display name. */
export const DOC_NAME_MAX = 120;

const isEnoent = (e: unknown) => (e as NodeJS.ErrnoException)?.code === 'ENOENT';

/** Named version tag (spec-viewer-named-versions): title (`name`) + optional description attached to one rev. */
export type VersionTag = { rev: number; name: string; at: string; description?: string };

const isVersionTag = (v: unknown): v is VersionTag => {
  const t = v as VersionTag;
  return (
    typeof t === 'object' &&
    t !== null &&
    Number.isInteger(t.rev) &&
    t.rev >= 1 &&
    typeof t.name === 'string' &&
    t.name.length > 0 &&
    typeof t.at === 'string' &&
    (t.description === undefined || typeof t.description === 'string')
  );
};

/**
 * Idle pause that closes an autosave checkpoint (Figma parity): the last revision before a pause ≥ this becomes an
 * autosave version in history, and its snapshot is pinned against retention. Copy in viewer `history.ts` (`AUTOSAVE_IDLE_MS`).
 */
export const AUTOSAVE_IDLE_MS = 30 * 60_000;

/**
 * Autosave checkpoint revs from commit times (any order): a rev followed by a pause ≥ `idleMs` until the next rev, or
 * the last rev when it has been idle ≥ `idleMs` relative to `now`.
 */
export function autosaveRevs(times: readonly { rev: number; at: number }[], idleMs = AUTOSAVE_IDLE_MS, now = Date.now()): Set<number> {
  const sorted = [...times].sort((a, b) => a.rev - b.rev);
  const out = new Set<number>();
  for (const [i, t] of sorted.entries()) {
    const next = sorted[i + 1];
    if ((next ? next.at : now) - t.at >= idleMs) out.add(t.rev);
  }
  return out;
}

const notFoundDoc = (slug: string, archived: boolean) =>
  new LakarError('NOT_FOUND', `document ${slug} does not exist${archived ? ' in the archive' : ''}`, {
    hint: archived ? 'use a slug from GET /viewer/archive' : 'use a slug from GET /viewer/docs',
  });

/** `<slug>.lakar.json` with a valid slug in `dir` with its mtime; directory not there yet → `[]`. */
async function listDocsIn(dir: string): Promise<{ slug: string; mtimeMs: number }[]> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch (e) {
    if (isEnoent(e)) return [];
    throw e;
  }
  const out: { slug: string; mtimeMs: number }[] = [];
  for (const name of names) {
    if (!name.endsWith(DOC_SUFFIX)) continue;
    const slug = name.slice(0, -DOC_SUFFIX.length);
    if (!SLUG_PATTERN.test(slug)) continue;
    try {
      const st = await stat(join(dir, name));
      if (st.isFile()) out.push({ slug, mtimeMs: st.mtimeMs });
    } catch (e) {
      // Deleted between readdir and stat: skip.
      if (!isEnoent(e)) throw e;
    }
  }
  return out;
}

/** Delete tmp files left by a killed process for `docName`/`historyName` in `dir`. */
async function removeTmp(dir: string, docName: string, historyName: string): Promise<void> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch (e) {
    if (isEnoent(e)) return;
    throw e;
  }
  const prefixes = [`${docName}.`, `${historyName}.`];
  await Promise.all(names.filter((n) => n.endsWith('.tmp') && prefixes.some((p) => n.startsWith(p))).map((n) => rm(join(dir, n), { force: true })));
}

/**
 * fsync a directory so its entries (rename/file creation) survive a crash. Windows does not support fsync on directory handles
 * (always EPERM) and NTFS already journals metadata, so it is a no-op there; without this every first document commit
 * (New file, Windows desktop app) fails. Other platforms unchanged.
 */
async function syncDir(dir: string): Promise<void> {
  if (process.platform === 'win32') return;
  const h = await open(dir, 'r');
  try {
    await h.sync();
  } finally {
    await h.close();
  }
}

/** End offset of the last complete line (after the last '\n') in a file of `size`; 0 if none. */
async function lastLineEnd(h: FileHandle, size: number): Promise<number> {
  const chunk = Buffer.alloc(64 * 1024);
  let end = size;
  while (end > 0) {
    const start = Math.max(0, end - chunk.length);
    const { bytesRead } = await h.read(chunk, 0, end - start, start);
    const nl = chunk.subarray(0, bytesRead).lastIndexOf(0x0a);
    if (nl >= 0) return start + nl + 1;
    end = start;
  }
  return 0;
}

const isHistoryEntry = (v: unknown): v is HistoryEntry =>
  typeof v === 'object' && v !== null && Number.isInteger((v as { rev?: unknown }).rev) && typeof (v as { opsSummary?: unknown }).opsSummary === 'string';

export class DocStore {
  readonly docsDir: string;
  readonly #migrate: (raw: unknown) => unknown;
  readonly #log: (message: string) => void;
  readonly #keep: number;
  readonly #maxBytes: number;
  readonly #autosavePinKeep: number;
  readonly #docFile: string | undefined;

  constructor(dataDir: string, opts: DocStoreOptions = {}) {
    this.docsDir = opts.docsDir ?? join(dataDir, 'docs');
    this.#migrate = opts.migrate ?? ((raw) => migrateDocument(raw, { migrations: opts.migrations }));
    this.#log = opts.log ?? ((m) => console.warn(m));
    this.#keep = Math.max(1, opts.snapshotKeep ?? SNAPSHOT_KEEP);
    this.#maxBytes = Math.max(0, opts.snapshotMaxBytes ?? SNAPSHOT_MAX_BYTES);
    this.#autosavePinKeep = Math.max(1, opts.autosavePinKeep ?? AUTOSAVE_PIN_KEEP);
    this.#docFile = opts.docFile;
  }

  docPath(slug: string): string {
    return join(this.docsDir, this.#docFile ?? `${slug}.lakar.json`);
  }
  historyPath(slug: string): string {
    // docFile always ends in `.lakar.json` (validated by the caller) → history = original name + .history.jsonl.
    return join(this.docsDir, this.#docFile !== undefined ? `${this.#docFile.slice(0, -DOC_SUFFIX.length)}${HISTORY_SUFFIX}` : `${slug}.history.jsonl`);
  }

  /** Named versions sidecar (spec-viewer-named-versions): `<slug>.versions.json` in docsDir. */
  versionsPath(slug: string): string {
    return join(this.docsDir, `${slug}${VERSIONS_SUFFIX}`);
  }

  /** Display name sidecar: `<slug>.name.json` in docsDir (or the archive). */
  namePath(slug: string, archived = false): string {
    return join(archived ? this.archiveDir : this.docsDir, `${slug}${NAME_SUFFIX}`);
  }

  /** File display name (case-sensitive); missing/broken → undefined (show the slug). */
  async readName(slug: string, archived = false): Promise<string | undefined> {
    try {
      const v = JSON.parse(await readFile(this.namePath(slug, archived), 'utf8')) as { name?: unknown };
      return typeof v.name === 'string' && v.name.trim() ? v.name.trim().slice(0, DOC_NAME_MAX) : undefined;
    } catch {
      return undefined;
    }
  }

  /** Save the display name; empty or equal to the slug → sidecar deleted (the slug already says it). */
  async writeName(slug: string, name: string | undefined): Promise<void> {
    const n = name?.trim().slice(0, DOC_NAME_MAX);
    if (!n || n === slug) {
      await rm(this.namePath(slug), { force: true });
      return;
    }
    await this.#writeAtomic(this.namePath(slug), `${JSON.stringify({ name: n })}\n`);
  }

  /**
   * Read a document; `undefined` when it does not exist yet. Broken file → SCHEMA_INVALID; newer version → VERSION_MISMATCH.
   * Also recovers from kills: delete tmp, reconcile history, write back migration results.
   */
  async read(slug: string): Promise<LakarDocument | undefined> {
    await this.#removeStaleTmp(slug);
    let text: string;
    try {
      text = await readFile(this.docPath(slug), 'utf8');
    } catch (e) {
      if (isEnoent(e)) return undefined;
      throw e;
    }
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch (e) {
      throw new LakarError('SCHEMA_INVALID', `document file ${slug}.lakar.json is not valid JSON: ${errorMessage(e)}`, {
        hint: 'restore the file from a backup or open another slug',
      });
    }
    let doc: LakarDocument;
    let migrated: unknown;
    try {
      migrated = this.#migrate(json);
      doc = parseDocument(migrated);
    } catch (e) {
      // VERSION_MISMATCH (newer document / missing migration) is not a broken file: pass it on with an update hint.
      if (e instanceof LakarError && e.code !== 'VERSION_MISMATCH') {
        throw new LakarError(e.code, `document file ${slug}.lakar.json is broken: ${e.message}`, { hint: 'restore the file from a backup or open another slug' });
      }
      throw e;
    }
    if (migrated !== json) await this.write(slug, doc);
    await this.#reconcileHistory(slug, doc.rev);
    return doc;
  }

  /** Atomic document write: tmp in the same directory → fsync → rename → directory fsync. */
  async write(slug: string, doc: LakarDocument): Promise<void> {
    await this.#writeAtomic(this.docPath(slug), `${JSON.stringify(doc, null, 2)}\n`);
  }

  /**
   * Save one revision: history first (repair a partial tail, append, fsync), then the document. If the document
   * write fails, history is truncated back to its previous size. A kill at any point is recovered by `read`.
   */
  async commit(slug: string, doc: LakarDocument, entry: HistoryEntry): Promise<void> {
    await mkdir(this.docsDir, { recursive: true });
    const hp = this.historyPath(slug);
    const h = await open(hp, 'a+');
    // Windows rejects ftruncate on an append-mode handle (EPERM); truncate via the path (handle opened with share write).
    const cut = (n: number) => (process.platform === 'win32' ? truncate(hp, n) : h.truncate(n));
    let before: number;
    let fresh: boolean;
    try {
      const { size } = await h.stat();
      fresh = size === 0;
      before = size;
      if (size > 0) {
        const last = Buffer.alloc(1);
        await h.read(last, 0, 1, size - 1);
        if (last[0] !== 0x0a) {
          before = await lastLineEnd(h, size);
          await cut(before);
        }
      }
      try {
        await h.write(`${JSON.stringify(entry)}\n`);
        await h.sync();
      } catch (e) {
        await cut(before).catch(() => {});
        throw e;
      }
    } finally {
      await h.close();
    }
    if (fresh) await syncDir(this.docsDir);
    try {
      await this.write(slug, doc);
    } catch (e) {
      await truncate(hp, before).catch(() => {});
      throw e;
    }
    // The commit already succeeded: snapshots are only extras (History Restore/Compare), failing does not fail the commit.
    try {
      await this.#writeSnapshot(slug, doc);
    } catch (e) {
      this.#log(`lakard: failed to write snapshot ${slug} r${doc.rev}: ${errorMessage(e)}`);
    }
  }

  /** Snapshot folder `<dir>/.snapshots/<slug>` (dir = docs, or the archive when `archived`). */
  snapshotDir(slug: string, archived = false): string {
    return join(archived ? this.archiveDir : this.docsDir, SNAPSHOTS_DIR, slug);
  }
  snapshotPath(slug: string, rev: number, archived = false): string {
    return join(this.snapshotDir(slug, archived), `r${rev}${DOC_SUFFIX}`);
  }

  /** Revs that have a snapshot (active document). No folder yet → empty. */
  async snapshotRevs(slug: string): Promise<Set<number>> {
    let names: string[];
    try {
      names = await readdir(this.snapshotDir(slug));
    } catch (e) {
      if (isEnoent(e) || (e as NodeJS.ErrnoException)?.code === 'ENOTDIR') return new Set();
      throw e;
    }
    const out = new Set<number>();
    for (const n of names) {
      const m = SNAPSHOT_FILE.exec(n);
      if (m) out.add(Number(m[1]));
    }
    return out;
  }

  /** Content of the snapshot of rev `rev` (migrated to the current version, not written back); `undefined` if none. */
  async readSnapshot(slug: string, rev: number): Promise<LakarDocument | undefined> {
    let text: string;
    try {
      text = await readFile(this.snapshotPath(slug, rev), 'utf8');
    } catch (e) {
      const code = (e as NodeJS.ErrnoException)?.code;
      if (code === 'ENOENT' || code === 'ENOTDIR') return undefined;
      throw e;
    }
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch (e) {
      throw new LakarError('SCHEMA_INVALID', `snapshot ${slug} r${rev} is not valid JSON: ${errorMessage(e)}`, { hint: 'pick another version' });
    }
    return parseDocument(this.#migrate(json));
  }

  /**
   * Write `r<rev>.lakar.json` atomically, then drop snapshots outside the last `#keep` revs and the oldest snapshots that
   * push total bytes past `#maxBytes`. The newest snapshot is always kept even if alone it exceeds the limit.
   */
  async #writeSnapshot(slug: string, doc: LakarDocument): Promise<void> {
    const dir = this.snapshotDir(slug);
    await this.#writeAtomic(this.snapshotPath(slug, doc.rev), JSON.stringify(doc), dir);
    // Named version pins are user-explicit: outside both count and byte retention and never evicted.
    // Autosave checkpoint pins are limited FIFO (newest `#autosavePinKeep`) and still use the byte budget shared with
    // ordinary snapshots — idle checkpoints must not pile up full documents without bound. The newest snapshot is always kept.
    const namedPinned = new Set((await this.readVersions(slug)).map((t) => t.rev));
    const allDesc = [...(await this.snapshotRevs(slug))].sort((a, b) => b - a);
    const times: { rev: number; at: number }[] = [];
    for (const r of allDesc) {
      try {
        times.push({ rev: r, at: (await stat(this.snapshotPath(slug, r))).mtimeMs });
      } catch (e) {
        if (!isEnoent(e)) throw e;
      }
    }
    const autoCandidates = [...autosaveRevs(times)].filter((r) => !namedPinned.has(r)).sort((a, b) => b - a);
    const autoPinned = new Set(autoCandidates.slice(0, this.#autosavePinKeep));
    const revs = allDesc.filter((r) => !namedPinned.has(r) && !autoPinned.has(r));
    const drop = new Set(revs.slice(this.#keep));
    const newest = allDesc[0];
    let total = 0;
    for (const r of allDesc) {
      // Named versions are exempt from the byte budget (an explicit promise to the user); snapshots already
      // dropped by count retention are not counted again.
      if (namedPinned.has(r) || drop.has(r)) continue;
      let size: number;
      try {
        size = (await stat(this.snapshotPath(slug, r))).size;
      } catch (e) {
        if (isEnoent(e)) continue;
        throw e;
      }
      if (r === newest) {
        total += size;
        continue;
      }
      // The byte budget counts the bytes actually retained. A candidate that does not fit is dropped
      // without adding to the total, so a small old snapshot may still survive next to a new one.
      if (total + size > this.#maxBytes) drop.add(r);
      else total += size;
    }
    await Promise.all([...drop].map((r) => rm(this.snapshotPath(slug, r), { force: true })));
  }

  /** Move the snapshot folder (best-effort): an orphaned target folder is removed first; failure is only logged. */
  async #moveSnapshots(fromDir: string, from: string, toDir: string, to: string): Promise<void> {
    const src = join(fromDir, SNAPSHOTS_DIR, from);
    const dst = join(toDir, SNAPSHOTS_DIR, to);
    try {
      await rm(dst, { recursive: true, force: true });
      const exists = await stat(src).then(
        (s) => s.isDirectory(),
        () => false,
      );
      if (!exists) return;
      await mkdir(dirname(dst), { recursive: true });
      await rename(src, dst);
    } catch (e) {
      this.#log(`lakard: failed to move snapshot ${from} to ${to}: ${errorMessage(e)}`);
    }
  }

  /**
   * Slugs of documents in `docsDir` with file mtime (for the viewer list). Only `<slug>.lakar.json`
   * with a valid slug; tmp, history and other files are ignored. Directory not there yet → `[]`.
   */
  async list(): Promise<{ slug: string; mtimeMs: number }[]> {
    return listDocsIn(this.docsDir);
  }

  /** Archive directory: `<dataDir>/docs/archive`, same file naming as `docsDir`. */
  get archiveDir(): string {
    return join(this.docsDir, 'archive');
  }
  archivedDocPath(slug: string): string {
    return join(this.archiveDir, `${slug}${DOC_SUFFIX}`);
  }

  /** True if `<slug>.lakar.json` exists (active, or in the archive when `archived`). */
  async exists(slug: string, archived = false): Promise<boolean> {
    try {
      return (await stat(archived ? this.archivedDocPath(slug) : this.docPath(slug))).isFile();
    } catch (e) {
      if (isEnoent(e)) return false;
      throw e;
    }
  }

  /**
   * Change slug: move the document then the history. Target exists → CONFLICT; source missing → NOT_FOUND.
   * Orphaned history of the target (no document) is removed first so it does not mix with the incoming document.
   */
  async rename(from: string, to: string): Promise<void> {
    await this.#move(this.docsDir, from, this.docsDir, to, 'document');
  }

  /** Move document + history to the archive. Same slug already in the archive → CONFLICT. */
  async archive(slug: string): Promise<void> {
    await this.#move(this.docsDir, slug, this.archiveDir, slug, 'archive');
  }

  /** Bring document + history back from the archive. Slug used by an active document → CONFLICT. */
  async unarchive(slug: string): Promise<void> {
    await this.#move(this.archiveDir, slug, this.docsDir, slug, 'document');
  }

  /**
   * Delete document + history (permanent; active, or in the archive when `archived`). The document is deleted first so it
   * disappears from the list even if deleting the history fails. Missing document → NOT_FOUND.
   */
  async remove(slug: string, archived = false): Promise<void> {
    const dir = archived ? this.archiveDir : this.docsDir;
    if (!(await this.exists(slug, archived))) throw notFoundDoc(slug, archived);
    await rm(join(dir, `${slug}${DOC_SUFFIX}`));
    await rm(join(dir, `${slug}${HISTORY_SUFFIX}`), { force: true });
    await rm(join(dir, `${slug}${VERSIONS_SUFFIX}`), { force: true });
    await rm(join(dir, `${slug}${NAME_SUFFIX}`), { force: true });
    await rm(this.snapshotDir(slug, archived), { recursive: true, force: true }).catch((e) => this.#log(`lakard: failed to delete snapshot ${slug}: ${errorMessage(e)}`));
    await removeTmp(dir, `${slug}${DOC_SUFFIX}`, `${slug}${HISTORY_SUFFIX}`);
    await syncDir(dir).catch(() => {});
  }

  /** Drop orphaned history `<slug>.history.jsonl` (no document) before a new document is created at that slug. */
  async dropOrphanHistory(slug: string): Promise<void> {
    if (await this.exists(slug)) return;
    await rm(this.historyPath(slug), { force: true });
    await rm(this.versionsPath(slug), { force: true });
    await rm(this.namePath(slug), { force: true });
    await rm(this.snapshotDir(slug), { recursive: true, force: true });
  }

  /** Stored named versions (broken/empty sidecar → []). */
  async readVersions(slug: string): Promise<VersionTag[]> {
    let text: string;
    try {
      text = await readFile(this.versionsPath(slug), 'utf8');
    } catch (e) {
      if (isEnoent(e)) return [];
      throw e;
    }
    try {
      const v = JSON.parse(text) as unknown;
      const list = (v as { versions?: unknown }).versions;
      return Array.isArray(list) ? (list.filter(isVersionTag) as VersionTag[]) : [];
    } catch {
      return [];
    }
  }

  /** Rewrite the named versions list (atomic). */
  async writeVersions(slug: string, tags: readonly VersionTag[]): Promise<void> {
    if (tags.length === 0) {
      await rm(this.versionsPath(slug), { force: true });
      return;
    }
    await this.#writeAtomic(this.versionsPath(slug), `${JSON.stringify({ versions: tags }, null, 2)}
`);
  }

  /**
   * Tag `rev` with `name` (spec-viewer-named-versions): the same rev overwrites the old name (rename).
   * Snapshots of tagged revs are exempt from `#writeSnapshot` retention.
   */
  async addVersionTag(slug: string, rev: number, name: string, description?: string): Promise<VersionTag> {
    const tags = (await this.readVersions(slug)).filter((t) => t.rev !== rev);
    const tag: VersionTag = { rev, name, at: new Date().toISOString(), ...(description ? { description } : {}) };
    tags.push(tag);
    tags.sort((a, b) => b.rev - a.rev);
    await this.writeVersions(slug, tags);
    return tag;
  }

  /** Delete the tag of `rev`; no tag → false. */
  async removeVersionTag(slug: string, rev: number): Promise<boolean> {
    const tags = await this.readVersions(slug);
    const kept = tags.filter((t) => t.rev !== rev);
    if (kept.length === tags.length) return false;
    await this.writeVersions(slug, kept);
    return true;
  }

  /** Like `list`, for the archive directory. */
  async listArchive(): Promise<{ slug: string; mtimeMs: number }[]> {
    return listDocsIn(this.archiveDir);
  }

  async #move(fromDir: string, from: string, toDir: string, to: string, where: string): Promise<void> {
    const fromDoc = join(fromDir, `${from}${DOC_SUFFIX}`);
    const toDoc = join(toDir, `${to}${DOC_SUFFIX}`);
    const fromHist = join(fromDir, `${from}${HISTORY_SUFFIX}`);
    const toHist = join(toDir, `${to}${HISTORY_SUFFIX}`);
    const isFile = (p: string) =>
      stat(p).then(
        (s) => s.isFile(),
        (e) => {
          if (isEnoent(e)) return false;
          throw e;
        },
      );
    if (!(await isFile(fromDoc))) throw notFoundDoc(from, fromDir !== this.docsDir);
    if (await isFile(toDoc)) {
      throw new LakarError('CONFLICT', where === 'archive' ? `${to} already exists in the archive` : `${where} ${to} already exists`, {
        hint: where === 'archive' ? `delete ${to} from the archive first, or rename the document` : 'choose another name',
      });
    }
    await mkdir(toDir, { recursive: true });
    await removeTmp(fromDir, `${from}${DOC_SUFFIX}`, `${from}${HISTORY_SUFFIX}`);
    const hasHistory = await isFile(fromHist);
    const fromVers = join(fromDir, `${from}${VERSIONS_SUFFIX}`);
    const toVers = join(toDir, `${to}${VERSIONS_SUFFIX}`);
    const hasVersions = await isFile(fromVers);
    // Target history without a document = orphan (left by a delete/kill): do not let it mix in.
    if (!hasHistory) await rm(toHist, { force: true });
    if (!hasVersions) await rm(toVers, { force: true });
    // Document first, then history. A kill in between: document at the new slug without history (old history orphaned at
    // the old slug and dropped when that slug is used again) — the document itself is never lost.
    await rename(fromDoc, toDoc);
    if (hasHistory) await rename(fromHist, toHist);
    if (hasVersions) await rename(fromVers, toVers);
    // The display name moves too (archive/unarchive); document rename rewrites its own name after this.
    const fromName = join(fromDir, `${from}${NAME_SUFFIX}`);
    const toName = join(toDir, `${to}${NAME_SUFFIX}`);
    if (await isFile(fromName)) await rename(fromName, toName);
    else await rm(toName, { force: true });
    await this.#moveSnapshots(fromDir, from, toDir, to);
    await syncDir(toDir).catch(() => {});
    if (toDir !== fromDir) await syncDir(fromDir).catch(() => {});
  }

  /** Readable history entries (broken lines skipped). */
  async readHistory(slug: string): Promise<HistoryEntry[]> {
    let text: string;
    try {
      text = await readFile(this.historyPath(slug), 'utf8');
    } catch (e) {
      if (isEnoent(e)) return [];
      throw e;
    }
    const out: HistoryEntry[] = [];
    for (const line of text.split('\n')) {
      if (!line) continue;
      try {
        const v = JSON.parse(line) as unknown;
        if (isHistoryEntry(v)) out.push(v);
      } catch {
        // broken lines skipped
      }
    }
    return out;
  }

  async #writeAtomic(target: string, content: string, dir = this.docsDir): Promise<void> {
    await mkdir(dir, { recursive: true });
    const tmp = `${target}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
    try {
      const h = await open(tmp, 'w');
      try {
        await h.writeFile(content, 'utf8');
        await h.sync();
      } finally {
        await h.close();
      }
      await rename(tmp, target);
    } catch (e) {
      await rm(tmp, { force: true }).catch(() => {});
      throw e;
    }
    // The rename already happened: directory fsync is best-effort, its failure is not a write failure.
    await syncDir(dir).catch(() => {});
  }

  /** Delete `<document>/<history>.*.tmp` left by a killed process (original file name when `docFile`). */
  async #removeStaleTmp(slug: string): Promise<void> {
    await removeTmp(this.docsDir, basename(this.docPath(slug)), basename(this.historyPath(slug)));
  }

  /** Drop partial/broken lines and entries with `rev > docRev`; rewrite atomically if anything was dropped. */
  async #reconcileHistory(slug: string, docRev: number): Promise<void> {
    let text: string;
    try {
      text = await readFile(this.historyPath(slug), 'utf8');
    } catch (e) {
      if (isEnoent(e)) return;
      throw e;
    }
    const lines = text.split('\n');
    // Last element: '' if the file ends in '\n', otherwise a partial line (dropped).
    const complete = lines.slice(0, -1);
    const kept = complete.filter((line) => {
      try {
        const v = JSON.parse(line) as unknown;
        return isHistoryEntry(v) && v.rev <= docRev;
      } catch {
        return false;
      }
    });
    if (kept.length === complete.length && lines.at(-1) === '') return;
    await this.#writeAtomic(this.historyPath(slug), kept.map((l) => `${l}\n`).join(''));
  }
}
