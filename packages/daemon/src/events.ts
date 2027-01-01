// Viewer activity stream (Viewer B slice 2): one event per tool call (start and finish) and per new session,
// delivered over SSE `GET /viewer/events`. Events are built from fastify hooks (`preHandler`/`onSend`) outside the
// handlers, so old routes, response bodies and error messages are unchanged. Events only carry the public session id
// (first 8 characters, like `/status`): the full id is the `x-lakar-session` header credential.
// Sync between windows: writes from the app (file management, folders, viewer session execute) are emitted as a
// `change` event (new kind, outside the `hello` ring) with the sending window's `origin` (header `x-lakar-origin`), so
// other viewer windows/tabs reload too and the sending window can ignore its own echo.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ServerResponse } from 'node:http';
import { SESSION_HEADER } from '@lakar/schema';
import type { BoundsTuple } from './inspect.js';
import type { Session, Sessions } from './sessions.js';

/** Number of recent events remembered for the `hello` snapshot. */
export const ACTIVITY_RING_MAX = 100;
/** SSE heartbeat interval (`: ping`). */
export const ACTIVITY_HEARTBEAT_MS = 15_000;
/** The viewer's own client: not emitted (Activity only shows agents, and the buffer is not flooded). */
export const VIEWER_CLIENT = 'lakar-viewer';
/** Header with the sending viewer window's id (random per window); passed through as is in the `change` event. */
export const ORIGIN_HEADER = 'x-lakar-origin';
const ORIGIN_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/** Window id from header `x-lakar-origin`; absent/invalid → undefined. */
export function originOf(headers: Record<string, string | string[] | undefined>): string | undefined {
  const v = headers[ORIGIN_HEADER];
  return typeof v === 'string' && ORIGIN_PATTERN.test(v) ? v : undefined;
}

/**
 * Agent harness header on `POST /sessions` (spec-canvas-agent-effects): MCP `clientInfo.name` (e.g. `claude-code`,
 * `codex-mcp-client`). A header, not a body field: old daemons ignore unknown headers, while `SessionBody`
 * `.strict()` rejects new fields.
 */
export const AGENT_HEADER = 'x-lakar-agent';
const AGENT_PATTERN = /^[!-~](?:[ -~]{0,62}[!-~])?$/;

/** Valid harness name (visible ASCII, ≤ 64, no leading/trailing spaces); also used when reading history from disk. */
export const isAgentName = (v: unknown): v is string => typeof v === 'string' && AGENT_PATTERN.test(v);

/** Harness name from header `x-lakar-agent` (visible ASCII, ≤ 64); absent/invalid → undefined. */
export function agentOf(headers: Record<string, string | string[] | undefined>): string | undefined {
  const v = headers[AGENT_HEADER];
  if (typeof v !== 'string') return undefined;
  const t = v.trim();
  return AGENT_PATTERN.test(t) ? t : undefined;
}

/**
 * Optional agent model header on `POST /sessions` (spec-design-batch item 4, design faoGf "Where does the model name
 * come from?"): e.g. `Opus 5.5`. Additive like `x-lakar-agent`: without the header the cursor shows only the harness name.
 */
export const MODEL_HEADER = 'x-lakar-model';

/** Model name from header `x-lakar-model` (visible ASCII + spaces, ≤ 64); absent/invalid → undefined. */
export function modelOf(headers: Record<string, string | string[] | undefined>): string | undefined {
  const v = headers[MODEL_HEADER];
  if (typeof v !== 'string') return undefined;
  const t = v.trim();
  return AGENT_PATTERN.test(t) ? t : undefined;
}

/** Old POST route → MCP tool name. */
export const TOOL_ROUTES: Readonly<Record<string, string>> = {
  '/docs/open': 'open_doc',
  '/execute': 'execute',
  '/screenshot': 'screenshot',
  '/boards': 'list_boards',
  '/inspect': 'inspect',
  '/export': 'export',
  '/skills/read': 'read_skill',
  '/layout-check': 'layout_check',
  '/viewer/visual-diff': 'visual_diff',
  '/icons/search': 'icon_search',
  '/viewer/icons/add': 'add_icons',
  '/photos/search': 'photo_search',
  '/viewer/selection': 'get_selection',
  '/viewer/selection/set': 'set_selection',
  '/viewer/export-code': 'export_code',
  '/viewer/export-svg': 'export_svg',
  '/viewer/paste': 'paste',
  '/viewer/write-html': 'write_html',
  '/viewer/code-prototypes/write': 'write_prototype',
  '/viewer/code-prototypes/read': 'read_prototype',
  '/viewer/code-prototypes/delete': 'delete_prototype',
  '/viewer/code-prototypes/screenshot': 'screenshot_prototype',
  '/viewer/import-url': 'import_url',
  '/viewer/documents': 'list_documents',
  '/viewer/documents/rename': 'rename_document',
  '/viewer/documents/move': 'move_documents',
  '/viewer/documents/folders': 'create_folder',
  '/viewer/documents/folders/rename': 'rename_folder',
  '/viewer/undo': 'undo',
  '/viewer/redo': 'redo',
  '/viewer/fix-check': 'fix_check',
  '/pages': 'list_pages',
  '/pages/switch': 'switch_page',
  '/pages/create': 'create_page',
  '/pages/tree': 'get_page_tree',
  '/comments': 'list_comments',
  '/comments/create': 'add_comment',
  '/comments/reply': 'reply_to_comment',
  '/comments/resolve': 'resolve_comment',
  '/comments/delete': 'delete_comment',
  '/comments/fix': 'fix_comment',
  '/analyze/colors': 'analyze_colors',
  '/analyze/typography': 'analyze_typography',
  '/analyze/clusters': 'analyze_clusters',
};

export const publicSessionId = (id: string) => id.slice(0, 8);

export type ActivitySession = {
  /** Public id (8 characters). */
  id: string;
  client?: string;
  /** Agent harness (`x-lakar-agent`), e.g. `claude-code`; the viewer uses it for the cursor name and color. */
  agent?: string;
  /** Agent model (`x-lakar-model`, optional), e.g. `Opus 5.5`; cursor tag "Claude Code · Opus 5.5". */
  model?: string;
  activeSlug?: string;
  createdAt: string;
  lastAt?: string;
  executes: number;
};

/** Number of check findings (error, warning). */
export type CallSummary = { error: number; warning: number };

export type CallStatus = 'running' | 'done' | 'warning' | 'error';

/** Target of a document mutation that one call committed successfully (spec-agent-working-indicator). */
export type CallMutation = {
  /** Boards touched by the commit. */
  boards?: string[];
  /** Ids of affected non-board nodes when known (position stays from `bounds` if present). */
  nodes?: string[];
};

export type ActivityCall = {
  callId: string;
  /** Public session id. */
  session: string;
  client?: string;
  /** Session's agent harness (see `ActivitySession.agent`). */
  agent?: string;
  tool: string;
  slug?: string;
  /** Execute label (3–8 words). */
  description?: string;
  /** Short argument: node id (inspect), board (screenshot), skill name, search query. */
  target?: string;
  status: CallStatus;
  startedAt: string;
  durationMs?: number;
  rev?: number;
  /** Ids of nodes created by execute. */
  created?: string[];
  /** Boards touched (execute) or checked (layout_check). */
  boards?: string[];
  /** Number of nodes changed (execute) or examined. */
  nodes?: number;
  /**
   * Measured position `[x, y, w, h]` relative to the board per node id (execute: `data.bounds`, max 60 entries; inspect: the
   * target node). Used by the viewer for the agent cursor and outline.
   */
  bounds?: Record<string, BoundsTuple>;
  /** Document commit made by this call (write tools only, not dry runs; spec-agent-working-indicator). */
  mutation?: CallMutation;
  summary?: CallSummary;
  error?: { code: string; message: string };
  /** Sending viewer window (only calls from the app: restore, pages). */
  origin?: string;
};

/** Kind of change from the app, for sync between windows. */
export type ChangeKind = 'create' | 'rename' | 'duplicate' | 'archive' | 'unarchive' | 'delete' | 'folders' | 'edit';

/**
 * Change from the app. `slug` = resulting document (rename: new slug, `from` = old slug; duplicate: the copy,
 * `from` = source). `archived` (delete) = an archived copy was deleted. `edit` = viewer session execute (rev + touched
 * boards). `folders` = folder metadata changed (`slug` filled for move).
 */
export type DocChange = {
  kind: ChangeKind;
  slug?: string;
  from?: string;
  archived?: boolean;
  rev?: number;
  boards?: string[];
  origin?: string;
};
export type ChangeEvent = { seq: number; type: 'change'; change: DocChange };

/** Canvas selection of document `slug` changed (AD-9): latest node addresses, document rev at that time, sending window. */
export type DocSelection = { slug: string; addresses: string[]; rev?: number; origin?: string };
export type SelectionEvent = { seq: number; type: 'selection'; selection: DocSelection };

/**
 * "Open tab" request (spec-agent-open-doc): `open_doc` without a slug creates a new document when no document is
 * focused. `origin` = the window that last reported focus (no origin = any window). A request only.
 */
export type DocOpenRequest = { slug: string; origin?: string };
export type OpenTabEvent = { seq: number; type: 'openTab'; openTab: DocOpenRequest };

/**
 * Room `slug`'s peer list or connection status changed (spec-collab-cloud story 5). `peers` = the full
 * current list including our own client; `connected` false = room WS down (peers stay, mark them dimmed).
 */
export type RoomPeer = {
  peerId: string;
  name: string;
  kind: 'human' | 'agent';
  access: 'edit' | 'view';
  presence?: unknown;
  /** Nodes currently locked by this peer (sync server advisory lock, short TTL while the peer edits). */
  locks?: string[];
};
/** `self` = peerId of our current connection (new on every welcome/reconnect) — the viewer uses it to mark its own chip. */
export type RoomPeers = { slug: string; connected: boolean; peers: RoomPeer[]; self?: string };
export type PeersEvent = { seq: number; type: 'peers'; peers: RoomPeers };

/**
 * Shared file images of `slug` (spec-room-assets): `arrived` = images that were missing can now be loaded;
 * `unshared` = images on this device that cannot be shared (`count` 0 = resolved).
 */
export type RoomAssetsChange = { slug: string; arrived?: string[]; unshared?: { count: number; reason: 'quota' | 'size' | 'rejected' } };
export type AssetsEvent = { seq: number; type: 'assets'; assets: RoomAssetsChange };

/** One room peer's presence changed (remote cursor/selection); `presence` = free payload sent by the peer. */
export type RoomPresence = { slug: string; peerId: string; presence: unknown };
export type PresenceEvent = { seq: number; type: 'presence'; presence: RoomPresence };

/**
 * Cloud sign-in status changed (spec-cloud-auth story C): sign-in/out at `/viewer/auth/*` so that
 * every viewer window reloads the Lakar Cloud block. `user` is present only when `signedIn`.
 * Additive (spec-first-run-signin task B): `reason:'expired'` marks a forced logout because the service
 * rejected the session (viewer: "session expired" toast, not the gate); `onboarding` tells other windows
 * that the onboarding marker changed (`POST /viewer/onboarding` skip / sign-in done).
 */
export type CloudAuthState = {
  signedIn: boolean;
  user?: { id: string; email: string; name?: string; avatarUrl?: string };
  reason?: 'expired';
  onboarding?: 'skipped' | 'completed';
};
export type AuthEvent = { seq: number; type: 'auth'; auth: CloudAuthState };

export type ActivityEvent = { seq: number; type: 'call'; call: ActivityCall } | { seq: number; type: 'session'; session: ActivitySession };
type ActivityPayload = { type: 'call'; call: ActivityCall } | { type: 'session'; session: ActivitySession };

/** All bus events: activity (ring) + app changes, selection, open tab, room, and auth (not in the ring). */
export type BusEvent = ActivityEvent | ChangeEvent | SelectionEvent | OpenTabEvent | PeersEvent | PresenceEvent | AssetsEvent | AuthEvent;
export type ActivityListener = (event: ActivityEvent) => void;
export type BusListener = (event: BusEvent) => void;

/**
 * In-process event bus: `ACTIVITY_RING_MAX` ring buffer + subscribers. `change` events are only broadcast (seq still
 * increases) to `subscribeAll` subscribers (SSE stream) and are not kept in the ring: the `hello` shape and old
 * `subscribe` subscribers are unchanged, and a reconnecting viewer reloads fully.
 */
export class ActivityBus {
  readonly #ring: ActivityEvent[] = [];
  /** Subscriber; `all` = also receives `change` events. */
  readonly #listeners = new Map<BusListener, { all: boolean }>();
  readonly #max: number;
  #seq = 0;
  /** Number of open viewer streams (`GET /viewer/events`). */
  #viewers = 0;
  /** Open streams per window origin (`?origin=`); an origin without streams is not here. */
  readonly #viewerOrigins = new Map<string, number>();
  constructor(max = ACTIVITY_RING_MAX) {
    this.#max = max;
  }
  emit(payload: ActivityPayload): ActivityEvent {
    const event = { seq: ++this.#seq, ...payload } as ActivityEvent;
    this.#ring.push(event);
    if (this.#ring.length > this.#max) this.#ring.splice(0, this.#ring.length - this.#max);
    this.#broadcast(event);
    return event;
  }
  /** Broadcast a change from the app (no ring). Empty fields are dropped. */
  change(change: DocChange): ChangeEvent {
    const clean = Object.fromEntries(Object.entries(change).filter(([, v]) => v !== undefined)) as DocChange;
    const event: ChangeEvent = { seq: ++this.#seq, type: 'change', change: clean };
    this.#broadcast(event);
    return event;
  }
  /** Broadcast a selection change (AD-9; no ring, `subscribeAll` only). Empty fields are dropped. */
  selection(selection: DocSelection): SelectionEvent {
    const clean = Object.fromEntries(Object.entries(selection).filter(([, v]) => v !== undefined)) as DocSelection;
    const event: SelectionEvent = { seq: ++this.#seq, type: 'selection', selection: clean };
    this.#broadcast(event);
    return event;
  }
  /** Broadcast a room peer/connection change (story 5; no ring, `subscribeAll` only). */
  peers(peers: RoomPeers): PeersEvent {
    const clean = Object.fromEntries(Object.entries(peers).filter(([, v]) => v !== undefined)) as RoomPeers;
    const event: PeersEvent = { seq: ++this.#seq, type: 'peers', peers: clean };
    this.#broadcast(event);
    return event;
  }
  /** Broadcast one room peer's presence (no ring, `subscribeAll` only). */
  presence(presence: RoomPresence): PresenceEvent {
    const event: PresenceEvent = { seq: ++this.#seq, type: 'presence', presence };
    this.#broadcast(event);
    return event;
  }
  /** Broadcast a shared file image change (no ring, `subscribeAll` only). */
  assets(assets: RoomAssetsChange): AssetsEvent {
    const event: AssetsEvent = { seq: ++this.#seq, type: 'assets', assets };
    this.#broadcast(event);
    return event;
  }
  /** Broadcast a cloud sign-in status change (story C; no ring, `subscribeAll` only). */
  auth(auth: CloudAuthState): AuthEvent {
    const clean = Object.fromEntries(Object.entries(auth).filter(([, v]) => v !== undefined)) as CloudAuthState;
    const event: AuthEvent = { seq: ++this.#seq, type: 'auth', auth: clean };
    this.#broadcast(event);
    return event;
  }
  /** Ask the viewer to open a document tab (no ring, `subscribeAll` only). Empty fields are dropped. */
  openTab(request: DocOpenRequest): OpenTabEvent {
    const clean = Object.fromEntries(Object.entries(request).filter(([, v]) => v !== undefined)) as DocOpenRequest;
    const event: OpenTabEvent = { seq: ++this.#seq, type: 'openTab', openTab: clean };
    this.#broadcast(event);
    return event;
  }
  /**
   * Record one open viewer stream (window origin if sent); returns its closer (idempotent). The closer
   * returns true when it was that origin's last stream (that window's focus may be dropped).
   */
  attachViewer(origin?: string): () => boolean {
    this.#viewers++;
    if (origin !== undefined) this.#viewerOrigins.set(origin, (this.#viewerOrigins.get(origin) ?? 0) + 1);
    let done = false;
    return () => {
      if (done) return false;
      done = true;
      this.#viewers--;
      if (origin === undefined) return false;
      const n = (this.#viewerOrigins.get(origin) ?? 1) - 1;
      if (n > 0) {
        this.#viewerOrigins.set(origin, n);
        return false;
      }
      this.#viewerOrigins.delete(origin);
      return true;
    };
  }
  /** Window `origin` still has an open stream. */
  hasViewer(origin: string): boolean {
    return this.#viewerOrigins.has(origin);
  }
  /** Number of open viewer streams (0 = the Lakar app is not running or not connected yet). */
  get viewerCount(): number {
    return this.#viewers;
  }
  #broadcast(event: BusEvent): void {
    for (const [l, { all }] of [...this.#listeners]) {
      if ((event.type === 'change' || event.type === 'selection' || event.type === 'openTab' || event.type === 'peers' || event.type === 'presence' || event.type === 'assets' || event.type === 'auth') && !all) continue;
      try {
        l(event);
      } catch {
        // a broken subscriber must not cut off the others
      }
    }
  }
  /** Recent events (max `ACTIVITY_RING_MAX`), ordered old → new. */
  recent(): ActivityEvent[] {
    return [...this.#ring];
  }
  /** Activity events (call, session). */
  subscribe(l: ActivityListener): () => void {
    return this.#add(l as BusListener, false);
  }
  /** Activity events + `change`, `selection`, `openTab`, `peers`, `presence`, `assets`, and `auth` events. */
  subscribeAll(l: BusListener): () => void {
    return this.#add(l, true);
  }
  #add(l: BusListener, all: boolean): () => void {
    this.#listeners.set(l, { all });
    return () => {
      this.#listeners.delete(l);
    };
  }
  get listenerCount(): number {
    return this.#listeners.size;
  }
}

export const sessionSnapshot = (s: Session): ActivitySession => ({
  id: publicSessionId(s.id),
  ...(s.client ? { client: s.client } : {}),
  ...(s.agent ? { agent: s.agent } : {}),
  ...(s.model ? { model: s.model } : {}),
  ...(s.activeSlug ? { activeSlug: s.activeSlug } : {}),
  createdAt: s.createdAt,
  ...(s.lastAt ? { lastAt: s.lastAt } : {}),
  executes: s.executes,
});

type Pending = { call: ActivityCall; t0: number; sessionId: string; emitted: boolean; boardId?: string; viewer?: { slug: string; origin?: string } };

/** Responses holding base64 PNG: not parsed on success (the HTTP status is enough). */
const BINARY_TOOLS = new Set(['screenshot', 'export']);

const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);
const obj = (v: unknown): Record<string, unknown> | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined);
const asSummary = (v: unknown): CallSummary | undefined => {
  const o = obj(v);
  return o && typeof o.error === 'number' && typeof o.warning === 'number' ? { error: o.error, warning: o.warning } : undefined;
};
const isTuple = (v: unknown): v is BoundsTuple => Array.isArray(v) && v.length === 4 && v.every((n) => typeof n === 'number' && Number.isFinite(n));
/** Map of id → 4-number tuple; invalid entries dropped, empty map → undefined. */
const boundsRecord = (v: unknown): Record<string, BoundsTuple> | undefined => {
  const o = obj(v);
  if (!o) return undefined;
  const out: Record<string, BoundsTuple> = {};
  for (const [id, b] of Object.entries(o)) if (id && isTuple(b)) out[id] = [b[0], b[1], b[2], b[3]];
  return Object.keys(out).length ? out : undefined;
};
const ids = (v: unknown): string[] | undefined => {
  if (!Array.isArray(v)) return undefined;
  const out = v.map((x) => (typeof x === 'string' ? x : str(obj(x)?.id))).filter((x): x is string => x !== undefined);
  return out;
};

const uniq = (list: readonly string[]): string[] => [...new Set(list.filter((x) => x.length > 0))];

/**
 * Commit target for the "agent is working" indicator (spec-agent-working-indicator). Dry runs and read-only calls
 * produce no field. Node positions are not duplicated here: the old `bounds` stays their source when present.
 */
function mutationOf(tool: string, data: Record<string, unknown>): CallMutation | undefined {
  if (data.dryRun === true) return undefined;
  let boards: string[] = [];
  let nodes: string[] = [];
  switch (tool) {
    case 'execute': {
      boards = ids(obj(data.check)?.boards) ?? [];
      const boardSet = new Set(boards);
      nodes = Object.keys(obj(data.bounds) ?? {}).filter((id) => !boardSet.has(id));
      break;
    }
    case 'paste':
    case 'import_url': {
      boards = ids(data.boards) ?? [];
      const boardSet = new Set(boards);
      nodes = (ids(data.created) ?? []).filter((id) => !boardSet.has(id));
      break;
    }
    case 'fix_check': {
      const applied = Array.isArray(data.applied) ? data.applied : [];
      nodes = applied.map((x) => str(obj(x)?.nodeId)).filter((x): x is string => x !== undefined);
      // fix_check always returns a summary of checked boards; without an applied fix it is not a mutation.
      if (!nodes.length) return undefined;
      boards = ids(data.boards) ?? [];
      break;
    }
    case 'undo':
    case 'redo':
      boards = ids(data.boards) ?? [];
      break;
    default:
      return undefined;
  }
  boards = uniq(boards);
  nodes = uniq(nodes);
  if (!boards.length && !nodes.length) return undefined;
  return { ...(boards.length ? { boards } : {}), ...(nodes.length ? { nodes } : {}) };
}

/** URL for the Activity target: host + path only (query, fragment and credentials dropped). */
const urlTarget = (raw: string | undefined): string | undefined => {
  if (!raw) return undefined;
  try {
    const u = new URL(raw);
    return `${u.host}${u.pathname}`;
  } catch {
    return raw;
  }
};

/** Short argument per tool from the request body. */
function targetOf(tool: string, body: Record<string, unknown> | undefined): string | undefined {
  if (!body) return undefined;
  switch (tool) {
    case 'inspect':
      return str(body.id);
    case 'screenshot':
    case 'visual_diff':
      return str(body.boardId) ?? str(body.nodeId);
    case 'export':
    case 'export_code':
    case 'export_svg':
      return str(body.id);
    case 'paste':
      return str(body.parentId);
    case 'import_url':
      // Queries/credentials are not recorded in Activity (signed URLs can carry temporary tokens).
      return urlTarget(str(body.url));
    case 'layout_check':
    case 'fix_check':
      return str(body.boardId);
    case 'read_skill':
      return str(body.name);
    case 'switch_page':
    case 'get_page_tree':
      return str(body.page);
    case 'create_page':
    case 'create_folder':
    case 'rename_folder':
    case 'rename_document':
      return str(body.name);
    case 'add_icons': {
      const first = Array.isArray(body.icons) && body.icons.length === 1 ? obj(body.icons[0]) : undefined;
      return str(first?.name);
    }
    case 'move_documents':
      return str(body.folder);
    case 'add_comment':
      return str(body.nodeId) ?? str(body.pageId);
    case 'reply_to_comment':
    case 'resolve_comment':
    case 'fix_comment':
      return str(body.threadId);
    case 'write_prototype':
      return str(body.name) ?? str(body.id);
    case 'read_prototype':
    case 'delete_prototype':
    case 'screenshot_prototype':
      return str(body.id);
    case 'icon_search':
    case 'photo_search':
      return str(body.query);
    case 'set_selection': {
      const a = body.addresses;
      return Array.isArray(a) && typeof a[a.length - 1] === 'string' ? (a[a.length - 1] as string) : undefined;
    }
    default:
      return undefined;
  }
}

/** Complete the call with the AD-11 response result. */
function finish(call: ActivityCall, statusCode: number, json: unknown): ActivityCall {
  const body = obj(json);
  if (!body || body.ok !== true) {
    const err = obj(body?.error);
    return {
      ...call,
      status: 'error',
      error: { code: str(err?.code) ?? 'EXEC_ERROR', message: str(err?.message) ?? `HTTP ${statusCode}` },
    };
  }
  const data = obj(body.data) ?? {};
  const out: ActivityCall = { ...call, status: 'done' };
  if (typeof data.rev === 'number') out.rev = data.rev;
  switch (call.tool) {
    case 'open_doc':
    case 'fix_comment':
      // fix_comment: the result slug can differ from the session's active document (explicit slug in body) — the viewer
      // reloads the right document through `revChange`.
      if (str(data.slug)) out.slug = str(data.slug);
      break;
    case 'execute': {
      const created = ids(data.created);
      if (created) out.created = created;
      const check = obj(data.check);
      const boards = ids(check?.boards);
      if (boards) out.boards = boards;
      const bounds = obj(data.bounds);
      if (bounds) out.nodes = Object.keys(bounds).length + (typeof data.boundsTruncated === 'number' ? data.boundsTruncated : 0);
      const rects = boundsRecord(bounds);
      if (rects) out.bounds = rects;
      const summary = asSummary(check?.summary);
      if (summary) out.summary = summary;
      break;
    }
    case 'undo':
    case 'redo': {
      // spec-agent-undo: row title = the step's history label ("Undo: …"), touched boards for viewer reload.
      const steps = Array.isArray(data.undone) ? data.undone : Array.isArray(data.redone) ? data.redone : [];
      const verb = call.tool === 'undo' ? 'Undo' : 'Redo';
      const first = str(obj(steps[0])?.description);
      if (steps.length === 1 && first) out.description = `${verb}: ${first}`;
      else if (steps.length > 1) out.description = `${verb} ${steps.length} steps`;
      const boards = ids(data.boards);
      if (boards) out.boards = boards;
      break;
    }
    case 'layout_check':
    case 'fix_check': {
      const boards = ids(data.boards);
      if (boards) out.boards = boards;
      const summary = asSummary(data.summary);
      if (summary) out.summary = summary;
      break;
    }
    case 'inspect': {
      const node = obj(data.node);
      const id = str(node?.id);
      if (id) out.nodes = 1;
      const b = node?.bounds;
      if (id && isTuple(b)) out.bounds = { [id]: [b[0], b[1], b[2], b[3]] };
      if (str(data.boardId)) out.boards = [str(data.boardId)!];
      break;
    }
    case 'list_boards':
      if (Array.isArray(data.boards)) out.nodes = data.boards.length;
      break;
    case 'list_documents':
      if (Array.isArray(data.documents)) out.nodes = data.documents.length;
      break;
    case 'add_icons':
      if (Array.isArray(data.icons)) out.description = data.icons.length === 1 ? `Add icon ${str(obj(data.icons[0])?.icon) ?? ''}`.trim() : `Add ${data.icons.length} icons`;
      break;
    case 'move_documents':
      if (Array.isArray(data.slugs)) out.description = `Move ${data.slugs.length} file${data.slugs.length === 1 ? '' : 's'} to ${str(obj(data.folder)?.name) ?? 'Files'}`;
      break;
    case 'rename_document':
      // The session's active document changes slug too; the Activity row points at the file with its new name.
      if (out.slug !== undefined && out.slug === str(data.from) && str(data.slug)) out.slug = str(data.slug);
      break;
    case 'paste':
    case 'import_url': {
      // Agent paste/import: new nodes and touched boards, like execute.
      const created = ids(data.created);
      if (created) {
        out.created = created;
        out.nodes = created.length;
      }
      const boards = ids(data.boards);
      if (boards) out.boards = boards;
      break;
    }
    case 'get_selection':
    case 'set_selection': {
      // The viewer shows "… read your selection: {name}" (agent-on-canvas story 3): the document actually read
      // (the fallback can differ from the session's active document), the primary address (last selected), and the count.
      if (str(data.slug)) out.slug = str(data.slug);
      const addresses = Array.isArray(data.addresses) ? data.addresses.filter((a): a is string => typeof a === 'string') : undefined;
      if (addresses?.length) out.target = addresses[addresses.length - 1]!;
      if (addresses) out.nodes = addresses.length;
      break;
    }
  }
  const mutation = mutationOf(call.tool, data);
  if (mutation) out.mutation = mutation;
  if (out.summary && out.summary.error + out.summary.warning > 0) out.status = 'warning';
  return out;
}

export type ActivityHooksOptions = {
  sessions: Sessions;
  bus: ActivityBus;
  /** SSE heartbeat interval (default 15 s). */
  heartbeatMs?: number;
  now?: () => number;
  /** Document focused by the viewer: slug of the `running` event for `open_doc` without a slug. */
  focusedSlug?: () => string | undefined;
  /** The last stream of window `origin` closed (window closed/reloaded): that window's focus is dropped. */
  onViewerGone?: (origin: string) => void;
};

/**
 * Event hooks (`preHandler`/`onSend`/`onResponse`) for old tool routes + the SSE route `GET /viewer/events`.
 * Unknown session in `preHandler` → no event (the handler answers 401). A `running` event is always
 * paired: `onSend` closes it from the response, `onResponse` closes leftovers (e.g. dropped connection) as errors.
 */
export function registerActivityHooks(app: FastifyInstance, { sessions, bus, heartbeatMs = ACTIVITY_HEARTBEAT_MS, now = Date.now, focusedSlug, onViewerGone }: ActivityHooksOptions): void {
  const pending = new WeakMap<FastifyRequest, Pending>();
  let nextCall = 0;
  const callPrefix = Math.random().toString(36).slice(2, 8);

  const routeUrl = (req: FastifyRequest) => req.routeOptions.url;

  app.addHook('preHandler', async (req) => {
    if (req.method !== 'POST') return;
    const tool = TOOL_ROUTES[routeUrl(req) ?? ''];
    if (!tool) return;
    const session = sessions.peek(req.headers[SESSION_HEADER]);
    if (!session) return;
    if (session.client === VIEWER_CLIENT) {
      // Execute from the app (manual layers): not shown in Activity, but other windows need to reload.
      if (tool === 'execute' && session.activeSlug) {
        const origin = originOf(req.headers);
        const call: ActivityCall = { callId: '', session: publicSessionId(session.id), client: VIEWER_CLIENT, tool, status: 'running', startedAt: '' };
        pending.set(req, { call, t0: now(), sessionId: session.id, emitted: false, viewer: { slug: session.activeSlug, ...(origin ? { origin } : {}) } });
      }
      return;
    }
    const body = obj(req.body);
    let description: string | undefined;
    if (tool === 'execute') {
      description = str(body?.description);
      const editId = str(body?.editId);
      if (description === undefined && editId) description = str(session.failed.get(editId)?.description);
      description = description?.trim() || undefined;
    }
    // open_doc without a slug uses the viewer's focused document (if any); a new document is only known in the done event.
    // fix_comment may carry an explicit slug (mailbox — the agent closes it without open_doc on that slug).
    const slug = tool === 'open_doc' ? (str(body?.slug) ?? focusedSlug?.()) : tool === 'fix_comment' ? (str(body?.slug) ?? session.activeSlug) : session.activeSlug;
    const target = targetOf(tool, body);
    const t0 = now();
    const call: ActivityCall = {
      callId: `${callPrefix}-${++nextCall}`,
      session: publicSessionId(session.id),
      ...(session.client ? { client: session.client } : {}),
      ...(session.agent ? { agent: session.agent } : {}),
      tool,
      ...(slug ? { slug } : {}),
      ...(description ? { description } : {}),
      ...(target ? { target } : {}),
      status: 'running',
      startedAt: new Date(t0).toISOString(),
    };
    const boardId = tool === 'screenshot' ? str(body?.boardId) : undefined;
    pending.set(req, { call, t0, sessionId: session.id, emitted: false, ...(boardId ? { boardId } : {}) });
    bus.emit({ type: 'call', call });
  });

  app.addHook('onSend', async (req, reply, payload) => {
    if (req.method !== 'POST') return payload;
    const url = routeUrl(req);
    if (url === '/sessions') {
      if (reply.statusCode === 200 && typeof payload === 'string') {
        try {
          const id = str(obj(obj(JSON.parse(payload))?.data)?.sessionId);
          const s = id ? sessions.byId(id) : undefined;
          if (s && s.client !== VIEWER_CLIENT) bus.emit({ type: 'session', session: sessionSnapshot(s) });
        } catch {
          // payload is not JSON: ignore
        }
      }
      return payload;
    }
    const p = pending.get(req);
    if (!p || p.emitted) return payload;
    p.emitted = true;
    if (p.viewer) {
      // Viewer session: only successful executes are emitted, as a `change` of kind `edit`.
      if (reply.statusCode !== 200 || typeof payload !== 'string') return payload;
      try {
        const body = obj(JSON.parse(payload));
        const data = obj(body?.data);
        if (body?.ok === true && data && typeof data.rev === 'number') {
          const boards = ids(obj(data.check)?.boards);
          bus.change({ kind: 'edit', slug: p.viewer.slug, rev: data.rev, ...(boards ? { boards } : {}), ...(p.viewer.origin ? { origin: p.viewer.origin } : {}) });
        }
      } catch {
        // payload is not JSON: ignore
      }
      return payload;
    }
    const timed = { ...p.call, durationMs: Math.max(0, Math.round(now() - p.t0)) };
    let done: ActivityCall;
    if (BINARY_TOOLS.has(p.call.tool) && reply.statusCode === 200) {
      done = { ...timed, status: 'done', ...(p.boardId ? { boards: [p.boardId] } : {}) };
    } else {
      let json: unknown;
      try {
        json = typeof payload === 'string' ? JSON.parse(payload) : Buffer.isBuffer(payload) ? JSON.parse(payload.toString('utf8')) : undefined;
      } catch {
        json = undefined;
      }
      done = finish(timed, reply.statusCode, json);
    }
    bus.emit({ type: 'call', call: done });
    return payload;
  });

  // Safety net: requests that skip onSend (e.g. the client drops the connection).
  app.addHook('onResponse', async (req) => {
    const p = pending.get(req);
    if (!p || p.emitted) return;
    p.emitted = true;
    if (p.viewer) return;
    bus.emit({
      type: 'call',
      call: { ...p.call, status: 'error', durationMs: Math.max(0, Math.round(now() - p.t0)), error: { code: 'EXEC_ERROR', message: 'connection closed before the response was sent' } },
    });
  });

  /** Open SSE streams; closed when the server closes so `app.close()` does not hang. */
  const streams = new Set<ServerResponse>();
  app.addHook('preClose', async () => {
    for (const res of streams) res.end();
    streams.clear();
  });

  app.get('/viewer/events', (req, reply) => {
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-content-type-options': 'nosniff',
      // Anti-buffering proxy header (spec-collab-cloud): without it a reverse proxy (cloudflared/nginx) holds
      // the SSE stream — a viewer behind a tunnel receives no events.
      'x-accel-buffering': 'no',
    });
    const write = (event: string, data: unknown) => {
      if (!res.writableEnded) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };
    const hello = {
      sessions: sessions
        .all()
        .filter((s) => s.client !== VIEWER_CLIENT)
        .map(sessionSnapshot),
      recent: bus.recent(),
    };
    write('hello', hello);
    streams.add(res);
    // Window origin (`?origin=`, same pattern as header `x-lakar-origin`): window focus lifetime = this stream's lifetime.
    const raw = (req.query as Record<string, unknown> | undefined)?.origin;
    const origin = typeof raw === 'string' && ORIGIN_PATTERN.test(raw) ? raw : undefined;
    const detachViewer = bus.attachViewer(origin);
    const unsubscribe = bus.subscribeAll((e) => write(e.type, e));
    const ping = setInterval(() => {
      if (!res.writableEnded) res.write(': ping\n\n');
    }, heartbeatMs);
    ping.unref?.();
    let closed = false;
    const cleanup = () => {
      if (closed) return;
      closed = true;
      clearInterval(ping);
      unsubscribe();
      if (detachViewer() && origin !== undefined) onViewerGone?.(origin);
      streams.delete(res);
    };
    req.raw.on('close', cleanup);
    res.on('close', cleanup);
    res.on('error', cleanup);
  });
}
