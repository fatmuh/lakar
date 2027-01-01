/// <reference lib="dom" />
// RenderPort adapter: one chromium-headless-shell + a pool of warm pages with exclusive leases (AD-18, `pool.ts`).
// Every screenshot/measure leases one page until it is done; there is no global mutex.
// `browserChannel` option (desktop app): the system Chrome/Edge instead of headless-shell.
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

/** Floor for the screenshot height of a `height:'hug'` board that measures 0 px (no flow children). */
export const HUG_SCREENSHOT_MIN_HEIGHT = 1;

/** Imports from a URL at the same time; each one runs a browser. */
const IMPORTS_MAX = 2;

/** Location of the render dist (entry), served as is to the Chromium page. */
export const RENDER_MODULE_PATH = fileURLToPath(import.meta.resolve('@lakar/render'));
/** Render dist directory: every `./x.js` module is served from here. */
export const RENDER_DIST_DIR = dirname(RENDER_MODULE_PATH);
/** Mediabunny ESM bundle, served as is to the encode page (MPL-2.0, unmodified). */
export const MEDIABUNNY_ENTRY_PATH = fileURLToPath(import.meta.resolve('mediabunny'));
export const MEDIABUNNY_BUNDLE_PATH = join(dirname(dirname(dirname(MEDIABUNNY_ENTRY_PATH))), 'bundles', 'mediabunny.min.mjs');
const RENDER_FILE = /^[a-z0-9-]+\.js$/;

/** Render page bootstrap as a same-origin file: the CSP can forbid inline scripts entirely. */
export const RENDER_PAGE_BOOTSTRAP_JS = `import { renderBoard } from '/render/index.js';
// AD-5/AD-6: render loads the faces it is given; measure after fonts.ready + two rAFs.
// The daemon serves image assets at /assets/<sha256> (asset store <dataDir>/assets).
// The daemon resolves icon glyphs (AD-9) from the @lakar/icons catalog and sends them as JSON data.
// allowGlyphs (AD-8): code points from LC-01a/b findings that may fall outside font coverage, only for the check measure.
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
 * CSP of the document render page (spec-daemon-render-hardening): no inline script/object/frame/form/base navigation,
 * no outgoing connections. Only same-origin modules, the render's inline styles, internal/data fonts and images.
 */
export const RENDER_PAGE_CSP =
  "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'";

/** Internal daemon paths the document render page may request. */
const RENDER_ALLOWED_PATH = /^\/(?:render\/|assets\/|fonts\/)/;

/**
 * SSRF defense in depth for the render page. Internal loopback is not trusted just because it is loopback:
 * a request must be a same-origin GET for a render resource path. Document content has no external fill URLs
 * (image fills are assetId only), so every external origin, including IP literals that get past the host resolver,
 * is cancelled here and in the CSP.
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

/** Contents of the render dist module `file` (only `^[a-z0-9-]+\.js$`), or undefined. */
export async function readRenderModule(file: string): Promise<string | undefined> {
  if (!RENDER_FILE.test(file)) return undefined;
  return readFile(join(RENDER_DIST_DIR, file), 'utf8').catch(() => undefined);
}

/** Mediabunny bundle contents for `/render/mediabunny.js`; undefined when the package is missing or broken. */
export async function readMediabunnyBundle(): Promise<string | undefined> {
  return readFile(MEDIABUNNY_BUNDLE_PATH, 'utf8').catch(() => undefined);
}

/**
 * Arguments only for the daemon's browser (on top of the render `CHROMIUM_ARGS`): Chromium's resolver knows only
 * loopback, so outside host names never resolve from the render page (photos, fonts and so on come only from the daemon
 * on 127.0.0.1, AD-10). URLs with an IP literal skip the resolver; isolation for those comes from the document schema
 * (image fills are only a local sha256 `assetId`, with no URL field), not from this argument.
 */
export const DAEMON_BROWSER_ARGS = ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost'] as const;

/** One system browser candidate: a Playwright channel or an executable path. */
export type BrowserCandidate = { label: string; channel?: 'chrome' | 'msedge'; executablePath?: string };

/** System chromium paths that `auto` tries on Linux (after Chrome and Edge). */
export const LINUX_SYSTEM_CHROMIUM = ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/snap/bin/chromium'] as const;

/** Start of the message when there is no system browser (the desktop app detects it by substring). */
export const BROWSER_NOT_FOUND = 'Chrome atau Edge tidak ditemukan';

/** Candidate order for `channel`: `auto` → Chrome → Edge → (Linux) whichever system chromium exists. */
export function browserCandidates(channel: BrowserChannel, platform: NodeJS.Platform = process.platform, exists: (p: string) => boolean = existsSync): BrowserCandidate[] {
  const chrome: BrowserCandidate = { label: 'Google Chrome', channel: 'chrome' };
  const edge: BrowserCandidate = { label: 'Microsoft Edge', channel: 'msedge' };
  if (channel === 'chrome') return [chrome];
  if (channel === 'msedge') return [edge];
  const system = platform === 'linux' ? LINUX_SYSTEM_CHROMIUM.filter((p) => exists(p)).map((p) => ({ label: `Chromium (${p})`, executablePath: p })) : [];
  return [chrome, edge, ...system];
}

/** Playwright errors for a browser that is not installed (as opposed to one that is installed but fails to start). */
const MISSING = /is not found at|Executable doesn't exist|ENOENT|not installed/i;

/**
 * Start the first system browser among `candidates` that works. None installed → BrowserLaunchError
 * "Chrome atau Edge tidak ditemukan …"; one installed but failing → BrowserLaunchError with the reason per candidate.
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
      `${BROWSER_NOT_FOUND} (tried: ${tried}; LAKAR_BROWSER_CHANNEL=${channel}). Install Google Chrome or Microsoft Edge, then restart Lakar.`,
    );
  }
  throw new BrowserLaunchError(`Chrome/Edge gagal dijalankan (LAKAR_BROWSER_CHANNEL=${channel}): ${failures.join('; ')}`);
}

const ASSET_HINT = 'assetId is the sha256 of an image file in the daemon asset store; import the image first (the asset must be in the store)';

export type ChromiumOptions = {
  browsersPath: string;
  /** Render page URL (GET /render/page), known once the daemon is listening. */
  pageUrl: () => string;
  /** Host time limit per lease (render + screenshot); queueing is limited to 2× this value. */
  timeoutMs: number;
  /** Number of pool pages (default 2). */
  pages?: number;
  /** System browser (`chrome`/`msedge`/`auto`); unset = chromium-headless-shell in `browsersPath`. */
  browserChannel?: BrowserChannel;
  /** Run a site's own scripts during Import from URL (default `auto`: only inside Chromium's process sandbox). */
  importScripts?: ImportScripts;
  /** Local font registry: board faces are resolved before render (AD-10). */
  fonts: FontRegistry;
  /** Icon catalog: glyphs of a board's icon nodes are resolved before render (AD-9). */
  icons: IconCatalogPort<string, IconGlyph>;
  /** Test hook: called at the start of every lease (inside the time limit) with the leased page. */
  onLease?: (page: Page) => Promise<void> | void;
  /**
   * Workspace token (AD-C3): same-origin requests allowed by `renderRequestAllowed` carry
   * `Authorization: Bearer <token>`. Unset = requests pass through as they are (old behavior).
   */
  authToken?: string;
};

export class ChromiumRenderer implements RenderPort<ResolvedDocument> {
  readonly #opts: ChromiumOptions;
  readonly #pool: RenderPool;
  /** This host cannot run Chromium's process sandbox (e.g. userns restricted by AppArmor). */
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
    // C9 (a): Lakar's browser in a cache of its own. Must be set before playwright-core is loaded.
    if (!channel) process.env.PLAYWRIGHT_BROWSERS_PATH = this.#opts.browsersPath;
    const { chromium } = await import('playwright-core');
    const base: LaunchOptions = { headless: true, timeout: this.#opts.timeoutMs, args: [...CHROMIUM_ARGS, ...DAEMON_BROWSER_ARGS], ...extra };
    if (!channel) return chromium.launch(base);
    return launchSystemBrowser((o) => chromium.launch(o), browserCandidates(channel), base, channel);
  }

  /** Warm up every page (does not throw; failure → `status().lastError`). */
  warm(): Promise<void> {
    return this.#pool.warm();
  }

  status(): RenderStatus {
    return this.#pool.status();
  }

  /**
   * Render a board on a leased page. Document errors → non-retryable LakarError (FONT_MISSING / NOT_FOUND /
   * ICON_UNKNOWN; the page stays in use); Playwright failures are thrown as is → the pool drops that page.
   */
  async #renderOnPage(page: Page, doc: ResolvedDocument, boardId: string, allowGlyphs: readonly number[], motion: Record<string, unknown> = {}): Promise<BoardMeasure> {
    // A board, or a free node (v20) through a pseudo wrapper (fonts/icons); free node viewport: its width when a number, otherwise a wide one.
    const root = findRoot(doc, boardId)?.root;
    const board = root ? boardLike(root) : undefined;
    // Document fonts (v26) win over registered ones; their files come from the asset store (`/assets/`).
    const own = documentFaces(board ? fontRequests(board) : [], doc.fonts, '/assets/');
    const optional = board ? runOnlyFonts(board) : new Set<string>();
    const wanted = own.rest.filter((r) => !optional.has(fontKey(r)) || this.#opts.fonts.has(r));
    const fonts: FontFaceSource[] = [...own.faces, ...this.#opts.fonts.resolveFaces(wanted)];
    const icons: IconGlyph[] = board ? iconRefs(board).flatMap((r) => this.#opts.icons.glyph(r.lib, r.icon) ?? []) : [];
    const freeWidth = root && root.type !== 'board' ? Math.max(FREE_ROOT_VIEWPORT_WIDTH, typeof (root as { width?: unknown }).width === 'number' ? ((root as { width: number }).width) : 0) : 0;
    // Viewport = the board size BEFORE mount (stable layout and goldens).
    if (board) await page.setViewportSize(boardViewport(root?.type === 'board' ? board : { width: freeWidth, height: 'hug' }));
    // This function runs in the Chromium page (see RENDER_PAGE_HTML), not in Node.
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
        hint: 'fix the icon node with execute (update(id, {icon})) using a canonical name; find one with iconSearch / icon_search',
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
          `registered families: ${this.#opts.fonts.families().join(', ')}. ` +
          'Fonts cover only the latin + latin-ext subsets; for symbols/arrows/emoji use an icon node (AD-9).',
        retryable: false,
      });
    }
    // `height:'hug'` board: the viewport matches the measured height (whole-board screenshot, not cut by the viewport).
    if (root?.type === 'board' && board && board.height === 'hug') await page.setViewportSize(boardViewport({ width: board.width, height: result.measure.height }));
    // Free node: the viewport follows its measured size (the minimum width stays wide so nothing wraps again).
    else if (root && root.type !== 'board') await page.setViewportSize(boardViewport({ width: Math.max(freeWidth, result.measure.width), height: result.measure.height }));
    return result.measure;
  }

  async #hook(lease: Lease): Promise<void> {
    if (this.#opts.onLease) await this.#opts.onLease(lease.page);
  }

  /** Capture the target from the rendered/frozen DOM; the zero-size check is the same for screenshots and video frames. */
  async #captureTarget(page: Page, doc: ResolvedDocument, boardId: string, target: string, scale: 1 | 2): Promise<Uint8Array> {
    const el = page.locator(`[${NODE_ATTR}="${target}"]`);
    // Element missing or without area: a bad request, not a broken page (a locator would wait until timeout).
    const box = (await el.count()) === 1 ? await el.boundingBox() : null;
    if (!box) throw notFound(`node ${target} is not on board ${boardId}`, 'use an ID from execute created[] or inspect');
    // A `height:'hug'` board without flow children measures 0 px: capture it with a 1 px floor (the model is unchanged:
    // an empty board is still 0 semantically; only the screenshot/video gets the floor). The viewport is already ≥ 1 px (boardViewport).
    if (target === boardId && box.width >= 0.5 && box.height < 0.5 && findBoard(doc, boardId)?.height === 'hug') {
      const clip = { x: box.x, y: box.y, width: box.width, height: HUG_SCREENSHOT_MIN_HEIGHT };
      const buf = await page.screenshot({ type: 'png', clip, scale: scale === 2 ? 'device' : 'css', animations: 'allow', caret: 'hide' });
      return new Uint8Array(buf);
    }
    if (box.width < 0.5 || box.height < 0.5) {
      throw new LakarError('SCHEMA_INVALID', `node ${target} is ${box.width}×${box.height} and cannot be captured`, { hint: 'capture its parent or the board' });
    }
    const buf = await el.screenshot({ type: 'png', scale: scale === 2 ? 'device' : 'css', animations: 'allow', caret: 'hide' });
    return new Uint8Array(buf);
  }

  /**
   * Capture a video frame in a stable layout viewport. Unlike a single screenshot (which follows the visual bounding box
   * after transforms), a video must keep its dimensions: the clip uses bounds from the `measure` pass before animations
   * are enabled. So translate/rotate/scale transforms show up as motion inside a fixed camera.
   */
  async #captureVideoFrame(page: Page, measure: BoardMeasure, doc: ResolvedDocument, boardId: string, target: string, scale: 1 | 2): Promise<Uint8Array> {
    const bounds = target === boardId ? { x: 0, y: 0, width: measure.width, height: measure.height } : measure.nodes.find((n) => n.id === target);
    if (!bounds) throw notFound(`node ${target} is not on board ${boardId}`, 'use an ID from execute created[] or inspect');
    const height = target === boardId && bounds.height < 0.5 && findBoard(doc, boardId)?.height === 'hug' ? HUG_SCREENSHOT_MIN_HEIGHT : bounds.height;
    if (bounds.width < 0.5 || height < 0.5) {
      throw new LakarError('SCHEMA_INVALID', `node ${target} is ${bounds.width}×${bounds.height} and cannot be captured`, { hint: 'capture its parent or the board' });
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
      // Screenshots never use allowGlyphs: glyphs outside the font are still FONT_MISSING (AD-6).
      await this.#renderOnPage(page, doc, boardId, [], { presets: ANIMATION_PRESETS, animationMode: 'static', ...(opts.time !== undefined ? { animationTimeMs: opts.time } : {}) });
      return this.#captureTarget(page, doc, boardId, target, scale);
    });
  }

  /**
   * Render video frame by frame. Every frame uses the same static pass as screenshot(time), then the compositor's PNG
   * is sent back to the same page to be encoded with WebCodecs+Mediabunny. Incremental encoding keeps memory small;
   * the output is cancelled when any frame fails.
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
          if (opts.signal?.aborted) throw new LakarError('EXPORT_FAILED', 'video export cancelled', { hint: 'the batch request is past its deadline', retryable: true });
          const png = await this.#captureVideoFrame(page, measure, doc, boardId, target, scale);
          const pngSize = readPngSize(png);
          if (frame > 0 && (pngSize.width !== captureWidth || pngSize.height !== captureHeight)) {
            throw new LakarError('EXPORT_FAILED', `video frame size changed: ${captureWidth}×${captureHeight} → ${pngSize.width}×${pngSize.height}`, { hint: 'video uses a fixed layout viewport; this points to a render bug, so report the document', retryable: true });
          }
          if (frame === 0) {
            captureWidth = pngSize.width;
            captureHeight = pngSize.height;
            // H.264 4:2:0 requires even dimensions. MP4 gets one px of white padding when needed;
            // WebM/VP9 can keep odd dimensions as they are.
            width = settings.format === 'mp4' && captureWidth % 2 ? captureWidth + 1 : captureWidth;
            height = settings.format === 'mp4' && captureHeight % 2 ? captureHeight + 1 : captureHeight;
            await page.evaluate(async ({ format, codec, fps, bitrate }) => {
              const loadMediabunny = (globalThis as unknown as { __lakarMediabunny: () => Promise<any> }).__lakarMediabunny;
              const M = await loadMediabunny();
              if (typeof VideoFrame === 'undefined') throw new Error('WebCodecs VideoFrame is not available in the render browser');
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
            if (!enc) throw new Error('the video encoder has not started');
            const bitmap = await createImageBitmap(new Blob([png as unknown as BlobPart], { type: 'image/png' }));
            let sourceCanvas: OffscreenCanvas | undefined;
            let input: CanvasImageSource = bitmap;
            if (format === 'mp4') {
              // H.264 carries no alpha: composite over white explicitly so the opaque result does not depend
              // on how the browser's decoder/encoder converts alpha.
              sourceCanvas = new OffscreenCanvas(outWidth, outHeight);
              const ctx = sourceCanvas.getContext('2d');
              if (!ctx) throw new Error('2D canvas is not available for mp4 compositing');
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
          if (opts.signal?.aborted) throw new LakarError('EXPORT_FAILED', 'video export cancelled', { hint: 'the batch request is past its deadline', retryable: true });
        }
        const data = await page.evaluate(async () => {
          const enc = (globalThis as unknown as {
            __lakarVideoEncoder?: {
              output: { finalize(): Promise<void>; target: { buffer: ArrayBuffer | Uint8Array } };
              source: { close(): void };
            };
          }).__lakarVideoEncoder;
          delete (globalThis as unknown as { __lakarVideoEncoder?: unknown }).__lakarVideoEncoder;
          if (!enc) throw new Error('the video encoder has not started');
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
   * HTML paste snapshot (AD-15) in an isolated context of the same browser (JavaScript off, network blocked; see
   * `paste/html-page.ts`). Runs inside a pool lease: same time limit and queue as render. The leased page is not
   * touched; the paste context is always closed.
   */
  snapshotHtml(html: string, opts: { width: number }): Promise<HtmlSnapshot> {
    return this.#pool.lease(async (lease) => {
      const browser = lease.page.context().browser();
      if (!browser) throw new Error('the render browser is not available for HTML paste');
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
   * Capture a code prototype (spec-code-prototype; `code-prototype-page.ts`). The page's JS runs, so this uses a separate
   * browser with Chromium's process sandbox (the pool browser runs without it). On a host without a sandbox, `trusted`
   * content (a local document) uses an isolated context in the pool browser; content from a room (possibly written by someone else) is rejected.
   */
  shootPrototype(html: string, { trusted, ...opts }: Omit<PrototypeShotOptions, 'timeoutMs'> & { trusted: boolean }): Promise<PrototypeShot> {
    // Loading CDNs + clicks takes longer than rendering a board; the context is closed before the lease ends.
    const timeoutMs = Math.max(this.#opts.timeoutMs, 30_000);
    return this.#pool.lease(async (lease) => {
      const own = this.#noSandbox
        ? undefined
        : await this.#launch({ chromiumSandbox: true }).catch((e: unknown) => {
            // Only sandbox failures are remembered; passing errors (memory, timeout) are retried on the next capture.
            if (/sandbox/i.test(errorMessage(e))) this.#noSandbox = true;
            else if (!trusted) throw e;
            return undefined;
          });
      if (!own) {
        if (!trusted) {
          throw new LakarError('RENDER_FAILED', 'a prototype from a room was not captured: Chromium on this host cannot use the process sandbox', {
            hint: 'check it with read_prototype and play it on the Lakar canvas, or enable unprivileged user namespaces on the host',
            retryable: false,
          });
        }
      }
      const browser = own ?? lease.page.context().browser();
      if (!browser) throw new Error('the render browser is not available for prototypes');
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
