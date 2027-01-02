/// <reference lib="dom" />
// Grid track editor in the Design panel (spec-design-batch item 2, design ui-polish-batch.pen T1eNQ8 + e1lVR): one list
// per axis (Columns, Rows). Row = track number (phase 1; drag handle comes in phase 2) · kind picker
// px/fr/auto/minmax · numeric value (accepts CSS: the kind follows the typed unit) · delete. Every commit writes
// the whole axis array through `ctx.run` (one update op = one undo step). The hovered/focused row is highlighted on the canvas
// (`GridTrackOverlay`): a band per track from the browser's computed sizes on the live board.
import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { Select } from './Select';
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
} from './trackList';
import { Icon } from './icons';

// ---------------------------------------------------------------------------
// Track highlight: a small panel → canvas overlay store (without passing props through Viewer)
// ---------------------------------------------------------------------------

export type GridFocus = { nodeId: string; axis: TrackAxis; tracks: readonly GridTrack[]; hover: number | undefined };
let focus: GridFocus | undefined;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
/** The grid whose track list shows in the panel (+ index of the hovered/focused row). */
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

/** Node element `id` on any live board (node ids are unique per document). */
function liveNode(id: string): HTMLElement | undefined {
  for (const host of document.querySelectorAll<HTMLElement>('[data-live-board]')) {
    const el = host.shadowRoot?.querySelector<HTMLElement>(`[data-lakar-id="${CSS.escape(id)}"]`);
    if (el) return el;
  }
  return undefined;
}

/** Computed track sizes of axis `axis` from the live grid element (CSS px); none → empty. */
function measuredSizes(nodeId: string, axis: TrackAxis): number[] {
  const el = liveNode(nodeId);
  if (!el) return [];
  const cs = getComputedStyle(el);
  return computedTrackSizes(axis === 'gridTemplateColumns' ? cs.gridTemplateColumns : cs.gridTemplateRows);
}

type Band = { left: number; top: number; width: number; height: number; label: string; hot: boolean };

/** Track bands in screen coordinates: element box × scale (screen width ÷ offsetWidth), offset by border + padding. */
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
 * Grid track band overlay (design e1lVR "Canvas link"): a band per track (fill #3B82F610, 1 px dashed $accent)
 * with a 16 px mono chip; hovered/focused row → band #3B82F62E, solid line, $accent chip. Re-measured per
 * frame while active (the camera may move); portalled to body, no pointer.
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
// Per-axis track list
// ---------------------------------------------------------------------------

type Run = (build: (ts: DesignTarget[]) => DocOp[], label: string) => void;

const AXIS_LABEL: Record<TrackAxis, { title: string; one: string }> = {
  gridTemplateColumns: { title: 'Columns', one: 'column' },
  gridTemplateRows: { title: 'Rows', one: 'row' },
};

/** One value text field: Enter commits (error → stays, red + hint), blur/Escape restores the last valid value. */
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
          // Blur with wrong text restores the last valid value (bad input never enters the document).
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
 * Track list of one axis (design T1eNQ8 Columns/Rows). `targets` are all grids; different lists → Mixed state with a
 * "Use <name>'s N tracks for both" button. The last column row cannot be deleted; deleting the last Rows row → empty
 * template ("Auto"). Max GRID_TRACKS_MAX (Add disabled, title "24 tracks max").
 */
export function GridTrackList({ axis, targets, disabled, run }: { axis: TrackAxis; targets: DesignTarget[]; disabled: boolean; run: Run }) {
  const { title, one } = AXIS_LABEL[axis];
  const state = readTracks(targets, axis);
  const tracks = state.mixed ? state.first : state.tracks;
  // A grid without a column template renders one column (`1fr`): show it as is so the count matches the canvas.
  const shown: GridTrack[] = !state.mixed && axis === 'gridTemplateColumns' && tracks.length === 0 ? [{ fr: 1 }] : tracks;
  const single = targets.length === 1 ? targets[0] : undefined;
  const [hover, setHover] = useState<number | undefined>(undefined);
  const [warn, setWarn] = useState<string | undefined>(undefined);
  const tracksKey = JSON.stringify(shown);
  useEffect(() => {
    if (!single || state.mixed) return;
    setGridFocus({ nodeId: single.id, axis, tracks: shown, hover });
    // `shown` is represented by tracksKey (a new array every render).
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
                  {/* Phase 1: track number where the drag handle goes (phase 2: grip + drag to reorder). */}
                  <span className="grid-track-index">{i + 1}</span>
                  <Select<TrackKind>
                    size="sm"
                    className="grid-track-kind"
                    aria-label={`${title} ${i + 1} type`}
                    value={kind ?? 'px'}
                    disabled={disabled}
                    title={kind ? TRACK_KIND_HINT[kind] : undefined}
                    onFocus={() => onFocusChange(true)}
                    onBlur={() => onFocusChange(false)}
                    onChange={(next) => {
                      const rendered = single ? measuredSizes(single.id, axis)[i] : undefined;
                      setAt(i, switchKind(t, next, rendered));
                    }}
                    options={TRACK_KINDS.map((k) => ({ value: k, label: k, description: TRACK_KIND_HINT[k] }))}
                  />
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
