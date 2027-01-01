/// <reference lib="dom" />
// Board hidup di canvas viewer (AD-6, editor-canvas story 3): dokumen ter-resolve (`resolveDocument`, AD-10) di-mount
// dengan `mountBoard` @lakar/render ke shadow root per board. Deps render (face font + glyph ikon) diambil dari daemon
// (`GET /viewer/render-deps`) dan di-cache per kunci; aset gambar dari `/assets/:hash` (origin sama).
// Bukan `renderBoard`: cek ketat FONT_MISSING/ICON_UNKNOWN dan ukur tetap milik render daemon (acuan piksel PNG).
// Font yang tidak dikenal tampil dengan fallback browser; ikon tanpa glyph tampil sebagai kotak kosong.
import { documentFaces, fontFaceInit, fontRequests, iconKey, iconRefs, motionSpecs, mountBoard, startMotion, usedFaces, type FontFaceSource } from '@lakar/render';
import { ANIMATION_PRESETS, CUSTOM_ICON_LIB, customIconNames, type DocumentFonts, type IconGlyph, type ResolvedBoardNode, type ResolvedDocument, type ResolvedChildNode } from '@lakar/schema';
import { viewerHost } from './host.js';

/** Base URL aset gambar (sama dengan halaman render daemon). */
export const LIVE_ASSET_BASE = '/assets/';
/** Batas tunggu face termuat sebelum mount (face lambat/rusak tidak menahan board). */
export const FACE_WAIT_MS = 3000;

/** Kunci deps satu board: font `family:weight:style`, ikon `lib/nama` (format query `/viewer/render-deps`). */
export type DepKeys = { fonts: string[]; icons: string[] };
export type RenderDeps = { fonts: FontFaceSource[]; icons: IconGlyph[] };
/** Respons `/viewer/render-deps` (bentuk sama dengan `RenderDepsResult` api.ts). */
export type RenderDepsResult = RenderDeps & { missing: DepKeys };

export const fontDepKey = (f: { family: string; weight: number; style: string }): string => `${f.family}:${f.weight}:${f.style}`;

/** `fonts` = the document's own fonts (v26): their files come from the asset store, so they are not asked from lakard. */
export function boardDepKeys(board: ResolvedBoardNode, fonts?: DocumentFonts): DepKeys {
  // Ikon dokumen (v25) digambar dari dokumen itu sendiri; hanya ikon katalog yang diminta ke lakard.
  return { fonts: documentFaces(fontRequests(board), fonts, '').rest.map(fontDepKey), icons: iconRefs(board).filter((r) => r.lib !== CUSTOM_ICON_LIB).map((r) => iconKey(r.lib, r.icon)) };
}

/**
 * Cache deps per kunci lintas board dan dokumen. Kunci yang sedang diambil tidak diminta dua kali; kunci yang
 * gagal diambil (offline/5xx) dibuang dari cache sehingga mount berikutnya mencoba lagi. Kunci yang dilaporkan
 * `missing` oleh daemon di-cache sebagai kosong (tidak diminta ulang).
 */
export class RenderDepsCache {
  readonly #fetch: (keys: DepKeys) => Promise<RenderDepsResult>;
  readonly #fonts = new Map<string, Promise<FontFaceSource[]>>();
  readonly #icons = new Map<string, Promise<IconGlyph[]>>();

  constructor(fetcher: (keys: DepKeys) => Promise<RenderDepsResult>) {
    this.#fetch = fetcher;
  }

  /** Deps untuk `keys`; kunci yang gagal diambil dilewati (hasil sebagian, `complete: false`). */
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
    // Promise diambil sebelum menunggu: entri gagal dibuang dari cache begitu ditolak.
    const fontPs = [...new Set(keys.fonts)].map((k) => this.#fonts.get(k));
    const iconPs = [...new Set(keys.icons)].map((k) => this.#icons.get(k));
    const outFonts = (await Promise.all(fontPs.map((p) => settle(p)))).flat();
    const outIcons = (await Promise.all(iconPs.map((p) => settle(p)))).flat();
    return { fonts: outFonts, icons: outIcons, complete };
  }
}

// FontFace per face (url + range) sekali per dokumen viewer; face gagal dibuang agar dicoba lagi.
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
 * Gaya shadow root: lepas dari CSS aplikasi, setara halaman render daemon (`margin:0`, gaya UA). Board meng-clip
 * (`contain: paint`); node bebas (host `.free`) tidak — node yang diputar/berbayangan melewati kotak host-nya.
 */
const SHADOW_CSS =
  ':host{all:initial;display:block;contain:layout paint}:host(.free){contain:layout}.root{position:relative}' +
  // A board being played is a page in a window: its content scrolls inside the host's height.
  ':host([data-lakar-scrolls]) .root{height:100%;overflow:hidden auto;overscroll-behavior:contain;scrollbar-width:none;outline:none}';

/**
 * Mount board `boardId` dari dokumen ter-resolve ke shadow root `host` (dibuat sekali, open). Isi lama diganti.
 * Mengembalikan elemen board (`[data-lakar-id=boardId]`). Board tidak ada → exception dari `mountBoard`.
 */
export function mountLive(host: HTMLElement, doc: ResolvedDocument, boardId: string, deps: RenderDeps, opts: { animationMode?: 'canvas' | 'present'; scrolls?: boolean } = {}): HTMLElement {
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
  host.toggleAttribute('data-lakar-scrolls', opts.scrolls === true);
  const el = mountBoard(doc, boardId, root, { assetBase: viewerHost().assetBase ?? LIVE_ASSET_BASE, icons: deps.icons, presets: ANIMATION_PRESETS, animationMode: opts.animationMode ?? 'canvas', posterWhenReduced: true });
  (host as MotionHost)[PLAYING] = playing;
  installAnimationPlayback(host, shadow, el, doc, boardId);
  // Set while playing so the board can take the keyboard; editing must find the markup as it was.
  if (!playing) root.removeAttribute('tabindex');
  if (playing) {
    root.scrollTop = 0;
    const board = doc.pages.flatMap((p) => p.children).find((b) => b.id === boardId);
    if (board) (host as MotionHost)[DRIVER] = startMotion(root, motionSpecs(board as never, doc.keyframes, ANIMATION_PRESETS), { board: boardId, scroller: opts.scrolls ? root : undefined });
  }
  return el;
}

const DRIVER = Symbol('lakarMotionDriver');
const PLAYING = Symbol('lakarPlaying');
type MotionHost = HTMLElement & { [DRIVER]?: (() => void) | undefined; [PLAYING]?: boolean | undefined };

/** Stop following the scroll position and the pointer on a live board (before it is mounted again or removed). */
export function stopLiveMotion(host: HTMLElement): void {
  (host as MotionHost)[DRIVER]?.();
  (host as MotionHost)[DRIVER] = undefined;
}

/** The scrolling element of a board mounted with `scrolls`. */
export const liveScroller = (host: HTMLElement | null | undefined): HTMLElement | undefined =>
  host?.hasAttribute('data-lakar-scrolls') ? (host.shadowRoot?.querySelector<HTMLElement>('.root') ?? undefined) : undefined;


/**
 * Muat ulang gambar `ids` yang tadinya gagal di semua board live (`arrived` dari file bersama). Browser tidak mencoba
 * lagi URL latar yang gagal, jadi URL-nya diberi query baru; mount berikutnya kembali memakai URL biasa.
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

// Pemutar animasi live: compiler CSS menangani load/hover/prototype; inView memakai satu observer per board.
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

/** Toggle Play motion sesi viewer (tidak dipersist). */
export function setPlayMotion(play: boolean): void {
  if (userMotion === play) return;
  userMotion = play;
  syncMotionPause();
  for (const listener of MOTION_LISTENERS) listener();
}

/** Langganan state Play motion (dipakai menu zoom dan seksi Animation inspector). */
export function subscribePlayMotion(listener: () => void): () => void {
  MOTION_LISTENERS.add(listener);
  return () => MOTION_LISTENERS.delete(listener);
}

/** Suppress animasi layer selama gestur edit agar transform sementara tidak melawan input pointer. */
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

function installAnimationPlayback(host: HTMLElement, shadow: ShadowRoot, boardEl: HTMLElement, doc: ResolvedDocument, boardId: string): void {
  const board = doc.pages.flatMap((p) => p.children).find((b) => b.id === boardId);
  const anyHost = host as unknown as Record<symbol, unknown>;
  (anyHost[OBSERVER] as IntersectionObserver | undefined)?.disconnect();
  if (!board) return;
  const targets = animatedNodes(board).filter(([, triggers]) => triggers.includes('inView')).map(([id]) => boardEl.querySelector<HTMLElement>(`[data-lakar-id="${id}"]`)).filter((el): el is HTMLElement => !!el);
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
 * Sumber gambar board di canvas: DOM hidup hanya untuk versi terkini dengan dokumen termuat; pratinjau versi
 * (History) dan canvas tanpa dokumen memakai PNG (AD-6).
 */
export const boardSource = (hasDoc: boolean, previewing: boolean): 'live' | 'snapshot' => (hasDoc && !previewing ? 'live' : 'snapshot');

/** Nama keyframes custom yang direferensikan board (rekursif; urutan dokumen, unik). */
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

/** Subset tabel keyframes yang memengaruhi board; edit keyframes lain tidak memicu mount ulang. */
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

/** Whether the board has something to play: an animation, or an interaction that runs in place (`interactive`). */
export const playable = (board: ResolvedBoardNode, interactive: (id: string) => boolean): boolean => someNode(board as unknown as MotionNode, (n) => !!n.animations?.length || interactive(n.id));

/** Ikon dokumen yang dipakai board; ganti SVG sebuah ikon me-mount ulang hanya board yang memakainya. */
export const boardIconDeps = (board: ResolvedBoardNode | undefined, icons: Readonly<Record<string, unknown>> | undefined): unknown =>
  board && icons ? customIconNames(board).map((n) => icons[n] ?? null) : [];

/** Signature of a resolved board: it is mounted again only when the board or the keyframes, icons or document fonts it uses change. */
export const boardSignature = (board: ResolvedBoardNode | undefined, keyframes?: unknown, icons?: unknown, fonts?: unknown): string => (board ? JSON.stringify([board, keyframes ?? null, icons ?? [], fonts ?? []]) : '');
