// Canvas viewer: board di posisi x/y dokumen. Versi terkini = DOM hidup (editor-canvas story 3, AD-6): dokumen
// di-resolve sekali per objek dokumen (`resolveDocument`, AD-10), tiap board di-mount `mountBoard` ke shadow root
// (liveBoard.ts) dan diskalakan transform kamera; tanpa POST /screenshot. Pratinjau versi tetap PNG snapshot.
// Pan, zoom, Fit, seleksi, Export PNG (ExportPopover), dan tool sisip layer (aplikasi 4, di bawah). Di canvas live,
// seleksi banyak, marquee, geser, reorder, resize, dan Undo/Redo toolbar ada di canvasEdit.tsx (editor-canvas story 4).
// Mode pratinjau versi (History, aplikasi 3): board dari snapshot (POST revs/:rev/screenshot), banner
// "Previewing …" dengan Back to latest / Restore this version; Export dan outline agen disembunyikan.
// Tool edit (batch 4) wajib nonaktif selama `preview` ada.
// Pill ringkasan layout_check di kiri bawah sudah dihapus (spec-viewer-collapsible-panels): jumlah temuan tampil
// sebagai badge di tab Checks. Slot `leadingActions` (toggle sidebar kanan) tetap tampil di kanan atas saat pratinjau.
// Kehadiran agen (aplikasi 5, spec-agent-scan-build): per sesi Live garis tepi 1px putus-putus board lokasi, garis scan
// atas → bawah selama agen bekerja, garis build saat node baru masuk, outline "Just changed" sesudah execute, dan
// pointer agen yang meluncur di koordinat dokumen (pan/zoom tidak membuatnya tertinggal). Lapisan ini tidak menangkap pointer.
// Layer manual (aplikasi 4): tool sisip Frame (F), Rectangle (R), Ellipse (O), Text (T), Image (Shift+Ctrl/Cmd+K),
// Icon (I). Klik di board → `onInsert` dengan koordinat board; Frame di area kosong → koordinat halaman (board baru).
// Sesudah satu sisipan tool kembali ke Select. `editable` false (pratinjau versi, offline) → tool sisip nonaktif.
// Sentuh (aplikasi 9): dua jari = pinch-zoom di titik tengah + pan (sheet.ts `pinchCamera`); satu jari dengan tool
// Select/Hand = pan; tap (gerak ≤8px) = pilih/sisip seperti klik. Jari kedua dilepas → pan satu jari tanpa lompat.
// Paritas desain: state Waiting (kotak putus-putus + petunjuk `open_doc slug: …`), marker temuan layout_check
// (outline putus-putus + lingkaran di sudut kanan atas node/board), mode offline (board diredupkan + pill
// "Last synced …"), dan slot `overlay` untuk toast rollback / chip Follow dari Viewer. Jalur PNG (pratinjau versi,
// atau tanpa `doc`): PNG board lama tetap tampil sampai PNG rev baru selesai dimuat (tanpa kedip skeleton); jalur
// live: DOM lama tetap tampil sampai mount baru siap.
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type MutableRefObject, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { findBoard } from '@lakar/render';
import { findRoot, resolveDocument, type CodePrototype, type CommentPrototype, type DocOp, type Interaction, type InteractionTrigger, type LakarDocument, type ResolvedBoardNode, type ResolvedDocument } from '@lakar/schema';
import { boardFontDeps, boardIconDeps, boardKeyframeDeps, boardSignature, boardSource, getPlayMotion, liveScroller, loadBoardDeps, mountLive, playable, RenderDepsCache, setEditMotionSuppressed, setPlayMotion, stopLiveMotion, subscribePlayMotion } from './liveBoard';
import { BoardPlayTools, PLAY_HEIGHT, PLAY_TRIGGERS, PLAY_TOOLS_MIN, scrollsInside, useBoardPlay, type BoardPlay } from './boardPlay';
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

/** Board kanvas: `height` selalu angka (board `height:'hug'` = tinggi terukur, `hug: true`; boardHeight.ts). */
/**
 * Item kanvas: board, atau node bebas (v20; `free` = tipe node) yang memakai pipeline mount/geometri board tetapi
 * tanpa label/latar board, berukuran isinya (terukur, `onRootSize`), dan bukan target sisip.
 */
export type CanvasBoard = { id: string; name: string; x: number; y: number; width: number; height: number; hug?: true | undefined; section?: string | undefined; breakpoint?: { baseId: string } | undefined; free?: string | undefined };
export type CanvasView = { cam: Camera; w: number; h: number; cursor: Point | undefined };
export type Highlight = { boardId: string; bounds?: [number, number, number, number] };
/**
 * Permintaan Follow agent: geser kamera ke board ini (sekali per `nonce`). `rect` (relatif board) = wilayah node baru
 * execute itu (spec-progressive-live-build): kamera menuju seksi baru, bukan seluruh board.
 */
/** `agent` = Follow agent (geser berirama, spec-skeleton-live-build); tanpa itu = fokus pilihan pengguna (selalu ke board). */
export type Focus = { boardId: string; nonce: number; rect?: Rect; agent?: boolean };
/** Pratinjau versi lama: board dirender dari snapshot `rev`, kanvas baca-saja. */
export type CanvasPreview = {
  rev: number;
  label: string;
  /** Dokumen versi sedang dimuat (board yang tampil masih versi terkini). */
  loading?: boolean;
  /** Dokumen versi gagal dimuat. */
  error?: string;
  restoring?: boolean;
  /** Restore tersedia (versi lama bersnapshot). */
  canRestore: boolean;
  onBack: () => void;
  onRestore: () => void;
};
/** Titik sisip: dalam board (`boardId`, koordinat board) atau di halaman (tanpa board, koordinat halaman). */
/** Titik sisip (koordinat board, atau halaman tanpa `boardId`); `size` = ukuran hasil drag tool sisip. */
/** `ink` (alat Text): warna teks kontras terhadap latar yang tampil di titik sisip (latar gelap → putih). */
export type InsertPoint = ({ boardId: string; x: number; y: number; size?: InsertSize } | { boardId?: undefined; x: number; y: number; size?: InsertSize }) & { ink?: string };
type Tool = 'select' | 'hand' | 'pen' | 'comment' | InsertKind;
export type CanvasTool = Tool;
const isInsertTool = (t: Tool): t is InsertKind => t !== 'select' && t !== 'hand' && t !== 'pen' && t !== 'comment';
/** Tool sisip, Pen, atau komentar (kursor crosshair; kembali ke Select saat pratinjau/offline atau Escape). */
const isDrawTool = (t: Tool) => isInsertTool(t) || t === 'pen' || t === 'comment';
const TOOL_ICON: Record<InsertKind, IconName> = { frame: 'frame', rect: 'square', ellipse: 'circle', text: 'text', image: 'image', icon: 'shapes' };
const TOOL_KEYS: Record<string, InsertKind> = { f: 'frame', a: 'frame', r: 'rect', o: 'ellipse', t: 'text', i: 'icon' };
const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
/** Label shortcut untuk tooltip/menu (Image: Shift+Ctrl/⌘+K). */
export const shortcutLabel = (kind: InsertKind) => (kind === 'image' ? (isMac ? '⇧⌘K' : 'Ctrl Shift K') : (INSERT_KINDS.find((k) => k.kind === kind)?.key ?? ''));

const ZOOM_MIN = 0.05;
const ZOOM_MAX = 8;
const FIT_PAD = 56;
const clampZoom = (z: number) => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z));
/** Kepekaan zoom wheel per piksel deltaY efektif (1% per piksel). */
const WHEEL_ZOOM_SPEED = 0.01;
/** |deltaY| sampai nilai ini dipakai apa adanya: pinch trackpad dan scroll pelan tetap halus, mengikuti jari ±1:1. */
const WHEEL_ZOOM_LINEAR = 6;
/** Lebar kurva logaritmik di atas WHEEL_ZOOM_LINEAR: makin kecil, makin cepat kurva melandai. */
const WHEEL_ZOOM_CURVE = 3;
/** Batas atas |deltaY| efektif per event (±27%), supaya lonjakan delta tidak melompatkan zoom. */
const WHEEL_ZOOM_MAX_STEP = 24;

/**
 * deltaY efektif untuk zoom: linear sampai WHEEL_ZOOM_LINEAR, lalu tumbuh logaritmik (turunan tetap kontinu, tanpa
 * patahan). Scroll pelan → zoom pelan; scroll cepat → zoom lebih cepat tetapi makin landai. Contoh: 4 → 4 (4%),
 * 10 → 8,5 (9%), 20 → 11,2 (12%), notch mouse 100 → 16,4 (18%), 300 → 19,8 (22%).
 */
export const wheelZoomStep = (dy: number) => {
  const a = Math.abs(dy);
  const s = a <= WHEEL_ZOOM_LINEAR ? a : WHEEL_ZOOM_LINEAR + WHEEL_ZOOM_CURVE * Math.log1p((a - WHEEL_ZOOM_LINEAR) / WHEEL_ZOOM_CURVE);
  return Math.sign(dy) * Math.min(WHEEL_ZOOM_MAX_STEP, s);
};
/** Faktor zoom untuk satu event ctrl/⌘ + wheel (atau pinch); deltaY dalam piksel. */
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
  // Ruang atas ekstra untuk label nama board.
  const z = clampZoom(Math.min(1, (w - FIT_PAD * 2) / bw, (h - FIT_PAD * 2 - 24) / bh));
  return { z, x: (w - bw * z) / 2 - minX * z, y: (h - bh * z) / 2 - minY * z + 12 };
}

/** Board terlihat utuh di viewport dengan kamera `c`? */
function boardVisible(b: FitBox, c: Camera, w: number, h: number): boolean {
  const left = c.x + b.x * c.z;
  const top = c.y + b.y * c.z;
  return left >= 0 && top >= 18 && left + b.width * c.z <= w && top + b.height * c.z <= h;
}

/** Kamera yang memusatkan board `b`; zoom saat ini dipertahankan kecuali board tidak muat. */
function focusCamera(b: FitBox, c: Camera, w: number, h: number): Camera {
  const z = clampZoom(Math.min(c.z, (w - FIT_PAD * 2) / Math.max(1, b.width), (h - FIT_PAD * 2 - 24) / Math.max(1, b.height)));
  return { z, x: w / 2 - (b.x + b.width / 2) * z, y: h / 2 - (b.y + b.height / 2) * z + 12 };
}

const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
/** Mode outline: stylesheet sekali-pasang di shadow root host board; `on=false` menghapusnya. */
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
/** Durasi geser kamera Follow agent (desain bagian 04: 500ms). */
const FOLLOW_MS = 500;
/** Durasi luncur Agent Cursor (desain bagian 04, diperbarui spec-canvas-agent-effects: 180ms easeOutCubic). */
const GLIDE_MS = 180;
/** Durasi reveal/exit kursor (scale 0.5 ↔ 1 + opacity; CSS `agent-cursor-in/out`). */
const CURSOR_EXIT_MS = 180;

/**
 * Posisi (koordinat dokumen) yang meluncur ke (tx, ty) dalam `GLIDE_MS` easeOutCubic (= cubic-bezier(.33,1,.68,1));
 * reduced motion → lompat.
 * Posisi awal = target pertama (kursor yang baru tampil tidak meluncur dari mana pun).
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

/** Agent Cursor: hanya pointer berwarna sesi, tanpa tag (spec-agent-scan-build); nama dan aksi ada di panel Activity. */
function AgentCursor({ p, x, y, cam, exiting }: { p: AgentPresence; x: number; y: number; cam: Camera; exiting: boolean }) {
  const pos = useGlide(x, y);
  return (
    <div className={`agent-cursor ${p.color}${p.working ? ' working' : ''}${exiting ? ' exiting' : ''}`} style={{ transform: `translate(${cam.x + pos.x * cam.z}px, ${cam.y + pos.y * cam.z}px)` }}>
      {/* Badan kursor: reveal/exit scale 0.5 ↔ 1 dari ujung pointer (transform terpisah dari luncuran). */}
      <div className="agent-cursor-body">
        <svg className="agent-cursor-pointer" width="16" height="18" viewBox="0 0 16 18" aria-hidden="true">
          <path d="M1 1 L1 15 L5 11.5 L8 17 L10.5 15.8 L7.6 10.4 L13 10.4 Z" />
        </svg>
      </div>
    </div>
  );
}

/**
 * Kursor yang tampil termasuk yang baru hilang (animasi keluar `CURSOR_EXIT_MS`); timer membuangnya sesudah selesai.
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

/** Gaya kotak node (bounds relatif board) di layar. */
function nodeBox(b: CanvasBoard, r: Rect, cam: Camera) {
  // Radius dari tinggi node di satuan board (tidak berubah saat zoom).
  return { left: cam.x + (b.x + r[0]) * cam.z, top: cam.y + (b.y + r[1]) * cam.z, width: Math.max(1, r[2] * cam.z), height: Math.max(1, r[3] * cam.z), borderRadius: r[3] < 48 ? 4 : 8 };
}

/** Lapisan kehadiran agen: outline board, outline node (working / Just changed), dan kursor. */
/** Bingkai section (spec-section-groups): rounded rect + label di belakang board anggotanya; union bounds + padding
 * `SECTION_PAD` (gesture.ts, dipakai juga wilayah adopsi drop §D). */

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

/** Garis scan yang berulang selama agen bekerja; `height` (px board) menentukan lama putaran. */
const Scan = ({ height }: { height: number }) => <div className="agent-scan" style={{ animationDuration: `${scanMs(height)}ms` }} />;

/** Garis build yang sedang berjalan di sebuah board (satu per board; reveal baru menggantikan yang lama). */
type ActiveSweep = BuildSweep & { key: number };
/** Sisa pudar garis build sesudah sampai di bawah (CSS `agent-build-out`). */
const BUILD_OUT_MS = 160;

function AgentLayer({ presence, working, sweeps, boardById, cam }: { presence: readonly AgentPresence[]; working: readonly WorkingMark[]; sweeps: ReadonlyMap<string, ActiveSweep>; boardById: ReadonlyMap<string, CanvasBoard>; cam: Camera }) {
  const cursors = useExitingCursors(presence);
  return (
    <div className="agent-layer" aria-hidden="true">
      {working.map((m) => {
        const b = boardById.get(m.boardId);
        // Board yang sudah beroutline kehadiran sesi yang sama tidak diberi garis kedua.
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
        // Terang selama bekerja, termasuk jeda antar-call: board masih dibangun atau baru saja diubah (≤ 40 dtk).
        const active = p.working || p.building || working.some((m) => m.session === p.session && m.boardId === p.boardId);
        // Scan seluruh board saat board dibangun; edit di board jadi memindai node lokasi saja (di bawah).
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
              {/* Change Highlight Tag (desain u43MYm): node baru pertama → "Added · nama". */}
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

/** Indeks id → node untuk dokumen (tersimpan/ter-resolve): board dan turunannya termasuk isi slot instance. */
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
 * Garis koneksi prototipe (spec-prototype-mode): bezier + panah dari node ber-interaksi `navigate` (geometri live,
 * kotak board untuk interaksi level board) ke board target di halaman ini. Interaksi instance tersimpan dicocokkan
 * lewat segmen pertama alamat komposit; target halaman lain/dihapus tidak digambar. Chip label tampil saat node
 * sumber terpilih. Flag flow (titik masuk Present) ditempel di atas label board.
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
    // Interaksi instance tersimpan digambar tepat satu kali, pada GeoNode akar instance (id polos `I`);
    // keturunan `I/…` tidak mengulang panah yang sama (akar tetap tercapai saat hit-test menaiki parent).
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
      // Tepi sumber/tujuan mengikuti sumbu dominan; panah menunjuk masuk board target.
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
/** Peer room lain yang tampil di canvas (collab story 5): kursor koordinat dokumen + label nama. */
export type CanvasPeer = {
  peerId: string;
  name: string;
  kind: 'human' | 'agent';
  color: string;
  cursor?: { x: number; y: number } | null;
  /** Node yang dipilih peer (outline warna peer + tag nama, ala Figma). */
  selection?: readonly string[];
  /** Cursor chat peer (gelembung di bawah kursornya). */
  chat?: string;
  /** Node yang sedang diedit peer (lock sync server): outline tebal + tag "editing"; tetap tampil dari halaman lain. */
  locks?: readonly string[];
};

/** Kursor peer room: pointer + tag nama warna peer; posisi meluncur (`useGlide`) seperti kursor agen. */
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

/** Lapisan kehadiran peer room (collab story 5): kursor berlabel per peer; peer tanpa kursor tidak tampil. */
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
  /** Node bebas: ukuran PNG (skala 1 = px CSS) menjadi kotak item kanvas. */
  onRootSize?: ((id: string, width: number, height: number) => void) | undefined;
  /** Board `height:'hug'`: tinggi PNG (skala 1 = px CSS) menjadi tinggi board. */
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
    // PNG sebelumnya tetap tampil sampai yang baru tiba; hanya error lama yang dibuang.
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

/** Deps render (font + glyph) bersama semua board live, di-cache per kunci (liveBoard.ts). */
const liveDeps = new RenderDepsCache((keys) => api.renderDeps(keys));

/** Hasil `resolveDocument` dokumen terkini (AD-10), atau pesan error. */
type LiveDoc = { ok: true; doc: ResolvedDocument } | { ok: false; error: string };

/**
 * Board sebagai DOM hidup (AD-6): `mountBoard` ke shadow root host berukuran natural, diskalakan `transform` kamera.
 * Mount ulang hanya bila isi board ter-resolve berubah (tanda tangan); DOM lama tetap tampil sampai yang baru siap.
 * Deps gagal diambil (offline) → board tetap di-mount, lalu dicoba lagi saat koneksi pulih (otomatis
 * atau tombol Retry, `useRetry`).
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
}: {
  live: LiveDoc;
  board: CanvasBoard;
  /** Node bebas (v20): ukuran isi terukur (lebar, tinggi) — menjadi kotak item kanvas. */
  onRootSize?: ((id: string, width: number, height: number) => void) | undefined;
  zoom: number;
  /** Warna agen yang sedang mengerjakan board ini (label Generating): kerangka `[Skeleton]` memakai warna itu. */
  generating?: AgentColor | undefined;
  /** Set while the board plays; a new value starts it over. */
  play?: number | undefined;
  /** Mount selesai (geometri seleksi/gestur diukur ulang). */
  onMounted?: ((boardId: string, host: HTMLDivElement, rev: number) => void) | undefined;
  /** Board `height:'hug'`: tinggi isi terukur (setiap mount dan setiap ukuran host berubah). */
  onHugHeight?: ((boardId: string, height: number) => void) | undefined;
}) {
  const host = useRef<HTMLDivElement>(null);
  const onHugHeightRef = useRef(onHugHeight);
  onHugHeightRef.current = onHugHeight;
  const [state, setState] = useState<{ mounted?: boolean; error?: string; partial?: boolean }>({});
  const [attempt, setAttempt] = useState(0);
  useRetry(() => state.partial && setAttempt((a) => a + 1));
  // Koneksi pulih tanpa tombol Retry: deps yang gagal dicoba lagi.
  const offline = useOffline();
  useEffect(() => {
    if (!offline && state.partial) setAttempt((a) => a + 1);
  }, [offline]);
  // Board atau node bebas (v20): akar halaman ber-id ini.
  const resolved = live.ok ? (findBoard(live.doc, board.id) ?? (findRoot(live.doc, board.id)?.root as ResolvedBoardNode | undefined)) : undefined;
  // Resolve gagal: pesan error ikut tanda tangan supaya error baru menggantikan yang lama.
  const signature = useMemo(() => (live.ok ? boardSignature(resolved, boardKeyframeDeps(resolved, live.doc.keyframes), boardIconDeps(resolved, live.doc.icons), boardFontDeps(resolved, live.doc.fonts)) : `error:${live.error}`), [live, resolved]);
  const liveRef = useRef(live);
  liveRef.current = live;
  const onMountedRef = useRef(onMounted);
  onMountedRef.current = onMounted;
  /** Placeholder skeleton pada mount sebelumnya (pudar sekali saat diisi di tempat; kosong saat dokumen dibuka). */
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
    // Node bebas: penelusur deps/skeleton berbasis board memakai pembungkus semu satu anak.
    const target = root.type === 'board' ? root : ({ type: 'board', id: root.id, name: root.name, x: 0, y: 0, width: 0, height: 'hug', children: [root] } as unknown as ResolvedBoardNode);
    let current = true;
    (async () => {
      const deps = await loadBoardDeps(el.ownerDocument, liveDeps, target, cur.doc.fonts);
      if (!current) return;
      mountLive(el, cur.doc, board.id, deps, play === undefined ? {} : { animationMode: 'present', scrolls: true });
      if (play !== undefined) {
        // Focus makes the arrow keys and the space bar scroll the board.
        const page = liveScroller(el);
        if (page) page.tabIndex = -1;
        page?.focus({ preventScroll: true });
        setState({ mounted: true, ...(deps.complete ? {} : { partial: true }) });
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
    };
    // Hanya isi board (tanda tangan) yang memicu mount; objek dokumen baru dengan board sama tidak.
  }, [signature, board.id, attempt, play]);
  // Kerangka memakai warna agen dan tebal garis layar selama Generating (variabel CSS diwarisi shadow root).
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
  // Node bebas: host berukuran isi; lebar+tinggi dilaporkan setelah mount dan setiap kali berubah.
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
  // Board hug: host bertinggi auto (isi shadow root); tingginya dilaporkan setelah mount dan setiap kali berubah.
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
        style={{ width: board.free ? undefined : board.width, height: play !== undefined ? Math.min(PLAY_HEIGHT, board.height) : board.hug || board.free ? undefined : board.height, transform: `scale(${zoom})`, visibility: state.mounted && !state.error ? 'visible' : 'hidden' }}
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
  /** Halaman yang ditampilkan: prototype kode (`doc.codePrototypes`) disaring dengannya. */
  pageId?: string | undefined;
  /** Commit yang membuat node (Pen tool, epic paste-vektor story 5): id node baru, undefined bila gagal. */
  onCommitCreate?: ((ops: DocOp[], description: string) => Promise<string | undefined>) | undefined;
  /** Layer yang disorot dari baris panel Layers (hover, paritas Figma): outline hover di canvas. */
  layerHover?: string | undefined;
  /** File dari OS di-drop ke kanvas (paritas Figma: gambar jadi layer) di titik halaman `at`. */
  onDropFiles?: ((files: File[], at: { x: number; y: number }) => void) | undefined;
  /** Teks yang baru disisip alat Text: edit inline dimulai begitu node ter-mount (kursor langsung aktif, paritas Figma). */
  editText?: string | undefined;
  /** Edit inline `editText` sudah dimulai (Viewer membersihkan permintaannya). */
  onEditTextStarted?: (() => void) | undefined;
  /** Warna latar kanvas halaman (v20 `page.background`, panel Page); tanpa = latar bawaan tema. */
  background?: string | undefined;
  /** Commit Alt+drag duplikat (op `duplicate` ber-ref `dup0`…): salinan dipilih; rev commit, undefined bila gagal. */
  onCommitDuplicate?: ((ops: DocOp[], description: string) => Promise<number | undefined>) | undefined;
  /** Mode edit titik path berubah: data grup Point panel Design (undefined = tidak sedang mengedit). */
  onPathEdit?: ((p: PathEditPanel | undefined) => void) | undefined;
  /** Label "Pasted · nama" node hasil paste HTML (desain rkIyP). */
  pastedTag?: { id: string; label: string } | undefined;
  /** Info komponen dokumen tersimpan (epic komponen story 4): penanda master/instance dan tag di canvas live. */
  components?: ComponentInfo | undefined;
  /** Kartu Assets dilepas di canvas: id master dan titik halaman (koordinat dokumen). */
  onDropComponent?: (componentId: string, at: Point) => void;
  /** Diisi Canvas: pohon geometri halaman untuk aksi edit (story 6). */
  sceneRef?: MutableRefObject<(() => GeoNode[]) | null>;
  /** Diisi Canvas: kamera, ukuran viewport, dan kursor dalam koordinat halaman (paste viewport/kursor). */
  viewRef?: MutableRefObject<(() => CanvasView) | null>;
  /** Geometri `sceneRef` berubah (board di-mount ulang): pemanggil menghitung ulang ketersediaan aksi. */
  onSceneChange?: () => void;
  /** Klik kanan di canvas live: target dipilih seperti klik (`ids` = seleksi menu); pemanggil membuka menu di (x, y). */
  onContextMenu?: (x: number, y: number, ids: string[]) => void;
  /** Node terpilih (urutan pilih; terakhir = primer). Seleksi canvas live dan Layers memakai state yang sama. */
  selection?: readonly string[];
  /** Seleksi baru dari klik/Shift-klik/marquee di canvas live. */
  onSelectIds?: (ids: string[]) => void;
  /** Commit satu gestur (geser/reorder/resize/teks) lewat route ops: rev commit, atau undefined bila gagal (pratinjau dipulihkan). */
  onCommit?: (ops: DocOp[], description: string) => Promise<number | undefined>;
  /** Label badge "Selection shared with agents" di kiri atas (story 3); undefined = tidak tampil. */
  shareBadge?: string | undefined;
  /** Tombol tambahan di kiri Export (kanan atas kanvas), mis. Theme (epic token-tema story 3). */
  actions?: ReactNode;
  /** Tombol paling kiri grup kanan atas yang tetap tampil saat pratinjau versi (toggle sidebar kanan). */
  leadingActions?: ReactNode;
  /** Tombol paling kanan grup kanan atas, sesudah Export (mis. Share ala Figma); disembunyikan saat pratinjau. */
  trailingActions?: ReactNode;
  canUndo?: boolean;
  canRedo?: boolean;
  onUndo?: () => void;
  onRedo?: () => void;
  /** Dokumen tersimpan terkini: board versi terkini di-mount sebagai DOM hidup dari `resolveDocument(doc)`. */
  doc?: LakarDocument | undefined;
  /** lakard offline: teks "Last synced …" dan board diredupkan. */
  stale?: string | undefined;
  /** Elemen tambahan di atas kanvas (toast rollback, chip Follow). */
  overlay?: ReactNode;
  /** Kamera tersimpan (pindah tab, viewState.ts): dipakai saat mount, tanpa auto-fit. */
  camera?: Camera | undefined;
  /** Kamera berubah: disimpan pemanggil per halaman. */
  onCamera?: (c: Camera) => void;
  slug: string;
  rev: number;
  /** Rev terakhir board berubah (default `rev`): board yang tidak tersentuh tidak dirender ulang. */
  boardRevs?: Readonly<Record<string, number>>;
  boards: CanvasBoard[];
  /** Tinggi terukur board `height:'hug'` (DOM live atau PNG). */
  onHugHeight?: ((boardId: string, height: number) => void) | undefined;
  /** Node bebas (v20): ukuran isi terukur per item (`free`). */
  onRootSize?: ((id: string, width: number, height: number) => void) | undefined;
  /** Kehadiran agen per sesi Live (disembunyikan saat pratinjau versi). */
  presence?: readonly AgentPresence[];
  /** Penanda working berbasis mutasi agen (spec-agent-working-indicator). */
  working?: readonly WorkingMark[];
  /** Peer room lain (collab story 5): kursor berlabel di canvas; kosong/undefined = lapisan peer disembunyikan. */
  peers?: readonly CanvasPeer[];
  /** Kursor lokal bergerak/keluar canvas (koordinat dokumen): pemanggil meneruskannya sebagai presence room ber-throttle. */
  onCursor?: ((at: { x: number; y: number } | undefined) => void) | undefined;
  /** Follow peer: kamera terus membingkai area dokumen yang dilihat peer (berubah → kamera ikut, tanpa animasi). */
  followView?: ViewRect | undefined;
  /** Pengguna sendiri menggerakkan kamera (wheel, pan, zoom, klik canvas): pemanggil menghentikan Follow. */
  onUserCamera?: (() => void) | undefined;
  /** Area dokumen yang tampil berubah (presence `view` untuk peer yang mengikuti kita). */
  onView?: ((v: ViewRect) => void) | undefined;
  /** Cursor chat (`/`): teks yang sedang diketik (null = ditutup). Undefined = fitur mati (bukan room). */
  onChat?: ((text: string | null, done?: boolean) => void) | undefined;
  /** Sesi yang menjalankan execute pertamanya (board belum diketahui): label Generating tingkat dokumen. */
  pending?: readonly PendingAgent[];
  /** Rencana fade-in node baru dari execute agen (`fadePlans`, spec-canvas-agent-effects). */
  fades?: readonly FadePlan[];
  /** Naik setiap stream aktivitas tersambung ulang; rencana fade pada render itu hanya dicatat (tanpa efek). */
  fadeEpoch?: number;
  focus?: Focus | undefined;
  onFocused?: (nonce: number) => void;
  highlight: Highlight | undefined;
  onSelect: (id: string | undefined) => void;
  /** Dialog Export code untuk board (popover Export, epic kode story 5). */
  onExportCode?: ((boardId: string) => void) | undefined;
  /** Pratinjau versi lama (History); `undefined` = versi terkini. */
  preview?: CanvasPreview | undefined;
  /** Tool sisip aktif (bukan pratinjau, daemon online). */
  editable?: boolean;
  /** Klik dengan tool sisip: board di bawah kursor (koordinat board) atau halaman (hanya Frame). */
  onInsert?: (kind: InsertKind, at: InsertPoint) => void;
  /** Tool aktif berubah (Viewer menampilkan panel preset Frame di sidebar kanan selama tool Frame aktif). */
  onToolChange?: ((tool: CanvasTool) => void) | undefined;
  /** Permintaan komentar dari luar (klik kanan → Add comment): tool Comment + komposer di titik layar (x, y); `n` unik per permintaan. */
  commentRequest?: { x: number; y: number; n: number } | undefined;
  /** Berubah → keluar dari mode komentar (panel Comments ditutup dari luar, mis. tombol × atau Esc). */
  exitComment?: number | undefined;
  /** Diisi Canvas: pengganti tool dari luar (Viewer mengembalikan ke Select sesudah preset Frame dipilih). */
  toolRef?: MutableRefObject<((tool: CanvasTool) => void) | undefined> | undefined;
  /** Toast dari canvas (hapus ukuran kustom strip Frame: "Removed <nama>" + Undo). */
  onToast?: ((toast: ToastState) => void) | undefined;
  /** Pin komentar + popover thread/draft di halaman ini (story 9.4); `undefined` = disembunyikan. */
  comments?: CanvasComments | undefined;
  /** Klik dengan tool komentar: titik halaman + layer di bawah kursor (`nodeId`, untuk pin di layer). */
  onCommentAt?: ((at: { x: number; y: number; nodeId?: string; prototype?: CommentPrototype }) => void) | undefined;
  /** Minta agen memperbaiki error prototype lewat komentar; tidak ada = prototype hanya menawarkan salin prompt. */
  onPrototypeError?: ((p: CodePrototype, message: string, path?: string) => void) | undefined;
  /** Ganti alamat aplikasi berjalan (spec-app-preview). */
  onEditApp?: ((p: CodePrototype) => void) | undefined;
  /** Buka petunjuk memasang skrip sambungan di aplikasi berjalan. */
  onConnectApp?: ((p: CodePrototype) => void) | undefined;
  /** Buka dialog ekspor komponen React untuk prototype kode. */
  onExportPrototype?: ((p: CodePrototype) => void) | undefined;
  /** `false` = lakard tidak berjalan di komputer pengguna (workspace cloud): aplikasi berjalan tidak dimuat. */
  appsSupported?: boolean | undefined;
  /** Prototype yang baru ditambahkan pengguna: dipilih dan didekati kamera begitu muncul. */
  revealPrototype?: string | undefined;
  /** Mode outline (Figma Ctrl/⌘+Shift+O): garis tepi tiap layer di dalam shadow root board. */
  outline?: boolean;
  /** Follow agent aktif: kamera ikut ke prototype kode yang baru dibuat. */
  followAgent?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  // Sekali per objek dokumen (bukan per frame kamera); error resolve tampil di setiap board.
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
  // Prototype kode halaman ini (spec-code-prototype); pratinjau versi tidak menjalankannya.
  const prototypes = useMemo(() => (doc?.codePrototypes ?? []).filter((p) => p.pageId === pageId), [doc, pageId]);
  const previewing = preview !== undefined;
  useEffect(() => {
    if (previewing) setPlayingProto(undefined);
  }, [previewing]);
  /** Board playing in place (one at a time), and the boards it was reached from, for `back` interactions. */
  const [playing, setPlaying] = useState<BoardPlay | undefined>(undefined);
  const playTrail = useRef<string[]>([]);
  const [playingProto, setPlayingProto] = useState<string | undefined>(undefined);
  const [selectedProto, setSelectedProto] = useState<string | undefined>(undefined);
  /** Kotak tampil prototype dan elemen yang dikomentari di dalamnya, dilaporkan `PrototypeLayer`. */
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
  // Simpan hanya sesudah auto-fit (kamera awal 0,0,1 bukan pilihan pengguna).
  useEffect(() => {
    if (fitted) onCameraRef.current?.(cam);
  }, [cam, fitted]);
  const [tool, setTool] = useState<Tool>('select');
  // Cursor chat (Figma `/`): input kecil mengikuti kursor; teks disiarkan live lewat presence room.
  const [chat, setChat] = useState<{ x: number; y: number; text: string } | undefined>(undefined);
  /** Posisi pointer terakhir di canvas (piksel relatif canvas) — titik buka cursor chat. */
  const lastPointer = useRef<{ x: number; y: number } | undefined>(undefined);
  const onChatRef = useRef(onChat);
  onChatRef.current = onChat;
  const closeChat = useCallback((send: boolean) => {
    setChat((c) => {
      // Enter/blur: pesan tetap tampil sebentar di peer (pemanggil yang menghapus); Esc: langsung hilang.
      if (c) onChatRef.current?.(send && c.text.trim() ? c.text : null, true);
      return undefined;
    });
  }, []);
  // Bukan room lagi (leave/putus): input ditutup.
  useEffect(() => {
    if (!onChat) setChat(undefined);
  }, [onChat]);
  // Tool aktif dilaporkan ke Viewer (panel preset Frame di sidebar kanan, paritas Figma); Viewer bisa mengembalikan
  // tool lewat `toolRef` (mis. sesudah preset dipilih → Select).
  const onToolChangeRef = useRef(onToolChange);
  onToolChangeRef.current = onToolChange;
  useEffect(() => onToolChangeRef.current?.(tool), [tool]);
  if (toolRef) toolRef.current = setTool;
  const canInsert = editable && !preview && onInsert !== undefined;
  // Tool komentar (story 9.4): aktif bersama tool sisip; klik di canvas membuka draft komentar baru.
  const canComment = editable && !preview && onCommentAt !== undefined;
  // Pratinjau/offline: tool gambar yang aktif kembali ke Select (komentar menilai `canComment` sendiri).
  useEffect(() => {
    setTool((t) => (t === 'comment' ? (!canComment ? 'select' : t) : isDrawTool(t) && !canInsert ? 'select' : t));
  }, [canInsert, canComment]);
  const [spaceHeld, setSpaceHeld] = useState(false);
  /** Alt ditahan: mode ukur jarak Alt+hover (desain bagian 11 "Measure distance", GSpGv). */
  const [altHeld, setAltHeld] = useState(false);
  /** Jangkar menu zoom (indikator zoom `.view-controls`, desain "Zoom menu" pSUKZ). */
  const [zoomMenuAt, setZoomMenuAt] = useState<{ x: number; y: number } | undefined>(undefined);
  /** Toggle animasi layer sesi ini saja (spec-animation); tidak disimpan ke dokumen/localStorage. */
  const playMotion = useSyncExternalStore(subscribePlayMotion, getPlayMotion, getPlayMotion);
  // Seleksi + gestur editor di canvas live (canvasEdit.tsx); jalur PNG (pratinjau versi) memakai klik board lama.
  const liveActive = live?.ok === true && !preview;
  const selectIds = useCallback((ids: string[]) => (onSelectIds ? onSelectIds(ids) : onSelect(ids[ids.length - 1])), [onSelectIds, onSelect]);
  // Pen tool dan edit titik path (pathTools.tsx, epic paste-vektor story 5). Geometri/elemen live dibaca lewat hook
  // edit (dipanggil sesudahnya), jadi diakses lewat ref.
  const editRef = useRef<{ nodeGeo: (id: string) => GeoNode | undefined; liveEl: (id: string) => HTMLElement | undefined } | null>(null);
  const canPen = canInsert && liveActive && onCommitCreate !== undefined;
  const paths = usePathTools({
    section: ref,
    cam,
    doc: live?.ok ? live.doc : undefined,
    boards,
    penActive: tool === 'pen' && canPen,
    canEdit: editable && !preview && liveActive && tool === 'select' && onCommit !== undefined,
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
  // Indeks interaksi (spec-prototype-mode): node ter-resolve untuk isi instance + node tersimpan (instance sendiri).
  const connIndex = useMemo(() => {
    if (!doc || live?.ok !== true) return undefined;
    return { resolved: nodeIndex(live.doc), stored: nodeIndex(doc) };
  }, [doc, live]);
  // Fade-in node baru dari agen (spec-canvas-agent-effects): rencana masuk antrean (hanya execute yang selesai sesudah
  // canvas dibuka), lalu diputar saat board di-mount dari rev yang memuatnya. Host board terakhir diingat untuk rencana
  // yang tiba sesudah mount.
  const fadeQueue = useRef<FadeQueue | null>(null);
  fadeQueue.current ??= new FadeQueue(Date.now());
  const mountedHosts = useRef(new Map<string, { host: HTMLDivElement; rev: number }>());
  const editMountedRef = useRef(edit.onMounted);
  editMountedRef.current = edit.onMounted;
  // Beberapa execute yang termuat sekaligus digabung menjadi satu reveal (urutan dokumen); reveal yang masih berjalan
  // di board itu diselesaikan dulu (spec-progressive-live-build).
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
  // Mode outline (Ctrl/⌘+Shift+O): stylesheet kecil disisipkan ke shadow root tiap board — hanya garis tepi
  // [data-lakar-id] (warna isi diredupkan supaya bentuk terbaca). Aktif juga untuk board yang baru di-mount.
  const outlineRef = useRef(outline === true);
  outlineRef.current = outline === true;
  useEffect(() => {
    for (const { host } of mountedHosts.current.values()) applyOutline(host, outline === true);
  }, [outline]);
  // Stream tersambung ulang (`hello` membangun ulang Activity): rencana di snapshot dianggap lama, tidak diputar.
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
  /** Seleksi terkini untuk listener keyboard (Escape keluar dari isi instance). */
  const selectionRef = useRef(selection);
  selectionRef.current = selection;
  /** State komentar terkini untuk listener keyboard (Escape menutup draft/popover). */
  const commentsRef = useRef(comments);
  commentsRef.current = comments;
  const cancelEdit = edit.cancel;
  if (sceneRef) sceneRef.current = edit.scene;
  const onSceneChangeRef = useRef(onSceneChange);
  onSceneChangeRef.current = onSceneChange;
  useEffect(() => onSceneChangeRef.current?.(), [edit.sceneKey]);
  /** Enter dengan satu teks terpilih → edit inline (nilai render terakhir untuk listener keyboard). */
  const enterText = useRef<() => boolean>(() => false);
  // Teks baru dari alat Text: dicoba tiap render sampai node live ter-mount, lalu Viewer membersihkan permintaannya.
  useEffect(() => {
    if (editText && edit.startTextEdit(editText)) onEditTextStarted?.();
  });
  enterText.current = () => selection.length === 1 && (edit.startTextEdit(selection[0]!) || paths.enter(selection[0]!));
  const [panning, setPanning] = useState(false);
  /** Satu pointer: `pan` = gerak menggeser kamera, `tap` = lepas tanpa gerak memilih/menyisip. */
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
    /** Sampul prototype yang ditekan (sentuh): tap memainkannya, gerak tetap menggeser kamera. */
    proto?: string;
    /** Pointer terakhir + modifier (drag tool sisip): Space menggeser shape, Shift/Alt ditekan tanpa gerak ikut berlaku. */
    last?: { clientX: number; clientY: number; shiftKey: boolean; altKey: boolean };
  } | null>(null);
  const spaceRef = useRef(false);
  spaceRef.current = spaceHeld;
  /** Kotak pratinjau drag tool sisip (Frame/Rectangle/Ellipse), koordinat halaman. */
  const [draft, setDraft] = useState<{ kind: InsertKind; box: DrawBox } | null>(null);
  useEffect(() => setDraft(null), [tool]);
  // Shift/Alt ditekan/dilepas tanpa menggerakkan pointer saat menggambar: pratinjau langsung mengikuti modifier.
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
  /** Pointer sentuh aktif (koordinat client) dan pinch dua jari yang sedang berjalan. */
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
  /** Saat terakhir pengguna menggerakkan kamera (wheel, zoom, pointer): Follow agen yang masih menunggu dibatalkan. */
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
    // Tepi kiri kanvas bergeser (sidebar kiri dilipat/dibuka, spec-viewer-collapsible-panels): pan kamera digeser
    // sebesar selisihnya sehingga board tetap diam di layar. Kanvas hanya di-resize sekali per toggle.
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
  // Board pertama muncul (0 → >0, mis. setelah dokumen dimuat ulang): fit ulang.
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

  /** Luncurkan kamera ke `to` (500ms ease-out; reduced motion → langsung). */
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
  // Prototype: satu yang jalan per canvas. Terpilih/jalan yang sudah dihapus dilepas; memilih layer melepas prototype.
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
  const startPlaying = (id: string) => {
    playTrail.current = [];
    setPlayingProto(undefined);
    setTool('select');
    setPlaying({ id, run: 1 });
  };

  // Follow agent: geser ke board yang berubah bila belum terlihat utuh (500ms ease-out; reduced motion → langsung).
  // Dengan `rect` (node baru execute): geser ke seksi baru itu bila belum terlihat utuh (spec-progressive-live-build).
  // Banyak execute kecil (spec-skeleton-live-build): blok di seksi yang sudah cukup terlihat tidak menggeser kamera,
  // execute tanpa node baru tidak melompat ke board yang sudah tampak, dan geseran berjarak ≥ FOLLOW_SETTLE_MS (target
  // yang tiba di antaranya digabung: yang terbaru menang).
  const lastPanAt = useRef<number | undefined>(undefined);
  /** Fokus agen yang sedang menunggu jeda Follow: nonce + saat mulai menunggu. */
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
    // Pengguna menggerakkan kamera selama Follow agen menunggu: target itu dibuang (kamera milik pengguna).
    const w = waiting.current;
    if (paced && w && w.nonce === focus.nonce && userCamAt.current > w.since) {
      waiting.current = undefined;
      onFocused?.(focus.nonce);
      return;
    }
    // Reduced motion: lompat (tanpa animasi) tetapi berirama sama (desain faoGf token agent.follow "jump cut, same pacing").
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

  // Follow peer room: kamera membingkai area yang dilihat peer. Pesan presence datang ~20 Hz, jadi kamera
  // diset langsung (tanpa animasi); perubahan sub-piksel diabaikan supaya tidak memicu render tiap pesan.
  useEffect(() => {
    if (!followView || !fitted || size.w <= 0 || size.h <= 0) return;
    const to = followCam(followView, size.w, size.h, clampZoom);
    if (sameCam(camRef.current, to)) return;
    stopAnim();
    setCam(to);
  }, [followView, fitted, size, stopAnim]);
  // Area tampil kita → presence `view` (peer yang mengikuti kita). Pemanggil yang men-throttle.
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

  /** Zoom ke nilai `z` dengan pusat viewport tetap (menu zoom dan Shift+0, desain "Zoom menu" pSUKZ). */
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

  /** Zoom to selection (Shift+2 / item menu): kamera membingkai union box seleksi; zoom > 1 diizinkan (beda dari Fit). */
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
   * N / Shift+N (Figma): frame level atas berikutnya/sebelumnya (board dan frame bebas, urutan dokumen) dipilih lalu
   * dibingkai kamera. Acuan = akar halaman dari seleksi primer; tanpa seleksi mulai dari frame pertama/terakhir.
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

  // Wheel: ctrl/⌘ (atau pinch) = zoom di kursor, selain itu pan. Listener non-pasif supaya halaman tidak ikut zoom.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      // Panel melayang yang bisa di-scroll (Theme): wheel men-scroll panel, bukan kamera.
      // Ctrl/⌘ + wheel (pinch) tetap ditahan agar halaman tidak ikut zoom.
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
      // deltaMode: 0 piksel, 1 baris (Firefox), 2 halaman.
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
      // Target asli di dalam shadow root (teks yang diedit inline), bukan host hasil retarget.
      const t = e.composedPath()[0] ?? e.target;
      if (!(t instanceof HTMLElement)) return false;
      return t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement || t.isContentEditable || t.closest('[role="treeitem"]') !== null;
    };
    const down = (e: KeyboardEvent) => {
      // Dialog atau menu terbuka: shortcut kanvas tidak berlaku.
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
      // Alt ditahan = mode ukur jarak (desain GSpGv); preventDefault supaya fokus tidak ke menu browser.
      if (e.key === 'Alt') {
        e.preventDefault();
        setAltHeld(true);
        return;
      }
      // Ctrl/⌘ + =/− = zoom keyboard (menu zoom desain pSUKZ), tanpa Alt. Shift tetap diterima di '='
      // karena Ctrl+Shift+= (menghasilkan '+') adalah zoom-in di browser.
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
      // ⇧H / ⇧V = flip (Viewer, paritas Figma), bukan ganti tool.
      else if ((e.key === 'h' || e.key === 'H') && !e.shiftKey) setTool('hand');
      else if (insertKey && !e.shiftKey) {
        if (canInsert) setTool(insertKey);
      } else if ((e.key === 'p' || e.key === 'P') && !e.shiftKey) {
        if (canPen) setTool('pen');
      } else if ((e.key === 'c' || e.key === 'C') && !e.shiftKey) {
        if (canComment) setTool('comment');
      }
      else if (e.key === 'Enter' && !e.shiftKey) {
        // Satu teks terpilih → edit inline; preventDefault supaya Enter tidak masuk ke teks yang baru difokus.
        // Tombol/tautan yang fokus tetap memakai Enter-nya sendiri.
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
        // Gestur berjalan: hanya dibatalkan (seleksi tetap).
        if (cancelEdit()) return;
        // Draft/popover komentar terbuka: tutup dulu (tool dan seleksi tidak disentuh).
        const cs = commentsRef.current;
        if (cs?.draft !== undefined) {
          cs.onDraftCancel();
          return;
        }
        if (cs?.openId !== undefined) {
          cs.onOpen(undefined);
          return;
        }
        setTool((t) => (isDrawTool(t) ? 'select' : t));
        // Isi instance terpilih (alamat komposit, desain dQRib "Esc to exit instance"): naik ke instance terluar.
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
    nodeIds: () => playingIds,
    lookup: interactionsOf,
    onInteraction: (i) => {
      if (!playing) return;
      if (i.action.kind === 'openLink') {
        window.open(i.action.url, '_blank', 'noopener');
        return;
      }
      const target = i.action.kind === 'navigate' ? i.action.boardId : playTrail.current.pop();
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
    // Di dalam teks yang sedang diedit inline: caret/seleksi bawaan, bukan gestur kanvas.
    if (e.nativeEvent.composedPath().some((n) => n instanceof HTMLElement && n.isContentEditable)) return;
    const touch = e.pointerType === 'touch';
    if (e.button !== 0 && e.button !== 1) return;
    takeOver();
    e.currentTarget.setPointerCapture(e.pointerId);
    if (touch) {
      touches.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (touches.current.size === 2) {
        // Jari kedua: mulai pinch dari kamera sekarang; tap jari pertama batal.
        const [[ia, a], [ib, b]] = [...touches.current] as [[number, Point], [number, Point]];
        const r = e.currentTarget.getBoundingClientRect();
        pinch.current = { ids: [ia, ib], a0: a, b0: b, cam: camRef.current, left: r.left, top: r.top };
        drag.current = null;
        setPanning(true);
        return;
      }
      if (touches.current.size > 2) return;
    }
    // Sentuh: satu jari menggeser di Select/Hand; tap tetap memilih (Select) atau menyisip (tool sisip).
    const { pan, tap, slop } = pointerIntent({ touch, tool, spaceHeld, button: e.button });
    // Pen tool (mouse/pen pointer): titik path baru; edit titik path mendahului seleksi biasa.
    if (!touch && tool === 'pen' && canPen && !pan && e.button === 0 && paths.pen.onPointerDown(e)) return;
    if (!touch && tool === 'select' && !pan && e.button === 0 && paths.editingId && paths.edit.onPointerDown(e)) return;
    // Mouse/pen dengan tool Select di canvas live: seleksi, marquee, dan gestur edit (sentuh tidak pernah ke sini).
    if (!touch && tool === 'select' && !pan && e.button === 0 && edit.onPointerDown(e)) return;
    const boardEl = (e.target as HTMLElement).closest<HTMLElement>('[data-board]');
    const proto = (e.target as HTMLElement).closest<HTMLElement>('[data-prototype-cover]')?.dataset.prototypeCover;
    drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, cam: camRef.current, moved: false, pan, tap, slop, target: boardEl?.dataset.board, ...(proto ? { proto } : {}) };
    if (pan && !touch) setPanning(true);
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    cursorClient.current = { x: e.clientX, y: e.clientY };
    // Presence room (collab story 5): koordinat dokumen kursor (rumus sama dengan `insertAt`); pemanggil ber-throttle.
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
      // Langsung ke ref: jari kedua bisa lepas sebelum render, handoff pan memakai kamera ini.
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
    // Tool sisip: tekan lalu drag langsung membentuk shape (tanpa klik dulu); pratinjau kotak + ukuran.
    if (!d.pan && d.tap && d.moved && isInsertTool(tool) && SIZED_INSERT_KINDS.has(tool)) {
      // Tahan Space sambil menggambar (Figma): seluruh shape ikut pointer — titik tekan bergeser sebesar gerakannya.
      if (spaceRef.current && d.last) {
        d.x += e.clientX - d.last.clientX;
        d.y += e.clientY - d.last.clientY;
      }
      d.last = { clientX: e.clientX, clientY: e.clientY, shiftKey: e.shiftKey, altKey: e.altKey };
      setDraft({ kind: tool, box: dragBox(d, e) });
    }
  };
  /** Titik client → koordinat halaman (rumus sama dengan `insertAt`). */
  const pageAt = (clientX: number, clientY: number): Point => {
    const r = ref.current?.getBoundingClientRect();
    const c = camRef.current;
    return { x: (clientX - (r?.left ?? 0) - c.x) / c.z, y: (clientY - (r?.top ?? 0) - c.y) / c.z };
  };
  /** Kotak drag tool sisip dari titik tekan ke pointer sekarang: Shift = 1:1, Alt = dari tengah. */
  const dragBox = (d: { x: number; y: number }, e: { clientX: number; clientY: number; shiftKey: boolean; altKey: boolean }) =>
    drawBox(pageAt(d.x, d.y), pageAt(e.clientX, e.clientY), { square: e.shiftKey, center: e.altKey });
  /** Pointer sentuh lepas: pinch berakhir → jari tersisa lanjut menggeser dari posisinya sekarang (tanpa lompat). */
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
    // Drag tool sisip: Frame/Rectangle/Ellipse memakai kotak hasil drag; Text/Image/Icon disisip di titik tekan.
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
  /** Klik tool sisip di (clientX, clientY): koordinat board = (clientX − kiri kanvas − cam.x)/z − board.x. */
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
    // Kanvas kosong (paritas Figma): Frame → board baru; tipe lain → node bebas di halaman (v20).
    else onInsert?.(kind, { x: Math.round(px), y: Math.round(py), ...inked });
    setTool('select');
  };
  /** Drag tool sisip: kotak `box` (koordinat halaman) → node berukuran itu di board titik tekan, atau board baru (Frame). */
  const insertBox = (kind: InsertKind, box: DrawBox, boardId: string | undefined) => {
    if (!canInsert) return;
    const b = boardId ? boards.find((x) => x.id === boardId) : undefined;
    const size = { width: box.w, height: box.h };
    const r = ref.current?.getBoundingClientRect();
    const ink = kind === 'text' && ref.current && r ? inkAt(ref.current, r.left + cam.x + (box.x + 2) * cam.z, r.top + cam.y + (box.y + 2) * cam.z) : undefined;
    const inked = ink ? { ink } : {};
    if (b) onInsert?.(kind, { boardId: b.id, x: Math.round(box.x - b.x), y: Math.round(box.y - b.y), size, ...inked });
    // Kanvas kosong: Frame → board seukuran drag; tipe lain → node bebas seukuran drag (v20).
    else onInsert?.(kind, { x: Math.round(box.x), y: Math.round(box.y), size, ...inked });
    setTool('select');
  };
  /** Klik tool komentar di (clientX, clientY): titik halaman + layer tersimpan di bawah kursor untuk pin nodeId. */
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
    // Layer terdalam dengan id tersimpan (isi instance = alamat komposit `/`, bukan nodeId sah); board
    // sendiri tidak dihitung — klik di ruang kosong board membuat titik bebas di koordinat klik.
    const path = liveActive ? hitPath(edit.scene(), { x: px, y: py }) : [];
    const node = [...path].reverse().find((n) => n.type !== 'board' && !n.id.includes('/'));
    onCommentAt?.({ x: px, y: py, ...(node ? { nodeId: node.id } : {}) });
    // Mode komentar tetap aktif sesudah menaruh komentar (paritas Figma); keluar lewat V, Escape, atau tool lain.
  };
  const commentAtRef = useRef(commentAt);
  commentAtRef.current = commentAt;
  useEffect(() => {
    if (!commentRequest || !canComment) return;
    setTool('comment');
    commentAtRef.current(commentRequest.x, commentRequest.y);
    // Hanya permintaan baru (`n`) yang memicu; perubahan canComment tidak mengulang permintaan lama.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [commentRequest?.n]);
  useEffect(() => {
    if (exitComment === undefined) return;
    setTool((t) => (t === 'comment' ? 'select' : t));
  }, [exitComment]);
  /** Gestur dibatalkan (mis. sistem mengambil alih pointer): jari pinch → jari tersisa lanjut menggeser; selain itu bersihkan tanpa memilih. */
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
  // Menu zoom (desain pSUKZ): lima perintah dengan label shortcut; "Zoom to selection" nonaktif tanpa seleksi.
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
  /** Rev snapshot yang dirender board: hanya setelah dokumen versi itu termuat (board-nya milik versi itu). */
  const previewRev = preview && !preview.loading && !preview.error ? preview.rev : undefined;

  // Popover komentar (280px × maks 320px + offset 14/18) dijaga tetap di dalam viewport canvas.
  /** Pin thread (koordinat halaman); `hidden` = elemennya ter-scroll keluar layar prototype, atau aplikasinya di halaman lain. */
  const pinAt = (t: CommentThread): { x: number; y: number; hidden: boolean } => {
    if (!t.prototype) return { ...pinPoint(t, (id) => edit.nodeGeo(id)?.box), hidden: false };
    const p = prototypes.find((c) => c.id === t.prototype!.id);
    const a = p && anchors[p.id];
    // Halaman aplikasi tidak diketahui: titik saat komentar dibuat (skrip belum dipasang), atau sembunyi (pindah ke halaman lain).
    if (!p || (t.prototype.path !== undefined && a?.path === undefined)) return { x: t.x, y: t.y, hidden: a?.away === true };
    return prototypePin(t.prototype, a?.box ?? p, a?.rects, a?.path);
  };
  const placeName = (id: string) => edit.nodeGeo(id)?.name ?? prototypes.find((p) => p.id === id)?.name;
  const shownThreads = comments && !preview ? comments.threads.filter((t) => t.status === 'open' || comments.showResolved) : [];
  const protoWatch: Record<string, string[]> = {};
  for (const t of shownThreads) if (t.prototype?.selector !== undefined) (protoWatch[t.prototype.id] ??= []).push(t.prototype.selector);
  // Thread prototype dibuka dari panel: kamera ke prototype, lalu halamannya di-scroll ke elemen begitu posisinya dikenal.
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
    // `pinAt` dihitung ulang tiap render dari dependensi yang sama.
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
      // Klik di luar prototype yang terpilih melepasnya (capture: sebelum layer mana pun menghentikan event).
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
        // Ctrl+klik kiri di macOS memicu contextmenu; di kanvas Ctrl+klik = pilih layer terdalam (paritas Figma
        // "Ctrl/⌘+klik"), jadi menu tidak dibuka dan seleksi diurus gestur pointer.
        if (e.ctrlKey && e.button === 0) {
          e.preventDefault();
          return;
        }
        if (!onContextMenu) return;
        e.preventDefault();
        // Pratinjau versi (jalur PNG): menu dengan seleksi saat ini, item nonaktif (Viewer: tidak editable).
        const ids = liveActive ? edit.contextSelect(e.clientX, e.clientY) : [...selection];
        if (ids.length) onContextMenu(e.clientX, e.clientY, ids);
      }}
      // Kartu komponen dari Assets (desain C2xbUQ "Drag a component onto the canvas"): hanya canvas live yang bisa diedit.
      onDragOver={(e) => {
        // File dari OS (gambar): kanvas menerima drop; tanpa ini browser membuka file di tab.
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
        // Board yang sedang digeser/di-resize (atau menunggu mount rev baru): kotak pratinjau.
        const ob = edit.boardBox(b.id);
        const bw = ob?.w ?? b.width;
        const play = playing?.id === b.id ? playing : undefined;
        const bh = play ? Math.min(PLAY_HEIGHT, b.height) : (ob?.h ?? b.height);
        const left = cam.x + (ob?.x ?? b.x) * cam.z;
        const top = cam.y + (ob?.y ?? b.y) * cam.z;
        const selected = highlight?.boardId === b.id && !highlight.bounds;
        // Board baru ditulis agen (story 3, desain iVbC4): label berganti tag "Just changed · Agen" selama 1.5 dtk.
        // Board yang sedang dikerjakan agen (spec-canvas-agent-effects): label board berganti "✦ Generating · nama".
        const genBy = preview ? undefined : generating.get(b.id);
        const changedBy = preview || genBy ? undefined : presence?.find((p) => p.changedKey && p.changedBoards.includes(b.id));
        // Node bebas (v20): tanpa label/latar board dan bukan target sisip (tanpa `data-board`).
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
                <BoardLive live={live} board={b} zoom={cam.z} onMounted={onBoardMounted} onHugHeight={onHugHeight} generating={genBy?.color} play={play?.run} />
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

      {/* Kursor peer room (collab story 5): terpisah dari lapisan agen (sumber event berbeda). */}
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

      {/* Pin komentar (story 9.4): avatar bulat warna penulis di titik halaman; resolved pudar + centang (toggle panel). */}
      {comments && !preview && (
        <div className="comment-layer">
          {shownThreads.map((t) => {
              const p = pinAt(t);
              // Selama dimainkan pin disembunyikan: ia menutupi tombol yang mau diklik.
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
      {/* Execute pertama sesi (spec-progressive-live-build): board tujuan belum diketahui, jadi label Generating
          tampil di tingkat dokumen (atas tengah canvas), bukan ditebak pada board. */}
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
              {/* Export PNG/SVG dirender lakard — belum ada di web client (Code export tetap lewat panel Design). */}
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
        // Menu di dalam section: `canvas-overlay-ui` supaya pointer-nya tidak memulai gestur kanvas.
        <div className="canvas-overlay-ui">
          <Menu x={zoomMenuAt.x} y={zoomMenuAt.y} up items={zoomItems} onClose={() => setZoomMenuAt(undefined)} />
        </div>
      )}
    </section>
  );
}

/** Banner pratinjau versi (desain "Viewer — Desktop — History": Version Banner). */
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
