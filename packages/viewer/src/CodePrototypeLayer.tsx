// Code prototypes on the canvas (spec-code-prototype): HTML/CSS/JS pages written by an agent, played in place.
// Content runs in a `sandbox` iframe with an opaque origin (`buildPrototypeDocument`, @lakar/schema): no access to the
// app, cookies, or lakard. At rest = frozen at the last position (`pause`); click the content or Play = run; Esc inside
// the page (`stop`) or a click outside = freeze again. Selection through the title: move, resize, rename, duplicate, delete.
// Page errors show below it with actions for the agent; positions of commented elements are reported to Canvas
// (spec-prototype-polish). A prototype with a `url` shows a running application (`AppPreview.tsx`): it cannot be
// frozen and Esc inside it belongs to the app, so a click outside stops it. An app that installs the connection
// script (spec-app-bridge) sends the same messages: elements, errors, and its page.
import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';
import { CODE_PROTOTYPE_NAME_MAX, CODE_PROTOTYPE_SANDBOX, buildPrototypeDocument, parsePrototypeMessage, prototypeAssets, type CodePrototype, type CommentPrototype, type DocOp } from '@lakar/schema';
import type { ToastState } from './AddLayer';
import { AppScreen, appHost, dismissConnectHint, openInBrowser, useAppState, useConnectHint } from './AppPreview';
import { copyText } from './copy';
import { mod } from './EditMenu';
import { Menu, type Item } from './FileMenu';
import { viewerHost } from './host';
import { Icon } from './icons';
import { newId } from './newId';
import type { Camera } from './viewState';

/** Phone screen width (px); its button only exists for prototypes wider than this. */
export const PHONE_WIDTH = 390;
/** Delay before a prototype that is not being played is frozen: entry animations get to finish. */
export const SETTLE_MS = 1200;
const SIZE_MIN = 120;
const SIZE_MAX = 10000;
/** Minimum bar width (screen px) for all controls to fit; below it only Play and the menu. */
const BAR_FULL = 230;
const BAR_MIN = 90;
/** Error line width (screen px) when zoomed far out: message and actions stay readable. */
const ERROR_MIN = 360;
/** Distance of a copy from other objects on the canvas. */
const GAP = 80;
/** An iframe that does not answer `pick` (stuck script) → comment at that point without an element. */
const PICK_MS = 400;
const ERRORS_MAX = 20;

/** Prompt for the agent: a new prototype from a board. */
export const createPrototypePrompt = (slug: string, board: { id: string; name: string }): string =>
  [
    `Build a live prototype of the board "${board.name}" in Lakar.`,
    '',
    `1. Open the document: open_doc with slug "${slug}".`,
    `2. Read the design: screenshot and export_code for board ${board.id}. Match its layout, copy, colors, fonts and images.`,
    `3. Create it with write_prototype, sourceId "${board.id}". Make it scroll, and make every control work: navigation, buttons, tabs, accordions, forms, hover states. Add motion where it helps.`,
    '4. Check it with screenshot_prototype at the default width, at width 390, and after clicks. Fix every error in console.',
  ].join('\n');

/** Prompt for the agent: change an existing prototype; the user adds the change at the end. */
export const updatePrototypePrompt = (slug: string, p: { id: string; name: string }): string =>
  [
    `Update the live prototype "${p.name}" (${p.id}) in the Lakar document "${slug}".`,
    `Open the document with open_doc, read it with read_prototype, change it with write_prototype (id and edits), then check it with screenshot_prototype.`,
    '',
    'Change: ',
  ].join('\n');

/** Prompt for the agent: fix the errors shown on a prototype. */
export const fixPrototypePrompt = (slug: string, p: { id: string; name: string; url?: string | undefined }, errors: readonly string[], page?: string): string =>
  [
    ...(p.url !== undefined
      ? [`Fix the running app at ${p.url}.`, 'Find the code in its project, fix it there, and check it at that address.']
      : [
          `Fix the live prototype "${p.name}" (${p.id}) in the Lakar document "${slug}".`,
          'Open the document with open_doc, read it with read_prototype, fix it with write_prototype (id and edits), then check that console is empty with screenshot_prototype.',
        ]),
    '',
    ...(page !== undefined ? [`Page: ${page}`] : []),
    'Errors:',
    ...errors.map((e) => `- ${e}`),
  ].join('\n');

const assetCache = new Map<string, Promise<string | undefined>>();
/** Document assets as data URIs (an opaque origin cannot load `/assets/*` in a cookie-protected workspace). */
export function prototypeAssetData(sha: string): Promise<string | undefined> {
  let hit = assetCache.get(sha);
  if (!hit) {
    hit = viewerHost()
      .fetch(`${viewerHost().assetBase ?? '/assets/'}${sha}`)
      .then(async (r) => {
        if (!r.ok) return undefined;
        const blob = await r.blob();
        return new Promise<string>((resolve, reject) => {
          const f = new FileReader();
          f.onload = () => resolve(String(f.result));
          f.onerror = () => reject(f.error ?? new Error('asset could not be read'));
          f.readAsDataURL(blob);
        });
      })
      .catch(() => undefined);
    // Failures are not remembered: retried the next time a prototype is loaded.
    void hit.then((v) => v === undefined && assetCache.delete(sha));
    assetCache.set(sha, hit);
  }
  return hit;
}

/** Prototype loaded without some of its images; reloaded once the images arrive (`arrived` of shared files). */
const awaiting = new Set<{ shas: readonly string[]; reload: () => void }>();
export function prototypeAssetsArrived(ids: readonly string[]): void {
  for (const a of [...awaiting]) if (a.shas.some((s) => ids.includes(s))) a.reload();
}

/** `srcdoc` for `html`, and its load number; `undefined` while the first assets load (the old load stays visible). */
function useSrcDoc(html: string, enabled: boolean): { doc: string; n: number } | undefined {
  const [state, setState] = useState<{ doc: string; n: number } | undefined>(undefined);
  useEffect(() => {
    if (!enabled) return;
    let stale = false;
    let waiting: { shas: readonly string[]; reload: () => void } | undefined;
    const setDoc = (doc: string) => setState((s) => ({ doc, n: (s?.n ?? 0) + 1 }));
    const shas = prototypeAssets(html);
    if (!shas.length) setDoc(buildPrototypeDocument(html));
    else {
      const load = () => void Promise.all(shas.map(async (s) => [s, await prototypeAssetData(s)] as const)).then((all) => {
        if (stale) return;
        setDoc(buildPrototypeDocument(html, { assets: new Map(all.flatMap(([s, d]) => (d ? [[s, d] as const] : []))) }));
        if (waiting) awaiting.delete(waiting);
        const missing = all.flatMap(([s, d]) => (d ? [] : [s]));
        waiting = missing.length ? { shas: missing, reload: load } : undefined;
        if (waiting) awaiting.add(waiting);
      });
      load();
    }
    return () => {
      stale = true;
      if (waiting) awaiting.delete(waiting);
    };
  }, [html, enabled]);
  return state;
}

type Box = { x: number; y: number; width: number; height: number };
type Rect = [number, number, number, number];
/** Visible box of a prototype (page coordinates), pinned element boxes inside it (prototype page px), and the app page. `away` = the app moved to a page without the connection script. */
export type PrototypeAnchors = { box: Box; rects: Readonly<Record<string, Rect | null>>; path?: string | undefined; away?: boolean | undefined };
/** No `selector` = the page background; `path` only from running apps. */
export type PickedElement = { selector?: string; label?: string; at?: [number, number]; path?: string };
export type PrototypeHandle = { pick: (x: number, y: number) => Promise<PickedElement | undefined>; reveal: (to: Pick<CommentPrototype, 'selector' | 'path'>) => void };

/**
 * Pin point on a prototype (page coordinates). A missing or unmeasured element → top left corner; an element
 * scrolled off the prototype screen → `hidden` with the nearest edge point. App on another page → `hidden`.
 */
export function prototypePin(anchor: CommentPrototype, box: Box, rects: PrototypeAnchors['rects'] = {}, path?: string): { x: number; y: number; hidden: boolean } {
  const [ax, ay] = anchor.at ?? [0, 0];
  if (anchor.path !== undefined && path !== undefined && anchor.path !== path) return { x: box.x, y: box.y, hidden: true };
  if (anchor.selector === undefined) return { x: box.x + ax * box.width, y: box.y + ay * box.height, hidden: false };
  const r = rects[anchor.selector];
  if (!r) return { x: box.x, y: box.y, hidden: false };
  const x = r[0] + ax * r[2];
  const y = r[1] + ay * r[3];
  const cx = Math.min(box.width, Math.max(0, x));
  const cy = Math.min(box.height, Math.max(0, y));
  return { x: box.x + cx, y: box.y + cy, hidden: cx !== x || cy !== y };
}

/** An empty place of size `size` to the right of `p`, skipping every object it would overlap. */
export function duplicateSpot(p: Box, others: readonly Box[], size: Pick<Box, 'width' | 'height'> = p): { x: number; y: number } {
  let x = p.x + p.width + GAP;
  for (;;) {
    const hit = others.find((b) => x < b.x + b.width && x + size.width > b.x && p.y < b.y + b.height && p.y + size.height > b.y);
    if (!hit) return { x, y: p.y };
    x = hit.x + hit.width + GAP;
  }
}

const clampSize = (n: number) => Math.min(SIZE_MAX, Math.max(SIZE_MIN, Math.round(n)));

export type PrototypeLayerProps = {
  prototypes: readonly CodePrototype[];
  slug: string;
  cam: Camera;
  /** Canvas size (px): off-screen prototypes are not loaded until approached. */
  view: { w: number; h: number };
  /** The prototype being played (state in Canvas: touch taps and outside clicks are handled there). */
  playing: string | undefined;
  onPlay: (id: string | undefined) => void;
  /** Select tool active: mouse clicks belong to this layer; other tools (Hand, Comment, insert) stay the canvas's. */
  interactive: boolean;
  editable: boolean;
  selectedId: string | undefined;
  onSelect: (id: string | undefined) => void;
  onCommit?: ((ops: DocOp[], description: string) => Promise<number | undefined>) | undefined;
  onToast?: ((t: ToastState) => void) | undefined;
  /** Version preview: nothing shows, but what is already known is still remembered. */
  hidden?: boolean;
  /** A new prototype appeared while the canvas was open. */
  onAppear?: ((p: CodePrototype) => void) | undefined;
  /** Boards of this page: copies do not overlap them. */
  obstacles?: readonly Box[] | undefined;
  /** Selectors of commented elements per prototype. */
  watch?: Readonly<Record<string, readonly string[]>> | undefined;
  onAnchors?: ((id: string, a: PrototypeAnchors | undefined) => void) | undefined;
  handles?: RefObject<Map<string, PrototypeHandle>> | undefined;
  /** Ask the agent to fix errors through a comment; `undefined` = comments unavailable (copy the prompt only). */
  onAskFix?: ((p: CodePrototype, message: string, path?: string) => void) | undefined;
  /** Change the address of a `url` prototype. */
  onEditApp?: ((p: CodePrototype) => void) | undefined;
  /** Open the instructions for installing the connection script in the app. */
  onConnectApp?: ((p: CodePrototype) => void) | undefined;
  /** Open the React component export dialog for an `html` prototype. */
  onExport?: ((p: CodePrototype) => void) | undefined;
  /** `false` = lakard is not running on the user's computer (cloud workspace). */
  appsSupported?: boolean | undefined;
};

export function PrototypeLayer(props: PrototypeLayerProps) {
  const { prototypes, hidden, onAppear, obstacles, onCommit, onSelect } = props;
  // What already exists when the canvas opens is not animated.
  const known = useRef<Set<string> | null>(null);
  known.current ??= new Set(prototypes.map((p) => p.id));
  const fresh = useRef(new Set<string>());
  for (const p of prototypes) {
    if (known.current.has(p.id)) continue;
    known.current.add(p.id);
    fresh.current.add(p.id);
  }
  const appear = useRef(onAppear);
  appear.current = onAppear;
  const seen = useRef(new Set<string>());
  useEffect(() => {
    for (const p of prototypes) {
      if (!fresh.current.has(p.id) || seen.current.has(p.id)) continue;
      seen.current.add(p.id);
      appear.current?.(p);
    }
  }, [prototypes]);
  const duplicate = (p: CodePrototype) => {
    if (!onCommit) return;
    const id = newId();
    const copy = { ...p, id, name: `${p.name.slice(0, CODE_PROTOTYPE_NAME_MAX - 5)} copy`, ...duplicateSpot(p, [...(obstacles ?? []), ...prototypes]) };
    // A user's copy is not agent writing: no build animation and no camera pan.
    known.current!.add(id);
    void onCommit([{ op: 'addCodePrototype', prototype: copy }], `Duplicate prototype ${p.name}`).then((rev) => rev !== undefined && onSelect(id));
  };
  if (hidden) return null;
  return prototypes.map((p) => <PrototypeFrame key={p.id} {...props} p={p} fresh={fresh.current.has(p.id)} onDuplicate={() => duplicate(p)} />);
}

const NO_SELECTORS: readonly string[] = [];
const NO_RECTS: PrototypeAnchors['rects'] = {};
type PageError = { message: string; path?: string | undefined };

function PrototypeFrame({ p, fresh, slug, cam, view, playing: playingId, onPlay, interactive, editable, selectedId, onSelect, onCommit, onToast, watch, onAnchors, handles, onAskFix, onEditApp, onConnectApp, onExport, appsSupported, onDuplicate }: PrototypeLayerProps & { p: CodePrototype; fresh: boolean; onDuplicate: () => void }) {
  const playing = playingId === p.id;
  const selected = selectedId === p.id;
  const canEdit = editable && onCommit !== undefined;
  const frame = useRef<HTMLIFrameElement>(null);
  const playBtn = useRef<HTMLButtonElement>(null);
  /** Preview box while moving/resizing and until the commit loads. */
  const [draft, setDraft] = useState<Box | undefined>(undefined);
  const [phone, setPhone] = useState(false);
  const [nonce, setNonce] = useState(0);
  const [menu, setMenu] = useState<{ x: number; y: number } | undefined>(undefined);
  const [renaming, setRenaming] = useState(false);
  /** Unanswered commits: meanwhile the preview is not released (rapid arrows do not lose steps). */
  const pending = useRef(0);
  useEffect(() => {
    if (!pending.current) setDraft(undefined);
  }, [p.x, p.y, p.width, p.height]);

  const box = draft ?? p;
  const wide = box.width > PHONE_WIDTH;
  const width = phone && wide ? PHONE_WIDTH : box.width;
  const left = cam.x + box.x * cam.z;
  const top = cam.y + box.y * cam.z;
  const w = width * cam.z;
  const h = box.height * cam.z;

  // Load when first near the screen, then stay mounted (scroll position and content survive panning).
  const near = view.w > 0 && left < view.w * 2 && left + w > -view.w && top < view.h * 2 && top + h > -view.h;
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    if (near) setMounted(true);
  }, [near]);
  const page = useSrcDoc(p.html ?? '', mounted && p.url === undefined);
  const app = useAppState(p.url, mounted, nonce, appsSupported);
  /** Its content is playable: an HTML page, or a connected app. */
  const live = p.url === undefined || app.state.kind === 'ok';
  // Reveal: a new prototype, or its code replaced while the canvas is open.
  const reveal = page !== undefined && (fresh || page.n > 1);

  const playingRef = useRef(playing);
  playingRef.current = playing;
  const settle = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // The iframe origin is opaque, so targetOrigin can only be '*'; its messages carry no data.
  const send = (message: { lakar: string; [k: string]: unknown }) => frame.current?.contentWindow?.postMessage(message, '*');
  const post = (lakar: 'play' | 'pause') => send({ lakar });
  useEffect(() => () => clearTimeout(settle.current), []);
  const frameUrl = viewerHost().prototypeFrameUrl;
  /** iframe whose content has been sent (`prototypeFrameUrl` path). */
  const filled = useRef<HTMLIFrameElement | null>(null);
  /** iframe load whose wrapper script is ready to receive messages. */
  const [ready, setReady] = useState(0);
  const onLoad = () => {
    clearTimeout(settle.current);
    if (frameUrl !== undefined && filled.current !== frame.current) {
      // The wrapper page is ready; the second `load` comes after the prototype content is written.
      filled.current = frame.current;
      frame.current?.contentWindow?.postMessage({ lakarHtml: page?.doc }, '*');
      return;
    }
    setReady((n) => n + 1);
    if (playingRef.current) frame.current?.focus({ preventScroll: true });
    else settle.current = setTimeout(() => !playingRef.current && post('pause'), SETTLE_MS);
  };
  const wasPlaying = useRef(false);
  useLayoutEffect(() => {
    if (playing === wasPlaying.current) return;
    wasPlaying.current = playing;
    clearTimeout(settle.current);
    post(playing ? 'play' : 'pause');
    if (playing) frame.current?.focus({ preventScroll: true });
    else if (document.activeElement === frame.current) playBtn.current?.focus({ preventScroll: true });
  }, [playing]);
  // Stop: Esc inside the page (only messages from this iframe are accepted), Esc in the app (e.g. focus on a bar
  // button), and a click anywhere outside the prototype, side panels included.
  useEffect(() => {
    if (!playing) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || document.querySelector('.modal-scrim, .menu-layer')) return;
      e.preventDefault();
      e.stopPropagation();
      onPlay(undefined);
    };
    const onDown = (e: PointerEvent) => {
      if (!(e.target instanceof Element && e.target.closest(`[data-code-prototype="${p.id}"]`))) onPlay(undefined);
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('pointerdown', onDown, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('pointerdown', onDown, true);
    };
  }, [playing, onPlay, p.id]);

  /** Page errors shown, unique; closed ones (`muted`) do not reappear until the page reloads. */
  const [errors, setErrors] = useState<readonly PageError[]>([]);
  const muted = useRef(new Set<string>());
  const clearErrors = (mute: boolean) => {
    if (mute) for (const e of errors) muted.current.add(e.message);
    setErrors([]);
  };
  const [rects, setRects] = useState(NO_RECTS);
  /** The app's current page. */
  const [path, setPath] = useState<string | undefined>(undefined);
  /** Connection script in the app: `undefined` = not known yet. */
  const [linked, setLinked] = useState<boolean | undefined>(undefined);
  const [away, setAway] = useState(false);
  /** It has shown without the script before: the next connection is announced, also after Reload. */
  const wasUnlinked = useRef(false);
  /** Element to go to after the app navigates. */
  const revealNext = useRef<{ selector: string; path: string } | undefined>(undefined);
  const linkedRef = useRef(linked);
  linkedRef.current = linked;
  const awayRef = useRef(away);
  awayRef.current = away;
  const toast = useRef(onToast);
  toast.current = onToast;
  const picks = useRef(new Map<number, (el: PickedElement | undefined) => void>());
  const pickSeq = useRef(0);
  useLayoutEffect(() => {
    setErrors([]);
    muted.current.clear();
    setRects(NO_RECTS);
    setPath(undefined);
    setLinked(undefined);
    setAway(false);
    revealNext.current = undefined;
  }, [page?.n, nonce, p.url]);
  const isApp = p.url !== undefined;
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (!e.source || e.source !== frame.current?.contentWindow) return;
      const m = parsePrototypeMessage(e.data);
      if (m?.lakar === 'stop') {
        if (playingRef.current) onPlay(undefined);
      } else if (m?.lakar === 'error') {
        const { message, path: at } = m;
        if (!muted.current.has(message)) setErrors((l) => (l.length >= ERRORS_MAX || l.some((e) => e.message === message) ? l : [...l, { message, path: at }]));
      } else if (m?.lakar === 'rects') {
        setRects(m.rects);
        setPath(m.path);
        // Hash router: arrives without a new load, so there is nothing to repeat.
        if (m.path !== undefined && m.path === revealNext.current?.path) revealNext.current = undefined;
      } else if (m?.lakar === 'picked') {
        const { lakar: _, n, ...el } = m;
        picks.current.get(n)?.(el);
      } else if (isApp && m?.lakar === 'unlinked') {
        if (linkedRef.current || awayRef.current) setAway(true);
        else wasUnlinked.current = true;
        setLinked(false);
        setErrors([]);
        setRects(NO_RECTS);
        setPath(undefined);
      } else if (isApp && m?.lakar === 'ready') {
        // A new page in the app: old errors no longer apply, and the watch is sent again through `ready`.
        setErrors([]);
        muted.current.clear();
        setLinked(true);
        setAway(false);
        setReady((n) => n + 1);
        if (wasUnlinked.current) toast.current?.({ message: 'App connected', kind: 'info' });
        wasUnlinked.current = false;
        const next = revealNext.current;
        revealNext.current = undefined;
        if (next) send({ lakar: 'reveal', selector: next.selector });
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [onPlay, isApp]);
  const selectors = watch?.[p.id] ?? NO_SELECTORS;
  const watchKey = selectors.join('\n');
  useEffect(() => {
    if (ready) send({ lakar: 'watch', selectors });
    // Selector contents are represented by `watchKey`: a new array with the same content is not resent.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, watchKey]);
  const pathRef = useRef(path);
  pathRef.current = path;
  const handleMap = handles?.current;
  useEffect(() => {
    if (!handleMap || !ready) return;
    handleMap.set(p.id, {
      pick: (x, y) =>
        new Promise((resolve) => {
          const n = ++pickSeq.current;
          const done = (el: PickedElement | undefined) => {
            clearTimeout(timer);
            picks.current.delete(n);
            resolve(el);
          };
          const timer = setTimeout(() => done(undefined), PICK_MS);
          picks.current.set(n, done);
          send({ lakar: 'pick', n, x, y });
        }),
      reveal: ({ selector, path: to }) => {
        revealNext.current = selector !== undefined && to !== undefined && to !== pathRef.current ? { selector, path: to } : undefined;
        send({ lakar: 'reveal', selector, path: to });
      },
    });
    return () => void handleMap.delete(p.id);
  }, [handleMap, ready, p.id]);
  useEffect(() => {
    onAnchors?.(p.id, { box: { x: box.x, y: box.y, width, height: box.height }, rects, path, away });
  }, [onAnchors, p.id, box.x, box.y, width, box.height, rects, path, away]);
  useEffect(() => () => onAnchors?.(p.id, undefined), [onAnchors, p.id]);

  const commit = (patch: Partial<Box> & { name?: string }, description: string) => {
    if (!onCommit) return;
    pending.current++;
    void onCommit([{ op: 'updateCodePrototype', id: p.id, patch }], description).then((rev) => {
      pending.current--;
      if (rev === undefined) setDraft(undefined);
    });
  };
  const remove = () => {
    onSelect(undefined);
    if (playing) onPlay(undefined);
    void onCommit?.([{ op: 'removeCodePrototype', id: p.id }], `Delete prototype ${p.name}`);
  };
  // Selected: Delete removes, arrows move, Esc releases. Capture phase: ahead of the Viewer's layer shortcuts.
  const keys = useRef<(e: KeyboardEvent) => boolean>(() => false);
  keys.current = (e) => {
    if (canEdit && (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'd') {
      if (!e.repeat) onDuplicate();
      return true;
    }
    if (e.metaKey || e.ctrlKey || e.altKey) return false;
    if (e.key === 'Escape') {
      onSelect(undefined);
      return true;
    }
    if (!canEdit) return false;
    if (e.key === 'Delete' || e.key === 'Backspace') {
      remove();
      return true;
    }
    const step = e.shiftKey ? 10 : 1;
    const dir = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
    if (!dir) return false;
    const next = { x: box.x + dir[0]!, y: box.y + dir[1]!, width: box.width, height: box.height };
    setDraft(next);
    commit({ x: next.x, y: next.y }, `Move prototype ${p.name}`);
    return true;
  };
  useEffect(() => {
    if (!selected) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.composedPath()[0];
      if (t instanceof HTMLElement && (t.matches('input, textarea, select') || t.isContentEditable)) return;
      if (document.querySelector('.modal-scrim, .menu-layer')) return;
      if (!keys.current(e)) return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [selected]);

  /** Pointer owned by this layer (not pan, pinch, or another canvas tool). */
  const mine = (e: ReactPointerEvent) => interactive && e.button === 0 && e.pointerType !== 'touch';
  const gesture = useRef<{ id: number; x: number; y: number; from: Box; box?: Box; resize: boolean } | undefined>(undefined);
  const start = (e: ReactPointerEvent<HTMLElement>, resize: boolean) => {
    if (!mine(e)) return;
    e.stopPropagation();
    onSelect(p.id);
    if (!canEdit) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    gesture.current = { id: e.pointerId, x: e.clientX, y: e.clientY, from: { x: box.x, y: box.y, width, height: box.height }, resize };
  };
  const move = (e: ReactPointerEvent<HTMLElement>) => {
    const g = gesture.current;
    if (!g || g.id !== e.pointerId) return;
    e.stopPropagation();
    const dx = e.clientX - g.x;
    const dy = e.clientY - g.y;
    if (!g.box && Math.hypot(dx, dy) < 3) return;
    g.box = g.resize
      ? { ...g.from, width: clampSize(g.from.width + dx / cam.z), height: clampSize(g.from.height + dy / cam.z) }
      : { ...g.from, width: box.width, x: Math.round(g.from.x + dx / cam.z), y: Math.round(g.from.y + dy / cam.z) };
    if (g.resize) setPhone(false);
    setDraft(g.box);
  };
  const end = (e: ReactPointerEvent<HTMLElement>) => {
    const g = gesture.current;
    if (!g || g.id !== e.pointerId) return;
    e.stopPropagation();
    gesture.current = undefined;
    if (!g.box) return;
    if (e.type === 'pointercancel') setDraft(undefined);
    else if (g.resize) commit({ width: g.box.width, height: g.box.height }, `Resize prototype ${p.name}`);
    else commit({ x: g.box.x, y: g.box.y }, `Move prototype ${p.name}`);
  };
  const drag = (resize: boolean) => ({ onPointerDown: (e: ReactPointerEvent<HTMLElement>) => start(e, resize), onPointerMove: move, onPointerUp: end, onPointerCancel: end });

  const copy = (text: string, message: string) =>
    void copyText(text).then(
      () => onToast?.({ message, kind: 'info' }),
      () => onToast?.({ message: 'Couldn’t copy to the clipboard.', kind: 'error' }),
    );
  const url = p.url;
  const canConnect = url !== undefined && canEdit && onConnectApp !== undefined && live && linked !== true;
  const items = (): Item[] => {
    const run = (fn: () => void) => () => {
      setMenu(undefined);
      fn();
    };
    return [
      ...(url !== undefined
        ? [
            { label: 'Open in browser', icon: 'externalLink' as const, run: run(() => openInBrowser(url)) },
            { label: 'Copy address', icon: 'copy' as const, run: run(() => copy(url, 'Address copied')) },
            ...(canConnect ? [{ label: 'Connect app…', icon: 'plug' as const, run: run(() => onConnectApp?.(p)) }] : []),
            ...(canEdit && onEditApp ? [{ label: 'Change address…', icon: 'link' as const, run: run(() => onEditApp(p)) }] : []),
          ]
        : [
            ...(canEdit ? [{ label: 'Copy prompt to update', icon: 'copy' as const, run: run(() => copy(updatePrototypePrompt(slug, p), 'Prompt copied. Paste it to your agent and add your change.')) }] : []),
            { label: 'Copy HTML', icon: 'code' as const, run: run(() => copy(p.html ?? '', 'Prototype HTML copied')) },
            ...(onExport ? [{ label: 'Export React component…', icon: 'codeXml' as const, run: run(() => onExport(p)) }] : []),
          ]),
      ...(canEdit
        ? [
            { label: 'Duplicate', icon: 'copy' as const, shortcut: mod('D'), run: run(onDuplicate) },
            { label: 'Rename', icon: 'pencil' as const, run: run(() => setRenaming(true)) },
            { label: 'Delete', icon: 'trash' as const, shortcut: 'Del', danger: true, separator: true, run: run(remove) },
          ]
        : []),
    ];
  };
  // Phone width when zoomed far out: the bar stays complete, otherwise the back-to-full-width button disappears.
  const full = w >= BAR_FULL || (phone && wide);
  const pages = new Set(errors.map((e) => e.path));
  /** All errors to copy; their page is written too when it differs. */
  const errorLines = errors.map((e) => (pages.size > 1 && e.path !== undefined ? `${e.message} on ${e.path}` : e.message));
  const errorPage = pages.size === 1 ? errors[0]!.path : undefined;
  const hint = useConnectHint() && canConnect && linked === false && selected && !playing && errors.length === 0;
  return (
    <div className={`code-proto${playing ? ' playing' : ''}${selected ? ' selected' : ''}`} data-code-prototype={p.id} style={{ left, top, width: w, height: h }}>
      <div className="code-proto-bar" style={{ width: Math.max(w, phone && wide ? BAR_FULL : BAR_MIN) }}>
        {renaming ? (
          <input
            className="code-proto-rename canvas-overlay-ui"
            aria-label="Prototype name"
            defaultValue={p.name}
            maxLength={CODE_PROTOTYPE_NAME_MAX}
            autoFocus
            onFocus={(e) => e.currentTarget.select()}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Escape') e.currentTarget.value = p.name;
              if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur();
            }}
            onBlur={(e) => {
              const name = e.currentTarget.value.trim();
              setRenaming(false);
              if (name && name !== p.name) commit({ name }, `Rename prototype ${name}`);
            }}
          />
        ) : (
          <div className="code-proto-name" title={url !== undefined && appHost(url) !== p.name ? `${p.name} (${url})` : p.name} {...drag(false)} onDoubleClick={() => canEdit && setRenaming(true)}>
            <Icon name={url !== undefined ? 'monitor' : 'code'} size={12} />
            <span>{p.name}</span>
          </div>
        )}
        <div className="code-proto-tools canvas-overlay-ui" role="toolbar" aria-label={`${p.name} controls`}>
          {full && wide && (
            <>
              <button type="button" aria-label="Full width" title="Full width" aria-pressed={!phone} onClick={() => setPhone(false)}>
                <Icon name="monitor" size={13} />
              </button>
              <button type="button" aria-label="Phone width" title={`Phone width (${PHONE_WIDTH}px)`} aria-pressed={phone} onClick={() => setPhone(true)}>
                <Icon name="smartphone" size={13} />
              </button>
              <span className="gap" />
            </>
          )}
          {full && (
            <button type="button" aria-label={url !== undefined ? 'Reload' : 'Restart'} title={url !== undefined ? 'Reload' : 'Restart'} onClick={() => setNonce((n) => n + 1)}>
              <Icon name="rotateCcw" size={13} />
            </button>
          )}
          <button ref={playBtn} type="button" className="play" aria-label={playing ? 'Pause' : 'Play'} title={url !== undefined ? (playing ? 'Stop using (click outside)' : 'Use app') : playing ? 'Pause (Esc)' : 'Play'} disabled={!live} onClick={() => onPlay(playing ? undefined : p.id)}>
            <Icon name={playing ? 'pause' : 'play'} size={13} />
          </button>
          <button
            type="button"
            aria-label="More"
            title="More"
            aria-haspopup="menu"
            aria-expanded={menu !== undefined}
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              setMenu({ x: r.left, y: r.bottom + 4 });
            }}
          >
            <Icon name="ellipsis" size={13} />
          </button>
        </div>
      </div>
      <div
        key={page?.n}
        className={`code-proto-view${reveal ? ' reveal' : ''}`}
        {...(live ? {} : { ...drag(false), onPointerDown: (e: ReactPointerEvent<HTMLElement>) => !(e.target as Element).closest('button') && start(e, false) })}
      >
        {url !== undefined && (
          <AppScreen
            url={url}
            name={p.name}
            state={app.state}
            retry={app.retry}
            frameKey={nonce}
            frameRef={frame}
            playing={playing}
            onLoad={() => playingRef.current && frame.current?.focus({ preventScroll: true })}
            style={{ width, height: box.height, transform: `scale(${cam.z})` }}
            size={{ w, h }}
          />
        )}
        {page && (
          <iframe
            key={nonce}
            ref={frame}
            title={p.name}
            sandbox={CODE_PROTOTYPE_SANDBOX}
            referrerPolicy="no-referrer"
            {...(frameUrl !== undefined ? { src: frameUrl } : { srcDoc: page.doc })}
            inert={!playing}
            onLoad={onLoad}
            style={{ width, height: box.height, transform: `scale(${cam.z})` }}
          />
        )}
        {!playing && live && (
          <button
            type="button"
            className="code-proto-cover"
            data-prototype-cover={p.id}
            aria-label={`${url !== undefined ? 'Use' : 'Play'} ${p.name}`}
            onPointerDown={(e) => mine(e) && e.stopPropagation()}
            onClick={(e) => (interactive || e.detail === 0) && onPlay(p.id)}
          >
            {w >= 120 && h >= 80 && (
              <span>
                <Icon name="play" size={12} />
                {url !== undefined ? 'Click to use' : 'Click to play'}
              </span>
            )}
          </button>
        )}
      </div>
      {reveal && <div key={`line:${page.n}`} className="code-proto-line" aria-hidden="true" />}
      {errors.length > 0 && w >= BAR_MIN && (
        <div className="code-proto-error canvas-overlay-ui" role="status" style={{ maxWidth: Math.max(w, ERROR_MIN) }} title={errorLines.join('\n')}>
          <Icon name="alert" size={13} />
          <span className="msg">{errors[0]!.message}</span>
          {errors.length > 1 && <span className="more">+{errors.length - 1}</span>}
          {canEdit &&
            (onAskFix ? (
              <button
                type="button"
                onClick={() => {
                  // The app is not reloaded when fixed: an error that reappears must be visible.
                  clearErrors(!isApp);
                  if (playing) onPlay(undefined);
                  onAskFix(p, errorLines.join('\n'), errorPage);
                }}
              >
                Ask agent to fix
              </button>
            ) : (
              <button type="button" onClick={() => copy(fixPrototypePrompt(slug, p, errorLines, errorPage), 'Fix prompt copied. Paste it to your agent.')}>
                Copy fix prompt
              </button>
            ))}
          <button type="button" className="icon" aria-label="Copy error" title="Copy error" onClick={() => copy(errorLines.join('\n'), 'Error copied')}>
            <Icon name="copy" size={12} />
          </button>
          <button type="button" className="icon" aria-label="Dismiss error" title="Dismiss" onClick={() => clearErrors(true)}>
            <Icon name="x" size={12} />
          </button>
        </div>
      )}
      {hint && w >= BAR_MIN && (
        <div className="code-proto-error connect canvas-overlay-ui" style={{ maxWidth: Math.max(w, ERROR_MIN) }}>
          <Icon name="plug" size={13} />
          <span className="msg">Pin comments to elements and see errors</span>
          <button type="button" onClick={() => onConnectApp?.(p)}>
            Connect app
          </button>
          <button type="button" className="icon" aria-label="Dismiss" title="Dismiss" onClick={dismissConnectHint}>
            <Icon name="x" size={12} />
          </button>
        </div>
      )}
      {selected && canEdit && <div className="code-proto-resize" title="Resize" {...drag(true)} />}
      {menu && (
        <div className="canvas-overlay-ui">
          <Menu x={menu.x} y={menu.y} items={items()} onClose={() => setMenu(undefined)} />
        </div>
      )}
    </div>
  );
}
