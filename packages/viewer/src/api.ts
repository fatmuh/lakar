// lakard client for the viewer. Read endpoints: /viewer/* (including /viewer/connections), /status and the session endpoints (open, screenshot,
// inspect, layout-check) that do not change documents. Write endpoints: file management (POST/DELETE /viewer/docs*; afterwards
// the document/screenshot cache of the affected slugs is dropped, then `onDocsChanged` and `onFileEvent` listeners are called), Restore and manual layers below.
// History (app 3): old versions from snapshots (GET revs/:rev, POST revs/:rev/screenshot, cached per `slug@rev`,
// their content never changes) and Restore (a write, through the same queue).
// Page management (app 8): add/rename/move/delete pages (writes, through the same queue).
// Ops (editor canvas, AD-7/AD-8): POST /viewer/docs/:slug/ops = one all-or-nothing commit; the response carries inverse ops (undo).
// Paste/import (vector paste epic + open-pencil adoption story 8): POST /viewer/docs/:slug/paste (SVG/HTML) and
// POST /viewer/docs/:slug/import-url (web page → new board), both one commit + inverse.
// Manual layers (app 4): `execute` (POST /execute from the viewer's own session, code from codegen.ts), image
// upload (POST /viewer/assets, raw bytes) and icon search (POST /icons/search).
// Folders (app 10): GET/POST /viewer/folders*, writes through the same queue (calls `onDocsChanged` listeners).
// Comments (story 9.4): POST /viewer/docs/:slug/comments* (list/create/reply/resolve) — authored by the app user.
// Sync between windows: every request carries a window id (`x-lakar-origin`, random per page load) so `change`
// events from this window can be recognised as echoes; changes from other windows are applied through `applyRemote`.
// Memory: PNG blob URLs are revoked when their cache entry is dropped (with a delay, so an <img> still using them
// has time to be replaced); the old version caches (`#revDocs`, `#revShots`) are LRU bounded.
// AD-11 response shape: {ok:true,data} | {ok:false,error}.
import type { FontFaceSource } from '@lakar/render';
import type { CommentPrototype, DocOp, Finding, FindingSummary, IconGlyph, LakarDocument } from '@lakar/schema';
import type { PasteReport } from './paste.js';
import { viewerHost } from './host.js';
import { ApiError, OfflineError } from './apiError.js';

/** GET /viewer/render-deps response (used by liveBoard.ts; no relative import so api.ts can be tested in Node). */
export type RenderDepsResult = { fonts: FontFaceSource[]; icons: IconGlyph[]; missing: { fonts: string[]; icons: string[] } };

/** Session header (same as SESSION_HEADER in @lakar/schema; copied so the bundle does not pull in zod). */
const SESSION_HEADER = 'x-lakar-session';
const CLIENT = 'lakar-viewer';
/** Window id header (same as ORIGIN_HEADER in events.ts). */
const ORIGIN_HEADER = 'x-lakar-origin';

/** Random id of this window (pattern `[A-Za-z0-9_-]`, matches the daemon's validation). */
function newOrigin(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  return c?.randomUUID ? c.randomUUID() : `w${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
}
const ORIGIN = newOrigin();

/** Entry limit of the old version cache (LRU). */
export const REV_DOCS_MAX = 40;
export const REV_SHOTS_MAX = 60;
/** Delay before a blob URL dropped from the cache is revoked (the old <img> has time to get the new PNG). */
export const REVOKE_DELAY_MS = 30_000;

/** Starting canvas of New file (same as `BoardChoice` in files.ts; no relative import so api.ts can be tested in Node). */
export type BoardChoice = { preset: 'blank' | 'desktop' | 'tablet' | 'mobile' } | { preset: 'custom'; width: number; height: number };
/** File management from the app that affects title bar tabs (emitted after a successful write). */
export type FileEvent = ({ type: 'rename'; from: string; to: string } | { type: 'archive'; slug: string } | { type: 'delete'; slug: string; archived: boolean }) & {
  /** Happened in another window (received through the stream). */
  remote?: boolean;
};
/** Viewer folder (metadata, not a directory); stable id `f` + 10 characters. */
export type Folder = { id: string; name: string; createdAt: string };
/** `GET /viewer/folders`: folders sorted by name + slug → folder id membership (active slugs only). */
export type FolderState = { folders: Folder[]; membership: Record<string, string> };
/**
 * Summary from `GET /viewer/docs`. Optional fields (app 11, List view columns): `createdAt` = first history entry,
 * `lastClient` = last writing client, `lastAgent` = its agent harness (spec-agent-identity-history), `check` = last check result covering all boards at this rev.
 */
export type DocSummary = {
  slug: string;
  /** Case-sensitive display name (e.g. `My Landing`); absent → show the slug. */
  name?: string;
  rev: number;
  updatedAt: string;
  boardCount: number;
  firstBoardId: string | null;
  createdAt?: string;
  lastClient?: string;
  lastAgent?: string;
  check?: { error: number; warning: number };
  /** A joined `@lakar/sync` room document (story 5): not a local file — no history/snapshot/folder. */
  remote?: boolean;
  /** Room sync server origin (`remote` only). */
  server?: string;
  /** Team file (spec-teams): the owning team; access comes from membership, not from a link. */
  team?: { id: string; name: string };
  /** Number of peers in the room, including daemon clients (`remote` only). */
  peers?: number;
  /** Room connection alive (`remote` only; false = reconnecting). */
  connected?: boolean;
};
/** `GET /viewer/changelog` response shape (copy of the daemon types in `changelog.ts`; the viewer does not import the daemon). */
export type ChangelogChannel = 'stable' | 'nightly';
export type ChangeBadge = 'breaking' | 'new' | 'improved' | 'fixed' | 'other';
export type ChangeEntry = { badge: ChangeBadge; text: string; pr?: number; url?: string };
export type ChangelogRelease = { tag: string; version: string; publishedAt: string; url: string; commit?: string; prerelease: boolean; changes: ChangeEntry[] };
export type ChangelogData = {
  channel: ChangelogChannel;
  releases: ChangelogRelease[];
  savedAt?: string;
  error?: { kind: 'network' | 'timeout' | 'rate-limited' | 'http'; message: string };
  releasesUrl: string;
};

/** Render pool status (`/status` → `pool`); `lastError` e.g. "Chrome or Edge not found …" in the desktop app. */
export type PoolStatus = { size: number; ready: number; browserVersion?: string; lastError?: string };
/** Build identity (`/status.build`, additive): only present when `LAKAR_BUILD_VERSION`/`LAKAR_BUILD_COMMIT` are set (cloud image). */
export type DaemonBuild = { version?: string; commit?: string };
/**
 * `cloud`/`mcpUrl`/`publicOrigin` are additive (AD-C3, AD-C6): only present in a cloud workspace (`LAKAR_CLOUD_WORKSPACE=1`,
 * `LAKAR_MCP_PUBLIC_URL`, `LAKAR_PUBLIC_ORIGIN`). `build` is additive: identity of the running build.
 */
export type DaemonStatus = {
  version: string;
  host: string;
  port: number;
  dataDir: string;
  node?: string;
  pool?: PoolStatus | null;
  cloud?: boolean;
  mcpUrl?: string;
  publicOrigin?: string;
  build?: DaemonBuild;
};

/** Personal access token of the cloud workspace gateway (AD-C5, `GET /gateway/tokens`); the raw token is never here. */
export type GatewayToken = { id: string; name: string; createdAt: string; expiresAt: string; lastUsedAt?: string | null };
/** Result of `POST /gateway/tokens`: the raw `token` is only shown once. */
export type CreatedGatewayToken = { id: string; token: string; expiresAt: string };
/** stdio MCP server config from `GET /viewer/connections`; `null` when the MCP entry is not found. */
export type McpServerConfig = { command: string; args: string[]; env: { LAKAR_URL: string } };
export type Connections = { url: string; mcp: McpServerConfig | null };
/**
 * Harness row from `GET /viewer/connections/harnesses` (Install in an agent): detected/installed state,
 * config file path and entry preview (`preview`, for the Confirm dialog + "Adds N lines" badge).
 * `failed` never appears in GET — only as the `state` of a POST result (`HarnessResult`).
 */
export type HarnessState = 'installed' | 'not-installed' | 'not-found' | 'manual';
export type HarnessFormat = 'json' | 'toml' | 'jsonc' | 'yaml' | 'manual';
export type HarnessInfo = {
  id: string;
  label: string;
  state: HarnessState;
  configPath: string | null;
  detected: boolean;
  installed: boolean;
  matches: boolean;
  format: HarnessFormat;
  preview: string | null;
  linesAdded: number;
  /** The config file already exists (an old daemon does not send it → assume it exists). `false` = Install creates it. */
  configExists?: boolean;
};
/** Result of `POST /viewer/connections/harnesses/:id/install|uninstall`; `message` is set when `state:'failed'`. */
export type HarnessResult = { id: string; state: HarnessState | 'failed'; message?: string; backup?: string };
/** Result of `POST …/:id/revert` (Undo toast / restore `.bak`) and `POST …/:id/reveal` (open the file in the OS file manager). */
export type HarnessRevertResult = { id: string; restored: boolean };
export type HarnessRevealResult = { id: string; opened: boolean };
export type Screenshot = { boardId: string; width: number; height: number; url: string };
/** An export-download row that did not finish within the daemon deadline (additive header, already decoded). */
export type ExportFormat = 'png' | 'svg' | 'mp4' | 'webm';
export type ExportVideoTiming = { durationSeconds?: number; fps?: number };
export type ExportDownloadUnfinished = { index: number; scale: 1 | 2; format: ExportFormat; suffix: string };
export type InspectNode = Record<string, unknown> & { id: string; name: string; type?: string; bounds?: [number, number, number, number]; children?: InspectNode[]; childCount?: number };
export type InspectResult = { docId: string; rev: number; boardId: string; node: InspectNode; truncated?: boolean };
export type HistoryEntry = { rev: number; description: string; opsSummary: string; opCount: number; at: string; session: string; client?: string; agent?: string; snapshot?: boolean; label?: string; versionDescription?: string };
/** Result of an execute from the viewer (subset of the `/execute` response). */
export type ExecuteResult = { docId: string; rev: number; created: { id: string; name: string }[]; check?: { boards?: string[] } };
export type UploadedAsset = { assetId: string; mime: string; width: number; height: number };
export type IconResult = { lib: string; icon: string; title?: string; aliasOf?: string };
/** Result of a page operation (`/viewer/docs/:slug/pages…`). */
export type PageResult = { slug: string; rev: number; pageId: string };
/** Room peer (story 5): `kind` distinguishes the round (human) and square (agent) chip in the title bar. */
export type RoomPeer = {
  peerId: string;
  name: string;
  kind: 'human' | 'agent';
  access: 'edit' | 'view';
  presence?: unknown;
  /** Nodes this peer currently locks (advisory sync server lock, short TTL while the peer edits). */
  locks?: string[];
};
/** Result of `POST /viewer/rooms/join`. */
export type RoomJoin = { slug: string; server: string; name: string; rev: number; peers: number; connected: boolean };
/** Result of `GET /viewer/rooms/:slug/peers`. */
/** `unshared` = images of this file that cannot be shared from this device (spec-room-assets). */
export type RoomPeers = { slug: string; connected: boolean; peers: RoomPeer[]; self?: string; unshared?: { count: number; reason: 'quota' | 'size' | 'rejected' } };
/**
 * Room links for the Share dialog (`GET /viewer/rooms/:slug/share`, `POST /viewer/rooms/create`): `server` = sync
 * origin (ws/wss), `access` = this client's access; a token is only present for access this client may share.
 */
export type RoomShare = { slug: string; server: string; access: 'edit' | 'view'; editToken?: string; viewToken?: string; team?: { id: string; name: string } };

// ---- Teams (spec-teams): lakard proxies to the sync server's team API; the session stays in lakard. ----
export type TeamRole = 'owner' | 'editor' | 'viewer';
/** A team from this account's point of view (`role` = this account's role). */
export type Team = { id: string; name: string; role: TeamRole; members: number; files: number; createdAt: string };
/** `email` is only sent to the owner. */
export type TeamMember = { id: string; name: string; avatarUrl: string | null; role: TeamRole; joinedAt: string; you: boolean; email?: string };
/** `slug` is set when the file is currently open in this lakard. */
export type TeamFile = { id: string; title: string; rev: number; createdAt: string; updatedAt: string; createdBy: string | null; canDelete: boolean; slug?: string };
export type TeamInviteRole = 'editor' | 'viewer';
export type TeamInvite = { role: TeamInviteRole; token: string; expiresAt: string };
/** `available:false` = sync server without the teams feature (or no account): the Teams section is hidden. */
export type TeamList = { available: boolean; signedIn: boolean; server?: string; teams: Team[] };
export type TeamDetail = { team: Team; members: TeamMember[]; files: TeamFile[] };
export type TeamInvitePreview = { team: { id: string; name: string }; role: TeamInviteRole; members: number; joined: boolean };
/**
 * Result of `POST /viewer/docs/:slug/ops`: `inverse` = ops that undo this commit (empty if it had no effect). New node ids
 * per op are known through `refs` (local ref → ID; send `ref` on add/duplicate). `created` = all nodes that appeared
 * in this commit, including subtrees re-inserted by `insert` (undo of a delete) with their old ids, so not only new nodes.
 */
export type OpsResult = { slug: string; rev: number; created: { id: string; name: string; path: string[] }[]; inverse: DocOp[]; refs: Record<string, string> };
/** Body paste (route `POST /viewer/docs/:slug/paste`, epic paste-vektor story 3–4; `kind` default `svg`). */
export type PasteBody = { content: string; parentId: string; kind?: 'svg' | 'html' | 'figma' | 'pen' | 'lakar' | 'image' | 'capture'; x?: number; y?: number; center?: boolean; name?: string; description?: string; width?: number };
/** Paste result: like ops (`inverse` for undo) + the new root node and the importer report. */
export type PasteResult = OpsResult & { nodeId: string; report: PasteReport; /** Kind capture only: the source page. */ page?: { url: string; title?: string } };
/** URL import body (route `POST /viewer/docs/:slug/import-url`, open-pencil adoption epic story 8). */
/** Result of `POST /viewer/app-check`: `blocked` = `header` forbids showing the app inside a frame. */
export type AppCheck = { state: 'ok' } | { state: 'down' } | { state: 'blocked'; header: string };

export type ImportUrlBody = { url: string; pageId?: string; x?: number; y?: number; name?: string; description?: string; width?: number; /** Window height while the page loads. */ height?: number; /** Theme the site is read in. */ colorScheme?: 'light' | 'dark'; screen?: 'landing' | 'app' | 'mobile'; /** How much of the site's motion comes along (default static). */ motion?: ImportMotion; /** Repeated parts become components (default true). */ components?: boolean };
export type ImportMotion = 'static' | 'playable' | 'both';
/** URL import result: like paste + the new `boardId` and metadata of the fetched page. */
export type ImportUrlResult = OpsResult & { nodeId: string; boardId: string; /** The moving copy, when both were asked for. */ playableBoardId?: string; report: PasteReport; page: { url: string; finalUrl: string; title?: string } };

// ---- Cloud sign-in (spec-cloud-auth story D): status/start/logout through `/viewer/auth/*`.
// The session is stored by the daemon (dataDir/session.json) — the viewer never holds the token. ----

/** Account profile from `/viewer/auth/status` (`user`, the daemon's `CloudUser` shape). */
export type CloudUser = { id: string; email: string; name?: string; avatarUrl?: string };
/** Sign-in providers advertised by the service; `email` = magic link (needs an email address). */
export type AuthProvider = 'google' | 'github' | 'email';
/** `GET /viewer/auth/status`: `configured:false` = LAKAR_CLOUD_URL not set; `host` = service host; `providers` only when the service answers. `onboarding` is additive (spec-first-run-signin) — old daemon without the field → the gate is not shown. */
export type AuthStatus = {
  signedIn: boolean;
  configured: boolean;
  user?: CloudUser;
  providers?: string[];
  host?: string;
  onboarding?: { signin: 'pending' | 'skipped' | 'completed' | 'disabled' };
};
/** `POST /viewer/auth/start` body: OAuth (`google`/`github`) → `{url}` to open in the system browser; magic link (`email`) → `{sent:true}`. */
export type AuthStartBody = { provider: 'google' | 'github' } | { provider: 'email'; email: string; method?: 'otp' | 'link' };
export type AuthStartResult = { url: string } | { sent: true };
/** Daemon OTP verification result — the session is already stored in the daemon when this promise resolves. */
export type AuthOtpVerifyResult = { signedIn: true; user: CloudUser };

// ---- Share link (plan-share-link-ui): daemon → @lakar/api proxy; cloud keys only in the daemon. ----

/** Permissions of one share link (view is always there — token = permission). */
export type SharePermissions = { comment: boolean; download: boolean };
/** One "Active links" row in the Share dialog (service metadata + guest page url). */
export type ShareLink = {
  token: string;
  slug: string;
  title: string;
  permissions: SharePermissions;
  url: string;
  createdAt: string;
  /** ISO expiry; null = Never. */
  expiresAt: string | null;
  views: number;
  boards: { id: string; name: string; w: number; h: number }[];
};
/** `GET /viewer/docs/:slug/shares`: `configured:false` = cloud env not set in lakard. */
export type ShareList = { configured: boolean; host?: string; shares: ShareLink[] };
/** Result of uploading/refreshing a share snapshot. */
export type ShareUpload = { token: string; url: string; boards: number };
/** PATCH share body: partial permissions and/or expiry (null = Never). */
export type SharePatch = { permissions?: Partial<SharePermissions>; expiresAt?: string | null };

/** Installed fonts (GET /viewer/fonts). */
export type FontFamily = { family: string; weights: number[]; styles: string[] };
export type LayoutCheck = { docId: string; rev: number; boards: unknown; summary: FindingSummary; findings: Finding[]; ranAt: number };

// ---- Comments (agent-collaboration epic story 9.4) ----

/** Comment message author (`CommentAuthor` shape from @lakar/schema; copied so the bundle does not pull in zod). */
export type CommentAuthor = { kind: 'user' | 'agent'; name: string };
export type CommentMessage = { author: CommentAuthor; text: string; at: string };
/**
 * Fix request on a thread (schema v12, spec-comment-to-fix): `open` = waiting for an agent; `done`/`failed` = closed
 * by an agent (`agent` = closing harness, `note` optional); `cancelled` = cancelled by the user. `at` = last transition.
 */
export type CommentFixRequest = { status: 'open' | 'done' | 'failed' | 'cancelled'; agent?: string; at: string; note?: string };
/**
 * Comment thread at the document root (schema v10): pinned on a layer (`nodeId`) or a free point in page coordinates
 * (`x`,`y`). `pageName`/`nodeName` are only filled by the viewer list response (names for the panel; additive).
 */
export type CommentThread = {
  id: string;
  pageId: string;
  nodeId?: string;
  /** Pin on a code prototype (schema v22). */
  prototype?: CommentPrototype;
  x: number;
  y: number;
  status: 'open' | 'resolved';
  resolvedAt?: string;
  fixRequest?: CommentFixRequest;
  messages: CommentMessage[];
  pageName?: string;
  nodeName?: string;
};
/** New thread body: pin on a layer (`nodeId`), on a code prototype (`prototype`), or a free point (`x`,`y` required; `pageId` → that page). */
export type CommentCreateBody = { text: string; nodeId?: string; prototype?: CommentPrototype; pageId?: string; x?: number; y?: number };
export type CommentCreateResult = { slug: string; rev: number; thread: CommentThread };
export type CommentReplyResult = { slug: string; rev: number; threadId: string; message: CommentMessage; thread: CommentThread };
export type CommentResolveResult = { slug: string; rev: number; threadId: string; status: 'open' | 'resolved'; resolvedAt?: string };
export type CommentDeleteResult = { slug: string; rev: number; threadId: string };
export type CommentFixResult = { slug: string; rev: number; threadId: string; fixRequest: CommentFixRequest; thread: CommentThread };

// The error class lives in `apiError.ts` (no dependencies, also used by the login bundle); the re-export keeps
// old `from './api'` imports and the same class identity working.
export { ApiError, OfflineError };

// ---- Connection status (offline banner) ----

type Listener = () => void;
let offline = false;
const listeners = new Set<Listener>();
const retryListeners = new Set<Listener>();

function setOffline(v: boolean) {
  if (offline === v) return;
  offline = v;
  for (const l of listeners) l();
}
export const connection = {
  isOffline: () => offline,
  subscribe(l: Listener) {
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  },
  /** Components that load data register here; the Retry button calls them all. */
  onRetry(l: Listener) {
    retryListeners.add(l);
    return () => {
      retryListeners.delete(l);
    };
  },
  retry() {
    for (const l of retryListeners) l();
  },
};

async function request<T>(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body?: unknown, session?: string, keepalive?: boolean): Promise<T> {
  let res: Response;
  try {
    res = await viewerHost().fetch(path, {
      method,
      headers: {
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(session ? { [SESSION_HEADER]: session } : {}),
        [ORIGIN_HEADER]: ORIGIN,
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      // A request that must survive the page closing (pagehide).
      ...(keepalive ? { keepalive: true } : {}),
    });
  } catch (e) {
    setOffline(true);
    throw new OfflineError(e instanceof Error ? e.message : String(e));
  }
  let json: { ok: boolean; data?: T; error?: { code: string; message: string; hint: string } & Record<string, unknown> };
  try {
    json = await res.json();
  } catch {
    // A proxy/dev server without lakard behind it (502/504) counts as offline.
    if (res.status === 502 || res.status === 503 || res.status === 504) {
      setOffline(true);
      throw new OfflineError(`HTTP ${res.status}`);
    }
    setOffline(false);
    throw new ApiError('EXEC_ERROR', `lakard response is not JSON (HTTP ${res.status})`, 'check the lakard log', res.status);
  }
  setOffline(false);
  if (!json.ok) {
    const err = json.error ?? { code: 'EXEC_ERROR', message: `HTTP ${res.status}`, hint: '' };
    const { code, message, hint, ...extra } = err;
    throw new ApiError(code, message, hint, res.status, extra);
  }
  return json.data as T;
}

/** Revoke the screenshot blob URL `shot` after `REVOKE_DELAY_MS` (render failed → there is no URL). */
/** PNG size from the IHDR header (bytes 16–23, big-endian); not a PNG → 0. */
export function pngSize(bytes: Uint8Array): { width: number; height: number } {
  if (bytes.length < 24 || bytes[0] !== 0x89 || bytes[1] !== 0x50) return { width: 0, height: 0 };
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: v.getUint32(16), height: v.getUint32(20) };
}

/** GET raw PNG → Screenshot (object URL). AD-11 JSON error → ApiError; network → OfflineError. */
async function fetchPng(path: string): Promise<Screenshot> {
  let res: Response;
  try {
    res = await viewerHost().fetch(path, { headers: { [ORIGIN_HEADER]: ORIGIN } });
  } catch (e) {
    setOffline(true);
    throw new OfflineError(e instanceof Error ? e.message : String(e));
  }
  if (!res.ok) {
    let err: { code?: string; message?: string; hint?: string } | undefined;
    try {
      err = ((await res.json()) as { error?: typeof err }).error;
    } catch {
      // not JSON
    }
    throw new ApiError(err?.code ?? 'EXEC_ERROR', err?.message ?? `HTTP ${res.status}`, err?.hint ?? '', res.status);
  }
  const blob = await res.blob();
  const bytes = new Uint8Array(await blob.arrayBuffer());
  return { boardId: res.headers.get('x-lakar-board') ?? '', ...pngSize(bytes), url: URL.createObjectURL(new Blob([bytes], { type: 'image/png' })) };
}

function revokeLater(shot: Promise<Screenshot>) {
  shot.then(
    (s) => {
      const t = setTimeout(() => URL.revokeObjectURL(s.url), REVOKE_DELAY_MS);
      (t as { unref?: () => void }).unref?.();
    },
    () => {},
  );
}

/** Touch an LRU entry: move it to the newest end. */
function touch<V>(map: Map<string, V>, key: string, value: V) {
  map.delete(key);
  map.set(key, value);
}

/** Drop the oldest entries until `map` ≤ `max`; `evicted` is called for each dropped entry. */
function trim<V>(map: Map<string, V>, max: number, evicted?: (v: V) => void) {
  while (map.size > max) {
    const [k, v] = map.entries().next().value as [string, V];
    map.delete(k);
    evicted?.(v);
  }
}

const pagesPath = (slug: string, pageId?: string) => `/viewer/docs/${encodeURIComponent(slug)}/pages${pageId ? `/${encodeURIComponent(pageId)}` : ''}`;
const commentsPath = (slug: string) => `/viewer/docs/${encodeURIComponent(slug)}/comments`;
const teamPath = (id: string, rest = '') => `/viewer/teams/${encodeURIComponent(id)}${rest}`;
const harnessPath = (id: string) => `/viewer/connections/harnesses/${encodeURIComponent(id)}`;

// ---- Client ----

class ViewerClient {
  #session: Promise<string> | undefined;
  /** Active slug of the viewer session (POST /docs/open moves it). */
  #active: string | undefined;
  /** Slugs seen in GET /viewer/docs: only these may be opened (open_doc creates a new document). */
  #known = new Set<string>();
  /** Serial queue: open + document requests must not interleave within one session. */
  #queue: Promise<unknown> = Promise.resolve();
  /** Rev of the active document according to the last `/docs/open` response. */
  #activeRev = -1;
  /** Screenshot per `slug@rev:boardId` (rev from the daemon). */
  #shots = new Map<string, Promise<Screenshot>>();
  /** Latest screenshot per `slug:boardId` with its render rev: a board unchanged since `seenRev` is reused. */
  #latest = new Map<string, { rev: number; shot: Promise<Screenshot> }>();
  /** Screenshot requests currently queued, per caller argument. */
  #pending = new Map<string, Promise<Screenshot>>();
  /** Old version documents per `slug@rev` (snapshots never change). */
  #revDocs = new Map<string, Promise<LakarDocument>>();
  /** Old version board PNGs per `slug@rev:boardId`. */
  #revShots = new Map<string, Promise<Screenshot>>();
  /** File list change listeners (file management from the app). */
  #changed = new Set<() => void>();
  /** Rename/archive/delete listeners with the slug (title bar tabs). */
  #fileEvents = new Set<(e: FileEvent) => void>();

  /** Id of this window (sent on every request as `x-lakar-origin`). */
  readonly origin = ORIGIN;

  /**
   * Apply changes from another window (`remoteEffect` in activity.ts): drop the cache of the affected slugs, notify the
   * list listeners, then the tab listeners when there is a file event.
   */
  applyRemote(effect: { invalidate: string[]; fileEvent?: FileEvent }) {
    this.#invalidate(...effect.invalidate);
    if (effect.fileEvent) {
      const e = { ...effect.fileEvent, remote: true };
      for (const l of this.#fileEvents) l(e);
    }
  }

  /** The list may be stale (restore/page in another window, stream reconnected): notify the list listeners. */
  notifyDocsChanged() {
    this.#invalidate();
  }

  /** Cache sizes (for the memory leak test). */
  cacheSizes() {
    return { shots: this.#shots.size, latest: this.#latest.size, revDocs: this.#revDocs.size, revShots: this.#revShots.size };
  }

  status() {
    return request<DaemonStatus>('GET', '/status');
  }

  // ---- Personal access token (AD-C5/AD-C8): cloud workspace gateway route, not a lakard route. Outside the cloud
  // (or before the gateway exists) this route is 404 — the caller hides its section. ----

  /** The account's PAT list (`GET /gateway/tokens`). */
  gatewayTokens() {
    return request<{ tokens: GatewayToken[] }>('GET', '/gateway/tokens').then((d) => d.tokens);
  }

  /** Create a PAT (`POST /gateway/tokens`); the raw token is only in this response. */
  createGatewayToken(name: string, expiresInDays: number) {
    return request<CreatedGatewayToken>('POST', '/gateway/tokens', { name, expiresInDays });
  }

  /** Revoke a PAT (`DELETE /gateway/tokens/:id`). */
  revokeGatewayToken(id: string) {
    return request<Record<string, never>>('DELETE', `/gateway/tokens/${encodeURIComponent(id)}`);
  }

  connections() {
    return request<Connections>('GET', '/viewer/connections');
  }

  /** Release history per channel (`GET /viewer/changelog`, spec-changelog-screen); `refresh` bypasses the lakard cache. */
  changelog(channel: ChangelogChannel, refresh = false) {
    return request<ChangelogData>('GET', `/viewer/changelog?channel=${channel}${refresh ? '&refresh=1' : ''}`);
  }

  /**
   * MCP installation into harnesses (GET/POST `/viewer/connections/harnesses*`; "Install in an agent"). Not a document
   * write, so it does not go through the `#write` queue and does not drop caches; business failures are still 200
   * (`state:'failed'` + `message`).
   */
  harnesses() {
    return request<{ harnesses: HarnessInfo[] }>('GET', '/viewer/connections/harnesses').then((d) => d.harnesses);
  }

  installHarness(id: string): Promise<HarnessResult> {
    return request<HarnessResult>('POST', `${harnessPath(id)}/install`);
  }

  uninstallHarness(id: string): Promise<HarnessResult> {
    return request<HarnessResult>('POST', `${harnessPath(id)}/uninstall`);
  }

  /** Restore `<file>.bak` over the config file (`restored:false` when there is no backup). */
  revertHarness(id: string): Promise<HarnessRevertResult> {
    return request<HarnessRevertResult>('POST', `${harnessPath(id)}/revert`);
  }

  /** Open the harness config file in the OS file manager (`opened:false` when the file does not exist). */
  revealHarness(id: string): Promise<HarnessRevealResult> {
    return request<HarnessRevealResult>('POST', `${harnessPath(id)}/reveal`);
  }

  async listDocs(): Promise<DocSummary[]> {
    const { docs } = await request<{ docs: DocSummary[] }>('GET', '/viewer/docs');
    this.#known = new Set(docs.map((d) => d.slug));
    return docs;
  }

  async getDoc(slug: string): Promise<LakarDocument> {
    const { doc } = await request<{ doc: LakarDocument }>('GET', `/viewer/docs/${encodeURIComponent(slug)}`);
    this.#known.add(slug);
    return doc;
  }

  // ---- Room `@lakar/sync` (story 5) ----

  /** Join a room: `{server, token}` → slug `room-<token6>`, shown as remote on the Dashboard. */
  /** Join a room. `title` = file name from the invite link (local room title); default peer name = the cloud account in lakard. */
  joinRoom(server: string, token: string, opts: { name?: string; title?: string } = {}): Promise<RoomJoin> {
    return request<RoomJoin>('POST', '/viewer/rooms/join', {
      server,
      token,
      ...(opts.name !== undefined ? { name: opts.name } : {}),
      ...(opts.title !== undefined ? { title: opts.title } : {}),
    });
  }

  /** Move a local document into a new room on the sync server (the local document stays) and join with edit access. */
  createRoom(slug: string): Promise<RoomShare> {
    return request('POST', '/viewer/rooms/create', { slug });
  }

  /** Invite links of the joined room (edit/view tokens that may be shared). */
  roomShare(slug: string): Promise<RoomShare> {
    return request('GET', `/viewer/rooms/${encodeURIComponent(slug)}/share`);
  }

  // ---- Teams (spec-teams) ----

  listTeams(): Promise<TeamList> {
    return request('GET', '/viewer/teams');
  }
  createTeam(name: string): Promise<{ team: Team }> {
    return request('POST', '/viewer/teams', { name });
  }
  getTeam(id: string): Promise<TeamDetail> {
    return request('GET', teamPath(id));
  }
  renameTeam(id: string, name: string): Promise<{ team: Team }> {
    return request('PATCH', teamPath(id), { name });
  }
  deleteTeam(id: string): Promise<{ id: string }> {
    return request('DELETE', teamPath(id));
  }
  leaveTeam(id: string): Promise<{ id: string }> {
    return request('POST', teamPath(id, '/leave'), {});
  }
  setTeamRole(id: string, userId: string, role: TeamInviteRole): Promise<{ member: TeamMember }> {
    return request('PATCH', teamPath(id, `/members/${encodeURIComponent(userId)}`), { role });
  }
  removeTeamMember(id: string, userId: string): Promise<{ id: string }> {
    return request('DELETE', teamPath(id, `/members/${encodeURIComponent(userId)}`));
  }
  teamInvites(id: string): Promise<{ invites: TeamInvite[] }> {
    return request('GET', teamPath(id, '/invites'));
  }
  /** Active link for this role (created if none yet); `reset` turns off the old one. */
  createTeamInvite(id: string, role: TeamInviteRole, reset = false): Promise<{ invite: TeamInvite }> {
    return request('POST', teamPath(id, '/invites'), { role, ...(reset ? { reset } : {}) });
  }
  disableTeamInvite(id: string, role: TeamInviteRole): Promise<{ role: TeamInviteRole }> {
    return request('DELETE', teamPath(id, `/invites/${role}`));
  }
  previewTeamInvite(server: string, token: string): Promise<TeamInvitePreview> {
    return request('POST', '/viewer/team-invites/preview', { server, token });
  }
  acceptTeamInvite(server: string, token: string): Promise<{ team: Team }> {
    return request('POST', '/viewer/team-invites/accept', { server, token });
  }
  /** Open a team file in this lakard → its document slug. */
  openTeamFile(id: string, fileId: string): Promise<{ slug: string }> {
    return request('POST', teamPath(id, `/files/${encodeURIComponent(fileId)}/open`), {});
  }
  /** Move a local file to a team; the local copy goes to Archive. */
  moveToTeam(id: string, slug: string): Promise<{ slug: string }> {
    return request('POST', teamPath(id, '/files'), { slug });
  }
  renameTeamFile(id: string, fileId: string, title: string): Promise<{ file: TeamFile }> {
    return request('PATCH', teamPath(id, `/files/${encodeURIComponent(fileId)}`), { title });
  }
  deleteTeamFile(id: string, fileId: string): Promise<{ id: string }> {
    return request('DELETE', teamPath(id, `/files/${encodeURIComponent(fileId)}`));
  }

  /** Leave a room (the WS connection is closed; the document is not stored locally). */
  leaveRoom(slug: string): Promise<{ slug: string; server: string }> {
    return request('POST', `/viewer/rooms/${encodeURIComponent(slug)}/leave`);
  }

  /** Peer list + room connection status (for title bar chips; the rest comes from `peers` events on the stream). */
  listRoomPeers(slug: string): Promise<RoomPeers> {
    return request('GET', `/viewer/rooms/${encodeURIComponent(slug)}/peers`);
  }

  /** Broadcast this client's presence to room peers (cursor/selection; free-form payload). */
  sendRoomPresence(slug: string, presence: unknown): Promise<{ slug: string }> {
    return request('PUT', `/viewer/rooms/${encodeURIComponent(slug)}/presence`, { presence });
  }

  /**
   * Live canvas render deps (GET /viewer/render-deps): font faces (`family:weight:style`) and icon glyphs (`lib/name`).
   * Keys the daemon does not know come back in `missing`, not as errors.
   */
  async renderDeps(keys: { fonts: readonly string[]; icons: readonly string[] }): Promise<RenderDepsResult> {
    const qs = new URLSearchParams();
    for (const f of keys.fonts) qs.append('font', f);
    for (const i of keys.icons) qs.append('icon', i);
    const s = qs.toString();
    return request<RenderDepsResult>('GET', `/viewer/render-deps${s ? `?${s}` : ''}`);
  }

  /** Fonts installed in lakard (GET /viewer/fonts): family + weight + style, sorted by name (Design panel). */
  async fonts(): Promise<FontFamily[]> {
    const { families } = await request<{ families: FontFamily[] }>('GET', '/viewer/fonts');
    return families;
  }

  /** Document revision history (GET /viewer/docs/:slug/history), newest rev first. */
  async getHistory(slug: string): Promise<HistoryEntry[]> {
    const { entries } = await request<{ entries: HistoryEntry[] }>('GET', `/viewer/docs/${encodeURIComponent(slug)}/history`);
    return entries;
  }

  /** Named version (spec-viewer-named-versions): tag `rev` (default current) with title `name` + description; that rev's snapshot is pinned. */
  async nameVersion(slug: string, name: string, rev?: number, description?: string): Promise<{ rev: number; name: string; at: string; description?: string }> {
    return request('POST', `/viewer/docs/${encodeURIComponent(slug)}/versions`, { name, ...(description ? { description } : {}), ...(rev !== undefined ? { rev } : {}) });
  }

  /** Remove the named version label at `rev` (the snapshot goes back to normal retention). */
  async unnameVersion(slug: string, rev: number): Promise<void> {
    await request('DELETE', `/viewer/docs/${encodeURIComponent(slug)}/versions/${rev}`);
  }

  /** Archived files (GET /viewer/archive). */
  async listArchive(): Promise<DocSummary[]> {
    const { docs } = await request<{ docs: DocSummary[] }>('GET', '/viewer/archive');
    return docs;
  }

  /** Called after New file/rename/duplicate/archive/unarchive/delete succeeds. */
  onDocsChanged(l: () => void): () => void {
    this.#changed.add(l);
    return () => {
      this.#changed.delete(l);
    };
  }

  /** Called after a successful rename/archive/delete with the affected slug (after the `onDocsChanged` listeners). */
  onFileEvent(l: (e: FileEvent) => void): () => void {
    this.#fileEvents.add(l);
    return () => {
      this.#fileEvents.delete(l);
    };
  }

  /** Drop the document + screenshot caches for `slugs`, then notify listeners. */
  #invalidate(...slugs: string[]) {
    for (const slug of slugs) {
      this.#known.delete(slug);
      if (this.#active === slug) this.#active = undefined;
      for (const map of [this.#shots, this.#revShots]) {
        for (const [k, shot] of [...map]) {
          if (!k.startsWith(`${slug}@`)) continue;
          map.delete(k);
          revokeLater(shot);
        }
      }
      for (const map of [this.#pending, this.#revDocs] as Map<string, unknown>[]) for (const k of [...map.keys()]) if (k.startsWith(`${slug}@`)) map.delete(k);
      for (const k of [...this.#latest.keys()]) if (k.startsWith(`${slug}:`)) this.#latest.delete(k);
    }
    for (const l of this.#changed) l();
  }

  /** Write through the session queue: does not interrupt a running open + document request. */
  #write<T>(fn: () => Promise<T>, slugs: (result: T) => string[], event?: (result: T) => FileEvent): Promise<T> {
    const run = async () => {
      const result = await fn();
      this.#invalidate(...slugs(result));
      if (event) {
        const e = event(result);
        for (const l of this.#fileEvents) l(e);
      }
      return result;
    };
    const next = this.#queue.then(run, run);
    this.#queue = next.catch(() => undefined);
    return next;
  }

  createFile(name: string, board: BoardChoice): Promise<{ slug: string; rev: number }> {
    return this.#write(
      () => request<{ slug: string; rev: number }>('POST', '/viewer/docs', { name, board }),
      (r) => [r.slug],
    );
  }

  renameFile(slug: string, name: string): Promise<{ slug: string }> {
    return this.#write(
      () => request<{ slug: string }>('POST', `/viewer/docs/${encodeURIComponent(slug)}/rename`, { name }),
      (r) => [slug, r.slug],
      (r) => ({ type: 'rename', from: slug, to: r.slug }),
    );
  }

  duplicateFile(slug: string): Promise<{ slug: string }> {
    return this.#write(
      () => request<{ slug: string }>('POST', `/viewer/docs/${encodeURIComponent(slug)}/duplicate`),
      (r) => [r.slug],
    );
  }

  archiveFile(slug: string): Promise<{ slug: string }> {
    return this.#write(
      () => request<{ slug: string }>('POST', `/viewer/docs/${encodeURIComponent(slug)}/archive`),
      () => [slug],
      () => ({ type: 'archive', slug }),
    );
  }

  unarchiveFile(slug: string): Promise<{ slug: string }> {
    return this.#write(
      () => request<{ slug: string }>('POST', `/viewer/docs/${encodeURIComponent(slug)}/unarchive`),
      () => [slug],
    );
  }

  /** Delete permanently; `archived` deletes the copy in the archive. */
  deleteFile(slug: string, archived = false): Promise<{ slug: string }> {
    return this.#write(
      () => request<{ slug: string }>('DELETE', `/viewer/docs/${encodeURIComponent(slug)}${archived ? '?archived=true' : ''}`),
      () => [slug],
      () => ({ type: 'delete', slug, archived }),
    );
  }

  /** Folders + membership (GET /viewer/folders). */
  listFolders(): Promise<FolderState> {
    return request<FolderState>('GET', '/viewer/folders');
  }

  /** New folder; name 1–60 characters, a clash (case-insensitive) → ApiError CONFLICT. */
  createFolder(name: string): Promise<Folder> {
    return this.#write(
      () => request<{ folder: Folder }>('POST', '/viewer/folders', { name }).then((d) => d.folder),
      () => [],
    );
  }

  renameFolder(id: string, name: string): Promise<Folder> {
    return this.#write(
      () => request<{ folder: Folder }>('POST', `/viewer/folders/${encodeURIComponent(id)}/rename`, { name }).then((d) => d.folder),
      () => [],
    );
  }

  /** Delete a folder; its files go back to the root (no file is deleted). */
  deleteFolder(id: string): Promise<{ id: string; moved: string[] }> {
    return this.#write(
      () => request<{ id: string; moved: string[] }>('DELETE', `/viewer/folders/${encodeURIComponent(id)}`),
      () => [],
    );
  }

  /** Move a file to folder `folder` (null = root Files). */
  moveToFolder(slug: string, folder: string | null): Promise<{ slug: string; folder: string | null }> {
    return this.#write(
      () => request<{ slug: string; folder: string | null }>('POST', '/viewer/folders/move', { slug, folder }),
      () => [],
    );
  }

  /** Document content at rev `rev` (snapshot). No snapshot → ApiError NOT_FOUND. */
  getRevision(slug: string, rev: number): Promise<LakarDocument> {
    const key = `${slug}@${rev}`;
    let hit = this.#revDocs.get(key);
    if (!hit) {
      hit = request<{ doc: LakarDocument }>('GET', `/viewer/docs/${encodeURIComponent(slug)}/revs/${rev}`).then((d) => d.doc);
      hit.catch(() => this.#revDocs.get(key) === hit && this.#revDocs.delete(key));
    }
    touch(this.#revDocs, key, hit);
    trim(this.#revDocs, REV_DOCS_MAX);
    return hit;
  }

  /** Old version board PNG (POST revs/:rev/screenshot), no session; cached per `slug@rev:boardId`. */
  revScreenshot(slug: string, rev: number, boardId: string): Promise<Screenshot> {
    const key = `${slug}@${rev}:${boardId}`;
    let hit = this.#revShots.get(key);
    if (!hit) {
      hit = request<{ boardId: string; width: number; height: number; png: string }>('POST', `/viewer/docs/${encodeURIComponent(slug)}/revs/${rev}/screenshot`, { boardId }).then((d) => ({
        boardId: d.boardId,
        width: d.width,
        height: d.height,
        url: pngUrl(d.png),
      }));
      hit.catch(() => this.#revShots.get(key) === hit && this.#revShots.delete(key));
    }
    touch(this.#revShots, key, hit);
    trim(this.#revShots, REV_SHOTS_MAX, revokeLater);
    return hit;
  }

  /**
   * Board PNG at rev `rev` through `GET /viewer/docs/:slug/screenshot?rev=&board=` (Compare History dialog,
   * spec-design-batch item 3). Cached per (rev, board) in the same LRU as `revScreenshot`. No snapshot →
   * ApiError `E_NO_SNAPSHOT` (404).
   */
  compareShot(slug: string, rev: number, boardId: string): Promise<Screenshot> {
    const key = `get:${slug}@${rev}:${boardId}`;
    let hit = this.#revShots.get(key);
    if (!hit) {
      hit = fetchPng(`/viewer/docs/${encodeURIComponent(slug)}/screenshot?rev=${rev}&board=${encodeURIComponent(boardId)}`);
      hit.catch(() => this.#revShots.get(key) === hit && this.#revShots.delete(key));
    }
    touch(this.#revShots, key, hit);
    trim(this.#revShots, REV_SHOTS_MAX, revokeLater);
    return hit;
  }

  /** Restore rev `rev` as a new rev (POST /viewer/docs/:slug/restore). `baseRev` = the latest rev seen; stale → CONFLICT. */
  restore(slug: string, rev: number, baseRev?: number): Promise<{ slug: string; rev: number; restoredFrom: number }> {
    return this.#write(
      () =>
        request<{ slug: string; rev: number; restoredFrom: number }>('POST', `/viewer/docs/${encodeURIComponent(slug)}/restore`, {
          rev,
          ...(baseRev !== undefined ? { baseRev } : {}),
        }),
      () => [slug],
    );
  }

  // ---- Page management (app 8): POST/DELETE /viewer/docs/:slug/pages…, through the same write queue. ----

  /** New page at the end (default name "Page N" when `name` is empty). */
  addPage(slug: string, name?: string): Promise<PageResult> {
    return this.#write(
      () => request<PageResult>('POST', pagesPath(slug), name === undefined ? {} : { name }),
      () => [slug],
    );
  }

  /** Rename a page (trimmed by the daemon, 1–100 characters). */
  renamePage(slug: string, pageId: string, name: string): Promise<PageResult> {
    return this.#write(
      () => request<PageResult>('POST', `${pagesPath(slug, pageId)}/rename`, { name }),
      () => [slug],
    );
  }

  /** Move a page to index `index` (0..n-1); same index → rev unchanged. */
  movePage(slug: string, pageId: string, index: number): Promise<PageResult> {
    return this.#write(
      () => request<PageResult>('POST', `${pagesPath(slug, pageId)}/move`, { index }),
      () => [slug],
    );
  }

  /**
   * Apply `ops` as one all-or-nothing commit (through the write queue). A failed op → ApiError (the first op
   * error, prefix `ops[i]`), the document is unchanged. Undo/redo = send the previous result's `inverse`.
   */
  applyOps(slug: string, ops: DocOp[], description?: string): Promise<OpsResult> {
    return this.#write(
      () => request<OpsResult>('POST', `/viewer/docs/${encodeURIComponent(slug)}/ops`, { ops, ...(description !== undefined ? { description } : {}) }),
      () => [slug],
    );
  }

  /**
   * Paste SVG (daemon importer, AD-15) into board/frame `parentId` as one commit (through the write queue).
   * The response carries `inverse` like `applyOps` (undo paste) and a report of dropped attributes.
   */
  paste(slug: string, body: PasteBody): Promise<PasteResult> {
    return this.#write(
      () => request<PasteResult>('POST', `/viewer/docs/${encodeURIComponent(slug)}/paste`, body),
      () => [slug],
    );
  }

  /** Whether the app address is alive and may be framed (spec-app-preview). */
  checkApp(url: string): Promise<AppCheck> {
    return request<AppCheck>('POST', '/viewer/app-check', { url });
  }

  /**
   * Import a web page from a URL (POST /viewer/docs/:slug/import-url) as a new board: the daemon fetches http(s)
   * explicitly (anti-SSRF, 15 s/10 MB, no scripts), then runs the same HTML pipeline as paste.
   * The response carries `inverse` like `applyOps` (undo import) and the importer `report`.
   */
  importUrl(slug: string, body: ImportUrlBody): Promise<ImportUrlResult> {
    return this.#write(
      () => request<ImportUrlResult>('POST', `/viewer/docs/${encodeURIComponent(slug)}/import-url`, body),
      () => [slug],
    );
  }

  /**
   * Report the canvas selection to the daemon (PUT /viewer/docs/:slug/selection, AD-9). Only in daemon memory: not a document
   * write, so it does not go through the write queue and does not drop caches.
   */
  putSelection(slug: string, addresses: readonly string[]): Promise<{ slug: string; rev: number; addresses: string[] }> {
    return request('PUT', `/viewer/docs/${encodeURIComponent(slug)}/selection`, { addresses });
  }

  /**
   * Report the document shown in this window (PUT /viewer/focus; null = Dashboard). Only in daemon memory, used by
   * `open_doc` without a slug: not a document write, so not through the write queue. `keepalive` for the `pagehide` report
   * (fast path; the guarantee is this window's `/viewer/events` stream closing).
   */
  putFocus(slug: string | null, opts: { keepalive?: boolean } = {}): Promise<{ slug: string | null; focused: string | null }> {
    return request('PUT', '/viewer/focus', { slug }, undefined, opts.keepalive);
  }

  /** Delete a page and its boards; the last page → ApiError CONFLICT. */
  deletePage(slug: string, pageId: string): Promise<PageResult> {
    return this.#write(
      () => request<PageResult>('DELETE', pagesPath(slug, pageId)),
      () => [slug],
    );
  }

  // ---- Comments (story 9.4): POST /viewer/docs/:slug/comments/{create,reply,resolve} — message author = the app user
  // ("You"). The `…/comments` list route is not used by this client (threads come with the document) — it stays for other consumers. ----

  /** New thread: pin on a layer (`nodeId`) or a free point (`x`,`y`; `pageId` optional → first page). */
  addComment(slug: string, body: CommentCreateBody): Promise<CommentCreateResult> {
    return this.#write(
      () => request<CommentCreateResult>('POST', `${commentsPath(slug)}/create`, body),
      () => [slug],
    );
  }

  /** Reply to thread `threadId` (the user's message at the end of the thread). */
  replyComment(slug: string, threadId: string, text: string): Promise<CommentReplyResult> {
    return this.#write(
      () => request<CommentReplyResult>('POST', `${commentsPath(slug)}/reply`, { threadId, text }),
      () => [slug],
    );
  }

  /** Delete a thread permanently (not resolve — the document loses the thread; restore through History). */
  deleteComment(slug: string, threadId: string): Promise<CommentDeleteResult> {
    return this.#write(
      () => request<CommentDeleteResult>('POST', `${commentsPath(slug)}/delete`, { threadId }),
      () => [slug],
    );
  }

  /** Mark a thread resolved / reopen it (`resolved` default true). Idempotent — same status → rev unchanged. */
  resolveComment(slug: string, threadId: string, resolved?: boolean): Promise<CommentResolveResult> {
    return this.#write(
      () => request<CommentResolveResult>('POST', `${commentsPath(slug)}/resolve`, { threadId, ...(resolved !== undefined ? { resolved } : {}) }),
      () => [slug],
    );
  }

  /**
   * Ask an agent to fix this thread (mailbox, spec-comment-to-fix): fixRequest `open` + a prompt message in the thread.
   * `agent` = target harness (optional). Idempotent — already open → rev unchanged.
   */
  requestFix(slug: string, threadId: string, agent?: string): Promise<CommentFixResult> {
    return this.#write(
      () => request<CommentFixResult>('POST', `${commentsPath(slug)}/${encodeURIComponent(threadId)}/fix`, agent !== undefined ? { agent } : {}),
      () => [slug],
    );
  }

  /** Cancel a still open fix request. Idempotent — already cancelled → rev unchanged; other terminal states → 409. */
  cancelFix(slug: string, threadId: string): Promise<CommentFixResult> {
    return this.#write(
      () => request<CommentFixResult>('POST', `${commentsPath(slug)}/${encodeURIComponent(threadId)}/fix`, { outcome: 'cancelled' }),
      () => [slug],
    );
  }

  /**
   * Export a board PNG (POST /viewer/docs/:slug/export): PNG bytes + file name from `content-disposition`.
   * `nodeId` (Copy as PNG) = one stored node inside that board; another board/missing → 404 NOT_FOUND.
   * No session; errors keep the AD-11 shape (JSON).
   */
  async exportPng(slug: string, boardId: string, scale: 1 | 2, nodeId?: string): Promise<{ blob: Blob; filename: string }> {
    let res: Response;
    try {
      res = await viewerHost().fetch(`/viewer/docs/${encodeURIComponent(slug)}/export`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ boardId, scale, ...(nodeId !== undefined ? { nodeId } : {}) }),
      });
    } catch (e) {
      setOffline(true);
      throw new OfflineError(e instanceof Error ? e.message : String(e));
    }
    if (res.ok && (res.headers.get('content-type') ?? '').startsWith('image/png')) {
      setOffline(false);
      return { blob: await res.blob(), filename: exportFileName(res.headers.get('content-disposition'), `${slug}@${scale}x.png`) };
    }
    let json: { ok?: boolean; error?: { code: string; message: string; hint: string } } | undefined;
    try {
      json = await res.json();
    } catch {
      json = undefined;
    }
    if (!json && (res.status === 502 || res.status === 504)) {
      setOffline(true);
      throw new OfflineError(`HTTP ${res.status}`);
    }
    setOffline(false);
    const err = json?.error ?? { code: 'EXPORT_FAILED', message: `HTTP ${res.status}`, hint: '' };
    const { code, message, hint, ...extra } = err;
    throw new ApiError(code, message, hint, res.status, extra);
  }

  /**
   * Export the selection to a file on disk (Export section of the Design tab): POST /viewer/docs/:slug/export-file. The daemon writes
   * straight to `dir` (absolute/`~`) with the extension from `format`; name clashes get a suffix. Reply: the written path.
   */
  async exportFile(
    slug: string,
    body: { boardId: string; nodeId?: string; scale: 1 | 2; format: ExportFormat; dir: string; name: string } & ExportVideoTiming,
  ): Promise<{ path: string; bytes: number; dropped: string[] }> {
    let res: Response;
    try {
      res = await viewerHost().fetch(`/viewer/docs/${encodeURIComponent(slug)}/export-file`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    } catch (e) {
      setOffline(true);
      throw new OfflineError(e instanceof Error ? e.message : String(e));
    }
    let json: { ok?: boolean; data?: { path: string; bytes: number; dropped: string[] }; error?: { code: string; message: string; hint: string } } | undefined;
    try {
      json = await res.json();
    } catch {
      json = undefined;
    }
    if (!json && (res.status === 502 || res.status === 504)) {
      setOffline(true);
      throw new OfflineError(`HTTP ${res.status}`);
    }
    if (res.ok && json?.ok && json.data) {
      setOffline(false);
      return json.data;
    }
    setOffline(false);
    const err = json?.error ?? { code: 'EXPORT_FAILED', message: `HTTP ${res.status}`, hint: '' };
    const { code, message, hint, ...extra } = err;
    throw new ApiError(code, message, hint, res.status, extra);
  }

  /**
   * Export the selection as a browser download (Export section of the Design tab, spec-viewer-export-download):
   * POST /viewer/docs/:slug/export-download renders all `exports` rows and returns bytes —
   * one file (original extension) for one row, one `.zip` for several. File name from
   * `content-disposition`. No session; errors stay AD-11 (JSON).
   */
  async exportDownload(
    slug: string,
    body: { boardId: string; nodeId?: string; name?: string; exports: readonly ({ scale: 1 | 2; format: ExportFormat; suffix: string } & ExportVideoTiming)[] },
  ): Promise<{ blob: Blob; filename: string; outOfTime: boolean; unfinished: ExportDownloadUnfinished[] }> {
    let res: Response;
    try {
      res = await viewerHost().fetch(`/viewer/docs/${encodeURIComponent(slug)}/export-download`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    } catch (e) {
      setOffline(true);
      throw new OfflineError(e instanceof Error ? e.message : String(e));
    }
    const type = res.headers.get('content-type') ?? '';
    if (res.ok && !type.startsWith('application/json')) {
      setOffline(false);
      const fallback = body.exports.length === 1 ? `export.${body.exports[0]!.format}` : 'export.zip';
      return {
        blob: await res.blob(),
        filename: exportFileName(res.headers.get('content-disposition'), fallback),
        outOfTime: res.headers.get('x-lakar-export-out-of-time') === 'true',
        unfinished: decodeUnfinishedRows(res.headers.get('x-lakar-export-unfinished')),
      };
    }
    let json: { ok?: boolean; error?: { code: string; message: string; hint: string } } | undefined;
    try {
      json = await res.json();
    } catch {
      json = undefined;
    }
    if (!json && (res.status === 502 || res.status === 504)) {
      setOffline(true);
      throw new OfflineError(`HTTP ${res.status}`);
    }
    setOffline(false);
    const err = json?.error ?? { code: 'EXPORT_FAILED', message: `HTTP ${res.status}`, hint: '' };
    const { code, message, hint, ...extra } = err;
    throw new ApiError(code, message, hint, res.status, extra);
  }

  #sessionId(): Promise<string> {
    this.#session ??= request<{ sessionId: string }>('POST', '/sessions', { client: CLIENT }).then(
      (d) => d.sessionId,
      (e) => {
        this.#session = undefined;
        throw e;
      },
    );
    return this.#session;
  }

  /**
   * Run `fn` with a session whose active document is `slug`; `fn` receives the rev from the `/docs/open` response.
   * `minRev` (a rev the caller has already seen) newer than the active rev → reopen for the latest rev.
   * Session lost (daemon restart, 401) → recreate once.
   */
  #withDoc<T>(slug: string, fn: (session: string, rev: number) => Promise<T>, minRev = -1): Promise<T> {
    const run = async (): Promise<T> => {
      if (!this.#known.has(slug)) {
        await this.listDocs();
        if (!this.#known.has(slug)) throw docGone(slug);
      }
      for (let attempt = 0; ; attempt++) {
        const session = await this.#sessionId();
        try {
          if (this.#active !== slug || this.#activeRev < minRev) {
            this.#active = undefined;
            // open_doc creates the document when the slug does not exist: make sure it still exists right before opening.
            try {
              await request('GET', `/viewer/docs/${encodeURIComponent(slug)}`);
            } catch (e) {
              if (e instanceof ApiError && e.code === 'NOT_FOUND') {
                this.#known.delete(slug);
                throw docGone(slug);
              }
              throw e;
            }
            const opened = await request<{ rev: number }>('POST', '/docs/open', { slug }, session);
            this.#active = slug;
            this.#activeRev = opened.rev;
          }
          return await fn(session, this.#activeRev);
        } catch (e) {
          if (attempt === 0 && e instanceof ApiError && e.status === 401) {
            this.#session = undefined;
            this.#active = undefined;
            continue;
          }
          throw e;
        }
      }
    };
    const next = this.#queue.then(run, run);
    this.#queue = next.catch(() => undefined);
    return next;
  }

  /**
   * Board PNG (same renderer as bench, AD-6), cached per `slug@rev:boardId` with the rev the daemon
   * actually rendered (`/docs/open` response), not the caller's rev (`seenRev` is only a hint).
   * `seenRev` = last rev this board changed: a PNG rendered at rev ≥ `seenRev` is still correct and reused,
   * so when the document rev rises only touched boards are re-rendered.
   */
  screenshot(slug: string, seenRev: number, boardId: string): Promise<Screenshot> {
    const latest = this.#latest.get(`${slug}:${boardId}`);
    if (latest && latest.rev >= seenRev) return latest.shot;
    const pendingKey = `${slug}@${seenRev}:${boardId}`;
    let pending = this.#pending.get(pendingKey);
    if (!pending) {
      pending = this.#withDoc(
        slug,
        (s, rev) => {
          const key = `${slug}@${rev}:${boardId}`;
          let hit = this.#shots.get(key);
          if (!hit) {
            hit = request<{ boardId: string; width: number; height: number; mimeType: string; png: string }>('POST', '/screenshot', { boardId }, s).then((d) => ({
              boardId: d.boardId,
              width: d.width,
              height: d.height,
              url: pngUrl(d.png),
            }));
            const latestKey = `${slug}:${boardId}`;
            const entry = { rev, shot: hit };
            hit.catch(() => {
              this.#shots.delete(key);
              if (this.#latest.get(latestKey) === entry) this.#latest.delete(latestKey);
            });
            this.#shots.set(key, hit);
            const prev = this.#latest.get(latestKey);
            if (!prev || prev.rev <= rev) {
              this.#latest.set(latestKey, entry);
              // This board's older rev PNG is not used any more (revs only rise): drop it and revoke its URL.
              if (prev && prev.rev < rev) {
                const oldKey = `${slug}@${prev.rev}:${boardId}`;
                if (this.#shots.get(oldKey) === prev.shot) this.#shots.delete(oldKey);
                revokeLater(prev.shot);
              }
            }
          }
          return hit;
        },
        seenRev,
      );
      const done = () => this.#pending.delete(pendingKey);
      pending.then(done, done);
      this.#pending.set(pendingKey, pending);
    }
    return pending;
  }

  inspect(slug: string, id: string, depth = 0): Promise<InspectResult> {
    return this.#withDoc(slug, (s) => request<InspectResult>('POST', '/inspect', { id, depth }, s));
  }

  /**
   * Run snippet `code` on document `slug` from the viewer session (manual layers). Transaction, history and
   * `layout_check` are the same as an agent execute; failure → ApiError (the daemon rolls the document back).
   */
  execute(slug: string, code: string, description: string): Promise<ExecuteResult> {
    return this.#withDoc(slug, async (s) => {
      const r = await request<ExecuteResult>('POST', '/execute', { code, description }, s);
      if (this.#active === slug) this.#activeRev = Math.max(this.#activeRev, r.rev);
      return r;
    });
  }

  /** Upload an image (raw bytes) to the daemon asset store. Not an image → 400, > 20 MB → 413 (ApiError). */
  async uploadAsset(file: Blob): Promise<UploadedAsset> {
    let res: Response;
    try {
      res = await viewerHost().fetch('/viewer/assets', { method: 'POST', headers: { 'content-type': file.type || 'application/octet-stream' }, body: file });
    } catch (e) {
      setOffline(true);
      throw new OfflineError(e instanceof Error ? e.message : String(e));
    }
    let json: { ok?: boolean; data?: UploadedAsset; error?: { code: string; message: string; hint: string } } | undefined;
    try {
      json = await res.json();
    } catch {
      json = undefined;
    }
    if (!json && (res.status === 502 || res.status === 503 || res.status === 504)) {
      setOffline(true);
      throw new OfflineError(`HTTP ${res.status}`);
    }
    setOffline(false);
    if (json?.ok && json.data) return json.data;
    const err = json?.error ?? { code: res.status === 413 ? 'SCHEMA_INVALID' : 'EXEC_ERROR', message: res.status === 413 ? 'Image is larger than 20 MB' : `HTTP ${res.status}`, hint: '' };
    const { code, message, hint, ...extra } = err;
    throw new ApiError(code, message, hint, res.status, extra);
  }

  /** Search the icon catalog (POST /icons/search, needs a session; no active document). Session lost → recreate once. */
  async iconSearch(query: string, limit = 48): Promise<IconResult[]> {
    for (let attempt = 0; ; attempt++) {
      const session = await this.#sessionId();
      try {
        const { results } = await request<{ results: IconResult[] }>('POST', '/icons/search', { query, limit }, session);
        return results;
      } catch (e) {
        if (attempt === 0 && e instanceof ApiError && e.status === 401) {
          this.#session = undefined;
          this.#active = undefined;
          continue;
        }
        throw e;
      }
    }
  }

  layoutCheck(slug: string): Promise<LayoutCheck> {
    return this.#withDoc(slug, async (s) => ({ ...(await request<Omit<LayoutCheck, 'ranAt'>>('POST', '/layout-check', {}, s)), ranAt: Date.now() }));
  }

  // ---- Cloud sign-in (spec-cloud-auth story D): `/viewer/auth/*`; the session token stays in the daemon. ----

  /** Cloud sign-in status (`GET /viewer/auth/status`). `providers` is filled when the service answers; `host` = LAKAR_CLOUD_URL host. */
  authStatus(): Promise<AuthStatus> {
    return request<AuthStatus>('GET', '/viewer/auth/status');
  }

  /**
   * Start sign-in (POST /viewer/auth/start): `{provider:'google'|'github'}` → `{url}` the viewer opens
   * in the system browser (`window.open` in a browser; `openExternal` in desktop.ts for the Tauri app —
   * `window.open` is a no-op there); `{provider:'email', email}` → `{sent:true}` (magic link sent).
   */
  authStart(body: AuthStartBody): Promise<AuthStartResult> {
    return request<AuthStartResult>('POST', '/viewer/auth/start', body);
  }

  /** Verify a 6-digit OTP code (POST /viewer/auth/otp/verify); success = sign-in completes in place. */
  authOtpVerify(body: { email: string; code: string }): Promise<AuthOtpVerifyResult> {
    return request<AuthOtpVerifyResult>('POST', '/viewer/auth/otp/verify', body);
  }

  /** Sign out (POST /viewer/auth/logout): delete the local session + revoke on the service. Idempotent. */
  authLogout(): Promise<{ signedIn: false }> {
    return request<{ signedIn: false }>('POST', '/viewer/auth/logout');
  }
  // ---- Share link (plan-share-link-ui): `/viewer/*` proxy to @lakar/api; no document session. ----

  /** Active shares of document `slug` (+ `configured:false` when lakard's cloud env is not set). */
  listShares(slug: string): Promise<ShareList> {
    return request<ShareList>('GET', `/viewer/docs/${encodeURIComponent(slug)}/shares`);
  }

  /** Create a new link: render the board snapshot, then upload it to the service (the daemon renders). */
  createShare(slug: string, permissions?: SharePermissions): Promise<ShareUpload> {
    return request<ShareUpload>('POST', `/viewer/docs/${encodeURIComponent(slug)}/share`, permissions ? { permissions } : undefined);
  }

  /** Change permissions and/or expiry of link `token` (`expiresAt:null` = Never). */
  patchShare(token: string, patch: SharePatch): Promise<Record<string, unknown>> {
    return request('PATCH', `/viewer/shares/${encodeURIComponent(token)}`, patch);
  }

  /** Revoke link `token` — all its public GETs are 404 at once. */
  revokeShare(token: string): Promise<{ token: string; revoked: boolean }> {
    return request('DELETE', `/viewer/shares/${encodeURIComponent(token)}`);
  }

  /** "Update snapshot": re-render `slug` and replace the PNG/doc of link `token` (URL & comments stay). */
  refreshShare(token: string, slug: string): Promise<ShareUpload> {
    return request<ShareUpload>('POST', `/viewer/shares/${encodeURIComponent(token)}/refresh`, { slug });
  }
}

const docGone = (slug: string) => new ApiError('NOT_FOUND', `document ${slug} does not exist`, 'pick a document from the Dashboard', 404);

function pngUrl(base64: string): string {
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return URL.createObjectURL(new Blob([bytes], { type: 'image/png' }));
}

/** Decode the daemon's unfinished header; a broken/absent header counts as empty so a download does not fail on metadata. */
function decodeUnfinishedRows(raw: string | null): ExportDownloadUnfinished[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(decodeURIComponent(raw)) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((row) => {
      const r = row as Partial<ExportDownloadUnfinished>;
      return typeof r.index === 'number' && (r.scale === 1 || r.scale === 2) && (r.format === 'png' || r.format === 'svg' || r.format === 'mp4' || r.format === 'webm') && typeof r.suffix === 'string'
        ? [{ index: r.index, scale: r.scale, format: r.format, suffix: r.suffix }]
        : [];
    });
  } catch {
    return [];
  }
}

/** File name from the `content-disposition` header (`filename*="UTF-8''…"` first, then `filename="…"`); no name → `fallback`. */
export function exportFileName(disposition: string | null, fallback: string): string {
  const star = /filename\*=UTF-8''([^;]+)/i.exec(disposition ?? '')?.[1]?.trim();
  if (star) {
    try {
      const decoded = decodeURIComponent(star);
      if (decoded && !/[\\/]/.test(decoded)) return decoded;
    } catch {
      // broken percent-encoding → fall back to filename=
    }
  }
  const m = /filename="([^"]+)"/i.exec(disposition ?? '') ?? /filename=([^;]+)/i.exec(disposition ?? '');
  const name = m?.[1]?.trim();
  return name && !/[\\/]/.test(name) ? name : fallback;
}

export const api = new ViewerClient();

/** SVG preview URL of a catalog icon (GET /viewer/icons/:lib/:icon). */
export const iconPreviewUrl = (lib: string, icon: string) => viewerHost().iconPreviewUrl?.(lib, icon) ?? `/viewer/icons/${encodeURIComponent(lib)}/${encodeURIComponent(icon)}`;

export function errorText(e: unknown): string {
  if (e instanceof OfflineError) return "Can't reach lakard";
  if (e instanceof ApiError) return e.hint ? `${e.message} (${e.hint})` : e.message;
  if (e instanceof Error) return e.message;
  return String(e);
}
