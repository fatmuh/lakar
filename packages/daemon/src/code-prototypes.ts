// Route sesi prototype kode (spec-code-prototype) di balik tool `write_prototype`, `read_prototype`,
// `delete_prototype`, dan `screenshot_prototype`: `POST /viewer/code-prototypes/{write,read,delete,screenshot}`.
// Tulis selalu lewat op core (`addCodePrototype`/`updateCodePrototype`/`removeCodePrototype`), di dokumen lokal maupun
// room, jadi undo agen dan riwayat berlaku. Kode hanya dijalankan di browser terisolasi (`code-prototype-page.ts`).
import type { FastifyInstance } from 'fastify';
import { IdAllocator, applyOps, transact, type DocumentLocks } from '@lakar/core';
import { AppUrl, CODE_PROTOTYPE_NAME_MAX, LakarError, SESSION_HEADER, type CodePrototype, type DocOp, type LakarDocument } from '@lakar/schema';
import { z } from 'zod';
import type { AgentSteps } from './agent-undo.js';
import type { PrototypeShot, PrototypeShotOptions } from './code-prototype-page.js';
import type { DocCommitOutcome } from './doc-transport.js';
import { NO_ACTIVE_DOC_HINT, activePageIndex, authorOf, type Session, type Sessions } from './sessions.js';
import type { DocStore } from './store.js';

const BODY_LIMIT = 2 * 1024 * 1024;
const EDITS_MAX = 50;
const DESCRIPTION_MAX = 200;
/** Jarak antarobjek di canvas. */
const GAP = 80;
/** Lebar minimum yang dianggap layar desktop, dan tinggi layar bawaannya. */
const DESKTOP_MIN = 900;
const DESKTOP_HEIGHT = 800;
const PHONE_HEIGHT = 844;

const size = z.number().finite().min(120).max(10000);
const description = z.string().trim().min(1).max(DESCRIPTION_MAX).optional();

export const WritePrototypeBody = z
  .object({
    id: z.string().min(1).optional(),
    html: z.string().min(1, 'html tidak boleh kosong').optional(),
    /** Aplikasi yang sedang berjalan, pengganti `html` (spec-app-preview). */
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
    if ([b.html, b.edits, b.url].filter((v) => v !== undefined).length > 1) ctx.addIssue({ code: 'custom', message: 'kirim salah satu dari html, edits, atau url' });
    if (b.id === undefined && b.html === undefined && b.url === undefined) ctx.addIssue({ code: 'custom', path: ['html'], message: 'html (atau url aplikasi yang berjalan) wajib untuk prototype baru' });
  });
export type WritePrototypeBody = z.infer<typeof WritePrototypeBody>;
const WRITE_HINT = 'baru: {html | url, name?, sourceId?, x?, y?, width?, height?}; ubah: {id, html | edits:[{oldText, newText}] | url, name?, …}';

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
const SHOT_HINT = 'kirim {id, width?, height?, click?: [selektor CSS], scrollY?, fullPage?}';

const invalid = (message: string, hint = WRITE_HINT) => new LakarError('SCHEMA_INVALID', message, { hint });

function parse<T>(schema: z.ZodType<T>, body: unknown, hint: string): T {
  const r = schema.safeParse(body ?? {});
  if (!r.success) throw invalid(r.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '), hint);
  return r.data;
}

function find(doc: LakarDocument, id: string): CodePrototype {
  const p = doc.codePrototypes?.find((x) => x.id === id);
  if (!p) throw new LakarError('NOT_FOUND', `prototype ${id} tidak ada di dokumen aktif`, { hint: 'read_prototype tanpa argumen mengembalikan daftar id' });
  return p;
}

/** Terapkan penggantian berurutan; tiap `oldText` harus muncul tepat sekali di teks saat gilirannya. */
export function applyEdits(html: string, edits: readonly { oldText: string; newText: string }[]): string {
  return edits.reduce((s, e, i) => {
    const at = s.indexOf(e.oldText);
    const n = at < 0 ? 0 : s.indexOf(e.oldText, at + 1) < 0 ? 1 : 2;
    if (n !== 1) throw invalid(`edits[${i}]: oldText ${n === 0 ? 'tidak ditemukan' : 'muncul lebih dari sekali'}`, 'salin oldText persis dari read_prototype dan sertakan teks sekitarnya sampai unik');
    return s.slice(0, at) + e.newText + s.slice(at + e.oldText.length);
  }, html);
}

type Box = { x: number; y: number; w: number; h: number };
const px = (v: unknown, fallback: number) => (typeof v === 'number' ? v : fallback);
/** Ukuran anak halaman; tidak semua jenis node punya width/height. */
const sizeOf = (n: object | undefined): { width?: unknown; height?: unknown } => n ?? {};

/** Titik kosong di baris `y` mulai `x`: digeser ke kanan melewati setiap objek halaman yang tertimpa. */
function freeSpot(doc: LakarDocument, pageId: string, at: Box): { x: number; y: number } {
  const page = doc.pages.find((p) => p.id === pageId)!;
  const boxes: Box[] = [
    // Tinggi board `hug` tidak tersimpan: anggap setinggi layar supaya tidak ditimpa.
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

/** Bangun op tulis pada `doc` (murni). Room memanggilnya ulang pada replika segar. */
export function prepareWritePrototype(doc: LakarDocument, body: WritePrototypeBody, activePageId: string): PreparedPrototype {
  const box = { ...(body.x !== undefined ? { x: body.x } : {}), ...(body.y !== undefined ? { y: body.y } : {}), ...(body.width !== undefined ? { width: body.width } : {}), ...(body.height !== undefined ? { height: body.height } : {}) };
  const home = body.sourceId === undefined ? undefined : doc.pages.find((p) => p.children.some((c) => c.id === body.sourceId));
  if (body.sourceId !== undefined && !home) {
    throw new LakarError('NOT_FOUND', `sourceId ${body.sourceId} bukan board atau node di tingkat halaman`, { hint: 'pakai ID board dari list_boards' });
  }
  if (body.id !== undefined) {
    const old = find(doc, body.id);
    if (old.html === undefined ? body.html !== undefined || body.edits !== undefined : body.url !== undefined) {
      throw invalid(`prototype ${old.id} berisi ${old.html === undefined ? 'url aplikasi, bukan html' : 'html, bukan url aplikasi'}`, 'buat prototype baru tanpa id');
    }
    const html = body.edits ? applyEdits(old.html!, body.edits) : body.html;
    const patch = { ...box, ...(html !== undefined ? { html } : {}), ...(body.url !== undefined ? { url: body.url } : {}), ...(body.name !== undefined ? { name: body.name } : {}), ...(body.sourceId !== undefined ? { sourceId: body.sourceId } : {}) };
    if (!Object.keys(patch).length) throw invalid('tidak ada yang diubah');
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

export type CodePrototypeRoutesOptions = {
  docs: Map<string, LakarDocument>;
  store: DocStore;
  docLocks: DocumentLocks;
  sessions: Sessions;
  agentSteps?: AgentSteps;
  rooms?: { doc(slug: string): LakarDocument | undefined; get(slug: string): { client: { commit(build: (doc: LakarDocument) => { ops: DocOp[]; description: string }): Promise<DocCommitOutcome> } } | undefined };
  /** Browser terisolasi; tidak ada (renderer tiruan) → RENDER_FAILED. */
  shooter?: PrototypeShooter;
  asset: PrototypeShotOptions['asset'];
};
export type PrototypeShooter = { shootPrototype(html: string, opts: Omit<PrototypeShotOptions, 'timeoutMs'> & { trusted: boolean }): Promise<PrototypeShot> };

export function registerCodePrototypeRoutes(app: FastifyInstance, opts: CodePrototypeRoutesOptions): void {
  const { docs, store, docLocks, sessions, rooms } = opts;
  const noDoc = () => new LakarError('NO_ACTIVE_DOC', 'sesi ini belum punya dokumen aktif', { hint: NO_ACTIVE_DOC_HINT });
  const active = (header: string | string[] | undefined): { session: Session; slug: string } => {
    const session = sessions.require(header);
    if (!session.activeSlug) throw noDoc();
    return { session, slug: session.activeSlug };
  };
  const read = async (slug: string): Promise<LakarDocument> => {
    const doc = rooms?.doc(slug) ?? docs.get(slug) ?? (await store.read(slug));
    if (!doc) throw noDoc();
    return doc;
  };
  const commit = async (slug: string, session: Session, build: (doc: LakarDocument) => { ops: DocOp[]; description: string }): Promise<LakarDocument> => {
    const room = rooms?.get(slug);
    if (room) return (await room.client.commit(build)).doc;
    return docLocks.run(slug, async () => {
      const current = docs.get(slug) ?? (await store.read(slug));
      if (!current) throw noDoc();
      const built = build(current);
      const done = await transact(current, { sessionId: session.id, description: built.description }, (tx) => applyOps(tx, built.ops));
      await store.commit(slug, done.doc, { ...done.entry!, ...authorOf(session) });
      docs.set(slug, done.doc);
      opts.agentSteps?.onAgentWrite(session, done.doc.id, current.rev, done.doc.rev, done.inverse, built.description);
      return done.doc;
    });
  };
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
    const { id } = parse(ReadBody, req.body, 'kirim {id?}');
    const doc = await read(slug);
    // `rev` tidak dikirim di luar tulis: Activity menganggap `rev` sebagai perubahan dokumen.
    if (id !== undefined) return { ok: true, data: { docId: doc.id, slug, prototype: find(doc, id) } };
    return { ok: true, data: { docId: doc.id, slug, prototypes: (doc.codePrototypes ?? []).map(summary) } };
  });

  app.post('/viewer/code-prototypes/delete', async (req) => {
    const { session, slug } = active(req.headers[SESSION_HEADER]);
    const body = parse(DeleteBody, req.body, 'kirim {id}');
    const doc = await commit(slug, session, (d) => ({ ops: [{ op: 'removeCodePrototype', id: find(d, body.id).id }], description: body.description ?? `Delete prototype ${find(d, body.id).name}` }));
    return ok(doc, slug, { deleted: body.id });
  });

  app.post('/viewer/code-prototypes/screenshot', async (req) => {
    const { slug } = active(req.headers[SESSION_HEADER]);
    const { id, width, height, ...rest } = parse(ShotBody, req.body, SHOT_HINT);
    const p = find(await read(slug), id);
    if (p.html === undefined) throw invalid(`prototype ${id} adalah aplikasi di ${p.url}, bukan html`, 'buka alamat itu dengan alat browsermu sendiri');
    if (!opts.shooter) throw new LakarError('RENDER_FAILED', 'daemon ini tidak punya browser untuk memotret prototype', { hint: 'jalankan scripts/install-browser.sh' });
    const { png, ...meta } = await opts.shooter.shootPrototype(p.html, { width: width ?? Math.min(3000, p.width), height: height ?? Math.min(3000, p.height), ...rest, asset: opts.asset, trusted: rooms?.doc(slug) === undefined });
    return { ok: true, data: { id, name: p.name, ...meta, mimeType: 'image/png', png: png.toString('base64') } };
  });
}
