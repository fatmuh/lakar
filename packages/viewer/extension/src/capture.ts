// Reads a page or one element → Lakar clipboard content. Runs entirely in the user's browser.
import { CAPTURE_CONTENT_MAX, CAPTURE_VERSION, captureHtml, packStyles, type CaptureData, type CaptureMode, type CaptureRecording, type MotionMode } from '@lakar/codegen/capture';
import { CAPTURE_STYLE_PROPS, SNAPSHOT_DEPTH_MAX, SNAPSHOT_ELEMENTS_MAX, SPEC_PROPS, type SnapElement } from '@lakar/codegen/html-snapshot';
import snapshot from 'virtual:snapshot';
import { onlyLinks } from './clicks/links';
import { collectFonts } from './fonts';
import { collectImages } from './images';
import { toBase64, type ImageAnswer } from './messages';
import { watchHidden } from './reveal';
import { calm, elementsIn, flattenTransforms, freezeAnimations, materializePseudo, readCanvases, type ShadowOf } from './prepare';
import { unroll } from './unroll';

/** A message that may be shown to the user as is. */
export class CaptureError extends Error {}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** A color without transparency (`rgba(…, 0.5)` and `… / 0.5)` are not). */
const opaque = (color: string) => color !== 'transparent' && !/^rgba\(.*,\s*0?\.?\d*\)$/.test(color.replace(/,\s*1\)$/, ')').replace(/^rgba(?=\([^,]+,[^,]+,[^,]+\)$)/, 'rgb')) && !/\/\s*0?\.?\d+%?\)$/.test(color);

/** The nearest solid background color from `el` upwards; the page background when there is none. */
function backdrop(el: Element | null): string {
  for (let e = el; e; e = e.parentElement ?? ((e.getRootNode() as ShadowRoot).host || null)) {
    const c = getComputedStyle(e).backgroundColor;
    if (opaque(c)) return c;
  }
  return 'rgb(255, 255, 255)';
}

/** Scrolls once to the bottom so lazy images and reveal animations load too, then back to the top. */
export async function settlePage(signal?: AbortSignal): Promise<{ show(): () => void }> {
  const hidden = watchHidden();
  const step = Math.max(300, innerHeight * 0.9);
  const end = performance.now() + 9000;
  // What appears on scroll is told so once per frame, and a heavy page draws few of them.
  const drawn = () => Promise.race([new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))), wait(450)]);
  for (let y = 0; y < Math.min(document.documentElement.scrollHeight, 40_000) && performance.now() < end && !signal?.aborted; y += step) {
    scrollTo({ top: y, behavior: 'instant' });
    await Promise.all([drawn(), wait(90)]);
    hidden.look();
  }
  scrollTo({ top: 0, behavior: 'instant' });
  if (signal?.aborted) return hidden;
  const pending = [...document.images].filter((i) => !i.complete);
  await Promise.race([Promise.allSettled(pending.map((i) => i.decode())), wait(1500)]);
  await wait(250);
  await calm();
  return hidden;
}

/** Parts the browser skips while they are off screen (`content-visibility: auto`) only have an estimated height. */
export function showAll(): () => void {
  const whole = new CSSStyleSheet();
  whole.replaceSync('*{content-visibility:visible!important}');
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, whole];
  return () => {
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter((s) => s !== whole);
  };
}

/** A pseudo-element that was made into a real one for the reading keeps the name it was recorded under. */
function madeRef(el: Element, refs: (el: Element, pseudo?: string) => string | undefined): string | undefined {
  const host = el.parentElement;
  if (!host || el.localName !== 'span') return undefined;
  if (host.firstElementChild === el && host.hasAttribute('data-lakar-before')) return refs(host, '::before');
  if (host.lastElementChild === el && host.hasAttribute('data-lakar-after')) return refs(host, '::after');
  return undefined;
}

async function gzip(text: string): Promise<string> {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'));
  return toBase64(await new Response(stream).blob());
}

/** A capture as it travels. */
export const pack = (data: CaptureData): Promise<string> => gzip(JSON.stringify(data));

/** Writes text/plain + text/html. The `copy` event also works on http pages, where navigator.clipboard is missing. */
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

type Options = { /** What was read, with the elements it came from, before it is packed. */ onData?: (data: CaptureData, made: ReadonlyMap<Element, SnapElement>) => CaptureData | undefined | Promise<CaptureData | undefined>; /** Playable import: what was recorded, described for the page as it stands now. Called right before the tree is read. */ motion?: () => { mode: MotionMode; recording: CaptureRecording; refs: (el: Element, pseudo?: string) => string | undefined }; /** Called once animations and canvases are done, right before the tree is read. */ onStill?: () => void; /** Leave animations stopped and the page at the top. */ hold?: boolean; /** The page was scrolled through already; `show` brings back what was only visible then. */ scrolled?: { show(): () => void }; skip: (el: Element) => boolean; /** Reads a file of another site; `plain` = without the user's cookies. */ ask: (url: string, plain?: boolean) => Promise<ImageAnswer>; /** The user closed the bar: give the page back and copy nothing. */ signal?: AbortSignal; /** `part` 0–1 when the progress is known. */ onStep: (text: string, part?: number) => void };

/** Run `run` with the page prepared for measuring, then restore the page, even on failure. */
function still<T>(root: Element, shadowOf: ShadowOf, run: (flat: ReturnType<typeof flattenTransforms>) => T): T {
  const removePseudo = materializePseudo(elementsIn(root, shadowOf), shadowOf);
  try {
    const flat = flattenTransforms(elementsIn(root, shadowOf));
    try {
      return run(flat);
    } finally {
      flat.restore();
    }
  } finally {
    removePseudo();
  }
}

/** Reads a page or one element → capture content (gzip + base64). Used by the extension and the daemon's URL import (`page.ts`). */
export async function read(
  target: Element | 'page',
  opts: Options,
): Promise<Captured & { payload: string; mode: CaptureMode; address: string }> {
  const mode: CaptureMode = target === 'page' ? 'page' : 'element';
  const at = { x: scrollX, y: scrollY };
  const undo = showAll();
  const roll = mode === 'page' ? unroll() : () => undefined;
  try {
    return await readNow(target, opts, mode, at);
  } finally {
    if (!opts.hold) {
      roll();
      undo();
    }
  }
}

async function readNow(target: Element | 'page', opts: Options, mode: CaptureMode, at: { x: number; y: number }): Promise<Captured & { payload: string; mode: CaptureMode; address: string }> {
  let hidden = opts.scrolled;
  if (mode === 'page') {
    opts.onStep('Loading the whole page…');
    if (hidden) await calm();
    else hidden = await settlePage(opts.signal);
    if (opts.signal?.aborted) scrollTo({ left: at.x, top: at.y, behavior: 'instant' });
  }
  opts.signal?.throwIfAborted();
  opts.onStep('Reading layers…');
  // Give the browser one frame to show the status before the read that blocks the page.
  await wait(30);
  const root = target === 'page' ? document.body : target;
  const shadowOf = (el: Element) => (typeof chrome !== 'undefined' && chrome.dom && el instanceof HTMLElement ? chrome.dom.openOrClosedShadowRoot(el) : el.shadowRoot);
  await Promise.race([document.fonts.ready, wait(3000)]);
  const thaw = freezeAnimations();
  const again = hidden?.show();
  const frames = await readCanvases(elementsIn(root, shadowOf));
  opts.onStill?.();
  const motion = opts.motion?.();
  const made = new Map<Element, SnapElement>();
  const snap = still(root, shadowOf, (flat) =>
    snapshot({ styleProps: CAPTURE_STYLE_PROPS, specProps: SPEC_PROPS, maxElements: SNAPSHOT_ELEMENTS_MAX, maxDepth: SNAPSHOT_DEPTH_MAX, capture: true, root, skip: (el: Element) => opts.skip(el) || flat.hidden.has(el), shadowOf, transforms: flat.transforms, frames, ...(opts.onData ? { made: (el: Element, node: SnapElement) => made.set(el, node) } : {}), ...(motion ? { refs: (el: Element, pseudo?: string) => motion.refs(el, pseudo) ?? madeRef(el, motion.refs) } : {}) }),
  );
  const doc = document.documentElement;
  const size = { width: doc.clientWidth, height: Math.max(doc.scrollHeight, doc.clientHeight) };
  const background = mode === 'page' ? (opaque(getComputedStyle(doc).backgroundColor) ? getComputedStyle(doc).backgroundColor : backdrop(document.body)) : backdrop(root);
  if (!opts.hold) {
    again?.();
    thaw();
  }
  if (mode === 'page' && !opts.hold) scrollTo({ left: at.x, top: at.y, behavior: 'instant' });
  if (!snap.body) throw new CaptureError('There’s nothing visible to capture here.');
  const el = snap.body;
  const body = mode === 'page' ? el : { ...el, tag: 'body', children: [el], style: {}, spec: {}, text: undefined, img: undefined, svg: undefined, field: undefined, id: undefined, cls: undefined, label: undefined, svgComplex: undefined };
  const { images, missing } = await collectImages(body, opts.ask, (done, total) => opts.onStep(`Copying images… ${done} of ${total}`, done / total));
  opts.signal?.throwIfAborted();
  opts.onStep('Copying fonts…', 1);
  const fonts = await collectFonts(body, opts.ask).catch(() => undefined);
  const title = document.title.trim() || location.hostname || 'Page';
  // Without query and hash: they can hold tokens.
  const address = location.origin + location.pathname;
  const plain: CaptureData = { v: CAPTURE_VERSION, mode, url: address, title, ...size, background, base: packStyles(body), body, scripts: 0, truncated: snap.truncated, images, missing, ...(fonts ? { fonts } : {}), ...(motion ? { motion: motion.mode, recording: motion.recording } : {}) };
  const data = (await opts.onData?.(plain, made)) ?? plain;
  opts.signal?.throwIfAborted();
  let payload = await pack(data);
  // Too much with what only shows after a click: the page as it stands comes first.
  if (payload.length > CAPTURE_CONTENT_MAX && data !== plain) payload = await pack(onlyLinks(data));
  if (payload.length > CAPTURE_CONTENT_MAX && data !== plain) payload = await pack(plain);
  if (payload.length > CAPTURE_CONTENT_MAX) throw new CaptureError('This is too large to paste. Capture a smaller part of the page.');
  return { title, missing, truncated: snap.truncated, payload, mode, address };
}

export async function capture(target: Element | 'page', opts: Options): Promise<Captured> {
  const { payload, mode, address, ...done } = await read(target, opts);
  opts.signal?.throwIfAborted();
  if (!copy(captureHtml(payload, mode, 'Captured with Lakar Capture. Update Lakar to paste it as layers.'), `${done.title}\n${address}`)) {
    throw new CaptureError('The browser didn’t allow copying. Click the page once, then try again.');
  }
  return done;
}
