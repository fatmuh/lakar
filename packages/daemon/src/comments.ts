// Canvas comments for agents (story 9.3): threads at the document root (`comments`, schema v10). The commit path
// is the same as pages.ts/agent-pages.ts: document lock → clone → `store.commit` (history + snapshot under the
// session name via `authorOf`) → in-memory copy → `noteWrite`. Activity events flow through TOOL_ROUTES.
// Comments are not nodes — `execute` ops do not touch them; they follow rev/snapshots so Restore brings back
// the comments of that moment. Viewer routes to write/reply to comments from the app (story 9.4) are in
// `registerViewerCommentRoutes` below: `/viewer/docs/:slug/comments*`, author `{kind:'user', name:'You'}`,
// history as `lakar-viewer`, and a manual-edit `change` event (preHandler needs a session). The author uses the cloud
// account name when signed in (`userName`), so that in a room not everyone's messages show as 'You'.
import type { FastifyInstance, FastifyReply } from 'fastify';
import { IdAllocator, type DocumentLocks } from '@lakar/core';
import { COMMENT_TEXT_MAX, CommentPrototype, ID_PATTERN, LakarError, SESSION_HEADER, SLUG_PATTERN, type AnyNode, type CommentAuthor, type CommentThread, type HistoryEntry, type LakarDocument } from '@lakar/schema';
import { z } from 'zod';
import { VIEWER_CLIENT, originOf, type ActivityBus } from './events.js';
import type { RoomRegistry } from './rooms.js';
import { activePageIndex, authorOf, NO_ACTIVE_DOC_HINT, noteWrite, type Session, type Sessions } from './sessions.js';
import type { DocStore } from './store.js';
import type { ActiveDoc } from './agent-pages.js';
import { peekDocument } from './viewer.js';

export type CommentRoutesOptions = {
  docs: Map<string, LakarDocument>;
  store: DocStore;
  docLocks: DocumentLocks;
  sessions: Sessions;
  activeDoc: ActiveDoc;
  /** Joined `@lakar/sync` rooms: the active document can be a room replica. */
  rooms?: RoomRegistry;
};

const parse = <S extends z.ZodType>(schema: S, body: unknown, hint: string): z.output<S> => {
  const r = schema.safeParse(body ?? {});
  if (!r.success) throw new LakarError('SCHEMA_INVALID', r.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '), { hint });
  return r.data;
};

const ok = (reply: FastifyReply, data: unknown) => reply.code(200).send({ ok: true, data });

const Text = z.string().transform((s) => s.trim()).pipe(z.string().min(1, 'text must not be empty').max(COMMENT_TEXT_MAX, `text must be at most ${COMMENT_TEXT_MAX} characters`));
const Coord = z.number().finite();
const ThreadId = z.string().regex(ID_PATTERN);
export const ListBody = z
  .object({ status: z.enum(['open', 'resolved', 'all']).optional(), pageId: ThreadId.optional(), kind: z.enum(['user', 'agent']).optional() })
  .strict();
export const CreateBody = z
  .object({ text: Text, nodeId: ThreadId.optional(), prototype: CommentPrototype.optional(), pageId: ThreadId.optional(), x: Coord.optional(), y: Coord.optional() })
  .strict()
  .refine((b) => !(b.nodeId && b.prototype), 'send nodeId OR prototype, not both');
export const ReplyBody = z.object({ threadId: ThreadId, text: Text }).strict();
export const ResolveBody = z.object({ threadId: ThreadId, resolved: z.boolean().optional() }).strict();
export const DeleteBody = z.object({ threadId: ThreadId }).strict();
// Agent closes a fix request (mailbox, spec-comment-to-fix). `slug` is optional: without it the session's active
// document is used — with it, a session only needs POST /sessions + /comments/fix (no open_doc; mailbox flow).
const FixBody = z
  .object({ slug: z.string().regex(SLUG_PATTERN).optional(), threadId: ThreadId, outcome: z.enum(['done', 'failed']), note: Text.optional() })
  .strict();
// Fix route from the app: {agent?} = new request (agent = target harness); {outcome:'cancelled'} = cancel.
const ViewerFixBody = z
  .object({ agent: z.string().trim().min(1).max(80).optional(), outcome: z.literal('cancelled').optional() })
  .strict();

/** Message author: agent = session harness (`x-lakar-agent`, falling back to client name); no session = viewer user. */
export const authorFor = (session: Session | undefined): CommentAuthor =>
  session ? { kind: 'agent', name: session.agent ?? session.client ?? 'agent' } : { kind: 'user', name: 'You' };

type Entry = { node: AnyNode; pageId: string };
/** Find a node across all document pages (to pin a comment on a layer). */
function locateNode(doc: LakarDocument, id: string): Entry | undefined {
  const visit = (n: AnyNode, pageId: string): Entry | undefined => {
    if (n.id === id) return { node: n, pageId };
    if ('children' in n) for (const c of n.children) { const hit = visit(c, pageId); if (hit) return hit; }
    return undefined;
  };
  for (const p of doc.pages) for (const b of p.children) { const hit = visit(b, p.id); if (hit) return hit; }
  return undefined;
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

const findThread = (doc: LakarDocument, slug: string, threadId: string): CommentThread => {
  const t = (doc.comments ?? []).find((c) => c.id === threadId);
  if (!t) throw new LakarError('NOT_FOUND', `thread ${threadId} does not exist in document ${slug}`, { hint: 'use a threadId from list_comments' });
  return t;
};

/** Fill the cloned `doc`; `changed:false` = no new rev (idempotent resolve). */
export type Mutate<T> = (doc: LakarDocument) => { changed: boolean; description: string; extra: T };

/**
 * Create mutation (used by agent and viewer routes): pin on a layer (`nodeId` → the node's page, x/y default to the
 * node's stored position), on a code prototype (`prototype` → its page, x/y default to its position), or a free point (`x`,`y` required; `pageId` or the page from `pageIndex` — agent session / first page).
 */
export const mutateCreate =
  (slug: string, body: z.output<typeof CreateBody>, author: CommentAuthor, pageIndex: (doc: LakarDocument) => number): Mutate<{ thread: CommentThread }> =>
  (doc) => {
    let pageId: string;
    let nodeId: string | undefined;
    let x = body.x;
    let y = body.y;
    if (body.nodeId !== undefined) {
      const hit = locateNode(doc, body.nodeId);
      if (!hit) throw new LakarError('NOT_FOUND', `node ${body.nodeId} does not exist in document ${slug}`, { hint: 'use an id from inspect/get_page_tree' });
      nodeId = body.nodeId;
      pageId = hit.pageId;
      const rec = hit.node as unknown as Record<string, unknown>;
      x ??= num(rec.x);
      y ??= num(rec.y);
    } else if (body.prototype) {
      const { id } = body.prototype;
      const p = doc.codePrototypes?.find((c) => c.id === id);
      if (!p) throw new LakarError('NOT_FOUND', `prototype ${id} does not exist in document ${slug}`, { hint: 'use an id from read_prototype' });
      pageId = p.pageId;
      x ??= p.x;
      y ??= p.y;
    } else {
      if (x === undefined || y === undefined) {
        throw new LakarError('SCHEMA_INVALID', 'a free point comment requires {x, y}', { hint: 'send {text, nodeId} to pin on a layer or {text, x, y, pageId?} for a free point' });
      }
      if (body.pageId !== undefined) {
        if (!doc.pages.some((p) => p.id === body.pageId)) throw new LakarError('NOT_FOUND', `page ${body.pageId} does not exist in document ${slug}`, { hint: 'use a pageId from list_pages' });
        pageId = body.pageId;
      } else {
        pageId = doc.pages[pageIndex(doc)]!.id;
      }
    }
    const thread: CommentThread = {
      id: IdAllocator.forDocument(doc).next(),
      pageId,
      ...(nodeId !== undefined ? { nodeId } : {}),
      ...(body.prototype ? { prototype: body.prototype } : {}),
      x: x!,
      y: y!,
      status: 'open',
      messages: [{ author, text: body.text, at: new Date().toISOString() }],
    };
    (doc.comments ??= []).push(thread);
    return { changed: true, description: `Added comment ${thread.id}`, extra: { thread } };
  };

/** Reply mutation: a new message at the end of the thread. */
export const mutateReply =
  (slug: string, body: z.output<typeof ReplyBody>, author: CommentAuthor): Mutate<{ threadId: string; message: CommentThread['messages'][number]; thread: CommentThread }> =>
  (doc) => {
    const t = findThread(doc, slug, body.threadId);
    const message = { author, text: body.text, at: new Date().toISOString() };
    t.messages.push(message);
    return { changed: true, description: `Replied to comment ${body.threadId}`, extra: { threadId: body.threadId, message, thread: t } };
  };

/** Resolve/reopen mutation: idempotent — same status → no new rev. */
export const mutateResolve =
  (slug: string, threadId: string, resolved: boolean): Mutate<{ threadId: string; status: CommentThread['status']; resolvedAt?: string }> =>
  (doc) => {
    const t = findThread(doc, slug, threadId);
    if ((t.status === 'resolved') === resolved) {
      return { changed: false, description: '', extra: { threadId, status: t.status, ...(t.resolvedAt ? { resolvedAt: t.resolvedAt } : {}) } };
    }
    t.status = resolved ? 'resolved' : 'open';
    if (resolved) {
      t.resolvedAt = new Date().toISOString();
      // Fix mailbox: a resolved thread shows no fix actions in the app — an open request is closed as cancelled
      // (without an extra message) so it does not hang. Reopening does not touch fixRequest.
      if (t.fixRequest?.status === 'open') t.fixRequest = { ...t.fixRequest, status: 'cancelled', at: t.resolvedAt };
    } else delete t.resolvedAt;
    return { changed: true, description: `${resolved ? 'Resolved' : 'Reopened'} comment ${threadId}`, extra: { threadId, status: t.status, ...(t.resolvedAt ? { resolvedAt: t.resolvedAt } : {}) } };
  };

/** Delete mutation: the thread is removed permanently from the document (restore via History if needed). Unknown thread → 404. */
export const mutateDelete =
  (slug: string, threadId: string): Mutate<{ threadId: string }> =>
  (doc) => {
    const idx = (doc.comments ?? []).findIndex((c) => c.id === threadId);
    if (idx < 0) throw new LakarError('NOT_FOUND', `comment thread ${threadId} does not exist in document ${slug}`, { hint: 'use a threadId from list_comments' });
    doc.comments!.splice(idx, 1);
    if (doc.comments!.length === 0) delete doc.comments;
    return { changed: true, description: `Deleted comment ${threadId}`, extra: { threadId } };
  };

type FixRequest = NonNullable<CommentThread['fixRequest']>;
type Message = CommentThread['messages'][number];

/**
 * Fix prompt (structured English text): slug, threadId, layer pin/point, the opening comment text, and instructions
 * to close the loop. Appended as a user message when a fix is requested, and copied as is by the Copy prompt button
 * in the app — its shape must stay the same as `fixPromptText` in `packages/viewer/src/comments.tsx`.
 */
const fixPrompt = (slug: string, t: CommentThread, agent?: string, appUrl?: string): string =>
  [
    `Fix request — Lakar document "${slug}"`,
    ...(agent !== undefined ? [`Agent: ${agent}`] : []),
    `Thread: ${t.id}`,
    ...(t.nodeId !== undefined ? [`Layer: ${t.nodeId}`] : []),
    ...(t.prototype ? [`Prototype: ${t.prototype.id}`] : []),
    ...(appUrl !== undefined ? [`App: ${appUrl}`] : []),
    ...(t.prototype?.path !== undefined ? [`Page: ${t.prototype.path}`] : []),
    ...(t.prototype?.selector !== undefined ? [`Element: ${t.prototype.selector}${t.prototype.label !== undefined ? ` (${t.prototype.label})` : ''}`] : []),
    `Pin: (${t.x}, ${t.y})`,
    `Comment: ${t.messages[0]!.text}`,
    ...(appUrl !== undefined
      ? ['This is a running app. Find the code in its project, change it there, and check it at that address.']
      : t.prototype
        ? ['Read the code with read_prototype, change it with write_prototype, and check it with screenshot_prototype.']
        : []),
    'Apply the change, post progress via reply_to_comment, and close via fix_comment.',
  ].join('\n');

/** Address of the app where the thread is pinned (spec-app-preview). */
const appUrlOf = (doc: LakarDocument, t: CommentThread): string | undefined => t.prototype && doc.codePrototypes?.find((p) => p.id === t.prototype!.id)?.url;

/**
 * Request-fix mutation (mailbox, spec-comment-to-fix): fixRequest `open` + prompt message (author `author`).
 * Resolved thread → CONFLICT; already open → idempotent without a rev. Terminal status (done/failed/cancelled) or
 * no fixRequest → new request.
 */
const mutateFixRequest =
  (slug: string, threadId: string, agent: string | undefined, author: CommentAuthor): Mutate<{ threadId: string; fixRequest: FixRequest; thread: CommentThread; message?: Message }> =>
  (doc) => {
    const t = findThread(doc, slug, threadId);
    if (t.status === 'resolved') throw new LakarError('CONFLICT', `thread ${threadId} is already resolved`, { hint: 'reopen the thread (Unresolve) first, then request the fix again' });
    if (t.fixRequest?.status === 'open') return { changed: false, description: '', extra: { threadId, fixRequest: t.fixRequest, thread: t } };
    const at = new Date().toISOString();
    const fixRequest: FixRequest = { status: 'open', ...(agent !== undefined ? { agent } : {}), at };
    t.fixRequest = fixRequest;
    const message: Message = { author, text: fixPrompt(slug, t, agent, appUrlOf(doc, t)), at };
    t.messages.push(message);
    return { changed: true, description: `Requested fix for comment ${threadId}`, extra: { threadId, fixRequest, thread: t, message } };
  };

/** Cancel-fix mutation (viewer): open fixRequest → cancelled. Idempotent — already cancelled → no rev; other terminal → CONFLICT. */
const mutateFixCancel =
  (slug: string, threadId: string): Mutate<{ threadId: string; fixRequest: FixRequest; thread: CommentThread }> =>
  (doc) => {
    const t = findThread(doc, slug, threadId);
    const cur = t.fixRequest;
    if (!cur) throw new LakarError('NOT_FOUND', `thread ${threadId} has no fix request`, { hint: 'request a fix first (Ask agent to fix) before cancelling' });
    if (cur.status === 'cancelled') return { changed: false, description: '', extra: { threadId, fixRequest: cur, thread: t } };
    if (cur.status !== 'open') throw new LakarError('CONFLICT', `fix request of thread ${threadId} is already ${cur.status}`, { hint: 'only an open request can be cancelled' });
    t.fixRequest = { ...cur, status: 'cancelled', at: new Date().toISOString() };
    return { changed: true, description: `Cancelled fix request ${threadId}`, extra: { threadId, fixRequest: t.fixRequest, thread: t } };
  };

/**
 * Close-fix mutation (agent): open fixRequest → done/failed + result message (author `author`). `agent` in fixRequest
 * is replaced with the closing harness name (the app's "fixed by" chip); `note` is stored in fixRequest.
 */
const mutateFixClose =
  (slug: string, body: z.output<typeof FixBody>, author: CommentAuthor): Mutate<{ threadId: string; fixRequest: FixRequest; message: Message; thread: CommentThread }> =>
  (doc) => {
    const t = findThread(doc, slug, body.threadId);
    const cur = t.fixRequest;
    if (!cur) throw new LakarError('NOT_FOUND', `thread ${body.threadId} has no fix request`, { hint: 'a fixRequest is created from the app (Ask agent to fix) — check list_comments' });
    if (cur.status !== 'open') throw new LakarError('CONFLICT', `fix request of thread ${body.threadId} is already ${cur.status}`, { hint: 'only close requests that are still open; after a terminal status the user opens a new request' });
    const at = new Date().toISOString();
    const fixRequest: FixRequest = { status: body.outcome, agent: author.name, at, ...(body.note !== undefined ? { note: body.note } : {}) };
    t.fixRequest = fixRequest;
    const message: Message = { author, text: body.note ?? (body.outcome === 'done' ? 'Fix done.' : 'Fix failed.'), at };
    t.messages.push(message);
    return { changed: true, description: `${body.outcome === 'done' ? 'Fix done' : 'Fix failed'} for comment ${body.threadId}`, extra: { threadId: body.threadId, fixRequest, message, thread: t } };
  };

/** Threads of `doc` filtered with ListBody (used by agent and viewer routes). */
export const filterThreads = (doc: LakarDocument, body: z.output<typeof ListBody>): CommentThread[] => {
  let threads = doc.comments ?? [];
  if (body.status && body.status !== 'all') threads = threads.filter((t) => t.status === body.status);
  if (body.pageId) threads = threads.filter((t) => t.pageId === body.pageId);
  if (body.kind) threads = threads.filter((t) => t.messages[0]!.author.kind === body.kind);
  return threads;
};

export function registerCommentRoutes(app: FastifyInstance, { docs, store, docLocks, sessions, activeDoc, rooms }: CommentRoutesOptions): void {
  /** Commit with the agent-pages pattern: lock → clone → mutate → rev+1 + history + snapshot → memory → noteWrite.
   *  Room slug: the mutation is rerun by `commit` on the LATEST replica every time ops are sent
   *  (`setComments` = full array replace — a stale payload would overwrite peer comments that landed
   *  during the resync). `extra` comes from the last build actually sent. */
  const run = async <T>(slug: string, session: Session, mutate: Mutate<T>): Promise<{ slug: string; rev: number } & T> => {
    const room = rooms?.get(slug);
    if (room) {
      let latest: { changed: boolean; description: string; extra: T } | undefined;
      const r = await room.client.commit((base) => {
        const next = structuredClone(base);
        const m = mutate(next);
        latest = m;
        if (!m.changed) return null;
        return { ops: [{ op: 'setComments', comments: (next.comments ?? null) as Record<string, unknown>[] | null }], description: m.description };
      });
      return { slug, rev: r.doc.rev, ...latest!.extra };
    }
    return docLocks.run(slug, async () => {
      const doc = docs.get(slug) ?? rooms?.doc(slug) ?? (await store.read(slug));
      if (!doc) throw new LakarError('NOT_FOUND', `document ${slug} does not exist`, { hint: 'use a slug from list_documents/open_doc' });
      const next = structuredClone(doc);
      const { changed, description, extra } = mutate(next);
      if (!changed) return { slug, rev: doc.rev, ...extra };
      const committed: LakarDocument = { ...next, id: doc.id, rev: doc.rev + 1 };
      const entry: HistoryEntry = { rev: committed.rev, sessionId: session.id, ...authorOf(session), description, opsSummary: 'comments', at: new Date().toISOString() };
      await store.commit(slug, committed, entry);
      docs.set(slug, committed);
      noteWrite(session, committed.id, doc.rev);
      return { slug, rev: committed.rev, ...extra };
    });
  };

  // Thread list of the active document; filters status (open/resolved/all), pageId, opening author kind.
  app.post('/comments', async (req, reply) => {
    const { slug } = activeDoc(req.headers[SESSION_HEADER]);
    const body = parse(ListBody, req.body, 'send {status?, pageId?, kind?} (all optional)');
    const doc = docs.get(slug) ?? rooms?.doc(slug)!;
    const open = (doc.comments ?? []).filter((t) => t.status === 'open').length;
    return ok(reply, { docId: doc.id, slug, rev: doc.rev, total: (doc.comments ?? []).length, open, threads: filterThreads(doc, body) });
  });

  // Create a thread: pin on a layer ({nodeId}) or free point ({x,y}; optional pageId → session's active page).
  app.post('/comments/create', async (req, reply) => {
    const { session, slug } = activeDoc(req.headers[SESSION_HEADER]);
    const body = parse(CreateBody, req.body, 'send {text, nodeId} (pin on a layer), {text, prototype:{id, selector?}} (pin on a prototype), or {text, x, y, pageId?} (free point)');
    const data = await run(slug, session, mutateCreate(slug, body, authorFor(session), (doc) => activePageIndex(session, doc)));
    return ok(reply, data);
  });

  // Reply to a thread: {threadId, text}.
  app.post('/comments/reply', async (req, reply) => {
    const { session, slug } = activeDoc(req.headers[SESSION_HEADER]);
    const body = parse(ReplyBody, req.body, 'send {threadId, text}');
    const data = await run(slug, session, mutateReply(slug, body, authorFor(session)));
    return ok(reply, data);
  });

  // Resolve / reopen: {threadId, resolved?} (default true). Idempotent — same status → no new rev.
  app.post('/comments/resolve', async (req, reply) => {
    const { session, slug } = activeDoc(req.headers[SESSION_HEADER]);
    const body = parse(ResolveBody, req.body, 'send {threadId, resolved?} (default true)');
    const data = await run(slug, session, mutateResolve(slug, body.threadId, body.resolved ?? true));
    return ok(reply, data);
  });

  // Delete a thread permanently (not resolve — the document loses the thread; restore via History).
  app.post('/comments/delete', async (req, reply) => {
    const { session, slug } = activeDoc(req.headers[SESSION_HEADER]);
    const body = parse(DeleteBody, req.body, 'send {threadId}');
    const data = await run(slug, session, mutateDelete(slug, body.threadId));
    return ok(reply, data);
  });

  // Close a fix request (mailbox, spec-comment-to-fix): {threadId, outcome:'done'|'failed', note?, slug?}.
  // slug defaults to the session's active document; an explicit slug allows closing without open_doc (session + slug only).
  app.post('/comments/fix', async (req, reply) => {
    const session = sessions.require(req.headers[SESSION_HEADER]);
    const body = parse(FixBody, req.body, 'send {threadId, outcome: "done"|"failed", note?, slug?}');
    const slug = body.slug ?? session.activeSlug;
    if (!slug) throw new LakarError('NO_ACTIVE_DOC', 'this session has no active document yet', { hint: NO_ACTIVE_DOC_HINT });
    const data = await run(slug, session, mutateFixClose(slug, body, authorFor(session)));
    return ok(reply, data);
  });
}

export type ViewerCommentRoutesOptions = {
  docs: Map<string, LakarDocument>;
  store: DocStore;
  docLocks: DocumentLocks;
  /** Activity bus: a successful comment write emits a `change` edit so other viewer windows reload. */
  activity?: ActivityBus;
  /** Joined `@lakar/sync` rooms: comments on a room slug become `setComments` ops. */
  rooms?: RoomRegistry;
  /**
   * Name of the signed-in cloud account. When present, messages from the app are written under it (not 'You') —
   * in a room, other peers must see who wrote. Without an account → `{kind:'user', name:'You'}` as before.
   */
  userName?: () => Promise<string | undefined>;
};

/** Author of messages from the app: account name (cut to the schema limit) or 'You'. */
const viewerAuthor = async (userName: ViewerCommentRoutesOptions['userName']): Promise<CommentAuthor> => {
  const name = (await userName?.().catch(() => undefined))?.trim().slice(0, 80);
  return name ? { kind: 'user', name } : authorFor(undefined);
};

/** Thread in the viewer list response: page/layer name for the comments panel (additive; the stored document is unchanged). */
export type ViewerCommentThread = CommentThread & { pageName?: string; nodeName?: string };

/**
 * Comment routes of the app (`/viewer/docs/:slug/comments*`, story 9.4). Mutations and validation are the same as the
 * agent routes (`mutateCreate`/`mutateReply`/`mutateResolve`); the difference is the document comes from param `slug` (not a session), the author
 * is always the user (cloud account name when signed in, otherwise `{kind:'user', name:'You'}`), history `lakar-viewer` like file
 * management, pageId defaults to the first page, and the `change` edit event is emitted manually (preHandler needs a session).
 */
export function registerViewerCommentRoutes(app: FastifyInstance, { docs, store, docLocks, activity, rooms, userName }: ViewerCommentRoutesOptions): void {
  const checkSlug = (slug: string) => {
    if (!SLUG_PATTERN.test(slug)) {
      throw new LakarError('SCHEMA_INVALID', `invalid slug: ${JSON.stringify(slug)}`, {
        hint: `slug must match the pattern ${SLUG_PATTERN.source} (lowercase letters, digits, hyphens; at most 64)`,
      });
    }
  };
  const notFound = (slug: string) => new LakarError('NOT_FOUND', `document ${slug} does not exist`, { hint: 'use a slug from GET /viewer/docs' });
  // Parity with the agent routes' `noteWrite`: the viewer has no session, so the write basis is kept in this shared object.
  const viewerWrites: Pick<Session, 'bases'> = {};

  /** Commit with the agent route's `run` pattern, on behalf of the viewer: lock → clone → mutate → `lakar-viewer` history → memory.
   *  Room slug: the mutation is rerun by `commit` on the latest replica (same reason as the agent `run`:
   *  a full `setComments` replace must not be built from a stale clone). */
  const run = async <T>(slug: string, mutate: Mutate<T>): Promise<{ slug: string; rev: number; changed: boolean } & T> => {
    const room = rooms?.get(slug);
    if (room) {
      let latest: { changed: boolean; description: string; extra: T } | undefined;
      const r = await room.client.commit((base) => {
        const next = structuredClone(base);
        const m = mutate(next);
        latest = m;
        if (!m.changed) return null;
        return { ops: [{ op: 'setComments', comments: (next.comments ?? null) as Record<string, unknown>[] | null }], description: m.description };
      });
      return { slug, rev: r.doc.rev, changed: latest!.changed, ...latest!.extra };
    }
    return docLocks.run(slug, async () => {
      const doc = docs.get(slug) ?? (await store.read(slug));
      if (!doc) throw notFound(slug);
      const next = structuredClone(doc);
      const { changed, description, extra } = mutate(next);
      if (!changed) return { slug, rev: doc.rev, changed: false, ...extra };
      const committed: LakarDocument = { ...next, id: doc.id, rev: doc.rev + 1 };
      const entry: HistoryEntry = { rev: committed.rev, sessionId: VIEWER_CLIENT, client: VIEWER_CLIENT, description, opsSummary: 'comments', at: new Date().toISOString() };
      await store.commit(slug, committed, entry);
      docs.set(slug, committed);
      noteWrite(viewerWrites, committed.id, doc.rev);
      return { slug, rev: committed.rev, changed: true, ...extra };
    });
  };

  /** `change` edit event for other windows only when the rev went up (idempotent resolve emits nothing). */
  const notify = (headers: Record<string, string | string[] | undefined>, data: { slug: string; rev: number; changed: boolean }) => {
    if (!data.changed) return;
    const origin = originOf(headers);
    activity?.change({ kind: 'edit', slug: data.slug, rev: data.rev, ...(origin ? { origin } : {}) });
  };

  // Thread list (agent route response shape + page/layer names for the panel). Document from disk if not loaded.
  app.post<{ Params: { slug: string } }>('/viewer/docs/:slug/comments', async (req, reply) => {
    const { slug } = req.params;
    checkSlug(slug);
    const body = parse(ListBody, req.body, 'send {status?, pageId?, kind?} (all optional)');
    const doc = docs.get(slug) ?? rooms?.doc(slug) ?? (await peekDocument(store, slug));
    if (!doc) throw notFound(slug);
    const threads: ViewerCommentThread[] = filterThreads(doc, body).map((t) => {
      const pageName = doc.pages.find((p) => p.id === t.pageId)?.name;
      const entry = t.nodeId !== undefined ? locateNode(doc, t.nodeId) : undefined;
      const nodeName = entry ? (entry.node as { name?: string }).name : undefined;
      return { ...t, ...(pageName ? { pageName } : {}), ...(nodeName ? { nodeName } : {}) };
    });
    const open = (doc.comments ?? []).filter((t) => t.status === 'open').length;
    return ok(reply, { docId: doc.id, slug, rev: doc.rev, total: (doc.comments ?? []).length, open, threads });
  });

  // Create a thread from the app: pin on a layer ({nodeId}) or free point ({x,y}; pageId → first page).
  app.post<{ Params: { slug: string } }>('/viewer/docs/:slug/comments/create', async (req, reply) => {
    const { slug } = req.params;
    checkSlug(slug);
    const body = parse(CreateBody, req.body, 'send {text, nodeId} (pin on a layer), {text, prototype:{id, selector?}} (pin on a prototype), or {text, x, y, pageId?} (free point)');
    const data = await run(slug, mutateCreate(slug, body, await viewerAuthor(userName), () => 0));
    notify(req.headers, data);
    return ok(reply, { slug: data.slug, rev: data.rev, thread: data.thread });
  });

  // Reply to a thread from the app.
  app.post<{ Params: { slug: string } }>('/viewer/docs/:slug/comments/reply', async (req, reply) => {
    const { slug } = req.params;
    checkSlug(slug);
    const body = parse(ReplyBody, req.body, 'send {threadId, text}');
    const data = await run(slug, mutateReply(slug, body, await viewerAuthor(userName)));
    notify(req.headers, data);
    return ok(reply, { slug: data.slug, rev: data.rev, threadId: data.threadId, message: data.message, thread: data.thread });
  });

  // Resolve / reopen from the app: {threadId, resolved?} (default true). Idempotent.
  app.post<{ Params: { slug: string } }>('/viewer/docs/:slug/comments/resolve', async (req, reply) => {
    const { slug } = req.params;
    checkSlug(slug);
    const body = parse(ResolveBody, req.body, 'send {threadId, resolved?} (default true)');
    const data = await run(slug, mutateResolve(slug, body.threadId, body.resolved ?? true));
    notify(req.headers, data);
    return ok(reply, { slug: data.slug, rev: data.rev, threadId: data.threadId, status: data.status, ...(data.resolvedAt ? { resolvedAt: data.resolvedAt } : {}) });
  });

  // Delete a thread permanently from the app.
  app.post<{ Params: { slug: string } }>('/viewer/docs/:slug/comments/delete', async (req, reply) => {
    const { slug } = req.params;
    checkSlug(slug);
    const body = parse(DeleteBody, req.body, 'send {threadId}');
    const data = await run(slug, mutateDelete(slug, body.threadId));
    notify(req.headers, data);
    return ok(reply, { slug: data.slug, rev: data.rev, threadId: data.threadId });
  });

  // Request/cancel a fix from the app (mailbox, spec-comment-to-fix): {agent?} = new request + prompt message;
  // {outcome:'cancelled'} = cancel the open request. Both branches are idempotent on the same status.
  app.post<{ Params: { slug: string; id: string } }>('/viewer/docs/:slug/comments/:id/fix', async (req, reply) => {
    const { slug, id } = req.params;
    checkSlug(slug);
    const body = parse(ViewerFixBody, req.body, 'send {agent?} to request a fix or {outcome:"cancelled"} to cancel');
    const data = body.outcome === 'cancelled' ? await run(slug, mutateFixCancel(slug, id)) : await run(slug, mutateFixRequest(slug, id, body.agent, await viewerAuthor(userName)));
    notify(req.headers, data);
    return ok(reply, { slug: data.slug, rev: data.rev, threadId: data.threadId, fixRequest: data.fixRequest, thread: data.thread });
  });
}
