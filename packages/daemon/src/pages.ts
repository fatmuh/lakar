// Page management write routes from the app (app 8): add, rename, reorder, and delete pages at
// `/viewer/docs/:slug/pages…`. Same commit path as Restore (files.ts): document lock → `store.commit`
// (history + snapshot) → `docs` memory copy, history under the viewer session, activity event `tool:'pages'`
// so other viewers reload. Response shape AD-11 `{ok, data:{slug, rev, pageId}}`. The `/execute` sandbox
// and MCP tools are unchanged.
import type { FastifyInstance } from 'fastify';
import { IdAllocator, type DocumentLocks } from '@lakar/core';
import { ID_PATTERN, LakarError, SLUG_PATTERN, errorMessage, type HistoryEntry, type LakarDocument } from '@lakar/schema';
import { z } from 'zod';
import { VIEWER_CLIENT, originOf, publicSessionId, type ActivityBus, type ActivityCall } from './events.js';
import type { RoomRegistry } from './rooms.js';
import type { DocStore } from './store.js';

/** Maximum page name length (after trim). */
export const PAGE_NAME_MAX = 100;

const PageName = z
  .string()
  .transform((s) => s.trim())
  .pipe(z.string().min(1, 'page name must not be empty').max(PAGE_NAME_MAX, `page name must be at most ${PAGE_NAME_MAX} characters`));
const AddBody = z.object({ name: PageName.optional() }).strict();
const RenameBody = z.object({ name: PageName }).strict();
const MoveBody = z.object({ index: z.number().int() }).strict();

export type PageRoutesOptions = {
  /** Daemon memory copies (AD-1); updated by every operation. */
  docs: Map<string, LakarDocument>;
  store: DocStore;
  docLocks: DocumentLocks;
  /** Activity bus: page operations are emitted like tool calls so other viewers reload. */
  activity?: ActivityBus;
  /** Joined `@lakar/sync` rooms: page operations on a room slug become `insertPage`/`renamePage`/`movePage`/`removePage` ops. */
  rooms?: RoomRegistry;
};

const parse = <S extends z.ZodType>(schema: S, body: unknown, hint: string): z.output<S> => {
  const r = schema.safeParse(body ?? {});
  if (!r.success) throw new LakarError('SCHEMA_INVALID', r.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '), { hint });
  return r.data;
};

const checkSlug = (slug: string) => {
  if (!SLUG_PATTERN.test(slug)) {
    throw new LakarError('SCHEMA_INVALID', `invalid slug: ${JSON.stringify(slug)}`, {
      hint: `slug must match the pattern ${SLUG_PATTERN.source} (lowercase letters, digits, hyphens; at most 64)`,
    });
  }
};

/** Copy of `historyEntry` from files.ts (files.ts deliberately untouched). */
const historyEntry = (rev: number, description: string, opsSummary: string): HistoryEntry => ({
  rev,
  sessionId: VIEWER_CLIENT,
  description,
  opsSummary,
  at: new Date().toISOString(),
});

/** Default name "Page N": N starts at page count + 1 and goes up until the name is unused. */
export function defaultPageName(pages: readonly { name: string }[]): string {
  const used = new Set(pages.map((p) => p.name));
  for (let n = pages.length + 1; ; n++) {
    const name = `Page ${n}`;
    if (!used.has(name)) return name;
  }
}

/** Mutation result: new document (without rev; filled by `run`) + history description, or `null` = no change. */
type Mutation = { next: LakarDocument; description: string } | null;

export function registerPageRoutes(app: FastifyInstance, { docs, store, docLocks, activity, rooms }: PageRoutesOptions): void {
  let seq = 0;

  const pageIndexOf = (doc: LakarDocument, slug: string, pageId: string): number => {
    const i = ID_PATTERN.test(pageId) ? doc.pages.findIndex((p) => p.id === pageId) : -1;
    if (i === -1) throw new LakarError('NOT_FOUND', `page ${pageId} does not exist in document ${slug}`, { hint: 'reload the document and pick the page again' });
    return i;
  };

  /**
   * Run `mutate` under the document lock then commit (rev+1, one history entry, snapshot). `mutate`
   * returns `null` when nothing changes: rev stays, no history. Activity event running→done/error.
   */
  const run = async (slug: string, label: string, mutate: (doc: LakarDocument) => { mutation: Mutation; pageId: string }, origin?: string) => {
    const t0 = Date.now();
    const call: ActivityCall = {
      callId: `pages-${t0.toString(36)}-${++seq}`,
      session: publicSessionId(VIEWER_CLIENT),
      client: VIEWER_CLIENT,
      tool: 'pages',
      slug,
      description: label,
      status: 'running',
      startedAt: new Date(t0).toISOString(),
      ...(origin ? { origin } : {}),
    };
    activity?.emit({ type: 'call', call });
    try {
      const data = await docLocks.run(slug, async () => {
        // Document not loaded yet (nobody has opened it): load from disk like open_doc.
        const current = docs.get(slug) ?? (await store.read(slug));
        if (!current) throw new LakarError('NOT_FOUND', `document ${slug} does not exist`, { hint: 'use a slug from GET /viewer/docs' });
        const { mutation, pageId } = mutate(structuredClone(current));
        if (!mutation) return { slug, rev: current.rev, pageId, description: undefined as string | undefined };
        const next: LakarDocument = { ...mutation.next, id: current.id, rev: current.rev + 1 };
        await store.commit(slug, next, historyEntry(next.rev, mutation.description, 'pages'));
        docs.set(slug, next);
        return { slug, rev: next.rev, pageId, description: mutation.description as string | undefined };
      });
      const { description, ...out } = data;
      activity?.emit({ type: 'call', call: { ...call, ...(description ? { description } : {}), status: 'done', durationMs: Date.now() - t0, rev: out.rev } });
      return out;
    } catch (e) {
      const err = e instanceof LakarError ? { code: e.code, message: e.message } : { code: 'EXEC_ERROR', message: errorMessage(e) };
      activity?.emit({ type: 'call', call: { ...call, status: 'error', durationMs: Date.now() - t0, error: err } });
      throw e;
    }
  };

  /**
   * Call event running→done/error like `run`, for the room path (commit ops to the sequencer, not DocStore).
   * Page mutations on a room slug go through `commit(build)`: `build` is re-evaluated on the LATEST
   * replica on every send (insertPage mints IDs and picks "Page N" on the fresh base; rename/move/
   * delete resolve `pageId` on the fresh base) so a retry after rejected+resync does not replay
   * a payload built from a stale clone. `null` = no change on this replica.
   */
  const roomCall = async <T>(slug: string, label: string, origin: string | undefined, fn: () => Promise<{ slug: string; rev: number; pageId: string; description?: string } & T>) => {
    const t0 = Date.now();
    const call: ActivityCall = {
      callId: `pages-${t0.toString(36)}-${++seq}`,
      session: publicSessionId(VIEWER_CLIENT),
      client: VIEWER_CLIENT,
      tool: 'pages',
      slug,
      description: label,
      status: 'running',
      startedAt: new Date(t0).toISOString(),
      ...(origin ? { origin } : {}),
    };
    activity?.emit({ type: 'call', call });
    try {
      const { description, ...out } = await fn();
      activity?.emit({ type: 'call', call: { ...call, ...(description ? { description } : {}), status: 'done', durationMs: Date.now() - t0, rev: out.rev } });
      return out;
    } catch (e) {
      const err = e instanceof LakarError ? { code: e.code, message: e.message } : { code: 'EXEC_ERROR', message: errorMessage(e) };
      activity?.emit({ type: 'call', call: { ...call, status: 'error', durationMs: Date.now() - t0, error: err } });
      throw e;
    }
  };

  // Add a page at the end; default name "Page N".
  app.post<{ Params: { slug: string } }>('/viewer/docs/:slug/pages', async (req, reply) => {
    const { slug } = req.params;
    checkSlug(slug);
    const body = parse(AddBody, req.body, 'send {name?} (1–100 characters)');
    const room = rooms?.get(slug);
    if (room) {
      const data = await roomCall(slug, 'Add page', originOf(req.headers), async () => {
        let pageId = '';
        const r = await room.client.commit((base) => {
          const name = body.name ?? defaultPageName(base.pages);
          pageId = IdAllocator.forDocument(base).next();
          return { ops: [{ op: 'insertPage', page: { id: pageId, name, children: [] } }], description: `Added page ${JSON.stringify(name)}` };
        });
        return { slug, rev: r.doc.rev, pageId };
      });
      return reply.code(200).send({ ok: true, data });
    }
    const data = await run(slug, 'Add page', (doc) => {
      const name = body.name ?? defaultPageName(doc.pages);
      const pageId = IdAllocator.forDocument(doc).next();
      doc.pages.push({ id: pageId, name, children: [] });
      return { mutation: { next: doc, description: `Added page ${JSON.stringify(name)}` }, pageId };
    }, originOf(req.headers));
    return reply.code(200).send({ ok: true, data });
  });

  // Rename: name trimmed, 1–100 characters. Same name → no new rev (like moving to the same index).
  app.post<{ Params: { slug: string; pageId: string } }>('/viewer/docs/:slug/pages/:pageId/rename', async (req, reply) => {
    const { slug, pageId } = req.params;
    checkSlug(slug);
    const { name } = parse(RenameBody, req.body, 'send {name} (1–100 characters)');
    const room = rooms?.get(slug);
    if (room) {
      const data = await roomCall(slug, 'Rename page', originOf(req.headers), async () => {
        const r = await room.client.commit((base) => {
          const i = pageIndexOf(base, slug, pageId);
          if (base.pages[i]!.name === name) return null;
          return { ops: [{ op: 'renamePage', id: base.pages[i]!.id, name }], description: `Renamed page to ${JSON.stringify(name)}` };
        });
        return { slug, rev: r.doc.rev, pageId };
      });
      return reply.code(200).send({ ok: true, data });
    }
    const data = await run(slug, 'Rename page', (doc) => {
      const i = pageIndexOf(doc, slug, pageId);
      if (doc.pages[i]!.name === name) return { mutation: null, pageId };
      doc.pages[i]!.name = name;
      return { mutation: { next: doc, description: `Renamed page to ${JSON.stringify(name)}` }, pageId };
    }, originOf(req.headers));
    return reply.code(200).send({ ok: true, data });
  });

  // Move to index 0..n-1; same index → no new rev.
  app.post<{ Params: { slug: string; pageId: string } }>('/viewer/docs/:slug/pages/:pageId/move', async (req, reply) => {
    const { slug, pageId } = req.params;
    checkSlug(slug);
    const { index } = parse(MoveBody, req.body, 'send {index} (integer 0..page count − 1)');
    const room = rooms?.get(slug);
    if (room) {
      const data = await roomCall(slug, 'Move page', originOf(req.headers), async () => {
        const r = await room.client.commit((base) => {
          const from = pageIndexOf(base, slug, pageId);
          if (index < 0 || index >= base.pages.length) {
            throw new LakarError('SCHEMA_INVALID', `index must be 0..${base.pages.length - 1}, not ${index}`, { hint: "index = the page's final position in the list" });
          }
          if (index === from) return null;
          return { ops: [{ op: 'movePage', id: base.pages[from]!.id, index }], description: `Moved page ${JSON.stringify(base.pages[from]!.name)}` };
        });
        return { slug, rev: r.doc.rev, pageId };
      });
      return reply.code(200).send({ ok: true, data });
    }
    const data = await run(slug, 'Move page', (doc) => {
      const from = pageIndexOf(doc, slug, pageId);
      if (index < 0 || index >= doc.pages.length) {
        throw new LakarError('SCHEMA_INVALID', `index must be 0..${doc.pages.length - 1}, not ${index}`, { hint: "index = the page's final position in the list" });
      }
      if (index === from) return { mutation: null, pageId };
      const [page] = doc.pages.splice(from, 1);
      doc.pages.splice(index, 0, page!);
      return { mutation: { next: doc, description: `Moved page ${JSON.stringify(page!.name)}` }, pageId };
    }, originOf(req.headers));
    return reply.code(200).send({ ok: true, data });
  });

  // Delete a page with its boards; last page → CONFLICT. Undo via Restore in History.
  app.delete<{ Params: { slug: string; pageId: string } }>('/viewer/docs/:slug/pages/:pageId', async (req, reply) => {
    const { slug, pageId } = req.params;
    checkSlug(slug);
    const room = rooms?.get(slug);
    if (room) {
      const data = await roomCall(slug, 'Delete page', originOf(req.headers), async () => {
        const r = await room.client.commit((base) => {
          const i = pageIndexOf(base, slug, pageId);
          if (base.pages.length === 1) throw new LakarError('CONFLICT', `page ${pageId} is the only page of ${slug}`, { hint: 'a document needs at least one page' });
          return { ops: [{ op: 'removePage', id: base.pages[i]!.id }], description: `Deleted page ${JSON.stringify(base.pages[i]!.name)}` };
        });
        return { slug, rev: r.doc.rev, pageId };
      });
      return reply.code(200).send({ ok: true, data });
    }
    const data = await run(slug, 'Delete page', (doc) => {
      const i = pageIndexOf(doc, slug, pageId);
      if (doc.pages.length === 1) throw new LakarError('CONFLICT', `page ${pageId} is the only page of ${slug}`, { hint: 'a document needs at least one page' });
      const [page] = doc.pages.splice(i, 1);
      // Same as the `removePage` op: code prototypes of that page go with it.
      if (doc.codePrototypes) doc.codePrototypes = doc.codePrototypes.filter((p) => p.pageId !== pageId);
      return { mutation: { next: doc, description: `Deleted page ${JSON.stringify(page!.name)}` }, pageId };
    }, originOf(req.headers));
    return reply.code(200).send({ ok: true, data });
  });
}
