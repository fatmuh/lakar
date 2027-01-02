// PNG export from the app (app 2): `POST /viewer/docs/:slug/export` {boardId, scale} → raw PNG bytes
// as an attachment. Renders through the same RenderPort as `/export`, without a session and without writing to disk
// (`<dataDir>/exports` still belongs to the old `/export` route).
// Browser download (spec-viewer-export-download): `POST /viewer/docs/:slug/export-download` {boardId, nodeId?, name?,
// exports:[{scale,format,suffix}]} renders every row and returns one attachment — a single file (original
// extension) or a stored .zip for several. Nothing written to disk; the browser Export panel uses it (no Folder column).
// Old version screenshot (app 3): `POST /viewer/docs/:slug/revs/:rev/screenshot` {boardId} renders the snapshot
// without keeping it in the memory copy; response shape equals `/screenshot`.
import type { FastifyInstance } from 'fastify';
import type { IconCatalogPort, RenderPort } from '@lakar/ports';
import { iconRefs, vectorToSvg } from '@lakar/render';
import { homedir } from 'node:os';
import { stat, writeFile } from 'node:fs/promises';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { ANIMATION_PRESETS, LakarError, SLUG_PATTERN, findBoard, findRoot, pageBoards, resolveDocument, switchStart, type IconGlyph, type LakarDocument, type ResolvedDocument } from '@lakar/schema';
import { z } from 'zod';
import { assertIconRefs } from './custom-icons.js';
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
    /** Base of the download file name (cleaned); empty → target node/board name. */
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
const EXPORT_HINT = 'send {boardId, scale}: boardId from the document, scale 1 or 2; optional nodeId = a node inside that board';
const EXPORT_FILE_HINT =
  'send {boardId, scale, format, dir, name}: format png|svg|mp4|webm; dir is an absolute (or ~) path to the target folder; name without extension/separator';
const EXPORT_DOWNLOAD_HINT = 'send {boardId, exports:[{scale,format,suffix}]}: scale 1|2, format png|svg|mp4|webm; nodeId + name optional';

export type ExportRoutesOptions = {
  docs: Map<string, LakarDocument>;
  store: DocStore;
  render: RenderPort<ResolvedDocument>;
  icons: IconCatalogPort<string, IconGlyph>;
  /** Joined `@lakar/sync` rooms: a room slug exports the replica (no revision snapshots). */
  rooms?: { doc(slug: string): LakarDocument | undefined; has(slug: string): boolean };
  /** Time budget of an export-download batch (default 25 seconds). */
  exportDeadlineMs?: number;
};

/** Batch rows that did not get rendered; index is the input position so duplicate presets can still be mapped. */
export type UnfinishedExportRow = { index: number; scale: 1 | 2; format: 'png' | 'svg' | 'mp4' | 'webm'; suffix: string };
export const EXPORT_OUT_OF_TIME_HEADER = 'x-lakar-export-out-of-time';
export const EXPORT_UNFINISHED_HEADER = 'x-lakar-export-unfinished';

/** The leftover rows JSON is percent-encoded so the header value stays ASCII even with a unicode suffix. */
export function encodeUnfinishedRows(rows: readonly UnfinishedExportRow[]): string {
  return encodeURIComponent(JSON.stringify(rows));
}

/** Download file name `<slug>-<board-name>@<scale>x.png`; the board name is slugified (empty → board id). */
export function exportFileName(slug: string, board: { id: string; name: string }, scale: 1 | 2): string {
  const name = slugify(board.name) || slugify(board.id) || 'board';
  return `${slug}-${name}@${scale}x.png`;
}

/**
 * File name safe for downloads/zip entries (spec-viewer-export-download): path separators,
 * characters illegal on Windows, and control characters become `-`; edge dots and spaces are dropped;
 * the rest (unicode included) stays. Empty → ''.
 */
export function safeFileName(name: string): string {
  const clean = name
    .replace(/[\\/:*?"<>|\p{Cc}\p{Cf}]+/gu, '-')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .slice(0, 120)
    // A slice can split a surrogate pair → drop the orphan high surrogate at the end (encodeURIComponent throws on it).
    .replace(/[\uD800-\uDBFF]$/, '')
    .replace(/[.\s]+$/, '');
  return clean;
}

/** Attachment `content-disposition` header: safe ASCII `filename=`; non-ASCII via `filename*` (RFC 5987). */
export function contentDisposition(filename: string): string {
  const ascii = /^[\x20-\x7e]*$/.test(filename) ? filename : filename.replace(/[^\x20-\x7e]/g, '?');
  const quoted = `attachment; filename="${ascii.replace(/"/g, "'")}"`;
  return ascii === filename ? quoted : `${quoted}; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

/**
 * Export target page root (old wire `boardId`): a board, or a v20 free node. `scan` is a board-like
 * shape ONLY for the icon/glyph walker; render and target identity still use the real `root`.
 */
function exportPageRoot(doc: ResolvedDocument, boardId: string, slug: string) {
  const hit = findRoot(doc, boardId);
  if (!hit) throw notFound(`board ${boardId} does not exist in document ${slug}`, 'pick another board');
  return { root: hit.root, scan: boardLike(hit.root) };
}

export function registerExportRoutes(app: FastifyInstance, { docs, store, render, icons, rooms, exportDeadlineMs = EXPORT_DEADLINE_DEFAULT_MS }: ExportRoutesOptions): void {
  app.post<{ Params: { slug: string } }>('/viewer/docs/:slug/export', async (req, reply) => {
    const { slug } = req.params;
    if (!SLUG_PATTERN.test(slug)) {
      throw new LakarError('SCHEMA_INVALID', `invalid slug: ${JSON.stringify(slug)}`, { hint: `slug must match the pattern ${SLUG_PATTERN.source}` });
    }
    const r = ExportBody.safeParse(req.body);
    if (!r.success) {
      throw new LakarError('SCHEMA_INVALID', r.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '), { hint: EXPORT_HINT });
    }
    const { boardId, scale, nodeId } = r.data;
    const stored = docs.get(slug) ?? rooms?.doc(slug) ?? (await peekDocument(store, slug));
    if (!stored) throw notFound(`document ${slug} does not exist`, 'use a slug from GET /viewer/docs');
    const doc = resolveDocument(stored);
    const { root, scan } = exportPageRoot(doc, boardId, slug);
    // Copy as PNG (story 8.7): optional nodeId = one stored node inside that page root (locateNode on the stored
    // document only resolves stored ids, not composite `a/b` addresses of instance content). A node of another root → 404.
    const hit = nodeId === undefined ? undefined : locateNode(stored, nodeId);
    if (nodeId !== undefined && (!hit || hit.board.id !== root.id)) {
      throw notFound(`node ${nodeId} does not exist on board ${boardId} of document ${slug}`, 'pick a node inside that board');
    }
    // AD-9: an icon unknown to the catalog → ICON_UNKNOWN before rendering.
    assertIconRefs(icons, doc, iconRefs(scan));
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
      throw new LakarError('SCHEMA_INVALID', `invalid slug: ${JSON.stringify(slug)}`, { hint: `slug must match the pattern ${SLUG_PATTERN.source}` });
    }
    const rev = parseRevParam(req.params.rev);
    if (rooms?.has(slug)) throw notFound(`room document ${slug} has no revision snapshot`, 'room documents keep no local history');
    const r = RevShotBody.safeParse(req.body);
    if (!r.success) {
      throw new LakarError('SCHEMA_INVALID', r.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '), { hint: 'send {boardId} from the document of that version' });
    }
    const doc = resolveDocument(await readRevision(docs, store, slug, rev));
    const board = findBoard(doc, r.data.boardId);
    if (!board) throw notFound(`board ${r.data.boardId} does not exist in document ${slug} r${rev}`, 'pick a board from that version');
    assertIconRefs(icons, doc, iconRefs(board));
    const png = await render.screenshot(doc, board.id);
    // Hug board: size = render result (scale 1 PNG = CSS px).
    const dims = typeof board.height === 'number' ? { width: board.width, height: board.height } : readPngSize(png);
    return reply.code(200).send({ ok: true, data: { boardId: board.id, ...dims, mimeType: 'image/png', png: Buffer.from(png).toString('base64') } });
  });

  // Revision screenshot for the Compare History dialog (spec-design-batch item 3, design kT7CL/L9M0S6):
  // `GET /viewer/docs/:slug/screenshot?rev=<n>&board=<id>` → raw PNG (image/png). No `rev` = current document; no
  // `board` = first board of the first page. A revision without a snapshot (pruned, or a room document without local history)
  // → 404 E_NO_SNAPSHOT; other codes unchanged (missing document/board → NOT_FOUND, bad parameter → SCHEMA_INVALID).
  // Caching per (rev, board) is in the viewer client (api.ts); the response itself is no-store (a slug can be reused by another document).
  app.get<{ Params: { slug: string }; Querystring: Record<string, unknown> }>('/viewer/docs/:slug/screenshot', async (req, reply) => {
    const { slug } = req.params;
    if (!SLUG_PATTERN.test(slug)) {
      throw new LakarError('SCHEMA_INVALID', `invalid slug: ${JSON.stringify(slug)}`, { hint: `slug must match the pattern ${SLUG_PATTERN.source}` });
    }
    const q = req.query ?? {};
    const revRaw = q.rev;
    const boardRaw = q.board;
    if (revRaw !== undefined && typeof revRaw !== 'string') throw new LakarError('SCHEMA_INVALID', 'rev must be a single value', { hint: 'send ?rev=<n> once' });
    if (boardRaw !== undefined && (typeof boardRaw !== 'string' || !boardRaw)) throw new LakarError('SCHEMA_INVALID', 'board must be a board id', { hint: 'send ?board=<id> from the document of that version' });
    const rev = revRaw === undefined ? undefined : parseRevParam(revRaw);
    let stored: LakarDocument | undefined;
    if (rev === undefined) {
      stored = docs.get(slug) ?? rooms?.doc(slug) ?? (await peekDocument(store, slug));
      if (!stored) throw notFound(`document ${slug} does not exist`, 'use a slug from GET /viewer/docs');
    } else {
      const noSnap = () =>
        new LakarError('E_NO_SNAPSHOT', `revision r${rev} of document ${slug} has no snapshot`, { hint: 'this revision only keeps ops; the change count still holds, no image is available' });
      const live = rooms?.has(slug) ? rooms.doc(slug) : undefined;
      if (rooms?.has(slug)) {
        // Rooms keep no local snapshots: only the current rev has an image.
        if (!live || live.rev !== rev) throw noSnap();
        stored = live;
      } else {
        try {
          stored = await readRevision(docs, store, slug, rev);
        } catch (e) {
          // readRevision: missing document → NOT_FOUND (unchanged); missing snapshot → E_NO_SNAPSHOT.
          if (e instanceof LakarError && e.code === 'NOT_FOUND' && (docs.has(slug) || (await peekDocument(store, slug)))) throw noSnap();
          throw e;
        }
      }
    }
    const doc = resolveDocument(stored);
    const board = boardRaw === undefined ? doc.pages.flatMap((p) => pageBoards(p))[0] : findBoard(doc, boardRaw);
    if (!board) throw notFound(`board ${String(boardRaw ?? '(first)')} does not exist in document ${slug}${rev !== undefined ? ` r${rev}` : ''}`, 'pick a board from that version');
    assertIconRefs(icons, doc, iconRefs(board));
    const png = await render.screenshot(doc, board.id);
    return reply
      .code(200)
      .header('content-type', 'image/png')
      .header('cache-control', 'no-store')
      .header('x-lakar-board', board.id)
      .header('x-lakar-rev', String(doc.rev))
      .send(Buffer.from(png));
  });

  // Export the selection to a file on disk (Export section of the Design tab, spec-viewer-merged-design-tab): rendered PNG or
  // vector SVG (`vectorToSvg`, AD-14). The daemon writes directly (single-user localhost): `dir` absolute/`~`, `name`
  // basename without extension (extension from `format`); name clash → suffix `-1`, `-2`, … A node that cannot be SVG
  // (not path/frame) → EXPORT_FAILED with a PNG hint.
  app.post<{ Params: { slug: string } }>('/viewer/docs/:slug/export-file', async (req, reply) => {
    const { slug } = req.params;
    if (!SLUG_PATTERN.test(slug)) {
      throw new LakarError('SCHEMA_INVALID', `invalid slug: ${JSON.stringify(slug)}`, { hint: `slug must match the pattern ${SLUG_PATTERN.source}` });
    }
    const r = ExportFileBody.safeParse(req.body);
    if (!r.success) {
      throw new LakarError('SCHEMA_INVALID', r.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '), { hint: EXPORT_FILE_HINT });
    }
    const { boardId, nodeId, scale, format, dir, name } = r.data;
    const stored = docs.get(slug) ?? (await peekDocument(store, slug));
    if (!stored) throw notFound(`document ${slug} does not exist`, 'use a slug from GET /viewer/docs');
    const doc = resolveDocument(stored);
    const { root, scan } = exportPageRoot(doc, boardId, slug);
    const hit = nodeId === undefined ? undefined : locateNode(doc, nodeId);
    if (nodeId !== undefined && (!hit || hit.board.id !== root.id)) {
      throw notFound(`node ${nodeId} does not exist on board ${boardId} of document ${slug}`, 'pick a node inside that board');
    }
    const target = hit?.node ?? root;
    // Sanitize the destination: absolute dir (≈ expanded), name a basename without the format extension.
    if (!isAbsolute(dir) && dir !== '~' && !dir.startsWith('~/')) {
      throw new LakarError('SCHEMA_INVALID', `dir must be an absolute or ~ path: ${JSON.stringify(dir)}`, { hint: EXPORT_FILE_HINT });
    }
    if ((format === 'png' || format === 'svg') && (r.data.durationSeconds !== undefined || r.data.fps !== undefined)) {
      throw new LakarError('SCHEMA_INVALID', 'durationSeconds/fps only apply to the mp4/webm video formats', { hint: EXPORT_FILE_HINT });
    }
    const dirAbs = resolve(dir === '~' ? homedir() : dir.startsWith('~/') ? join(homedir(), dir.slice(2)) : dir);
    if (name !== basename(name) || name === '.' || name === '..' || name.startsWith('.')) {
      throw new LakarError('SCHEMA_INVALID', `name must be a plain file name: ${JSON.stringify(name)}`, { hint: EXPORT_FILE_HINT });
    }
    const base = name.replace(new RegExp(`\\.${format}$`, 'i'), '');
    const st = await stat(dirAbs).catch(() => undefined);
    if (!st?.isDirectory()) {
      throw new LakarError('NOT_FOUND', `target folder does not exist: ${dirAbs}`, { hint: 'create the folder first or choose another one' });
    }
    let bytes: Buffer;
    let dropped: { nodeId: string; prop: string }[] = [];
    if (format === 'svg') {
      const ttype = (target as { type?: string }).type;
      if (ttype !== 'path' && ttype !== 'frame' && ttype !== 'board') {
        throw new LakarError('EXPORT_FAILED', `node ${ttype ?? 'this'} cannot be exported as SVG`, { hint: 'SVG supports path and frame; use the png format for this layer' });
      }
      assertIconRefs(icons, doc, iconRefs(scan));
      const out = vectorToSvg(target as Parameters<typeof vectorToSvg>[0], { keyframes: stored.keyframes, presets: ANIMATION_PRESETS, switches: switchStart(root) });
      bytes = Buffer.from(out.svg, 'utf8');
      dropped = out.dropped;
    } else if (format === 'mp4' || format === 'webm') {
      if (!render.video) throw new LakarError('EXPORT_FAILED', 'renderer does not support video export', { hint: 'use a daemon with the Chromium WebCodecs renderer', retryable: false });
      const storedHit = nodeId === undefined ? undefined : locateNode(stored, nodeId);
      assertIconRefs(icons, doc, iconRefs(scan));
      const settings = videoSettings({ format, durationSeconds: r.data.durationSeconds, fps: r.data.fps });
      const video = await render.video(doc, root.id, { scale, ...(storedHit && storedHit.node.id !== root.id ? { nodeId: storedHit.node.id } : {}), format, durationSeconds: settings.durationSeconds, fps: settings.fps });
      bytes = Buffer.from(video.data);
    } else {
      const storedHit = nodeId === undefined ? undefined : locateNode(stored, nodeId);
      assertIconRefs(icons, doc, iconRefs(scan));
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

  // Export the selection as a browser download (spec-viewer-export-download): render every preset row, then
  // return the bytes — one file directly (original extension) for one row, one .zip (store, zip.ts)
  // for several. Nothing written to disk (opposite of /export-file); the `target folder does not exist` error
  // does not exist here. Document/board/node resolution and error codes follow /export-file.
  app.post<{ Params: { slug: string } }>('/viewer/docs/:slug/export-download', async (req, reply) => {
    const { slug } = req.params;
    if (!SLUG_PATTERN.test(slug)) {
      throw new LakarError('SCHEMA_INVALID', `invalid slug: ${JSON.stringify(slug)}`, { hint: `slug must match the pattern ${SLUG_PATTERN.source}` });
    }
    const r = ExportDownloadBody.safeParse(req.body);
    if (!r.success) {
      throw new LakarError('SCHEMA_INVALID', r.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '), { hint: EXPORT_DOWNLOAD_HINT });
    }
    const { boardId, nodeId, name, exports: rows } = r.data;
    const badRow = rows.find((row) => (row.format === 'png' || row.format === 'svg') && (row.durationSeconds !== undefined || row.fps !== undefined));
    if (badRow) {
      throw new LakarError('SCHEMA_INVALID', 'durationSeconds/fps only apply to mp4/webm video rows', { hint: EXPORT_DOWNLOAD_HINT });
    }
    const stored = docs.get(slug) ?? rooms?.doc(slug) ?? (await peekDocument(store, slug));
    if (!stored) throw notFound(`document ${slug} does not exist`, 'use a slug from GET /viewer/docs');
    const doc = resolveDocument(stored);
    const { root, scan } = exportPageRoot(doc, boardId, slug);
    const hit = nodeId === undefined ? undefined : locateNode(doc, nodeId);
    if (nodeId !== undefined && (!hit || hit.board.id !== root.id)) {
      throw notFound(`node ${nodeId} does not exist on board ${boardId} of document ${slug}`, 'pick a node inside that board');
    }
    const target = hit?.node ?? root;
    const base = safeFileName(name ?? (slugify(target.name) || 'export')) || 'export';
    assertIconRefs(icons, doc, iconRefs(scan));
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
            throw new LakarError('EXPORT_FAILED', `node ${ttype ?? 'this'} cannot be exported as SVG`, { hint: 'SVG supports path and frame; use the png format for this layer' });
          }
          bytes = Buffer.from(vectorToSvg(target as Parameters<typeof vectorToSvg>[0], { keyframes: stored.keyframes, presets: ANIMATION_PRESETS, switches: switchStart(root) }).svg, 'utf8');
          mime = 'image/svg+xml';
        } else if (row.format === 'mp4' || row.format === 'webm') {
          if (!render.video) throw new LakarError('EXPORT_FAILED', 'renderer does not support video export', { hint: 'use a daemon with the Chromium WebCodecs renderer', retryable: false });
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
      // Entry name: <base><suffix>.<format>; duplicates inside one zip get -2, -3, …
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
    // A partial batch is always a zip (even if empty/one file) so the indicator does not change the single-file success shape.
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
