// Viewer canvas: boards at the document's x/y positions. The current version = live DOM (editor-canvas story 3, AD-6): the document
// is resolved once per document object (`resolveDocument`, AD-10), each board is mounted with `mountBoard` into a shadow root
// (liveBoard.ts) and scaled by the camera transform; no POST /screenshot. Version preview stays on snapshot PNGs.
// Pan, zoom, Fit, selection, Export PNG (ExportPopover) and the layer insert tools (app 4, below). On the live canvas,
// multi-selection, marquee, move, reorder, resize and toolbar Undo/Redo live in canvasEdit.tsx (editor-canvas story 4).
// Version preview mode (History, app 3): boards from the snapshot (POST revs/:rev/screenshot), a banner
// "Previewing …" with Back to latest / Restore this version; Export and agent outlines are hidden.
// Edit tools (batch 4) must stay disabled while `preview` is set.
// The layout_check summary pill at the bottom left was removed (spec-viewer-collapsible-panels): the finding count shows
// as a badge on the Checks tab. The `leadingActions` slot (right sidebar toggle) stays at the top right during a preview.
// Agent presence (app 5, spec-agent-scan-build): per Live session a 1px dashed border on the board it is in, a scan line
// top → bottom while the agent works, a build line when a new node enters, a "Just changed" outline after an execute, and
// an agent pointer gliding in document coordinates (pan/zoom do not leave it behind). This layer does not capture the pointer.
// Manual layers (app 4): insert tools Frame (F), Rectangle (R), Ellipse (O), Text (T), Image (Shift+Ctrl/Cmd+K),
// Icon (I). Click on a board → `onInsert` with board coordinates; Frame on empty space → page coordinates (new board).
// After one insert the tool returns to Select. `editable` false (version preview, offline) → insert tools disabled.
// Touch (app 9): two fingers = pinch-zoom at the midpoint + pan (sheet.ts `pinchCamera`); one finger with the
// Select/Hand tool = pan; tap (movement ≤8px) = select/insert like a click. Lifting the second finger → one-finger pan without a jump.
// Design parity: Waiting state (dashed box + `open_doc slug: …` hint), layout_check finding markers
// (dashed outline + circle at the top right corner of the node/board), offline mode (dimmed boards + "Last synced …"
// pill), and the `overlay` slot for the rollback toast / Follow chip from Viewer. PNG path (version preview,
// or without `doc`): the old board PNG stays until the new rev's PNG has loaded (no skeleton flicker); live
// path: the old DOM stays until the new mount is ready.
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type MutableRefObject, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { findBoard } from '@lakar/render';
import { findRoot, resolveDocument, type CodePrototype, type CommentPrototype, type DocOp, type Interaction, type InteractionTrigger, type LakarDocument, type ResolvedBoardNode, type ResolvedDocument } from '@lakar/schema';
import { boardFontDeps, boardIconDeps, boardKeyframeDeps, boardSignature, boardSource, followHeight, getPlayMotion, inPlace, liveScroller, loadBoardDeps, mountLive, playable, RenderDepsCache, runInPlace, setEditMotionSuppressed, setPlayMotion, showStates, stopLiveMotion, subscribePlayMotion } from './liveBoard';
import type { StatePreview } from './stateModel';
import { BoardPlayTools, PLAY_TRIGGERS, PLAY_TOOLS_MIN, playHeight, scrollsInside, useBoardPlay, type BoardPlay } from './boardPlay';
import { interactionsAt, type NodeEntry } from './interactions';
import { api, errorText } from './api';
import type { CommentThread } from './api';
import { CommentPin, CommentThreadCard, NewCommentCard, pinPoint, threadLocation, type CanvasComments } from './comments';
import { PrototypeLayer, prototypePin, type PrototypeAnchors, type PrototypeHandle } from './CodePrototypeLayer';
import { SelectionBox, useCanvasEdit } from './canvasEdit';
import { usePathTools, type PathEditPanel } from './pathTools';
import { INSERT_KINDS, SIZED_INSERT_KINDS, type InsertKind, type InsertSize } from './codegen';
import type { ToastState } from './AddLayer';
import { COMPONENT_DRAG_TYPE, exitInstanceSelection, type ComponentInfo } from './componentModel';
import { ExportButton } from './ExportPopover';
import { isWebHost } from './host';
import { Menu, type Item } from './FileMenu';
import { hitPath, indexGeo, SECTION_PAD, unionBox, type GeoNode } from './gesture';
import { useOffline, useRetry } from './hooks';
import { Icon, type IconName } from './icons';
import { inkAt } from './autoTextColor';
import type { AgentPresence, PendingAgent, Rect } from './presence';
import type { WorkingMark } from './agentWorking';
import { agentVar, FadeQueue, followCamera, followWait, generatingBoards, generatingText, outerChanges, regionInView, regionTouchesView, regionVisible, scanMs, withExiting, type AgentColor, type FadePlan, type Shown } from './agentEffects';
import { animateReveal, applySkeletonStyle, hasNode, type BuildSweep } from './agentFx';
import { filledSince, skeletonCss, skeletonEntries, skeletonScale } from './skeleton';
import { drawBox, pinchCamera, pointerIntent, TAP_SLOP, type DrawBox, type Point } from './sheet';
import type { Camera } from './viewState';
import { CHAT_MAX, followCam, sameCam, viewOf, type ViewRect } from './collab';

/** Canvas board: `height` is always a number (`height:'hug'` boards = measured height, `hug: true`; boardHeight.ts). */
/**
 * Canvas item: a board, or a free node (v20; `free` = node type) that uses the board mount/geometry pipeline but
 * without a board label/background, sized to its content (measured, `onRootSize`), and not an insert target.
 */
export type CanvasBoard = { id: string; name: string; x: number; y: number; width: number; height: number; hug?: true | undefined; section?: string | undefined; breakpoint?: { baseId: string } | undefined; free?: string | undefined };
export type CanvasView = { cam: Camera; w: number; h: number; cursor: Point | undefined };
export type Highlight = { boardId: string; bounds?: [number, number, number, number] };
/**
 * Follow agent request: pan the camera to this board (once per `nonce`). `rect` (board-relative) = the area of the new nodes of
 * that execute (spec-progressive-live-build): the camera goes to the new section, not the whole board.
 */
/** `agent` = Follow agent (paced panning, spec-skeleton-live-build); without it = the user's own focus (always to the board). */
export type Focus = { boardId: string; nonce: number; rect?: Rect; agent?: boolean };
/** Old version preview: boards are rendered from snapshot `rev`, the canvas is read-only. */
export type CanvasPreview = {
  rev: number;
  label: string;
  /** The version document is loading (the boards shown are still the current version). */
  loading?: boolean;
  /** The version document failed to load. */
  error?: string;
  restoring?: boolean;
  /** Restore available (an old version with a snapshot). */
  canRestore: boolean;
  onBack: () => void;
  onRestore: () => void;
};
/** Insert point: inside a board (`boardId`, board coordinates) or on the page (no board, page coordinates). */
/** Insert point (board coordinates, or the page without `boardId`); `size` = size from the insert tool drag. */
/** `ink` (Text tool): a text colour contrasting with the background shown at the insert point (dark background → white). */
export type InsertPoint = ({ boardId: string; x: number; y: number; size?: InsertSize } | { boardId?: undefined; x: number; y: number; size?: InsertSize }) & { ink?: string };
type Tool = 'select' | 'hand' | 'pen' | 'comment' | InsertKind;
export type CanvasTool = Tool;
const isInsertTool = (t: Tool): t is InsertKind => t !== 'select' && t !== 'hand' && t !== 'pen' && t !== 'comment';
/** Insert, Pen or comment tool (crosshair cursor; returns to Select during preview/offline or on Escape). */
const isDrawTool = (t: Tool) => isInsertTool(t) || t === 'pen' || t === 'comment';
const TOOL_ICON: Record<InsertKind, IconName> = { frame: 'frame', rect: 'square', ellipse: 'circle', text: 'text', image: 'image', icon: 'shapes' };
const TOOL_KEYS: Record<string, InsertKind> = { f: 'frame', a: 'frame', r: 'rect', o: 'ellipse', t: 'text', i: 'icon' };
const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
/** Shortcut label for tooltip/menu (Image: Shift+Ctrl/⌘+K). */
export const shortcutLabel = (kind: InsertKind) => (kind === 'image' ? (isMac ? '⇧⌘K' : 'Ctrl Shift K') : (INSERT_KINDS.find((k) => k.kind === kind)?.key ?? ''));

const ZOOM_MIN = 0.05;
const ZOOM_MAX = 8;
const FIT_PAD = 56;
const clampZoom = (z: number) => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z));
/** Wheel zoom sensitivity per pixel of effective deltaY (1% per pixel). */
const WHEEL_ZOOM_SPEED = 0.01;
/** |deltaY| up to this value is used as is: trackpad pinch and slow scroll stay smooth, following the fingers ±1:1. */
const WHEEL_ZOOM_LINEAR = 6;
/** Width of the logarithmic curve above WHEEL_ZOOM_LINEAR: the smaller, the faster the curve flattens. */
const WHEEL_ZOOM_CURVE = 3;
/** Upper bound of effective |deltaY| per event (±27%), so a delta spike does not make the zoom jump. */
const WHEEL_ZOOM_MAX_STEP = 24;

/**
 * Effective deltaY for zoom: linear up to WHEEL_ZOOM_LINEAR, then logarithmic growth (derivative stays continuous, no
 * kink). Slow scroll → slow zoom; fast scroll → faster zoom but flattening. E.g.: 4 → 4 (4%),
 * 10 → 8.5 (9%), 20 → 11.2 (12%), mouse notch 100 → 16.4 (18%), 300 → 19.8 (22%).
 */
export const wheelZoomStep = (dy: number) => {
  const a = Math.abs(dy);
  const s = a <= WHEEL_ZOOM_LINEAR ? a : WHEEL_ZOOM_LINEAR + WHEEL_ZOOM_CURVE * Math.log1p((a - WHEEL_ZOOM_LINEAR) / WHEEL_ZOOM_CURVE);
  return Math.sign(dy) * Math.min(WHEEL_ZOOM_MAX_STEP, s);
};
/** Zoom factor for one ctrl/⌘ + wheel (or pinch) event; deltaY in pixels. */
export const wheelZoomFactor = (dy: number) => Math.exp(-wheelZoomStep(dy) * WHEEL_ZOOM_SPEED);

type FitBox = { x: number; y: number; width: number; height: number };

function fitCamera(boards: readonly FitBox[], w: number, h: number): Camera {
  if (!boards.length || w <= 0 || h <= 0) return { x: FIT_PAD, y: FIT_PAD, z: 1 };
  const minX = Math.min(...boards.map((b) => b.x));
  const minY = Math.min(...boards.map((b) => b.y));
  const maxX = Math.max(...boards.map((b) => b.x + b.width));
  const maxY = Math.max(...boards.map((b) => b.y + b.height));
  const bw = Math.max(1, maxX - minX);
  const bh = Math.max(1, maxY - minY);
  // Extra space on top for the board name label.
  const z = clampZoom(Math.min(1, (w - FIT_PAD * 2) / bw, (h - FIT_PAD * 2 - 24) / bh));
  return { z, x: (w - bw * z) / 2 - minX * z, y: (h - bh * z) / 2 - minY * z + 12 };
}

/** Is the board fully visible in the viewport with camera `c`? */
function boardVisible(b: FitBox, c: Camera, w: number, h: number): boolean {
  const left = c.x + b.x * c.z;
  const top = c.y + b.y * c.z;
  return left >= 0 && top >= 18 && left + b.width * c.z <= w && top + b.height * c.z <= h;
}

/** Camera that centres board `b`; the current zoom is kept unless the board does not fit. */
function focusCamera(b: FitBox, c: Camera, w: number, h: number): Camera {
  const z = clampZoom(Math.min(c.z, (w - FIT_PAD * 2) / Math.max(1, b.width), (h - FIT_PAD * 2 - 24) / Math.max(1, b.height)));
  return { z, x: w / 2 - (b.x + b.width / 2) * z, y: h / 2 - (b.y + b.height / 2) * z + 12 };
}

const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
/** Outline mode: a one-time stylesheet in the board host's shadow root; `on=false` removes it. */
const OUTLINE_CSS =
  '[data-lakar-id]{outline:1px solid #0d99ff!important;outline-offset:-1px}[data-lakar-id][data-type="text"]{color:transparent!important;text-stroke:.5px #0d99ff}';
function applyOutline(host: HTMLDivElement, on: boolean) {
  const root = host.shadowRoot;
  if (!root) return;
  let el = root.querySelector('style[data-lakar-outline]');
  if (on && !el) {
    el = document.createElement('style');
    el.setAttribute('data-lakar-outline', '');
    el.textContent = OUTLINE_CSS;
    root.appendChild(el);
  } else if (!on && el) el.remove();
}
/** Follow agent camera pan duration (design section 04: 500ms). */
const FOLLOW_MS = 500;
/** Agent Cursor glide duration (design section 04, updated by spec-canvas-agent-effects: 180ms easeOutCubic). */
const GLIDE_MS = 180;
/** Cursor reveal/exit duration (scale 0.5 ↔ 1 + opacity; CSS `agent-cursor-in/out`). */
const CURSOR_EXIT_MS = 180;

/**
 * Position (document coordinates) gliding to (tx, ty) in `GLIDE_MS` easeOutCubic (= cubic-bezier(.33,1,.68,1));
 * reduced motion → jump.
 * Start position = the first target (a newly shown cursor does not glide in from anywhere).
 */
function useGlide(tx: number, ty: number): { x: number; y: number } {
  const [pos, setPos] = useState({ x: tx, y: ty });
  const posRef = useRef(pos);
  posRef.current = pos;
  useEffect(() => {
    const from = posRef.current;
    if (from.x === tx && from.y === ty) return;
    if (reducedMotion()) {
      setPos({ x: tx, y: ty });
      return;
    }
    const t0 = performance.now();
    let raf = 0;
    const step = (t: number) => {
      const k = Math.min(1, (t - t0) / GLIDE_MS);
      const e = 1 - (1 - k) ** 3;
      setPos({ x: from.x + (tx - from.x) * e, y: from.y + (ty - from.y) * e });
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [tx, ty]);
  return pos;
}

/** Agent Cursor: only a pointer in the session colour, no tag (spec-agent-scan-build); name and action are in the Activity panel. */
function AgentCursor({ p, x, y, cam, exiting }: { p: AgentPresence; x: number; y: number; cam: Camera; exiting: boolean }) {
  const pos = useGlide(x, y);
  return (
    <div className={`agent-cursor ${p.color}${p.working ? ' working' : ''}${exiting ? ' exiting' : ''}`} style={{ transform: `translate(${cam.x + pos.x * cam.z}px, ${cam.y + pos.y * cam.z}px)` }}>
      {/* Cursor body: reveal/exit scale 0.5 ↔ 1 from the pointer tip (transform separate from the glide). */}
      <div className="agent-cursor-body">
        <svg className="agent-cursor-pointer" width="16" height="18" viewBox="0 0 16 18" aria-hidden="true">
          <path d="M1 1 L1 15 L5 11.5 L8 17 L10.5 15.8 L7.6 10.4 L13 10.4 Z" />
        </svg>
      </div>
    </div>
  );
}

/**
 * Cursors shown include just-removed ones (exit animation `CURSOR_EXIT_MS`); a timer drops them when done.
 */
function useExitingCursors(presence: readonly AgentPresence[]): Shown<AgentPresence>[] {
  const prev = useRef<Shown<AgentPresence>[]>([]);
  const [, tick] = useState(0);
  const shown = withExiting(prev.current, presence, (p) => p.session, Date.now(), CURSOR_EXIT_MS);
  prev.current = shown;
  const exiting = shown.some((s) => s.goneAt !== undefined);
  useEffect(() => {
    if (!exiting) return;
    const t = setTimeout(() => tick((n) => n + 1), CURSOR_EXIT_MS + 20);
    return () => clearTimeout(t);
  });
  return shown;
}

/** Style of a node box (board-relative bounds) on screen. */
function nodeBox(b: CanvasBoard, r: Rect, cam: Camera) {
  // Radius from node height in board units (does not change on zoom).
  return { left: cam.x + (b.x + r[0]) * cam.z, top: cam.y + (b.y + r[1]) * cam.z, width: Math.max(1, r[2] * cam.z), height: Math.max(1, r[3] * cam.z), borderRadius: r[3] < 48 ? 4 : 8 };
}

/** Agent presence layer: board outline, node outline (working / Just changed) and cursor. */
/** Section frame (spec-section-groups): rounded rect + label behind its member boards; union bounds + padding
 * `SECTION_PAD` (gesture.ts, also used for the drop adoption area §D). */

function SectionLayer({ boards, cam }: { boards: readonly CanvasBoard[]; cam: Camera }) {
  const groups = new Map<string, { x: number; y: number; w: number; h: number }>();
  for (const b of boards) {
    if (!b.section) continue;
    const g = groups.get(b.section);
    const x2 = b.x + b.width, y2 = b.y + b.height;
    if (!g) groups.set(b.section, { x: b.x, y: b.y, w: b.width, h: b.height });
    else {
      const nx = Math.min(g.x, b.x), ny = Math.min(g.y, b.y);
      groups.set(b.section, { x: nx, y: ny, w: Math.max(g.x + g.w, x2) - nx, h: Math.max(g.y + g.h, y2) - ny });
    }
  }
  return (
    <>
      {[...groups].map(([name, g]) => (
        <div
          key={`section:${name}`}
          className="canvas-section"
          style={{ left: cam.x + (g.x - SECTION_PAD) * cam.z, top: cam.y + (g.y - SECTION_PAD) * cam.z, width: (g.w + SECTION_PAD * 2) * cam.z, height: (g.h + SECTION_PAD * 2) * cam.z }}
        >
          <span className="canvas-section-name">{name}</span>
        </div>
      ))}
    </>
  );
}

/** Scan line repeating while the agent works; `height` (board px) sets the cycle duration. */
const Scan = ({ height }: { height: number }) => <div className="agent-scan" style={{ animationDuration: `${scanMs(height)}ms` }} />;

/** Build line running on a board (one per board; a new reveal replaces the old one). */
type ActiveSweep = BuildSweep & { key: number };
/** Remaining fade of the build line after it reaches the bottom (CSS `agent-build-out`). */
const BUILD_OUT_MS = 160;

function AgentLayer({ presence, working, sweeps, boardById, cam }: { presence: readonly AgentPresence[]; working: readonly WorkingMark[]; sweeps: ReadonlyMap<string, ActiveSweep>; boardById: ReadonlyMap<string, CanvasBoard>; cam: Camera }) {
  const cursors = useExitingCursors(presence);
  return (
    <div className="agent-layer" aria-hidden="true">
      {working.map((m) => {
        const b = boardById.get(m.boardId);
        // A board already outlined for the same session's presence does not get a second outline.
        if (!b || presence.some((p) => p.session === m.session && p.boardId === m.boardId)) return null;
        if (m.rect) {
          return <div key={`working:${m.key}`} className={`agent-working-node agent-working ${m.color}`} style={nodeBox(b, m.rect, cam)} />;
        }
        return (
          <div
            key={`working:${m.key}`}
            className={`agent-working-board agent-working ${m.color}`}
            style={{ left: cam.x + b.x * cam.z - 5, top: cam.y + b.y * cam.z - 5, width: b.width * cam.z + 10, height: b.height * cam.z + 10 }}
          />
        );
      })}
      {presence.map((p) => {
        const b = boardById.get(p.boardId);
        if (!b) return null;
        // Lit while working, including gaps between calls: the board is still being built or was just changed (≤ 40 s).
        const active = p.working || p.building || working.some((m) => m.session === p.session && m.boardId === p.boardId);
        // Scan the whole board while it is being built; edits in a board scan only the node in question (below).
        const scan = p.drafting ? p.working || p.building : p.working && !p.rect;
        return (
          <div key={`outline:${p.session}`} className={`agent-outline ${p.color}${active ? ' working' : ''}`} style={{ left: cam.x + b.x * cam.z - 4, top: cam.y + b.y * cam.z - 4, width: b.width * cam.z + 8, height: b.height * cam.z + 8 }}>
            {scan && <Scan height={b.height} />}
          </div>
        );
      })}
      {presence.map((p) => {
        const b = boardById.get(p.boardId);
        if (!b || !p.working || !p.rect) return null;
        return (
          <div key={`node:${p.session}`} className={`agent-node-outline ${p.color} working`} style={nodeBox(b, p.rect, cam)}>
            {!p.drafting && <Scan height={p.rect[3]} />}
          </div>
        );
      })}
      {presence.flatMap((p) =>
        outerChanges(p.changed, p.added?.id).map((c, i) => {
          const b = boardById.get(c.boardId);
          if (!b) return null;
          return (
            <div key={`changed:${p.session}:${p.changedKey}:${c.id}`} className={`agent-node-outline ${p.color} changed${c.created ? ' created' : ''}`} style={{ ...nodeBox(b, c.rect, cam), animationDelay: `${i * 40}ms` }}>
              {/* Change Highlight Tag (design u43MYm): the first new node → "Added · name". */}
              {p.added?.id === c.id && (
                <span className="change-tag in-node">
                  <Icon name="plus" size={10} />
                  Added · {p.added.name}
                </span>
              )}
            </div>
          );
        }),
      )}
      {[...sweeps].map(([boardId, s]) => {
        const b = boardById.get(boardId);
        if (!b) return null;
        const color: AgentColor = (presence.find((p) => p.changedBoards.includes(boardId)) ?? presence.find((p) => p.boardId === boardId))?.color ?? 'lakar';
        return (
          <div key={`build:${boardId}:${s.key}`} className={`agent-build ${color}`} style={nodeBox(b, s.rect, cam)}>
            <div className="agent-build-line" style={{ animationDuration: `${s.ms}ms, ${BUILD_OUT_MS}ms`, animationDelay: `0ms, ${s.ms}ms` }} />
          </div>
        );
      })}
      {cursors.map(({ key, value: p, goneAt }) => {
        const b = boardById.get(p.boardId);
        if (!b) return null;
        const x = b.x + (p.rect ? p.rect[0] + p.rect[2] / 2 : b.width / 2);
        const y = b.y + (p.rect ? p.rect[1] + p.rect[3] / 2 : b.height / 2);
        return <AgentCursor key={`cursor:${key}`} p={p} x={x} y={y} cam={cam} exiting={goneAt !== undefined} />;
      })}
    </div>
  );
}

type InterNode = { id: string; type?: string | undefined; name?: string | undefined; interactions?: Interaction[] | undefined; children?: unknown; slots?: unknown };

/** Id → node index for the document (stored/resolved): boards and descendants including instance slot content. */
function nodeIndex(root: { pages: readonly { children: readonly unknown[] }[] }): Map<string, InterNode> {
  const m = new Map<string, InterNode>();
  const walk = (n: InterNode) => {
    m.set(n.id, n);
    for (const c of (n.children ?? []) as InterNode[]) walk(c);
    for (const list of Object.values((n.slots ?? {}) as Record<string, InterNode[]>)) for (const c of list ?? []) walk(c);
  };
  for (const p of root.pages) for (const b of p.children) walk(b as InterNode);
  return m;
}

/**
 * Prototype connection lines (spec-prototype-mode): bezier + arrow from nodes with a `navigate` interaction (live geometry,
 * board box for board-level interactions) to the target board on this page. Stored instance interactions are matched
 * by the first segment of the composite address; targets on another page/deleted are not drawn. A chip label shows when the
 * source node is selected. Flow flags (Present entry points) are placed above the board label.
 */
function ConnectionLayer({
  doc,
  resolved,
  stored,
  boardById,
  geo,
  cam,
  selection,
}: {
  doc: LakarDocument;
  resolved: ReadonlyMap<string, InterNode>;
  stored: ReadonlyMap<string, InterNode>;
  boardById: ReadonlyMap<string, CanvasBoard>;
  geo: readonly GeoNode[];
  cam: Camera;
  selection: readonly string[];
}) {
  const sel = new Set(selection);
  const sx = (x: number) => cam.x + x * cam.z;
  const sy = (y: number) => cam.y + y * cam.z;
  const conns: { key: string; d: string; arrow: string; label?: { x: number; y: number; text: string } }[] = [];
  const all = [...indexGeo(geo).values()];
  for (const g of all) {
    // Stored instance interactions are drawn exactly once, on the instance root GeoNode (plain id `I`);
    // descendants `I/…` do not repeat the same arrow (the root is still reached when hit-testing walks up the parents).
    const seg = g.id.split('/')[0]!;
    const s = seg === g.id ? stored.get(seg) : undefined;
    const ints = [...(resolved.get(g.id)?.interactions ?? []), ...(s?.type === 'instance' ? (s.interactions ?? []) : [])];
    for (const it of ints) {
      if (it.action.kind !== 'navigate') continue;
      const t = boardById.get(it.action.boardId);
      if (!t) continue;
      const s = g.box;
      const tb = { x: t.x, y: t.y, w: t.width, h: t.height };
      const scx = s.x + s.w / 2;
      const scy = s.y + s.h / 2;
      const tcx = tb.x + tb.w / 2;
      const tcy = tb.y + tb.h / 2;
      const dx = tcx - scx;
      const dy = tcy - scy;
      const horiz = Math.abs(dx) >= Math.abs(dy);
      const dir = horiz ? (dx >= 0 ? 1 : -1) : dy >= 0 ? 1 : -1;
      // Source/target edges follow the dominant axis; the arrow points into the target board.
      const ax = horiz ? (dir > 0 ? s.x + s.w : s.x) : scx;
      const ay = horiz ? scy : dir > 0 ? s.y + s.h : s.y;
      const bx = horiz ? (dir > 0 ? tb.x : tb.x + tb.w) : tcx;
      const by = horiz ? tcy : dir > 0 ? tb.y : tb.y + tb.h;
      const bend = Math.max(24, Math.min(96, (horiz ? Math.abs(bx - ax) : Math.abs(by - ay)) / 2));
      const c1 = horiz ? `${sx(ax + dir * bend)} ${sy(ay)}` : `${sx(ax)} ${sy(ay + dir * bend)}`;
      const c2 = horiz ? `${sx(bx - dir * bend)} ${sy(by)}` : `${sx(bx)} ${sy(by - dir * bend)}`;
      const d = `M ${sx(ax)} ${sy(ay)} C ${c1}, ${c2}, ${sx(bx)} ${sy(by)}`;
      const a = 7;
      const arrow = horiz
        ? `M ${sx(bx)} ${sy(by)} l ${-dir * a} ${-a * 0.55} l 0 ${a * 1.1} z`
        : `M ${sx(bx)} ${sy(by)} l ${-a * 0.55} ${-dir * a} l ${a * 1.1} 0 z`;
      const label = sel.has(g.id) ? { x: (sx(ax) + sx(bx)) / 2, y: (sy(ay) + sy(by)) / 2 - 12, text: `${it.trigger} → ${t.name}` } : undefined;
      conns.push({ key: `${g.id}:${it.id}`, d, arrow, label });
    }
  }
  const atBoard = new Map<string, number>();
  const flags = (doc.flows ?? []).flatMap((f) => {
    const b = boardById.get(f.startBoardId);
    if (!b) return [];
    const i = atBoard.get(b.id) ?? 0;
    atBoard.set(b.id, i + 1);
    return [{ key: f.id, name: f.name, x: sx(b.x), y: sy(b.y) - 42 - i * 22 }];
  });
  if (!conns.length && !flags.length) return null;
  return (
    <>
      {conns.length > 0 && (
        <svg className="connection-layer" aria-hidden="true">
          {conns.map((c) => (
            <g key={c.key}>
              <path className="conn-line" d={c.d} />
              <path className="conn-arrow" d={c.arrow} />
            </g>
          ))}
        </svg>
      )}
      {conns.map(
        (c) =>
          c.label && (
            <span key={`l:${c.key}`} className="conn-label canvas-overlay-ui" style={{ left: c.label.x, top: c.label.y }}>
              {c.label.text}
            </span>
          ),
      )}
      {flags.map((f) => (
        <span key={f.key} className="flow-flag canvas-overlay-ui" style={{ left: f.x, top: f.y }} title={`Flow “${f.name}” starts here`}>
          <Icon name="flag" size={10} /> {f.name}
        </span>
      ))}
    </>
  );
}
/** Other room peers shown on the canvas (collab story 5): cursor in document coordinates + name label. */
export type CanvasPeer = {
  peerId: string;
  name: string;
  kind: 'human' | 'agent';
  color: string;
  cursor?: { x: number; y: number } | null;
  /** Nodes selected by a peer (outline in the peer color + name tag, Figma style). */
  selection?: readonly string[];
  /** Peer cursor chat (bubble below their cursor). */
  chat?: string;
  /** Node being edited by a peer (sync server lock): thick outline + "editing" tag; still shown from other pages. */
  locks?: readonly string[];
};

/** Room peer cursor: pointer + name tag in the peer color; the position glides (`useGlide`) like the agent cursor. */
function PeerCursor({ p, x, y, cam }: { p: CanvasPeer; x: number; y: number; cam: Camera }) {
  const pos = useGlide(x, y);
  return (
    <div className={`peer-cursor ${p.color}`} style={{ transform: `translate(${cam.x + pos.x * cam.z}px, ${cam.y + pos.y * cam.z}px)` }}>
      <div className="peer-cursor-body">
        <svg className="peer-cursor-pointer" width="16" height="18" viewBox="0 0 16 18" aria-hidden="true">
          <path d="M1 1 L1 15 L5 11.5 L8 17 L10.5 15.8 L7.6 10.4 L13 10.4 Z" />
        </svg>
        {p.chat ? (
          <div className="peer-cursor-chat">
            <span className="peer-cursor-chat-name">{p.name}</span>
            <span className="peer-cursor-chat-text">{p.chat}</span>
          </div>
        ) : (
          <div className="peer-cursor-tag">{p.name}</div>
        )}
      </div>
    </div>
  );
}

/** Room peer presence layer (collab story 5): labelled cursor per peer; peers without a cursor are not shown. */
function PeerLayer({ peers, cam }: { peers: readonly CanvasPeer[]; cam: Camera }) {
  return (
    <div className="peer-layer" aria-hidden="true">
      {peers.map((p) => (p.cursor ? <PeerCursor key={p.peerId} p={p} x={p.cursor.x} y={p.cursor.y} cam={cam} /> : null))}
    </div>
  );
}

function BoardImage({
  slug,
  rev,
  board,
  previewRev,
  onHugHeight,
  onRootSize,
}: {
  slug: string;
  rev: number;
  board: CanvasBoard;
  previewRev?: number | undefined;
  /** Free node: the PNG size (scale 1 = CSS px) becomes the canvas item box. */
  onRootSize?: ((id: string, width: number, height: number) => void) | undefined;
  /** `height:'hug'` board: the PNG height (scale 1 = CSS px) becomes the board height. */
  onHugHeight?: ((boardId: string, height: number) => void) | undefined;
}) {
  const [state, setState] = useState<{ url?: string; error?: string }>({});
  const [attempt, setAttempt] = useState(0);
  useRetry(() => state.error && setAttempt((a) => a + 1));
  const onHugHeightRef = useRef(onHugHeight);
  onHugHeightRef.current = onHugHeight;
  const onRootSizeRef = useRef(onRootSize);
  onRootSizeRef.current = onRootSize;
  const hug = board.hug === true;
  useEffect(() => {
    let live = true;
    // The previous PNG stays until the new one arrives; only an old error is cleared.
    setState((s) => (s.url ? { url: s.url } : {}));
    (previewRev !== undefined ? api.revScreenshot(slug, previewRev, board.id) : api.screenshot(slug, rev, board.id)).then(
      (s) => {
        if (!live) return;
        if (hug) onHugHeightRef.current?.(board.id, s.height);
        if (board.free) onRootSizeRef.current?.(board.id, s.width, s.height);
        setState({ url: s.url });
      },
      (e) => live && setState({ error: errorText(e) }),
    );
    return () => {
      live = false;
    };
  }, [slug, rev, board.id, attempt, previewRev, hug]);
  if (state.url) return <img src={state.url} alt={board.name} draggable={false} />;
  if (state.error) return <BoardError message={state.error} />;
  return <div className="skeleton" />;
}

function BoardError({ message }: { message: string }) {
  return (
    <div className="board-error">
      <Icon name="alert" size={16} />
      <span>{message}</span>
    </div>
  );
}

/** Render deps (fonts + glyphs) shared by all live boards, cached per key (liveBoard.ts). */
const liveDeps = new RenderDepsCache((keys) => api.renderDeps(keys));

/** Result of `resolveDocument` on the current document (AD-10), or an error message. */
type LiveDoc = { ok: true; doc: ResolvedDocument } | { ok: false; error: string };

/**
 * Board as live DOM (AD-6): `mountBoard` into the host shadow root at natural size, scaled by the camera `transform`.
 * Remounted only when the resolved board content changes (signature); the old DOM stays until the new one is ready.
 * Deps failed to fetch (offline) → the board is still mounted, then retried when the connection recovers (automatically
 * or by the Retry button, `useRetry`).
 */
const BoardLive = memo(function BoardLive({
  live,
  board,
  zoom,
  onMounted,
  onHugHeight,
  onRootSize,
  generating,
  play,
  playedHeight,
  onPlayed,
  states,
}: {
  live: LiveDoc;
  board: CanvasBoard;
  /** Free node (v20): measured content size (width, height) — becomes the canvas item box. */
  onRootSize?: ((id: string, width: number, height: number) => void) | undefined;
  zoom: number;
  /** Colour of the agent working on this board (Generating label): the `[Skeleton]` frame uses that colour. */
  generating?: AgentColor | undefined;
  /** Set while the board plays; a new value starts it over. */
  play?: number | undefined;
  /** Height of the board while it plays. */
  playedHeight?: number | undefined;
  /** The board is mounted for `play`, and how high its content is (again on every change); without `now` it is gone. */
  onPlayed?: ((boardId: string, now?: { run: number; height: number }) => void) | undefined;
  /** States to show while editing, by switch id (the States panel); the first ones without it. */
  states?: Readonly<Record<string, string>> | undefined;
  /** Mount done (selection/gesture geometry is re-measured). */
  onMounted?: ((boardId: string, host: HTMLDivElement, rev: number) => void) | undefined;
  /** `height:'hug'` board: measured content height (on every mount and every host size change). */
  onHugHeight?: ((boardId: string, height: number) => void) | undefined;
}) {
  const host = useRef<HTMLDivElement>(null);
  const onHugHeightRef = useRef(onHugHeight);
  onHugHeightRef.current = onHugHeight;
  const [state, setState] = useState<{ mounted?: boolean; error?: string; partial?: boolean }>({});
  const [attempt, setAttempt] = useState(0);
  useRetry(() => state.partial && setAttempt((a) => a + 1));
  // Connection recovered without the Retry button: failed deps are retried.
  const offline = useOffline();
  useEffect(() => {
    if (!offline && state.partial) setAttempt((a) => a + 1);
  }, [offline]);
  // Board or free node (v20): the page root with this id.
  const resolved = live.ok ? (findBoard(live.doc, board.id) ?? (findRoot(live.doc, board.id)?.root as ResolvedBoardNode | undefined)) : undefined;
  // Resolve failed: the error message is part of the signature so a new error replaces the old one.
  const signature = useMemo(() => (live.ok ? boardSignature(resolved, boardKeyframeDeps(resolved, live.doc.keyframes), boardIconDeps(resolved, live.doc.icons), boardFontDeps(resolved, live.doc.fonts)) : `error:${live.error}`), [live, resolved]);
  const liveRef = useRef(live);
  liveRef.current = live;
  const onMountedRef = useRef(onMounted);
  onMountedRef.current = onMounted;
  const onPlayedRef = useRef(onPlayed);
  onPlayedRef.current = onPlayed;
  const statesRef = useRef(states);
  statesRef.current = states;
  /** Skeleton placeholders on the previous mount (fade once when filled in place; empty when the document is opened). */
  const prevSkeleton = useRef<ReadonlySet<string>>(new Set());
  useEffect(() => {
    const el = host.current;
    return () => void (el && stopLiveMotion(el));
  }, []);
  useEffect(() => {
    const cur = liveRef.current;
    if (!cur.ok) {
      setState({ error: cur.error });
      return;
    }
    const root = findBoard(cur.doc, board.id) ?? (findRoot(cur.doc, board.id)?.root as ResolvedBoardNode | undefined);
    const el = host.current;
    if (!root || !el) return;
    // Free node: the board-based deps/skeleton walker uses a pseudo wrapper with one child.
    const target = root.type === 'board' ? root : ({ type: 'board', id: root.id, name: root.name, x: 0, y: 0, width: 0, height: 'hug', children: [root] } as unknown as ResolvedBoardNode);
    let current = true;
    let unfollow: (() => void) | undefined;
    (async () => {
      const deps = await loadBoardDeps(el.ownerDocument, liveDeps, target, cur.doc.fonts);
      if (!current) return;
      const shown = mountLive(el, cur.doc, board.id, deps, play === undefined ? { switchStates: statesRef.current } : { animationMode: 'present', scrolls: true });
      if (play !== undefined) {
        // Focus makes the arrow keys and the space bar scroll the board.
        const page = liveScroller(el);
        if (page) page.tabIndex = -1;
        page?.focus({ preventScroll: true });
        setState({ mounted: true, ...(deps.complete ? {} : { partial: true }) });
        unfollow = followHeight(shown, (height) => onPlayedRef.current?.(board.id, { run: play, height }));
        return;
      }
      const skel = skeletonEntries(target);
      applySkeletonStyle(el, skeletonCss(skel, filledSince(prevSkeleton.current, skel, (id) => hasNode(el, id))));
      prevSkeleton.current = new Set(skel.map((e) => e.id));
      setState({ mounted: true, ...(deps.complete ? {} : { partial: true }) });
      onMountedRef.current?.(board.id, el, cur.doc.rev);
    })().catch((e) => current && setState({ error: errorText(e) }));
    return () => {
      current = false;
      unfollow?.();
      if (play !== undefined) onPlayedRef.current?.(board.id);
    };
    // Only board content (signature) triggers a mount; a new document object with the same board does not.
  }, [signature, board.id, attempt, play]);
  // Another state is only another attribute value: the layers stay mounted, and their places are measured again.
  useEffect(() => {
    const el = host.current;
    const cur = liveRef.current;
    const root = cur.ok ? findBoard(cur.doc, board.id) : undefined;
    if (cur.ok && el && root && play === undefined && showStates(el, root, states)) onMountedRef.current?.(board.id, el, cur.doc.rev);
  }, [states, board.id, play]);
  // The skeleton uses the agent's colour and screen line width while Generating (CSS variables inherited by the shadow root).
  const skelScale = skeletonScale(zoom);
  useEffect(() => {
    const el = host.current;
    if (!el || !generating) return;
    el.toggleAttribute('data-generating', true);
    el.style.setProperty('--lakar-skel', agentVar(generating));
    el.style.setProperty('--lakar-skel-k', String(skelScale));
    return () => {
      el.removeAttribute('data-generating');
      el.style.removeProperty('--lakar-skel');
      el.style.removeProperty('--lakar-skel-k');
    };
  }, [generating, skelScale]);
  // Free node: the host is sized to content; width+height are reported after mount and on every change.
  const onRootSizeRef = useRef(onRootSize);
  onRootSizeRef.current = onRootSize;
  const mountedFree = state.mounted === true && board.free !== undefined;
  useEffect(() => {
    const el = host.current;
    if (!mountedFree || !el) return;
    const report = () => onRootSizeRef.current?.(board.id, el.offsetWidth, el.offsetHeight);
    report();
    if (typeof ResizeObserver !== 'function') return;
    const ro = new ResizeObserver(report);
    ro.observe(el);
    return () => ro.disconnect();
  }, [mountedFree, board.id]);
  // Hug board: auto-height host (shadow root content); its height is reported after mount and on every change.
  const mounted = state.mounted === true;
  useEffect(() => {
    const el = host.current;
    // A playing board is cut to the play height; that is not its own size.
    if (!board.hug || !mounted || !el || play !== undefined) return;
    const report = () => onHugHeightRef.current?.(board.id, el.offsetHeight);
    report();
    if (typeof ResizeObserver !== 'function') return;
    const ro = new ResizeObserver(report);
    ro.observe(el);
    return () => ro.disconnect();
  }, [board.hug, board.id, mounted, play]);
  return (
    <>
      <div
        ref={host}
        className={`board-live${board.free ? ' free' : ''}`}
        data-live-board={board.id}
        style={{ width: board.free ? undefined : board.width, height: play !== undefined ? playedHeight : board.hug || board.free ? undefined : board.height, transform: `scale(${zoom})`, visibility: state.mounted && !state.error ? 'visible' : 'hidden' }}
      />
      {state.error ? <BoardError message={state.error} /> : !state.mounted && <div className="skeleton" />}
    </>
  );
});

const NO_SELECTION: string[] = [];

export function Canvas({
  onToolChange,
  commentRequest,
  exitComment,
  toolRef,
  background,
  editText,
  onEditTextStarted,
  slug,
  rev,
  boardRevs,
  boards,
  onHugHeight,
  onRootSize,
  presence,
  working = [],
  peers,
  onCursor,
  followView,
  onUserCamera,
  onView,
  onChat,
  pending,
  fades,
  fadeEpoch = 0,
  focus,
  onFocused,
  highlight,
  onSelect,
  onExportCode,
  preview,
  editable = false,
  onInsert,
  camera,
  onCamera,
  stale,
  overlay,
  doc,
  selection = [],
  onSelectIds,
  onCommit,
  canUndo = false,
  canRedo = false,
  onUndo,
  onRedo,
  sceneRef,
  statePreview,
  onStatePreviewEnd,
  onRefuseGesture,
  viewRef,
  onSceneChange,
  onContextMenu,
  shareBadge,
  actions,
  leadingActions,
  trailingActions,
  components,
  onDropComponent,
  pastedTag,
  onCommitCreate,
  onCommitDuplicate,
  layerHover,
  onDropFiles,
  onPathEdit,
  comments,
  onCommentAt,
  onPrototypeError,
  onEditApp,
  onConnectApp,
  onExportPrototype,
  appsSupported,
  revealPrototype,
  outline,
  pageId,
  followAgent = false,
  onToast,
}: {
  /** The page shown: code prototypes (`doc.codePrototypes`) are filtered by it. */
  pageId?: string | undefined;
  /** A commit that creates a node (Pen tool, vector paste epic story 5): the new node id, undefined on failure. */
  onCommitCreate?: ((ops: DocOp[], description: string) => Promise<string | undefined>) | undefined;
  /** Layer highlighted from a Layers panel row (hover, Figma parity): hover outline on the canvas. */
  layerHover?: string | undefined;
  /** OS files dropped on the canvas (Figma parity: images become layers) at page point `at`. */
  onDropFiles?: ((files: File[], at: { x: number; y: number }) => void) | undefined;
  /** Text just inserted with the Text tool: inline edit starts once the node is mounted (cursor active at once, Figma parity). */
  editText?: string | undefined;
  /** Inline edit of `editText` has started (Viewer clears the request). */
  onEditTextStarted?: (() => void) | undefined;
  /** Page canvas background colour (v20 `page.background`, Page panel); without it = the theme default. */
  background?: string | undefined;
  /** Commit of an Alt+drag duplicate (`duplicate` op with refs `dup0`…): the copy is selected; commit rev, undefined on failure. */
  onCommitDuplicate?: ((ops: DocOp[], description: string) => Promise<number | undefined>) | undefined;
  /** Path point edit mode changed: data for the Point group of the Design panel (undefined = not editing). */
  onPathEdit?: ((p: PathEditPanel | undefined) => void) | undefined;
  /** "Pasted · name" label of a node from an HTML paste (design rkIyP). */
  pastedTag?: { id: string; label: string } | undefined;
  /** Component info of the stored document (components epic story 4): master/instance markers and tags on the live canvas. */
  components?: ComponentInfo | undefined;
  /** An Assets card dropped on the canvas: master id and page point (document coordinates). */
  onDropComponent?: (componentId: string, at: Point) => void;
  /** Filled by Canvas: the page geometry tree for edit actions (story 6). */
  sceneRef?: MutableRefObject<(() => GeoNode[]) | null>;
  /** States the States panel shows on one board (nothing is saved); playing ends it. */
  statePreview?: StatePreview | undefined;
  onStatePreviewEnd?: (() => void) | undefined;
  /** Set while another state is shown: layers can be selected, but not moved or resized; called when someone tries. */
  onRefuseGesture?: (() => void) | undefined;
  /** Filled by Canvas: camera, viewport size and cursor in page coordinates (viewport/cursor paste). */
  viewRef?: MutableRefObject<(() => CanvasView) | null>;
  /** `sceneRef` geometry changed (a board was remounted): the caller recomputes action availability. */
  onSceneChange?: () => void;
  /** Right-click on the live canvas: the target is selected like a click (`ids` = menu selection); the caller opens the menu at (x, y). */
  onContextMenu?: (x: number, y: number, ids: string[]) => void;
  /** Selected nodes (selection order; last = primary). The live canvas and Layers share this state. */
  selection?: readonly string[];
  /** New selection from click/Shift-click/marquee on the live canvas. */
  onSelectIds?: (ids: string[]) => void;
  /** Commit one gesture (move/reorder/resize/text) through the ops route: commit rev, or undefined on failure (preview restored). */
  onCommit?: (ops: DocOp[], description: string) => Promise<number | undefined>;
  /** Label of the "Selection shared with agents" badge at the top left (story 3); undefined = not shown. */
  shareBadge?: string | undefined;
  /** Extra button left of Export (canvas top right), e.g. Theme (tokens-theme epic story 3). */
  actions?: ReactNode;
  /** Leftmost button of the top right group that stays during a version preview (right sidebar toggle). */
  leadingActions?: ReactNode;
  /** Rightmost button of the top right group, after Export (e.g. a Figma-style Share); hidden during a preview. */
  trailingActions?: ReactNode;
  canUndo?: boolean;
  canRedo?: boolean;
  onUndo?: () => void;
  onRedo?: () => void;
  /** Latest stored document: current-version boards are mounted as live DOM from `resolveDocument(doc)`. */
  doc?: LakarDocument | undefined;
  /** lakard offline: "Last synced …" text and dimmed boards. */
  stale?: string | undefined;
  /** Extra elements over the canvas (rollback toast, Follow chip). */
  overlay?: ReactNode;
  /** Saved camera (tab switch, viewState.ts): used on mount, without auto-fit. */
  camera?: Camera | undefined;
  /** Camera changed: the caller saves it per page. */
  onCamera?: (c: Camera) => void;
  slug: string;
  rev: number;
  /** Last rev at which a board changed (default `rev`): untouched boards are not re-rendered. */
  boardRevs?: Readonly<Record<string, number>>;
  boards: CanvasBoard[];
  /** Measured height of `height:'hug'` boards (live DOM or PNG). */
  onHugHeight?: ((boardId: string, height: number) => void) | undefined;
  /** Free nodes (v20): measured content size per item (`free`). */
  onRootSize?: ((id: string, width: number, height: number) => void) | undefined;
  /** Agent presence per Live session (hidden during a version preview). */
  presence?: readonly AgentPresence[];
  /** Working markers based on agent mutations (spec-agent-working-indicator). */
  working?: readonly WorkingMark[];
  /** Other room peers (collab story 5): labelled cursors on the canvas; empty/undefined = peer layer hidden. */
  peers?: readonly CanvasPeer[];
  /** Local cursor moved/left the canvas (document coordinates): the caller forwards it as throttled room presence. */
  onCursor?: ((at: { x: number; y: number } | undefined) => void) | undefined;
  /** Follow peer: the camera keeps framing the document area the peer sees (changes → camera follows, without animation). */
  followView?: ViewRect | undefined;
  /** The user moves the camera (wheel, pan, zoom, canvas click): the caller stops Follow. */
  onUserCamera?: (() => void) | undefined;
  /** The visible document area changed (presence `view` for peers following us). */
  onView?: ((v: ViewRect) => void) | undefined;
  /** Cursor chat (`/`): the text being typed (null = closed). Undefined = feature off (not a room). */
  onChat?: ((text: string | null, done?: boolean) => void) | undefined;
  /** Sessions running their first execute (board not known yet): document-level Generating label. */
  pending?: readonly PendingAgent[];
  /** Fade-in plan for new nodes from agent executes (`fadePlans`, spec-canvas-agent-effects). */
  fades?: readonly FadePlan[];
  /** Rises on every activity stream reconnect; fade plans at that render are only recorded (no effect). */
  fadeEpoch?: number;
  focus?: Focus | undefined;
  onFocused?: (nonce: number) => void;
  highlight: Highlight | undefined;
  onSelect: (id: string | undefined) => void;
  /** Export code dialog for a board (Export popover, code epic story 5). */
  onExportCode?: ((boardId: string) => void) | undefined;
  /** Old version preview (History); `undefined` = current version. */
  preview?: CanvasPreview | undefined;
  /** Insert tools active (not a preview, daemon online). */
  editable?: boolean;
  /** Click with an insert tool: the board under the cursor (board coordinates) or the page (Frame only). */
  onInsert?: (kind: InsertKind, at: InsertPoint) => void;
  /** The active tool changed (Viewer shows the Frame preset panel in the right sidebar while the Frame tool is active). */
  onToolChange?: ((tool: CanvasTool) => void) | undefined;
  /** Comment request from outside (right-click → Add comment): Comment tool + composer at screen point (x, y); `n` unique per request. */
  commentRequest?: { x: number; y: number; n: number } | undefined;
  /** Changes → leave comment mode (Comments panel closed from outside, e.g. the × button or Esc). */
  exitComment?: number | undefined;
  /** Filled by Canvas: set the tool from outside (Viewer returns to Select after a Frame preset is picked). */
  toolRef?: MutableRefObject<((tool: CanvasTool) => void) | undefined> | undefined;
  /** Toast from the canvas (deleting a custom size from the Frame strip: "Removed <name>" + Undo). */
  onToast?: ((toast: ToastState) => void) | undefined;
  /** Comment pins + thread/draft popover on this page (story 9.4); `undefined` = hidden. */
  comments?: CanvasComments | undefined;
  /** Click with the comment tool: page point + the layer under the cursor (`nodeId`, for a pin on a layer). */
  onCommentAt?: ((at: { x: number; y: number; nodeId?: string; prototype?: CommentPrototype }) => void) | undefined;
  /** Ask the agent to fix a prototype error through a comment; absent = the prototype only offers to copy a prompt. */
  onPrototypeError?: ((p: CodePrototype, message: string, path?: string) => void) | undefined;
  /** Change the address of a running app (spec-app-preview). */
  onEditApp?: ((p: CodePrototype) => void) | undefined;
  /** Open the instructions for adding the connection script to a running app. */
  onConnectApp?: ((p: CodePrototype) => void) | undefined;
  /** Open the React component export dialog for a code prototype. */
  onExportPrototype?: ((p: CodePrototype) => void) | undefined;
  /** `false` = lakard is not running on the user's computer (cloud workspace): running apps are not loaded. */
  appsSupported?: boolean | undefined;
  /** A prototype the user just added: selected and brought closer by the camera once it appears. */
  revealPrototype?: string | undefined;
  /** Outline mode (Figma Ctrl/⌘+Shift+O): an outline of every layer inside the board shadow root. */
  outline?: boolean;
  /** Follow agent on: the camera also goes to newly created code prototypes. */
  followAgent?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  // Once per document object (not per camera frame); resolve errors show on every board.
  const live = useMemo<LiveDoc | undefined>(() => {
    if (!doc) return undefined;
    try {
      return { ok: true, doc: resolveDocument(doc) };
    } catch (e) {
      return { ok: false, error: errorText(e) };
    }
  }, [doc]);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [cam, setCam] = useState<Camera>(() => camera ?? { x: 0, y: 0, z: 1 });
  const [fitted, setFitted] = useState(camera !== undefined);
  // Code prototypes of this page (spec-code-prototype); a version preview does not run them.
  const prototypes = useMemo(() => (doc?.codePrototypes ?? []).filter((p) => p.pageId === pageId), [doc, pageId]);
  const previewing = preview !== undefined;
  useEffect(() => {
    if (previewing) setPlayingProto(undefined);
  }, [previewing]);
  /** Board playing in place (one at a time), and the boards it was reached from, for `back` interactions. */
  const [playing, setPlaying] = useState<BoardPlay | undefined>(undefined);
  const playTrail = useRef<string[]>([]);
  /** The board that is mounted for playing, with the height of its content now. */
  const [played, setPlayed] = useState<{ id: string; run: number; height: number } | undefined>(undefined);
  const onPlayed = useCallback((id: string, now?: { run: number; height: number }) => setPlayed((p) => (now ? { id, ...now } : p?.id === id ? undefined : p)), []);
  const [playingProto, setPlayingProto] = useState<string | undefined>(undefined);
  const [selectedProto, setSelectedProto] = useState<string | undefined>(undefined);
  /** The visible box of a prototype and the commented elements inside it, reported by `PrototypeLayer`. */
  const [anchors, setAnchors] = useState<Readonly<Record<string, PrototypeAnchors>>>({});
  const onAnchors = useCallback((id: string, a: PrototypeAnchors | undefined) => {
    setAnchors((all) => {
      if (a) return { ...all, [id]: a };
      const { [id]: _, ...rest } = all;
      return rest;
    });
  }, []);
  const protoHandles = useRef(new Map<string, PrototypeHandle>());
  const onCameraRef = useRef(onCamera);
  onCameraRef.current = onCamera;
  // Save only after auto-fit (the initial camera 0,0,1 is not the user's choice).
  useEffect(() => {
    if (fitted) onCameraRef.current?.(cam);
  }, [cam, fitted]);
  const [tool, setTool] = useState<Tool>('select');
  // Cursor chat (Figma `/`): a small input follows the cursor; the text is broadcast live through room presence.
  const [chat, setChat] = useState<{ x: number; y: number; text: string } | undefined>(undefined);
  /** Last pointer position on the canvas (canvas-relative pixels) — where cursor chat opens. */
  const lastPointer = useRef<{ x: number; y: number } | undefined>(undefined);
  const onChatRef = useRef(onChat);
  onChatRef.current = onChat;
  const closeChat = useCallback((send: boolean) => {
    setChat((c) => {
      // Enter/blur: the message stays briefly on peers (the caller removes it); Esc: gone at once.
      if (c) onChatRef.current?.(send && c.text.trim() ? c.text : null, true);
      return undefined;
    });
  }, []);
  // No longer a room (left/disconnected): the input is closed.
  useEffect(() => {
    if (!onChat) setChat(undefined);
  }, [onChat]);
  // The active tool is reported to Viewer (Frame preset panel in the right sidebar, Figma parity); Viewer can change
  // the tool back through `toolRef` (e.g. after a preset is picked → Select).
  const onToolChangeRef = useRef(onToolChange);
  onToolChangeRef.current = onToolChange;
  useEffect(() => onToolChangeRef.current?.(tool), [tool]);
  if (toolRef) toolRef.current = setTool;
  const canInsert = editable && !preview && onInsert !== undefined;
  // Comment tool (story 9.4): active alongside the insert tools; a canvas click opens a new comment draft.
  const canComment = editable && !preview && onCommentAt !== undefined;
  // Preview/offline: an active drawing tool returns to Select (comment checks `canComment` itself).
  useEffect(() => {
    setTool((t) => (t === 'comment' ? (!canComment ? 'select' : t) : isDrawTool(t) && !canInsert ? 'select' : t));
  }, [canInsert, canComment]);
  const [spaceHeld, setSpaceHeld] = useState(false);
  /** Alt held: Alt+hover distance measure mode (design section 11 "Measure distance", GSpGv). */
  const [altHeld, setAltHeld] = useState(false);
  /** Zoom menu anchor (zoom indicator `.view-controls`, design "Zoom menu" pSUKZ). */
  const [zoomMenuAt, setZoomMenuAt] = useState<{ x: number; y: number } | undefined>(undefined);
  /** Layer animation toggle for this session only (spec-animation); not saved to the document/localStorage. */
  const playMotion = useSyncExternalStore(subscribePlayMotion, getPlayMotion, getPlayMotion);
  // Selection + editor gestures on the live canvas (canvasEdit.tsx); the PNG path (version preview) uses the old board click.
  const liveActive = live?.ok === true && !preview;
  const selectIds = useCallback((ids: string[]) => (onSelectIds ? onSelectIds(ids) : onSelect(ids[ids.length - 1])), [onSelectIds, onSelect]);
  // Pen tool and path point editing (pathTools.tsx, vector paste epic story 5). Live geometry/elements are read through the edit
  // hook (called afterwards), so they are accessed through refs.
  const editRef = useRef<{ nodeGeo: (id: string) => GeoNode | undefined; liveEl: (id: string) => HTMLElement | undefined } | null>(null);
  const canPen = canInsert && liveActive && onCommitCreate !== undefined;
  const paths = usePathTools({
    section: ref,
    cam,
    doc: live?.ok ? live.doc : undefined,
    boards,
    penActive: tool === 'pen' && canPen,
    canEdit: editable && !preview && liveActive && tool === 'select' && onCommit !== undefined && !onRefuseGesture,
    selection,
    onCommit,
    onCommitCreate,
    onPenDone: () => setTool('select'),
    nodeGeo: (id) => editRef.current?.nodeGeo(id),
    liveEl: (id) => editRef.current?.liveEl(id),
    onPanel: onPathEdit,
  });
  const pathMode = paths.editingId !== undefined || paths.penDrawing;
  const peerSel = useMemo(
    () => peers?.flatMap((p) => (p.selection?.length || p.locks?.length ? [{ key: p.peerId, name: p.name, color: p.color, ids: p.selection ?? [], locks: p.locks ?? [] }] : [])),
    [peers],
  );
  const edit = useCanvasEdit({
    section: ref,
    cam,
    boards,
    doc: live?.ok ? live.doc : undefined,
    active: liveActive,
    hoverable: tool === 'select' && !spaceHeld && !playing,
    canEdit: editable && !preview && tool === 'select' && !spaceHeld && onCommit !== undefined && !playing,
    onRefuse: onRefuseGesture,
    // Playing hides the selection; it is back when the board stops.
    selection: playing ? NO_SELECTION : selection,
    onSelectIds: selectIds,
    onCommit,
    components,
    pastedTag,
    onEnterPath: (id) => paths.enter(id),
    pathEditing: pathMode,
    measuring: altHeld,
    spaceHeld,
    onDuplicate: onCommitDuplicate,
    externalHover: layerHover,
    peerSelections: preview ? undefined : peerSel,
  });
  editRef.current = edit;
  useEffect(() => {
    setEditMotionSuppressed(edit.dragging);
    return () => setEditMotionSuppressed(false);
  }, [edit.dragging]);
  // Interaction index (spec-prototype-mode): resolved nodes for instance content + stored nodes (the instance itself).
  const connIndex = useMemo(() => {
    if (!doc || live?.ok !== true) return undefined;
    return { resolved: nodeIndex(live.doc), stored: nodeIndex(doc) };
  }, [doc, live]);
  // Fade-in of new agent nodes (spec-canvas-agent-effects): plans are queued (only executes finishing after the canvas
  // opened), then played when the board is mounted from the rev that contains them. The last board host is remembered for plans
  // that arrive after the mount.
  const fadeQueue = useRef<FadeQueue | null>(null);
  fadeQueue.current ??= new FadeQueue(Date.now());
  const mountedHosts = useRef(new Map<string, { host: HTMLDivElement; rev: number }>());
  const editMountedRef = useRef(edit.onMounted);
  editMountedRef.current = edit.onMounted;
  // Several executes that load together are merged into one reveal (document order); a reveal still running
  // on that board is finished first (spec-progressive-live-build).
  const [sweeps, setSweeps] = useState<ReadonlyMap<string, ActiveSweep>>(() => new Map());
  const sweepSeq = useRef(0);
  const playFade = useCallback((boardId: string, host: HTMLDivElement, rev: number) => {
    const ids = fadeQueue.current!.take(boardId, rev, Date.now()).flat();
    const sweep = ids.length ? animateReveal(host, ids, reducedMotion()) : undefined;
    if (!sweep) return;
    const key = ++sweepSeq.current;
    setSweeps((m) => new Map(m).set(boardId, { ...sweep, key }));
    setTimeout(() => setSweeps((m) => (m.get(boardId)?.key === key ? new Map([...m].filter(([id]) => id !== boardId)) : m)), sweep.ms + BUILD_OUT_MS);
  }, []);
  const onBoardMounted = useCallback(
    (boardId: string, host: HTMLDivElement, rev: number) => {
      editMountedRef.current?.(boardId, host, rev);
      mountedHosts.current.set(boardId, { host, rev });
      if (outlineRef.current) applyOutline(host, true);
      if (!preview) playFade(boardId, host, rev);
    },
    [playFade, preview],
  );
  // Outline mode (Ctrl/⌘+Shift+O): a small stylesheet is injected into each board's shadow root — only outlines of
  // [data-lakar-id] (content colour dimmed so the shapes read). Also applies to newly mounted boards.
  const outlineRef = useRef(outline === true);
  outlineRef.current = outline === true;
  useEffect(() => {
    for (const { host } of mountedHosts.current.values()) applyOutline(host, outline === true);
  }, [outline]);
  // Stream reconnected (`hello` rebuilds Activity): plans in the snapshot count as old and are not played.
  const lastEpoch = useRef(fadeEpoch);
  useEffect(() => {
    if (!fades || preview) return;
    if (lastEpoch.current !== fadeEpoch) {
      lastEpoch.current = fadeEpoch;
      fadeQueue.current!.prime(fades);
      return;
    }
    const now = Date.now();
    for (const plan of fades) {
      if (!fadeQueue.current!.offer(plan, now)) continue;
      for (const [boardId, m] of mountedHosts.current) if (m.host.isConnected) playFade(boardId, m.host, m.rev);
    }
  }, [fades, fadeEpoch, preview, playFade]);
  /** Current selection for the keyboard listener (Escape leaves instance content). */
  const selectionRef = useRef(selection);
  selectionRef.current = selection;
  /** Current comment state for the keyboard listener (Escape closes a draft/popover). */
  const commentsRef = useRef(comments);
  commentsRef.current = comments;
  const cancelEdit = edit.cancel;
  if (sceneRef) sceneRef.current = edit.scene;
  const onSceneChangeRef = useRef(onSceneChange);
  onSceneChangeRef.current = onSceneChange;
  useEffect(() => onSceneChangeRef.current?.(), [edit.sceneKey]);
  /** Enter with a single text selected → inline edit (last rendered value for the keyboard listener). */
  const enterText = useRef<() => boolean>(() => false);
  // New text from the Text tool: tried every render until the live node is mounted, then Viewer clears the request.
  useEffect(() => {
    if (editText && edit.startTextEdit(editText)) onEditTextStarted?.();
  });
  enterText.current = () => selection.length === 1 && (edit.startTextEdit(selection[0]!) || paths.enter(selection[0]!));
  const [panning, setPanning] = useState(false);
  /** One pointer: `pan` = movement pans the camera, `tap` = release without movement selects/inserts. */
  const drag = useRef<{
    id: number;
    x: number;
    y: number;
    cam: Camera;
    moved: boolean;
    pan: boolean;
    tap: boolean;
    slop: number;
    target: string | undefined;
    /** A pressed prototype cover (touch): a tap plays it, movement still pans the camera. */
    proto?: string;
    /** Last pointer + modifiers (insert tool drag): Space moves the shape, Shift/Alt pressed without movement also apply. */
    last?: { clientX: number; clientY: number; shiftKey: boolean; altKey: boolean };
  } | null>(null);
  const spaceRef = useRef(false);
  spaceRef.current = spaceHeld;
  /** Preview box of an insert tool drag (Frame/Rectangle/Ellipse), page coordinates. */
  const [draft, setDraft] = useState<{ kind: InsertKind; box: DrawBox } | null>(null);
  useEffect(() => setDraft(null), [tool]);
  // Shift/Alt pressed/released without moving the pointer while drawing: the preview follows the modifiers at once.
  const drawing = draft !== null;
  useEffect(() => {
    if (!drawing) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Shift' && e.key !== 'Alt') return;
      const d = drag.current;
      if (!d?.last || !isInsertTool(tool) || !SIZED_INSERT_KINDS.has(tool)) return;
      d.last = { ...d.last, shiftKey: e.shiftKey, altKey: e.altKey };
      setDraft({ kind: tool, box: dragBox(d, d.last) });
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('keyup', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keyup', onKey);
    };
  }, [drawing, tool]);
  /** Active touch pointers (client coordinates) and the running two-finger pinch. */
  const touches = useRef(new Map<number, Point>());
  const pinch = useRef<{ ids: [number, number]; a0: Point; b0: Point; cam: Camera; left: number; top: number } | null>(null);
  const camRef = useRef(cam);
  camRef.current = cam;
  const cursorClient = useRef<Point | undefined>(undefined);
  const pagePoint = (clientX: number, clientY: number): Point | undefined => {
    const el = ref.current;
    const c = camRef.current;
    if (!el || !c.z) return undefined;
    const r = el.getBoundingClientRect();
    return { x: (clientX - r.left - c.x) / c.z, y: (clientY - r.top - c.y) / c.z };
  };
  const cursorPoint = (): Point | undefined => {
    const el = ref.current;
    const p = cursorClient.current;
    if (!el || !p) return undefined;
    const r = el.getBoundingClientRect();
    if (p.x < r.left || p.x > r.right || p.y < r.top || p.y > r.bottom) return undefined;
    return pagePoint(p.x, p.y);
  };
  if (viewRef) viewRef.current = () => ({ cam: camRef.current, w: ref.current?.clientWidth ?? 0, h: ref.current?.clientHeight ?? 0, cursor: cursorPoint() });
  const anim = useRef<number | undefined>(undefined);
  const stopAnim = useCallback(() => {
    if (anim.current !== undefined) cancelAnimationFrame(anim.current);
    anim.current = undefined;
  }, []);
  useEffect(() => stopAnim, [stopAnim]);
  /** Last time the user moved the camera (wheel, zoom, pointer): a pending agent Follow is cancelled. */
  const userCamAt = useRef(-Infinity);
  const onUserCameraRef = useRef(onUserCamera);
  onUserCameraRef.current = onUserCamera;
  const takeOver = useCallback(() => {
    stopAnim();
    userCamAt.current = performance.now();
    onUserCameraRef.current?.();
  }, [stopAnim]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    // The canvas left edge moved (left sidebar collapsed/opened, spec-viewer-collapsible-panels): the camera pan is shifted
    // by the difference so boards stay still on screen. The canvas is resized only once per toggle.
    let left = el.getBoundingClientRect().left;
    const ro = new ResizeObserver(() => {
      const now = el.getBoundingClientRect().left;
      const dx = left - now;
      left = now;
      if (Math.abs(dx) >= 0.5) setCam((c) => ({ ...c, x: c.x + dx }));
      setSize({ w: el.clientWidth, h: el.clientHeight });
    });
    ro.observe(el);
    setSize({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);

  const fit = useCallback(() => {
    if (anim.current !== undefined) cancelAnimationFrame(anim.current);
    anim.current = undefined;
    setCam(fitCamera([...boards, ...prototypes], size.w, size.h));
  }, [boards, prototypes, size]);
  // First board appears (0 → >0, e.g. after the document reloads): refit.
  const itemCount = boards.length + prototypes.length;
  const prevCount = useRef(itemCount);
  useEffect(() => {
    if (prevCount.current === 0 && itemCount > 0) setFitted(false);
    prevCount.current = itemCount;
  }, [itemCount]);
  useEffect(() => {
    if (!fitted && size.w > 0) {
      fit();
      setFitted(true);
    }
  }, [fitted, size, fit]);

  /** Glide the camera to `to` (500ms ease-out; reduced motion → immediate). */
  const glideTo = useCallback(
    (to: Camera) => {
      const from = camRef.current;
      stopAnim();
      if (reducedMotion()) {
        setCam(to);
        return;
      }
      const t0 = performance.now();
      const step = (t: number) => {
        const k = Math.min(1, (t - t0) / FOLLOW_MS);
        const e = 1 - (1 - k) ** 3;
        setCam({ x: from.x + (to.x - from.x) * e, y: from.y + (to.y - from.y) * e, z: from.z + (to.z - from.z) * e });
        anim.current = k < 1 ? requestAnimationFrame(step) : undefined;
      };
      anim.current = requestAnimationFrame(step);
    },
    [stopAnim],
  );
  // Prototype: one runs per canvas. A selected/running one that was deleted is released; selecting a layer releases the prototype.
  useEffect(() => {
    const has = (id: string | undefined) => (id !== undefined && prototypes.some((p) => p.id === id) ? id : undefined);
    setPlayingProto(has);
    setSelectedProto(has);
  }, [prototypes]);
  useEffect(() => {
    if (selection.length) setSelectedProto(undefined);
  }, [selection]);
  const selectProto = (id: string | undefined) => {
    if (id) onSelect(undefined);
    setSelectedProto(id);
    if (id !== playingProto) setPlayingProto(undefined);
  };
  const playProto = useCallback((id: string | undefined) => {
    if (id) setPlaying(undefined);
    setPlayingProto(id);
  }, []);
  const stopPlaying = useCallback(() => {
    playTrail.current = [];
    setPlaying(undefined);
  }, []);
  const statePreviewRef = useRef(statePreview);
  statePreviewRef.current = statePreview;
  const endPreviewRef = useRef(onStatePreviewEnd);
  endPreviewRef.current = onStatePreviewEnd;
  const startPlaying = (id: string) => {
    onStatePreviewEnd?.();
    playTrail.current = [];
    setPlayingProto(undefined);
    setTool('select');
    setPlaying({ id, run: 1 });
  };

  // Follow agent: pan to the changed board when it is not fully visible yet (500ms ease-out; reduced motion → immediate).
  // With `rect` (the execute's new nodes): pan to that new section when it is not fully visible (spec-progressive-live-build).
  // Many small executes (spec-skeleton-live-build): blocks in a section already visible enough do not move the camera,
  // an execute without new nodes does not jump to an already visible board, and pans are ≥ FOLLOW_SETTLE_MS apart (targets
  // arriving in between are merged: the newest wins).
  const lastPanAt = useRef<number | undefined>(undefined);
  /** Agent focus waiting for the Follow gap: nonce + when the wait started. */
  const waiting = useRef<{ nonce: number; since: number } | undefined>(undefined);
  const [followTick, setFollowTick] = useState(0);
  useEffect(() => {
    if (!focus || !fitted || size.w <= 0) return;
    const b = boards.find((x) => x.id === focus.boardId);
    if (!b) return;
    const from = camRef.current;
    const r = focus.rect;
    const region = r ? { x: b.x + r[0], y: b.y + r[1], width: Math.max(1, r[2]), height: Math.max(1, r[3]) } : undefined;
    const paced = focus.agent === true;
    const settled = region
      ? regionVisible(region, from, size.w, size.h) || (paced && regionInView(region, from, size.w, size.h))
      : boardVisible(b, from, size.w, size.h) || (paced && regionTouchesView(b, from, size.w, size.h));
    if (settled) {
      onFocused?.(focus.nonce);
      return;
    }
    // The user moves the camera while an agent Follow is waiting: that target is dropped (the camera belongs to the user).
    const w = waiting.current;
    if (paced && w && w.nonce === focus.nonce && userCamAt.current > w.since) {
      waiting.current = undefined;
      onFocused?.(focus.nonce);
      return;
    }
    // Reduced motion: jump (no animation) but with the same pacing (design faoGf token agent.follow "jump cut, same pacing").
    const wait = !paced ? 0 : followWait(lastPanAt.current, performance.now());
    if (wait > 0) {
      if (waiting.current?.nonce !== focus.nonce) waiting.current = { nonce: focus.nonce, since: performance.now() };
      const t = setTimeout(() => setFollowTick((n) => n + 1), wait);
      return () => clearTimeout(t);
    }
    waiting.current = undefined;
    onFocused?.(focus.nonce);
    lastPanAt.current = performance.now();
    glideTo(region ? followCamera(region, from, size.w, size.h, { min: ZOOM_MIN, max: ZOOM_MAX }) : focusCamera(b, from, size.w, size.h));
  }, [focus, fitted, size, boards, onFocused, glideTo, followTick]);

  // Follow a room peer: the camera frames the area the peer sees. Presence messages arrive at ~20 Hz, so the camera
  // is set directly (no animation); sub-pixel changes are ignored so they don't trigger a render per message.
  useEffect(() => {
    if (!followView || !fitted || size.w <= 0 || size.h <= 0) return;
    const to = followCam(followView, size.w, size.h, clampZoom);
    if (sameCam(camRef.current, to)) return;
    stopAnim();
    setCam(to);
  }, [followView, fitted, size, stopAnim]);
  // Our visible area → presence `view` (peers following us). The caller throttles.
  const onViewRef = useRef(onView);
  onViewRef.current = onView;
  useEffect(() => {
    if (fitted && size.w > 0 && size.h > 0) onViewRef.current?.(viewOf(cam, size.w, size.h));
  }, [cam, size, fitted]);

  const zoomAt = useCallback((factor: number, sx: number, sy: number) => {
    takeOver();
    setCam((c) => {
      const z = clampZoom(c.z * factor);
      const k = z / c.z;
      return { z, x: sx - (sx - c.x) * k, y: sy - (sy - c.y) * k };
    });
  }, []);

  /** Zoom to value `z` keeping the viewport centre (zoom menu and Shift+0, "Zoom menu" design pSUKZ). */
  const zoomTo = useCallback(
    (z: number) => {
      takeOver();
      setCam((c) => {
        const zz = clampZoom(z);
        const k = zz / c.z;
        const sx = size.w / 2;
        const sy = size.h / 2;
        return { z: zz, x: sx - (sx - c.x) * k, y: sy - (sy - c.y) * k };
      });
    },
    [size, takeOver],
  );

  /** Zoom to selection (Shift+2 / menu item): the camera frames the selection union box; zoom > 1 allowed (unlike Fit). */
  const zoomToBox = useCallback(
    (bound: { x: number; y: number; w: number; h: number } | undefined) => {
      if (!bound || size.w <= 0 || size.h <= 0) return;
      takeOver();
      const z = clampZoom(Math.min((size.w - FIT_PAD * 2) / Math.max(1, bound.w), (size.h - FIT_PAD * 2 - 24) / Math.max(1, bound.h)));
      setCam({ z, x: size.w / 2 - (bound.x + bound.w / 2) * z, y: size.h / 2 - (bound.y + bound.h / 2) * z + 12 });
    },
    [size, takeOver],
  );
  const zoomToSelection = useCallback(() => {
    const boxes = selectionRef.current.flatMap((id) => {
      const b = editRef.current?.nodeGeo(id)?.box;
      return b ? [b] : [];
    });
    zoomToBox(unionBox(boxes));
  }, [zoomToBox]);
  /**
   * N / Shift+N (Figma): the next/previous top-level frame (boards and free frames, document order) is selected and
   * framed by the camera. Reference = the page root of the primary selection; without a selection start at the first/last frame.
   */
  const framesRef = useRef(boards);
  framesRef.current = boards;
  const gotoFrame = useCallback(
    (dir: 1 | -1) => {
      const frames = framesRef.current.filter((b) => !b.free || b.free === 'frame');
      if (!frames.length) return;
      let rootId: string | undefined = selectionRef.current[selectionRef.current.length - 1];
      for (let g = rootId ? editRef.current?.nodeGeo(rootId) : undefined; g; g = g.parentId ? editRef.current?.nodeGeo(g.parentId) : undefined) rootId = g.id;
      const at = frames.findIndex((f) => f.id === rootId);
      const next = frames[at < 0 ? (dir === 1 ? 0 : frames.length - 1) : (at + dir + frames.length) % frames.length]!;
      selectIds([next.id]);
      const g = editRef.current?.nodeGeo(next.id);
      zoomToBox(g?.box ?? { x: next.x, y: next.y, w: next.width, h: next.height });
    },
    [selectIds, zoomToBox],
  );

  // Wheel: ctrl/⌘ (or pinch) = zoom at the cursor, otherwise pan. Non-passive listener so the page does not zoom too.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      // Scrollable floating panels (Theme): the wheel scrolls the panel, not the camera.
      // Ctrl/⌘ + wheel (pinch) is still blocked so the page does not zoom.
      if (e.target instanceof Element && e.target.closest('.canvas-scroll-ui')) {
        if (e.ctrlKey || e.metaKey) e.preventDefault();
        return;
      }
      // Over a board being played, the wheel scrolls the board.
      const played = !e.ctrlKey && !e.metaKey && e.target instanceof Element ? e.target.closest('.board.playing')?.querySelector<HTMLElement>('.board-live') : undefined;
      if (played && scrollsInside(liveScroller(played))) return;
      e.preventDefault();
      takeOver();
      const r = el.getBoundingClientRect();
      // deltaMode: 0 pixels, 1 lines (Firefox), 2 pages.
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? el.clientHeight : 1;
      const dx = e.deltaX * unit;
      const dy = e.deltaY * unit;
      if (e.ctrlKey || e.metaKey) zoomAt(wheelZoomFactor(dy), e.clientX - r.left, e.clientY - r.top);
      else setCam((c) => ({ ...c, x: c.x - dx, y: c.y - dy }));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [zoomAt, takeOver]);

  useEffect(() => {
    const typing = (e: KeyboardEvent) => {
      // The real target inside the shadow root (inline edited text), not the retargeted host.
      const t = e.composedPath()[0] ?? e.target;
      if (!(t instanceof HTMLElement)) return false;
      return t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement || t.isContentEditable || t.closest('[role="treeitem"]') !== null;
    };
    const down = (e: KeyboardEvent) => {
      // A dialog or menu is open: canvas shortcuts do not apply.
      if (typing(e) || document.querySelector('.modal-scrim, .menu-layer')) return;
      if (e.key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey && onChatRef.current) {
        e.preventDefault();
        const el = ref.current;
        const at = lastPointer.current ?? (el ? { x: el.clientWidth / 2, y: el.clientHeight / 2 } : { x: 0, y: 0 });
        setChat({ ...at, text: '' });
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') {
        if (canInsert) {
          e.preventDefault();
          setTool('image');
        }
        return;
      }
      // Alt held = distance measure mode (design GSpGv); preventDefault so focus does not go to the browser menu.
      if (e.key === 'Alt') {
        e.preventDefault();
        setAltHeld(true);
        return;
      }
      // Ctrl/⌘ + =/− = keyboard zoom (zoom menu design pSUKZ), without Alt. Shift is still accepted on '='
      // because Ctrl+Shift+= (producing '+') is zoom-in in browsers.
      if ((e.metaKey || e.ctrlKey) && !e.altKey && (e.key === '=' || e.key === '+')) {
        e.preventDefault();
        zoomAt(1.25, size.w / 2, size.h / 2);
        return;
      }
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key === '-') {
        e.preventDefault();
        zoomAt(1 / 1.25, size.w / 2, size.h / 2);
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const insertKey = TOOL_KEYS[e.key.toLowerCase()];
      if (e.code === 'Space' && !e.shiftKey) {
        setSpaceHeld(true);
        if (e.target === document.body) e.preventDefault();
      } else if ((e.key === 'v' || e.key === 'V') && !e.shiftKey) setTool('select');
      // ⇧H / ⇧V = flip (Viewer, Figma parity), not a tool switch.
      else if ((e.key === 'h' || e.key === 'H') && !e.shiftKey) setTool('hand');
      else if (insertKey && !e.shiftKey) {
        if (canInsert) setTool(insertKey);
      } else if ((e.key === 'p' || e.key === 'P') && !e.shiftKey) {
        if (canPen) setTool('pen');
      } else if ((e.key === 'c' || e.key === 'C') && !e.shiftKey) {
        if (canComment) setTool('comment');
      }
      else if (e.key === 'Enter' && !e.shiftKey) {
        // A single text selected → inline edit; preventDefault so Enter does not go into the newly focused text.
        // A focused button/link still uses its own Enter.
        if (e.target instanceof Element && e.target.closest('button, a, [role="menuitem"]')) return;
        if (enterText.current()) e.preventDefault();
      } else if (e.key === '!' || (e.shiftKey && e.code === 'Digit1')) fit();
      else if (e.key === ')' || (e.shiftKey && e.code === 'Digit0')) zoomTo(1);
      else if (e.key === '@' || (e.shiftKey && e.code === 'Digit2')) zoomToSelection();
      else if (e.code === 'KeyN') {
        e.preventDefault();
        gotoFrame(e.shiftKey ? -1 : 1);
      }
      else if (e.key === '+' || e.key === '=') zoomAt(1.25, size.w / 2, size.h / 2);
      else if (e.key === '-') zoomAt(1 / 1.25, size.w / 2, size.h / 2);
      else if (e.key === 'Escape') {
        // Gesture running: only cancel it (the selection stays).
        if (cancelEdit()) return;
        // Comment draft/popover open: close it first (tool and selection are not touched).
        const cs = commentsRef.current;
        if (cs?.draft !== undefined) {
          cs.onDraftCancel();
          return;
        }
        if (cs?.openId !== undefined) {
          cs.onOpen(undefined);
          return;
        }
        // Another state is shown: back to the first ones, with the selection as it is.
        if (statePreviewRef.current) {
          endPreviewRef.current?.();
          return;
        }
        setTool((t) => (isDrawTool(t) ? 'select' : t));
        // Instance content selected (composite address, design dQRib "Esc to exit instance"): go up to the outermost instance.
        const exited = exitInstanceSelection(selectionRef.current);
        if (exited) {
          selectIds(exited);
          return;
        }
        onSelect(undefined);
      }
    };
    const up = (e: KeyboardEvent) => {
      if (e.code === 'Space') setSpaceHeld(false);
      if (e.key === 'Alt') {
        e.preventDefault();
        setAltHeld(false);
      }
    };
    const blur = () => {
      setSpaceHeld(false);
      setAltHeld(false);
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', blur);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', blur);
    };
  }, [fit, zoomAt, zoomTo, zoomToSelection, gotoFrame, size, onSelect, selectIds, canInsert, canPen, canComment, cancelEdit]);

  /** Resolved boards by id, and which of them have anything to play. */
  const liveBoards = useMemo(() => {
    const m = new Map<string, ResolvedBoardNode>();
    if (liveActive && live?.ok) for (const b of live.doc.pages.flatMap((p) => p.children)) if (b.type === 'board') m.set(b.id, b as ResolvedBoardNode);
    return m;
  }, [live, liveActive]);
  const interactionsOf = (id: string, trigger?: InteractionTrigger) => (connIndex ? interactionsAt(connIndex.resolved as Map<string, NodeEntry>, connIndex.stored as Map<string, NodeEntry>, id, trigger) : []);
  const playableIds = useMemo(
    () => new Set([...liveBoards.values()].filter((b) => playable(b, (id) => interactionsOf(id).some((i) => PLAY_TRIGGERS.has(i.trigger)))).map((b) => b.id)),
    [liveBoards, connIndex],
  );
  // The playing board was deleted, moved to another page, or is hidden behind an old version.
  useEffect(() => {
    if (playing && (!liveActive || !boards.some((b) => b.id === playing.id) || !playableIds.has(playing.id))) stopPlaying();
  }, [playing, liveActive, boards, playableIds, stopPlaying]);
  const playingIds = useMemo(() => {
    const ids: string[] = [];
    const walk = (n: InterNode) => {
      ids.push(n.id);
      for (const c of (n.children ?? []) as InterNode[]) walk(c);
    };
    const root = playing && liveBoards.get(playing.id);
    if (root) walk(root as unknown as InterNode);
    return ids;
  }, [playing?.id, liveBoards]);
  useBoardPlay({
    play: playing,
    mounted: playing !== undefined && played?.id === playing.id && played.run === playing.run,
    nodeIds: () => playingIds,
    lookup: interactionsOf,
    onInteraction: ({ i, from }) => {
      if (!playing || !doc) return;
      if (inPlace(i.action)) {
        runInPlace(document.querySelector<HTMLElement>(`[data-live-board="${CSS.escape(playing.id)}"]`), i.action, from, doc);
        return;
      }
      if (i.action.kind === 'openLink') {
        window.open(i.action.url, '_blank', 'noopener');
        return;
      }
      // A kind this version does not know does nothing, instead of going back.
      const target = i.action.kind === 'navigate' ? i.action.boardId : i.action.kind === 'back' ? playTrail.current.pop() : undefined;
      const b = boards.find((x) => x.id === target);
      if (!b) return;
      if (i.action.kind === 'navigate') playTrail.current.push(playing.id);
      // The next screen may have nothing to play itself; then the walk ends there.
      if (playableIds.has(b.id)) setPlaying({ id: b.id, run: 1 });
      else stopPlaying();
      if (!boardVisible(b, camRef.current, size.w, size.h)) glideTo(focusCamera(b, camRef.current, size.w, size.h));
    },
    onStop: stopPlaying,
  });

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    cursorClient.current = { x: e.clientX, y: e.clientY };
    if ((e.target as HTMLElement).closest('.canvas-overlay-ui')) return;
    // Inside text being edited inline: native caret/selection, not a canvas gesture.
    if (e.nativeEvent.composedPath().some((n) => n instanceof HTMLElement && n.isContentEditable)) return;
    const touch = e.pointerType === 'touch';
    if (e.button !== 0 && e.button !== 1) return;
    takeOver();
    e.currentTarget.setPointerCapture(e.pointerId);
    if (touch) {
      touches.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (touches.current.size === 2) {
        // Second finger: start a pinch from the current camera; the first finger's tap is cancelled.
        const [[ia, a], [ib, b]] = [...touches.current] as [[number, Point], [number, Point]];
        const r = e.currentTarget.getBoundingClientRect();
        pinch.current = { ids: [ia, ib], a0: a, b0: b, cam: camRef.current, left: r.left, top: r.top };
        drag.current = null;
        setPanning(true);
        return;
      }
      if (touches.current.size > 2) return;
    }
    // Touch: one finger pans in Select/Hand; a tap still selects (Select) or inserts (insert tool).
    const { pan, tap, slop } = pointerIntent({ touch, tool, spaceHeld, button: e.button });
    // Pen tool (mouse/pen pointer): a new path point; path point editing takes precedence over normal selection.
    if (!touch && tool === 'pen' && canPen && !pan && e.button === 0 && paths.pen.onPointerDown(e)) return;
    if (!touch && tool === 'select' && !pan && e.button === 0 && paths.editingId && paths.edit.onPointerDown(e)) return;
    // Mouse/pen with the Select tool on the live canvas: selection, marquee and edit gestures (touch never gets here).
    if (!touch && tool === 'select' && !pan && e.button === 0 && edit.onPointerDown(e)) return;
    const boardEl = (e.target as HTMLElement).closest<HTMLElement>('[data-board]');
    const proto = (e.target as HTMLElement).closest<HTMLElement>('[data-prototype-cover]')?.dataset.prototypeCover;
    drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, cam: camRef.current, moved: false, pan, tap, slop, target: boardEl?.dataset.board, ...(proto ? { proto } : {}) };
    if (pan && !touch) setPanning(true);
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    cursorClient.current = { x: e.clientX, y: e.clientY };
    // Room presence (collab story 5): cursor document coordinates (same formula as `insertAt`); the caller throttles.
    {
      const r = e.currentTarget.getBoundingClientRect();
      const local = { x: e.clientX - r.left, y: e.clientY - r.top };
      lastPointer.current = local;
      if (chat) setChat((c) => (c ? { ...c, ...local } : c));
      if (onCursor) {
        const at = pagePoint(e.clientX, e.clientY);
        if (at) onCursor(at);
      }
    }
    if (touches.current.has(e.pointerId)) touches.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const p = pinch.current;
    if (p) {
      const a1 = touches.current.get(p.ids[0]);
      const b1 = touches.current.get(p.ids[1]);
      if (!a1 || !b1) return;
      const rel = (q: Point) => ({ x: q.x - p.left, y: q.y - p.top });
      const next = pinchCamera(p.cam, rel(p.a0), rel(p.b0), rel(a1), rel(b1), clampZoom);
      // Straight into the ref: the second finger can lift before a render, and the pan handoff uses this camera.
      camRef.current = next;
      setCam(next);
      return;
    }
    if (tool === 'pen' && canPen && e.pointerType !== 'touch' && !drag.current) {
      paths.pen.onPointerMove(e);
      return;
    }
    if (paths.edit.onPointerMove(e)) return;
    if (edit.onPointerMove(e)) return;
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (!d.moved && Math.hypot(dx, dy) > d.slop) {
      d.moved = true;
      if (d.pan) setPanning(true);
    }
    if (d.pan && d.moved) setCam({ ...d.cam, x: d.cam.x + dx, y: d.cam.y + dy });
    // Insert tool: press and drag draws the shape directly (no click first); box preview + size.
    if (!d.pan && d.tap && d.moved && isInsertTool(tool) && SIZED_INSERT_KINDS.has(tool)) {
      // Hold Space while drawing (Figma): the whole shape follows the pointer — the press point moves by the same amount.
      if (spaceRef.current && d.last) {
        d.x += e.clientX - d.last.clientX;
        d.y += e.clientY - d.last.clientY;
      }
      d.last = { clientX: e.clientX, clientY: e.clientY, shiftKey: e.shiftKey, altKey: e.altKey };
      setDraft({ kind: tool, box: dragBox(d, e) });
    }
  };
  /** Client point → page coordinates (same formula as `insertAt`). */
  const pageAt = (clientX: number, clientY: number): Point => {
    const r = ref.current?.getBoundingClientRect();
    const c = camRef.current;
    return { x: (clientX - (r?.left ?? 0) - c.x) / c.z, y: (clientY - (r?.top ?? 0) - c.y) / c.z };
  };
  /** Insert tool drag box from the press point to the current pointer: Shift = 1:1, Alt = from the centre. */
  const dragBox = (d: { x: number; y: number }, e: { clientX: number; clientY: number; shiftKey: boolean; altKey: boolean }) =>
    drawBox(pageAt(d.x, d.y), pageAt(e.clientX, e.clientY), { square: e.shiftKey, center: e.altKey });
  /** Touch pointer lifted: pinch ends → the remaining finger continues panning from its current position (no jump). */
  const releaseTouch = (pointerId: number): boolean => {
    if (!touches.current.delete(pointerId)) return false;
    const p = pinch.current;
    if (p && (p.ids[0] === pointerId || p.ids[1] === pointerId)) {
      pinch.current = null;
      const rest = [...touches.current][0];
      if (rest) drag.current = { id: rest[0], x: rest[1].x, y: rest[1].y, cam: camRef.current, moved: true, pan: true, tap: false, slop: TAP_SLOP, target: undefined };
      else setPanning(false);
      return true;
    }
    return p !== null;
  };
  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (releaseTouch(e.pointerId)) return;
    if (tool === 'pen' && canPen && e.pointerType !== 'touch' && !drag.current) {
      paths.pen.onPointerUp(e);
      return;
    }
    if (paths.edit.onPointerUp(e)) return;
    if (edit.onPointerUp(e)) return;
    const d = drag.current;
    if (d && d.id !== e.pointerId) return;
    drag.current = null;
    setPanning(false);
    setDraft(null);
    // Insert tool drag: Frame/Rectangle/Ellipse use the dragged box; Text/Image/Icon are inserted at the press point.
    if (d && d.moved && d.tap && !d.pan && isInsertTool(tool)) {
      if (SIZED_INSERT_KINDS.has(tool)) {
        if (spaceRef.current && d.last) {
          d.x += e.clientX - d.last.clientX;
          d.y += e.clientY - d.last.clientY;
        }
        insertBox(tool, dragBox(d, e), d.target);
      }
      else insertAt(tool, d.x, d.y, d.target);
      return;
    }
    if (!d || d.moved || !d.tap) return;
    if (isInsertTool(tool)) {
      insertAt(tool, d.x, d.y, d.target);
      return;
    }
    if (tool === 'comment') {
      commentAt(d.x, d.y);
      return;
    }
    if (d.proto) {
      setPlayingProto(d.proto);
      return;
    }
    onSelect(d.target);
  };
  /** Insert tool click at (clientX, clientY): board coordinates = (clientX − canvas left − cam.x)/z − board.x. */
  const insertAt = (kind: InsertKind, clientX: number, clientY: number, boardId: string | undefined) => {
    const el = ref.current;
    if (!el || !canInsert) return;
    const r = el.getBoundingClientRect();
    const px = (clientX - r.left - cam.x) / cam.z;
    const py = (clientY - r.top - cam.y) / cam.z;
    const b = boardId ? boards.find((x) => x.id === boardId) : undefined;
    const ink = kind === 'text' ? inkAt(el, clientX, clientY) : undefined;
    const inked = ink ? { ink } : {};
    if (b) onInsert?.(kind, { boardId: b.id, x: Math.round(px - b.x), y: Math.round(py - b.y), ...inked });
    // Empty canvas (Figma parity): Frame → new board; other types → a free node on the page (v20).
    else onInsert?.(kind, { x: Math.round(px), y: Math.round(py), ...inked });
    setTool('select');
  };
  /** Insert tool drag: box `box` (page coordinates) → a node of that size on the board at the press point, or a new board (Frame). */
  const insertBox = (kind: InsertKind, box: DrawBox, boardId: string | undefined) => {
    if (!canInsert) return;
    const b = boardId ? boards.find((x) => x.id === boardId) : undefined;
    const size = { width: box.w, height: box.h };
    const r = ref.current?.getBoundingClientRect();
    const ink = kind === 'text' && ref.current && r ? inkAt(ref.current, r.left + cam.x + (box.x + 2) * cam.z, r.top + cam.y + (box.y + 2) * cam.z) : undefined;
    const inked = ink ? { ink } : {};
    if (b) onInsert?.(kind, { boardId: b.id, x: Math.round(box.x - b.x), y: Math.round(box.y - b.y), size, ...inked });
    // Empty canvas: Frame → a board the size of the drag; other types → a free node the size of the drag (v20).
    else onInsert?.(kind, { x: Math.round(box.x), y: Math.round(box.y), size, ...inked });
    setTool('select');
  };
  /** Comment tool click at (clientX, clientY): page point + the stored layer under the cursor for the pin's nodeId. */
  const commentAt = (clientX: number, clientY: number) => {
    const el = ref.current;
    if (!el || !canComment) return;
    const r = el.getBoundingClientRect();
    const px = (clientX - r.left - cam.x) / cam.z;
    const py = (clientY - r.top - cam.y) / cam.z;
    const proto = prototypes.findLast((p) => {
      const b = anchors[p.id]?.box ?? p;
      return px >= b.x && py >= b.y && px <= b.x + b.width && py <= b.y + b.height;
    });
    if (proto) {
      const b = anchors[proto.id]?.box ?? proto;
      const round = (v: number) => Math.round(v * 1000) / 1000;
      const free = { id: proto.id, at: [round((px - b.x) / b.width), round((py - b.y) / b.height)] as [number, number] };
      void Promise.resolve(protoHandles.current.get(proto.id)?.pick(px - b.x, py - b.y)).then((el) =>
        onCommentAt?.({ x: px, y: py, prototype: el?.selector !== undefined ? { id: proto.id, ...el, ...(el.at ? { at: [round(el.at[0]), round(el.at[1])] } : {}) } : { ...free, ...(el?.path !== undefined ? { path: el.path } : {}) } }),
      );
      return;
    }
    // The deepest layer with a stored id (instance content = composite `/` address, not a valid nodeId); the board
    // itself does not count — a click on empty board space makes a free point at the click coordinates.
    const path = liveActive ? hitPath(edit.scene(), { x: px, y: py }) : [];
    const node = [...path].reverse().find((n) => n.type !== 'board' && !n.id.includes('/'));
    onCommentAt?.({ x: px, y: py, ...(node ? { nodeId: node.id } : {}) });
    // Comment mode stays on after placing a comment (Figma parity); leave with V, Escape or another tool.
  };
  const commentAtRef = useRef(commentAt);
  commentAtRef.current = commentAt;
  useEffect(() => {
    if (!commentRequest || !canComment) return;
    setTool('comment');
    commentAtRef.current(commentRequest.x, commentRequest.y);
    // Only a new request (`n`) triggers; a canComment change does not repeat an old request.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [commentRequest?.n]);
  useEffect(() => {
    if (exitComment === undefined) return;
    setTool((t) => (t === 'comment' ? 'select' : t));
  }, [exitComment]);
  /** Gesture cancelled (e.g. the system took the pointer): pinch finger → the remaining finger continues panning; otherwise clean up without selecting. */
  const onPointerCancel = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (releaseTouch(e.pointerId)) return;
    if (tool === 'pen' && canPen && e.pointerType !== 'touch') paths.pen.onPointerCancel(e);
    if (paths.edit.onPointerCancel(e)) return;
    if (edit.onPointerCancel(e)) return;
    if (drag.current && drag.current.id !== e.pointerId) return;
    drag.current = null;
    setPanning(false);
    setDraft(null);
  };

  const center = () => [size.w / 2, size.h / 2] as const;
  // Zoom menu (design pSUKZ): five commands with shortcut labels; "Zoom to selection" disabled without a selection.
  const zrun = (fn: () => void) => () => {
    setZoomMenuAt(undefined);
    fn();
  };
  const zoomItems: Item[] = [
    { label: 'Zoom in', icon: 'plus', shortcut: isMac ? '⌘ +' : 'Ctrl +', keys: isMac ? 'Meta+=' : 'Control+=', run: zrun(() => zoomAt(1.25, ...center())) },
    { label: 'Zoom out', icon: 'minus', shortcut: isMac ? '⌘ −' : 'Ctrl −', keys: isMac ? 'Meta+-' : 'Control+-', run: zrun(() => zoomAt(1 / 1.25, ...center())) },
    { label: 'Zoom to 100%', icon: 'crosshair', shortcut: 'Shift 0', keys: 'Shift+Digit0', separator: true, run: zrun(() => zoomTo(1)) },
    { label: 'Zoom to fit', icon: 'fit', shortcut: 'Shift 1', keys: 'Shift+Digit1', run: zrun(fit) },
    { label: 'Zoom to selection', icon: 'squareDashed', shortcut: 'Shift 2', keys: 'Shift+Digit2', disabled: selection.length === 0, run: zrun(zoomToSelection) },
    {
      label: 'Play motion', key: 'play-motion', separator: true, checked: playMotion, title: 'Pause or resume layer animations in this window', run: zrun(() => {
        setPlayMotion(!playMotion);
      }),
    },
  ];
  const boardById = new Map(boards.map((b) => [b.id, b]));
  const generating = generatingBoards(presence ?? []);
  const hb = highlight ? boardById.get(highlight.boardId) : undefined;
  const hRect =
    hb && highlight
      ? highlight.bounds
        ? { x: hb.x + highlight.bounds[0], y: hb.y + highlight.bounds[1], w: highlight.bounds[2], h: highlight.bounds[3] }
        : { x: hb.x, y: hb.y, w: hb.width, h: hb.height }
      : undefined;
  const handMode = tool === 'hand' || spaceHeld;
  /** Snapshot rev rendered by a board: only after that version's document has loaded (its boards belong to that version). */
  const previewRev = preview && !preview.loading && !preview.error ? preview.rev : undefined;

  // Comment popover (280px × max 320px + offset 14/18) is kept inside the canvas viewport.
  /** Thread pin (page coordinates); `hidden` = its element is scrolled off the prototype screen, or the app is on another page. */
  const pinAt = (t: CommentThread): { x: number; y: number; hidden: boolean } => {
    if (!t.prototype) return { ...pinPoint(t, (id) => edit.nodeGeo(id)?.box), hidden: false };
    const p = prototypes.find((c) => c.id === t.prototype!.id);
    const a = p && anchors[p.id];
    // App page unknown: the point where the comment was made (script not installed yet), or hidden (moved to another page).
    if (!p || (t.prototype.path !== undefined && a?.path === undefined)) return { x: t.x, y: t.y, hidden: a?.away === true };
    return prototypePin(t.prototype, a?.box ?? p, a?.rects, a?.path);
  };
  const placeName = (id: string) => edit.nodeGeo(id)?.name ?? prototypes.find((p) => p.id === id)?.name;
  const shownThreads = comments && !preview ? comments.threads.filter((t) => t.status === 'open' || comments.showResolved) : [];
  const protoWatch: Record<string, string[]> = {};
  for (const t of shownThreads) if (t.prototype?.selector !== undefined) (protoWatch[t.prototype.id] ??= []).push(t.prototype.selector);
  // Prototype thread opened from the panel: camera to the prototype, then its page scrolls to the element once its position is known.
  const openThreadId = comments?.openId;
  const openProto = shownThreads.find((t) => t.id === openThreadId && t.prototype);
  const shownFor = useRef<{ id: string; done: boolean } | undefined>(undefined);
  useEffect(() => {
    if (openThreadId === undefined) shownFor.current = undefined;
    if (!openProto?.prototype || !fitted) return;
    const { id, selector, path } = openProto.prototype;
    const p = prototypes.find((c) => c.id === id);
    if (!p) return;
    const pin = pinAt(openProto);
    if (shownFor.current?.id !== openProto.id) {
      shownFor.current = { id: openProto.id, done: selector === undefined };
      const sx = camRef.current.x + pin.x * camRef.current.z;
      const sy = camRef.current.y + pin.y * camRef.current.z;
      if (sx < 0 || sy < 0 || sx > size.w || sy > size.h) glideTo(focusCamera(p, camRef.current, size.w, size.h));
    }
    if (shownFor.current.done || selector === undefined || anchors[id]?.rects[selector] === undefined) return;
    shownFor.current.done = true;
    if (pin.hidden) protoHandles.current.get(id)?.reveal({ selector, path });
    // `pinAt` is recomputed every render from the same dependencies.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openThreadId, openProto, anchors, prototypes, fitted, glideTo]);

  const cardPos = (sx: number, sy: number) => {
    const cw = ref.current?.clientWidth ?? 0;
    const ch = ref.current?.clientHeight ?? 0;
    return { x: Math.max(-6, Math.min(sx, cw - 296)), y: Math.max(-10, Math.min(sy, ch - 338)) };
  };

  return (
    <section
      ref={ref}
      tabIndex={-1}
      className={`canvas${handMode ? ' hand' : isDrawTool(tool) ? ' inserting' : ''}${panning ? ' panning' : ''}${preview ? ' previewing' : ''}${stale !== undefined ? ' stale' : ''}${liveActive ? ' live-edit' : ''}${edit.dragging ? ' dragging' : ''}`}
      aria-label="Canvas"
      style={background ? { background } : undefined}
      // A click outside the selected prototype releases it (capture: before any layer stops the event).
      onPointerDownCapture={(e) => {
        const id = (e.target as HTMLElement).closest<HTMLElement>('[data-code-prototype]')?.dataset.codePrototype;
        if (selectedProto && id !== selectedProto && !(e.target as HTMLElement).closest('.canvas-overlay-ui')) setSelectedProto(undefined);
      }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onPointerLeave={() => {
        cursorClient.current = undefined;
        edit.onPointerLeave();
        paths.pen.onPointerLeave();
        onCursor?.(undefined);
      }}
      onContextMenu={(e) => {
        if ((e.target as HTMLElement).closest('.canvas-overlay-ui') || e.nativeEvent.composedPath().some((n) => n instanceof HTMLElement && n.isContentEditable)) return;
        // Ctrl+left-click on macOS fires contextmenu; on the canvas Ctrl+click = select the deepest layer (Figma
        // "Ctrl/⌘+click" parity), so the menu does not open and the pointer gesture handles selection.
        if (e.ctrlKey && e.button === 0) {
          e.preventDefault();
          return;
        }
        if (!onContextMenu) return;
        e.preventDefault();
        // Version preview (PNG path): menu with the current selection, items disabled (Viewer: not editable).
        const ids = liveActive ? edit.contextSelect(e.clientX, e.clientY) : [...selection];
        if (ids.length) onContextMenu(e.clientX, e.clientY, ids);
      }}
      // Component card from Assets (design C2xbUQ "Drag a component onto the canvas"): only an editable live canvas.
      onDragOver={(e) => {
        // Files from the OS (images): the canvas accepts the drop; without this the browser opens the file in a tab.
        if (onDropFiles && editable && e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          e.dataTransfer.dropEffect = 'copy';
          return;
        }
        if (!onDropComponent || !liveActive || !editable || !e.dataTransfer.types.includes(COMPONENT_DRAG_TYPE)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
      }}
      onDrop={(e) => {
        const files = [...(e.dataTransfer.files ?? [])];
        if (files.length && onDropFiles && editable) {
          e.preventDefault();
          const r = e.currentTarget.getBoundingClientRect();
          onDropFiles(files, { x: (e.clientX - r.left - cam.x) / cam.z, y: (e.clientY - r.top - cam.y) / cam.z });
          return;
        }
        const id = e.dataTransfer.getData(COMPONENT_DRAG_TYPE);
        if (!id || !onDropComponent || !liveActive || !editable) return;
        e.preventDefault();
        const r = e.currentTarget.getBoundingClientRect();
        onDropComponent(id, { x: (e.clientX - r.left - cam.x) / cam.z, y: (e.clientY - r.top - cam.y) / cam.z });
      }}
    >
      {boards.map((b) => {
        // Board being moved/resized (or waiting for the new rev mount): preview box.
        const ob = edit.boardBox(b.id);
        const bw = ob?.w ?? b.width;
        const play = playing?.id === b.id ? playing : undefined;
        // A hug board grows while it plays, e.g. when an accordion opens.
        const bh = play ? Math.min(playHeight(b.width), (b.hug && played?.id === b.id && played.height) || b.height) : (ob?.h ?? b.height);
        const left = cam.x + (ob?.x ?? b.x) * cam.z;
        const top = cam.y + (ob?.y ?? b.y) * cam.z;
        const selected = highlight?.boardId === b.id && !highlight.bounds;
        // Board just written by an agent (story 3, design iVbC4): the label becomes a "Just changed · Agent" tag for 1.5 s.
        // Board an agent is working on (spec-canvas-agent-effects): the board label becomes "✦ Generating · name".
        const genBy = preview ? undefined : generating.get(b.id);
        const changedBy = preview || genBy ? undefined : presence?.find((p) => p.changedKey && p.changedBoards.includes(b.id));
        // Free node (v20): no board label/background and not an insert target (no `data-board`).
        if (b.free)
          return (
            <div key={b.id} className="board free-root" data-free-root={b.id} style={{ left, top, width: bw * cam.z, height: bh * cam.z }}>
              {live && boardSource(live !== undefined, preview !== undefined) === 'live' ? (
                <BoardLive live={live} board={b} zoom={cam.z} onMounted={onBoardMounted} onRootSize={onRootSize} />
              ) : (
                <BoardImage slug={slug} rev={Math.min(rev, boardRevs?.[b.id] ?? rev)} board={b} previewRev={previewRev} onRootSize={onRootSize} />
              )}
            </div>
          );
        const tools = playableIds.has(b.id) && !genBy && bw * cam.z >= PLAY_TOOLS_MIN;
        return (
          <div key={b.id}>
            <div
              key={changedBy ? `label:${changedBy.session}:${changedBy.changedKey}` : 'label'}
              className={`board-label${highlight?.boardId === b.id ? ' active' : ''}${changedBy ? ' swapped' : ''}${genBy ? ' generating' : ''}`}
              data-board-label={b.id}
              style={{ left, top: top - 18, maxWidth: Math.max(40, bw * cam.z - (tools ? (play ? 54 : 30) : 0)) }}
            >
              {b.name}
              {b.breakpoint && (
                <span className="board-breakpoint-badge" title={`Breakpoint of ${boards.find((x) => x.id === b.breakpoint!.baseId)?.name ?? b.breakpoint.baseId} at ${b.width}px`}>
                  ↳ {boards.find((x) => x.id === b.breakpoint!.baseId)?.name ?? b.breakpoint.baseId} · {b.width}px
                </span>
              )}
            </div>
            {genBy && (
              <div key={`gen:${genBy.session}`} className={`agent-generating ${genBy.color}`} aria-hidden="true" style={{ left: left - 2, top: top - 22, maxWidth: Math.max(80, bw * cam.z + 4) }}>
                {generatingText(b.name)}
              </div>
            )}
            {changedBy && (
              <div key={`tag:${changedBy.session}:${changedBy.changedKey}`} className={`change-tag board-tag ${changedBy.color}`} aria-hidden="true" style={{ left, top: top - 20 }}>
                <Icon name="sparkles" size={10} />
                Just changed · {changedBy.label}
              </div>
            )}
            {tools && (
              <BoardPlayTools
                name={b.name}
                playing={play !== undefined}
                left={left + bw * cam.z}
                top={top - (play ? 4 : 1)}
                onPlay={() => startPlaying(b.id)}
                onPause={stopPlaying}
                onRestart={() => setPlaying({ id: b.id, run: (play?.run ?? 0) + 1 })}
              />
            )}
            <div className={`board${selected && !play ? ' selected' : ''}${play ? ' playing canvas-overlay-ui' : ''}`} data-board={b.id} style={{ left, top, width: bw * cam.z, height: bh * cam.z }}>
              {live && boardSource(live !== undefined, preview !== undefined) === 'live' ? (
                <BoardLive live={live} board={b} zoom={cam.z} onMounted={onBoardMounted} onHugHeight={onHugHeight} generating={genBy?.color} play={play?.run} playedHeight={play && bh} onPlayed={onPlayed} states={statePreview?.boardId === b.id ? statePreview.states : undefined} />
              ) : (
                <BoardImage slug={slug} rev={Math.min(rev, boardRevs?.[b.id] ?? rev)} board={b} previewRev={previewRev} onHugHeight={onHugHeight} />
              )}
            </div>
          </div>
        );
      })}
      {pageId !== undefined && (
        <PrototypeLayer
          prototypes={prototypes}
          hidden={previewing}
          slug={slug}
          cam={cam}
          view={size}
          playing={playingProto}
          onPlay={playProto}
          interactive={tool === 'select' && !spaceHeld}
          editable={editable && liveActive}
          selectedId={selectedProto}
          onSelect={selectProto}
          onCommit={onCommit}
          onToast={onToast}
          obstacles={boards}
          watch={protoWatch}
          onAnchors={onAnchors}
          handles={protoHandles}
          onAskFix={canComment ? onPrototypeError : undefined}
          onEditApp={onEditApp}
          onConnectApp={onConnectApp}
          onExport={onExportPrototype}
          appsSupported={appsSupported}
          onAppear={(p) => {
            if (p.id === revealPrototype) selectProto(p.id);
            if ((followAgent || p.id === revealPrototype) && fitted && !boardVisible(p, camRef.current, size.w, size.h)) glideTo(focusCamera(p, camRef.current, size.w, size.h));
          }}
        />
      )}
      {liveActive && doc && connIndex && <ConnectionLayer doc={doc} resolved={connIndex.resolved} stored={connIndex.stored} boardById={boardById} geo={edit.scene()} cam={cam} selection={selection} />}
      {liveActive
        ? [...edit.overlay, ...paths.overlay]
        : hRect && (
            <SelectionBox
              style={{ left: cam.x + hRect.x * cam.z, top: cam.y + hRect.y * cam.z, width: Math.max(1, hRect.w * cam.z), height: Math.max(1, hRect.h * cam.z) }}
              handles={false}
              label={`${Math.round(hRect.w)} × ${Math.round(hRect.h)}`}
            />
          )}


      {!preview && <SectionLayer boards={boards} cam={cam} />}
      {!preview && (presence || working.length > 0 || sweeps.size > 0) && <AgentLayer presence={presence ?? []} working={working} sweeps={sweeps} boardById={boardById} cam={cam} />}

      {/* Room peer cursors (collab story 5): separate from the agent layer (different event source). */}
      {!preview && peers && peers.length > 0 && <PeerLayer peers={peers} cam={cam} />}
      {chat && (
        <div className="cursor-chat canvas-overlay-ui" style={{ left: chat.x, top: chat.y }}>
          <input
            className="cursor-chat-input"
            aria-label="Cursor chat"
            placeholder="Say something"
            autoFocus
            maxLength={CHAT_MAX}
            value={chat.text}
            onChange={(e) => {
              const text = e.target.value;
              setChat((c) => (c ? { ...c, text } : c));
              onChatRef.current?.(text.trim() ? text : null);
            }}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Enter') closeChat(true);
              else if (e.key === 'Escape') closeChat(false);
            }}
            onBlur={() => closeChat(true)}
          />
        </div>
      )}

      {/* Comment pins (story 9.4): round avatar in the author's colour at the page point; resolved faded + check mark (panel toggle). */}
      {comments && !preview && (
        <div className="comment-layer">
          {shownThreads.map((t) => {
              const p = pinAt(t);
              // Pins are hidden while playing: they would cover the buttons to be clicked.
              return p.hidden || (t.prototype && t.prototype.id === playingProto) ? null : <CommentPin key={t.id} thread={t} x={cam.x + p.x * cam.z} y={cam.y + p.y * cam.z} selected={comments.openId === t.id} onClick={() => comments.onOpen(comments.openId === t.id ? undefined : t.id)} />;
            })}
        </div>
      )}
      {comments &&
        !preview &&
        (() => {
          const open = comments.openId !== undefined ? comments.threads.find((t) => t.id === comments.openId) : undefined;
          if (!open) return null;
          const p = pinAt(open);
          return (
            <CommentThreadCard
              thread={open}
              location={threadLocation(open, placeName)}
              x={cardPos(cam.x + p.x * cam.z, 0).x}
              y={cardPos(0, cam.y + p.y * cam.z).y}
              busy={comments.busy === true}
              fixAgents={comments.fixAgents}
              onReply={(text) => comments.onReply(open.id, text)}
              onResolve={(resolved) => comments.onResolve(open.id, resolved)}
              onDelete={() => comments.onDelete(open.id)}
              onRequestFix={(agent) => comments.onRequestFix(open.id, agent)}
              onCancelFix={() => comments.onCancelFix(open.id)}
              onCopyPrompt={() => comments.onCopyPrompt(open)}
              onClose={() => comments.onOpen(undefined)}
            />
          );
        })()}
      {comments && !preview && comments.draft && (
        <>
          <span className="comment-pin user draft" aria-hidden="true" style={{ left: cam.x + comments.draft.x * cam.z, top: cam.y + comments.draft.y * cam.z }} />
          <NewCommentCard
            location={comments.draft.nodeId !== undefined ? (edit.nodeGeo(comments.draft.nodeId)?.name ?? 'Node') : comments.draft.prototype ? (comments.draft.prototype.label ?? placeName(comments.draft.prototype.id) ?? 'Prototype') : 'Free point'}
            x={cardPos(cam.x + comments.draft.x * cam.z, 0).x}
            y={cardPos(0, cam.y + comments.draft.y * cam.z).y}
            busy={comments.busy === true}
            onSubmit={comments.onDraftSubmit}
            onClose={comments.onDraftCancel}
          />
        </>
      )}
      {/* First execute of a session (spec-progressive-live-build): the target board is not known yet, so the Generating label
          shows at document level (top centre of the canvas) instead of being guessed onto a board. */}
      {!preview &&
        pending?.map((p, i) => (
          <div key={`pending:${p.session}`} className={`agent-generating doc-pending ${p.color}`} role="status" title={p.action} style={{ top: 12 + i * 26 }}>
            {generatingText(p.label)}
          </div>
        ))}

      {draft && (
        <SelectionBox
          style={{
            left: cam.x + draft.box.x * cam.z,
            top: cam.y + draft.box.y * cam.z,
            width: Math.max(1, draft.box.w * cam.z),
            height: Math.max(1, draft.box.h * cam.z),
            ...(draft.kind === 'ellipse' ? { borderRadius: '50%' } : {}),
          }}
          handles={false}
          label={`${Math.max(1, Math.round(draft.box.w))} × ${Math.max(1, Math.round(draft.box.h))}`}
        />
      )}
      {stale !== undefined && (
        <div className="stale-pill" role="status">
          <Icon name="clock" size={13} />
          Last synced {stale}
        </div>
      )}
      {overlay}

      {shareBadge && !preview && (
        <div className="share-badge canvas-share-badge" role="status" title="Agents can read this selection with get_selection">
          <Icon name="radio" size={12} />
          <span>{shareBadge}</span>
        </div>
      )}

      {preview && <PreviewBanner preview={preview} />}

      {(leadingActions || !preview) && (
        <div className="canvas-actions">
          {leadingActions}
          {!preview && (
            <>
              {actions}
              {/* PNG/SVG export is rendered by lakard — not in the web client yet (Code export stays in the Design panel). */}
              {!isWebHost() && <ExportButton slug={slug} boards={boards} selectedBoardId={highlight?.boardId} onExportCode={onExportCode} />}
              {trailingActions}
            </>
          )}
        </div>
      )}

      <div className="view-controls canvas-overlay-ui" role="toolbar" aria-label="View controls">
        <button type="button" className={`tool${tool === 'select' ? ' active' : ''}`} aria-label="Select (V)" title="Select (V)" aria-pressed={tool === 'select'} onClick={() => setTool('select')}>
          <Icon name="pointer" />
        </button>
        <button type="button" className={`tool${tool === 'hand' ? ' active' : ''}`} aria-label="Hand (H)" title="Hand (H)" aria-pressed={tool === 'hand'} onClick={() => setTool('hand')}>
          <Icon name="hand" />
        </button>
        <span className="divider" />
        {INSERT_KINDS.map(({ kind, label }) => {
          const tip = `${label} (${shortcutLabel(kind)})`;
          return (
            <button
              key={kind}
              type="button"
              className={`tool${tool === kind ? ' active' : ''}`}
              aria-label={tip}
              title={canInsert ? tip : preview ? `${label}: not available while previewing a version` : `${label}: lakard is offline`}
              aria-pressed={tool === kind}
              disabled={!canInsert}
              onClick={() => setTool(tool === kind ? 'select' : kind)}
            >
              <Icon name={TOOL_ICON[kind]} />
            </button>
          );
        })}
        <button
          type="button"
          className={`tool${tool === 'pen' ? ' active' : ''}`}
          aria-label="Pen (P)"
          title={canPen ? 'Pen (P)' : preview ? 'Pen: not available while previewing a version' : !editable ? 'Pen: lakard is offline' : 'Pen: available once the canvas has rendered'}
          aria-pressed={tool === 'pen'}
          disabled={!canPen}
          onClick={() => setTool(tool === 'pen' ? 'select' : 'pen')}
        >
          <Icon name="penTool" />
        </button>
        <button
          type="button"
          className={`tool${tool === 'comment' ? ' active' : ''}`}
          aria-label="Comment (C)"
          title={canComment ? 'Comment (C)' : preview ? 'Comment: not available while previewing a version' : 'Comment: lakard is offline'}
          aria-pressed={tool === 'comment'}
          disabled={!canComment}
          onClick={() => setTool(tool === 'comment' ? 'select' : 'comment')}
        >
          <Icon name="messageCircle" />
        </button>
        <span className="divider" />
        <button type="button" className="tool zoom-btn" aria-label="Zoom out" title="Zoom out (-)" onClick={() => zoomAt(1 / 1.25, ...center())}>
          <Icon name="minus" />
        </button>
        <button
          type="button"
          className="zoom-level"
          title="Zoom options"
          aria-label={`Zoom ${Math.round(cam.z * 100)}%`}
          aria-haspopup="menu"
          aria-expanded={zoomMenuAt !== undefined}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            setZoomMenuAt((v) => (v ? undefined : { x: r.left, y: r.top - 8 }));
          }}
        >
          {Math.round(cam.z * 100)}%
          <Icon name="chevronDown" size={12} />
        </button>
        <button type="button" className="tool zoom-btn" aria-label="Zoom in" title="Zoom in (+)" onClick={() => zoomAt(1.25, ...center())}>
          <Icon name="plus" />
        </button>
        <button type="button" className="tool" aria-label="Fit" title="Fit (Shift+1)" onClick={fit}>
          <Icon name="fit" />
        </button>
        {(onUndo || onRedo) && (
          <>
            <span className="divider" />
            <button type="button" className="tool" aria-label="Undo" title={isMac ? 'Undo (⌘Z)' : 'Undo (Ctrl+Z)'} disabled={!canUndo} onClick={onUndo}>
              <Icon name="undo2" />
            </button>
            <button type="button" className="tool" aria-label="Redo" title={isMac ? 'Redo (⇧⌘Z)' : 'Redo (Ctrl+Shift+Z)'} disabled={!canRedo} onClick={onRedo}>
              <Icon name="redo2" />
            </button>
          </>
        )}
      </div>
      {zoomMenuAt && (
        // Menu inside a section: `canvas-overlay-ui` so its pointer does not start a canvas gesture.
        <div className="canvas-overlay-ui">
          <Menu x={zoomMenuAt.x} y={zoomMenuAt.y} up items={zoomItems} onClose={() => setZoomMenuAt(undefined)} />
        </div>
      )}
    </section>
  );
}

/** Version preview banner (design "Viewer — Desktop — History": Version Banner). */
function PreviewBanner({ preview }: { preview: CanvasPreview }) {
  return (
    <div className="version-banner canvas-overlay-ui" role="status">
      <Icon name={preview.error ? 'alert' : 'history'} size={14} className="version-banner-icon" />
      <span className="version-banner-text" title={preview.label}>
        {preview.error ? `Couldn't load this version: ${preview.error}` : preview.loading ? `${preview.label} · loading…` : preview.label}
      </span>
      <button type="button" className="btn small" onClick={preview.onBack}>
        Back to live
      </button>
      <button
        type="button"
        className="btn small primary"
        disabled={!preview.canRestore || preview.restoring || preview.loading || preview.error !== undefined}
        title={preview.canRestore ? undefined : 'No snapshot for this version'}
        onClick={preview.onRestore}
      >
        <Icon name="rotateCcw" size={13} /> {preview.restoring ? 'Restoring…' : 'Restore this version'}
      </button>
    </div>
  );
}
