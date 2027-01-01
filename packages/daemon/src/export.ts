// Export PNG dari aplikasi (aplikasi 2): `POST /viewer/docs/:slug/export` {boardId, scale} → byte PNG mentah
// sebagai lampiran. Merender lewat RenderPort yang sama dengan `/export`, tanpa sesi dan tanpa menulis ke disk
// (`<dataDir>/exports` tetap milik route `/export` lama).
// Unduhan browser (spec-viewer-export-download): `POST /viewer/docs/:slug/export-download` {boardId, nodeId?, name?,
// exports:[{scale,format,suffix}]} merender semua baris dan mengembalikan satu lampiran — berkas tunggal (ekstensi
// asli) atau .zip store untuk multi. Tidak menulis ke disk; panel Export browser memakainya (kolom Folder hilang).
// Screenshot versi lama (aplikasi 3): `POST /viewer/docs/:slug/revs/:rev/screenshot` {boardId} merender snapshot
// tanpa menyimpannya ke salinan memori; bentuk respons sama dengan `/screenshot`.
import type { FastifyInstance } from 'fastify';
import type { IconCatalogPort, RenderPort } from '@lakar/ports';
import { iconRefs, vectorToSvg } from '@lakar/render';
import { homedir } from 'node:os';
import { stat, writeFile } from 'node:fs/promises';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { ANIMATION_PRESETS, LakarError, SLUG_PATTERN, findBoard, findRoot, pageBoards, resolveDocument, type IconGlyph, type LakarDocument, type ResolvedDocument } from '@lakar/schema';
import { z } from 'zod';
import { notFound } from './errors.js';
import { boardLike } from './free-nodes.js';
import { locateNode } from './inspect.js';
import { readPngSize } from './png.js';
import { parseRevParam, readRevision, slugify } from './files.js';
import type { DocStore } from './store.js';
import { peekDocument } from './viewer.js';
import { zipFiles, type ZipEntry } from './zip.js';
import { EXPORT_DEADLINE_DEFAULT_MS } from './config.js';
import { VideoTimingShape, videoSettings } from './video.js';
import { OutOfTimeError, createDeadline } from './deadline.js';

const ExportBody = z
  .object({ boardId: z.string().min(1), scale: z.union([z.literal(1), z.literal(2)]), nodeId: z.string().min(1).optional() })
  .strict();
const RevShotBody = z.object({ boardId: z.string().min(1) }).strict();
const ExportFileBody = z
  .object({
    boardId: z.string().min(1),
    nodeId: z.string().min(1).optional(),
    scale: z.union([z.literal(1), z.literal(2)]),
    format: z.enum(['png', 'svg', 'mp4', 'webm']),
    ...VideoTimingShape,
    dir: z.string().min(1),
    name: z.string().min(1),
  })
  .strict();
const ExportDownloadBody = z
  .object({
    boardId: z.string().min(1),
    nodeId: z.string().min(1).optional(),
    /** Dasar nama file unduhan (dibersihkan); kosong → nama node/board target. */
    name: z.string().min(1).max(200).optional(),
    exports: z
      .array(
        z
          .object({ scale: z.union([z.literal(1), z.literal(2)]), format: z.enum(['png', 'svg', 'mp4', 'webm']), suffix: z.string().max(40).default(''), ...VideoTimingShape })
          .strict(),
      )
      .min(1)
      .max(32),
  })
  .strict();
const EXPORT_HINT = 'kirim {boardId, scale}: boardId dari dokumen, scale 1 atau 2; nodeId opsional = node di dalam board itu';
const EXPORT_FILE_HINT =
  'kirim {boardId, scale, format, dir, name}: format png|svg|mp4|webm; dir absolut (atau ~) ke folder tujuan; name tanpa ekstensi/separator';
const EXPORT_DOWNLOAD_HINT = 'kirim {boardId, exports:[{scale,format,suffix}]}: scale 1|2, format png|svg|mp4|webm; nodeId + name opsional';

export type ExportRoutesOptions = {
  docs: Map<string, LakarDocument>;
  store: DocStore;
  render: RenderPort<ResolvedDocument>;
  icons: IconCatalogPort<string, IconGlyph>;
  /** Room `@lakar/sync` yang digabung: slug room mengekspor replika (tanpa snapshot revisi). */
  rooms?: { doc(slug: string): LakarDocument | undefined; has(slug: string): boolean };
  /** Anggaran waktu batch export-download (default 25 detik). */
  exportDeadlineMs?: number;
};

/** Baris batch yang tidak sempat dirender; index menunjuk posisi input agar duplikat preset tetap dapat dipetakan. */
export type UnfinishedExportRow = { index: number; scale: 1 | 2; format: 'png' | 'svg' | 'mp4' | 'webm'; suffix: string };
export const EXPORT_OUT_OF_TIME_HEADER = 'x-lakar-export-out-of-time';
export const EXPORT_UNFINISHED_HEADER = 'x-lakar-export-unfinished';

/** JSON baris sisa di- percent-encode agar nilai header tetap ASCII walau suffix unicode. */
export function encodeUnfinishedRows(rows: readonly UnfinishedExportRow[]): string {
  return encodeURIComponent(JSON.stringify(rows));
}

/** Nama file unduhan `<slug>-<board-name>@<scale>x.png`; nama board di-slugify (kosong → id board). */
export function exportFileName(slug: string, board: { id: string; name: string }, scale: 1 | 2): string {
  const name = slugify(board.name) || slugify(board.id) || 'board';
  return `${slug}-${name}@${scale}x.png`;
}

/**
 * Nama berkas yang aman untuk unduhan/entri zip (spec-viewer-export-download): pemisah path,
 * karakter ilegal Windows, dan karakter kontrol diganti `-`; titik dan spasi di tepi dibuang;
 * sisanya (termasuk unicode) dipertahankan. Kosong → ''.
 */
export function safeFileName(name: string): string {
  const clean = name
    .replace(/[\\/:*?"<>|\p{Cc}\p{Cf}]+/gu, '-')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .slice(0, 120)
    // Slice bisa membelah pasangan surrogate → high-surrogate yatim di ujung dibuang (encodeURIComponent melempar padanya).
    .replace(/[\uD800-\uDBFF]$/, '')
    .replace(/[.\s]+$/, '');
  return clean;
}

/** Header `content-disposition` lampiran: `filename=` ASCII aman; non-ASCII lewat `filename*` (RFC 5987). */
export function contentDisposition(filename: string): string {
  const ascii = /^[\x20-\x7e]*$/.test(filename) ? filename : filename.replace(/[^\x20-\x7e]/g, '?');
  const quoted = `attachment; filename="${ascii.replace(/"/g, "'")}"`;
  return ascii === filename ? quoted : `${quoted}; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

/**
 * Akar halaman target export (`boardId` wire lama): board, atau node bebas v20. `scan` adalah bentuk
 * board-like HANYA untuk penelusur ikon/glyph; render dan identitas target tetap memakai `root` asli.
 */
function exportPageRoot(doc: ResolvedDocument, boardId: string, slug: string) {
  const hit = findRoot(doc, boardId);
  if (!hit) throw notFound(`board ${boardId} tidak ada di dokumen ${slug}`, 'pilih board lain');
  return { root: hit.root, scan: boardLike(hit.root) };
}

export function registerExportRoutes(app: FastifyInstance, { docs, store, render, icons, rooms, exportDeadlineMs = EXPORT_DEADLINE_DEFAULT_MS }: ExportRoutesOptions): void {
  app.post<{ Params: { slug: string } }>('/viewer/docs/:slug/export', async (req, reply) => {
    const { slug } = req.params;
    if (!SLUG_PATTERN.test(slug)) {
      throw new LakarError('SCHEMA_INVALID', `slug tidak valid: ${JSON.stringify(slug)}`, { hint: `slug harus cocok pola ${SLUG_PATTERN.source}` });
    }
    const r = ExportBody.safeParse(req.body);
    if (!r.success) {
      throw new LakarError('SCHEMA_INVALID', r.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '), { hint: EXPORT_HINT });
    }
    const { boardId, scale, nodeId } = r.data;
    const stored = docs.get(slug) ?? rooms?.doc(slug) ?? (await peekDocument(store, slug));
    if (!stored) throw notFound(`dokumen ${slug} tidak ada`, 'pakai slug dari GET /viewer/docs');
    const doc = resolveDocument(stored);
    const { root, scan } = exportPageRoot(doc, boardId, slug);
    // Copy as PNG (story 8.7): nodeId opsional = satu node tersimpan di dalam akar halaman itu (locateNode di dokumen
    // tersimpan hanya me-resolve id tersimpan, bukan alamat komposit `a/b` isi instance). Node akar lain → 404.
    const hit = nodeId === undefined ? undefined : locateNode(stored, nodeId);
    if (nodeId !== undefined && (!hit || hit.board.id !== root.id)) {
      throw notFound(`node ${nodeId} tidak ada di board ${boardId} dokumen ${slug}`, 'pilih node di dalam board itu');
    }
    // AD-9: ikon yang tidak dikenal katalog → ICON_UNKNOWN sebelum render.
    for (const ref of iconRefs(scan)) icons.canonical(ref.lib, ref.icon);
    const png = await render.screenshot(doc, root.id, { scale, ...(hit && hit.node.id !== root.id ? { nodeId: hit.node.id } : {}) });
    return reply
      .code(200)
      .header('content-type', 'image/png')
      .header('content-disposition', `attachment; filename="${exportFileName(slug, hit?.node ?? root, scale)}"`)
      .header('cache-control', 'no-store')
      .send(Buffer.from(png));
  });

  app.post<{ Params: { slug: string; rev: string } }>('/viewer/docs/:slug/revs/:rev/screenshot', async (req, reply) => {
    const { slug } = req.params;
    if (!SLUG_PATTERN.test(slug)) {
      throw new LakarError('SCHEMA_INVALID', `slug tidak valid: ${JSON.stringify(slug)}`, { hint: `slug harus cocok pola ${SLUG_PATTERN.source}` });
    }
    const rev = parseRevParam(req.params.rev);
    if (rooms?.has(slug)) throw notFound(`dokumen room ${slug} tidak punya snapshot revisi`, 'dokumen room tidak menyimpan riwayat lokal');
    const r = RevShotBody.safeParse(req.body);
    if (!r.success) {
      throw new LakarError('SCHEMA_INVALID', r.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '), { hint: 'kirim {boardId} dari dokumen versi itu' });
    }
    const doc = resolveDocument(await readRevision(docs, store, slug, rev));
    const board = findBoard(doc, r.data.boardId);
    if (!board) throw notFound(`board ${r.data.boardId} tidak ada di dokumen ${slug} r${rev}`, 'pilih board dari versi itu');
    for (const ref of iconRefs(board)) icons.canonical(ref.lib, ref.icon);
    const png = await render.screenshot(doc, board.id);
    // Board hug: ukuran = hasil render (PNG skala 1 = px CSS).
    const dims = typeof board.height === 'number' ? { width: board.width, height: board.height } : readPngSize(png);
    return reply.code(200).send({ ok: true, data: { boardId: board.id, ...dims, mimeType: 'image/png', png: Buffer.from(png).toString('base64') } });
  });

  // Screenshot revisi untuk dialog Compare History (spec-design-batch item 3, desain kT7CL/L9M0S6):
  // `GET /viewer/docs/:slug/screenshot?rev=<n>&board=<id>` → PNG mentah (image/png). Tanpa `rev` = dokumen kini; tanpa
  // `board` = board pertama halaman pertama. Revisi tanpa snapshot (dipangkas, atau dokumen room tanpa riwayat lokal)
  // → 404 E_NO_SNAPSHOT; kode lain tetap (dokumen/board tidak ada → NOT_FOUND, parameter salah → SCHEMA_INVALID).
  // Cache per (rev, board) ada di klien viewer (api.ts); respons sendiri no-store (slug bisa dipakai ulang dokumen lain).
  app.get<{ Params: { slug: string }; Querystring: Record<string, unknown> }>('/viewer/docs/:slug/screenshot', async (req, reply) => {
    const { slug } = req.params;
    if (!SLUG_PATTERN.test(slug)) {
      throw new LakarError('SCHEMA_INVALID', `slug tidak valid: ${JSON.stringify(slug)}`, { hint: `slug harus cocok pola ${SLUG_PATTERN.source}` });
    }
    const q = req.query ?? {};
    const revRaw = q.rev;
    const boardRaw = q.board;
    if (revRaw !== undefined && typeof revRaw !== 'string') throw new LakarError('SCHEMA_INVALID', 'rev harus satu nilai', { hint: 'kirim ?rev=<n> sekali' });
    if (boardRaw !== undefined && (typeof boardRaw !== 'string' || !boardRaw)) throw new LakarError('SCHEMA_INVALID', 'board harus id board', { hint: 'kirim ?board=<id> dari dokumen versi itu' });
    const rev = revRaw === undefined ? undefined : parseRevParam(revRaw);
    let stored: LakarDocument | undefined;
    if (rev === undefined) {
      stored = docs.get(slug) ?? rooms?.doc(slug) ?? (await peekDocument(store, slug));
      if (!stored) throw notFound(`dokumen ${slug} tidak ada`, 'pakai slug dari GET /viewer/docs');
    } else {
      const noSnap = () =>
        new LakarError('E_NO_SNAPSHOT', `revisi r${rev} dokumen ${slug} tidak punya snapshot`, { hint: 'revisi ini hanya menyimpan ops; jumlah perubahan tetap berlaku, gambar tidak tersedia' });
      const live = rooms?.has(slug) ? rooms.doc(slug) : undefined;
      if (rooms?.has(slug)) {
        // Room tidak menyimpan snapshot lokal: hanya rev terkini yang punya gambar.
        if (!live || live.rev !== rev) throw noSnap();
        stored = live;
      } else {
        try {
          stored = await readRevision(docs, store, slug, rev);
        } catch (e) {
          // readRevision: dokumen tidak ada → NOT_FOUND (tetap); snapshot tidak ada → E_NO_SNAPSHOT.
          if (e instanceof LakarError && e.code === 'NOT_FOUND' && (docs.has(slug) || (await peekDocument(store, slug)))) throw noSnap();
          throw e;
        }
      }
    }
    const doc = resolveDocument(stored);
    const board = boardRaw === undefined ? doc.pages.flatMap((p) => pageBoards(p))[0] : findBoard(doc, boardRaw);
    if (!board) throw notFound(`board ${String(boardRaw ?? '(pertama)')} tidak ada di dokumen ${slug}${rev !== undefined ? ` r${rev}` : ''}`, 'pilih board dari versi itu');
    for (const ref of iconRefs(board)) icons.canonical(ref.lib, ref.icon);
    const png = await render.screenshot(doc, board.id);
    return reply
      .code(200)
      .header('content-type', 'image/png')
      .header('cache-control', 'no-store')
      .header('x-lakar-board', board.id)
      .header('x-lakar-rev', String(doc.rev))
      .send(Buffer.from(png));
  });

  // Ekspor seleksi ke berkas di disk (seksi Export tab Design, spec-viewer-merged-design-tab): PNG hasil render atau
  // SVG vektor (`vectorToSvg`, AD-14). Daemon menulis langsung (localhost satu pengguna): `dir` absolut/`~`, `name`
  // basename tanpa ekstensi (ekstensi dari `format`); konflik nama → suffix `-1`, `-2`, … Node tak bisa di-SVG-kan
  // (bukan path/frame) → EXPORT_FAILED berhint PNG.
  app.post<{ Params: { slug: string } }>('/viewer/docs/:slug/export-file', async (req, reply) => {
    const { slug } = req.params;
    if (!SLUG_PATTERN.test(slug)) {
      throw new LakarError('SCHEMA_INVALID', `slug tidak valid: ${JSON.stringify(slug)}`, { hint: `slug harus cocok pola ${SLUG_PATTERN.source}` });
    }
    const r = ExportFileBody.safeParse(req.body);
    if (!r.success) {
      throw new LakarError('SCHEMA_INVALID', r.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '), { hint: EXPORT_FILE_HINT });
    }
    const { boardId, nodeId, scale, format, dir, name } = r.data;
    const stored = docs.get(slug) ?? (await peekDocument(store, slug));
    if (!stored) throw notFound(`dokumen ${slug} tidak ada`, 'pakai slug dari GET /viewer/docs');
    const doc = resolveDocument(stored);
    const { root, scan } = exportPageRoot(doc, boardId, slug);
    const hit = nodeId === undefined ? undefined : locateNode(doc, nodeId);
    if (nodeId !== undefined && (!hit || hit.board.id !== root.id)) {
      throw notFound(`node ${nodeId} tidak ada di board ${boardId} dokumen ${slug}`, 'pilih node di dalam board itu');
    }
    const target = hit?.node ?? root;
    // Sanitasi tujuan: dir absolut (≈ diperluas), name basename tanpa ekstensi format.
    if (!isAbsolute(dir) && dir !== '~' && !dir.startsWith('~/')) {
      throw new LakarError('SCHEMA_INVALID', `dir harus path absolut atau ~: ${JSON.stringify(dir)}`, { hint: EXPORT_FILE_HINT });
    }
    if ((format === 'png' || format === 'svg') && (r.data.durationSeconds !== undefined || r.data.fps !== undefined)) {
      throw new LakarError('SCHEMA_INVALID', 'durationSeconds/fps hanya berlaku untuk format video mp4/webm', { hint: EXPORT_FILE_HINT });
    }
    const dirAbs = resolve(dir === '~' ? homedir() : dir.startsWith('~/') ? join(homedir(), dir.slice(2)) : dir);
    if (name !== basename(name) || name === '.' || name === '..' || name.startsWith('.')) {
      throw new LakarError('SCHEMA_INVALID', `name harus nama berkas polos: ${JSON.stringify(name)}`, { hint: EXPORT_FILE_HINT });
    }
    const base = name.replace(new RegExp(`\\.${format}$`, 'i'), '');
    const st = await stat(dirAbs).catch(() => undefined);
    if (!st?.isDirectory()) {
      throw new LakarError('NOT_FOUND', `folder tujuan tidak ada: ${dirAbs}`, { hint: 'buat foldernya dulu atau pilih folder lain' });
    }
    let bytes: Buffer;
    let dropped: { nodeId: string; prop: string }[] = [];
    if (format === 'svg') {
      const ttype = (target as { type?: string }).type;
      if (ttype !== 'path' && ttype !== 'frame' && ttype !== 'board') {
        throw new LakarError('EXPORT_FAILED', `node ${ttype ?? 'ini'} tidak bisa diekspor sebagai SVG`, { hint: 'SVG mendukung path dan frame; pakai format png untuk layer ini' });
      }
      for (const ref of iconRefs(scan)) icons.canonical(ref.lib, ref.icon);
      const out = vectorToSvg(target as Parameters<typeof vectorToSvg>[0], { keyframes: stored.keyframes, presets: ANIMATION_PRESETS });
      bytes = Buffer.from(out.svg, 'utf8');
      dropped = out.dropped;
    } else if (format === 'mp4' || format === 'webm') {
      if (!render.video) throw new LakarError('EXPORT_FAILED', 'renderer tidak mendukung export video', { hint: 'gunakan daemon dengan renderer Chromium WebCodecs', retryable: false });
      const storedHit = nodeId === undefined ? undefined : locateNode(stored, nodeId);
      for (const ref of iconRefs(scan)) icons.canonical(ref.lib, ref.icon);
      const settings = videoSettings({ format, durationSeconds: r.data.durationSeconds, fps: r.data.fps });
      const video = await render.video(doc, root.id, { scale, ...(storedHit && storedHit.node.id !== root.id ? { nodeId: storedHit.node.id } : {}), format, durationSeconds: settings.durationSeconds, fps: settings.fps });
      bytes = Buffer.from(video.data);
    } else {
      const storedHit = nodeId === undefined ? undefined : locateNode(stored, nodeId);
      for (const ref of iconRefs(scan)) icons.canonical(ref.lib, ref.icon);
      const png = await render.screenshot(doc, root.id, { scale, ...(storedHit && storedHit.node.id !== root.id ? { nodeId: storedHit.node.id } : {}) });
      bytes = Buffer.from(png);
    }
    let file = join(dirAbs, `${base}.${format}`);
    for (let i = 1; ; i++) {
      const exists = await stat(file).catch(() => undefined);
      if (!exists) break;
      file = join(dirAbs, `${base}-${i}.${format}`);
    }
    await writeFile(file, bytes);
    return reply.code(200).send({ ok: true, data: { path: file, bytes: bytes.length, dropped: dropped.map((d) => `${d.nodeId}.${d.prop}`) } });
  });

  // Ekspor seleksi sebagai unduhan browser (spec-viewer-export-download): render semua baris preset lalu
  // kembalikan byte — satu berkas langsung (ekstensi asli) untuk satu baris, satu .zip (store, zip.ts)
  // untuk multi. Tidak menulis ke disk (kebalikan /export-file); kelas error `folder tujuan tidak ada`
  // tidak ada di sini. Resolusi dok/board/node dan kode error mengikuti /export-file.
  app.post<{ Params: { slug: string } }>('/viewer/docs/:slug/export-download', async (req, reply) => {
    const { slug } = req.params;
    if (!SLUG_PATTERN.test(slug)) {
      throw new LakarError('SCHEMA_INVALID', `slug tidak valid: ${JSON.stringify(slug)}`, { hint: `slug harus cocok pola ${SLUG_PATTERN.source}` });
    }
    const r = ExportDownloadBody.safeParse(req.body);
    if (!r.success) {
      throw new LakarError('SCHEMA_INVALID', r.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '), { hint: EXPORT_DOWNLOAD_HINT });
    }
    const { boardId, nodeId, name, exports: rows } = r.data;
    const badRow = rows.find((row) => (row.format === 'png' || row.format === 'svg') && (row.durationSeconds !== undefined || row.fps !== undefined));
    if (badRow) {
      throw new LakarError('SCHEMA_INVALID', 'durationSeconds/fps hanya berlaku untuk baris video mp4/webm', { hint: EXPORT_DOWNLOAD_HINT });
    }
    const stored = docs.get(slug) ?? rooms?.doc(slug) ?? (await peekDocument(store, slug));
    if (!stored) throw notFound(`dokumen ${slug} tidak ada`, 'pakai slug dari GET /viewer/docs');
    const doc = resolveDocument(stored);
    const { root, scan } = exportPageRoot(doc, boardId, slug);
    const hit = nodeId === undefined ? undefined : locateNode(doc, nodeId);
    if (nodeId !== undefined && (!hit || hit.board.id !== root.id)) {
      throw notFound(`node ${nodeId} tidak ada di board ${boardId} dokumen ${slug}`, 'pilih node di dalam board itu');
    }
    const target = hit?.node ?? root;
    const base = safeFileName(name ?? (slugify(target.name) || 'export')) || 'export';
    for (const ref of iconRefs(scan)) icons.canonical(ref.lib, ref.icon);
    const used = new Set<string>();
    const files: { name: string; data: Buffer; mime: string }[] = [];
    const deadline = createDeadline(exportDeadlineMs);
    const unfinished: UnfinishedExportRow[] = [];
    const restRows = (from: number) => rows.slice(from).map((row, offset) => ({ index: from + offset, scale: row.scale, format: row.format, suffix: row.suffix }));
    for (const [index, row] of rows.entries()) {
      if (deadline.expired()) {
        unfinished.push(...restRows(index));
        break;
      }
      let bytes: Buffer;
      let mime: string;
      try {
        if (row.format === 'svg') {
          const ttype = (target as { type?: string }).type;
          if (ttype !== 'path' && ttype !== 'frame' && ttype !== 'board') {
            throw new LakarError('EXPORT_FAILED', `node ${ttype ?? 'ini'} tidak bisa diekspor sebagai SVG`, { hint: 'SVG mendukung path dan frame; pakai format png untuk layer ini' });
          }
          bytes = Buffer.from(vectorToSvg(target as Parameters<typeof vectorToSvg>[0], { keyframes: stored.keyframes, presets: ANIMATION_PRESETS }).svg, 'utf8');
          mime = 'image/svg+xml';
        } else if (row.format === 'mp4' || row.format === 'webm') {
          if (!render.video) throw new LakarError('EXPORT_FAILED', 'renderer tidak mendukung export video', { hint: 'gunakan daemon dengan renderer Chromium WebCodecs', retryable: false });
          const storedHit = nodeId === undefined ? undefined : locateNode(stored, nodeId);
          const settings = videoSettings({ format: row.format, durationSeconds: row.durationSeconds, fps: row.fps });
          const abort = new AbortController();
          const work = render.video(doc, root.id, { scale: row.scale, ...(storedHit && storedHit.node.id !== root.id ? { nodeId: storedHit.node.id } : {}), format: row.format, durationSeconds: settings.durationSeconds, fps: settings.fps, signal: abort.signal });
          const out = await deadline.race(work).catch((e: unknown) => {
            if (e instanceof OutOfTimeError) abort.abort();
            throw e;
          });
          bytes = Buffer.from(out.data);
          mime = settings.mime;
        } else {
          const storedHit = nodeId === undefined ? undefined : locateNode(stored, nodeId);
          const png = deadline.race(render.screenshot(doc, root.id, { scale: row.scale, ...(storedHit && storedHit.node.id !== root.id ? { nodeId: storedHit.node.id } : {}) }));
          bytes = Buffer.from(await png);
          mime = 'image/png';
        }
      } catch (e) {
        if (!(e instanceof OutOfTimeError)) throw e;
        unfinished.push({ index, scale: row.scale, format: row.format, suffix: row.suffix }, ...restRows(index + 1));
        break;
      }
      // Nama entri: <base><suffix>.<format>; nama kembar di dalam satu zip diberi -2, -3, …
      const stem = `${base}${safeFileName(row.suffix)}`;
      let fileName = `${stem}.${row.format}`;
      for (let i = 2; used.has(fileName); i++) fileName = `${stem}-${i}.${row.format}`;
      used.add(fileName);
      files.push({ name: fileName, data: bytes, mime });
    }
    const outOfTime = unfinished.length > 0;
    const deadlineHeaders = outOfTime
      ? {
          [EXPORT_OUT_OF_TIME_HEADER]: 'true',
          [EXPORT_UNFINISHED_HEADER]: encodeUnfinishedRows(unfinished),
        }
      : {};
    // Batch parsial selalu zip (meski kosong/satu file) supaya indikator tidak mengubah bentuk berkas tunggal sukses.
    if (!outOfTime && files.length === 1) {
      const f = files[0]!;
      return reply
        .code(200)
        .header('content-type', f.mime)
        .header('content-disposition', contentDisposition(f.name))
        .header('cache-control', 'no-store')
        .send(f.data);
    }
    const entries: ZipEntry[] = files.map((f) => ({ path: f.name, contents: f.data }));
    return reply
      .code(200)
      .header('content-type', 'application/zip')
      .header('content-disposition', contentDisposition(`${base}.zip`))
      .header('cache-control', 'no-store')
      .headers(deadlineHeaders)
      .send(Buffer.from(zipFiles(entries)));
  });
}
