// Dashboard — Recents (design section 01) and the Files / Archive / Settings pages (section 02): sidebar + document grid/list.
// Thumbnail = screenshot of the first board (Thumb.tsx). Sidebar search with a results dropdown (Search.tsx), Ctrl/⌘ F focuses it.
// File management: New file button, card context menu (right-click / "…" / shortcuts F2, Del, Ctrl D, Shift F10); the list
// reloads through `api.onDocsChanged` and when an agent finishes changing a document (activity stream). "Live" badge +
// "<agent> is editing…" subtitle for documents an agent is working on (live.ts).
// Accessibility: cards/rows are not buttons; their title is the link (active) / button (archived) that holds focus, shortcuts
// (`aria-keyshortcuts` + tooltip) and whole card click. The "…" button is a sibling of the link, not nested.
// Tablet/mobile (≤768px, design "Tablet/Mobile — Grid/List"): the Dashboard top bar (menu, profile, Search / search icon)
// replaces the title bar in a browser; the sidebar becomes a drawer. Mobile: New file becomes a "+" icon, two-line list.
// Folders (app 10): the Files page shows "Folders" (Folder Item) then "Files"; `#/files/<id>` opens a folder
// with the breadcrumb `Files › <name>`. New folder, folder menu, "Move to…", and dragging cards/rows onto a folder/breadcrumb.
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { AccountChip } from './AccountChip';
import { activityHub } from './activity';
import { api, errorText, OfflineError, type DaemonStatus, type DocSummary, type FolderState } from './api';
import { openDoc } from './App';
import { FileMenu, Menu, SHORTCUT, type MenuTarget } from './FileMenu';
import { displayName } from './docNames';
import { CHANGELOG_HASH, CONNECTIONS_HASH, docHash, DRAFTS_ID, DRAFTS_NAME, fileErrorText, folderHash, inFolder, memberOf, parseSort, SETTINGS_HASH, SORT_KEYS, SORT_LABEL, sortDocs, type SortKey } from './files';
import { isDesktop, openExternal } from './desktop';
import { dragSource, FolderItem, FolderMenu, FolderNameDialog, useDropTarget, type FolderMenuTarget } from './Folders';
import { Changelog } from './Changelog';
import { knownCloudStatus } from './cloudWorkspace';
import { Connections } from './Connections';
import { relativeTime } from './format';
import { useNow, useRetry } from './hooks';
import { Icon, type IconName } from './icons';
import { checkView, lastAgentView } from './listColumns';
import { liveDocs, type LiveDoc } from './live';
import { NewFileDialog } from './NewFileDialog';
import { Search } from './Search';
import { SettingsGeneral, SettingsLayout } from './SettingsGeneral';
import { SettingsUpdates } from './SettingsUpdates';
import { openInNewTab } from './tabs';
import { TeamPage, TeamsNav } from './Teams';
import { docSubtitle, Thumb } from './Thumb';
import { UpdateBanner } from './UpdateBanner';

type View = 'grid' | 'list';
const VIEW_KEY = 'lakar.viewer.view';
const SORT_KEY = 'lakar.viewer.sort';
const CONNECT_KEY = 'lakar.viewer.connectCollapsed';
// Feedback link in the sidebar footer → repo issues (per lakar-ui.pen Sidebar > Footer).
const FEEDBACK_URL = 'https://github.com/fatmuh/lakar/issues';

function stored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function store(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // storage unavailable: keep going
  }
}

export type DashboardPage = 'recents' | 'files' | 'archive' | 'team' | 'settings' | 'connections' | 'updates' | 'changelog';

/** Button to the Connections page ("Install in an agent" writes the config; manual copy is there). */
function ConnectLink({ className = '' }: { className?: string }) {
  return (
    <a className={`btn ${className}`} href={CONNECTIONS_HASH}>
      <Icon name="plug" size={15} />
      Connect an agent
    </a>
  );
}

/** "Connect an agent" sidebar card; the "–" button folds it (remembered per browser). */
function ConnectCard() {
  const [collapsed, setCollapsed] = useState(() => stored(CONNECT_KEY) === '1');
  const toggle = () => {
    setCollapsed((c) => {
      store(CONNECT_KEY, c ? '0' : '1');
      return !c;
    });
  };
  return (
    <div className={`connect-card${collapsed ? ' collapsed' : ''}`}>
      <div className="connect-title">
        <span>Connect an agent</span>
        <button type="button" className="icon-btn connect-toggle" aria-expanded={!collapsed} aria-label={collapsed ? 'Expand Connect an agent' : 'Collapse Connect an agent'} onClick={toggle}>
          <Icon name={collapsed ? 'plus' : 'minus'} size={14} />
        </button>
      </div>
      {!collapsed && (
        <>
          <p>Point Claude Code, Codex, or any ACP harness at Lakar's MCP server.</p>
          <ConnectLink className="connect-copy" />
        </>
      )}
    </div>
  );
}

type MenuState = MenuTarget & { dialog?: 'rename' | 'delete' };

/** Empty State (design component): 56px icon circle, 16/600 title, 300px description, action. */
function EmptyState({ icon, title, children, action, className = '' }: { icon: IconName; title: ReactNode; children?: ReactNode; action?: ReactNode; className?: string }) {
  return (
    <div className={`empty-state ${className}`}>
      <span className="empty-icon">
        <Icon name={icon} size={22} />
      </span>
      <strong>{title}</strong>
      {children && <span className="empty-desc">{children}</span>}
      {action && <div className="empty-action">{action}</div>}
    </div>
  );
}

const STEPS: { icon: IconName; title: string; text: string }[] = [
  { icon: 'plug', title: 'Connect your harness', text: "Add Lakar's MCP server to Claude Code, Codex, or any ACP client." },
  { icon: 'pencil', title: 'Ask for a design', text: 'Describe the screen in your harness. Lakar never asks for a prompt here.' },
  { icon: 'activity', title: 'Watch it land', text: 'Changes stream in live, with layout_check after every execute.' },
];

/** First-time Recents (design "Recents — Empty"): empty state + "How it works". */
function FirstRun() {
  return (
    <div className="first-run">
      <EmptyState icon="file" title="No designs yet" action={<ConnectLink />}>
        Ask your agent to design something. Files show up here as soon as the first change lands.
      </EmptyState>
      <section className="get-started" aria-labelledby="how-it-works">
        <h2 id="how-it-works" className="section-label">
          How it works
        </h2>
        <ol className="steps">
          {STEPS.map((s, i) => (
            <li key={s.title} className="step">
              <span className="step-head">
                <span className="step-number">{i + 1}</span>
                <Icon name={s.icon} size={16} />
              </span>
              <strong>{s.title}</strong>
              <span>{s.text}</span>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}

/** File card/row: click opens (archive: opens the menu), right-click / "…" opens the menu, shortcuts on the title link. */
function fileHandlers(archived: boolean, setMenu: (m: MenuState) => void, onDuplicate: (slug: string) => void) {
  return (d: DocSummary) => {
    const menuAt = (e: MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      setMenu({ slug: d.slug, x: e.clientX, y: e.clientY });
    };
    const menuBelow = (e: MouseEvent<HTMLElement>) => {
      e.stopPropagation();
      const r = e.currentTarget.getBoundingClientRect();
      setMenu({ slug: d.slug, x: r.left, y: r.bottom + 4 });
    };
    /** Click anywhere on the card/row (not the "…" button). Ctrl/⌘/middle click → new tab without switching. */
    const open = (e: MouseEvent<HTMLElement>) => {
      e.preventDefault();
      if (archived) return setMenu({ slug: d.slug, x: e.clientX, y: e.clientY });
      if (e.ctrlKey || e.metaKey || e.button === 1) openInNewTab(d.slug);
      else openDoc(d.slug);
    };
    /** Shortcuts on the title link/button (the card's focus holder). Enter = the element's native click. */
    const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
      const r = (e.currentTarget.closest('.card, .list-row') ?? e.currentTarget).getBoundingClientRect();
      const at = { slug: d.slug, x: r.left + 16, y: r.top + 16 };
      if (e.key === 'F2' && !archived) {
        e.preventDefault();
        // Remote room (collab story 5): the daemon rejects rename → open the normal menu (with Leave room).
        setMenu(d.remote ? at : { ...at, dialog: 'rename' });
      } else if (e.key === 'Delete') {
        e.preventDefault();
        setMenu(d.remote ? at : { ...at, dialog: 'delete' });
      } else if (e.key.toLowerCase() === 'd' && (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && !archived) {
        e.preventDefault();
        if (d.remote) setMenu(at);
        else onDuplicate(d.slug);
      } else if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
        e.preventDefault();
        setMenu(at);
      }
    };
    return { open, menuAt, menuBelow, onKeyDown };
  };
}

/** Card/row title: document link (Enter opens) or, in Archive, a button that opens the menu. */
function FileLink({ d, archived, className, onOpen, onKeyDown }: { d: DocSummary; archived: boolean; className: string; onOpen: (e: MouseEvent<HTMLElement>) => void; onKeyDown: (e: KeyboardEvent<HTMLElement>) => void }) {
  const click = (e: MouseEvent<HTMLElement>) => {
    e.stopPropagation();
    onOpen(e);
  };
  if (archived)
    return (
      <button type="button" className={`file-link ${className}`} aria-haspopup="menu" aria-keyshortcuts={SHORTCUT.archived.aria} title={SHORTCUT.archived.title} onClick={click} onKeyDown={onKeyDown}>
        {displayName(d)}
      </button>
    );
  return (
    <a className={`file-link ${className}`} href={docHash(d.slug)} aria-keyshortcuts={SHORTCUT.file.aria} title={SHORTCUT.file.title} onClick={click} onAuxClick={(e) => e.button === 1 && click(e)} onKeyDown={onKeyDown} draggable={false}>
      {displayName(d)}
      {d.team && (
        <span className="remote-badge" title={`Team file in ${d.team.name}${d.connected === false ? ' — reconnecting' : ''}`}>
          {d.team.name}
        </span>
      )}
      {d.remote === true && !d.team && (
        <span className="remote-badge" title={`Shared room${d.server ? ` on ${d.server}` : ''}${d.connected === false ? ' — reconnecting' : ''}`}>
          Remote
        </span>
      )}
    </a>
  );
}

/** Value of a List column the daemon does not know yet (no history, old session, or not checked since a change). */
function Unknown({ title }: { title?: string }) {
  return (
    <span className="list-unknown" title={title}>
      —
    </span>
  );
}

/** "Last agent" column (`List Row` design): initial avatar + harness name; an edit from the app = "You". */
function LastAgent({ client, agent }: { client: string | undefined; agent: string | undefined }) {
  const v = lastAgentView(client, agent);
  return (
    <span className="list-col list-agent">
      {v ? (
        <>
          <span className={`list-avatar ${v.kind}`} aria-hidden="true">
            {v.initial}
          </span>
          <span className="list-agent-name">{v.label}</span>
        </>
      ) : (
        <Unknown />
      )}
    </span>
  );
}

/** "Checks" column: the last check result covering all boards at the current rev. */
function CheckStatus({ check }: { check: DocSummary['check'] }) {
  const v = checkView(check);
  return (
    <span className="list-col list-check">
      {v ? (
        <>
          <span className={`check-dot ${v.tone}`} aria-hidden="true" />
          {v.text}
        </>
      ) : (
        <Unknown title="Not checked since the last change" />
      )}
    </span>
  );
}

function MoreButton({ onClick }: { onClick: (e: MouseEvent<HTMLElement>) => void }) {
  return (
    <button type="button" className="icon-btn more-btn" aria-label="More actions" aria-haspopup="menu" title="More actions (Shift+F10)" onClick={onClick}>
      <Icon name="ellipsis" size={16} />
    </button>
  );
}

function LiveBadge({ live }: { live: LiveDoc }) {
  return (
    <span className={`live-badge ${live.color}`} title={live.running ? `${live.label} is editing` : `${live.label} is connected`}>
      <i />
      Live
    </span>
  );
}

const liveSubtitle = (live: LiveDoc | undefined, d: DocSummary) => (live?.running ? `${live.label} is editing…` : live ? `${live.label} · ${relativeTime(d.updatedAt)}` : docSubtitle(d));

/** Built-in Drafts project: files without a folder. Not a stored folder — cannot be renamed or deleted. */
const DRAFTS_FOLDER = { id: DRAFTS_ID, name: DRAFTS_NAME, createdAt: '' };
const TITLES: Record<Exclude<DashboardPage, 'team' | 'settings' | 'connections' | 'updates' | 'changelog'>, string> = { recents: 'Recents', files: 'Projects', archive: 'Archive' };
const NO_FOLDERS: FolderState = { folders: [], membership: {} };

/** Folder name order, case-insensitive (the daemon already sorts; also kept here). */
const byFolderName = <T extends { name: string }>(folders: readonly T[]): T[] => [...folders].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));

/** Folder page breadcrumb: "Files" (link + drop target back to root) › folder name. */
function Breadcrumb({ name, onDropRoot }: { name: string; onDropRoot: (slug: string) => void }) {
  const drop = useDropTarget(onDropRoot);
  return (
    <nav className="breadcrumb" aria-label="Breadcrumb">
      <a href={folderHash()} className={`breadcrumb-root${drop.active ? ' drop-target' : ''}`} {...drop.props}>
        Projects
      </a>
      <Icon name="chevronRight" size={18} className="breadcrumb-sep" />
      <h1 className="breadcrumb-current">{name}</h1>
    </nav>
  );
}

/** Files page sort control ("Filter Bar" → "Sort" design: Last edited ▾). */
function SortControl({ sort, onSort }: { sort: SortKey; onSort: (s: SortKey) => void }) {
  const [at, setAt] = useState<{ x: number; y: number } | undefined>(undefined);
  return (
    <>
      <button
        type="button"
        className="sort-btn"
        aria-haspopup="menu"
        aria-expanded={!!at}
        aria-label={`Sort by ${SORT_LABEL[sort]}`}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setAt({ x: r.right - 180, y: r.bottom + 4 });
        }}
      >
        <Icon name="arrowDownUp" size={14} />
        <span className="sort-label">{SORT_LABEL[sort]}</span>
        <Icon name="chevronDown" size={12} className="sort-chevron" />
      </button>
      {at && (
        <Menu
          x={at.x}
          y={at.y}
          onClose={() => setAt(undefined)}
          items={SORT_KEYS.map((k) => ({
            label: SORT_LABEL[k],
            checked: k === sort,
            run: () => {
              setAt(undefined);
              onSort(k);
            },
          }))}
        />
      )}
    </>
  );
}

/** Agent activity stream: Live badge and list reload when an agent finishes changing a document. */
function useLive(onDocChange: () => void) {
  // The stream is shared through `activityHub` (one connection per window, also used by Viewer and Connections).
  const activity = useSyncExternalStore(activityHub.subscribeState, activityHub.getState);
  const change = useRef(onDocChange);
  change.current = onDocChange;
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = activityHub.listen({
      onEvent: (event) => {
        // An agent execute/rename finished (new rev) → list + thumbnail are stale. Batched so a burst of calls needs one reload.
        if (event.type === 'call' && event.call.status !== 'running' && event.call.status !== 'error' && typeof event.call.rev === 'number') {
          clearTimeout(timer);
          timer = setTimeout(() => change.current(), 400);
        }
      },
      onReconnect: () => change.current(),
    });
    return () => {
      clearTimeout(timer);
      stop();
    };
  }, []);
  const now = useNow(10_000);
  return useMemo(() => liveDocs(activity, now), [activity, now]);
}

export function Dashboard({
  page = 'recents',
  folder,
  team,
  channel,
  menuOpen,
  onCloseMenu,
  onOpenMenu,
}: {
  page?: DashboardPage;
  folder?: string;
  /** Team id of the `team` page. */
  team?: string;
  /** Initial tab of the Changelog page from `#/settings/changelog?channel=…`. */
  channel?: 'stable' | 'nightly';
  menuOpen: boolean;
  onCloseMenu: () => void;
  /** Tablet/mobile top bar menu button (sidebar drawer). */
  onOpenMenu?: () => void;
}) {
  const [docs, setDocs] = useState<DocSummary[] | undefined>(undefined);
  const [archive, setArchive] = useState<DocSummary[] | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  /** lakard unreachable during load ("Dashboard — Offline" design: "Can't load your files"). */
  const [offline, setOffline] = useState(false);
  const [status, setStatus] = useState<DaemonStatus | undefined>(undefined);
  // Sidebar: cloud workspace (`/status` `cloud:true`, or the last known status before this page's `/status` is answered).
  const cloudWorkspace = status ? status.cloud === true : knownCloudStatus()?.cloud === true;
  const [view, setView] = useState<View>(() => (stored(VIEW_KEY) === 'list' ? 'list' : 'grid'));
  const [sort, setSort] = useState<SortKey>(() => parseSort(stored(SORT_KEY)));
  const [query, setQuery] = useState('');
  const [menu, setMenu] = useState<MenuState | undefined>(undefined);
  /** Initial name of the New file dialog; `undefined` = dialog closed. */
  const [creating, setCreating] = useState<string | undefined>(undefined);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  /** Folders + membership (only loaded on the Files page); a failed load means no folders (flat list). */
  const [folderState, setFolderState] = useState<FolderState | undefined>(undefined);
  const [folderMenu, setFolderMenu] = useState<FolderMenuTarget | undefined>(undefined);
  const [newFolder, setNewFolder] = useState(false);
  /** Folder load failed (the folder page shows an error, not "Folder not found"). */
  const [folderError, setFolderError] = useState<string | undefined>(undefined);
  const archivedPage = page === 'archive';
  const filesPage = page === 'files';
  const settingsPage = page === 'settings' || page === 'connections' || page === 'updates' || page === 'changelog';

  const load = useCallback(() => {
    setError(undefined);
    const fail = (e: unknown) => {
      if (e instanceof OfflineError) setOffline(true);
      else setError(fileErrorText(e, 'load', undefined, errorText));
    };
    const ok =
      <T,>(set: (v: T) => void) =>
      (v: T) => {
        setOffline(false);
        set(v);
      };
    api.listDocs().then(ok(setDocs), fail);
    if (page === 'archive') api.listArchive().then(ok(setArchive), fail);
    if (page === 'files')
      api.listFolders().then(
        (s) => {
          setFolderState(s);
          setFolderError(undefined);
        },
        (e: unknown) => {
          setFolderState((s) => s ?? NO_FOLDERS);
          if (!(e instanceof OfflineError)) setFolderError(fileErrorText(e, 'folder', undefined, errorText));
        },
      );
    api.status().then(setStatus, () => {});
  }, [page]);
  useEffect(load, [load]);
  useRetry(load);
  // File management from the app → the list updates at once without a reload.
  useEffect(() => api.onDocsChanged(load), [load]);
  // New documents from agents show up when the tab becomes active again.
  useEffect(() => {
    const onVisible = () => document.visibilityState === 'visible' && load();
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [load]);
  const live = useLive(load);
  useEffect(() => {
    setMenu(undefined);
    setFolderMenu(undefined);
  }, [page, folder]);

  // Ctrl/⌘ F: focus the visible Search (desktop sidebar / tablet top bar). Ignore while a dialog/menu is open.
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'f') return;
      if (document.querySelector('.modal-scrim, .menu-layer')) return;
      const input = [...document.querySelectorAll<HTMLInputElement>('.dashboard .search input')].find((el) => el.offsetParent !== null);
      if (!input) return;
      e.preventDefault();
      input.focus();
      input.select();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const changeView = (v: View) => {
    setView(v);
    store(VIEW_KEY, v);
  };
  const changeSort = (s: SortKey) => {
    setSort(s);
    store(SORT_KEY, s);
  };

  const folders = folderState?.folders ?? NO_FOLDERS.folders;
  const membership = folderState?.membership ?? NO_FOLDERS.membership;
  // Every file is in a project: a named folder, or Drafts (files without a folder, `#/files/drafts`).
  const draftsPage = filesPage && folder === DRAFTS_ID;
  /** Projects page (Files root): project cards only, no loose files. */
  const projectsRoot = filesPage && folder === undefined;
  const currentFolder = draftsPage ? DRAFTS_FOLDER : filesPage && folder !== undefined ? folders.find((f) => f.id === folder) : undefined;
  /** `#/files/<id>` with an unknown id (after folders have loaded). */
  const folderMissing = filesPage && folder !== undefined && folderState !== undefined && !currentFolder && !folderError;
  /** Folder page whose folder list failed to load. */
  const folderLoadFailed = filesPage && folder !== undefined && !currentFolder && folderError !== undefined;
  // The Files page waits for folders to load so that files in folders never show at the root.
  const list = useMemo(() => {
    if (archivedPage) return archive;
    if (!filesPage) return docs;
    if (folderState === undefined || docs === undefined) return undefined;
    if (projectsRoot) return [];
    // Team files have their own page; Projects only holds the user's own files.
    return inFolder(docs.filter((d) => !d.team), membership, draftsPage ? null : (currentFolder?.id ?? null));
  }, [archivedPage, archive, filesPage, docs, folderState, membership, currentFolder, projectsRoot, draftsPage]);
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    const hit = (list ?? []).filter((d) => displayName(d).toLowerCase().includes(q) || d.slug.toLowerCase().includes(q));
    return filesPage ? sortDocs(hit, sort) : hit;
  }, [list, query, filesPage, sort]);
  /** Number of active files per folder (Folder Item meta). */
  const counts = useMemo(() => {
    const n = new Map<string, number>();
    for (const d of docs ?? []) {
      if (d.team) continue;
      const id = memberOf(membership, d.slug) ?? DRAFTS_ID;
      n.set(id, (n.get(id) ?? 0) + 1);
    }
    return n;
  }, [docs, membership]);
  // The project card always shows on the Projects page (Drafts exists even without folders).
  const showFolders = projectsRoot && folderState !== undefined && !error && !offline;
  const moveTo = useCallback(
    (slug: string, id: string | null) => {
      if (memberOf(membership, slug) === id) return;
      api.moveToFolder(slug, id).catch((e: unknown) => setNotice(fileErrorText(e, 'move', slug, errorText)));
    },
    [membership],
  );
  // Browser tab title = project name (scheduled after App.tsx's title effect); project gone → back to 'Projects · Lakar'.
  const folderName = currentFolder?.name;
  useEffect(() => {
    if (!filesPage || folder === undefined) return;
    const t = setTimeout(() => {
      document.title = folderName ? `${folderName} · Lakar` : 'Projects · Lakar';
    }, 0);
    return () => clearTimeout(t);
  }, [filesPage, folderName, folder]);
  // Archived slugs count as used too (the server adds a suffix so Unarchive does not clash); the archive is only known
  // when loaded, otherwise the preview relies on the server result.
  const taken = useMemo(() => new Set([...(docs ?? []), ...(archive ?? [])].map((d) => d.slug)), [docs, archive]);
  const duplicate = useCallback((slug: string) => {
    api.duplicateFile(slug).catch((e: unknown) => setNotice(fileErrorText(e, 'duplicate', slug, errorText)));
  }, []);
  const handlers = fileHandlers(archivedPage, setMenu, duplicate);

  const newFileBtn = (
    <>
      <a className="btn join-room-btn" href="#/join" aria-label="Join room" title="Open a shared document from a sync server">
        <span className="btn-label">Join room</span>
      </a>
      <button type="button" className="btn primary new-file-btn" aria-label="New file" onClick={() => setCreating('Untitled')}>
        <Icon name="plus" size={15} />
        <span className="btn-label">New file</span>
      </button>
    </>
  );
  const dragProps = (slug: string) => (filesPage ? dragSource(slug) : {});
  const menuFolder = folderMenu ? folders.find((f) => f.id === folderMenu.id) : undefined;
  /** Recents with no file at all: first-run ("Recents — Empty" design), without the view toggle. */
  const firstRun = page === 'recents' && docs !== undefined && docs.length === 0 && !error && !offline;
  const loadFailed = !!error || offline;
  const showToggle = !loadFailed && !folderMissing && !firstRun && !(archivedPage && archive?.length === 0) && !(list?.length === 0 && !showFolders);

  // Mobile search button: open the drawer, then focus the sidebar Search once the drawer renders visibly (effect below).
  const focusSearch = useRef(false);
  const openSearch = () => {
    focusSearch.current = true;
    if (menuOpen) document.querySelector<HTMLInputElement>('.sidebar .search input')?.focus();
    else onOpenMenu?.();
  };
  // Drawer open: Escape closes it (Search stops its own Escape first).
  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('.modal-scrim, .menu-layer')) onCloseMenu();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [menuOpen, onCloseMenu]);
  useEffect(() => {
    if (!menuOpen || !focusSearch.current) return;
    focusSearch.current = false;
    document.querySelector<HTMLInputElement>('.sidebar .search input')?.focus();
  }, [menuOpen]);
  const searchDocsList = error || archivedPage ? undefined : docs;

  let body: ReactNode;
  if (folderMissing)
    body = (
      <EmptyState
        icon="folder"
        title="Folder not found"
        action={
          <a className="btn" href={folderHash()}>
            <Icon name="file" size={15} /> Go to Files
          </a>
        }
      >
        It may have been deleted in another window.
      </EmptyState>
    );
  else if (offline && (list === undefined || list.length === 0) && !showFolders)
    // Cloud workspace (last known status; `/status` fails offline): no lakard/Connections references.
    body = knownCloudStatus()?.cloud ? (
      <EmptyState icon="wifiOff" title="Can't load your files" className="centered">
        Your files are stored in your Lakar workspace. They'll appear as soon as it's reachable again.
      </EmptyState>
    ) : (
      <EmptyState
        icon="wifiOff"
        title="Can't load your files"
        className="centered"
        action={
          <a className="btn" href={CONNECTIONS_HASH}>
            <Icon name="plug" size={15} /> Open Connections
          </a>
        }
      >
        Lakar lists files through lakard. They'll appear as soon as it's running again.
      </EmptyState>
    );
  else if (error || folderLoadFailed)
    body = (
      <EmptyState
        icon="alert"
        title={error ? "Couldn't load your files" : "Couldn't load folders"}
        className="centered"
        action={
          <button type="button" className="btn" onClick={load}>
            <Icon name="refresh" size={15} /> Try again
          </button>
        }
      >
        {error ?? folderError}
      </EmptyState>
    );
  else if (list === undefined)
    body = (
      <div className="file-grid" aria-busy="true" aria-label="Loading files">
        {[0, 1, 2].map((i) => (
          <div key={i} className="card loading">
            <div className="card-header">
              <span className="skeleton-line wide" />
              <span className="skeleton-line" />
            </div>
            <div className="thumb large skeleton-thumb">
              <div className="skeleton" />
            </div>
          </div>
        ))}
      </div>
    );
  else if (firstRun) body = <FirstRun />;
  else if (list.length === 0 && currentFolder)
    body = (
      <EmptyState icon="folder" title="This project is empty" action={newFileBtn}>
        {draftsPage ? 'Files that are not in another project live here. New files created outside a project land here too.' : 'Drag files onto the project, or use Move to… in a file’s menu. New files created here go into this project.'}
      </EmptyState>
    );
  else if (projectsRoot) body = null;
  else if (list.length === 0)
    body = archivedPage ? (
      <EmptyState
        icon="archive"
        title="Nothing in archive"
        className="centered"
        action={
          <a className="btn" href="#/files">
            <Icon name="file" size={15} /> Go to Files
          </a>
        }
      >
        Archived files are hidden from Recents. You can restore them anytime.
      </EmptyState>
    ) : (
      <EmptyState icon="file" title="No files yet" action={newFileBtn}>
        Create a file here, or ask your agent to create one with the lakar MCP tools.
      </EmptyState>
    );
  else if (shown.length === 0)
    body = (
      <EmptyState icon="searchX" title={`No results for “${query.trim()}”`} action={!archivedPage ? newFileBtn : undefined}>
        Try a different name.
      </EmptyState>
    );
  else if (view === 'grid')
    body = (
      <div className="file-grid">
        {shown.map((d) => {
          const h = handlers(d);
          const l = archivedPage ? undefined : live.get(d.slug);
          return (
            <div key={d.slug} className={`card${menu?.slug === d.slug ? ' menu-open' : ''}`} onClick={h.open} onContextMenu={h.menuAt} {...dragProps(d.slug)}>
              <div className="card-header">
                <div className="card-title-row">
                  <FileLink d={d} archived={archivedPage} className="card-title" onOpen={h.open} onKeyDown={h.onKeyDown} />
                  {l && <LiveBadge live={l} />}
                  <MoreButton onClick={h.menuBelow} />
                </div>
                <span className="card-subtitle">{archivedPage ? docSubtitle(d) : liveSubtitle(l, d)}</span>
              </div>
              <Thumb doc={d} size="large" archived={archivedPage} />
            </div>
          );
        })}
      </div>
    );
  else
    body = (
      <div className="file-list">
        <div className="list-head" aria-hidden="true">
          <span>Name</span>
          <span>Edited</span>
          <span>Created</span>
          <span>Last agent</span>
          <span>Checks</span>
          <span />
        </div>
        <div role="list" aria-label={currentFolder ? currentFolder.name : TITLES[page as keyof typeof TITLES]}>
          {shown.map((d) => {
            const h = handlers(d);
            const l = archivedPage ? undefined : live.get(d.slug);
            return (
              <div key={d.slug} role="listitem" className={`list-row${menu?.slug === d.slug ? ' menu-open' : ''}`} onClick={h.open} onContextMenu={h.menuAt} {...dragProps(d.slug)}>
                <span className="list-name">
                  <Thumb doc={d} size="mini" archived={archivedPage} />
                  <span className="list-text">
                    <span className="list-title-row">
                      <FileLink d={d} archived={archivedPage} className="list-title" onOpen={h.open} onKeyDown={h.onKeyDown} />
                      {l && <LiveBadge live={l} />}
                    </span>
                    <span className="list-sub">{l?.running ? `${l.label} is editing…` : `Edited ${relativeTime(d.updatedAt)}`}</span>
                  </span>
                </span>
                <span className="list-col">{relativeTime(d.updatedAt)}</span>
                <span className="list-col">{d.createdAt ? relativeTime(d.createdAt) : <Unknown />}</span>
                <LastAgent client={d.lastClient} agent={d.lastAgent} />
                <CheckStatus check={d.check} />
                <MoreButton onClick={h.menuBelow} />
              </div>
            );
          })}
        </div>
      </div>
    );

  return (
    <div className="dashboard">
      <header className="dash-topbar">
        <button type="button" className="topbar-btn" aria-label="Menu" aria-expanded={menuOpen} onClick={onOpenMenu}>
          <Icon name="menu" size={18} />
        </button>
        <div className="topbar-profile">
          <span className="avatar">L</span>
          <span className="profile-name">Lakar</span>
        </div>
        <div className="spacer" />
        <div className="topbar-search">
          <Search docs={searchDocsList} query={query} onQuery={setQuery} onCreate={setCreating} />
        </div>
        <button type="button" className="topbar-btn topbar-search-btn" aria-label="Search" onClick={openSearch}>
          <Icon name="search" size={18} />
        </button>
      </header>
      {menuOpen && <div className="scrim" onClick={onCloseMenu} />}
      <aside className={`sidebar${menuOpen ? ' open' : ''}`}>
        <div className="sidebar-top">
          <AccountChip />
          <Search docs={searchDocsList} query={query} onQuery={setQuery} onCreate={setCreating} />
          <nav className="nav" aria-label="Dashboard">
            <a className={`nav-item${page === 'recents' ? ' active' : ''}`} href="#/" aria-current={page === 'recents' ? 'page' : undefined}>
              <Icon name="clock" size={16} />
              <span>Recents</span>
            </a>
          </nav>
        </div>
        <nav className="sidebar-section" aria-label={cloudWorkspace ? 'Cloud workspace' : 'Local workspace'}>
          <div className="nav-item static">
            <Icon name="layers" size={16} />
            <span className="nav-strong">{cloudWorkspace ? 'Cloud workspace' : 'Local workspace'}</span>
            <span className="badge">{cloudWorkspace ? 'Cloud' : 'Local'}</span>
          </div>
          <a className={`nav-item${filesPage ? ' active' : ''}`} href="#/files" aria-current={filesPage ? 'page' : undefined}>
            <Icon name="folder" size={16} />
            <span>Projects</span>
          </a>
          <a className={`nav-item${archivedPage ? ' active' : ''}`} href="#/archive" aria-current={archivedPage ? 'page' : undefined}>
            <Icon name="archive" size={16} />
            <span>Archive</span>
          </a>
          <a className={`nav-item${settingsPage ? ' active' : ''}`} href={SETTINGS_HASH} aria-current={settingsPage ? 'page' : undefined}>
            <Icon name="settings" size={16} />
            <span>Settings</span>
          </a>
        </nav>
        <TeamsNav active={page === 'team' ? team : undefined} />
        <ConnectCard />
        <div className="sidebar-spacer" />
        {/* Footer per lakar-ui.pen: What's new link (Changelog page, spec-changelog-screen) and Feedback
            (GitHub issues, opened in the system browser on desktop). */} */}
        <footer className="sidebar-footer">
          <a href={CHANGELOG_HASH}>What’s new</a>
          <span aria-hidden="true">•</span>
          <a
            href={FEEDBACK_URL}
            target="_blank"
            rel="noreferrer"
            onClick={(e) => {
              if (isDesktop()) {
                e.preventDefault();
                void openExternal(FEEDBACK_URL);
              }
            }}
          >
            Feedback
          </a>
        </footer>
      </aside>

      {settingsPage ? (
        <SettingsLayout tab={page === 'connections' ? 'connections' : page === 'updates' ? 'updates' : page === 'changelog' ? 'changelog' : 'general'}>
          {page === 'connections' ? <Connections /> : page === 'updates' ? <SettingsUpdates /> : page === 'changelog' ? <Changelog key={channel ?? 'installed'} {...(channel ? { initialChannel: channel } : {})} /> : <SettingsGeneral />}
        </SettingsLayout>
      ) : page === 'team' && team !== undefined ? (
        <TeamPage key={team} id={team} docs={docs} />
      ) : (
        <section className={`main${filesPage ? ' files-page' : ''}${view === 'list' ? ' list-view' : ''}`}>
          {page === 'recents' && <UpdateBanner />}
          <div className="main-header">
            {currentFolder ? <Breadcrumb name={currentFolder.name} onDropRoot={(slug) => moveTo(slug, null)} /> : <h1>{TITLES[page as keyof typeof TITLES]}</h1>}
            {currentFolder && !draftsPage && (
              <button
                type="button"
                className="icon-btn folder-header-more"
                aria-label="Project actions"
                aria-haspopup="menu"
                onClick={(e) => {
                  const r = e.currentTarget.getBoundingClientRect();
                  setFolderMenu({ id: currentFolder.id, x: r.left, y: r.bottom + 4 });
                }}
              >
                <Icon name="ellipsis" size={16} />
              </button>
            )}
            <div className="spacer" />
            {filesPage && folder === undefined && folderState !== undefined && !loadFailed && (
              <button type="button" className="btn new-folder-btn" aria-label="New project" onClick={() => setNewFolder(true)}>
                <Icon name="folderPlus" size={15} />
                <span className="btn-label">New project</span>
              </button>
            )}
            {!archivedPage && !folderMissing && newFileBtn}
            {showToggle && (
              <div className="view-toggle" role="group" aria-label="View">
                <button type="button" className={view === 'grid' ? 'active' : ''} aria-pressed={view === 'grid'} aria-label="Grid view" title="Grid view" onClick={() => changeView('grid')}>
                  <Icon name="layoutGrid" />
                </button>
                <button type="button" className={view === 'list' ? 'active' : ''} aria-pressed={view === 'list'} aria-label="List view" title="List view" onClick={() => changeView('list')}>
                  <Icon name="list" />
                </button>
              </div>
            )}
          </div>

          {notice && (
            <div className="notice" role="alert">
              <Icon name="alert" size={14} />
              <span>{notice}</span>
              <button type="button" className="icon-btn" aria-label="Dismiss" onClick={() => setNotice(undefined)}>
                <Icon name="x" size={12} />
              </button>
            </div>
          )}

          {filesPage && !loadFailed && !folderMissing && (list?.length ?? 0) > 0 && (
            <div className="filter-bar">
              <div className="spacer" />
              <SortControl sort={sort} onSort={changeSort} />
            </div>
          )}

          {showFolders && (
            <>
              <div className="folder-grid">
                <FolderItem folder={DRAFTS_FOLDER} icon="file" count={counts.get(DRAFTS_ID) ?? 0} menuOpen={false} onDropFile={(slug) => moveTo(slug, null)} />
                {byFolderName(folders).map((f) => (
                  <FolderItem
                    key={f.id}
                    folder={f}
                    count={counts.get(f.id) ?? 0}
                    menuOpen={folderMenu?.id === f.id}
                    onMenu={(x, y) => setFolderMenu({ id: f.id, x, y })}
                    onDropFile={(slug) => moveTo(slug, f.id)}
                  />
                ))}
              </div>
            </>
          )}

          {body}
        </section>
      )}
      {menu && (
        <FileMenu
          key={`${menu.slug}:${menu.x}:${menu.y}:${menu.dialog ?? ''}`}
          target={menu}
          {...(menu.dialog ? { dialog: menu.dialog } : {})}
          archived={archivedPage}
          remote={docs?.find((d) => d.slug === menu.slug)?.remote === true}
          port={status?.port}
          taken={taken}
          {...(filesPage && folderState ? { folders, folderOf: memberOf(membership, menu.slug) } : {})}
          onClose={() => setMenu(undefined)}
          onError={setNotice}
        />
      )}
      {folderMenu && menuFolder && (
        <FolderMenu
          key={`${folderMenu.id}:${folderMenu.x}:${folderMenu.y}`}
          target={folderMenu}
          folder={menuFolder}
          folders={folders}
          count={counts.get(menuFolder.id) ?? 0}
          onClose={() => setFolderMenu(undefined)}
          {...(currentFolder?.id === menuFolder.id
            ? {
                fromHeader: true,
                onDeleted: () => {
                  location.hash = folderHash();
                },
              }
            : {})}
        />
      )}
      {newFolder && <FolderNameDialog folders={folders} onClose={() => setNewFolder(false)} />}
      {creating !== undefined && <NewFileDialog taken={taken} initialName={creating} {...(currentFolder && !draftsPage ? { folder: currentFolder.id } : {})} onClose={() => setCreating(undefined)} />}
    </div>
  );
}
