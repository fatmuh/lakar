// Baca halaman atau satu elemen → isi clipboard Lakar. Berjalan seluruhnya di browser pengguna.
import { CAPTURE_CONTENT_MAX, CAPTURE_VERSION, captureHtml, packStyles, type CaptureData, type CaptureMode } from '@lakar/codegen/capture';
import { SNAPSHOT_DEPTH_MAX, SNAPSHOT_ELEMENTS_MAX, SPEC_PROPS, STYLE_PROPS } from '@lakar/codegen/html-snapshot';
import snapshot from 'virtual:snapshot';
import { collectImages } from './images';
import { toBase64, type ImageAnswer } from './messages';

/** Pesan yang boleh ditampilkan apa adanya ke pengguna. */
export class CaptureError extends Error {}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Warna tanpa transparansi (`rgba(…, 0.5)` dan `… / 0.5)` bukan). */
const opaque = (color: string) => color !== 'transparent' && !/^rgba\(.*,\s*0?\.?\d*\)$/.test(color.replace(/,\s*1\)$/, ')').replace(/^rgba(?=\([^,]+,[^,]+,[^,]+\)$)/, 'rgb')) && !/\/\s*0?\.?\d+%?\)$/.test(color);

/** Warna latar padat terdekat dari `el` ke atas; latar halaman bila tidak ada. */
function backdrop(el: Element | null): string {
  for (let e = el; e; e = e.parentElement ?? ((e.getRootNode() as ShadowRoot).host || null)) {
    const c = getComputedStyle(e).backgroundColor;
    if (opaque(c)) return c;
  }
  return 'rgb(255, 255, 255)';
}

/** Gulir sekali sampai bawah supaya gambar malas dan animasi muncul ikut termuat, lalu kembali ke atas. */
async function settlePage(): Promise<void> {
  const step = Math.max(300, innerHeight * 0.9);
  const end = performance.now() + 6000;
  for (let y = 0; y < Math.min(document.documentElement.scrollHeight, 40_000) && performance.now() < end; y += step) {
    scrollTo({ top: y, behavior: 'instant' });
    await wait(90);
  }
  scrollTo({ top: 0, behavior: 'instant' });
  const pending = [...document.images].filter((i) => !i.complete);
  await Promise.race([Promise.allSettled(pending.map((i) => i.decode())), wait(1500)]);
  await wait(250);
}

async function gzip(text: string): Promise<string> {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'));
  return toBase64(await new Response(stream).blob());
}

/** Tulis text/plain + text/html. Event `copy` berlaku juga di halaman http, tempat navigator.clipboard tidak ada. */
function copy(html: string, text: string): boolean {
  let wrote = false;
  const onCopy = (e: ClipboardEvent) => {
    e.stopImmediatePropagation();
    e.preventDefault();
    e.clipboardData?.setData('text/html', html);
    e.clipboardData?.setData('text/plain', text);
    wrote = true;
  };
  window.addEventListener('copy', onCopy, true);
  try {
    return document.execCommand('copy') && wrote;
  } finally {
    window.removeEventListener('copy', onCopy, true);
  }
}

export type Captured = { title: string; missing: number; truncated: boolean };

type Options = { skip: (el: Element) => boolean; ask: (url: string) => Promise<ImageAnswer>; /** `part` 0–1 bila kemajuannya diketahui. */ onStep: (text: string, part?: number) => void };

/** Baca halaman atau satu elemen → isi capture (gzip + base64). Dipakai ekstensi dan impor URL daemon (`page.ts`). */
export async function read(
  target: Element | 'page',
  opts: Options,
): Promise<Captured & { payload: string; mode: CaptureMode; address: string }> {
  const mode: CaptureMode = target === 'page' ? 'page' : 'element';
  const at = { x: scrollX, y: scrollY };
  if (mode === 'page') {
    opts.onStep('Loading the whole page…');
    await settlePage();
  }
  opts.onStep('Reading layers…');
  // Beri browser satu frame untuk menampilkan status sebelum pembacaan yang menahan halaman.
  await wait(30);
  const root = target === 'page' ? document.body : target;
  const shadowOf = (el: Element) => (typeof chrome !== 'undefined' && chrome.dom && el instanceof HTMLElement ? chrome.dom.openOrClosedShadowRoot(el) : el.shadowRoot);
  const snap = snapshot({ styleProps: STYLE_PROPS, specProps: SPEC_PROPS, maxElements: SNAPSHOT_ELEMENTS_MAX, maxDepth: SNAPSHOT_DEPTH_MAX, capture: true, root, skip: opts.skip, shadowOf });
  const doc = document.documentElement;
  const size = { width: doc.clientWidth, height: Math.max(doc.scrollHeight, doc.clientHeight) };
  const background = mode === 'page' ? (opaque(getComputedStyle(doc).backgroundColor) ? getComputedStyle(doc).backgroundColor : backdrop(document.body)) : backdrop(root);
  if (mode === 'page') scrollTo({ left: at.x, top: at.y, behavior: 'instant' });
  if (!snap.body) throw new CaptureError('There’s nothing visible to capture here.');
  const el = snap.body;
  const body = mode === 'page' ? el : { ...el, tag: 'body', children: [el], style: {}, spec: {}, text: undefined, img: undefined, svg: undefined, field: undefined, id: undefined, cls: undefined, label: undefined, svgComplex: undefined };
  const { images, missing } = await collectImages(body, opts.ask, (done, total) => opts.onStep(`Copying images… ${done} of ${total}`, done / total));
  const title = document.title.trim() || location.hostname || 'Page';
  // Tanpa query dan hash: bisa memuat token.
  const address = location.origin + location.pathname;
  const data: CaptureData = { v: CAPTURE_VERSION, mode, url: address, title, ...size, background, base: packStyles(body), body, scripts: 0, truncated: snap.truncated, images, missing };
  const payload = await gzip(JSON.stringify(data));
  if (payload.length > CAPTURE_CONTENT_MAX) throw new CaptureError('This is too large to paste. Capture a smaller part of the page.');
  return { title, missing, truncated: snap.truncated, payload, mode, address };
}

export async function capture(target: Element | 'page', opts: Options): Promise<Captured> {
  const { payload, mode, address, ...done } = await read(target, opts);
  if (!copy(captureHtml(payload, mode, 'Captured with Lakar Capture. Update Lakar to paste it as layers.'), `${done.title}\n${address}`)) {
    throw new CaptureError('The browser didn’t allow copying. Click the page once, then try again.');
  }
  return done;
}
