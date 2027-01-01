// Live collaboration share (Figma-style Share button): a local file is moved into a `@lakar/sync` room (the local copy
// is archived through `onShared`) and
// invite links are shared with edit or view access. A room has two capability tokens from the sync server:
// `token` (edit) and `viewToken` (view only) — `POST {sync}/api/rooms` with the sign-in session as Bearer
// (or `LAKAR_CLOUD_KEY`, same as share snapshots). Routes under `/viewer/*` → Origin guard automatically.
import type { FastifyInstance } from 'fastify';
import { chmod, mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { LakarError, SLUG_PATTERN, errorMessage, type LakarDocument } from '@lakar/schema';
import { z } from 'zod';
import { notFound } from './errors.js';
import type { ActivityBus } from './events.js';
import { normalizeRoomServer } from './room-client.js';
import type { RoomRegistry } from './rooms.js';
import { ROOM_SLUG_PREFIX } from './rooms.js';
import { cloudAuth, cloudBase, type SessionStore } from './session.js';
import type { DocStore } from './store.js';
import { peekDocument } from './viewer.js';

/** Timeout for calls to the sync server (create sends the full document). */
const SYNC_TIMEOUT_MS = 30_000;
/** Sidecar of room tokens already created whose join has not finished (so retries do not pile up orphan rooms). */
const PENDING_ROOMS_FILE = 'room-creates.json';

/**
 * HTTP base URL of the sync server without a trailing slash. `LAKAR_SYNC_URL` if set (`off`/`none`/`false`
 * disables); otherwise derived from the cloud: host `api.<domain>` → `sync.<domain>` (official deploy
 * layout). Cloud off or another host without `LAKAR_SYNC_URL` → undefined (collaboration unavailable).
 * Only for CREATING rooms; already joined rooms always use their own `entry.server`.
 */
export function syncBase(env: NodeJS.ProcessEnv): string | undefined {
  const raw = env.LAKAR_SYNC_URL;
  if (raw !== undefined) {
    const v = raw.trim().replace(/\/+$/, '');
    if (!v || /^(off|none|false|disabled)$/i.test(v)) return undefined;
    return v.replace(/^ws(s?):\/\//i, 'http$1://');
  }
  const cloud = cloudBase(env);
  if (!cloud) return undefined;
  try {
    const u = new URL(cloud);
    if (!u.hostname.startsWith('api.')) return undefined;
    u.hostname = `sync.${u.hostname.slice(4)}`;
    return u.origin;
  } catch {
    return undefined;
  }
}

/** Credentials and network for `syncCall`. */
export type SyncCallOptions = { session?: SessionStore; activity?: ActivityBus; env?: NodeJS.ProcessEnv; fetchFn?: typeof fetch };

/** HTTP(S) origin of the sync REST API from the WS(S) origin stored in the room registry. */
export const httpBaseOf = (server: string): string => server.replace(/^ws(s?):\/\//i, 'http$1://');

/** Limit of retries for a file that keeps changing while being uploaded. */
export const MOVE_ATTEMPTS = 3;
export const stillChanging = (slug: string) =>
  new LakarError('CONFLICT', `${slug} kept changing while being moved; the local file was not touched`, { hint: 'wait for the agent or other window to finish changing it, then try again', retryable: true });

const syncMissing = () =>
  new LakarError('NOT_SUPPORTED', 'no sync server is configured for live collaboration', {
    hint: 'set LAKAR_SYNC_URL in lakard to a sync server (e.g. https://sync.lakar.dev), then try again',
  });

export type RoomShareOptions = {
  docs: ReadonlyMap<string, LakarDocument>;
  store: DocStore;
  rooms: RoomRegistry;
  session?: SessionStore;
  activity?: ActivityBus;
  /** Daemon data directory for the create recovery sidecar (default: parent of `store.docsDir`). */
  dataDir?: string;
  /** Explicit sidecar path (tests only). */
  stateFile?: string;
  /** Configuration source (default `process.env`); for tests. */
  env?: NodeJS.ProcessEnv;
  /** Fetch to the sync server (default global `fetch`); for tests. */
  fetchFn?: typeof fetch;
  /**
   * Called after local file `slug` was moved to room `roomSlug` (join succeeded). The server uses it
   * to archive the local copy so the file list has no duplicate. Must not throw. `false` = the file changed since
   * revision `rev` was uploaded and was not archived; room creation is repeated with the latest content.
   */
  onShared?: (slug: string, roomSlug: string, rev?: number) => Promise<boolean>;
};

/** Room links for the Share dialog: a token per access level this client may share. */
export type RoomShareInfo = {
  slug: string;
  /** Sync server origin (ws/wss) — used by invite link `#/join?server=…&token=…`. */
  server: string;
  /** This client's access in the room. */
  access: 'edit' | 'view';
  /** Edit token (only if this client has edit access). */
  editToken?: string;
  /** View-only token (known if the room was created here, this client is the owner, or it joined through a view link). */
  viewToken?: string;
  /** Team file: opened through membership, so there is no token to share. */
  team?: { id: string; name: string };
};

/** `base` is the configured sync server, the only one that may receive account credentials. */
const isOwnSync = (base: string, env: NodeJS.ProcessEnv): boolean => {
  const own = syncBase(env);
  try {
    return own !== undefined && normalizeRoomServer(own) === normalizeRoomServer(base);
  } catch {
    return false;
  }
};

/**
 * JSON call to the sync server; errors are mapped to LakarError (the daemon does not die). Cloud credentials only go to the
 * configured sync server: a room from someone else's link can be on any server, and that server must not
 * receive the account session or end it with a 401 answer.
 */
export async function syncCall(
  opts: SyncCallOptions,
  base: string,
  path: string,
  init: { method: 'GET' | 'POST' | 'PATCH' | 'DELETE'; body?: string },
): Promise<{ status: number; data: Record<string, unknown> | undefined; code?: string; message?: string; hint?: string }> {
  const env = opts.env ?? process.env;
  const fetchFn = opts.fetchFn ?? fetch;
  const { authorization, session: used } = isOwnSync(base, env) ? await cloudAuth(opts.session, env) : { authorization: undefined, session: undefined };
  let res: Response;
  try {
    res = await fetchFn(`${base}${path}`, {
      method: init.method,
      headers: { ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}), ...(authorization ? { authorization } : {}) },
      ...(init.body !== undefined ? { body: init.body } : {}),
      signal: AbortSignal.timeout(SYNC_TIMEOUT_MS),
    });
  } catch (e) {
    const timeout = e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError');
    throw new LakarError('EXEC_ERROR', timeout ? `sync server ${base} did not respond within ${SYNC_TIMEOUT_MS / 1000} seconds` : `sync server ${base} cannot be reached: ${errorMessage(e)}`, {
      hint: 'check the connection and LAKAR_SYNC_URL, then try again',
      retryable: true,
    });
  }
  let payload: { ok?: boolean; data?: Record<string, unknown>; error?: { code?: string; message?: string; hint?: string } };
  try {
    payload = (await res.json()) as typeof payload;
  } catch {
    payload = {};
  }
  // Stale session (expired/revoked): clear it and notify the viewer, same as share snapshots.
  if (res.status === 401 && used) {
    await opts.session?.clear().catch(() => {});
    opts.activity?.auth({ signedIn: false, reason: 'expired' });
  }
  return {
    status: res.status,
    data: res.ok && payload.ok === true ? payload.data : undefined,
    ...(payload.error?.code !== undefined ? { code: payload.error.code } : {}),
    ...(payload.error?.message !== undefined ? { message: payload.error.message } : {}),
    ...(payload.error?.hint !== undefined ? { hint: payload.error.hint } : {}),
  };
}

const CreateBody = z.object({ slug: z.string().min(1) }).strict();

/** Room token already created on the server whose local join has not succeeded yet. */
type PendingCreate = {
  /** Source local document slug (not the `room-*` room slug). */
  slug: string;
  /** HTTP origin of the sync server where the room was created. */
  server: string;
  token: string;
  viewToken?: string;
  /** Room title as is, from the file display name. */
  title: string;
  createdAt: string;
  /** Uploaded local document revision; absent in old sidecars. */
  rev?: number;
};

const isPendingCreate = (v: unknown): v is PendingCreate => {
  const p = v as PendingCreate;
  return (
    typeof p === 'object' &&
    p !== null &&
    typeof p.slug === 'string' &&
    typeof p.server === 'string' &&
    typeof p.token === 'string' &&
    typeof p.title === 'string' &&
    typeof p.createdAt === 'string' &&
    (p.viewToken === undefined || typeof p.viewToken === 'string') &&
    (p.rev === undefined || typeof p.rev === 'number')
  );
};

/** Read the create recovery sidecar; missing/broken file → nothing pending (never fail a create). */
async function readPendingCreates(file: string): Promise<PendingCreate[]> {
  try {
    const v = JSON.parse(await readFile(file, 'utf8')) as { pending?: unknown };
    return Array.isArray(v.pending) ? v.pending.filter(isPendingCreate) : [];
  } catch {
    return [];
  }
}

/** Write the sidecar atomically with mode 0600 (tmp → fsync → rename); it holds bearer capability tokens. */
async function writePendingCreates(file: string, pending: readonly PendingCreate[]): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  const h = await open(tmp, 'w');
  try {
    await h.writeFile(`${JSON.stringify({ version: 1, pending }, null, 2)}\n`, 'utf8');
    await h.sync();
  } finally {
    await h.close();
  }
  await chmod(tmp, 0o600);
  try {
    await rename(tmp, file);
  } catch (e) {
    await rm(tmp, { force: true }).catch(() => {});
    throw e;
  }
}

/**
 * `POST /viewer/rooms/create {slug}` → create a room from local document `slug` on the sync server, join with the edit token,
 *   and return {@link RoomShareInfo} for the new room slug. The local document content is not changed; `onShared` (server)
 *   archives it so the file shows only once — as a room.
 * `GET /viewer/rooms/:slug/share` → links of the joined room (edit/view tokens that may be shared).
 */
export function registerRoomShareRoutes(app: FastifyInstance, opts: RoomShareOptions): void {
  const env = () => opts.env ?? process.env;
  /** viewToken of rooms created through this daemon (key: edit token) — the owner need not ask the server again. */
  const viewTokens = new Map<string, string>();
  /** Creates in progress per (server, local slug) — repeated clicks/concurrent retries use the same promise. */
  const creating = new Map<string, Promise<RoomShareInfo>>();
  const stateFile = opts.stateFile ?? join(opts.dataDir ?? dirname(opts.store.docsDir), PENDING_ROOMS_FILE);
  /** Serialized read-modify-write of the pending sidecar (creates for other files may run together without overwriting each other). */
  let stateChain: Promise<void> = Promise.resolve();
  const updatePending = async <T>(mutate: (list: PendingCreate[]) => { list: PendingCreate[]; out: T }): Promise<T> => {
    const run = stateChain.then(async () => {
      const current = await readPendingCreates(stateFile);
      const r = mutate(current);
      if (r.list !== current) await writePendingCreates(stateFile, r.list);
      return r.out;
    });
    stateChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };
  const findPending = (server: string, slug: string) => updatePending((list) => ({ list, out: list.find((p) => p.server === server && p.slug === slug) }));
  const putPending = (pending: PendingCreate) =>
    updatePending((list) => ({ list: [...list.filter((p) => !(p.server === pending.server && p.slug === pending.slug)), pending], out: undefined }));
  /** Removing a pending entry after a successful join/archive is best-effort: a stale token is idempotent for the same join. */
  const dropPending = (server: string, slug: string) =>
    updatePending((list) => ({ list: list.filter((p) => !(p.server === server && p.slug === slug)), out: undefined })).catch(() => {});

  /** Archive an empty room whose join failed (the sync API provides DELETE). Success/404 → pending entry is cleared too. */
  const archivePending = async (pending: PendingCreate): Promise<boolean> => {
    const r = await syncCall(opts, pending.server, `/api/rooms/${encodeURIComponent(pending.token)}`, { method: 'DELETE' }).catch(() => undefined);
    if (r?.status !== 200 && r?.status !== 404) return false;
    await dropPending(pending.server, pending.slug);
    return true;
  };

  /**
   * Join the token from create and shape the dialog response. Pending is cleared only after the join is really registered.
   * `undefined` = the local file changed since upload: the stale room is abandoned and archived, the caller repeats.
   */
  const finishCreate = async (pending: PendingCreate): Promise<RoomShareInfo | undefined> => {
    if (pending.viewToken) viewTokens.set(pending.token, pending.viewToken);
    const joined = await opts.rooms.join(pending.server, pending.token, undefined, pending.title);
    if (pending.viewToken) opts.rooms.setViewToken(joined.slug, pending.viewToken);
    if ((await opts.onShared?.(pending.slug, joined.slug, pending.rev).catch(() => true)) === false) {
      opts.rooms.leave(joined.slug);
      viewTokens.delete(pending.token);
      if (!(await archivePending(pending))) await dropPending(pending.server, pending.slug);
      return undefined;
    }
    await dropPending(pending.server, pending.slug);
    const entry = opts.rooms.get(joined.slug);
    return { slug: joined.slug, server: entry?.server ?? pending.server.replace(/^http(s?):\/\//i, 'ws$1://'), access: 'edit', editToken: pending.token, ...(pending.viewToken ? { viewToken: pending.viewToken } : {}) };
  };

  /** Create a new room or recover the pending token for this (server, slug). */
  const createOnce = async (slug: string, base: string, doc: LakarDocument): Promise<RoomShareInfo | undefined> => {
    // The case-sensitive display name is the room title; the kebab-case slug is only a fallback for old files without a sidecar.
    const title = (await opts.store.readName(slug)) ?? slug;
    const existing = await findPending(base, slug);
    if (existing) {
      try {
        return await finishCreate(existing);
      } catch (e) {
        // The pending token is still used for a retry if the room cannot be archived yet (e.g. network down); if
        // archive/404 succeeds, no empty room is left and this attempt goes on to create a new room.
        if (!(await archivePending(existing))) throw e;
      }
    }
    const r = await syncCall(opts, base, '/api/rooms', { method: 'POST', body: JSON.stringify({ title, doc }) });
    const token = typeof r.data?.token === 'string' ? r.data.token : undefined;
    const viewToken = typeof r.data?.viewToken === 'string' ? r.data.viewToken : undefined;
    if (!token) {
      // Same pattern as share snapshots: EXPORT_FAILED + "sign in" hint → the viewer shows the sign-in CTA.
      if (r.status === 401) throw new LakarError('EXPORT_FAILED', 'sync server rejected room creation: sign in to Lakar Cloud is required', { hint: 'sign in from Settings → Connections, then try again' });
      throw new LakarError(r.status >= 500 ? 'EXEC_ERROR' : 'EXPORT_FAILED', `sync server menolak pembuatan room: ${r.message ?? `HTTP ${r.status}`}`, {
        hint: r.hint ?? 'check the sync server version, then try again',
        retryable: r.status >= 500,
      });
    }
    const pending: PendingCreate = { slug, server: base, token, ...(viewToken ? { viewToken } : {}), title, createdAt: new Date().toISOString(), rev: doc.rev };
    try {
      // Token saved BEFORE join: a crash/timeout here no longer leaves an untracked orphan — a retry uses this token.
      await putPending(pending);
    } catch (e) {
      // The room already exists but cannot be tracked locally: the best compensation is to archive it.
      await syncCall(opts, base, `/api/rooms/${encodeURIComponent(token)}`, { method: 'DELETE' }).catch(() => undefined);
      throw new LakarError('EXEC_ERROR', `failed to save the room token before joining: ${errorMessage(e)}`, {
        hint: 'check write permission of the lakard data directory, then try again; the empty room was archived if the server allowed it',
        retryable: true,
      });
    }
    try {
      return await finishCreate(pending);
    } catch (e) {
      // Join failure compensation: the token was never shown to the user, so the empty room may be archived.
      // If DELETE fails too (server/network down), pending stays and a retry uses the same token.
      await archivePending(pending);
      throw e;
    }
  };

  const createRoom = async (slug: string, base: string): Promise<RoomShareInfo> => {
    for (let n = 0; n < MOVE_ATTEMPTS; n++) {
      const doc = opts.docs.get(slug) ?? (await peekDocument(opts.store, slug));
      if (!doc) throw notFound(`document ${slug} does not exist`, 'use a slug from GET /viewer/docs');
      const info = await createOnce(slug, base, doc);
      if (info) return info;
    }
    throw stillChanging(slug);
  };

  app.post('/viewer/rooms/create', async (req, reply) => {
    const parsed = CreateBody.safeParse(req.body);
    if (!parsed.success) throw new LakarError('SCHEMA_INVALID', parsed.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '), { hint: 'send {slug} of a local document' });
    const { slug } = parsed.data;
    if (!SLUG_PATTERN.test(slug)) throw notFound(`document ${slug} does not exist`, 'use a slug from GET /viewer/docs');
    if (opts.rooms.has(slug)) throw new LakarError('CONFLICT', `${slug} is already a shared room`, { hint: 'get its links with GET /viewer/rooms/:slug/share' });
    const base = syncBase(env());
    if (!base) throw syncMissing();
    const key = `${base}\n${slug}`;
    let pending = creating.get(key);
    if (!pending) {
      pending = createRoom(slug, base).finally(() => creating.delete(key));
      creating.set(key, pending);
    }
    const info = await pending;
    return reply.code(200).send({ ok: true, data: info });
  });

  app.get('/viewer/rooms/:slug/share', async (req, reply) => {
    const { slug } = req.params as { slug: string };
    if (!slug.startsWith(ROOM_SLUG_PREFIX) || !SLUG_PATTERN.test(slug)) throw notFound(`room ${slug} does not exist`, 'create a room first with POST /viewer/rooms/create');
    const entry = opts.rooms.get(slug);
    if (!entry) throw notFound(`room ${slug} is not joined`, 'join with POST /viewer/rooms/join');
    const { token } = entry.client;
    const access = entry.client.access ?? 'view';
    if (entry.team) return reply.code(200).send({ ok: true, data: { slug, server: entry.server, access, team: { id: entry.team.id, name: entry.team.name } } satisfies RoomShareInfo });
    if (access === 'view') return reply.code(200).send({ ok: true, data: { slug, server: entry.server, access, viewToken: token } satisfies RoomShareInfo });
    let viewToken = viewTokens.get(token) ?? entry.viewToken;
    // The owner (or admin key) may read the room meta that carries viewToken; other editors can only
    // share the edit link they hold — 401/403/404 here is not an error for the dialog.
    // IMPORTANT: the HTTP base is always the joined room's server. Do not use syncBase(env) here — a daemon that
    // joined a self-hosted server while the default cloud config is active must not send capability tokens
    // in the URL path to the wrong host.
    const base = httpBaseOf(entry.server);
    if (!viewToken) {
      const meta = await syncCall(opts, base, `/api/rooms/${encodeURIComponent(token)}`, { method: 'GET' }).catch(() => undefined);
      const v = meta?.data?.viewToken;
      if (typeof v === 'string' && v) {
        viewToken = v;
        viewTokens.set(token, v);
      }
    }
    if (viewToken) opts.rooms.setViewToken(slug, viewToken);
    return reply.code(200).send({ ok: true, data: { slug, server: entry.server, access, editToken: token, ...(viewToken ? { viewToken } : {}) } satisfies RoomShareInfo });
  });
}
