// Page images → data URIs in a capture. Fetched through the page first (own site, CORS CDNs), then through the background
// if the user allows it. Large images are scaled down to twice their displayed size.
import { CAPTURE_IMAGE, type CaptureImage } from '@lakar/codegen/capture';
import type { SnapElement } from '@lakar/codegen/html-snapshot';
import { IMAGE_BYTES_MAX, IMAGE_TIMEOUT_MS, toBase64, type ImageAnswer } from './messages';

const PARALLEL = 8;
/** Total image bytes per capture, below Lakar's paste limit. */
const TOTAL_MAX = 18 * 1024 * 1024;
const SIDE_MAX = 2560;
/** Images this small are stored as they are. */
const KEEP_BYTES = 400 * 1024;

type Loaded = CaptureImage & { /** An SVG that CSS fits into its box. */ fluid?: true };
type Want = { url: string; w: number; h: number; vector: boolean; tint?: string; use: ((ref: string, img: Loaded) => void)[] };

const dataUri = (type: string, base64: string) => `data:${type};base64,${base64}`;
const isSvg = (type: string, head: string) => /svg/.test(type) || /^\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*(<!doctype svg[^>]*>\s*)?<svg[\s>]/i.test(head);

export async function fetchBytes(url: string, ask: (url: string) => Promise<ImageAnswer>): Promise<Blob | undefined> {
  if (!/^(https?|data|blob):/i.test(url)) return undefined;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(IMAGE_TIMEOUT_MS), cache: 'force-cache' });
    if (res.ok && res.type !== 'opaque') {
      const blob = await res.blob();
      return blob.size > IMAGE_BYTES_MAX ? undefined : blob;
    }
  } catch {
    // Refused by CORS or the page's CSP: try through the background.
  }
  if (!/^https?:/i.test(url)) return undefined;
  const got = await ask(url);
  return got && decode(got);
}

function decode(got: NonNullable<ImageAnswer>): Blob {
  const s = atob(got.base64);
  const bytes = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i);
  return new Blob([bytes], { type: got.type });
}

async function encode(source: CanvasImageSource, w: number, h: number, type: string): Promise<Blob> {
  const canvas = new OffscreenCanvas(Math.max(1, Math.round(w)), Math.max(1, Math.round(h)));
  canvas.getContext('2d')!.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas.convertToBlob({ type, quality: 0.86 });
}

/** A shape image filled with one color (a `mask-image` icon). */
async function tinted(src: string, color: string): Promise<string | undefined> {
  const img = new Image();
  img.src = src;
  try {
    await img.decode();
    const canvas = new OffscreenCanvas(Math.max(1, img.naturalWidth), Math.max(1, img.naturalHeight));
    const pen = canvas.getContext('2d')!;
    pen.drawImage(img, 0, 0);
    pen.globalCompositeOperation = 'source-in';
    pen.fillStyle = color;
    pen.fillRect(0, 0, canvas.width, canvas.height);
    return dataUri('image/png', await toBase64(await canvas.convertToBlob({ type: 'image/png' })));
  } catch {
    return undefined;
  }
}

/** Without a `viewBox`, an enlarged image only enlarges its canvas; the written size becomes the viewBox. */
function viewBox(attrs: string): string {
  const size = (k: string) => Number.parseFloat(new RegExp(`\\s${k}\\s*=\\s*["']\\s*([\\d.]+)(?:px)?\\s*["']`, 'i').exec(attrs)?.[1] ?? '');
  const [w, h] = [size('width'), size('height')];
  return /\sviewBox\s*=/i.test(attrs) || !w || !h ? '' : ` viewBox="0 0 ${w} ${h}"`;
}

/** Natural size of an SVG: its `width`/`height` attributes, else the viewBox. */
function svgSize(svg: string): [number, number] | undefined {
  const tag = /<svg\b([^>]*)>/i.exec(svg)?.[1] ?? '';
  const size = (k: string) => Number.parseFloat(new RegExp(`\\s${k}\\s*=\\s*["']\\s*([\\d.]+)(?:px)?\\s*["']`, 'i').exec(tag)?.[1] ?? '');
  const vb = /\sviewBox\s*=\s*["']([^"']*)["']/i.exec(tag)?.[1]?.trim().split(/[\s,]+/).map(Number);
  const [w, h] = [size('width') || vb?.[2], size('height') || vb?.[3]];
  return w && h ? [w, h] : undefined;
}

/** An SVG without a width or height of its own has no natural size: CSS fits it into the box, like `contain`. */
const fluid = (svg: string) => {
  const tag = /<svg\b([^>]*)>/i.exec(svg)?.[1] ?? '';
  return /\sviewBox\s*=/i.test(tag) && !/\s(?:width|height)\s*=\s*["']\s*[\d.]+(?:px)?\s*["']/i.test(tag);
};

/** Top-level comma-separated layers of a CSS image list; commas in quotes and brackets do not count. */
function layersOf(list: string): string[] {
  const out = [''];
  let depth = 0;
  let quote = false;
  for (let i = 0; i < list.length; i++) {
    const c = list[i]!;
    if (c === '\\') {
      out[out.length - 1] += c + (list[++i] ?? '');
      continue;
    }
    if (c === '"') quote = !quote;
    else if (!quote && c === '(') depth++;
    else if (!quote && c === ')') depth--;
    if (c === ',' && !quote && !depth) out.push('');
    else out[out.length - 1] += c;
  }
  return out.map((l) => l.trim());
}

/** SVG → PNG at twice the displayed size; failure (e.g. broken SVG) → undefined. */
async function rasterize(svg: string, w: number, h: number): Promise<string | undefined> {
  const k = Math.min(2, SIDE_MAX / Math.max(w, h, 1));
  const img = new Image();
  const sized = svg.replace(/<svg\b([^>]*)>/i, (_m, attrs: string) => `<svg${/xmlns=/.test(attrs) ? '' : ' xmlns="http://www.w3.org/2000/svg"'}${attrs.replace(/\s(width|height)\s*=\s*("[^"]*"|'[^']*')/gi, '')}${viewBox(attrs)} width="${w * k}" height="${h * k}">`);
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(sized)}`;
  try {
    await img.decode();
    return dataUri('image/png', await toBase64(await encode(img, w * k, h * k, 'image/png')));
  } catch {
    return undefined;
  }
}

async function load(want: Want, ask: (url: string) => Promise<ImageAnswer>): Promise<Loaded | undefined> {
  const blob = await fetchBytes(want.url, ask);
  if (!blob?.size) return undefined;
  const head = blob.size < 4_000_000 ? await blob.slice(0, 600).text() : '';
  if (isSvg(blob.type, head)) {
    const svg = await blob.text();
    const size = svgSize(svg);
    // Repeating or natural-size backgrounds: draw at the natural size so they do not stretch.
    const own = !want.vector && size;
    const free = !want.vector && fluid(svg);
    const k = free && size ? Math.min(want.w / size[0], want.h / size[1]) : 1;
    const raster = await rasterize(svg, own ? size[0] * k : want.w, own ? size[1] * k : want.h);
    // A background can only be a raster; an SVG <img> becomes a vector when possible.
    if (!want.vector) return raster ? { src: raster, ...(size ? { size } : {}), ...(free ? { fluid: true as const } : {}) } : undefined;
    return { src: dataUri('image/svg+xml', await toBase64(blob)), ...(raster ? { raster } : {}), ...(size ? { size } : {}) };
  }
  const bitmap = await createImageBitmap(blob).catch(() => undefined);
  if (!bitmap) return undefined;
  const type = blob.type === 'image/jpg' ? 'image/jpeg' : blob.type;
  const need = Math.min(1, Math.max((want.w * 2) / bitmap.width, (want.h * 2) / bitmap.height), SIDE_MAX / Math.max(bitmap.width, bitmap.height));
  const keep = /^image\/(png|jpeg|webp|gif)$/.test(type) && blob.size <= KEEP_BYTES && Math.max(bitmap.width, bitmap.height) <= SIDE_MAX;
  const out = keep ? blob : await encode(bitmap, bitmap.width * need, bitmap.height * need, 'image/webp');
  const size: [number, number] = [bitmap.width, bitmap.height];
  bitmap.close();
  return { src: dataUri(keep ? type : out.type, await toBase64(out)), size };
}

/** Collect, fetch and link every image in `body` (mutates it). Returns the images and the number that could not be read. */
export async function collectImages(body: SnapElement, ask: (url: string) => Promise<ImageAnswer>, onProgress: (done: number, total: number) => void): Promise<{ images: CaptureImage[]; missing: number }> {
  const wants = new Map<string, Want>();
  const images: CaptureImage[] = [];
  const want = (url: string, el: SnapElement, vector: boolean, use: Want['use'][number], tint?: string) => {
    const key = `${vector ? 'v' : 'r'} ${tint ?? ''} ${url}`;
    const w = wants.get(key) ?? { url, w: 1, h: 1, vector, use: [], ...(tint ? { tint } : {}) };
    w.w = Math.max(w.w, el.box[2]);
    w.h = Math.max(w.h, el.box[3]);
    w.use.push(use);
    wants.set(key, w);
  };
  const own: Promise<void>[] = [];
  const visit = (el: SnapElement) => {
    const img = el.img;
    const source = img?.url ?? (img?.src && !img.src.startsWith(CAPTURE_IMAGE) ? img.src : undefined);
    if (source) {
      want(source, el, el.tag === 'img', (ref) => (el.img = { src: ref }), img?.tint);
      el.img = {};
    }
    if (el.svg && el.svgComplex && el.box[2] > 0 && el.box[3] > 0) {
      own.push(
        rasterize(el.svg, el.box[2], el.box[3]).then((png) => {
          if (!png) return;
          el.img = { raster: `${CAPTURE_IMAGE}${images.length}` };
          images.push({ src: png });
        }),
      );
    }
    for (const key of ['background-image', 'mask-image']) {
      const layers = el.style[key];
      if (!layers?.includes('url(')) continue;
      const list = layersOf(layers);
      for (const m of layers.matchAll(/url\("((?:[^"\\]|\\.)*)"\)/g)) {
        const raw = m[0];
        const url = m[1]!.replace(/\\(.)/g, '$1');
        // `#id` points to an SVG element on the page, not a file.
        if (/^#|^[^#]*#[\w-]+$/.test(url) && key === 'mask-image' && !/\.svg/i.test(url)) continue;
        want(url, el, false, (ref, got) => {
          el.style[key] = el.style[key]!.replace(raw, () => `url("${ref}")`);
          if (!got.fluid) return;
          const sizeKey = key.replace('image', 'size');
          const sizes = (el.style[sizeKey] || 'auto').split(',').map((s) => s.trim());
          el.style[sizeKey] = list.map((l, i) => (l === raw && /^auto( auto)?$/.test(sizes[i % sizes.length]!) ? 'contain' : sizes[i % sizes.length]!)).join(', ');
        });
      }
    }
    for (const c of el.children) if (c.k === 'el') visit(c);
  };
  visit(body);
  await Promise.all(own);
  let missing = 0;
  let total = 0;
  let done = 0;
  const queue = [...wants.values()];
  const count = queue.length;
  const worker = async () => {
    for (let w = queue.shift(); w; w = queue.shift()) {
      let got = await load(w, ask).catch(() => undefined);
      if (got && w.tint) {
        const src = await tinted(got.src, w.tint);
        got = src ? { src } : undefined;
      }
      const size = got ? got.src.length + (got.raster?.length ?? 0) : 0;
      if (!got || total + size > (TOTAL_MAX * 4) / 3) missing++;
      else {
        total += size;
        const ref = `${CAPTURE_IMAGE}${images.length}`;
        const { fluid: _fluid, ...image } = got;
        images.push(image);
        for (const use of w.use) use(ref, got);
      }
      onProgress(++done, count);
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, worker));
  // Original addresses that could not be read do not go into the clipboard.
  const strip = (el: SnapElement) => {
    for (const key of ['background-image', 'mask-image', 'clip-path', 'filter']) {
      const b = el.style[key];
      if (b?.includes('url(')) el.style[key] = b.replace(/url\("(?!capture:)(?:[^"\\]|\\.)*"\)/g, 'url("about:blank")');
    }
    for (const c of el.children) if (c.k === 'el') strip(c);
  };
  strip(body);
  return { images, missing };
}
