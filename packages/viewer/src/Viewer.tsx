// Viewer (design section 03): Layers on the left from the document JSON, a PNG canvas per board, and the right panel
// Activity/Inspect/Checks/History. A selection from a layer, board or check finding is highlighted on the canvas. The
// activity stream (`/viewer/events`) reloads the document and the touched boards' PNGs when the rev changes.
// History (app 3): clicking an entry → a read-only preview of the old version (snapshot) on the canvas with a banner; Restore
// (from the banner or the entry) asks for confirmation, then commits that version as a new rev.
// Manual layers (app 4): the insert tool on the canvas and the "+" menu in the Layers header run `execute` from the
// viewer session with codegen.ts code. The document is then reloaded (the daemon does not emit viewer session events) and
// the new node is selected. On failure → toast, the document is unchanged.
// Edit actions (editor-canvas story 6): delete, group/ungroup, duplicate, z-order, align/distribute, nudge and select
// all through shortcuts, the context menu (canvas + Layers) and the Design panel; one ops route request per action with
// per-window undo/redo from the inverse ops (editActions.ts, EditMenu.tsx).
// Components (components epic story 4, design section 08): Create component/Detach (context menu + shortcut), the component list
// in Assets (+ insert, drag to canvas), master/instance icons in Layers (the tree comes from the resolved document so
// instance content with composite addresses can be selected), and the Design panel for instances/instance content (override + Reset), all
// through the ops route with per-window undo (componentModel.ts).
// Agent presence (app 5): `agentPresence` (presence.ts) from the stream → cursor + outline in Canvas and the Layers
// row state (agent / created / changed); hidden during a version preview.
// Page management (app 8): the Pages section (PagesPanel.tsx) adds/renames/reorders/deletes pages through the
// `/viewer/docs/:slug/pages…` routes. The active page is tracked by ID; new boards from the viewer go to the active page.
// Responsive (app 9): tablet (≤1100px) → the left panel becomes a drawer over the canvas ("Layers" button + scrim); mobile
// (<768px) → the viewer top bar (back, file name + page which opens the drawer, History) and the right panel becomes a bottom sheet
// (BottomSheet.tsx). On desktop CSS hides the extra elements; only layout state is added here.
// Collapsible sidebars (spec-viewer-collapsible-panels): buttons on the canvas (top left; top right before
// Theme/Export), Ctrl/⌘+\ = both, Ctrl/⌘+Alt+[ / ] = one side; state and motion live in SidebarToggle.tsx.
// Design parity: file header (name + file menu chevron, "Updated … by …" caption from History), the
// Layers/Assets tabs, a rollback toast when an agent execute fails, the "Last synced …" pill when offline, the "Following agent" chip
// on mobile, and the "Parent layout" section in Inspect (parent properties from the document).
// Sync between windows: the stream is shared through `activityHub`; manual layers from another window (`change` `edit`) reload
// the document, and a document archived/deleted in another window shows a message with a way back to the
// Dashboard/Archive (`requestCloseTab`), not a raw 404. A rename in another window is handled by App (the tab moves along).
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
import { presentStart } from './presentStart';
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
import { otherStates, type StatePreview } from './stateModel';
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

/** Minimum interval for broadcasting room presence (collab story 5): cursor+selection ≈ 20 Hz with a trailing send. */
const PRESENCE_THROTTLE_MS = 50;
/** Daemon `detailCode` for ops rejected because a room peer has the node locked (NODE_LOCKED_DETAIL in room-client). */
const NODE_LOCKED = 'NODE_LOCKED';
const isNodeLocked = (e: unknown): boolean => e instanceof ApiError && e.code === 'CONFLICT' && e.extra.detailCode === NODE_LOCKED;
/** How long the cursor chat stays visible to peers after Enter. */
const CHAT_LINGER_MS = 4000;
/** Max peer chips in the top bar before the rest collapse into "+N". */
const PEER_CHIPS_MAX = 3;
/** Peer name initials (max 2 letters) for the top bar chip. */
function peerInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return (parts.length > 1 ? parts[0]![0]! + parts[1]![0]! : (parts[0] ?? '?').slice(0, 2)).toUpperCase();
}

/**
 * List of all room peers (click "+N"): initials in the peer color, name, the page the peer is on, a "Following you" marker
 * and a Follow button. Escape or a click outside closes it.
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
      // The "+N" button toggles it itself; a click outside the popover and that button closes it. Chips render in the top bar
      // (mobile) and the canvas corner (desktop), so there can be two popovers: a click in either one is not "outside".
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
    // storage unavailable
  }
}

/** "Show resolved" preference of the comment panel/pins; shared by all documents in this window. */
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
    // storage unavailable
  }
}

/** Media query for the tablet layout (Layers drawer); same as app.css. */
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
 * Right panel tabs (Figma parity): Design | Prototype. Activity, Version history and Comments open from the arrow menu
 * of the file title / the C key and become a focus panel: only that tab shows (Design/Prototype are hidden), close
 * with × or Esc.
 */
const MENU_PANELS: ReadonlySet<Tab> = new Set(['activity', 'history', 'comments']);
const panelTabs = (active: Tab) => (MENU_PANELS.has(active) ? TABS.filter((t) => t.id === active) : TABS.filter((t) => !MENU_PANELS.has(t.id)));


/**
 * Focus in a typing field (input, textarea, select, contentEditable): Delete/Backspace belong to that field. Events from
 * a shadow root (text edited inline on a live board) are checked on their real target (`composedPath()[0]`).
 */
const typingTarget = (e: Event) => {
  const t = e.composedPath()[0] ?? e.target;
  return t instanceof HTMLElement && (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement || t.isContentEditable);
};

/** Actions that read nothing from the canvas, so they also run while it shows another state. */
const UNMEASURED: ReadonlySet<EditAction> = new Set<EditAction>(['copy-png', 'delete', 'detach', 'hide', 'lock', 'flip-h', 'flip-v']);
const NO_ACTIONS = Object.fromEntries(EDIT_ACTIONS.map((a) => [a, false])) as Record<EditAction, boolean>;

/** Message for a failed Restore; CONFLICT = stale version (there are newer changes) or the current version. */
const restoreErrorText = (e: unknown) =>
  e instanceof ApiError && e.code === 'CONFLICT' ? `Newer changes arrived since you opened this version. Check History and try again. (${e.message})` : errorText(e);

type Loaded<T> = { state: 'loading' } | { state: 'ok'; value: T } | { state: 'error'; message: string; notFound?: boolean; corrupt?: boolean };

type RawNode = Record<string, unknown> & { id: string; name: string; type: string; children?: RawNode[] };

/** Raw document node by id (for the parent properties in Inspect), including instance slot content (AD-12). */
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

/** `resolveDocument` (AD-10) as a raw document; on failure → undefined (the caller uses the stored document). */
function tryResolve(doc: LakarDocument): LakarDocument | undefined {
  try {
    return resolveDocument(doc) as unknown as LakarDocument;
  } catch {
    return undefined;
  }
}

/**
 * Node box relative to the board from the live canvas geometry (instance content cannot be measured through /inspect): highlights the node,
 * not the board, so the board does not look selected.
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

/** Component info of the primary node for the Instance header/group in the Design panel. */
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
    // A frame inside a master (story 5): the Slot group.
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

/** Rect node with an image fill: the Image icon in Layers/Assets ("Visual" design). */
const isImageNode = (n: { type: string; fills?: unknown }) => n.type === 'rect' && Array.isArray(n.fills) && n.fills.some((f) => (f as { type?: unknown })?.type === 'image');

/** Document assets for the Assets tab: uploaded images and icons, in document order. */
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

/** Duration of the rollback toast over the canvas ("Viewer — Desktop — Error" design). */
const ROLLBACK_MS = 6000;
/** Limit of keyboard undo/redo queued while the previous step is still being sent (spec-shortcut-latency). */
const MAX_PENDING_STEPS = 20;

/** End of the hint shown when a canvas edit is refused during a state preview. */
const SHOWING_HINT = '. Press Esc to move or resize layers.';

export function Viewer({ slug }: { slug: string }) {
  const [doc, setDoc] = useState<Loaded<{ doc: LakarDocument; loadedAt: number }>>({ state: 'loading' });
  // View state is restored from the previous visit of the tab (viewState.ts, session memory) and saved on every change.
  const [saved] = useState(() => getViewState(slug));
  /** Active page by ID (undefined = not decided yet: the stored viewState index is used). */
  const [pageId, setPageId] = useState<string | undefined>(undefined);
  /** Active page for async callbacks (inserting a free node from an image paste/drop). */
  const pageIdRef = useRef<string | undefined>(undefined);
  pageIdRef.current = pageId;
  /** Active page index in the last current document: the neighbour to use when the active page is deleted. */
  const lastPageIndex = useRef(saved?.pageIndex ?? 0);
  /** A new page from "+" that is not in the loaded document yet (don't treat it as deleted). */
  const pendingPage = useRef<string | undefined>(undefined);
  /** Selection (in selection order; last = primary for Inspect/viewState). The live canvas and Layers share this state. */
  const [selection, setSelection] = useState<string[]>(() => (saved?.selectedId ? [saved.selectedId] : []));
  const selectedId = selection[selection.length - 1];
  /** Replace the selection with one node (or empty); the function form receives the current primary, same result = no change. */
  const setSelectedId = useCallback((v: string | undefined | ((cur: string | undefined) => string | undefined)) => {
    setSelection((prev) => {
      const cur = prev[prev.length - 1];
      const next = typeof v === 'function' ? v(cur) : v;
      if (typeof v === 'function' && next === cur) return prev;
      return next ? [next] : [];
    });
  }, []);
  const [inspect, setInspect] = useState<Loaded<InspectResult> | undefined>(undefined);
  // The Comments tab only lives during comment mode (tool C) — it is not restored from saved state.
  const [tab, setTab] = useState<Tab>(saved?.panel && saved.panel !== 'comments' ? saved.panel : 'design');
  const [attempt, setAttempt] = useState(0);
  const activity = useSyncExternalStore(activityHub.subscribeState, activityHub.getState);
  /** The document was archived/deleted in another window while open. */
  const [gone, setGone] = useState<'archived' | 'deleted' | undefined>(undefined);
  /** Document not found but present in the archive (message + Open Archive button). */
  const [inArchive, setInArchive] = useState(false);
  const [follow, setFollowState] = useState(readFollow);
  const [focus, setFocus] = useState<Focus | undefined>(undefined);
  /** Base rev of all boards (full load) and the last rev per board touched according to execute events. */
  const [baseRev, setBaseRev] = useState(-1);
  const [touched, setTouched] = useState<Record<string, number>>({});
  /** Old version preview (History) and its document from the snapshot. */
  const [preview, setPreview] = useState<{ entry: HistoryEntry; doc: Loaded<LakarDocument> } | undefined>(undefined);
  /** The entry waiting for Restore confirmation. */
  const [restoreAsk, setRestoreAsk] = useState<HistoryEntry | undefined>(undefined);
  const [restoring, setRestoring] = useState(false);
  const [restoreError, setRestoreError] = useState<string | undefined>(undefined);
  /** Export code dialog (code epic story 5): source node id + initial target from the Code section; closed during a version preview. */
  const [codeExport, setCodeExport] = useState<{ id: string; target?: CodegenTarget } | undefined>(undefined);
  /** Id of the prototype whose React export dialog is open. */
  const [prototypeExport, setPrototypeExport] = useState<string | undefined>(undefined);
  const openCodeExport = (id: string, target?: CodegenTarget) => setCodeExport({ id, target });
  /** Share link dialog (plan-share-link-ui): button in the top bar; closed during a version preview. */
  const [shareTab, setShareTab] = useState<ShareTab | undefined>(undefined);
  /** Initial link access for the Share dialog (carried over from a local file just moved into a room). */
  const [shareAccess, setShareAccess] = useState<LinkAccess>('edit');
  // A file was just moved into a room (CollabShareDialog → room slug): reopen the Share dialog in that room.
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
      // ignore
    }
    setShareAccess(acc === 'view' ? 'view' : 'edit');
    setShareTab('collab');
  }, [slug]);
  /** Import dialog (Theme panel): CSS variables (code epic story 5) and DTCG tokens (story 9). */
  const [cssImportOpen, setCssImportOpen] = useState(false);
  const [dtcgImportOpen, setDtcgImportOpen] = useState(false);
  // A version preview closes these dialogs (not just hides them), so they don't reappear after the preview.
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
  /** Insert/delete/upload toast: failure, "Deleted …" + Undo, or "Uploading image…". */
  const [toast, setToastState] = useState<ToastState | undefined>(undefined);
  const setToast = useCallback((message: string) => setToastState({ message, kind: 'error' }), []);
  const closeToast = useCallback(() => setToastState(undefined), []);
  /** Toast with an action from a panel (Theme: Copy tokens as CSS): the action closes the toast first, then runs. */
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
  /** Initial CSS of the Import CSS variables dialog (the Details action of the import toast opens the same summary). */
  const [cssImportCss, setCssImportCss] = useState('');
  /** An Icon insert waiting for a choice in the icon picker. */
  const [iconAsk, setIconAsk] = useState<InsertTarget | undefined>(undefined);
  /** An Image insert waiting for a file from the file picker. */
  const imageTarget = useRef<InsertTarget | undefined>(undefined);
  const fileInput = useRef<HTMLInputElement>(null);
  /** A new node to select once the document has reloaded (the page moves along). */
  const pendingSelect = useRef<string | undefined>(undefined);
  /** All nodes from a paste: once shown, their roots are selected together (Figma selects the whole paste result). */
  const pendingSelectAll = useRef<string[] | undefined>(undefined);
  /** The Frame tool is active on the canvas: the right sidebar shows the size preset panel (Figma parity). */
  const [frameTool, setFrameTool] = useState(false);
  // Comment mode (tool C / toolbar / right-click "Add comment"): the comment list shows in the right panel (Figma parity);
  // leaving comment mode restores the previous tab.
  const [commentMode, setCommentMode] = useState(false);
  const [exitComment, setExitComment] = useState<number | undefined>(undefined);
  // Display name of the file (case-sensitive); the slug when no name is stored yet.
  const fileName = useDocName(slug);
  const fileTeam = useDocTeam(slug);
  // ⌥⌘S (Figma parity "Save to version history"): open the History tab, then the Save version dialog.
  const [saveVersionRequest, setSaveVersionRequest] = useState<number | undefined>(undefined);
  // `useRoomPeers` is declared further down; the ref lets the keyboard handler always read the latest room status.
  const roomJoinedRef = useRef(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || !e.altKey || e.shiftKey || e.code !== 'KeyS') return;
      // Saving a version only exists for local files that are online; don't swallow the shortcut while typing or while
      // another menu/modal layer is open.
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
  /** Right-click → Add comment: the comment composer opens at the click point (screen coordinates). */
  const [commentRequest, setCommentRequest] = useState<{ x: number; y: number; n: number } | undefined>(undefined);
  const canvasTool = useRef<((tool: CanvasTool) => void) | undefined>(undefined);
  /** New text from the Text tool waiting to mount so it can be edited inline right away. */
  const [editText, setEditText] = useState<string | undefined>(undefined);
  const clearEditText = useCallback(() => setEditText(undefined), []);
  // The selection moved to another layer before the new text mounted: the edit request is cancelled.
  useEffect(() => {
    if (editText && !selection.includes(editText)) setEditText(undefined);
  }, [selection, editText]);
  /** An execute from the viewer is in progress (repeated Delete is not sent twice). */
  const editing = useRef(0);
  /** Tablet/mobile layout: Layers/Pages drawer open, bottom sheet state (mobile). */
  const [layersOpen, setLayersOpen] = useState(false);
  const [sheet, setSheet] = useState<SheetState>('half');
  /** Collapsed sidebars (spec-viewer-collapsible-panels): desktop left + right, tablet right (left = drawer). */
  const viewerRef = useRef<HTMLDivElement>(null);
  const sidebars = useSidebars(viewerRef);
  const toggleSidebar = sidebars.toggle;
  // Ctrl/⌘+\ = both, Ctrl/⌘+Alt+[ / ] = left / right; instant (keyboard actions are not animated). Not while
  // typing or while a dialog/menu is open. Mobile: the right panel is a bottom sheet, so this does not apply. Tablet: left = drawer.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const s = sidebarShortcut(e);
      if (!s || typingTarget(e) || document.querySelector('.modal-scrim, .menu-layer') || matchMedia(MOBILE_QUERY).matches) return;
      // With a selection: Ctrl/⌘+Alt+[ / ] belongs to z-order (to back/front, Figma parity), not the sidebars.
      if (s !== 'both' && selectionRef.current.length > 0) return;
      e.preventDefault();
      if (e.repeat) return;
      if (s === 'left' && matchMedia(DRAWER_QUERY).matches) setLayersOpen((v) => !v);
      else toggleSidebar(s, true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [toggleSidebar]);
  /** Left panel tabs ("Panel Tabs" design: Layers | Assets | Comments). */
  const [leftTab, setLeftTab] = useState<'layers' | 'assets'>('layers');
  /** Comments (story 9.4): draft of a new pin on the canvas, the thread whose popover is open, and the Show resolved toggle. */
  const [commentDraft, setCommentDraft] = useState<{ x: number; y: number; nodeId?: string; prototype?: CommentPrototype; pageId?: string } | undefined>(undefined);
  const [openThreadId, setOpenThreadId] = useState<string | undefined>(undefined);
  const [commentBusy, setCommentBusy] = useState(false);
  const [showResolved, setShowResolvedState] = useState(readShowResolved);
  const setShowResolved = useCallback((v: boolean) => {
    writeShowResolved(v);
    setShowResolvedState(v);
  }, []);
  /** Figma parity (spec-canvas-shortcuts): comment pins + agent cursor can be hidden, outline mode, shortcuts panel. */
  const [commentsHidden, setCommentsHidden] = useState(false);
  const [cursorsHidden, setCursorsHidden] = useState(false);
  const [outline, setOutline] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [quickOpen, setQuickOpen] = useState(false);
  /** ID of the layer being renamed inline in the Layers tree (Ctrl/⌘+R). */
  const [renaming, setRenaming] = useState<string | undefined>(undefined);
  /** The Layers row under the pointer: that layer is highlighted on the canvas (Figma parity). */
  const [layerHover, setLayerHover] = useState<string | undefined>(undefined);
  /** Component search in the Assets tab (design C2xbUQ "Search components"). */
  const [assetQuery, setAssetQuery] = useState('');
  /** File menu from the chevron in the file header. */
  const [fileMenu, setFileMenu] = useState<{ x: number; y: number } | undefined>(undefined);
  /** New name being typed in the file title (undefined = not renaming). */
  const [titleEdit, setTitleEdit] = useState<string | undefined>(undefined);
  const [titleBusy, setTitleBusy] = useState(false);
  // Project name of this file (folder; no folder = Drafts). Reloaded when files/folders change.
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
  /** History summary for the file header caption. */
  const [histInfo, setHistInfo] = useState<{ count: number; top?: HistoryEntry } | undefined>(undefined);
  /** Rollback toast: the agent's execute on this document failed (the change was not applied). */
  const [rollback, setRollback] = useState<{ text: string; key: number } | undefined>(undefined);
  /** Measured height of `height:'hug'` boards (live canvas/PNG; spec-board-hug-height). */
  const [hugHeights, setHugHeights] = useState<ReadonlyMap<string, number>>(() => new Map());
  const onHugHeight = useCallback((id: string, h: number) => setHugHeights((m) => withHeight(m, id, h)), []);
  /** Measured size of free nodes (v20) on the canvas: the box of their canvas item (width and height follow the content). */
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
  /** Time of the last contact with lakard (document load / event): the "Last synced …" pill when offline. */
  const lastSync = useRef(Date.now());
  // The drawer only exists at ≤1100px (same as app.css): Escape closes it first (capture phase) and is not passed on
  // to the canvas shortcuts (canvas Escape clears the selection). Screen widens past 1100px → the drawer closes.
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
  /** Waiters for the loaded document rev (component action queue, story 5). */
  const revWaiters = useRef<{ rev: number; resolve: () => void }[]>([]);
  /**
   * Load the document. `onlyIfChanged`: ignore the result when id and rev are the same (silent refresh). `full`: all boards
   * are treated as changed (PNGs reload); execute events use `full=false` so only touched boards are rendered.
   */
  const loadDoc = useCallback(
    (onlyIfChanged = false, full = true) => {
      api.getDoc(slug).then(
        (d) => {
          const prev = docRef.current;
          const changed = !prev || prev.id !== d.id || prev.rev !== d.rev;
          if (onlyIfChanged && !changed) return;
          // A late old response (overlapping getDoc) must not roll back the rev on screen.
          if (prev && prev.id === d.id && d.rev < prev.rev) return;
          docRef.current = d;
          lastSync.current = Date.now();
          if (full || !prev || prev.id !== d.id) {
            setBaseRev(d.rev);
            // Boards touched at a rev newer than this document stay marked (the event arrived before this load).
            setTouched((t) => Object.fromEntries(Object.entries(t).filter(([, r]) => r > d.rev)));
          }
          setDoc({ state: 'ok', value: { doc: d, loadedAt: Date.now() } });
          if (prev && changed) setAttempt((a) => a + 1);
          // The next component action waits for the previous action's rev to load (componentEdit).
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
  // Agent changes show up when the tab becomes active again (same pattern as the Dashboard).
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
  /** The document on screen: the preview version once loaded, otherwise the current one. */
  const previewDoc = preview?.doc.state === 'ok' ? preview.doc.value : undefined;
  const shown = previewDoc ?? current;
  /** Resolved document on screen (AD-10): token values for the Design panel (swatches, detach). Resolve failed → stored values. */
  const resolvedShown = useMemo(() => (shown ? tryResolve(shown) : undefined), [shown]);
  const resolvedCurrent = useMemo(() => (current ? (current === shown ? resolvedShown : tryResolve(current)) : undefined), [current, shown, resolvedShown]);
  // Index from the resolved document (components epic story 4): instance content (composite addresses) and slot content are known to
  // selection, Layers and pages. Resolve failed → the stored document.
  const index = useMemo(() => (shown ? indexDocument(resolvedShown ?? shown) : new Map<string, NodeInfo>()), [shown, resolvedShown]);
  /** Index of the current document (not the preview): selection cleanup and undo targets (story 3). */
  const latestIndex = useMemo(() => (current ? (shown === current ? index : indexDocument(resolvedCurrent ?? current)) : undefined), [current, shown, index, resolvedCurrent]);
  /** Masters/instances of the document on screen (Layers, Assets, Design panel) and of the current one (live canvas markers). */
  const components = useMemo(() => (shown ? componentInfo(shown) : undefined), [shown]);
  const latestComponents = useMemo(() => (current ? (current === shown ? components : componentInfo(current)) : undefined), [current, shown, components]);
  /** Stored instances whose `componentId` has no master (resolve failed → stored tree): dashed --danger icon (spec-layer-type-icons). */
  const missingMasters = useMemo(() => {
    if (!components) return undefined;
    const s = new Set<string>();
    for (const [id, inst] of components.instances) if (!components.masterById.has(inst.componentId as string)) s.add(id);
    return s.size ? s : undefined;
  }, [components]);
  const latestIndexRef = useRef(latestIndex);
  latestIndexRef.current = latestIndex;
  /** Node names this window has ever seen (names of nodes the agent has deleted, for the Undo skipped toast). */
  const knownNames = useRef(new Map<string, string>());
  const prevLatest = useRef<Map<string, NodeInfo> | undefined>(undefined);
  // The current document changed: nodes that are gone (deleted by the agent/another window) leave the selection (and the get_selection report).
  useEffect(() => {
    if (!latestIndex) return;
    for (const [id, n] of latestIndex) knownNames.current.set(id, n.name);
    // Version preview: not trimmed; the reference document stays, so nodes deleted during the preview are dropped afterwards.
    if (previewDoc) return;
    const prev = prevLatest.current;
    prevLatest.current = latestIndex;
    if (!prev || prev === latestIndex) return;
    setSelection((sel) => pruneSelection(sel, (id) => prev.has(id), (id) => latestIndex.has(id)) as string[]);
  }, [latestIndex, previewDoc]);
  /** Fonts installed in lakard for Typography (GET /viewer/fonts); loaded when the Design tab opens, retried on Retry/reconnect (`attempt`). */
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
  // Active page by ID. Not in the document: an old version preview or a new page not loaded yet → the last
  // index; otherwise the page was deleted → a neighbour (resolvePageIndex).
  const pageFound = pageId !== undefined && !!shown?.pages.some((p) => p.id === pageId);
  const pageWaiting = !pageFound && (previewDoc !== undefined || (pageId !== undefined && pageId === pendingPage.current));
  const pageIndex = shown ? resolvePageIndex(shown.pages, pageWaiting ? undefined : pageId, lastPageIndex.current) : lastPageIndex.current;
  // Sync the ID and last index with the current document (not the preview).
  useEffect(() => {
    if (previewDoc || !current || pageWaiting) return;
    const p = current.pages[pageIndex];
    if (!p) return;
    if (pendingPage.current && current.pages.some((x) => x.id === pendingPage.current)) pendingPage.current = undefined;
    lastPageIndex.current = pageIndex;
    if (p.id !== pageId) setPageId(p.id);
  }, [current, previewDoc, pageIndex, pageId, pageWaiting]);
  useEffect(() => saveViewState(slug, { pageIndex, selectedId, panel: tab }), [slug, pageIndex, selectedId, tab]);
  /** Go to page index `i` of the document on screen. */
  const goPage = useCallback(
    (i: number) => {
      const id = shown?.pages[i]?.id;
      if (id) setPageId(id);
    },
    [shown],
  );
  // A selection restored from viewState may point at a node that no longer exists: checked once when the
  // first document loads. A selection made directly by the user is left alone.
  const restoredSelection = useRef(saved?.selectedId);
  useEffect(() => {
    const id = restoredSelection.current;
    if (id === undefined || !current) return;
    restoredSelection.current = undefined;
    if (selectedId === id && !index.has(id)) setSelectedId(undefined);
  }, [current, index, selectedId]);

  // Version preview: load the snapshot document; a slug change → leave the preview.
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
      // baseRev = the latest rev the viewer knows: the daemon rejects it if the agent has written since.
      api.restore(slug, entry.rev, docRef.current?.rev).then(
        () => {
          setRestoring(false);
          setRestoreAsk(undefined);
          setPreview(undefined);
          // An old version was restored: the inverses of earlier gestures no longer mean anything for this document.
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

  // Activity stream: an execute on this document → reload the document (newer rev) and the touched boards' PNGs;
  // Follow agent → switch page and pan the camera to the changed board. Reconnect → full reload.
  const followRef = useRef(follow);
  followRef.current = follow;
  const onEvent = useRef<(e: StreamEvent) => void>(() => {});
  onEvent.current = (e) => {
    lastSync.current = Date.now();
    if (e.type === 'change') {
      // Changes from another window; this window's own echo is filtered by a helper (same origin).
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
    // The agent's execute on this document failed → toast "…: execute failed, change rolled back" (atomic snippet).
    if (c.slug === slug && c.tool === 'execute' && c.status === 'error' && c.client !== 'lakar-viewer') {
      setRollback({ text: `${harnessLabel(whoOf(c))}: execute failed, change rolled back`, key: e.seq });
    }
    // The viewer's own client is filtered by `revChange` (the only gate for that rule).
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
    // Follow → the new section of that execute (spec-progressive-live-build); no new node → the board.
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
  // The canvas selection is reported to the daemon (AD-9, debounced) so agents can read it through get_selection; resent
  // when the stream reconnects (the daemon may have restarted) and cleared when the Viewer closes.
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
  // Not found: check the archive so the message can point to Archive.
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
  // Activity stream dropped → probe lakard with a document GET (every 5 s while disconnected) so the offline state
  // (banner, "Last synced …" pill, Disconnected badge) shows without waiting for a user action.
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
  // The focused board is on another page → switch page (the new page's Canvas then pans the camera).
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
   * Agent presence (cursor, outline, Layers row) for every Live session on this document. `now` (5 s) is enough for the
   * 10 s highlight window: the fade itself runs in CSS (`forwards`).
   */
  const presence = useMemo(() => agentPresence(views, index, now), [views, index, now]);
  const marks = useMemo(() => layerMarks(presence), [presence]);
  // Working marker based on agent commits. Date.now is read when an event/document load triggers a render; the timer below
  // re-renders exactly at the nearest deadline, so there is no permanent interval.
  const [workingTick, setWorkingTick] = useState(0);
  const working = useMemo(() => workingMarks(views, index, Date.now()), [views, index, workingTick]);
  const workingExpiry = nextWorkingExpiry(working);
  useEffect(() => {
    if (workingExpiry === undefined) return;
    const t = setTimeout(() => setWorkingTick((x) => x + 1), Math.max(1, workingExpiry - Date.now()) + 20);
    return () => clearTimeout(t);
  }, [workingExpiry]);

  // `@lakar/sync` room peers (collab story 5): `joined` = this document really is a room (a local `room-*` slug → false).
  const room = useRoomPeers(slug);
  const unshared = room.unshared;
  useEffect(() => {
    if (unshared) setToast(unsharedText(unshared));
  }, [unshared, setToast]);
  roomJoinedRef.current = room.joined;
  const roomPeers = useMemo(() => peerViews(room), [room]);
  /** Our access in this room (undefined = not a room). */
  const selfAccess = room.joined ? room.peers.find((p) => p.peerId === room.self)?.access : undefined;
  /** The "People in this file" list in the Share dialog: us first, then the peers. */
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
  // Peer presence comes from the network: always sanitised (`parsePresence`) before the UI uses it.
  const peerPresence = useMemo(() => new Map(roomPeers.map((p) => [p.peerId, parsePresence(room.presence[p.peerId])])), [roomPeers, room.presence]);
  // A peer's cursor, selection and chat only show when the peer is looking at the same page as us.
  const canvasPeers = useMemo<CanvasPeer[]>(
    () =>
      roomPeers.flatMap((p) => {
        const pr = peerPresence.get(p.peerId) ?? {};
        const base = { peerId: p.peerId, name: p.name, kind: p.kind, color: p.color, ...(p.locks?.length ? { locks: p.locks } : {}) };
        // Peers on other pages: only their locks (an agent can edit a node on this page without looking at it).
        if (!onPage(pr, pageId)) return p.locks?.length ? [base] : [];
        return [{ ...base, ...(pr.cursor ? { cursor: pr.cursor } : {}), ...(pr.selection?.length ? { selection: pr.selection } : {}), ...(pr.chat ? { chat: pr.chat } : {}) }];
      }),
    [roomPeers, peerPresence, pageId],
  );
  // Node locks held by peers (sync server): local edits to those nodes are held back before sending, with a toast naming the editor.
  // Peer dots in the Layers panel: nodes selected/edited by peers on this page (cross-page locks included).
  const peerLayers = useMemo(() => layerPeers(canvasPeers), [canvasPeers]);
  const lockOwnersRef = useRef<ReadonlyMap<string, LockOwner>>(new Map());
  lockOwnersRef.current = useMemo(() => lockOwners(roomPeers), [roomPeers]);
  // Local presence (cursor, selection, page, visible area, chat, spotlight) is broadcast at most ~20 Hz; a trailing
  // timer guarantees the last state is sent. `push` merges a patch into the last state.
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
  // Selection/page changes without cursor movement are still broadcast.
  useEffect(() => {
    if (room.joined) pushPresence({});
  }, [selection, pageId, room.joined, pushPresence]);
  // Leaving the viewer/room: clear the cursor so it does not linger on other peers.
  useEffect(() => {
    if (!room.joined) return;
    return () => {
      void api.sendRoomPresence(slug, { cursor: null, selection: [] }).catch(() => {});
    };
  }, [slug, room.joined]);

  // Cursor chat: the text is live while typing; after Enter the message stays for CHAT_LINGER_MS, then disappears.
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

  // Spotlight: we ask all peers to follow our screen (presence `spotlight`). Leaving the room → off.
  const [spotlighting, setSpotlighting] = useState(false);
  useEffect(() => {
    if (!room.joined) setSpotlighting(false);
  }, [room.joined]);
  useEffect(() => {
    if (room.joined) pushPresence({ spotlight: spotlighting });
  }, [spotlighting, room.joined, pushPresence]);

  // Follow a peer (click the chip) or another peer's Spotlight: the camera frames the area that peer sees.
  // Moving the camera yourself → stop; a stopped spotlight does not pull again until that peer turns it off.
  const [following, setFollowing] = useState<{ peerId: string; spotlight: boolean } | undefined>(undefined);
  const dismissedSpot = useRef<string | undefined>(undefined);
  // Client-side defence: a peer advertised as view-only must not start a Spotlight for editors
  // (the authoritative server-side filter is parallel cloud work). Unknown access → old behaviour.
  const spot = room.joined && !spotlighting ? spotlightPeer(roomPeers.map((p) => p.peerId), room.presence, room.self, Object.fromEntries(roomPeers.map((p) => [p.peerId, p.access]))) : undefined;
  useEffect(() => {
    if (!spot) {
      dismissedSpot.current = undefined;
      setFollowing((f) => (f?.spotlight ? undefined : f));
      return;
    }
    if (dismissedSpot.current !== spot) setFollowing({ peerId: spot, spotlight: true });
  }, [spot]);
  // The followed peer left the room, or we started a spotlight ourselves → stop following.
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
  // Broadcast who we follow (presence `following`) so that peer knows it is being followed.
  const followingId = following?.peerId;
  useEffect(() => {
    if (room.joined) pushPresence({ following: followingId });
  }, [followingId, room.joined, pushPresence]);
  /** Peers currently following us (Follow or Spotlight). */
  const followers = useMemo(() => followersOf(roomPeers, peerPresence, room.self), [roomPeers, peerPresence, room.self]);
  const followersNote = followersText(followers.map((p) => p.name));
  // Peer list (click "+N"): all room peers with their page, Follow, and a "Following you" marker.
  const [peerListOpen, setPeerListOpen] = useState(false);
  useEffect(() => {
    if (roomPeers.length === 0) setPeerListOpen(false);
  }, [roomPeers.length]);
  const followedPeer = following ? roomPeers.find((p) => p.peerId === following.peerId) : undefined;
  const followed = following ? peerPresence.get(following.peerId) : undefined;
  // The peer switched pages → we follow (if that page exists in our document).
  const followPage = followed?.page;
  useEffect(() => {
    if (followPage && followPage !== pageRef.current && current?.pages.some((p) => p.id === followPage)) setPageId(followPage);
  }, [followPage, current]);
  const fv = followed && onPage(followed, pageId) ? followed.view : undefined;
  const followView = useMemo(() => (fv ? { x: fv.x, y: fv.y, w: fv.w, h: fv.h } : undefined), [fv?.x, fv?.y, fv?.w, fv?.h]);

  // First execute of a session (board not known yet): a document-level Generating label (spec-progressive-live-build).
  const pending = useMemo(() => pendingAgents(views, index), [views, index]);
  // Fade-in plan for new nodes from an agent execute (spec-canvas-agent-effects); Canvas filters out old ones.
  const fades = useMemo(() => fadePlans(views), [views]);
  // Every (re)connect of the stream raises the epoch: the `hello` snapshot does not play the fade (Canvas only records it).
  const fadeEpochRef = useRef({ connected: activity.connected, epoch: 0 });
  if (activity.connected !== fadeEpochRef.current.connected) {
    fadeEpochRef.current = { connected: activity.connected, epoch: fadeEpochRef.current.epoch + (activity.connected ? 1 : 0) };
  }
  const fadeEpoch = fadeEpochRef.current.epoch;
  const nameOf = useCallback((id: string) => index.get(id)?.name, [index]);


  // Instance slot content (story 5): POST /inspect (old route) does not walk slots.
  const selectedInSlot = !!selectedId && !!components && inSlotContent(components, selectedId);
  // Inspect the selected node: stored properties + measured bounds (POST /inspect).
  useEffect(() => {
    // Preview: measured properties only exist for the current version, so Inspect shows only that version's JSON data.
    // Instance content (composite addresses): POST /inspect only accepts stored IDs (old route, AD-4).
    if (!selectedId || preview || isComposite(selectedId) || selectedInSlot) {
      setInspect(undefined);
      return;
    }
    let live = true;
    // Same node (new rev): the old data stays until the new result arrives (no highlight flicker).
    setInspect((p) => (p?.state === 'ok' && p.value.node.id === selectedId ? p : { state: 'loading' }));
    api.inspect(slug, selectedId, 0).then(
      (r) => live && setInspect({ state: 'ok', value: r }),
      (e) => live && setInspect({ state: 'error', message: errorText(e) }),
    );
    return () => {
      live = false;
    };
    // Design panel: re-measured on every rev (Copy as and measured position follow edits); other tabs only when the selection changes.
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

  // A new (inserted) node is selected as soon as it is in the document on screen; the page moves along.
  useEffect(() => {
    const id = pendingSelect.current;
    if (id && index.has(id)) {
      pendingSelect.current = undefined;
      select(id);
      const all = pendingSelectAll.current;
      pendingSelectAll.current = undefined;
      if (all && all.length > 1) {
        const set = new Set(all.filter((x) => index.has(x)));
        // Roots = pasted nodes whose parent was not pasted; the primary (id) goes last.
        const roots = [...set].filter((x) => { const p = index.get(x)?.parentId; return !p || !set.has(p); });
        if (roots.length > 1 && roots.includes(id)) setSelection([...roots.filter((x) => x !== id), id]);
      }
    }
  }, [index, select]);

  /** Select what a starter of the States panel made: now, or as soon as it is in the document. */
  const selectMade = useCallback((ids: string[]) => {
    if (ids.length === 1 && !latestIndexRef.current?.has(ids[0]!)) pendingSelect.current = ids[0];
    else setSelection(ids);
  }, []);

  // A room participant through a view link: no edits at all (the server rejects commits from a viewToken).
  const viewOnly = selfAccess === 'view';
  const editable = doc.state === 'ok' && !preview && !offline && !viewOnly;

  /** Run a viewer snippet; success → reload (touched boards only) and select the new node. */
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

  // Canvas gestures (story 4): one gesture = one ops request (AD-7). The per-window undo/redo stacks hold the inverse
  // ops from the route responses (AD-8); undo/redo run as new commits. An inverse fails (e.g. the agent already deleted
  // the node) → the entry is dropped + toast, no partial undo. Undo delete (Delete + toast) still uses restore (story 6).
  // Pure stack transitions live in undoHistory.ts; ref = current value for async callbacks, state = button rendering.
  const stacks = useRef<UndoStacks>(EMPTY_STACKS);
  const [undoDepth, setUndoDepth] = useState({ undo: 0, redo: 0 });
  const setStacks = useCallback((s: UndoStacks) => {
    stacks.current = s;
    setUndoDepth({ undo: s.undo.length, redo: s.redo.length });
  }, []);
  /** One ops request (AD-7): success → inverse onto the undo stack, document reloaded; failure → toast, undefined. */
  const applyEdit = useCallback(
    (ops: DocOp[], description: string, onError?: (error: unknown) => void) => {
      const owner = lockConflict(ops, lockOwnersRef.current);
      if (owner) {
        const e = new ApiError('CONFLICT', lockedText(owner.name), '', 409, { detailCode: NODE_LOCKED });
        onError?.(e);
        setToast(e.message);
        // The gesture preview is put back to the last document.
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
  /** States the States panel shows on the canvas; never saved. */
  const [statePreview, setStatePreview] = useState<StatePreview | undefined>(undefined);
  const endStatePreview = useCallback(() => setStatePreview(undefined), []);
  const shownStates = doc.state === 'ok' ? otherStates(doc.value.doc, statePreview).join(', ') : '';
  const shownStatesRef = useRef(shownStates);
  shownStatesRef.current = shownStates;
  /** While another state is shown, layers are not where their own values say: nothing measured on the canvas is saved. */
  const refuseMeasured = useCallback((): boolean => {
    if (shownStatesRef.current) setToastState({ message: `Showing ${shownStatesRef.current}${SHOWING_HINT}`, kind: 'info' });
    return shownStatesRef.current !== '';
  }, []);
  // The hint is no longer true once the first states are back.
  useEffect(() => {
    if (!shownStates) setToastState((t) => (t?.message.endsWith(SHOWING_HINT) ? undefined : t));
  }, [shownStates]);
  const currentScene = useCallback(() => sceneRef.current?.() ?? [], []);
  /** Commit a canvas gesture: the commit rev (the preview is held until the board is mounted from that rev), undefined on failure. */
  const commitGesture = useCallback((ops: DocOp[], description: string): Promise<number | undefined> => applyEdit(ops, description).then((r) => r?.rev), [applyEdit]);
  /** A commit that creates a node (Pen tool, vector paste story 5): the new node is selected once it is in the document. */
  const commitCreate = useCallback(
    (ops: DocOp[], description: string): Promise<string | undefined> =>
      applyEdit(ops, description).then((r) => {
        const id = r?.created[0]?.id;
        if (id) pendingSelect.current = id;
        return id;
      }),
    [applyEdit],
  );
  /** Commit an Alt+drag duplicate: the copies (`refs` dup0, dup1, …) become the selection, as in Figma. */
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
  /** Path point edit mode on the canvas (Point group of the Design panel, design J7AmQi). */
  const [pathEdit, setPathEdit] = useState<PathEditPanel | undefined>(undefined);
  /** "Undo skipped" toast (design r69qO): an undo/redo entry was dropped because its target was changed/deleted by another change. */
  const [undoSkipped, setUndoSkipped] = useState<UndoSkipped | undefined>(undefined);
  const closeUndoSkipped = useCallback(() => setUndoSkipped(undefined), []);
  /**
   * Undo/redo steps pressed while the previous step is still being sent (spec-shortcut-latency): repeated Ctrl/⌘+Z are
   * queued and sent one by one instead of being dropped. Only filled while the running write is an undo/redo step
   * (`stepping`); other running writes still reject the shortcut as before.
   */
  const pendingSteps = useRef<('undo' | 'redo')[]>([]);
  const stepping = useRef(false);
  useEffect(() => {
    pendingSteps.current = [];
  }, [slug]);
  /** Undo or redo: send the top inverse op; success → the response inverse goes onto the other stack, failure → the entry is dropped. */
  const stepHistory = useCallback(
    (dir: 'undo' | 'redo') => {
      // One viewer write request at a time (rapid toolbar clicks, a gesture still being sent).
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
          // The next queued step is sent right away (without waiting for the document to load: inverse ops don't depend on it).
          const next = pendingSteps.current.shift();
          if (next) stepHistory(next);
        },
        (e) => {
          editing.current--;
          stepping.current = false;
          // The step failed: the rest of the queue is dropped so undo does not continue past a dropped/returned entry.
          pendingSteps.current = [];
          // Inverse rejected by the daemon (4xx, e.g. NOT_FOUND) → the entry is dropped; offline/5xx or the node is locked by a peer
          // (temporary) → the entry is put back.
          const transient = !(e instanceof ApiError) || e.status >= 500 || isNodeLocked(e);
          setStacks(settleStep(stacks.current, dir, entry, { ok: false, transient }));
          // Rejected for good (4xx, e.g. the agent deleted the target, AD-8): the "Undo skipped" design toast (liveChanges.ts).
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
  // Ctrl/⌘+Z = undo, Ctrl/⌘+Shift+Z or Ctrl+Y = redo; not while typing or while a dialog/menu is open.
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
        // The previous step is still being sent: queue it (max MAX_PENDING_STEPS) instead of dropping the key press.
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

  /** Unique default name, Figma style ("Rectangle 2"); text is named after its content, images/icons after their source. */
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
        // Text tool (Figma parity): new text goes straight into typing mode, with the default content selected to be overwritten.
        if (t.kind === 'text') setEditText(id);
      });
    },
    [runEdit],
  );

  // ---- Paste SVG/HTML/raster (vector paste epic stories 3–4 + spec-paste-raster-image) ----
  // Ctrl+V → daemon importer (AD-15) through the paste route: one commit, inverse onto this window's undo stack (AD-8), the new
  // node is selected. An external paste uses the canvas cursor as the "paste here" point when there is one; the Lakar internal
  // clipboard and paste-over/replace use the old target semantics. The r69qO/Paste Report toast only for informative reports.
  const [pasteToast, setPasteToast] = useState<PasteToastState | undefined>(undefined);
  const closePasteToast = useCallback(() => setPasteToast(undefined), []);
  /** The undo entry of the paste whose toast is showing ("Undo paste" only while this entry is still on top). */
  const pasteEntry = useRef<unknown>(undefined);
  /**
   * Raster image from paste/drop (Figma parity): uploaded as an asset, then inserted as an image layer. `at` =
   * the drop point (page coordinates) → the deepest container at that point, image centred there; without `at` (paste) →
   * the selection's container, or the container at the viewport centre, image in its middle. Several files: stacked with a 20px offset.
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
      // Board/frame container at that point; a point outside all containers (target = page) → undefined.
      const pageNow = pageIdRef.current ?? d.pages[0]?.id ?? '';
      const containerAt = (p: { x: number; y: number }) => {
        const t = canvasPasteTarget(scene, p, pageNow);
        return t && t.parentId !== pageNow ? t : undefined;
      };
      let target: { parentId: string; x?: number; y?: number } | { error: string } | undefined = at ? containerAt(at) : pasteTarget(d, sel);
      if (target && 'error' in target && !at && sel.length === 0) target = containerAt(center);
      // A point without a container (drop on empty canvas, or paste without a selection outside a board): the image becomes a free
      // node at that point (v20, Figma parity) — not in the nearest board.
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
      // One viewer write at a time: a paste is not dropped silently (preventDefault has already been called).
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
        // Cursor = "paste here": the container under it wins; outside all containers the page is the target
        // (a new board at that point). With a selection, the internal clipboard still uses the old selection target.
        const point = cursor ?? viewRef.current?.().cursor;
        const hit = point ? canvasPasteTarget(scene(), point, page.id, { boards }) : undefined;
        if (hit && (noSelection || hit.parentId !== page.id)) target = hit;
      }
      if ('error' in target && noSelection && page) {
        // No selection and no cursor: the viewport centre. Outside containers/empty page → the page parent.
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
      // A large page takes a few seconds (re-measured in the daemon).
      if (kind === 'capture') setToastState({ message: 'Adding the captured page…', kind: 'busy' });
      // Copies with default names are renumbered (Figma: pasting "Frame 1" = "Frame 2"); manual names stay.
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
          // Pasting Lakar's own layers/a clean raster with nothing dropped = silent: the result is already visible and selected,
          // undo with Ctrl/⌘+Z. An old toast is closed so its "Undo paste" does not point at this paste. Cross-tool imports
          // (SVG/HTML/Figma/Pencil) or something dropped → toast + report as before (informative).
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
  /** Paste text clipboard content. A full page from the browser extension always becomes a new board to the right of the last board. */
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

  // ---- Import a page from a URL (open-pencil adoption epic story 8, design section 11) ----
  // "+" menu → "Import page from URL…" opens ImportUrlDialog; success = one commit (new board + content),
  // inverse onto this window's undo stack, board selected, toast "Imported N layers from host" + Paste Report.
  const [importUrlOpen, setImportUrlOpen] = useState(false);
  const [captureOpen, setCaptureOpen] = useState(false);
  const [importingUrl, setImportingUrl] = useState(false);
  /** Running app address dialog (spec-app-preview): add, or change the address of prototype `edit`. */
  const [appDialog, setAppDialog] = useState<{ edit?: CodePrototype } | undefined>(undefined);
  /** The app address whose connection instructions are open (spec-app-bridge). */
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
  // The `paste` event (Ctrl/⌘+V): SVG files, text starting with <svg/<?xml, then text/html; not while typing or while a dialog is open.
  useEffect(() => {
    if (!editable) return;
    const onPaste = (e: ClipboardEvent) => {
      if (typingTarget(e) || document.querySelector('.modal-scrim, .menu-layer')) return;
      const dt = e.clipboardData;
      if (!dt) return;
      // OpenPencil writes its Kiwi buffer under the custom MIME `application/x-figma-design` (getData → raw string).
      const tool = dt.types?.includes?.('application/x-figma-design') ? dt.getData('application/x-figma-design') : undefined;
      const pick = clipboardPaste({ files: [...dt.files], text: dt.getData('text/plain'), html: dt.getData('text/html'), toolBuffer: tool || undefined });
      if (!pick) {
        // Internal clipboard fallback: the OS clipboard refused the write on copy — paste still works in this window.
        if (internalClip.current) {
          e.preventDefault();
          pasteContent(internalClip.current, 'lakar');
        }
        // Raster images are handled by `clipboardPaste` (choice `images` → daemon paste with kind image).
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

  /** The target is known: Image → file picker, Icon → icon picker, anything else is inserted directly. */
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

  /** Current edit status for async callbacks (an upload finishing after a preview was opened/offline). */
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

  /** Page operation: success → reload the document; failure → toast (the document is reloaded if it is stale). */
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
  /** Inline layer rename (Ctrl/⌘+R in the Layers tree): one `update` name op; same/empty name → no write. */
  /** Eye/lock button of a Layers row: toggle hidden/locked on one stored node (false = the key is removed). */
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
  /** A dragged Layers row was dropped (Figma parity): ops from canvas geometry, one commit + one undo step. */
  const dropLayer = useCallback(
    (dragId: string, targetId: string, zone: LayerDropZone) => {
      const scene = sceneRef.current?.();
      if (!scene || !editableRef.current || editing.current > 0) return;
      if (refuseMeasured()) return;
      const ops = layerDropOps(scene, dragId, targetId, zone);
      if (!ops?.length) return;
      const name = findNode(docRef.current!, dragId)?.name ?? 'layer';
      void applyEdit(ops, `Move ${name}`);
    },
    [applyEdit, refuseMeasured],
  );
  /** F6 (Figma parity): cycle focus between regions — left sidebar, canvas, right panel. The region container is
   * focusable (`tabIndex={-1}`): F6 moves focus to the region, Tab/Shift+Tab still belong to the elements inside. */
  const cycleFocusRegion = useCallback(() => {
    const regions = ['.layers-panel', '.canvas', '.panel-body'].map((s) => document.querySelector<HTMLElement>(s)).filter((el): el is HTMLElement => el !== null);
    const active = document.activeElement;
    const at = regions.findIndex((r) => r === active || r.contains(active));
    regions[(at + 1) % regions.length]?.focus();
  }, []);

  // ---- Edit actions (story 6): group, ungroup, duplicate, delete, z-order, align, distribute, nudge, select all ----
  // Pure plans from editActions.ts over the page geometry (Canvas fills `sceneRef`), one ops request per action,
  // inverse onto this window's undo stack (AD-7, AD-8). Delete no longer uses execute + rev restore.
  const sceneRef = useRef<(() => GeoNode[]) | null>(null);
  /** Current camera, viewport size and canvas cursor (filled by Canvas): viewport/cursor paste. */
  const viewRef = useRef<(() => CanvasView) | null>(null);
  /** Re-render when canvas geometry changes (availability of Align & distribute in the Design panel). */
  const [, setSceneTick] = useState(0);
  const onSceneChange = useCallback(() => setSceneTick((v) => v + 1), []);
  const selectionRef = useRef(selection);
  selectionRef.current = selection;
  /** `deleted` = a deliberate delete (Delete/menu): "Deleted …" toast + Undo. Cut/paste-replace passes false (silent). */
  const runPlan = useCallback(
    (plan: EditPlan, deleted: boolean) =>
      applyEdit(plan.ops, plan.label).then((r) => {
        if (!r) return;
        const next = selectionAfter(plan, r.refs);
        if (next) setSelection(next);
        if (!deleted) return;
        // "Deleted …" toast + Undo = stack undo, only while this delete entry is still on top.
        const entry = stacks.current.undo[stacks.current.undo.length - 1];
        const undoDelete = () => {
          // Another write is still running: the toast stays, the user can click again.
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
   * Import CSS variables success toast (design o5ewg card 5, 6 s): nothing skipped → Undo (stack undo, only
   * while this import batch is still on top: one setTokenModes + setTokens batch = one undo step); something skipped →
   * Details reopens the dialog summary with the same CSS.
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
   * Copy as PNG (design 11, screens gj8lD/BD9N7): one selected stored node is exported as a 2x PNG through
   * `/viewer/docs/:slug/export`, then written to the clipboard as an `image/png` `ClipboardItem`. Board → body without
   * `nodeId` (old behaviour). A composite address (instance content `a/b`) does nothing — the daemon does not resolve it.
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
          // The detail follows the "Couldn't …: <detail>" pattern of the undo toast; Try again repeats the same step.
          setToastState({ message: `Couldn't copy as PNG: ${errorText(e)}`, kind: 'error', action: { label: 'Try again', run: () => void run() } });
        }
      };
      void run();
    },
    [slug],
  );
  /**
   * Copy as SVG / CSS (Figma "Copy as" parity): SVG from the export-download route (a single svg row, the node in its board);
   * CSS = the inline declarations of the node's live element (render writes all node styles as inline styles).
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
  /** Internal clipboard for when navigator.clipboard refuses a write (focus/permission) — used by the paste event as a fallback. */
  const internalClip = useRef<string | undefined>(undefined);
  /**
   * Number of the last copy in this window (canvas Ctrl/⌘+C/X and native copy/cut in text fields). The follow-up PNG write of a copy
   * only runs if its number is still the last one, so it does not overwrite clipboard content copied afterwards.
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
   * Ctrl/⌘+C / Ctrl/⌘+X (spec-clipboard-internal): the selected node trees → envelope `{"$lakar":1,"nodes":[…]}`
   * in text/plain, plus image/png for a single selection (other apps receive its image). Cut = copy + delete.
   *
   * spec-shortcut-latency: text/plain used to be written only after the daemon's 2x PNG export finished (measured ±0.8–1 s),
   * so a quick Ctrl+V after Ctrl+C pasted the old clipboard content and cut only deleted after the export. Now there are two
   * stages: (1) text/plain is written at once, (2) the PNG is exported in the background and rewritten with the same text.
   * Cut deletes at once and carries no PNG (the node is gone before the export finishes). Success is silent (no toast).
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
      // The PNG target is computed now (canvas geometry at copy time), only for a single selected node (the Copy as PNG rule).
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
      /** Stage 1: text/plain at once; true when the OS clipboard accepts it (internal fallback when refused). */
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
          // There is another copy already, or the window lost focus (clipboard write refused): keep the stage 1 text.
          if (seq !== copySeq.current || !document.hasFocus()) return;
          await navigator.clipboard.write([new ClipboardItem({ ...textItem(), 'image/png': blob })]);
        } catch {
          // The PNG is optional — a failed export/write does not cancel the copy (the stage 1 text stays on the clipboard).
        }
      });
      if (cut) {
        // The content is already captured in `text`: the delete need not wait for the clipboard write. No "Deleted …" toast (undo: Ctrl/⌘+Z).
        const plan = planAction('delete', sceneRef.current?.() ?? [], ids);
        if (plan && !('error' in plan)) void runPlan(plan, false);
      }
    },
    [slug, runPlan],
  );
  /** Property fallback for when the OS clipboard refuses a write (only used by pasteProps). */
  const internalPropsClip = useRef<string | undefined>(undefined);
  /** Properties carried by copy/paste properties (Ctrl/⌘+Alt+C/V, Figma parity: appearance, not layout/size). */
  const PROP_KEYS = ['fills', 'stroke', 'shadows', 'blur', 'backdropBlur', 'opacity', 'radius'] as const;
  /** Ctrl/⌘+Alt+C: copy the primary node's appearance properties → $lakarProps envelope in text/plain. */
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
        // Silent success (spec-shortcut-latency); only the internal fallback is announced (other apps don't see it).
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
  /** Read the clipboard text (internal fallback first; readText permission may be refused). */
  const readClipboardText = useCallback(async (): Promise<string | undefined> => {
    try {
      const t = await navigator.clipboard.readText();
      if (t) return t;
    } catch {
      // Clipboard read permission refused — try the internal fallback.
    }
    return internalPropsClip.current ?? internalClip.current;
  }, []);
  /** Ctrl/⌘+Alt+V: paste the appearance properties as an `update` op on every selected node. */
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
  /** Read the OS clipboard as a paste pick (there is no paste event for Ctrl/⌘+Shift+V/R). */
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
      // navigator.clipboard.read unavailable/refused — try readText.
    }
    try {
      const pick = clipboardPaste({ files: [], text: await navigator.clipboard.readText(), html: undefined });
      if (pick && !('file' in pick) && !('images' in pick)) return pick;
    } catch {
      // Refused.
    }
    return undefined;
  }, []);
  /** Paste from the right-click menu: the OS clipboard is read, then pasted like Ctrl/⌘+V. */
  const pasteFromMenu = useCallback(async () => {
    const pick = await readClipboardPick();
    if (!pick) {
      setToast('Nothing to paste.');
      return;
    }
    pastePick(pick);
  }, [readClipboardPick, pastePick, setToast]);
  /**
   * Ctrl/⌘+Shift+V (paste over) and Ctrl/⌘+Shift+R (paste to replace), Figma parity:
   * - over: the clipboard content is pasted in the primary selection's parent, centred on the selection bbox
   * (the root size is only known from a lakar envelope; otherwise the selection's top left corner).
   * - replace: paste at the primary selection's position, then delete the old selection (paste first — on failure the selection is intact).
   */
  const pasteAt = useCallback(
    async (mode: 'over' | 'replace') => {
      if (refuseMeasured()) return;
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
        // Board / no selection: a normal paste (into the board, centred).
        pastePick(pick);
        return;
      }
      const parentId = primary.parentId;
      if (!parentId) return;
      // Root size from the lakar envelope (single root: width/height; several: bbox of the roots).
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
          // Size unknown → the selection's top left corner.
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
        // Part of paste-replace, not a deliberate delete: no "Deleted …" toast.
        if (plan && !('error' in plan)) void runPlan(plan, false);
      } : undefined);
    },
    [pasteContent, pastePick, readClipboardPick, refuseMeasured, runPlan, setToast],
  );
  /** Run an action for `ids` (default the selection): action not applicable → toast/silent; one write request at a time. */
  const runAction = useCallback(
    (kind: EditAction, ids?: string[]) => {
      if (!editableRef.current || editing.current > 0) return;
      // Copy as PNG is not a document op (export + clipboard), so it is intercepted before planAction.
      if (kind === 'copy-png') {
        copyPng(ids ?? selectionRef.current);
        return;
      }
      if (!UNMEASURED.has(kind) && refuseMeasured()) return;
      const plan = planAction(kind, sceneRef.current?.() ?? [], ids ?? selectionRef.current, pageIdRef.current, layerNamer(docRef.current));
      if (!plan) return;
      if ('error' in plan) {
        setToast(plan.error);
        return;
      }
      void runPlan(plan, kind === 'delete');
    },
    [runPlan, setToast, copyPng, refuseMeasured],
  );
  // Arrow nudge: Δ accumulates while a commit runs; sent after the document has loaded at the previous commit rev, with
  // x/y from the stored document (canvas geometry is only re-measured after the board is remounted).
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
        // Failed: the Δ accumulated during the request is dropped (not carried into the next nudge).
        n.dx = 0;
        n.dy = 0;
      }
    });
  }, [applyEdit]);
  useEffect(() => flushNudge(), [currentRev, flushNudge]);
  // Selection changed: unsent Δ belongs to the old selection.
  useEffect(() => {
    nudge.current.dx = 0;
    nudge.current.dy = 0;
  }, [selection]);
  /** Stored nodes relevant for rotate/text styles: the top members of the selection + properties from the current document. */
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
  // Action shortcuts (not while typing, including inline text editing, or while a dialog/menu is open).
  useEffect(() => {
    if (!editable) return;
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector('.modal-scrim, .menu-layer')) return;
      const s = shortcutAction(e);
      if (!s) return;
      // In typing fields only the text style combos (B/I/U, <>) run — patching the selected text node's properties.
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
      // Selection navigation (Figma): Enter goes into a container, Shift+Enter/`\' to the parent, Tab/Shift+Tab to siblings.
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
        // A direct variant master, or an instance → set from its anchor master.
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
      if (('rotate' in s || 'resize' in s) && refuseMeasured()) {
        e.preventDefault();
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
      // Arrows on a Layers row = tree navigation, not nudge.
      if (e.target instanceof HTMLElement && e.target.closest('[role="treeitem"]')) return;
      e.preventDefault();
      if (refuseMeasured()) return;
      nudge.current.dx += s.nudge[0];
      nudge.current.dy += s.nudge[1];
      flushNudge();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [editable, runAction, runPlan, refuseMeasured, flushNudge, styledNodes, copySelection, copyProps, pasteProps, pasteAt]);
  /** Present, starting at the board being worked on (presentStart.ts). */
  const present = useCallback(() => {
    const d = docRef.current;
    location.hash = presentHash(slug, { board: d && presentStart(d, selectionRef.current, pageIdRef.current)?.id });
  }, [slug]);
  // View keys (still work read-only): tabs, comments/cursor, outline, shortcuts panel, present, F6.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (typingTarget(e) || document.querySelector('.modal-scrim, .menu-layer')) return;
      const v = viewShortcut(e);
      if (!v) return;
      // The left sidebar only has Page + Assets: ⌥3 (formerly Comments) does nothing.
      if (v.view === 'tab' && (v.tab ?? 0) > 1) return;
      e.preventDefault();
      if (v.view === 'tab') {
        setLeftTab((['layers', 'assets'] as const)[v.tab ?? 0] ?? 'layers');
        // Left sidebar collapsed/drawer closed → open it first so the tab is visible (Figma ⌥1/2/3 parity).
        if (sidebars.collapsed.left) toggleSidebar('left', true);
        setLayersOpen(true);
      }
      else if (v.view === 'toggle-proto') setTab((t) => (t === 'prototype' ? 'design' : 'prototype'));
      else if (v.view === 'comments') setCommentsHidden((h) => !h);
      else if (v.view === 'cursors') setCursorsHidden((h) => !h);
      else if (v.view === 'outline') setOutline((o) => !o);
      else if (v.view === 'shortcuts') setShortcutsOpen((o) => !o);
      else if (v.view === 'quick-actions') setQuickOpen((o) => !o);
      else if (v.view === 'present') present();
      else if (v.view === 'focus-cycle') cycleFocusRegion();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [present, sidebars.collapsed.left, toggleSidebar, cycleFocusRegion]);
  /** Action context menu (live canvas / Layers row) with the selection at the time it opens. */
  const [editMenu, setEditMenu] = useState<{ x: number; y: number; ids: string[] } | undefined>(undefined);
  const openLayerMenu = useCallback((id: string, x: number, y: number) => {
    const cur = selectionRef.current;
    const ids = cur.includes(id) ? [...cur] : [id];
    if (!cur.includes(id)) setSelection(ids);
    setEditMenu({ x, y, ids });
  }, []);

  // ---- Components (components epic story 4): insert instance from Assets, Reset all, Detach from the Design panel ----
  const latestComponentsRef = useRef(latestComponents);
  latestComponentsRef.current = latestComponents;
  /** Insert an instance of master `masterId` (Assets `+` or drop): one `add` request, selection = the new instance. */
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
   * Detach from the Instance group button: ops are built from stored ids (not canvas geometry, which may not be measured yet),
   * selection = the detached nodes.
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
  /** Reset all (Instance group): drop all instance overrides in one request. */
  const resetAllOverrides = useCallback(
    (instanceId: string, name: string) => {
      if (!editableRef.current || editing.current > 0) return;
      void applyEdit(resetAllOps(instanceId), `Reset overrides on ${name}`);
    },
    [applyEdit],
  );
  /** Select all instances (spec-swap-instance): on this page, or the first page that has any. */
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
      // An active page without a stored id = the first page.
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
   * Props/slot actions (story 5): a sequential queue; ops are built from the latest stored document after the previous
   * action's rev has loaded (max 3 s), one ops request per action. Builder error → toast without a request.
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
  /** Swap component: one ops request for all selected instances (a single undo step). */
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
        // Slot content with no place in the new component is dropped too: say so, undo brings it back.
        if (lost > 0 && docRef.current?.rev !== before) setToastState({ message: `${name} has no matching slot, so the content in it was removed. Undo brings it back.`, kind: 'info' });
      });
    },
    [enqueueComponent],
  );

  // Esc closes Version history / Activity (Comments: Esc is handled by the canvas, leaving comment mode).
  // This hook sits above the early return; `closeMenuPanelRef` is set after closeMenuPanel is defined.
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
  // Hug boards: height = the canvas's measured size (frame, selection, export), not `'hug'`.
  // Page children: boards, and free nodes (v20) with measured boxes (`rootSizes`; before measuring: the stored size).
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
  /** Boards only (no free nodes): targets for menu insert, instances, sections. */
  const realBoards = boards.filter((b) => !(b as { free?: string }).free);
  const selectedInfo = selectedId ? index.get(selectedId) : undefined;
  /** The selected node's inspect has arrived but without a size (room/web client document: bounds need a render). */
  const inspectUnmeasured = inspect?.state === 'ok' && inspect.value.node.id === selectedId && !inspect.value.node.bounds;
  const liveBounds = selectedId && inspectUnmeasured ? sceneBounds(sceneRef.current?.() ?? [], selectedId, boards) : undefined;
  const highlight: Highlight | undefined =
    selectedInfo && inspect?.state === 'ok' && inspect.value.node.id === selectedId && inspect.value.node.bounds
      ? { boardId: inspect.value.boardId, bounds: inspect.value.node.bounds }
      : selectedInfo && selectedId && (isComposite(selectedId) || selectedInSlot)
        ? { boardId: selectedInfo.boardId, bounds: sceneBounds(sceneRef.current?.() ?? [], selectedId, boards) ?? [0, 0, 0, 0] }
        : selectedInfo && liveBounds
          ? // No inspect size → live canvas geometry (node not measurable → highlight the board as before).
            { boardId: selectedInfo.boardId, bounds: liveBounds }
          : selectedInfo
            ? { boardId: selectedInfo.boardId }
            : undefined;
  /**
   * Design panel targets (story 5): stored node + resolved counterpart + parent layout + measured live DOM size, in
   * selection order (last = primary). Only computed while the Design tab is open.
   */
  const designTargets: DesignTarget[] =
    tab === 'design'
      ? selection.flatMap((id) => {
          const info = index.get(id);
          // Instances and instance content (components epic story 4): the expanded effective node with token refs intact
          // (`expandedNodeAt`), so panel edits become overrides in core (AD-12).
          const inInstance = isComposite(id) || components?.kinds.get(id) === 'instance';
          const ct = inInstance && components ? componentTarget(d, components, id) : undefined;
          const n = inInstance ? ct?.stored : findNode(d, id);
          if (!info || !n) return [];
          // Parent from the resolved document: the parent of instance/slot content is a composite address (layout without tokens).
          const parentRaw = info.parentId ? ((resolvedShown && findNode(resolvedShown, info.parentId)) ?? findNode(d, info.parentId)) : undefined;
          const parentLayout = parentLayoutOf(n.type, parentRaw);
          const r = resolvedShown ? findNode(resolvedShown, id) : undefined;
          const mode = effectiveMode(findNode(d, info.boardId), d.tokenModes);
          return [{ id, type: n.type, name: n.name, stored: n, resolved: r ?? n, parentLayout, measured: measureLiveSize(document, info.boardId, id), mode, overrides: ct?.overrides }];
        })
      : [];
  /** Header and Instance group of the Design panel for a single master/instance/instance content selection. */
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
  /** Export section target (viewer-panel-redesign design): a single selected stored node (not a composite address). */
  const exportSel =
    selection.length === 1 && selectedId && !isComposite(selectedId)
      ? (() => {
          const info = index.get(selectedId);
          return info ? { boardId: info.boardId, nodeId: selectedId, name: info.name } : undefined;
        })()
      : undefined;
  // Inline file rename (double-click the title at top left). A shared room cannot be renamed from here.
  const canRenameFile = !room.joined && !preview && !offline;
  // `fileName` (case-sensitive display name) is declared above through useDocName.
  const commitTitle = async () => {
    if (titleEdit === undefined || titleBusy) return;
    const name = titleEdit.trim();
    // Exactly the same name (case included) → nothing changes; a case-only difference is still saved.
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
  /** Layers tree from the resolved document (instance content can be opened); resolve failed → the stored board. */
  const treeBoards = ((resolvedShown?.pages.find((p) => p.id === page?.id)?.children ?? page?.children ?? []) as unknown as TreeNode[]);
  /** Pick a page from Pages: selections on other pages are released (Inspect does not show nodes that are not visible). */
  /** Copy as SVG: the daemon SVG export route only accepts stored paths, frames and boards. */
  const svgCopyable = (id: string) => !id.includes('/') && ['path', 'frame', 'board'].includes(index.get(id)?.type ?? '');
  /** Quick actions items (⌘/): edit actions (status from the current selection), clipboard, selection, view, pages, layers. */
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
      { id: 'v:present', label: 'Present', group: 'View', run: present },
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
  /** Locate in the Agent Commit Row: select the node, then pan the camera to its board if not visible yet (Focus mechanism). */
  const locate = (id: string) => {
    const info = index.get(id);
    if (!info || preview) return;
    select(id);
    setFocus({ boardId: info.boardId, nonce: Date.now() });
  };
  /** "Selection shared with agents" badge (design RIpNN): the selection is not empty and an agent is Live on this document. */
  const shareBadge = selection.length > 0 && !preview && !offline && hasLive ? shareBadgeText(selectedId ? index.get(selectedId)?.name : undefined, selection.length) : undefined;
  /** Last rev at which each board changed (≤ document rev): other boards' PNGs are reused from cache. */
  const onCanvasInsert = (kind: InsertKind, at: InsertPoint) => {
    // Text tool: the text colour follows the background at the insert point (dark background → white).
    if (kind === 'text' && at.ink) insert(canvasInsertTarget(kind, at, boards, page), { textColor: at.ink });
    else beginInsert(canvasInsertTarget(kind, at, boards, page));
  };
  /** Pick a device preset with the Frame tool (spec-viewer-device-presets): a preset board to the right of the last board of the active page. */
  const onFramePreset = (preset: BoardPreset) => {
    if (!page) return;
    // Figma parity: choosing a size from the right panel creates the frame, then returns to Select (new frame selected).
    canvasTool.current?.('select');
    const { code, description } = insertBoardPlaced(page.id, boards, preset);
    void runEdit(code, description, (id) => {
      if (!id) return;
      pendingSelect.current = id;
      setSelectedId(id);
    });
  };
  /** "+" menu: the selected board (or the page's first board) at top left + 40px; no board → Frame becomes a new board on the active page. */
  const menuBoard = (selectedInfo && realBoards.find((b) => b.id === selectedInfo.boardId)) ?? realBoards[0];
  const onMenuInsert = (kind: InsertKind) => {
    const t = menuInsertTarget(kind, menuBoard, boards, page);
    if (t) beginInsert(t);
  };
  const boardRevs: Record<string, number> = {};
  for (const b of boards) boardRevs[b.id] = Math.min(d.rev, Math.max(baseRev, touched[b.id] ?? -1));

  // ---- Comments (story 9.4) ----
  // Threads live at the document root (schema v10), so they load with the document: new writes/`change` events from
  // other windows already trigger `loadDoc`, no separate list fetch is needed. Page/layer names for the panel come
  // from the existing `index`/`d.pages`; the server's `nodeName`/`pageName` are only a fallback.
  const commentThreads = (latestDoc.comments ?? []) as CommentThread[];
  /** One comment write request: busy during the request, success → reload (own rev/event is filtered), failure → toast. */
  const commentWrite = <T,>(fn: () => Promise<T>, after?: (r: T) => void) => {
    if (commentBusy) return Promise.resolve(undefined as T); // one comment write at a time (the input is already disabled).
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
  /** Tapping the Comment tool on a page point: open a draft (an open popover is replaced by the new draft). */
  const onCommentAt = ({ x, y, nodeId, prototype }: { x: number; y: number; nodeId?: string; prototype?: CommentPrototype }) => {
    if (commentDraft) return; // a draft is open: don't overwrite it — the text being typed would be lost.
    setOpenThreadId(undefined);
    setCommentDraft({ x, y, ...(nodeId !== undefined ? { nodeId } : {}), ...(prototype ? { prototype } : {}), pageId: page?.id });
  };
  const submitComment = (text: string) => {
    const draft = commentDraft;
    if (!draft) return;
    // Page x/y are always sent (also with nodeId): the server uses the node's stored position, which is parent-relative,
    // and the pin lands at the wrong coordinates when there is no live geometry (other page / render off).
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
  // "Ask agent to fix" mailbox (spec-comment-to-fix): request/cancel through the fix route; success → reload like other writes.
  const requestFix = (threadId: string, agent?: string) => commentWrite(() => api.requestFix(slug, threadId, agent));
  const cancelFix = (threadId: string) => commentWrite(() => api.cancelFix(slug, threadId));
  /** Prototype error → a thread on that prototype + a fix request; the same error reuses the open thread that already exists. */
  const askPrototypeFix = (p: CodePrototype, message: string, path?: string) => {
    const text = `${p.url !== undefined ? 'App' : 'Prototype'} error: ${message}`.slice(0, COMMENT_TEXT_MAX);
    const old = commentThreads.find((t) => t.status === 'open' && t.prototype?.id === p.id && t.messages[0]!.text === text);
    setCommentsHidden(false);
    setCommentDraft(undefined);
    void commentWrite(async () => {
      const id = old?.id ?? (await api.addComment(slug, { text, prototype: { id: p.id, ...(path !== undefined ? { path } : {}) } })).thread.id;
      setOpenThreadId(id);
      // The thread is saved even if the fix request failed: the document is still reloaded so the next attempt uses it.
      if (old?.fixRequest?.status !== 'open') await api.requestFix(slug, id).catch((e) => setToast(e instanceof ApiError ? failureText(e.message, e.hint) : errorText(e)));
    });
  };
  /** Copy prompt = manual fallback: the same text as the daemon's prompt message, to the clipboard + toast. */
  const copyFixPrompt = (t: CommentThread) => {
    navigator.clipboard
      .writeText(fixPromptText(slug, t, undefined, latestDoc.codePrototypes?.find((p) => p.id === t.prototype?.id)?.url))
      .then(
        () => setToastState({ message: 'Fix prompt copied to clipboard', kind: 'info' }),
        () => setToast('Couldn’t copy to the clipboard. Select the text and copy it manually.'),
      );
  };
  /** Copy prototype prompt (spec-code-prototype): prototypes are made by agents, so the app only copies the prompt. */
  const copyPrototypePrompt = (board: { id: string; name: string }) => {
    void copyText(createPrototypePrompt(slug, board)).then(
      () => setToastState({ message: 'Prompt copied. Paste it to your agent.', kind: 'info' }),
      () => setToast('Couldn’t copy to the clipboard.'),
    );
  };
  /** A running app needs lakard on this computer: not the web client, not a cloud workspace. */
  const readOnlyReason = preview ? 'Not available while previewing a version' : viewOnly ? 'You can only view this file' : 'lakard is offline';
  // Import and paste are done by lakard; the web client without lakard does not have them.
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
  /** "Choose agent" menu options: harness names of Live agents on this document (unique, sorted). */
  const fixAgents = [...new Set(views.filter((v) => v.live).map((v) => whoOf(v.session)).filter((n): n is string => n !== undefined))].sort();
  /** Click a thread in the panel: go to its page, open the popover and focus the board that owns the pin (Focus mechanism). */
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
  /** Canvas comment layer props: hidden during a version preview (the document is not current). */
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

  /** Pick a panel tab; a collapsed mobile sheet opens to half. */
  const openTab = (t: Tab) => {
    setTab(t);
    setSheet(sheetForTab);
  };
  /** Close a focus panel (Comments/Version history/Activity) → back to Design; a version preview ends too. */
  const closeMenuPanel = () => {
    if (tab === 'comments') {
      // Leave comment mode: Canvas returns to Select → onToolChange restores the previous tab.
      setExitComment(Date.now());
      setCommentMode(false);
      return;
    }
    if (tab === 'history') setPreview(undefined);
    setTab('design');
  };
  closeMenuPanelRef.current = closeMenuPanel;

  // Room peer chips (collab story 5): click = Follow; Spotlight button at the end. Top bar (mobile) and canvas corner (desktop).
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
                {/* Desktop: a sentence; mobile (narrow top bar): the count only. */}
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
        {/* Room peer chips (collab story 5): round = human, square = agent; max 3, then "+N". */}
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
            {/* Web client: the file menu (Open/Copy link/Leave room) belongs to the desktop app — not shown. */}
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
          {/* Project this file lives in (a file without a project = Drafts); a team file = the team's name. */}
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
            {/* Local components (components epic story 4, design C2xbUQ): click = select the master, + = insert an instance, drag = drop onto the canvas. */}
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
        statePreview={statePreview}
        onStatePreviewEnd={endStatePreview}
        onRefuseGesture={shownStates ? refuseMeasured : undefined}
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
        // Web client (app.lakar.dev): the in-browser backend does not support comments yet — the Comment tool is hidden.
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
          {tab === 'prototype' && <PrototypePanel slug={slug} doc={latestDoc} pageId={pageId} selection={selection} editable={editable} onCommit={commitOps} preview={statePreview} onPreview={setStatePreview} scene={currentScene} onSelect={selectMade} />}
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
      {/* Grid track bands on the canvas while the track list shows in the Design panel (spec-design-batch item 2). */}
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

/** Short Restore confirmation: the version is restored as a new revision, history is not deleted. */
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

/** "Similar layer" signature (⌥⌘A): type + main fill + stroke + text style / icon / instance master. */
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
  /** Room peers selecting/editing each node (peer color dots at the end of the row, Figma style). */
  peers?: ReadonlyMap<string, readonly LayerPeer[]> | undefined;
  /** Eye/lock button on row hover (Figma): toggle hidden/locked on a stored node. */
  onLayerState?: ((id: string, kind: 'hide' | 'lock') => void) | undefined;
  /** Double-click a row name (Figma): start inline rename of that row. */
  onStartRename?: ((id: string) => void) | undefined;
  /** Pointer enters/leaves a row: that layer is highlighted on the canvas (undefined = none). */
  onHover?: ((id: string | undefined) => void) | undefined;
  /** A row dragged and dropped on another row (Figma): new order/parent; undefined = drag disabled. */
  onDropLayer?: ((dragId: string, targetId: string, zone: LayerDropZone) => void) | undefined;
  /** Stored master/instance (epic komponen story 4): purple component/diamond icon. */
  kinds?: ReadonlyMap<string, 'master' | 'instance'> | undefined;
  /** Ids of instances whose master is missing (spec-layer-type-icons): dashed --danger diamond icon. */
  missing?: ReadonlySet<string> | undefined;
  /** Right-click a row: the edit action menu (story 6) at (x, y). */
  onMenu?: (id: string, x: number, y: number) => void;
  nodes: TreeNode[];
  selectedId: string | undefined;
  /** All selected nodes (multi-selection from the canvas); without it only `selectedId`. */
  selectedIds?: readonly string[];
  /** Shift-click a row: add/remove from the selection. */
  onToggle?: (id: string) => void;
  selectedPath: NodeInfo | undefined;
  index: Map<string, NodeInfo>;
  onSelect: (id: string) => void;
  /** Agent state per row (app 5): agent (working), created (slide-in), changed (fading dot). */
  marks?: ReadonlyMap<string, LayerMarkInfo> | undefined;
  /** The row being renamed inline (Ctrl/⌘+R); its label becomes an input. */
  renaming?: string | undefined;
  /** Commit rename: called with (id, new name); same/empty name → no write by the caller. */
  onRename?: ((id: string, name: string) => void) | undefined;
  /** Close the rename input (after commit or Escape/blur cancel). */
  onRenameEnd?: (() => void) | undefined;
}) {
  // Virtual section rows (board.section, spec-layer-type-icons): visual grouping; local fold state.
  const top = useMemo(() => groupTopLevel(nodes), [nodes]);
  const [open, setOpen] = useState<Set<string>>(() => new Set([...nodes.map((n) => n.id), ...top.filter((t): t is Extract<TopLevel, { kind: 'section' }> => t.kind === 'section').map((t) => sectionKey(t.name))]));
  // Open the ancestors of the selected node (e.g. picked from Checks) so its row is visible.
  useEffect(() => {
    if (!selectedPath) return;
    const anc: string[] = [];
    for (let p = selectedPath.parentId; p; p = index.get(p)?.parentId) anc.push(p);
    // The section row wrapping the selected board is opened too if folded.
    for (const t of top) if (t.kind === 'section' && t.boards.some((b) => b.id === selectedPath.boardId)) anc.push(sectionKey(t.name));
    if (anc.some((id) => !open.has(id))) setOpen((prev) => new Set([...prev, ...anc]));
  }, [selectedPath]);
  // Scroll to the selected row as soon as the row EXISTS: pasted/inserted nodes only appear after the document reloads, so
  // the reveal request is kept until the row is rendered (not only when the id changes).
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
  /** Alt+click the arrow (Figma): open/close the node and all its descendants. */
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
  // Row drag (Figma): the dragged row and the drop zone on the target row (line above/below or container highlight).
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
          // Boards are only reordered among boards; a normal node dropped on a board always goes inside it.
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
        {/* Instances nested inside an instance show with composite address `I/J`: the last segment = stored id J. */}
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
        {/* Semantic tag (v7, frame/text): a `<tag>` mono chip at the end of the row — export metadata, not geometry. */}
        {typeof tag === 'string' && tag !== '' && <span className="layer-tag">{`<${tag}>`}</span>}
        {/* Key per execute: the next execute on the same node replays the dot fade. */}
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
      // Virtual section row: not a node — click/keyboard only folds/unfolds, it cannot be selected/renamed/have a menu.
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
