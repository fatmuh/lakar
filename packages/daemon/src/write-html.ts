// Session route `POST /viewer/write-html` (AD-2, AD-4, AD-15): inline-style HTML from the agent → core ops in one commit.
// Pure parser without Chromium so the same route also works with the file transport (`lakar --file`).
// No separate viewer-UI route in v1; the agent door is MCP. Raw HTML/CSS is never stored.
import type { FastifyInstance } from 'fastify';
import { touchedRoots } from '@lakar/check';
import { applyOps, transact, type DocumentLocks } from '@lakar/core';
import { LakarError, OPS_MAX, SESSION_HEADER, resolveDocument, type CreatedEntry, type DocOp, type LakarDocument } from '@lakar/schema';
import { z } from 'zod';
import { writeAsset } from './assets.js';
import type { AgentSteps } from './agent-undo.js';
import { locateNode } from './inspect.js';
import { NO_ACTIVE_DOC_HINT, activePageIndex, authorOf, type Session, type Sessions } from './sessions.js';
import type { DocStore } from './store.js';
import { importWriteHtml } from './write-html/translate.js';
import { buildWriteHtmlOps, cloneIds, createdTree, findNode, resolveWriteTarget, type CreatedShape, type WriteBoardInput } from './write-html/ops.js';
import { WriteHtmlError, type FontLookup, type WriteHtmlImport, type WriteReport } from './write-html/types.js';

export const WRITE_HTML_CONTENT_MAX = 1_000_000;
export const WRITE_HTML_BODY_LIMIT = 4 * 1024 * 1024;
export const WRITE_HTML_DEFAULT_DESCRIPTION = 'Write HTML';
export const WRITE_HTML_DESCRIPTION_MAX = 200;
export const WRITE_HTML_NAME_MAX = 120;

export const WriteHtmlBody = z
  .object({
    html: z.string().min(1, 'html must not be empty').max(WRITE_HTML_CONTENT_MAX, `html must be at most ${WRITE_HTML_CONTENT_MAX} characters`),
    /** Document/page ID (new board), board/frame (children), or child node (replace). Empty = active page. */
    targetId: z.string().min(1).optional(),
    mode: z.enum(['children', 'replace']).optional(),
    name: z.string().trim().min(1).max(WRITE_HTML_NAME_MAX).optional(),
    x: z.number().finite().optional(),
    y: z.number().finite().optional(),
    width: z.number().finite().positive().max(10000).optional(),
    height: z.union([z.number().finite().positive().max(10000), z.literal('hug')]).optional(),
    screen: z.enum(['landing', 'app', 'mobile']).optional(),
    description: z
      .string()
      .transform((s) => s.trim())
      .pipe(z.string().min(1, 'description must not be empty').max(WRITE_HTML_DESCRIPTION_MAX, `description must be at most ${WRITE_HTML_DESCRIPTION_MAX} characters`))
      .optional(),
  })
  .strict()
  .superRefine((b, ctx) => {
    if (b.mode === 'replace' && b.targetId === undefined) ctx.addIssue({ code: 'custom', path: ['targetId'], message: 'targetId is required for replace mode' });
    if ((b.x !== undefined || b.y !== undefined || b.width !== undefined || b.height !== undefined || b.screen !== undefined || b.name !== undefined) && b.mode === 'replace') {
      ctx.addIssue({ code: 'custom', message: 'name/x/y/width/height/screen only apply when the target is a page/document' });
    }
  });
export type WriteHtmlBody = z.infer<typeof WriteHtmlBody>;
export const WRITE_HTML_HINT =
  `send {html, targetId?, mode?: 'children'|'replace', name?, x?, y?, width?, height?, screen?, description?}; ` +
  'empty targetId/document ID/page ID creates a new board; board/frame ID inserts children; node ID + mode replace replaces the node';

export function parseWriteHtmlBody(body: unknown): WriteHtmlBody {
  const parsed = WriteHtmlBody.safeParse(body);
  if (!parsed.success) {
    throw new LakarError('SCHEMA_INVALID', parsed.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '), { hint: WRITE_HTML_HINT });
  }
  return parsed.data;
}

export type PreparedWriteHtml = {
  imported: WriteHtmlImport;
  ops: DocOp[];
  roots: CreatedShape[];
  board?: CreatedShape;
  targetKind: 'page' | 'container' | 'replace';
};

const schemaInvalid = (e: WriteHtmlError): LakarError => new LakarError('SCHEMA_INVALID', e.message, { hint: WRITE_HTML_HINT });

/** Validate target+clone, translate the HTML, and build ops on document `doc` (pure — not committed yet). */
export function prepareWriteHtml(doc: LakarDocument, body: WriteHtmlBody, fonts: FontLookup, activePageId?: string): PreparedWriteHtml {
  let target;
  try {
    target = resolveWriteTarget(doc, { ...(body.targetId !== undefined ? { targetId: body.targetId } : {}), mode: body.mode ?? 'children', ...(activePageId !== undefined ? { activePageId } : {}) });
  } catch (e) {
    if (e instanceof WriteHtmlError) {
      if (/does not exist in/.test(e.message)) throw new LakarError('NOT_FOUND', e.message, { hint: 'use a page/board/frame/node ID from list_pages, list_boards, get_page_tree, or an earlier created[]' });
      throw schemaInvalid(e);
    }
    throw e;
  }
  const cloneType = (id: string) => findNode(doc, id)?.node.type;
  let imported;
  try {
    imported = importWriteHtml(body.html, { tokens: doc.tokens ?? {}, fonts, cloneType });
  } catch (e) {
    if (e instanceof WriteHtmlError) throw new LakarError('SCHEMA_INVALID', e.message, { hint: 'send an HTML snippet with at least one importable element or text' });
    throw e;
  }
  for (const id of cloneIds(imported.roots)) {
    const hit = findNode(doc, id);
    if (!hit) throw new LakarError('NOT_FOUND', `x-lakar-clone: source node ${id} does not exist in the active document`, { hint: 'clone can only copy nodes within the same document' });
    if (hit.node.type === 'board') throw new LakarError('SCHEMA_INVALID', `x-lakar-clone: source node ${id} is a board; boards cannot be cloned inside a document`, { hint: 'clone a child frame/node, or create a new board with a page target' });
  }
  const boardInput: WriteBoardInput = {
    ...(body.name !== undefined ? { name: body.name } : {}),
    ...(body.x !== undefined ? { x: body.x } : {}),
    ...(body.y !== undefined ? { y: body.y } : {}),
    ...(body.width !== undefined ? { width: body.width } : {}),
    ...(body.height !== undefined ? { height: body.height } : {}),
    ...(body.screen !== undefined ? { screen: body.screen } : {}),
  };
  let built;
  try {
    built = buildWriteHtmlOps(imported.roots, target, boardInput);
  } catch (e) {
    if (e instanceof WriteHtmlError) throw new LakarError('SCHEMA_INVALID', e.message, { hint: `split the HTML into several smaller write_html calls (limit ${OPS_MAX} ops per commit)` });
    throw e;
  }
  return { imported, ops: built.ops, roots: built.roots, ...(built.board ? { board: built.board } : {}), targetKind: target.kind };
}

export type WriteHtmlResponseParts = {
  rootIds: string[];
  createdNodes: unknown[];
  boardId?: string;
};

/** Commit refs map → stable part of the write_html response. */
export function writeHtmlResponseParts(prepared: PreparedWriteHtml, doc: LakarDocument, refs: Record<string, string>): WriteHtmlResponseParts {
  const lookup = (id: string) => {
    const hit = locateNode(doc, id);
    return hit ? { type: (hit.node as { type?: string }).type ?? 'node', name: hit.node.name } : undefined;
  };
  return {
    rootIds: prepared.roots.map((r) => refs[r.ref]!).filter(Boolean),
    createdNodes: createdTree(prepared.roots, refs, lookup),
    ...(prepared.board && refs[prepared.board.ref] ? { boardId: refs[prepared.board.ref] } : {}),
  };
}

type Actor = { sessionId: string; client?: string; agent?: string; session?: Session };

export type WriteHtmlRoutesOptions = {
  docs: Map<string, LakarDocument>;
  store: DocStore;
  docLocks: DocumentLocks;
  sessions: Sessions;
  fonts?: FontLookup;
  dataDir?: string;
  agentSteps?: AgentSteps;
  rooms?: { doc(slug: string): LakarDocument | undefined; get(slug: string): { client: { commitOps(ops: DocOp[], description: string): Promise<{ doc: LakarDocument; created: CreatedEntry[]; inverse: DocOp[]; refs: Record<string, string> }> } } | undefined };
};

async function writeAssets(dataDir: string | undefined, assets: WriteHtmlImport['assets']): Promise<void> {
  if (!assets.length) return;
  if (!dataDir) throw new LakarError('RENDER_FAILED', 'no asset store available for HTML images', { hint: 'run lakard with a dataDir', retryable: false });
  for (const a of assets) await writeAsset(dataDir, a.bytes);
}

async function commitWriteHtml(opts: WriteHtmlRoutesOptions, slug: string, body: WriteHtmlBody, actor: Actor, onMissing: () => LakarError) {
  const description = body.description ?? WRITE_HTML_DEFAULT_DESCRIPTION;
  const fonts = opts.fonts ?? (() => undefined);
  const room = opts.rooms?.get(slug);
  if (room) {
    const current = opts.rooms?.doc(slug);
    if (!current) throw onMissing();
    const prepared = prepareWriteHtml(current, body, fonts, actor.session ? current.pages[activePageIndex(actor.session, current)]!.id : undefined);
    await writeAssets(opts.dataDir, prepared.imported.assets);
    const r = await room.client.commitOps(prepared.ops, description);
    const boards = touchedRoots(resolveDocument(current), resolveDocument(r.doc));
    return { doc: r.doc, created: r.created, refs: r.refs, boards, prepared };
  }
  return opts.docLocks.run(slug, async () => {
    const current = opts.docs.get(slug) ?? (await opts.store.read(slug));
    if (!current) throw onMissing();
    const activePageId = actor.session ? current.pages[activePageIndex(actor.session, current)]!.id : undefined;
    const prepared = prepareWriteHtml(current, body, fonts, activePageId);
    await writeAssets(opts.dataDir, prepared.imported.assets);
    const committed = await transact(current, { sessionId: actor.sessionId, description }, (tx) => applyOps(tx, prepared.ops));
    const entry = committed.entry!;
    const boards = touchedRoots(resolveDocument(current), resolveDocument(committed.doc));
    await opts.store.commit(slug, committed.doc, { ...entry, ...authorOf(actor) });
    opts.docs.set(slug, committed.doc);
    if (actor.session) opts.agentSteps?.onAgentWrite(actor.session, committed.doc.id, current.rev, committed.doc.rev, committed.inverse, description);
    return { doc: committed.doc, created: committed.created, refs: committed.value.refs, boards, prepared };
  });
}

export function registerWriteHtmlRoutes(app: FastifyInstance, opts: WriteHtmlRoutesOptions): void {
  app.post('/viewer/write-html', { bodyLimit: WRITE_HTML_BODY_LIMIT }, async (req, reply) => {
    const session = opts.sessions.require(req.headers[SESSION_HEADER]);
    const noDoc = () => new LakarError('NO_ACTIVE_DOC', 'this session has no active document yet', { hint: NO_ACTIVE_DOC_HINT });
    const slug = session.activeSlug;
    if (!slug) throw noDoc();
    const body = parseWriteHtmlBody(req.body);
    const r = await commitWriteHtml(opts, slug, body, { sessionId: session.id, ...authorOf(session), session }, noDoc);
    const parts = writeHtmlResponseParts(r.prepared, r.doc, r.refs);
    return reply.code(200).send({
      ok: true,
      data: {
        docId: r.doc.id,
        slug,
        rev: r.doc.rev,
        created: r.created,
        ...parts,
        boards: r.boards,
        report: r.prepared.imported.report satisfies WriteReport,
        target: { slug, name: slug, boardIds: r.doc.pages.flatMap((p) => p.children.filter((b) => b.type === 'board').map((b) => b.id)) },
      },
    });
  });
}
