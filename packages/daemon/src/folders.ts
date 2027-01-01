// Dashboard folders (app 10): viewer metadata in `<dataDir>/folders.json`, not directories. Slugs, file paths,
// `/docs/open`, and MCP tools are unchanged; folders only group slugs for the Files page.
// Own memory cache + serial queue (does not use `docLocks`): file routes may call hooks here while
// holding a document lock, and this queue never asks for a document lock, so there is no new lock order.
// Atomic writes via `writeFileAtomic` (no fsync). Broken file → moved aside to `folders.json.corrupt-<ms>`, continue empty.
// Membership of slugs whose document no longer exists is dropped once when the daemon starts (`pruneMissing`, called by files.ts).
import { randomBytes } from 'node:crypto';
import { copyFile, mkdir, readFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { LakarError, SLUG_PATTERN, errorMessage } from '@lakar/schema';
import { writeFileAtomic } from './assets.js';

/** Room slug prefix (copy of `ROOM_SLUG_PREFIX` in rooms.ts; not imported so folders.ts stays free of room dependencies). */
const ROOM_SLUG_PREFIX = 'room-';

export const FOLDERS_FILE = 'folders.json';
/** Maximum folder name length (after trim). */
export const FOLDER_NAME_MAX = 60;
/** Folder id: `f` + 10 [a-z0-9] characters; stable, rename does not change it. */
export const FOLDER_ID_PATTERN = /^f[a-z0-9]{10}$/;

export type Folder = { id: string; name: string; createdAt: string };
/** Contents of `folders.json`; `membership` slug → folder id (one slug in at most one folder). */
type FolderData = { version: 1; folders: Folder[]; membership: Record<string, string> };

const ID_CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789';
export function newFolderId(): string {
  const bytes = randomBytes(10);
  let id = 'f';
  for (const b of bytes) id += ID_CHARS[b % ID_CHARS.length];
  return id;
}

/** Trimmed name, 1–60 characters; otherwise SCHEMA_INVALID. */
export function folderName(raw: string): string {
  const name = raw.trim();
  if (name.length < 1 || name.length > FOLDER_NAME_MAX) {
    throw new LakarError('SCHEMA_INVALID', `folder name must be 1–${FOLDER_NAME_MAX} characters`, { hint: 'e.g. "Client work"' });
  }
  return name;
}

const empty = (): FolderData => ({ version: 1, folders: [], membership: {} });

/** Folder of `slug` (null = root). Own properties only: a slug like `constructor` does not read Object.prototype. */
export const memberOf = (membership: Readonly<Record<string, string>>, slug: string): string | null => (Object.hasOwn(membership, slug) ? membership[slug]! : null);

/** Validate the file shape; wrong shape → undefined (treated as broken). Membership in a folder that does not exist is dropped. */
function decode(raw: unknown): FolderData | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const { folders, membership } = raw as { folders?: unknown; membership?: unknown };
  if (!Array.isArray(folders) || !membership || typeof membership !== 'object' || Array.isArray(membership)) return undefined;
  const out = empty();
  const ids = new Set<string>();
  for (const f of folders) {
    if (!f || typeof f !== 'object') return undefined;
    const { id, name, createdAt } = f as Record<string, unknown>;
    if (typeof id !== 'string' || !FOLDER_ID_PATTERN.test(id) || typeof name !== 'string' || typeof createdAt !== 'string' || ids.has(id)) return undefined;
    ids.add(id);
    out.folders.push({ id, name, createdAt });
  }
  for (const [slug, id] of Object.entries(membership as Record<string, unknown>)) {
    if (SLUG_PATTERN.test(slug) && typeof id === 'string' && ids.has(id)) out.membership[slug] = id;
  }
  return out;
}

/** Set the membership of `slug` (null = root); true when it changed. */
function setMember(d: FolderData, slug: string, id: string | null): boolean {
  if (memberOf(d.membership, slug) === id) return false;
  if (id === null) delete d.membership[slug];
  else d.membership[slug] = id;
  return true;
}

const notFound = (id: string) => new LakarError('NOT_FOUND', `folder ${id} does not exist`, { hint: 'use an id from GET /viewer/folders' });

export class FolderStore {
  readonly dataDir: string;
  readonly path: string;
  readonly log: (message: string) => void;
  #data: FolderData | undefined;
  #queue: Promise<unknown> = Promise.resolve();

  constructor(dataDir: string, log: (message: string) => void = (m) => console.warn(m)) {
    this.dataDir = dataDir;
    this.path = join(dataDir, FOLDERS_FILE);
    this.log = log;
  }

  /** Run `fn` serially (one at a time) with data loaded. */
  #run<T>(fn: (data: FolderData) => Promise<T> | T): Promise<T> {
    const next = this.#queue.then(async () => fn(await this.#load()));
    this.#queue = next.catch(() => undefined);
    return next;
  }

  async #load(): Promise<FolderData> {
    if (this.#data) return this.#data;
    let text: string;
    try {
      text = await readFile(this.path, 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return (this.#data = empty());
      throw e;
    }
    let data: FolderData | undefined;
    try {
      data = decode(JSON.parse(text));
    } catch {
      data = undefined;
    }
    if (!data) {
      // The broken copy must be safe before the next write overwrites the original: rename, or copy if rename fails;
      // both fail → error (do not continue empty).
      const aside = `${this.path}.corrupt-${Date.now()}`;
      try {
        await rename(this.path, aside);
      } catch (e) {
        try {
          await copyFile(this.path, aside);
        } catch (e2) {
          this.log(`lakard: ${FOLDERS_FILE} is broken and could not be moved aside (${errorMessage(e)}; ${errorMessage(e2)})`);
          throw e2;
        }
      }
      this.log(`lakard: ${FOLDERS_FILE} is broken, saved at ${aside}; folders start empty`);
      data = empty();
    }
    return (this.#data = data);
  }

  /** Write `next` to disk then make it the cache (write failure → old cache stays). */
  async #save(next: FolderData): Promise<void> {
    await mkdir(this.dataDir, { recursive: true });
    await writeFileAtomic(this.path, `${JSON.stringify(next, null, 2)}\n`);
    this.#data = next;
  }

  /** Change a copy of the data; `fn` returns false when nothing changed (no write). */
  #mutate<T>(fn: (draft: FolderData) => { changed: boolean; result: T }): Promise<T> {
    return this.#run(async (data) => {
      const draft = structuredClone(data);
      const { changed, result } = fn(draft);
      if (changed) await this.#save(draft);
      return result;
    });
  }

  /** Folders sorted by name + slug membership that passes `active` (existing active slugs). */
  list(active: (slug: string) => Promise<boolean>): Promise<{ folders: Folder[]; membership: Record<string, string> }> {
    return this.#run(async (data) => {
      const membership: Record<string, string> = {};
      for (const [slug, id] of Object.entries(data.membership)) if (await active(slug)) membership[slug] = id;
      const folders = [...data.folders].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) || a.createdAt.localeCompare(b.createdAt));
      return { folders, membership };
    });
  }

  create(rawName: string): Promise<Folder> {
    const name = folderName(rawName);
    return this.#mutate((d) => {
      this.#unique(d, name);
      return { changed: true, result: this.#add(d, name) };
    });
  }

  /** Folder named `rawName` (case insensitive), created if it does not exist. */
  ensure(rawName: string): Promise<{ folder: Folder; created: boolean }> {
    const name = folderName(rawName);
    return this.#mutate<{ folder: Folder; created: boolean }>((d) => {
      const hit = d.folders.find((f) => f.name.toLowerCase() === name.toLowerCase());
      if (hit) return { changed: false, result: { folder: hit, created: false } };
      return { changed: true, result: { folder: this.#add(d, name), created: true } };
    });
  }

  #add(d: FolderData, name: string): Folder {
    let id = newFolderId();
    while (d.folders.some((f) => f.id === id)) id = newFolderId();
    const folder: Folder = { id, name, createdAt: new Date().toISOString() };
    d.folders.push(folder);
    return folder;
  }

  rename(id: string, rawName: string): Promise<Folder> {
    const name = folderName(rawName);
    return this.#mutate((d) => {
      const folder = d.folders.find((f) => f.id === id);
      if (!folder) throw notFound(id);
      if (folder.name === name) return { changed: false, result: folder };
      this.#unique(d, name, id);
      folder.name = name;
      return { changed: true, result: folder };
    });
  }

  /** Delete a folder; its files go back to root (no file is deleted). Returns the released slugs. */
  remove(id: string): Promise<string[]> {
    return this.#mutate((d) => {
      const i = d.folders.findIndex((f) => f.id === id);
      if (i < 0) throw notFound(id);
      d.folders.splice(i, 1);
      const moved: string[] = [];
      for (const [slug, fid] of Object.entries(d.membership)) {
        if (fid !== id) continue;
        delete d.membership[slug];
        moved.push(slug);
      }
      return { changed: true, result: moved.sort() };
    });
  }

  /** Move `slug` to folder `id` (null = root). Missing folder → NOT_FOUND. Slug existence is checked by the caller. */
  move(slug: string, id: string | null): Promise<void> {
    return this.moveAll([slug], id);
  }

  /** Like `move` for many slugs in one write. */
  moveAll(slugs: readonly string[], id: string | null): Promise<void> {
    return this.#mutate((d) => {
      if (id !== null && !d.folders.some((f) => f.id === id)) throw notFound(id);
      let changed = false;
      for (const slug of slugs) changed = setMember(d, slug, id) || changed;
      return { changed, result: undefined };
    });
  }

  /** File renamed: `to` takes over the membership of `from` (root → root, old leftover of `to` dropped), `from` released. */
  onRenamed(from: string, to: string): Promise<void> {
    return this.#mutate((d) => {
      if (from === to) return { changed: false, result: undefined };
      const changed = setMember(d, to, memberOf(d.membership, from));
      return { changed: setMember(d, from, null) || changed, result: undefined };
    });
  }

  /** File archived/deleted/recreated/restored: leaves its folder. */
  onRemoved(slug: string): Promise<void> {
    return this.#mutate((d) => ({ changed: setMember(d, slug, null), result: undefined }));
  }

  /**
   * Drop membership of slugs whose document no longer exists (spec-collab-backlog-gaps), e.g. a file deleted outside
   * the app: without this `/docs/open` or New file on that slug appears in the old folder. Best-effort — an `exists` that
   * throws counts as existing (kept); failure to read/write `folders.json` is logged, not thrown. Room slugs
   * (`room-*`, only in memory while joined) are skipped. Returns the dropped slugs (sorted).
   */
  async pruneMissing(exists: (slug: string) => Promise<boolean>): Promise<string[]> {
    try {
      return await this.#run(async (data) => {
        const gone: string[] = [];
        for (const slug of Object.keys(data.membership)) {
          if (slug.startsWith(ROOM_SLUG_PREFIX)) continue;
          if (!(await exists(slug).catch(() => true))) gone.push(slug);
        }
        if (!gone.length) return gone;
        const draft = structuredClone(data);
        for (const slug of gone) delete draft.membership[slug];
        await this.#save(draft);
        return gone.sort();
      });
    } catch (e) {
      this.log(`lakard: failed to clean up stale folder membership: ${errorMessage(e)}`);
      return [];
    }
  }

  /** File diduplikasi: salinan mengikuti keanggotaan sumber (sumber di root → salinan di root). */
  onDuplicated(from: string, to: string): Promise<void> {
    return this.#mutate((d) => ({ changed: setMember(d, to, memberOf(d.membership, from)), result: undefined }));
  }

  #unique(d: FolderData, name: string, except?: string) {
    const key = name.toLowerCase();
    const clash = d.folders.find((f) => f.id !== except && f.name.toLowerCase() === key);
    if (clash) throw new LakarError('CONFLICT', `folder "${clash.name}" already exists`, { hint: 'choose another name' });
  }
}
