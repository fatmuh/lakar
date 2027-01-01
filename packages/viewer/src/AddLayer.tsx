// Layer manual (aplikasi 4): menu "+" di header Layers (desain "Add Layer Menu") dan toast gagal execute. Pemilih
// ikon ada di IconPicker.tsx. Sisipan sendiri dijalankan Viewer lewat api.execute.
import { useEffect, useState } from 'react';
import { shortcutLabel } from './Canvas';
import { INSERT_KINDS, type InsertKind } from './codegen';
import { Menu, type Item } from './FileMenu';
import { Icon, type IconName } from './icons';

const MENU_ICON: Record<InsertKind, IconName> = { frame: 'frame', rect: 'square', ellipse: 'circle', text: 'text', image: 'image', icon: 'shapes' };

type ImportActions = { /** Diberikan → "Import page from URL…" (epic adopsi open-pencil story 8). */ onImportUrl?: (() => void) | undefined; /** Diberikan → "Capture from your browser…" (spec-browser-capture). */ onCapture?: (() => void) | undefined };

/** Item impor, sama di menu "+" dan tombol Import. */
function importItems({ onImportUrl, onCapture }: ImportActions, close: () => void): Item[] {
  const item = (label: string, icon: IconName, go: (() => void) | undefined): Item[] =>
    go ? [{ label, icon, run: () => { close(); go(); } }] : [];
  return [...item('Import page from URL…', 'link', onImportUrl), ...item('Capture from your browser…', 'globe', onCapture)];
}

/** Tombol Import di kanan atas kanvas, di sebelah Export. */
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

/** Tombol "+" header Layers + menu Add layer. Tanpa board (`hasBoard` false) hanya Frame (board baru) yang aktif. */
export function AddLayerButton({ disabled, disabledReason, hasBoard, onPick, onImportUrl, onCapture, onShowApp }: { disabled: boolean; disabledReason: string; hasBoard: boolean; onPick: (kind: InsertKind) => void; /** Diberikan → item "Show running app…" (spec-app-preview). */ onShowApp?: (() => void) | undefined } & ImportActions) {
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

/** Isi toast: kesalahan, info (mis. "Deleted …" dengan Undo), atau proses berjalan (tanpa tutup otomatis). */
/** `duration` (ms, opsional): menimpa lama tampil bawaan; 0 = bertahan sampai ditutup (desain o5ewg: copy gagal). */
export type ToastState = { message: string; kind: 'error' | 'info' | 'busy'; action?: { label: string; run: () => void }; duration?: number };

/** Lama toast tampil: `duration` bila ada, selain itu 6 detik, atau 12 detik bila punya aksi (Undo) supaya sempat diklik. */
export const toastDuration = (toast: ToastState): number => toast.duration ?? (toast.action ? 12000 : 6000);

/**
 * Toast di bawah kanvas. error/info hilang sendiri (lihat `toastDuration`); hitungan berhenti selama kursor di atas
 * toast. `busy` bertahan sampai diganti.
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
