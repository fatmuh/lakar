// `@lakar/sync` room bridge inside lakard (spec-collab-cloud story 5): `RoomRegistry` holds a
// `RoomClient` per joined room and maps it to slug `room-<token6>` so every
// viewer/agent route runs on the local replica — read from the replica, write as ops to the room
// sequencer. Room documents live only in memory (never enter DocStore); `leave` closes the
// connection and drops the entry.
//
// Client events are forwarded to `ActivityBus` (`change` event for a new rev, `peers`/`presence`
// for peer chips and cursors in the viewer) — the same `/viewer/events` stream, no new EventSource.
import type { FastifyReply } from 'fastify';
import { chmod, mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import { LakarError, SLUG_PATTERN, type LakarDocument } from '@lakar/schema';
import { z } from 'zod';
import type { DocTransport, DocTransportOptions } from './doc-transport.js';
import { STATUS } from './errors.js';
import type { ActivityBus } from './events.js';
import type { RoomAssets, Unshared } from './room-assets.js';
import { normalizeRoomServer, RoomClient, type RoomClientOptions, type RoomPeer } from './room-client.js';

/** Slug prefix of room documents — the dispatch discriminator from local documents across all routes. */
export const ROOM_SLUG_PREFIX = 'room-';

/** Owning team of a room file (spec-teams): access comes from the membership of account `userId`, not from its token. */
export type RoomTeam = { id: string; name: string; /** Account that opened this file on this device. */ userId: string };

/** Registered room entry. */
export type RoomEntry = {
  slug: string;
  server: string;
  client: RoomClient;
  /** Document-level transport (`DocTransport` over the replica) — agent routes are delegated here. */
  transport: DocTransport;
  joinedAt: string;
  /** Last replica change (updated by the onDoc hook) — `updatedAt` in the document list. */
  updatedAt: string;
  /** Room title known at create time on this daemon (the WS protocol does not yet carry a title to other joiners). */
  title?: string;
  /**
   * View token of this room if the daemon knows it (owner: from create/meta). Opening your own
   * "can view" link and joining it returns this entry, not a second room file.
   */
  viewToken?: string;
  /** Team file: the connection carries the account session, and the entry is released once access is revoked or the account signs out. */
  team?: RoomTeam;
};

/** Summary of one room for `GET /viewer/docs` and `/viewer/documents` (fields `remote`/`server`/`peers` additive). */
export type RoomSummary = {
  slug: string;
  name: string;
  rev: number;
  updatedAt: string;
  remote: true;
  server: string;
  peers: number;
  connected: boolean;
  team?: { id: string; name: string };
};

export type RoomJoinResult = { slug: string; server: string; name: string; rev: number; peers: number; connected: boolean };

export type RoomRegistryOptions = {
  /** Activity bus for `change`/`peers`/`presence` events (optional; tests without UI may omit it). */
  activity?: ActivityBus;
  /** Options passed on to `DocTransport` (daemon icon catalog). */
  transport?: DocTransportOptions;
  /** Our peer name in the room (default 'Lakar'). */
  name?: string;
  /** Dynamic peer name (e.g. the signed-in cloud account); used when join carries no `name`, before `name`. */
  peerName?: () => Promise<string | undefined>;
  /** Reported peer kind (default 'human'). */
  kind?: 'human' | 'agent';
  /** `DocTransport` session client name (default 'lakar-viewer'). */
  client?: string;
  /** Extra `RoomClient` options (reconnect/sendDelay test hooks). */
  clientOptions?: RoomClientOptions;
  /** Touched boards diff between replicas (default: `touchedBoards` + resolveDocument; tests may skip it). */
  touched?: (prev: LakarDocument, next: LakarDocument) => string[];
  /**
   * Slug claimed outside the registry (local document in memory/disk/archive). Used by `#freeSlug` in both directions:
   * join must not attach a `room-*` slug on top of an existing local file.
   */
  claimed?: (slug: string) => boolean | Promise<boolean>;
  /** Called after a successful `leave` (the registry owner releases session pins/focus/selection). */
  onLeave?: (slug: string) => void;
  /**
   * Room membership sidecar (`<dataDir>/rooms.json`, mode 0600 — it holds capability tokens). A successful join
   * adds an entry, `leave` removes it, and `restore()` rejoins all of them when the daemon starts —
   * without it, a file moved into a room would disappear from the list every time the app closes.
   */
  stateFile?: string;
  /**
   * `Authorization` header for team rooms on `server` (normalized ws/wss). Must be undefined for any server other than the
   * configured sync server: the account session must not reach a server from someone else's link.
   */
  teamAuthorization?: (server: string) => Promise<string | undefined>;
  /** Id of the signed-in account; team rooms of another account are not rejoined at start. */
  accountId?: () => Promise<string | undefined>;
  /** Sync of shared file images (spec-room-assets); without it images stay on each device. */
  assets?: Pick<RoomAssets, 'docChanged' | 'peersChanged' | 'beforeSend' | 'unshared' | 'close'>;
  /** Warning log (default console.warn). */
  log?: (message: string) => void;
};

/** One room remembered across daemon restarts. */
type SavedRoom = { server: string; token: string; title?: string; viewToken?: string; team?: RoomTeam };

const isRoomTeam = (v: unknown): v is RoomTeam => {
  const t = v as RoomTeam;
  return typeof t === 'object' && t !== null && typeof t.id === 'string' && typeof t.name === 'string' && typeof t.userId === 'string';
};

const isSavedRoom = (v: unknown): v is SavedRoom => {
  const r = v as SavedRoom;
  return typeof r === 'object' && r !== null && typeof r.server === 'string' && typeof r.token === 'string' && (r.title === undefined || typeof r.title === 'string') && (r.viewToken === undefined || typeof r.viewToken === 'string') && (r.team === undefined || isRoomTeam(r.team));
};

/** Read the room sidecar; missing/broken file → empty (never fails daemon start). */
async function readSavedRooms(file: string): Promise<SavedRoom[]> {
  try {
    const v = JSON.parse(await readFile(file, 'utf8')) as { rooms?: unknown };
    return Array.isArray(v.rooms) ? v.rooms.filter(isSavedRoom) : [];
  } catch {
    return [];
  }
}

/** Write the sidecar atomically with mode 0600 (tmp → fsync → rename). */
async function writeSavedRooms(file: string, rooms: readonly SavedRoom[]): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  const h = await open(tmp, 'w');
  try {
    await h.writeFile(`${JSON.stringify({ version: 1, rooms }, null, 2)}\n`, 'utf8');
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

/** Join error codes meaning the room can never be joined again (token revoked/room archived). */
const GONE_CODES = new Set(['FORBIDDEN', 'NOT_FOUND', 'SCHEMA_INVALID']);

/** Wait for the first welcome at join (unresponsive server → EXEC_ERROR, not a hang). */
export const ROOM_JOIN_TIMEOUT_MS = 15_000;

/** First 6 characters of a token → safe slug piece (lowercase letters/digits/hyphens). */
const tokenSlug = (token: string): string => {
  const s = token
    .slice(0, 6)
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '')
    .replace(/^-+|-+$/g, '');
  return s || 'x';
};

/**
 * Map of `room-*` slug → active room. `doc(slug)` returns the latest replica (used by `docOf` in
 * read routes); `get(slug)` for write delegation through `transport`/`commitOps`.
 */
export class RoomRegistry {
  readonly #opts: RoomRegistryOptions;
  readonly #rooms = new Map<string, RoomEntry>();
  /** Join in progress per (server, token) — concurrent joins of the same room use the same result. */
  readonly #joining = new Map<string, Promise<RoomJoinResult>>();
  /** Team file connections not yet registered; `leaveTeams` marks them stale so they are not registered after access ends. */
  readonly #teamJoins = new Set<{ team: RoomTeam; stale: boolean }>();
  /** `close()` has been called: a join that finishes late must not register a leaked room. */
  #closed = false;
  /** Saved rooms that failed to rejoin because of a temporary fault: still written to the sidecar. */
  readonly #unrestored = new Map<string, SavedRoom>();
  /** Serialization of sidecar writes. */
  #saveChain: Promise<void> = Promise.resolve();

  constructor(opts: RoomRegistryOptions = {}) {
    this.#opts = opts;
  }

  /** `slug` is a room document slug (prefix) AND really registered. */
  get(slug: string): RoomEntry | undefined {
    return this.#rooms.get(slug);
  }

  has(slug: string): boolean {
    return this.#rooms.has(slug);
  }

  /** All registered rooms. */
  entries(): IterableIterator<RoomEntry> {
    return this.#rooms.values();
  }

  /** Images in `slug` that cannot be shared (quota full or rejected by the server). */
  unshared(slug: string): Unshared | undefined {
    const entry = this.#rooms.get(slug);
    return entry && this.#opts.assets?.unshared(entry);
  }

  /** Latest room document replica (undefined = not a room/no welcome yet). */
  doc(slug: string): LakarDocument | undefined {
    return this.#rooms.get(slug)?.client.replica;
  }

  /** Slug claimed: a registered room or owned by a local document (memory/disk/archive via `claimed`). */
  async #taken(slug: string): Promise<boolean> {
    return this.#rooms.has(slug) || (await this.#opts.claimed?.(slug)) === true;
  }

  /** Free slug `room-<token6>`; collisions (another token, same prefix, or a local file) → suffix `-2`, `-3`, … */
  async #freeSlug(token: string): Promise<string> {
    const base = `${ROOM_SLUG_PREFIX}${tokenSlug(token)}`;
    if (!(await this.#taken(base))) return base;
    for (let n = 2; ; n++) {
      const s = `${base}-${n}`;
      if (!(await this.#taken(s))) return s;
    }
  }

  /**
   * Join a room: `server` = http(s)/ws(s) origin (without path), `token` = room capability token.
   * Idempotent per (server, token) with the NORMALIZED server (userinfo/slashes dropped): joining
   * again — serially or concurrently — returns the same entry/promise. A known view token of an
   * already joined room (see `setViewToken`) also returns that entry.
   * Failure → AD-11 LakarError (wrong token → FORBIDDEN; unreachable → retryable EXEC_ERROR).
   */
  async join(server: string, token: string, peerName?: string, roomTitle?: string, team?: RoomTeam): Promise<RoomJoinResult> {
    let normalized: string;
    try {
      normalized = normalizeRoomServer(server);
    } catch (e) {
      throw new LakarError('SCHEMA_INVALID', e instanceof Error ? e.message : String(e), { hint: 'server = ws(s):// or http(s):// origin without a path; token = room capability token' });
    }
    const existing = [...this.#rooms.values()].find((r) => r.server === normalized && (r.client.token === token || r.viewToken === token));
    if (existing) return this.#result(existing);
    const key = `${normalized} ${token}`;
    const pending = this.#joining.get(key);
    if (pending) return pending;
    const mark = team ? { team, stale: false } : undefined;
    if (mark) this.#teamJoins.add(mark);
    const p = this.#join(normalized, token, peerName, roomTitle, team, () => mark?.stale === true).finally(() => {
      this.#joining.delete(key);
      if (mark) this.#teamJoins.delete(mark);
    });
    this.#joining.set(key, p);
    return p;
  }

  /** One join per attempt; slug claimed by a local file during the welcome wait → try the next slug. */
  async #join(server: string, token: string, peerName?: string, roomTitle?: string, team?: RoomTeam, stale: () => boolean = () => false): Promise<RoomJoinResult> {
    const name = peerName ?? (await this.#opts.peerName?.().catch(() => undefined)) ?? this.#opts.name;
    for (let attempt = 1; ; attempt++) {
      const slug = await this.#freeSlug(token);
      const entry: RoomEntry = {
        slug,
        server,
        client: undefined as unknown as RoomClient,
        transport: undefined as unknown as DocTransport,
        joinedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        ...(roomTitle ? { title: roomTitle } : {}),
        ...(team ? { team } : {}),
      };
      let client: RoomClient;
      try {
        client = new RoomClient(server, token, {
          name,
          kind: this.#opts.kind ?? 'human',
          client: this.#opts.client,
          slug,
          transport: this.#opts.transport,
          ...this.#opts.clientOptions,
          ...(team ? { authorization: async () => this.#opts.teamAuthorization?.(server) } : {}),
          ...(this.#opts.assets ? { beforeSend: (ops) => this.#opts.assets!.beforeSend(entry, ops) } : {}),
          hooks: {
            ...this.#opts.clientOptions?.hooks,
            onDoc: (doc, prev) => {
              entry.updatedAt = new Date().toISOString();
              this.#opts.clientOptions?.hooks?.onDoc?.(doc, prev);
              // Touched boards from the old→new replica diff (same as ops.ts) so the viewer re-renders only those.
              let boards: string[] | undefined;
              if (prev && this.#opts.touched) {
                try {
                  boards = this.#opts.touched(prev, doc);
                } catch {
                  boards = undefined;
                }
              }
              this.#opts.activity?.change({ kind: 'edit', slug, rev: doc.rev, ...(boards ? { boards } : {}) });
              this.#opts.assets?.docChanged(entry);
            },
            onPeers: (peers, connected) => {
              this.#opts.clientOptions?.hooks?.onPeers?.(peers, connected);
              this.#opts.assets?.peersChanged(entry, peers.length, connected);
              this.#opts.activity?.peers({ slug, connected, peers, ...(client.peerId !== undefined ? { self: client.peerId } : {}) });
            },
            onPresence: (peerId, presence) => {
              this.#opts.clientOptions?.hooks?.onPresence?.(peerId, presence);
              this.#opts.activity?.presence({ slug, peerId, presence });
            },
            onFatal: (fatal) => {
              this.#opts.clientOptions?.hooks?.onFatal?.(fatal);
              this.#opts.activity?.peers({ slug, connected: false, peers: client.peerList, ...(client.peerId !== undefined ? { self: client.peerId } : {}) });
              // A team file whose access was revoked (removed, team/file deleted, session dead) disappears from the list.
              if (team && fatal.code === 'FORBIDDEN' && this.#rooms.get(slug) === entry) this.leave(slug);
            },
          },
        });
      } catch (e) {
        throw new LakarError('SCHEMA_INVALID', e instanceof Error ? e.message : String(e), { hint: 'server = ws(s):// or http(s):// origin without a path; token = room capability token' });
      }
      entry.client = client;
      entry.transport = client.backend;
      // The timer is cleared in `finally` (welcome may arrive first — do not leave an orphan reject)
      // and unref'd so it does not keep the process alive.
      let timer: NodeJS.Timeout | undefined;
      try {
        await Promise.race([
          client.waitReady(),
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () =>
                reject(
                  new LakarError('EXEC_ERROR', `sync server ${server} did not answer the join (no welcome within ${ROOM_JOIN_TIMEOUT_MS / 1000} seconds)`, {
                    hint: 'check the server URL and room token, then try again',
                    retryable: true,
                  }),
                ),
              ROOM_JOIN_TIMEOUT_MS,
            );
            timer.unref();
          }),
        ]);
      } catch (e) {
        client.close();
        const fatal = client.fatal;
        if (fatal) throw new LakarError(fatal.code, fatal.message, { hint: fatal.hint });
        throw e;
      } finally {
        clearTimeout(timer);
      }
      // Registry closed while the join was running (shutdown): do not register a client that will never be closed.
      if (this.#closed) {
        client.close();
        throw new LakarError('EXEC_ERROR', 'lakard is shutting down — join cancelled', { hint: 'restart lakard and try again', retryable: true });
      }
      // Join-vs-create race: a slug free at `#freeSlug` can be claimed by a local file during `waitReady`
      // (New file does not hold the registry lock) → close this client and ask for a new free slug.
      if (await this.#taken(slug)) {
        client.close();
        if (attempt >= 5) {
          throw new LakarError('CONFLICT', `slug ${slug} keeps being taken by local documents`, { hint: 'stop the local file creation in progress and try again', retryable: true });
        }
        continue;
      }
      // Sign-out, account switch, or leaving the team while connecting: `leaveTeams` has not seen this entry, so the account
      // is checked again right before registration (no `await` between the check and `#rooms.set`).
      if (team && ((this.#opts.accountId && (await this.#opts.accountId().catch(() => undefined)) !== team.userId) || stale())) {
        client.close();
        throw new LakarError('FORBIDDEN', 'access to the team file ended while it was being opened', { hint: 'sign in with a team member account, then open it again' });
      }
      // Access revoked between welcome and registration: do not leave an unusable entry behind.
      if (team && client.fatal) {
        client.close();
        throw new LakarError(client.fatal.code, client.fatal.message, { hint: client.fatal.hint });
      }
      this.#rooms.set(slug, entry);
      this.#unrestored.delete(`${server} ${token}`);
      void this.#persist();
      this.#opts.activity?.change({ kind: 'create', slug });
      return this.#result(entry);
    }
  }

  #result(entry: RoomEntry): RoomJoinResult {
    const doc = entry.client.replica;
    return {
      slug: entry.slug,
      server: entry.server,
      name: entry.title ?? doc?.id ?? entry.slug,
      rev: entry.client.rev ?? 0,
      peers: entry.client.peers,
      connected: entry.client.connected,
    };
  }

  /**
   * Record the view token of room `slug` (the owner knows it from create/meta) so your own view link
   * is recognised as the same room, also after a restart (kept in the sidecar). No-op when unchanged.
   */
  setViewToken(slug: string, viewToken: string): void {
    const entry = this.#rooms.get(slug);
    if (!entry || !viewToken || entry.viewToken === viewToken || entry.client.token === viewToken) return;
    entry.viewToken = viewToken;
    void this.#persist();
  }

  /** Open team files, per room token (= file id in the team API). */
  teamFile(teamId: string, token: string): RoomEntry | undefined {
    return [...this.#rooms.values()].find((r) => r.team?.id === teamId && r.client.token === token);
  }

  /** Bring the file title and team name in line with the server (renamed by another member). `true` if anything changed. */
  setTeamFile(slug: string, title: string, teamName: string): boolean {
    const entry = this.#rooms.get(slug);
    if (!entry?.team || (entry.title === title && entry.team.name === teamName)) return false;
    entry.title = title;
    entry.team = { ...entry.team, name: teamName };
    void this.#persist();
    return true;
  }

  /** Release team files matching `match` (left the team, sign-out, account switch). */
  leaveTeams(match: (team: RoomTeam) => boolean): void {
    for (const j of this.#teamJoins) if (match(j.team)) j.stale = true;
    for (const entry of [...this.#rooms.values()]) if (entry.team && match(entry.team)) this.leave(entry.slug);
    let dropped = false;
    for (const [key, r] of this.#unrestored) if (r.team && match(r.team)) dropped = this.#unrestored.delete(key) || dropped;
    if (dropped) void this.#persist();
  }

  /** Leave a room: close the connection + drop the entry (the replica goes too — room documents are never written to DocStore). */
  leave(slug: string): { slug: string; server: string } {
    const entry = this.#rooms.get(slug);
    if (!entry) {
      throw new LakarError('NOT_FOUND', `room ${slug} is not joined`, { hint: 'see the list in GET /viewer/docs (remote entries) or join with POST /viewer/rooms/join' });
    }
    this.#rooms.delete(slug);
    entry.client.close();
    void this.#persist();
    this.#opts.onLeave?.(slug);
    this.#opts.activity?.change({ kind: 'delete', slug });
    return { slug, server: entry.server };
  }

  /**
   * Write the current room membership to the sidecar (best-effort, logged on failure). Does not run after
   * `close()` — shutdown empties the registry but the rooms must still be remembered for the next start.
   */
  #persist(): Promise<void> {
    const file = this.#opts.stateFile;
    if (!file || this.#closed) return this.#saveChain;
    const list: SavedRoom[] = [
      ...[...this.#rooms.values()].map((e) => ({ server: e.server, token: e.client.token, ...(e.title ? { title: e.title } : {}), ...(e.viewToken ? { viewToken: e.viewToken } : {}), ...(e.team ? { team: e.team } : {}) })),
      ...this.#unrestored.values(),
    ];
    this.#saveChain = this.#saveChain
      .then(() => writeSavedRooms(file, list))
      .catch((e: unknown) => (this.#opts.log ?? console.warn)(`lakard: failed to save the room list: ${e instanceof Error ? e.message : String(e)}`));
    return this.#saveChain;
  }

  /**
   * Rejoin every room in the sidecar (daemon start). Rooms rejected permanently (token revoked, room
   * archived) are removed from the sidecar; temporary faults (server unreachable) stay remembered for the next
   * start. Never throws.
   */
  async restore(): Promise<void> {
    const file = this.#opts.stateFile;
    if (!file) return;
    const saved = await readSavedRooms(file);
    if (saved.length === 0) return;
    // All remembered before connecting: the first room that is ready rewrites the sidecar, and a daemon closed halfway
    // must not lose rooms that have not connected yet.
    const keyOf = (r: SavedRoom) => `${r.server} ${r.token}`;
    for (const r of saved) this.#unrestored.set(keyOf(r), r);
    const account = saved.some((r) => r.team) ? await this.#opts.accountId?.().catch(() => undefined) : undefined;
    await Promise.all(
      saved.map(async (r) => {
        // Team files of an account that signed out or changed: not rejoined (and removed from the sidecar).
        if (r.team && r.team.userId !== account) return void this.#unrestored.delete(keyOf(r));
        try {
          const joined = await this.join(r.server, r.token, undefined, r.title, r.team);
          this.#unrestored.delete(keyOf(r));
          if (r.viewToken) this.setViewToken(joined.slug, r.viewToken);
        } catch (e) {
          if (this.#closed) return;
          const code = e instanceof LakarError ? e.code : undefined;
          if (code !== undefined && GONE_CODES.has(code)) return void this.#unrestored.delete(keyOf(r));
          (this.#opts.log ?? console.warn)(`lakard: failed to rejoin room ${r.title ?? ''} (${r.server}): ${e instanceof Error ? e.message : String(e)}`);
        }
      }),
    );
    await this.#persist();
  }

  /** Send this client's presence to room peers (viewer cursor/selection). No-op when the slug is not a room. */
  sendPresence(slug: string, presence: unknown): void {
    this.#rooms.get(slug)?.client.sendPresence(presence);
  }

  /** Summary of all active rooms (join order) for the document list. */
  list(): RoomSummary[] {
    const out: RoomSummary[] = [];
    for (const entry of this.#rooms.values()) {
      out.push({
        slug: entry.slug,
        name: entry.title ?? entry.client.replica?.id ?? entry.slug,
        rev: entry.client.rev ?? 0,
        updatedAt: entry.updatedAt,
        remote: true,
        server: entry.server,
        peers: entry.client.peers,
        connected: entry.client.connected,
        ...(entry.team ? { team: { id: entry.team.id, name: entry.team.name } } : {}),
      });
    }
    return out;
  }

  /**
   * Close all clients (daemon shutdown). The promise resolves after any `rooms.json` write still in progress
   * finishes — callers that then delete/move dataDir (tests, shutdown) do not collide with the tmp file.
   */
  close(): Promise<void> {
    this.#closed = true;
    this.#opts.assets?.close();
    for (const entry of this.#rooms.values()) entry.client.close();
    this.#rooms.clear();
    return this.#saveChain;
  }
}

/** Minimal lookup needed by the route registrar (avoids depending on the full registry shape). */
export type RoomLookup = {
  get(slug: string): RoomEntry | undefined;
  doc(slug: string): LakarDocument | undefined;
};

/**
 * Delegate agent routes to the room `DocTransport`, then map the `ApiResult` to an HTTP response.
 * `agent` (header x-lakar-agent) is set on the room transport per call — the room session is
 * shared, so the label is only informative (comments/history under the last calling agent).
 */
export async function roomCall(room: RoomEntry, path: string, body: unknown, reply: FastifyReply, agent?: string): Promise<unknown> {
  if (agent !== undefined) room.transport.setAgent(() => agent);
  const r = await room.client.call(path, body);
  if (r.ok) return reply.code(200).send(r);
  return reply.code(STATUS[r.error.code] ?? 500).send(r);
}

// ---------------------------------------------------------------------------
// `/viewer/rooms/*` routes (the server.ts /viewer/* Origin guard applies automatically to non-GET)
// ---------------------------------------------------------------------------

// `title` (additive): file name from the invite link (`/r/<name>`) — the WS protocol does not yet carry the room title to joiners.
const JoinBody = z.object({ server: z.string().min(1), token: z.string().min(1), name: z.string().max(64).optional(), title: z.string().max(200).optional() }).strict();
const JOIN_HINT = 'send {server, token} (server = http(s)/ws(s) origin of the sync server, token = room capability token)';
const PresenceBody = z.object({ presence: z.unknown() }).strict();

type RoomRoutesOptions = { rooms: RoomRegistry };

/**
 * `POST /viewer/rooms/join {server, token, name?, title?}` → `{slug, server, name, rev, peers, connected}`.
 * `POST /viewer/rooms/:slug/leave` → `{slug, server}`.
 * `PUT /viewer/rooms/:slug/presence {presence}` → broadcast this client's presence to peers (cursor/selection).
 * `GET /viewer/rooms/:slug/peers` → peer list + connection status (initial polling; the rest via `peers` events).
 */
export function registerRoomRoutes(app: import('fastify').FastifyInstance, { rooms }: RoomRoutesOptions): void {
  app.post('/viewer/rooms/join', async (req, reply) => {
    const parsed = JoinBody.safeParse(req.body);
    if (!parsed.success) {
      throw new LakarError('SCHEMA_INVALID', parsed.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '), { hint: JOIN_HINT });
    }
    const { server, token, name, title } = parsed.data;
    const r = await rooms.join(server, token, name, title?.trim() || undefined);
    return reply.code(200).send({ ok: true, data: r });
  });

  app.post('/viewer/rooms/:slug/leave', async (req, reply) => {
    const { slug } = req.params as { slug: string };
    if (!SLUG_PATTERN.test(slug)) throw new LakarError('NOT_FOUND', `room ${slug} does not exist`, { hint: 'use a slug from GET /viewer/docs' });
    const r = rooms.leave(slug);
    return reply.code(200).send({ ok: true, data: r });
  });

  app.put('/viewer/rooms/:slug/presence', async (req, reply) => {
    const { slug } = req.params as { slug: string };
    const parsed = PresenceBody.safeParse(req.body);
    if (!parsed.success) {
      throw new LakarError('SCHEMA_INVALID', parsed.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '), { hint: 'send {presence} (free-form object: {cursor:{x,y}, selection:[…], name, kind})' });
    }
    if (!rooms.has(slug)) throw new LakarError('NOT_FOUND', `room ${slug} is not joined`, { hint: 'join with POST /viewer/rooms/join' });
    rooms.sendPresence(slug, parsed.data.presence);
    return reply.code(200).send({ ok: true, data: { slug } });
  });

  app.get('/viewer/rooms/:slug/peers', async (req, reply) => {
    const { slug } = req.params as { slug: string };
    const entry = rooms.get(slug);
    if (!entry) throw new LakarError('NOT_FOUND', `room ${slug} is not joined`, { hint: 'join with POST /viewer/rooms/join' });
    const peers: RoomPeer[] = entry.client.peerList;
    const unshared = rooms.unshared(slug);
    return reply.code(200).send({ ok: true, data: { slug, connected: entry.client.connected, peers, self: entry.client.peerId, ...(unshared ? { unshared } : {}) } });
  });
}
