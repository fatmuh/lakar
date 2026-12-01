/// <reference lib="dom" />
// Editor track grid di panel Design (spec-design-batch item 2, desain ui-polish-batch.pen T1eNQ8 + e1lVR): satu daftar
// per sumbu (Columns, Rows). Baris = nomor track (fase 1; handle drag menyusul di fase 2) · pemilih jenis
// px/fr/auto/minmax · nilai angka (menerima CSS: jenis mengikuti unit yang diketik) · hapus. Setiap commit menulis
// seluruh array sumbu lewat `ctx.run` (satu op update = satu langkah undo). Baris yang di-hover/fokus disorot di canvas
// (`GridTrackOverlay`): pita setiap track dari ukuran terhitung browser di board live.
import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { GRID_TRACKS_MAX, type DocOp, type GridTrack } from '@lakar/schema';
import type { DesignTarget, TrackAxis } from './designModel';
import {
  addTrack,
  computedTrackSizes,
  minMaxWarning,
  parseMinMaxSide,
  parseTrackInput,
  readTracks,
  removeTrack,
  replaceTrack,
  setTracksOps,
  stepTrack,
  switchKind,
  templatePreview,
  trackBands,
  trackCss,
  trackKind,
  TRACK_KIND_HINT,
  TRACK_KINDS,
  type TrackKind,
  type TrackListPlan,
} from './gridTracks';
import { Icon } from './icons';

// ---------------------------------------------------------------------------
// Sorotan track: store kecil panel → overlay canvas (tanpa meneruskan prop lewat Viewer)
// ---------------------------------------------------------------------------

export type GridFocus = { nodeId: string; axis: TrackAxis; tracks: readonly GridTrack[]; hover: number | undefined };
let focus: GridFocus | undefined;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
/** Grid yang daftar track-nya sedang tampil di panel (+ indeks baris yang di-hover/fokus). */
export function setGridFocus(next: GridFocus | undefined): void {
  focus = next;
  emit();
}
export const getGridFocus = (): GridFocus | undefined => focus;
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
export const useGridFocus = () => useSyncExternalStore(subscribe, getGridFocus, getGridFocus);

/** Elemen node `id` di board live mana pun (id node unik per dokumen). */
function liveNode(id: string): HTMLElement | undefined {
  for (const host of document.querySelectorAll<HTMLElement>('[data-live-board]')) {
    const el = host.shadowRoot?.querySelector<HTMLElement>(`[data-lakar-id="${CSS.escape(id)}"]`);
    if (el) return el;
  }
  return undefined;
}

/** Ukuran terhitung track sumbu `axis` dari elemen grid live (px CSS); tidak ada → kosong. */
function measuredSizes(nodeId: string, axis: TrackAxis): number[] {
  const el = liveNode(nodeId);
  if (!el) return [];
  const cs = getComputedStyle(el);
  return computedTrackSizes(axis === 'gridTemplateColumns' ? cs.gridTemplateColumns : cs.gridTemplateRows);
}

type Band = { left: number; top: number; width: number; height: number; label: string; hot: boolean };

/** Pita track di koordinat layar: kotak elemen × skala (lebar layar ÷ offsetWidth), offset border + padding. */
function screenBands(f: GridFocus): Band[] {
  const el = liveNode(f.nodeId);
  if (!el || !el.offsetWidth) return [];
  const r = el.getBoundingClientRect();
  const k = r.width / el.offsetWidth;
  const cs = getComputedStyle(el);
  const px = (v: string) => parseFloat(v) || 0;
  const cols = f.axis === 'gridTemplateColumns';
  const sizes = computedTrackSizes(cols ? cs.gridTemplateColumns : cs.gridTemplateRows);
  const gap = px(cols ? cs.columnGap : cs.rowGap);
  const startMain = cols ? px(cs.borderLeftWidth) + px(cs.paddingLeft) : px(cs.borderTopWidth) + px(cs.paddingTop);
  const crossStart = cols ? px(cs.borderTopWidth) + px(cs.paddingTop) : px(cs.borderLeftWidth) + px(cs.paddingLeft);
  const crossSize = cols
    ? el.offsetHeight - crossStart - px(cs.borderBottomWidth) - px(cs.paddingBottom)
    : el.offsetWidth - crossStart - px(cs.borderRightWidth) - px(cs.paddingRight);
  return trackBands(sizes, gap, startMain).map((b, i) => ({
    left: r.left + (cols ? b.offset : crossStart) * k,
    top: r.top + (cols ? crossStart : b.offset) * k,
    width: (cols ? b.size : crossSize) * k,
    height: (cols ? crossSize : b.size) * k,
    label: f.tracks[i] !== undefined ? trackCss(f.tracks[i]) : `${Math.round(b.size)}px`,
    hot: f.hover === i,
  }));
}

/**
 * Overlay pita track grid (desain e1lVR "Canvas link"): pita tiap track (fill #3B82F610, garis putus 1 px $accent)
 * dengan chip mono 16 px; baris yang di-hover/fokus → pita #3B82F62E, garis solid, chip $accent. Diukur ulang per
 * frame selama aktif (kamera bisa bergeser); portal ke body, tanpa pointer.
 */
export function GridTrackOverlay() {
  const f = useGridFocus();
  const [bands, setBands] = useState<Band[]>([]);
  useLayoutEffect(() => {
    if (!f) {
      setBands([]);
      return;
    }
    let raf = 0;
    let last = '';
    const tick = () => {
      const next = screenBands(f);
      const key = JSON.stringify(next);
      if (key !== last) {
        last = key;
        setBands(next);
      }
      raf = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [f]);
  if (!f || !bands.length) return null;
  const cols = f.axis === 'gridTemplateColumns';
  return createPortal(
    <div className="grid-track-overlay" aria-hidden="true">
      {bands.map((b, i) => (
        <div key={i} className={`grid-track-band${b.hot ? ' hot' : ''}`} style={{ left: b.left, top: b.top, width: b.width, height: b.height }}>
          <span className={`grid-track-chip ${cols ? 'col' : 'row'}`}>{b.label}</span>
        </div>
      ))}
    </div>,
    document.body,
  );
}

// ---------------------------------------------------------------------------
// Daftar track per sumbu
// ---------------------------------------------------------------------------

type Run = (build: (ts: DesignTarget[]) => DocOp[], label: string) => void;

const AXIS_LABEL: Record<TrackAxis, { title: string; one: string }> = {
  gridTemplateColumns: { title: 'Columns', one: 'column' },
  gridTemplateRows: { title: 'Rows', one: 'row' },
};

/** Kolom teks satu nilai: Enter commit (error → tetap, merah + hint), blur/Escape memulihkan nilai sah terakhir. */
function TrackInput({
  value,
  suffix,
  label,
  disabled,
  parse,
  onCommit,
  onStep,
  onFocusChange,
}: {
  value: string;
  suffix?: string | undefined;
  label: string;
  disabled: boolean;
  parse: (text: string) => { track: GridTrack; note?: string } | { error: string };
  onCommit: (t: GridTrack) => void;
  onStep?: ((dir: 1 | -1, mods: { shift: boolean; alt: boolean }) => void) | undefined;
  onFocusChange?: ((focused: boolean) => void) | undefined;
}) {
  const [draft, setDraft] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const restore = () => {
    setDraft(undefined);
    setError(undefined);
  };
  const commit = (text: string, keepOnError: boolean): boolean => {
    if (text.trim() === value) {
      restore();
      return true;
    }
    const r = parse(text);
    if ('error' in r) {
      if (keepOnError) setError(r.error);
      else restore();
      return false;
    }
    restore();
    onCommit(r.track);
    return true;
  };
  return (
    <div className={`grid-track-field${error ? ' invalid' : ''}`}>
      <input
        className="grid-track-input mono"
        aria-label={label}
        aria-invalid={error ? true : undefined}
        value={draft ?? value}
        disabled={disabled}
        spellCheck={false}
        onFocus={(e) => {
          e.currentTarget.select();
          onFocusChange?.(true);
        }}
        onChange={(e) => {
          setDraft(e.currentTarget.value);
          if (error) {
            const r = parse(e.currentTarget.value);
            setError('error' in r ? r.error : undefined);
          }
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            commit(e.currentTarget.value, true);
          } else if (e.key === 'Escape') {
            e.stopPropagation();
            restore();
          } else if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && onStep && draft === undefined) {
            e.preventDefault();
            onStep(e.key === 'ArrowUp' ? 1 : -1, { shift: e.shiftKey, alt: e.altKey });
          }
        }}
        onBlur={(e) => {
          onFocusChange?.(false);
          // Blur dengan teks salah memulihkan nilai sah terakhir (input buruk tidak pernah masuk dokumen).
          if (draft !== undefined) commit(e.currentTarget.value, false);
        }}
      />
      {suffix && <span className="grid-track-suffix">{suffix}</span>}
      {error && (
        <span className="grid-track-error" role="alert">
          {error}
        </span>
      )}
    </div>
  );
}

const valueText = (t: GridTrack): string => (typeof t === 'number' ? String(t) : typeof t === 'object' && 'fr' in t ? String(t.fr) : trackCss(t));
const boundText = (b: unknown): string => (typeof b === 'number' ? String(b) : b === 'auto' ? 'auto' : typeof b === 'object' && b && 'fr' in b ? `${(b as { fr: number }).fr}fr` : '');

/**
 * Daftar track satu sumbu (desain T1eNQ8 Columns/Rows). `targets` semua grid; beda daftar → state Mixed dengan tombol
 * "Use <nama>'s N tracks for both". Baris terakhir kolom tidak bisa dihapus; baris terakhir Rows → template kosong
 * ("Auto"). Maks GRID_TRACKS_MAX (Add nonaktif, title "24 tracks max").
 */
export function GridTrackList({ axis, targets, disabled, run }: { axis: TrackAxis; targets: DesignTarget[]; disabled: boolean; run: Run }) {
  const { title, one } = AXIS_LABEL[axis];
  const state = readTracks(targets, axis);
  const tracks = state.mixed ? state.first : state.tracks;
  // Kolom tanpa template dirender satu kolom (`1fr`): tampilkan apa adanya supaya jumlahnya cocok dengan canvas.
  const shown: GridTrack[] = !state.mixed && axis === 'gridTemplateColumns' && tracks.length === 0 ? [{ fr: 1 }] : tracks;
  const single = targets.length === 1 ? targets[0] : undefined;
  const [hover, setHover] = useState<number | undefined>(undefined);
  const [warn, setWarn] = useState<string | undefined>(undefined);
  const tracksKey = JSON.stringify(shown);
  useEffect(() => {
    if (!single || state.mixed) return;
    setGridFocus({ nodeId: single.id, axis, tracks: shown, hover });
    // `shown` diwakili tracksKey (array baru tiap render).
  }, [single?.id, axis, tracksKey, hover, state.mixed]);
  useEffect(
    () => () => {
      if (getGridFocus()?.axis === axis) setGridFocus(undefined);
    },
    [axis],
  );

  const write = (plan: TrackListPlan, label: string) => {
    if ('error' in plan) {
      setWarn(plan.error);
      return;
    }
    setWarn(undefined);
    run((ts) => setTracksOps(ts, axis, plan.tracks), label);
  };
  const setAt = (i: number, t: GridTrack) => write({ tracks: replaceTrack(shown, i, t) }, `Change grid ${one} ${i + 1}`);
  const full = shown.length >= GRID_TRACKS_MAX;
  const preview = templatePreview(shown);

  return (
    <div className="grid-tracks" role="group" aria-label={`${title} tracks`}>
      <div className="grid-tracks-head">
        <span className="grid-tracks-title">{title}</span>
        <span className="grid-tracks-count">{state.mixed ? 'Mixed' : tracks.length || (axis === 'gridTemplateRows' ? 'Auto' : 1)}</span>
        <button
          type="button"
          className="dp-icon-btn"
          aria-label={`Add ${one}`}
          title={full ? `${GRID_TRACKS_MAX} tracks max` : `Add ${one}`}
          disabled={disabled || full || state.mixed}
          onClick={() => write(addTrack(shown, axis), `Add grid ${one}`)}
        >
          <Icon name="plus" size={13} />
        </button>
      </div>
      {state.mixed ? (
        <div className="grid-tracks-mixed">
          <span>{targets.length} grids have different {title.toLowerCase()}. Editing applies one list to all.</span>
          <button type="button" className="btn small" disabled={disabled} onClick={() => write({ tracks: state.first.length ? state.first : null }, `Change grid ${title.toLowerCase()}`)}>
            Use {state.firstName}’s {state.first.length || 'auto'} {state.first.length === 1 ? 'track' : 'tracks'} for all
          </button>
        </div>
      ) : shown.length === 0 ? (
        <div className="grid-tracks-empty">Rows size to their content. Add a track to fix a row height.</div>
      ) : (
        <ol className="grid-tracks-list" onMouseLeave={() => setHover(undefined)}>
          {shown.map((t, i) => {
            const kind = trackKind(t);
            const mm = kind === 'minmax' ? (t as { minmax: [unknown, unknown] }).minmax : undefined;
            const rowWarn = minMaxWarning(t);
            const onFocusChange = (on: boolean) => setHover(on ? i : undefined);
            const lastCol = shown.length === 1 && axis === 'gridTemplateColumns';
            return (
              <li key={i} className={`grid-track${hover === i ? ' hot' : ''}`} onMouseEnter={() => setHover(i)}>
                <div className="grid-track-main">
                  {/* Fase 1: nomor track di posisi handle drag (fase 2: grip + drag urut ulang). */}
                  <span className="grid-track-index">{i + 1}</span>
                  <select
                    className="grid-track-kind"
                    aria-label={`${title} ${i + 1} type`}
                    value={kind ?? 'px'}
                    disabled={disabled}
                    title={kind ? TRACK_KIND_HINT[kind] : undefined}
                    onFocus={() => onFocusChange(true)}
                    onBlur={() => onFocusChange(false)}
                    onChange={(e) => {
                      const next = e.currentTarget.value as TrackKind;
                      const rendered = single ? measuredSizes(single.id, axis)[i] : undefined;
                      setAt(i, switchKind(t, next, rendered));
                    }}
                  >
                    {TRACK_KINDS.map((k) => (
                      <option key={k} value={k} title={TRACK_KIND_HINT[k]}>
                        {k}
                      </option>
                    ))}
                  </select>
                  {kind === 'px' || kind === 'fr' ? (
                    <TrackInput
                      value={valueText(t)}
                      suffix={kind}
                      label={`${title} ${i + 1} size`}
                      disabled={disabled}
                      parse={(text) => parseTrackInput(text, t)}
                      onCommit={(next) => setAt(i, next)}
                      onStep={(dir, mods) => setAt(i, stepTrack(t, dir, mods))}
                      onFocusChange={onFocusChange}
                    />
                  ) : kind === 'minmax' && mm ? (
                    <TrackInput
                      value={boundText(mm[0])}
                      suffix="min"
                      label={`${title} ${i + 1} min`}
                      disabled={disabled}
                      parse={(text) => parseMinMaxSide(text, t, 0)}
                      onCommit={(next) => setAt(i, next)}
                      onFocusChange={onFocusChange}
                    />
                  ) : (
                    <TrackInput
                      value={trackCss(t)}
                      label={`${title} ${i + 1} size`}
                      disabled={disabled}
                      parse={(text) => parseTrackInput(text, t)}
                      onCommit={(next) => setAt(i, next)}
                      onFocusChange={onFocusChange}
                    />
                  )}
                  <button
                    type="button"
                    className="grid-track-remove"
                    aria-label={`Remove ${one} ${i + 1}`}
                    title={lastCol ? 'A grid needs at least one column' : `Remove ${one}`}
                    disabled={disabled || lastCol}
                    onClick={() => write(removeTrack(shown, axis, i), `Remove grid ${one}`)}
                  >
                    <Icon name="x" size={12} />
                  </button>
                </div>
                {mm && (
                  <div className="grid-track-max">
                    <TrackInput
                      value={boundText(mm[1])}
                      suffix="max"
                      label={`${title} ${i + 1} max`}
                      disabled={disabled}
                      parse={(text) => parseMinMaxSide(text, t, 1)}
                      onCommit={(next) => setAt(i, next)}
                      onFocusChange={onFocusChange}
                    />
                  </div>
                )}
                {rowWarn && <div className="grid-track-warn">{rowWarn}</div>}
              </li>
            );
          })}
        </ol>
      )}
      {warn && (
        <div className="grid-track-warn" role="alert">
          {warn}
        </div>
      )}
      {!state.mixed && preview && (
        <code className="grid-tracks-preview mono" title={`grid-template-${axis === 'gridTemplateColumns' ? 'columns' : 'rows'}: ${preview}`}>
          {preview}
        </code>
      )}
    </div>
  );
}
