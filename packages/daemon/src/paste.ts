// Route paste (epic paste-vektor story 3–4, AD-15): satu importer per jenis (`paste/svg.ts`, `paste/html.ts`) dan satu
// jalur commit untuk dua pintu.
// - `POST /viewer/docs/:slug/paste` — viewer (guard Origin), respons membawa `inverse` untuk tumpukan undo (AD-8).
// - `POST /viewer/paste` — sesi MCP (tool `paste`), dokumen aktif sesi, tercatat di Activity (`TOOL_ROUTES`).
// Hasil importer = NodeInput yang di-commit sebagai op `add` berantai lewat `applyOps` (AD-2) — kecuali clipboard internal
// Lakar: node tersimpan ber-ID baru (`remapIdsDeep`) sebagai satu op `insert`. Satu paste = satu rev
// + satu entri riwayat. SVG/HTML mentah tidak pernah disimpan. HTML dirender di halaman Chromium terisolasi
// (`paste/html-page.ts`, lewat port `HtmlSnapshotter`) sebelum kunci dokumen diambil. Tanpa render/check board.
import type { FastifyInstance } from 'fastify';
import { touchedRoots } from '@lakar/check';
import { IdAllocator, applyOps, remapIdsDeep, transact, type DocumentLocks } from '@lakar/core';
import { CUSTOM_ICON_LIB, DOCUMENT_FONTS_MAX, DocumentFonts, LakarError, OPS_MAX, SESSION_HEADER, SLUG_PATTERN, resolveDocument, type AnyNode, type DocOp, type DocumentFont, type LakarDocument } from '@lakar/schema';
import type { SystemFontLookup } from './system-fonts.js';
import { z } from 'zod';
import { readAsset, writeAsset, writeFontAsset } from './assets.js';
import { VIEWER_CLIENT, originOf, type ActivityBus } from './events.js';
import { locateNode } from './inspect.js';
import { HtmlImportError, importHtml, type FontLookup, type HtmlReport, type ImportedNode } from './paste/html.js';
import type { HtmlSnapshot } from './paste/html-page.js';
import { PAIR_GAP, renameLive, type LiveReport } from './paste/motion.js';
import { fontOps, type FontAsset } from './paste/page-fonts.js';
import { PASTE_NAME_MAX, SvgImportError, importSvg, type KeptAttr, type PasteDropped } from './paste/svg.js';
import { NO_ACTIVE_DOC_HINT, authorOf, type Session, type Sessions } from './sessions.js';
import type { AgentSteps } from './agent-undo.js';
import type { DocStore } from './store.js';
import { FigmaImportError, figmaBufferBase64, importFigma, type FigmaReport } from './paste/figma.js';
import { CAPTURE_CONTENT_MAX } from '@lakar/codegen/capture';
import { withComponents } from './paste/components.js';
import { CaptureImportError, importCapture, type CaptureRender } from './paste/capture.js';
import { LakarImportError, importLakar, type LakarReport } from './paste/lakar.js';
import { PenImportError, importPen, type PenReport } from './paste/pen.js';
import { IMAGE_PASTE_OFFSET, ImageImportError, importImages, type ImageReport } from './paste/image.js';

export const PASTE_KINDS = ['svg', 'html', 'figma', 'pen', 'lakar', 'image', 'capture'] as const;
export type PasteKind = (typeof PASTE_KINDS)[number];
/** Panjang `content` maksimum (karakter; envelope figma base64 bisa besar). */
export const PASTE_CONTENT_MAX = 8_000_000;
/** Panjang `content` maksimum untuk kind image (base64 raster total terikat ±20 MB byte). */
export const PASTE_IMAGE_CONTENT_MAX = 28_100_000;
/** Batas body route paste (JSON dengan escape bisa lebih besar dari isinya). */
export const PASTE_BODY_LIMIT = 32 * 1024 * 1024;
export const PASTE_DEFAULT_DESCRIPTION = 'Paste SVG';
export const PASTE_HTML_DESCRIPTION = 'Paste HTML';
export const PASTE_FIGMA_DESCRIPTION = 'Paste Figma layers';
export const PASTE_PEN_DESCRIPTION = 'Paste layers';
export const PASTE_LAKAR_DESCRIPTION = 'Paste layers';
export const PASTE_IMAGE_DESCRIPTION = 'Paste image';
export const PASTE_CAPTURE_DESCRIPTION = 'Paste captured page';
export const PASTE_DESCRIPTION_MAX = 200;
/** Lebar viewport HTML maksimum dan default (tujuan tanpa lebar angka). */
export const PASTE_WIDTH_MAX = 4096;
export const PASTE_DEFAULT_WIDTH = 1280;
/** Ref lokal node akar di daftar op paste. */
const ROOT_REF = 'paste';

const PasteBody = z
  .object({
    kind: z.enum(PASTE_KINDS).optional(),
    content: z.string().min(1, 'content tidak boleh kosong').max(PASTE_IMAGE_CONTENT_MAX, `content maks ${PASTE_IMAGE_CONTENT_MAX} karakter`),
    parentId: z.string().min(1),
    x: z.number().finite().optional(),
    y: z.number().finite().optional(),
    /** x/y sebagai titik pusat konten hasil paste (bukan pojok kiri atas), mis. paste di tengah viewport. */
    center: z.boolean().optional(),
    name: z.string().trim().min(1).max(PASTE_NAME_MAX).optional(),
    description: z
      .string()
      .transform((s) => s.trim())
      .pipe(z.string().min(1, 'description tidak boleh kosong').max(PASTE_DESCRIPTION_MAX, `description maks ${PASTE_DESCRIPTION_MAX} karakter`))
      .optional(),
    /** Lebar viewport HTML (px); default lebar tujuan. Diabaikan untuk SVG. */
    width: z.number().finite().min(1).max(PASTE_WIDTH_MAX).optional(),
    /** Captured page: turn repeated parts into components (default true). */
    components: z.boolean().optional(),
  })
  .strict()
  .superRefine((body, ctx) => {
    const max = body.kind === 'image' ? PASTE_IMAGE_CONTENT_MAX : body.kind === 'capture' ? CAPTURE_CONTENT_MAX : PASTE_CONTENT_MAX;
    if (body.content.length > max) ctx.addIssue({ code: 'custom', path: ['content'], message: `content maks ${max} karakter` });
  });
export type PasteBody = z.infer<typeof PasteBody>;
const PASTE_HINT = `kirim {content: '<svg …>' atau HTML, parentId: ID board/frame/halaman, x?, y?, center?, name?, description?, kind?: 'svg'|'html'|'figma'|'pen'|'lakar'|'image'|'capture', width?} (content maks ${PASTE_CONTENT_MAX} karakter; kind image maks ${PASTE_IMAGE_CONTENT_MAX} karakter)`;
const SVG_HINT = 'content harus dokumen SVG utuh berakar <svg> berisi path/rect/circle/ellipse/line/polyline/polygon';
const HTML_HINT = 'content harus potongan HTML dengan elemen atau teks yang terlihat (skrip tidak dijalankan, jaringan diblokir)';
const FIGMA_HINT = 'content harus HTML clipboard Figma (span data-buffer base64 fig-kiwi) atau base64 buffer x-figma-design';
const PEN_HINT = 'content harus JSON pohon node .pen (objek/array dengan properti type)';
const LAKAR_HINT = 'content harus envelope clipboard Lakar {"$lakar":1,"nodes":[…]} atau {"$lakar":2,"nodes":[…],"keyframes":{…},"icons":{…}}';
const CAPTURE_HINT = 'ambil ulang halamannya dengan ekstensi Lakar Capture, lalu tempel lagi';
const IMAGE_HINT = 'content harus envelope {"images":[{"name?,type?,dataBase64}]}; byte harus raster PNG/JPEG/WebP/GIF (total maks 20 MB)';

export type SvgPasteReport = { kind: 'svg'; paths: number; kept: KeptAttr[]; dropped: PasteDropped[] };
export type PasteReport = SvgPasteReport | HtmlReport | FigmaReport | PenReport | LakarReport | ImageReport;

/** Port render HTML terisolasi (ChromiumRenderer.snapshotHtml); tidak ada → paste HTML `RENDER_FAILED`. */
export type HtmlSnapshotter = { snapshotHtml(html: string, opts: { width: number }): Promise<HtmlSnapshot> };

/** Validasi body (sama untuk kedua route). */
export function parsePasteBody(body: unknown): PasteBody {
  const parsed = PasteBody.safeParse(body);
  if (!parsed.success) {
    throw new LakarError('SCHEMA_INVALID', parsed.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '), { hint: PASTE_HINT });
  }
  return parsed.data;
}

type ParentLike = { id: string; type: string; layout?: unknown; width?: unknown; height?: unknown; padding?: unknown };

/**
 * Posisi akar paste (mutasi `root`): di board atau frame `layout:'none'` akar absolut di `x`/`y` (default: tengah
 * parent berukuran angka, selain itu 0,0); di parent flow tanpa x/y.
 */
function placeRoot(root: Record<string, unknown>, parent: ParentLike, at: { x?: number; y?: number; center?: boolean }, size?: { width: number; height: number }): void {
  if (parent.type === 'page') {
    // Halaman (v20): akar jadi node bebas di koordinat halaman — titik paste (center = pusat konten), atau posisi
    // asal salinan (paste di tempat, Figma), atau 0,0.
    const own = (v: unknown, s?: number) => (typeof v === 'number' ? v : s);
    const placeAt = (a: number | undefined, keep: unknown, w: number | undefined) => (a !== undefined ? Math.round(at.center && w !== undefined ? a - w / 2 : a) : typeof keep === 'number' && Number.isFinite(keep) ? keep : 0);
    root.position = 'absolute';
    root.x = placeAt(at.x, root.x, own(root.width, size?.width));
    root.y = placeAt(at.y, root.y, own(root.height, size?.height));
    delete root.constraints;
    // Node bebas tidak boleh ber-ukuran fill (tidak ada parent). Ukuran terukur import dipakai bila ada;
    // selain itu fill menjadi hug supaya paste internal tetap valid (bukan gagal schema).
    if (root.width === 'fill') root.width = size?.width ?? 'hug';
    if (root.height === 'fill') root.height = size?.height ?? 'hug';
    return;
  }
  const absolute = parent.type === 'board' || (parent.type === 'frame' && (parent.layout ?? 'none') === 'none');
  if (absolute) {
    const center = (size: unknown, own: unknown) => (typeof size === 'number' && typeof own === 'number' ? Math.round((size - own) / 2) : 0);
    // x/y dengan center = titik pusat konten (paste di tengah viewport); tanpa center = pojok kiri atas.
    const placeAt = (a: number | undefined, ps: unknown, own: unknown) =>
      a !== undefined ? (at.center && typeof own === 'number' ? Math.round(a - own / 2) : a) : center(ps, own);
    // Path tunggal dengan offset meet tidak terjadi (importer membungkusnya dalam frame), jadi x/y akar selalu milik paste.
    root.position = 'absolute';
    // Akar hug (HTML tanpa ukuran angka): ditengahkan dengan ukuran kotak hasil impor.
    root.x = placeAt(at.x, parent.width, typeof root.width === 'number' ? root.width : size?.width);
    root.y = placeAt(at.y, parent.height, typeof root.height === 'number' ? root.height : size?.height);
  } else {
    delete root.position;
    delete root.x;
    delete root.y;
    // constraints hanya sah untuk node absolut (node tersalin dari parent absolut ke parent flow).
    delete root.constraints;
  }
}

/**
 * Op paste clipboard internal Lakar (spec-paste-id-uniqueness): pohon node tersimpan dari envelope diberi ID baru
 * di SELURUH subtree — anak, isi slot instance, bind/slot master — lewat `remapIdsDeep` terhadap dokumen tujuan
 * `doc`, lalu di-commit sebagai SATU op `insert` (ID sudah final, jadi replika room deterministik). Instance yang
 * master-nya tidak ada di `doc` maupun di clipboard (paste antar-dokumen) ditolak jelas sebelum commit. Akar board
 * tidak pernah masuk ke board/frame tujuan: menjadi sibling di halaman (`boardPasteOps`, spec-board-drop-sibling).
 */
export function lakarPasteOps(node: ImportedNode, parent: ParentLike, doc: LakarDocument, at: { x?: number; y?: number; center?: boolean } = {}, size?: { width: number; height: number }): { ops: DocOp[]; rootId: string } {
  // Board ke halaman: `boardSlot` memakai halaman sebagai jangkar (titik paste dalam koordinat halaman).
  if (hasBoardRoots(node)) return boardPasteOps(node, parent.id, doc, at);
  const placed: Record<string, unknown> = { ...node };
  const keep = { x: placed.x, y: placed.y };
  placeRoot(placed, parent, at, size);
  // Paste di tempat (Figma): tanpa titik paste, salinan absolut yang muat di parent tetap di posisi asalnya.
  const fits = (k: unknown, size: unknown, ps: unknown) => fin(k) && k >= 0 && (!fin(ps) || !fin(size) || k + size <= ps);
  if (parent.type !== 'page' && at.x === undefined && at.y === undefined && placed.position === 'absolute' && fits(keep.x, node.width, parent.width) && fits(keep.y, node.height, parent.height)) {
    placed.x = keep.x;
    placed.y = keep.y;
  }
  const root = remapPasted(placed, doc);
  return { ops: [{ op: 'insert', parentId: parent.id, node: root }], rootId: root.id };
}

/** Subtree paste ber-ID baru (`remapIdsDeep`); instance yang master-nya tidak ada di `doc` ditolak jelas. */
function remapPasted(placed: Record<string, unknown>, doc: LakarDocument): AnyNode {
  // Pembungkus multi-akar belum ber-id: placeholder, diganti remapIdsDeep seperti id lain.
  if (typeof placed.id !== 'string') placed.id = '';
  const { node: root, missing } = remapIdsDeep(placed as unknown as AnyNode, IdAllocator.forDocument(doc), { doc });
  if (missing.length) {
    const m = missing[0]!;
    const more = missing.length > 1 ? ` (+${missing.length - 1} instance lain)` : '';
    throw new LakarError('SCHEMA_INVALID', `paste: instance ${JSON.stringify(m.name)} menunjuk master ${m.componentId} yang tidak ada di dokumen ini${more}`, {
      hint: 'salin master komponennya bersama instance, paste di dokumen asal, atau detach instance sebelum menyalin',
    });
  }
  return root;
}

/** Jarak antar board saat board hasil paste ditaruh otomatis (sama dengan BOARD_GAP viewer). */
const BOARD_PASTE_GAP = 80;

const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/**
 * Akar board di clipboard (spec-board-drop-sibling): akar tunggal bertipe board, atau pembungkus multi-akar
 * (`importLakar`, tanpa id) yang semua anaknya board. Selain itu false (jalur paste biasa).
 */
function hasBoardRoots(node: ImportedNode): boolean {
  if (node.type === 'board') return true;
  const kids = node.children ?? [];
  return node.id === undefined && kids.length > 0 && kids.every((k) => k.type === 'board');
}

/**
 * Halaman dan indeks board leluhur `parentId`, plus titik asal parent dalam koordinat halaman: x/y board ditambah
 * x/y tiap leluhur absolut di bawahnya (anak flow tidak menyimpan x/y → offset flow tidak diketahui, dihitung 0).
 */
function boardSlot(doc: LakarDocument, parentId: string): { pageId: string; index: number; board?: AnyNode & { type: 'board' }; origin: { x: number; y: number } } | undefined {
  // Halaman sebagai parent berarti titik paste sudah dalam koordinat halaman (origin 0,0).
  const direct = doc.pages.find((p) => p.id === parentId);
  // Jangkar = board terakhir halaman; node bebas (v20) bukan board, jadi dilewati.
  if (direct) return { pageId: direct.id, index: direct.children.length - 1, board: [...direct.children].reverse().find((c): c is AnyNode & { type: 'board' } => c.type === 'board'), origin: { x: 0, y: 0 } };
  type Tree = { id: string; x?: unknown; y?: unknown; children?: Tree[] };
  const chain = (n: Tree): Tree[] | undefined => {
    if (n.id === parentId) return [n];
    for (const c of n.children ?? []) {
      const hit = chain(c);
      if (hit) return [n, ...hit];
    }
    return undefined;
  };
  for (const p of doc.pages) {
    for (let i = 0; i < p.children.length; i++) {
      const b = p.children[i]!;
      const path = chain(b as unknown as Tree);
      if (!path) continue;
      // Node bebas (v20) diperlakukan seperti board leluhur: koordinat halaman sendiri.
      let x = fin(b.x) ? b.x : 0;
      let y = fin(b.y) ? b.y : 0;
      for (const n of path.slice(1)) {
        if (fin(n.x)) x += n.x;
        if (fin(n.y)) y += n.y;
      }
      return { pageId: p.id, index: i, board: b as AnyNode & { type: 'board' }, origin: { x, y } };
    }
  }
  return undefined;
}

/**
 * Paste board (spec-board-drop-sibling): board hanya boleh anak halaman, jadi parent board/frame tujuan diganti
 * halaman board leluhurnya — board hasil paste menjadi sibling tepat sesudah board itu, tipe tidak pernah diubah.
 * Posisi: x/y paste (relatif parent) → titik drop dalam koordinat halaman (`center`: pusat konten di titik itu);
 * tanpa x/y → kanan board tujuan, digeser ke kanan sampai tidak menumpuk board lain di halaman.
 */
function boardPasteOps(node: ImportedNode, parentId: string, doc: LakarDocument, at: { x?: number; y?: number; center?: boolean }): { ops: DocOp[]; rootId: string } {
  const slot = boardSlot(doc, parentId);
  if (!slot) throw new LakarError('NOT_FOUND', `paste: node ${parentId} tidak ada di dokumen`, { hint: 'pakai ID board/frame/halaman dari list_boards/list_pages atau seleksi' });
  const single = node.type === 'board';
  // Ukuran grup: board tunggal = ukurannya (tinggi hug tidak diketahui → 0); multi = bbox pembungkus importLakar.
  const w = fin(node.width) ? node.width : 0;
  const h = fin(node.height) ? node.height : 0;
  let x: number;
  let y: number;
  if (at.x !== undefined || at.y !== undefined) {
    x = slot.origin.x + (at.x ?? 0) - (at.center ? w / 2 : 0);
    y = slot.origin.y + (at.y ?? 0) - (at.center ? h / 2 : 0);
  } else {
    const page = doc.pages.find((p) => p.id === slot.pageId)!;
    x = slot.board ? slot.board.x + (fin(slot.board.width) ? slot.board.width : 0) + BOARD_PASTE_GAP : 0;
    y = slot.board?.y ?? 0;
    // Tinggi hug tidak diketahui: dianggap menumpuk secara vertikal (lebih aman daripada menindih).
    const overlaps = (b: { x: number; y: number; width: number; height: unknown }) =>
      x < b.x + b.width && b.x < x + Math.max(w, 1) && (!fin(b.height) || h === 0 || (y < b.y + b.height && b.y < y + h));
    const boards = page.children.filter((c): c is AnyNode & { type: 'board' } => c.type === 'board');
    for (let k = 0; k <= boards.length; k++) {
      const hit = boards.find(overlaps);
      if (!hit) break;
      x = hit.x + hit.width + BOARD_PASTE_GAP;
    }
  }
  const placed: Record<string, unknown> = { ...node };
  const root = remapPasted(placed, doc);
  const roots = single ? [root] : (root as { children: AnyNode[] }).children;
  const ops: DocOp[] = roots.map((b, i) => {
    // Board tidak punya position/constraints (anak pembungkus multi-akar diberi position oleh importLakar).
    const rest: Record<string, unknown> = { ...(b as unknown as Record<string, unknown>) };
    delete rest.position;
    delete rest.constraints;
    const bx = single ? 0 : fin(rest.x) ? rest.x : 0;
    const by = single ? 0 : fin(rest.y) ? rest.y : 0;
    return { op: 'insert', parentId: slot.pageId, node: { ...rest, x: Math.round(x + bx), y: Math.round(y + by) }, index: slot.index + 1 + i };
  });
  return { ops, rootId: roots[0]!.id };
}

/**
 * Op paste: `add` akar (ref `paste`) lalu `add` tiap anak ke parent-nya. Kontainer di dalam pohon mendapat ref
 * `paste-1`, `paste-2`, … (urut pre-order); daun tanpa ref, jadi SVG satu tingkat tetap `add` ke `@paste`.
 * Di board atau frame `layout:'none'` akar absolut di `x`/`y` (default: tengah parent berukuran angka, selain itu
 * 0,0); di parent flow tanpa x/y.
 */
export function pasteOps(node: ImportedNode, parent: ParentLike, at: { x?: number; y?: number; center?: boolean } = {}, size?: { width: number; height: number }): DocOp[] {
  const { children = [], ...root } = node;
  placeRoot(root, parent, at, size);
  const ops: DocOp[] = [{ op: 'add', parentId: parent.id, node: root, ref: ROOT_REF }];
  let seq = 0;
  const walk = (kids: readonly ImportedNode[], parentRef: string) => {
    for (const c of kids) {
      const { children: sub, ...rest } = c;
      if (sub?.length) {
        const ref = `${ROOT_REF}-${++seq}`;
        ops.push({ op: 'add', parentId: `@${parentRef}`, node: { ...rest }, ref });
        walk(sub, ref);
      } else ops.push({ op: 'add', parentId: `@${parentRef}`, node: { ...rest } });
    }
  };
  walk(children, ROOT_REF);
  return ops;
}

/** Layer maksimum per impor atau paste. Di atas `OPS_MAX` pohonnya masuk sebagai satu op `insert`. */
export const IMPORT_LAYERS_MAX = 10_000;
/** `detailCode` aditif: viewer menampilkan pesannya sendiri. */
export const TOO_MANY_LAYERS_DETAIL = 'TOO_MANY_LAYERS';

/** Respons sesi agen: daftar `created` dari paste besar dipotong supaya tidak memenuhi konteks agen. */
export const CREATED_LIST_MAX = 200;
export function agentCreated<T>(created: T[]): { created: T[]; createdTotal?: number } {
  // Sampai `OPS_MAX` daftarnya tetap utuh seperti dulu.
  return created.length <= OPS_MAX ? { created } : { created: created.slice(0, CREATED_LIST_MAX), createdTotal: created.length };
}

export function assertLayerCount(what: string, n: number): void {
  if (n <= IMPORT_LAYERS_MAX) return;
  throw new LakarError('SCHEMA_INVALID', `${what} menghasilkan ${n} layer; maks ${IMPORT_LAYERS_MAX}`, { hint: 'pakai bagian yang lebih kecil', detailCode: TOO_MANY_LAYERS_DETAIL });
}

/** Board baru berisi pohon impor sebagai satu op `insert` ber-ID final; akarnya di 0,0 kecuali `placed`. */
export function boardInsertOp(board: Record<string, unknown>, content: ImportedNode, pageId: string, doc: LakarDocument, placed = false): { op: DocOp; boardId: string; contentId: string } {
  const root: Record<string, unknown> = { ...content };
  if (!placed) placeShellRoot(root);
  const node = remapPasted({ ...board, children: [root] }, doc) as AnyNode & { children: AnyNode[] };
  return { op: { op: 'insert', parentId: pageId, node: node as unknown as Record<string, unknown> }, boardId: node.id, contentId: node.children[0]!.id };
}

/** Jumlah node pohon impor. */
export const countNodes = (n: ImportedNode): number => 1 + (n.children ?? []).reduce((a, c) => a + countNodes(c), 0);

/** Lebar viewport HTML default: lebar board, lebar frame angka dikurangi padding horizontal, atau 1280. */
export function htmlViewportWidth(parent: ParentLike | undefined): number {
  if (!parent || typeof parent.width !== 'number' || parent.width < 1) return PASTE_DEFAULT_WIDTH;
  if (parent.type !== 'frame') return Math.min(PASTE_WIDTH_MAX, parent.width);
  const p = parent.padding;
  const num = (v: unknown) => (typeof v === 'number' ? v : 0);
  const horiz = Array.isArray(p) ? (p.length === 2 ? 2 * num(p[1]) : num(p[1]) + num(p[3])) : 2 * num(p);
  return Math.min(PASTE_WIDTH_MAX, Math.max(1, parent.width - horiz));
}

/** `session` = sesi agen (paste MCP): commit-nya menjadi langkah undo agen (spec-agent-undo). */
type Actor = { sessionId: string; client?: string; agent?: string; session?: Session };

export type PasteRoutesOptions = {
  docs: Map<string, LakarDocument>;
  store: DocStore;
  docLocks: DocumentLocks;
  sessions: Sessions;
  activity?: ActivityBus;
  /** Render HTML terisolasi (Chromium daemon); tidak ada → paste HTML ditolak `RENDER_FAILED`. */
  html?: HtmlSnapshotter;
  /** Ukur board sementara supaya hasil capture cocok dengan halaman aslinya; tidak ada → tanpa pencocokan. */
  measure?: CaptureRender;
  /** Famili terdaftar (registry font) untuk pemetaan font HTML. */
  fonts?: FontLookup;
  /** Installed replacements for common system fonts (default: this computer's fonts). */
  systemFonts?: SystemFontLookup;
  /** Direktori data daemon (store aset untuk gambar data URI HTML). */
  dataDir?: string;
  /** Hook tulis agen (spec-agent-undo, spec-agent-visual-diff): paste sesi agen = satu langkah undo + dasar visual_diff. */
  agentSteps?: AgentSteps;
  /** Room `@lakar/sync` yang digabung: paste di slug room menjadi ops lewat klien room (tanpa snapshot/undo lokal). */
  rooms?: { doc(slug: string): LakarDocument | undefined; get(slug: string): { client: { commitOps(ops: DocOp[], description: string): Promise<{ doc: LakarDocument; created: unknown[]; inverse: DocOp[]; refs: Record<string, string> }> } } | undefined };
};

export type Imported = { node: ImportedNode; nodes?: ImportedNode[]; report: PasteReport; assets: { sha: string; bytes: Buffer }[]; size?: { width: number; height: number }; keyframes?: Record<string, unknown>; icons?: Record<string, unknown>; multiRoot?: boolean; /** Halaman asal capture. */ page?: { url: string; title?: string }; /** Document fonts the layers use, with their files. */ fonts?: Record<string, DocumentFont>; fontFiles?: FontAsset[]; /** Pasted capture with a still and a playable version: the still one. */ still?: ImportedNode; /** Import from URL with both: the playable page; the rest is the still one. */ playable?: Imported };

/** Parent paste di `doc`: board atau frame biasa; selain itu error yang sama untuk pra-cek dan cek di bawah kunci. */
function pasteParent(doc: LakarDocument | undefined, slug: string, parentId: string, onMissing: () => LakarError): ParentLike {
  if (!doc) throw onMissing();
  // Halaman adalah tujuan sah (additive): konten non-board dibungkus board baru; board clipboard mendarat langsung.
  if (doc.pages.some((p) => p.id === parentId)) return { id: parentId, type: 'page' };
  if (parentId.includes('/')) {
    throw new LakarError('SCHEMA_INVALID', `paste: parent ${parentId} adalah isi instance`, { hint: 'paste ke board atau frame biasa (bukan instance/isi instance)' });
  }
  // ID halaman (v20): paste menjadi node bebas di kanvas halaman itu, di luar board mana pun (paritas Figma).
  if (doc.pages.some((p) => p.id === parentId)) return { id: parentId, type: 'page' };
  const hit = locateNode(doc, parentId);
  if (!hit) throw new LakarError('NOT_FOUND', `paste: node ${parentId} tidak ada di dokumen ${slug}`, { hint: 'pakai ID board/frame/halaman dari list_boards/list_pages atau seleksi' });
  const parent = hit.node as unknown as ParentLike;
  if (parent.type !== 'board' && parent.type !== 'frame') {
    throw new LakarError('SCHEMA_INVALID', `paste: parent ${parentId} bertipe ${parent.type}; harus board atau frame`, { hint: 'pilih board atau frame sebagai tujuan paste' });
  }
  return parent;
}

/** Impor sesuai `kind` (HTML: render terisolasi di luar kunci dokumen; figma/pen: decode murni tanpa render). */
async function importContent(opts: PasteRoutesOptions, slug: string, body: PasteBody, onMissing: () => LakarError): Promise<Imported> {
  if (body.kind === 'image') {
    try {
      const imported = importImages(body.content, body.name !== undefined ? { name: body.name } : {});
      return { node: imported.nodes[0]!, nodes: imported.nodes, report: imported.report, assets: imported.assets, size: imported.size };
    } catch (e) {
      if (e instanceof ImageImportError) throw new LakarError('SCHEMA_INVALID', e.message, { hint: IMAGE_HINT });
      throw e;
    }
  }
  if (body.kind === 'capture') {
    try {
      const imported = await importCapture(body.content, { ...(body.name !== undefined ? { name: body.name } : {}), fonts: opts.fonts ?? (() => undefined), ...(opts.measure ? { measure: opts.measure } : {}), ...(opts.systemFonts ? { systemFonts: opts.systemFonts } : {}) });
      const made = body.components === false ? imported : withComponents(imported);
      const still = imported.still && (body.components === false ? imported.still : withComponents({ node: imported.still, report: {} }).node);
      return { node: made.node, report: made.report, assets: imported.assets, size: { width: imported.width, height: imported.height }, page: imported.page, ...(imported.keyframes ? { keyframes: imported.keyframes } : {}), ...(still ? { still } : {}), ...(imported.fonts ? { fonts: imported.fonts, fontFiles: imported.fontFiles ?? [] } : {}) };
    } catch (e) {
      if (e instanceof CaptureImportError || e instanceof HtmlImportError) throw new LakarError('SCHEMA_INVALID', e.message, { hint: CAPTURE_HINT });
      throw e;
    }
  }
  if (body.kind === 'figma' || body.kind === 'pen' || body.kind === 'lakar') {
    try {
      const imported =
        body.kind === 'figma'
          ? importFigma(figmaBufferBase64(body.content) ?? body.content, body.name !== undefined ? { name: body.name } : {})
          : body.kind === 'pen'
            ? importPen(body.content, body.name !== undefined ? { name: body.name } : {})
            : importLakar(body.content, body.name !== undefined ? { name: body.name } : {});
      assertLayerCount(`clipboard ${body.kind}`, countNodes(imported.node));
      return { node: imported.node, report: imported.report, assets: [], ...('keyframes' in imported && imported.keyframes ? { keyframes: imported.keyframes } : {}), ...('icons' in imported && imported.icons ? { icons: imported.icons } : {}), ...('fonts' in imported && imported.fonts ? { fonts: await knownFonts(imported.fonts, opts.dataDir) } : {}), ...('multiRoot' in imported && imported.multiRoot ? { multiRoot: true } : {}) };
    } catch (e) {
      if (e instanceof LakarError) throw e;
      if (e instanceof FigmaImportError) throw new LakarError('SCHEMA_INVALID', e.message, { hint: FIGMA_HINT });
      if (e instanceof PenImportError) throw new LakarError('SCHEMA_INVALID', e.message, { hint: PEN_HINT });
      if (e instanceof LakarImportError) throw new LakarError('SCHEMA_INVALID', e.message, { hint: LAKAR_HINT });
      if (e instanceof Error) throw new LakarError('SCHEMA_INVALID', `decode clipboard ${body.kind} gagal: ${e.message}`, { hint: body.kind === 'figma' ? FIGMA_HINT : body.kind === 'lakar' ? LAKAR_HINT : PEN_HINT });
      throw e;
    }
  }
  if ((body.kind ?? 'svg') === 'svg') {
    let imported;
    try {
      imported = importSvg(body.content, body.name !== undefined ? { name: body.name } : {});
    } catch (e) {
      if (e instanceof SvgImportError) throw new LakarError('SCHEMA_INVALID', e.message, { hint: SVG_HINT });
      throw e;
    }
    assertLayerCount('SVG', imported.paths);
    return { node: imported.node, report: { kind: 'svg', paths: imported.paths, kept: imported.kept, dropped: imported.dropped }, assets: [] };
  }
  if (!opts.html) {
    throw new LakarError('RENDER_FAILED', 'paste HTML butuh Chromium daemon, yang tidak tersedia di daemon ini', {
      hint: 'jalankan lakard dengan browser render (scripts/install-browser.sh atau LAKAR_BROWSER_CHANNEL); paste SVG tetap bisa',
      retryable: false,
    });
  }
  // Pra-cek tanpa kunci sebelum render Chromium (mahal): dokumen dan parent salah gagal cepat dengan error yang sama.
  // Lebar viewport dari parent ter-resolve (token padding/lebar menjadi angka). Parent divalidasi ulang di bawah kunci.
  const current = opts.docs.get(slug) ?? opts.rooms?.doc(slug) ?? (await opts.store.read(slug));
  pasteParent(current, slug, body.parentId, onMissing);
  const resolvedParent = locateNode(resolveDocument(current!), body.parentId)?.node as unknown as ParentLike | undefined;
  const width = Math.round(body.width ?? htmlViewportWidth(resolvedParent));
  const snap = await opts.html.snapshotHtml(body.content, { width });
  let imported;
  try {
    imported = importHtml(snap, { ...(body.name !== undefined ? { name: body.name } : {}), fonts: opts.fonts ?? (() => undefined) });
  } catch (e) {
    if (e instanceof HtmlImportError) throw new LakarError('SCHEMA_INVALID', e.message, { hint: HTML_HINT });
    throw e;
  }
  assertLayerCount('HTML', countNodes(imported.node));
  return { node: imported.node, report: imported.report, assets: imported.assets, size: { width: imported.width, height: imported.height } };
}

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Tulis ulang setiap keyframesRef pada node tempelan sesuai peta rename konflik. */
function rewriteKeyframeRefs(v: unknown, map: ReadonlyMap<string, string>): void {
  if (Array.isArray(v)) return v.forEach((x) => rewriteKeyframeRefs(x, map));
  if (!v || typeof v !== 'object') return;
  const o = v as Record<string, unknown>;
  if (typeof o.keyframesRef === 'string' && map.has(o.keyframesRef)) o.keyframesRef = map.get(o.keyframesRef);
  for (const x of Object.values(o)) rewriteKeyframeRefs(x, map);
}

/**
 * Upsert dependensi keyframes v2 dalam commit paste yang sama. Nama sama+definisi identik dipakai bersama;
 * nama sama+definisi beda digeser deterministik ke `<nama>-2`, `-3`, … dan referensi node tempelan ditulis ulang.
 */
export function keyframePasteOps(node: ImportedNode, pasted: Record<string, unknown> | undefined, doc: LakarDocument): DocOp[] {
  if (!pasted || !Object.keys(pasted).length) return [];
  const existing = doc.keyframes ?? {};
  const patch: Record<string, unknown> = {};
  const renamed = new Map<string, string>();
  for (const [name, def] of Object.entries(pasted)) {
    if (existing[name] === undefined) {
      patch[name] = def;
      continue;
    }
    if (sameJson(existing[name], def)) continue;
    let n = 2;
    while (existing[`${name}-${n}`] !== undefined || patch[`${name}-${n}`] !== undefined) n++;
    const target = `${name}-${n}`;
    patch[target] = def;
    renamed.set(name, target);
  }
  if (renamed.size) rewriteKeyframeRefs(node, renamed);
  return Object.keys(patch).length ? [{ op: 'setKeyframes', keyframes: patch }] : [];
}

/**
 * Ikon dokumen yang dipakai node tempelan (v25) dalam commit yang sama: gambar sama dipakai bersama; nama sama dengan
 * gambar beda digeser ke `<nama>-2`, … dan node tempelan ditulis ulang.
 */
function iconPasteOps(node: ImportedNode, pasted: Record<string, unknown> | undefined, doc: LakarDocument): DocOp[] {
  if (!pasted) return [];
  const existing: Record<string, unknown> = doc.icons ?? {};
  const patch: Record<string, unknown> = {};
  const renamed = new Map<string, string>();
  for (const [name, icon] of Object.entries(pasted)) {
    if (existing[name] !== undefined && sameJson(existing[name], icon)) continue;
    let target = name;
    for (let n = 2; existing[target] !== undefined || patch[target] !== undefined; n++) target = `${name}-${n}`;
    patch[target] = icon;
    if (target !== name) renamed.set(name, target);
  }
  const rewrite = (v: unknown): void => {
    if (Array.isArray(v)) return v.forEach(rewrite);
    if (!v || typeof v !== 'object') return;
    const o = v as Record<string, unknown>;
    if (o.lib === CUSTOM_ICON_LIB && typeof o.icon === 'string' && renamed.has(o.icon)) o.icon = renamed.get(o.icon);
    for (const x of Object.values(o)) rewrite(x);
  };
  if (renamed.size) rewrite(node);
  return Object.keys(patch).length ? [{ op: 'setIcons', icons: patch }] : [];
}

/** Fonts copied along with layers, as far as they are valid and their files are stored here. */
async function knownFonts(pasted: Record<string, unknown>, dataDir: string | undefined): Promise<Record<string, DocumentFont>> {
  const out: Record<string, DocumentFont> = {};
  for (const [name, v] of Object.entries(pasted).slice(0, DOCUMENT_FONTS_MAX)) {
    const font = DocumentFonts.safeParse({ [name]: v }).data?.[name];
    if (!font || !dataDir) continue;
    const files = await Promise.all(font.faces.map((f) => readAsset(dataDir, f.assetId)));
    if (files.every(Boolean)) out[name] = font;
  }
  return out;
}

/** Ukuran papan pembungkus bila importer tidak punya ukuran sama sekali (mis. teks hug tanpa anak terukur). */
const PASTE_SHELL_WIDTH = 400;
const PASTE_SHELL_HEIGHT = 300;
/** Board pembungkus paste transparan: ukuran/posisi top-level tanpa menambah latar putih ke konten. */
const PASTE_SHELL_FILL = { type: 'solid', color: '#00000000' };
const SHELL_CONTENT_REF = 'paste-content';

/** Padding angka [atas,kanan,bawah,kiri]; token/ukuran non-angka dihitung 0 karena tidak bisa di-resolve di sini. */
function paddingNumbers(p: unknown): [number, number, number, number] {
  const n = (v: unknown) => (fin(v) ? v : 0);
  if (Array.isArray(p)) return p.length === 2 ? [n(p[0]), n(p[1]), n(p[0]), n(p[1])] : [n(p[0]), n(p[1]), n(p[2]), n(p[3])];
  const v = n(p);
  return [v, v, v, v];
}

/**
 * Rentang anak dalam koordinat lokal node, dipakai hanya bila ukuran akar hug/tidak diketahui. Layout row/column
 * dijumlahkan per sumbu utama (perkiraan tanpa wrap/teks max-content); layout none memakai bbox x/y absolut.
 */
function childExtent(node: ImportedNode): { width?: number; height?: number } {
  let width = fin(node.width) ? node.width : undefined;
  let height = fin(node.height) ? node.height : undefined;
  const kids = node.children ?? [];
  const extents = kids.map((c) => childExtent(c));
  const layout = node.layout ?? 'none';
  if ((layout === 'row' || layout === 'column') && kids.length) {
    const [pt, pr, pb, pl] = paddingNumbers(node.padding);
    const gap = fin(node.gap) ? node.gap : 0;
    const main = extents.reduce((a, e) => a + (layout === 'row' ? (e.width ?? 0) : (e.height ?? 0)), 0) + gap * (kids.length - 1);
    const cross = Math.max(0, ...extents.map((e) => (layout === 'row' ? (e.height ?? 0) : (e.width ?? 0))));
    if (layout === 'row') {
      if (extents.every((e) => e.width !== undefined)) width = Math.max(width ?? 0, main + pl + pr);
      if (extents.some((e) => e.height !== undefined)) height = Math.max(height ?? 0, cross + pt + pb);
    } else {
      if (extents.some((e) => e.width !== undefined)) width = Math.max(width ?? 0, cross + pl + pr);
      if (extents.every((e) => e.height !== undefined)) height = Math.max(height ?? 0, main + pt + pb);
    }
  }
  for (const [i, c] of kids.entries()) {
    const e = extents[i]!;
    const x = fin(c.x) ? c.x : 0;
    const y = fin(c.y) ? c.y : 0;
    if (e.width !== undefined) width = Math.max(width ?? 0, x + e.width);
    if (e.height !== undefined) height = Math.max(height ?? 0, y + e.height);
  }
  return { ...(width !== undefined ? { width } : {}), ...(height !== undefined ? { height } : {}) };
}

function shellSize(node: ImportedNode, importedSize?: { width: number; height: number }): { width: number; height: number } {
  const extent = childExtent(node);
  const dim = (own: unknown, imported: number | undefined, estimated: number | undefined, fallback: number) =>
    Math.max(1, Math.round(fin(own) ? own : (imported ?? estimated ?? fallback)));
  return {
    width: dim(node.width, importedSize?.width, extent.width, PASTE_SHELL_WIDTH),
    height: dim(node.height, importedSize?.height, extent.height, PASTE_SHELL_HEIGHT),
  };
}

/** Posisi otomatis board baru: kanan board terakhir, digeser sampai tidak menumpuk; halaman kosong mulai di 0,0. */
function shellAutoPosition(doc: LakarDocument, pageId: string, width: number, height: number): { x: number; y: number } {
  const page = doc.pages.find((p) => p.id === pageId)!;
  // Hanya board yang dihitung: node bebas (v20) tidak menggeser board baru.
  const boards = page.children.filter((c): c is AnyNode & { type: 'board' } => c.type === 'board');
  const last = boards.at(-1);
  if (!last) return { x: 0, y: 0 };
  let x = last.x + last.width + BOARD_PASTE_GAP;
  const y = last.y;
  const overlaps = (b: { x: number; y: number; width: number; height: unknown }) =>
    x < b.x + b.width && b.x < x + width && (!fin(b.height) || (y < b.y + b.height && b.y < y + height));
  for (let k = 0; k <= boards.length; k++) {
    const hit = boards.find(overlaps);
    if (!hit) break;
    x = hit.x + hit.width + BOARD_PASTE_GAP;
  }
  return { x, y };
}

type PasteAt = { x?: number; y?: number; center?: boolean };

/**
 * Pembungkus multi-akar lintas alat membawa x/y kanvas sumber. Untuk board baru, bbox dinormalisasi ke (0,0)
 * dengan geometri relatif utuh — sama seperti artinya "paste di titik ini" di Figma/pen.dev. Wrapper layout flow
 * tidak dinormalisasi karena x/y bukan sistem posisinya.
 */
function normalizeMultiRootChildren(node: ImportedNode): void {
  if ((node.layout ?? 'none') !== 'none') return;
  const kids = node.children ?? [];
  if (!kids.length) return;
  const xs = kids.map((k) => (fin(k.x) ? k.x : 0));
  const ys = kids.map((k) => (fin(k.y) ? k.y : 0));
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  if (!minX && !minY) return;
  for (const k of kids) {
    k.x = Math.round((fin(k.x) ? k.x : 0) - minX);
    k.y = Math.round((fin(k.y) ? k.y : 0) - minY);
  }
}


function shellBoardInput(body: PasteBody, imported: Imported, doc: LakarDocument, pageId: string, at: PasteAt, sizeOverride?: { width: number; height: number }): Record<string, unknown> {
  const size = sizeOverride ?? shellSize(imported.node, imported.size);
  const auto = shellAutoPosition(doc, pageId, size.width, size.height);
  const x = at.x ?? auto.x;
  const y = at.y ?? auto.y;
  const name = typeof imported.node.name === 'string' && imported.node.name.trim() ? imported.node.name : body.kind === 'image' ? 'Pasted image' : 'Pasted layers';
  return {
    type: 'board',
    name,
    screen: 'app',
    fills: [PASTE_SHELL_FILL],
    width: size.width,
    height: size.height,
    x: Math.round(x - (at.center ? size.width / 2 : 0)),
    y: Math.round(y - (at.center ? size.height / 2 : 0)),
  };
}

/** Akar paste di dalam board pembungkus selalu absolut di 0,0; koordinat sumber/titik paste dipegang board. */
function placeShellRoot(root: Record<string, unknown>): void {
  root.position = 'absolute';
  root.x = 0;
  root.y = 0;
}

/** Op `add` berantai untuk satu pohon impor ke dalam board pembungkus yang sudah memakai ref `paste`. */
function appendShellTreeOps(ops: DocOp[], node: ImportedNode): void {
  const { children = [], ...rest } = node;
  const root: Record<string, unknown> = { ...rest };
  placeShellRoot(root);
  ops.push({ op: 'add', parentId: `@${ROOT_REF}`, node: root, ref: SHELL_CONTENT_REF });
  let seq = 0;
  const walk = (kids: readonly ImportedNode[], parentRef: string) => {
    for (const c of kids) {
      const { children: sub, ...child } = c;
      if (sub?.length) {
        const ref = `${SHELL_CONTENT_REF}-${++seq}`;
        ops.push({ op: 'add', parentId: `@${parentRef}`, node: { ...child }, ref });
        walk(sub, ref);
      } else ops.push({ op: 'add', parentId: `@${parentRef}`, node: { ...child } });
    }
  };
  walk(children, SHELL_CONTENT_REF);
}

/** Paste non-Lakar ke halaman: board pembungkus baru (ref `paste`) berisi pohon impor pada 0,0. */
function shellPasteOps(body: PasteBody, imported: Imported, parent: ParentLike, doc: LakarDocument, at: PasteAt): DocOp[] {
  const board = shellBoardInput(body, imported, doc, parent.id, at);
  const ops: DocOp[] = [{ op: 'add', parentId: parent.id, node: board, ref: ROOT_REF }];
  appendShellTreeOps(ops, imported.node);
  return ops;
}

/**
 * Raster di halaman menjadi board yang langsung berisi image fill. Ini sah tanpa perubahan skema karena board memang
 * punya `fills`; importer raster hanya mengeluarkan name/width/height/fills, jadi proyeksi rect→board tidak membuang
 * properti. Format lain tidak digeneralisasi: frame/shape/text membawa properti typed yang tidak dimiliki board.
 */
function imageBoardInput(node: ImportedNode, x: number, y: number): Record<string, unknown> {
  return {
    type: 'board',
    name: node.name,
    screen: 'app',
    fills: node.fills,
    width: node.width,
    height: node.height,
    x: Math.round(x),
    y: Math.round(y),
  };
}

/** Paste raster ke halaman: tiap image adalah board top-level independen; cascade/grup sama seperti wrapper lama. */
function imagePagePasteOps(imported: Imported, parent: ParentLike, doc: LakarDocument, at: PasteAt): DocOp[] {
  const nodes = imported.nodes ?? [imported.node];
  const size = imported.size ?? {
    width: Math.max(1, ...nodes.map((n, i) => (fin(n.width) ? n.width : 0) + i * IMAGE_PASTE_OFFSET)),
    height: Math.max(1, ...nodes.map((n, i) => (fin(n.height) ? n.height : 0) + i * IMAGE_PASTE_OFFSET)),
  };
  const auto = shellAutoPosition(doc, parent.id, size.width, size.height);
  const x = (at.x ?? auto.x) - (at.center ? size.width / 2 : 0);
  const y = (at.y ?? auto.y) - (at.center ? size.height / 2 : 0);
  return nodes.map((node, i): DocOp => ({
    op: 'add',
    parentId: parent.id,
    node: imageBoardInput(node, x + i * IMAGE_PASTE_OFFSET, y + i * IMAGE_PASTE_OFFSET),
    ...(i === 0 ? { ref: ROOT_REF } : {}),
  }));
}

function imagePasteOps(nodes: readonly ImportedNode[], parent: ParentLike, at: { x?: number; y?: number; center?: boolean }, size: { width: number; height: number }): DocOp[] {
  const absolute = parent.type === 'board' || (parent.type === 'frame' && (parent.layout ?? 'none') === 'none');
  return nodes.map((node, i) => {
    const { children: _children, ...rest } = node;
    const root: Record<string, unknown> = { ...rest };
    if (absolute) {
      const place = (a: number | undefined, parentSize: unknown, group: number) =>
        a !== undefined ? (at.center ? Math.round(a - group / 2) : a) : typeof parentSize === 'number' ? Math.round((parentSize - group) / 2) : 0;
      root.position = 'absolute';
      root.x = place(at.x, parent.width, size.width) + i * IMAGE_PASTE_OFFSET;
      root.y = place(at.y, parent.height, size.height) + i * IMAGE_PASTE_OFFSET;
    } else {
      delete root.position;
      delete root.x;
      delete root.y;
      delete root.constraints;
    }
    return { op: 'add', parentId: parent.id, node: root, ...(i === 0 ? { ref: ROOT_REF } : {}) } as DocOp;
  });
}

/**
 * Op paste sesuai jenis: clipboard internal Lakar → satu `insert` subtree ber-ID baru (`rootId` = akar; ref `paste`
 * disintesis untuk respons); selain itu `add` berantai dari importer (ID dibuat op, `rootId` dari ref `paste`).
 */
function buildPasteOps(body: PasteBody, imported: Imported, parent: ParentLike, doc: LakarDocument): Built {
  const at = { ...(body.x !== undefined ? { x: body.x } : {}), ...(body.y !== undefined ? { y: body.y } : {}), ...(body.center ? { center: true } : {}) };
  if (parent.type === 'page' && imported.multiRoot) normalizeMultiRootChildren(imported.node);
  if (body.kind === 'lakar') {
    const deps = [...fontOps(imported.node, imported.fonts, doc), ...keyframePasteOps(imported.node, imported.keyframes, doc), ...iconPasteOps(imported.node, imported.icons, doc)];
    // Layer non-board ke halaman menjadi node bebas (v20, paritas Figma) lewat `lakarPasteOps`, bukan board pembungkus.
    const pasted = lakarPasteOps(imported.node, parent, doc, at);
    return { ops: [...deps, ...pasted.ops], rootId: pasted.rootId };
  }
  // Capture bisa ribuan layer: satu op `insert` ber-ID final, seperti clipboard Lakar. Halaman penuh selalu board baru.
  if (body.kind === 'capture') {
    const fonts = [...fontOps(imported.node, imported.fonts, doc), ...(imported.still ? fontOps(imported.still, imported.fonts, doc) : [])];
    const keyframes = keyframePasteOps(imported.node, imported.keyframes, doc);
    const pasted = lakarPasteOps(imported.still ?? imported.node, parent, doc, at, imported.size);
    const second = imported.still && besideOps(imported.node, pasted.ops.at(-1)!, parent, doc, imported.size);
    const report = imported.report;
    const live = report.kind === 'html' && report.live ? renameLive(report.live, imported.node, ((second?.ops ?? pasted.ops).at(-1) as unknown as { node: AnyNode }).node) : undefined;
    return { ...pasted, ops: [...fonts, ...keyframes, ...pasted.ops, ...(second?.ops ?? [])], ...(second ? { playableId: second.rootId } : {}), ...(live ? { live } : {}) };
  }
  // Lebih besar dari batas op per commit: satu `insert`, selain itu `add` berantai seperti biasa.
  if (body.kind !== 'image' && countNodes(imported.node) >= OPS_MAX) {
    if (parent.type !== 'page') return lakarPasteOps(imported.node, parent, doc, at, imported.size);
    const { op, boardId } = boardInsertOp(shellBoardInput(body, imported, doc, parent.id, at), imported.node, parent.id, doc);
    return { ops: [op], rootId: boardId };
  }
  if (parent.type === 'page') {
    if (body.kind === 'image') return { ops: imagePagePasteOps(imported, parent, doc, at) };
    return { ops: shellPasteOps(body, imported, parent, doc, at) };
  }
  if (body.kind === 'image') return { ops: imagePasteOps(imported.nodes ?? [imported.node], parent, at, imported.size ?? { width: 0, height: 0 }) };
  return { ops: pasteOps(imported.node, parent, at, imported.size) };
}

type Built = { ops: DocOp[]; rootId?: string; /** Capture with both versions: the playable one. */ playableId?: string; live?: LiveReport[] };

/** The playable version of a capture, right of the still one that `first` inserts. */
function besideOps(node: ImportedNode, first: DocOp, parent: ParentLike, doc: LakarDocument, size?: { width: number; height: number }): { ops: DocOp[]; rootId: string } {
  const made = lakarPasteOps(node, parent, doc, {}, size);
  const from = first as unknown as { node: { x?: unknown; y?: unknown; width?: unknown }; index?: number };
  const op = made.ops.at(-1) as unknown as { node: Record<string, unknown>; index?: number };
  if (fin(from.node.x) && fin(from.node.y)) Object.assign(op.node, { x: from.node.x + (fin(from.node.width) ? from.node.width : (size?.width ?? 0)) + PAIR_GAP, y: from.node.y });
  if (from.index !== undefined) op.index = from.index + 1;
  return made;
}

/** What a paste adds to the answer when it carried motion. */
const motionAnswer = (built: Built, imported: Imported) => ({
  report: built.live ? ({ ...imported.report, live: built.live } as PasteReport) : imported.report,
  ...(built.playableId ? { playableBoardId: built.playableId } : {}),
});

/** Impor + commit di bawah kunci slug. Dokumen belum dimuat → dibaca dari disk (seperti route ops). */
async function commitPaste(opts: PasteRoutesOptions, slug: string, body: PasteBody, actor: Actor, onMissing: () => LakarError) {
  const imported = await importContent(opts, slug, body, onMissing);
  const description =
    body.description ??
    (body.kind === 'figma' ? PASTE_FIGMA_DESCRIPTION : body.kind === 'pen' || body.kind === 'lakar' ? PASTE_LAKAR_DESCRIPTION : body.kind === 'image' ? PASTE_IMAGE_DESCRIPTION : body.kind === 'capture' ? PASTE_CAPTURE_DESCRIPTION : (body.kind ?? 'svg') === 'html' ? PASTE_HTML_DESCRIPTION : PASTE_DEFAULT_DESCRIPTION);
  // Slug room: ops hasil import di-commit ke sequencer; refs/created/inverse dari ack broadcast.
  const room = opts.rooms?.get(slug);
  if (room) {
    const current = opts.rooms?.doc(slug);
    const parent = pasteParent(current, slug, body.parentId, onMissing);
    const built = buildPasteOps(body, imported, parent, current!);
    const { ops, rootId } = built;
    if (imported.assets.length || imported.fontFiles?.length) {
      if (!opts.dataDir) throw new LakarError('RENDER_FAILED', 'store aset tidak tersedia untuk gambar HTML', { hint: 'jalankan lakard dengan dataDir', retryable: false });
      for (const a of imported.assets) await writeAsset(opts.dataDir, a.bytes);
      for (const f of imported.fontFiles ?? []) await writeFontAsset(opts.dataDir, f.bytes);
    }
    const r = await room.client.commitOps(ops, description);
    const boards = touchedRoots(resolveDocument(current!), resolveDocument(r.doc));
    const refs = rootId ? { ...r.refs, [ROOT_REF]: rootId } : r.refs;
    return { doc: r.doc, created: r.created, inverse: r.inverse, refs, nodeId: refs[ROOT_REF]!, boards, ...motionAnswer(built, imported), ...(imported.page ? { page: imported.page } : {}) };
  }
  return opts.docLocks.run(slug, async () => {
    const current = opts.docs.get(slug) ?? (await opts.store.read(slug));
    const parent = pasteParent(current, slug, body.parentId, onMissing);
    const built = buildPasteOps(body, imported, parent, current!);
    const { ops, rootId } = built;
    // Aset gambar (content-addressed) ditulis sebelum transaksi; bila commit gagal, aset yatim tidak merusak apa pun.
    if (imported.assets.length || imported.fontFiles?.length) {
      if (!opts.dataDir) throw new LakarError('RENDER_FAILED', 'store aset tidak tersedia untuk gambar HTML', { hint: 'jalankan lakard dengan dataDir', retryable: false });
      for (const a of imported.assets) await writeAsset(opts.dataDir, a.bytes);
      for (const f of imported.fontFiles ?? []) await writeFontAsset(opts.dataDir, f.bytes);
    }
    const committed = await transact(current!, { sessionId: actor.sessionId, description }, (tx) => applyOps(tx, ops));
    const entry = committed.entry!;
    const boards = touchedRoots(resolveDocument(current!), resolveDocument(committed.doc));
    await opts.store.commit(slug, committed.doc, { ...entry, ...authorOf(actor) });
    opts.docs.set(slug, committed.doc);
    // Hook tulis agen tunggal (undo + dasar visual_diff), spec-agent-visual-diff X1.
    if (actor.session) opts.agentSteps?.onAgentWrite(actor.session, committed.doc.id, current!.rev, committed.doc.rev, committed.inverse, description);
    const refs = rootId ? { ...committed.value.refs, [ROOT_REF]: rootId } : committed.value.refs;
    return { doc: committed.doc, created: committed.created, inverse: committed.inverse, refs, nodeId: refs[ROOT_REF]!, boards, ...motionAnswer(built, imported), ...(imported.page ? { page: imported.page } : {}) };
  });
}

export function registerPasteRoutes(app: FastifyInstance, opts: PasteRoutesOptions): void {
  app.post<{ Params: { slug: string } }>('/viewer/docs/:slug/paste', { bodyLimit: PASTE_BODY_LIMIT }, async (req, reply) => {
    const { slug } = req.params;
    if (!SLUG_PATTERN.test(slug)) {
      throw new LakarError('SCHEMA_INVALID', `slug tidak valid: ${JSON.stringify(slug)}`, {
        hint: `slug harus cocok pola ${SLUG_PATTERN.source} (huruf kecil, angka, tanda hubung; maks 64)`,
      });
    }
    const body = parsePasteBody(req.body);
    const r = await commitPaste(opts, slug, body, { sessionId: VIEWER_CLIENT, client: VIEWER_CLIENT }, () =>
      new LakarError('NOT_FOUND', `dokumen ${slug} tidak ada`, { hint: 'pakai slug dari GET /viewer/docs' }),
    );
    const origin = originOf(req.headers);
    opts.activity?.change({ kind: 'edit', slug, rev: r.doc.rev, boards: r.boards, ...(origin ? { origin } : {}) });
    return reply.code(200).send({ ok: true, data: { slug, rev: r.doc.rev, created: r.created, inverse: r.inverse, refs: r.refs, nodeId: r.nodeId, ...(r.playableBoardId ? { playableBoardId: r.playableBoardId } : {}), report: r.report, ...('page' in r && r.page ? { page: r.page } : {}) } });
  });

  app.post('/viewer/paste', { bodyLimit: PASTE_BODY_LIMIT }, async (req, reply) => {
    const session = opts.sessions.require(req.headers[SESSION_HEADER]);
    const noDoc = () => new LakarError('NO_ACTIVE_DOC', 'sesi ini belum punya dokumen aktif', { hint: NO_ACTIVE_DOC_HINT });
    const slug = session.activeSlug;
    if (!slug) throw noDoc();
    const body = parsePasteBody(req.body);
    const r = await commitPaste(opts, slug, body, { sessionId: session.id, ...authorOf(session), session }, noDoc);
    return reply.code(200).send({
      ok: true,
      data: {
        docId: r.doc.id,
        slug,
        rev: r.doc.rev,
        ...agentCreated(r.created),
        nodeId: r.nodeId,
        ...(r.playableBoardId ? { playableBoardId: r.playableBoardId } : {}),
        boards: r.boards,
        report: r.report,
        // Target tulis (spec-agent-open-doc), sama dengan execute.
        target: { slug, name: slug, boardIds: r.doc.pages.flatMap((p) => p.children.filter((b) => b.type === 'board').map((b) => b.id)) },
      },
    });
  });
}
