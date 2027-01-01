// Halaman web publik → isi capture, untuk Import from URL (spec-browser-capture). Halaman dibuka di context Chromium baru:
// - Skrip halaman tidak pernah berjalan: CSP `script-src 'none'` yang dipasang daemon, dan berkas skrip ditolak.
// - Chromium tidak menyentuh jaringan. CSS, gambar, dan font diambil lewat `fetch` daemon (anti-SSRF, `url-fetch.ts`)
//   dengan batas jumlah, ukuran, dan waktu; selain itu dibatalkan.
// - Pembacanya skrip yang sama dengan ekstensi Lakar Capture (`packages/viewer/extension/src/page.ts`).
import type { Browser, Route } from 'playwright-core';
import type { ResourceFetch } from '../url-fetch.js';

const VIEWPORT_HEIGHT = 900;
const REQUESTS_MAX = 400;
const BYTES_MAX = 60 * 1024 * 1024;
const PARALLEL = 12;
const LOAD_MS = 12_000;
/** Batas waktu keseluruhan; context ditutup paksa sesudahnya. */
export const PAGE_CAPTURE_TIMEOUT_MS = 40_000;
const PAGE_CSP = "default-src 'none'; script-src 'none'; style-src * 'unsafe-inline'; img-src * data: blob:; font-src * data:; connect-src * data: blob:; object-src 'none'; frame-src 'none'; form-action 'none'";

export type PageCaptureOptions = { width: number; /** Isi `page-capture.js`. */ reader: string; fetch: ResourceFetch; timeoutMs?: number };

/**
 * Buang yang melewati penjaga jaringan atau mengganti halaman: `preconnect`/`dns-prefetch` (koneksi dibuka Chromium
 * sendiri), `<meta>` refresh, dan CSP milik situs (menolak pembacaan gambar oleh daemon; CSP kita lebih ketat).
 */
export function inertHtml(html: string): string {
  return html
    .replace(/<link\b[^>]*>/gi, (tag) => (/\brel\s*=\s*["']?[^"'>]*\b(preconnect|dns-prefetch|prefetch|prerender|modulepreload|manifest)\b/i.test(tag) ? '' : tag))
    .replace(/<meta\b[^>]*\bhttp-equiv\s*=\s*["']?\s*(refresh|content-security-policy)[^>]*>/gi, '');
}

export async function capturePage(browser: Browser, page: { html: string; url: string }, opts: PageCaptureOptions): Promise<string> {
  const timeoutMs = opts.timeoutMs ?? PAGE_CAPTURE_TIMEOUT_MS;
  const context = await browser.newContext({ viewport: { width: opts.width, height: VIEWPORT_HEIGHT }, deviceScaleFactor: 1, colorScheme: 'light', reducedMotion: 'reduce', serviceWorkers: 'block', acceptDownloads: false });
  const stop = new AbortController();
  const timer = setTimeout(() => {
    stop.abort();
    void context.close().catch(() => {});
  }, timeoutMs);
  let count = 0;
  let bytes = 0;
  let busy = 0;
  const queue: (() => void)[] = [];
  const turn = async <T>(run: () => Promise<T>): Promise<T> => {
    if (busy >= PARALLEL) await new Promise<void>((r) => queue.push(r));
    busy++;
    try {
      return await run();
    } finally {
      busy--;
      queue.shift()?.();
    }
  };
  const cache = new Map<string, Promise<{ body: Buffer; contentType: string } | undefined>>();
  const load = (url: string) => {
    const hit = cache.get(url);
    if (hit) return hit;
    const got =
      ++count > REQUESTS_MAX
        ? Promise.resolve(undefined)
        : turn(async () => {
            if (stop.signal.aborted || bytes > BYTES_MAX) return undefined;
            const r = await opts.fetch(url, { signal: stop.signal, timeoutMs: LOAD_MS });
            bytes += r.body.length;
            return { body: r.body, contentType: r.contentType };
          }).catch(() => undefined);
    cache.set(url, got);
    return got;
  };
  let served = false;
  try {
    context.setDefaultTimeout(timeoutMs);
    await context.route('**/*', async (route: Route) => {
      const req = route.request();
      if (req.isNavigationRequest()) {
        if (served) return route.abort('blockedbyclient');
        served = true;
        return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', headers: { 'content-security-policy': PAGE_CSP, 'x-dns-prefetch-control': 'off' }, body: inertHtml(page.html) });
      }
      // `fetch` hanya berasal dari pembaca daemon: skrip halaman mati.
      if (!/^(stylesheet|image|font|fetch)$/.test(req.resourceType()) || req.method() !== 'GET') return route.abort('blockedbyclient');
      const got = await load(req.url());
      // Context bisa sudah ditutup saat berkasnya tiba.
      if (!got) return route.abort('failed').catch(() => {});
      return route.fulfill({ status: 200, headers: { 'content-type': got.contentType || 'application/octet-stream', 'access-control-allow-origin': '*' }, body: got.body }).catch(() => {});
    });
    const tab = await context.newPage();
    // Situs dengan berkas lambat tetap dibaca dengan yang sudah tiba.
    await tab.goto(page.url, { waitUntil: 'load', timeout: LOAD_MS }).catch((e: unknown) => {
      if (!served || stop.signal.aborted) throw e;
    });
    const r = (await tab.evaluate(`(() => { ${opts.reader}\n; return LakarCapture.readPage(); })()`)) as { payload?: string; error?: string };
    if (!r.payload) throw new Error(r.error ?? 'halaman tidak terbaca');
    return r.payload;
  } finally {
    clearTimeout(timer);
    stop.abort();
    await context.close().catch(() => {});
  }
}
