// Viewer (desain bagian 03): Layers kiri dari JSON dokumen, canvas PNG per board, panel kanan
// Activity/Inspect/Checks/History. Seleksi dari layer, board, atau temuan check disorot di canvas. Stream
// aktivitas (`/viewer/events`) memuat ulang dokumen dan PNG board tersentuh saat rev berubah.
// History (aplikasi 3): klik entri → pratinjau versi lama (snapshot) di kanvas baca-saja dengan banner; Restore
// (dari banner atau entri) meminta konfirmasi lalu meng-commit versi itu sebagai rev baru.
// Layer manual (aplikasi 4): tool sisip di kanvas dan menu "+" di header Layers menjalankan `execute` dari sesi
// viewer dengan kode codegen.ts. Sesudahnya dokumen dimuat ulang (event sesi viewer tidak dipancarkan daemon) dan
// node baru dipilih. Gagal → toast, dokumen tidak berubah.
// Aksi edit (editor-canvas story 6): hapus, group/ungroup, duplikat, urutan z, align/distribute, nudge, dan pilih
// semua lewat shortcut, menu konteks (canvas + Layers), dan panel Design; satu permintaan route ops per aksi dengan
// undo/redo dari op invers per jendela (editActions.ts, EditMenu.tsx).
// Komponen (epic komponen story 4, desain bagian 08): Create component/Detach (menu konteks + shortcut), daftar komponen
// di Assets (+ sisip, drag ke canvas), ikon master/instance di Layers (pohon dari dokumen ter-resolve sehingga isi
// instance beralamat komposit bisa dipilih), dan panel Design untuk instance/isi instance (override + Reset), semuanya
// lewat route ops dengan undo per jendela (componentModel.ts).
// Kehadiran agen (aplikasi 5): `agentPresence` (presence.ts) dari stream → kursor + outline di Canvas dan state
// baris Layers (agent / created / changed); disembunyikan saat pratinjau versi.
// Kelola halaman (aplikasi 8): section Pages (PagesPanel.tsx) menambah/rename/mengurutkan/menghapus halaman lewat
// route `/viewer/docs/:slug/pages…`. Halaman aktif dilacak per ID; board baru dari viewer masuk ke halaman aktif.
// Responsif (aplikasi 9): tablet (≤1100px) → panel kiri jadi laci di atas kanvas (tombol "Layers" + scrim); mobile
// (<768px) → top bar viewer (back, nama file + halaman yang membuka laci, History) dan panel kanan jadi bottom sheet
// (BottomSheet.tsx). Di desktop elemen tambahan disembunyikan CSS; hanya state tata letak yang ditambah di sini.
// Sidebar yang bisa dilipat (spec-viewer-collapsible-panels): tombol di kanvas (kiri atas; kanan atas sebelum
// Theme/Export), Ctrl/⌘+\ = keduanya, Ctrl/⌘+Alt+[ / ] = satu sisi; state dan gerak di SidebarToggle.tsx.
// Paritas desain: header file (nama + chevron menu file, keterangan "Updated … by …" dari History), tab
// Layers/Assets, toast rollback saat execute agen gagal, pill "Last synced …" saat offline, chip "Following agent"
// di mobile, dan bagian "Parent layout" di Inspect (properti induk dari dokumen).
// Sinkron antar jendela: stream dibagi lewat `activityHub`; layer manual dari jendela lain (`change` `edit`) memuat
// ulang dokumen, dan dokumen yang diarsip/dihapus di jendela lain menampilkan pesan dengan jalan kembali ke
// Dashboard/Archive (`requestCloseTab`), bukan 404 mentah. Rename di jendela lain ditangani App (tab ikut pindah).
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { COMMENT_TEXT_MAX, resolveDocument, type CodePrototype, type CommentPrototype, type DocOp, type LakarDocument } from '@lakar/schema';
import {
  COMPONENT_DRAG_TYPE,
  componentInfo,
  componentTarget,
  dropTarget,
  effectiveNode,
  instanceNode,
  instanceRootOf,
  instancesText,
  instanceTarget,
  inSlotContent,
  isComposite,
  overrideSummary,
  resetAllOps,
  type ComponentInfo,
  type InsertTargetResult,
} from './componentModel';
import type { ComponentPanel } from './DesignPanel';
import { instanceModel, masterModel, slotFrameInfo } from './componentProps';
import type { ComponentEdit } from './ComponentPropsPanel';
import { pickInstances, pickText, selectionMasters, swapCandidates, swapOps, swappableInstances } from './componentSwap';
import { SwapPicker, type SwapAnchor } from './SwapPicker';
import { createActionQueue } from './componentQueue';
import { indexGeo, toggleSelection, type GeoNode, type Point } from './gesture';
import {
  actionState,
  EDIT_ACTIONS,
  enterChildId,
  nudgeNodes,
  nudgeOps,
  parentIdOf,
  planAction,
  resizeOps,
  rotateOps,
  selectAllIds,
  selectInverseIds,
  selectSimilarIds,
  nextSectionName,
  selectionAfter,
  shortcutAction,
  siblingIdOf,
  swapFillOps,
  textStyleOps,
  topMost,
  viewShortcut,
  type EditAction,
  type EditPlan,
  type StyledNode,
} from './editActions';
import { ACTION_META, EditMenu } from './EditMenu';
import { QuickActions, type QuickItem } from './QuickActions';
import { useDocName, useDocTeam } from './docNames';
import { DRAFTS_NAME, fileErrorText, memberOf, presentHash, slugify } from './files';
import { EMPTY_STACKS, recordCommit, settleStep, takeStep, type UndoStacks } from './undoHistory';
import { attachSelectionReporter } from './selectionSync';
import { lastAgentLabel, pruneSelection, shareBadgeText, undoSkippedFor } from './liveChanges';
import { UndoSkippedToast, type UndoSkipped } from './UndoSkippedToast';
import { PasteToast, type PasteToastState } from './PasteToast';
import { canUndoPaste, canvasPasteTarget, clipboardPaste, envelopeIds, isLakarPropsJson, rasterImages, fontsForNodes, iconsForNodes, keyframesForNodes, lakarEnvelope, lakarHasBoards, lakarPropsEnvelope, pasteTarget, pickPaste, silentPaste, type PasteDrop } from './paste';
import { CaptureDialog } from './CaptureDialog';
import { ImportUrlDialog } from './ImportUrlDialog';
import { importToastTitle } from './importUrl';
import { activityHub, editChange, goneReason, harnessLabel, revChange, sessionsForSlug, slugAppeared, whoOf, type StreamEvent } from './activity';
import { ActivityPanel } from './ActivityPanel';
import { BottomSheet, MOBILE_QUERY } from './BottomSheet';
import { SidebarToggle, useSidebars } from './SidebarToggle';
import { sidebarShortcut } from './sidebars';
import { draggableLayer, dropZone, layerDropOps, type LayerDropZone } from './layerDrag';
import { AddLayerButton, ImportButton, Toast, type ToastState } from './AddLayer';
import { IconPicker } from './IconPicker';
import { api, ApiError, errorText, OfflineError, type FontFamily, type HistoryEntry, type ImportUrlBody, type InspectResult } from './api';
import { Canvas, type CanvasPeer, type CanvasTool, type CanvasPreview, type CanvasView, type Focus, type Highlight, type InsertPoint } from './Canvas';
import { repaintAssets } from './liveBoard';
import { peerViews, ROOM_PREFIX, unsharedText, useRoomPeers, type PeerView } from './rooms';
import { followersOf, followersText, layerPeers, lockConflict, lockedText, lockOwners, onPage, parsePresence, spotlightPeer, type LayerPeer, type LockOwner, type PeerPresence, type ViewRect } from './collab';
import type { PathEditPanel } from './pathTools';
import { measuredBoards, withHeight } from './boardHeight';
import { nextLayerName, layerNamer, renameEnvelope } from './layerNames';
import { FramePresetsPanel } from './FramePresetsPanel';
import { failureText, imageBox, imageFileProblem, insertFreeAt, insertImageInto, insertBoardAt, insertBoardPlaced, insertIntoBoard, canvasInsertTarget, menuInsertTarget, type BoardPreset, type InsertExtra, type InsertKind, type InsertTarget } from './codegen';
import { resolvePageIndex } from './pages';
import { PagesPanel } from './PagesPanel';
import { PrototypePanel } from './PrototypePanel';
import { groupTopLevel, indexDocument, relativeTime, sectionKey, type NodeInfo, type TopLevel, type TreeNode } from './format';
import { HistoryPanel, timeOf } from './HistoryPanel';
import { canRestore, fileMeta, previewLabel } from './history';
import { FileMenu } from './FileMenu';
import { useNow, useOffline, useRetry } from './hooks';
import { Icon, LayerIcon } from './icons';
import { layerIconName } from './layerIcons';
import { Modal } from './NewFileDialog';
import { ShortcutsModal } from './ShortcutsModal';
import { DesignPanel } from './DesignPanel';
import { CodeExportDialog } from './CodeExportDialog';
import { PrototypeExportDialog } from './PrototypeExportDialog';
import type { CodegenTarget } from './codeExport';
import { ShareDialog } from './ShareDialog';
import { CollabShareDialog, REOPEN_SHARE_KEY, type LinkAccess, type SharePerson, type ShareTab } from './CollabShareDialog';
import { isWebHost } from './host';
import { ImportCssDialog, ImportDtcgDialog } from './TokensCss';
import { importedTokensLabel } from './cssImport';
import { GridTrackOverlay } from './GridTracks';
import { effectiveMode } from './themeModel';
import { parentLayoutOf, type DesignTarget } from './designModel';
import { liveElement, measureLiveSize } from './liveGeometry';
import { copyText } from './Connections';
import { realFontNames, tidyCss } from './copyCss';
import { agentPresence, fadePlans, followRect, layerMarks, pendingAgents, type LayerMarkInfo } from './presence';
import { nextWorkingExpiry, workingMarks } from './agentWorking';
import { sheetForTab, type SheetState } from './sheet';
import { requestCloseTab } from './tabs';
import { getCamera, getViewState, saveCamera, saveViewState, type PanelTab } from './viewState';
import { createPrototypePrompt, duplicateSpot, prototypeAssetsArrived } from './CodePrototypeLayer';
import { allowApp, appName, AppPreviewDialog, ConnectAppDialog } from './AppPreview';
import { useCloudWorkspace } from './cloudWorkspace';
import { newId } from './newId';
import { CommentsPanel, fixPromptText, type CanvasComments } from './comments';
import type { CommentThread } from './api';

/** Interval minimum siaran presence room (collab story 5): kursor+seleksi ≈ 20 Hz dengan trailing send. */
const PRESENCE_THROTTLE_MS = 50;
/** `detailCode` daemon untuk ops yang ditolak karena node sedang di-lock peer room (NODE_LOCKED_DETAIL di room-client). */
const NODE_LOCKED = 'NODE_LOCKED';
const isNodeLocked = (e: unknown): boolean => e instanceof ApiError && e.code === 'CONFLICT' && e.extra.detailCode === NODE_LOCKED;
/** Lama cursor chat tetap tampil di peer sesudah Enter. */
const CHAT_LINGER_MS = 4000;
/** Maks. chip peer di topbar sebelum sisanya digulung menjadi "+N". */
const PEER_CHIPS_MAX = 3;
/** Inisial nama peer (maks. 2 huruf) untuk chip topbar. */
function peerInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return (parts.length > 1 ? parts[0]![0]! + parts[1]![0]! : (parts[0] ?? '?').slice(0, 2)).toUpperCase();
}

/**
 * Daftar semua peer room (klik "+N"): inisial warna peer, nama, halaman tempat peer berada, penanda "Following you",
 * dan tombol Follow. Escape atau klik di luar menutupnya.
 */
function PeerList({
  peers,
  presence,
  pages,
  pageId,
  followers,
  following,
  onFollow,
  onClose,
}: {
  peers: readonly PeerView[];
  presence: ReadonlyMap<string, PeerPresence>;
  pages: readonly { id: string; name: string }[];
  pageId: string | undefined;
  followers: readonly PeerView[];
  following: string | undefined;
  onFollow: (peerId: string) => void;
  onClose: () => void;
}) {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    const down = (e: PointerEvent) => {
      const t = e.target as Element | null;
      // Tombol "+N" sendiri men-toggle; klik di luar popover dan tombol itu menutup. Chip dirender di topbar
      // (mobile) dan pojok canvas (desktop), jadi popover bisa ada dua: klik di salah satunya bukan "di luar".
      if (t && !t.closest('.peer-list, .peer-chip.more')) onCloseRef.current();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      onCloseRef.current();
    };
    document.addEventListener('pointerdown', down, true);
    window.addEventListener('keydown', key, true);
    return () => {
      document.removeEventListener('pointerdown', down, true);
      window.removeEventListener('keydown', key, true);
    };
  }, []);
  const followerIds = new Set(followers.map((p) => p.peerId));
  return (
    <div className="peer-list" role="dialog" aria-label="People in this room">
      <div className="peer-list-head">{peers.length === 1 ? '1 other person here' : `${peers.length} other people here`}</div>
      <ul>
        {peers.map((p) => {
          const pr = presence.get(p.peerId) ?? {};
          const page = pr.page !== undefined && pr.page !== pageId ? pages.find((x) => x.id === pr.page)?.name : undefined;
          const on = following === p.peerId;
          return (
            <li key={p.peerId} className="peer-list-row">
              <span className={`peer-chip ${p.kind} ${p.color}`} aria-hidden="true">
                {peerInitials(p.name)}
              </span>
              <span className="peer-list-text">
                <span className="peer-list-name">
                  {p.name}
                  {p.kind === 'agent' && <span className="peer-list-badge">Agent</span>}
                </span>
                <span className="peer-list-meta">
                  {page ? `On ${page}` : 'On this page'}
                  {followerIds.has(p.peerId) && ' · Following you'}
                </span>
              </span>
              <button type="button" className={`peer-list-follow${on ? ' on' : ''}`} aria-pressed={on} onClick={() => onFollow(p.peerId)}>
                {on ? 'Stop following' : 'Follow'}
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

const FOLLOW_KEY = 'lakar.viewer.followAgent';
function readFollow(): boolean {
  try {
    return localStorage.getItem(FOLLOW_KEY) !== 'off';
  } catch {
    return true;
  }
}
function writeFollow(v: boolean) {
  try {
    localStorage.setItem(FOLLOW_KEY, v ? 'on' : 'off');
  } catch {
    // penyimpanan tidak tersedia
  }
}

/** Preferensi "Show resolved" panel/pin komentar; dibagi semua dokumen di jendela ini. */
const SHOW_RESOLVED_KEY = 'lakar.viewer.showResolvedComments';
function readShowResolved(): boolean {
  try {
    return localStorage.getItem(SHOW_RESOLVED_KEY) === '1';
  } catch {
    return false;
  }
}
function writeShowResolved(v: boolean) {
  try {
    localStorage.setItem(SHOW_RESOLVED_KEY, v ? '1' : '0');
  } catch {
    // penyimpanan tidak tersedia
  }
}

/** Media query tata letak tablet (laci Layers); sama dengan app.css. */
const DRAWER_QUERY = '(max-width: 1100px)';

type Tab = PanelTab;
const TABS: { id: Tab; label: string }[] = [
  { id: 'activity', label: 'Activity' },
  { id: 'design', label: 'Design' },
  { id: 'prototype', label: 'Prototype' },
  { id: 'history', label: 'Version history' },
  { id: 'comments', label: 'Comments' },
];
/**
 * Tab panel kanan (paritas Figma): Design | Prototype. Activity, Version history, dan Comments dibuka dari menu panah
 * judul file / tombol C dan menjadi panel fokus: hanya tab itu yang tampil (Design/Prototype disembunyikan), tutup
 * lewat × atau Esc.
 */
const MENU_PANELS: ReadonlySet<Tab> = new Set(['activity', 'history', 'comments']);
const panelTabs = (active: Tab) => (MENU_PANELS.has(active) ? TABS.filter((t) => t.id === active) : TABS.filter((t) => !MENU_PANELS.has(t.id)));


/**
 * Fokus di kolom ketik (input, textarea, select, contentEditable): Delete/Backspace milik kolom itu. Event dari
 * shadow root (teks yang diedit inline di board live) dicek pada target aslinya (`composedPath()[0]`).
 */
const typingTarget = (e: Event) => {
  const t = e.composedPath()[0] ?? e.target;
  return t instanceof HTMLElement && (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement || t.isContentEditable);
};

const NO_ACTIONS = Object.fromEntries(EDIT_ACTIONS.map((a) => [a, false])) as Record<EditAction, boolean>;

/** Pesan Restore gagal; CONFLICT = versi usang (ada perubahan lebih baru) atau versi terkini. */
const restoreErrorText = (e: unknown) =>
  e instanceof ApiError && e.code === 'CONFLICT' ? `Newer changes arrived since you opened this version. Check History and try again. (${e.message})` : errorText(e);

type Loaded<T> = { state: 'loading' } | { state: 'ok'; value: T } | { state: 'error'; message: string; notFound?: boolean; corrupt?: boolean };

type RawNode = Record<string, unknown> & { id: string; name: string; type: string; children?: RawNode[] };

/** Node mentah dokumen berdasarkan id (untuk properti induk di Inspect), termasuk isi slot instance (AD-12). */
function findNode(doc: LakarDocument, id: string): RawNode | undefined {
  const walk = (nodes: readonly RawNode[]): RawNode | undefined => {
    for (const n of nodes) {
      if (n.id === id) return n;
      const hit = walk(n.children ?? []);
      if (hit) return hit;
      if (n.type === 'instance' && n.slots) {
        for (const list of Object.values(n.slots as Record<string, RawNode[]>)) {
          const s = walk(list ?? []);
          if (s) return s;
        }
      }
    }
    return undefined;
  };
  for (const p of doc.pages) {
    const hit = walk(p.children as unknown as RawNode[]);
    if (hit) return hit;
  }
  return undefined;
}

/** `resolveDocument` (AD-10) sebagai dokumen mentah; gagal → undefined (pemanggil memakai dokumen tersimpan). */
function tryResolve(doc: LakarDocument): LakarDocument | undefined {
  try {
    return resolveDocument(doc) as unknown as LakarDocument;
  } catch {
    return undefined;
  }
}

/**
 * Kotak node relatif board dari geometri canvas live (isi instance tidak bisa diukur lewat /inspect): highlight node,
 * bukan board, sehingga board tidak tampil terpilih.
 */
function sceneBounds(scene: readonly GeoNode[], id: string, boards: readonly { id: string; x: number; y: number }[]): [number, number, number, number] | undefined {
  const idx = indexGeo(scene);
  const n = idx.get(id);
  if (!n) return undefined;
  let root: GeoNode | undefined = n;
  while (root?.parentId) root = idx.get(root.parentId);
  const b = boards.find((x) => x.id === root?.id);
  return b ? [n.box.x - b.x, n.box.y - b.y, n.box.w, n.box.h] : undefined;
}

/** Info komponen node primer untuk header/grup Instance panel Design. */
function panelInfo(
  info: ComponentInfo,
  id: string,
  index: ReadonlyMap<string, NodeInfo>,
  doc: LakarDocument,
  act: { goTo: (id: string) => void; swap: (ids: string[], anchor: HTMLElement) => void; selectInstances: (ids: string[]) => void; detach: (id: string, name: string) => void; resetAll: (id: string, name: string) => void; select: (address: string) => void },
): ComponentPanel | undefined {
  const masterOf = (instanceId: string) => info.masterById.get(info.instances.get(instanceId)?.componentId as string);
  if (isComposite(id)) {
    const root = instanceRootOf(id);
    return { kind: 'inside', instanceName: index.get(root)?.name ?? info.stored.get(root)?.name ?? root, masterName: masterOf(root)?.name ?? 'Component' };
  }
  const kind = info.kinds.get(id);
  if (kind === 'master') return { kind: 'master', instances: info.masterById.get(id)?.instances.length ?? 0, model: masterModel(doc, id), onSelectInstances: () => act.selectInstances([id]) };
  if (kind !== 'instance') {
    // Frame di dalam master (story 5): grup Slot.
    const sf = slotFrameInfo(doc, info, id);
    return sf ? { kind: 'slotFrame', frameId: id, ...sf } : undefined;
  }
  const inst = info.instances.get(id)!;
  const master = masterOf(id);
  const model = instanceModel(doc, info, id);
  return {
    props: model ? { model, masters: info.masters, doc, info, onSelect: act.select } : undefined,
    kind: 'instance',
    masterName: master?.name ?? 'Missing component',
    overrides: overrideSummary(inst, (key) => effectiveNode(doc, `${id}/${key}`)?.name),
    onGoToMaster: () => master && act.goTo(master.id),
    onSwap: (anchor) => act.swap([id], anchor),
    onSelectInstances: () => act.selectInstances([id]),
    onDetach: () => act.detach(id, inst.name),
    onResetAll: () => act.resetAll(id, inst.name),
  };
}

/** Node rect dengan fill gambar: ikon Image di Layers/Assets (desain "Visual"). */
const isImageNode = (n: { type: string; fills?: unknown }) => n.type === 'rect' && Array.isArray(n.fills) && n.fills.some((f) => (f as { type?: unknown })?.type === 'image');

/** Aset dokumen untuk tab Assets: gambar terunggah dan ikon, urut dokumen. */
type AssetItem = { id: string; name: string; kind: 'image' | 'icon'; where: string };
function collectAssets(doc: LakarDocument): AssetItem[] {
  const out: AssetItem[] = [];
  for (const p of doc.pages) {
    for (const board of p.children as unknown as RawNode[]) {
      const walk = (n: RawNode) => {
        if (isImageNode(n as { type: string; fills?: unknown })) out.push({ id: n.id, name: n.name, kind: 'image', where: board.name });
        else if (n.type === 'icon') out.push({ id: n.id, name: typeof n.icon === 'string' ? `${String(n.lib ?? '')} / ${n.icon}` : n.name, kind: 'icon', where: board.name });
        for (const c of n.children ?? []) walk(c);
      };
      walk(board);
    }
  }
  return out;
}

/** Durasi toast rollback di atas kanvas (desain "Viewer — Desktop — Error"). */
const ROLLBACK_MS = 6000;
/** Batas undo/redo keyboard yang diantrekan selama langkah sebelumnya masih dikirim (spec-shortcut-latency). */
const MAX_PENDING_STEPS = 20;

export function Viewer({ slug }: { slug: string }) {
  const [doc, setDoc] = useState<Loaded<{ doc: LakarDocument; loadedAt: number }>>({ state: 'loading' });
  // State tampilan dipulihkan dari kunjungan tab sebelumnya (viewState.ts, memori sesi) dan disimpan tiap berubah.
  const [saved] = useState(() => getViewState(slug));
  /** Halaman aktif per ID (undefined = belum ditentukan: indeks tersimpan viewState dipakai). */
  const [pageId, setPageId] = useState<string | undefined>(undefined);
  /** Halaman aktif untuk callback async (sisip node bebas dari paste/drop gambar). */
  const pageIdRef = useRef<string | undefined>(undefined);
  pageIdRef.current = pageId;
  /** Indeks halaman aktif pada dokumen terkini terakhir: tetangga saat halaman aktif dihapus. */
  const lastPageIndex = useRef(saved?.pageIndex ?? 0);
  /** Halaman baru dari "+" yang belum ada di dokumen termuat (jangan dianggap terhapus). */
  const pendingPage = useRef<string | undefined>(undefined);
  /** Seleksi (urutan pilih; terakhir = primer untuk Inspect/viewState). Canvas live dan Layers berbagi state ini. */
  const [selection, setSelection] = useState<string[]>(() => (saved?.selectedId ? [saved.selectedId] : []));
  const selectedId = selection[selection.length - 1];
  /** Ganti seleksi dengan satu node (atau kosong); bentuk fungsi menerima primer saat ini, hasil sama = tidak berubah. */
  const setSelectedId = useCallback((v: string | undefined | ((cur: string | undefined) => string | undefined)) => {
    setSelection((prev) => {
      const cur = prev[prev.length - 1];
      const next = typeof v === 'function' ? v(cur) : v;
      if (typeof v === 'function' && next === cur) return prev;
      return next ? [next] : [];
    });
  }, []);
  const [inspect, setInspect] = useState<Loaded<InspectResult> | undefined>(undefined);
  // Tab Comments hanya hidup selama mode komentar (tool C) — tidak dipulihkan dari state tersimpan.
  const [tab, setTab] = useState<Tab>(saved?.panel && saved.panel !== 'comments' ? saved.panel : 'design');
  const [attempt, setAttempt] = useState(0);
  const activity = useSyncExternalStore(activityHub.subscribeState, activityHub.getState);
  /** Dokumen diarsip/dihapus di jendela lain selagi terbuka. */
  const [gone, setGone] = useState<'archived' | 'deleted' | undefined>(undefined);
  /** Dokumen tidak ditemukan tetapi ada di arsip (pesan + tombol Open Archive). */
  const [inArchive, setInArchive] = useState(false);
  const [follow, setFollowState] = useState(readFollow);
  const [focus, setFocus] = useState<Focus | undefined>(undefined);
  /** Rev dasar semua board (muat penuh) dan rev terakhir per board tersentuh menurut event execute. */
  const [baseRev, setBaseRev] = useState(-1);
  const [touched, setTouched] = useState<Record<string, number>>({});
  /** Pratinjau versi lama (History) dan dokumennya dari snapshot. */
  const [preview, setPreview] = useState<{ entry: HistoryEntry; doc: Loaded<LakarDocument> } | undefined>(undefined);
  /** Entri yang menunggu konfirmasi Restore. */
  const [restoreAsk, setRestoreAsk] = useState<HistoryEntry | undefined>(undefined);
  const [restoring, setRestoring] = useState(false);
  const [restoreError, setRestoreError] = useState<string | undefined>(undefined);
  /** Dialog Export code (epic kode story 5): id node sumber + target awal dari seksi Code; ditutup saat pratinjau versi. */
  const [codeExport, setCodeExport] = useState<{ id: string; target?: CodegenTarget } | undefined>(undefined);
  /** Id prototype yang dialog ekspor React-nya terbuka. */
  const [prototypeExport, setPrototypeExport] = useState<string | undefined>(undefined);
  const openCodeExport = (id: string, target?: CodegenTarget) => setCodeExport({ id, target });
  /** Dialog Share link (plan-share-link-ui): tombol di topbar; ditutup saat pratinjau versi. */
  const [shareTab, setShareTab] = useState<ShareTab | undefined>(undefined);
  /** Akses link awal dialog Share (dibawa dari file lokal yang baru dipindah ke room). */
  const [shareAccess, setShareAccess] = useState<LinkAccess>('edit');
  // File baru saja dipindah ke room (CollabShareDialog → slug room): buka lagi dialog Share di room itu.
  useEffect(() => {
    let raw: string | null = null;
    try {
      raw = sessionStorage.getItem(REOPEN_SHARE_KEY);
    } catch {
      return;
    }
    const [target, acc] = (raw ?? '').split('\n');
    if (target !== slug) return;
    try {
      sessionStorage.removeItem(REOPEN_SHARE_KEY);
    } catch {
      // abaikan
    }
    setShareAccess(acc === 'view' ? 'view' : 'edit');
    setShareTab('collab');
  }, [slug]);
  /** Dialog Import (panel Theme): CSS variables (epic kode story 5) dan DTCG tokens (story 9). */
  const [cssImportOpen, setCssImportOpen] = useState(false);
  const [dtcgImportOpen, setDtcgImportOpen] = useState(false);
  // Pratinjau versi menutup dialog-dialog ini (bukan hanya menyembunyikan), supaya tidak muncul lagi sesudah pratinjau.
  useEffect(() => {
    if (!preview) return;
    setCodeExport(undefined);
    setPrototypeExport(undefined);
    setCssImportOpen(false);
    setDtcgImportOpen(false);
    setImportUrlOpen(false);
    setCaptureOpen(false);
    setAppDialog(undefined);
  }, [preview]);
  const offline = useOffline();
  /** Toast sisip/hapus/unggah: gagal, "Deleted …" + Undo, atau "Uploading image…". */
  const [toast, setToastState] = useState<ToastState | undefined>(undefined);
  const setToast = useCallback((message: string) => setToastState({ message, kind: 'error' }), []);
  const closeToast = useCallback(() => setToastState(undefined), []);
  /** Toast beraksi dari panel (Theme: Copy tokens as CSS): aksi menutup toast dulu, lalu dijalankan. */
  const showActionToast = useCallback(
    (t: ToastState) =>
      setToastState(
        t.action
          ? {
              ...t,
              action: {
                label: t.action.label,
                run: () => {
                  setToastState(undefined);
                  t.action?.run();
                },
              },
            }
          : t,
      ),
    [],
  );
  /** CSS awal dialog Import CSS variables (aksi Details toast impor membuka ringkasan yang sama). */
  const [cssImportCss, setCssImportCss] = useState('');
  /** Sisipan Icon menunggu pilihan di pemilih ikon. */
  const [iconAsk, setIconAsk] = useState<InsertTarget | undefined>(undefined);
  /** Sisipan Image menunggu file dari pemilih file. */
  const imageTarget = useRef<InsertTarget | undefined>(undefined);
  const fileInput = useRef<HTMLInputElement>(null);
  /** Node baru yang dipilih begitu dokumen termuat ulang (halaman ikut pindah). */
  const pendingSelect = useRef<string | undefined>(undefined);
  /** Semua node hasil paste: begitu tampil, akar-akarnya terpilih bersama (Figma memilih seluruh hasil paste). */
  const pendingSelectAll = useRef<string[] | undefined>(undefined);
  /** Tool Frame aktif di kanvas: sidebar kanan menampilkan panel preset ukuran (paritas Figma). */
  const [frameTool, setFrameTool] = useState(false);
  // Mode komentar (tool C / toolbar / klik kanan "Add comment"): daftar komentar tampil di panel kanan (paritas Figma);
  // keluar dari mode komentar mengembalikan tab sebelumnya.
  const [commentMode, setCommentMode] = useState(false);
  const [exitComment, setExitComment] = useState<number | undefined>(undefined);
  // Nama tampilan file (case-sensitive); slug bila belum ada nama tersimpan.
  const fileName = useDocName(slug);
  const fileTeam = useDocTeam(slug);
  // ⌥⌘S (paritas Figma "Save to version history"): buka tab History lalu dialog Save version.
  const [saveVersionRequest, setSaveVersionRequest] = useState<number | undefined>(undefined);
  // `useRoomPeers` dideklarasikan lebih bawah; ref membuat handler keyboard tetap membaca status room terkini.
  const roomJoinedRef = useRef(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || !e.altKey || e.shiftKey || e.code !== 'KeyS') return;
      // Simpan versi hanya ada untuk file lokal online; jangan menelan shortcut saat mengetik atau saat
      // menu/layer modal lain sedang terbuka.
      if (typingTarget(e) || preview || offline || roomJoinedRef.current || document.querySelector('.modal-scrim, .menu-layer')) return;
      e.preventDefault();
      setTab('history');
      setSheet((s) => (s === 'collapsed' ? 'half' : s));
      setSaveVersionRequest(Date.now());
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [offline, preview]);
  const tabBeforeComments = useRef<Tab>('design');
  useEffect(() => {
    if (commentMode) {
      setTab((t) => {
        if (t !== 'comments') tabBeforeComments.current = t;
        return 'comments';
      });
      setSheet((s) => (s === 'collapsed' ? 'half' : s));
    } else setTab((t) => (t === 'comments' ? tabBeforeComments.current : t));
  }, [commentMode]);
  /** Klik kanan → Add comment: komposer komentar dibuka di titik klik (koordinat layar). */
  const [commentRequest, setCommentRequest] = useState<{ x: number; y: number; n: number } | undefined>(undefined);
  const canvasTool = useRef<((tool: CanvasTool) => void) | undefined>(undefined);
  /** Teks baru dari alat Text yang menunggu mount untuk langsung diedit inline. */
  const [editText, setEditText] = useState<string | undefined>(undefined);
  const clearEditText = useCallback(() => setEditText(undefined), []);
  // Seleksi pindah ke layer lain sebelum teks baru ter-mount: permintaan edit dibatalkan.
  useEffect(() => {
    if (editText && !selection.includes(editText)) setEditText(undefined);
  }, [selection, editText]);
  /** Execute dari viewer yang sedang berjalan (Delete berulang tidak dikirim dua kali). */
  const editing = useRef(0);
  /** Tata letak tablet/mobile: laci Layers/Pages terbuka, state bottom sheet (mobile). */
  const [layersOpen, setLayersOpen] = useState(false);
  const [sheet, setSheet] = useState<SheetState>('half');
  /** Sidebar dilipat (spec-viewer-collapsible-panels): desktop kiri + kanan, tablet kanan (kiri = laci). */
  const viewerRef = useRef<HTMLDivElement>(null);
  const sidebars = useSidebars(viewerRef);
  const toggleSidebar = sidebars.toggle;
  // Ctrl/⌘+\ = keduanya, Ctrl/⌘+Alt+[ / ] = kiri / kanan; instan (aksi keyboard tidak dianimasikan). Tidak saat
  // mengetik atau dialog/menu terbuka. Mobile: panel kanan adalah bottom sheet, jadi tidak berlaku. Tablet: kiri = laci.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const s = sidebarShortcut(e);
      if (!s || typingTarget(e) || document.querySelector('.modal-scrim, .menu-layer') || matchMedia(MOBILE_QUERY).matches) return;
      // Ada seleksi: Ctrl/⌘+Alt+[ / ] milik urutan z (paling belakang/depan, paritas Figma), bukan sidebar.
      if (s !== 'both' && selectionRef.current.length > 0) return;
      e.preventDefault();
      if (e.repeat) return;
      if (s === 'left' && matchMedia(DRAWER_QUERY).matches) setLayersOpen((v) => !v);
      else toggleSidebar(s, true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [toggleSidebar]);
  /** Tab panel kiri (desain "Panel Tabs": Layers | Assets | Comments). */
  const [leftTab, setLeftTab] = useState<'layers' | 'assets'>('layers');
  /** Komentar (story 9.4): draft pin baru di kanvas, thread yang popover-nya terbuka, dan toggle Show resolved. */
  const [commentDraft, setCommentDraft] = useState<{ x: number; y: number; nodeId?: string; prototype?: CommentPrototype; pageId?: string } | undefined>(undefined);
  const [openThreadId, setOpenThreadId] = useState<string | undefined>(undefined);
  const [commentBusy, setCommentBusy] = useState(false);
  const [showResolved, setShowResolvedState] = useState(readShowResolved);
  const setShowResolved = useCallback((v: boolean) => {
    writeShowResolved(v);
    setShowResolvedState(v);
  }, []);
  /** Paritas Figma (spec-canvas-shortcuts): pin komentar + kursor agen bisa disembunyikan, outline mode, panel shortcut. */
  const [commentsHidden, setCommentsHidden] = useState(false);
  const [cursorsHidden, setCursorsHidden] = useState(false);
  const [outline, setOutline] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [quickOpen, setQuickOpen] = useState(false);
  /** ID layer yang sedang di-rename inline di pohon Layers (Ctrl/⌘+R). */
  const [renaming, setRenaming] = useState<string | undefined>(undefined);
  /** Baris Layers di bawah pointer: layer itu disorot di canvas (paritas Figma). */
  const [layerHover, setLayerHover] = useState<string | undefined>(undefined);
  /** Pencarian komponen di tab Assets (desain C2xbUQ "Search components"). */
  const [assetQuery, setAssetQuery] = useState('');
  /** Menu file dari chevron di header file. */
  const [fileMenu, setFileMenu] = useState<{ x: number; y: number } | undefined>(undefined);
  /** Nama baru yang sedang diketik di judul file (undefined = tidak sedang rename). */
  const [titleEdit, setTitleEdit] = useState<string | undefined>(undefined);
  const [titleBusy, setTitleBusy] = useState(false);
  // Nama project file ini (folder; tanpa folder = Drafts). Dimuat ulang saat file/folder berubah.
  const [projectName, setProjectName] = useState('Drafts');
  useEffect(() => {
    if (slug.startsWith(ROOM_PREFIX)) return;
    let alive = true;
    const load = () =>
      api.listFolders().then(
        (st) => {
          if (!alive) return;
          const id = memberOf(st.membership, slug);
          setProjectName(st.folders.find((f) => f.id === id)?.name ?? DRAFTS_NAME);
        },
        () => undefined,
      );
    void load();
    const off = api.onDocsChanged(() => void load());
    return () => {
      alive = false;
      off();
    };
  }, [slug]);
  /** Ringkasan History untuk keterangan header file. */
  const [histInfo, setHistInfo] = useState<{ count: number; top?: HistoryEntry } | undefined>(undefined);
  /** Toast rollback: execute agen pada dokumen ini gagal (perubahan tidak diterapkan). */
  const [rollback, setRollback] = useState<{ text: string; key: number } | undefined>(undefined);
  /** Tinggi terukur board `height:'hug'` (canvas live/PNG; spec-board-hug-height). */
  const [hugHeights, setHugHeights] = useState<ReadonlyMap<string, number>>(() => new Map());
  const onHugHeight = useCallback((id: string, h: number) => setHugHeights((m) => withHeight(m, id, h)), []);
  /** Ukuran terukur node bebas (v20) di canvas: kotak item kanvasnya (lebar dan tinggi mengikuti isi). */
  const [rootSizes, setRootSizes] = useState<ReadonlyMap<string, { w: number; h: number }>>(() => new Map());
  const onRootSize = useCallback(
    (id: string, w: number, h: number) =>
      setRootSizes((m) => {
        const cur = m.get(id);
        const rw = Math.round(w * 100) / 100;
        const rh = Math.round(h * 100) / 100;
        if ((cur && cur.w === rw && cur.h === rh) || !Number.isFinite(rw) || !Number.isFinite(rh)) return m;
        return new Map(m).set(id, { w: rw, h: rh });
      }),
    [],
  );
  /** Waktu kontak terakhir dengan lakard (muat dokumen / event): pill "Last synced …" saat offline. */
  const lastSync = useRef(Date.now());
  // Laci hanya ada di ≤1100px (sama dengan app.css): Escape menutupnya lebih dulu (fase capture) dan tidak diteruskan
  // ke shortcut kanvas (Escape kanvas menghapus seleksi). Layar melebar melewati 1100px → laci ditutup.
  useEffect(() => {
    if (!layersOpen) return;
    const mq = matchMedia(DRAWER_QUERY);
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !mq.matches) return;
      e.stopPropagation();
      setLayersOpen(false);
    };
    const onChange = () => !mq.matches && setLayersOpen(false);
    window.addEventListener('keydown', onKey, { capture: true });
    mq.addEventListener('change', onChange);
    return () => {
      window.removeEventListener('keydown', onKey, { capture: true });
      mq.removeEventListener('change', onChange);
    };
  }, [layersOpen]);

  const docRef = useRef<LakarDocument | undefined>(undefined);
  /** Penunggu rev dokumen termuat (antrean aksi komponen story 5). */
  const revWaiters = useRef<{ rev: number; resolve: () => void }[]>([]);
  /**
   * Muat dokumen. `onlyIfChanged`: abaikan hasil bila id dan rev sama (refresh diam). `full`: semua board
   * dianggap berubah (PNG dimuat ulang); event execute memakai `full=false` sehingga hanya board tersentuh dirender.
   */
  const loadDoc = useCallback(
    (onlyIfChanged = false, full = true) => {
      api.getDoc(slug).then(
        (d) => {
          const prev = docRef.current;
          const changed = !prev || prev.id !== d.id || prev.rev !== d.rev;
          if (onlyIfChanged && !changed) return;
          // Respons lama yang tiba belakangan (getDoc tumpang tindih) tidak boleh memundurkan rev yang tampil.
          if (prev && prev.id === d.id && d.rev < prev.rev) return;
          docRef.current = d;
          lastSync.current = Date.now();
          if (full || !prev || prev.id !== d.id) {
            setBaseRev(d.rev);
            // Board yang tersentuh di rev lebih baru dari dokumen ini tetap ditandai (event tiba sebelum muatan ini).
            setTouched((t) => Object.fromEntries(Object.entries(t).filter(([, r]) => r > d.rev)));
          }
          setDoc({ state: 'ok', value: { doc: d, loadedAt: Date.now() } });
          if (prev && changed) setAttempt((a) => a + 1);
          // Aksi komponen berikutnya menunggu rev aksi sebelumnya dimuat (componentEdit).
          revWaiters.current = revWaiters.current.filter((w) => (w.rev <= d.rev ? (w.resolve(), false) : true));
        },
        (e) => {
          if (e instanceof OfflineError || onlyIfChanged) {
            setDoc((prev) => (prev.state === 'ok' ? prev : { state: 'error', message: errorText(e) }));
            return;
          }
          const code = e instanceof ApiError ? e.code : undefined;
          setDoc({ state: 'error', message: errorText(e), notFound: code === 'NOT_FOUND', corrupt: code === 'SCHEMA_INVALID' });
        },
      );
    },
    [slug],
  );
  useEffect(() => loadDoc(), [loadDoc]);
  // Perubahan agen terlihat saat tab kembali aktif (pola sama dengan Dashboard).
  useEffect(() => {
    const onVisible = () => document.visibilityState === 'visible' && loadDoc(true);
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [loadDoc]);

  const current = doc.state === 'ok' ? doc.value.doc : undefined;
  const currentRev = current?.rev;
  useEffect(() => {
    if (currentRev === undefined) return;
    let live = true;
    api.getHistory(slug).then(
      (entries) => live && setHistInfo(entries[0] ? { count: entries.length, top: entries[0] } : { count: 0 }),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [slug, currentRev]);
  useEffect(() => {
    if (!rollback) return;
    const t = setTimeout(() => setRollback(undefined), ROLLBACK_MS);
    return () => clearTimeout(t);
  }, [rollback]);
  /** Dokumen yang tampil: versi pratinjau bila sudah termuat, selain itu terkini. */
  const previewDoc = preview?.doc.state === 'ok' ? preview.doc.value : undefined;
  const shown = previewDoc ?? current;
  /** Dokumen tampil ter-resolve (AD-10): nilai token untuk panel Design (swatch, detach). Resolve gagal → nilai tersimpan. */
  const resolvedShown = useMemo(() => (shown ? tryResolve(shown) : undefined), [shown]);
  const resolvedCurrent = useMemo(() => (current ? (current === shown ? resolvedShown : tryResolve(current)) : undefined), [current, shown, resolvedShown]);
  // Indeks dari dokumen ter-resolve (epic komponen story 4): isi instance (alamat komposit) dan isi slot dikenal
  // seleksi, Layers, dan halaman. Resolve gagal → dokumen tersimpan.
  const index = useMemo(() => (shown ? indexDocument(resolvedShown ?? shown) : new Map<string, NodeInfo>()), [shown, resolvedShown]);
  /** Indeks dokumen terkini (bukan pratinjau): pembersihan seleksi dan target undo (story 3). */
  const latestIndex = useMemo(() => (current ? (shown === current ? index : indexDocument(resolvedCurrent ?? current)) : undefined), [current, shown, index, resolvedCurrent]);
  /** Master/instance dokumen tampil (Layers, Assets, panel Design) dan terkini (penanda canvas live). */
  const components = useMemo(() => (shown ? componentInfo(shown) : undefined), [shown]);
  const latestComponents = useMemo(() => (current ? (current === shown ? components : componentInfo(current)) : undefined), [current, shown, components]);
  /** Instance tersimpan yang `componentId`-nya tak punya master (resolve gagal → pohon tersimpan): ikon putus-putus --danger (spec-layer-type-icons). */
  const missingMasters = useMemo(() => {
    if (!components) return undefined;
    const s = new Set<string>();
    for (const [id, inst] of components.instances) if (!components.masterById.has(inst.componentId as string)) s.add(id);
    return s.size ? s : undefined;
  }, [components]);
  const latestIndexRef = useRef(latestIndex);
  latestIndexRef.current = latestIndex;
  /** Nama node yang pernah terlihat jendela ini (nama node yang sudah dihapus agen untuk toast Undo skipped). */
  const knownNames = useRef(new Map<string, string>());
  const prevLatest = useRef<Map<string, NodeInfo> | undefined>(undefined);
  // Dokumen terkini berganti: node yang hilang (dihapus agen/jendela lain) keluar dari seleksi (dan laporan get_selection).
  useEffect(() => {
    if (!latestIndex) return;
    for (const [id, n] of latestIndex) knownNames.current.set(id, n.name);
    // Pratinjau versi: tidak dipangkas; dokumen pembanding tetap, jadi node yang dihapus selama pratinjau dibuang sesudahnya.
    if (previewDoc) return;
    const prev = prevLatest.current;
    prevLatest.current = latestIndex;
    if (!prev || prev === latestIndex) return;
    setSelection((sel) => pruneSelection(sel, (id) => prev.has(id), (id) => latestIndex.has(id)) as string[]);
  }, [latestIndex, previewDoc]);
  /** Font terpasang di lakard untuk Typography (GET /viewer/fonts); dimuat saat tab Design dibuka, dicoba lagi saat Retry/koneksi pulih (`attempt`). */
  const [fonts, setFonts] = useState<FontFamily[]>([]);
  const needFonts = tab === 'design' && fonts.length === 0;
  useEffect(() => {
    if (!needFonts) return;
    let live = true;
    api.fonts().then(
      (f) => live && setFonts(f),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [needFonts, attempt]);
  // Halaman aktif per ID. Tidak ada di dokumen: pratinjau versi lama atau halaman baru yang belum termuat → indeks
  // terakhir; selain itu halaman sudah dihapus → tetangga (resolvePageIndex).
  const pageFound = pageId !== undefined && !!shown?.pages.some((p) => p.id === pageId);
  const pageWaiting = !pageFound && (previewDoc !== undefined || (pageId !== undefined && pageId === pendingPage.current));
  const pageIndex = shown ? resolvePageIndex(shown.pages, pageWaiting ? undefined : pageId, lastPageIndex.current) : lastPageIndex.current;
  // Sinkronkan ID dan indeks terakhir dengan dokumen terkini (bukan pratinjau).
  useEffect(() => {
    if (previewDoc || !current || pageWaiting) return;
    const p = current.pages[pageIndex];
    if (!p) return;
    if (pendingPage.current && current.pages.some((x) => x.id === pendingPage.current)) pendingPage.current = undefined;
    lastPageIndex.current = pageIndex;
    if (p.id !== pageId) setPageId(p.id);
  }, [current, previewDoc, pageIndex, pageId, pageWaiting]);
  useEffect(() => saveViewState(slug, { pageIndex, selectedId, panel: tab }), [slug, pageIndex, selectedId, tab]);
  /** Pindah ke halaman indeks `i` dokumen yang tampil. */
  const goPage = useCallback(
    (i: number) => {
      const id = shown?.pages[i]?.id;
      if (id) setPageId(id);
    },
    [shown],
  );
  // Seleksi yang dipulihkan dari viewState bisa menunjuk node yang sudah tidak ada: dicek sekali saat dokumen
  // pertama termuat. Seleksi langsung oleh pengguna tidak disentuh.
  const restoredSelection = useRef(saved?.selectedId);
  useEffect(() => {
    const id = restoredSelection.current;
    if (id === undefined || !current) return;
    restoredSelection.current = undefined;
    if (selectedId === id && !index.has(id)) setSelectedId(undefined);
  }, [current, index, selectedId]);

  // Pratinjau versi: muat dokumen snapshot; ganti slug → keluar dari pratinjau.
  const startPreview = useCallback(
    (entry: HistoryEntry | undefined) => {
      if (!entry) {
        setPreview(undefined);
        return;
      }
      setPreview({ entry, doc: { state: 'loading' } });
      api.getRevision(slug, entry.rev).then(
        (d) => setPreview((p) => (p?.entry.rev === entry.rev ? { entry, doc: { state: 'ok', value: d } } : p)),
        (e) => setPreview((p) => (p?.entry.rev === entry.rev ? { entry, doc: { state: 'error', message: errorText(e) } } : p)),
      );
    },
    [slug],
  );
  useEffect(() => setPreview(undefined), [slug]);

  const restore = useCallback(
    (entry: HistoryEntry) => {
      setRestoring(true);
      setRestoreError(undefined);
      // baseRev = rev terkini yang diketahui viewer: daemon menolak bila agen sudah menulis sesudahnya.
      api.restore(slug, entry.rev, docRef.current?.rev).then(
        () => {
          setRestoring(false);
          setRestoreAsk(undefined);
          setPreview(undefined);
          // Versi lama dipulihkan: invers gestur sebelumnya tidak lagi bermakna terhadap dokumen ini.
          setStacks(EMPTY_STACKS);
          loadDoc();
        },
        (e) => {
          setRestoring(false);
          setRestoreError(restoreErrorText(e));
          if (e instanceof ApiError && e.code === 'CONFLICT') loadDoc(true);
        },
      );
    },
    [slug, loadDoc],
  );

  // Stream aktivitas: execute pada dokumen ini → muat ulang dokumen (rev lebih baru) dan PNG board tersentuh;
  // Follow agent → pindah halaman dan geser kamera ke board yang berubah. Reconnect → muat ulang penuh.
  const followRef = useRef(follow);
  followRef.current = follow;
  const onEvent = useRef<(e: StreamEvent) => void>(() => {});
  onEvent.current = (e) => {
    lastSync.current = Date.now();
    if (e.type === 'change') {
      // Perubahan dari jendela lain; gema jendela ini disaring helper (origin sama).
      const reason = goneReason(e, slug, api.origin);
      if (reason) {
        setGone(reason);
        return;
      }
      if (slugAppeared(e, slug) && (gone !== undefined || doc.state === 'error')) {
        setGone(undefined);
        loadDoc();
        return;
      }
      const shown = docRef.current;
      const ch = shown && !gone ? editChange(e, slug, shown.rev, api.origin) : undefined;
      if (ch) {
        if (ch.boards.length) {
          setTouched((t) => {
            const next = { ...t };
            for (const b of ch.boards) next[b] = Math.max(next[b] ?? -1, ch.rev);
            return next;
          });
        }
        loadDoc(true, ch.boards.length === 0);
      }
      return;
    }
    if (e.type === 'assets' && e.assets.slug === slug && e.assets.arrived) {
      repaintAssets(document, e.assets.arrived);
      prototypeAssetsArrived(e.assets.arrived);
    }
    if (e.type !== 'call') return;
    const c = e.call;
    // Execute agen gagal pada dokumen ini → toast "…: execute failed, change rolled back" (snippet atomik).
    if (c.slug === slug && c.tool === 'execute' && c.status === 'error' && c.client !== 'lakar-viewer') {
      setRollback({ text: `${harnessLabel(whoOf(c))}: execute failed, change rolled back`, key: e.seq });
    }
    // Klien viewer sendiri disaring oleh `revChange` (satu-satunya gerbang aturan itu).
    if (c.slug !== slug || c.status === 'running' || c.status === 'error') return;
    const boardsTouched = c.tool === 'execute' ? (c.boards ?? []) : [];
    if (typeof c.rev === 'number' && boardsTouched.length) {
      const rev = c.rev;
      setTouched((t) => {
        const next = { ...t };
        for (const b of boardsTouched) next[b] = Math.max(next[b] ?? -1, rev);
        return next;
      });
    }
    const shown = docRef.current;
    const ch = shown ? revChange(e, slug, shown.rev) : undefined;
    if (ch) loadDoc(true, ch.boards === undefined);
    // Follow → seksi baru execute itu (spec-progressive-live-build); tanpa node baru → board.
    if (followRef.current && boardsTouched.length) {
      const rect = c.tool === 'execute' ? followRect(c) : undefined;
      setFocus({ boardId: boardsTouched[0]!, nonce: e.seq, agent: true, ...(rect ? { rect } : {}) });
    }
  };
  const reload = useRef(loadDoc);
  reload.current = loadDoc;
  useEffect(
    () =>
      activityHub.listen({
        onEvent: (event) => onEvent.current(event),
        onReconnect: () => reload.current(true),
      }),
    [],
  );
  // Seleksi canvas dilaporkan ke daemon (AD-9, debounce) supaya agen membacanya lewat get_selection; dikirim ulang
  // saat stream tersambung lagi (daemon mungkin restart) dan dikosongkan saat Viewer ditutup.
  const reporter = useRef<ReturnType<typeof attachSelectionReporter> | undefined>(undefined);
  useEffect(() => {
    const r = attachSelectionReporter(slug, selectionRef.current, (s, addresses) => api.putSelection(s, addresses), (l) => activityHub.listen(l));
    reporter.current = r;
    return () => {
      r.dispose();
      if (reporter.current === r) reporter.current = undefined;
    };
  }, [slug]);
  useEffect(() => {
    reporter.current?.update(selection);
  }, [selection]);
  // Tidak ditemukan: cek arsip supaya pesan bisa menunjuk ke Archive.
  const notFound = doc.state === 'error' && doc.notFound === true;
  useEffect(() => {
    setInArchive(false);
    if (!notFound) return;
    let live = true;
    api.listArchive().then(
      (docs) => live && setInArchive(docs.some((d) => d.slug === slug)),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [notFound, slug]);
  // Stream aktivitas terputus → probe lakard lewat GET dokumen (tiap 5 dtk selama terputus) supaya status offline
  // (banner, pill "Last synced …", badge Disconnected) muncul tanpa menunggu aksi pengguna.
  const streamDown = !activity.connected;
  useEffect(() => {
    if (!streamDown) return;
    const probe = () => reload.current(true);
    const first = setTimeout(probe, 1000);
    const t = setInterval(probe, 5000);
    return () => {
      clearTimeout(first);
      clearInterval(t);
    };
  }, [streamDown]);
  const setFollow = useCallback((v: boolean) => {
    setFollowState(v);
    writeFollow(v);
    if (!v) setFocus(undefined);
  }, []);
  // Board fokus di halaman lain → pindah halaman (Canvas halaman baru lalu menggeser kamera).
  useEffect(() => {
    const info = focus ? index.get(focus.boardId) : undefined;
    if (info && info.pageIndex !== pageIndex) goPage(info.pageIndex);
  }, [focus, index, pageIndex, goPage]);
  const onFocused = useCallback((nonce: number) => setFocus((f) => (f?.nonce === nonce ? undefined : f)), []);

  const now = useNow(5000);
  const views = useMemo(() => sessionsForSlug(activity, slug, now), [activity, slug, now]);
  const viewsRef = useRef(views);
  viewsRef.current = views;
  /**
   * Kehadiran agen (kursor, outline, baris Layers) tiap sesi Live pada dokumen ini. `now` (5 dtk) cukup untuk
   * jendela sorotan 10 dtk: pudarnya sendiri berjalan di CSS (`forwards`).
   */
  const presence = useMemo(() => agentPresence(views, index, now), [views, index, now]);
  const marks = useMemo(() => layerMarks(presence), [presence]);
  // Penanda working berbasis commit agen. Date.now dibaca saat event/muat dokumen memicu render; timer di bawah
  // me-render ulang tepat pada deadline terdekat, jadi tidak ada interval permanen.
  const [workingTick, setWorkingTick] = useState(0);
  const working = useMemo(() => workingMarks(views, index, Date.now()), [views, index, workingTick]);
  const workingExpiry = nextWorkingExpiry(working);
  useEffect(() => {
    if (workingExpiry === undefined) return;
    const t = setTimeout(() => setWorkingTick((x) => x + 1), Math.max(1, workingExpiry - Date.now()) + 20);
    return () => clearTimeout(t);
  }, [workingExpiry]);

  // Peer room `@lakar/sync` (collab story 5): `joined` = dokumen ini memang room (slug `room-*` lokal → false).
  const room = useRoomPeers(slug);
  const unshared = room.unshared;
  useEffect(() => {
    if (unshared) setToast(unsharedText(unshared));
  }, [unshared, setToast]);
  roomJoinedRef.current = room.joined;
  const roomPeers = useMemo(() => peerViews(room), [room]);
  /** Akses kita di room ini (undefined = bukan room). */
  const selfAccess = room.joined ? room.peers.find((p) => p.peerId === room.self)?.access : undefined;
  /** Daftar "People in this file" di dialog Share: kita dulu, lalu peer. */
  const sharePeople = useMemo<SharePerson[]>(
    () =>
      room.joined
        ? [
            { key: 'self', name: 'You', access: selfAccess ?? 'edit', kind: 'human', self: true },
            ...roomPeers.map((p) => ({ key: p.peerId, name: p.name, access: p.access, kind: p.kind, color: p.color })),
          ]
        : [],
    [room.joined, roomPeers, selfAccess],
  );
  // Presence peer datang dari jaringan: selalu disanitasi (`parsePresence`) sebelum dipakai UI.
  const peerPresence = useMemo(() => new Map(roomPeers.map((p) => [p.peerId, parsePresence(room.presence[p.peerId])])), [roomPeers, room.presence]);
  // Kursor, seleksi, dan chat peer hanya tampil bila peer melihat halaman yang sama dengan kita.
  const canvasPeers = useMemo<CanvasPeer[]>(
    () =>
      roomPeers.flatMap((p) => {
        const pr = peerPresence.get(p.peerId) ?? {};
        const base = { peerId: p.peerId, name: p.name, kind: p.kind, color: p.color, ...(p.locks?.length ? { locks: p.locks } : {}) };
        // Peer di halaman lain: hanya lock-nya (agen bisa mengedit node di halaman ini tanpa melihatnya).
        if (!onPage(pr, pageId)) return p.locks?.length ? [base] : [];
        return [{ ...base, ...(pr.cursor ? { cursor: pr.cursor } : {}), ...(pr.selection?.length ? { selection: pr.selection } : {}), ...(pr.chat ? { chat: pr.chat } : {}) }];
      }),
    [roomPeers, peerPresence, pageId],
  );
  // Lock node milik peer (sync server): edit lokal pada node itu ditahan sebelum dikirim, dengan toast nama editornya.
  // Titik peer di panel Layers: node yang dipilih/diedit peer di halaman ini (lock lintas halaman ikut).
  const peerLayers = useMemo(() => layerPeers(canvasPeers), [canvasPeers]);
  const lockOwnersRef = useRef<ReadonlyMap<string, LockOwner>>(new Map());
  lockOwnersRef.current = useMemo(() => lockOwners(roomPeers), [roomPeers]);
  // Presence lokal (kursor, seleksi, halaman, area tampil, chat, spotlight) disiarkan maks. ~20 Hz; timer
  // trailing menjamin keadaan terakhir terkirim. `push` menggabungkan patch ke keadaan terakhir.
  type LocalPresence = { cursor: { x: number; y: number } | undefined; view: ViewRect | undefined; chat: string | undefined; spotlight: boolean; following: string | undefined };
  const presenceRef = useRef<{ t: number; timer: ReturnType<typeof setTimeout> | undefined; state: LocalPresence }>({ t: 0, timer: undefined, state: { cursor: undefined, view: undefined, chat: undefined, spotlight: false, following: undefined } });
  const selRef = useRef<readonly string[]>(selection);
  selRef.current = selection;
  const pageRef = useRef(pageId);
  pageRef.current = pageId;
  const pushPresence = useCallback(
    (patch: Partial<LocalPresence>) => {
      const r = presenceRef.current;
      r.state = { ...r.state, ...patch };
      if (!room.joined) return;
      const fire = () => {
        r.t = Date.now();
        const st = r.state;
        void api
          .sendRoomPresence(slug, {
            cursor: st.cursor ?? null,
            selection: [...selRef.current],
            ...(pageRef.current ? { page: pageRef.current } : {}),
            ...(st.view ? { view: st.view } : {}),
            ...(st.chat ? { chat: st.chat } : {}),
            ...(st.spotlight ? { spotlight: true } : {}),
            ...(st.following ? { following: st.following } : {}),
          })
          .catch(() => {});
      };
      const wait = Date.now() - r.t;
      if (wait >= PRESENCE_THROTTLE_MS) {
        if (r.timer) {
          clearTimeout(r.timer);
          r.timer = undefined;
        }
        fire();
      } else if (!r.timer) {
        r.timer = setTimeout(() => {
          r.timer = undefined;
          fire();
        }, PRESENCE_THROTTLE_MS - wait);
      }
    },
    [slug, room.joined],
  );
  const publishPresence = useCallback((at: { x: number; y: number } | undefined) => pushPresence({ cursor: at }), [pushPresence]);
  const publishView = useCallback((view: ViewRect) => pushPresence({ view }), [pushPresence]);
  // Seleksi/halaman berubah tanpa gerak kursor tetap disiarkan.
  useEffect(() => {
    if (room.joined) pushPresence({});
  }, [selection, pageId, room.joined, pushPresence]);
  // Keluar viewer/lepas room: bersihkan kursor agar tidak tertinggal di peer lain.
  useEffect(() => {
    if (!room.joined) return;
    return () => {
      void api.sendRoomPresence(slug, { cursor: null, selection: [] }).catch(() => {});
    };
  }, [slug, room.joined]);

  // Cursor chat: teks live selama diketik; sesudah Enter pesan bertahan CHAT_LINGER_MS lalu hilang.
  const chatTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const onCursorChat = useCallback(
    (text: string | null, done?: boolean) => {
      clearTimeout(chatTimer.current);
      pushPresence({ chat: text ?? undefined });
      if (done && text) chatTimer.current = setTimeout(() => pushPresence({ chat: undefined }), CHAT_LINGER_MS);
    },
    [pushPresence],
  );
  useEffect(() => () => clearTimeout(chatTimer.current), []);

  // Spotlight: kita meminta semua peer mengikuti layar kita (presence `spotlight`). Lepas room → mati.
  const [spotlighting, setSpotlighting] = useState(false);
  useEffect(() => {
    if (!room.joined) setSpotlighting(false);
  }, [room.joined]);
  useEffect(() => {
    if (room.joined) pushPresence({ spotlight: spotlighting });
  }, [spotlighting, room.joined, pushPresence]);

  // Follow peer (klik chip) atau Spotlight dari peer lain: kamera membingkai area yang dilihat peer itu.
  // Kamera digerakkan sendiri → berhenti; spotlight yang dihentikan tidak menarik lagi sampai peer itu mematikannya.
  const [following, setFollowing] = useState<{ peerId: string; spotlight: boolean } | undefined>(undefined);
  const dismissedSpot = useRef<string | undefined>(undefined);
  // Pertahanan klien: peer yang diiklankan view-only tidak boleh memulai Spotlight untuk editor
  // (filter otoritatif di sisi server adalah pekerjaan cloud paralel). Akses tak dikenal → perilaku lama.
  const spot = room.joined && !spotlighting ? spotlightPeer(roomPeers.map((p) => p.peerId), room.presence, room.self, Object.fromEntries(roomPeers.map((p) => [p.peerId, p.access]))) : undefined;
  useEffect(() => {
    if (!spot) {
      dismissedSpot.current = undefined;
      setFollowing((f) => (f?.spotlight ? undefined : f));
      return;
    }
    if (dismissedSpot.current !== spot) setFollowing({ peerId: spot, spotlight: true });
  }, [spot]);
  // Peer yang diikuti keluar room, atau kita sendiri mulai spotlight → berhenti mengikuti.
  useEffect(() => {
    if (following && (spotlighting || !roomPeers.some((p) => p.peerId === following.peerId))) setFollowing(undefined);
  }, [following, roomPeers, spotlighting]);
  const followingRef = useRef(following);
  followingRef.current = following;
  const stopFollowing = useCallback(() => {
    const f = followingRef.current;
    if (!f) return;
    if (f.spotlight) dismissedSpot.current = f.peerId;
    setFollowing(undefined);
  }, []);
  // Siarkan siapa yang kita ikuti (presence `following`) supaya peer itu tahu sedang diikuti.
  const followingId = following?.peerId;
  useEffect(() => {
    if (room.joined) pushPresence({ following: followingId });
  }, [followingId, room.joined, pushPresence]);
  /** Peer yang sedang mengikuti kita (Follow atau Spotlight). */
  const followers = useMemo(() => followersOf(roomPeers, peerPresence, room.self), [roomPeers, peerPresence, room.self]);
  const followersNote = followersText(followers.map((p) => p.name));
  // Daftar peer (klik "+N"): semua peer room beserta halamannya, Follow, dan penanda "Following you".
  const [peerListOpen, setPeerListOpen] = useState(false);
  useEffect(() => {
    if (roomPeers.length === 0) setPeerListOpen(false);
  }, [roomPeers.length]);
  const followedPeer = following ? roomPeers.find((p) => p.peerId === following.peerId) : undefined;
  const followed = following ? peerPresence.get(following.peerId) : undefined;
  // Peer pindah halaman → kita ikut (bila halaman itu ada di dokumen kita).
  const followPage = followed?.page;
  useEffect(() => {
    if (followPage && followPage !== pageRef.current && current?.pages.some((p) => p.id === followPage)) setPageId(followPage);
  }, [followPage, current]);
  const fv = followed && onPage(followed, pageId) ? followed.view : undefined;
  const followView = useMemo(() => (fv ? { x: fv.x, y: fv.y, w: fv.w, h: fv.h } : undefined), [fv?.x, fv?.y, fv?.w, fv?.h]);

  // Execute pertama sesi (board belum diketahui): label Generating tingkat dokumen (spec-progressive-live-build).
  const pending = useMemo(() => pendingAgents(views, index), [views, index]);
  // Rencana fade-in node baru dari execute agen (spec-canvas-agent-effects); Canvas menyaring yang lama.
  const fades = useMemo(() => fadePlans(views), [views]);
  // Setiap sambung (ulang) stream menaikkan epoch: snapshot `hello` tidak memutar fade (Canvas hanya mencatatnya).
  const fadeEpochRef = useRef({ connected: activity.connected, epoch: 0 });
  if (activity.connected !== fadeEpochRef.current.connected) {
    fadeEpochRef.current = { connected: activity.connected, epoch: fadeEpochRef.current.epoch + (activity.connected ? 1 : 0) };
  }
  const fadeEpoch = fadeEpochRef.current.epoch;
  const nameOf = useCallback((id: string) => index.get(id)?.name, [index]);


  // Isi slot instance (story 5): POST /inspect (route lama) tidak menelusuri slot.
  const selectedInSlot = !!selectedId && !!components && inSlotContent(components, selectedId);
  // Inspect node terpilih: properti tersimpan + bounds terukur (POST /inspect).
  useEffect(() => {
    // Pratinjau: properti terukur hanya ada untuk versi terkini, jadi Inspect menampilkan data JSON versi itu saja.
    // Isi instance (alamat komposit): POST /inspect hanya menerima ID tersimpan (route lama, AD-4).
    if (!selectedId || preview || isComposite(selectedId) || selectedInSlot) {
      setInspect(undefined);
      return;
    }
    let live = true;
    // Node sama (rev baru): data lama tetap tampil sampai hasil baru tiba (tanpa kedip highlight).
    setInspect((p) => (p?.state === 'ok' && p.value.node.id === selectedId ? p : { state: 'loading' }));
    api.inspect(slug, selectedId, 0).then(
      (r) => live && setInspect({ state: 'ok', value: r }),
      (e) => live && setInspect({ state: 'error', message: errorText(e) }),
    );
    return () => {
      live = false;
    };
    // Panel Design: diukur ulang tiap rev (Copy as dan posisi terukur mengikuti edit); tab lain hanya saat seleksi berubah.
  }, [slug, selectedId, selectedInSlot, attempt, preview, tab === 'design' ? currentRev : undefined]);

  useRetry(() => {
    loadDoc();
    setAttempt((a) => a + 1);
  });

  const select = useCallback(
    (id: string | undefined) => {
      setSelectedId(id);
      const info = id ? index.get(id) : undefined;
      if (info && info.pageIndex !== pageIndex) goPage(info.pageIndex);
    },
    [index, pageIndex, goPage],
  );

  // Node baru (sisipan) terpilih begitu ada di dokumen yang tampil; halaman ikut pindah.
  useEffect(() => {
    const id = pendingSelect.current;
    if (id && index.has(id)) {
      pendingSelect.current = undefined;
      select(id);
      const all = pendingSelectAll.current;
      pendingSelectAll.current = undefined;
      if (all && all.length > 1) {
        const set = new Set(all.filter((x) => index.has(x)));
        // Akar = node hasil paste yang induknya bukan hasil paste; primer (id) di akhir.
        const roots = [...set].filter((x) => { const p = index.get(x)?.parentId; return !p || !set.has(p); });
        if (roots.length > 1 && roots.includes(id)) setSelection([...roots.filter((x) => x !== id), id]);
      }
    }
  }, [index, select]);

  // Peserta room lewat link view: tidak ada edit sama sekali (server menolak commit dari viewToken).
  const viewOnly = selfAccess === 'view';
  const editable = doc.state === 'ok' && !preview && !offline && !viewOnly;

  /** Jalankan snippet viewer; sukses → muat ulang (board tersentuh saja) dan pilih node baru. */
  const runEdit = useCallback(
    (code: string, description: string, after?: (created: string | undefined, rev: number) => void) => {
      editing.current++;
      return api.execute(slug, code, description).then(
        (r) => {
          editing.current--;
          const created = r.created[0]?.id;
          const boardsTouched = r.check?.boards ?? [];
          if (boardsTouched.length) {
            setTouched((t) => {
              const next = { ...t };
              for (const b of boardsTouched) next[b] = Math.max(next[b] ?? -1, r.rev);
              return next;
            });
          }
          after?.(created, r.rev);
          loadDoc(true, boardsTouched.length === 0);
        },
        (e) => {
          editing.current--;
          setToast(e instanceof ApiError ? failureText(e.message, e.hint) : errorText(e));
        },
      );
    },
    [slug, loadDoc],
  );

  // Gestur canvas (story 4): satu gestur = satu permintaan ops (AD-7). Tumpukan undo/redo per jendela berisi op
  // invers dari respons route (AD-8); undo/redo dijalankan sebagai commit baru. Invers gagal (mis. node sudah dihapus
  // agen) → entri dibuang + toast, tanpa undo sebagian. Undo hapus (Delete + toast) tetap memakai restore (story 6).
  // Transisi tumpukan murni di undoHistory.ts; ref = nilai terkini untuk callback async, state = render tombol.
  const stacks = useRef<UndoStacks>(EMPTY_STACKS);
  const [undoDepth, setUndoDepth] = useState({ undo: 0, redo: 0 });
  const setStacks = useCallback((s: UndoStacks) => {
    stacks.current = s;
    setUndoDepth({ undo: s.undo.length, redo: s.redo.length });
  }, []);
  /** Satu permintaan ops (AD-7): sukses → invers ke tumpukan undo, dokumen dimuat ulang; gagal → toast, undefined. */
  const applyEdit = useCallback(
    (ops: DocOp[], description: string, onError?: (error: unknown) => void) => {
      const owner = lockConflict(ops, lockOwnersRef.current);
      if (owner) {
        const e = new ApiError('CONFLICT', lockedText(owner.name), '', 409, { detailCode: NODE_LOCKED });
        onError?.(e);
        setToast(e.message);
        // Pratinjau gestur dikembalikan ke dokumen terakhir.
        loadDoc(true);
        return Promise.resolve(undefined);
      }
      editing.current++;
      return api.applyOps(slug, ops, description).then(
        (r) => {
          editing.current--;
          setStacks(recordCommit(stacks.current, r.inverse, description, Date.now()));
          loadDoc(true);
          return r;
        },
        (e) => {
          editing.current--;
          onError?.(e);
          setToast(isNodeLocked(e) ? lockedText(undefined) : e instanceof ApiError ? failureText(e.message, e.hint) : errorText(e));
          loadDoc(true);
          return undefined;
        },
      );
    },
    [slug, loadDoc, setToast, setStacks],
  );
  const commitOps = useCallback(
    (ops: DocOp[], description: string, onError?: (error: unknown) => void, onSuccess?: (rev: number) => void): Promise<boolean> =>
      applyEdit(ops, description, onError).then((r) => {
        if (r !== undefined) onSuccess?.(r.rev);
        return r !== undefined;
      }),
    [applyEdit],
  );
  /** Commit gestur canvas: rev commit (pratinjau ditahan sampai board di-mount dari rev itu), undefined bila gagal. */
  const commitGesture = useCallback((ops: DocOp[], description: string): Promise<number | undefined> => applyEdit(ops, description).then((r) => r?.rev), [applyEdit]);
  /** Commit yang membuat node (Pen tool, paste-vektor story 5): node baru terpilih begitu ada di dokumen. */
  const commitCreate = useCallback(
    (ops: DocOp[], description: string): Promise<string | undefined> =>
      applyEdit(ops, description).then((r) => {
        const id = r?.created[0]?.id;
        if (id) pendingSelect.current = id;
        return id;
      }),
    [applyEdit],
  );
  /** Commit Alt+drag duplikat: salinan (`refs` dup0, dup1, …) jadi seleksi seperti Figma. */
  const commitDuplicate = useCallback(
    (ops: DocOp[], description: string): Promise<number | undefined> =>
      applyEdit(ops, description).then((r) => {
        if (!r) return undefined;
        const ids = ops.flatMap((o) => (o.op === 'duplicate' && o.ref && r.refs[o.ref] ? [r.refs[o.ref]!] : []));
        if (ids.length) setSelection(ids);
        return r.rev;
      }),
    [applyEdit],
  );
  /** Mode edit titik path di canvas (grup Point panel Design, desain J7AmQi). */
  const [pathEdit, setPathEdit] = useState<PathEditPanel | undefined>(undefined);
  /** Toast "Undo skipped" (desain r69qO): entri undo/redo dibuang karena target sudah diubah/dihapus perubahan lain. */
  const [undoSkipped, setUndoSkipped] = useState<UndoSkipped | undefined>(undefined);
  const closeUndoSkipped = useCallback(() => setUndoSkipped(undefined), []);
  /**
   * Langkah undo/redo yang ditekan selama langkah sebelumnya masih dikirim (spec-shortcut-latency): Ctrl/⌘+Z beruntun
   * diantrekan lalu dikirim satu per satu, bukan dibuang. Hanya terisi saat yang berjalan adalah langkah undo/redo
   * (`stepping`); tulis lain yang berjalan tetap menolak shortcut seperti sebelumnya.
   */
  const pendingSteps = useRef<('undo' | 'redo')[]>([]);
  const stepping = useRef(false);
  useEffect(() => {
    pendingSteps.current = [];
  }, [slug]);
  /** Undo atau redo: kirim op invers teratas; sukses → invers respons masuk tumpukan seberang, gagal → entri dibuang. */
  const stepHistory = useCallback(
    (dir: 'undo' | 'redo') => {
      // Satu permintaan tulis viewer sekaligus (klik toolbar beruntun, gestur yang masih dikirim).
      if (editing.current > 0) return;
      const { entry, stacks: rest } = takeStep(stacks.current, dir);
      if (!entry) {
        pendingSteps.current = [];
        return;
      }
      setStacks(rest);
      editing.current++;
      stepping.current = true;
      api.applyOps(slug, entry.ops, `${dir === 'undo' ? 'Undo' : 'Redo'} ${entry.label}`).then(
        (r) => {
          editing.current--;
          stepping.current = false;
          setStacks(settleStep(stacks.current, dir, entry, { ok: true, inverse: r.inverse, at: Date.now() }));
          loadDoc(true);
          // Langkah antrean berikutnya langsung dikirim (tanpa menunggu dokumen termuat: op invers tidak bergantung padanya).
          const next = pendingSteps.current.shift();
          if (next) stepHistory(next);
        },
        (e) => {
          editing.current--;
          stepping.current = false;
          // Langkah gagal: sisa antrean dibuang supaya undo tidak berlanjut melewati entri yang dibuang/dikembalikan.
          pendingSteps.current = [];
          // Invers ditolak daemon (4xx, mis. NOT_FOUND) → entri dibuang; offline/5xx atau node sedang di-lock peer
          // (sementara) → entri dikembalikan.
          const transient = !(e instanceof ApiError) || e.status >= 500 || isNodeLocked(e);
          setStacks(settleStep(stacks.current, dir, entry, { ok: false, transient }));
          // Ditolak permanen (4xx, mis. agen menghapus target, AD-8): toast desain "Undo skipped" (liveChanges.ts).
          const skipped = undoSkippedFor(
            dir,
            entry.ops,
            { transient, message: e instanceof ApiError ? e.message : undefined },
            (id) => latestIndexRef.current?.has(id) ?? true,
            (id) => knownNames.current.get(id),
            lastAgentLabel(viewsRef.current, entry.at),
          );
          if (skipped) setUndoSkipped({ key: Date.now(), ...skipped });
          else setToast(isNodeLocked(e) ? `Couldn't ${dir}: ${lockedText(undefined)}` : `Couldn't ${dir}: ${errorText(e)}`);
          loadDoc(true);
        },
      );
    },
    [slug, loadDoc, setToast, setStacks],
  );
  const undo = useCallback(() => stepHistory('undo'), [stepHistory]);
  const redo = useCallback(() => stepHistory('redo'), [stepHistory]);
  // Ctrl/⌘+Z = undo, Ctrl/⌘+Shift+Z atau Ctrl+Y = redo; bukan saat mengetik atau dialog/menu terbuka.
  useEffect(() => {
    if (!editable) return;
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const k = e.key.toLowerCase();
      const isUndo = k === 'z' && !e.shiftKey;
      const isRedo = (k === 'z' && e.shiftKey) || (k === 'y' && !e.shiftKey && e.ctrlKey);
      if (!isUndo && !isRedo) return;
      if (typingTarget(e) || document.querySelector('.modal-scrim, .menu-layer')) return;
      e.preventDefault();
      if (e.repeat) return;
      if (editing.current > 0) {
        // Langkah sebelumnya masih dikirim: antrekan (maks. MAX_PENDING_STEPS) alih-alih membuang tekanan tombol.
        if (stepping.current && pendingSteps.current.length < MAX_PENDING_STEPS) pendingSteps.current.push(isUndo ? 'undo' : 'redo');
        return;
      }
      stepHistory(isUndo ? 'undo' : 'redo');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [editable, stepHistory]);
  const selectIds = useCallback((ids: string[]) => setSelection(ids), []);
  const toggleSelect = useCallback((id: string) => setSelection((prev) => toggleSelection(prev, id)), []);

  /** Nama bawaan unik bergaya Figma ("Rectangle 2"); teks dinamai dari isinya, gambar/ikon dari sumbernya. */
  const defaultName = (kind: InsertKind): string | undefined => {
    const base = kind === 'rect' ? 'Rectangle' : kind === 'ellipse' ? 'Ellipse' : kind === 'frame' ? 'Frame' : undefined;
    return base ? nextLayerName(docRef.current, base) : undefined;
  };
  const insert = useCallback(
    (t: InsertTarget, extra: InsertExtra = {}) => {
      const { code, description } = t.board
        ? insertIntoBoard(t.kind, t.board, t.x, t.y, extra, t.size, defaultName(t.kind))
        : t.placed
          ? insertBoardPlaced(t.placed.pageId, t.placed.pageBoards, undefined, defaultName('frame'))
          : t.kind === 'frame'
            ? insertBoardAt(t.x, t.y, t.pageId, undefined, t.size, defaultName('frame'))
            : insertFreeAt(t.kind, t.x, t.y, t.pageId, extra, t.size, defaultName(t.kind));
      void runEdit(code, description, (id) => {
        if (!id) return;
        pendingSelect.current = id;
        setSelectedId(id);
        // Alat Text (paritas Figma): teks baru langsung masuk mode ketik, isi bawaan terseleksi untuk ditimpa.
        if (t.kind === 'text') setEditText(id);
      });
    },
    [runEdit],
  );

  // ---- Paste SVG/HTML/raster (epic paste-vektor story 3–4 + spec-paste-raster-image) ----
  // Ctrl+V → importer daemon (AD-15) lewat route paste: satu commit, invers ke tumpukan undo jendela ini (AD-8), node
  // baru dipilih. Paste eksternal memakai kursor canvas sebagai titik "paste here" bila ada; clipboard internal Lakar
  // dan paste-over/replace memakai semantik target lama. Toast r69qO/Paste Report hanya untuk laporan yang informatif.
  const [pasteToast, setPasteToast] = useState<PasteToastState | undefined>(undefined);
  const closePasteToast = useCallback(() => setPasteToast(undefined), []);
  /** Entri undo milik paste yang toast-nya tampil ("Undo paste" hanya bila entri ini masih teratas). */
  const pasteEntry = useRef<unknown>(undefined);
  /**
   * Gambar raster dari paste/drop (paritas Figma): diunggah sebagai aset lalu disisip sebagai layer gambar. `at` =
   * titik drop (koordinat halaman) → kontainer terdalam di titik itu, gambar berpusat di sana; tanpa `at` (paste) →
   * kontainer seleksi, atau kontainer di pusat viewport, gambar di tengahnya. Beberapa file: bertumpuk bergeser 20px.
   */
  const placeImages = useCallback(
    (files: readonly File[], at?: { x: number; y: number }) => {
      const d = docRef.current;
      if (!editableRef.current || !d || files.length === 0) return;
      const problem = files.map(imageFileProblem).find(Boolean);
      if (problem) {
        setToast(problem);
        return;
      }
      const scene = sceneRef.current?.() ?? [];
      const view = viewRef.current?.();
      const center = view?.cam.z && view.w > 0 && view.h > 0 ? { x: (view.w / 2 - view.cam.x) / view.cam.z, y: (view.h / 2 - view.cam.y) / view.cam.z } : { x: 0, y: 0 };
      const sel = selectionRef.current;
      // Kontainer board/frame di titik itu; titik di luar semua kontainer (tujuan = halaman) → undefined.
      const pageNow = pageIdRef.current ?? d.pages[0]?.id ?? '';
      const containerAt = (p: { x: number; y: number }) => {
        const t = canvasPasteTarget(scene, p, pageNow);
        return t && t.parentId !== pageNow ? t : undefined;
      };
      let target: { parentId: string; x?: number; y?: number } | { error: string } | undefined = at ? containerAt(at) : pasteTarget(d, sel);
      if (target && 'error' in target && !at && sel.length === 0) target = containerAt(center);
      // Titik tanpa kontainer (drop di kanvas kosong, atau paste tanpa seleksi di luar board): gambar jadi node bebas
      // di titik itu (v20, paritas Figma) — bukan ke board terdekat.
      const freePoint = at ?? (sel.length === 0 ? center : undefined);
      const free = freePoint !== undefined && (!target || 'error' in target || target.x === undefined);
      if (!free && (!target || 'error' in target)) {
        setToast(target && 'error' in target ? target.error : 'Select a board or frame to paste the image into.');
        return;
      }
      const into = !free && target && !('error' in target) ? target : undefined;
      const geo = into ? indexGeo(scene).get(into.parentId) : undefined;
      const parent = into ? { id: into.parentId, name: geo?.name ?? findNode(d, into.parentId)?.name ?? 'board', w: geo?.box.w ?? 0, h: geo?.box.h ?? 0, flow: geo?.layout === 'row' || geo?.layout === 'column' || geo?.layout === 'grid' } : undefined;
      const point = into && into.x !== undefined && into.y !== undefined ? { x: into.x, y: into.y } : undefined;
      const activePage = pageIdRef.current ?? d.pages[0]?.id;
      setToastState({ message: files.length > 1 ? `Uploading ${files.length} images…` : 'Uploading image…', kind: 'busy' });
      void Promise.all(files.map((f) => api.uploadAsset(f))).then(
        (assets) => {
          if (!editableRef.current) {
            setToast("Image uploaded but not inserted: the canvas can't be edited right now.");
            return;
          }
          setToastState(undefined);
          const fileName = (i: number) => {
            const base = files[i]!.name.replace(/\.[a-z0-9]+$/i, '').trim();
            return base && !/^image$/i.test(base) ? base.slice(0, 80) : undefined;
          };
          const parts = assets.map((a, i) => {
            if (!parent) {
              const box = imageBox(a.width, a.height);
              return insertFreeAt('image', freePoint!.x - box.width / 2 + i * 20, freePoint!.y - box.height / 2 + i * 20, activePage, { image: a }, undefined, fileName(i));
            }
            return insertImageInto(parent, a, point ? { x: point.x + i * 20, y: point.y + i * 20 } : i ? { x: parent.w / 2 + i * 20, y: parent.h / 2 + i * 20 } : undefined, files[i]!.name);
          });
          const description = parts.length > 1 ? `Paste ${parts.length} images ${parent ? `into ${parent.name}` : 'on canvas'}` : parts[0]!.description;
          void runEdit(parts.map((p) => p.code).join('\n'), description, (id) => {
            if (!id) return;
            pendingSelect.current = id;
            setSelectedId(id);
          });
        },
        (e) => setToast(e instanceof ApiError ? failureText(e.message, e.hint) : errorText(e)),
      );
    },
    [runEdit, setToast],
  );
  const pasteContent = useCallback(
    (content: string, kind: 'svg' | 'html' | 'figma' | 'pen' | 'lakar' | 'image' | 'capture', name?: string, at?: { parentId: string; x?: number; y?: number; center?: boolean }, after?: () => void, extraDropped?: PasteDrop[], cursor?: Point) => {
      const d = docRef.current;
      if (!editableRef.current || !d) return;
      // Satu tulis viewer sekaligus: paste tidak dibuang diam-diam (preventDefault sudah dipanggil).
      if (editing.current > 0) {
        setToast('Another edit is still saving. Paste again in a moment.');
        return;
      }
      let target: { parentId: string; x?: number; y?: number; center?: boolean } | { error: string } = at ?? pasteTarget(d, selectionRef.current, kind === 'lakar' ? envelopeIds(content) : undefined);
      const page = d.pages.find((p) => p.id === pageId) ?? d.pages[0];
      const boards = kind === 'lakar' && lakarHasBoards(content);
      const noSelection = selectionRef.current.length === 0;
      const scene = () => sceneRef.current?.() ?? [];
      if (!at && (kind !== 'lakar' || noSelection) && page) {
        // Kursor = "paste here": kontainer di bawahnya menang; di luar semua kontainer, halaman menjadi tujuan
        // (board baru di titik itu). Dengan seleksi, clipboard internal tetap memakai target seleksi lama.
        const point = cursor ?? viewRef.current?.().cursor;
        const hit = point ? canvasPasteTarget(scene(), point, page.id, { boards }) : undefined;
        if (hit && (noSelection || hit.parentId !== page.id)) target = hit;
      }
      if ('error' in target && noSelection && page) {
        // Tanpa seleksi dan tanpa kursor: pusat viewport. Di luar kontainer/halaman kosong → parent halaman.
        const view = viewRef.current?.();
        const point = view?.cam.z && view.w > 0 && view.h > 0 ? { x: (view.w / 2 - view.cam.x) / view.cam.z, y: (view.h / 2 - view.cam.y) / view.cam.z } : { x: 0, y: 0 };
        const hit = canvasPasteTarget(scene(), point, page.id, { boards });
        if (hit) target = hit;
      }
      if ('error' in target) {
        setToast(target.error);
        return;
      }
      editing.current++;
      // Halaman besar butuh beberapa detik (diukur ulang di daemon).
      if (kind === 'capture') setToastState({ message: 'Adding the captured page…', kind: 'busy' });
      // Salinan bernama bawaan dinomori ulang (Figma: paste "Frame 1" = "Frame 2"); nama manual tetap.
      if (kind === 'lakar') content = renameEnvelope(content, layerNamer(d));
      api.paste(slug, { content, parentId: target.parentId, ...(kind !== 'svg' ? { kind } : {}), ...(name ? { name } : {}), ...(target.x !== undefined ? { x: target.x } : {}), ...(target.y !== undefined ? { y: target.y } : {}), ...(target.center ? { center: true } : {}) }).then(
        (r) => {
          editing.current--;
          if (kind === 'capture') setToastState(undefined);
          setStacks(recordCommit(stacks.current, r.inverse, kind === 'html' ? 'Paste HTML' : kind === 'capture' ? 'Paste captured page' : kind === 'svg' ? 'Paste SVG' : kind === 'image' ? 'Paste image' : 'Paste layers', Date.now()));
          pasteEntry.current = stacks.current.undo[stacks.current.undo.length - 1];
          pendingSelect.current = r.nodeId;
          pendingSelectAll.current = r.created.map((c) => c.id);
          setSelectedId(r.nodeId);
          loadDoc(true);
          // Paste layer Lakar sendiri/raster bersih tanpa yang dibuang = senyap: hasilnya sudah tampil dan terpilih,
          // undo lewat Ctrl/⌘+Z. Toast lama ditutup supaya "Undo paste"-nya tidak menunjuk paste ini. Impor lintas alat
          // (SVG/HTML/Figma/Pencil) atau ada yang dibuang → toast + laporan tetap (informatif).
          const report = extraDropped?.length ? { ...r.report, dropped: [...r.report.dropped, ...extraDropped] } : r.report;
          if (silentPaste(report)) setPasteToast(undefined);
          else setPasteToast({ key: Date.now(), report, layer: r.created.find((c) => c.id === r.nodeId)?.name ?? name ?? r.page?.title ?? (kind === 'html' ? 'HTML' : kind === 'svg' ? 'SVG' : kind === 'image' ? 'image' : 'layers'), nodeId: r.nodeId });
          after?.();
        },
        (e) => {
          editing.current--;
          setToast(e instanceof ApiError && e.extra.detailCode === 'TOO_MANY_LAYERS' ? 'That’s too many layers to paste at once. Copy a smaller part.' : e instanceof ApiError ? failureText(e.message, e.hint) : errorText(e));
        },
      );
    },
    [slug, pageId, loadDoc, setToast, setStacks, setSelectedId],
  );
  /** Tempel isi clipboard berupa teks. Halaman penuh dari ekstensi browser selalu menjadi board baru di kanan board terakhir. */
  const pastePick = useCallback(
    (pick: Parameters<typeof pickPaste>[0]) => {
      const { content, kind, page } = pickPaste(pick);
      const d = docRef.current;
      const home = page ? (d?.pages.find((p) => p.id === pageId) ?? d?.pages[0])?.id : undefined;
      pasteContent(content, kind, undefined, home ? { parentId: home } : undefined);
    },
    [pageId, pasteContent],
  );
  const undoPaste = useCallback(() => {
    if (editing.current > 0) setToast("Couldn't undo the paste while another edit is saving. Try again in a moment.");
    else if (canUndoPaste(stacks.current.undo, pasteEntry.current)) stepHistory('undo');
    else setToast("Couldn't undo this paste: it was already undone or newer edits were made.");
  }, [stepHistory, setToast]);

  // ---- Impor halaman dari URL (epic adopsi open-pencil story 8, desain section 11) ----
  // Menu "+" → "Import page from URL…" membuka ImportUrlDialog; sukses = satu commit (board baru + isi),
  // invers ke tumpukan undo jendela ini, board dipilih, toast "Imported N layers from host" + Paste Report.
  const [importUrlOpen, setImportUrlOpen] = useState(false);
  const [captureOpen, setCaptureOpen] = useState(false);
  const [importingUrl, setImportingUrl] = useState(false);
  /** Dialog alamat aplikasi berjalan (spec-app-preview): tambah, atau ganti alamat prototype `edit`. */
  const [appDialog, setAppDialog] = useState<{ edit?: CodePrototype } | undefined>(undefined);
  /** Alamat aplikasi yang petunjuk sambungannya terbuka (spec-app-bridge). */
  const [connectApp, setConnectApp] = useState<string | undefined>(undefined);
  const [revealPrototype, setRevealPrototype] = useState<string | undefined>(undefined);
  const cloudWorkspace = useCloudWorkspace();
  const importPage = useCallback(
    async (body: Omit<ImportUrlBody, 'pageId'>) => {
      if (!editableRef.current) throw new Error('The document is read-only right now.');
      if (editing.current > 0) throw new Error('Another edit is still saving. Import again in a moment.');
      editing.current++;
      setImportingUrl(true);
      try {
        const r = await api.importUrl(slug, { ...body, ...(pageId ? { pageId } : {}) });
        setStacks(recordCommit(stacks.current, r.inverse, 'Import page', Date.now()));
        pasteEntry.current = stacks.current.undo[stacks.current.undo.length - 1];
        pendingSelect.current = r.boardId;
        setSelectedId(r.boardId);
        loadDoc(true);
        setPasteToast({ key: Date.now(), report: r.report, layer: r.created.find((c) => c.id === r.boardId)?.name ?? 'page', nodeId: r.boardId, title: importToastTitle(r), undoLabel: 'Undo import' });
      } finally {
        editing.current--;
        setImportingUrl(false);
      }
    },
    [slug, pageId, loadDoc, setStacks, setSelectedId],
  );
  // Event `paste` (Ctrl/⌘+V): file SVG, teks yang diawali <svg/<?xml, lalu text/html; bukan saat mengetik atau dialog terbuka.
  useEffect(() => {
    if (!editable) return;
    const onPaste = (e: ClipboardEvent) => {
      if (typingTarget(e) || document.querySelector('.modal-scrim, .menu-layer')) return;
      const dt = e.clipboardData;
      if (!dt) return;
      // OpenPencil menulis buffer Kiwi di MIME kustom `application/x-figma-design` (getData → string mentah).
      const tool = dt.types?.includes?.('application/x-figma-design') ? dt.getData('application/x-figma-design') : undefined;
      const pick = clipboardPaste({ files: [...dt.files], text: dt.getData('text/plain'), html: dt.getData('text/html'), toolBuffer: tool || undefined });
      if (!pick) {
        // Cadangan clipboard internal: OS clipboard menolak tulis saat copy — paste tetap jalan di jendela ini.
        if (internalClip.current) {
          e.preventDefault();
          pasteContent(internalClip.current, 'lakar');
        }
        // Gambar raster ditangani `clipboardPaste` (pilihan `images` → paste daemon kind image).
        return;
      }
      internalClip.current = undefined;
      e.preventDefault();
      const cursorAt = viewRef.current?.().cursor;
      if ('images' in pick) {
        const files = pick.images;
        void (async () => {
          const max = 20 * 1024 * 1024;
          const images: { name?: string; type?: string; dataBase64: string }[] = [];
          const dropped: PasteDrop[] = [];
          let total = 0;
          for (const file of files) {
            if (total + file.size > max) {
              dropped.push({ kind: 'element', name: file.name || 'Pasted image', count: 1, reason: 'image data exceeds 20 MB' });
              continue;
            }
            try {
              const bytes = new Uint8Array(await file.arrayBuffer());
              let binary = '';
              for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
              total += bytes.byteLength;
              images.push({ ...(file.name ? { name: file.name } : {}), ...(file.type ? { type: file.type } : {}), dataBase64: btoa(binary) });
            } catch {
              dropped.push({ kind: 'element', name: file.name || 'Pasted image', count: 1, reason: 'clipboard image could not be read' });
            }
          }
          if (!images.length) {
            setToast(`Couldn't paste image: ${dropped[0]?.reason ?? 'clipboard image could not be read'}.`);
            return;
          }
          pasteContent(JSON.stringify({ images }), 'image', undefined, undefined, undefined, dropped, cursorAt);
        })();
      } else if (!('file' in pick)) pastePick(pick);
      else
        void pick.file.text().then(
          (text) => pasteContent(text, 'svg', pick.name, undefined, undefined, undefined, cursorAt),
          () => setToast("Couldn't read the pasted file."),
        );
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [editable, pasteContent, pastePick, setToast]);

  /** Tujuan sudah diketahui: Image → pemilih file, Icon → pemilih ikon, lainnya langsung disisipkan. */
  const beginInsert = useCallback(
    (t: InsertTarget) => {
      if (t.kind === 'image') {
        imageTarget.current = t;
        const input = fileInput.current;
        if (input) {
          input.value = '';
          input.click();
        }
      } else if (t.kind === 'icon') setIconAsk(t);
      else insert(t);
    },
    [insert],
  );

  /** Status edit terkini untuk callback async (unggahan selesai sesudah pratinjau dibuka/offline). */
  const editableRef = useRef(false);
  editableRef.current = editable;
  const onImageFile = useCallback(
    (file: File | undefined) => {
      const t = imageTarget.current;
      imageTarget.current = undefined;
      if (!file || !t) return;
      const problem = imageFileProblem(file);
      if (problem) {
        setToast(problem);
        return;
      }
      setToastState({ message: 'Uploading image…', kind: 'busy' });
      api.uploadAsset(file).then(
        (a) => {
          if (!editableRef.current) {
            setToast("Image uploaded but not inserted: the canvas can't be edited right now.");
            return;
          }
          setToastState(undefined);
          insert(t, { image: a });
        },
        (e) => setToast(e instanceof ApiError ? failureText(e.message, e.hint) : errorText(e)),
      );
    },
    [insert, setToast],
  );

  /** Operasi halaman: sukses → muat ulang dokumen; gagal → toast (dokumen dimuat ulang bila sudah usang). */
  const pageWrite = useCallback(
    (op: Promise<{ pageId: string }>, after?: (pageId: string) => void): Promise<void> =>
      op.then(
        (r) => {
          after?.(r.pageId);
          loadDoc();
        },
        (e) => {
          setToast(errorText(e));
          if (e instanceof ApiError && (e.code === 'NOT_FOUND' || e.code === 'CONFLICT')) loadDoc(true);
        },
      ),
    [loadDoc, setToast],
  );
  const addPage = useCallback(
    () =>
      void pageWrite(api.addPage(slug), (id) => {
        pendingPage.current = id;
        setPageId(id);
      }),
    [slug, pageWrite],
  );
  const renamePage = useCallback((id: string, name: string) => void pageWrite(api.renamePage(slug, id, name)), [slug, pageWrite]);
  const movePage = useCallback((id: string, to: number) => void pageWrite(api.movePage(slug, id, to)), [slug, pageWrite]);
  const deletePage = useCallback((id: string) => pageWrite(api.deletePage(slug, id)), [slug, pageWrite]);
  /** Rename inline layer (Ctrl/⌘+R di pohon Layers): satu op `update` nama; nama sama/kosong → tanpa tulis. */
  /** Tombol mata/gembok baris Layers: toggle hidden/locked satu node tersimpan (false = kunci dihapus). */
  const toggleLayerState = useCallback(
    (id: string, kind: 'hide' | 'lock') => {
      const d = docRef.current;
      const n = d ? (findNode(d, id) as { name?: string; hidden?: boolean; locked?: boolean } | undefined) : undefined;
      if (!n || !editableRef.current || editing.current > 0) return;
      const key = kind === 'hide' ? 'hidden' : 'locked';
      const on = n[key] === true;
      const verb = kind === 'hide' ? (on ? 'Show' : 'Hide') : on ? 'Unlock' : 'Lock';
      void applyEdit([{ op: 'update', id, patch: { [key]: on ? null : true } }], `${verb} ${n.name ?? 'layer'}`);
    },
    [applyEdit],
  );
  const renameLayer = useCallback(
    (id: string, name: string) => {
      const d = docRef.current;
      const before = d ? findNode(d, id)?.name : undefined;
      const next = name.trim();
      if (!next || next === before || !editableRef.current || editing.current > 0) return;
      void applyEdit([{ op: 'update', id, patch: { name: next } }], `Rename to ${next}`);
    },
    [applyEdit],
  );
  /** Drag baris Layers dilepas (paritas Figma): op dari geometri canvas, satu commit + satu langkah undo. */
  const dropLayer = useCallback(
    (dragId: string, targetId: string, zone: LayerDropZone) => {
      const scene = sceneRef.current?.();
      if (!scene || !editableRef.current || editing.current > 0) return;
      const ops = layerDropOps(scene, dragId, targetId, zone);
      if (!ops?.length) return;
      const name = findNode(docRef.current!, dragId)?.name ?? 'layer';
      void applyEdit(ops, `Move ${name}`);
    },
    [applyEdit],
  );
  /** F6 (paritas Figma): siklus fokus antar region — sidebar kiri, canvas, panel kanan. Kontainer region
   * fokusable (`tabIndex={-1}`): F6 memindahkan fokus ke region, Tab/Shift+Tab tetap milik elemen di dalamnya. */
  const cycleFocusRegion = useCallback(() => {
    const regions = ['.layers-panel', '.canvas', '.panel-body'].map((s) => document.querySelector<HTMLElement>(s)).filter((el): el is HTMLElement => el !== null);
    const active = document.activeElement;
    const at = regions.findIndex((r) => r === active || r.contains(active));
    regions[(at + 1) % regions.length]?.focus();
  }, []);

  // ---- Aksi edit (story 6): group, ungroup, duplikat, hapus, urutan z, align, distribute, nudge, pilih semua ----
  // Plan murni dari editActions.ts atas geometri halaman (Canvas mengisi `sceneRef`), satu permintaan ops per aksi,
  // invers ke tumpukan undo jendela ini (AD-7, AD-8). Hapus tidak lagi memakai execute + restore rev.
  const sceneRef = useRef<(() => GeoNode[]) | null>(null);
  /** Kamera, ukuran viewport, dan kursor canvas terkini (diisi Canvas): paste viewport/kursor. */
  const viewRef = useRef<(() => CanvasView) | null>(null);
  /** Render ulang saat geometri canvas berubah (ketersediaan Align & distribute di panel Design). */
  const [, setSceneTick] = useState(0);
  const onSceneChange = useCallback(() => setSceneTick((v) => v + 1), []);
  const selectionRef = useRef(selection);
  selectionRef.current = selection;
  /** `deleted` = hapus yang disengaja (Delete/menu): toast "Deleted …" + Undo. Cut/paste-replace mengirim false (senyap). */
  const runPlan = useCallback(
    (plan: EditPlan, deleted: boolean) =>
      applyEdit(plan.ops, plan.label).then((r) => {
        if (!r) return;
        const next = selectionAfter(plan, r.refs);
        if (next) setSelection(next);
        if (!deleted) return;
        // Toast "Deleted …" + Undo = undo tumpukan, hanya bila entri hapus ini masih teratas.
        const entry = stacks.current.undo[stacks.current.undo.length - 1];
        const undoDelete = () => {
          // Tulisan lain masih berjalan: toast tetap, pengguna bisa mengklik lagi.
          if (editing.current > 0) return;
          setToastState(undefined);
          if (entry && stacks.current.undo[stacks.current.undo.length - 1] === entry) stepHistory('undo');
          else setToast("Couldn't undo this delete: it was already undone or newer edits were made.");
        };
        setToastState({ message: plan.label.replace(/^Delete /, 'Deleted '), kind: 'info', ...(entry ? { action: { label: 'Undo', run: undoDelete } } : {}) });
      }),
    [applyEdit, stepHistory, setToast],
  );
  /**
   * Toast sukses Import CSS variables (desain o5ewg kartu 5, 6 dtk): tanpa yang dilewati → Undo (undo tumpukan, hanya
   * bila batch impor ini masih teratas: satu batch setTokenModes + setTokens = satu langkah undo); ada yang dilewati →
   * Details membuka ringkasan dialog lagi dengan CSS yang sama.
   */
  const importToast = useCallback(
    (counts: { new: number; update: number; skipped: number }, css: string) => {
      const entry = stacks.current.undo[stacks.current.undo.length - 1];
      const undoImport = () => {
        if (editing.current > 0) return;
        setToastState(undefined);
        if (entry && stacks.current.undo[stacks.current.undo.length - 1] === entry) stepHistory('undo');
        else setToast("Couldn't undo this import: it was already undone or newer edits were made.");
      };
      const details = () => {
        setToastState(undefined);
        setCssImportCss(css);
        setCssImportOpen(true);
      };
      const action = counts.skipped ? { label: 'Details', run: details } : entry ? { label: 'Undo', run: undoImport } : undefined;
      setToastState({ message: importedTokensLabel(counts), kind: 'info', duration: 6000, ...(action ? { action } : {}) });
    },
    [stepHistory, setToast],
  );
  /**
   * Copy as PNG (desain 11, layar gj8lD/BD9N7): satu node tersimpan terpilih diekspor sebagai PNG 2x lewat
   * `/viewer/docs/:slug/export` lalu ditulis ke clipboard sebagai `ClipboardItem` `image/png`. Board → body tanpa
   * `nodeId` (perilaku lama). Alamat komposit (isi instance `a/b`) diam saja — daemon tidak me-resolve-nya.
   */
  const copyPng = useCallback(
    (ids: string[]) => {
      const scene = sceneRef.current?.() ?? [];
      const index = indexGeo(scene);
      const members = topMost(index, ids);
      if (members.length !== 1 || members[0]!.id.includes('/')) return;
      const node = members[0]!;
      let board = node;
      while (board.parentId) {
        const parent = index.get(board.parentId);
        if (!parent) break;
        board = parent;
      }
      const run = async () => {
        try {
          const { blob } = await api.exportPng(slug, board.id, 2, node.id === board.id ? undefined : node.id);
          await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
          setToastState({ message: 'Copied as PNG', kind: 'info' });
        } catch (e) {
          // Detail mengikuti pola "Couldn't …: <detail>" toast undo; Try again mengulang langkah yang sama.
          setToastState({ message: `Couldn't copy as PNG: ${errorText(e)}`, kind: 'error', action: { label: 'Try again', run: () => void run() } });
        }
      };
      void run();
    },
    [slug],
  );
  /**
   * Copy as SVG / CSS (paritas Figma "Copy as"): SVG dari route export-download (satu baris svg, node di board-nya);
   * CSS = deklarasi inline elemen live node (render menulis semua gaya node sebagai style inline).
   */
  const copyAs = useCallback(
    (kind: 'svg' | 'css', ids: string[]) => {
      const scene = sceneRef.current?.() ?? [];
      const gi = indexGeo(scene);
      const members = topMost(gi, ids);
      if (members.length !== 1) return;
      const node = members[0]!;
      let root = node;
      while (root.parentId) {
        const parent = gi.get(root.parentId);
        if (!parent) break;
        root = parent;
      }
      const run = async () => {
        try {
          if (kind === 'svg') {
            const { blob } = await api.exportDownload(slug, { boardId: root.id, ...(node.id === root.id ? {} : { nodeId: node.id }), exports: [{ scale: 1, format: 'svg', suffix: '' }] });
            await copyText(await blob.text());
          } else {
            const host = document.querySelector<HTMLElement>(`[data-live-board="${CSS.escape(root.id)}"]`);
            const el = host && liveElement(host, node.id);
            if (!el) throw new Error('Layer is not on screen');
            await copyText(tidyCss(node.name, realFontNames(el.style.cssText, docRef.current?.fonts)));
          }
          setToastState({ message: `Copied as ${kind.toUpperCase()}`, kind: 'info' });
        } catch (e) {
          setToastState({ message: `Couldn't copy as ${kind.toUpperCase()}: ${errorText(e)}`, kind: 'error', action: { label: 'Try again', run: () => void run() } });
        }
      };
      void run();
    },
    [slug],
  );
  /** Clipboard internal saat navigator.clipboard menolak tulis (fokus/izin) — dipakai event paste sebagai cadangan. */
  const internalClip = useRef<string | undefined>(undefined);
  /**
   * Nomor copy terakhir di jendela ini (Ctrl/⌘+C/X kanvas dan copy/cut asli di kolom teks). Tulis PNG susulan copy
   * hanya dijalankan bila nomornya masih yang terakhir, jadi tidak menimpa isi clipboard yang disalin sesudahnya.
   */
  const copySeq = useRef(0);
  useEffect(() => {
    const bump = () => {
      copySeq.current++;
    };
    window.addEventListener('copy', bump);
    window.addEventListener('cut', bump);
    return () => {
      window.removeEventListener('copy', bump);
      window.removeEventListener('cut', bump);
    };
  }, []);
  /**
   * Ctrl/⌘+C / Ctrl/⌘+X (spec-clipboard-internal): pohon node terseleksi → envelope `{"$lakar":1,"nodes":[…]}`
   * di text/plain, plus image/png untuk seleksi tunggal (aplikasi lain menerima gambarnya). Cut = copy + delete.
   *
   * spec-shortcut-latency: dulu text/plain baru ditulis sesudah ekspor PNG 2x daemon selesai (terukur ±0,8–1 dtk),
   * jadi Ctrl+V cepat sesudah Ctrl+C menempel isi clipboard lama dan cut baru menghapus sesudah ekspor. Sekarang dua
   * tahap: (1) text/plain langsung ditulis, (2) PNG diekspor di latar lalu ditulis ulang bersama teks yang sama.
   * Cut menghapus segera dan tidak membawa PNG (node sudah dihapus sebelum ekspor selesai). Sukses senyap (tanpa toast).
   */
  const copySelection = useCallback(
    (cut: boolean) => {
      const d = docRef.current;
      const ids = selectionRef.current;
      if (!d || !ids.length) return;
      const nodes = ids.map((id) => findNode(d, id)).filter((n): n is RawNode => !!n);
      if (!nodes.length) return;
      const text = lakarEnvelope(nodes, keyframesForNodes(nodes, d.keyframes as Record<string, unknown> | undefined), iconsForNodes(nodes, d.icons), fontsForNodes(nodes, d.fonts));
      const seq = ++copySeq.current;
      const textItem = () => ({ 'text/plain': new Blob([text], { type: 'text/plain' }) });
      // Target PNG dihitung sekarang (geometri kanvas saat copy), hanya untuk satu node terpilih (aturan Copy as PNG).
      let png: { board: string; node?: string } | undefined;
      if (!cut && ids.length === 1 && !ids[0]!.includes('/')) {
        const index = indexGeo(sceneRef.current?.() ?? []);
        const node = index.get(ids[0]!);
        if (node) {
          let board = node;
          while (board.parentId) {
            const parent = index.get(board.parentId);
            if (!parent) break;
            board = parent;
          }
          png = { board: board.id, ...(node.id === board.id ? {} : { node: node.id }) };
        }
      }
      /** Tahap 1: text/plain segera; true bila clipboard OS menerimanya (cadangan internal bila ditolak). */
      const writeText = async (): Promise<boolean> => {
        try {
          await navigator.clipboard.write([new ClipboardItem(textItem())]);
          internalClip.current = undefined;
          return true;
        } catch {
          try {
            await navigator.clipboard.writeText(text);
            internalClip.current = undefined;
            return true;
          } catch {
            internalClip.current = text;
            return false;
          }
        }
      };
      void writeText().then(async (ok) => {
        if (!ok || !png) return;
        try {
          const { blob } = await api.exportPng(slug, png.board, 2, png.node);
          // Sudah ada copy lain, atau jendela tidak lagi fokus (tulis clipboard ditolak): biarkan teks tahap 1.
          if (seq !== copySeq.current || !document.hasFocus()) return;
          await navigator.clipboard.write([new ClipboardItem({ ...textItem(), 'image/png': blob })]);
        } catch {
          // PNG opsional — gagal ekspor/tulis tidak membatalkan copy (teks tahap 1 tetap di clipboard).
        }
      });
      if (cut) {
        // Isi sudah ditangkap di `text`: hapus tidak perlu menunggu tulis clipboard. Tanpa toast "Deleted …" (undo: Ctrl/⌘+Z).
        const plan = planAction('delete', sceneRef.current?.() ?? [], ids);
        if (plan && !('error' in plan)) void runPlan(plan, false);
      }
    },
    [slug, runPlan],
  );
  /** Cadangan properti saat clipboard OS menolak tulis (hanya dipakai pasteProps). */
  const internalPropsClip = useRef<string | undefined>(undefined);
  /** Properti yang dibawa copy/paste properties (Ctrl/⌘+Alt+C/V, paritas Figma: tampilan, bukan layout/ukuran). */
  const PROP_KEYS = ['fills', 'stroke', 'shadows', 'blur', 'backdropBlur', 'opacity', 'radius'] as const;
  /** Ctrl/⌘+Alt+C: salin properti tampilan node primer → envelope $lakarProps di text/plain. */
  const copyProps = useCallback(() => {
    const d = docRef.current;
    const id = selectionRef.current[selectionRef.current.length - 1];
    const n = d && id ? findNode(d, id) : undefined;
    if (!n) return;
    const props: Record<string, unknown> = {};
    for (const k of PROP_KEYS) if (n[k] !== undefined) props[k] = n[k];
    const text = lakarPropsEnvelope(props);
    void navigator.clipboard
      .write([new ClipboardItem({ 'text/plain': new Blob([text], { type: 'text/plain' }) })])
      .then(() => {
        // Sukses senyap (spec-shortcut-latency); hanya cadangan internal yang diberi tahu (aplikasi lain tak melihatnya).
        internalPropsClip.current = undefined;
      })
      .catch(() =>
        navigator.clipboard.writeText(text).then(
          () => {
            internalPropsClip.current = undefined;
          },
          () => {
            internalPropsClip.current = text;
            setToastState({ message: 'Copied properties (internal clipboard)', kind: 'info' });
          },
        ),
      );
  }, []);
  /** Baca teks clipboard (cadangan internal lebih dulu; readText bisa ditolak izinnya). */
  const readClipboardText = useCallback(async (): Promise<string | undefined> => {
    try {
      const t = await navigator.clipboard.readText();
      if (t) return t;
    } catch {
      // Izin baca clipboard ditolak — coba cadangan internal.
    }
    return internalPropsClip.current ?? internalClip.current;
  }, []);
  /** Ctrl/⌘+Alt+V: tempel properti tampilan sebagai op `update` pada tiap node terseleksi. */
  const pasteProps = useCallback(async () => {
    const text = await readClipboardText();
    const props = isLakarPropsJson(text);
    if (!props) {
      setToast('No copied properties to paste.');
      return;
    }
    const ops = selectionRef.current.filter((id) => !id.includes('/')).map((id) => ({ op: 'update' as const, id, patch: { ...props } }));
    if (!ops.length) return;
    void runPlan({ ops, label: 'Paste properties' }, false);
  }, [runPlan, setToast]);
  /** Baca clipboard OS sebagai pick paste (event paste tidak ada untuk Ctrl/⌘+Shift+V/R). */
  const readClipboardPick = useCallback(async (): Promise<Exclude<ReturnType<typeof clipboardPaste>, { file: unknown } | { images: unknown }> | undefined> => {
    if (internalClip.current) return { lakar: internalClip.current };
    try {
      const items = await navigator.clipboard.read();
      for (const it of items) {
        const text = it.types.includes('text/plain') ? await (await it.getType('text/plain')).text() : undefined;
        const html = it.types.includes('text/html') ? await (await it.getType('text/html')).text() : undefined;
        const pick = clipboardPaste({ files: [], text, html });
        if (pick && !('file' in pick) && !('images' in pick)) return pick;
      }
    } catch {
      // navigator.clipboard.read tidak tersedia/ditolak — coba readText.
    }
    try {
      const pick = clipboardPaste({ files: [], text: await navigator.clipboard.readText(), html: undefined });
      if (pick && !('file' in pick) && !('images' in pick)) return pick;
    } catch {
      // Ditolak.
    }
    return undefined;
  }, []);
  /** Paste dari menu klik kanan: clipboard OS dibaca lalu ditempel seperti Ctrl/⌘+V. */
  const pasteFromMenu = useCallback(async () => {
    const pick = await readClipboardPick();
    if (!pick) {
      setToast('Nothing to paste.');
      return;
    }
    pastePick(pick);
  }, [readClipboardPick, pastePick, setToast]);
  /**
   * Ctrl/⌘+Shift+V (paste over) dan Ctrl/⌘+Shift+R (paste to replace), paritas Figma:
   * - over: isi clipboard ditempel di parent seleksi primer, dipusatkan pada bbox seleksi
   *   (ukuran akar hanya diketahui dari envelope lakar; selain itu pojok kiri atas seleksi).
   * - replace: tempel di posisi seleksi primer, lalu hapus seleksi lama (paste dulu — bila gagal, seleksi utuh).
   */
  const pasteAt = useCallback(
    async (mode: 'over' | 'replace') => {
      const pick = await readClipboardPick();
      if (!pick) {
        setToast('Nothing to paste.');
        return;
      }
      const scene = sceneRef.current?.() ?? [];
      const index = indexGeo(scene);
      const members = topMost(index, selectionRef.current);
      const primary = members[members.length - 1];
      if (!primary || primary.type === 'board' || ('capture' in pick && pick.page)) {
        // Board / tanpa seleksi: tempel biasa (ke dalam board, terpusat).
        pastePick(pick);
        return;
      }
      const parentId = primary.parentId;
      if (!parentId) return;
      // Ukuran akar dari envelope lakar (akar tunggal: width/height; multi: bbox akar).
      let pw = 0;
      let ph = 0;
      if ('lakar' in pick) {
        try {
          const { nodes } = JSON.parse(pick.lakar) as { nodes?: { x?: number; y?: number; width?: number; height?: number }[] };
          for (const n of nodes ?? []) {
            pw = Math.max(pw, (typeof n.x === 'number' ? n.x : 0) + (typeof n.width === 'number' ? n.width : 0));
            ph = Math.max(ph, (typeof n.y === 'number' ? n.y : 0) + (typeof n.height === 'number' ? n.height : 0));
          }
        } catch {
          // Ukuran tidak diketahui → pojok kiri atas seleksi.
        }
      }
      const bx = Math.min(...members.map((m) => m.x));
      const by = Math.min(...members.map((m) => m.y));
      const bw = Math.max(...members.map((m) => m.x + m.box.w)) - bx;
      const bh = Math.max(...members.map((m) => m.y + m.box.h)) - by;
      const x = mode === 'over' ? Math.round(pw ? bx + bw / 2 - pw / 2 : bx) : primary.x;
      const y = mode === 'over' ? Math.round(ph ? by + bh / 2 - ph / 2 : by) : primary.y;
      const { content, kind } = pickPaste(pick);
      pasteContent(content, kind, undefined, { parentId, x, y }, mode === 'replace' ? () => {
        const plan = planAction('delete', scene, members.map((m) => m.id));
        // Bagian dari paste-replace, bukan hapus yang disengaja: tanpa toast "Deleted …".
        if (plan && !('error' in plan)) void runPlan(plan, false);
      } : undefined);
    },
    [pasteContent, pastePick, readClipboardPick, runPlan, setToast],
  );
  /** Jalankan aksi untuk `ids` (default seleksi): aksi tak berlaku → toast/diam; satu permintaan tulis sekaligus. */
  const runAction = useCallback(
    (kind: EditAction, ids?: string[]) => {
      if (!editableRef.current || editing.current > 0) return;
      // Copy as PNG bukan op dokumen (ekspor + clipboard), jadi dicegat sebelum planAction.
      if (kind === 'copy-png') {
        copyPng(ids ?? selectionRef.current);
        return;
      }
      const plan = planAction(kind, sceneRef.current?.() ?? [], ids ?? selectionRef.current, pageIdRef.current, layerNamer(docRef.current));
      if (!plan) return;
      if ('error' in plan) {
        setToast(plan.error);
        return;
      }
      void runPlan(plan, kind === 'delete');
    },
    [runPlan, setToast, copyPng],
  );
  // Nudge panah: Δ menumpuk selama commit berjalan; dikirim sesudah dokumen termuat pada rev commit sebelumnya, dengan
  // x/y dari dokumen tersimpan (geometri canvas baru diukur ulang sesudah board di-mount ulang).
  const nudge = useRef({ dx: 0, dy: 0, waitRev: -1 });
  const flushNudge = useCallback(() => {
    const n = nudge.current;
    const d = docRef.current;
    if ((n.dx === 0 && n.dy === 0) || editing.current > 0 || !d || d.rev < n.waitRev || !editableRef.current) return;
    const nodes = nudgeNodes(sceneRef.current?.() ?? [], selectionRef.current, (id) => findNode(d, id));
    const { dx, dy } = n;
    n.dx = 0;
    n.dy = 0;
    const plan = nudgeOps(nodes, dx, dy);
    if (!plan) return;
    void applyEdit(plan.ops, plan.label).then((r) => {
      if (r) n.waitRev = r.rev;
      else {
        // Gagal: Δ yang menumpuk selama permintaan berjalan dibuang (tidak ikut nudge berikutnya).
        n.dx = 0;
        n.dy = 0;
      }
    });
  }, [applyEdit]);
  useEffect(() => flushNudge(), [currentRev, flushNudge]);
  // Seleksi berganti: Δ yang belum terkirim milik seleksi lama.
  useEffect(() => {
    nudge.current.dx = 0;
    nudge.current.dy = 0;
  }, [selection]);
  /** Node tersimpan yang relevan untuk rotate/gaya teks: anggota teratas seleksi + properti dari dokumen terkini. */
  const styledNodes = useCallback((): StyledNode[] => {
    const d = docRef.current;
    const scene = sceneRef.current?.() ?? [];
    return topMost(indexGeo(scene), selectionRef.current).flatMap((g) => {
      const s = d ? findNode(d, g.id) : undefined;
      if (!s) return [];
      return [
        {
          id: g.id,
          name: g.name,
          type: g.type,
          ...(typeof s.rotation === 'number' ? { rotation: s.rotation } : {}),
          ...(typeof s.width === 'number' ? { width: s.width } : {}),
          ...(typeof s.height === 'number' ? { height: s.height } : {}),
          ...(typeof s.weight === 'number' ? { weight: s.weight } : {}),
          ...(typeof s.style === 'string' ? { style: s.style } : {}),
          ...(typeof s.decoration === 'string' ? { decoration: s.decoration } : {}),
          ...(typeof s.size === 'number' ? { size: s.size } : {}),
          ...(typeof s.lineHeight === 'number' ? { lineHeight: s.lineHeight } : {}),
          ...(typeof s.letterSpacing === 'number' ? { letterSpacing: s.letterSpacing } : {}),
          ...(Array.isArray(s.fills) ? { fills: s.fills } : {}),
          ...(s.stroke && typeof s.stroke === 'object' ? { stroke: s.stroke } : {}),
        },
      ];
    });
  }, []);
  // Shortcut aksi (bukan saat mengetik, termasuk teks yang diedit inline, atau dialog/menu terbuka).
  useEffect(() => {
    if (!editable) return;
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector('.modal-scrim, .menu-layer')) return;
      const s = shortcutAction(e);
      if (!s) return;
      // Di kolom ketik hanya kombo gaya teks (B/I/U, <>) yang jalan — mem-patch properti node teks terpilih.
      if (typingTarget(e) && !('textStyle' in s)) return;
      if ('selectAll' in s) {
        e.preventDefault();
        setSelection(selectAllIds(sceneRef.current?.() ?? [], selectionRef.current));
        return;
      }
      if ('selectInverse' in s) {
        e.preventDefault();
        setSelection(selectInverseIds(sceneRef.current?.() ?? [], selectionRef.current));
        return;
      }
      if ('newSection' in s) {
        e.preventDefault();
        const d = docRef.current;
        const pageBoards = (d?.pages.find((pg) => pg.id === pageIdRef.current) ?? d?.pages[0])?.children.filter((c) => c.type === 'board') ?? [];
        const picked = pageBoards.filter((b) => selectionRef.current.includes(b.id));
        if (!picked.length) {
          setToast('Select boards to put them in a section.');
          return;
        }
        const name = nextSectionName(pageBoards.map((b) => (b as { section?: string }).section));
        void runPlan({ ops: picked.map((b) => ({ op: 'update' as const, id: b.id, patch: { section: name } })), label: `Move to section "${name}"` }, false);
        return;
      }
      if ('selectSimilar' in s) {
        e.preventDefault();
        const d = docRef.current;
        if (!d || !selectionRef.current.length) return;
        setSelection(selectSimilarIds(sceneRef.current?.() ?? [], selectionRef.current, (id) => similarSig(findNode(d, id))));
        return;
      }
      // Navigasi seleksi (Figma): Enter masuk kontainer, Shift+Enter/`\' parent, Tab/Shift+Tab sibling.
      if ('enter' in s || 'parent' in s || 'sibling' in s) {
        if (e.target instanceof Element && e.target.closest('button, a, [role="menuitem"], [role="treeitem"]')) return;
        const scene = sceneRef.current?.() ?? [];
        const sel = selectionRef.current;
        const next = 'enter' in s ? enterChildId(scene, sel) : 'parent' in s ? parentIdOf(scene, sel) : siblingIdOf(scene, sel, s.sibling);
        if (next) {
          e.preventDefault();
          setSelection([next]);
        }
        return;
      }
      if (!selectionRef.current.length) return;
      if ('copy' in s || 'cut' in s) {
        e.preventDefault();
        copySelection('cut' in s);
        return;
      }
      if ('copyProps' in s || 'pasteProps' in s) {
        e.preventDefault();
        if ('copyProps' in s) copyProps();
        else void pasteProps();
        return;
      }
      if ('pasteOver' in s || 'pasteReplace' in s) {
        e.preventDefault();
        void pasteAt('pasteReplace' in s ? 'replace' : 'over');
        return;
      }
      if ('swapFill' in s) {
        const plan = swapFillOps(styledNodes());
        if (plan) {
          e.preventDefault();
          void runPlan(plan, false);
        }
        return;
      }
      if ('rename' in s) {
        e.preventDefault();
        setRenaming(selectionRef.current[selectionRef.current.length - 1]);
        return;
      }
      if ('gotoMain' in s) {
        const d = docRef.current;
        const primary = selectionRef.current[selectionRef.current.length - 1];
        const n = primary && d ? findNode(d, primary) : undefined;
        const mid = n && typeof n.componentId === 'string' ? n.componentId : undefined;
        if (mid) {
          e.preventDefault();
          setSelection([mid]);
        }
        return;
      }
      if ('multiVariant' in s) {
        const d = docRef.current;
        const info = latestComponentsRef.current;
        const primary = selectionRef.current[selectionRef.current.length - 1];
        const own = primary && d ? findNode(d, primary) : undefined;
        // Master varian langsung, atau instance → set dari master anchor-nya.
        const vo = (own as { variantOf?: { set?: string } } | undefined)?.variantOf;
        const anchor = own && d ? findNode(d, String((own as { componentId?: unknown }).componentId ?? '')) : undefined;
        const setName = vo?.set ?? (anchor as { variantOf?: { set?: string } } | undefined)?.variantOf?.set;
        if (setName && info && d) {
          const ids = info.masters.filter((m) => (findNode(d, m.id) as { variantOf?: { set?: string } } | undefined)?.variantOf?.set === setName).map((m) => m.id);
          if (ids.length > 1) {
            e.preventDefault();
            setSelection(ids);
          }
        }
        return;
      }
      if ('rotate' in s) {
        const plan = rotateOps(styledNodes(), s.rotate);
        if (plan) {
          e.preventDefault();
          void runPlan(plan, false);
        }
        return;
      }
      if ('resize' in s) {
        const plan = resizeOps(styledNodes(), s.resize[0], s.resize[1]);
        if (plan) {
          e.preventDefault();
          void runPlan(plan, false);
        }
        return;
      }
      if ('textStyle' in s) {
        const plan = textStyleOps(styledNodes(), s.textStyle);
        if (plan) {
          e.preventDefault();
          void runPlan(plan, false);
        }
        return;
      }
      if ('action' in s) {
        e.preventDefault();
        if (!e.repeat) runAction(s.action);
        return;
      }
      // Panah di baris Layers = navigasi pohon, bukan nudge.
      if (e.target instanceof HTMLElement && e.target.closest('[role="treeitem"]')) return;
      e.preventDefault();
      nudge.current.dx += s.nudge[0];
      nudge.current.dy += s.nudge[1];
      flushNudge();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [editable, runAction, runPlan, flushNudge, styledNodes, copySelection, copyProps, pasteProps, pasteAt]);
  // Kunci tampilan (tetap berlaku read-only): tab, komentar/kursor, outline, panel shortcut, present, F6.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (typingTarget(e) || document.querySelector('.modal-scrim, .menu-layer')) return;
      const v = viewShortcut(e);
      if (!v) return;
      // Sidebar kiri hanya Page + Assets: ⌥3 (dulu Comments) tidak melakukan apa-apa.
      if (v.view === 'tab' && (v.tab ?? 0) > 1) return;
      e.preventDefault();
      if (v.view === 'tab') {
        setLeftTab((['layers', 'assets'] as const)[v.tab ?? 0] ?? 'layers');
        // Sidebar kiri terlipat/drawer tertutup → buka dulu supaya tab terlihat (paritas Figma ⌥1/2/3).
        if (sidebars.collapsed.left) toggleSidebar('left', true);
        setLayersOpen(true);
      }
      else if (v.view === 'toggle-proto') setTab((t) => (t === 'prototype' ? 'design' : 'prototype'));
      else if (v.view === 'comments') setCommentsHidden((h) => !h);
      else if (v.view === 'cursors') setCursorsHidden((h) => !h);
      else if (v.view === 'outline') setOutline((o) => !o);
      else if (v.view === 'shortcuts') setShortcutsOpen((o) => !o);
      else if (v.view === 'quick-actions') setQuickOpen((o) => !o);
      else if (v.view === 'present') location.hash = presentHash(slug);
      else if (v.view === 'focus-cycle') cycleFocusRegion();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [slug, sidebars.collapsed.left, toggleSidebar, cycleFocusRegion]);
  /** Menu konteks aksi (canvas live / baris Layers) dengan seleksi saat dibuka. */
  const [editMenu, setEditMenu] = useState<{ x: number; y: number; ids: string[] } | undefined>(undefined);
  const openLayerMenu = useCallback((id: string, x: number, y: number) => {
    const cur = selectionRef.current;
    const ids = cur.includes(id) ? [...cur] : [id];
    if (!cur.includes(id)) setSelection(ids);
    setEditMenu({ x, y, ids });
  }, []);

  // ---- Komponen (epic komponen story 4): sisip instance dari Assets, Reset all, Detach dari panel Design ----
  const latestComponentsRef = useRef(latestComponents);
  latestComponentsRef.current = latestComponents;
  /** Sisip instance master `masterId` (Assets `+` atau drop): satu permintaan `add`, seleksi = instance baru. */
  const insertInstance = useCallback(
    (masterId: string, target: InsertTargetResult) => {
      if (!editableRef.current || editing.current > 0) return;
      if ('error' in target) {
        setToast(target.error);
        return;
      }
      const m = latestComponentsRef.current?.masterById.get(masterId);
      if (!m) return;
      void applyEdit([{ op: 'add', parentId: target.parentId, node: instanceNode(m, target.at), ref: 'instance' }], `Insert ${m.name}`).then((r) => {
        const id = r?.refs.instance;
        if (!id) return;
        pendingSelect.current = id;
        setSelection([id]);
      });
    },
    [applyEdit, setToast],
  );
  /**
   * Detach dari tombol grup Instance: op dibangun dari id tersimpan (bukan geometri canvas, yang bisa belum terukur),
   * seleksi = node hasil detach.
   */
  const detachInstance = useCallback(
    (instanceId: string, name: string) => {
      if (!editableRef.current || editing.current > 0) return;
      void applyEdit([{ op: 'detach', id: instanceId, ref: 'det0' }], `Detach ${name}`).then((r) => {
        const id = r?.refs.det0;
        if (id) setSelection([id]);
      });
    },
    [applyEdit],
  );
  /** Reset all (grup Instance): buang seluruh override instance dalam satu permintaan. */
  const resetAllOverrides = useCallback(
    (instanceId: string, name: string) => {
      if (!editableRef.current || editing.current > 0) return;
      void applyEdit(resetAllOps(instanceId), `Reset overrides on ${name}`);
    },
    [applyEdit],
  );
  /** Select all instances (spec-swap-instance): di halaman ini, atau halaman pertama yang punya. */
  const selectInstances = useCallback(
    (ids: readonly string[]) => {
      const d = docRef.current;
      const info = latestComponentsRef.current;
      const masters = info ? selectionMasters(info, ids) : [];
      if (!d || !masters.length) return;
      const pick = pickInstances(d, masters, pageIdRef.current);
      if (!pick) {
        setToastState({ message: 'No visible instances in this file.', kind: 'info' });
        return;
      }
      // Halaman aktif tanpa id tersimpan = halaman pertama.
      const moved = pick.pageId !== (pageIdRef.current ?? d.pages[0]?.id);
      if (moved) setPageId(pick.pageId);
      setSelection(pick.ids);
      const text = pickText(pick, d.pages.find((p) => p.id === pick.pageId)?.name ?? 'another page', moved);
      if (text) setToastState({ message: text, kind: 'info' });
    },
    [],
  );
  const [swap, setSwap] = useState<{ ids: string[]; anchor: SwapAnchor } | undefined>(undefined);
  const openSwap = useCallback((ids: readonly string[], anchor: SwapAnchor) => {
    if (editableRef.current) setSwap({ ids: [...ids], anchor });
  }, []);
  /**
   * Aksi props/slot (story 5): antrean berurutan; op dibangun dari dokumen tersimpan terbaru sesudah rev aksi
   * sebelumnya dimuat (maks. 3 detik), satu permintaan ops per aksi. Error pembangun → toast tanpa request.
   */
  const applyEditRef = useRef(applyEdit);
  applyEditRef.current = applyEdit;
  const [enqueueComponent] = useState(() =>
    createActionQueue<LakarDocument, ComponentInfo>({
      latest: () => docRef.current,
      editable: () => editableRef.current,
      info: componentInfo,
      apply: (ops, label) => applyEditRef.current(ops, label),
      waitRev: (rev) =>
        new Promise<void>((resolve) => {
          if ((docRef.current?.rev ?? -1) >= rev) return resolve();
          const timer = setTimeout(() => {
            revWaiters.current = revWaiters.current.filter((x) => x !== w);
            resolve();
          }, 3000);
          const w = {
            rev,
            resolve: () => {
              clearTimeout(timer);
              resolve();
            },
          };
          revWaiters.current.push(w);
        }),
      toast: (m) => setToast(m),
      select: (id) => {
        pendingSelect.current = id;
        setSelection([id]);
      },
    }),
  );
  const componentEdit = useCallback<ComponentEdit>((label, build, select) => void enqueueComponent(label, build, select), [enqueueComponent]);
  /** Swap component: satu permintaan ops untuk semua instance terpilih (undo satu langkah). */
  const swapInstances = useCallback(
    (ids: readonly string[], masterId: string) => {
      let lost = 0;
      const name = latestComponentsRef.current?.masterById.get(masterId)?.name ?? 'component';
      const before = docRef.current?.rev;
      void enqueueComponent(`Swap to ${name}`, (d, info) => {
        const r = swapOps(d, info, ids, masterId);
        if ('error' in r) return r;
        lost = r.lostSlots;
        return r.ops;
      }).then(() => {
        // Isi slot tanpa tempat di komponen baru ikut terbuang: beri tahu, undo memulihkannya.
        if (lost > 0 && docRef.current?.rev !== before) setToastState({ message: `${name} has no matching slot, so the content in it was removed. Undo brings it back.`, kind: 'info' });
      });
    },
    [enqueueComponent],
  );

  // Esc menutup Version history / Activity (Comments: Esc ditangani kanvas, keluar dari mode komentar).
  // Hook di atas early return; `closeMenuPanelRef` diisi sesudah closeMenuPanel didefinisikan.
  const closeMenuPanelRef = useRef<() => void>(() => {});
  useEffect(() => {
    if (tab !== 'history' && tab !== 'activity') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (document.querySelector('.modal-scrim, .menu-layer, .peer-list')) return;
      if (typingTarget(e)) return;
      closeMenuPanelRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [tab]);

  if (gone || (doc.state === 'error' && doc.notFound)) {
    const archived = gone === 'archived' || (!gone && inArchive);
    return (
      <div className="viewer-message">
        <div className="empty-state" role="alert">
          <Icon name={archived ? 'archive' : 'alert'} size={22} />
          <strong>
            {gone === 'archived'
              ? `“${fileName}” was archived in another window`
              : gone === 'deleted'
                ? fileTeam
                  ? `You no longer have access to “${fileName}”`
                  : `“${fileName}” was deleted in another window`
                : archived
                  ? `“${fileName}” is in the Archive`
                  : `Document “${slug}” not found`}
          </strong>
          <span>{archived ? 'Unarchive it from the Archive to keep working on it.' : gone ? (fileTeam ? `It was deleted, or your access to ${fileTeam.name} changed.` : 'This file no longer exists.') : 'It may have been renamed, archived, or deleted.'}</span>
          <div className="empty-actions">
            <button type="button" className="btn" onClick={() => requestCloseTab(slug, '#/')}>
              Back to Dashboard
            </button>
            {archived && (
              <button type="button" className="btn" onClick={() => requestCloseTab(slug, '#/archive')}>
                Open Archive
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }
  if (doc.state === 'loading') {
    return (
      <div className="viewer-message">
        <div className="spinner" aria-label="Loading" />
      </div>
    );
  }
  if (doc.state === 'error') {
    return (
      <div className="viewer-message">
        <div className="empty-state">
          <Icon name="alert" size={22} />
          <strong>{doc.corrupt ? `Document “${slug}” can't be read` : "Couldn't open this document"}</strong>
          <span>{doc.message}</span>
          <a className="btn" href="#/">
            Back to Dashboard
          </a>
        </div>
      </div>
    );
  }

  const { doc: latestDoc, loadedAt } = doc.value;
  const d = previewDoc ?? latestDoc;
  const canvasPreview: CanvasPreview | undefined = preview
    ? {
        rev: preview.entry.rev,
        label: previewLabel(preview.entry, timeOf),
        loading: preview.doc.state === 'loading',
        ...(preview.doc.state === 'error' ? { error: preview.doc.message } : {}),
        restoring,
        canRestore: canRestore(preview.entry, latestDoc.rev),
        onBack: () => setPreview(undefined),
        onRestore: () => {
          setRestoreError(undefined);
          setRestoreAsk(preview.entry);
        },
      }
    : undefined;
  const page = d.pages[pageIndex] ?? d.pages[0];
  // Board hug: tinggi = ukuran terukur canvas (bingkai, seleksi, ekspor), bukan `'hug'`.
  // Anak halaman: board, dan node bebas (v20) dengan kotak terukur (`rootSizes`; sebelum terukur: ukuran tersimpan).
  const pageKids = (page?.children ?? []) as unknown as (TreeNode & { x: number; y: number; width: unknown; height: unknown; breakpoint?: { baseId: string } })[];
  const boards = measuredBoards(
    pageKids.map((c) => {
      if (c.type === 'board') return c as typeof c & { width: number; height: number | 'hug' };
      const size = rootSizes.get(c.id);
      const num = (v: unknown) => (typeof v === 'number' ? v : undefined);
      return { id: c.id, name: c.name, type: c.type, x: c.x, y: c.y, width: size?.w ?? num(c.width) ?? 1, height: size?.h ?? num(c.height) ?? 1, free: c.type };
    }),
    hugHeights,
  );
  /** Board saja (tanpa node bebas): tujuan sisip menu, instance, section. */
  const realBoards = boards.filter((b) => !(b as { free?: string }).free);
  const selectedInfo = selectedId ? index.get(selectedId) : undefined;
  /** Inspect node terpilih sudah tiba tapi tanpa ukuran (dokumen room/web client: bounds butuh render). */
  const inspectUnmeasured = inspect?.state === 'ok' && inspect.value.node.id === selectedId && !inspect.value.node.bounds;
  const liveBounds = selectedId && inspectUnmeasured ? sceneBounds(sceneRef.current?.() ?? [], selectedId, boards) : undefined;
  const highlight: Highlight | undefined =
    selectedInfo && inspect?.state === 'ok' && inspect.value.node.id === selectedId && inspect.value.node.bounds
      ? { boardId: inspect.value.boardId, bounds: inspect.value.node.bounds }
      : selectedInfo && selectedId && (isComposite(selectedId) || selectedInSlot)
        ? { boardId: selectedInfo.boardId, bounds: sceneBounds(sceneRef.current?.() ?? [], selectedId, boards) ?? [0, 0, 0, 0] }
        : selectedInfo && liveBounds
          ? // Tanpa ukuran inspect → geometri canvas live (node tidak terukur → highlight board seperti sebelumnya).
            { boardId: selectedInfo.boardId, bounds: liveBounds }
          : selectedInfo
            ? { boardId: selectedInfo.boardId }
            : undefined;
  /**
   * Target panel Design (story 5): node tersimpan + pasangan ter-resolve + layout induk + ukuran terukur DOM live, urut
   * seleksi (terakhir = primer). Hanya dihitung saat tab Design terbuka.
   */
  const designTargets: DesignTarget[] =
    tab === 'design'
      ? selection.flatMap((id) => {
          const info = index.get(id);
          // Instance dan isi instance (epic komponen story 4): node efektif hasil ekspansi dengan ref token utuh
          // (`expandedNodeAt`), jadi edit panel menjadi override di core (AD-12).
          const inInstance = isComposite(id) || components?.kinds.get(id) === 'instance';
          const ct = inInstance && components ? componentTarget(d, components, id) : undefined;
          const n = inInstance ? ct?.stored : findNode(d, id);
          if (!info || !n) return [];
          // Parent dari dokumen ter-resolve: parent isi instance/slot adalah alamat komposit (layout tidak bertoken).
          const parentRaw = info.parentId ? ((resolvedShown && findNode(resolvedShown, info.parentId)) ?? findNode(d, info.parentId)) : undefined;
          const parentLayout = parentLayoutOf(n.type, parentRaw);
          const r = resolvedShown ? findNode(resolvedShown, id) : undefined;
          const mode = effectiveMode(findNode(d, info.boardId), d.tokenModes);
          return [{ id, type: n.type, name: n.name, stored: n, resolved: r ?? n, parentLayout, measured: measureLiveSize(document, info.boardId, id), mode, overrides: ct?.overrides }];
        })
      : [];
  /** Header dan grup Instance panel Design untuk seleksi tunggal master/instance/isi instance. */
  const multiInstances = tab === 'design' && selection.length > 1 && components ? swappableInstances(components, selection) : [];
  const componentPanel: ComponentPanel | undefined =
    multiInstances.length > 0 && components ? {
      kind: 'instances',
      masterName: (() => {
        const ids = selectionMasters(components, multiInstances);
        return ids.length === 1 ? components.masterById.get(ids[0]!)!.name : 'Mixed components';
      })(),
      onSwap: (anchor) => openSwap(multiInstances, anchor),
      onSelectInstances: () => selectInstances(multiInstances),
    } :
    tab === 'design' && selection.length === 1 && selectedId && components ? panelInfo(components, selectedId, index, d, {
      goTo: (id) => locate(id),
      swap: openSwap,
      selectInstances,
      detach: detachInstance,
      resetAll: resetAllOverrides,
      select: (address) => setSelection([address]),
    }) : undefined;
  /** Target seksi Export (desain viewer-panel-redesign): seleksi tunggal node tersimpan (bukan alamat komposit). */
  const exportSel =
    selection.length === 1 && selectedId && !isComposite(selectedId)
      ? (() => {
          const info = index.get(selectedId);
          return info ? { boardId: info.boardId, nodeId: selectedId, name: info.name } : undefined;
        })()
      : undefined;
  // Rename file inline (klik dua kali judul di kiri atas). Room bersama tidak bisa di-rename dari sini.
  const canRenameFile = !room.joined && !preview && !offline;
  // `fileName` (nama tampilan case-sensitive) dideklarasikan di atas lewat useDocName.
  const commitTitle = async () => {
    if (titleEdit === undefined || titleBusy) return;
    const name = titleEdit.trim();
    // Nama sama persis (termasuk huruf besar/kecil) → tidak ada yang diubah; beda huruf saja tetap disimpan.
    if (!name || name === fileName) return setTitleEdit(undefined);
    setTitleBusy(true);
    try {
      await api.renameFile(slug, name);
      setTitleEdit(undefined);
    } catch (e) {
      setToast(fileErrorText(e, 'rename', slugify(name), errorText));
      setTitleEdit(undefined);
    } finally {
      setTitleBusy(false);
    }
  };
  const meta = previewDoc
    ? `Previewing rev ${d.rev} · latest ${latestDoc.rev}`
    : fileMeta(histInfo, latestDoc.pages.reduce((n, p) => n + p.children.length, 0), loadedAt, (t) => relativeTime(t, now), harnessLabel);
  const assets = leftTab === 'assets' ? collectAssets(d) : [];
  const q = assetQuery.trim().toLowerCase();
  const masters = leftTab === 'assets' ? (components?.masters ?? []).filter((m) => !q || m.name.toLowerCase().includes(q)) : [];
  /** Pohon Layers dari dokumen ter-resolve (isi instance bisa dibuka); resolve gagal → board tersimpan. */
  const treeBoards = ((resolvedShown?.pages.find((p) => p.id === page?.id)?.children ?? page?.children ?? []) as unknown as TreeNode[]);
  /** Pilih halaman dari Pages: seleksi di halaman lain dilepas (Inspect tidak menampilkan node yang tidak terlihat). */
  /** Copy as SVG: route ekspor SVG daemon hanya menerima path, frame, dan board tersimpan. */
  const svgCopyable = (id: string) => !id.includes('/') && ['path', 'frame', 'board'].includes(index.get(id)?.type ?? '');
  /** Item Quick actions (⌘/): aksi edit (status dari seleksi saat ini), clipboard, seleksi, tampilan, halaman, layer. */
  const quickItems = (): QuickItem[] => {
    const scene = sceneRef.current?.() ?? [];
    const enabled = editable && !preview ? actionState(scene, selection) : NO_ACTIONS;
    const out: QuickItem[] = EDIT_ACTIONS.map((a) => ({ id: `a:${a}`, label: ACTION_META[a].label, group: 'Actions', hint: ACTION_META[a].shortcut ?? ACTION_META[a].hint, disabled: !enabled[a], run: () => runAction(a) }));
    const MOD = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl+';
    out.push(
      { id: 'c:copy', label: 'Copy', group: 'Clipboard', hint: `${MOD}C`, disabled: !selection.length, run: () => copySelection(false) },
      { id: 'c:svg', label: 'Copy as SVG', group: 'Clipboard', disabled: selection.length !== 1 || !svgCopyable(selection[0]!), run: () => copyAs('svg', selection) },
      { id: 'c:css', label: 'Copy as CSS', group: 'Clipboard', disabled: selection.length !== 1, run: () => copyAs('css', selection) },
      { id: 'c:paste', label: 'Paste', group: 'Clipboard', hint: `${MOD}V`, disabled: !editable || !!preview, run: () => void pasteFromMenu() },
      { id: 's:all', label: 'Select all', group: 'Selection', hint: `${MOD}A`, run: () => setSelection(selectAllIds(sceneRef.current?.() ?? [], selectionRef.current)) },
      { id: 's:inverse', label: 'Select inverse', group: 'Selection', disabled: !selection.length, run: () => setSelection(selectInverseIds(sceneRef.current?.() ?? [], selectionRef.current)) },
      {
        id: 's:similar',
        label: 'Select matching layers',
        group: 'Selection',
        disabled: !selection.length,
        run: () => {
          const dd = docRef.current;
          if (dd) setSelection(selectSimilarIds(sceneRef.current?.() ?? [], selectionRef.current, (id) => similarSig(findNode(dd, id))));
        },
      },
      {
        id: 's:instances',
        label: 'Select all instances',
        group: 'Selection',
        disabled: !!preview || !latestComponents || !selectionMasters(latestComponents, selection).length,
        run: () => selectInstances(selectionRef.current),
      },
      {
        id: 'a:swap',
        label: 'Swap component…',
        group: 'Actions',
        disabled: !editable || !!preview || !latestComponents || !swappableInstances(latestComponents, selection).length,
        run: () => openSwap(selectionRef.current, { x: window.innerWidth / 2 - 130, y: Math.round(window.innerHeight * 0.2) }),
      },
      { id: 'a:proto', label: 'Create prototype', group: 'Actions', hint: 'Copies a prompt', disabled: !editable || !!preview || !menuBoard, run: () => menuBoard && copyPrototypePrompt(menuBoard) },
      ...(showApp ? [{ id: 'a:app', label: 'Show running app…', group: 'Actions' as const, disabled: !editable || !!preview, run: showApp }] : []),
      { id: 'v:shortcuts', label: 'Keyboard shortcuts', group: 'View', run: () => setShortcutsOpen(true) },
      { id: 'v:outline', label: 'Toggle outline mode', group: 'View', run: () => setOutline((o) => !o) },
      { id: 'v:comments', label: 'Show/hide comments', group: 'View', run: () => setCommentsHidden((h) => !h) },
      { id: 'v:proto', label: 'Switch Design / Prototype', group: 'View', run: () => setTab((t) => (t === 'prototype' ? 'design' : 'prototype')) },
      { id: 'v:present', label: 'Present', group: 'View', run: () => (location.hash = presentHash(slug)) },
    );
    for (const pg of d.pages) out.push({ id: `p:${pg.id}`, label: `Go to ${pg.name}`, group: 'Pages', run: () => choosePage(pg.id) });
    for (const info of index.values()) if (!info.id.includes('/')) out.push({ id: `l:${info.id}`, label: info.name, group: 'Layers', hint: info.type, run: () => select(info.id) });
    return out;
  };
  const choosePage = (id: string) => {
    setPageId(id);
    const i = d.pages.findIndex((p) => p.id === id);
    setSelectedId((sel) => (sel && index.get(sel)?.pageIndex !== i ? undefined : sel));
  };
  const hasLive = views.some((v) => v.live);
  /** Locate di Agent Commit Row: pilih node lalu geser kamera ke board-nya bila belum terlihat (mekanisme Focus). */
  const locate = (id: string) => {
    const info = index.get(id);
    if (!info || preview) return;
    select(id);
    setFocus({ boardId: info.boardId, nonce: Date.now() });
  };
  /** Badge "Selection shared with agents" (desain RIpNN): seleksi tidak kosong dan ada agen Live pada dokumen ini. */
  const shareBadge = selection.length > 0 && !preview && !offline && hasLive ? shareBadgeText(selectedId ? index.get(selectedId)?.name : undefined, selection.length) : undefined;
  /** Rev terakhir tiap board berubah (≤ rev dokumen): PNG board lain dipakai ulang dari cache. */
  const onCanvasInsert = (kind: InsertKind, at: InsertPoint) => {
    // Alat Text: warna teks mengikuti latar di titik sisip (latar gelap → putih).
    if (kind === 'text' && at.ink) insert(canvasInsertTarget(kind, at, boards, page), { textColor: at.ink });
    else beginInsert(canvasInsertTarget(kind, at, boards, page));
  };
  /** Pilih preset perangkat saat tool Frame (spec-viewer-device-presets): board preset di kanan board terakhir halaman aktif. */
  const onFramePreset = (preset: BoardPreset) => {
    if (!page) return;
    // Paritas Figma: memilih ukuran dari panel kanan membuat frame lalu kembali ke Select (frame baru terpilih).
    canvasTool.current?.('select');
    const { code, description } = insertBoardPlaced(page.id, boards, preset);
    void runEdit(code, description, (id) => {
      if (!id) return;
      pendingSelect.current = id;
      setSelectedId(id);
    });
  };
  /** Menu "+": board terpilih (atau board pertama halaman) di kiri atas + 40px; tanpa board → Frame jadi board baru di halaman aktif. */
  const menuBoard = (selectedInfo && realBoards.find((b) => b.id === selectedInfo.boardId)) ?? realBoards[0];
  const onMenuInsert = (kind: InsertKind) => {
    const t = menuInsertTarget(kind, menuBoard, boards, page);
    if (t) beginInsert(t);
  };
  const boardRevs: Record<string, number> = {};
  for (const b of boards) boardRevs[b.id] = Math.min(d.rev, Math.max(baseRev, touched[b.id] ?? -1));

  // ---- Komentar (story 9.4) ----
  // Thread hidup di root dokumen (skema v10), jadi ikut termuat bersama dokumen: tulisan baru/event `change` dari
  // jendela lain sudah memicu `loadDoc`, tidak perlu fetch list terpisah. Nama halaman/layer untuk panel diambil
  // dari `index`/`d.pages` yang sudah ada; `nodeName`/`pageName` server dipakai sebagai fallback saja.
  const commentThreads = (latestDoc.comments ?? []) as CommentThread[];
  /** Satu permintaan tulis komentar: busy selama request, sukses → muat ulang (rev/event sendiri ter-filter), gagal → toast. */
  const commentWrite = <T,>(fn: () => Promise<T>, after?: (r: T) => void) => {
    if (commentBusy) return Promise.resolve(undefined as T); // satu tulis komentar per waktu (input sudah disabled).
    editing.current++;
    setCommentBusy(true);
    return fn().then(
      (r) => {
        editing.current--;
        setCommentBusy(false);
        after?.(r);
        loadDoc(true);
      },
      (e) => {
        editing.current--;
        setCommentBusy(false);
        setToast(e instanceof ApiError ? failureText(e.message, e.hint) : errorText(e));
      },
    );
  };
  /** Tap tool Comment di titik halaman: buka draft (popover yang terbuka digantikan draft baru). */
  const onCommentAt = ({ x, y, nodeId, prototype }: { x: number; y: number; nodeId?: string; prototype?: CommentPrototype }) => {
    if (commentDraft) return; // draft terbuka: jangan timpa — teks yang sedang diketik hilang.
    setOpenThreadId(undefined);
    setCommentDraft({ x, y, ...(nodeId !== undefined ? { nodeId } : {}), ...(prototype ? { prototype } : {}), pageId: page?.id });
  };
  const submitComment = (text: string) => {
    const draft = commentDraft;
    if (!draft) return;
    // x/y halaman selalu dikirim (juga saat nodeId): server memakai posisi tersimpan node yang parent-relatif,
    // dan pin jatuh di koordinat salah bila geometri live tak ada (halaman lain / render mati).
    const body: Parameters<typeof api.addComment>[1] = {
      text,
      x: draft.x,
      y: draft.y,
      ...(draft.pageId !== undefined ? { pageId: draft.pageId } : {}),
      ...(draft.nodeId !== undefined ? { nodeId: draft.nodeId } : {}),
      ...(draft.prototype ? { prototype: draft.prototype } : {}),
    };
    return commentWrite(
      () => api.addComment(slug, body),
      (r) => {
        setCommentDraft(undefined);
        setOpenThreadId(r.thread.id);
      },
    );
  };
  const replyComment = (threadId: string, text: string) => commentWrite(() => api.replyComment(slug, threadId, text));
  const deleteComment = (threadId: string) =>
    commentWrite(
      () => api.deleteComment(slug, threadId),
      (r) => setOpenThreadId((id) => (id === r.threadId ? undefined : id)),
    );
  const resolveComment = (threadId: string, resolved: boolean) =>
    commentWrite(
      () => api.resolveComment(slug, threadId, resolved),
      (r) => setOpenThreadId((id) => (id === r.threadId && r.status === 'resolved' && !showResolved ? undefined : id)),
    );
  // Mailbox "Ask agent to fix" (spec-comment-to-fix): minta/batal lewat route fix; sukses → muat ulang seperti tulis lain.
  const requestFix = (threadId: string, agent?: string) => commentWrite(() => api.requestFix(slug, threadId, agent));
  const cancelFix = (threadId: string) => commentWrite(() => api.cancelFix(slug, threadId));
  /** Error prototype → thread di prototype itu + permintaan fix; error yang sama memakai thread terbuka yang sudah ada. */
  const askPrototypeFix = (p: CodePrototype, message: string, path?: string) => {
    const text = `${p.url !== undefined ? 'App' : 'Prototype'} error: ${message}`.slice(0, COMMENT_TEXT_MAX);
    const old = commentThreads.find((t) => t.status === 'open' && t.prototype?.id === p.id && t.messages[0]!.text === text);
    setCommentsHidden(false);
    setCommentDraft(undefined);
    void commentWrite(async () => {
      const id = old?.id ?? (await api.addComment(slug, { text, prototype: { id: p.id, ...(path !== undefined ? { path } : {}) } })).thread.id;
      setOpenThreadId(id);
      // Thread sudah tersimpan walau permintaan fix gagal: dokumen tetap dimuat ulang supaya percobaan berikutnya memakainya.
      if (old?.fixRequest?.status !== 'open') await api.requestFix(slug, id).catch((e) => setToast(e instanceof ApiError ? failureText(e.message, e.hint) : errorText(e)));
    });
  };
  /** Copy prompt = fallback manual: teks yang sama dengan pesan prompt daemon, ke clipboard + toast. */
  const copyFixPrompt = (t: CommentThread) => {
    navigator.clipboard
      .writeText(fixPromptText(slug, t, undefined, latestDoc.codePrototypes?.find((p) => p.id === t.prototype?.id)?.url))
      .then(
        () => setToastState({ message: 'Fix prompt copied to clipboard', kind: 'info' }),
        () => setToast('Couldn’t copy to the clipboard. Select the text and copy it manually.'),
      );
  };
  /** Copy prototype prompt (spec-code-prototype): prototype dibuat agen, jadi aplikasi hanya menyalin promptnya. */
  const copyPrototypePrompt = (board: { id: string; name: string }) => {
    void copyText(createPrototypePrompt(slug, board)).then(
      () => setToastState({ message: 'Prompt copied. Paste it to your agent.', kind: 'info' }),
      () => setToast('Couldn’t copy to the clipboard.'),
    );
  };
  /** Aplikasi berjalan butuh lakard di komputer ini: bukan klien web, bukan workspace cloud. */
  const readOnlyReason = preview ? 'Not available while previewing a version' : viewOnly ? 'You can only view this file' : 'lakard is offline';
  // Impor dan paste dikerjakan lakard; web client tanpa lakard tidak memilikinya.
  const importActions = isWebHost() ? undefined : { onImportUrl: () => setImportUrlOpen(true), onCapture: () => setCaptureOpen(true) };
  const showApp = isWebHost() || cloudWorkspace !== false ? undefined : () => setAppDialog({});
  const submitApp = ({ url, width, height }: { url: string; width: number; height: number }) => {
    const old = appDialog?.edit;
    allowApp(url);
    if (old) {
      const patch = { url, ...(old.url !== undefined && old.name === appName(old.url) ? { name: appName(url) } : {}) };
      if (url !== old.url) void commitOps([{ op: 'updateCodePrototype', id: old.id, patch }], `Change address of ${old.name}`);
      return;
    }
    if (!page) return;
    const others = [...boards, ...(latestDoc.codePrototypes ?? []).filter((p) => p.pageId === page.id)];
    const from = menuBoard ?? others[0];
    const id = newId();
    const prototype = { id, pageId: page.id, name: appName(url), ...(from ? duplicateSpot(from, others, { width, height }) : { x: 0, y: 0 }), width, height, url };
    setRevealPrototype(id);
    void commitOps([{ op: 'addCodePrototype', prototype }], `Show app ${prototype.name}`);
  };
  /** Opsi menu "Choose agent": nama harness agen Live pada dokumen ini (unik, urut). */
  const fixAgents = [...new Set(views.filter((v) => v.live).map((v) => whoOf(v.session)).filter((n): n is string => n !== undefined))].sort();
  /** Klik thread di panel: pindah ke halamannya, buka popover, dan fokus board pemilik pin (mekanisme Focus). */
  const openCommentThread = (t: CommentThread) => {
    if (preview) return;
    if (!latestDoc.pages.some((p) => p.id === t.pageId)) {
      setToast('This page no longer exists');
      return;
    }
    setCommentDraft(undefined);
    if (t.pageId !== page?.id) setPageId(t.pageId);
    setOpenThreadId(t.id);
    const info = t.nodeId ? index.get(t.nodeId) : undefined;
    const tBoards = (latestDoc.pages.find((p) => p.id === t.pageId)?.children ?? []) as unknown as { id: string; x: number; y: number; width: number | 'hug'; height: number | 'hug' }[];
    const host = tBoards.find((b) => typeof b.width === 'number' && typeof b.height === 'number' && t.x >= b.x && t.x <= b.x + b.width && t.y >= b.y && t.y <= b.y + b.height);
    const boardId = info?.boardId ?? host?.id;
    if (boardId) setFocus({ boardId, nonce: Date.now() });
  };
  /** Props layer komentar Canvas: disembunyikan saat pratinjau versi (dokumen bukan terkini). */
  const canvasComments: CanvasComments | undefined = preview
    ? undefined
    : {
        threads: commentThreads.filter((t) => t.pageId === page?.id),
        showResolved,
        openId: openThreadId,
        draft: commentDraft && commentDraft.pageId === page?.id ? commentDraft : undefined,
        busy: commentBusy,
        onOpen: setOpenThreadId,
        onReply: replyComment,
        onResolve: resolveComment,
        onDelete: deleteComment,
        onRequestFix: requestFix,
        onCancelFix: cancelFix,
        onCopyPrompt: copyFixPrompt,
        fixAgents,
        onDraftSubmit: submitComment,
        onDraftCancel: () => setCommentDraft(undefined),
      };
  const pageNameOf = (id: string) => latestDoc.pages.find((p) => p.id === id)?.name;

  /** Pilih tab panel; sheet mobile yang collapsed terbuka ke half. */
  const openTab = (t: Tab) => {
    setTab(t);
    setSheet(sheetForTab);
  };
  /** Tutup panel fokus (Comments/Version history/Activity) → kembali ke Design; pratinjau versi ikut berakhir. */
  const closeMenuPanel = () => {
    if (tab === 'comments') {
      // Keluar dari mode komentar: Canvas kembali ke Select → onToolChange mengembalikan tab sebelumnya.
      setExitComment(Date.now());
      setCommentMode(false);
      return;
    }
    if (tab === 'history') setPreview(undefined);
    setTab('design');
  };
  closeMenuPanelRef.current = closeMenuPanel;

  // Chip peer room (collab story 5): klik = Follow; tombol Spotlight di ujung. Topbar (mobile) dan pojok canvas (desktop).
  const peerChips =
    roomPeers.length > 0 || viewOnly ? (
          <div className="viewer-peer-chips canvas-overlay-ui" title={room.connected ? 'Room peers' : 'Reconnecting to room…'}>
            {roomPeers.slice(0, PEER_CHIPS_MAX).map((p) => {
              const on = following?.peerId === p.peerId;
              return (
                <button
                  type="button"
                  key={p.peerId}
                  className={`peer-chip ${p.kind} ${p.color}${room.connected ? '' : ' offline'}${on ? ' following' : ''}`}
                  title={on ? `Stop following ${p.name}` : `Follow ${p.name}`}
                  aria-label={on ? `Stop following ${p.name}` : `Follow ${p.name}`}
                  aria-pressed={on}
                  onClick={() => (on ? stopFollowing() : setFollowing({ peerId: p.peerId, spotlight: false }))}
                >
                  {peerInitials(p.name)}
                </button>
              );
            })}
            {roomPeers.length > PEER_CHIPS_MAX && (
              <button
                type="button"
                className="peer-chip more"
                aria-haspopup="dialog"
                aria-expanded={peerListOpen}
                title="Everyone in this room"
                aria-label={`Show all ${roomPeers.length} people in this room`}
                onClick={() => setPeerListOpen((v) => !v)}
              >
                +{roomPeers.length - PEER_CHIPS_MAX}
              </button>
            )}
            {viewOnly && (
              <span className="peer-view-only" title="You joined with a view link. Ask for an edit link to make changes.">
                <Icon name="eye" size={12} />
                View only
              </span>
            )}
            {followersNote && (
              <span className="peer-followers" role="status" aria-label={followersNote} title={followersNote}>
                <Icon name="eye" size={12} />
                {/* Desktop: kalimat; mobile (topbar sempit): jumlah saja. */}
                <span className="peer-followers-text">{followers.length === 1 ? followersNote : `${followers.length} following`}</span>
                <span className="peer-followers-count">{followers.length}</span>
              </span>
            )}
            {!viewOnly && (
              <button
                type="button"
                className={`peer-spotlight${spotlighting ? ' on' : ''}`}
                aria-pressed={spotlighting}
                title={spotlighting ? 'Stop spotlight' : 'Spotlight me: ask everyone to follow your view'}
                onClick={() => setSpotlighting((v) => !v)}
              >
                <Icon name="radio" size={14} />
                {spotlighting && <span>Spotlighting</span>}
              </button>
            )}
            {peerListOpen && (
              <PeerList
                peers={roomPeers}
                presence={peerPresence}
                pages={current?.pages ?? []}
                pageId={pageId}
                followers={followers}
                following={following?.peerId}
                onFollow={(id) => {
                  if (following?.peerId === id) stopFollowing();
                  else setFollowing({ peerId: id, spotlight: false });
                }}
                onClose={() => setPeerListOpen(false)}
              />
            )}
          </div>
    ) : null;

  return (
    <div ref={viewerRef} className={`viewer sheet-${sheet}${layersOpen ? ' layers-open' : ''}${sidebars.className}`}>
      <header className="viewer-topbar">
        <a className="viewer-topbar-btn" href="#/" aria-label="Back to Dashboard">
          <Icon name="chevronLeft" size={18} />
        </a>
        <button type="button" className="viewer-topbar-file" aria-label="Layers and pages" aria-expanded={layersOpen} onClick={() => setLayersOpen((v) => !v)}>
          <span className="viewer-topbar-title">{fileName}</span>
          <span className="viewer-topbar-page">{previewDoc ? `Previewing rev ${d.rev}` : page?.name}</span>
        </button>
        {/* Chip peer room (collab story 5): bulat = manusia, kotak = agen; maks. 3 lalu "+N". */}
        {peerChips}
        <button type="button" className={`viewer-topbar-btn${tab === 'history' ? ' active' : ''}`} aria-label="Version history" title="Version history" onClick={() => openTab('history')}>
          <Icon name="history" size={18} />
        </button>
        <button type="button" className="viewer-topbar-share" onClick={() => setShareTab('collab')} disabled={preview !== undefined}>
          <Icon name="link" size={14} />
          Share
        </button>
      </header>
      <aside className="layers-panel" tabIndex={-1}>
        <div className="file-header">
          <div className="file-row">
            {titleEdit !== undefined ? (
              <input
                className="file-title-input"
                aria-label="File name"
                value={titleEdit}
                autoFocus
                onFocus={(e) => e.currentTarget.select()}
                onChange={(e) => setTitleEdit(e.currentTarget.value)}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === 'Enter') void commitTitle();
                  else if (e.key === 'Escape') setTitleEdit(undefined);
                }}
                onBlur={() => void commitTitle()}
                disabled={titleBusy}
              />
            ) : (
              <div
                className="file-title"
                title={canRenameFile ? `${fileName} · Double-click to rename` : fileName}
                onDoubleClick={() => canRenameFile && setTitleEdit(fileName)}
              >
                {fileName}
              </div>
            )}
            {/* Web client: menu file (Open/Copy link/Leave room) milik aplikasi desktop — tidak ditampilkan. */}
            {!isWebHost() && (
            <button
              type="button"
              className="file-menu-btn"
              aria-label="File menu"
              aria-haspopup="menu"
              aria-expanded={fileMenu !== undefined}
              onClick={(e) => {
                const r = e.currentTarget.getBoundingClientRect();
                setFileMenu({ x: r.left, y: r.bottom + 6 });
              }}
            >
              <Icon name="chevronDown" size={13} />
            </button>
            )}
          </div>
          {/* Project tempat file ini berada (file tanpa project = Drafts); file tim = nama timnya. */}
          <div className="file-meta" title={previewDoc ? meta : fileTeam ? `Team: ${fileTeam.name}` : room.joined ? 'Shared room' : `Project: ${projectName}`}>
            {previewDoc ? (
              meta
            ) : (
              <>
                <Icon name={fileTeam ? 'users' : room.joined ? 'radio' : 'folder'} size={11} />
                <span>{fileTeam?.name ?? (room.joined ? 'Shared room' : projectName)}</span>
              </>
            )}
          </div>
        </div>
        <div className="panel-tabs" role="tablist">
          <button type="button" role="tab" aria-selected={leftTab === 'layers'} className={`panel-tab${leftTab === 'layers' ? ' active' : ''}`} onClick={() => setLeftTab('layers')}>
            Page
          </button>
          <button type="button" role="tab" aria-selected={leftTab === 'assets'} className={`panel-tab${leftTab === 'assets' ? ' active' : ''}`} onClick={() => setLeftTab('assets')}>
            Assets
          </button>
        </div>
        {leftTab === 'assets' ? (
          <div className="layer-tree assets">
            {/* Komponen lokal (epic komponen story 4, desain C2xbUQ): klik = pilih master, + = sisip instance, drag = drop ke canvas. */}
            <div className="assets-components">
              <label className="assets-search">
                <Icon name="search" size={13} />
                <input type="search" placeholder="Search components" aria-label="Search components" value={assetQuery} onChange={(e) => setAssetQuery(e.currentTarget.value)} />
              </label>
              <div className="assets-group-header">
                <span className="label">Local components</span>
                <span>{components?.masters.length ?? 0}</span>
              </div>
              {masters.length === 0 ? (
                <div className="muted-note">{components?.masters.length ? 'No components match your search.' : 'No components yet. Select layers and choose Create component.'}</div>
              ) : (
                masters.map((m) => (
                  <div
                    key={m.id}
                    role="button"
                    tabIndex={0}
                    className={`component-card${m.id === selectedId ? ' selected' : ''}`}
                    draggable={editable && !preview}
                    onDragStart={(e) => {
                      e.dataTransfer.setData(COMPONENT_DRAG_TYPE, m.id);
                      e.dataTransfer.effectAllowed = 'copy';
                    }}
                    onClick={() => select(m.id)}
                    onKeyDown={(e) => {
                      if (e.target !== e.currentTarget) return;
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        select(m.id);
                      }
                    }}
                  >
                    <span className="component-card-thumb">
                      <Icon name="component" size={13} />
                    </span>
                    <span className="component-card-info">
                      <strong>{m.name}</strong>
                      <span>
                        {instancesText(m.instances.length)} · {m.boardName}
                      </span>
                    </span>
                    <button
                      type="button"
                      className="component-card-insert"
                      title={editable ? `Insert ${m.name}` : preview ? 'Not available while previewing a version' : 'lakard is offline'}
                      aria-label={`Insert ${m.name}`}
                      disabled={!editable}
                      onClick={(e) => {
                        e.stopPropagation();
                        if (latestComponents) insertInstance(m.id, instanceTarget(latestComponents, m.id, selectedId, realBoards[0]?.id));
                      }}
                    >
                      <Icon name="plus" size={12} />
                    </button>
                  </div>
                ))
              )}
              <div className="assets-hint">
                <Icon name="mousePointerClick" size={13} />
                <span>Drag a component onto the canvas, or click + to insert an instance into the selected frame.</span>
              </div>
            </div>
            <div className="section-header">
              <span className="section-label">Images &amp; icons</span>
            </div>
            {assets.length === 0 ? (
              <div className="muted-note">No assets yet. Images and icons added to this file show up here.</div>
            ) : (
              assets.map((a) => (
                <div
                  key={a.id}
                  role="button"
                  tabIndex={0}
                  className={`layer-row asset-row${a.id === selectedId ? ' selected' : ''}`}
                  style={{ paddingLeft: 8 }}
                  title={a.where}
                  onClick={() => select(a.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      select(a.id);
                    }
                  }}
                >
                  <Icon name={a.kind === 'image' ? 'image' : 'star'} size={13} className="type-icon" />
                  <span className="layer-label">{a.name}</span>
                  <span className="asset-where">{a.where}</span>
                </div>
              ))
            )}
          </div>
        ) : (
          <>
        <PagesPanel
          pages={d.pages.map((p) => ({ id: p.id, name: p.name, boardCount: p.children.length }))}
          activeId={page?.id}
          editable={editable}
          disabledReason={preview ? 'Not available while previewing a version' : 'lakard is offline'}
          onSelect={choosePage}
          onAdd={addPage}
          onRename={renamePage}
          onMove={movePage}
          onDelete={deletePage}
        />
        <div className="layer-tree">
          <div className="section-header">
            <span className="section-header-left">
              <span className="section-label">Layers</span>
              {shareBadge && (
                <span className="share-badge compact" title={shareBadge}>
                  <Icon name="radio" size={10} />
                  Shared
                </span>
              )}
            </span>
            <AddLayerButton disabled={!editable} disabledReason={readOnlyReason} hasBoard={realBoards.length > 0} onPick={onMenuInsert} {...importActions} onShowApp={showApp} />
          </div>
          {pageKids.length === 0 ? <div className="muted-note">No layers yet</div> : <LayerTree key={page?.id} nodes={treeBoards} kinds={components?.kinds} missing={missingMasters} selectedId={selectedId} selectedIds={selection} selectedPath={selectedInfo} index={index} onSelect={select} onToggle={toggleSelect} onMenu={openLayerMenu} marks={preview ? undefined : marks} renaming={renaming} onRename={renameLayer} onRenameEnd={() => setRenaming(undefined)} onStartRename={editable && !preview ? setRenaming : undefined} onHover={setLayerHover} onDropLayer={editable && !preview ? dropLayer : undefined} onLayerState={editable && !preview ? toggleLayerState : undefined} peers={preview ? undefined : peerLayers} />}
        </div>
          </>
        )}
      </aside>
      <div className="layers-scrim" aria-hidden="true" onClick={() => setLayersOpen(false)} />
      <button type="button" className="layers-toggle" aria-expanded={layersOpen} onClick={() => setLayersOpen((v) => !v)}>
        <Icon name="layers" size={15} />
        <span>Layers</span>
        <Icon name="chevronDown" size={12} className="layers-toggle-chevron" />
      </button>

      <Canvas
        editText={editText}
        onEditTextStarted={clearEditText}
        background={(page as { background?: string } | undefined)?.background}
        key={page?.id}
        camera={page ? getCamera(slug, page.id) : undefined}
        onCamera={(c) => page && saveCamera(slug, page.id, c)}
        slug={slug}
        doc={latestDoc}
        rev={d.rev}
        boardRevs={boardRevs}
        boards={boards}
        onHugHeight={onHugHeight}
        onRootSize={onRootSize}
        presence={presence}
        working={working}
        peers={roomPeers.length > 0 && !cursorsHidden ? canvasPeers : undefined}
        onCursor={room.joined ? publishPresence : undefined}
        onView={room.joined ? publishView : undefined}
        followView={followView}
        onUserCamera={following ? stopFollowing : undefined}
        onChat={room.joined && roomPeers.length > 0 ? onCursorChat : undefined}
        pending={pending}
        fades={fades}
        fadeEpoch={fadeEpoch}
        focus={focus && boards.some((b) => b.id === focus.boardId) ? focus : undefined}
        onFocused={onFocused}
        highlight={highlight}
        onSelect={select}
        selection={selection}
        onSelectIds={selectIds}
        onCommit={commitGesture}
        onCommitCreate={commitCreate}
        onCommitDuplicate={commitDuplicate}
        layerHover={layerHover}
        onPathEdit={setPathEdit}
        shareBadge={shareBadge}
        leadingActions={<SidebarToggle side="right" collapsed={sidebars.collapsed.right} onToggle={() => toggleSidebar('right')} />}
        actions={
          <>
            {peerChips}
            {importActions && <ImportButton disabled={!editable} disabledReason={readOnlyReason} {...importActions} />}
          </>
        }
        trailingActions={
          <button type="button" className="canvas-share-btn canvas-overlay-ui" onClick={() => setShareTab('collab')} title="Invite people to this file">
            Share
          </button>
        }
        canUndo={editable && undoDepth.undo > 0}
        canRedo={editable && undoDepth.redo > 0}
        onUndo={undo}
        onRedo={redo}
        sceneRef={sceneRef}
        viewRef={viewRef}
        onSceneChange={onSceneChange}
        onContextMenu={(x, y, ids) => setEditMenu({ x, y, ids })}
        components={latestComponents}
        pastedTag={pasteToast?.report.kind === 'html' && pasteToast.nodeId ? { id: pasteToast.nodeId, label: pasteToast.layer } : undefined}
        onDropFiles={editable && !preview ? (files, at) => placeImages(rasterImages(files).length ? rasterImages(files) : files, at) : undefined}
        onDropComponent={(id, at) => latestComponents && insertInstance(id, dropTarget(latestComponents, id, sceneRef.current?.() ?? [], at))}
        onExportCode={openCodeExport}
        preview={canvasPreview}
        editable={editable}
        onInsert={onCanvasInsert}
        onToolChange={(t) => {
          setFrameTool(t === 'frame');
          setCommentMode(t === 'comment');
        }}
        commentRequest={commentRequest}
        exitComment={exitComment}
        toolRef={canvasTool}
        onToast={showActionToast}
        stale={offline ? relativeTime(lastSync.current, now) : undefined}
        comments={commentsHidden ? undefined : canvasComments}
        followAgent={follow && hasLive}
        pageId={page?.id}
        outline={outline}
        // Web client (app.lakar.dev): komentar belum didukung backend in-browser — tool Comment disembunyikan.
        onCommentAt={isWebHost() ? undefined : onCommentAt}
        onPrototypeError={isWebHost() ? undefined : askPrototypeFix}
        onEditApp={showApp && ((p) => setAppDialog({ edit: p }))}
        onConnectApp={showApp && ((p) => setConnectApp(p.url))}
        onExportPrototype={(p) => setPrototypeExport(p.id)}
        appsSupported={cloudWorkspace !== true}
        revealPrototype={revealPrototype}
        overlay={
          <>
            <SidebarToggle side="left" collapsed={sidebars.collapsed.left} onToggle={() => toggleSidebar('left')} />
            {undoSkipped && <UndoSkippedToast key={undoSkipped.key} toast={undoSkipped} onHistory={() => openTab('history')} onClose={closeUndoSkipped} />}
            {pasteToast && !undoSkipped && <PasteToast key={pasteToast.key} toast={pasteToast} onUndo={undoPaste} onClose={closePasteToast} />}
            {rollback && (
              <div key={rollback.key} className="rollback-toast canvas-overlay-ui" role="alert">
                <Icon name="undo2" size={14} />
                <span>{rollback.text}</span>
              </div>
            )}
            {followedPeer && !preview && (
              <div className={`peer-follow-frame ${followedPeer.color}`} aria-hidden="true" />
            )}
            {followedPeer && !preview && (
              <div className={`peer-follow-pill canvas-overlay-ui ${followedPeer.color}`} role="status">
                <span>{following?.spotlight ? `${followedPeer.name} is spotlighting` : `Following ${followedPeer.name}`}</span>
                <button type="button" onClick={stopFollowing}>
                  {following?.spotlight ? 'Stop following' : 'Stop'}
                </button>
              </div>
            )}
            {spotlighting && !preview && <div className="peer-follow-frame self" aria-hidden="true" />}
            {hasLive && !preview && (
              <button type="button" className={`follow-chip canvas-overlay-ui${follow ? ' on' : ''}`} aria-pressed={follow} onClick={() => setFollow(!follow)}>
                <Icon name="crosshair" size={14} />
                <span>{follow ? 'Following agent' : 'Follow agent'}</span>
              </button>
            )}
          </>
        }
      />

      <BottomSheet
        state={sheet}
        onState={setSheet}
        tabs={panelTabs(tab)}
        tab={tab}
        onTab={openTab}
        {...(MENU_PANELS.has(tab) ? { onClose: closeMenuPanel, closeLabel: `Close ${tab === 'history' ? 'version history' : tab}` } : {})}
      >
        <div className="panel-body" tabIndex={-1}>
          {tab === 'design' && frameTool && editable && <FramePresetsPanel onPick={onFramePreset} onToast={showActionToast} />}
          {tab === 'design' && !(frameTool && editable) && (
            <DesignPanel
              targets={designTargets}
              path={selectedInfo?.path ?? []}
              editable={editable}
              fonts={fonts}
              inspectNode={inspect?.state === 'ok' ? inspect.value.node : undefined}
              rev={d.rev}
              onCommit={commitOps}
              tokenModes={d.tokenModes}
              tokens={d.tokens}
              component={componentPanel}
              componentEdit={componentEdit}
              pathEdit={pathEdit}
              onExportCode={preview ? undefined : openCodeExport}
              align={designTargets.length > 0 ? { enabled: editable ? actionState(sceneRef.current?.() ?? [], selection) : NO_ACTIONS, run: (a) => runAction(a) } : undefined}
              slug={slug}
              doc={latestDoc}
              page={page ? { id: page.id, background: (page as { background?: string }).background } : undefined}
              exportSel={exportSel}
              onImportCss={() => {
                setCssImportCss('');
                setCssImportOpen(true);
              }}
              onImportDtcg={() => setDtcgImportOpen(true)}
              importOpen={cssImportOpen || dtcgImportOpen}
              onToast={showActionToast}
            />
          )}
          {tab === 'comments' && (
            <CommentsPanel threads={commentThreads} currentPageId={page?.id ?? ''} showResolved={showResolved} onShowResolved={setShowResolved} onOpen={openCommentThread} nameOf={(id) => nameOf(id) ?? latestDoc.codePrototypes?.find((p) => p.id === id)?.name} pageNameOf={pageNameOf} disabled={preview !== undefined} />
          )}
          {tab === 'prototype' && <PrototypePanel slug={slug} doc={latestDoc} selection={selection} editable={editable} onCommit={commitOps} />}
          {tab === 'activity' && <ActivityPanel views={views} connected={activity.connected} offline={offline} follow={follow} onFollow={setFollow} nameOf={nameOf} onLocate={locate} />}
          {tab === 'history' && (
            <HistoryPanel
              slug={slug}
              rev={latestDoc.rev}
              previewRev={preview?.entry.rev}
              onPreview={startPreview}
              onRestore={(entry) => {
                setRestoreError(undefined);
                setRestoreAsk(entry);
              }}
              canSave={!preview && !offline && !room.joined}
              saveRequest={saveVersionRequest}
            />
          )}
        </div>
      </BottomSheet>
      <input ref={fileInput} type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden onChange={(e) => onImageFile(e.currentTarget.files?.[0])} />
      {iconAsk && (
        <IconPicker
          title="Insert icon"
          doc={latestDoc}
          editable={editable}
          onCommit={commitOps}
          onClose={() => setIconAsk(undefined)}
          onPick={(icon) => {
            const t = iconAsk;
            setIconAsk(undefined);
            insert(t, { icon });
          }}
        />
      )}
      {/* Pita track grid di canvas saat daftar track tampil di panel Design (spec-design-batch item 2). */}
      {!preview && <GridTrackOverlay />}
      {toast && <Toast toast={toast} onClose={closeToast} />}
      {codeExport && !preview && <CodeExportDialog doc={latestDoc} nodeId={codeExport.id} initialTarget={codeExport.target} onClose={() => setCodeExport(undefined)} />}
      {prototypeExport !== undefined &&
        !preview &&
        latestDoc.codePrototypes?.filter((p) => p.id === prototypeExport).map((p) => <PrototypeExportDialog key={p.id} prototype={p} onClose={() => setPrototypeExport(undefined)} />)}
      {shareTab === 'snapshot' && !preview && <ShareDialog slug={slug} onTab={setShareTab} onClose={() => setShareTab(undefined)} />}
      {shareTab === 'collab' && !preview && (
        <CollabShareDialog key={slug} slug={slug} isRoom={room.joined} people={sharePeople} initialAccess={shareAccess} onTab={setShareTab} onClose={() => setShareTab(undefined)} />
      )}
      {cssImportOpen && !preview && (
        <ImportCssDialog
          doc={latestDoc}
          editable={editable}
          initialCss={cssImportCss}
          onImport={async (build) => {
            const b = build(latestDoc);
            if ('error' in b) return b.error;
            const r = await applyEdit(b.ops, b.label);
            if (!r) return 'Import failed. Your tokens were not changed.';
            if (b.counts) importToast(b.counts, b.css ?? '');
            return undefined;
          }}
          onClose={() => setCssImportOpen(false)}
        />
      )}
      {dtcgImportOpen && !preview && (
        <ImportDtcgDialog
          doc={latestDoc}
          editable={editable}
          onImport={async (build) => {
            const b = build(latestDoc);
            if ('error' in b) return b.error;
            return (await commitOps(b.ops, b.label)) ? undefined : 'Import failed. Your tokens were not changed.';
          }}
          onClose={() => setDtcgImportOpen(false)}
        />
      )}
      {swap && latestComponents && editable && (
        <SwapPicker
          anchor={swap.anchor}
          masters={swapCandidates(latestComponents, swap.ids)}
          current={(() => {
            const used = selectionMasters(latestComponents, swap.ids);
            return used.length === 1 && swap.ids.every((id) => latestComponents.instances.get(id)?.variant === undefined) ? used[0] : undefined;
          })()}
          title={swap.ids.length === 1 ? 'Swap component' : `Swap ${swap.ids.length} instances`}
          onPick={(id) => swapInstances(swap.ids, id)}
          onClose={() => setSwap(undefined)}
        />
      )}
      {editMenu && (
        <EditMenu
          x={editMenu.x}
          y={editMenu.y}
          enabled={editable ? actionState(sceneRef.current?.() ?? [], editMenu.ids) : NO_ACTIONS}
          onAction={(a) => runAction(a, editMenu.ids)}
          onClose={() => setEditMenu(undefined)}
          clipboard={
            preview
              ? undefined
              : {
                  copy: editMenu.ids.length ? () => copySelection(false) : null,
                  paste: editable ? () => void pasteFromMenu() : null,
                  copySvg: editMenu.ids.length === 1 && svgCopyable(editMenu.ids[0]!) ? () => copyAs('svg', editMenu.ids) : null,
                  copyCss: editMenu.ids.length === 1 ? () => copyAs('css', editMenu.ids) : null,
                }
          }
          onSwap={editable && !preview && latestComponents && swappableInstances(latestComponents, editMenu.ids).length ? () => openSwap(editMenu.ids, { x: editMenu.x, y: editMenu.y }) : undefined}
          onSelectInstances={!preview && latestComponents && selectionMasters(latestComponents, editMenu.ids).length ? () => selectInstances(editMenu.ids) : undefined}
          onExportCode={preview ? undefined : editMenu.ids.length === 1 ? () => editMenu.ids[0] !== undefined && openCodeExport(editMenu.ids[0]) : null}
          onCreatePrototype={(() => {
            const b = editable && !preview && editMenu.ids.length === 1 ? realBoards.find((x) => x.id === editMenu.ids[0]) : undefined;
            return b && (() => copyPrototypePrompt(b));
          })()}
          onAddComment={editable && !preview ? () => setCommentRequest({ x: editMenu.x, y: editMenu.y, n: Date.now() }) : undefined}
          onSection={
            preview || !editable || !editMenu.ids.some((id) => realBoards.some((b) => b.id === id))
              ? undefined
              : {
                  current: (() => {
                    const sel = editMenu.ids.map((id) => realBoards.find((b) => b.id === id)).filter((b): b is (typeof boards)[number] => b !== undefined).map((b) => (b as { section?: string }).section);
                    return sel.length > 0 && sel.every((n) => n === sel[0]) ? (sel[0] ?? null) : null;
                  })(),
                  set: (name) =>
                    void commitOps(
                      editMenu.ids.filter((id) => realBoards.some((b) => b.id === id)).map((id) => ({ op: 'update' as const, id, patch: { section: name } })),
                      name ? `Move to section "${name}"` : 'Remove from section',
                    ),
                }
          }
        />
      )}
      {connectApp !== undefined && <ConnectAppDialog url={connectApp} onClose={() => setConnectApp(undefined)} />}
      {appDialog && <AppPreviewDialog initial={appDialog.edit?.url} onSubmit={submitApp} onClose={() => setAppDialog(undefined)} />}
      {importUrlOpen && <ImportUrlDialog busy={importingUrl} onSubmit={importPage} onClose={() => setImportUrlOpen(false)} onCapture={() => { setImportUrlOpen(false); setCaptureOpen(true); }} />}
      {captureOpen && <CaptureDialog onClose={() => setCaptureOpen(false)} />}
      {fileMenu && (
        <FileMenu
          target={{ slug, x: fileMenu.x, y: fileMenu.y }}
          archived={false}
          remote={room.joined}
          port={Number(location.port) || undefined}
          onClose={() => setFileMenu(undefined)}
          onError={setToast}
          panels={{ active: tab === 'activity' || tab === 'history' ? tab : undefined, onOpen: openTab }}
        />
      )}
      {restoreAsk && <RestoreDialog entry={restoreAsk} busy={restoring} error={restoreError} onCancel={() => !restoring && setRestoreAsk(undefined)} onConfirm={() => restore(restoreAsk)} />}
      {shortcutsOpen && <ShortcutsModal onClose={() => setShortcutsOpen(false)} />}
      {quickOpen && <QuickActions items={quickItems()} onClose={() => setQuickOpen(false)} />}
    </div>
  );
}

/** Konfirmasi singkat Restore: versi dipulihkan sebagai revisi baru, riwayat tidak dihapus. */
function RestoreDialog({ entry, busy, error, onCancel, onConfirm }: { entry: HistoryEntry; busy: boolean; error: string | undefined; onCancel: () => void; onConfirm: () => void }) {
  return (
    <Modal label="Restore version" onClose={onCancel} className="small confirm">
      <span className="confirm-icon neutral">
        <Icon name="rotateCcw" size={18} />
      </span>
      <div className="modal-text">
        <h2>Restore rev {entry.rev}?</h2>
        <p>“{entry.description}” becomes a new revision on top of the history. Nothing is deleted, and agents continue from the restored version.</p>
      </div>
      {error && <div className="modal-error">{error}</div>}
      <div className="modal-buttons">
        <button type="button" className="btn" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
        <button type="button" data-autofocus className="btn primary" disabled={busy} onClick={onConfirm}>
          {busy ? 'Restoring…' : 'Restore'}
        </button>
      </div>
    </Modal>
  );
}

/** Tanda tangan "layer serupa" (⌥⌘A): tipe + fill utama + stroke + gaya teks / ikon / master instance. */
function similarSig(n: unknown): string | undefined {
  if (!n || typeof n !== 'object') return undefined;
  const o = n as { type?: string; fills?: { type?: string; color?: unknown }[]; stroke?: { color?: unknown }; size?: unknown; weight?: unknown; font?: unknown; icon?: unknown; ref?: unknown; component?: unknown };
  const f = o.fills?.[0];
  const fill = f ? `${f.type ?? ''}:${JSON.stringify(f.color ?? '')}` : '';
  const text = o.type === 'text' ? `${JSON.stringify(o.size ?? '')}/${JSON.stringify(o.weight ?? '')}/${JSON.stringify(o.font ?? '')}` : '';
  const extra = `${o.type === 'icon' ? JSON.stringify(o.icon ?? '') : ''}${typeof o.ref === 'string' ? `ref:${o.ref}` : ''}`;
  return `${o.type ?? ''}|${fill}|${JSON.stringify(o.stroke?.color ?? '')}|${text}|${extra}`;
}

function LayerTree({
  nodes,
  selectedId,
  selectedIds,
  selectedPath,
  index,
  onSelect,
  onToggle,
  onMenu,
  marks,
  kinds,
  missing,
  renaming,
  onRename,
  onRenameEnd,
  onStartRename,
  onHover,
  onDropLayer,
  onLayerState,
  peers,
}: {
  /** Peer room yang memilih/mengedit tiap node (titik warna peer di ujung baris, ala Figma). */
  peers?: ReadonlyMap<string, readonly LayerPeer[]> | undefined;
  /** Tombol mata/gembok saat hover baris (Figma): toggle hidden/locked node tersimpan. */
  onLayerState?: ((id: string, kind: 'hide' | 'lock') => void) | undefined;
  /** Dobel-klik nama baris (Figma): mulai rename inline baris itu. */
  onStartRename?: ((id: string) => void) | undefined;
  /** Pointer masuk/keluar baris: layer itu disorot di canvas (undefined = tidak ada). */
  onHover?: ((id: string | undefined) => void) | undefined;
  /** Drag baris dilepas pada baris lain (Figma): urutan/parent baru; undefined = drag nonaktif. */
  onDropLayer?: ((dragId: string, targetId: string, zone: LayerDropZone) => void) | undefined;
  /** Master/instance tersimpan (epic komponen story 4): ikon component/diamond ungu. */
  kinds?: ReadonlyMap<string, 'master' | 'instance'> | undefined;
  /** Id instance yang masternya hilang (spec-layer-type-icons): ikon diamond putus-putus --danger. */
  missing?: ReadonlySet<string> | undefined;
  /** Klik kanan baris: menu aksi edit (story 6) di (x, y). */
  onMenu?: (id: string, x: number, y: number) => void;
  nodes: TreeNode[];
  selectedId: string | undefined;
  /** Semua node terpilih (seleksi banyak dari canvas); tanpa ini hanya `selectedId`. */
  selectedIds?: readonly string[];
  /** Shift-klik baris: tambah/kurangi seleksi. */
  onToggle?: (id: string) => void;
  selectedPath: NodeInfo | undefined;
  index: Map<string, NodeInfo>;
  onSelect: (id: string) => void;
  /** State agen per baris (aplikasi 5): agent (working), created (slide-in), changed (titik memudar). */
  marks?: ReadonlyMap<string, LayerMarkInfo> | undefined;
  /** Baris yang sedang di-rename inline (Ctrl/⌘+R); labelnya menjadi input. */
  renaming?: string | undefined;
  /** Commit rename: dipanggil dengan (id, nama baru); nama sama/kosong → tanpa tulis di pemanggil. */
  onRename?: ((id: string, name: string) => void) | undefined;
  /** Tutup input rename (sesudah commit atau Escape/blur batal). */
  onRenameEnd?: (() => void) | undefined;
}) {
  // Baris section virtual (board.section, spec-layer-type-icons): pengelompokan visual; state lipat lokal.
  const top = useMemo(() => groupTopLevel(nodes), [nodes]);
  const [open, setOpen] = useState<Set<string>>(() => new Set([...nodes.map((n) => n.id), ...top.filter((t): t is Extract<TopLevel, { kind: 'section' }> => t.kind === 'section').map((t) => sectionKey(t.name))]));
  // Buka leluhur node terpilih (mis. dipilih dari Checks) supaya barisnya terlihat.
  useEffect(() => {
    if (!selectedPath) return;
    const anc: string[] = [];
    for (let p = selectedPath.parentId; p; p = index.get(p)?.parentId) anc.push(p);
    // Baris section pembungkus board terpilih ikut dibuka bila terlipat.
    for (const t of top) if (t.kind === 'section' && t.boards.some((b) => b.id === selectedPath.boardId)) anc.push(sectionKey(t.name));
    if (anc.some((id) => !open.has(id))) setOpen((prev) => new Set([...prev, ...anc]));
  }, [selectedPath]);
  // Gulir ke baris terpilih begitu barisnya ADA: node hasil paste/sisip baru muncul sesudah dokumen dimuat ulang, jadi
  // permintaan reveal disimpan sampai barisnya dirender (bukan hanya saat id berubah).
  const reveal = useRef<string | undefined>(undefined);
  useEffect(() => {
    reveal.current = selectedId;
  }, [selectedId]);
  useEffect(() => {
    const id = reveal.current;
    if (!id) return;
    const row = document.querySelector(`[data-layer="${CSS.escape(id)}"]`);
    if (!row) return;
    reveal.current = undefined;
    row.scrollIntoView?.({ block: 'nearest' });
  }, [selectedId, open, nodes]);

  const toggle = (id: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  /** Alt+klik panah (Figma): buka/tutup node beserta seluruh turunannya. */
  const toggleDeep = (n: TreeNode) =>
    setOpen((prev) => {
      const next = new Set(prev);
      const ids: string[] = [];
      const collect = (x: TreeNode) => {
        if (x.children?.length) ids.push(x.id);
        for (const c of x.children ?? []) collect(c);
      };
      collect(n);
      const opening = !prev.has(n.id);
      for (const id of ids) {
        if (opening) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  // Drag baris (Figma): baris yang di-drag dan zona lepas di baris tujuan (garis atas/bawah atau sorot kontainer).
  const [dragging, setDragging] = useState<{ id: string; board: boolean } | undefined>(undefined);
  const [dropAt, setDropAt] = useState<{ id: string; zone: LayerDropZone } | undefined>(undefined);
  const endDrag = () => {
    setDragging(undefined);
    setDropAt(undefined);
  };

  const rows: ReactNode[] = [];
  const walk = (n: TreeNode, depth: number) => {
    const kids = n.children ?? [];
    const isOpen = open.has(n.id);
    const selected = selectedIds ? selectedIds.includes(n.id) : n.id === selectedId;
    const m = marks?.get(n.id);
    const mark = m?.mark;
    const markClass = m ? ` ${m.mark} ${m.color}` : '';
    const storedId = n.id.slice(n.id.lastIndexOf('/') + 1);
    const kind = kinds?.get(storedId);
    const tag = (n as { tag?: unknown }).tag;
    const iconName = layerIconName(n, kind, missing?.has(storedId) ? false : undefined);
    const iconClass = `type-icon${kind ? (iconName === 'instance-missing' ? ' missing' : ' component') : ''}`;
    const container = n.type === 'board' || (n.type === 'frame' && kind !== 'instance' && !n.id.includes('/'));
    const drop = dropAt?.id === n.id ? ` drop-${dropAt.zone}` : '';
    const isHidden = (n as { hidden?: unknown }).hidden === true;
    const isLocked = (n as { locked?: unknown }).locked === true;
    rows.push(
      <div
        key={n.id}
        data-layer={n.id}
        role="treeitem"
        aria-selected={selected}
        aria-expanded={kids.length ? isOpen : undefined}
        tabIndex={0}
        className={`layer-row${selected ? ' selected' : ''}${n.type === 'board' ? ' top' : ''}${markClass}${drop}${dragging?.id === n.id ? ' dragging' : ''}${isHidden ? ' is-hidden' : ''}${isLocked ? ' is-locked' : ''}`}
        style={{ paddingLeft: 8 + depth * 16 }}
        draggable={onDropLayer !== undefined && draggableLayer(n.id) && renaming !== n.id}
        onDragStart={(e) => {
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('application/x-lakar-layer', n.id);
          setDragging({ id: n.id, board: n.type === 'board' });
        }}
        onDragOver={(e) => {
          if (!dragging || dragging.id === n.id || !draggableLayer(n.id)) return;
          // Board hanya diurutkan di antara board; node biasa yang dilepas di board selalu masuk ke dalamnya.
          if (dragging.board && n.type !== 'board') return;
          const r = e.currentTarget.getBoundingClientRect();
          const ratio = r.height > 0 && Number.isFinite(e.clientY) ? (e.clientY - r.top) / r.height : 0.5;
          const zone = dragging.board ? (ratio < 0.5 ? 'before' : 'after') : n.type === 'board' ? 'inside' : dropZone(ratio, container);
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
          if (dropAt?.id !== n.id || dropAt.zone !== zone) setDropAt({ id: n.id, zone });
        }}
        onDragLeave={(e) => {
          if (dropAt?.id === n.id && !e.currentTarget.contains(e.relatedTarget as Node | null)) setDropAt(undefined);
        }}
        onDrop={(e) => {
          e.preventDefault();
          const at = dropAt;
          const from = dragging;
          endDrag();
          if (from && at && at.id === n.id) onDropLayer?.(from.id, n.id, at.zone);
        }}
        onDragEnd={endDrag}
        onMouseEnter={() => onHover?.(n.id)}
        onMouseLeave={() => onHover?.(undefined)}
        onClick={(e) => (e.shiftKey && onToggle ? onToggle(n.id) : onSelect(n.id))}
        onContextMenu={(e) => {
          if (!onMenu) return;
          e.preventDefault();
          onMenu(n.id, e.clientX, e.clientY);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onSelect(n.id);
          } else if (e.key === 'ArrowRight' && kids.length && !isOpen) toggle(n.id);
          else if (e.key === 'ArrowLeft' && kids.length && isOpen) toggle(n.id);
        }}
      >
        <span
          className="chevron"
          onClick={(e) => {
            e.stopPropagation();
            if (!kids.length) return;
            if (e.altKey) toggleDeep(n);
            else toggle(n.id);
          }}
        >
          {kids.length > 0 && <Icon name={isOpen ? 'chevronDown' : 'chevronRight'} size={12} />}
        </span>
        {/* Instance bersarang di dalam instance tampil beralamat komposit `I/J`: segmen terakhir = id tersimpan J. */}
        <LayerIcon name={iconName} size={16} className={iconClass} />
        {renaming === n.id ? (
          <input
            className="layer-rename"
            defaultValue={n.name}
            autoFocus
            onFocus={(e) => e.currentTarget.select()}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Enter') {
                onRename?.(n.id, e.currentTarget.value);
                onRenameEnd?.();
              } else if (e.key === 'Escape') onRenameEnd?.();
            }}
            onBlur={onRenameEnd}
          />
        ) : (
          <span
            className="layer-label"
            onDoubleClick={(e) => {
              if (!onStartRename || n.id.includes('/')) return;
              e.stopPropagation();
              onStartRename(n.id);
            }}
          >
            {n.name}
          </span>
        )}
        {/* Tag semantik (v7, frame/text): chip mono `<tag>` di ujung baris — metadata ekspor, bukan geometri. */}
        {typeof tag === 'string' && tag !== '' && <span className="layer-tag">{`<${tag}>`}</span>}
        {/* Kunci per execute: execute berikutnya pada node yang sama memutar ulang pudar titik. */}
        {(mark === 'agent' || mark === 'changed') && <i key={m?.key ?? mark} className="layer-agent-dot" aria-hidden="true" />}
        {(() => {
          const here = peers?.get(n.id);
          if (!here?.length) return null;
          const label = here.map((p) => `${p.name} is ${p.editing ? 'editing' : 'selecting'} this layer`).join('. ');
          return (
            <span className="layer-peers" role="img" aria-label={label} title={label}>
              {here.slice(0, 3).map((p) => (
                <i key={p.peerId} className={`layer-peer ${p.color}${p.editing ? ' editing' : ''}`} />
              ))}
            </span>
          );
        })()}
        {onLayerState && n.type !== 'board' && !n.id.includes('/') && (
          <span className="layer-state">
            <button type="button" className={`layer-state-btn${isLocked ? ' on' : ''}`} aria-label={isLocked ? `Unlock ${n.name}` : `Lock ${n.name}`} title={isLocked ? 'Unlock' : 'Lock'} onClick={(e) => (e.stopPropagation(), onLayerState(n.id, 'lock'))}>
              <Icon name={isLocked ? 'lock' : 'unlock'} size={13} />
            </button>
            <button type="button" className={`layer-state-btn${isHidden ? ' on' : ''}`} aria-label={isHidden ? `Show ${n.name}` : `Hide ${n.name}`} title={isHidden ? 'Show' : 'Hide'} onClick={(e) => (e.stopPropagation(), onLayerState(n.id, 'hide'))}>
              <Icon name={isHidden ? 'eyeOff' : 'eye'} size={13} />
            </button>
          </span>
        )}
      </div>,
    );
    if (isOpen) for (const c of kids) walk(c, depth + 1);
  };
  for (const item of top) {
    if (item.kind === 'section') {
      const key = sectionKey(item.name);
      const isOpen = open.has(key);
      // Baris section virtual: bukan node — klik/keyboard hanya lipat/buka, tak bisa dipilih/rename/menu.
      rows.push(
        <div
          key={key}
          data-section={item.name}
          role="treeitem"
          aria-expanded={isOpen}
          tabIndex={0}
          className="layer-row section"
          style={{ paddingLeft: 8 }}
          onClick={() => toggle(key)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ' || (e.key === 'ArrowRight' && !isOpen) || (e.key === 'ArrowLeft' && isOpen)) {
              e.preventDefault();
              toggle(key);
            }
          }}
        >
          <span className="chevron">
            <Icon name={isOpen ? 'chevronDown' : 'chevronRight'} size={12} />
          </span>
          <LayerIcon name="section" size={16} className="type-icon" />
          <span className="layer-label">{item.name}</span>
        </div>,
      );
      if (isOpen) for (const b of item.boards) walk(b, 1);
    } else {
      walk(item.node, 0);
    }
  }
  return <div role="tree">{rows}</div>;
}
