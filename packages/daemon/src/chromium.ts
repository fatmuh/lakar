/// <reference lib="dom" />
// Adaptor RenderPort: satu chromium-headless-shell + pool halaman hangat sewa eksklusif (AD-18, `pool.ts`).
// Setiap screenshot/measure menyewa satu halaman sampai selesai; tidak ada mutex global.
// Opsi `browserChannel` (aplikasi desktop): Chrome/Edge sistem sebagai ganti headless-shell.
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BoardMeasure, IconCatalogPort, MeasureOptions, RenderPort, RenderStatus, ScreenshotOptions, VideoOptions, VideoResult } from '@lakar/ports';
import { CHROMIUM_ARGS, FREE_ROOT_VIEWPORT_WIDTH, NODE_ATTR, boardViewport, documentFaces, fontKey, fontRequests, iconRefs, runOnlyFonts, type FontFaceSource, type RenderResult } from '@lakar/render';
import { ANIMATION_PRESETS, LakarError, errorMessage, findBoard, findRoot, type IconGlyph, type ResolvedDocument } from '@lakar/schema';
import { boardLike } from './free-nodes.js';

import { notFound } from './errors.js';
import { readPngSize } from './png.js';
import { videoBitrate, videoLeaseTimeoutMs, videoSettings } from './video.js';
import type { Browser, LaunchOptions, Page } from 'playwright-core';
import type { BrowserChannel, ImportScripts } from './config.js';
import type { FontRegistry } from './fonts.js';
import { shootPrototype, type PrototypeShot, type PrototypeShotOptions } from './code-prototype-page.js';
import { snapshotHtml, type HtmlSnapshot } from './paste/html-page.js';
import { genericFonts, type GenericFontFiles } from './paste/generic-fonts.js';
import { ISOLATED_BROWSER_ARGS, capturePage, type PageCaptureOptions } from './paste/page-capture.js';
import { BrowserLaunchError, RenderPool, type Lease } from './pool.js';

/** Lantai tinggi screenshot board `height:'hug'` yang terukur 0 px (tanpa anak flow). */
export const HUG_SCREENSHOT_MIN_HEIGHT = 1;

/** Imports from a URL at the same time; each one runs a browser. */
const IMPORTS_MAX = 2;

/** Lokasi dist render (entry) yang disajikan apa adanya ke halaman Chromium. */
export const RENDER_MODULE_PATH = fileURLToPath(import.meta.resolve('@lakar/render'));
/** Direktori dist render: semua modul `./x.js` disajikan dari sini. */
export const RENDER_DIST_DIR = dirname(RENDER_MODULE_PATH);
/** Bundle ESM Mediabunny yang disajikan apa adanya ke halaman encode (MPL-2.0, tidak dimodifikasi). */
export const MEDIABUNNY_ENTRY_PATH = fileURLToPath(import.meta.resolve('mediabunny'));
export const MEDIABUNNY_BUNDLE_PATH = join(dirname(dirname(dirname(MEDIABUNNY_ENTRY_PATH))), 'bundles', 'mediabunny.min.mjs');
const RENDER_FILE = /^[a-z0-9-]+\.js$/;

/** Bootstrap halaman render sebagai file same-origin: CSP bisa melarang inline script sepenuhnya. */
export const RENDER_PAGE_BOOTSTRAP_JS = `import { renderBoard } from '/render/index.js';
// AD-5/AD-6: render memuat face yang diberikan, ukur setelah fonts.ready + dua rAF.
// Aset gambar disajikan daemon di /assets/<sha256> (store aset <dataDir>/assets).
// Glyph ikon (AD-9) di-resolve daemon dari katalog @lakar/icons dan dikirim sebagai data JSON.
// allowGlyphs (AD-8): code point temuan LC-01a/b yang boleh di luar cakupan font, hanya untuk ukur check.
window.__lakarRender = (doc, boardId, fonts, icons, allowGlyphs, motion) =>
  renderBoard(doc, boardId, document.getElementById('root'), { fonts, icons, allowGlyphs, ...(motion ?? {}), assetBase: '/assets/' });
window.__lakarMediabunny = () => import('/render/mediabunny.js');
window.__lakarReady = true;
`;

export const RENDER_PAGE_HTML = `<!doctype html>
<html><head><meta charset="utf-8"><title>lakar render</title>
<style>html,body{margin:0;padding:0;background:transparent}</style></head>
<body><div id="root"></div>
<script type="module" src="/render/page.js"></script></body></html>
`;

/**
 * CSP halaman render dokumen (spec-daemon-render-hardening): tanpa inline script/object/frame/form/navigasi base,
 * tanpa koneksi keluar. Hanya modul same-origin, style inline render, font internal/data, dan image internal/data.
 */
export const RENDER_PAGE_CSP =
  "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'";

/** Path internal daemon yang boleh diminta halaman render dokumen. */
const RENDER_ALLOWED_PATH = /^\/(?:render\/|assets\/|fonts\/)/;

/**
 * Penjaga SSRF defense-in-depth halaman render. Internal loopback tidak dipercaya hanya karena loopback:
 * request harus GET same-origin dan menuju path resource render. Konten dokumen tidak punya fill URL eksternal
 * (fill image hanya assetId), jadi semua origin eksternal — termasuk IP literal yang melewati host-resolver —
 * dibatalkan di sini dan di CSP.
 */
export function renderRequestAllowed(rawUrl: string, pageUrl: string, method = 'GET'): boolean {
  if (method !== 'GET' && method !== 'HEAD') return false;
  let url: URL;
  let base: URL;
  try {
    url = new URL(rawUrl);
    base = new URL(pageUrl);
  } catch {
    return false;
  }
  if (url.origin !== base.origin) return false;
  return url.pathname === '/render/page' || RENDER_ALLOWED_PATH.test(url.pathname);
}

/** Isi modul dist render `file` (hanya `^[a-z0-9-]+\.js$`), atau undefined. */
export async function readRenderModule(file: string): Promise<string | undefined> {
  if (!RENDER_FILE.test(file)) return undefined;
  return readFile(join(RENDER_DIST_DIR, file), 'utf8').catch(() => undefined);
}

/** Isi bundle Mediabunny untuk `/render/mediabunny.js`; undefined bila paket tidak terpasang/rusak. */
export async function readMediabunnyBundle(): Promise<string | undefined> {
  return readFile(MEDIABUNNY_BUNDLE_PATH, 'utf8').catch(() => undefined);
}

/**
 * Arg khusus browser daemon (di luar `CHROMIUM_ARGS` render): resolver Chromium hanya mengenal loopback, jadi nama host
 * luar tidak pernah ter-resolve dari halaman render (foto, font, dll. hanya dari daemon di 127.0.0.1, AD-10). URL ber-IP
 * literal tidak melewati resolver; isolasi untuk itu datang dari skema dokumen (fill gambar hanya `assetId` sha256 lokal,
 * tanpa field URL), bukan dari arg ini.
 */
export const DAEMON_BROWSER_ARGS = ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost'] as const;

/** Satu kandidat browser sistem: channel Playwright atau path executable. */
export type BrowserCandidate = { label: string; channel?: 'chrome' | 'msedge'; executablePath?: string };

/** Path chromium sistem yang dicoba `auto` di Linux (setelah Chrome dan Edge). */
export const LINUX_SYSTEM_CHROMIUM = ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/snap/bin/chromium'] as const;

/** Awalan pesan saat tidak ada browser sistem (dideteksi aplikasi desktop lewat substring). */
export const BROWSER_NOT_FOUND = 'Chrome atau Edge tidak ditemukan';

/** Urutan kandidat untuk `channel`: `auto` → Chrome → Edge → (Linux) chromium sistem yang ada. */
export function browserCandidates(channel: BrowserChannel, platform: NodeJS.Platform = process.platform, exists: (p: string) => boolean = existsSync): BrowserCandidate[] {
  const chrome: BrowserCandidate = { label: 'Google Chrome', channel: 'chrome' };
  const edge: BrowserCandidate = { label: 'Microsoft Edge', channel: 'msedge' };
  if (channel === 'chrome') return [chrome];
  if (channel === 'msedge') return [edge];
  const system = platform === 'linux' ? LINUX_SYSTEM_CHROMIUM.filter((p) => exists(p)).map((p) => ({ label: `Chromium (${p})`, executablePath: p })) : [];
  return [chrome, edge, ...system];
}

/** Error Playwright untuk browser yang tidak terpasang (bukan browser yang terpasang tapi gagal jalan). */
const MISSING = /is not found at|Executable doesn't exist|ENOENT|not installed/i;

/**
 * Jalankan browser sistem pertama yang berhasil dari `candidates`. Semua tidak terpasang → BrowserLaunchError
 * "Chrome atau Edge tidak ditemukan …"; ada yang terpasang tapi gagal → BrowserLaunchError dengan alasan per kandidat.
 */
export async function launchSystemBrowser(
  launch: (opts: LaunchOptions) => Promise<Browser>,
  candidates: readonly BrowserCandidate[],
  base: LaunchOptions,
  channel: BrowserChannel,
): Promise<Browser> {
  const failures: string[] = [];
  let allMissing = true;
  for (const c of candidates) {
    try {
      return await launch({ ...base, ...(c.channel ? { channel: c.channel } : { executablePath: c.executablePath! }) });
    } catch (e) {
      const full = errorMessage(e);
      // Callers look for this word: without it a missing process sandbox reads as any other failure.
      const line = `${full.split('\n')[0]!}${/sandbox/i.test(full) && !/sandbox/i.test(full.split('\n')[0]!) ? ' (no usable sandbox)' : ''}`;
      const missing = MISSING.test(errorMessage(e));
      if (!missing) allMissing = false;
      failures.push(`${c.label}: ${missing ? 'tidak terpasang' : line}`);
    }
  }
  const tried = candidates.map((c) => c.label).join(', ');
  if (allMissing) {
    throw new BrowserLaunchError(
      `${BROWSER_NOT_FOUND} (dicoba: ${tried}; LAKAR_BROWSER_CHANNEL=${channel}). Pasang Google Chrome atau Microsoft Edge, lalu jalankan ulang Lakar.`,
    );
  }
  throw new BrowserLaunchError(`Chrome/Edge gagal dijalankan (LAKAR_BROWSER_CHANNEL=${channel}): ${failures.join('; ')}`);
}

const ASSET_HINT = 'assetId adalah sha256 file gambar di store aset daemon; impor gambar dulu (aset harus ada di store)';

export type ChromiumOptions = {
  browsersPath: string;
  /** URL halaman render (GET /render/page), diketahui setelah daemon listen. */
  pageUrl: () => string;
  /** Batas waktu host per sewa (render + screenshot); antrean dibatasi 2× nilai ini. */
  timeoutMs: number;
  /** Jumlah halaman pool (default 2). */
  pages?: number;
  /** Browser sistem (`chrome`/`msedge`/`auto`); tidak diset = chromium-headless-shell di `browsersPath`. */
  browserChannel?: BrowserChannel;
  /** Run a site's own scripts during Import from URL (default `auto`: only inside Chromium's process sandbox). */
  importScripts?: ImportScripts;
  /** Registry font lokal: face board di-resolve sebelum render (AD-10). */
  fonts: FontRegistry;
  /** Katalog ikon: glyph node icon board di-resolve sebelum render (AD-9). */
  icons: IconCatalogPort<string, IconGlyph>;
  /** Hook tes: dipanggil di awal setiap sewa (di dalam batas waktu) dengan halaman yang disewa. */
  onLease?: (page: Page) => Promise<void> | void;
  /**
   * Token workspace (AD-C3): permintaan same-origin yang diizinkan `renderRequestAllowed` membawa
   * `Authorization: Bearer <token>`. Tidak diset = permintaan diteruskan apa adanya (perilaku lama).
   */
  authToken?: string;
};

export class ChromiumRenderer implements RenderPort<ResolvedDocument> {
  readonly #opts: ChromiumOptions;
  readonly #pool: RenderPool;
  /** Host ini tidak bisa menjalankan sandbox proses Chromium (mis. userns dibatasi AppArmor). */
  #noSandbox = false;
  /** Import from URL: browsers in use, and imports waiting for their turn. */
  #closed = false;
  #generics: GenericFontFiles | undefined;
  readonly #guests = new Set<Browser>();
  readonly #waiting: (() => void)[] = [];
  #importing = 0;

  constructor(opts: ChromiumOptions) {
    this.#opts = opts;
    this.#pool = new RenderPool({
      size: opts.pages ?? 2,
      timeoutMs: opts.timeoutMs,
      launch: () => this.#launch(),
      openPage: async (browser: Browser, dpr) => {
        const page = await browser.newPage({ deviceScaleFactor: dpr });
        try {
          page.setDefaultTimeout(this.#opts.timeoutMs);
          await page.route('**/*', (route) => {
            const req = route.request();
            if (renderRequestAllowed(req.url(), this.#opts.pageUrl(), req.method())) {
              const token = this.#opts.authToken;
              return token === undefined ? route.continue() : route.continue({ headers: { ...req.headers(), authorization: `Bearer ${token}` } });
            }
            return route.abort('blockedbyclient');
          });
          await page.goto(this.#opts.pageUrl());
          await page.waitForFunction('window.__lakarReady === true');
          return page;
        } catch (e) {
          await page.context().close().catch(() => {});
          throw e;
        }
      },
    });
  }

  async #launch(extra: LaunchOptions = {}): Promise<Browser> {
    const channel = this.#opts.browserChannel;
    // C9 (a): browser Lakar di cache khusus Lakar. Wajib di-set sebelum playwright-core dimuat.
    if (!channel) process.env.PLAYWRIGHT_BROWSERS_PATH = this.#opts.browsersPath;
    const { chromium } = await import('playwright-core');
    const base: LaunchOptions = { headless: true, timeout: this.#opts.timeoutMs, args: [...CHROMIUM_ARGS, ...DAEMON_BROWSER_ARGS], ...extra };
    if (!channel) return chromium.launch(base);
    return launchSystemBrowser((o) => chromium.launch(o), browserCandidates(channel), base, channel);
  }

  /** Siapkan semua halaman hangat (tidak melempar; gagal → `status().lastError`). */
  warm(): Promise<void> {
    return this.#pool.warm();
  }

  status(): RenderStatus {
    return this.#pool.status();
  }

  /**
   * Render board di halaman sewaan. Error dokumen → LakarError non-retryable (FONT_MISSING / NOT_FOUND /
   * ICON_UNKNOWN; halaman tetap dipakai); kegagalan Playwright dilempar mentah → pool membuang halaman itu.
   */
  async #renderOnPage(page: Page, doc: ResolvedDocument, boardId: string, allowGlyphs: readonly number[], motion: Record<string, unknown> = {}): Promise<BoardMeasure> {
    // Board, atau node bebas (v20) lewat pembungkus semu (font/ikon); viewport node bebas: lebarnya bila angka, selain itu lebar lapang.
    const root = findRoot(doc, boardId)?.root;
    const board = root ? boardLike(root) : undefined;
    // Document fonts (v26) win over registered ones; their files come from the asset store (`/assets/`).
    const own = documentFaces(board ? fontRequests(board) : [], doc.fonts, '/assets/');
    const optional = board ? runOnlyFonts(board) : new Set<string>();
    const wanted = own.rest.filter((r) => !optional.has(fontKey(r)) || this.#opts.fonts.has(r));
    const fonts: FontFaceSource[] = [...own.faces, ...this.#opts.fonts.resolveFaces(wanted)];
    const icons: IconGlyph[] = board ? iconRefs(board).flatMap((r) => this.#opts.icons.glyph(r.lib, r.icon) ?? []) : [];
    const freeWidth = root && root.type !== 'board' ? Math.max(FREE_ROOT_VIEWPORT_WIDTH, typeof (root as { width?: unknown }).width === 'number' ? ((root as { width: number }).width) : 0) : 0;
    // Viewport = ukuran board SEBELUM mount (stabilitas layout dan golden).
    if (board) await page.setViewportSize(boardViewport(root?.type === 'board' ? board : { width: freeWidth, height: 'hug' }));
    // Fungsi ini berjalan di halaman Chromium (lihat RENDER_PAGE_HTML), bukan di Node.
    const result: RenderResult = await page.evaluate(
      ({ doc, boardId, fonts, icons, allowGlyphs, motion }) =>
        (
          globalThis as unknown as { __lakarRender(d: unknown, id: string, f: unknown, i: unknown, a: unknown, m: unknown): Promise<RenderResult> }
        ).__lakarRender(doc, boardId, fonts, icons, allowGlyphs, motion),
      { doc, boardId, fonts, icons, allowGlyphs: [...allowGlyphs], motion },
    );
    if (!result.ok && result.code === 'NOT_FOUND') {
      throw notFound(result.message, ASSET_HINT);
    }
    if (!result.ok && result.code === 'ICON_UNKNOWN') {
      throw new LakarError('ICON_UNKNOWN', result.message, {
        hint: 'perbaiki node icon lewat execute (update(id, {icon})) dengan nama kanonik; cari dengan iconSearch / icon_search',
        retryable: false,
      });
    }
    if (!result.ok) {
      const ownMissing = [...new Set(result.missing.map((m) => m.family))].filter((f) => own.faces.some((x) => x.family.toLowerCase() === f.toLowerCase()));
      // A document font whose file cannot be loaded (not a character outside its range, which the message already names).
      if (ownMissing.length && !result.glyphs) {
        throw new LakarError('FONT_MISSING', `The font file for ${ownMissing.map((f) => `"${f}"`).join(', ')} is missing from this file's assets or can't be read.`, {
          hint: `Import the page again, add the font file again with setFonts, or change \`family\` on those texts to an installed font (${this.#opts.fonts.families().join(', ')}) and remove this one with setFonts({${JSON.stringify(ownMissing[0])}: null}).`,
          retryable: false,
        });
      }
      throw new LakarError('FONT_MISSING', result.message, {
        hint:
          `keluarga terdaftar: ${this.#opts.fonts.families().join(', ')}. ` +
          'Font hanya mencakup subset latin + latin-ext; untuk simbol/panah/emoji pakai node icon (AD-9).',
        retryable: false,
      });
    }
    // Board `height:'hug'`: viewport disamakan dengan tinggi terukur (screenshot board utuh, tanpa potongan viewport).
    if (root?.type === 'board' && board && board.height === 'hug') await page.setViewportSize(boardViewport({ width: board.width, height: result.measure.height }));
    // Node bebas: viewport mengikuti ukuran terukurnya (lebar minimum tetap lapang supaya tidak ada pembungkusan ulang).
    else if (root && root.type !== 'board') await page.setViewportSize(boardViewport({ width: Math.max(freeWidth, result.measure.width), height: result.measure.height }));
    return result.measure;
  }

  async #hook(lease: Lease): Promise<void> {
    if (this.#opts.onLease) await this.#opts.onLease(lease.page);
  }

  /** Potret target pada DOM yang sudah dirender/dibekukan; validasi nol-size sama untuk screenshot dan frame video. */
  async #captureTarget(page: Page, doc: ResolvedDocument, boardId: string, target: string, scale: 1 | 2): Promise<Uint8Array> {
    const el = page.locator(`[${NODE_ATTR}="${target}"]`);
    // Elemen tidak ada / tanpa luas: kesalahan permintaan, bukan kerusakan halaman (locator akan menunggu sampai timeout).
    const box = (await el.count()) === 1 ? await el.boundingBox() : null;
    if (!box) throw notFound(`node ${target} tidak ada di board ${boardId}`, 'pakai ID dari created[] execute atau inspect');
    // Board `height:'hug'` tanpa anak flow terukur 0 px: potret dengan lantai tinggi 1 px (model tidak diubah —
    // board kosong tetap 0 secara semantik; hanya screenshot/video yang diberi lantai). Viewport sudah ≥ 1 px (boardViewport).
    if (target === boardId && box.width >= 0.5 && box.height < 0.5 && findBoard(doc, boardId)?.height === 'hug') {
      const clip = { x: box.x, y: box.y, width: box.width, height: HUG_SCREENSHOT_MIN_HEIGHT };
      const buf = await page.screenshot({ type: 'png', clip, scale: scale === 2 ? 'device' : 'css', animations: 'allow', caret: 'hide' });
      return new Uint8Array(buf);
    }
    if (box.width < 0.5 || box.height < 0.5) {
      throw new LakarError('SCHEMA_INVALID', `node ${target} berukuran ${box.width}×${box.height}, tidak bisa dipotret`, { hint: 'potret parent-nya atau board' });
    }
    const buf = await el.screenshot({ type: 'png', scale: scale === 2 ? 'device' : 'css', animations: 'allow', caret: 'hide' });
    return new Uint8Array(buf);
  }

  /**
   * Potret frame video pada viewport layout yang stabil. Berbeda dengan screenshot tunggal (mengikuti bounding box
   * visual setelah transform), video harus berdimensi tetap: clip memakai bounds hasil pass `measure` sebelum animasi
   * diaktifkan. Akibatnya transform translate/rotate/scale terlihat sebagai gerakan di dalam kamera tetap.
   */
  async #captureVideoFrame(page: Page, measure: BoardMeasure, doc: ResolvedDocument, boardId: string, target: string, scale: 1 | 2): Promise<Uint8Array> {
    const bounds = target === boardId ? { x: 0, y: 0, width: measure.width, height: measure.height } : measure.nodes.find((n) => n.id === target);
    if (!bounds) throw notFound(`node ${target} tidak ada di board ${boardId}`, 'pakai ID dari created[] execute atau inspect');
    const height = target === boardId && bounds.height < 0.5 && findBoard(doc, boardId)?.height === 'hug' ? HUG_SCREENSHOT_MIN_HEIGHT : bounds.height;
    if (bounds.width < 0.5 || height < 0.5) {
      throw new LakarError('SCHEMA_INVALID', `node ${target} berukuran ${bounds.width}×${bounds.height}, tidak bisa dipotret`, { hint: 'potret parent-nya atau board' });
    }
    const clip = { x: bounds.x, y: bounds.y, width: bounds.width, height };
    const buf = await page.screenshot({ type: 'png', clip, scale: scale === 2 ? 'device' : 'css', animations: 'allow', caret: 'hide', omitBackground: true });
    return new Uint8Array(buf);
  }

  screenshot(doc: ResolvedDocument, boardId: string, opts: ScreenshotOptions = {}): Promise<Uint8Array> {
    const scale = opts.scale ?? 1;
    const target = opts.nodeId ?? boardId;
    return this.#pool.lease(async (lease) => {
      await this.#hook(lease);
      const page = scale === 2 ? await lease.page2() : lease.page;
      // Screenshot tidak pernah memakai allowGlyphs: glyph di luar font tetap FONT_MISSING (AD-6).
      await this.#renderOnPage(page, doc, boardId, [], { presets: ANIMATION_PRESETS, animationMode: 'static', ...(opts.time !== undefined ? { animationTimeMs: opts.time } : {}) });
      return this.#captureTarget(page, doc, boardId, target, scale);
    });
  }

  /**
   * Render video frame-stepped. Setiap frame memakai pass static yang sama dengan screenshot(time), lalu PNG hasil
   * kompositor dikirim kembali ke halaman yang sama untuk diencode WebCodecs+Mediabunny. Encode incremental menjaga
   * memori tetap kecil; output dibatalkan bila salah satu frame gagal.
   */
  video(doc: ResolvedDocument, boardId: string, opts: VideoOptions = {}): Promise<VideoResult> {
    const settings = videoSettings(opts);
    const scale = opts.scale ?? 1;
    const target = opts.nodeId ?? boardId;
    const timeoutMs = videoLeaseTimeoutMs(this.#opts.timeoutMs, settings.frames);
    return this.#pool.lease(async (lease) => {
      await this.#hook(lease);
      const page = scale === 2 ? await lease.page2() : lease.page;
      let captureWidth = 0;
      let captureHeight = 0;
      let width = 0;
      let height = 0;
      let encoderStarted = false;
      const cancelEncoder = async () => {
        if (!encoderStarted) return;
        await page
          .evaluate(async () => {
            const enc = (globalThis as unknown as { __lakarVideoEncoder?: { output: { cancel(): Promise<void> } } }).__lakarVideoEncoder;
            delete (globalThis as unknown as { __lakarVideoEncoder?: unknown }).__lakarVideoEncoder;
            if (enc) await enc.output.cancel().catch(() => {});
          })
          .catch(() => {});
      };
      try {
        for (let frame = 0; frame < settings.frames; frame++) {
          const timeMs = (frame * 1000) / settings.fps;
          const measure = await this.#renderOnPage(page, doc, boardId, [], { presets: ANIMATION_PRESETS, animationMode: 'static', animationTimeMs: timeMs });
          if (opts.signal?.aborted) throw new LakarError('EXPORT_FAILED', 'export video dibatalkan', { hint: 'permintaan batch sudah melewati deadline', retryable: true });
          const png = await this.#captureVideoFrame(page, measure, doc, boardId, target, scale);
          const pngSize = readPngSize(png);
          if (frame > 0 && (pngSize.width !== captureWidth || pngSize.height !== captureHeight)) {
            throw new LakarError('EXPORT_FAILED', `dimensi frame video berubah: ${captureWidth}×${captureHeight} → ${pngSize.width}×${pngSize.height}`, { hint: 'video memakai viewport layout tetap; ini indikasi bug render — laporkan dokumennya', retryable: true });
          }
          if (frame === 0) {
            captureWidth = pngSize.width;
            captureHeight = pngSize.height;
            // H.264 4:2:0 mensyaratkan dimensi genap. MP4 diberi padding putih satu px bila perlu;
            // WebM/VP9 dapat mempertahankan dimensi ganjil apa adanya.
            width = settings.format === 'mp4' && captureWidth % 2 ? captureWidth + 1 : captureWidth;
            height = settings.format === 'mp4' && captureHeight % 2 ? captureHeight + 1 : captureHeight;
            await page.evaluate(async ({ format, codec, fps, bitrate }) => {
              const loadMediabunny = (globalThis as unknown as { __lakarMediabunny: () => Promise<any> }).__lakarMediabunny;
              const M = await loadMediabunny();
              if (typeof VideoFrame === 'undefined') throw new Error('WebCodecs VideoFrame tidak tersedia di browser render');
              const output = new M.Output({ format: format === 'mp4' ? new M.Mp4OutputFormat() : new M.WebMOutputFormat(), target: new M.BufferTarget() });
              const source = new M.VideoSampleSource({
                codec,
                quality: new M.Quality({ bitrate }),
                alpha: format === 'webm' ? 'keep' : 'discard',
                keyFrameInterval: 2,
              });
              output.addVideoTrack(source, { frameRate: fps });
              await output.start();
              (globalThis as unknown as { __lakarVideoEncoder: unknown }).__lakarVideoEncoder = { M, output, source };
            }, { format: settings.format, codec: settings.codec, fps: settings.fps, bitrate: videoBitrate(width, height, settings.fps) });
            encoderStarted = true;
          }
          await page.evaluate(async ({ png, timestamp, duration, format, outWidth, outHeight }) => {
            const enc = (globalThis as unknown as {
              __lakarVideoEncoder?: {
                M: { VideoSample: new (source: CanvasImageSource, init: { timestamp: number; duration: number }) => { close(): void } };
                source: { add(sample: { close(): void }): Promise<void> };
              };
            }).__lakarVideoEncoder;
            if (!enc) throw new Error('encoder video belum dimulai');
            const bitmap = await createImageBitmap(new Blob([png as unknown as BlobPart], { type: 'image/png' }));
            let sourceCanvas: OffscreenCanvas | undefined;
            let input: CanvasImageSource = bitmap;
            if (format === 'mp4') {
              // H.264 tidak membawa alpha: komposisikan eksplisit di atas putih agar hasil opaque tidak bergantung
              // pada detail konversi alpha decoder/encoder browser.
              sourceCanvas = new OffscreenCanvas(outWidth, outHeight);
              const ctx = sourceCanvas.getContext('2d');
              if (!ctx) throw new Error('canvas 2D tidak tersedia untuk komposit mp4');
              ctx.fillStyle = '#FFFFFF';
              ctx.fillRect(0, 0, outWidth, outHeight);
              ctx.drawImage(bitmap, 0, 0);
              input = sourceCanvas;
            }
            const sample = new enc.M.VideoSample(input, { timestamp, duration });
            try {
              await enc.source.add(sample);
            } finally {
              sample.close();
              bitmap.close();
            }
          }, { png, timestamp: frame / settings.fps, duration: 1 / settings.fps, format: settings.format, outWidth: width, outHeight: height });
          if (opts.signal?.aborted) throw new LakarError('EXPORT_FAILED', 'export video dibatalkan', { hint: 'permintaan batch sudah melewati deadline', retryable: true });
        }
        const data = await page.evaluate(async () => {
          const enc = (globalThis as unknown as {
            __lakarVideoEncoder?: {
              output: { finalize(): Promise<void>; target: { buffer: ArrayBuffer | Uint8Array } };
              source: { close(): void };
            };
          }).__lakarVideoEncoder;
          delete (globalThis as unknown as { __lakarVideoEncoder?: unknown }).__lakarVideoEncoder;
          if (!enc) throw new Error('encoder video belum dimulai');
          enc.source.close();
          await enc.output.finalize();
          const buffer = enc.output.target.buffer;
          return buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
        });
        encoderStarted = false;
        return {
          data,
          width,
          height,
          format: settings.format,
          codec: settings.codec,
          fps: settings.fps,
          frames: settings.frames,
          durationSeconds: settings.frames / settings.fps,
        };
      } catch (e) {
        await cancelEncoder();
        throw e;
      }
    }, { timeoutMs });
  }


  measure(doc: ResolvedDocument, boardId: string, opts: MeasureOptions = {}): Promise<BoardMeasure> {
    return this.#pool.lease(async (lease) => {
      await this.#hook(lease);
      return this.#renderOnPage(lease.page, doc, boardId, opts.allowGlyphs ?? [], { presets: ANIMATION_PRESETS, animationMode: 'measure' });
    });
  }

  /**
   * Snapshot HTML paste (AD-15) di context terisolasi browser yang sama (JavaScript mati, jaringan diblokir; lihat
   * `paste/html-page.ts`). Berjalan di dalam sewa pool: batas waktu dan antrean sama dengan render. Halaman sewaan
   * tidak disentuh; context paste selalu ditutup.
   */
  snapshotHtml(html: string, opts: { width: number }): Promise<HtmlSnapshot> {
    return this.#pool.lease(async (lease) => {
      const browser = lease.page.context().browser();
      if (!browser) throw new Error('browser render tidak tersedia untuk paste HTML');
      return snapshotHtml(browser, html, { width: opts.width, fonts: this.#opts.fonts, timeoutMs: this.#opts.timeoutMs });
    });
  }

  /**
   * Public web page → capture contents (Import from URL; `paste/page-capture.ts`). Runs in browsers of its own without a
   * network, so the render pool stays free. Site scripts need Chromium's process sandbox unless `importScripts` is `on`.
   */
  async capturePage(page: { html: string; url: string }, opts: Omit<PageCaptureOptions, 'timeoutMs' | 'scripts' | 'generics'>): Promise<string> {
    while (this.#importing >= IMPORTS_MAX) await new Promise<void>((r) => this.#waiting.push(r));
    this.#importing++;
    try {
      const mode = this.#opts.importScripts ?? 'auto';
      const launch = async (): Promise<Browser> => {
        if (this.#closed) throw new Error('the renderer is closed');
        const args = [...CHROMIUM_ARGS, ...ISOLATED_BROWSER_ARGS];
        const sandboxed = this.#noSandbox
          ? undefined
          : await this.#launch({ args, chromiumSandbox: true }).catch((e: unknown) => {
              if (!/sandbox/i.test(errorMessage(e))) throw e;
              this.#noSandbox = true;
              return undefined;
            });
        const browser = sandboxed ?? (await this.#launch({ args }));
        if (this.#closed) await browser.close().catch(() => {});
        this.#guests.add(browser);
        browser.on('disconnected', () => this.#guests.delete(browser));
        return browser;
      };
      // Only a real start tells whether this host has the sandbox; that browser is used for the first attempt.
      let ready: Browser | undefined = mode === 'auto' && !this.#noSandbox ? await launch() : undefined;
      const scripts = mode === 'on' || (mode === 'auto' && !this.#noSandbox);
      return await capturePage(
        async () => {
          const first = ready;
          ready = undefined;
          return first ?? launch();
        },
        page,
        { ...opts, scripts, generics: (this.#generics ??= genericFonts(this.#opts.fonts)) },
      );
    } finally {
      this.#importing--;
      this.#waiting.shift()?.();
    }
  }

  /**
   * Potret prototype kode (spec-code-prototype; `code-prototype-page.ts`). JS halaman berjalan, jadi dipakai browser
   * terpisah dengan sandbox proses Chromium (browser pool berjalan tanpanya). Host tanpa sandbox: isi `trusted`
   * (dokumen lokal) memakai context terisolasi di browser pool; isi dari room (bisa tulisan orang lain) ditolak.
   */
  shootPrototype(html: string, { trusted, ...opts }: Omit<PrototypeShotOptions, 'timeoutMs'> & { trusted: boolean }): Promise<PrototypeShot> {
    // Load CDN + klik butuh waktu lebih dari render board; context ditutup sebelum sewa habis.
    const timeoutMs = Math.max(this.#opts.timeoutMs, 30_000);
    return this.#pool.lease(async (lease) => {
      const own = this.#noSandbox
        ? undefined
        : await this.#launch({ chromiumSandbox: true }).catch((e: unknown) => {
            // Hanya kegagalan sandbox yang diingat; galat sesaat (memori, timeout) dicoba lagi di potret berikutnya.
            if (/sandbox/i.test(errorMessage(e))) this.#noSandbox = true;
            else if (!trusted) throw e;
            return undefined;
          });
      if (!own) {
        if (!trusted) {
          throw new LakarError('RENDER_FAILED', 'prototype dari room tidak dipotret: Chromium di host ini tidak bisa memakai sandbox proses', {
            hint: 'periksa dengan read_prototype dan mainkan di canvas Lakar, atau aktifkan unprivileged user namespaces di host',
            retryable: false,
          });
        }
      }
      const browser = own ?? lease.page.context().browser();
      if (!browser) throw new Error('browser render tidak tersedia untuk prototype');
      try {
        return await shootPrototype(browser, html, { ...opts, timeoutMs: timeoutMs - 3000 });
      } finally {
        await own?.close().catch(() => {});
      }
    }, { timeoutMs });
  }

  async close(): Promise<void> {
    this.#closed = true;
    await Promise.all([...this.#guests].map((b) => b.close().catch(() => {})));
    await this.#pool.close();
  }
}
