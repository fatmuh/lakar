// Folders on the Files page (app 10; design 02 "Files — Light/Dark", Folder Item component): Folder Item, folder
// menu (Open, Rename, Delete + dialog), folder name dialog (New/Rename), "Move to…" dialog, and drag-and-drop targets.
// Folders are viewer metadata only (`<dataDir>/folders.json`); files are never deleted or moved on disk.
import { useEffect, useRef, useState, type DragEvent, type MouseEvent } from 'react';
import { api, ApiError, errorText, type Folder } from './api';
import { Menu, type Item } from './FileMenu';
import { DRAFTS_NAME, fileErrorText, folderHash, folderMeta, memberOf } from './files';
import { Icon } from './icons';
import { Modal } from './NewFileDialog';

/** Drag data type of file cards/rows (content: slug). */
export const DRAG_TYPE = 'application/x-lakar-slug';
export const FOLDER_NAME_MAX = 60;

/** Drag props for a file card/row. */
export function dragSource(slug: string) {
  return {
    draggable: true,
    onDragStart: (e: DragEvent<HTMLElement>) => {
      e.dataTransfer.setData(DRAG_TYPE, slug);
      e.dataTransfer.setData('text/plain', slug);
      e.dataTransfer.effectAllowed = 'move';
    },
  };
}

/** File drop target: `active` while a card is dragged over it; drop → `onDrop(slug)`. */
export function useDropTarget(onDrop: (slug: string) => void) {
  const [active, setActive] = useState(false);
  const accepts = (e: DragEvent) => e.dataTransfer.types.includes(DRAG_TYPE);
  return {
    active,
    props: {
      onDragOver: (e: DragEvent<HTMLElement>) => {
        if (!accepts(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        if (!active) setActive(true);
      },
      onDragLeave: (e: DragEvent<HTMLElement>) => {
        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
        setActive(false);
      },
      onDrop: (e: DragEvent<HTMLElement>) => {
        setActive(false);
        const slug = e.dataTransfer.getData(DRAG_TYPE);
        if (!slug) return;
        e.preventDefault();
        onDrop(slug);
      },
    },
  };
}

/** Folder Item: 56px, folder icon in a 32px box, 13/500 name, 12 meta, "…" button. Also a file drop target. */
export function FolderItem({
  folder,
  count,
  menuOpen,
  onMenu,
  onDropFile,
  icon = 'folder',
}: {
  folder: Folder;
  count: number;
  menuOpen: boolean;
  /** Without it (the built-in Drafts project) the card has no menu: cannot be renamed or deleted. */
  onMenu?: ((x: number, y: number) => void) | undefined;
  onDropFile: (slug: string) => void;
  icon?: 'folder' | 'file';
}) {
  const drop = useDropTarget(onDropFile);
  // A folder card is not a button: the name link holds focus (Enter opens, Shift F10 menu); the "…" button is its sibling.
  return (
    <div
      className={`folder-item${menuOpen ? ' menu-open' : ''}${drop.active ? ' drop-target' : ''}`}
      onClick={() => {
        location.hash = folderHash(folder.id);
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        onMenu?.(e.clientX, e.clientY);
      }}
      {...drop.props}
    >
      <span className="folder-icon">
        <Icon name={icon} size={16} />
      </span>
      <span className="folder-info">
        <a
          className="folder-name folder-link"
          href={folderHash(folder.id)}
          aria-label={`Project ${folder.name}, ${folderMeta(count)}`}
          aria-keyshortcuts={onMenu ? 'Enter Shift+F10' : 'Enter'}
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            if (onMenu && (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey))) {
              e.preventDefault();
              const r = (e.currentTarget.closest('.folder-item') ?? e.currentTarget).getBoundingClientRect();
              onMenu(r.left + 16, r.top + 16);
            }
          }}
        >
          {folder.name}
        </a>
        <span className="folder-meta" aria-hidden="true">
          {folderMeta(count)}
        </span>
      </span>
      {onMenu && (
        <button
          type="button"
          className="icon-btn more-btn"
          aria-label={`Actions for project ${folder.name}`}
          aria-haspopup="menu"
          title="Project actions (Shift+F10)"
          onClick={(e: MouseEvent<HTMLElement>) => {
            e.stopPropagation();
            const r = e.currentTarget.getBoundingClientRect();
            onMenu(r.left, r.bottom + 4);
          }}
        >
          <Icon name="ellipsis" size={15} />
        </button>
      )}
    </div>
  );
}

/** Valid folder name: trimmed 1–60 characters. */
export const validFolderName = (name: string) => {
  const n = name.trim();
  return n.length >= 1 && n.length <= FOLDER_NAME_MAX;
};

/** New folder / Rename folder dialog. Clashing names (case-insensitive) are rejected before sending. */
export function FolderNameDialog({ folder, folders, onClose }: { folder?: Folder; folders: readonly Folder[]; onClose: () => void }) {
  const [name, setName] = useState(folder?.name ?? 'Untitled project');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const trimmed = name.trim();
  const clash = folders.find((f) => f.id !== folder?.id && f.name.toLowerCase() === trimmed.toLowerCase());
  const ok = validFolderName(name) && !clash && !busy;
  const title = folder ? 'Rename project' : 'New project';
  const submit = async () => {
    if (!ok) return;
    if (folder && trimmed === folder.name) return onClose();
    setBusy(true);
    setError(undefined);
    try {
      if (folder) await api.renameFolder(folder.id, trimmed);
      else await api.createFolder(trimmed);
      onClose();
    } catch (e) {
      setError(e instanceof ApiError && e.code === 'CONFLICT' ? `A project named “${trimmed}” already exists.` : fileErrorText(e, 'folder', undefined, errorText));
      setBusy(false);
    }
  };
  return (
    <Modal label={title} onClose={onClose} className="small">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div className="modal-text">
          <h2>{title}</h2>
        </div>
        <label className="field">
          <span className="field-label">Name</span>
          <input data-autofocus className="input" value={name} maxLength={FOLDER_NAME_MAX} onChange={(e) => setName(e.target.value)} />
          {(clash || !trimmed) && <span className="field-hint danger">{clash ? `A project named “${clash.name}” already exists.` : 'Enter a project name.'}</span>}
        </label>
        {error && <div className="modal-error">{error}</div>}
        <div className="modal-buttons">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={!ok}>
            {folder ? 'Rename' : 'Create project'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function DeleteFolderDialog({ folder, count, onClose, onDeleted }: { folder: Folder; count: number; onClose: () => void; onDeleted?: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const confirm = async () => {
    setBusy(true);
    try {
      await api.deleteFolder(folder.id);
      onClose();
      onDeleted?.();
    } catch (e) {
      setError(fileErrorText(e, 'folder', undefined, errorText));
      setBusy(false);
    }
  };
  return (
    <Modal label="Delete project" onClose={onClose} className="small confirm" role="alertdialog">
      <span className="confirm-icon">
        <Icon name="trash" size={18} />
      </span>
      <div className="modal-text">
        <h2>Delete project “{folder.name}”?</h2>
        <p>{count > 0 ? `The ${folderMeta(count)} in this project will move to Drafts. No files are deleted.` : 'This project is empty. No files are deleted.'}</p>
      </div>
      {error && <div className="modal-error">{error}</div>}
      <div className="modal-buttons">
        <button type="button" data-autofocus className="btn" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="btn danger" disabled={busy} onClick={() => void confirm()}>
          Delete project
        </button>
      </div>
    </Modal>
  );
}

export type FolderMenuTarget = { id: string; x: number; y: number };

/** Folder menu (Open, Rename, Delete) + its dialogs. `onDeleted`: e.g. go back to Files when the open folder is deleted. */
export function FolderMenu({
  target,
  folder,
  folders,
  count,
  fromHeader = false,
  onClose,
  onDeleted,
}: {
  target: FolderMenuTarget;
  folder: Folder;
  folders: readonly Folder[];
  count: number;
  /** Opened from the header of that folder's own page: without "Open". */
  fromHeader?: boolean;
  onClose: () => void;
  onDeleted?: () => void;
}) {
  const [phase, setPhase] = useState<'menu' | 'rename' | 'delete'>('menu');
  if (phase === 'rename') return <FolderNameDialog folder={folder} folders={folders} onClose={onClose} />;
  if (phase === 'delete') return <DeleteFolderDialog folder={folder} count={count} onClose={onClose} {...(onDeleted ? { onDeleted } : {})} />;
  const items: Item[] = [
    ...(fromHeader
      ? []
      : [
          {
            label: 'Open',
            icon: 'arrowUpRight' as const,
            shortcut: '↵',
            run: () => {
              onClose();
              location.hash = folderHash(folder.id);
            },
          },
        ]),
    { label: 'Rename', icon: 'pencil', separator: !fromHeader, run: () => setPhase('rename') },
    { label: 'Delete', icon: 'trash', danger: true, run: () => setPhase('delete') },
  ];
  return <Menu x={target.x} y={target.y} items={items} onClose={onClose} />;
}

/**
 * "Move to…" dialog: "Files" (root) then every folder; the current destination is marked. `folders`/`current`
 * optional: without them (e.g. from Recents) the list is loaded itself.
 */
export function MoveToDialog({ slug, folders: given, current: givenCurrent, onClose, onError }: { slug: string; folders?: readonly Folder[]; current?: string | null; onClose: () => void; onError: (message: string) => void }) {
  const [state, setState] = useState<{ folders: readonly Folder[]; current: string | null } | undefined>(given ? { folders: given, current: givenCurrent ?? null } : undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  useEffect(() => {
    if (given) return;
    api.listFolders().then(
      (s) => setState({ folders: s.folders, current: memberOf(s.membership, slug) }),
      (e: unknown) => setError(fileErrorText(e, 'folder', undefined, errorText)),
    );
  }, [given, slug]);
  const move = (folder: string | null) => {
    onClose();
    api.moveToFolder(slug, folder).catch((e: unknown) => onError(fileErrorText(e, 'move', slug, errorText)));
  };
  const options: { id: string | null; name: string; icon: 'file' | 'folder' }[] = [{ id: null, name: DRAFTS_NAME, icon: 'folder' }, ...(state?.folders ?? []).map((f) => ({ id: f.id, name: f.name, icon: 'folder' as const }))];
  /** Initial focus: the first enabled choice; none → Cancel. */
  const first = state ? options.findIndex((o) => o.id !== state.current) : -1;
  const listRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  // List loaded after the Modal opened: move focus once the choices show.
  useEffect(() => {
    if (given || !state) return;
    (listRef.current?.querySelector<HTMLElement>('[data-autofocus]') ?? cancelRef.current)?.focus();
  }, [given, state]);
  return (
    <Modal label="Move to" onClose={onClose} className="small move-to">
      <div className="modal-text">
        <h2>Move “{slug}” to…</h2>
      </div>
      {error ? (
        <div className="modal-error">{error}</div>
      ) : !state ? (
        <div className="move-list" aria-busy="true">
          <div className="skeleton line" />
        </div>
      ) : (
        <div ref={listRef} className="move-list" role="group" aria-label="Destination">
          {options.map((o, i) => {
            const here = o.id === state.current;
            return (
              <button
                key={o.id ?? '#root'}
                type="button"
                {...(here ? { 'aria-current': 'location' as const } : {})}
                className={`move-option${here ? ' current' : ''}`}
                disabled={here}
                {...(i === first ? { 'data-autofocus': true } : {})}
                onClick={() => move(o.id)}
              >
                <Icon name={o.icon} size={15} />
                <span className="move-name">{o.name}</span>
                {here && <span className="move-current">Current</span>}
              </button>
            );
          })}
          {state.folders.length === 0 && <span className="move-empty">No other projects yet. Create one with New project on the Projects page.</span>}
        </div>
      )}
      <div className="modal-buttons">
        <button ref={cancelRef} type="button" className="btn" onClick={onClose} {...(state && first < 0 ? { 'data-autofocus': true } : {})}>
          Cancel
        </button>
      </div>
    </Modal>
  );
}
