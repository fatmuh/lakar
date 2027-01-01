// Manual layers (app 4): "+" menu in the Layers header ("Add Layer Menu" design) and the failed execute toast. The icon
// picker is in IconPicker.tsx. The insert itself is run by Viewer through api.execute.
import { useEffect, useState } from 'react';
import { shortcutLabel } from './Canvas';
import { INSERT_KINDS, type InsertKind } from './codegen';
import { Menu, type Item } from './FileMenu';
import { Icon, type IconName } from './icons';

const MENU_ICON: Record<InsertKind, IconName> = { frame: 'frame', rect: 'square', ellipse: 'circle', text: 'text', image: 'image', icon: 'shapes' };

type ImportActions = { /** When given → "Import page from URL…" (epic adopsi open-pencil story 8). */ onImportUrl?: (() => void) | undefined; /** When given → "Capture from your browser…" (spec-browser-capture). */ onCapture?: (() => void) | undefined };

/** Import items, the same in the "+" menu and the Import button. */
function importItems({ onImportUrl, onCapture }: ImportActions, close: () => void): Item[] {
  const item = (label: string, icon: IconName, go: (() => void) | undefined): Item[] =>
    go ? [{ label, icon, run: () => { close(); go(); } }] : [];
  return [...item('Import page from URL…', 'link', onImportUrl), ...item('Capture from your browser…', 'globe', onCapture)];
}

/** Import button at the canvas top right, beside Export. */
export function ImportButton({ disabled, disabledReason, ...actions }: { disabled: boolean; disabledReason: string } & ImportActions) {
  const [at, setAt] = useState<{ x: number; y: number } | undefined>(undefined);
  return (
    <div className="export canvas-overlay-ui">
      <button
        type="button"
        className="btn export-btn"
        aria-haspopup="menu"
        aria-expanded={at !== undefined}
        disabled={disabled}
        title={disabled ? disabledReason : undefined}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setAt({ x: r.left, y: r.bottom + 6 });
        }}
      >
        <Icon name="fileDown" size={14} />
        Import
      </button>
      {at && !disabled && <Menu x={at.x} y={at.y} items={importItems(actions, () => setAt(undefined))} onClose={() => setAt(undefined)} />}
    </div>
  );
}

/** Layers header "+" button + Add layer menu. Without a board (`hasBoard` false) only Frame (new board) is active. */
export function AddLayerButton({ disabled, disabledReason, hasBoard, onPick, onImportUrl, onCapture, onShowApp }: { disabled: boolean; disabledReason: string; hasBoard: boolean; onPick: (kind: InsertKind) => void; /** When given → item "Show running app…" (spec-app-preview). */ onShowApp?: (() => void) | undefined } & ImportActions) {
  const [at, setAt] = useState<{ x: number; y: number } | undefined>(undefined);
  const items: Item[] = INSERT_KINDS.map(({ kind, label }) => {
    const needsBoard = kind !== 'frame' && !hasBoard;
    return {
      label: kind === 'image' || kind === 'icon' ? `${label}…` : label,
      icon: MENU_ICON[kind],
      shortcut: shortcutLabel(kind),
      separator: kind === 'image',
      disabled: needsBoard,
      ...(needsBoard ? { title: 'Add a frame first' } : {}),
      run: () => {
        setAt(undefined);
        onPick(kind);
      },
    };
  });
  items.push(...importItems({ onImportUrl, onCapture }, () => setAt(undefined)).map((it, i) => (i === 0 ? { ...it, separator: true } : it)));
  if (onShowApp) {
    items.push({
      label: 'Show running app…',
      icon: 'monitor',
      run: () => {
        setAt(undefined);
        onShowApp();
      },
    });
  }
  return (
    <>
      <button
        type="button"
        className="add-layer-btn"
        aria-label="Add layer"
        title={disabled ? disabledReason : 'Add layer'}
        aria-haspopup="menu"
        aria-expanded={at !== undefined}
        disabled={disabled}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setAt({ x: r.left, y: r.bottom + 6 });
        }}
      >
        <Icon name="plus" size={14} />
      </button>
      {at && !disabled && <Menu x={at.x} y={at.y} items={items} onClose={() => setAt(undefined)} />}
    </>
  );
}

/** Toast content: error, info (e.g. "Deleted …" with Undo), or a running process (no auto close). */
/** `duration` (ms, optional): overrides the default display time; 0 = stays until closed (design o5ewg: copy failure). */
export type ToastState = { message: string; kind: 'error' | 'info' | 'busy'; action?: { label: string; run: () => void }; duration?: number };

/** Toast display time: `duration` if given, otherwise 6 seconds, or 12 seconds with an action (Undo) so it can be clicked. */
export const toastDuration = (toast: ToastState): number => toast.duration ?? (toast.action ? 12000 : 6000);

/**
 * Toast under the canvas. error/info disappear on their own (see `toastDuration`); the countdown stops while the cursor is over
 * the toast. `busy` stays until replaced.
 */
export function Toast({ toast, onClose }: { toast: ToastState; onClose: () => void }) {
  const { message, kind, action } = toast;
  const [hover, setHover] = useState(false);
  useEffect(() => {
    if (kind === 'busy' || hover || toastDuration(toast) === 0) return;
    const t = setTimeout(onClose, toastDuration(toast));
    return () => clearTimeout(t);
  }, [toast, kind, hover, onClose]);
  return (
    <div className={`toast ${kind}`} role={kind === 'error' ? 'alert' : 'status'} onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>
      {kind === 'busy' ? <div className="spinner small" /> : <Icon name={kind === 'error' ? 'alert' : 'circleCheck'} size={15} />}
      <span className="toast-text">{message}</span>
      {action && (
        <button type="button" className="link-btn toast-action" onClick={action.run}>
          {action.label}
        </button>
      )}
      {kind !== 'busy' && (
        <button type="button" className="toast-close" aria-label="Dismiss" onClick={onClose}>
          <Icon name="x" size={13} />
        </button>
      )}
    </div>
  );
}
