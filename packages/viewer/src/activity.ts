// lakard activity stream (`GET /viewer/events`, SSE): EventSource client with reconnect + backoff, and a
// pure session/tool call reducer. Event shapes are copied from packages/daemon/src/events.ts (the viewer does not depend
// on the daemon). The viewer's own session (`lakar-viewer`) is never shown.
// Sync between windows: `change` events (writes from the app in another window: file management, folders, manual layers)
// do not enter the Activity state; `remoteEffect`/`editChange` decide the reaction. `activityHub` shares one
// EventSource per window for App (lists, tabs) and Viewer (Activity state, document reload).

import { api, type CloudUser } from './api.js';
import { viewerHost } from './host.js';

export const VIEWER_CLIENT = 'lakar-viewer';
/** A session counts as Live when a call is running or the last call is newer than this. */
export const LIVE_WINDOW_MS = 60_000;
/** Calls the reducer remembers (all sessions). */
export const CALLS_MAX = 300;

/** `agent` = the harness behind the MCP client (`x-lakar-agent`, e.g. `claude-code`); see `whoOf`. */
/** `model` (optional, spec-design-batch item 4) = the agent model from the session's `x-lakar-model` header. */
export type ActivitySession = { id: string; client?: string; agent?: string; model?: string; activeSlug?: string; createdAt: string; lastAt?: string; executes: number };
export type CallStatus = 'running' | 'done' | 'warning' | 'error';
/** Document mutation targets successfully committed by one call (spec-agent-working-indicator). */
export type CallMutation = { boards?: string[]; nodes?: string[] };
export type ActivityCall = {
  callId: string;
  session: string;
  client?: string;
  /** Session agent harness (spec-canvas-agent-effects). */
  agent?: string;
  tool: string;
  slug?: string;
  description?: string;
  target?: string;
  status: CallStatus;
  startedAt: string;
  durationMs?: number;
  rev?: number;
  created?: string[];
  boards?: string[];
  nodes?: number;
  /** Board-relative `[x, y, w, h]` position per node id (finished execute and inspect). */
  bounds?: Record<string, [number, number, number, number]>;
  /** Document commit by this call (not a dry run); target of the agent-working indicator. */
  mutation?: CallMutation;
  summary?: { error: number; warning: number };
  error?: { code: string; message: string };
  /** Sending viewer window (restore, pages). */
  origin?: string;
};
export type ActivityEvent = { seq: number; type: 'call'; call: ActivityCall } | { seq: number; type: 'session'; session: ActivitySession };
export type Hello = { sessions: ActivitySession[]; recent: ActivityEvent[] };

/** A change from the app (copy of `DocChange` in events.ts). */
export type DocChange = {
  kind: 'create' | 'rename' | 'duplicate' | 'archive' | 'unarchive' | 'delete' | 'folders' | 'edit';
  /** Resulting document (rename: new slug; duplicate: the copy). */
  slug?: string;
  /** Old slug (rename) or source (duplicate). */
  from?: string;
  /** delete: the archived copy that was deleted. */
  archived?: boolean;
  rev?: number;
  boards?: string[];
  origin?: string;
};
export type ChangeEvent = { seq: number; type: 'change'; change: DocChange };
/** Document canvas selection changed (AD-9; copy of `DocSelection` in events.ts). */
export type DocSelection = { slug: string; addresses: string[]; rev?: number; origin?: string };
export type SelectionEvent = { seq: number; type: 'selection'; selection: DocSelection };
/** Request to open a new document tab from an agent's `open_doc` (copy of `DocOpenRequest` in events.ts). */
export type DocOpenRequest = { slug: string; origin?: string };
export type OpenTabEvent = { seq: number; type: 'openTab'; openTab: DocOpenRequest };
/** Room peers or room connection status changed (story 5; broadcast only, no ring). `self` = our connection's peerId at that moment. */
export type PeersEvent = {
  seq: number;
  type: 'peers';
  peers: { slug: string; connected: boolean; peers: { peerId: string; name: string; kind: 'human' | 'agent'; access: 'edit' | 'view'; presence?: unknown }[]; self?: string };
};
/** Presence of one room peer (remote cursor/selection; broadcast only). */
export type PresenceEvent = { seq: number; type: 'presence'; presence: { slug: string; peerId: string; presence: unknown } };
/** Shared file images (copy of `RoomAssetsChange` in events.ts; broadcast only): `arrived` = can now be loaded, `unshared` = cannot be shared from this device. */
export type UnsharedImages = { count: number; reason: 'quota' | 'size' | 'rejected' };
export type AssetsEvent = { seq: number; type: 'assets'; assets: { slug: string; arrived?: string[]; unshared?: UnsharedImages } };
/** Cloud sign-in status changed (spec-cloud-auth story C/D; broadcast only, no ring). `user` only while `signedIn`. Additive (spec-first-run-signin task B): `reason:'expired'` = session revoked by the service; `onboarding` = the skip/completed marker changed in another window. */
export type CloudAuthState = { signedIn: boolean; user?: CloudUser; reason?: 'expired'; onboarding?: 'skipped' | 'completed' };
export type AuthEvent = { seq: number; type: 'auth'; auth: CloudAuthState };
/** All `/viewer/events` stream events after `hello`. */
export type StreamEvent = ActivityEvent | ChangeEvent | SelectionEvent | OpenTabEvent | PeersEvent | PresenceEvent | AssetsEvent | AuthEvent;

// ---- Reducer ----

export type ActivityState = {
  /** Sessions per public id (insert order = order first seen). */
  sessions: Record<string, ActivitySession>;
  /** Latest calls per callId, in start order (old → new). */
  calls: ActivityCall[];
  /** seq of the last applied event (duplicate/old events are ignored). */
  seq: number;
  connected: boolean;
};

export type ActivityAction = { type: 'hello'; hello: Hello } | { type: 'event'; event: StreamEvent } | { type: 'connection'; connected: boolean };

export const initialActivity: ActivityState = { sessions: {}, calls: [], seq: 0, connected: false };

const isViewer = (client: string | undefined) => client === VIEWER_CLIENT;
/**
 * Restore and page management from the app (`restore`/`pages` tools, client `lakar-viewer`) do not show in
 * Activity, but still change the document: other viewers (and the same viewer) reload because of them.
 */
export const isDocChangeFromViewer = (c: Pick<ActivityCall, 'client' | 'tool'>) => isViewer(c.client) && (c.tool === 'restore' || c.tool === 'pages');

function applyEvent(state: ActivityState, event: StreamEvent): ActivityState {
  if (event.seq <= state.seq) return state;
  const next: ActivityState = { ...state, seq: event.seq };
  // Changes from the app, selection, open tab, room events and auth do not show in Activity.
  if (event.type === 'change' || event.type === 'selection' || event.type === 'openTab' || event.type === 'peers' || event.type === 'presence' || event.type === 'assets' || event.type === 'auth') return next;
  if (event.type === 'session') {
    if (isViewer(event.session.client)) return next;
    next.sessions = { ...state.sessions, [event.session.id]: { ...state.sessions[event.session.id], ...event.session } };
    return next;
  }
  const call = event.call;
  if (isViewer(call.client)) return next;
  const i = state.calls.findIndex((c) => c.callId === call.callId);
  const calls = i === -1 ? [...state.calls, call] : state.calls.map((c, j) => (j === i ? { ...c, ...call } : c));
  if (calls.length > CALLS_MAX) calls.splice(0, calls.length - CALLS_MAX);
  next.calls = calls;
  const prev = state.sessions[call.session];
  const at = call.status === 'running' ? call.startedAt : new Date(Date.parse(call.startedAt) + (call.durationMs ?? 0)).toISOString();
  const session: ActivitySession = {
    ...(prev ?? { id: call.session, createdAt: call.startedAt, executes: 0 }),
    ...(call.client ? { client: call.client } : {}),
    ...(call.agent ? { agent: call.agent } : {}),
    lastAt: prev?.lastAt && prev.lastAt > at ? prev.lastAt : at,
  };
  if (call.status !== 'running' && call.tool === 'open_doc' && call.slug) session.activeSlug = call.slug;
  if (call.status !== 'running' && call.tool === 'execute' && (i === -1 || state.calls[i]!.status === 'running')) session.executes = (prev?.executes ?? 0) + 1;
  next.sessions = { ...state.sessions, [call.session]: session };
  return next;
}

export function activityReducer(state: ActivityState, action: ActivityAction): ActivityState {
  switch (action.type) {
    case 'connection':
      return state.connected === action.connected ? state : { ...state, connected: action.connected };
    case 'hello': {
      // Full snapshot (first connect or reconnect, maybe a daemon restart): rebuild from scratch.
      let s: ActivityState = { sessions: {}, calls: [], seq: 0, connected: true };
      for (const x of action.hello.sessions) if (!isViewer(x.client)) s.sessions[x.id] = x;
      for (const e of action.hello.recent) s = applyEvent(s, e);
      // Session snapshots are more authoritative for executes/activeSlug than the replay.
      for (const x of action.hello.sessions) if (!isViewer(x.client) && s.sessions[x.id]) s.sessions[x.id] = { ...s.sessions[x.id]!, ...x, lastAt: maxIso(s.sessions[x.id]!.lastAt, x.lastAt) };
      return s;
    }
    case 'event':
      return applyEvent(state, action.event);
  }
}

const maxIso = (a: string | undefined, b: string | undefined) => (a && b ? (a > b ? a : b) : (a ?? b));

// ---- Selector ----

export type SessionView = {
  session: ActivitySession;
  /** Calls for this document (and calls without a document, e.g. read_skill), newest first. */
  calls: ActivityCall[];
  live: boolean;
  running: boolean;
  /** Time of the last call (ms) or undefined. */
  lastCallAt: number | undefined;
};

export const callEndMs = (c: ActivityCall) => Date.parse(c.startedAt) + (c.durationMs ?? 0);

/** Live = a call running or the last call < `LIVE_WINDOW_MS`; otherwise Idle. */
export function isLive(calls: readonly ActivityCall[], now: number): boolean {
  if (calls.some((c) => c.status === 'running')) return true;
  const last = Math.max(-Infinity, ...calls.map((c) => (c.status === 'running' ? Date.parse(c.startedAt) : callEndMs(c))));
  return Number.isFinite(last) && now - last < LIVE_WINDOW_MS;
}

/** Sessions relevant to `slug` (the session's active document, or it has called a tool on the slug), Live first. */
export function sessionsForSlug(state: ActivityState, slug: string, now: number): SessionView[] {
  const out: SessionView[] = [];
  for (const session of Object.values(state.sessions)) {
    if (isViewer(session.client)) continue;
    const all = state.calls.filter((c) => c.session === session.id);
    const onSlug = all.filter((c) => c.slug === slug || (c.slug === undefined && session.activeSlug === slug));
    if (session.activeSlug !== slug && !onSlug.some((c) => c.slug === slug)) continue;
    const last = all.length ? Math.max(...all.map((c) => (c.status === 'running' ? Date.parse(c.startedAt) : callEndMs(c)))) : undefined;
    out.push({ session, calls: [...onSlug].reverse(), live: isLive(all, now), running: all.some((c) => c.status === 'running'), lastCallAt: last });
  }
  return out.sort((a, b) => Number(b.live) - Number(a.live) || (b.lastCallAt ?? 0) - (a.lastCallAt ?? 0));
}

/**
 * A finished event that makes document `slug` on screen (rev `shownRev`) stale: new rev and touched boards.
 * `boards` is only known from execute (`check.boards`) and paste; other tools → `undefined` (reload all boards).
 */
export function revChange(event: StreamEvent, slug: string, shownRev: number): { rev: number; boards?: string[] } | undefined {
  if (event.type !== 'call') return undefined;
  const c = event.call;
  if ((isViewer(c.client) && !isDocChangeFromViewer(c)) || c.status === 'running' || c.status === 'error' || c.slug !== slug) return undefined;
  if (typeof c.rev !== 'number' || c.rev <= shownRev) return undefined;
  return c.tool === 'execute' || c.tool === 'paste' ? { rev: c.rev, boards: c.boards ?? [] } : { rev: c.rev };
}

// ---- Sync between windows ----

/** File management event for tabs (same shape as `FileEvent` in api.ts, plus `remote`). */
export type RemoteFileEvent = { type: 'rename'; from: string; to: string; remote: true } | { type: 'archive'; slug: string; remote: true } | { type: 'delete'; slug: string; archived: boolean; remote: true };

/** This window's reaction to a change from another window. */
export type RemoteEffect = {
  /** Slugs whose document/screenshot cache is dropped (document moved/gone/recreated). */
  invalidate: string[];
  /** Forwarded to tab listeners (rename/archive/delete). */
  fileEvent?: RemoteFileEvent;
};

/**
 * A `change` from another window → this window's reaction; our own window's echo (same `origin`) → undefined
 * (the sending window already reloads itself). All reactions reload lists (Dashboard, folders, thumbnails).
 */
export function remoteEffect(change: DocChange, origin: string): RemoteEffect | undefined {
  if (change.origin !== undefined && change.origin === origin) return undefined;
  const slug = change.slug;
  switch (change.kind) {
    case 'rename':
      return slug && change.from ? { invalidate: [change.from, slug], fileEvent: { type: 'rename', from: change.from, to: slug, remote: true } } : { invalidate: [] };
    case 'archive':
      return slug ? { invalidate: [slug], fileEvent: { type: 'archive', slug, remote: true } } : { invalidate: [] };
    case 'delete':
      if (!slug) return { invalidate: [] };
      return change.archived ? { invalidate: [], fileEvent: { type: 'delete', slug, archived: true, remote: true } } : { invalidate: [slug], fileEvent: { type: 'delete', slug, archived: false, remote: true } };
    case 'create':
    case 'duplicate':
    case 'unarchive':
      // A slug can be reused (old document deleted, then created again): don't use the old cache.
      return { invalidate: slug ? [slug] : [] };
    case 'folders':
    case 'edit':
      return { invalidate: [] };
    default:
      return undefined;
  }
}

/**
 * Tab open request (an agent created a new document through `open_doc` without a slug) for window `origin` → slug; without
 * an origin in the request = any window. Otherwise undefined.
 */
export function openTabRequest(event: StreamEvent, origin: string): string | undefined {
  if (event.type !== 'openTab') return undefined;
  const r = event.openTab;
  if (typeof r?.slug !== 'string' || !r.slug) return undefined;
  return r.origin === undefined || r.origin === origin ? r.slug : undefined;
}

/** A finished restore/page management (app call event) from another window → lists need reloading. */
export function remoteDocCall(event: StreamEvent, origin: string): boolean {
  if (event.type !== 'call') return false;
  const c = event.call;
  return isDocChangeFromViewer(c) && c.status === 'done' && c.origin !== origin;
}

/**
 * A `change` `edit` event (manual layers from another window) that makes document `slug` (rev `shownRev`) stale:
 * new rev and touched boards. Our own window's echo is ignored (already reloaded after the execute).
 */
export function editChange(event: StreamEvent, slug: string, shownRev: number, origin: string): { rev: number; boards: string[] } | undefined {
  if (event.type !== 'change') return undefined;
  const c = event.change;
  if (c.kind !== 'edit' || c.slug !== slug || (c.origin !== undefined && c.origin === origin)) return undefined;
  if (typeof c.rev !== 'number' || c.rev <= shownRev) return undefined;
  return { rev: c.rev, boards: c.boards ?? [] };
}

/** The open document `slug` was archived/deleted in another window → the reason; otherwise undefined. */
export function goneReason(event: StreamEvent, slug: string, origin: string): 'archived' | 'deleted' | undefined {
  if (event.type !== 'change') return undefined;
  const c = event.change;
  if (c.slug !== slug || (c.origin !== undefined && c.origin === origin)) return undefined;
  if (c.kind === 'archive') return 'archived';
  if (c.kind === 'delete' && !c.archived) return 'deleted';
  return undefined;
}

/** Slug `slug` appears again (created, restored from archive, duplicated, or renamed to) → reload. */
export function slugAppeared(event: StreamEvent, slug: string): boolean {
  if (event.type !== 'change') return false;
  const c = event.change;
  return c.slug === slug && (c.kind === 'create' || c.kind === 'unarchive' || c.kind === 'duplicate' || c.kind === 'rename');
}

// ---- Label ----

/**
 * The identity shown for a session/call: the agent harness (`agent`, from MCP clientInfo) when present, otherwise the client
 * (`lakar-mcp`, `lakar-viewer`). Input for `harnessLabel`/`harnessColor`.
 */
export const whoOf = (x: { client?: string | undefined; agent?: string | undefined } | undefined): string | undefined => x?.agent ?? x?.client;

/**
 * Harness name from the client/agent pattern: `claude-ai` (Claude Desktop/claude.ai) → Claude, other `claude` → Claude Code,
 * `codex` → Codex, `gemini` → Gemini CLI, `cursor` → Cursor, `lakar-mcp` → MCP agent; anything else as is.
 */
export function harnessLabel(client: string | undefined): string {
  if (!client) return 'Agent';
  const c = client.toLowerCase();
  if (c === 'claude-ai') return 'Claude';
  if (c.includes('claude')) return 'Claude Code';
  if (c.includes('codex')) return 'Codex';
  if (c.includes('gemini')) return 'Gemini CLI';
  if (c.includes('cursor')) return 'Cursor';
  if (c === 'lakar-mcp') return 'MCP agent';
  // File management from the app (New file, Duplicate) records history under the viewer's name.
  if (c === 'lakar-viewer') return 'You';
  return client;
}

/** Agent color: Codex = `--codex`, others `--agent`. */
export const harnessColor = (client: string | undefined) => (client?.toLowerCase().includes('codex') ? 'codex' : 'agent');

const secs = (ms: number) => (ms < 10_000 ? `${(Math.round(ms / 100) / 10).toFixed(1)}s` : `${Math.round(ms / 1000)}s`);
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

/** Tool call row title. `nameOf` maps node ids to names (Layers). */
export function callTitle(c: ActivityCall, nameOf: (id: string) => string | undefined = () => undefined): string {
  const t = c.target ? (nameOf(c.target) ?? c.target) : undefined;
  switch (c.tool) {
    case 'execute':
      return c.description ?? 'Run snippet';
    case 'layout_check':
      return t ? `Check ${t}` : 'Check all boards';
    case 'inspect':
      return t ? `Inspect ${t}` : 'Inspect node';
    case 'screenshot':
      return t ? `Screenshot ${t}` : 'Screenshot first board';
    case 'write_prototype':
      return t ? `Build prototype ${t}` : 'Build prototype';
    case 'read_prototype':
      return t ? `Read prototype ${t}` : 'List prototypes';
    case 'delete_prototype':
      return t ? `Delete prototype ${t}` : 'Delete prototype';
    case 'screenshot_prototype':
      return t ? `Screenshot prototype ${t}` : 'Screenshot prototype';
    case 'visual_diff':
      return t ? `Compare versions of ${t}` : 'Compare versions of first board';
    case 'export':
      return t ? `Export ${t}` : 'Export first board';
    case 'export_code':
      return t ? `Export code for ${t}` : 'Export code for first board';
    case 'open_doc':
      return c.slug ? `Open ${c.slug}` : 'Open document';
    case 'restore':
      return c.description ?? 'Restore version';
    case 'pages':
      return c.description ?? 'Edit pages';
    case 'list_boards':
      return 'List boards';
    case 'list_documents':
      return 'List documents';
    case 'create_folder':
      return t ? `Create folder ${t}` : 'Create folder';
    case 'rename_folder':
      return t ? `Rename folder to ${t}` : 'Rename folder';
    case 'rename_document':
      return t ? `Rename file to ${t}` : 'Rename file';
    case 'move_documents':
      return c.description ?? (t ? `Move files to ${t}` : 'Move files');
    case 'get_selection':
      return 'Read selection';
    case 'paste':
      return 'Paste layers';
    // spec-agent-undo: the daemon fills `description` from the history label ("Undo: …") when the call finishes.
    case 'undo':
      return c.description ?? 'Undo agent step';
    case 'redo':
      return c.description ?? 'Redo agent step';
    case 'fix_check':
      return t ? `Fix check findings in ${t}` : 'Fix check findings';
    case 'read_skill':
      return t ? `Load ${t} skill` : 'List skills';
    case 'icon_search':
      return t ? `Search icons “${t}”` : 'Search icons';
    case 'add_icons':
      return c.description ?? (t ? `Add icon ${t}` : 'Add icons');
    case 'photo_search':
      return t ? `Search photos “${t}”` : 'Search photos';
    default:
      return c.tool;
  }
}

/** Row caption: duration, node count, findings, or error. */
export function callMeta(c: ActivityCall, now: number): string {
  if (c.status === 'running') return `running ${secs(Math.max(0, now - Date.parse(c.startedAt)))}`;
  if (c.status === 'error') return c.error ? `${c.error.code}` : 'failed';
  if (c.status === 'warning' && c.summary) {
    const parts = [c.summary.error ? plural(c.summary.error, 'error') : '', c.summary.warning ? plural(c.summary.warning, 'warning') : ''].filter(Boolean);
    return parts.join(' · ');
  }
  const parts: string[] = [];
  if (c.durationMs !== undefined && (c.tool === 'execute' || c.tool === 'layout_check' || c.tool === 'screenshot' || c.tool === 'export')) parts.push(secs(c.durationMs));
  if (c.nodes !== undefined) parts.push(plural(c.nodes, 'node'));
  if (c.tool === 'layout_check' && c.summary) parts.push('no findings');
  if (c.rev !== undefined && c.tool === 'open_doc') parts.push(`rev ${c.rev}`);
  return parts.join(' · ');
}

/** Short time at the right of the row: now / 12s / 3m / 2h. */
export function shortAgo(ms: number, now: number): string {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 5) return 'now';
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h`;
  return `${Math.round(h / 24)}d`;
}

// ---- Stream client ----

export type EventSourceLike = {
  onopen: ((ev: unknown) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  addEventListener(type: string, listener: (ev: { data: string }) => void): void;
  close(): void;
};
export type EventSourceCtor = new (url: string) => EventSourceLike;

export type StreamHandlers = {
  onHello: (hello: Hello) => void;
  onEvent: (event: StreamEvent) => void;
  onConnection: (connected: boolean) => void;
  /** Stream reconnected after a drop: the document needs reloading (missed events are not replayed). */
  onReconnect?: () => void;
};

export const BACKOFF_MS = [1000, 2000, 4000, 8000, 15000] as const;

/**
 * Connect to `/viewer/events`; on drop → close and reconnect with backoff (1, 2, 4, 8, 15 s, then 15).
 * Returns a close function.
 */
export function connectActivity(handlers: StreamHandlers, opts: { url?: string; EventSource?: EventSourceCtor; setTimeout?: (fn: () => void, ms: number) => unknown; clearTimeout?: (h: unknown) => void } = {}): () => void {
  const url = opts.url ?? '/viewer/events';
  const ES = opts.EventSource ?? (viewerHost().EventSource as EventSourceCtor | undefined) ?? (globalThis as unknown as { EventSource?: EventSourceCtor }).EventSource;
  const set = opts.setTimeout ?? ((fn, ms) => globalThis.setTimeout(fn, ms));
  const clear = opts.clearTimeout ?? ((h) => globalThis.clearTimeout(h as ReturnType<typeof setTimeout>));
  if (!ES) return () => {};
  let es: EventSourceLike | undefined;
  let timer: unknown;
  let failures = 0;
  let everConnected = false;
  let stopped = false;

  const open = () => {
    if (stopped) return;
    const src = new ES(url);
    es = src;
    src.addEventListener('hello', (ev) => {
      let hello: Hello;
      try {
        hello = JSON.parse(ev.data) as Hello;
      } catch {
        return;
      }
      const reconnect = everConnected;
      everConnected = true;
      failures = 0;
      handlers.onConnection(true);
      handlers.onHello(hello);
      if (reconnect) handlers.onReconnect?.();
    });
    const onData = (ev: { data: string }) => {
      try {
        handlers.onEvent(JSON.parse(ev.data) as StreamEvent);
      } catch {
        // broken events are skipped
      }
    };
    src.addEventListener('call', onData);
    src.addEventListener('session', onData);
    src.addEventListener('change', onData);
    src.addEventListener('selection', onData);
    // Not `open` (EventSource's built-in event name on connect).
    src.addEventListener('openTab', onData);
    src.addEventListener('peers', onData);
    src.addEventListener('presence', onData);
    src.addEventListener('assets', onData);
    src.addEventListener('auth', onData);
    src.onerror = () => {
      if (stopped || es !== src) return;
      src.close();
      es = undefined;
      handlers.onConnection(false);
      const delay = BACKOFF_MS[Math.min(failures, BACKOFF_MS.length - 1)]!;
      failures++;
      timer = set(open, delay);
    };
  };
  open();
  return () => {
    stopped = true;
    if (timer !== undefined) clear(timer);
    es?.close();
    es = undefined;
  };
}

// ---- Hub: one stream per window ----

export type HubListener = {
  /** Every event after `hello` (call, session, change, selection, openTab, peers, presence, auth). */
  onEvent?: (event: StreamEvent) => void;
  /** The stream reconnected (missed events are not replayed): reload. */
  onReconnect?: () => void;
};

/**
 * One `/viewer/events` EventSource shared by App and Viewer (the HTTP/1.1 per-host connection limit is small, and each
 * browser tab already uses one). Activity state is reduced here so a newly mounted Viewer sees the latest
 * sessions/calls at once without waiting for a new `hello`. Connected while there are subscribers (state or events).
 */
export class ActivityHub {
  #state: ActivityState = initialActivity;
  readonly #stateListeners = new Set<() => void>();
  readonly #listeners = new Set<HubListener>();
  #close: (() => void) | undefined;
  readonly #connect: (handlers: StreamHandlers) => () => void;

  constructor(connect: (handlers: StreamHandlers) => () => void = (h) => connectActivity(h)) {
    this.#connect = connect;
  }

  getState = (): ActivityState => this.#state;

  /** For `useSyncExternalStore`. */
  subscribeState = (l: () => void): (() => void) => {
    this.#stateListeners.add(l);
    this.#ensure();
    return () => {
      this.#stateListeners.delete(l);
      this.#release();
    };
  };

  listen(l: HubListener): () => void {
    this.#listeners.add(l);
    this.#ensure();
    return () => {
      this.#listeners.delete(l);
      this.#release();
    };
  }

  get connected(): boolean {
    return this.#close !== undefined;
  }

  #dispatch(action: ActivityAction) {
    const next = activityReducer(this.#state, action);
    if (next === this.#state) return;
    this.#state = next;
    for (const l of [...this.#stateListeners]) l();
  }

  #ensure() {
    if (this.#close) return;
    this.#close = this.#connect({
      onHello: (hello) => this.#dispatch({ type: 'hello', hello }),
      onEvent: (event) => {
        this.#dispatch({ type: 'event', event });
        for (const l of [...this.#listeners]) l.onEvent?.(event);
      },
      onConnection: (connected) => this.#dispatch({ type: 'connection', connected }),
      onReconnect: () => {
        for (const l of [...this.#listeners]) l.onReconnect?.();
      },
    });
  }

  #release() {
    if (this.#stateListeners.size || this.#listeners.size || !this.#close) return;
    this.#close();
    this.#close = undefined;
    this.#state = initialActivity;
  }
}

/**
 * This window's hub. The stream carries the window origin (`?origin=`, same as the `x-lakar-origin` header): the daemon drops
 * this window's focus when the stream closes (window closed/reloaded), and `openTab` only targets live windows.
 */
export const activityHub = new ActivityHub((h) => connectActivity(h, { url: `/viewer/events?origin=${encodeURIComponent(api.origin)}` }));
