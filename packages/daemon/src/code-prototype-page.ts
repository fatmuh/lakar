// Potret prototype kode (spec-code-prototype) di Chromium daemon: context baru per panggilan, iframe sandbox, dokumen,
// dan CSP yang sama dengan canvas (`buildPrototypeDocument`), jadi kode yang gagal di canvas juga gagal di sini. Browser daemon
// tidak punya DNS (`DAEMON_BROWSER_ARGS`): file CDN diambil Node hanya dari `CODE_PROTOTYPE_HOSTS`, sisanya diblokir.
import type { Browser, Route } from 'playwright-core';
import { CODE_PROTOTYPE_HOSTS, CODE_PROTOTYPE_SANDBOX, LakarError, buildPrototypeDocument, errorMessage } from '@lakar/schema';

const ORIGIN = 'http://lakar-prototype.internal';
const CDN_TIMEOUT_MS = 8_000;
const CDN_MAX_BYTES = 10 * 1024 * 1024;
const REDIRECTS_MAX = 5;
/** Jeda sesudah load dan sesudah tiap klik: transisi dan animasi masuk sempat selesai. */
const SETTLE_MS = 700;
const CONSOLE_MAX = 30;
const CONSOLE_TEXT_MAX = 300;
const FULL_PAGE_MAX = 8000;

export type PrototypeShot = { png: Buffer; width: number; height: number; scrollHeight: number; console: string[] };
export type PrototypeShotOptions = {
  width: number;
  height: number;
  /** Selektor yang diklik berurutan sebelum dipotret. */
  click?: readonly string[] | undefined;
  scrollY?: number | undefined;
  fullPage?: boolean | undefined;
  timeoutMs: number;
  asset(sha: string): Promise<{ type: string; body: Buffer } | undefined>;
  fetchFn?: typeof fetch;
};

export const prototypeHostAllowed = (url: string): boolean => {
  try {
    return CODE_PROTOTYPE_HOSTS.includes(new URL(url).origin);
  } catch {
    return false;
  }
};

/**
 * Modul ES hasil redirect: Playwright tidak meneruskan redirect ke `route`, jadi URL asal dijawab modul yang mengekspor
 * ulang URL akhirnya. Tanpa ini `import './x.js'` di dalamnya dicari di folder yang salah. Selain modul → undefined.
 */
function moduleAlias(finalUrl: string, type: string, body: Buffer): Buffer | undefined {
  if (!/javascript/i.test(type)) return undefined;
  const js = body.toString('utf8');
  if (!/(^|[;}\n])\s*(export\s*[{*]|export\s+\w|import\s*["'{*]|import\s+\w)/.test(js)) return undefined;
  const url = JSON.stringify(finalUrl);
  return Buffer.from(`export * from ${url};${/\bexport\s+default\b|\bas\s+default\b/.test(js) ? `export { default } from ${url};` : ''}`);
}

/** Ambil file CDN; setiap langkah redirect harus tetap di host yang diizinkan. */
async function fetchCdn(url: string, fetchFn: typeof fetch): Promise<{ status: number; type: string; body: Buffer } | undefined> {
  const signal = AbortSignal.timeout(CDN_TIMEOUT_MS);
  let at = url;
  for (let i = 0; i <= REDIRECTS_MAX; i++) {
    if (!prototypeHostAllowed(at)) return undefined;
    // User-Agent browser: Google Fonts memilih format font darinya.
    const res = await fetchFn(at, { redirect: 'manual', signal, headers: { 'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36' } });
    const next = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null;
    if (next) {
      await res.body?.cancel().catch(() => {});
      at = new URL(next, at).href;
      continue;
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of res.body ?? []) {
      size += (chunk as Uint8Array).byteLength;
      if (size > CDN_MAX_BYTES) return undefined;
      chunks.push(chunk as Uint8Array);
    }
    const type = res.headers.get('content-type') ?? 'application/octet-stream';
    const body = Buffer.concat(chunks);
    return { status: res.status, type, body: at === url ? body : (moduleAlias(at, type, body) ?? body) };
  }
  return undefined;
}

/** Potret `html`. Context selalu ditutup; lewat `timeoutMs` ditutup paksa (skrip macet tidak menahan sewa pool). */
export async function shootPrototype(browser: Browser, html: string, opts: PrototypeShotOptions): Promise<PrototypeShot> {
  const context = await browser.newContext({ viewport: { width: Math.round(opts.width), height: Math.round(opts.height) }, deviceScaleFactor: 1, serviceWorkers: 'block' });
  const timer = setTimeout(() => void context.close().catch(() => {}), opts.timeoutMs);
  const log: string[] = [];
  const note = (kind: string, text: string) => {
    const line = `${kind}: ${text.replace(/\s+/g, ' ').slice(0, CONSOLE_TEXT_MAX)}`;
    if (log.length < CONSOLE_MAX && !log.includes(line)) log.push(line);
  };
  try {
    context.setDefaultTimeout(opts.timeoutMs);
    // Navigasi ulang (mis. `location.reload()` atau pindah halaman) tidak dilayani.
    const once = new Set([`${ORIGIN}/`, `${ORIGIN}/page`]);
    await context.route('**/*', async (route: Route) => {
      const url = route.request().url();
      if (once.delete(url)) {
        const body = url.endsWith('/page')
          ? buildPrototypeDocument(html, { assetOrigin: ORIGIN })
          : `<!doctype html><style>html,body{margin:0;height:100%}iframe{display:block;width:100%;height:100%;border:0}</style><iframe sandbox="${CODE_PROTOTYPE_SANDBOX}" src="/page"></iframe>`;
        return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body });
      }
      const sha = url.startsWith(`${ORIGIN}/assets/`) ? url.slice(`${ORIGIN}/assets/`.length) : undefined;
      const asset = sha ? await opts.asset(sha).catch(() => undefined) : undefined;
      if (asset) return route.fulfill({ status: 200, contentType: asset.type, body: asset.body });
      if (prototypeHostAllowed(url) && route.request().method() === 'GET') {
        const file = await fetchCdn(url, opts.fetchFn ?? fetch).catch(() => undefined);
        // Origin dokumen opaque (`null`): module script dan font butuh CORS terbuka, seperti dari CDN aslinya.
        if (file) return route.fulfill({ status: file.status, contentType: file.type, headers: { 'access-control-allow-origin': '*' }, body: file.body });
      }
      note('blocked', url);
      return route.abort('blockedbyclient');
    });
    const page = await context.newPage();
    page.on('console', (m) => (m.type() === 'error' || m.type() === 'warning') && note(m.type(), m.text()));
    page.on('pageerror', (e) => note('error', errorMessage(e)));
    await page.goto(`${ORIGIN}/`, { waitUntil: 'load' });
    const frame = page.frames().find((f) => f !== page.mainFrame());
    if (!frame) throw new Error('iframe prototype tidak dimuat');
    await page.waitForTimeout(SETTLE_MS);
    for (const selector of opts.click ?? []) {
      try {
        await frame.locator(selector).first().click({ timeout: 2000 });
      } catch (e) {
        throw new LakarError('NOT_FOUND', `elemen ${JSON.stringify(selector)} tidak bisa diklik di prototype`, { hint: `${errorMessage(e).split('\n')[0]}; pakai selektor CSS elemen yang terlihat` });
      }
      await page.waitForTimeout(SETTLE_MS);
    }
    if (opts.scrollY !== undefined) {
      await frame.evaluate((y) => (globalThis as unknown as { scrollTo(o: object): void }).scrollTo({ top: y, behavior: 'instant' }), opts.scrollY);
      await page.waitForTimeout(SETTLE_MS);
    }
    const scrollHeight = await frame.evaluate<number>('document.documentElement.scrollHeight');
    let height = Math.round(opts.height);
    if (opts.fullPage) {
      // Viewport ditinggikan (bukan `fullPage` Playwright) supaya reveal saat scroll ikut terpicu.
      height = Math.min(FULL_PAGE_MAX, Math.max(height, scrollHeight));
      await page.setViewportSize({ width: Math.round(opts.width), height });
      await page.waitForTimeout(SETTLE_MS);
    }
    const png = await page.screenshot({ type: 'png', caret: 'hide' });
    return { png, width: Math.round(opts.width), height, scrollHeight, console: log };
  } finally {
    clearTimeout(timer);
    await context.close().catch(() => {});
  }
}
