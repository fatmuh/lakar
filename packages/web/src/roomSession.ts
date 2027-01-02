// `@lakar/sync` room client in the browser (spec-web-client): a compact port of lakard's `RoomClient`
// (packages/daemon/src/room-client.ts) without Node/`ws`/DocTransport. Keeps a room document replica over
// WebSocket `/room/<token>` and commits viewer ops.
//
// DETERMINISTIC CONTRACT (@lakar/sync protocol.ts): broadcast ops and own ops (seed/`at` in `ack`) MUST be
// applied through transact(doc, ops, {random: seededRandom(seed), now: () => new Date(at)}) — different minted IDs
// per peer = diverged replicas. Rev gap / failed apply → `{type:'resync'}` → a new welcome replaces the state.
//
// Commits: FIFO, one in flight. The payload is BUILT on the latest replica each time it is sent (`build`), so a
// resend after `rejected`+resync (once) does not replay a payload derived from a stale clone.
import { applyOps, transact } from '@lakar/core';
import { ErrorCode, LakarDocument, LakarError, OPS_MAX, sanitizePeerDisplayName, seededRandom, type DocOp } from '@lakar/schema';

export type RoomPeer = { peerId: string; name: string; kind: 'human' | 'agent'; access: 'edit' | 'view'; presence?: unknown; locks?: string[] };

/** Commit result for route responses (same shape as daemon `DocCommitOutcome`). */
export type CommitOutcome = { doc: LakarDocument; inverse: DocOp[]; created: unknown[]; refs: Record<string, string> };
export type CommitPayload = { ops: DocOp[]; description: string };
/** Payload builder on the latest replica; `null` = nothing to write. */
export type CommitBuild = (doc: LakarDocument) => CommitPayload | null;

export type RoomFatal = { code: ErrorCode; message: string; hint?: string };

export type RoomSessionHooks = {
  /** The replica changed (welcome/resync/ops broadcast/our commit); `prev` undefined = first welcome. */
  onDoc?: (doc: LakarDocument, prev: LakarDocument | undefined) => void;
  onPeers?: (peers: RoomPeer[], connected: boolean) => void;
  onPresence?: (peerId: string, presence: unknown) => void;
  onFatal?: (fatal: RoomFatal) => void;
};

/** Minimal WebSocket (browser; tests inject a fake). */
export type SocketLike = {
  readonly readyState: number;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: { code: number }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  send(data: string): void;
  close(): void;
};
export type SocketCtor = new (url: string) => SocketLike;

export type RoomSessionOptions = {
  name?: string;
  hooks?: RoomSessionHooks;
  WebSocket?: SocketCtor;
  reconnectBaseMs?: number;
  reconnectMaxMs?: number;
  /** Time limit for the resync welcome after an ack whose local apply failed. */
  awaitDocMs?: number;
};

/** WS close code: wrong token/room does not exist (@lakar/sync CLOSE_BAD_TOKEN). */
const CLOSE_BAD_TOKEN = 4001;
/** WS close code: room archived (CLOSE_ROOM_GONE of @lakar/sync). */
const CLOSE_ROOM_GONE = 4000;
const OPEN = 1;
/** `detailCode` of ops rejected because another peer locked the node (same as daemon). */
export const NODE_LOCKED_DETAIL = 'NODE_LOCKED';
const PEER_LOCKS_MAX = 500;
/** Presence size limit of one peer (same as daemon). */
export const PRESENCE_JSON_MAX = 16 * 1024;
/** Presence message limit per peer per second. */
const PRESENCE_RATE_MAX = 30;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStr = (v: unknown, max = 512): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;
const isRev = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const isId = (v: unknown): v is string => isStr(v, 200);

const cleanIds = (raw: unknown): string[] =>
  Array.isArray(raw) ? [...new Set(raw.filter((id): id is string => typeof id === 'string' && id.length > 0 && id.length <= 200))].slice(0, PEER_LOCKS_MAX) : [];

const withLocks = (peer: RoomPeer, locks: string[]): RoomPeer => {
  const { locks: _old, ...rest } = peer;
  return locks.length ? { ...rest, locks } : rest;
};

/** Is the presence small enough to store/forward to the UI? */
export function presenceWithinLimit(presence: unknown): boolean {
  if (presence === undefined) return false;
  try {
    return (JSON.stringify(presence)?.length ?? 0) <= PRESENCE_JSON_MAX;
  } catch {
    return false;
  }
}

function validPeer(v: unknown): RoomPeer | undefined {
  if (!isObj(v) || !isId(v.peerId) || !isStr(v.name, 200)) return undefined;
  if (v.kind !== 'human' && v.kind !== 'agent') return undefined;
  if (v.access !== 'edit' && v.access !== 'view') return undefined;
  const out: RoomPeer = { peerId: v.peerId, name: sanitizePeerDisplayName(v.name) ?? 'peer', kind: v.kind, access: v.access };
  if (v.presence !== undefined && presenceWithinLimit(v.presence)) out.presence = v.presence;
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

type ServerMessage =
  | { type: 'welcome'; peerId: string; rev: number; doc: unknown; peers: RoomPeer[] }
  | { type: 'peer_join'; peer: RoomPeer }
  | { type: 'peer_leave'; peerId: string }
  | { type: 'ack'; rev: number; refs: Record<string, string>; created: unknown[]; seed: string; at: string }
  | { type: 'ops'; rev: number; ops: DocOp[]; seed: string; at: string }
  | { type: 'rejected'; rev: number }
  | { type: 'opError'; error: { code: string; message: string; hint?: string | undefined } }
  | { type: 'peer'; peerId: string; presence: unknown }
  | { type: 'locked'; peerId?: string | undefined; by?: string | undefined; nodeIds: string[] }
  | { type: 'unlocked'; peerId: string; nodeIds: string[] };

/** Parse + validate the outer bounds of a server message; `doc`/`ops` are validated by schema/core when used. */
export function parseServerMessage(raw: unknown): ServerMessage | undefined {
  if (typeof raw !== 'string') return undefined;
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!isObj(v) || typeof v.type !== 'string') return undefined;
  switch (v.type) {
    case 'welcome': {
      if (!isId(v.peerId) || !isRev(v.rev) || !isObj(v.doc) || !Array.isArray(v.peers) || v.peers.length > 500) return undefined;
      return { type: 'welcome', peerId: v.peerId, rev: v.rev, doc: v.doc, peers: v.peers.map(validPeer).filter((x): x is RoomPeer => x !== undefined) };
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
      if (!isRev(v.rev) || !Array.isArray(v.ops) || v.ops.length > OPS_MAX || !isStr(v.seed, 200) || !isStr(v.at, 100)) return undefined;
      return { type: 'ops', rev: v.rev, ops: v.ops as DocOp[], seed: v.seed, at: v.at };
    case 'rejected':
      return isRev(v.rev) ? { type: 'rejected', rev: v.rev } : undefined;
    case 'opError':
      if (!isObj(v.error) || !isStr(v.error.code, 100) || typeof v.error.message !== 'string' || v.error.message.length > 2000) return undefined;
      return { type: 'opError', error: { code: v.error.code, message: v.error.message, hint: typeof v.error.hint === 'string' ? v.error.hint.slice(0, 1000) : undefined } };
    case 'peer':
      return isId(v.peerId) ? { type: 'peer', peerId: v.peerId, presence: v.presence } : undefined;
    case 'locked': {
      const ids = cleanIds(v.nodeIds);
      return Array.isArray(v.nodeIds) ? { type: 'locked', peerId: isId(v.peerId) ? v.peerId : undefined, by: typeof v.by === 'string' ? (sanitizePeerDisplayName(v.by) ?? 'peer') : undefined, nodeIds: ids } : undefined;
    }
    case 'unlocked':
      return isId(v.peerId) && Array.isArray(v.nodeIds) ? { type: 'unlocked', peerId: v.peerId, nodeIds: cleanIds(v.nodeIds) } : undefined;
    default:
      return undefined;
  }
}

/** URL prefix of room images on the sync server (spec-room-assets); permission is the token in the URL, same as its WebSocket. */
export const roomAssetBase = (server: string, token: string): string => `${server.replace(/^ws(s?):/i, 'http$1:')}/api/rooms/${encodeURIComponent(token)}/assets/`;

/** http(s)/ws(s) server → ws(s) origin without path/credentials; invalid → Error. */
export function normalizeRoomServer(url: string): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new Error(`invalid server URL ${JSON.stringify(url)}`);
  }
  const proto = ({ 'http:': 'ws:', 'https:': 'wss:', 'ws:': 'ws:', 'wss:': 'wss:' } as Record<string, string>)[u.protocol];
  if (!proto) throw new Error(`protocol ${u.protocol} is not supported — use ws(s):// or http(s)://`);
  if (u.pathname !== '/' && u.pathname !== '') throw new Error(`URL ${JSON.stringify(url)} contains a path — use the origin only`);
  return `${proto}//${u.host}`;
}

/** Deterministic commit seed (protocol contract). */
export async function applySeeded(doc: LakarDocument, ops: DocOp[], seed: string, at: string, sessionId: string, description: string): Promise<CommitOutcome> {
  const committed = await transact(doc, { sessionId, description, random: seededRandom(seed), now: () => new Date(at) }, (tx) => applyOps(tx, ops));
  return { doc: committed.doc, inverse: committed.inverse, created: committed.created, refs: committed.value.refs };
}

const unavailable = () =>
  new LakarError('EXEC_ERROR', 'Lost connection to the sync server — reconnecting', { hint: 'your change was not saved; try again once the connection is back', retryable: true });

type Pending = {
  build: CommitBuild;
  built: (CommitPayload & { baseRev: number }) | undefined;
  retried: boolean;
  resend: boolean;
  awaitDoc: { created: unknown[]; refs: Record<string, string>; timer: ReturnType<typeof setTimeout> } | undefined;
  resolve: (o: CommitOutcome) => void;
  reject: (e: unknown) => void;
};

export class RoomSession {
  readonly server: string;
  readonly token: string;
  readonly #opts: RoomSessionOptions;
  readonly #WS: SocketCtor;
  #ws: SocketLike | undefined;
  #replica: LakarDocument | undefined;
  #peerId: string | undefined;
  readonly #peers = new Map<string, RoomPeer>();
  #connected = false;
  #fatal: RoomFatal | undefined;
  #stopped = false;
  #attempt = 0;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #tail: Promise<void> = Promise.resolve();
  #pending: Pending | undefined;
  readonly #queue: Pending[] = [];
  readonly #readyWaiters: { resolve: () => void; reject: (e: Error) => void }[] = [];
  readonly #presenceHits = new Map<string, number[]>();

  constructor(server: string, token: string, options: RoomSessionOptions = {}) {
    if (!token) throw new Error('empty room token');
    this.server = normalizeRoomServer(server);
    this.token = token;
    this.#opts = options;
    const WS = options.WebSocket ?? (globalThis as unknown as { WebSocket?: SocketCtor }).WebSocket;
    if (!WS) throw new Error('WebSocket is not available');
    this.#WS = WS;
    this.#connect();
  }

  #wsUrl(): string {
    const u = new URL(`${this.server}/room/${encodeURIComponent(this.token)}`);
    u.searchParams.set('name', this.#opts.name ?? 'Guest');
    u.searchParams.set('kind', 'human');
    return u.toString();
  }

  #connect(): void {
    if (this.#stopped || this.#fatal) return;
    let ws: SocketLike;
    try {
      ws = new this.#WS(this.#wsUrl());
    } catch {
      this.#scheduleReconnect();
      return;
    }
    this.#ws = ws;
    // Serial: async apply must not race a newer welcome/resync.
    ws.onmessage = (ev) => {
      this.#tail = this.#tail.then(() => this.#onMessage(ev.data)).catch(() => {});
    };
    ws.onclose = (ev) => {
      if (this.#ws === ws) this.#onClose(ev.code);
    };
    ws.onerror = () => {};
  }

  #scheduleReconnect(): void {
    if (this.#stopped || this.#fatal) return;
    const base = this.#opts.reconnectBaseMs ?? 500;
    const max = this.#opts.reconnectMaxMs ?? 30_000;
    const delay = Math.min(base * 2 ** this.#attempt, max);
    this.#attempt += 1;
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      this.#connect();
    }, delay);
  }

  #send(msg: Record<string, unknown>): void {
    if (this.#ws?.readyState === OPEN) this.#ws.send(JSON.stringify(msg));
  }

  #resync(): void {
    this.#send({ type: 'resync' });
  }

  #setFatal(fatal: RoomFatal): void {
    this.#fatal = fatal;
    this.#opts.hooks?.onFatal?.(fatal);
    const err = new LakarError(fatal.code, fatal.message, fatal.hint !== undefined ? { hint: fatal.hint } : {});
    this.#failInFlight(err);
    for (const w of this.#readyWaiters.splice(0)) w.reject(err);
  }

  async #applyOps(ops: DocOp[], seed: string, at: string): Promise<CommitOutcome | undefined> {
    const base = this.#replica;
    if (!base) return undefined;
    try {
      const outcome = await applySeeded(base, ops, seed, at, `room-${this.#peerId ?? 'join'}`, 'room broadcast');
      if (this.#replica !== base) {
        this.#resync();
        return undefined;
      }
      this.#replica = outcome.doc;
      this.#opts.hooks?.onDoc?.(outcome.doc, base);
      return outcome;
    } catch {
      this.#resync();
      return undefined;
    }
  }

  #allowPresence(peerId: string, presence: unknown): boolean {
    if (!presenceWithinLimit(presence)) return false;
    const t = Date.now();
    const hits = (this.#presenceHits.get(peerId) ?? []).filter((x) => t - x < 1000);
    if (hits.length >= PRESENCE_RATE_MAX) return false;
    hits.push(t);
    this.#presenceHits.set(peerId, hits);
    return true;
  }

  #emitPeers(): void {
    this.#opts.hooks?.onPeers?.([...this.#peers.values()], this.#connected);
  }

  async #onMessage(raw: unknown): Promise<void> {
    const msg = parseServerMessage(raw);
    if (!msg) return;
    switch (msg.type) {
      case 'welcome': {
        let doc: LakarDocument;
        try {
          doc = LakarDocument.parse(msg.doc);
        } catch (e) {
          this.#setFatal({
            code: 'VERSION_MISMATCH',
            message: `This file was saved by a newer version of Lakar (${e instanceof Error ? e.message : String(e)})`,
            hint: 'reload the page to get the latest web app',
          });
          this.#ws?.close();
          return;
        }
        const prev = this.#replica;
        this.#replica = doc;
        this.#peerId = msg.peerId;
        this.#peers.clear();
        this.#presenceHits.clear();
        for (const p of msg.peers) this.#peers.set(p.peerId, p);
        this.#connected = true;
        this.#attempt = 0;
        this.#opts.hooks?.onDoc?.(doc, prev);
        this.#emitPeers();
        for (const w of this.#readyWaiters.splice(0)) w.resolve();
        const pending = this.#pending;
        if (pending?.awaitDoc) {
          const { created, refs, timer } = pending.awaitDoc;
          clearTimeout(timer);
          pending.awaitDoc = undefined;
          this.#pending = undefined;
          pending.resolve({ doc, inverse: [], created, refs });
          this.#pump();
        } else if (pending?.resend) {
          pending.resend = false;
          this.#sendOps(pending);
        }
        return;
      }
      case 'ops': {
        if (!this.#replica) return;
        if (msg.rev !== this.#replica.rev + 1) {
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
          this.#pending = undefined;
          this.#resync();
          pending.reject(new LakarError('CONFLICT', 'Someone else changed the file at the same moment — it was refreshed', { hint: 'try the change again', retryable: true }));
          this.#pump();
          return;
        }
        const outcome = await this.#applyOps(pending.built?.ops ?? [], msg.seed, msg.at);
        if (outcome) {
          this.#pending = undefined;
          pending.resolve({ ...outcome, created: msg.created, refs: msg.refs });
          this.#pump();
          return;
        }
        // Committed on the server but the local apply failed → wait for the resync welcome (real doc), time limited.
        pending.awaitDoc = {
          created: msg.created,
          refs: msg.refs,
          timer: setTimeout(() => {
            if (this.#pending !== pending || !pending.awaitDoc) return;
            pending.awaitDoc = undefined;
            this.#pending = undefined;
            pending.reject(new LakarError('EXEC_ERROR', 'The change was saved but the file did not refresh in time', { hint: 'reload the page to see the latest version', retryable: true }));
            this.#pump();
          }, this.#opts.awaitDocMs ?? 10_000),
        };
        return;
      }
      case 'rejected': {
        const pending = this.#pending;
        if (!pending) return;
        if (!pending.retried) {
          pending.retried = true;
          pending.resend = true;
          pending.built = undefined;
          this.#resync();
          return;
        }
        this.#pending = undefined;
        pending.reject(new LakarError('CONFLICT', 'Someone else changed the file first — it was refreshed', { hint: 'try the change again', retryable: false }));
        this.#pump();
        return;
      }
      case 'opError': {
        const pending = this.#pending;
        this.#pending = undefined;
        const parsed = ErrorCode.safeParse(msg.error.code);
        const code = parsed.success ? parsed.data : 'EXEC_ERROR';
        pending?.reject(new LakarError(code, msg.error.message, { ...(msg.error.hint !== undefined ? { hint: msg.error.hint } : {}), retryable: code === 'EXEC_ERROR' }));
        this.#pump();
        return;
      }
      case 'locked': {
        if (msg.by !== undefined && this.#pending) {
          const pending = this.#pending;
          this.#pending = undefined;
          pending.reject(
            new LakarError('CONFLICT', `${msg.by} is editing this layer right now`, { hint: 'try again in a moment', retryable: true, detailCode: NODE_LOCKED_DETAIL }),
          );
          this.#pump();
          return;
        }
        if (msg.by === undefined && msg.peerId !== undefined) this.#updateLocks(msg.peerId, msg.nodeIds, true);
        return;
      }
      case 'unlocked':
        this.#updateLocks(msg.peerId, msg.nodeIds, false);
        return;
      case 'peer_join':
        this.#peers.set(msg.peer.peerId, msg.peer);
        this.#emitPeers();
        return;
      case 'peer_leave':
        this.#peers.delete(msg.peerId);
        this.#presenceHits.delete(msg.peerId);
        this.#emitPeers();
        return;
      case 'peer': {
        if (!this.#allowPresence(msg.peerId, msg.presence)) return;
        const p = this.#peers.get(msg.peerId);
        if (p) p.presence = msg.presence;
        this.#opts.hooks?.onPresence?.(msg.peerId, msg.presence);
        return;
      }
    }
  }

  #updateLocks(peerId: string, nodeIds: string[], add: boolean): void {
    if (peerId === this.#peerId) return;
    const peer = this.#peers.get(peerId);
    if (!peer) return;
    const prev = peer.locks ?? [];
    const next = add ? [...new Set([...prev, ...nodeIds])].slice(0, PEER_LOCKS_MAX) : prev.filter((id) => !nodeIds.includes(id));
    if (next.length === prev.length && next.every((id, i) => id === prev[i])) return;
    this.#peers.set(peerId, withLocks(peer, next));
    this.#emitPeers();
  }

  #failInFlight(err: Error): void {
    const pending = this.#pending;
    this.#pending = undefined;
    if (pending?.awaitDoc) clearTimeout(pending.awaitDoc.timer);
    pending?.reject(err);
    for (const p of this.#queue.splice(0)) p.reject(err);
  }

  #onClose(code: number): void {
    const was = this.#connected;
    this.#connected = false;
    this.#ws = undefined;
    if (this.#stopped) return;
    if (code === CLOSE_BAD_TOKEN) {
      this.#setFatal({ code: 'FORBIDDEN', message: 'This invite link is not valid anymore', hint: 'the room may have been deleted or the link revoked — ask for a new link' });
      return;
    }
    if (code === CLOSE_ROOM_GONE && was) {
      // The owner archived the room — no point reconnecting.
      this.#setFatal({ code: 'NOT_FOUND', message: 'This file is no longer shared', hint: 'ask the owner for a new link' });
      return;
    }
    this.#failInFlight(unavailable());
    if (was || this.#peers.size) this.#emitPeers();
    this.#scheduleReconnect();
  }

  #sendOps(pending: Pending): void {
    if (this.#pending !== pending || pending.resend) return;
    const base = this.#replica;
    if (!base) return;
    let payload: CommitPayload | null;
    try {
      payload = pending.build(base);
    } catch (e) {
      this.#pending = undefined;
      pending.reject(e);
      this.#pump();
      return;
    }
    if (payload === null) {
      this.#pending = undefined;
      pending.resolve({ doc: base, inverse: [], created: [], refs: {} });
      this.#pump();
      return;
    }
    pending.built = { ...payload, baseRev: base.rev };
    this.#send({ type: 'ops', baseRev: base.rev, ops: payload.ops, desc: payload.description.slice(0, 200) });
  }

  #pump(): void {
    if (this.#pending || !this.#connected) return;
    const next = this.#queue.shift();
    if (!next) return;
    this.#pending = next;
    this.#sendOps(next);
  }

  // ---- Public API ----

  /** Commit ops built on the latest replica (FIFO, one in flight). */
  commit(build: CommitBuild): Promise<CommitOutcome> {
    if (this.#fatal) return Promise.reject(new LakarError(this.#fatal.code, this.#fatal.message, this.#fatal.hint !== undefined ? { hint: this.#fatal.hint } : {}));
    if (!this.#connected || !this.#replica) return Promise.reject(unavailable());
    return new Promise<CommitOutcome>((resolve, reject) => {
      const pending: Pending = { build, built: undefined, retried: false, resend: false, awaitDoc: undefined, resolve, reject };
      if (this.#pending) {
        this.#queue.push(pending);
        return;
      }
      this.#pending = pending;
      this.#sendOps(pending);
    });
  }

  /** Commit raw viewer ops as is (also when resending after rejected). */
  commitOps(ops: DocOp[], description: string): Promise<CommitOutcome> {
    return this.commit(() => ({ ops, description }));
  }

  /** Broadcast this client's presence (same wire shape as daemon: `{type:'presence', presence}`). */
  sendPresence(presence: unknown): void {
    if (!presenceWithinLimit(presence)) return;
    this.#send({ type: 'presence', presence });
  }

  get replica(): LakarDocument | undefined {
    return this.#replica;
  }
  get peerId(): string | undefined {
    return this.#peerId;
  }
  get peerList(): RoomPeer[] {
    return [...this.#peers.values()];
  }
  get access(): 'edit' | 'view' | undefined {
    return this.#peerId !== undefined ? this.#peers.get(this.#peerId)?.access : undefined;
  }
  get connected(): boolean {
    return this.#connected;
  }
  get fatal(): RoomFatal | undefined {
    return this.#fatal;
  }

  /** Wait for welcome; reject on fatal or close. */
  waitReady(): Promise<void> {
    if (this.#fatal) return Promise.reject(new LakarError(this.#fatal.code, this.#fatal.message, this.#fatal.hint !== undefined ? { hint: this.#fatal.hint } : {}));
    if (this.#connected) return Promise.resolve();
    return new Promise((resolve, reject) => this.#readyWaiters.push({ resolve, reject }));
  }

  /** Force a reconnect now (Retry button / network back). */
  reconnectNow(): void {
    if (this.#stopped || this.#fatal || this.#ws) return;
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#attempt = 0;
    this.#connect();
  }

  close(): void {
    this.#stopped = true;
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#failInFlight(unavailable());
    for (const w of this.#readyWaiters.splice(0)) w.reject(new Error('room closed'));
    const ws = this.#ws;
    this.#ws = undefined;
    ws?.close();
  }
}
