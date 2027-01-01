// Read routes for the viewer (Viewer B slice 1): document list and contents at `/viewer/*`, built static assets of
// `packages/viewer` at `/app/*`. Routes in this file do not write to the store or memory copies; viewer write routes
// (file management, Restore, image upload) are in `files.ts`, and layer edits use the ordinary `/execute`.
import { allowAppFrame } from './app-preview.js';
import type { FastifyInstance } from 'fastify';
import { readFile, stat } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrateDocument, parseDocument } from '@lakar/core';
import { LakarError, SLUG_PATTERN, errorMessage, type HistoryEntry, type LakarDocument } from '@lakar/schema';
import type { CheckCounts, CheckLedger } from './checks.js';
import { notFound } from './errors.js';
import { VIEWER_CLIENT, isAgentName } from './events.js';
import type { RoomRegistry } from './rooms.js';
import type { Sessions } from './sessions.js';
import type { DocStore } from './store.js';

/** Default viewer dist: `packages/viewer/dist` (relative to `packages/daemon/{src,dist}`). */
export const VIEWER_DIST_DIR = fileURLToPath(new URL('../../viewer/dist/', import.meta.url));

export type ViewerDocSummary = {
  slug: string;
  /** Display name of the file (case-sensitive, e.g. `My Landing`); absent → show the slug. Additive. */
  name?: string;
  rev: number;
  updatedAt: string;
  boardCount: number;
  firstBoardId: string | null;
  /** Time of the first history entry (optional; documents without history have none). */
  createdAt?: string;
  /** Client that wrote the last history entry (optional; unknown for old sessions that are gone). */
  lastClient?: string;
  /** Agent harness that wrote the last history entry (optional; old entries, app entries, and clients without a header have none). */
  lastAgent?: string;
  /** Last check result covering all boards at the latest rev (optional; daemon memory only). */
  check?: CheckCounts;
  /** Document of a joined `@lakar/sync` room (spec-collab-cloud story 5; `server`/`peers`/`connected` included when remote). */
  remote?: true;
  server?: string;
  peers?: number;
  connected?: boolean;
};

type DocMeta = Pick<ViewerDocSummary, 'createdAt' | 'lastClient' | 'lastAgent'>;

/** History entry for the viewer: the session id is only the public version (8 characters), not the full credential. */
export type ViewerHistoryEntry = {
  rev: number;
  description: string;
  opsSummary: string;
  /** Op counts from `opsSummary` (`kind×n, …`). */
  opCount: number;
  at: string;
  session: string;
  /** Session client if the daemon still knows the session (lost after restart). */
  client?: string;
  /** Authoring agent harness (e.g. `claude-code`), from the entry or a known session; optional. */
  agent?: string;
  /** The content of this version is kept as a snapshot (can be previewed, compared, and restored). */
  snapshot?: boolean;
  /** Named version attached to this rev (spec-viewer-named-versions); its snapshot is pinned. */
  label?: string;
  /** Named version description (optional, additive). */
  versionDescription?: string;
};

export type ViewerRoutesOptions = {
  /** Daemon memory copies (AD-1); read only. */
  docs: ReadonlyMap<string, LakarDocument>;
  store: DocStore;
  /** Daemon sessions (for client names in history); read only. */
  sessions?: Sessions;
  /** Last check result per document (Dashboard Checks column); read only. */
  checks?: CheckLedger;
  /** Viewer build output directory (contains `index.html`). */
  distDir: string;
  /**
   * Serve the static viewer `/app` + `/app/*` (default true). `--headless` mode turns it off:
   * `/viewer/*` routes keep working (spec-collab-cloud story 6).
   */
  serveStatic?: boolean;
  /** Daemon port for permission to frame running apps (spec-app-preview); absent = feature off (cloud workspace). */
  appFramePort?: () => number;
  /** Joined `@lakar/sync` rooms (`remote` entries in the list + replicas for document GET; story 5). */
  rooms?: RoomRegistry;
  /** Logger for non-fatal problems (broken files are skipped). Default `console.warn`. */
  log?: (message: string) => void;
};

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

const isEnoent = (e: unknown) => {
  const code = (e as NodeJS.ErrnoException)?.code;
  return code === 'ENOENT' || code === 'ENOTDIR' || code === 'EISDIR';
};

/** Default number of history entries of `GET /viewer/docs/:slug/history` (newest rev first); `?limit=` 1..HISTORY_LIMIT_MAX. */
export const HISTORY_LIMIT = 200;
export const HISTORY_LIMIT_MAX = 500;

/** History `?limit=` → integer 1..HISTORY_LIMIT_MAX; no query → HISTORY_LIMIT; otherwise SCHEMA_INVALID. */
export function parseHistoryLimit(raw: unknown): number {
  if (raw === undefined) return HISTORY_LIMIT;
  const n = typeof raw === 'string' && /^[1-9]\d{0,3}$/.test(raw) ? Number(raw) : NaN;
  if (!(n >= 1 && n <= HISTORY_LIMIT_MAX)) {
    throw new LakarError('SCHEMA_INVALID', `invalid limit: ${JSON.stringify(raw)}`, {
      hint: `limit opsional = bilangan bulat 1–${HISTORY_LIMIT_MAX} (default ${HISTORY_LIMIT} entri terbaru)`,
    });
  }
  return n;
}

const invalidSlug = (slug: string) =>
  new LakarError('SCHEMA_INVALID', `invalid slug: ${JSON.stringify(slug)}`, {
    hint: `slug must match the pattern ${SLUG_PATTERN.source} (lowercase letters, digits, hyphens; at most 64)`,
  });

const docNotFound = (slug: string) => notFound(`document ${slug} does not exist`, 'use a slug from GET /viewer/docs');

/**
 * Read a document from file without side effects (unlike `DocStore.read`, which may write back migration
 * results and tidy history). `undefined` when the file does not exist; broken file → LakarError.
 */
export async function peekDocument(store: DocStore, slug: string, archived = false): Promise<LakarDocument | undefined> {
  let text: string;
  try {
    text = await readFile(archived ? store.archivedDocPath(slug) : store.docPath(slug), 'utf8');
  } catch (e) {
    if (isEnoent(e)) return undefined;
    throw e;
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (e) {
    throw new LakarError('SCHEMA_INVALID', `document file ${slug}.lakar.json is not valid JSON: ${errorMessage(e)}`, {
      hint: 'restore the file from a backup or open another slug',
    });
  }
  return parseDocument(migrateDocument(json));
}

/** Op count from `kind×n, …`; parts without `×n` count as one. */
export function opCountOf(opsSummary: string): number {
  let n = 0;
  for (const part of opsSummary.split(',')) {
    const t = part.trim();
    if (!t) continue;
    const m = /×(\d+)$/.exec(t);
    n += m ? Number(m[1]) : 1;
  }
  return n;
}

export const summarize = (slug: string, doc: LakarDocument, mtimeMs: number): ViewerDocSummary => ({
  slug,
  rev: doc.rev,
  updatedAt: new Date(mtimeMs).toISOString(),
  boardCount: doc.pages.reduce((n, p) => n + p.children.filter((c) => c.type === 'board').length, 0),
  firstBoardId: doc.pages.flatMap((p) => p.children).find((c) => c.type === 'board')?.id ?? null,
});

const boardIdsOf = (doc: LakarDocument) => doc.pages.flatMap((p) => p.children.filter((b) => b.type === 'board').map((b) => b.id));

/**
 * Client that wrote a history entry: the `client` recorded in the entry (execute since app 11), then a session still
 * known, then the fixed session id `lakar-viewer` (file management from the app).
 */
export function historyClient(h: Pick<HistoryEntry, 'sessionId' | 'client'>, sessions?: Sessions): string | undefined {
  if (typeof h.client === 'string' && h.client) return h.client;
  return sessions?.byId(h.sessionId)?.client ?? (h.sessionId === VIEWER_CLIENT ? VIEWER_CLIENT : undefined);
}

/**
 * Agent harness that wrote a history entry: the `agent` recorded in the entry (since spec-agent-identity-history, revalidated
 * because it is read from disk), then a session still known. App entries (`lakar-viewer`) have no agent.
 */
export function historyAgent(h: Pick<HistoryEntry, 'sessionId' | 'agent'>, sessions?: Sessions): string | undefined {
  if (h.sessionId === VIEWER_CLIENT) return undefined;
  if (isAgentName(h.agent)) return h.agent;
  return sessions?.byId(h.sessionId)?.agent;
}

/** Created (first entry) and Last agent (last entry) from history; entries without `sessionId`/`at` are skipped. */
export function historyMeta(history: readonly HistoryEntry[], sessions?: Sessions): DocMeta {
  const valid = history.filter((h) => typeof h.sessionId === 'string' && typeof h.at === 'string');
  const first = valid[0];
  const last = valid.at(-1);
  const client = last ? historyClient(last, sessions) : undefined;
  const agent = last ? historyAgent(last, sessions) : undefined;
  return { ...(first ? { createdAt: first.at } : {}), ...(client ? { lastClient: client } : {}), ...(agent ? { lastAgent: agent } : {}) };
}

export function registerViewerRoutes(app: FastifyInstance, { docs, store, sessions, checks, distDir, serveStatic = true, appFramePort, rooms, log = (m) => console.warn(m) }: ViewerRoutesOptions): void {
  const root = resolve(distDir);
  /** Document summaries from files per `slug@mtime`: unchanged files are not reparsed. */
  const cache = new Map<string, { mtimeMs: number; summary: ViewerDocSummary; docId: string; boardIds: string[] }>();
  /**
   * History meta per `slug@mtime` (also for in-memory documents): every commit writes history then the document,
   * so the document mtime changes whenever history grows.
   */
  const metaCache = new Map<string, { mtimeMs: number; meta: DocMeta }>();
  const metaOf = async (slug: string, mtimeMs: number): Promise<DocMeta> => {
    const hit = metaCache.get(slug);
    if (hit && hit.mtimeMs === mtimeMs) return hit.meta;
    try {
      const meta = historyMeta(await store.readHistory(slug), sessions);
      metaCache.set(slug, { mtimeMs, meta });
      return meta;
    } catch (e) {
      log(`lakard: the viewer cannot read the history of ${slug}: ${errorMessage(e)}`);
      return {};
    }
  };
  // Checks are computed per request: layout_check writes no file, so mtime does not catch it.
  const withCheck = (summary: ViewerDocSummary, doc: { id: string; rev: number }, boardIds: readonly string[]): ViewerDocSummary => {
    const check = checks?.forDoc(doc, boardIds);
    return check ? { ...summary, check } : summary;
  };

  app.get('/viewer/docs', async (_req, reply) => {
    const entries = await store.list();
    const out: ViewerDocSummary[] = [];
    for (const { slug, mtimeMs } of entries) {
      const mem = docs.get(slug);
      if (mem) {
        out.push(withCheck({ ...summarize(slug, mem, mtimeMs), ...(await metaOf(slug, mtimeMs)) }, mem, boardIdsOf(mem)));
        continue;
      }
      const hit = cache.get(slug);
      if (hit && hit.mtimeMs === mtimeMs) {
        out.push(withCheck(hit.summary, { id: hit.docId, rev: hit.summary.rev }, hit.boardIds));
        continue;
      }
      try {
        const doc = await peekDocument(store, slug);
        if (!doc) continue; // removed between list and read
        const summary = { ...summarize(slug, doc, mtimeMs), ...(await metaOf(slug, mtimeMs)) };
        const boardIds = boardIdsOf(doc);
        cache.set(slug, { mtimeMs, summary, docId: doc.id, boardIds });
        out.push(withCheck(summary, doc, boardIds));
      } catch (e) {
        cache.delete(slug);
        log(`lakard: viewer melewati ${slug}.lakar.json: ${errorMessage(e)}`);
      }
    }
    // Joined rooms show on the Dashboard with a remote mark (no local history/meta/check).
    for (const r of rooms?.list() ?? []) {
      const doc = rooms?.doc(r.slug);
      out.push({
        slug: r.slug,
        name: r.name,
        rev: r.rev,
        updatedAt: r.updatedAt,
        boardCount: doc?.pages.reduce((n, p) => n + p.children.filter((c) => c.type === 'board').length, 0) ?? 0,
        firstBoardId: doc?.pages.flatMap((p) => p.children).find((c) => c.type === 'board')?.id ?? null,
        remote: true,
        server: r.server,
        peers: r.peers,
        connected: r.connected,
        ...(r.team ? { team: r.team } : {}),
      });
    }
    // The display name is read per request (small sidecar; a name-only rename does not change the document mtime).
    for (const [i, d] of out.entries()) {
      if (d.remote) continue;
      const name = await store.readName(d.slug);
      if (name) out[i] = { ...d, name };
    }
    out.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : a.slug.localeCompare(b.slug)));
    return reply.code(200).send({ ok: true, data: { docs: out } });
  });

  app.get<{ Params: { slug: string } }>('/viewer/docs/:slug', async (req, reply) => {
    const { slug } = req.params;
    if (!SLUG_PATTERN.test(slug)) throw invalidSlug(slug);
    const doc = rooms?.doc(slug) ?? docs.get(slug) ?? (await peekDocument(store, slug));
    if (!doc) throw docNotFound(slug);
    return reply.code(200).send({ ok: true, data: { doc } });
  });

  // Revision history (read-only): rev descending; broken lines are skipped by `readHistory`. Limited to the `limit` newest
  // entries (default HISTORY_LIMIT, `?limit=` 1..HISTORY_LIMIT_MAX); truncated → `truncated: true` (additive).
  app.get<{ Params: { slug: string }; Querystring: Record<string, unknown> }>('/viewer/docs/:slug/history', async (req, reply) => {
    const { slug } = req.params;
    if (!SLUG_PATTERN.test(slug)) throw invalidSlug(slug);
    const limit = parseHistoryLimit(req.query?.limit);
    // Room documents have no history in the daemon (room history = the sync server's job).
    if (rooms?.doc(slug)) return reply.code(200).send({ ok: true, data: { entries: [] } });
    if (!docs.has(slug)) {
      const exists = await stat(store.docPath(slug)).then(
        (s) => s.isFile(),
        () => false,
      );
      if (!exists) throw docNotFound(slug);
    }
    const history = await store.readHistory(slug);
    const snapshots = await store.snapshotRevs(slug);
    // Named versions (spec-viewer-named-versions): tagged entries carry `label`.
    const tags = await store.readVersions(slug);
    const labels = new Map(tags.map((t) => [t.rev, t.name]));
    const notes = new Map(tags.filter((t) => t.description).map((t) => [t.rev, t.description!]));
    const entries: ViewerHistoryEntry[] = history
      // The store's `isHistoryEntry` only checks rev/opsSummary: skip rows without the fields used here.
      .filter((h) => typeof h.sessionId === 'string' && typeof h.at === 'string' && typeof h.description === 'string')
      .map((h) => {
        // Entries from the app (file management) use the fixed session id `lakar-viewer`.
        const client = historyClient(h, sessions);
        const agent = historyAgent(h, sessions);
        return {
          rev: h.rev,
          description: h.description,
          opsSummary: h.opsSummary,
          opCount: opCountOf(h.opsSummary),
          at: h.at,
          session: h.sessionId.slice(0, 8),
          ...(client ? { client } : {}),
          ...(agent ? { agent } : {}),
          // Optional: only written when present (old entry shape unchanged).
          ...(snapshots.has(h.rev) ? { snapshot: true } : {}),
          ...(labels.has(h.rev) ? { label: labels.get(h.rev) } : {}),
          ...(notes.has(h.rev) ? { versionDescription: notes.get(h.rev) } : {}),
        };
      })
      .sort((a, b) => b.rev - a.rev);
    const truncated = entries.length > limit;
    return reply.code(200).send({ ok: true, data: { entries: truncated ? entries.slice(0, limit) : entries, ...(truncated ? { truncated: true } : {}) } });
  });

  // Static viewer. `/app` → `/app/` so relative asset paths are right. --headless mode does not serve it.
  if (serveStatic) {
    // Lakar Capture extension. Outside `/app/*` so its download address does not repeat in the web client (app.<domain>/app/…).
    app.get('/viewer/lakar-capture.zip', async (_req, reply) => {
      const body = await readFile(resolve(root, 'lakar-capture.zip')).catch((e: unknown) => {
        if (isEnoent(e)) throw notFound('the Lakar Capture extension is not built yet', 'run pnpm build');
        throw e;
      });
      return reply.type('application/zip').header('cache-control', 'no-cache').header('content-disposition', 'attachment; filename="lakar-capture.zip"').header('x-content-type-options', 'nosniff').send(body);
    });
    app.get('/app', async (_req, reply) => reply.redirect('/app/', 302));
    app.get<{ Params: { '*': string } }>('/app/*', async (req, reply) => {
      const rel = req.params['*'] || 'index.html';
      const indexPath = resolve(root, 'index.html');
      if (rel.includes('\0')) throw notFound(`viewer file ${JSON.stringify(rel)} does not exist`, 'check the path');
      const target = resolve(root, rel);
      if (target !== root && !target.startsWith(root + sep)) {
        throw notFound(`viewer file ${JSON.stringify(rel)} does not exist`, 'check the path');
      }
      const built = await stat(indexPath).then(
        (s) => s.isFile(),
        () => false,
      );
      if (!built) throw notFound(`the viewer is not built yet (${indexPath} does not exist)`, 'run pnpm build');
      let body: Buffer;
      try {
        body = await readFile(target);
      } catch (e) {
        if (isEnoent(e)) throw notFound(`viewer file ${JSON.stringify(rel)} does not exist`, 'check the path');
        throw e;
      }
      const type = MIME[extname(target).toLowerCase()] ?? 'application/octet-stream';
      // Hashed Vite assets → immutable; index.html is always revalidated.
      const cache = rel.startsWith('assets/') ? 'public, max-age=31536000, immutable' : 'no-cache';
      if (type.startsWith('text/html')) {
        // An app shown on the canvas cannot frame Lakar inside itself.
        reply.header('content-security-policy', "frame-ancestors 'none'");
        if (appFramePort) body = Buffer.from(allowAppFrame(body.toString('utf8'), appFramePort()));
      }
      return reply.type(type).header('cache-control', cache).header('x-content-type-options', 'nosniff').send(body);
    });
  }
}
