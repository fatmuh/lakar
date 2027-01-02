// File card context menu (design 02 "Dashboard — Context Menu") + Rename dialog and Delete confirmation
// ("Dashboard — Delete Confirm"). Recents/Files: Open, Open in new tab, Rename, Duplicate, Copy link, Move to Archive, Delete.
// "Open in new tab" (app 7) adds a title bar tab without switching pages.
// "Move to…" (app 10) between Copy link and Move to Archive: dialog to pick "Files" (root) or a folder.
// Archive: Unarchive, Delete.
import { useLayoutEffect, useRef, useState } from 'react';
import { api, errorText, type Folder } from './api';
import { copyText } from './Connections';
import { cloudDocLink, docHash, docLink, fileErrorText, slugify, teamHash, type FileOp } from './files';
import { knownCloudStatus } from './cloudWorkspace';
import { useDocName, useDocTeam } from './docNames';
import { MoveToDialog } from './Folders';
import { Icon, type IconName } from './icons';
import { Modal } from './NewFileDialog';
import { openInNewTab } from './tabs';
import { MoveToTeamDialog } from './Teams';
import { canEditTeam, useTeams } from './teamList';

/**
 * Copy link URL: cloud workspace (last known status) → this page's origin (`https://app.lakar.dev/…`);
 * otherwise / status unknown → the old local lakard link. Read on click, not on render.
 */
function fileLink(port: number | undefined, slug: string): string {
  return knownCloudStatus()?.cloud ? cloudDocLink(location.origin, slug) : docLink(port ?? (Number(location.port) || 7466), slug);
}

export type MenuTarget = { slug: string; x: number; y: number };
export type FileAction = 'rename' | 'delete' | 'duplicate' | 'archive';

const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/**
 * File card/row shortcuts (held by the title link): menu label, `aria-keyshortcuts` value, and tooltip. Ctrl D on
 * macOS = ⌘D (the Dashboard accepts both).
 */
export const SHORTCUT = {
  rename: { label: 'F2', aria: 'F2' },
  duplicate: { label: IS_MAC ? '⌘D' : 'Ctrl D', aria: IS_MAC ? 'Meta+D' : 'Control+D' },
  delete: { label: 'Del', aria: 'Delete' },
  open: { label: '↵', aria: 'Enter' },
  file: {
    aria: `Enter F2 ${IS_MAC ? 'Meta+D' : 'Control+D'} Delete Shift+F10`,
    title: `Open (Enter) · Rename (F2) · Duplicate (${IS_MAC ? '⌘D' : 'Ctrl+D'}) · Delete (Del) · More (Shift+F10)`,
  },
  archived: { aria: 'Delete Shift+F10', title: 'Actions (Enter) · Delete (Del)' },
} as const;

/** `icon` empty → blank space as wide as an icon; `checked` → check icon + `menuitemradio`. `keys` = `aria-keyshortcuts`. */
/** `heading` = section title above the item; `key` = React key when labels may repeat (e.g. layer names). */
export type Item = { label: string; key?: string; heading?: string; icon?: IconName; shortcut?: string; keys?: string; checked?: boolean; danger?: boolean; separator?: boolean; disabled?: boolean; title?: string; run: () => void };

export function Menu({ x, y, items, onClose, up, compact }: { x: number; y: number; items: Item[]; onClose: () => void; /** `up` = anchor the bottom edge at `y` (the menu opens upward, e.g. a toolbar under the canvas). */ up?: boolean; /** Compact variant (file title menu in the editor): smaller text and rows. */ compact?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top?: number; bottom?: number }>(() => (up ? { left: x, bottom: window.innerHeight - y } : { left: x, top: y }));
  // Menu closed → focus returns to the trigger (card link, "…" button) if still there.
  useLayoutEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    return () => {
      if (before?.isConnected && !ref.current?.contains(before)) before.focus({ preventScroll: true });
    };
  }, []);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const left = Math.max(8, Math.min(x, window.innerWidth - r.width - 8));
    // `up`: the menu grows upward from anchor `y`, clamped so its top stays ≥ 8px from the window top.
    setPos(up ? { left, bottom: Math.max(8, Math.min(window.innerHeight - y, window.innerHeight - r.height - 8)) } : { left, top: Math.max(8, Math.min(y, window.innerHeight - r.height - 8)) });
    (el.querySelector<HTMLElement>('[aria-checked=true]') ?? el.querySelector<HTMLElement>('.menu-item:not(:disabled)'))?.focus();
  }, [x, y, up]);
  const move = (d: number) => {
    const all = [...(ref.current?.querySelectorAll<HTMLElement>('.menu-item:not(:disabled)') ?? [])];
    const i = all.indexOf(document.activeElement as HTMLElement);
    all[(i + d + all.length) % all.length]?.focus();
  };
  return (
    <div
      className="menu-layer"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
      onContextMenu={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <div
        ref={ref}
        className={compact ? 'menu compact' : 'menu'}
        role="menu"
        style={pos}
        onKeyDown={(e) => {
          if (e.key === 'Escape' || e.key === 'Tab') {
            e.preventDefault();
            onClose();
          } else if (e.key === 'ArrowDown') {
            e.preventDefault();
            move(1);
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            move(-1);
          } else if (e.key === 'Home' || e.key === 'End') {
            e.preventDefault();
            const all = [...(ref.current?.querySelectorAll<HTMLElement>('.menu-item:not(:disabled)') ?? [])];
            (e.key === 'Home' ? all[0] : all[all.length - 1])?.focus();
          }
        }}
      >
        {items.map((it) => (
          <div key={it.key ?? it.label} className="menu-group" role="none">
            {it.separator && <div className="menu-separator" role="separator" />}
            {it.heading && <div className="menu-heading">{it.heading}</div>}
            <button
              type="button"
              role={it.checked === undefined ? 'menuitem' : 'menuitemradio'}
              {...(it.checked !== undefined ? { 'aria-checked': it.checked } : {})}
              {...(it.keys ? { 'aria-keyshortcuts': it.keys } : {})}
              className={`menu-item${it.danger ? ' danger' : ''}`}
              onClick={it.run}
              disabled={it.disabled}
              title={it.title}
            >
              {it.icon || it.checked ? <Icon name={it.icon ?? 'check'} size={15} /> : <span className="menu-icon-space" />}
              <span className="menu-label">{it.label}</span>
              {it.shortcut && (
                <span className="menu-shortcut" aria-hidden="true">
                  {it.shortcut}
                </span>
              )}
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}

/** `taken`: loaded active + archived slugs; clashes are rejected before sending (the daemon still checks). */
function RenameDialog({ slug, taken, onClose }: { slug: string; taken: ReadonlySet<string>; onClose: () => void }) {
  // Case-sensitive display name (e.g. "My Landing"); the slug is only the file address.
  const current = useDocName(slug);
  const [name, setName] = useState(current);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const next = slugify(name);
  const clash = !!next && next !== slug && taken.has(next);
  const submit = async () => {
    if (!next || busy || clash) return;
    if (name.trim() === current) return onClose();
    setBusy(true);
    setError(undefined);
    try {
      await api.renameFile(slug, name);
      onClose();
    } catch (e) {
      setError(fileErrorText(e, 'rename', next, errorText));
      setBusy(false);
    }
  };
  return (
    <Modal label="Rename file" onClose={onClose} className="small">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div className="modal-text">
          <h2>Rename file</h2>
        </div>
        <label className="field">
          <span className="field-label">Name</span>
          <input
            data-autofocus
            className="input"
            value={name}
            maxLength={200}
            onChange={(e) => {
              setName(e.target.value);
              setError(undefined);
            }}
            aria-invalid={!next || clash}
            aria-describedby="rename-hint"
          />
          <span id="rename-hint" className={`field-hint${next && !clash ? '' : ' danger'}`}>
            {!next ? (
              'Use letters or numbers in the name.'
            ) : clash ? (
              <>
                A file named <span className="mono">{next}</span> already exists.
              </>
            ) : (
              <>
                Saved as <span className="mono">{next}</span>
              </>
            )}
          </span>
        </label>
        {error && (
          <div className="modal-error" role="alert">
            {error}
          </div>
        )}
        <div className="modal-buttons">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={!next || busy || clash}>
            {busy ? 'Renaming…' : 'Rename'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function DeleteDialog({ slug, archived, onClose }: { slug: string; archived: boolean; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const confirm = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await api.deleteFile(slug, archived);
      onClose();
    } catch (e) {
      setError(fileErrorText(e, 'delete', slug, errorText));
      setBusy(false);
    }
  };
  return (
    <Modal label="Delete file" onClose={onClose} className="small confirm" role="alertdialog">
      <span className="confirm-icon">
        <Icon name="trash" size={18} />
      </span>
      <div className="modal-text">
        <h2>Delete “{slug}”?</h2>
        <p>The file and its change history will be removed from this computer. This can't be undone.</p>
      </div>
      {error && (
        <div className="modal-error" role="alert">
          {error}
        </div>
      )}
      <div className="modal-buttons">
        {/* Initial focus on Cancel: Enter does not delete permanently right away. */}
        <button type="button" data-autofocus className="btn" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="btn danger" disabled={busy} onClick={() => void confirm()}>
          {busy ? 'Deleting…' : 'Delete file'}
        </button>
      </div>
    </Modal>
  );
}

/**
 * Menu + dialogs for one file. `target` from right-click / "…" button; `dialog` opens Rename/Delete directly
 * (F2/Del shortcuts on the card). Errors of actions without a dialog (duplicate, archive, …) are reported through `onError`.
 */
export function FileMenu({
  target,
  dialog,
  archived,
  remote = false,
  port,
  folders,
  folderOf,
  taken = EMPTY,
  onClose,
  onError,
  panels,
}: {
  target: MenuTarget;
  dialog?: 'rename' | 'delete';
  archived: boolean;
  /** A remote `@lakar/sync` room document (collab story 5): local file operations (rename etc.) do not apply → short menu + Leave room. */
  remote?: boolean;
  port: number | undefined;
  /** Used slugs (loaded active + archived) for Rename validation. */
  taken?: ReadonlySet<string>;
  /** Loaded folders (Files page); without it the "Move to…" dialog loads them itself. */
  folders?: readonly Folder[];
  /** This file's current folder (null = root); used together with `folders`. */
  folderOf?: string | null;
  onClose: () => void;
  onError: (message: string) => void;
  /**
   * Title menu in the editor (Figma parity): the Activity and History panels open from here, not from right panel tabs.
   * `active` = the panel showing (checked).
   */
  panels?: { active?: 'activity' | 'history' | undefined; onOpen: (panel: 'activity' | 'history') => void } | undefined;
}) {
  const [phase, setPhase] = useState<'menu' | 'rename' | 'delete' | 'move' | 'team'>(dialog ?? 'menu');
  const { slug } = target;
  const name = useDocName(slug);
  const team = useDocTeam(slug);
  const canMoveToTeam = (useTeams()?.teams ?? []).some((t) => canEditTeam(t.role));
  const act = (op: FileOp, fn: () => Promise<unknown>) => () => {
    onClose();
    fn().catch((e: unknown) => onError(fileErrorText(e, op, slug, errorText)));
  };

  if (phase === 'rename') return <RenameDialog slug={slug} taken={taken} onClose={onClose} />;
  if (phase === 'delete') return <DeleteDialog slug={slug} archived={archived} onClose={onClose} />;
  if (phase === 'move') return <MoveToDialog slug={slug} {...(folders ? { folders, current: folderOf ?? null } : {})} onClose={onClose} onError={onError} />;

  if (phase === 'team') return <MoveToTeamDialog slug={slug} name={name} onClose={onClose} />;

  const items: Item[] = remote
    ? [
        // Remote room (collab story 5): rename/duplicate/archive/move/delete are rejected by the daemon (501) — only Leave room applies.
        {
          label: 'Open',
          icon: 'arrowUpRight',
          shortcut: SHORTCUT.open.label,
          keys: SHORTCUT.open.aria,
          run: () => {
            onClose();
            location.hash = docHash(slug);
          },
        },
        {
          label: 'Open in new tab',
          icon: 'externalLink',
          run: () => {
            onClose();
            openInNewTab(slug);
          },
        },
        // Team file: a local link is useless to teammates; they open it from the team page.
        ...(team
          ? [
              {
                label: 'Show in team',
                icon: 'users' as const,
                run: () => {
                  onClose();
                  location.hash = teamHash(team.id);
                },
              },
            ]
          : [
              {
                label: 'Copy link',
                icon: 'link' as const,
                run: act('copy', async () => copyText(fileLink(port, slug))),
              },
            ]),
        {
          label: team ? 'Remove from Recents' : 'Leave room',
          icon: team ? 'x' : 'wifiOff',
          danger: !team,
          separator: true,
          run: act('leave', async () => {
            await api.leaveRoom(slug);
            location.hash = '#/';
          }),
        },
      ]
    : archived
    ? [
        { label: 'Unarchive', icon: 'archiveRestore', run: act('unarchive', () => api.unarchiveFile(slug)) },
        { label: 'Delete', icon: 'trash', shortcut: SHORTCUT.delete.label, keys: SHORTCUT.delete.aria, danger: true, separator: true, run: () => setPhase('delete') },
      ]
    : [
        {
          label: 'Open',
          icon: 'arrowUpRight',
          shortcut: SHORTCUT.open.label,
          keys: SHORTCUT.open.aria,
          run: () => {
            onClose();
            location.hash = docHash(slug);
          },
        },
        {
          label: 'Open in new tab',
          icon: 'externalLink',
          run: () => {
            onClose();
            openInNewTab(slug);
          },
        },
        { label: 'Rename', icon: 'pencil', shortcut: SHORTCUT.rename.label, keys: SHORTCUT.rename.aria, separator: true, run: () => setPhase('rename') },
        { label: 'Duplicate', icon: 'copy', shortcut: SHORTCUT.duplicate.label, keys: SHORTCUT.duplicate.aria, run: act('duplicate', () => api.duplicateFile(slug)) },
        {
          label: 'Copy link',
          icon: 'link',
          run: act('copy', async () => copyText(fileLink(port, slug))),
        },
        { label: 'Move to…', icon: 'folderInput', run: () => setPhase('move') },
        ...(canMoveToTeam ? [{ label: 'Move to team…', icon: 'users' as const, run: () => setPhase('team') }] : []),
        { label: 'Move to Archive', icon: 'archive', separator: true, run: act('archive', () => api.archiveFile(slug)) },
        { label: 'Delete', icon: 'trash', shortcut: SHORTCUT.delete.label, keys: SHORTCUT.delete.aria, danger: true, run: () => setPhase('delete') },
      ];
  const panelItems: Item[] = panels
    ? (['activity', 'history'] as const).map((id) => ({
        label: id === 'activity' ? 'Activity' : 'Version history',
        icon: id,
        checked: panels.active === id,
        run: () => {
          onClose();
          panels.onOpen(id);
        },
      }))
    : [];
  // The first file item after the panels gets a separator.
  const all = panelItems.length ? [...panelItems, ...items.map((it, i) => (i === 0 ? { ...it, separator: true } : it))] : items;
  return <Menu x={target.x} y={target.y} items={all} onClose={onClose} compact={panels !== undefined} />;
}

const EMPTY: ReadonlySet<string> = new Set();
