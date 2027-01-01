// CUSTOM group in the frame presets strip (spec-design-batch item 5, design ui-polish-batch.pen c5NBC): saved sizes
// (viewer localStorage, newest first, × deletes without confirmation + Undo toast) and a "Custom…" row that opens
// a small W/H dialog over the strip. Add frame inserts a board like other presets (codegen.insertBoardPlaced, add op);
// "Save to presets" off = insert once without saving.
import { useEffect, useRef, useState } from 'react';
import type { ToastState } from './AddLayer';
import {
  addCustomPreset,
  CUSTOM_DEFAULT_NAME,
  CUSTOM_NAME_MAX,
  CUSTOM_SIZE_MAX,
  CUSTOM_SIZE_MIN,
  customDevicePreset,
  customHint,
  customName,
  loadCustomPresets,
  parseCustomSize,
  restoreCustomPreset,
  saveCustomPresets,
  type CustomPreset,
  type DevicePreset,
} from './devicePresets';
import { Icon } from './icons';

/** Initial dialog size: the last custom size, or 1080 × 1920. */
const FALLBACK = { width: 1080, height: 1920 };

/** W/H number field: ↑/↓ ±1, Shift ±10 (clamped 1–10000). */
function SizeField({ label, value, onChange, invalid, autoFocus }: { label: 'W' | 'H'; value: string; onChange: (v: string) => void; invalid: boolean; autoFocus?: boolean }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!autoFocus) return;
    ref.current?.focus();
    ref.current?.select();
  }, [autoFocus]);
  return (
    <label className={`custom-size-field${invalid ? ' invalid' : ''}`}>
      <span>{label}</span>
      <input
        ref={ref}
        className="mono"
        inputMode="numeric"
        aria-label={label === 'W' ? 'Width' : 'Height'}
        aria-invalid={invalid || undefined}
        value={value}
        onChange={(e) => onChange(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
          e.preventDefault();
          const n = Number(value) || 0;
          const next = n + (e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 10 : 1);
          onChange(String(Math.min(CUSTOM_SIZE_MAX, Math.max(CUSTOM_SIZE_MIN, next))));
        }}
      />
      <small>px</small>
    </label>
  );
}

/** Dialog "Custom size" (desain c5NBC kartu c): Name opsional, W/H, Swap, Save to presets, Cancel / Add frame. */
export function CustomSizeDialog({ initial, onAdd, onClose }: { initial: CustomPreset | undefined; onAdd: (p: CustomPreset, save: boolean) => void; onClose: () => void }) {
  const [name, setName] = useState(initial?.name ?? '');
  const [w, setW] = useState(String(initial?.width ?? FALLBACK.width));
  const [h, setH] = useState(String(initial?.height ?? FALLBACK.height));
  const [save, setSave] = useState(true);
  const [tried, setTried] = useState(false);
  const pw = parseCustomSize(w, 'Width');
  const ph = parseCustomSize(h, 'Height');
  const error = 'error' in pw ? pw.error : 'error' in ph ? ph.error : undefined;
  const size = 'value' in pw && 'value' in ph ? { width: pw.value, height: ph.value } : undefined;
  const submit = () => {
    setTried(true);
    if (!size) return;
    onAdd({ name: customName(name), ...size }, save);
  };
  return (
    <div
      className="custom-size-dialog"
      role="dialog"
      aria-label="Custom size"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          e.preventDefault();
          onClose();
        } else if (e.key === 'Enter' && e.target instanceof HTMLInputElement && e.target.type !== 'checkbox') {
          e.preventDefault();
          submit();
        }
      }}
    >
      <strong className="custom-size-title">Custom size</strong>
      <label className="custom-size-name">
        <span>Name</span>
        <input value={name} maxLength={CUSTOM_NAME_MAX} placeholder={CUSTOM_DEFAULT_NAME} aria-label="Name" onChange={(e) => setName(e.currentTarget.value)} />
      </label>
      <div className="custom-size-row">
        <SizeField label="W" value={w} onChange={setW} invalid={tried || w.trim() !== '' ? 'error' in pw : false} autoFocus />
        <button
          type="button"
          className="dp-icon-btn"
          aria-label="Swap width and height"
          title="Swap width and height"
          onClick={() => {
            setW(h);
            setH(w);
          }}
        >
          <Icon name="arrowLeftRight" size={13} />
        </button>
        <SizeField label="H" value={h} onChange={setH} invalid={tried || h.trim() !== '' ? 'error' in ph : false} />
      </div>
      {error ? (
        <small className="custom-size-error" role="alert">
          {error}
        </small>
      ) : (
        size && <small className="custom-size-hint">{customHint(size, save)}</small>
      )}
      <label className="custom-size-save">
        <input type="checkbox" checked={save} onChange={(e) => setSave(e.currentTarget.checked)} />
        Save to presets
      </label>
      <div className="custom-size-actions">
        <button type="button" className="btn small" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="btn small primary" disabled={!!error} onClick={submit}>
          Add frame
        </button>
      </div>
    </div>
  );
}

/** Saved custom size list + its writer (localStorage), shared by the strip group and dialog. */
export function useCustomPresets(): { list: CustomPreset[]; commit: (next: CustomPreset[]) => void } {
  const [list, setList] = useState<CustomPreset[]>(() => loadCustomPresets());
  const commit = (next: CustomPreset[]) => {
    setList(next);
    saveCustomPresets(next);
  };
  return { list, commit };
}

/**
 * Frame presets strip CUSTOM group: saved sizes (newest first) + a "Custom…" row (always last, opens the dialog
 * through `onOpen`). × deletes without confirmation; `onToast` (optional) shows "Removed <name>" with Undo.
 */
export function CustomPresetGroup({
  list,
  commit,
  open,
  onOpen,
  onPick,
  onToast,
}: {
  list: readonly CustomPreset[];
  commit: (next: CustomPreset[]) => void;
  open: boolean;
  onOpen: () => void;
  onPick: (p: DevicePreset) => void;
  onToast?: ((t: ToastState) => void) | undefined;
}) {
  return (
    <div className="frame-presets-group custom">
      <div className="frame-presets-label">Custom</div>
      {list.map((p, i) => (
        <div key={`${p.name}-${p.width}x${p.height}`} className="frame-preset-custom">
          <button type="button" className="frame-preset" onClick={() => onPick(customDevicePreset(p))}>
            <span className="frame-preset-name">{p.name}</span>
            <span className="frame-preset-size">
              {p.width} × {p.height}
            </span>
          </button>
          <button
            type="button"
            className="frame-preset-remove"
            aria-label={`Remove ${p.name}`}
            title={`Remove ${p.name}`}
            onClick={() => {
              commit(list.filter((_, j) => j !== i));
              onToast?.({
                message: `Removed ${p.name}`,
                kind: 'info',
                action: { label: 'Undo', run: () => commit(restoreCustomPreset(loadCustomPresets(), p, i)) },
              });
            }}
          >
            <Icon name="x" size={11} />
          </button>
        </div>
      ))}
      <button type="button" className="frame-preset frame-preset-new" aria-haspopup="dialog" aria-expanded={open} onClick={onOpen}>
        <Icon name="plus" size={12} />
        <span className="frame-preset-name">Custom…</span>
      </button>
    </div>
  );
}

/** Add from the dialog: save (if checked), then insert. */
export function addFromDialog(list: readonly CustomPreset[], commit: (next: CustomPreset[]) => void, p: CustomPreset, save: boolean, onPick: (p: DevicePreset) => void): void {
  if (save) commit(addCustomPreset(list, p));
  onPick(customDevicePreset(p));
}
