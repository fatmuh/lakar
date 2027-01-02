// Route impor halaman web dari URL (epic adopsi open-pencil story 8, desain section 11). Dua pintu, seperti paste:
// - `POST /viewer/docs/:slug/import-url` — viewer (guard Origin), respons membawa `inverse` untuk undo (AD-8).
// - `POST /viewer/import-url` — sesi MCP (tool `import_url`), dokumen aktif sesi, tercatat di Activity (`TOOL_ROUTES`).
// Alur: fetch halaman eksplisit (`url-fetch.ts`, anti-SSRF, 15 s/10 MB) → halaman dibuka dengan CSS, gambar, dan font
// situsnya di Chromium tersendiri tanpa jaringan (`paste/page-capture.ts`) → `importCapture`; cadangannya pipeline paste HTML
// (`snapshotHtml` → `importHtml`) → board baru di halaman berisi hasil impor sebagai SATU transaksi
// (satu rev, satu entri riwayat, undo satu langkah). Board: lebar = lebar viewport, tinggi = tinggi konten,
// nama = name ?? <title> ?? host, posisi default kanan board terakhir +80, screen default dari lebar.
// Fetch berjalan di luar kunci dokumen (I/O lama); validasi halaman/slug diulang di dalam kunci.
import type { FastifyInstance } from 'fastify';
import { touchedRoots } from '@lakar/check';
import { applyOps, transact } from '@lakar/core';
import { LakarError, SESSION_HEADER, SLUG_PATTERN, resolveDocument, type AnyNode, type DocOp, type LakarDocument } from '@lakar/schema';
import { z } from 'zod';
import { writeAsset, writeFontAsset } from './assets.js';
import { VIEWER_CLIENT, originOf } from './events.js';
import { NetError } from './photos/net.js';
import { importCapture } from './paste/capture.js';
import { withComponents } from './paste/components.js';
import { HtmlImportError, importHtml } from './paste/html.js';
import { MOTION_MODES, PAIR_GAP, PLAYABLE_SUFFIX, renameLive, type LiveReport } from './paste/motion.js';
import { fontOps } from './paste/page-fonts.js';
import { PASTE_NAME_MAX } from './paste/svg.js';
import { PASTE_DESCRIPTION_MAX, PASTE_WIDTH_MAX, agentCreated, assertLayerCount, boardInsertOp, countNodes, keyframePasteOps, type Imported, type PasteRoutesOptions } from './paste.js';
import { NO_ACTIVE_DOC_HINT, authorOf, type Session } from './sessions.js';
import { URL_FETCH_URL_MAX, checkPageUrl, fetchPageHtml, fetchPublic, type FetchedPage, type PageFetch, type ResourceFetch } from './url-fetch.js';
import { URL_BLOCKED_DETAIL } from './url-security.js';

/** Lebar board+viewport default bila `width` tidak dikirim (preset Desktop desain section 11). */
export const URL_IMPORT_DEFAULT_WIDTH = 1440;
/** Ref lokal board baru di daftar op impor. */
const BOARD_REF = 'import';
/** Local ref of the playable board of a `both` import. */
const PLAYABLE_REF = 'playable';
/** Ref lokal akar pohon hasil impor di dalam board (sama dengan paste). */
const ROOT_REF = 'paste';
export const URL_IMPORT_DEFAULT_DESCRIPTION = 'Import page';
const URL_IMPORT_URL_MAX = URL_FETCH_URL_MAX;

const UrlImportBody = z
  .object({
    url: z.string().trim().min(1, 'url tidak boleh kosong').max(URL_IMPORT_URL_MAX, `url maks ${URL_IMPORT_URL_MAX} karakter`),
    /** Halaman tujuan board baru (default halaman pertama). */
    pageId: z.string().min(1).optional(),
    /** Posisi board di halaman (default: kanan board terakhir + 80, y board terakhir). */
    x: z.number().finite().optional(),
    y: z.number().finite().optional(),
    /** Nama board (default `<title>` halaman, lalu host). */
    name: z.string().trim().min(1).max(PASTE_NAME_MAX).optional(),
    description: z
      .string()
      .transform((s) => s.trim())
      .pipe(z.string().min(1, 'description tidak boleh kosong').max(PASTE_DESCRIPTION_MAX, `description maks ${PASTE_DESCRIPTION_MAX} karakter`))
      .optional(),
    /** Lebar board = lebar viewport render (preset: 1440/768/375). */
    width: z.number().finite().min(1).max(PASTE_WIDTH_MAX).optional(),
    /** Window height while the page loads, e.g. the user's screen (default 900). */
    height: z.number().finite().min(200).max(4320).optional(),
    /** Theme the site is read in (default light). */
    colorScheme: z.enum(['light', 'dark']).optional(),
    /** Jenis layar board (default dari lebar: ≥1024 landing, ≥600 app, selain itu mobile). */
    screen: z.enum(['landing', 'app', 'mobile']).optional(),
    /** Turn repeated parts into components (default true). */
    components: z.boolean().optional(),
    /** What to keep of the page's motion (default `static`). `both` = a still board and a playing one to its right. */
    motion: z.enum(MOTION_MODES).optional(),
  })
  .strict();
export type UrlImportBody = z.infer<typeof UrlImportBody>;
const URL_IMPORT_HINT = `kirim {url: 'https://…', pageId?, x?, y?, name?, description?, width?, height?, colorScheme?: 'light'|'dark', screen?: 'landing'|'app'|'mobile', components?: boolean, motion?: 'static'|'playable'|'both'} (url http(s) publik maks ${URL_IMPORT_URL_MAX} karakter)`;

export function parseUrlImportBody(body: unknown): UrlImportBody {
  const parsed = UrlImportBody.safeParse(body);
  if (!parsed.success) {
    throw new LakarError('SCHEMA_INVALID', parsed.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '), { hint: URL_IMPORT_HINT });
  }
  return parsed.data;
}

/** Port `ChromiumRenderer.capturePage`: halaman dengan CSS, gambar, dan font situsnya → isi capture. */
export type PageCapturer = { capturePage(page: { html: string; url: string }, opts: { width: number; height?: number; colorScheme?: 'light' | 'dark'; reader: string; fetch: ResourceFetch; play?: 'playable' | 'both'; timeoutMs?: number }): Promise<string> };

export type UrlImportRoutesOptions = PasteRoutesOptions & {
  /** Tidak ada (renderer palsu, atau viewer belum dibangun) → HTML saja, tanpa berkas situs. */
  capturer?: PageCapturer;
  /** Isi `page-capture.js` hasil build viewer. */
  reader?: () => Promise<string | undefined>;
  /** Fetch CSS/gambar/font (default `fetchPublic`). */
  resource?: ResourceFetch;
  /** Fetch halaman (default `fetchPageHtml`); tes menyuntik palsu tanpa menyentuh validasi `checkPageUrl`. */
  page?: PageFetch;
};

type Actor = { sessionId: string; client?: string; agent?: string; session?: Session };

/** NetError → LakarError: diblokir/format salah = input tidak valid; timeout/jaringan/HTTP sibuk = EXEC_ERROR retryable. */
function netToLakar(e: NetError): LakarError {
  return new LakarError(e.retryable ? 'EXEC_ERROR' : 'SCHEMA_INVALID', e.message, {
    hint: 'pakai URL http(s) publik; alamat lokal/privat ditolak, halaman >10 MB atau >15 detik dibatasi',
    retryable: e.retryable,
    // AD-4: `code` tetap; detailCode aditif memberi penyebabnya supaya viewer bisa menjelaskannya sendiri.
    detailCode: e.kind === 'blocked' ? URL_BLOCKED_DETAIL : `URL_${e.kind.toUpperCase().replaceAll('-', '_')}`,
  });
}

const emptyPage = (e: Error) => new LakarError('SCHEMA_INVALID', e.message, { hint: 'halaman harus berisi elemen atau teks yang terlihat', detailCode: 'URL_EMPTY' });

/** Time for the whole import; a page that could not be played still has to be read in what is left. */
const PLAY_IMPORT_MS = 89_000;
/** A page that is still playing by now may not make it: the still import starts beside it, so that it is done in time too. */
const PLAY_STANDBY_MS = 70_000;

/** The page as layers, with its motion when that was asked for. A page that cannot be played is imported standing still. */
async function importPlayed(opts: UrlImportRoutesOptions, page: FetchedPage, width: number, body: UrlImportBody, reader: string, capturer: PageCapturer): Promise<Imported> {
  const mode = body.motion ?? 'static';
  const end = Date.now() + PLAY_IMPORT_MS;
  const capture = (extra: { play?: 'playable' | 'both'; timeoutMs?: number } = {}) =>
    capturer.capturePage({ html: page.html, url: page.finalUrl }, { width, ...(body.height !== undefined ? { height: body.height } : {}), ...(body.colorScheme ? { colorScheme: body.colorScheme } : {}), reader, fetch: opts.resource ?? fetchPublic, ...extra });
  const layers = async (content: string, motion?: 'static') => {
    const r = await importCapture(content, { name: body.name ?? page.title ?? hostOf(page.finalUrl), fonts: opts.fonts ?? (() => undefined), ...(opts.measure ? { measure: opts.measure } : {}), ...(opts.systemFonts ? { systemFonts: opts.systemFonts } : {}), ...(motion ? { motion } : {}) });
    assertLayerCount('page', countNodes(r.node));
    const made = body.components === false ? r : withComponents(r);
    const { source: _source, ...report } = made.report;
    return { node: made.node, report, assets: r.assets, size: { width: r.width, height: r.height }, ...(r.keyframes ? { keyframes: r.keyframes } : {}), ...(r.fonts ? { fonts: r.fonts, fontFiles: r.fontFiles ?? [] } : {}) } satisfies Imported;
  };
  if (mode === 'static') return layers(await capture());
  const played = capture({ play: mode }).then((c) => layers(c)).catch((e: unknown) => {
    if (e instanceof LakarError) throw e;
    console.warn(`lakard: import-url without motion: ${e instanceof Error ? e.message.split('\n', 1)[0] : String(e)}`);
    return undefined;
  });
  // The still board is read by itself, so it is the same board as without motion.
  const still = mode === 'both' ? capture().then((c) => layers(c, 'static')) : undefined;
  still?.catch(() => undefined);
  const again = () => capture({ timeoutMs: Math.max(5000, end - Date.now()) }).then((c) => layers(c, 'static'));
  let standby: ReturnType<typeof again> | undefined;
  const late = still ? undefined : setTimeout(() => {
    standby = again();
    standby.catch(() => undefined);
  }, PLAY_STANDBY_MS);
  const live = await played.finally(() => clearTimeout(late));
  const quiet = still ? await still : live ? undefined : await (standby ?? again());
  if (!live) return { ...quiet!, report: { ...quiet!.report, motion: { exact: 0, approximated: 0, skipped: [{ name: 'page', reason: 'the page could not be played in time', count: 1 }] }, live: [] } };
  return quiet ? { ...quiet, report: { ...quiet.report, motion: live.report.motion!, live: live.report.live ?? [] }, playable: live } : live;
}

/**
 * Halaman → pohon impor. Jalur utama memasang CSS, gambar, dan font situs lalu membacanya seperti Lakar Capture;
 * cadangannya `snapshotHtml` + `importHtml` (HTML saja).
 */
async function importHtmlPage(opts: UrlImportRoutesOptions, page: FetchedPage, width: number, body: UrlImportBody): Promise<Imported> {
  const { name } = body;
  const reader = opts.capturer ? await opts.reader?.() : undefined;
  if (opts.capturer && reader) {
    try {
      return await importPlayed(opts, page, width, body, reader, opts.capturer);
    } catch (e) {
      if (e instanceof LakarError) throw e;
      if (e instanceof HtmlImportError) throw emptyPage(e);
      // Halaman yang tidak terbaca dengan cara ini masih bisa diimpor dari HTML-nya saja.
      console.warn(`lakard: import-url tanpa berkas situs: ${e instanceof Error ? e.message.split('\n', 1)[0] : String(e)}`);
    }
  }
  if (!opts.html) {
    throw new LakarError('RENDER_FAILED', 'impor halaman web butuh Chromium daemon, yang tidak tersedia di daemon ini', {
      hint: 'jalankan lakard dengan browser render (scripts/install-browser.sh atau LAKAR_BROWSER_CHANNEL)',
      retryable: false,
    });
  }
  const snap = await opts.html.snapshotHtml(page.html, { width });
  let imported;
  try {
    imported = importHtml(snap, { ...(name !== undefined ? { name } : {}), fonts: opts.fonts ?? (() => undefined) });
  } catch (e) {
    if (e instanceof HtmlImportError) throw emptyPage(e);
    throw e;
  }
  assertLayerCount('halaman', countNodes(imported.node));
  return { node: imported.node, report: imported.report, assets: imported.assets, size: { width: imported.width, height: imported.height } };
}

/** Jenis layar board dari lebar (konsisten dengan preset New file/BOARD_PRESETS). */
const screenOf = (width: number): 'landing' | 'app' | 'mobile' => (width >= 1024 ? 'landing' : width >= 600 ? 'app' : 'mobile');

/** Label riwayat default (dipotong aman di bawah batas). */
const describeImport = (title: string | undefined, finalUrl: string) => `Import page ${title ?? hostOf(finalUrl)}`.slice(0, 60);

const hostOf = (finalUrl: string): string => {
  try {
    return new URL(finalUrl).hostname;
  } catch {
    return finalUrl;
  }
};

/** Board baru + isinya sebagai satu op `insert` (halaman bisa ribuan layer), dihitung dari dokumen `current`. */
function importOps(current: LakarDocument, slug: string, body: UrlImportBody, page: FetchedPage, width: number, imported: Imported): { ops: DocOp[]; refs: Record<string, string>; live?: LiveReport[] } {
  const doc = resolveDocument(current);
  const target = body.pageId ? doc.pages.find((p) => p.id === body.pageId) : doc.pages[0];
  if (!target) {
    throw new LakarError('NOT_FOUND', `halaman ${body.pageId} tidak ada di dokumen ${slug}`, { hint: 'pakai pageId dari dokumen (list_boards/inspect)' });
  }
  const playable = imported.playable;
  const fonts = [...fontOps(imported.node, imported.fonts, current), ...(playable ? fontOps(playable.node, playable.fonts, current) : [])];
  const moving = playable ?? imported;
  const keyframes = keyframePasteOps(moving.node, moving.keyframes, current);
  const last = target.children.at(-1) as { x?: unknown; y?: unknown; width?: unknown } | undefined;
  const num = (v: unknown) => (typeof v === 'number' ? v : 0);
  // Jalur capture sudah berupa board berisi halaman; jalur HTML saja memberi pohonnya saja.
  const boardFor = (from: Imported, name: string, dx: number) => {
    const made = from.node.type === 'board' ? from.node : undefined;
    const board = {
      type: 'board',
      name,
      x: Math.round(body.x ?? (last ? num(last.x) + num(last.width) + 80 : 0)) + dx,
      y: Math.round(body.y ?? num(last?.y)),
      width,
      height: Math.max(1, Math.round(from.size?.height ?? 800)),
      screen: body.screen ?? screenOf(width),
      fills: made?.fills ?? [{ type: 'solid', color: '#FFFFFF' }],
    };
    // Akar impor dipin di kiri-atas board (0,0): lebar board = lebar viewport, jadi akar memenuhi lebarnya.
    const content = made?.children?.[0] ?? from.node;
    const done = boardInsertOp(board, content, target.id, current, made !== undefined);
    const live = from.report.kind === 'html' && from.report.live ? renameLive(from.report.live, content, (done.op as unknown as { node: { children: AnyNode[] } }).node.children[0]!) : undefined;
    return { ...done, live };
  };
  const title = body.name ?? page.title ?? hostOf(page.finalUrl);
  const first = boardFor(imported, title.slice(0, PASTE_NAME_MAX), 0);
  const second = playable && boardFor(playable, `${title.slice(0, PASTE_NAME_MAX - PLAYABLE_SUFFIX.length)}${PLAYABLE_SUFFIX}`, width + PAIR_GAP);
  const live = (second ?? first).live;
  // Fonts and keyframes go first and in the same step, so one undo takes back everything.
  return { ops: [...fonts, ...keyframes, first.op, ...(second ? [second.op] : [])], refs: { [BOARD_REF]: first.boardId, [ROOT_REF]: first.contentId, ...(second ? { [PLAYABLE_REF]: second.boardId } : {}) }, ...(live ? { live } : {}) };
}

/** Aset gambar (content-addressed) ditulis sebelum commit; bila commit gagal, aset yatim tidak merusak apa pun. */
async function saveAssets(opts: UrlImportRoutesOptions, imported: Imported): Promise<void> {
  if (imported.playable) await saveAssets(opts, imported.playable);
  if (!imported.assets.length && !imported.fontFiles?.length) return;
  if (!opts.dataDir) throw new LakarError('RENDER_FAILED', 'store aset tidak tersedia untuk gambar HTML', { hint: 'jalankan lakard dengan dataDir', retryable: false });
  for (const a of imported.assets) await writeAsset(opts.dataDir, a.bytes);
  for (const f of imported.fontFiles ?? []) await writeFontAsset(opts.dataDir, f.bytes);
}

async function commitUrlImport(opts: UrlImportRoutesOptions, slug: string, body: UrlImportBody, actor: Actor, onMissing: () => LakarError) {
  // Pra-cek dokumen+pageId SEBELUM fetch (seperti pasteParent di commitPaste): tujuan salah gagal cepat tanpa jaringan.
  const pre = opts.docs.get(slug) ?? opts.rooms?.doc(slug) ?? (await opts.store.read(slug));
  if (!pre) throw onMissing();
  if (body.pageId && !resolveDocument(pre).pages.some((p) => p.id === body.pageId)) {
    throw new LakarError('NOT_FOUND', `halaman ${body.pageId} tidak ada di dokumen ${slug}`, { hint: 'pakai pageId dari dokumen (list_boards/inspect)' });
  }
  // Fetch di luar kunci dokumen: hanya atas permintaan eksplisit ini (murni GET HTML).
  // `checkPageUrl` dipanggil di route juga (bukan hanya di dalam fetcher default): `opts.page` yang
  // diinjeksikan host lain tetap tunduk pada validasi skema/kredensial/literal-IP yang sama.
  const page = await Promise.resolve()
    .then(() => {
      checkPageUrl(body.url);
      return (opts.page ?? fetchPageHtml)(body.url);
    })
    .catch((e: unknown) => {
      throw e instanceof NetError ? netToLakar(e) : e;
    });
  const width = Math.round(body.width ?? URL_IMPORT_DEFAULT_WIDTH);
  const imported = await importHtmlPage(opts, page, width, body);
  const description = body.description ?? describeImport(page.title, page.finalUrl);
  const result = (before: LakarDocument, r: { doc: LakarDocument; created: unknown[]; inverse: DocOp[] }, refs: Record<string, string>, live?: LiveReport[]) => ({
    doc: r.doc,
    created: r.created,
    inverse: r.inverse,
    refs,
    nodeId: refs[ROOT_REF]!,
    boardId: refs[BOARD_REF]!,
    ...(refs[PLAYABLE_REF] ? { playableBoardId: refs[PLAYABLE_REF] } : {}),
    boards: touchedRoots(resolveDocument(before), resolveDocument(r.doc)),
    report: live ? { ...imported.report, live } : imported.report,
    page: { url: body.url, finalUrl: page.finalUrl, ...(page.title ? { title: page.title } : {}) },
  });
  // Slug room: ops impor di-commit ke sequencer (tanpa kunci/snapshot lokal); bentuk respons sama.
  const room = opts.rooms?.get(slug);
  if (room) {
    const current = opts.rooms?.doc(slug);
    if (!current) throw onMissing();
    const { ops, refs, live } = importOps(current, slug, body, page, width, imported);
    await saveAssets(opts, imported);
    return result(current, await room.client.commitOps(ops, description), refs, live);
  }
  return opts.docLocks.run(slug, async () => {
    const current = opts.docs.get(slug) ?? opts.rooms?.doc(slug) ?? (await opts.store.read(slug));
    if (!current) throw onMissing();
    const { ops, refs, live } = importOps(current, slug, body, page, width, imported);
    await saveAssets(opts, imported);
    const committed = await transact(current, { sessionId: actor.sessionId, description }, (tx) => applyOps(tx, ops));
    await opts.store.commit(slug, committed.doc, { ...committed.entry!, ...authorOf(actor) });
    opts.docs.set(slug, committed.doc);
    if (actor.session) opts.agentSteps?.onAgentWrite(actor.session, committed.doc.id, current.rev, committed.doc.rev, committed.inverse, description);
    return result(current, committed, refs, live);
  });
}

export function registerUrlImportRoutes(app: FastifyInstance, opts: UrlImportRoutesOptions): void {
  app.post<{ Params: { slug: string } }>('/viewer/docs/:slug/import-url', async (req, reply) => {
    const { slug } = req.params;
    if (!SLUG_PATTERN.test(slug)) {
      throw new LakarError('SCHEMA_INVALID', `slug tidak valid: ${JSON.stringify(slug)}`, {
        hint: `slug harus cocok pola ${SLUG_PATTERN.source} (huruf kecil, angka, tanda hubung; maks 64)`,
      });
    }
    const body = parseUrlImportBody(req.body);
    const r = await commitUrlImport(opts, slug, body, { sessionId: VIEWER_CLIENT, client: VIEWER_CLIENT }, () =>
      new LakarError('NOT_FOUND', `dokumen ${slug} tidak ada`, { hint: 'pakai slug dari GET /viewer/docs' }),
    );
    const origin = originOf(req.headers);
    opts.activity?.change({ kind: 'edit', slug, rev: r.doc.rev, boards: r.boards, ...(origin ? { origin } : {}) });
    return reply.code(200).send({ ok: true, data: { slug, rev: r.doc.rev, created: r.created, inverse: r.inverse, refs: r.refs, nodeId: r.nodeId, boardId: r.boardId, ...(r.playableBoardId ? { playableBoardId: r.playableBoardId } : {}), report: r.report, page: r.page } });
  });

  app.post('/viewer/import-url', async (req, reply) => {
    const session = opts.sessions.require(req.headers[SESSION_HEADER]);
    const noDoc = () => new LakarError('NO_ACTIVE_DOC', 'sesi ini belum punya dokumen aktif', { hint: NO_ACTIVE_DOC_HINT });
    const slug = session.activeSlug;
    if (!slug) throw noDoc();
    const body = parseUrlImportBody(req.body);
    const r = await commitUrlImport(opts, slug, body, { sessionId: session.id, ...authorOf(session), session }, noDoc);
    return reply.code(200).send({
      ok: true,
      data: {
        docId: r.doc.id,
        slug,
        rev: r.doc.rev,
        ...agentCreated(r.created),
        nodeId: r.nodeId,
        boardId: r.boardId,
        ...(r.playableBoardId ? { playableBoardId: r.playableBoardId } : {}),
        boards: r.boards,
        report: r.report,
        page: r.page,
        // Target tulis (spec-agent-open-doc), sama dengan execute/paste.
        target: { slug, name: slug, boardIds: r.doc.pages.flatMap((p) => p.children.filter((b) => b.type === 'board').map((b) => b.id)) },
      },
    });
  });
}
