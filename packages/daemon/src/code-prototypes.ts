// Code prototype session routes (spec-code-prototype) behind the tools `write_prototype`, `read_prototype`,
// `delete_prototype`, and `screenshot_prototype`: `POST /viewer/code-prototypes/{write,read,delete,screenshot}`.
// Writes always go through core ops (`addCodePrototype`/`updateCodePrototype`/`removeCodePrototype`), in local documents and
// rooms, so agent undo and history apply. Code only runs in an isolated browser (`code-prototype-page.ts`).
import type { FastifyInstance } from 'fastify';
import { IdAllocator } from '@lakar/core';
import { AppUrl, CODE_PROTOTYPE_NAME_MAX, LakarError, SESSION_HEADER, type CodePrototype, type DocOp, type LakarDocument } from '@lakar/schema';
import { z } from 'zod';
import { agentCommitter, type AgentCommitOptions } from './agent-commit.js';
import type { PrototypeShot, PrototypeShotOptions } from './code-prototype-page.js';
import { activePageIndex } from './sessions.js';

const BODY_LIMIT = 2 * 1024 * 1024;
const EDITS_MAX = 50;
const DESCRIPTION_MAX = 200;
/** Gap between objects on the canvas. */
const GAP = 80;
/** Minimum width treated as a desktop screen, and its default height. */
const DESKTOP_MIN = 900;
const DESKTOP_HEIGHT = 800;
const PHONE_HEIGHT = 844;

const size = z.number().finite().min(120).max(10000);
const description = z.string().trim().min(1).max(DESCRIPTION_MAX).optional();

export const WritePrototypeBody = z
  .object({
    id: z.string().min(1).optional(),
    html: z.string().min(1, 'html must not be empty').optional(),
    /** A running app, instead of `html` (spec-app-preview). */
    url: AppUrl.optional(),
    edits: z.array(z.object({ oldText: z.string().min(1), newText: z.string() }).strict()).min(1).max(EDITS_MAX).optional(),
    name: z.string().trim().min(1).max(CODE_PROTOTYPE_NAME_MAX).optional(),
    sourceId: z.string().min(1).optional(),
    x: z.number().finite().optional(),
    y: z.number().finite().optional(),
    width: size.optional(),
    height: size.optional(),
    description,
  })
  .strict()
  .superRefine((b, ctx) => {
    if ([b.html, b.edits, b.url].filter((v) => v !== undefined).length > 1) ctx.addIssue({ code: 'custom', message: 'send only one of html, edits, or url' });
    if (b.id === undefined && b.html === undefined && b.url === undefined) ctx.addIssue({ code: 'custom', path: ['html'], message: 'html (or the url of a running app) is required for a new prototype' });
  });
export type WritePrototypeBody = z.infer<typeof WritePrototypeBody>;
const WRITE_HINT = 'new: {html | url, name?, sourceId?, x?, y?, width?, height?}; update: {id, html | edits:[{oldText, newText}] | url, name?, …}';

const ReadBody = z.object({ id: z.string().min(1).optional() }).strict();
const DeleteBody = z.object({ id: z.string().min(1), description }).strict();
const ShotBody = z
  .object({
    id: z.string().min(1),
    width: size.max(3000).optional(),
    height: size.max(3000).optional(),
    click: z.array(z.string().min(1).max(300)).max(10).optional(),
    scrollY: z.number().finite().min(0).max(100_000).optional(),
    fullPage: z.boolean().optional(),
  })
  .strict();
const SHOT_HINT = 'send {id, width?, height?, click?: [CSS selectors], scrollY?, fullPage?}';

const invalid = (message: string, hint = WRITE_HINT) => new LakarError('SCHEMA_INVALID', message, { hint });

function parse<T>(schema: z.ZodType<T>, body: unknown, hint: string): T {
  const r = schema.safeParse(body ?? {});
  if (!r.success) throw invalid(r.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '), hint);
  return r.data;
}

function find(doc: LakarDocument, id: string): CodePrototype {
  const p = doc.codePrototypes?.find((x) => x.id === id);
  if (!p) throw new LakarError('NOT_FOUND', `prototype ${id} does not exist in the active document`, { hint: 'read_prototype with no arguments returns the id list' });
  return p;
}

/** Apply replacements in order; each `oldText` must occur exactly once in the text when its turn comes. */
export function applyEdits(html: string, edits: readonly { oldText: string; newText: string }[]): string {
  return edits.reduce((s, e, i) => {
    const at = s.indexOf(e.oldText);
    const n = at < 0 ? 0 : s.indexOf(e.oldText, at + 1) < 0 ? 1 : 2;
    if (n !== 1) throw invalid(`edits[${i}]: oldText ${n === 0 ? 'not found' : 'occurs more than once'}`, 'copy oldText exactly from read_prototype and include surrounding text until it is unique');
    return s.slice(0, at) + e.newText + s.slice(at + e.oldText.length);
  }, html);
}

type Box = { x: number; y: number; w: number; h: number };
const px = (v: unknown, fallback: number) => (typeof v === 'number' ? v : fallback);
/** Size of a page child; not every node type has width/height. */
const sizeOf = (n: object | undefined): { width?: unknown; height?: unknown } => n ?? {};

/** Empty spot on row `y` starting at `x`: shifted right past every page object it overlaps. */
function freeSpot(doc: LakarDocument, pageId: string, at: Box): { x: number; y: number } {
  const page = doc.pages.find((p) => p.id === pageId)!;
  const boxes: Box[] = [
    // A `hug` board height is not stored: assume screen height so it is not covered.
    ...page.children.map((c) => ({ x: px(c.x, 0), y: px(c.y, 0), w: px(sizeOf(c).width, 400), h: px(sizeOf(c).height, 2000) })),
    ...(doc.codePrototypes ?? []).filter((p) => p.pageId === pageId).map((p) => ({ x: p.x, y: p.y, w: p.width, h: p.height })),
  ];
  let x = at.x;
  for (;;) {
    const hit = boxes.find((b) => x < b.x + b.w && x + at.w > b.x && at.y < b.y + b.h && at.y + at.h > b.y);
    if (!hit) return { x, y: at.y };
    x = hit.x + hit.w + GAP;
  }
}

export type PreparedPrototype = { id: string; ops: DocOp[]; created: boolean; description: string };

/** Build the write op on `doc` (pure). Rooms call it again on a fresh replica. */
export function prepareWritePrototype(doc: LakarDocument, body: WritePrototypeBody, activePageId: string): PreparedPrototype {
  const box = { ...(body.x !== undefined ? { x: body.x } : {}), ...(body.y !== undefined ? { y: body.y } : {}), ...(body.width !== undefined ? { width: body.width } : {}), ...(body.height !== undefined ? { height: body.height } : {}) };
  const home = body.sourceId === undefined ? undefined : doc.pages.find((p) => p.children.some((c) => c.id === body.sourceId));
  if (body.sourceId !== undefined && !home) {
    throw new LakarError('NOT_FOUND', `sourceId ${body.sourceId} is not a board or page-level node`, { hint: 'use a board ID from list_boards' });
  }
  if (body.id !== undefined) {
    const old = find(doc, body.id);
    if (old.html === undefined ? body.html !== undefined || body.edits !== undefined : body.url !== undefined) {
      throw invalid(`prototype ${old.id} holds ${old.html === undefined ? 'an app url, not html' : 'html, not an app url'}`, 'create a new prototype without id');
    }
    const html = body.edits ? applyEdits(old.html!, body.edits) : body.html;
    const patch = { ...box, ...(html !== undefined ? { html } : {}), ...(body.url !== undefined ? { url: body.url } : {}), ...(body.name !== undefined ? { name: body.name } : {}), ...(body.sourceId !== undefined ? { sourceId: body.sourceId } : {}) };
    if (!Object.keys(patch).length) throw invalid('nothing to change');
    return { id: old.id, ops: [{ op: 'updateCodePrototype', id: old.id, patch }], created: false, description: body.description ?? `Update prototype ${old.name}` };
  }
  const source = home?.children.find((c) => c.id === body.sourceId);
  const pageId = home?.id ?? activePageId;
  const width = body.width ?? Math.min(10000, Math.max(120, px(sizeOf(source).width, 1440)));
  const height = body.height ?? Math.max(120, Math.min(px(sizeOf(source).height, Infinity), width >= DESKTOP_MIN ? DESKTOP_HEIGHT : PHONE_HEIGHT));
  const start: Box = { x: source ? px(source.x, 0) + px(sizeOf(source).width, 400) + GAP : 0, y: source ? px(source.y, 0) : 0, w: width, h: height };
  const spot = freeSpot(doc, pageId, { ...start, ...(body.x !== undefined ? { x: body.x } : {}), ...(body.y !== undefined ? { y: body.y } : {}) });
  const name = body.name ?? (body.url !== undefined ? new URL(body.url).host.slice(0, CODE_PROTOTYPE_NAME_MAX) : source ? `${source.name} prototype`.slice(0, CODE_PROTOTYPE_NAME_MAX) : 'Prototype');
  const id = IdAllocator.forDocument(doc).next();
  const prototype = { id, pageId, name, x: body.x ?? spot.x, y: body.y ?? spot.y, width, height, ...(body.url !== undefined ? { url: body.url } : { html: body.html! }), ...(body.sourceId !== undefined ? { sourceId: body.sourceId } : {}) };
  return { id, ops: [{ op: 'addCodePrototype', prototype }], created: true, description: body.description ?? `Create prototype ${name}` };
}

const summary = ({ html, ...p }: CodePrototype) => ({ ...p, ...(html !== undefined ? { htmlLength: html.length } : {}) });

export type CodePrototypeRoutesOptions = AgentCommitOptions & {
  /** Isolated browser; none (fake renderer) → RENDER_FAILED. */
  shooter?: PrototypeShooter;
  asset: PrototypeShotOptions['asset'];
};
export type PrototypeShooter = { shootPrototype(html: string, opts: Omit<PrototypeShotOptions, 'timeoutMs'> & { trusted: boolean }): Promise<PrototypeShot> };

export function registerCodePrototypeRoutes(app: FastifyInstance, opts: CodePrototypeRoutesOptions): void {
  const { rooms } = opts;
  const { active, read, commit } = agentCommitter(opts);
  const ok = (doc: LakarDocument, slug: string, data: object) => ({ ok: true, data: { docId: doc.id, slug, rev: doc.rev, ...data } });

  app.post('/viewer/code-prototypes/write', { bodyLimit: BODY_LIMIT }, async (req) => {
    const { session, slug } = active(req.headers[SESSION_HEADER]);
    const body = parse(WritePrototypeBody, req.body, WRITE_HINT);
    let last!: PreparedPrototype;
    const doc = await commit(slug, session, (d) => (last = prepareWritePrototype(d, body, d.pages[activePageIndex(session, d)]!.id)));
    return ok(doc, slug, { created: last.created, prototype: summary(find(doc, last.id)) });
  });

  app.post('/viewer/code-prototypes/read', async (req) => {
    const { slug } = active(req.headers[SESSION_HEADER]);
    const { id } = parse(ReadBody, req.body, 'send {id?}');
    const doc = await read(slug);
    // `rev` is not sent outside writes: Activity treats `rev` as a document change.
    if (id !== undefined) return { ok: true, data: { docId: doc.id, slug, prototype: find(doc, id) } };
    return { ok: true, data: { docId: doc.id, slug, prototypes: (doc.codePrototypes ?? []).map(summary) } };
  });

  app.post('/viewer/code-prototypes/delete', async (req) => {
    const { session, slug } = active(req.headers[SESSION_HEADER]);
    const body = parse(DeleteBody, req.body, 'send {id}');
    const doc = await commit(slug, session, (d) => ({ ops: [{ op: 'removeCodePrototype', id: find(d, body.id).id }], description: body.description ?? `Delete prototype ${find(d, body.id).name}` }));
    return ok(doc, slug, { deleted: body.id });
  });

  app.post('/viewer/code-prototypes/screenshot', async (req) => {
    const { slug } = active(req.headers[SESSION_HEADER]);
    const { id, width, height, ...rest } = parse(ShotBody, req.body, SHOT_HINT);
    const p = find(await read(slug), id);
    if (p.html === undefined) throw invalid(`prototype ${id} is an app at ${p.url}, not html`, 'open that address with your own browser tool');
    if (!opts.shooter) throw new LakarError('RENDER_FAILED', 'this daemon has no browser to screenshot the prototype', { hint: 'run scripts/install-browser.sh' });
    const { png, ...meta } = await opts.shooter.shootPrototype(p.html, { width: width ?? Math.min(3000, p.width), height: height ?? Math.min(3000, p.height), ...rest, asset: opts.asset, trusted: rooms?.doc(slug) === undefined });
    return { ok: true, data: { id, name: p.name, ...meta, mimeType: 'image/png', png: png.toString('base64') } };
  });
}
