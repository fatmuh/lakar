// `@lakar/sync` room client inside lakard (spec-collab-cloud story 5): bridges the `/room/<token>` WebSocket
// connection and the `DocTransport` route engine — the same pattern as mcp's SyncClient
// (this file is the extracted transport core; mcp's sync-client.ts is now a thin wrapper over
// it, so MCP tool behaviour through `--server` is identical). Used by `RoomRegistry` (rooms.ts) to
// mount room documents as slug `room-<token6>` so every viewer/agent route runs
// on the local replica: reads → replica; writes → raw `DocOp` ops `{type:'ops', baseRev, ops}`.
//
// DETERMINISTIC CONTRACT (@lakar/sync protocol.ts): broadcast ops and our own ops (seed/`at` come in the
// `ack`) MUST be applied through `applySeeded` = transact(doc, ops, {random: seededRandom(seed),
// now: () => new Date(at)}). The default IdAllocator would produce different IDs → the replica diverges.
// Diverged replica/rev gap → `{type:'resync'}` → a new welcome replaces the whole state.
//
// The wire protocol is thinly duplicated from services/sync/src/protocol.ts (same as sync-client.ts):
// the daemon does not depend on the @lakar/sync package (EDGES dependency direction), only on `ws`.
import WebSocket from 'ws';
import { ErrorCode, LAKAR_VERSION, LakarDocument, LakarError, OPS_MAX, SCHEMA_VERSION, sanitizePeerDisplayName, type ApiResult, type DocOp } from '@lakar/schema';
import { DocTransport, applySeeded, type CommitBuild, type DocCommitOutcome, type DocTransportBackend, type DocTransportOptions } from './doc-transport.js';

// ---------------------------------------------------------------------------
// Server → client messages (mirror of services/sync/src/protocol.ts — thinly duplicated
// so the daemon does not pull in the @lakar/sync module).
// ---------------------------------------------------------------------------

export type RoomPeer = { peerId: string; name: string; kind: 'human' | 'agent'; access: 'edit' | 'view'; presence?: unknown; locks?: string[] };
type OpErrorBody = { code: string; message: string; hint?: string };

export type ServerMessage =
  | { type: 'welcome'; peerId: string; rev: number; doc: unknown; peers: RoomPeer[] }
  | { type: 'peer_join'; peer: RoomPeer }
  | { type: 'peer_leave'; peerId: string }
  | { type: 'ack'; rev: number; refs: Record<string, string>; created: unknown[]; seed: string; at: string }
  | { type: 'ops'; rev: number; ops: DocOp[]; seed: string; at: string; from: { peerId: string; name: string; kind: string } }
  | { type: 'rejected'; rev: number }
  | { type: 'opError'; error: OpErrorBody }
  | { type: 'peer'; peerId: string; presence: unknown }
  | { type: 'locked'; peerId?: string; by?: string; nodeIds: string[] }
  | { type: 'unlocked'; peerId: string; nodeIds: string[] };

/** `detailCode` for ops rejected because a node is locked by another peer (the viewer maps it to UI text). */
export const NODE_LOCKED_DETAIL = 'NODE_LOCKED';
/** Limit of stored locks per peer (network payloads are not trusted). */
export const PEER_LOCKS_MAX = 500;

/** Valid node IDs from a raw network list: non-empty strings ≤200 characters, unique, limited to `PEER_LOCKS_MAX`. */
const cleanIds = (raw: unknown): string[] =>
  Array.isArray(raw) ? [...new Set(raw.filter((id): id is string => typeof id === 'string' && id.length > 0 && id.length <= 200))].slice(0, PEER_LOCKS_MAX) : [];

/** Copy of a peer with clean `locks` (no field when empty). */
const withLocks = (peer: RoomPeer, locks: string[]): RoomPeer => {
  const { locks: _old, ...rest } = peer;
  return locks.length ? { ...rest, locks } : rest;
};

/** WS close code: unknown/wrong token (CLOSE_BAD_TOKEN in @lakar/sync). */
const CLOSE_BAD_TOKEN = 4001;

/** Permanent fatal error seen by the caller (wrong token, schema skew). */
export type RoomFatal = { code: ErrorCode; message: string; hint?: string };

/** Room event hooks for the registry/UI; all called from the serial message chain. */
export type RoomClientHooks = {
  /** Replica replaced (welcome/resync/broadcast ops/our commit); `prev` = previous replica (undefined = first welcome). */
  onDoc?: (doc: LakarDocument, prev: LakarDocument | undefined) => void;
  /** Peer list or connection status changed — used by the viewer presence chips. */
  onPeers?: (peers: RoomPeer[], connected: boolean) => void;
  /** A peer's presence changed (remote cursor/selection). */
  onPresence?: (peerId: string, presence: unknown) => void;
  /** Permanent error (wrong token / archived room / schema skew). */
  onFatal?: (fatal: RoomFatal) => void;
};

type PendingCommit = {
  /** Ops payload builder — called on the LATEST replica each time ops are about to be sent (DocTransport). */
  build: CommitBuild;
  /** Last payload sent: ops + description + baseRev = rev of the document it was built on (not the current replica). */
  built: { ops: DocOp[]; description: string; baseRev: number } | undefined;
  /** Already retried once after `rejected`+resync (at most one retry). */
  retried: boolean;
  /** Waiting for the welcome from `resync` before rebuilding the payload on a fresh replica. */
  resend: boolean;
  /** Send generation: a delayed `go` (sendDelayMs) is cancelled when a new send is scheduled. */
  gen: number;
  /** Ack received but local apply failed → wait for the resync welcome so the outcome carries the REAL doc (bounded). */
  awaitDoc: { created: unknown[]; refs: Record<string, string>; timer: NodeJS.Timeout } | undefined;
  resolve: (o: DocCommitOutcome) => void;
  reject: (e: unknown) => void;
};

export type RoomClientOptions = {
  /** Peer name at join (default: the agent's `peerName`, `name`, then 'lakar'). */
  name?: string;
  /** Peer kind reported to the room (default 'human'; mcp uses 'agent'). */
  kind?: 'human' | 'agent';
  /** Slug that `DocTransport` reports in its responses (default: replica `doc.id`, 'room' before welcome). */
  slug?: string;
  /** Client name for the `DocTransport` session (local history/author; default 'lakar-viewer'). */
  client?: string;
  /** Reconnect backoff: initial (default 250ms), doubled up to `max` (default 30s), reset on welcome. */
  reconnectBaseMs?: number;
  reconnectMaxMs?: number;
  /** Test hook: delay sending ops (ms) — forces a commit race to test the `rejected` path. */
  sendDelayMs?: number;
  /** Test hook: called every time the client asks for a resync. */
  onResync?: () => void;
  /** Options passed on to `DocTransport` (e.g. a fake icon catalog for tests). */
  transport?: DocTransportOptions;
  /**
   * Called after the ops payload is built and before it is sent (uploads the images it carries, spec-room-assets).
   * undefined = send right away. A rejection is ignored: an edit does not fail because of an image.
   */
  beforeSend?: (ops: readonly DocOp[]) => Promise<void> | undefined;
  /** Room events (ops, peer, presence, fatal) for the ActivityBus/UI. */
  hooks?: RoomClientHooks;
  /**
   * `Authorization` header value used when connecting (team rooms: account session). Re-read on every connection so
   * signing in again or signing out takes effect right away. undefined → no header (ordinary room behaviour).
   */
  authorization?: () => Promise<string | undefined>;
};

/** Retryable error while disconnected (server down / reconnecting). */
const unavailable = (url: string) =>
  new LakarError('EXEC_ERROR', `sync server ${url} is unreachable (connection lost, reconnecting)`, {
    hint: 'the tool fails temporarily while the server is down; the connection comes back by itself once the server is up',
    retryable: true,
  });

/** A room token is a capability — logs/status show only the first 6 characters + ellipsis. */
export const maskToken = (token: string): string => `${token.slice(0, 6)}…`;

/**
 * Normalize a room server URL → `ws(s)://` origin without path, userinfo or trailing slash.
 * Used by `this.url` (so status/list/errors never carry credentials — room auth goes through the token,
 * userinfo would only break WS) and `RoomRegistry` join dedup (same server spelled differently → one room).
 */
export function normalizeRoomServer(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`invalid server URL ${JSON.stringify(url)} (example: wss://sync.lakar.dev or http://127.0.0.1:7575)`);
  }
  const proto = { 'http:': 'ws:', 'https:': 'wss:', 'ws:': 'ws:', 'wss:': 'wss:' }[parsed.protocol];
  if (!proto) throw new Error(`protocol ${parsed.protocol} is not supported — use ws(s):// or http(s)://`);
  parsed.protocol = proto;
  // A non-root path would be dropped by the join URL `/room/<token>` — fail fast, not a silent reconnect loop.
  if (parsed.pathname !== '/') {
    throw new Error(`URL ${JSON.stringify(url)} contains the path ${JSON.stringify(parsed.pathname)} — use the origin only, e.g. ${parsed.origin}`);
  }
  // URL credentials are not part of the server identity: dropped so they do not leak into status()/list()/error messages.
  parsed.username = '';
  parsed.password = '';
  return parsed.toString().replace(/\/+$/, '');
}

/** Peer name that is safe on the wire/in logs: visible ASCII + spaces only, trimmed, max 64 characters; empty → undefined. */
export const sanitizePeerName = (name: string | undefined): string | undefined => {
  const v = name
    ?.replace(/[^ -~]/g, '')
    .trim()
    .slice(0, 64)
    .trim();
  return v || undefined;
};


// ---------------------------------------------------------------------------
// Shape validation of server messages. The sync server is a relatively trusted peer, but the room schemaVersion can
// move ahead and share tokens put network peers in the threat model; malformed messages must be dropped,
// not flow as undefined into UI/replica state.
// ---------------------------------------------------------------------------

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStr = (v: unknown, max = 512): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;
const isRev = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const isId = (v: unknown): v is string => isStr(v, 200);
const isPresenceSize = (v: unknown): boolean => {
  try {
    const j = JSON.stringify(v);
    return typeof j === 'string' && j.length <= PRESENCE_JSON_MAX;
  } catch {
    return false;
  }
};

function validPeer(v: unknown): RoomPeer | undefined {
  if (!isObj(v) || !isId(v.peerId) || !isStr(v.name, 200)) return undefined;
  if (v.kind !== 'human' && v.kind !== 'agent') return undefined;
  if (v.access !== 'edit' && v.access !== 'view') return undefined;
  // Peer names are untrusted display text: Cc/Cf (bidi/zero-width) removed, whitespace normalized,
  // and the length follows the outbound name limit; a name that sanitizes to nothing uses a neutral fallback.
  const name = sanitizePeerDisplayName(v.name) ?? 'peer';
  const out: RoomPeer = { peerId: v.peerId, name, kind: v.kind, access: v.access };
  if (v.presence !== undefined && isPresenceSize(v.presence)) out.presence = v.presence;
  const locks = cleanIds(v.locks);
  if (locks.length) out.locks = locks;
  return out;
}

function validRefs(v: unknown): Record<string, string> {
  if (!isObj(v)) return {};
  const out: Record<string, string> = {};
  for (const [k, x] of Object.entries(v).slice(0, 200)) if (isId(k) && isId(x)) out[k] = x;
  return out;
}

function validNodeIds(v: unknown): string[] | undefined {
  if (!Array.isArray(v) || v.length > PEER_LOCKS_MAX) return undefined;
  const ids = v.filter((x): x is string => isId(x));
  return ids.length === v.length ? ids : undefined;
}

/** Wire limit for presence (`peer`) — valid presence JSON is at most 16 KiB plus a small envelope. */
export const PRESENCE_WIRE_MAX = 20 * 1024;
/** Wire limit for other control/peer messages (welcome/ops/ack are not small control messages). */
export const CONTROL_WIRE_MAX = 128 * 1024;
/** Absolute wire limit for document-carrying messages (welcome/ops/ack); also set as ws maxPayload. */
export const DOCUMENT_WIRE_MAX = 16 * 1024 * 1024;

const DOCUMENT_WIRE_TYPES = new Set(['welcome', 'ops', 'ack']);

/**
 * Message type from the wire prefix WITHOUT parsing JSON. The protocol server writes `type` as the first field;
 * frames with huge whitespace before `type` are deliberately not recognised, so they cannot dodge the small caps.
 */
function wireType(text: string): string | undefined {
  return /^\s*\{\s*"type"\s*:\s*"([A-Za-z_]+)"\s*[,}]/.exec(text.slice(0, 256))?.[1];
}

/** Wire character cap for this message type; unknown types use the control cap. */
function wireCap(type: string | undefined): number {
  if (type === 'peer') return PRESENCE_WIRE_MAX;
  return type !== undefined && DOCUMENT_WIRE_TYPES.has(type) ? DOCUMENT_WIRE_MAX : CONTROL_WIRE_MAX;
}

/** Raw wire byte length without decoding large frames (ws gives a Buffer by default). */
function wireBytes(raw: unknown): number {
  if (typeof raw === 'string') return Buffer.byteLength(raw);
  if (Buffer.isBuffer(raw)) return raw.length;
  if (raw instanceof ArrayBuffer) return raw.byteLength;
  if (ArrayBuffer.isView(raw)) return raw.byteLength;
  if (Array.isArray(raw)) return raw.reduce((n, x) => n + wireBytes(x), 0);
  return Buffer.byteLength(String(raw));
}

/** Small ASCII/UTF-8 prefix to recognise `type` without decoding the whole frame. */
function wirePrefix(raw: unknown): string {
  if (typeof raw === 'string') return raw.slice(0, 256);
  if (Buffer.isBuffer(raw)) return raw.subarray(0, 256).toString('utf8');
  if (raw instanceof ArrayBuffer) return Buffer.from(raw, 0, Math.min(256, raw.byteLength)).toString('utf8');
  if (ArrayBuffer.isView(raw)) return Buffer.from(raw.buffer, raw.byteOffset, Math.min(256, raw.byteLength)).toString('utf8');
  return String(raw).slice(0, 256);
}

/** Parse + validate the outer bounds of a server JSON message. `doc`/`ops` are still validated by schema/core where used. */
export function parseServerMessage(raw: unknown): ServerMessage | undefined {
  // The byte cap is enforced from the raw wire length BEFORE a full decode or JSON.parse: huge presence/control
  // frames must not eat parse memory/CPU. ws maxPayload is the absolute backstop for document messages.
  if (wireBytes(raw) > wireCap(wireType(wirePrefix(raw)))) return undefined;
  const text = String(raw);
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isObj(v) || typeof v.type !== 'string') return undefined;
  switch (v.type) {
    case 'welcome': {
      if (!isId(v.peerId) || !isRev(v.rev) || !isObj(v.doc) || !Array.isArray(v.peers) || v.peers.length > 500) return undefined;
      const peers = v.peers.map(validPeer).filter((x): x is RoomPeer => x !== undefined);
      return { type: 'welcome', peerId: v.peerId, rev: v.rev, doc: v.doc, peers };
    }
    case 'peer_join': {
      const peer = validPeer(v.peer);
      return peer ? { type: 'peer_join', peer } : undefined;
    }
    case 'peer_leave':
      return isId(v.peerId) ? { type: 'peer_leave', peerId: v.peerId } : undefined;
    case 'ack':
      if (!isRev(v.rev) || !Array.isArray(v.created) || v.created.length > 500 || !isStr(v.seed, 200) || !isStr(v.at, 100)) return undefined;
      return { type: 'ack', rev: v.rev, refs: validRefs(v.refs), created: v.created, seed: v.seed, at: v.at };
    case 'ops':
      if (!isRev(v.rev) || !Array.isArray(v.ops) || v.ops.length > OPS_MAX || !isStr(v.seed, 200) || !isStr(v.at, 100) || !isObj(v.from) || !isId(v.from.peerId) || typeof v.from.name !== 'string' || typeof v.from.kind !== 'string') return undefined;
      return { type: 'ops', rev: v.rev, ops: v.ops as DocOp[], seed: v.seed, at: v.at, from: { peerId: v.from.peerId, name: sanitizePeerDisplayName(v.from.name) ?? 'peer', kind: v.from.kind.slice(0, 50) } };
    case 'rejected':
      return isRev(v.rev) ? { type: 'rejected', rev: v.rev } : undefined;
    case 'opError':
      if (!isObj(v.error) || !isStr(v.error.code, 100) || typeof v.error.message !== 'string' || v.error.message.length > 2000) return undefined;
      return { type: 'opError', error: { code: v.error.code, message: v.error.message, hint: typeof v.error.hint === 'string' ? v.error.hint.slice(0, 1000) : undefined } };
    case 'peer':
      return isId(v.peerId) ? { type: 'peer', peerId: v.peerId, presence: v.presence } : undefined;
    case 'locked': {
      const nodeIds = validNodeIds(v.nodeIds);
      return nodeIds ? { type: 'locked', peerId: isId(v.peerId) ? v.peerId : undefined, by: typeof v.by === 'string' ? (sanitizePeerDisplayName(v.by) ?? 'peer') : undefined, nodeIds } : undefined;
    }
    case 'unlocked': {
      const nodeIds = validNodeIds(v.nodeIds);
      return nodeIds && isId(v.peerId) ? { type: 'unlocked', peerId: v.peerId, nodeIds } : undefined;
    }
    default:
      return undefined;
  }
}


/** Payload size limit of one peer's presence (ephemeral; documents/ops are not limited here). */
export const PRESENCE_JSON_MAX = 16 * 1024;
/** Presence message limit per peer: a normal viewer client sends ≈20 Hz; 30 Hz leaves room but stops floods. */
export const PRESENCE_RATE_MAX = 30;
export const PRESENCE_RATE_WINDOW_MS = 1000;

/** Is the presence payload small enough to store/forward to the UI? (presence is ephemeral, so large payloads are dropped). */
export function presenceWithinLimit(presence: unknown): boolean {
  if (presence === undefined) return false;
  try {
    return (JSON.stringify(presence)?.length ?? 0) <= PRESENCE_JSON_MAX;
  } catch {
    return false;
  }
}

/** Sustained aggregate presence rate per connection (token bucket). */
export const PRESENCE_GLOBAL_RATE_MAX = 120;
/** Aggregate presence burst per connection; enough for a welcome with many initial presences. */
export const PRESENCE_GLOBAL_BURST_MAX = 240;
/** Limit of peerIds the limiter tracks (memory stays fixed even if peers keep rejoining with new ids). */
export const PRESENCE_TRACKED_PEERS_MAX = 256;

/**
 * Rate limiter for incoming presence: a window per peer + an aggregate token bucket per connection.
 * These limits are only a client-side defence: a peerId can be chosen again on rejoin, so real rejoin
 * resistance still needs enforcement in the sync server (already noted in deferred-work). The aggregate
 * bucket makes sure a rejoin does not add to this connection's total presence budget.
 */
export class PresenceRateLimiter {
  readonly #hits = new Map<string, number[]>();
  #tokens = PRESENCE_GLOBAL_BURST_MAX;
  #at: number;
  constructor(private readonly now: () => number = () => Date.now()) {
    this.#at = now();
  }

  #refill(t: number): void {
    const elapsed = Math.max(0, t - this.#at);
    this.#at = t;
    this.#tokens = Math.min(PRESENCE_GLOBAL_BURST_MAX, this.#tokens + (elapsed * PRESENCE_GLOBAL_RATE_MAX) / 1000);
  }

  /** Keep the peer's hits as the newest entry; evict the oldest above the cap. */
  #remember(peerId: string, hits: number[]): void {
    this.#hits.delete(peerId);
    this.#hits.set(peerId, hits);
    while (this.#hits.size > PRESENCE_TRACKED_PEERS_MAX) {
      const oldest = [...this.#hits.keys()].find((id) => id !== peerId);
      if (oldest === undefined) break;
      this.#hits.delete(oldest);
    }
  }

  /** May one presence from a peer pass? Its cost counts against the peer AND the connection's aggregate bucket. */
  allow(peerId: string): boolean {
    const t = this.now();
    this.#refill(t);
    const hits = (this.#hits.get(peerId) ?? []).filter((x) => t - x < PRESENCE_RATE_WINDOW_MS);
    if (this.#tokens < 1) {
      this.#remember(peerId, hits);
      return false;
    }
    if (hits.length >= PRESENCE_RATE_MAX) {
      this.#remember(peerId, hits);
      return false;
    }
    this.#tokens -= 1;
    hits.push(t);
    this.#remember(peerId, hits);
    return true;
  }

  /** Drop the state of a peer that left the room. */
  evict(peerId: string): void {
    this.#hits.delete(peerId);
  }

  /** Authoritative welcome: only peers in that list are still tracked. */
  retain(peerIds: readonly string[]): void {
    const keep = new Set(peerIds);
    for (const id of [...this.#hits.keys()]) if (!keep.has(id)) this.#hits.delete(id);
  }
}

/**
 * `RoomClient` keeps the room document replica and is the `DocTransportBackend` of `backend`
 * (DocTransport): the `/execute`, `/pages`, `/comments`, `/analyze`, `/viewer/undo|redo`,
 * `/viewer/export-code`, `/viewer/documents` routes run on the replica; other routes → NOT_SUPPORTED.
 */
export class RoomClient implements DocTransportBackend {
  readonly url: string;
  readonly token: string;
  /** Route engine (read replica + write through ops) — the same one the file/daemon transport uses. */
  readonly backend: DocTransport;
  readonly #opts: Required<Pick<RoomClientOptions, 'reconnectBaseMs' | 'reconnectMaxMs'>> & RoomClientOptions;
  #ws: WebSocket | undefined;
  #replica: { doc: LakarDocument; rev: number } | undefined;
  #peerId: string | undefined;
  readonly #peers = new Map<string, RoomPeer>();
  #connected = false;
  /** Permanent error (wrong token / archived room / schema skew): every call answers with it, no reconnect. */
  #fatal: RoomFatal | undefined;
  /** `#onMessage` serial chain: one message is fully processed (including await apply) before the next. */
  #tail: Promise<void> = Promise.resolve();
  #stopped = false;
  #attempt = 0;
  #timer: NodeJS.Timeout | undefined;
  /** Ops commit waiting for the server's answer (one in flight; the rest in `#queue`). */
  #pending: PendingCommit | undefined;
  readonly #queue: PendingCommit[] = [];
  /** Dynamic peer/agent name provider (e.g. the agent header on each mcp call). */
  #peerNameFn: (() => string | undefined) | undefined;
  /** `waitReady()` waiters (resolve on welcome, reject on fatal). */
  readonly #readyWaiters: { resolve: () => void; reject: (e: Error) => void }[] = [];
  readonly #startedAt = new Date();
  readonly #presenceRate = new PresenceRateLimiter();

  constructor(url: string, token: string, options: RoomClientOptions = {}) {
    if (!token) throw new Error('room client needs a room capability token (field `token` to edit, `viewToken` to read)');
    this.token = token;
    this.url = normalizeRoomServer(url);
    // Destructure with defaults (not a spread afterwards): an explicit `reconnectBaseMs: undefined`
    // does not override the default → no NaN in the backoff schedule.
    const { reconnectBaseMs = 250, reconnectMaxMs = 30_000 } = options;
    this.#opts = { ...options, reconnectBaseMs, reconnectMaxMs };
    this.backend = new DocTransport(this, { client: this.#opts.client ?? 'lakar-viewer', ...options.transport });
    this.#connect();
  }

  /** Peer name at join: `peerNameFn` (dynamic agent name) → `name` → 'lakar'. */
  #peerName(): string {
    try {
      return sanitizePeerName(this.#peerNameFn?.()) ?? this.#opts.name ?? 'lakar';
    } catch {
      return this.#opts.name ?? 'lakar';
    }
  }

  /** Join WS URL: `/room/<token>?name=<peer>&kind=<kind>`. */
  #wsUrl(): string {
    const u = new URL(`${this.url}/room/${encodeURIComponent(this.token)}`);
    u.searchParams.set('name', this.#peerName());
    u.searchParams.set('kind', this.#opts.kind ?? 'human');
    return u.toString();
  }

  /** Open a new WS connection (called again by the reconnect scheduler). */
  #connect(): void {
    if (this.#stopped || this.#fatal) return;
    const auth = this.#opts.authorization;
    if (!auth) return this.#open(undefined);
    void auth()
      .catch(() => undefined)
      .then((header) => {
        if (!this.#stopped && !this.#fatal) this.#open(header);
      });
  }

  #open(authorization: string | undefined): void {
    // `followRedirects` is off by default in `ws`: the session header never travels to another host.
    const ws = new WebSocket(this.#wsUrl(), { maxPayload: DOCUMENT_WIRE_MAX, ...(authorization ? { headers: { authorization } } : {}) });
    this.#ws = ws;
    // Serial: async handlers must not run concurrently — a suspended apply must not
    // install a stale replica ON TOP of a welcome/resync that already installed newer state.
    ws.on('message', (raw) => {
      this.#tail = this.#tail.then(() => this.#onMessage(raw)).catch(() => {});
    });
    ws.on('close', (code) => this.#onClose(code));
    // A socket error without a listener kills the process; a close event always follows.
    ws.on('error', () => {});
  }

  /** Reconnect scheduling with exponential backoff (attempts reset on welcome). */
  #scheduleReconnect(): void {
    if (this.#stopped || this.#fatal) return;
    const delay = Math.min(this.#opts.reconnectBaseMs * 2 ** this.#attempt, this.#opts.reconnectMaxMs);
    this.#attempt += 1;
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      this.#connect();
    }, delay);
    this.#timer.unref();
  }

  /** Ask for fresh state: the server answers with a new welcome that replaces the replica + peer list. */
  #resync(): void {
    this.#opts.onResync?.();
    this.#send({ type: 'resync' });
  }

  #send(msg: Record<string, unknown>): void {
    if (this.#ws?.readyState === WebSocket.OPEN) this.#ws.send(JSON.stringify(msg));
  }

  /**
   * Apply ops to the replica under the deterministic contract (seed + at). Failed apply or rev gap →
   * diverged replica → resync (a new welcome corrects the state).
   */
  async #applyOps(ops: DocOp[], seed: string, at: string): Promise<DocCommitOutcome | undefined> {
    const base = this.#replica;
    if (!base) return undefined;
    try {
      const outcome = await applySeeded(base.doc, ops, seed, at, `room-${this.#peerId ?? 'join'}`, 'room broadcast');
      // Stale-apply guard: the replica was replaced during apply (newer welcome/resync) → the stale result
      // is dropped; the welcome state is already authoritative, the resync is a safeguard in case something was missed.
      if (this.#replica !== base) {
        this.#resync();
        return undefined;
      }
      this.#replica = { doc: outcome.doc, rev: outcome.doc.rev };
      this.#opts.hooks?.onDoc?.(outcome.doc, base.doc);
      return outcome;
    } catch {
      this.#resync();
      return undefined;
    }
  }

  /** May the UI use incoming presence? Size and per-peer+aggregate quota are counted once here. */
  #acceptPresence(peerId: string, presence: unknown): boolean {
    return presenceWithinLimit(presence) && this.#presenceRate.allow(peerId);
  }

  /** Peers from welcome/peer_join: the presence they carry also uses the aggregate quota (no bypass by rejoin). */
  #admitPeer(peer: RoomPeer): RoomPeer {
    if (peer.presence === undefined || this.#acceptPresence(peer.peerId, peer.presence)) return peer;
    const { presence: _drop, ...rest } = peer;
    return rest;
  }

  async #onMessage(raw: unknown): Promise<void> {
    let msg: ServerMessage | undefined;
    try {
      msg = parseServerMessage(raw);
    } catch {
      return;
    }
    if (!msg) return;
    switch (msg.type) {
      case 'welcome': {
        // The server guarantees room documents use the current schema (create rejects old versions);
        // `LakarDocument.parse` validation here catches daemon/server schema skew explicitly (→ fatal).
        let doc: LakarDocument;
        try {
          doc = LakarDocument.parse(msg.doc);
        } catch (e) {
          this.#fatal = {
            code: 'VERSION_MISMATCH',
            message: `room document does not match this lakard's schema: ${e instanceof LakarError ? e.message : String(e)}`,
            hint: 'update lakard or ask for the document to be saved with the current version',
          };
          this.#opts.hooks?.onFatal?.(this.#fatal);
          // Join fails right away with this reason instead of waiting for the welcome timeout.
          const err = new LakarError(this.#fatal.code, this.#fatal.message, { hint: this.#fatal.hint });
          for (const w of this.#readyWaiters.splice(0)) w.reject(err);
          this.#ws?.close();
          return;
        }
        const prevDoc = this.#replica?.doc;
        this.#replica = { doc, rev: msg.rev };
        this.#peerId = msg.peerId;
        this.#peers.clear();
        this.#presenceRate.retain([msg.peerId, ...msg.peers.map((p) => p.peerId)]);
        for (const p of msg.peers) {
          const admitted = this.#admitPeer(p);
          this.#peers.set(admitted.peerId, withLocks(admitted, cleanIds(admitted.locks)));
        }
        this.#connected = true;
        this.#attempt = 0;
        this.#opts.hooks?.onDoc?.(doc, prevDoc);
        this.#opts.hooks?.onPeers?.([...this.#peers.values()], true);
        for (const w of this.#readyWaiters.splice(0)) w.resolve();
        const pending = this.#pending;
        if (pending?.awaitDoc) {
          // Resync welcome for a commit whose apply failed after the ack: return the REAL doc
          // (not a stand-in) so the rev/docId passed to the route response are always valid.
          const { created, refs, timer } = pending.awaitDoc;
          clearTimeout(timer);
          pending.awaitDoc = undefined;
          this.#pending = undefined;
          pending.resolve({ doc, inverse: [], created: created as DocCommitOutcome['created'], refs });
          this.#pump();
        } else if (pending?.resend) {
          // A rejected commit (`rejected`) is resent with a NEW payload on a fresh replica — ONCE.
          pending.resend = false;
          this.#sendOps(pending);
        }
        return;
      }
      case 'ops': {
        if (!this.#replica) return;
        if (msg.rev !== this.#replica.rev + 1) {
          // Rev gap = a missed broadcast → resync instead of applying on stale state.
          this.#resync();
          return;
        }
        await this.#applyOps(msg.ops, msg.seed, msg.at);
        return;
      }
      case 'ack': {
        const pending = this.#pending;
        if (!pending) return;
        if (this.#replica && this.#replica.rev !== msg.rev - 1) {
          // Replica is off from the acked rev (missed broadcast) → resync and fail the commit.
          this.#pending = undefined;
          this.#resync();
          pending.reject(new LakarError('CONFLICT', 'replica is behind the server ack rev; the document was refreshed by resync', { hint: 'repeat this change', retryable: true }));
          this.#pump();
          return;
        }
        const outcome = await this.#applyOps(pending.built?.ops ?? [], msg.seed, msg.at);
        if (outcome) {
          this.#pending = undefined;
          pending.resolve({ ...outcome, created: msg.created as DocCommitOutcome['created'], refs: msg.refs });
          this.#pump();
          return;
        }
        // Local apply failed → #applyOps already asked for a resync; the ops stay committed on the server.
        // Wait for the resync welcome (bounded 10s) so outcome.doc = the REAL doc, not a stand-in replica.
        pending.awaitDoc = {
          created: msg.created,
          refs: msg.refs,
          timer: setTimeout(() => {
            if (this.#pending !== pending || !pending.awaitDoc) return;
            pending.awaitDoc = undefined;
            this.#pending = undefined;
            pending.reject(
              new LakarError('EXEC_ERROR', 'the server acked the commit but fresh state (resync) did not arrive within 10 seconds', {
                hint: 'the server may already have applied the change; use inspect/list_boards to see the current state',
                retryable: true,
              }),
            );
            this.#pump();
          }, 10_000),
        };
        pending.awaitDoc.timer.unref();
        return;
      }
      case 'rejected': {
        const pending = this.#pending;
        if (!pending) return;
        if (!pending.retried) {
          // Stale baseRev: resync then REBUILD the payload on a fresh replica ONCE (second retry →
          // CONFLICT). Old ops are not replayed verbatim — content-derived ops (setComments, execute)
          // are built from the fresh doc so they do not overwrite peer edits that landed during the resync.
          pending.retried = true;
          pending.resend = true;
          pending.built = undefined;
          this.#resync();
          return;
        }
        this.#pending = undefined;
        pending.reject(
          new LakarError('CONFLICT', `ops rejected by the server twice (room rev is now ${msg.rev}) — document refreshed`, {
            hint: 'another change got in first; use inspect/list_boards to see the current state, then repeat',
            retryable: false,
          }),
        );
        this.#pump();
        return;
      }
      case 'opError': {
        const pending = this.#pending;
        this.#pending = undefined;
        // The server's wire code is validated against the enum — unknown codes map to a retryable EXEC_ERROR.
        const parsed = ErrorCode.safeParse(msg.error.code);
        const code = parsed.success ? parsed.data : 'EXEC_ERROR';
        pending?.reject(
          new LakarError(code, msg.error.message, {
            hint: msg.error.hint,
            retryable: code === 'EXEC_ERROR',
          }),
        );
        this.#pump();
        return;
      }
      case 'locked': {
        // Rejection form (`by`): our ops touch a node locked by another peer (advisory, TTL 2s).
        if (msg.by !== undefined && this.#pending) {
          const pending = this.#pending;
          this.#pending = undefined;
          pending.reject(
            new LakarError('CONFLICT', `ops touch a node locked by peer ${msg.by} (${cleanIds(msg.nodeIds).join(', ')})`, {
              hint: 'locks are temporary (TTL 2 seconds); try again shortly',
              retryable: true,
              detailCode: NODE_LOCKED_DETAIL,
            }),
          );
          this.#pump();
          return;
        }
        // Broadcast form (`peerId`, no `by`): another peer started editing this node → store it in that peer's `locks`.
        if (msg.by === undefined) this.#updateLocks(msg.peerId, msg.nodeIds, true);
        return;
      }
      case 'peer_join': {
        const admitted = this.#admitPeer(msg.peer);
        this.#peers.set(admitted.peerId, withLocks(admitted, cleanIds(admitted.locks)));
        this.#opts.hooks?.onPeers?.([...this.#peers.values()], this.#connected);
        return;
      }
      case 'peer_leave':
        this.#peers.delete(msg.peerId);
        this.#presenceRate.evict(msg.peerId);
        this.#opts.hooks?.onPeers?.([...this.#peers.values()], this.#connected);
        return;
      case 'peer': {
        // Presence is ephemeral and untrusted: huge payloads/floods are dropped at the client edge before
        // ActivityBus/React store them. Document/ops messages do not take this path.
        if (!this.#acceptPresence(msg.peerId, msg.presence)) return;
        const p = this.#peers.get(msg.peerId);
        if (p) p.presence = msg.presence;
        this.#opts.hooks?.onPresence?.(msg.peerId, msg.presence);
        return;
      }
      case 'unlocked':
        this.#updateLocks(msg.peerId, msg.nodeIds, false);
        return;
      default:
        return;
    }
  }

  /**
   * Add/remove another peer's node locks (`locked`/`unlocked` broadcast), then notify `onPeers`. Unknown peer,
   * ourselves, or no change → silent (no empty peers event).
   */
  #updateLocks(peerId: unknown, nodeIds: unknown, add: boolean): void {
    if (typeof peerId !== 'string' || peerId === this.#peerId) return;
    const peer = this.#peers.get(peerId);
    if (!peer) return;
    const ids = cleanIds(nodeIds);
    const prev = peer.locks ?? [];
    const next = add ? [...new Set([...prev, ...ids])].slice(0, PEER_LOCKS_MAX) : prev.filter((id) => !ids.includes(id));
    if (next.length === prev.length && next.every((id, i) => id === prev[i])) return;
    this.#peers.set(peerId, withLocks(peer, next));
    this.#opts.hooks?.onPeers?.([...this.#peers.values()], this.#connected);
  }

  /** Reject in-flight + queued commits (connection lost, fatal, or client closed). Idempotent. */
  #failInFlight(err: Error): void {
    const pending = this.#pending;
    this.#pending = undefined;
    if (pending?.awaitDoc) {
      clearTimeout(pending.awaitDoc.timer);
      pending.awaitDoc = undefined;
    }
    pending?.reject(err);
    for (const p of this.#queue.splice(0)) p.reject(err);
  }

  #onClose(code: number): void {
    const wasConnected = this.#connected;
    this.#connected = false;
    this.#ws = undefined;
    if (!this.#stopped && code === CLOSE_BAD_TOKEN) {
      // Wrong token/no such room = permanent: check BEFORE the generic failure so in-flight commits
      // and waitReady waiters are answered FORBIDDEN (not EXEC_ERROR "unreachable").
      this.#fatal = {
        code: 'FORBIDDEN',
        message: 'join token rejected by the sync server (room does not exist, wrong token, or room archived)',
        hint: 'use the room token from the create response (field `token` to edit, `viewToken` to read)',
      };
      const err = new LakarError('FORBIDDEN', this.#fatal.message, { hint: this.#fatal.hint });
      this.#opts.hooks?.onFatal?.(this.#fatal);
      this.#failInFlight(err);
      for (const w of this.#readyWaiters.splice(0)) w.reject(err);
      return;
    }
    // In-flight and queued commits fail as retryable — the document state is unchanged from the client's side.
    this.#failInFlight(unavailable(this.url));
    if (this.#stopped) return;
    if (wasConnected || this.#peers.size) this.#opts.hooks?.onPeers?.([...this.#peers.values()], false);
    this.#scheduleReconnect();
  }

  /** Queue an ops commit (FIFO, one in flight); called by DocTransport through `backend.commit`. */
  #enqueueCommit(build: CommitBuild): Promise<DocCommitOutcome> {
    if (this.#fatal) return Promise.reject(new LakarError(this.#fatal.code, this.#fatal.message, { hint: this.#fatal.hint }));
    if (!this.#connected || !this.#replica) return Promise.reject(unavailable(this.url));
    return new Promise<DocCommitOutcome>((resolve, reject) => {
      const pending: PendingCommit = { build, built: undefined, retried: false, resend: false, gen: 0, awaitDoc: undefined, resolve, reject };
      if (this.#pending) {
        // The write path is already serialized by DocTransport's DocumentLocks — queue defensively for any other use.
        this.#queue.push(pending);
        return;
      }
      this.#pending = pending;
      this.#sendOps(pending);
    });
  }

  /** Process the next queued commit (called on every settle: ack/rejected/opError/locked). */
  #pump(): void {
    if (this.#pending || !this.#connected) return;
    const next = this.#queue.shift();
    if (!next) return;
    this.#pending = next;
    this.#sendOps(next);
  }

  /**
   * Build the ops payload on the latest replica and send `{type:'ops', baseRev, ops, desc}`.
   * `baseRev` is ALWAYS the rev of the document `build` used (captured before the await) — a broadcast that
   * lands between build and send at worst makes the server answer `rejected` (resync +
   * rebuild on a fresh replica), never ops built on R sent with baseRev R+1.
   */
  #sendOps(pending: PendingCommit): void {
    const gen = ++pending.gen;
    const go = async () => {
      if (this.#pending !== pending || pending.gen !== gen || pending.resend) return;
      const base = this.#replica?.doc;
      if (!base) return;
      let payload;
      try {
        payload = await pending.build(base);
      } catch (e) {
        // Payload failed to build on this replica (mutator/preview threw) → fail the commit instead of sending.
        if (this.#pending === pending) {
          this.#pending = undefined;
          pending.reject(e);
          this.#pump();
        }
        return;
      }
      if (this.#pending !== pending || pending.gen !== gen || pending.resend || !this.#replica) return;
      if (payload === null) {
        // Nothing to write on the fresh replica (e.g. idempotent resolve after resync):
        // the commit finishes without a new rev, outcome = the replica as is (the real doc, not a stand-in).
        const { doc } = this.#replica;
        this.#pending = undefined;
        pending.resolve({ doc, inverse: [], created: [], refs: {} });
        this.#pump();
        return;
      }
      const wait = payload.ops.length ? this.#opts.beforeSend?.(payload.ops) : undefined;
      if (wait) {
        await wait.catch(() => undefined);
        if (this.#pending !== pending || pending.gen !== gen || pending.resend || !this.#replica) return;
        // Another peer committed while we waited: rebuild on the current replica instead of spending the `rejected` retry.
        if (this.#replica.doc !== base) return this.#sendOps(pending);
      }
      pending.built = { ...payload, baseRev: base.rev };
      const send = () => {
        if (this.#pending !== pending || pending.gen !== gen || pending.resend || pending.built === undefined) return;
        this.#send({ type: 'ops', baseRev: pending.built.baseRev, ops: pending.built.ops, desc: pending.built.description });
      };
      // The payload is built RIGHT AWAY (based on the caller's intent); only the send is delayed by the test hook.
      const delay = this.#opts.sendDelayMs;
      if (delay === undefined) send();
      else setTimeout(send, delay).unref();
    };
    void go();
  }

  // -------------------------------------------------------------------------
  // DocTransportBackend (DocTransport calls this directly — do not throw through the public API)
  // -------------------------------------------------------------------------

  doc(): LakarDocument {
    if (!this.#replica) throw unavailable(this.url);
    return this.#replica.doc;
  }

  slug(): string {
    return this.#opts.slug ?? this.#replica?.doc.id ?? 'room';
  }

  commit(build: CommitBuild): Promise<DocCommitOutcome> {
    return this.#enqueueCommit(build);
  }

  // -------------------------------------------------------------------------
  // Public API (registry + mcp wrapper)
  // -------------------------------------------------------------------------

  /** Dynamic agent name provider (mcp: harness header); also passed on to DocTransport. */
  setAgent(provider: () => string | undefined): void {
    this.#peerNameFn = provider;
    this.backend.setAgent(() => provider());
  }

  /** Send this client's presence (viewer cursor/selection) to all peers. */
  sendPresence(presence: unknown): void {
    this.#send({ type: 'presence', presence });
  }

  /**
   * Commit raw ops as is (viewer-style `/viewer/docs/:slug/ops` route): the client's explicit ops are
   * sent verbatim — also when resent after rejected+resync (the client asked for those ops, not something
   * derived from the document). Replica-DERIVED mutations (`setComments` full replace, `insertPage` with minted IDs) MUST go through
   * `commit(build)` so the payload is rebuilt on a fresh replica and does not overwrite peer edits.
   */
  commitOps(ops: DocOp[], description: string): Promise<DocCommitOutcome> {
    return this.#enqueueCommit(async () => ({ ops, description }));
  }

  /** Room transport status (`/status` shape + fields `transport:'server'`, server, room, rev, peers). */
  async status<T>(): Promise<ApiResult<T>> {
    return {
      ok: true,
      data: {
        version: LAKAR_VERSION,
        schemaVersion: SCHEMA_VERSION,
        node: process.version,
        pid: process.pid,
        startedAt: this.#startedAt.toISOString(),
        uptimeSec: Math.floor((Date.now() - this.#startedAt.getTime()) / 1000),
        transport: 'server',
        server: this.url,
        room: maskToken(this.token),
        connected: this.#connected,
        ...(this.#replica ? { rev: this.#replica.rev } : {}),
        peers: this.#peers.size,
      } as T,
    };
  }

  /** Route → DocTransport on the replica (clear error when fatal/disconnected). */
  async call<T>(path: string, body: unknown = {}): Promise<ApiResult<T>> {
    if (this.#fatal) {
      return { ok: false, error: { code: this.#fatal.code, message: this.#fatal.message, hint: this.#fatal.hint ?? '', retryable: false } };
    }
    if (!this.#connected || !this.#replica) {
      const e = unavailable(this.url);
      return { ok: false, error: { code: e.code, message: e.message, hint: e.hint, retryable: true } };
    }
    return this.backend.call<T>(path, body);
  }

  // -------------------------------------------------------------------------
  // Registry/test access
  // -------------------------------------------------------------------------

  /** Latest stored document replica (undefined before the first welcome). */
  get replica(): LakarDocument | undefined {
    return this.#replica?.doc;
  }

  /** Replica rev (same as `doc.rev`). */
  get rev(): number | undefined {
    return this.#replica?.rev;
  }

  /** Peers in the room, this client included. */
  get peerList(): RoomPeer[] {
    return [...this.#peers.values()];
  }

  /** This client's peerId (known after welcome). */
  get peerId(): string | undefined {
    return this.#peerId;
  }

  /** This client's access in the room (`edit` = edit token, `view` = viewToken); known after welcome. */
  get access(): 'edit' | 'view' | undefined {
    return this.#peerId !== undefined ? this.#peers.get(this.#peerId)?.access : undefined;
  }

  /** Number of peers in the room, this client included. */
  get peers(): number {
    return this.#peers.size;
  }

  /** true when the WS connection is alive and the welcome has arrived. */
  get connected(): boolean {
    return this.#connected;
  }

  /** Permanent error (wrong token / schema skew), if any. */
  get fatal(): RoomFatal | undefined {
    return this.#fatal;
  }

  /** Wait for the first/next welcome (join/tests). Rejects on fatal (wrong token) or a closed client. */
  waitReady(): Promise<void> {
    if (this.#fatal) return Promise.reject(new Error(this.#fatal.message));
    if (this.#connected) return Promise.resolve();
    return new Promise((resolve, reject) => this.#readyWaiters.push({ resolve, reject }));
  }

  /** Stop the client: close WS, reject pending commits + waitReady waiters, turn reconnect off. */
  close(): void {
    this.#stopped = true;
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = undefined;
    // Rejected explicitly here (not only via #onClose): ws may never have been OPEN, so the
    // close event does not always fire — waiters and commits must not hang forever.
    this.#failInFlight(unavailable(this.url));
    for (const w of this.#readyWaiters.splice(0)) w.reject(new Error('RoomClient closed before welcome'));
    this.#opts.hooks?.onPeers?.([], false);
    this.#ws?.close();
    this.#ws = undefined;
  }
}
