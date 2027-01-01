// Web client in-browser backend (spec-web-client): answers viewer requests (`fetch` through the viewer host, see
// packages/viewer/src/host.ts) for ONE room document, mimicking the lakard route contract on a room slug
// (ops.ts, pages.ts, rooms.ts, DocTransport#inspect). Writes always go through `RoomSession.commit` (core ops,
// deterministic contract); there is no local history/snapshot — same as a room on desktop.
// Daemon-only routes (agent, render export, paste/import, local files, account) → NOT_SUPPORTED with a message
// pointing to the desktop app.
import { IdAllocator } from '@lakar/core';
import { LakarError, OPS_MAX, type DocOp, type LakarDocument } from '@lakar/schema';
import type { WebAssets } from './assets.js';
import type { WebEventBus } from './events.js';
import type { CommitOutcome, RoomPeer, RoomSession } from './roomSession.js';

/** The part of RoomSession used by the backend (tests inject a fake). */
export type RoomLike = Pick<RoomSession, 'commit' | 'commitOps' | 'sendPresence' | 'replica' | 'peerId' | 'peerList' | 'access' | 'connected' | 'server' | 'token'>;

export type BackendOptions = {
  room: RoomLike;
  /** Room document slug in the viewer (`room-<token6>`). */
  slug: string;
  /** File display name (room title). */
  name: () => string;
  assets: WebAssets;
  events: WebEventBus;
};

/** Room document slug in the viewer: `room-<6 token characters>` (parity with daemon tokenSlug; view state per room). */
export function roomSlug(token: string): string {
  const s = token
    .slice(0, 6)
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '')
    .replace(/^-+|-+$/g, '');
  return `room-${s || 'x'}`;
}

/** Path prefixes answered by the backend; the rest (static fonts/icons) goes to the network. */
const API_PREFIXES = ['/viewer/', '/sessions', '/docs/', '/inspect', '/execute', '/screenshot', '/icons/search', '/status', '/layout-check', '/boards'];

export const isApiPath = (path: string): boolean => API_PREFIXES.some((p) => path === p.replace(/\/$/, '') || path.startsWith(p));

/** HTTP status per error code (parity with daemon STATUS). */
const STATUS: Record<string, number> = {
  SCHEMA_INVALID: 400,
  NOT_FOUND: 404,
  CONFLICT: 409,
  NO_ACTIVE_DOC: 409,
  FORBIDDEN: 403,
  NOT_SUPPORTED: 501,
  VERSION_MISMATCH: 409,
  ICON_UNKNOWN: 400,
  FONT_MISSING: 400,
  EXEC_ERROR: 503,
};

const DESC_MAX = 200;
const OPS_DEFAULT_DESCRIPTION = 'Edited in app';
const PAGE_NAME_MAX = 100;

/** Desktop app only features (need lakard: render, agents, local files). */
export const notSupported = (what: string) =>
  new LakarError('NOT_SUPPORTED', `${what} isn't available in the web app yet`, { hint: 'open this file in the Lakar desktop app to use it' });

const invalid = (message: string, hint: string) => new LakarError('SCHEMA_INVALID', message, { hint });

const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const ok = (data: unknown) => json(200, { ok: true, data });

function errorResponse(e: unknown): Response {
  if (e instanceof LakarError) {
    return json(STATUS[e.code] ?? 500, { ok: false, error: e.toBody() });
  }
  const message = e instanceof Error ? e.message : String(e);
  return json(500, { ok: false, error: { code: 'EXEC_ERROR', message, hint: 'reload the page and try again', retryable: true } });
}

/** Default page name `Page N` (parity with daemon defaultPageName). */
function defaultPageName(pages: readonly { name: string }[]): string {
  const taken = new Set(pages.map((p) => p.name));
  for (let n = pages.length + 1; ; n++) if (!taken.has(`Page ${n}`)) return `Page ${n}`;
}

type AnyTree = { id: string; name: string; children?: readonly AnyTree[] };

/** Node `id` (page root or its descendants) with its owning root (parity with daemon inspect.ts). */
function locateNode(doc: LakarDocument, id: string): { root: AnyTree; node: AnyTree } | undefined {
  const walk = (n: AnyTree): AnyTree | undefined => {
    if (n.id === id) return n;
    for (const c of n.children ?? []) {
      const hit = walk(c);
      if (hit) return hit;
    }
    return undefined;
  };
  for (const p of doc.pages) {
    for (const b of p.children as readonly AnyTree[]) {
      const node = walk(b);
      if (node) return { root: b, node };
    }
  }
  return undefined;
}

/** Inspect tree without bounds (render unavailable; parity with DocTransport#inspect in room mode). */
function inspectTree(node: AnyTree, depth: number, comments: ReadonlyMap<string, number>): Record<string, unknown> {
  const { children, ...props } = node;
  const out: Record<string, unknown> = { ...props };
  const c = comments.get(node.id);
  if (c) out.commentCount = c;
  if (Array.isArray(children)) {
    if (depth > 0) out.children = children.map((ch) => inspectTree(ch, depth - 1, comments));
    else out.childCount = children.length;
  }
  return out;
}

const INSPECT_MAX_BYTES = 32 * 1024;

function openCommentCounts(doc: LakarDocument): Map<string, number> {
  const out = new Map<string, number>();
  for (const t of (doc.comments ?? []) as readonly { nodeId?: string; status: string }[]) if (t.status === 'open' && t.nodeId) out.set(t.nodeId, (out.get(t.nodeId) ?? 0) + 1);
  return out;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export class WebBackend {
  readonly #o: BackendOptions;
  /** Fake session for the agent style routes (`/sessions`, `/docs/open`, `/inspect`) used by the viewer. */
  readonly #session = `web-${Math.random().toString(36).slice(2, 10)}`;

  constructor(options: BackendOptions) {
    this.#o = options;
  }

  #doc(): LakarDocument {
    const d = this.#o.room.replica;
    if (!d) throw new LakarError('EXEC_ERROR', 'Still connecting to the file…', { hint: 'wait a moment', retryable: true });
    return d;
  }

  #checkSlug(slug: string): void {
    if (slug !== this.#o.slug) throw new LakarError('NOT_FOUND', `document ${slug} does not exist`, { hint: 'the web app only has the shared file open' });
  }

  #summary() {
    const doc = this.#o.room.replica;
    const pages = doc?.pages ?? [];
    const boards = pages.flatMap((p) => (p.children as readonly { id: string; type?: string }[]).filter((b) => b.type === 'board'));
    return {
      slug: this.#o.slug,
      name: this.#o.name(),
      rev: doc?.rev ?? 0,
      updatedAt: new Date().toISOString(),
      boardCount: boards.length,
      firstBoardId: boards[0]?.id ?? null,
      remote: true,
      server: this.#o.room.server,
      peers: this.#o.room.peerList.length,
      connected: this.#o.room.connected,
    };
  }

  /** The commit + `change` event were already emitted by the session onDoc hook (do not emit twice). */
  async #commitOps(ops: DocOp[], description: string): Promise<CommitOutcome> {
    return this.#o.room.commitOps(ops, description);
  }

  /** Viewer style `fetch`: API path → AD-11 JSON Response; otherwise the normal network. */
  fetch = async (input: string, init?: RequestInit): Promise<Response> => {
    const url = new URL(input, 'http://web.local');
    if (!isApiPath(url.pathname)) return globalThis.fetch(input, init);
    const method = (init?.method ?? 'GET').toUpperCase();
    let body: unknown;
    if (typeof init?.body === 'string') {
      try {
        body = JSON.parse(init.body);
      } catch {
        return errorResponse(invalid('body is not JSON', 'send JSON'));
      }
    }
    try {
      return await this.#route(method, url.pathname, url.searchParams, body);
    } catch (e) {
      return errorResponse(e);
    }
  };

  async #route(method: string, path: string, query: URLSearchParams, body: unknown): Promise<Response> {
    const o = this.#o;
    const seg = path.split('/').filter(Boolean).map((s) => decodeURIComponent(s));
    // ---- agent style session used by the viewer for inspect ----
    if (method === 'POST' && path === '/sessions') return ok({ sessionId: this.#session });
    if (method === 'POST' && path === '/docs/open') {
      const slug = isObj(body) && typeof body.slug === 'string' ? body.slug : '';
      this.#checkSlug(slug);
      return ok({ slug, rev: this.#doc().rev });
    }
    if (method === 'POST' && path === '/inspect') return ok(this.#inspect(body));
    if (path === '/status') return ok({ version: 'web', transport: 'web', server: o.room.server });
    if (method === 'POST' && path === '/icons/search') {
      const q = isObj(body) && typeof body.query === 'string' ? body.query : '';
      const limit = isObj(body) && typeof body.limit === 'number' ? body.limit : 48;
      return ok({ results: await o.assets.searchIcons(q, limit) });
    }
    if (seg[0] !== 'viewer') throw notSupported(path === '/execute' ? 'Running code' : path === '/screenshot' ? 'Rendering previews' : 'This action');

    // ---- /viewer/* ----
    const [, a, b, c, d] = seg;
    if (method === 'GET' && a === 'docs' && b === undefined) return ok({ docs: o.room.replica ? [this.#summary()] : [] });
    if (method === 'GET' && a === 'archive') return ok({ docs: [] });
    if (method === 'GET' && a === 'folders' && b === undefined) return ok({ folders: [], membership: {} });
    if (method === 'GET' && a === 'fonts') return ok({ families: await o.assets.families() });
    if (method === 'GET' && a === 'render-deps') return ok(await o.assets.renderDeps(query.getAll('font'), query.getAll('icon')));
    if (method === 'GET' && a === 'auth' && b === 'status') return ok({ configured: false, signedIn: false });
    if (method === 'PUT' && a === 'focus') return ok({ slug: isObj(body) && typeof body.slug === 'string' ? body.slug : null, focused: null });
    if (a === 'rooms' && b !== undefined) return this.#rooms(method, b, c, body);
    if (a === 'docs' && b !== undefined) {
      this.#checkSlug(b);
      if (method === 'GET' && c === undefined) return ok({ doc: this.#doc() });
      if (method === 'GET' && c === 'history') return ok({ entries: [] });
      if (method === 'PUT' && c === 'selection') {
        const addresses = isObj(body) && Array.isArray(body.addresses) ? body.addresses.filter((x): x is string => typeof x === 'string') : [];
        return ok({ slug: b, rev: this.#doc().rev, addresses });
      }
      if (method === 'POST' && c === 'ops') return ok(await this.#ops(b, body));
      if (c === 'pages') return ok(await this.#pages(method, b, d, seg[5], body));
      if (c === 'comments') throw notSupported('Comments');
      if (c === 'versions') throw notSupported('Saving versions');
      if (c === 'export' || c === 'export-file' || c === 'export-download') throw notSupported('Export');
      if (c === 'paste' || c === 'import-url') throw notSupported('Pasting this content');
    }
    if (a === 'assets') throw notSupported('Uploading images');
    throw notSupported('This action');
  }

  #rooms(method: string, slug: string, what: string | undefined, body: unknown): Response {
    const o = this.#o;
    this.#checkSlug(slug);
    if (method === 'GET' && what === 'peers') return ok({ slug, connected: o.room.connected, peers: o.room.peerList, ...(o.room.peerId !== undefined ? { self: o.room.peerId } : {}) });
    if (method === 'PUT' && what === 'presence') {
      if (!isObj(body) || !('presence' in body)) throw invalid('presence is required', 'send {presence}');
      o.room.sendPresence(body.presence);
      return ok({ slug });
    }
    if (method === 'GET' && what === 'share') {
      // Only the token this guest holds can be shared (the client never knows other tokens).
      const access = o.room.access ?? 'view';
      return ok({ slug, server: o.room.server, access, ...(access === 'edit' ? { editToken: o.room.token } : { viewToken: o.room.token }) });
    }
    if (what === 'leave') return ok({ slug, server: o.room.server });
    throw notSupported('This action');
  }

  async #ops(slug: string, body: unknown) {
    if (!isObj(body) || !Array.isArray(body.ops) || body.ops.length === 0 || body.ops.length > OPS_MAX) {
      throw invalid(`ops must hold 1–${OPS_MAX} ops`, `send {ops:[{op:"update", id, patch}, …], description?}`);
    }
    const description = typeof body.description === 'string' && body.description.trim() ? body.description.trim().slice(0, DESC_MAX) : OPS_DEFAULT_DESCRIPTION;
    this.#requireEdit();
    const r = await this.#commitOps(body.ops as DocOp[], description);
    return { slug, rev: r.doc.rev, created: r.created, inverse: r.inverse, refs: r.refs };
  }

  #requireEdit(): void {
    if (this.#o.room.access === 'view') throw new LakarError('FORBIDDEN', 'You can only view this file', { hint: 'ask the owner for an edit link' });
  }

  async #pages(method: string, slug: string, pageId: string | undefined, action: string | undefined, body: unknown) {
    this.#requireEdit();
    const room = this.#o.room;
    const indexOf = (doc: LakarDocument, id: string) => {
      const i = doc.pages.findIndex((p) => p.id === id);
      if (i < 0) throw new LakarError('NOT_FOUND', `page ${id} does not exist in ${slug}`, { hint: 'reload the page' });
      return i;
    };
    if (method === 'POST' && pageId === undefined) {
      const name = isObj(body) && typeof body.name === 'string' && body.name.trim() ? body.name.trim().slice(0, PAGE_NAME_MAX) : undefined;
      let id = '';
      const r = await room.commit((base) => {
        const pageName = name ?? defaultPageName(base.pages);
        id = IdAllocator.forDocument(base).next();
        return { ops: [{ op: 'insertPage', page: { id, name: pageName, children: [] } } as DocOp], description: `Added page ${JSON.stringify(pageName)}` };
      });
      return { slug, rev: r.doc.rev, pageId: id };
    }
    if (pageId === undefined) throw notSupported('This action');
    if (method === 'POST' && action === 'rename') {
      const name = isObj(body) && typeof body.name === 'string' ? body.name.trim() : '';
      if (!name || name.length > PAGE_NAME_MAX) throw invalid('name must be 1–100 characters', 'send {name}');
      const r = await room.commit((base) => {
        const i = indexOf(base, pageId);
        if (base.pages[i]!.name === name) return null;
        return { ops: [{ op: 'renamePage', id: pageId, name } as DocOp], description: `Renamed page to ${JSON.stringify(name)}` };
      });
      return { slug, rev: r.doc.rev, pageId };
    }
    if (method === 'POST' && action === 'move') {
      const index = isObj(body) && typeof body.index === 'number' && Number.isInteger(body.index) ? body.index : -1;
      const r = await room.commit((base) => {
        const from = indexOf(base, pageId);
        if (index < 0 || index >= base.pages.length) throw invalid(`index must be 0..${base.pages.length - 1}`, 'index = final position of the page');
        if (index === from) return null;
        return { ops: [{ op: 'movePage', id: pageId, index } as DocOp], description: `Moved page ${JSON.stringify(base.pages[from]!.name)}` };
      });
      return { slug, rev: r.doc.rev, pageId };
    }
    if (method === 'DELETE' && action === undefined) {
      const r = await room.commit((base) => {
        const i = indexOf(base, pageId);
        if (base.pages.length === 1) throw new LakarError('CONFLICT', 'A file needs at least one page', { hint: 'add another page first' });
        return { ops: [{ op: 'removePage', id: pageId } as DocOp], description: `Deleted page ${JSON.stringify(base.pages[i]!.name)}` };
      });
      return { slug, rev: r.doc.rev, pageId };
    }
    throw notSupported('This action');
  }

  #inspect(body: unknown) {
    const doc = this.#doc();
    const id = isObj(body) && typeof body.id === 'string' ? body.id : '';
    const depth = isObj(body) && typeof body.depth === 'number' && Number.isInteger(body.depth) ? Math.max(0, Math.min(6, body.depth)) : 2;
    const hit = locateNode(doc, id);
    if (!hit) throw new LakarError('NOT_FOUND', `node ${id} does not exist in the document`, { hint: 'reload the page' });
    const comments = openCommentCounts(doc);
    for (let dd = depth; dd >= 0; dd--) {
      const tree = inspectTree(hit.node, dd, comments);
      if (dd === 0 || JSON.stringify(tree).length <= INSPECT_MAX_BYTES) {
        return { docId: doc.id, rev: doc.rev, boardId: hit.root.id, node: tree, ...(dd < depth ? { truncated: true, depth: dd } : {}) };
      }
    }
    /* c8 ignore next */
    throw new Error('unreachable');
  }

  /** Peer room → event `peers` stream viewer. */
  emitPeers(peers: RoomPeer[], connected: boolean): void {
    this.#o.events.emit('peers', { peers: { slug: this.#o.slug, connected, peers, ...(this.#o.room.peerId !== undefined ? { self: this.#o.room.peerId } : {}) } });
  }
}
