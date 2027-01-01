// Route halaman untuk agen (story 9.2): daftar halaman, halaman aktif sesi, pindah halaman, buat halaman,
// dan outline pohon halaman. Berbeda dengan pages.ts (route `/viewer/*` milik aplikasi): `switch_page` hanya
// mengubah state SESI (tanpa rev, tanpa riwayat, tanpa memindahkan fokus viewer), dan `create_page` mencatat
// riwayat atas nama sesi agen (`authorOf`), bukan `lakar-viewer`. Event aktivitas mengalir lewat TOOL_ROUTES.
import type { FastifyInstance, FastifyReply } from 'fastify';
import { IdAllocator, type DocumentLocks } from '@lakar/core';
import { ID_PATTERN, LakarError, SESSION_HEADER, masterForInstance, resolveDocument, type AnyNode, type HistoryEntry, type LakarDocument, type Page } from '@lakar/schema';
import { z } from 'zod';
import { INSPECT_DEPTH_DEFAULT, INSPECT_DEPTH_MAX, openCommentCounts } from './inspect.js';
import { collectInstances, isVirtualAddress, lastSegment } from './perception.js';
import type { RoomRegistry } from './rooms.js';
import { NO_ACTIVE_DOC_HINT, activePageIndex, authorOf, noteWrite, type Session } from './sessions.js';
import type { DocStore } from './store.js';
import { PAGE_NAME_MAX, defaultPageName } from './pages.js';

/** Resolver sesi+dokumen aktif (definisi di server.ts; sama seperti registerVisualDiffRoutes). */
export type ActiveDoc = (header: string | string[] | undefined) => { session: Session; slug: string };

export type AgentPageRoutesOptions = {
  /** Salinan memori daemon (AD-1). */
  docs: Map<string, LakarDocument>;
  store: DocStore;
  docLocks: DocumentLocks;
  activeDoc: ActiveDoc;
  /** Room `@lakar/sync` yang digabung: dokumen aktif bisa berupa replika room. */
  rooms?: RoomRegistry;
};

const parse = <S extends z.ZodType>(schema: S, body: unknown, hint: string): z.output<S> => {
  const r = schema.safeParse(body ?? {});
  if (!r.success) throw new LakarError('SCHEMA_INVALID', r.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '), { hint });
  return r.data;
};

const ok = (reply: FastifyReply, data: unknown) => reply.code(200).send({ ok: true, data });

const PageName = z
  .string()
  .transform((s) => s.trim())
  .pipe(z.string().min(1, 'nama halaman tidak boleh kosong').max(PAGE_NAME_MAX, `nama halaman maks ${PAGE_NAME_MAX} karakter`));
export const SwitchBody = z.object({ page: z.string().min(1, 'page tidak boleh kosong') }).strict();
export const CreateBody = z.object({ name: PageName.optional() }).strict();
/** Batas maxNodes tree (spec-perceptual-parity): default menjaga respons tetap hemat tanpa input lama berubah bentuk. */
export const TREE_MAXNODES_DEFAULT = 1000;
export const TREE_MAXNODES_MAX = 5000;
export const TreeBody = z
  .object({
    page: z.string().min(1).optional(),
    depth: z.number().int().min(0).max(INSPECT_DEPTH_MAX).optional(),
    format: z.enum(['json', 'outline']).optional(),
    maxNodes: z.number().int().min(1).max(TREE_MAXNODES_MAX).optional(),
  })
  .strict();
export const TREE_BODY_HINT = `kirim {page?, depth?, format?, maxNodes?} (page = nama/id halaman; depth 0–${INSPECT_DEPTH_MAX}, default ${INSPECT_DEPTH_DEFAULT}; format json (default) atau outline (teks indentasi hemat token); maxNodes 1–${TREE_MAXNODES_MAX}, default ${TREE_MAXNODES_DEFAULT})`;

/** Ringkasan satu halaman untuk respons list/switch/tree. */
export const pageSummary = <P extends { id: string; name: string; children: readonly { type?: unknown }[] }>(p: P, index: number) => {
  // `boards` = jumlah board saja; node bebas (v20) dihitung terpisah dan hanya muncul bila ada (aditif).
  const boards = p.children.filter((c) => c.type === 'board').length;
  const free = p.children.length - boards;
  return { id: p.id, name: p.name, index, boards, ...(free ? { freeNodes: free } : {}) };
};

/**
 * Halaman dari nama ATAU id (open-pencil `switch_page` menerima keduanya). Id dicek dulu; nama tidak
 * unik → SCHEMA_INVALID (pakai id). Tidak ditemukan → NOT_FOUND dengan hint list_pages.
 */
export function resolvePageRef<P extends { id: string; name: string }>(doc: { pages: readonly P[] }, ref: string, slug: string): { page: P; index: number } {
  if (ID_PATTERN.test(ref)) {
    const index = doc.pages.findIndex((p) => p.id === ref);
    if (index !== -1) return { page: doc.pages[index]!, index };
  }
  const byName = doc.pages.map((p, i) => ({ p, i })).filter(({ p }) => p.name === ref);
  if (byName.length > 1) {
    throw new LakarError('SCHEMA_INVALID', `nama halaman ${JSON.stringify(ref)} dipakai ${byName.length} halaman di ${slug}`, {
      hint: 'pakai id halaman dari list_pages, bukan nama',
    });
  }
  if (byName.length === 1) return { page: byName[0]!.p, index: byName[0]!.i };
  const names = doc.pages.map((p) => p.name).join(', ');
  throw new LakarError('NOT_FOUND', `halaman ${JSON.stringify(ref)} tidak ada di dokumen ${slug}`, {
    hint: `lihat daftar dengan list_pages; halaman di dokumen ini: ${names}`,
  });
}

/** Panjang `content` teks maksimum di outline JSON (hemat token). */
const CONTENT_MAX = 120;
/** Panjang nama/content maksimum per baris outline teks. */
const OUTLINE_TEXT_MAX = 48;

const cut = (s: string, max: number): string => (s.length > max ? `${s.slice(0, max)}…` : s);

/**
 * Outline ringkas sebuah node: id/type/name + geometri tersimpan + `content` teks terpotong; anak sampai
 * `depth`, lebih dalam → `childCount`. Mengembalikan `{node, truncated}` (`truncated` = ada pemotongan depth).
 * `comments` = {@link openCommentCounts}: node dengan thread terbuka membawa `commentCount` (aditif).
 */
export function outlineNode(n: AnyNode, depth: number, comments: ReadonlyMap<string, number> = new Map()): { node: Record<string, unknown>; truncated: boolean } {
  const out: Record<string, unknown> = { id: n.id, type: n.type, name: n.name };
  const rec = n as unknown as Record<string, unknown>;
  for (const k of ['x', 'y', 'width', 'height', 'layout', 'component'] as const) {
    if (rec[k] !== undefined) out[k] = rec[k];
  }
  if (typeof rec.content === 'string') {
    out.content = rec.content.length > CONTENT_MAX ? `${rec.content.slice(0, CONTENT_MAX)}…` : rec.content;
  }
  const c = comments.get(n.id);
  if (c) out.commentCount = c;
  let truncated = false;
  const kids = 'children' in n ? (n.children as readonly AnyNode[]) : undefined;
  if (kids?.length) {
    if (depth > 0) {
      out.children = kids.map((c) => {
        const r = outlineNode(c, depth - 1, comments);
        truncated ||= r.truncated;
        return r.node;
      });
    } else {
      out.childCount = kids.length;
      truncated = true;
    }
  }
  return { node: out, truncated };
}

// ---------------------------------------------------------------------------
// Tree halaman dengan statistik, budget node, marker instance/virtual, dan format outline (spec-perceptual-parity)
// ---------------------------------------------------------------------------

export type PageTreeStats = { boardCount: number; nodeCount: number; returnedNodeCount: number; depth: number; maxNodes: number };
export type PageTreeResult = {
  children: Record<string, unknown>[];
  stats: PageTreeStats;
  outline?: string;
  truncated: boolean;
  truncatedReasons: ('depth' | 'maxNodes')[];
};

/** Jumlah node di subtree termasuk node itu sendiri (rekursif, untuk statistik dan hitungan descendant). */
export function countTreeNodes(n: AnyNode): number {
  const kids = 'children' in n ? (n.children as readonly AnyNode[]) : undefined;
  return 1 + (kids ?? []).reduce((a, c) => a + countTreeNodes(c), 0);
}

/**
 * Bangun pohon halaman ter-resolve dengan budget node depth-first (spec-perceptual-parity D):
 * - `virtual:true` pada node hasil ekspansi instance (alamat komposit), root instance diberi
 *   `instance:{componentId, componentName?, variant?, propCount?}`;
 * - traversal depth-first berhenti saat `maxNodes` tercapai (`truncatedReasons` menyebut penyebabnya);
 * - `format:'outline'` memakai baris teks indentasi dua spasi sebagai tampilan utama (`outline`), sementara
 *   `children` tetap ada sebagai ringkasan root board (tanpa anak bersarang — childCount saja).
 * Murni: dipakai route `/pages/tree` dan transport file.
 */
export function buildPageTree(opts: {
  stored: LakarDocument;
  page: { id: string; name: string; children: readonly AnyNode[] };
  depth: number;
  format: 'json' | 'outline';
  maxNodes: number;
  comments?: ReadonlyMap<string, number>;
}): PageTreeResult {
  const { stored, page, depth, format, maxNodes } = opts;
  const comments = opts.comments ?? new Map<string, number>();
  const instances = collectInstances(stored);
  const budget = { left: maxNodes };
  const reasons = new Set<'depth' | 'maxNodes'>();
  const lines: string[] = [];
  let returned = 0;

  /** Marker instance/virtual aditif untuk satu node ter-resolve. */
  const markers = (n: AnyNode): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    if (isVirtualAddress(n.id)) out.virtual = true;
    const inst = instances.get(lastSegment(n.id));
    if (inst) {
      const master = masterForInstance(stored, { componentId: inst.componentId, ...(inst.variant ? { variant: inst.variant } : {}) });
      out.instance = {
        componentId: inst.componentId,
        ...(master && typeof master.name === 'string' ? { componentName: master.name } : {}),
        ...(inst.variant ? { variant: inst.variant } : {}),
        ...(master ? { propCount: master.component.props.length } : {}),
      };
    }
    return out;
  };

  /** Baris outline satu node: `Nama [type] extras · N nodes · virtual · id` (indentasi dua spasi per level). */
  const lineFor = (n: AnyNode, level: number, descendants: number): string => {
    const rec = n as unknown as Record<string, unknown>;
    const inst = instances.get(lastSegment(n.id));
    let typePart: string = n.type;
    if (inst) {
      const master = masterForInstance(stored, { componentId: inst.componentId, ...(inst.variant ? { variant: inst.variant } : {}) });
      const label = master && typeof master.name === 'string' ? master.name : inst.componentId;
      const variant = inst.variant ? `/${Object.keys(inst.variant).sort().map((k) => inst.variant![k]).join('/')}` : '';
      typePart = `instance → ${label}${variant}`;
    }
    const extras: string[] = [];
    if (n.type === 'board' && typeof rec.width === 'number') extras.push(`${rec.width}×${typeof rec.height === 'number' ? rec.height : String(rec.height ?? '?')}`);
    if (typeof rec.layout === 'string') extras.push(rec.layout);
    if (typeof rec.content === 'string' && rec.content) extras.push(`“${cut(rec.content, OUTLINE_TEXT_MAX)}”`);
    const meta: string[] = [];
    if (descendants > 0) meta.push(`${descendants} nodes`);
    if (isVirtualAddress(n.id)) meta.push('virtual');
    meta.push(n.id);
    return `${'  '.repeat(level)}${cut(n.name, OUTLINE_TEXT_MAX)} [${typePart}]${extras.length ? ` ${extras.join(' ')}` : ''} · ${meta.join(' · ')}`;
  };

  /** Emisi depth-first: satu node per budget; anak berhenti saat budget habis (truncatedReasons maxNodes). */
  const emit = (n: AnyNode, depthLeft: number, level: number): Record<string, unknown> | undefined => {
    if (budget.left <= 0) {
      reasons.add('maxNodes');
      return undefined;
    }
    budget.left -= 1;
    returned += 1;
    const descendants = countTreeNodes(n) - 1;
    if (format === 'outline') lines.push(lineFor(n, level, descendants));
    const out: Record<string, unknown> = { id: n.id, type: n.type, name: n.name };
    const rec = n as unknown as Record<string, unknown>;
    for (const k of ['x', 'y', 'width', 'height', 'layout', 'component'] as const) {
      if (rec[k] !== undefined) out[k] = rec[k];
    }
    if (typeof rec.content === 'string') out.content = cut(rec.content, CONTENT_MAX);
    const c = comments.get(n.id);
    if (c) out.commentCount = c;
    Object.assign(out, markers(n));
    const kids = 'children' in n ? (n.children as readonly AnyNode[]) : undefined;
    if (kids?.length) {
      if (depthLeft > 0) {
        const list: Record<string, unknown>[] = [];
        for (const child of kids) {
          const e = emit(child, depthLeft - 1, level + 1);
          if (!e) break;
          list.push(e);
        }
        out.children = list;
      } else {
        out.childCount = kids.length;
        reasons.add('depth');
      }
    }
    return out;
  };

  const children: Record<string, unknown>[] = [];
  for (const b of page.children) {
    const e = emit(b, depth, 0);
    if (!e) break;
    children.push(e);
  }
  const nodeCount = page.children.reduce((a, b) => a + countTreeNodes(b), 0);
  const result: PageTreeResult = {
    children,
    stats: { boardCount: page.children.filter((b) => b.type === 'board').length, nodeCount, returnedNodeCount: returned, depth, maxNodes },
    truncated: reasons.size > 0,
    truncatedReasons: (['depth', 'maxNodes'] as const).filter((r) => reasons.has(r)),
  };
  if (format === 'outline') {
    result.outline = lines.join('\n');
    // Ringkasan root minimal: board tetap terlihat sebagai daftar, detailnya milik baris outline.
    result.children = page.children.map((b) => {
      const rec = b as unknown as Record<string, unknown>;
      const out: Record<string, unknown> = { id: b.id, type: b.type, name: b.name };
      for (const k of ['x', 'y', 'width', 'height'] as const) if (rec[k] !== undefined) out[k] = rec[k];
      const kids = (b as unknown as { children?: readonly unknown[] }).children;
      if (kids?.length) out.childCount = kids.length;
      Object.assign(out, markers(b));
      return out;
    });
  }
  return result;
}

export function registerAgentPageRoutes(app: FastifyInstance, { docs, store, docLocks, activeDoc, rooms }: AgentPageRoutesOptions): void {
  /** Dokumen aktif: salinan memori lokal atau replika room (slug `room-*` tidak ada di `docs`). */
  const docAt = (slug: string): LakarDocument | undefined => docs.get(slug) ?? rooms?.doc(slug);
  // Daftar halaman + halaman aktif sesi. Tanpa argumen.
  app.post('/pages', async (req, reply) => {
    const { session, slug } = activeDoc(req.headers[SESSION_HEADER]);
    parse(z.object({}).strict(), req.body, 'kirim {} (tanpa argumen)');
    const doc = docAt(slug)!;
    const i = activePageIndex(session, doc);
    return ok(reply, { docId: doc.id, rev: doc.rev, pages: doc.pages.map(pageSummary), active: pageSummary(doc.pages[i]!, i) });
  });

  // Pindah halaman aktif sesi: {page} = nama atau id. State sesi — tanpa rev/riwayat.
  app.post('/pages/switch', async (req, reply) => {
    const { session, slug } = activeDoc(req.headers[SESSION_HEADER]);
    const body = parse(SwitchBody, req.body, 'kirim {page} (nama atau id halaman dari list_pages)');
    const doc = docAt(slug)!;
    const { page, index } = resolvePageRef(doc, body.page.trim(), slug);
    const previousId = doc.pages[activePageIndex(session, doc)]!.id;
    session.activePage = page.id;
    return ok(reply, { docId: doc.id, rev: doc.rev, page: pageSummary(page, index), previous: { id: previousId } });
  });

  // Buat halaman di akhir dan jadikan aktif sesi. Riwayat atas nama sesi agen (bukan lakar-viewer).
  app.post('/pages/create', async (req, reply) => {
    const { session, slug } = activeDoc(req.headers[SESSION_HEADER]);
    const body = parse(CreateBody, req.body, 'kirim {name?} (1–100 karakter; kosongkan untuk "Page N")');
    // Slug room: halaman baru menjadi op insertPage lewat klien room (riwayat di sisi sequencer).
    // ID dan "Page N" di-mint di dalam `commit(build)` pada replika terkini — retry pasca-resync
    // me-mint ulang supaya tidak menabrak halaman yang dibuat peer selama jeda.
    const room = rooms?.get(slug);
    if (room) {
      let pageId = '';
      let usedName = '';
      const r = await room.client.commit((base) => {
        const name = body.name ?? defaultPageName(base.pages);
        pageId = IdAllocator.forDocument(base).next();
        usedName = name;
        return { ops: [{ op: 'insertPage', page: { id: pageId, name, children: [] } }], description: `Added page ${JSON.stringify(name)}` };
      });
      session.activePage = pageId;
      return ok(reply, { slug, rev: r.doc.rev, page: { id: pageId, name: usedName, index: r.doc.pages.length - 1, boards: 0 } });
    }
    const data = await docLocks.run(slug, async () => {
      const doc = docAt(slug);
      if (!doc) throw new LakarError('NO_ACTIVE_DOC', 'sesi ini belum punya dokumen aktif', { hint: NO_ACTIVE_DOC_HINT });
      const name = body.name ?? defaultPageName(doc.pages);
      const next = structuredClone(doc);
      const pageId = IdAllocator.forDocument(next).next();
      next.pages.push({ id: pageId, name, children: [] });
      const committed: LakarDocument = { ...next, id: doc.id, rev: doc.rev + 1 };
      const entry: HistoryEntry = { rev: committed.rev, sessionId: session.id, ...authorOf(session), description: `Added page ${JSON.stringify(name)}`, opsSummary: 'pages', at: new Date().toISOString() };
      await store.commit(slug, committed, entry);
      docs.set(slug, committed);
      noteWrite(session, committed.id, doc.rev);
      return { slug, rev: committed.rev, page: { id: pageId, name, index: committed.pages.length - 1, boards: 0 } };
    });
    session.activePage = data.page.id;
    return ok(reply, data);
  });

  // Outline pohon halaman: {page?} (nama/id, default halaman aktif sesi), {depth?} 0..6 (default 2),
  // {format?} json/outline, {maxNodes?} 1–5000 (default 1000). Input lama tetap valid; field baru aditif.
  app.post('/pages/tree', async (req, reply) => {
    const { session, slug } = activeDoc(req.headers[SESSION_HEADER]);
    const body = parse(TreeBody, req.body, TREE_BODY_HINT);
    const doc = docAt(slug)!;
    const resolved = resolveDocument(doc);
    const { page, index } = body.page !== undefined ? resolvePageRef(resolved, body.page.trim(), slug) : (() => { const i = activePageIndex(session, resolved); return { page: resolved.pages[i]!, index: i }; })();
    const depth = body.depth ?? INSPECT_DEPTH_DEFAULT;
    const maxNodes = body.maxNodes ?? TREE_MAXNODES_DEFAULT;
    const format = body.format ?? 'json';
    const tree = buildPageTree({ stored: doc, page: page as unknown as { id: string; name: string; children: readonly AnyNode[] }, depth, format, maxNodes, comments: openCommentCounts(doc) });
    return ok(reply, {
      docId: doc.id,
      rev: doc.rev,
      page: pageSummary(page as Page, index),
      children: tree.children,
      stats: tree.stats,
      ...(tree.outline !== undefined ? { outline: tree.outline } : {}),
      // `truncated` lama tetap boolean + `depth` root; `truncatedReasons` baru menjelaskan penyebab (depth/maxNodes).
      ...(tree.truncated ? { truncated: true, depth, truncatedReasons: tree.truncatedReasons } : {}),
    });
  });
}
