// File management write routes from the app (app 1): New file, rename, duplicate, archive, unarchive, delete,
// and the archive list under `/viewer/*`. Response shape AD-11. Old routes and MCP tools are unchanged.
// Every operation holds the `#files` lock (serial slug allocation), then a lock per touched slug (in name order,
// no deadlock), and keeps the in-memory `docs` copies and session `activeSlug` consistent with disk.
// History (app 3): read snapshots per rev (`GET /viewer/docs/:slug/revs/:rev`) and Restore
// (`POST /viewer/docs/:slug/restore`), which commits the snapshot content as a new rev under the document lock.
// Manual layers (app 4): image upload `POST /viewer/assets` (raw bytes, max 20 MB) to the asset store; the image
// node itself is inserted by the viewer through the normal `/execute`.
// Folders (app 10): `/viewer/folders*` manages the `<dataDir>/folders.json` metadata (FolderStore, folders.ts).
// Rename/duplicate/archive/unarchive/delete keep folder membership after the disk operation succeeds (best-effort + log).
// Sync between windows: every successful write emits a `change` event (events.ts) with `origin` from the
// `x-lakar-origin` header, so other viewer windows/tabs reload the list, tabs and open document.
// Documents that exist only in memory (file deleted outside the app): rename/archive write the memory copy back
// first and then proceed as usual; delete just forgets it.
import type { FastifyInstance } from 'fastify';
import { IdAllocator, createDocument, transact, type DocumentLocks } from '@lakar/core';
import { LakarError, SESSION_HEADER, SLUG_PATTERN, errorMessage, type HistoryEntry, type LakarDocument } from '@lakar/schema';
import { z } from 'zod';
import { imageSize, writeAsset } from './assets.js';
import { FOLDER_ID_PATTERN, FolderStore, type Folder } from './folders.js';
import { VIEWER_CLIENT, originOf, publicSessionId, type ActivityBus, type ActivityCall, type DocChange } from './events.js';
import type { RoomRegistry } from './rooms.js';
import type { Sessions } from './sessions.js';
import type { DocStore } from './store.js';
import { notFound } from './errors.js';
import { peekDocument, summarize, type ViewerDocSummary } from './viewer.js';

/** Byte limit of the `POST /viewer/assets` image upload (other routes stay at 1 MB). */
export const ASSET_UPLOAD_MAX = 20 * 1024 * 1024;

/** Maximum slug length (same as `SLUG_PATTERN`). */
export const SLUG_MAX = 64;

/** Global file management lock; `#` is not valid in a slug, so it never clashes with a document lock. */
export const FILES_LOCK = '#files';

/**
 * A slug a new file must not use: in memory, on disk, owned by a file in the archive (so a later Unarchive does not
 * clash), or in use by a joined `@lakar/sync` room (`rooms`) — collision avoidance in both directions.
 */
export async function slugClaimed(docs: ReadonlyMap<string, unknown>, store: DocStore, slug: string, rooms?: { has(slug: string): boolean }): Promise<boolean> {
  return docs.has(slug) || rooms?.has(slug) === true || (await store.exists(slug)) || (await store.exists(slug, true));
}

/** First free slug (archive and joined rooms included): `base`, `base-2`, `base-3`, … The caller holds `FILES_LOCK`. */
export async function freeSlugFor(docs: ReadonlyMap<string, unknown>, store: DocStore, base: string, rooms?: { has(slug: string): boolean }): Promise<string> {
  for (let n = 1; ; n++) {
    const slug = withSuffix(base, n);
    if (!(await slugClaimed(docs, store, slug, rooms))) return slug;
  }
}

/** Initial board of New file per preset. Custom: width/height 1..10000, screen `app`. */
export const BOARD_PRESETS = {
  desktop: { name: 'Desktop', width: 1440, height: 900, screen: 'landing' },
  tablet: { name: 'Tablet', width: 768, height: 1024, screen: 'app' },
  mobile: { name: 'Mobile', width: 375, height: 812, screen: 'mobile' },
} as const;

/**
 * Free-form name → kebab-case slug (`My Landing` → `my-landing`): diacritics removed, lowercased, anything but [a-z0-9]
 * becomes `-`, cut to 64. An empty result means the name cannot be used. Copy in packages/viewer/src/files.ts.
 */
export function slugify(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+/, '')
    .slice(0, SLUG_MAX)
    .replace(/-+$/, '');
}

/** `base` with suffix `-n` (n ≥ 2), cut so it stays ≤ 64 characters. */
export function withSuffix(base: string, n: number): string {
  if (n <= 1) return base;
  const sfx = `-${n}`;
  return `${base.slice(0, SLUG_MAX - sfx.length).replace(/-+$/, '')}${sfx}`;
}

const NameField = z.string().max(200, 'name must be at most 200 characters');
const CreateBody = z
  .object({
    name: NameField,
    board: z
      .discriminatedUnion('preset', [
        z.object({ preset: z.literal('desktop') }).strict(),
        z.object({ preset: z.literal('tablet') }).strict(),
        z.object({ preset: z.literal('mobile') }).strict(),
        z.object({ preset: z.literal('blank') }).strict(),
        z.object({ preset: z.literal('custom'), width: z.number().int().min(1).max(10000), height: z.number().int().min(1).max(10000) }).strict(),
      ])
      .optional(),
  })
  .strict();
const CREATE_HINT = "send {name, board?:{preset:'desktop'|'tablet'|'mobile'|'blank'} | {preset:'custom', width, height}} (width/height 1–10000)";
const RenameBody = z.object({ name: NameField }).strict();
const DeleteQuery = z.object({ archived: z.enum(['true', 'false']).optional() }).strict();
const RestoreBody = z.object({ rev: z.number().int().nonnegative(), baseRev: z.number().int().nonnegative().optional() }).strict();
const VersionBody = z
  .object({
    name: z.string().trim().min(1, 'name is required').max(100, 'name must be at most 100 characters'),
    // Version description (parity with Figma "Save to version history"): optional; empty = no description.
    description: z.string().trim().max(1000, 'description must be at most 1000 characters').optional(),
    rev: z.number().int().min(1).optional(),
  })
  .strict();
const VERSION_HINT = "send {name, description?, rev?} — rev defaults to the current revision; a name sticks to one rev and pins its snapshot";
const REV_PARAM = /^(0|[1-9]\d{0,9})$/;
const FolderNameBody = z.object({ name: z.string().max(200, 'name must be at most 200 characters') }).strict();
const MoveBody = z.object({ slug: z.string(), folder: z.string().nullable() }).strict();
// Bodies of the file management MCP tools (spec-mcp-file-tools).
/** Maximum number of files in one `move_documents`. */
export const MOVE_MAX = 100;
const AgentRenameBody = z.object({ name: NameField, slug: z.string().optional() }).strict();
const AgentMoveBody = z.object({ slugs: z.array(z.string()).min(1).max(MOVE_MAX), folder: z.string().nullable() }).strict();
const AgentFolderRenameBody = z.object({ folder: z.string(), name: z.string().max(200, 'name must be at most 200 characters') }).strict();

export type FileRoutesOptions = {
  /** The daemon's in-memory copies (AD-1); updated by every operation. */
  docs: Map<string, LakarDocument>;
  store: DocStore;
  sessions: Sessions;
  docLocks: DocumentLocks;
  /** Activity bus: Restore is emitted like a tool call, file/folder management as `change`, so other viewers reload too. */
  activity?: ActivityBus;
  /** Daemon data directory: image uploads are written to `<dataDir>/assets`. Without it the upload route is not registered. */
  dataDir?: string;
  /** Joined `@lakar/sync` rooms: their room slugs reject local file management (NOT_SUPPORTED). */
  rooms?: RoomRegistry;
  /** Logger for non-fatal problems (broken archive files are skipped). Default `console.warn`. */
  log?: (message: string) => void;
  /** Hook after every file change (e.g. drop the ephemeral selection of a renamed/archived/deleted slug). */
  onChange?: (change: DocChange) => void;
  /**
   * Revoke the slug's cloud share links after a permanent delete (spec-collab-backlog-gaps); best-effort, never
   * throws, returns the number revoked (`revokeSharesForSlug` in share.ts). Empty → 0.
   */
  revokeShares?: (slug: string) => Promise<number>;
};

const parse = <T>(schema: z.ZodType<T>, body: unknown, hint: string): T => {
  const r = schema.safeParse(body);
  if (!r.success) throw new LakarError('SCHEMA_INVALID', r.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '), { hint });
  return r.data;
};

const slugOf = (name: string): string => {
  const slug = slugify(name);
  if (!slug || !SLUG_PATTERN.test(slug)) {
    throw new LakarError('SCHEMA_INVALID', `name ${JSON.stringify(name)} does not produce a valid file name`, {
      hint: 'use letters or digits, e.g. "My Landing" → my-landing',
    });
  }
  return slug;
};

const checkSlug = (slug: string) => {
  if (!SLUG_PATTERN.test(slug)) {
    throw new LakarError('SCHEMA_INVALID', `invalid slug: ${JSON.stringify(slug)}`, {
      hint: `slug must match the pattern ${SLUG_PATTERN.source} (lowercase letters, digits, hyphens; at most 64)`,
    });
  }
};

/** Param rev `:rev` → integer ≥ 0; otherwise SCHEMA_INVALID. */
export const parseRevParam = (raw: string): number => {
  if (!REV_PARAM.test(raw)) throw new LakarError('SCHEMA_INVALID', `invalid rev: ${JSON.stringify(raw)}`, { hint: 'use a rev from GET /viewer/docs/:slug/history' });
  return Number(raw);
};

const noSnapshot = (slug: string, rev: number) =>
  new LakarError('NOT_FOUND', `version r${rev} of document ${slug} has no snapshot`, { hint: 'this version was made before snapshots existed' });

/**
 * Content of document `slug` at rev `rev` from its snapshot. The current rev without a snapshot uses the current document (not
 * a reconstruction). A snapshot of another document (different id, e.g. a reused slug) or a rev above the current one
 * counts as missing. Missing document → NOT_FOUND.
 */
export async function readRevision(docs: ReadonlyMap<string, LakarDocument>, store: DocStore, slug: string, rev: number): Promise<LakarDocument> {
  const current = docs.get(slug) ?? (await peekDocument(store, slug));
  if (!current) throw new LakarError('NOT_FOUND', `document ${slug} does not exist`, { hint: 'use a slug from GET /viewer/docs' });
  if (rev > current.rev) throw noSnapshot(slug, rev);
  const snap = await store.readSnapshot(slug, rev);
  if (snap && snap.id === current.id && snap.rev === rev) return snap;
  if (rev === current.rev) return current;
  throw noSnapshot(slug, rev);
}

const historyEntry = (rev: number, description: string, opsSummary = ''): HistoryEntry => ({
  rev,
  sessionId: VIEWER_CLIENT,
  description,
  opsSummary,
  at: new Date().toISOString(),
});

/** File operations for other modules (room-share). */
export type FileRoutes = {
  /** Folders (in name order) and membership of active slugs, for `list_documents`; empty without `dataDir`. */
  folderState: () => Promise<{ folders: Folder[]; membership: Record<string, string> }>;
  /**
   * Archive local file `slug` that was just moved to room `roomSlug` (best-effort, does not throw). `rev` = the uploaded
   * revision: if the file changed since, nothing is archived and the result is `false`, so the caller
   * repeats with the latest content and edits made during the move are not lost.
   */
  moveToRoom: (slug: string, roomSlug: string, rev?: number) => Promise<boolean>;
};

export function registerFileRoutes(
  app: FastifyInstance,
  { docs, store, sessions, docLocks, activity, dataDir, rooms, log = (m) => console.warn(m), onChange, revokeShares }: FileRoutesOptions,
): FileRoutes {
  /** Room documents have no local file: file management operations → NOT_SUPPORTED (hint: leave). */
  const roomGuard = (slug: string) => {
    if (!rooms?.has(slug)) return;
    throw new LakarError('NOT_SUPPORTED', `document ${slug} is a remote room — there is no local file to change`, {
      hint: `leave the room with POST /viewer/rooms/${slug}/leave; the content stays managed by the sync server`,
    });
  };
  /** Run `fn` holding the lock of every slug (sorted, unique); `locked` takes `#files` first. Locks are not reentrant. */
  const lockSlugs = <T>(slugs: string[], fn: () => Promise<T>): Promise<T> => {
    const keys = [...new Set(slugs)].sort();
    const step = (i: number): Promise<T> => (i === keys.length ? fn() : docLocks.run(keys[i]!, () => step(i + 1)));
    return step(0);
  };
  const locked = <T>(slugs: string[], fn: () => Promise<T>): Promise<T> => docLocks.run(FILES_LOCK, () => lockSlugs(slugs, fn));
  /** Slug taken: in memory (e.g. just opened by an agent), on disk, or in use by a joined room. */
  const taken = async (slug: string) => docs.has(slug) || rooms?.has(slug) === true || (await store.exists(slug));
  const claimed = (slug: string) => slugClaimed(docs, store, slug, rooms);
  const freeSlug = (base: string) => freeSlugFor(docs, store, base, rooms);
  const mustExist = async (slug: string) => {
    if (!(await taken(slug))) throw new LakarError('NOT_FOUND', `document ${slug} does not exist`, { hint: 'use a slug from GET /viewer/docs' });
  };
  /**
   * Document only in memory (file deleted outside, copy still used by a session): write it back to disk so that
   * file move operations (rename/archive) work as for a normal document. The remaining history still belongs to this document.
   */
  const writeBackMemoryOnly = async (slug: string) => {
    const mem = docs.get(slug);
    if (mem && !(await store.exists(slug))) await store.write(slug, mem);
  };
  /** Emit the change to other viewer windows, with the sending window's id if any. */
  const notify = (headers: Record<string, string | string[] | undefined>, change: DocChange) => {
    const origin = originOf(headers);
    onChange?.(change);
    activity?.change({ ...change, ...(origin ? { origin } : {}) });
  };
  /** Folder metadata; without `dataDir` there are no folders (folder routes are not registered, hooks do nothing). */
  const folders = dataDir !== undefined ? new FolderStore(dataDir, log) : undefined;
  // Stale membership (files deleted outside the app while the daemon was off) is dropped once at start, holding `#files`
  // so it does not interleave with rename/archive/delete (all hold that lock before the folder hook runs).
  // The FolderStore queue never asks for a document lock → no deadlock. Best-effort: never throws.
  if (folders) void docLocks.run(FILES_LOCK, () => folders.pruneMissing(taken));
  /** Folder membership hook after a successful file operation: a failure does not fail that operation, it is only logged. */
  const keepFolders = async (what: string, fn: (f: FolderStore) => Promise<void>) => {
    if (!folders) return;
    try {
      await fn(folders);
    } catch (e) {
      log(`lakard: failed to update folders (${what}): ${errorMessage(e)}`);
    }
  };

  // New file: a new document with one preset board (white fill) or no board (blank), one "Created file" history entry, rev 1.
  app.post('/viewer/docs', async (req, reply) => {
    const body = parse(CreateBody, req.body, CREATE_HINT);
    const base = slugOf(body.name);
    const board = body.board ?? { preset: 'desktop' as const };
    const spec = board.preset === 'blank' ? undefined : board.preset === 'custom' ? { name: 'Custom', width: board.width, height: board.height, screen: 'app' as const } : BOARD_PRESETS[board.preset];
    const data = await docLocks.run(FILES_LOCK, async () => {
      const slug = await freeSlug(base);
      return docLocks.run(slug, async () => {
        // An agent can open this slug between the check and the lock (open does not hold `#files`).
        if (await claimed(slug)) throw new LakarError('CONFLICT', `document ${slug} was just created`, { hint: 'try again', retryable: true });
        let doc: LakarDocument;
        let entry: HistoryEntry;
        if (spec) {
          const committed = await transact(createDocument(), { sessionId: VIEWER_CLIENT, description: 'Created file' }, (tx) => {
            tx.add(null, { type: 'board', name: spec.name, x: 0, y: 0, width: spec.width, height: spec.height, screen: spec.screen, fills: [{ type: 'solid', color: '#FFFFFF' }] });
          });
          doc = committed.doc;
          entry = committed.entry!;
        } else {
          doc = { ...createDocument(), rev: 1 };
          entry = historyEntry(1, 'Created file');
        }
        await store.dropOrphanHistory(slug);
        await store.commit(slug, doc, entry);
        // Display name as is (case-sensitive, e.g. "My Landing"); the slug stays lowercase kebab-case.
        await store.writeName(slug, body.name);
        docs.set(slug, doc);
        // Leftover membership of an old file deleted outside must not stick to the new file.
        await keepFolders(`create ${slug}`, (f) => f.onRemoved(slug));
        return { slug, rev: doc.rev };
      });
    });
    notify(req.headers, { kind: 'create', slug: data.slug, rev: data.rev });
    return reply.code(200).send({ ok: true, data });
  });

  // Rename: new slug from the name; target already exists → CONFLICT. Sessions with the old slug open move along.
  const renameFile = async (from: string, name: string, headers: Record<string, string | string[] | undefined>): Promise<{ slug: string; from: string }> => {
    checkSlug(from);
    roomGuard(from);
    const to = slugOf(name);
    const data = await locked([from, to], async () => {
      await mustExist(from);
      if (to === from) {
        // Same slug (e.g. only letter case differs): only the display name changes.
        await writeBackMemoryOnly(from);
        const before = await store.readName(from);
        await store.writeName(from, name);
        return { slug: to, from, renamed: before !== (await store.readName(from)) };
      }
      if (await taken(to)) throw new LakarError('CONFLICT', `document ${to} already exists`, { hint: 'choose another name' });
      if (await store.exists(to, true)) throw new LakarError('CONFLICT', `document ${to} already exists in the archive`, { hint: 'choose another name, or delete that archived file first' });
      await writeBackMemoryOnly(from);
      await store.rename(from, to);
      const mem = docs.get(from);
      docs.delete(from);
      if (mem) docs.set(to, mem);
      sessions.retarget(from, to);
      await store.writeName(to, name);
      await keepFolders(`rename ${from}→${to}`, (f) => f.onRenamed(from, to));
      return { slug: to, from, renamed: true };
    });
    if (data.renamed) notify(headers, { kind: 'rename', slug: data.slug, from: data.from });
    return { slug: data.slug, from: data.from };
  };
  app.post<{ Params: { slug: string } }>('/viewer/docs/:slug/rename', async (req, reply) => {
    const from = req.params.slug;
    checkSlug(from);
    roomGuard(from);
    const { name } = parse(RenameBody, req.body, 'send {name}');
    return reply.code(200).send({ ok: true, data: await renameFile(from, name, req.headers) });
  });
  // MCP tool rename_document: no slug → the session's active document.
  app.post('/viewer/documents/rename', async (req, reply) => {
    const session = sessions.require(req.headers[SESSION_HEADER]);
    const body = parse(AgentRenameBody, req.body, 'send {name, slug?}');
    const from = body.slug ?? session.activeSlug;
    if (!from) throw new LakarError('NO_ACTIVE_DOC', 'no active document in this session yet', { hint: 'send a slug from list_documents, or call open_doc first' });
    const { slug } = await renameFile(from, body.name, req.headers);
    return reply.code(200).send({ ok: true, data: { slug, from, name: (await store.readName(slug)) ?? slug } });
  });

  // Duplicate: `<slug>-copy` (or `-copy-2`, …), new document id, rev 0, new history "Duplicated from <slug>".
  app.post<{ Params: { slug: string } }>('/viewer/docs/:slug/duplicate', async (req, reply) => {
    const from = req.params.slug;
    checkSlug(from);
    roomGuard(from);
    const data = await docLocks.run(FILES_LOCK, async () => {
      const slug = await freeSlug(`${from.slice(0, SLUG_MAX - 5).replace(/-+$/, '')}-copy`);
      return lockSlugs([from, slug], async () => {
        const src = docs.get(from) ?? (await peekDocument(store, from));
        if (!src) throw new LakarError('NOT_FOUND', `document ${from} does not exist`, { hint: 'use a slug from GET /viewer/docs' });
        if (await claimed(slug)) throw new LakarError('CONFLICT', `document ${slug} was just created`, { hint: 'try again', retryable: true });
        const copy: LakarDocument = { ...structuredClone(src), id: IdAllocator.forDocument(src).next(), rev: 0 };
        await store.dropOrphanHistory(slug);
        await store.commit(slug, copy, historyEntry(0, `Duplicated from ${from}`));
        const srcName = await store.readName(from);
        if (srcName) await store.writeName(slug, `${srcName} copy`);
        await keepFolders(`duplicate ${from}→${slug}`, (f) => f.onDuplicated(from, slug));
        return { slug, rev: 0 };
      });
    });
    notify(req.headers, { kind: 'duplicate', slug: data.slug, from, rev: data.rev });
    return reply.code(200).send({ ok: true, data });
  });

  // Archive: move to <docs>/archive; the memory copy is dropped and sessions that have it open are cleared.
  app.post<{ Params: { slug: string } }>('/viewer/docs/:slug/archive', async (req, reply) => {
    const { slug } = req.params;
    checkSlug(slug);
    roomGuard(slug);
    await locked([slug], async () => {
      await writeBackMemoryOnly(slug);
      await store.archive(slug);
      docs.delete(slug);
      sessions.retarget(slug, undefined);
      await keepFolders(`archive ${slug}`, (f) => f.onRemoved(slug));
    });
    notify(req.headers, { kind: 'archive', slug });
    return reply.code(200).send({ ok: true, data: { slug } });
  });

  // Unarchive: back to the list; slug already used → CONFLICT.
  app.post<{ Params: { slug: string } }>('/viewer/docs/:slug/unarchive', async (req, reply) => {
    const { slug } = req.params;
    checkSlug(slug);
    roomGuard(slug);
    await locked([slug], async () => {
      if (docs.has(slug)) throw new LakarError('CONFLICT', `document ${slug} already exists`, { hint: 'rename or delete that active document first' });
      await store.unarchive(slug);
      await keepFolders(`unarchive ${slug}`, (f) => f.onRemoved(slug));
    });
    notify(req.headers, { kind: 'unarchive', slug });
    return reply.code(200).send({ ok: true, data: { slug } });
  });

  // Permanent delete (document + history). `?archived=true` deletes from the archive. After the file is gone, the slug's
  // cloud share links are revoked too (best-effort, outside the lock; failure does not fail the delete) → `sharesRevoked`.
  app.delete<{ Params: { slug: string }; Querystring: Record<string, string> }>('/viewer/docs/:slug', async (req, reply) => {
    const { slug } = req.params;
    checkSlug(slug);
    roomGuard(slug);
    const archived = parse(DeleteQuery, req.query ?? {}, 'optional query: archived=true to delete from the archive').archived === 'true';
    await locked([slug], async () => {
      if (archived) {
        await store.remove(slug, true);
        await keepFolders(`delete archive ${slug}`, (f) => f.onRemoved(slug));
        return;
      }
      if (!(await store.exists(slug))) {
        // Document only in memory (file deleted outside): just forget it.
        if (!docs.has(slug)) throw new LakarError('NOT_FOUND', `document ${slug} does not exist`, { hint: 'use a slug from GET /viewer/docs' });
      } else await store.remove(slug);
      docs.delete(slug);
      sessions.retarget(slug, undefined);
      await keepFolders(`delete ${slug}`, (f) => f.onRemoved(slug));
    });
    notify(req.headers, { kind: 'delete', slug, archived });
    // Shares bind to the slug, not the file: deleting an archive while an active document of the same name exists (created
    // outside) must not revoke that active document's link.
    const revoke = revokeShares && !(archived && (await taken(slug)));
    const sharesRevoked = revoke ? await revokeShares(slug).catch(() => 0) : 0;
    return reply.code(200).send({ ok: true, data: { slug, deleted: true, sharesRevoked } });
  });

  // Old version content (snapshot) for preview/Compare; no snapshot → 404.
  app.get<{ Params: { slug: string; rev: string } }>('/viewer/docs/:slug/revs/:rev', async (req, reply) => {
    const { slug } = req.params;
    checkSlug(slug);
    // Room documents have no revision snapshots in the daemon (history belongs to the sync server) → always 404.
    if (rooms?.has(slug)) throw new LakarError('NOT_FOUND', `room document ${slug} has no revision snapshot`, { hint: 'room documents keep no local history; use the current rev' });
    const doc = await readRevision(docs, store, slug, parseRevParam(req.params.rev));
    return reply.code(200).send({ ok: true, data: { doc } });
  });

  // Restore: the content of snapshot `rev` is committed as a new rev (same commit path as execute), under the document
  // lock so it is serialized with agent executes. History "Restored r<rev>" under the viewer session.
  let restoreSeq = 0;
  app.post<{ Params: { slug: string } }>('/viewer/docs/:slug/restore', async (req, reply) => {
    const { slug } = req.params;
    checkSlug(slug);
    roomGuard(slug);
    const { rev, baseRev } = parse(RestoreBody, req.body, 'send {rev, baseRev?} (rev from GET /viewer/docs/:slug/history; baseRev = the latest rev the client saw)');
    const description = `Restored r${rev}`;
    const origin = originOf(req.headers);
    const t0 = Date.now();
    const call: ActivityCall = {
      callId: `restore-${t0.toString(36)}-${++restoreSeq}`,
      session: publicSessionId(VIEWER_CLIENT),
      client: VIEWER_CLIENT,
      tool: 'restore',
      slug,
      description,
      status: 'running',
      startedAt: new Date(t0).toISOString(),
      ...(origin ? { origin } : {}),
    };
    activity?.emit({ type: 'call', call });
    try {
      const data = await docLocks.run(slug, async () => {
        // Document not loaded yet (nobody has opened it): load from disk like open_doc.
        const current = docs.get(slug) ?? (await store.read(slug));
        if (!current) throw new LakarError('NOT_FOUND', `document ${slug} does not exist`, { hint: 'use a slug from GET /viewer/docs' });
        // The client sees a stale version (an agent wrote since) → do not overwrite newer changes.
        if (baseRev !== undefined && current.rev !== baseRev) {
          throw new LakarError('CONFLICT', `document ${slug} has already changed to r${current.rev} (client saw r${baseRev})`, { hint: 'there are newer changes; reload the history and pick the version again' });
        }
        if (rev === current.rev) throw new LakarError('CONFLICT', `r${rev} is already the current version of ${slug}`, { hint: 'pick an older version to restore' });
        const snap = await readRevision(new Map([[slug, current]]), store, slug, rev);
        const next: LakarDocument = { ...structuredClone(snap), id: current.id, rev: current.rev + 1 };
        await store.commit(slug, next, historyEntry(next.rev, description, 'restore'));
        docs.set(slug, next);
        return { slug, rev: next.rev, restoredFrom: rev };
      });
      activity?.emit({ type: 'call', call: { ...call, status: 'done', durationMs: Date.now() - t0, rev: data.rev } });
      return reply.code(200).send({ ok: true, data });
    } catch (e) {
      const err = e instanceof LakarError ? { code: e.code, message: e.message } : { code: 'EXEC_ERROR', message: errorMessage(e) };
      activity?.emit({ type: 'call', call: { ...call, status: 'error', durationMs: Date.now() - t0, error: err } });
      throw e;
    }
  });

  // Named versions (spec-viewer-named-versions): POST marks a rev with a label (default current rev; same rev
  // = rename), DELETE removes it. Snapshots of tagged revs are pinned against DocStore retention.
  app.post<{ Params: { slug: string } }>('/viewer/docs/:slug/versions', async (req, reply) => {
    const { slug } = req.params;
    checkSlug(slug);
    const { name, description, rev } = parse(VersionBody, req.body, VERSION_HINT);
    const doc = docs.get(slug) ?? (await peekDocument(store, slug));
    if (!doc) throw notFound(`document ${slug} does not exist`, 'use a slug from GET /viewer/docs');
    const target = rev ?? doc.rev;
    if (target > doc.rev) {
      throw new LakarError('SCHEMA_INVALID', `rev ${target} does not exist yet (current rev ${doc.rev})`, { hint: 'a tag can only stick to an existing rev' });
    }
    const tag = await docLocks.run(slug, () => store.addVersionTag(slug, target, name, description || undefined));
    return reply.code(200).send({ ok: true, data: tag });
  });

  app.delete<{ Params: { slug: string; rev: string } }>('/viewer/docs/:slug/versions/:rev', async (req, reply) => {
    const { slug } = req.params;
    checkSlug(slug);
    const rev = parseRevParam(req.params.rev);
    const removed = await docLocks.run(slug, () => store.removeVersionTag(slug, rev));
    if (!removed) throw notFound(`no named version at rev ${rev} of document ${slug}`, 'use a tagged rev from GET /viewer/docs/:slug/history (field label)');
    return reply.code(200).send({ ok: true, data: { rev, deleted: true } });
  });

  // Image upload (Image… in the viewer): raw bytes (application/octet-stream or image/*), max 20 MB. The type is
  // detected from magic bytes (`rasterType` via `writeAsset`), not from content-type. The parser and byte limit
  // apply only within this plugin scope, so other JSON routes are unchanged.
  if (dataDir !== undefined) {
    const notImage = () =>
      new LakarError('SCHEMA_INVALID', 'file is not a PNG, JPEG, WebP or GIF image', { hint: 'choose a png/jpeg/webp/gif file (max 20 MB)' });
    void app.register(async (scope) => {
      const raw = (_req: unknown, body: Buffer, done: (err: Error | null, body?: Buffer) => void) => done(null, body);
      scope.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: ASSET_UPLOAD_MAX }, raw);
      scope.addContentTypeParser(/^image\//, { parseAs: 'buffer', bodyLimit: ASSET_UPLOAD_MAX }, raw);
      scope.post(
        '/viewer/assets',
        {
          bodyLimit: ASSET_UPLOAD_MAX,
          // Body over the limit → 413 (the global handler maps other 4xx to 400); other errors go to the parent handler.
          errorHandler: (err, _req, reply) => {
            if ((err as { statusCode?: number }).statusCode === 413) {
              return reply.code(413).send({
                ok: false,
                error: { code: 'SCHEMA_INVALID', message: 'image exceeds 20 MB', hint: 'shrink the image and upload it again (max 20 MB)', retryable: false },
              });
            }
            throw err;
          },
        },
        async (req, reply) => {
          const body = req.body;
          if (!Buffer.isBuffer(body) || body.length === 0) throw notImage();
          const size = imageSize(body);
          if (!size) throw notImage();
          let saved;
          try {
            saved = await writeAsset(dataDir, body);
          } catch (e) {
            if (e instanceof Error && /raster/.test(e.message)) throw notImage();
            throw e;
          }
          return reply.code(200).send({ ok: true, data: { assetId: saved.sha, mime: saved.mime, width: size.width, height: size.height } });
        },
      );
    });
  }

  if (folders) {
    const folderId = (raw: string): string => {
      if (!FOLDER_ID_PATTERN.test(raw)) throw new LakarError('NOT_FOUND', `folder ${raw} does not exist`, { hint: 'use an id from GET /viewer/folders' });
      return raw;
    };

    // Folder list (in name order) + membership of existing active slugs (memory or disk).
    app.get('/viewer/folders', async (_req, reply) => {
      const data = await folders.list(taken);
      return reply.code(200).send({ ok: true, data });
    });

    // Create folder: name trimmed to 1–60, unique case-insensitively (clash → CONFLICT).
    app.post('/viewer/folders', async (req, reply) => {
      const { name } = parse(FolderNameBody, req.body, 'send {name} (1–60 characters)');
      const folder = await folders.create(name);
      notify(req.headers, { kind: 'folders' });
      return reply.code(200).send({ ok: true, data: { folder } });
    });

    // Rename folder: the id (and viewer URL) stays.
    app.post<{ Params: { id: string } }>('/viewer/folders/:id/rename', async (req, reply) => {
      const id = folderId(req.params.id);
      const { name } = parse(FolderNameBody, req.body, 'send {name} (1–60 characters)');
      const folder = await folders.rename(id, name);
      notify(req.headers, { kind: 'folders' });
      return reply.code(200).send({ ok: true, data: { folder } });
    });

    // Delete folder: its files go back to the root, no file is deleted.
    app.delete<{ Params: { id: string } }>('/viewer/folders/:id', async (req, reply) => {
      const id = folderId(req.params.id);
      const moved: string[] = [];
      for (const slug of await folders.remove(id)) if (await taken(slug)) moved.push(slug);
      notify(req.headers, { kind: 'folders' });
      return reply.code(200).send({ ok: true, data: { id, deleted: true, moved } });
    });

    // Move a file to a folder (`folder:null` = root). Holds the slug lock so it does not interleave with rename/archive/delete.
    app.post('/viewer/folders/move', async (req, reply) => {
      const { slug, folder } = parse(MoveBody, req.body, 'send {slug, folder: id | null}');
      checkSlug(slug);
      const target = folder === null ? null : folderId(folder);
      await locked([slug], async () => {
        await mustExist(slug);
        await folders.move(slug, target);
      });
      notify(req.headers, { kind: 'folders', slug });
      return reply.code(200).send({ ok: true, data: { slug, folder: target } });
    });

    // MCP tools (spec-mcp-file-tools): session required, folders are referred to by name (case-insensitive) or id.
    const resolveFolder = async (ref: string): Promise<Folder> => {
      const { folders: all } = await folders.list(async () => false);
      const key = ref.trim().toLowerCase();
      const hit = all.find((f) => f.id === ref) ?? all.find((f) => f.name.toLowerCase() === key);
      if (hit) return hit;
      const names = all.slice(0, 20).map((f) => JSON.stringify(f.name)).join(', ');
      throw new LakarError('NOT_FOUND', `folder ${JSON.stringify(ref)} does not exist`, { hint: `${names ? `existing folders: ${names}` : 'no folders yet'}; create one with create_folder` });
    };

    // create_folder: an existing name returns that folder (created:false), so it is safe to repeat.
    app.post('/viewer/documents/folders', async (req, reply) => {
      sessions.require(req.headers[SESSION_HEADER]);
      const { name } = parse(FolderNameBody, req.body, 'send {name} (1–60 characters)');
      const { folder, created } = await folders.ensure(name);
      if (created) notify(req.headers, { kind: 'folders' });
      return reply.code(200).send({ ok: true, data: { folder: { id: folder.id, name: folder.name }, created } });
    });

    // rename_folder: the folder content stays.
    app.post('/viewer/documents/folders/rename', async (req, reply) => {
      sessions.require(req.headers[SESSION_HEADER]);
      const body = parse(AgentFolderRenameBody, req.body, 'send {folder: name | id, name}');
      const before = await resolveFolder(body.folder);
      const folder = await folders.rename(before.id, body.name);
      if (folder.name !== before.name) notify(req.headers, { kind: 'folders' });
      return reply.code(200).send({ ok: true, data: { folder: { id: folder.id, name: folder.name }, from: before.name } });
    });

    // move_documents: all or nothing; one missing slug → nothing is moved.
    app.post('/viewer/documents/move', async (req, reply) => {
      sessions.require(req.headers[SESSION_HEADER]);
      const body = parse(AgentMoveBody, req.body, `send {slugs: [1–${MOVE_MAX} slugs], folder: name | id | null}`);
      const slugs = [...new Set(body.slugs)];
      slugs.forEach(checkSlug);
      const folder = body.folder === null ? null : await resolveFolder(body.folder);
      await locked(slugs, async () => {
        const missing: string[] = [];
        for (const slug of slugs) if (!(await taken(slug))) missing.push(slug);
        if (missing.length) throw new LakarError('NOT_FOUND', `documents do not exist: ${missing.join(', ')}; no file was moved`, { hint: 'use slugs from list_documents' });
        await folders.moveAll(slugs, folder?.id ?? null);
      });
      notify(req.headers, { kind: 'folders' });
      return reply.code(200).send({ ok: true, data: { slugs, folder: folder && { id: folder.id, name: folder.name } } });
    });
  }

  // Archive list: same shape as GET /viewer/docs, sorted by last change.
  app.get('/viewer/archive', async (_req, reply) => {
    const out: ViewerDocSummary[] = [];
    for (const { slug, mtimeMs } of await store.listArchive()) {
      try {
        const doc = await peekDocument(store, slug, true);
        if (doc) {
          const name = await store.readName(slug, true);
          out.push({ ...summarize(slug, doc, mtimeMs), ...(name ? { name } : {}) });
        }
      } catch (e) {
        log(`lakard: archive skipping ${slug}.lakar.json: ${errorMessage(e)}`);
      }
    }
    out.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : a.slug.localeCompare(b.slug)));
    return reply.code(200).send({ ok: true, data: { docs: out } });
  });

  /**
   * A local file was just moved to a room (Share): the local copy is archived (can be restored from Archive),
   * agent sessions pinned to the file move to the room, and folder membership is inherited by the room slug.
   * Best-effort — Share already succeeded, so a failure here is only logged.
   */
  const moveToRoom = async (slug: string, roomSlug: string, rev?: number): Promise<boolean> => {
    let changed = false;
    try {
      if (!(await docLocks.run(FILES_LOCK, () => lockSlugs([slug], async () => {
        if (!docs.has(slug) && !(await store.exists(slug))) return false;
        if (rev !== undefined && (docs.get(slug) ?? (await peekDocument(store, slug)))?.rev !== rev) {
          changed = true;
          return false;
        }
        await writeBackMemoryOnly(slug);
        await store.archive(slug);
        docs.delete(slug);
        sessions.retarget(slug, roomSlug);
        await keepFolders(`share ${slug}`, (f) => f.onRenamed(slug, roomSlug));
        return true;
      })))) return !changed;
    } catch (e) {
      log(`lakard: failed to archive ${slug} after moving it to a room: ${errorMessage(e)}`);
      return true;
    }
    const change: DocChange = { kind: 'archive', slug };
    onChange?.(change);
    activity?.change(change);
    return true;
  };

  return { moveToRoom, folderState: async () => (folders ? folders.list(taken) : { folders: [], membership: {} }) };
}
