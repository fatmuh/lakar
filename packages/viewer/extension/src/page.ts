// Page reader for Import from URL: the same code as the extension, run by the daemon in an isolated Chromium
// (`packages/daemon/src/paste/page-capture.ts`). When the page's scripts did not run there, content that waits for a
// script to appear is opened first.
import { CAPTURE_CONTENT_MAX } from '@lakar/codegen/capture';
import { pack, read, settlePage, showAll } from './capture';
import { captureClicks, type Kept } from './clicks/capture';
import { onlyLinks } from './clicks/links';
import { listOf } from './fonts';
import type { MotionMode } from '@lakar/codegen/capture';
import { buildRecording } from './motion/build';
import { playAll } from './motion/play';
import { Recording } from './motion/record';
import { elementsIn } from './prepare';
import { unroll } from './unroll';

/** Sets images that scripts deferred (`data-src`); shows flow content hidden for reveal animations. */
function wake(): void {
  for (const img of document.querySelectorAll('img')) {
    const src = img.dataset.src ?? img.dataset.lazySrc ?? img.dataset.original;
    if (src && (!img.getAttribute('src') || img.getAttribute('src')!.startsWith('data:'))) img.src = src;
  }
  for (const el of document.querySelectorAll<HTMLElement>('[style*="opacity"]')) {
    if (Number.parseFloat(el.style.opacity) !== 0 || /^(absolute|fixed)$/.test(getComputedStyle(el).position)) continue;
    el.style.setProperty('opacity', '1', 'important');
    if (el.style.transform) el.style.setProperty('transform', 'none', 'important');
    if (el.style.filter) el.style.setProperty('filter', 'none', 'important');
  }
}

/**
 * React sends slow parts of a page in a `<div hidden id="S:n">` at the end of the document, and its script then moves
 * them to the marker `<template id="B:n">` (replaces the fallback content up to the `/$` comment) or
 * `<template id="P:n">`.
 */
function placeStreamed(): void {
  for (const part of [...document.querySelectorAll('[hidden][id*="S:"]')]) {
    const n = part.id.slice(part.id.indexOf('S:') + 2);
    const prefix = part.id.slice(0, part.id.indexOf('S:'));
    const boundary = document.getElementById(`${prefix}B:${n}`);
    const spot = boundary ?? document.getElementById(`${prefix}P:${n}`);
    if (!spot) continue;
    if (boundary) {
      let depth = 0;
      for (let next = boundary.nextSibling; next; next = boundary.nextSibling) {
        if (next.nodeType === Node.COMMENT_NODE) {
          const mark = (next as Comment).data;
          if (/^\/[$&]$/.test(mark)) {
            if (depth === 0) break;
            depth--;
          } else if (/^[$&]/.test(mark)) depth++;
        }
        next.remove();
      }
    }
    spot.replaceWith(...part.childNodes);
    part.remove();
  }
}

/** Stop the page's own timers and frames for good, so what follows sees the same content. Only for a throwaway page. */
function halt(): void {
  for (let id = Number(setTimeout(() => undefined, 0)); id > 0; id--) {
    clearTimeout(id);
    clearInterval(id);
  }
  for (let id = requestAnimationFrame(() => undefined); id > 0; id--) cancelAnimationFrame(id);
}

type Generics = { faces: { family: string; weight: string; style: string; range: string; url: string }[]; names: Record<string, string> };

/** Give generic font names (`system-ui`, `sans-serif`) the fonts the import will use. Only for a throwaway page. */
function pinGenerics({ faces, names }: Generics): void {
  for (const f of faces) document.fonts.add(new FontFace(f.family, `url("${f.url}") format("woff2")`, { weight: f.weight, style: f.style, unicodeRange: f.range }));
  nameFonts(names);
}

function nameFonts(names: Generics['names']): void {
  for (const el of elementsIn(document.documentElement, (e) => e.shadowRoot)) {
    if (!('style' in el)) continue;
    const own = getComputedStyle(el).fontFamily;
    const list = listOf(own);
    const next = list.map((f) => (Object.hasOwn(names, f.toLowerCase()) ? `"${names[f.toLowerCase()]}"` : f)).join(', ');
    if (next !== list.join(', ')) (el as HTMLElement).style.setProperty('font-family', next, 'important');
  }
}

let rec: Recording | undefined;
/** The page as `recordPage` read it, for `tryControls`. */
let kept: Kept | undefined;

/** Playable import: call before the page's own scripts run. */
export function startRecording(opts: { truth?: boolean } = {}): void {
  rec = new Recording({ ...opts, unseen: true });
}

/** Play the page to the end (opening, scrolling, hover, pointer), then read it with what was recorded. `budget` in ms. */
export async function recordPage(opts: { scripts?: boolean; generics?: Generics; mode: MotionMode; budget: number; hold?: boolean }): Promise<{ payload?: string; text?: number; error?: string; truth?: unknown }> {
  if (!rec) return { error: 'the page was not being recorded' };
  const r = rec;
  try {
    if (!opts.scripts) {
      placeStreamed();
      wake();
    }
    if (opts.generics) pinGenerics(opts.generics);
    showAll();
    const result = await playAll(r, opts.budget);
    r.log('played');
    const { payload } = await read('page', {
      skip: () => false, ask: async () => undefined, onStep: () => undefined, hold: true,
      scrolled: r.hidden ?? { show: () => () => undefined },
      onStill: () => {
        if (opts.generics) nameFonts(opts.generics.names);
      },
      motion: () => ({ mode: opts.mode, ...buildRecording(r, result) }),
      onData: (data, made) => {
        kept = { data, made, scripts: !!opts.scripts };
        return undefined;
      },
    });
    r.log('read');
    return { payload, text: document.body.innerText.replace(/\s+/g, ' ').trim().length, ...(r.tell ? { truth: r.truth } : {}) };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

/** Whether the page has anything that `tryControls` may want time for. */
export const hasControls = (): boolean => document.querySelector('button, summary, [role="button"], [role="tab"], [aria-expanded], [aria-controls], [aria-haspopup]') !== null;

/** Attributes that name a file the page shows. What a link or a form goes to is no such file. */
const FILE_ATTRIBUTES = ['src', 'srcset', 'poster', 'background', 'data-src', 'data-srcset', 'data-lazy', 'data-lazy-src', 'data-lazy-srcset', 'data-original', 'data-bg', 'data-background', 'data-background-image', 'data-poster', 'imagesrcset'];
/** Addresses of every file the page names as it stands: markup, sources for later, style sheets and preloads. Nothing else may load once controls are tried. */
export function namedFiles(): string[] {
  const out = new Set<string>();
  const add = (raw: string | undefined, base: string) => {
    if (!raw || out.size >= 20_000 || /^(?:data|blob|javascript):/i.test(raw.trim())) return;
    try {
      const url = new URL(raw.trim(), base);
      url.hash = '';
      out.add(url.href);
    } catch {
      // Not an address.
    }
  };
  const inCss = (css: string, base: string) => {
    for (const m of css.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^"')\s]*))\s*\)|@import\s+["']([^"']+)["']/g)) add(m[1] ?? m[2] ?? m[3] ?? m[4], base);
  };
  const inRules = (rules: CSSRuleList, base: string) => {
    for (const r of rules) {
      const sheet = r instanceof CSSImportRule ? r.styleSheet : undefined;
      if (sheet) inSheet(sheet);
      else if (r.cssText.includes('url(')) inCss(r.cssText, base);
    }
  };
  const inSheet = (s: CSSStyleSheet) => {
    try {
      inRules(s.cssRules, s.href ?? document.baseURI);
    } catch {
      // Another site's sheet that may not be read.
    }
  };
  const all = elementsIn(document.documentElement, (e) => e.shadowRoot);
  for (const root of [document, ...all.flatMap((e) => e.shadowRoot ?? [])]) for (const s of [...root.styleSheets, ...root.adoptedStyleSheets]) inSheet(s);
  for (const el of all) {
    for (const a of FILE_ATTRIBUTES) {
      const v = el.getAttribute(a);
      if (!v) continue;
      if (/srcset$/.test(a)) for (const part of v.split(/,\s+|\s+[\d.]+[wx]\s*,?/)) add(part, document.baseURI);
      else if (/url\(/.test(v)) inCss(v, document.baseURI);
      else add(v, document.baseURI);
    }
    if (el.localName === 'link' && /stylesheet|preload|icon/i.test(el.getAttribute('rel') ?? '')) add(el.getAttribute('href') ?? undefined, document.baseURI);
    if (/^(?:image|use)$/.test(el.localName)) add(el.getAttribute('href') ?? el.getAttribute('xlink:href') ?? undefined, document.baseURI);
    const style = el.getAttribute('style');
    if (style?.includes('url(')) inCss(style, document.baseURI);
  }
  return [...out];
}

/**
 * After `recordPage`: try the controls of the page that are safe to try, and return the same capture with what they do.
 * Nothing when there is nothing to add. The page is of no further use afterwards.
 */
export async function tryControls(opts: { budget: number }): Promise<{ payload?: string; large?: true; error?: string }> {
  if (!rec || !kept) return { error: 'the page was not recorded' };
  try {
    const data = await captureClicks(rec, kept, opts.budget, async () => undefined);
    if (!data) return {};
    let payload = await pack(data);
    if (payload.length > CAPTURE_CONTENT_MAX) payload = await pack(onlyLinks(data));
    rec.log('controls read');
    return payload.length <= CAPTURE_CONTENT_MAX ? { payload } : { large: true };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

let scrolled: { show(): () => void } | undefined;

/** First half of reading: replace generic fonts and scroll through the page. The daemon then waits for what that loads. */
export async function openPage(opts: { scripts?: boolean; generics?: Generics } = {}): Promise<void> {
  if (!opts.scripts) {
    placeStreamed();
    wake();
  }
  if (opts.generics) pinGenerics(opts.generics);
  showAll();
  unroll();
  scrolled = await settlePage();
}

/** Until the page's scripts stop adding and removing content and the browser has time left over, or `max` ms passed. */
export function built(max: number): Promise<void> {
  return new Promise((done) => {
    let idle = 0;
    let timer = 0;
    const finish = () => {
      watch.disconnect();
      clearTimeout(timer);
      clearTimeout(last);
      cancelIdleCallback(idle);
      done();
    };
    const again = () => {
      clearTimeout(timer);
      cancelIdleCallback(idle);
      timer = setTimeout(() => (idle = requestIdleCallback(finish)), 700);
    };
    const watch = new MutationObserver(again);
    const last = setTimeout(finish, max);
    watch.observe(document.documentElement, { childList: true, subtree: true });
    again();
  });
}

/** `scripts` = the page's own scripts ran, so what it hides is hidden on purpose. */
export async function readPage(opts: { scripts?: boolean; /** Leave animations stopped afterwards. */ hold?: boolean; generics?: Generics } = {}): Promise<{ payload?: string; text?: number; error?: string }> {
  try {
    const { payload } = await read('page', { skip: () => false, ask: async () => undefined, onStep: () => undefined, ...(scrolled ? { scrolled } : {}), onStill: () => {
        if (opts.scripts) halt();
        // What scripts added while the page was scrolled.
        if (opts.generics) nameFonts(opts.generics.names);
      }, ...(opts.hold ? { hold: true } : {}) });
    return { payload, text: document.body.innerText.replace(/\s+/g, ' ').trim().length };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}
