/// <reference lib="dom" />
// Live board on the viewer canvas (AD-6, editor-canvas story 3): the resolved document (`resolveDocument`, AD-10) is mounted
// with `mountBoard` from @lakar/render into a shadow root per board. Render deps (font faces + icon glyphs) come from the daemon
// (`GET /viewer/render-deps`) and are cached per key; image assets from `/assets/:hash` (same origin).
// Not `renderBoard`: strict FONT_MISSING/ICON_UNKNOWN checks and measuring stay with the daemon render (PNG pixel reference).
// Unknown fonts show with the browser fallback; icons without a glyph show as empty boxes.
import { documentFaces, fontFaceInit, fontRequests, iconKey, iconRefs, motionSpecs, mountBoard, startMotion, startSwitches, SWITCH_ATTR, switchWords, usedFaces, type FontFaceSource, type SwitchDriver } from '@lakar/render';
import { ANIMATION_PRESETS, CUSTOM_ICON_LIB, copyRoots, customIconNames, scrollTarget, type DocumentFonts, type IconGlyph, type Interaction, type LakarDocument, type ResolvedBoardNode, type ResolvedDocument, type ResolvedChildNode } from '@lakar/schema';
import { viewerHost } from './host.js';

/** Base URL of image assets (same as the daemon render page). */
export const LIVE_ASSET_BASE = '/assets/';
/** Limit for waiting on faces to load before mounting (a slow/broken face does not hold the board). */
export const FACE_WAIT_MS = 3000;

/** Deps key of one board: font `family:weight:style`, icon `lib/name` (the `/viewer/render-deps` query format). */
export type DepKeys = { fonts: string[]; icons: string[] };
export type RenderDeps = { fonts: FontFaceSource[]; icons: IconGlyph[] };
/** `/viewer/render-deps` response (same shape as `RenderDepsResult` in api.ts). */
export type RenderDepsResult = RenderDeps & { missing: DepKeys };

export const fontDepKey = (f: { family: string; weight: number; style: string }): string => `${f.family}:${f.weight}:${f.style}`;

/** `fonts` = the document's own fonts (v26): their files come from the asset store, so they are not asked from lakard. */
export function boardDepKeys(board: ResolvedBoardNode, fonts?: DocumentFonts): DepKeys {
  // Document icons (v25) are drawn from the document itself; only catalog icons are requested from lakard.
  return { fonts: documentFaces(fontRequests(board), fonts, '').rest.map(fontDepKey), icons: iconRefs(board).filter((r) => r.lib !== CUSTOM_ICON_LIB).map((r) => iconKey(r.lib, r.icon)) };
}

/**
 * Per-key deps cache across boards and documents. A key being fetched is not requested twice; a key that
 * failed (offline/5xx) is dropped from the cache so the next mount tries again. Keys the daemon reports as
 * `missing` are cached as empty (not requested again).
 */
export class RenderDepsCache {
  readonly #fetch: (keys: DepKeys) => Promise<RenderDepsResult>;
  readonly #fonts = new Map<string, Promise<FontFaceSource[]>>();
  readonly #icons = new Map<string, Promise<IconGlyph[]>>();

  constructor(fetcher: (keys: DepKeys) => Promise<RenderDepsResult>) {
    this.#fetch = fetcher;
  }

  /** Deps for `keys`; keys that fail are skipped (partial result, `complete: false`). */
  async ensure(keys: DepKeys): Promise<RenderDeps & { complete: boolean }> {
    const fonts = [...new Set(keys.fonts)].filter((k) => !this.#fonts.has(k));
    const icons = [...new Set(keys.icons)].filter((k) => !this.#icons.has(k));
    if (fonts.length || icons.length) {
      const req = this.#fetch({ fonts, icons });
      for (const k of fonts) {
        const p = req.then((r) => r.fonts.filter((f) => fontDepKey(f) === k));
        p.catch(() => this.#fonts.get(k) === p && this.#fonts.delete(k));
        this.#fonts.set(k, p);
      }
      for (const k of icons) {
        const p = req.then((r) => r.icons.filter((g) => iconKey(g.lib, g.icon) === k));
        p.catch(() => this.#icons.get(k) === p && this.#icons.delete(k));
        this.#icons.set(k, p);
      }
    }
    let complete = true;
    const settle = async <T>(p: Promise<T[]> | undefined): Promise<T[]> => {
      try {
        return p ? await p : [];
      } catch {
        complete = false;
        return [];
      }
    };
    // The promise is taken before waiting: a failed entry is dropped from the cache as soon as it is rejected.
    const fontPs = [...new Set(keys.fonts)].map((k) => this.#fonts.get(k));
    const iconPs = [...new Set(keys.icons)].map((k) => this.#icons.get(k));
    const outFonts = (await Promise.all(fontPs.map((p) => settle(p)))).flat();
    const outIcons = (await Promise.all(iconPs.map((p) => settle(p)))).flat();
    return { fonts: outFonts, icons: outIcons, complete };
  }
}

// FontFace per face (url + range) once per viewer document; failed faces are dropped so they are retried.
const faces = new Map<string, FontFace>();
/** Document font files that did not load, by asset id: loaded again once the file arrives (`repaintAssets`). */
const missingFonts = new Map<string, FontFaceSource[]>();

/**
 * Registers faces in `document.fonts` (they also apply inside shadow trees) and waits for them, at most `FACE_WAIT_MS`.
 * Never throws: text falls back to a browser font. Returns the faces known to have failed.
 */
export async function ensureFaces(d: Document, list: readonly FontFaceSource[], waitMs = FACE_WAIT_MS): Promise<FontFaceSource[]> {
  const loads: Promise<unknown>[] = [];
  const failed: FontFaceSource[] = [];
  for (const src of list) {
    const { key: k, family, source, descriptors } = fontFaceInit(src);
    let face = faces.get(k);
    if (!face) {
      face = new FontFace(family, source, descriptors);
      faces.set(k, face);
      d.fonts.add(face);
      const f = face;
      f.load().catch(() => {
        d.fonts.delete(f);
        if (faces.get(k) === f) faces.delete(k);
      });
    }
    if (face.status !== 'loaded') loads.push(face.loaded.catch(() => failed.push(src)));
  }
  if (!loads.length) return [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([Promise.all(loads), new Promise((r) => (timer = setTimeout(r, waitMs)))]);
  clearTimeout(timer);
  return [...failed];
}

const assetIdOf = (url: string): string => url.slice(url.lastIndexOf('/') + 1);

/**
 * Everything a board needs before `mountLive`: catalogue fonts and icons through `cache`, and the document's own fonts
 * (v26) from the asset store. A document font whose file is not there is listed in `missing` and leaves `complete` false
 * (retried on the next mount); the board still shows, with a fallback font.
 */
export async function loadBoardDeps(d: Document, cache: RenderDepsCache, board: ResolvedBoardNode, fonts: DocumentFonts | undefined): Promise<RenderDeps & { complete: boolean; missing: string[] }> {
  const own = usedFaces(board, documentFaces(fontRequests(board), fonts, viewerHost().assetBase ?? LIVE_ASSET_BASE).faces);
  const [deps, failed] = await Promise.all([
    cache.ensure(boardDepKeys(board, fonts)).then(async (r) => (await ensureFaces(d, r.fonts), r)),
    ensureFaces(d, own),
  ]);
  for (const f of failed) missingFonts.set(assetIdOf(f.url), [...(missingFonts.get(assetIdOf(f.url)) ?? []).filter((x) => fontFaceInit(x).key !== fontFaceInit(f).key), f]);
  const missing = [...new Set(failed.map(fontDepKey))];
  return { ...deps, complete: deps.complete && !missing.length, missing };
}

/** The document fonts a board uses; changing one of them mounts only the boards that use it again. */
export const boardFontDeps = (board: ResolvedBoardNode | undefined, fonts: DocumentFonts | undefined): unknown =>
  board && fonts ? documentFaces(fontRequests(board), fonts, '').faces.map((f) => [f.document?.cssFamily, fontFaceInit(f).key]) : [];

/**
 * Shadow root style: isolated from app CSS, equivalent to the daemon render page (`margin:0`, UA styles). Boards clip
 * (`contain: paint`); free nodes (`.free` host) do not — rotated/shadowed nodes go past their host box.
 */
const SHADOW_CSS =
  ':host{all:initial;display:block;contain:layout paint}:host(.free){contain:layout}.root{position:relative}' +
  // A board being played is a page in a window: its content scrolls inside the host's height.
  ':host([data-lakar-scrolls]) .root{height:100%;overflow:hidden auto;overscroll-behavior:contain;scrollbar-width:none;outline:none}';

/**
 * Mount board `boardId` from the resolved document into shadow root `host` (created once, open). Old content is replaced.
 * Returns the board element (`[data-lakar-id=boardId]`). Missing board → exception from `mountBoard`.
 */
export function mountLive(host: HTMLElement, doc: ResolvedDocument, boardId: string, deps: RenderDeps, opts: { animationMode?: 'canvas' | 'present'; scrolls?: boolean; /** States to show instead of the first ones (the States panel). */ switchStates?: Readonly<Record<string, string>> | undefined } = {}): HTMLElement {
  const d = host.ownerDocument;
  const shadow = host.shadowRoot ?? host.attachShadow({ mode: 'open' });
  let root = shadow.querySelector<HTMLElement>('.root');
  if (!root) {
    const style = d.createElement('style');
    style.textContent = SHADOW_CSS;
    root = d.createElement('div');
    root.className = 'root';
    host.dataset.lakarLive = '';
    shadow.replaceChildren(style, root);
  }
  stopLiveMotion(host);
  const playing = opts.animationMode === 'present';
  const again = host.hasAttribute('data-lakar-scrolls');
  host.toggleAttribute('data-lakar-scrolls', opts.scrolls === true);
  const el = mountBoard(doc, boardId, root, { assetBase: viewerHost().assetBase ?? LIVE_ASSET_BASE, icons: deps.icons, presets: ANIMATION_PRESETS, animationMode: opts.animationMode ?? 'canvas', posterWhenReduced: true, ...(opts.switchStates && !playing ? { switchStates: opts.switchStates } : {}) });
  (host as MotionHost)[PLAYING] = playing;
  installAnimationPlayback(host, shadow, el, doc, boardId, playing);
  // Set while playing so the board can take the keyboard; editing must find the markup as it was.
  if (!playing) root.removeAttribute('tabindex');
  if (playing) {
    root.scrollTop = 0;
    // Restarted while it still glides to a layer: Chromium applies one more step of that glide after this.
    if (again) requestAnimationFrame(() => void (root.scrollTop = 0));
    const board = doc.pages.flatMap((p) => p.children).find((b) => b.id === boardId);
    if (board) (host as MotionHost)[DRIVER] = startMotion(root, motionSpecs(board as never, doc.keyframes, ANIMATION_PRESETS, { inView: true }), { board: boardId, scroller: opts.scrolls ? root : undefined });
    const switches = board?.type === 'board' ? board.switches : undefined;
    if (switches?.length) (host as MotionHost)[SWITCHES] = startSwitches(el, switches, { onChange: () => void host.dispatchEvent(new Event(SWITCHED)) });
  }
  return el;
}

/** Show other states of a board that is mounted for editing, without mounting it again. Returns whether anything changed. */
export function showStates(host: HTMLElement, board: ResolvedBoardNode, states: Readonly<Record<string, string>> | undefined): boolean {
  const el = board.switches?.length ? host.shadowRoot?.querySelector(`.root > [${SWITCH_ATTR}]`) : undefined;
  const words = el && switchWords(board.switches!, states);
  if (!el || el.getAttribute(SWITCH_ATTR) === words) return false;
  el.setAttribute(SWITCH_ATTR, words!);
  return true;
}

const DRIVER = Symbol('lakarMotionDriver');
const PLAYING = Symbol('lakarPlaying');
const SWITCHES = Symbol('lakarSwitches');
/** Event on the host of a playing board after one of its switches moved. */
export const SWITCHED = 'lakar:switched';
type MotionHost = HTMLElement & { [DRIVER]?: (() => void) | undefined; [SWITCHES]?: SwitchDriver | undefined; [PLAYING]?: boolean | undefined };

/** Stop the timed switches and following the scroll position and the pointer on a live board (before it is mounted again or removed). */
export function stopLiveMotion(host: HTMLElement): void {
  (host as MotionHost)[DRIVER]?.();
  (host as MotionHost)[DRIVER] = undefined;
  (host as MotionHost)[SWITCHES]?.stop();
  (host as MotionHost)[SWITCHES] = undefined;
}

/** Reports the height of a playing board now and whenever its content changes it (an accordion opens). Returns how to stop. */
export function followHeight(board: HTMLElement, report: (height: number) => void): () => void {
  const now = () => report(board.offsetHeight);
  now();
  if (typeof ResizeObserver !== 'function') return () => {};
  const ro = new ResizeObserver(now);
  ro.observe(board);
  return () => ro.disconnect();
}

/** The scrolling element of a board mounted with `scrolls`. */
export const liveScroller = (host: HTMLElement | null | undefined): HTMLElement | undefined =>
  host?.hasAttribute('data-lakar-scrolls') ? (host.shadowRoot?.querySelector<HTMLElement>('.root') ?? undefined) : undefined;

/** Actions that happen on the playing board itself instead of opening another one. */
type InPlace = Extract<Interaction['action'], { kind: 'setSwitch' | 'scrollTo' }>;
export const inPlace = (action: Interaction['action']): action is InPlace => action.kind === 'setSwitch' || action.kind === 'scrollTo';

/**
 * Run an in-place action on the board playing in `host`, without mounting it again. `from` = address of the layer it
 * was set on, `stored` = the document as it is stored. A switch, state or layer that is not there changes nothing.
 */
export function runInPlace(host: HTMLElement | null | undefined, action: InPlace, from: string, stored: LakarDocument): void {
  if (!host) return;
  if (action.kind === 'setSwitch') {
    const driver = (host as MotionHost)[SWITCHES];
    if (action.step !== undefined) driver?.step(action.switchId, action.step);
    else if (action.to !== undefined) driver?.set(action.switchId, action.to);
    return;
  }
  const page = liveScroller(host);
  const layer = (id: string) => page?.querySelector<HTMLElement>(`[data-lakar-id="${CSS.escape(id)}"]`);
  const address = scrollTarget(from, action.nodeId, (id) => !!layer(id), copyRoots(stored));
  const target = address === undefined ? undefined : layer(address);
  // A hidden layer has no place to scroll to.
  if (!page || !target?.getClientRects().length) return;
  const at = page.getBoundingClientRect();
  // The board may be drawn at any zoom; scrolling counts in its own pixels.
  const zoom = at.height / page.offsetHeight || 1;
  const reduced = host.ownerDocument.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  page.scrollTo({ top: page.scrollTop + (target.getBoundingClientRect().top - at.top) / zoom, behavior: reduced ? 'auto' : 'smooth' });
}

/**
 * Reload images `ids` that failed earlier on all live boards (`arrived` of shared files). Browsers do not retry
 * a failed background URL, so the URL gets a new query; the next mount uses the normal URL again.
 */
export function repaintAssets(d: Document, ids: readonly string[]): void {
  for (const id of ids) {
    const faces = missingFonts.get(id);
    if (!faces) continue;
    missingFonts.delete(id);
    void ensureFaces(d, faces);
  }
  for (const host of d.querySelectorAll<HTMLElement>('[data-lakar-live]')) {
    for (const el of host.shadowRoot?.querySelectorAll<HTMLElement>('[style*="/assets/"]') ?? []) {
      let css = el.style.cssText;
      for (const id of ids) css = css.replace(new RegExp(`(/assets/${id})(\\?\\d+)?`, 'g'), `$1?${Date.now()}`);
      if (css !== el.style.cssText) el.style.cssText = css;
    }
  }
}

// Live animation player: the CSS compiler handles load/hover/prototype; inView uses one observer per board.
const OBSERVER = Symbol('lakarAnimationObserver');
const VISIBILITY_HOOK = Symbol('lakarAnimationVisibility');
const PAUSES = new Set<HTMLStyleElement>();
const PAUSE_RULE = '[data-lakar-id],[data-lakar-part]{animation-play-state:paused!important}';
let userMotion = true;
let editSuppressed = false;
const MOTION_LISTENERS = new Set<() => void>();
const syncMotionPause = () => {
  for (const st of [...PAUSES]) {
    if (!st.isConnected) PAUSES.delete(st);
    else {
      // A board someone pressed Play on keeps moving: the motion switch is about the boards around it.
      const host = (st.getRootNode() as ShadowRoot).host as MotionHost | undefined;
      const off = !host?.[PLAYING] && (!userMotion || editSuppressed);
      st.textContent = off || st.ownerDocument.hidden ? PAUSE_RULE : '';
    }
  }
};

export const getPlayMotion = () => userMotion;

/** Play motion toggle of the viewer session (not persisted). */
export function setPlayMotion(play: boolean): void {
  if (userMotion === play) return;
  userMotion = play;
  syncMotionPause();
  for (const listener of MOTION_LISTENERS) listener();
}

/** Subscribe to the Play motion state (used by the zoom menu and the inspector Animation section). */
export function subscribePlayMotion(listener: () => void): () => void {
  MOTION_LISTENERS.add(listener);
  return () => MOTION_LISTENERS.delete(listener);
}

/** Suppress layer animations during an edit gesture so temporary transforms do not fight pointer input. */
export function setEditMotionSuppressed(suppressed: boolean): void {
  editSuppressed = suppressed;
  syncMotionPause();
}

function animatedNodes(board: ResolvedBoardNode | ResolvedChildNode): Array<[string, string[]]> {
  const out: Array<[string, string[]]> = [];
  const walk = (n: ResolvedBoardNode | ResolvedChildNode) => {
    const triggers = (n.animations ?? []).map((a) => a.trigger ?? 'load');
    if (triggers.length) out.push([n.id, triggers]);
    if ('children' in n) for (const c of n.children) walk(c);
  };
  walk(board);
  return out;
}

function installAnimationPlayback(host: HTMLElement, shadow: ShadowRoot, boardEl: HTMLElement, doc: ResolvedDocument, boardId: string, playing: boolean): void {
  const board = doc.pages.flatMap((p) => p.children).find((b) => b.id === boardId);
  const anyHost = host as unknown as Record<symbol, unknown>;
  (anyHost[OBSERVER] as IntersectionObserver | undefined)?.disconnect();
  if (!board) return;
  // While playing, the motion driver starts them as exported pages do: it also knows layers that are cut off until they move.
  const targets = playing ? [] : animatedNodes(board).filter(([, triggers]) => triggers.includes('inView')).map(([id]) => boardEl.querySelector<HTMLElement>(`[data-lakar-id="${id}"]`)).filter((el): el is HTMLElement => !!el);
  if (targets.length && 'IntersectionObserver' in host.ownerDocument.defaultView!) {
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (e.isIntersecting) (e.target as HTMLElement).setAttribute('data-lakar-inview', '');
        else (e.target as HTMLElement).removeAttribute('data-lakar-inview');
      }
    });
    for (const el of targets) io.observe(el);
    anyHost[OBSERVER] = io;
  }
  if (!anyHost[VISIBILITY_HOOK]) {
    anyHost[VISIBILITY_HOOK] = true;
    const style = host.ownerDocument.createElement('style');
    shadow.appendChild(style);
    PAUSES.add(style);
    host.ownerDocument.addEventListener('visibilitychange', syncMotionPause);
    syncMotionPause();
  } else {
    syncMotionPause();
  }
}

/**
 * Board image source on the canvas: live DOM only for the current version with a loaded document; version
 * preview (History) and a canvas without a document use PNG (AD-6).
 */
export const boardSource = (hasDoc: boolean, previewing: boolean): 'live' | 'snapshot' => (hasDoc && !previewing ? 'live' : 'snapshot');

/** Names of custom keyframes referenced by a board (recursive; document order, unique). */
export function boardKeyframeRefs(board: ResolvedBoardNode | undefined): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const walk = (n: ResolvedBoardNode | ResolvedChildNode) => {
    for (const a of n.animations ?? []) {
      if (a.keyframesRef && !seen.has(a.keyframesRef)) {
        seen.add(a.keyframesRef);
        out.push(a.keyframesRef);
      }
    }
    if ('children' in n) for (const c of n.children) walk(c);
  };
  if (board) walk(board);
  return out;
}

/** Subset of the keyframes table affecting a board; editing other keyframes does not remount it. */
export function boardKeyframeDeps(board: ResolvedBoardNode | undefined, keyframes: unknown): unknown {
  if (!board || typeof keyframes !== 'object' || keyframes === null) return null;
  const table = keyframes as Record<string, unknown>;
  const deps: Record<string, unknown> = {};
  for (const name of boardKeyframeRefs(board)) if (Object.hasOwn(table, name)) deps[name] = table[name];
  return deps;
}

type MotionNode = { id: string; animations?: readonly { trigger?: string | undefined }[] | undefined; children?: readonly MotionNode[] | undefined };
const someNode = (n: MotionNode, test: (n: MotionNode) => boolean): boolean => test(n) || (n.children ?? []).some((c) => someNode(c, test));

/** Whether anything on the board follows the scroll position. */
export const followsScroll = (board: ResolvedBoardNode): boolean => someNode(board as unknown as MotionNode, (n) => n.animations?.some((a) => a.trigger === 'scroll') ?? false);

/** Whether the board has something to play: an animation, a timed switch, or an interaction that runs in place (`interactive`). */
export const playable = (board: ResolvedBoardNode, interactive: (id: string) => boolean): boolean =>
  (board.switches ?? []).some((s) => s.autoMs) || someNode(board as unknown as MotionNode, (n) => !!n.animations?.length || interactive(n.id));

/** Document icons used by a board; replacing an icon's SVG remounts only the boards using it. */
export const boardIconDeps = (board: ResolvedBoardNode | undefined, icons: Readonly<Record<string, unknown>> | undefined): unknown =>
  board && icons ? customIconNames(board).map((n) => icons[n] ?? null) : [];

/** Signature of a resolved board: it is mounted again only when the board or the keyframes, icons or document fonts it uses change. */
export const boardSignature = (board: ResolvedBoardNode | undefined, keyframes?: unknown, icons?: unknown, fonts?: unknown): string => (board ? JSON.stringify([board, keyframes ?? null, icons ?? [], fonts ?? []]) : '');
