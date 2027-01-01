// Halaman Chromium terisolasi untuk importer paste HTML (AD-15, epic paste-vektor story 4).
// - Context baru per paste: JavaScript halaman mati (`javaScriptEnabled:false`), DPR 1, viewport `width`×800.
// - Jaringan: `context.route('**/*')` hanya melayani dokumen (sekali) dan font Lakar dari origin internal
//   `http://paste.lakar.invalid`; permintaan lain dibatalkan dan dicatat untuk laporan. Data URI tidak lewat jaringan.
// - Snapshot: skrip MILIK DAEMON (`SNAPSHOT_FN`, dijalankan lewat `page.evaluate`, bukan skrip halaman) membaca pohon
//   DOM, kotak, computed style, dan nilai tertulis beberapa properti dari CSSOM, lalu mengembalikan JSON biasa.
// HTML pengguna tidak disimpan di mana pun; snapshot dibuang setelah dipetakan (`html.ts`).
import type { Browser, Route } from 'playwright-core';
import { SNAPSHOT_DEPTH_MAX, SNAPSHOT_ELEMENTS_MAX, SNAPSHOT_FN, SPEC_PROPS, STYLE_PROPS, type BlockedRequest, type HtmlSnapshot, type SnapElement } from '@lakar/codegen/html-snapshot';
import type { FontRegistry } from '../fonts.js';

/** Origin internal halaman paste (tidak pernah ter-resolve; dilayani `route.fulfill`). */
export const PASTE_ORIGIN = 'http://paste.lakar.invalid';
/** Tinggi viewport halaman paste. */
export const PASTE_VIEWPORT_HEIGHT = 800;
/** CSP dokumen paste yang dirakit daemon: script selalu mati, resource hanya font internal dan image data. */
export const PASTE_RENDER_CSP =
  "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src 'self' data:; connect-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'";

// Skrip, properti, dan bentuk snapshot tinggal di @lakar/codegen/html-snapshot: ekstensi browser memakainya juga
// (spec-browser-capture).
export * from '@lakar/codegen/html-snapshot';

/** Prefix dokumen: charset, @font-face semua face terdaftar (dilayani origin internal), reset body, font default. */
export function pastePrefix(fonts: FontRegistry): string {
  const faces: string[] = [];
  for (const family of fonts.families()) {
    const e = fonts.entry(family);
    if (!e) continue;
    for (const w of e.weights)
      for (const st of e.styles)
        for (const subset of ['latin', 'latin-ext'] as const) {
          faces.push(
            `@font-face{font-family:${JSON.stringify(e.family)};font-weight:${w};font-style:${st};font-display:block;` +
              `src:url(${PASTE_ORIGIN}/fonts/${e.id}/${e.id}-${subset}-${w}-${st}.woff2) format("woff2");unicode-range:${e.unicodeRange[subset]}}`,
          );
        }
  }
  return `<!doctype html><meta charset="utf-8"><style>${faces.join('\n')}\nhtml,body{margin:0;padding:0}:root{font-family:Inter}</style>`;
}

export type SnapshotOptions = { width: number; fonts: FontRegistry; timeoutMs?: number; screenshot?: boolean };

/**
 * Render `html` di context terisolasi `browser` dan kembalikan snapshot (+ PNG elemen akar bila `screenshot`, untuk
 * uji piksel). Context selalu ditutup; lewat `timeoutMs` context ditutup paksa supaya evaluate yang macet tidak terus
 * berjalan sesudah sewa pool habis. URL font absolut (origin internal) supaya `<base href>` HTML tidak mengalihkannya.
 */
export async function snapshotHtml(browser: Browser, html: string, opts: SnapshotOptions): Promise<HtmlSnapshot & { png?: Buffer }> {
  const width = Math.max(1, Math.round(opts.width));
  const context = await browser.newContext({ javaScriptEnabled: false, viewport: { width, height: PASTE_VIEWPORT_HEIGHT }, deviceScaleFactor: 1, serviceWorkers: 'block', offline: false });
  const requests: BlockedRequest[] = [];
  const seenRequests = new Set<string>();
  const recordRequest = (type: string, url: string) => {
    const key = `${type}\0${url}`;
    if (seenRequests.has(key)) return;
    seenRequests.add(key);
    requests.push({ type, url });
  };
  let served = false;
  const timer = opts.timeoutMs ? setTimeout(() => void context.close().catch(() => {}), opts.timeoutMs) : undefined;
  try {
    if (opts.timeoutMs) context.setDefaultTimeout(opts.timeoutMs);
    const body = pastePrefix(opts.fonts) + html;
    await context.route('**/*', async (route: Route) => {
      const req = route.request();
      const url = req.url();
      if (url === `${PASTE_ORIGIN}/` && !served && req.isNavigationRequest()) {
        served = true;
        return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', headers: { 'content-security-policy': PASTE_RENDER_CSP }, body });
      }
      const font = url.startsWith(`${PASTE_ORIGIN}/fonts/`) ? /^\/fonts\/([a-z0-9-]+)\/([^/?#]+)$/.exec(new URL(url).pathname) : null;
      const path = font ? opts.fonts.filePath(font[1]!, font[2]!) : undefined;
      if (path) return route.fulfill({ status: 200, contentType: 'font/woff2', path });
      recordRequest(req.resourceType(), url);
      return route.abort('blockedbyclient');
    });
    const page = await context.newPage();
    // CSP dapat menolak resource sebelum network route dipanggil; requestfailed tetap melaporkan URL+jenisnya.
    page.on('requestfailed', (req) => recordRequest(req.resourceType(), req.url()));
    await page.goto(`${PASTE_ORIGIN}/`, { waitUntil: 'load' });
    await page.evaluate('document.fonts.ready.then(() => true)');
    const snap = (await page.evaluate(
      `(${SNAPSHOT_FN})(${JSON.stringify({ styleProps: STYLE_PROPS, specProps: SPEC_PROPS, maxElements: SNAPSHOT_ELEMENTS_MAX, maxDepth: SNAPSHOT_DEPTH_MAX })})`,
    )) as { body?: SnapElement; scripts: number; truncated: boolean };
    // Body tak terlihat (mis. `body{display:none}`): snapshot kosong → importer melapor SCHEMA_INVALID, bukan galat render.
    snap.body ??= { k: 'el', tag: 'body', box: [0, 0, width, 0], style: {}, spec: {}, children: [] };
    let png: Buffer | undefined;
    if (opts.screenshot) {
      const els = snap.body.children.filter((c): c is SnapElement => c.k === 'el');
      const target = els.length === 1 && !snap.body.children.some((c) => c.k === 'text') ? els[0]!.box : snap.body.box;
      png = await page.screenshot({ type: 'png', clip: { x: target[0], y: target[1], width: Math.max(1, target[2]), height: Math.max(1, target[3]) }, fullPage: true, animations: 'disabled', caret: 'hide' });
    }
    return { width, body: snap.body, scripts: snap.scripts, requests, truncated: snap.truncated, ...(png ? { png } : {}) };
  } finally {
    clearTimeout(timer);
    await context.close().catch(() => {});
  }
}
