// A public web page → capture contents, for Import from URL. The page opens in a Chromium of its own (never the render
// pool), with the site's scripts on when the host allows it, so what scripts build comes along, canvases included.
// - Chromium has no way to the network: a dead proxy for every address (loopback too), no DNS, no direct UDP for WebRTC,
//   no service workers, workers, frames or plugins. Every request is answered by the daemon's own `fetch` (anti-SSRF,
//   `url-fetch.ts`), GET only, with limits on count, size and time.
// - A page whose scripts hang, leave the page or empty it is read again without scripts.
// - The reader is the same code as the Lakar Capture extension (`packages/viewer/extension/src/page.ts`). It runs in an
//   isolated world, out of reach of the page's scripts; what it returns is still untrusted.
// - When a page is played, its controls are tried once it has been read: only those that change the page itself
//   (`clicks/safety.ts` there). From then on nothing a click asks for reaches the site: every `fetch` and XHR is answered
//   with nothing, and files only load when the page named them before or when they are plain static files (`calmly`).
//   The page that was read before is what counts when a click goes wrong.
import { promisify } from 'node:util';
import { gunzip, gzip } from 'node:zlib';
import { MOTION_CLOCK, QUIET_NETWORK } from '@lakar/codegen/capture-motion/clock';
import { CAPTURE_JSON_MAX, type CaptureClicks, type ClickReason } from '@lakar/codegen/capture';
import type { Browser, Frame, Page, Request, Route } from 'playwright-core';
import type { ResourceFetch } from '../url-fetch.js';
import type { GenericFontFiles } from './generic-fonts.js';

const [unzip, zip] = [promisify(gunzip), promisify(gzip)];

/** Window height when the caller does not know the user's screen. */
const VIEWPORT_HEIGHT = 900;
const REQUESTS_MAX = 800;
const BYTES_MAX = 80 * 1024 * 1024;
const PARALLEL = 12;
const LOAD_MS = 12_000;
/** After loading: wait until requests have been quiet this long, and at most `QUIET_MAX`. */
const QUIET_MS = 500;
const QUIET_MAX = 4_000;
/** After scrolling: how long the page may keep building before it is read anyway. */
const BUILT_MAX = 8_000;
/** Time for the attempt with scripts; a page that hangs leaves enough for the attempt without. */
export const SCRIPTS_TIMEOUT_MS = 40_000;
/** Time for playing a page to record its motion, and what of it is kept for reading the layers afterwards. */
export const PLAY_TIMEOUT_MS = 82_000;
const PLAY_READ_MS = 22_000;
/** After that: time for trying the controls of the page, and what of it playing a page that has some must leave. */
export const CONTROLS_MS = 20_000;
const CONTROLS_KEEP_MS = 12_000;
/** Less than this is not worth starting. */
const CONTROLS_LEAST_MS = 2_500;
/** Time for everything together; the browser is closed after it. */
export const PAGE_CAPTURE_TIMEOUT_MS = 75_000;
const REST = "style-src * 'unsafe-inline'; img-src * data: blob:; media-src 'none'; object-src 'none'; frame-src 'none'; child-src 'none'; worker-src 'none'; manifest-src 'none'; form-action 'none'";
const STILL_CSP = `default-src 'none'; script-src 'none'; font-src * data:; connect-src * data: blob:; ${REST}`;
const SCRIPTS_CSP = `default-src 'none'; script-src http: https: data: blob: 'unsafe-inline' 'unsafe-eval'; font-src * data: blob:; connect-src http: https: data: blob:; webrtc 'block'; ${REST}`;

/** Chromium switches that leave it without a network. Port 9 (discard) has no listener. */
export const ISOLATED_BROWSER_ARGS = [
  '--proxy-server=127.0.0.1:9',
  '--proxy-bypass-list=<-loopback>',
  '--host-resolver-rules=MAP * ~NOTFOUND',
  '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
  '--disable-blink-features=WebTransport',
  '--dns-prefetch-disable',
  '--disable-background-networking',
  '--enable-unsafe-swiftshader',
] as const;

/** Runs before the page's scripts: canvases stay readable, closed shadow roots open, direct connections gone. */
const PREPARE = `(() => {
  for (const k of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'WebTransport', 'SharedWorker', 'Worker', 'EventSource']) { try { delete globalThis[k]; } catch {} }
  const context = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type, attrs) { return context.call(this, type, /^(experimental-)?webgl2?$/.test(type) ? { ...attrs, preserveDrawingBuffer: true } : attrs); };
  // Every file comes through the daemon with permission to be read, so a picture drawn on a canvas never locks it.
  const src = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src');
  Object.defineProperty(HTMLImageElement.prototype, 'src', { ...src, set(v) { if (!this.hasAttribute('crossorigin')) this.crossOrigin = 'anonymous'; src.set.call(this, v); } });
  // What appeared while scrolling stays: many pages hide a section again once it leaves the window.
  const Watch = globalThis.IntersectionObserver;
  if (Watch) globalThis.IntersectionObserver = class IntersectionObserver extends Watch {
    constructor(run, options) {
      const seen = new WeakSet();
      super((entries, self) => {
        const news = entries.filter((e) => e.isIntersecting || !seen.has(e.target));
        for (const e of news) if (e.isIntersecting) seen.add(e.target);
        if (news.length) run.call(self, news, self);
      }, options);
    }
  };
  const attach = Element.prototype.attachShadow;
  Element.prototype.attachShadow = function (init) { return attach.call(this, { ...init, mode: 'open' }); };
})()`;

export type PageCaptureOptions = {
  width: number;
  /** Window height (the user's screen). */
  height?: number;
  colorScheme?: 'light' | 'dark';
  /** Content of `page-capture.js`. */
  reader: string;
  fetch: ResourceFetch;
  timeoutMs?: number;
  /** Run the site's scripts. */
  scripts?: boolean;
  /** Play the page and record its motion with the layers (`CaptureData.recording`). One attempt: a page that fails throws. */
  play?: 'playable' | 'both';
  /** With `play`: also collect where layers are while it plays, for `scripts/import-motion-check.mjs`. */
  onTruth?: (samples: unknown) => void;
  /** Fonts that stand in for `system-ui`, `sans-serif` and the like. */
  generics?: GenericFontFiles;
  /** Called with the page still frozen as it was read, e.g. to take a picture of it. Runs once per attempt: `payload` tells which one was kept. With `play` what the controls do is added to it afterwards. */
  onRead?: (page: Page, payload: string) => Promise<void>;
};

/**
 * Removes what would bypass the network guard or replace the page: `preconnect`/`dns-prefetch` (Chromium opens those
 * connections itself), `<meta>` refresh, and the site's own CSP (it blocks the daemon from reading images; ours is stricter).
 */
export function inertHtml(html: string): string {
  return eachTag(html, /<(?:link|meta)\b/gi, (tag) => {
    const drop = /^<link/i.test(tag)
      ? /\brel\s*=\s*["']?[^"'>]{0,200}\b(preconnect|dns-prefetch|prefetch|prerender|modulepreload|manifest)\b/i
      : /\bhttp-equiv\s*=\s*(?:["']\s*)?(refresh|content-security-policy)/i;
    return drop.test(tag) ? '' : tag;
  });
}

/** Style sheets of other hosts can only be looked into (for their `:hover` rules) when the page asked for that. */
const readableStyles = (html: string) =>
  eachTag(html, /<link\b/gi, (tag) => (/\brel\s*=\s*["']?stylesheet/i.test(tag) && !/\bcrossorigin\b/i.test(tag) ? `<link crossorigin="anonymous"${tag.slice(5)}` : tag));

/**
 * Replaces each tag that `open` finds, up to its `>`. Pages can be 10 MB and hostile: this passes over the text once, where
 * `<link[^>]*>` would start again at every `<link` that is never closed.
 */
function eachTag(html: string, open: RegExp, replace: (tag: string) => string): string {
  let out = '';
  let at = 0;
  for (let m = open.exec(html); m; m = open.exec(html)) {
    const end = html.indexOf('>', m.index) + 1;
    if (!end) break;
    out += html.slice(at, m.index) + replace(html.slice(m.index, end));
    at = open.lastIndex = end;
  }
  return out + html.slice(at);
}

/** Parts of a page whose text nobody reads. */
const SILENT = /(script|style|noscript|template|svg|head)\b/iy;
/** Amount of readable text in raw HTML, as a rough measure. One pass, for the same reason as `eachTag`. */
export function htmlTextLength(html: string): number {
  const text: string[] = [];
  // Where the next closing tag of a kind is; only looked up again once it has been passed.
  const closing = new Map<string, number>();
  const closeOf = (name: string, from: number): number => {
    const known = closing.get(name);
    if (known !== undefined && (known < 0 || known >= from)) return known;
    const find = new RegExp(`</${name}\\b`, 'gi');
    find.lastIndex = from;
    const at = find.exec(html)?.index ?? -1;
    closing.set(name, at);
    return at;
  };
  let comments = true;
  let at = 0;
  for (let open = html.indexOf('<'); open >= 0; open = html.indexOf('<', at)) {
    text.push(html.slice(at, open));
    if (comments && html.startsWith('<!--', open)) {
      const end = html.indexOf('-->', open + 4);
      if (end >= 0) {
        at = end + 3;
        continue;
      }
      comments = false;
    }
    SILENT.lastIndex = open + 1;
    const name = SILENT.exec(html)?.[1]?.toLowerCase();
    const close = name ? closeOf(name, open) : -1;
    if (close < 0) text.push(' ');
    const end = html.indexOf('>', close < 0 ? open : close);
    at = end < 0 ? html.length : end + 1;
  }
  text.push(html.slice(at));
  return text.join('').replace(/&[a-z0-9#]+;/gi, 'x').replace(/\s+/g, ' ').trim().length;
}

/** JavaScript world of the reader, apart from the page's own. */
const WORLD = 'lakar';

type Attempt = { payload: string; /** Visible text on the page. */ text: number; /** A script tried to open another page. */ left: boolean };
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Page → capture contents. `launch` starts a browser with `ISOLATED_BROWSER_ARGS`; each attempt gets its own and closes
 * it, so a script that hangs cannot block the next attempt.
 */
export async function capturePage(launch: () => Promise<Browser>, page: { html: string; url: string }, opts: PageCaptureOptions): Promise<string> {
  const end = Date.now() + (opts.timeoutMs ?? (opts.play ? PLAY_TIMEOUT_MS : PAGE_CAPTURE_TIMEOUT_MS));
  const left = () => Math.max(1000, end - Date.now());
  if (opts.play) {
    const played = await attempt(launch, page, opts, !!opts.scripts, Math.min(PLAY_TIMEOUT_MS, left()));
    if (!opts.scripts || played.text >= htmlTextLength(page.html) * 0.5) return played.payload;
    // Much less text than was sent: scripts that only hide menus, or a page that emptied itself. Reading it without them tells.
    const { play: _play, onTruth: _onTruth, onRead: _onRead, ...quiet } = opts;
    const still = await attempt(launch, page, quiet, false, Math.min(PAGE_CAPTURE_TIMEOUT_MS, left())).catch(() => undefined);
    if (still && played.text < still.text * 0.7) throw new Error('the page lost its content while it was played');
    return played.payload;
  }
  let live: Attempt | undefined;
  if (opts.scripts) {
    live = await attempt(launch, page, opts, true, Math.min(SCRIPTS_TIMEOUT_MS, left() * 0.6)).catch(() => undefined);
    if (live && !live.left && live.text >= htmlTextLength(page.html) * 0.5) return live.payload;
  }
  const still = await attempt(launch, page, opts, false, left()).catch((e: unknown) => {
    if (live) return undefined;
    throw e;
  });
  if (live && (!still || (!live.left && live.text >= still.text * 0.7))) return live.payload;
  return still!.payload;
}

async function attempt(launch: () => Promise<Browser>, page: { html: string; url: string }, opts: PageCaptureOptions, scripts: boolean, timeoutMs: number): Promise<Attempt> {
  const stop = new AbortController();
  const browser = await launch();
  const close = () => Promise.race([browser.close().catch(() => {}), wait(3000)]);
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_r, reject) => {
    timer = setTimeout(() => {
      stop.abort();
      reject(new Error(`the page took longer than ${Math.round(timeoutMs / 1000)} seconds`));
    }, timeoutMs);
  });
  try {
    return await Promise.race([read(browser, page, opts, scripts, stop.signal, timeoutMs), late]);
  } finally {
    clearTimeout(timer);
    stop.abort();
    await close();
  }
}

async function read(browser: Browser, page: { html: string; url: string }, opts: PageCaptureOptions, scripts: boolean, stop: AbortSignal, timeoutMs: number): Promise<Attempt> {
  const start = Date.now();
  const context = await browser.newContext({
    viewport: { width: opts.width, height: Math.round(opts.height ?? VIEWPORT_HEIGHT) },
    deviceScaleFactor: 1,
    colorScheme: opts.colorScheme ?? 'light',
    reducedMotion: opts.play ? 'no-preference' : 'reduce',
    serviceWorkers: 'block',
    acceptDownloads: false,
  });
  context.setDefaultTimeout(timeoutMs);
  const files = loader(opts.fetch, stop);
  let served = false;
  let left = false;
  /** Set when controls are about to be tried: addresses of files the page had named by then. */
  let calm: ReadonlySet<string> | undefined;
  let tab: Page | undefined;
  await context.route('**/*', async (route: Route) => {
    const req = route.request();
    if (req.isNavigationRequest()) {
      const top = tab !== undefined && frameOf(req) === tab.mainFrame();
      if (served || !top) {
        if (top) left = true;
        return route.abort('blockedbyclient').catch(() => {});
      }
      served = true;
      return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', headers: { 'content-security-policy': scripts ? SCRIPTS_CSP : STILL_CSP, 'x-dns-prefetch-control': 'off' }, body: opts.play ? readableStyles(inertHtml(page.html)) : inertHtml(page.html) });
    }
    if (calm && !calmly(req, calm, files)) {
      const origin = req.headers().origin;
      return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': origin ?? '*', ...(origin ? { 'access-control-allow-credentials': 'true' } : {}) } }).catch(() => {});
    }
    // Without scripts, `fetch` only comes from the reader.
    if (!(scripts ? /^(stylesheet|image|font|fetch|xhr|script)$/ : /^(stylesheet|image|font|fetch)$/).test(req.resourceType()) || req.method() !== 'GET') return route.abort('blockedbyclient').catch(() => {});
    const own = opts.generics?.file(req.url());
    if (own) return route.fulfill({ status: 200, headers: { 'content-type': 'font/woff2', 'access-control-allow-origin': '*' }, body: own }).catch(() => {});
    const got = await files.load(req.url(), req.resourceType());
    // The context may already be closed when the file arrives.
    if (!got) return route.abort('failed').catch(() => {});
    const origin = req.headers().origin;
    return route
      .fulfill({ status: 200, headers: { 'content-type': got.contentType || 'application/octet-stream', 'access-control-allow-origin': origin ?? '*', ...(origin ? { 'access-control-allow-credentials': 'true' } : {}) }, body: got.body })
      .catch(() => {});
  });
  if (scripts) {
    await context.routeWebSocket(/.*/, (ws) => void ws.close());
    await context.addInitScript(PREPARE);
  }
  if (opts.play) await context.addInitScript(`${QUIET_NETWORK};${MOTION_CLOCK}`);
  tab = await context.newPage();
  const main = tab;
  const session = await context.newCDPSession(main);
  if (opts.play) {
    // The recorder has to be there before the first script of the page.
    await session.send('Page.enable');
    await session.send('Page.addScriptToEvaluateOnNewDocument', { worldName: WORLD, source: `${opts.reader}\n;globalThis.LakarCapture = LakarCapture; LakarCapture.startRecording(${JSON.stringify({ truth: opts.onTruth !== undefined })});` });
  }
  context.on('page', (p) => {
    if (p !== main) void p.close().catch(() => {});
  });
  // A site with slow files is still read with what has arrived.
  await main.goto(page.url, { waitUntil: 'load', timeout: LOAD_MS }).catch((e: unknown) => {
    if (!served || stop.aborted) throw e;
  });
  const quiet = async (until = Date.now() + QUIET_MAX) => {
    while (Date.now() < until && files.quietFor() < QUIET_MS) await wait(100);
  };
  if (scripts) {
    // A script stuck in a loop never answers.
    await Promise.race([session.send('Runtime.evaluate', { expression: '1' }), wait(opts.play ? 15_000 : 3000).then(() => Promise.reject(new Error('the page does not respond')))]);
    await quiet();
  }
  const { frameTree } = await session.send('Page.getFrameTree');
  const { executionContextId: contextId } = await session.send('Page.createIsolatedWorld', { frameId: frameTree.frame.id, worldName: WORLD });
  const run = async (expression: string): Promise<unknown> => {
    const r = await session.send('Runtime.evaluate', { expression, contextId, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description?.split('\n', 1)[0] ?? 'the page could not be read');
    return r.result.value;
  };
  const generics = opts.generics ? { generics: { faces: opts.generics.faces, names: opts.generics.names } } : {};
  if (opts.play) {
    // A page without anything to click is played as long as before.
    const controls = scripts && (await run('LakarCapture.hasControls()')) === true;
    const spent = () => Date.now() - start;
    const budget = Math.max(5000, timeoutMs - spent() - PLAY_READ_MS - (controls ? CONTROLS_KEEP_MS : 0));
    const r = (await run(`LakarCapture.recordPage(${JSON.stringify({ scripts, ...generics, mode: opts.play, budget })})`)) as { payload?: unknown; text?: unknown; error?: unknown; truth?: unknown } | undefined;
    if (typeof r?.payload !== 'string') throw new Error(typeof r?.error === 'string' ? r.error : 'the page could not be read');
    const here = await run('location.href');
    if (left || typeof here !== 'string' || originOf(here) !== originOf(page.url)) throw new Error('the page went somewhere else while it played');
    opts.onTruth?.(r.truth);
    await opts.onRead?.(main, r.payload);
    const text = typeof r.text === 'number' ? r.text : 0;
    const share = Math.min(CONTROLS_MS, timeoutMs - spent() - 2000);
    if (share < CONTROLS_LEAST_MS) return { payload: controls ? await untried(r.payload, 'time') : r.payload, text, left };
    // Nothing may reach the site from here on, until the page has said which files it names itself.
    calm = new Set();
    return { payload: await tryControls(run, r.payload, share, controls, stop, (named) => (calm = named)), text, left };
  }
  await run(`(() => { ${opts.reader}\n; globalThis.LakarCapture = LakarCapture; return LakarCapture.openPage(${JSON.stringify({ scripts, ...generics })}); })()`);
  if (scripts) {
    // A framework takes over the page's HTML after its files arrived, so a quiet network alone is too early.
    const until = Date.now() + BUILT_MAX;
    do {
      await quiet(until);
      await run(`LakarCapture.built(${Math.max(0, until - Date.now())})`);
    } while (Date.now() < until && files.quietFor() < QUIET_MS);
  }
  const r = (await run(`LakarCapture.readPage(${JSON.stringify({ scripts, hold: opts.onRead !== undefined, ...generics })})`)) as { payload?: unknown; text?: unknown; error?: unknown } | undefined;
  if (typeof r?.payload !== 'string') throw new Error(typeof r?.error === 'string' ? r.error : 'the page could not be read');
  const here = await run('location.href');
  if (typeof here !== 'string' || originOf(here) !== originOf(page.url)) left = true;
  await opts.onRead?.(main, r.payload);
  return { payload: r.payload, text: typeof r.text === 'number' ? r.text : 0, left };
}

/** Files that are the same for everyone: the path ends like one and nothing is asked with it. */
const STATIC_FILE = /\.(?:png|jpe?g|jfif|gif|webp|avif|svg|ico|bmp|css|m?js|woff2?|ttf|otf|eot)$/i;
/**
 * Whether a request may be answered while controls are tried. `fetch` only gets what has come already as a picture or a
 * font (the reader copies them that way); nothing is asked of the site for it.
 */
function calmly(req: Request, named: ReadonlySet<string>, files: ReturnType<typeof loader>): boolean {
  if (req.method() !== 'GET') return false;
  const type = req.resourceType();
  const had = files.had(req.url());
  if (type === 'fetch') return had !== undefined && /^(image|font|stylesheet)$/.test(had);
  if (!/^(stylesheet|image|font|script)$/.test(type)) return false;
  if (had !== undefined) return true;
  try {
    const url = new URL(req.url());
    url.hash = '';
    return named.has(url.href) || (!url.search && STATIC_FILE.test(url.pathname));
  } catch {
    return false;
  }
}

/** The same capture with a note that the controls were not read. The page is not unpacked into objects for that. */
async function untried(payload: string, reason: ClickReason): Promise<string> {
  const clicks: CaptureClicks = { switches: [], added: [], base: {}, images: [], controls: [], links: [], skipped: [{ name: 'the controls of the page', reason, count: 1 }] };
  try {
    const json = await unzip(Buffer.from(payload, 'base64'), { maxOutputLength: CAPTURE_JSON_MAX });
    if (json.at(-1) !== 0x7d || json.length < 3) return payload;
    return (await zip(Buffer.concat([json.subarray(0, -1), Buffer.from(`,"clicks":${JSON.stringify(clicks)}}`)]))).toString('base64');
  } catch {
    // Too large or broken: whoever imports it says so.
    return payload;
  }
}

/** The capture with what the controls of the page do, or as it was when there are none or the page did not survive it. */
async function tryControls(run: (expression: string) => Promise<unknown>, payload: string, ms: number, controls: boolean, stop: AbortSignal, allow: (named: ReadonlySet<string>) => void): Promise<string> {
  const late = new AbortController();
  // A click can send a script into a loop that never ends: then the page never answers, and is given up.
  const given = new Promise<undefined>((r) => {
    const timer = setTimeout(() => r(undefined), ms);
    for (const s of [late.signal, stop]) s.addEventListener('abort', () => (clearTimeout(timer), r(undefined)), { once: true });
  });
  const from = Date.now();
  const tried = (async () => {
    const named = await run('LakarCapture.namedFiles()');
    allow(new Set(Array.isArray(named) ? named.filter((u) => typeof u === 'string') : []));
    return run(`LakarCapture.tryControls(${JSON.stringify({ budget: Math.max(1500, ms - 1500 - (Date.now() - from)) })})`);
  })().catch((e: unknown) => ({ error: e instanceof Error ? e.message : String(e) }));
  const r = (await Promise.race([tried, given])) as { payload?: unknown; large?: unknown; error?: unknown } | undefined;
  late.abort();
  if (typeof r?.error === 'string') console.warn(`lakard: import-url without controls: ${r.error.split('\n', 1)[0]}`);
  if (typeof r?.payload === 'string') return r.payload;
  if (r?.large === true) return untried(payload, 'size');
  return r && !('error' in r) ? payload : controls ? untried(payload, 'stopped') : payload;
}

/** A window the page is opening has no frame yet; asking for it throws. */
const frameOf = (req: Request): Frame | undefined => {
  try {
    return req.frame();
  } catch {
    return undefined;
  }
};

const originOf = (url: string) => {
  try {
    return new URL(url).origin;
  } catch {
    return url;
  }
};

/** The only way to the network: `fetch` with limits on count, size and how many run at once. Each address once. */
function loader(fetch: ResourceFetch, stop: AbortSignal) {
  let count = 0;
  let bytes = 0;
  let busy = 0;
  let last = Date.now();
  const queue: (() => void)[] = [];
  const turn = async <T>(run: () => Promise<T>): Promise<T> => {
    if (busy >= PARALLEL) await new Promise<void>((r) => queue.push(r));
    busy++;
    try {
      return await run();
    } finally {
      busy--;
      last = Date.now();
      queue.shift()?.();
    }
  };
  const cache = new Map<string, Promise<{ body: Buffer; contentType: string } | undefined>>();
  const types = new Map<string, string>();
  return {
    /** Milliseconds without a request under way. */
    quietFor: () => (busy || queue.length ? 0 : Date.now() - last),
    /** What an address was loaded as, if it was. */
    had: (url: string) => types.get(url),
    load(url: string, type: string) {
      last = Date.now();
      if (type !== 'fetch' || !types.has(url)) types.set(url, type);
      const hit = cache.get(url);
      if (hit) return hit;
      const got =
        ++count > REQUESTS_MAX
          ? Promise.resolve(undefined)
          : turn(async () => {
              if (stop.aborted || bytes > BYTES_MAX) return undefined;
              const r = await fetch(url, { signal: stop, timeoutMs: LOAD_MS });
              bytes += r.body.length;
              return { body: r.body, contentType: r.contentType };
            }).catch(() => undefined);
      cache.set(url, got);
      return got;
    },
  };
}
