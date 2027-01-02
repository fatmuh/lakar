// Sessions (AD-17): POST /sessions → sessionId, sent in the X-Lakar-Session header.
// Per session the daemon keeps the snippet `keep`, failed snippets (editId, LRU), and the execute call log.
import { randomBytes, randomUUID } from 'node:crypto';
import { PALETTE_KEEP_KEYS } from '@lakar/exec';
import { LakarError, type ErrorCode, type FindingSummary, type LakarDocument } from '@lakar/schema';

/** Number of failed snippets remembered per session (LRU). */
const FAILED_MAX = 20;
/** Number of execute log entries per session. */
const SESSION_LOG_MAX = 200;

/**
 * NO_ACTIVE_DOC hint for all document tools (spec-agent-open-doc). After a daemon restart the MCP client gets a new
 * session without a pin: continue with the slug from the earlier `target`, not `open_doc {}` which could land on another document.
 */
export const NO_ACTIVE_DOC_HINT =
  'to continue the same document (e.g. after a daemon restart) call open_doc {slug} with the slug from the target of an earlier response; otherwise open_doc {} for the document open in the Lakar app';

/** No/unknown session. Marked structurally so HTTP 401 does not depend on the message text. */
export class UnknownSessionError extends LakarError {}

export type FailedSnippet = { code: string; description?: string };
export type ExecuteLogEntry = {
  at: string;
  description: string;
  ok: boolean;
  code?: ErrorCode;
  rev: number;
  /** Duration of render + check of touched boards (ms); absent when there was no check. */
  checkMs?: number;
  /** Summary of this execute's check findings. */
  summary?: FindingSummary;
};

export type Session = {
  id: string;
  activeSlug?: string;
  /**
   * Session's active page ID (story 9.2): default target of `add(null,…)`, `children(null)`, and `place()` in execute.
   * Absent → first page. Set by `switch_page`/`create_page`, cleared when switching documents (`setActiveDoc`),
   * and validated on every use (deleted page → NOT_FOUND + value cleared).
   */
  activePage?: string;
  createdAt: string;
  /** Last activity (any request with the session). */
  lastAt?: string;
  /** Number of execute calls (success + failure), not truncated like `log`. */
  executes: number;
  /** Client that created the session (e.g. `lakar-mcp`), if sent. */
  client?: string;
  /** Agent harness behind the client (MCP `clientInfo.name`, e.g. `claude-code`), from header `x-lakar-agent`. */
  agent?: string;
  /** Agent model (optional), from header `x-lakar-model` (spec-design-batch item 4). */
  model?: string;
  /** Snippet `keep`; replaced only by a successful execute. */
  keep: Record<string, unknown>;
  /** editId → failed snippet (insertion order = LRU order). */
  failed: Map<string, FailedSnippet>;
  log: ExecuteLogEntry[];
  /**
   * visual_diff base rev per document id (stable across rename): `first` = rev before this session's first write,
   * `last` = rev before its last write (agent execute or paste). No write yet → no entry.
   */
  bases?: Map<string, { first: number; last: number }>;
};

const ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

/** Bytes above this limit are discarded (rejection sampling): 248 = 4 × 62, so every character is equally likely. */
const UNBIASED_LIMIT = 256 - (256 % ALNUM.length);

/** Random 8-character [A-Za-z0-9] editId, without modulo bias. */
function newEditId(): string {
  let s = '';
  while (s.length < 8) {
    for (const b of randomBytes(8)) {
      if (b < UNBIASED_LIMIT && s.length < 8) s += ALNUM[b % ALNUM.length];
    }
  }
  return s;
}

/** Keep a failed snippet; return a new editId. The oldest entry is dropped above `FAILED_MAX`. */
export function rememberFailed(session: Session, snippet: FailedSnippet): string {
  let id = newEditId();
  while (session.failed.has(id)) id = newEditId();
  session.failed.set(id, snippet);
  while (session.failed.size > FAILED_MAX) session.failed.delete(session.failed.keys().next().value!);
  return id;
}

/** Take a failed snippet and mark it recently used (LRU). */
export function recallFailed(session: Session, editId: string): FailedSnippet | undefined {
  const hit = session.failed.get(editId);
  if (hit) {
    session.failed.delete(editId);
    session.failed.set(editId, hit);
  }
  return hit;
}

/**
 * Make `slug` the session's active document (open_doc). Moving to another document removes the built-in helper palette
 * (`keep.C`/`keep.FONT`, spec-skeleton-live-build) so the previous document's palette does not leak; the rest of `keep`
 * (the agent's own) stays. Reopening the same document changes nothing.
 */
export function setActiveDoc(session: Pick<Session, 'activeSlug' | 'activePage' | 'keep'>, slug: string): void {
  if (session.activeSlug !== slug) {
    const keep = { ...session.keep };
    for (const k of PALETTE_KEEP_KEYS) delete keep[k];
    session.keep = keep;
    // The page ID belongs to the old document; a new session starts on the first page.
    delete session.activePage;
  }
  session.activeSlug = slug;
}

/**
 * Index of the session's active page in `doc` (default 0). Stored page already deleted → NOT_FOUND and
 * `activePage` is cleared, so the next call goes back to the first page.
 */
export function activePageIndex(session: Pick<Session, 'activePage'>, doc: Pick<LakarDocument, 'id' | 'pages'>): number {
  if (session.activePage === undefined) return 0;
  const i = doc.pages.findIndex((p) => p.id === session.activePage);
  if (i === -1) {
    delete session.activePage;
    throw new LakarError('NOT_FOUND', `the session's active page no longer exists in document ${doc.id}`, {
      hint: 'the page may have been deleted in the app; pick again with switch_page — without switching, the first page is used',
    });
  }
  return i;
}

/** Record an agent write on document `docId` that started from rev `fromRev` (source of the visual_diff default). */
export function noteWrite(session: Pick<Session, 'bases'>, docId: string, fromRev: number): void {
  session.bases ??= new Map();
  const prev = session.bases.get(docId);
  session.bases.set(docId, { first: prev?.first ?? fromRev, last: fromRev });
}

export function logExecute(session: Session, entry: ExecuteLogEntry): void {
  session.executes++;
  session.log.push(entry);
  if (session.log.length > SESSION_LOG_MAX) session.log.splice(0, session.log.length - SESSION_LOG_MAX);
}

/**
 * Author fields of a session's history entry: `client` and `agent` only when present (an entry without both = old
 * shape). Used by agent execute and paste so History/"Last agent" still knows the harness after a restart.
 */
export function authorOf(session: Pick<Session, 'client' | 'agent'>): { client?: string; agent?: string } {
  return { ...(session.client ? { client: session.client } : {}), ...(session.agent ? { agent: session.agent } : {}) };
}

export class Sessions {
  readonly #map = new Map<string, Session>();
  create(client?: string, agent?: string, model?: string): Session {
    const s: Session = {
      id: randomUUID(),
      createdAt: new Date().toISOString(),
      executes: 0,
      keep: {},
      failed: new Map(),
      log: [],
      ...(client ? { client } : {}),
      ...(agent ? { agent } : {}),
      ...(model ? { model } : {}),
    };
    this.#map.set(s.id, s);
    return s;
  }
  get count(): number {
    return this.#map.size;
  }
  /** Sessions by most recent activity (`lastAt` or `createdAt`), max `limit`. */
  recent(limit: number): Session[] {
    const at = (s: Session) => s.lastAt ?? s.createdAt;
    return [...this.#map.values()].sort((a, b) => (at(a) < at(b) ? 1 : at(a) > at(b) ? -1 : 0)).slice(0, limit);
  }
  /** All sessions (creation order), without side effects. */
  all(): Session[] {
    return [...this.#map.values()];
  }
  /**
   * Redirect `activeSlug` of every session pointing at `from` to `to` (rename), or clear it when `to` is
   * undefined (archive/delete: the agent then gets NO_ACTIVE_DOC). Returns the number of sessions changed.
   */
  retarget(from: string, to: string | undefined): number {
    let n = 0;
    for (const s of this.#map.values()) {
      if (s.activeSlug !== from) continue;
      if (to === undefined) delete s.activeSlug;
      else s.activeSlug = to;
      n++;
    }
    return n;
  }
  /** Session by full id, without side effects. */
  byId(id: string): Session | undefined {
    return this.#map.get(id);
  }
  /** Session from headers without side effects (does not change `lastAt`, does not throw). */
  peek(header: string | string[] | undefined): Session | undefined {
    const id = Array.isArray(header) ? header[0] : header;
    return id ? this.#map.get(id) : undefined;
  }
  /** Session from headers; missing/unknown → NOT_FOUND (HTTP 401) so the client creates a new session. */
  require(header: string | string[] | undefined): Session {
    const id = Array.isArray(header) ? header[0] : header;
    const s = id ? this.#map.get(id) : undefined;
    if (!s) {
      throw new UnknownSessionError('NOT_FOUND', id ? `unknown session ${id} (the daemon may have restarted)` : 'header X-Lakar-Session is missing', {
        hint: 'create a new session with POST /sessions, then call open_doc again',
      });
    }
    s.lastAt = new Date().toISOString();
    return s;
  }
}
