// Panel Design (editor-canvas story 5, desain bagian 05 Editor: fdf6D/S7hYr, SuJOz/UHOWY, XlDGD/g6Mbir, XZif7/J02Cu;
// komponen Section 00 DESIGN PANEL: Segmented Control, Select Field, Paint Row). Menggantikan tab Inspect: nilai dibaca
// dari node tersimpan (ref token tampil sebagai chip) dan setiap edit yang di-commit (Enter/blur, lepas scrub, pilih
// segmen/select, tutup color picker) menjadi satu permintaan ops berisi op `update` untuk semua node terpilih (AD-7),
// lewat `onCommit` Viewer (History + undo, AD-8). Parsing/patch di designValues.ts dan designModel.ts (murni).
import { ColorPicker, ColorPickerBody, DocColorsContext, FloatingPanel } from './ColorPicker';
import { docColors } from './docColors';
import { createContext, Fragment, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { gradientLayerCss } from '@lakar/render';
import {
  addFilter,
  addTextFill,
  CLIP_PRESETS,
  clipSummary,
  editFilter,
  editMask,
  defaultPosition,
  removeFontOps,
  editPlacement,
  editTransform,
  fileFont,
  fileFontWeights,
  FILTERS,
  FILTER_TYPES,
  formatBoxLength,
  formatFilter,
  highlightOf,
  is3d,
  licenseTip,
  MASK_START,
  maskSummary,
  parseBoxLength,
  parseFilter,
  parseMaxLines,
  parseScale,
  parseSkew,
  readTransform,
  removeFilter,
  setHighlight,
  TRANSFORM_START,
  type ClipPreset,
  type FilterKey,
  type FilterType,
  type Transform2d,
} from './visualModel';
import { Blend, FILTERS_MAX, type DocOp, type LakarDocument } from '@lakar/schema';
import type { ToastState } from './AddLayer';
import { iconPreviewUrl, type FontFamily, type InspectNode } from './api';
import { groupOverrides, instancesText, markerLabel, resetGroupOps, type ComponentInfo } from './componentModel';
import { InstancePropsSlots, MasterComponentGroup, SlotFrameGroup, type ComponentEdit } from './ComponentPropsPanel';
import type { InstanceModel, MasterModel } from './componentProps';
import { copyText } from './Connections';
import { copyAs, type CopyFormat } from './copyas';
import { ALIGN_ACTIONS, DISTRIBUTE_ACTIONS, type EditAction } from './editActions';
import { ACTION_META, actionTitle } from './EditMenu';
import {
  addEffect,
  addFill,
  addStroke,
  axisGapOf,
  canEditXY,
  convertEffect,
  convertFill,
  CORNERS,
  describeEdit,
  designGroups,
  editFill,
  editShadow,
  editStop,
  effectKindsOf,
  enterGrid,
  fillRows,
  keepsToken,
  layoutOf,
  moveFill,
  opsFor,
  paddingAxisState,
  paddingEdgeOf,
  RADIUS_TYPES,
  radiusAll,
  readField,
  readSizing,
  removeEffect,
  removeFill,
  removeStroke,
  setAllFills,
  setLayout,
  setPaddingAxis,
  setPaddingEdge,
  setProp,
  setRadiusAll,
  setRadiusCorner,
  setSizing,
  setStroke,
  setStrokeStyle,
  SIDES,
  solidAlpha,
  solidColor,
  strokeColor,
  strokeSides,
  toggleSide,
  formatDash,
  isVectorSelection,
  MITER_MAX,
  VECTOR_DEFAULTS,
  parseDash,
  parseMiter,
  setVector,
  vectorValue,
  type Axis,
  type DesignTarget,
  type EffectKind,
  type Group as DesignGroup,
  type FieldState,
  type FillLike,
  type PadAxis,
  type PaintKind,
  type Raw,
  type Side,
  type Sizing,
} from './designModel';
import {
  formatNumber,
  formatPercent,
  changeColor,
  isTokenRef,
  normalizeDegrees,
  parseHex,
  parseNumber,
  parsePercent,
  sameValue,
  splitHex,
  WEIGHT_NAMES,
} from './designValues';
import { AnimationSection } from './AnimationSection';
import { isWebHost } from './host';
import { Select } from './Select';
import { CodeSection, ExportSection, type ExportSel } from './ExportSection';
import type { CodegenTarget } from './codeExport';
import { Menu, type Item } from './FileMenu';
import { GridTrackList } from './GridTracks';
import { ThemeSection } from './ThemeSection';
import { cellOf, newTokenName, themeModeOps, TYPE_META, type TokenMap } from './themeModel';
import {
  anyRef,
  applyTokenOps,
  createTokenOps,
  createValue,
  fillColorSpec,
  paddingAxisSpec,
  paddingEdgeSpec,
  propSpec,
  radiusSpec,
  stopColorSpec,
  strokeSpec,
  detachOps,
  pickerEmpty,
  pickerGroups,
  pickerHint,
  refAt,
  slotAccepts,
  specState,
  tokenValueText,
  type TokenSpec,
} from './tokenPicker';
import { changeIcon, isCustomIcon, keepsOwnColors } from './customIcons';
import { CustomIconImage, IconPicker } from './IconPicker';
import { Icon, type IconName } from './icons';
import type { PathEditPanel } from './pathTools';
import type { PointType } from './pathEdit';

type Commit = (ops: DocOp[], description: string, onError?: (error: unknown) => void, onSuccess?: (rev: number) => void) => Promise<boolean>;

const TYPE_LABEL: Record<string, string> = { board: 'Board', frame: 'Frame', text: 'Text', rect: 'Rectangle', ellipse: 'Ellipse', path: 'Path', icon: 'Icon' };
// Copy as CSS/Tailwind per node digantikan dialog Export code (epic kode story 5); JSON tetap untuk debug.
const COPY_FORMATS: readonly [CopyFormat, string][] = [['json', 'JSON']];
const JUSTIFY_OPTIONS = [
  ['start', 'Start'],
  ['center', 'Center'],
  ['end', 'End'],
  ['space-between', 'Space between'],
] as const;
const BLEND_OPTIONS = Blend.options.map((b) => [b, b.replace(/(^|-)([a-z])/g, (_, s: string, c: string) => (s ? ' ' : '') + c.toUpperCase())] as const);
const ALL_WEIGHTS = [100, 200, 300, 400, 500, 600, 700, 800, 900];

/** Pembangun op dari target terbaru (dievaluasi saat giliran commit-nya tiba). */
type Build = (targets: DesignTarget[]) => DocOp[];
/** Kontrol non-aktif bila panel baca-saja (pratinjau versi/offline); `run` mengantre satu edit (satu commit). */
type Ctx = {
  disabled: boolean;
  run: (build: Build, label: string) => void;
  /** Target terpilih saat ini (saringan slot, nilai picker). */
  targets: DesignTarget[];
  /** Token dan mode dokumen tampil (epic token-tema story 4). */
  tokens: TokenMap;
  modes: readonly string[];
  /** Kunci spec yang picker-nya sedang terbuka (status "open" Token Field). */
  pickerKey: string | undefined;
  openPicker: (anchor: HTMLElement, spec: TokenSpec) => void;
  /** Token dan mode dokumen terbaru (dibaca pembangun op saat gilirannya tiba, bukan salinan saat klik). */
  latest: () => { tokens: TokenMap; modes: readonly string[] };
};
/** Batas tunggu rev commit sebelumnya sebelum antrean edit dilanjutkan (dokumen gagal dimuat ulang). */
const PENDING_MAX_MS = 3000;

// ---------------------------------------------------------------------------
// Komponen dasar (Section 00 DESIGN PANEL)
// ---------------------------------------------------------------------------

function TokenChip({ name, onClick, disabled }: { name: string; onClick: () => void; disabled: boolean }) {
  return (
    <button type="button" className="dp-token" title={`Token ${name}. Edit the value to detach it.`} disabled={disabled} onClick={onClick}>
      {name}
    </button>
  );
}

// ---------------------------------------------------------------------------
// Token Field dan Token Picker (epic token-tema story 4, desain 07 u5v2n/XvZQy, komponen Token Field zjtyn)
// ---------------------------------------------------------------------------

/** Kunci spec (status open Token Field / tombol token). */
const specKey = (s: TokenSpec) => `${s.label}:${s.propPath.join('.')}`;
/** Jangkar posisi picker: kotak field terdekat. */
const anchorOf = (el: HTMLElement) => el.closest<HTMLElement>('.dp-tokenfield, .dp-paint-box, .dp-field, .dp-select') ?? el;

/** Detach slot `spec` di semua node terpilih: literal nilai mode efektif board masing-masing (satu commit). */
function runDetach(ctx: Ctx, spec: TokenSpec) {
  const now = detachOps(ctx.targets, spec, ctx.tokens, ctx.modes);
  if ('error' in now || now.ops.length === 0) return;
  ctx.run((ts) => {
    const { tokens, modes } = ctx.latest();
    const b = detachOps(ts, spec, tokens, modes);
    return 'error' in b ? [] : b.ops;
  }, now.label);
}

/** Tombol ikon diamond di ujung field literal: membuka picker (title "Apply token"). Tanpa slot token → tidak tampil. */
function TokenButton({ spec, ctx, disabled }: { spec: TokenSpec; ctx: Ctx; disabled?: boolean | undefined }) {
  if (!slotAccepts(ctx.targets, spec.propPath)) return null;
  const open = ctx.pickerKey === specKey(spec);
  return (
    <button
      type="button"
      className={`dp-token-btn${open ? ' open' : ''}`}
      title="Apply token"
      aria-label={`Apply token to ${spec.label}`}
      aria-haspopup="dialog"
      aria-expanded={open}
      disabled={ctx.disabled || disabled}
      onClick={(e) => {
        e.preventDefault();
        ctx.openPicker(anchorOf(e.currentTarget), spec);
      }}
    >
      <Icon name="diamond" size={12} />
    </button>
  );
}

/** Isi Token Field: pill nama (klik = picker), nilai mode aktif (dobel-klik = ketik literal), tombol Detach. */
function TokenParts({ name, spec, ctx, text, onEditValue }: { name: string; spec: TokenSpec; ctx: Ctx; text: string; onEditValue?: (() => void) | undefined }) {
  const open = ctx.pickerKey === specKey(spec);
  return (
    <>
      <button
        type="button"
        className="dp-tokenfield-pill"
        title={`Token ${name}`}
        aria-label={`${spec.label}: token ${name}. Change token`}
        aria-haspopup="dialog"
        aria-expanded={open}
        disabled={ctx.disabled}
        onClick={(e) => ctx.openPicker(anchorOf(e.currentTarget), spec)}
      >
        <Icon name="diamond" size={10} />
        <span>{name}</span>
      </button>
      <span
        className="dp-tokenfield-value"
        title={onEditValue && !ctx.disabled ? 'Double-click to type a value (detaches the token)' : undefined}
        {...(onEditValue && !ctx.disabled ? { role: 'button', tabIndex: 0, 'aria-label': `Type a value for ${spec.label} (detaches the token)` } : {})}
        onDoubleClick={() => !ctx.disabled && onEditValue?.()}
        onKeyDown={(e) => {
          if (!ctx.disabled && onEditValue && (e.key === 'Enter' || e.key === 'F2')) {
            e.preventDefault();
            onEditValue();
          }
        }}
      >
        {text}
      </span>
      <button type="button" className="dp-tokenfield-detach" title="Detach token" aria-label={`Detach token ${name}`} disabled={ctx.disabled} onClick={() => runDetach(ctx, spec)}>
        <Icon name="unlink" size={13} />
      </button>
    </>
  );
}

/** Token Field (zjtyn): ikon jenis menggantikan label (desain Gap/Radius), lalu pill, nilai, Detach. `lead`/`trailing` = elemen di tepi field (desain E1: label W + chip resize). */
function TokenField({ name, spec, ctx, text, className, lead, trailing, onEditValue }: { name: string; spec: TokenSpec; ctx: Ctx; text: string; className?: string | undefined; lead?: ReactNode; trailing?: ReactNode; onEditValue?: (() => void) | undefined }) {
  const def = ctx.tokens[name];
  const open = ctx.pickerKey === specKey(spec);
  return (
    <div className={`dp-tokenfield${open ? ' open' : ''}${ctx.disabled ? ' disabled' : ''}${className ? ` ${className}` : ''}`} title={spec.label}>
      {lead}
      {def?.type === 'color' ? (
        <i className="dp-tokenfield-swatch" style={{ background: swatchCss(cellOf(def, ctx.targets[0]?.mode, ctx.modes).value) }} />
      ) : (
        <Icon name={def ? TYPE_META[def.type].icon : 'diamond'} size={13} className="dp-tokenfield-icon" />
      )}
      <TokenParts name={name} spec={spec} ctx={ctx} text={text} onEditValue={onEditValue} />
      {trailing}
    </div>
  );
}

const PICKER_W = 300;

/**
 * Token Picker (ISYSp): pencarian, token bertipe cocok slot per grup (nilai mode efektif node pertama), Detach token,
 * Create token from value. ↑/↓ + Enter memilih, Escape/klik luar menutup. Setiap aksi = satu `ctx.run` (satu commit).
 */
function TokenPicker({ anchor, trigger, spec, ctx, onClose }: { anchor: HTMLElement; trigger: HTMLElement | undefined; spec: TokenSpec; ctx: Ctx; onClose: () => void }) {
  const targets = ctx.targets;
  const slot = slotAccepts(targets, spec.propPath);
  const state = specState(targets, spec);
  const current = refAt(state);
  const mode = targets[0]?.mode;
  const [query, setQuery] = useState('');
  const [active, setActive] = useState<number | undefined>(undefined);
  const [naming, setNaming] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | undefined>(undefined);
  const groups = slot ? pickerGroups(ctx.tokens, slot.accepts, query, mode, ctx.modes) : [];
  const rows = groups.flatMap((g) => g.rows);
  // Fokus kembali ke pemicu saat picker ditutup (pola Menu). Pemicu direkam saat dibuka: autoFocus pencarian sudah
  // memindah fokus sebelum efek ini jalan. Pemicu yang sudah hilang (Token Field ↔ Field) → jangkar.
  useLayoutEffect(
    () => () => {
      const back = trigger?.isConnected ? trigger : anchor.isConnected ? anchor.querySelector<HTMLElement>('button, input') : null;
      back?.focus({ preventScroll: true });
    },
    [],
  );
  // Kiri panel Design (jarak 12) sejajar atas field; tidak muat (bottom sheet) → di bawah field. Dijepit ke viewport.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const a = anchor.getBoundingClientRect();
    const panel = anchor.closest('.design-panel')?.getBoundingClientRect();
    const h = el.offsetHeight;
    const side = panel ? panel.left - PICKER_W - 12 : -1;
    const left = side >= 8 ? side : Math.max(8, Math.min(a.left, window.innerWidth - PICKER_W - 8));
    const top0 = side >= 8 ? a.top - 10 : a.bottom + 4;
    setPos({ left, top: Math.max(8, Math.min(top0, window.innerHeight - h - 8)) });
  }, [anchor, rows.length, naming !== undefined, error]);
  const activeId = (i: number) => `token-picker-opt-${i}`;
  useEffect(() => {
    ref.current?.querySelector('.token-picker-item.active')?.scrollIntoView({ block: 'nearest' });
  });
  if (!slot) return null;
  const at = active !== undefined && active < rows.length ? active : Math.max(0, rows.findIndex((r) => r.name === current));
  const pick = (name: string) => {
    onClose();
    const now = applyTokenOps(targets, spec, name);
    if ('error' in now || now.ops.length === 0) return;
    ctx.run((ts) => {
      const b = applyTokenOps(ts, spec, name);
      return 'error' in b ? [] : b.ops;
    }, now.label);
  };
  const create = (name: string) => {
    const now = createTokenOps(ctx.tokens, name, slot.primary, state, targets, spec);
    if ('error' in now) return setError(now.error);
    onClose();
    ctx.run((ts) => {
      const b = createTokenOps(ctx.latest().tokens, name, slot.primary, specState(ts, spec), ts, spec);
      return 'error' in b ? [] : b.ops;
    }, now.label);
  };
  const detachable = anyRef(targets, spec.read);
  const curDef = current ? ctx.tokens[current] : undefined;
  const value = createValue(state, slot.primary);
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    }
  };
  return (
    <div className="menu-layer" onMouseDown={(e) => e.target === e.currentTarget && onClose()} onContextMenu={(e) => { e.preventDefault(); onClose(); }}>
      <div
        ref={ref}
        className="token-picker"
        role="dialog"
        aria-label={`${spec.label} tokens`}
        style={pos ? { left: pos.left, top: pos.top } : { left: -9999, top: -9999 }}
        onKeyDown={onKey}
      >
        <div className="token-picker-search">
          <label className="token-picker-input">
            <Icon name="search" size={13} />
            <input
              autoFocus
              value={query}
              placeholder="Search tokens"
              aria-label="Search tokens"
              spellCheck={false}
              role="combobox"
              aria-expanded
              aria-controls="token-picker-list"
              aria-activedescendant={rows.length ? activeId(at) : undefined}
              onChange={(e) => {
                setQuery(e.currentTarget.value);
                setActive(0);
              }}
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                  e.preventDefault();
                  if (rows.length) setActive((at + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length);
                } else if (e.key === 'Enter') {
                  e.preventDefault();
                  const r = rows[at];
                  if (r) pick(r.name);
                }
              }}
            />
          </label>
          <div className="token-picker-meta">
            <Icon name={slot.accepts.length === 1 ? TYPE_META[slot.accepts[0]!].icon : 'diamond'} size={12} />
            <span>{pickerHint(slot.accepts, mode, ctx.modes)}</span>
          </div>
        </div>
        <div className="token-picker-list" id="token-picker-list" role="listbox" aria-label="Tokens">
          {rows.length === 0 && <div className="token-picker-empty">{pickerEmpty(slot.accepts, query)}</div>}
          {groups.map((g) => (
            <Fragment key={g.group}>
              {g.group && <div className="token-picker-group">{g.group}</div>}
              {g.rows.map((r) => {
                const i = rows.indexOf(r);
                const on = r.name === current;
                return (
                  <button
                    key={r.name}
                    id={activeId(i)}
                    type="button"
                    tabIndex={-1}
                    role="option"
                    aria-selected={on}
                    className={`token-picker-item${on ? ' current' : ''}${i === at ? ' active' : ''}`}
                    onMouseEnter={() => setActive(i)}
                    onClick={() => pick(r.name)}
                  >
                    {r.type === 'color' ? <i className="token-picker-swatch" style={{ background: swatchCss(r.value) }} /> : <Icon name={TYPE_META[r.type].icon} size={13} className="token-picker-icon" />}
                    <span className="token-picker-name">{r.name}</span>
                    <span className="token-picker-value">{r.text}</span>
                    {on && <Icon name="check" size={13} className="token-picker-check" />}
                  </button>
                );
              })}
            </Fragment>
          ))}
        </div>
        <div className="token-picker-footer">
          {detachable && (
            <button type="button" className="token-picker-action" onClick={() => { onClose(); runDetach(ctx, spec); }}>
              <Icon name="unlink" size={13} />
              <span className="token-picker-name">Detach token</span>
              {curDef && <span className="token-picker-value">{`keeps ${tokenValueText(curDef, mode, ctx.modes)}`}</span>}
            </button>
          )}
          {naming === undefined ? (
            <button
              type="button"
              className="token-picker-action"
              disabled={value === undefined}
              title={value === undefined ? (state.mixed ? 'Selected layers have different values' : `This value can't be a ${TYPE_META[slot.primary].label.toLowerCase()} token`) : undefined}
              onClick={() => {
                setError(undefined);
                setNaming(newTokenName(ctx.tokens, slot.primary));
              }}
            >
              <Icon name="plus" size={13} />
              <span className="token-picker-name">Create token from value</span>
            </button>
          ) : (
            <div className="token-picker-create">
              <Icon name="plus" size={13} />
              <input
                autoFocus
                value={naming}
                aria-label="New token name"
                spellCheck={false}
                className={error ? 'invalid' : undefined}
                onFocus={(e) => e.currentTarget.select()}
                onChange={(e) => {
                  setNaming(e.currentTarget.value);
                  setError(undefined);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    create(naming);
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    setNaming(undefined);
                    setError(undefined);
                  }
                }}
              />
              <span className="token-picker-value">{value === undefined ? '' : TYPE_META[slot.primary].format(value)}</span>
            </div>
          )}
          {error && <div className="token-picker-error" role="alert">{error}</div>}
        </div>
      </div>
    </div>
  );
}

type FieldProps = {
  label: string;
  /** Ikon 12px menggantikan label teks (mis. move-horizontal untuk Pad H); tetap target scrub. */
  icon?: IconName | undefined;
  state: FieldState;
  /** Nilai tersimpan → teks kolom (bukan token). */
  format: (v: unknown, resolved: unknown) => string;
  /** Teks kolom → nilai skema; undefined = tidak valid (kolom kembali). */
  parse: (text: string) => unknown;
  onCommit: (v: unknown) => void;
  disabled: boolean;
  /** Scrub label: langkah per px, batas, dan nilai numerik awal. */
  scrub?: { step: number; min?: number; max?: number; base?: number | undefined; toValue?: (n: number) => unknown } | undefined;
  /** Teks redup saat kosong (mis. ukuran terukur, "Auto"). */
  placeholder?: string | undefined;
  /** Nama aksesibel bila berbeda dari teks lead (mis. lead "T" → "Top padding"). */
  ariaLabel?: string | undefined;
  /** Teks redup di ujung field (mis. "wrap only" pada Row gap). */
  hint?: string | undefined;
  /** Elemen di ujung field sesudah nilai (mis. chip resize Fixed/Hug/Fill pada W/H). */
  trailing?: ReactNode;
  className?: string | undefined;
  title?: string | undefined;
  /** Slot token field (story 4): ref = Token Field, literal = tombol token. */
  token?: { spec: TokenSpec; ctx: Ctx } | undefined;
};

/**
 * Kolom angka/teks (komponen Field): Enter/blur commit, Escape batal, ref token = chip (klik → input berisi nilai
 * resolve; nilai sama = ref tetap). Scrub: drag horizontal pada label, pratinjau hanya di kolom, commit saat lepas.
 * ↑/↓ (Shift ×10) menaikkan/menurunkan angka; ekspresi seperti `100/2` dihitung saat commit (paritas Figma).
 */
function Field({ label, icon, state, format, parse, onCommit, disabled, scrub, placeholder, ariaLabel, hint, trailing, className, title, token: slot }: FieldProps) {
  const [draft, setDraft] = useState<string | undefined>(undefined);
  const [scrubText, setScrubText] = useState<string | undefined>(undefined);
  /** ↑/↓ yang belum tercermin di dokumen: nilai tertunda (basis tekan berikutnya) dan teks tampilannya. */
  const nudged = useRef<{ from: unknown; value: number } | undefined>(undefined);
  const [nudgeText, setNudgeText] = useState<string | undefined>(undefined);
  const input = useRef<HTMLInputElement>(null);
  const cancelled = useRef(false);
  const token = !state.mixed && isTokenRef(state.value) ? state.value.$token : undefined;
  const [tokenOpen, setTokenOpen] = useState(false);
  useEffect(() => setTokenOpen(false), [token]);
  const shown = state.mixed ? '' : token ? format(state.resolved, state.resolved) : format(state.value, state.resolved);
  // Nilai tersimpan berubah (commit ↑/↓ sudah termuat, atau perubahan lain): tampilan tertunda dilepas.
  useEffect(() => {
    nudged.current = undefined;
    setNudgeText(undefined);
  }, [shown]);
  const finish = (text: string) => {
    setDraft(undefined);
    setTokenOpen(false);
    if (text === shown && !state.mixed) return;
    if (state.mixed && text.trim() === '') return;
    const v = parse(text);
    if (v === undefined) return;
    if (keepsToken(state, v)) return;
    if (!state.mixed && sameValue(state.value, v)) return;
    onCommit(v);
  };
  useEffect(() => {
    if (tokenOpen) input.current?.select();
  }, [tokenOpen]);
  const startScrub = (e: React.PointerEvent) => {
    if (!scrub || disabled || state.mixed || e.button !== 0) return;
    // Hanya angka: tuple padding/teks tidak di-scrub (akan runtuh jadi satu angka); kosong → `scrub.base`.
    const raw = token ? state.resolved : state.value;
    const base = typeof raw === 'number' ? raw : raw === undefined ? scrub.base : undefined;
    if (base === undefined) return;
    const x0 = e.clientX;
    const target = e.currentTarget as HTMLElement;
    target.setPointerCapture(e.pointerId);
    let last: number | undefined;
    let done = false;
    const clamp = (n: number) => Math.min(scrub.max ?? Infinity, Math.max(scrub.min ?? -Infinity, n));
    const onMove = (ev: PointerEvent) => {
      const n = clamp(Math.round((base + (ev.clientX - x0) * scrub.step * (ev.shiftKey ? 10 : 1)) * 100) / 100);
      last = n;
      setScrubText(format(scrub.toValue ? scrub.toValue(n) : n, undefined));
    };
    const end = (commit: boolean) => {
      if (done) return;
      done = true;
      target.removeEventListener('pointermove', onMove);
      target.removeEventListener('pointerup', onUp);
      target.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onKey, true);
      setScrubText(undefined);
      if (commit && last !== undefined && last !== base) onCommit(scrub.toValue ? scrub.toValue(last) : last);
    };
    const onUp = () => end(true);
    const onCancel = () => end(false);
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape') return;
      ev.preventDefault();
      ev.stopPropagation();
      end(false);
    };
    target.addEventListener('pointermove', onMove);
    target.addEventListener('pointerup', onUp);
    target.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onKey, true);
  };
  /**
   * ↑/↓ di kolom angka (Figma): ±1 langkah scrub, Shift ±10, langsung di-commit. Basis = teks yang sedang diketik
   * (boleh ekspresi `100/2`) atau nilai tersimpan; bukan angka (Mixed, hug, tuple) → tidak ada aksi.
   */
  const nudge = (dir: 1 | -1, big: boolean, text: string): boolean => {
    if (!scrub || disabled || state.mixed) return false;
    const typed = draft !== undefined ? parse(text) : undefined;
    const stored = token ? state.resolved : state.value;
    // Tekan beruntun sebelum dokumen termuat ulang: lanjut dari nilai tertunda, bukan nilai tersimpan yang masih lama.
    const pending = nudged.current && nudged.current.from === stored ? nudged.current.value : undefined;
    const raw = typed !== undefined ? typed : (pending ?? stored);
    const base = typeof raw === 'number' ? raw : raw === undefined ? scrub.base : undefined;
    if (base === undefined) return false;
    const n = Math.min(scrub.max ?? Infinity, Math.max(scrub.min ?? -Infinity, Math.round((base + dir * scrub.step * (big ? 10 : 1)) * 100) / 100));
    setDraft(undefined);
    if (n === base && typed === undefined) return true;
    nudged.current = { from: stored, value: n };
    setNudgeText(format(scrub.toValue ? scrub.toValue(n) : n, undefined));
    onCommit(scrub.toValue ? scrub.toValue(n) : n);
    return true;
  };
  const lead = (
    <span
      className={`dp-field-label${scrub && !disabled ? ' scrub' : ''}`}
      onPointerDown={(e) => {
        e.preventDefault();
        startScrub(e);
      }}
    >
      {icon ? <Icon name={icon} size={12} /> : label}
    </span>
  );
  if (token && slot && !tokenOpen && draft === undefined && scrubText === undefined) {
    return <TokenField name={token} spec={slot.spec} ctx={slot.ctx} text={shown} className={className} lead={lead} trailing={trailing} onEditValue={() => setTokenOpen(true)} />;
  }
  return (
    // div (bukan label): klik label untuk scrub tidak boleh memfokuskan input (draft lama akan tertahan).
    <div className={`dp-field${disabled ? ' disabled' : ''}${className ? ` ${className}` : ''}`} title={title}>
      {lead}
      {token && !tokenOpen && draft === undefined && scrubText === undefined ? (
        <TokenChip name={token} disabled={disabled} onClick={() => setTokenOpen(true)} />
      ) : (
        <input
          ref={input}
          className="dp-field-value"
          aria-label={ariaLabel ?? label}
          value={scrubText ?? draft ?? nudgeText ?? shown}
          placeholder={state.mixed ? 'Mixed' : placeholder}
          disabled={disabled}
          spellCheck={false}
          autoFocus={tokenOpen}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => {
            setNudgeText(undefined);
            setDraft(e.currentTarget.value);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
              if (nudge(e.key === 'ArrowUp' ? 1 : -1, e.shiftKey, e.currentTarget.value)) {
                e.preventDefault();
                const el = e.currentTarget;
                requestAnimationFrame(() => el.select());
              }
            } else if (e.key === 'Enter') e.currentTarget.blur();
            else if (e.key === 'Escape') {
              e.stopPropagation();
              cancelled.current = true;
              e.currentTarget.blur();
            }
          }}
          onBlur={(e) => {
            if (cancelled.current) {
              cancelled.current = false;
              setDraft(undefined);
              setTokenOpen(false);
              return;
            }
            // Tanpa ketikan (draft kosong) tidak ada commit: nilai yang berubah dari luar selama fokus tidak ditimpa.
            if (draft === undefined) return setTokenOpen(false);
            finish(e.currentTarget.value);
          }}
        />
      )}
      {hint !== undefined && <span className="dp-field-hint">{hint}</span>}
      {trailing}
      {slot && !token && scrubText === undefined && <TokenButton spec={slot.spec} ctx={slot.ctx} disabled={disabled} />}
    </div>
  );
}

type SegOption<T> = { value: T; label?: string; icon?: IconName; title?: string; disabled?: boolean };

/** Segmented Control: satu pilihan (`value`) atau beberapa (`active`). */
function Segmented<T extends string>({
  options,
  value,
  active,
  onPick,
  disabled,
  className,
  label,
}: {
  options: readonly SegOption<T>[];
  value?: T | undefined;
  active?: ((v: T) => boolean) | undefined;
  onPick: (v: T) => void;
  disabled: boolean;
  className?: string;
  label: string;
}) {
  return (
    <div className={`dp-seg${className ? ` ${className}` : ''}`} role="group" aria-label={label}>
      {options.map((o) => {
        const on = active ? active(o.value) : value === o.value;
        return (
          <button
            key={o.value}
            type="button"
            className={`dp-seg-item${on ? ' active' : ''}`}
            aria-pressed={on}
            title={o.title ?? o.label}
            aria-label={o.title ?? o.label}
            disabled={disabled || o.disabled}
            onClick={() => !on || active ? onPick(o.value) : undefined}
          >
            {o.icon && <Icon name={o.icon} size={14} />}
            {o.label && <span>{o.label}</span>}
          </button>
        );
      })}
    </div>
  );
}

/** Select Field: label + nilai + chevron dengan menu `Select` kustom. Mixed/token/default tampil sebagai placeholder pemicu. */
function SelectField({
  label,
  ariaLabel,
  state,
  options,
  onPick,
  disabled,
  className,
  token: slot,
}: {
  label?: string;
  /** aria-label bila tanpa label teks tampak (dropdown polos, mis. posisi Stroke). */
  ariaLabel?: string;
  state: FieldState;
  /** `[value, label]`, or a heading between options. */
  options: readonly (readonly [string, string] | { section: string })[];
  onPick: (v: string) => void;
  disabled: boolean;
  className?: string;
  /** Slot token (story 4): ref = Token Field, literal = tombol token di dalam kotak select. */
  token?: { spec: TokenSpec; ctx: Ctx } | undefined;
}) {
  const token = !state.mixed && isTokenRef(state.value) ? state.value.$token : undefined;
  if (token && slot) return <TokenField name={token} spec={slot.spec} ctx={slot.ctx} text={state.mixed ? '' : String(state.resolved ?? '')} className={className} />;
  const cur = state.mixed ? '__mixed' : token ? '__token' : state.value === undefined ? '__unset' : String(state.value);
  const known = options.some((o) => !('section' in o) && o[0] === cur);
  return (
    <label className={`dp-select${disabled ? ' disabled' : ''}${className ? ` ${className}` : ''}`}>
      {label && <span className="dp-field-label">{label}</span>}
      <Select
        size="sm"
        className="bare"
        value={cur.startsWith('__') ? undefined : cur}
        placeholder={state.mixed ? 'Mixed' : token ? `$${token}` : 'Default'}
        disabled={disabled}
        aria-label={label ?? ariaLabel}
        onChange={onPick}
        options={[...(!known && !cur.startsWith('__') ? [{ value: cur, label: cur }] : []), ...options.map((o) => ('section' in o ? o : { value: o[0], label: o[1] }))]}
      />
      <Icon name="chevronDown" size={12} className="dp-select-chevron" />
      {slot && !token && <TokenButton spec={slot.spec} ctx={slot.ctx} disabled={disabled} />}
    </label>
  );
}

/**
 * Swatch: dengan `pick` membuka color picker kustom di kiri sidebar (paritas Figma; warna di-commit tiap gerakan selesai
 * / saat pointer keluar picker). `mixed` = pola stripe (E2 "Mixed fills").
 */
function Swatch({ background, pick, onClick, disabled, title, mixed }: { background: string; pick?: ((hex: string) => void) | undefined; onClick?: ((el: HTMLElement) => void) | undefined; disabled: boolean; title: string; mixed?: boolean }) {
  const ref = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const pickRef = useRef(pick);
  pickRef.current = pick;
  const sw = mixed ? <i className="dp-swatch-mixed" /> : <i style={{ background }} />;
  const hex = /^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(background) ? background : undefined;
  return (
    <>
      <button
        ref={ref}
        type="button"
        className={`dp-swatch${disabled ? ' disabled' : ''}${open ? ' open' : ''}`}
        title={title}
        aria-label={title}
        aria-haspopup={pick ? 'dialog' : undefined}
        aria-expanded={pick ? open : undefined}
        disabled={disabled}
        onClick={pick ? () => setOpen((o) => !o) : (e) => onClick?.(e.currentTarget)}
      >
        {sw}
      </button>
      {open && pick && ref.current && <ColorPicker anchor={ref.current} value={hex} label={title === 'Pick color' ? 'Color' : title} onChange={(h) => pickRef.current?.(h)} onClose={() => setOpen(false)} />}
    </>
  );
}

/** Nilai warna di Paint Row: hex yang bisa diketik; ref token = chip, klik → input berisi hex resolve (detach). */
function ColorValue({ stored, resolved, onHex, disabled, mixed, placeholder, label, token: slot }: { stored: unknown; resolved: unknown; onHex: (hex: string) => void; disabled: boolean; mixed?: boolean; placeholder?: string; label: string; token?: { spec: TokenSpec; ctx: Ctx } | undefined }) {
  const [open, setOpen] = useState(false);
  const token = !mixed && isTokenRef(stored) ? stored.$token : undefined;
  useEffect(() => setOpen(false), [token]);
  if (token && slot && !open) {
    return <TokenParts name={token} spec={slot.spec} ctx={slot.ctx} text={hexText(resolved).replace(/^#/, '')} onEditValue={() => setOpen(true)} />;
  }
  if (token && !open) {
    return <TokenChip name={token} disabled={disabled} onClick={() => setOpen(true)} />;
  }
  return (
    <InlineInput
      label={label}
      autoFocus={open}
      value={mixed ? '' : hexText(resolved)}
      placeholder={mixed ? 'Mixed' : (placeholder ?? '')}
      disabled={disabled}
      onDone={() => setOpen(false)}
      onCommit={(t) => parseHex(t) && onHex(t)}
    />
  );
}

/** Paint Row (desain bagian 06): grip drag saat hover, kotak (swatch + nilai), kotak opacity 52px, tombol hapus. */
function PaintRow({ swatch, value, opacity, extra, onRemove, disabled, removeTitle, drag, grip }: { swatch: ReactNode; value: ReactNode; opacity?: ReactNode; extra?: ReactNode; onRemove?: (() => void) | undefined; disabled: boolean; removeTitle?: string; drag?: DragProps | undefined; grip?: boolean }) {
  return (
    <div className={`dp-paint${drag?.over ? ' drop-over' : ''}`} {...(drag ? { draggable: !disabled, onDragStart: drag.onDragStart, onDragOver: drag.onDragOver, onDragLeave: drag.onDragLeave, onDrop: drag.onDrop, onDragEnd: drag.onDragEnd } : {})}>
      {grip && <Icon name="gripVertical" size={12} className="dp-grip" />}
      <div className="dp-paint-box">
        {swatch}
        <div className="dp-paint-value">{value}</div>
        {extra}
      </div>
      {opacity !== undefined && <div className="dp-paint-op">{opacity}<span className="dp-op-pct">%</span></div>}
      {onRemove && (
        <button type="button" className="dp-icon-btn" title={removeTitle ?? 'Remove'} aria-label={removeTitle ?? 'Remove'} disabled={disabled} onClick={onRemove}>
          <Icon name="minus" size={14} />
        </button>
      )}
    </div>
  );
}

type DragProps = {
  over: boolean;
  onDragStart: (e: React.DragEvent) => void;
  onDragOver: (e: React.DragEvent) => void;
  onDragLeave: () => void;
  onDrop: (e: React.DragEvent) => void;
  onDragEnd: () => void;
};

/** Input teks polos di dalam Paint Row (hex, opacity, shadow): Enter/blur commit, Escape batal. */
function InlineInput({ value, onCommit, disabled, placeholder, label, className, autoFocus, onDone }: { value: string; onCommit: (text: string) => void; disabled: boolean; placeholder?: string | undefined; label: string; className?: string; autoFocus?: boolean; onDone?: () => void }) {
  const [draft, setDraft] = useState<string | undefined>(undefined);
  const cancelled = useRef(false);
  return (
    <input
      className={`dp-inline${className ? ` ${className}` : ''}`}
      value={draft ?? value}
      placeholder={placeholder}
      aria-label={label}
      disabled={disabled}
      spellCheck={false}
      autoFocus={autoFocus}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setDraft(e.currentTarget.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur();
        else if (e.key === 'Escape') {
          e.stopPropagation();
          cancelled.current = true;
          e.currentTarget.blur();
        }
      }}
      onBlur={(e) => {
        const text = e.currentTarget.value;
        const typed = draft !== undefined;
        setDraft(undefined);
        onDone?.();
        if (cancelled.current) {
          cancelled.current = false;
          return;
        }
        if (typed && text !== value) onCommit(text);
      }}
    />
  );
}

/** Grup panel per judul (Override Marker per grup, epic komponen story 4). */
const TITLE_GROUP: Record<string, DesignGroup> = {
  Position: 'position',
  'Auto layout': 'autoLayout',
  Typography: 'typography',
  Icon: 'icon',
  Appearance: 'appearance',
  Fill: 'fill',
  Stroke: 'stroke',
  Effects: 'effects',
};
/** Target + antrean edit untuk Override Marker di header grup (tanpa mengubah tanda tangan tiap grup). */
const OverrideContext = createContext<Ctx | undefined>(undefined);

/**
 * Override Marker (desain X826b0): titik + "Overridden" + Reset, tampil bila salah satu target (instance/isi instance)
 * meng-override properti grup ini. Reset = satu permintaan `resetOverride(alamat, props grup)` per target.
 */
function OverrideMarker({ group }: { group: DesignGroup }) {
  const ctx = useContext(OverrideContext);
  if (!ctx) return null;
  const props = groupOverrides(ctx.targets, group);
  if (!props.length) return null;
  return (
    <div className="override-marker">
      <i className="override-dot" aria-hidden="true" />
      <span>{markerLabel(props)}</span>
      <button type="button" title="Reset to component" aria-label="Reset to component" disabled={ctx.disabled} onClick={() => ctx.run((ts) => resetGroupOps(ts, group), 'Reset override')}>
        <Icon name="rotateCcw" size={12} />
      </button>
    </div>
  );
}

function Group({ title, action, children, empty, summary }: { title: string; action?: ReactNode; children?: ReactNode; empty?: boolean; summary?: string }) {
  const key = TITLE_GROUP[title];
  return (
    <section className={`dp-group${empty ? ' empty' : ''}`}>
      <div className="dp-group-header">
        <h3>{title}</h3>
        {summary && (
          <span className="dp-group-summary" title={summary}>
            {summary}
          </span>
        )}
        {action}
      </div>
      {key && <OverrideMarker group={key} />}
      {children}
    </section>
  );
}

/** Seksi Page (Figma "Page · Background"): warna latar kanvas halaman aktif; tanpa nilai = latar bawaan tema. */
function PageSection({ page, editable, onCommit }: { page: { id: string; background?: string | undefined }; editable: boolean; onCommit: Commit }) {
  const bg = page.background;
  const set = (value: string | null) => {
    if (!editable || value === (bg ?? null)) return;
    void onCommit([{ op: 'setPageBackground', id: page.id, background: value }], value ? 'Change page background' : 'Reset page background');
  };
  return (
    <Group title="Page" action={bg ? <HeaderButton icon="rotateCcw" title="Reset background" disabled={!editable} onClick={() => set(null)} /> : undefined}>
      <PaintRow
        disabled={!editable}
        swatch={<Swatch background={bg ?? 'var(--canvas)'} pick={(hex) => set(parseHex(hex) ?? null)} disabled={!editable} title="Background color" />}
        value={<ColorValue label="Background color" stored={bg} resolved={bg} placeholder="Default" disabled={!editable} onHex={(t) => set(parseHex(t) ?? null)} />}
      />
    </Group>
  );
}

function HeaderButton({ icon, title, onClick, disabled }: { icon: IconName; title: string; onClick: () => void; disabled: boolean }) {
  return (
    <button type="button" className="dp-header-btn" title={title} aria-label={title} disabled={disabled} onClick={onClick}>
      <Icon name={icon} size={13} />
    </button>
  );
}

// ---------------------------------------------------------------------------
// Format/parse kolom
// ---------------------------------------------------------------------------

const num = (v: unknown) => (typeof v === 'number' ? formatNumber(v) : '');
const parseSize = (t: string) => parseNumber(t, { min: 0 });
const parsePositive = (t: string) => {
  const n = parseNumber(t);
  return n !== undefined && n > 0 ? n : undefined;
};
const hexText = (c: unknown) => splitHex(c)?.hex ?? '';
const pctText = (n: number) => String(Math.round(n * 100));
const alphaText = (c: unknown) => {
  const s = splitHex(c);
  return s ? pctText(s.alpha) : '';
};
/** Warna (literal atau resolve) → CSS swatch. */
const swatchCss = (c: unknown) => (typeof c === 'string' && splitHex(c) ? c : 'transparent');
const fillCss = (f: FillLike) => gradientLayerCss(f as never) ?? 'repeating-conic-gradient(#8080804d 0 25%, transparent 0 50%) 0 0 / 8px 8px';
const FILL_LABEL: Record<string, string> = { linear: 'Linear gradient', radial: 'Radial gradient', conic: 'Conic gradient', noise: 'Noise', mesh: 'Mesh gradient', image: 'Image' };

// ---------------------------------------------------------------------------
// Kelompok
// ---------------------------------------------------------------------------

/**
 * Grup Point mode edit titik path (desain J7AmQi/S8w37 "Group Point"): X/Y titik tunggal (px relatif kotak node), tipe
 * titik untuk semua titik terpilih, Delete point, Open path. Setiap aksi = satu commit lewat pathTools.tsx.
 */
function PointGroup({ edit, disabled }: { edit: PathEditPanel; disabled: boolean }) {
  const none = edit.selected === 0;
  const xy = (axis: 'x' | 'y') => (
    <Field
      label={axis.toUpperCase()}
      state={{ mixed: false, value: edit.point?.[axis], resolved: undefined }}
      format={num}
      parse={(t) => parseNumber(t)}
      placeholder={none ? '–' : edit.point ? undefined : 'Mixed'}
      disabled={disabled || !edit.point}
      onCommit={(v) => (axis === 'x' ? edit.setX(Number(v)) : edit.setY(Number(v)))}
    />
  );
  return (
    <Group title="Point">
      <div className="dp-row">
        {xy('x')}
        {xy('y')}
      </div>
      <Segmented<PointType>
        label="Point type"
        options={[
          { value: 'corner', label: 'Corner' },
          { value: 'smooth', label: 'Smooth' },
          { value: 'mirrored', label: 'Mirrored' },
        ]}
        active={(v) => edit.type === v}
        disabled={disabled || none}
        onPick={(t) => edit.setType(t)}
      />
      <div className="dp-row dp-point-actions">
        <button type="button" className="btn small" disabled={disabled || none} onClick={edit.remove}>
          <Icon name="trash" size={13} /> Delete point
        </button>
        <button type="button" className="btn small" disabled={disabled || !edit.canOpen} title={edit.canOpen ? undefined : 'Select one point with a segment after it'} onClick={edit.open}>
          <Icon name="scissors" size={13} /> Open path
        </button>
      </div>
    </Group>
  );
}

const SIZING_OPTIONS: { value: Sizing; label: string }[] = [
  { value: 'fixed', label: 'Fixed' },
  { value: 'hug', label: 'Hug' },
  { value: 'fill', label: 'Fill' },
];
const BOARD_HEIGHT_SIZING: { value: Sizing; label: string }[] = SIZING_OPTIONS.slice(0, 2);

type AlignCtl = NonNullable<DesignPanelProps['align']>;

/** Tombol ikon yang membuka `Menu` di bawah dirinya sendiri (chip sizing, sides stroke, blend, "+", overflow align). */
function MenuButton({ icon, title, items, disabled, className, label, closeOnPick = true }: { icon: IconName; title: string; items: () => Item[]; disabled: boolean; className?: string; label?: string; /** `false` = menu tetap terbuka setelah memilih (toggle multi-pilih seperti sides stroke). */ closeOnPick?: boolean }) {
  const [pos, setPos] = useState<{ x: number; y: number } | undefined>(undefined);
  return (
    <>
      <button
        type="button"
        className={className ?? 'dp-icon-btn boxed'}
        title={title}
        aria-label={title}
        aria-haspopup="menu"
        aria-expanded={pos !== undefined}
        disabled={disabled}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setPos({ x: r.left, y: r.bottom + 4 });
        }}
      >
        <Icon name={icon} size={13} />
        {label}
      </button>
      {pos && (
        <Menu
          x={pos.x}
          y={pos.y}
          items={items().map((it) => ({
            ...it,
            run: () => {
              if (closeOnPick) setPos(undefined);
              it.run();
            },
          }))}
          onClose={() => setPos(undefined)}
        />
      )}
    </>
  );
}

/** Chip sizing per sumbu di ujung field W/H (desain Position: "Fill ▾" dalam field) — menggantikan segmented Fixed/Hug/Fill. */
function SizingChip({ axis, mode, options, disabled, onPick }: { axis: Axis; mode: Sizing | undefined; options: readonly { value: Sizing; label: string }[]; disabled: boolean; onPick: (m: Sizing) => void }) {
  const [pos, setPos] = useState<{ x: number; y: number } | undefined>(undefined);
  const text = mode === undefined ? 'Mixed' : (options.find((o) => o.value === mode)?.label ?? 'Fixed');
  return (
    <>
      <button
        type="button"
        className="dp-chip"
        title={`${axis === 'width' ? 'Width' : 'Height'} sizing`}
        aria-label={`${axis === 'width' ? 'Width' : 'Height'} sizing: ${text}`}
        aria-haspopup="menu"
        aria-expanded={pos !== undefined}
        disabled={disabled}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setPos({ x: r.left, y: r.bottom + 4 });
        }}
      >
        {text}
        <Icon name="chevronDown" size={10} />
      </button>
      {pos && (
        <Menu
          x={pos.x}
          y={pos.y}
          items={options.map((o) => ({
            label: o.label,
            checked: mode === o.value,
            run: () => {
              setPos(undefined);
              onPick(o.value);
            },
          }))}
          onClose={() => setPos(undefined)}
        />
      )}
    </>
  );
}

/**
 * Bilah Align & distribute di atas bagian Position (desain badge 1): 6 align + 2 distribute. Di panel sempit
 * (< 280px, E5) dua tombol distribute disembunyikan CSS dan masuk menu "···" — menyusut, bukan scroll.
 */
function AlignBar({ align, disabled }: { align: AlignCtl; disabled: boolean }) {
  const [more, setMore] = useState<{ x: number; y: number } | undefined>(undefined);
  const btn = (a: EditAction, cls = '') => (
    <button key={a} type="button" className={`dp-icon-btn${cls}`} title={actionTitle(a)} aria-label={ACTION_META[a].label} disabled={disabled || !align.enabled[a]} onClick={() => align.run(a)}>
      <Icon name={ACTION_META[a].icon} size={15} />
    </button>
  );
  return (
    // Paritas Figma UI3: dua kelompok 3 tombol (horizontal | vertikal) di dua kolom field; distribute di menu "···".
    <div className="dp-row dp-align-bar">
      <div className="dp-align-group" role="group" aria-label="Align horizontally">
        {ALIGN_ACTIONS.slice(0, 3).map((a) => btn(a))}
      </div>
      <div className="dp-align-group" role="group" aria-label="Align vertically">
        {ALIGN_ACTIONS.slice(3).map((a) => btn(a))}
      </div>
      <button
        type="button"
        className="dp-icon-btn dp-align-more"
        title="More alignment actions"
        aria-label="More alignment actions"
        aria-haspopup="menu"
        aria-expanded={more !== undefined}
        disabled={disabled}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setMore({ x: r.left, y: r.bottom + 4 });
        }}
      >
        <Icon name="ellipsis" size={15} />
      </button>
      {more && (
        <Menu
          x={more.x}
          y={more.y}
          items={DISTRIBUTE_ACTIONS.map((a) => ({
            label: actionTitle(a),
            icon: ACTION_META[a].icon,
            disabled: !align.enabled[a],
            run: () => {
              setMore(undefined);
              align.run(a);
            },
          }))}
          onClose={() => setMore(undefined)}
        />
      )}
    </div>
  );
}

/**
 * Grid alignment 3×3 (desain Auto layout, E4): baris sel = posisi vertikal, kolom sel = posisi horizontal.
 * Sumbu utama flex mengikuti arah layout (column: justify = vertikal, align = horizontal — css.ts), jadi baris
 * sel memetakan justify dan kolom sel memetakan align; row/grid memetakan standar. Klik menulis kedua properti dalam satu commit; `stretch`
 * dan `space-between` tidak punya sel — space-between dipertahankan (hanya sumbu silang yang ditulis, spt Figma).
 */
function AlignGrid({ targets, ctx, layout }: { targets: DesignTarget[]; ctx: Ctx; layout: 'row' | 'column' | 'grid' | 'none' | undefined }) {
  const align = readField(targets, (n) => n.align ?? 'start');
  const justify = readField(targets, (n) => n.justify ?? 'start');
  const AXES = ['start', 'center', 'end'] as const;
  const col = layout === 'column';
  const value = (r: string, c: string) => (col ? { align: c, justify: r } : { align: r, justify: c });
  const on = (v: { align: string; justify: string }) => !align.mixed && !justify.mixed && align.value === v.align && justify.value === v.justify;
  return (
    <div className="dp-agrid" role="group" aria-label="Alignment">
      {AXES.map((r) =>
        AXES.map((c) => {
          const v = value(r, c);
          return (
            <button
              key={`${r}-${c}`}
              type="button"
              className={`dp-agrid-cell${on(v) ? ' active' : ''}`}
              aria-label={`Align ${v.align}, justify ${v.justify}`}
              aria-pressed={on(v)}
              disabled={ctx.disabled}
              onClick={() =>
                ctx.run(
                  (ts) => opsFor(ts, (t) => (t.stored.justify === 'space-between' ? { align: v.align } : v)),
                  'Change alignment',
                )
              }
            />
          );
        }),
      )}
    </div>
  );
}

/** Field W/H + chip sizing per sumbu di ujung kanan (desain: "W 1440 · Fill ▾"), menggantikan segmented Fixed/Hug/Fill. */
function DimField({ targets, ctx, axis }: { targets: DesignTarget[]; ctx: Ctx; axis: Axis }) {
  const board = targets.every((t) => t.type === 'board');
  const label = axis === 'width' ? 'W' : 'H';
  const state = readField(targets, (n) => n[axis]);
  const mode = readSizing(targets, axis);
  const measured = targets.length === 1 ? targets[0]!.measured?.[axis === 'width' ? 'w' : 'h'] : undefined;
  const numeric: FieldState = state.mixed || typeof state.value === 'number' || isTokenRef(state.value) ? state : { mixed: false, value: undefined, resolved: undefined };
  return (
    <Field
      label={label}
      state={numeric}
      format={num}
      parse={parseSize}
      placeholder={measured !== undefined ? formatNumber(measured) : mode === 'fill' ? 'Fill' : 'Hug'}
      disabled={ctx.disabled}
      scrub={{ step: 1, min: 0, base: measured }}
      token={{ spec: propSpec(axis, axis === 'width' ? 'Width' : 'Height'), ctx }}
      trailing={
        /* Board: hanya tinggi yang bisa Hug (v8, spec-board-hug-height); lebar board selalu angka, tanpa Fill. */
        (!board || axis === 'height') && (
          <SizingChip axis={axis} mode={mode} options={board ? BOARD_HEIGHT_SIZING : SIZING_OPTIONS} disabled={ctx.disabled} onPick={(m) => ctx.run((ts) => setSizing(ts, axis, m), `Change ${axis} sizing`)} />
        )
      }
      onCommit={(v) => ctx.run((ts) => setProp(ts, axis, Math.round(Number(v) * 100) / 100), `Change ${axis}`)}
    />
  );
}

/** Baris W/H dua kolom (desain Auto layout badge 2: W dan H satu baris sesudah baris arah). */
function DimRow({ targets, ctx }: { targets: DesignTarget[]; ctx: Ctx }) {
  return (
    <div className="dp-row">
      <DimField targets={targets} ctx={ctx} axis="width" />
      <DimField targets={targets} ctx={ctx} axis="height" />
    </div>
  );
}

function PositionGroup({ targets, ctx, bounds, align, dims }: { targets: DesignTarget[]; ctx: Ctx; bounds: [number, number, number, number] | undefined; align: AlignCtl | undefined; dims: boolean }) {
  const xyEditable = targets.every(canEditXY);
  const icon = targets.every((t) => t.type === 'icon');
  const xy = (axis: 'x' | 'y', i: 0 | 1) => {
    const state: FieldState = xyEditable
      ? readField(targets, (n) => n[axis] ?? 0)
      : { mixed: false, value: targets.length === 1 && bounds ? bounds[i] : undefined, resolved: undefined };
    return (
      <Field
        label={axis.toUpperCase()}
        state={state}
        format={num}
        parse={(t) => parseNumber(t)}
        placeholder="–"
        disabled={ctx.disabled || !xyEditable}
        title={xyEditable ? undefined : 'Position comes from the parent auto layout'}
        scrub={{ step: 1 }}
        onCommit={(v) => ctx.run((ts) => setProp(ts, axis, Math.round(Number(v))), `Change ${axis.toUpperCase()}`)}
      />
    );
  };
  return (
    <Group title="Position">
      {align && <AlignBar align={align} disabled={ctx.disabled} />}
      <div className="dp-row">
        {xy('x', 0)}
        {xy('y', 1)}
      </div>
      {/* Rotasi (paritas Figma): derajat searah jarum jam seperti CSS `rotate`, dinormalkan ke −180…180. Board tidak berotasi. */}
      {targets.every((t) => t.type !== 'board') && (
        <div className="dp-row">
          <Field
            label="Rotation"
            ariaLabel="Rotation"
            title="Rotation"
            className="dp-half"
            icon="rotateCcw"
            state={readField(targets, (n) => n.rotation ?? 0)}
            format={(v) => (typeof v === 'number' ? `${formatNumber(v)}°` : '')}
            parse={(t) => parseNumber(t.replace(/°/g, ''))}
            disabled={ctx.disabled}
            scrub={{ step: 1 }}
            onCommit={(v) => ctx.run((ts) => setProp(ts, 'rotation', normalizeDegrees(Number(v))), 'Change rotation')}
          />
        </div>
      )}
      {/* Tipe tanpa seksi Auto layout (board/teks/dll) tetap menyunting W/H di Position (desain badge 2). */}
      {!icon && dims && <DimRow targets={targets} ctx={ctx} />}
    </Group>
  );
}

function AutoLayoutGroup({ targets, ctx }: { targets: DesignTarget[]; ctx: Ctx }) {
  const dir = readField(targets, layoutOf);
  const layout = dir.mixed ? undefined : (dir.value as 'none' | 'row' | 'column' | 'grid');
  const grid = layout === 'grid';
  const on = layout === 'row' || layout === 'column' || grid;
  const wrap = readField(targets, (n) => n.wrap === true);
  const wrapOn = !wrap.mixed && wrap.value === true;
  const align = readField(targets, (n) => n.align ?? 'start');
  const stretched = !align.mixed && align.value === 'stretch';
  // Align non-stretch terakhir diingat (Figma): mematikan Stretch mengembalikan align itu, bukan selalu 'start'.
  const prevAlign = useRef<unknown>('start');
  useEffect(() => {
    if (!align.mixed && align.value !== 'stretch') prevAlign.current = align.value ?? 'start';
  }, [align.mixed, align.mixed ? undefined : align.value]);
  // Independent padding: tuple 4 sisi membuka mode ini otomatis (E4); toggle square-dashed di ujung baris Pad.
  const padRaw = readField(targets, (n) => n.padding);
  const pad4 = !padRaw.mixed && Array.isArray(padRaw.value) && (padRaw.value as unknown[]).length === 4;
  const [padInd, setPadInd] = useState(pad4);
  useEffect(() => {
    if (pad4) setPadInd(true);
  }, [pad4]);
  const axisGap = (key: 'columnGap' | 'rowGap', label: string, icon: IconName, hint?: string, gapDisabled?: boolean) => (
    <Field
      label={label}
      icon={icon}
      state={readField(targets, (n) => axisGapOf(n, key))}
      format={num}
      parse={parseSize}
      scrub={{ step: 1, min: 0 }}
      disabled={ctx.disabled || gapDisabled === true}
      {...(hint ? { hint } : {})}
      onCommit={(v) => ctx.run((ts) => setProp(ts, key, v), `Change ${label.toLowerCase()}`)}
      token={{ spec: propSpec(key, label, (n) => axisGapOf(n, key)), ctx }}
    />
  );
  // Padding per sumbu (Pad H/V); mode independent menampilkan 4 sisi T/R/B/L (tuple [t,r,b,l]).
  const padAxis = (axis: PadAxis, icon: IconName, label: string) => (
    <Field
      label={label}
      icon={icon}
      title={label}
      state={paddingAxisState(targets, axis)}
      format={num}
      parse={parseSize}
      scrub={{ step: 1, min: 0 }}
      disabled={ctx.disabled}
      onCommit={(v) => ctx.run((ts) => setPaddingAxis(ts, axis, v), 'Change padding')}
      token={{ spec: paddingAxisSpec(axis, label), ctx }}
    />
  );
  const PAD_EDGES: { label: string; aria: string }[] = [
    { label: 'T', aria: 'Top padding' },
    { label: 'R', aria: 'Right padding' },
    { label: 'B', aria: 'Bottom padding' },
    { label: 'L', aria: 'Left padding' },
  ];
  const justify = <SelectField label="Justify" state={readField(targets, (n) => n.justify ?? 'start')} options={JUSTIFY_OPTIONS} disabled={ctx.disabled} onPick={(v) => ctx.run((ts) => setProp(ts, 'justify', v), 'Change justify')} />;
  const padToggle = (
    <button
      type="button"
      className={`dp-icon-btn boxed${padInd ? ' active' : ''}`}
      title="Independent padding"
      aria-label="Independent padding"
      aria-pressed={padInd}
      disabled={ctx.disabled}
      onClick={() => setPadInd((p) => !p)}
    >
      <Icon name="squareDashed" size={13} />
    </button>
  );
  // Mode independent mengganti baris H/V di tempat dengan grid 2×2 (desain E4); toggle tetap di ujung baris.
  const padRow = padInd ? (
    <div className="dp-row">
      <div className="dp-pad4">
        {PAD_EDGES.map((e, i) => (
          <Field key={e.aria} label={e.label} ariaLabel={e.aria} title={e.aria} state={readField(targets, (n) => paddingEdgeOf(n, i))} format={num} parse={parseSize} scrub={{ step: 1, min: 0 }} disabled={ctx.disabled} onCommit={(v) => ctx.run((ts) => setPaddingEdge(ts, i, v), 'Change padding')} token={{ spec: paddingEdgeSpec(i, e.aria), ctx }} />
        ))}
      </div>
      {padToggle}
    </div>
  ) : (
    <div className="dp-row">
      {padAxis('h', 'moveHorizontal', 'Horizontal padding')}
      {padAxis('v', 'moveVertical', 'Vertical padding')}
      {padToggle}
    </div>
  );
  return (
    <Group
      title="Auto layout"
      action={
        on ? (
          <HeaderButton icon="minus" title="Remove auto layout" disabled={ctx.disabled} onClick={() => ctx.run((ts) => setLayout(ts, null), 'Remove auto layout')} />
        ) : (
          <HeaderButton icon="plus" title="Add auto layout" disabled={ctx.disabled} onClick={() => ctx.run((ts) => setLayout(ts, 'column'), 'Add auto layout')} />
        )
      }
    >
      {/* Arah (desain badge 2): 3 ikon — vertical/horizontal/grid; keluar dari auto layout lewat "−" di header. */}
      <div className="dp-row">
        <Segmented<'row' | 'column' | 'grid'>
          label="Direction"
          className="dp-grow"
          options={[
            { value: 'column', icon: 'arrowDown', title: 'Vertical' },
            { value: 'row', icon: 'arrowRight', title: 'Horizontal' },
            { value: 'grid', icon: 'layoutGrid', title: 'Grid' },
          ]}
          value={layout === 'none' ? undefined : layout}
          disabled={ctx.disabled}
          onPick={(v) => ctx.run((ts) => (v === 'grid' ? enterGrid(ts) : setLayout(ts, v)), 'Change layout direction')}
        />
        {/* Wrap (v9): toggle terpisah, hanya flex. Stretch = align stretch container (desain badge 2). */}
        {!grid && (on || dir.mixed) && (
          <button
            type="button"
            className={`dp-icon-btn boxed${wrapOn ? ' active' : ''}`}
            title="Wrap"
            aria-label="Wrap"
            aria-pressed={wrapOn}
            disabled={ctx.disabled}
            onClick={() => ctx.run((ts) => setProp(ts, 'wrap', wrapOn ? null : true), 'Change wrap')}
          >
            <Icon name="wrapText" size={13} />
          </button>
        )}
      </div>
      {/* W/H (desain badge 2): dua kolom di dalam seksi Auto layout, sesudah baris arah — selalu tampil untuk frame. */}
      <DimRow targets={targets} ctx={ctx} />
      {(on || dir.mixed) && (
        <div className="dp-row dp-auto-grid">
          <AlignGrid targets={targets} ctx={ctx} layout={layout} />
          <div className="dp-col">
            {grid ? axisGap('columnGap', 'Column gap', 'betweenHorizontalStart') : <Field label="Gap" icon={layout === 'row' ? 'betweenHorizontalStart' : 'betweenVerticalStart'} state={readField(targets, (n) => n.gap ?? 0)} format={num} parse={(t) => parseNumber(t)} scrub={{ step: 1 }} disabled={ctx.disabled} onCommit={(v) => ctx.run((ts) => setProp(ts, 'gap', v), 'Change gap')} token={{ spec: propSpec('gap', 'Gap', (n) => n.gap ?? 0), ctx }} />}
            {axisGap('rowGap', 'Row gap', 'betweenVerticalStart', !grid && !wrapOn ? 'wrap only' : undefined, !grid && !wrapOn)}
            {justify}
          </div>
          {/* Kolom ikon baris alignment (posisi ikon pengaturan lanjutan Figma): Stretch. */}
          {on && (
            <button
              type="button"
              className={`dp-icon-btn boxed${stretched ? ' active' : ''}`}
              title="Stretch"
              aria-label="Stretch"
              aria-pressed={stretched}
              disabled={ctx.disabled}
              onClick={() => ctx.run((ts) => setProp(ts, 'align', stretched ? prevAlign.current : 'stretch'), 'Change align')}
            >
              <Icon name="stretchVertical" size={13} />
            </button>
          )}
        </div>
      )}
      {/* Editor track per sumbu (spec-design-batch item 2, desain T1eNQ8/e1lVR) menggantikan kolom jumlah Columns/Rows. */}
      {grid && (
        <div className="grid-tracks-wrap">
          <GridTrackList axis="gridTemplateColumns" targets={targets} disabled={ctx.disabled} run={ctx.run} />
          <GridTrackList axis="gridTemplateRows" targets={targets} disabled={ctx.disabled} run={ctx.run} />
        </div>
      )}
      {(on || dir.mixed) && padRow}
    </Group>
  );
}

/** Paint row warna tunggal (warna teks/ikon/stroke/shadow): swatch picker, hex, alpha. */
function ColorRow({
  state,
  onColor,
  disabled,
  onRemove,
  removeTitle,
  value,
  placeholder,
  token,
}: {
  /** Slot token warna (story 4): ref = pill + Detach (opacity disembunyikan), literal = tombol token. */
  token?: { spec: TokenSpec; ctx: Ctx } | undefined;
  state: FieldState;
  /** Warna baru lengkap `#RRGGBB[AA]` (alpha lama sudah dipertahankan pemanggil bila perlu). */
  onColor: (next: { hex?: string; alpha?: number }) => void;
  disabled: boolean;
  onRemove?: (() => void) | undefined;
  removeTitle?: string;
  value?: ReactNode;
  placeholder?: string;
}) {
  const resolved = state.mixed ? undefined : state.resolved;
  const ref = token && refAt(state) !== undefined;
  return (
    <PaintRow
      disabled={disabled}
      onRemove={onRemove}
      {...(removeTitle ? { removeTitle } : {})}
      swatch={<Swatch background={swatchCss(resolved)} disabled={disabled} title="Pick color" pick={(hex) => onColor({ hex })} />}
      value={value ?? <ColorValue label="Hex color" stored={state.mixed ? undefined : state.value} resolved={resolved} mixed={state.mixed} placeholder={placeholder} disabled={disabled} onHex={(hex) => onColor({ hex })} token={token} />}
      extra={token && !ref ? <TokenButton spec={token.spec} ctx={token.ctx} disabled={disabled} /> : undefined}
      opacity={ref ? undefined : <InlineInput label="Opacity" className="dp-opacity" value={state.mixed ? '' : alphaText(resolved)} disabled={disabled || state.mixed || !splitHex(resolved)} onCommit={(t) => { const a = parsePercent(t); if (a !== undefined) onColor({ alpha: a }); }} />}
    />
  );
}

function TypographyGroup({ targets, ctx, fonts, doc }: { targets: DesignTarget[]; ctx: Ctx; fonts: FontFamily[]; doc: LakarDocument }) {
  const family = readField(targets, (n) => n.family ?? 'Inter');
  const famName = !family.mixed && typeof family.resolved === 'string' ? family.resolved : undefined;
  const famEntry = fonts.find((f) => f.family.toLowerCase() === famName?.toLowerCase());
  // The file's own fonts (v26) come first and win over an installed font with the same name.
  const own = Object.keys(doc.fonts ?? {});
  const isOwn = (name: string) => fileFont(doc.fonts, name) !== undefined;
  const installed = fonts.filter((f) => !isOwn(f.family)).map((f) => [f.family, f.family] as const);
  const familyOptions = own.length ? [{ section: 'From this file' }, ...own.map((f) => [f, f] as const), { section: 'Installed' }, ...installed] : installed;
  const ownFont = fileFont(doc.fonts, famName)?.[1];
  const ownWeights = ownFont && fileFontWeights(ownFont);
  const range = ownWeights && 'range' in ownWeights ? ownWeights.range : undefined;
  const weights = ownWeights && 'list' in ownWeights ? ownWeights.list : famEntry?.weights.length ? famEntry.weights : ALL_WEIGHTS;
  const weightOptions = weights.map((w) => [String(w), `${WEIGHT_NAMES[w] ?? w}`] as const);
  const weight = readField(targets, (n) => n.weight ?? 400);
  const weightState: FieldState = weight.mixed || isTokenRef(weight.value) ? weight : { mixed: false, value: String(weight.value), resolved: weight.resolved };
  const align = readField(targets, (n) => n.align ?? 'left');
  const color = readField(targets, (n) => n.color);
  const highlight = readField(targets, highlightOf);
  const painted = targets.every((t) => Array.isArray(t.stored.fills) && t.stored.fills.length > 0);
  const weightSpec = { spec: propSpec('weight', 'Font weight', (n) => n.weight ?? 400), ctx };
  return (
    <Group title="Typography">
      <div className="dp-row">
        <SelectField ariaLabel="Font family" state={family} options={familyOptions} className="dp-grow" disabled={ctx.disabled} onPick={(v) => ctx.run((ts) => setProp(ts, 'family', v), 'Change font family')} token={{ spec: propSpec('family', 'Font family', (n) => n.family ?? 'Inter'), ctx }} />
        {own.length > 0 && (
          <MenuButton
            icon="ellipsis"
            title="Fonts in this file"
            disabled={ctx.disabled}
            items={() => own.map((name) => ({ label: `Remove ${name}`, icon: 'trash' as const, run: () => ctx.run(() => removeFontOps(doc, name, fonts), 'Remove font') }))}
          />
        )}
      </div>
      {ownFont?.license === 'check' && (
        <span className="dp-tag" title={licenseTip(ownFont)}>
          Check license
        </span>
      )}
      <div className="dp-row">
        {range ? (
          <Field className="dp-grow" label="Weight" title={`Any number from ${range[0]} to ${range[1]}`} state={weight} format={num} parse={(t) => parseNumber(t, { int: true, min: range[0], max: range[1] })} scrub={{ step: 1, min: range[0], max: range[1] }} disabled={ctx.disabled} onCommit={(v) => ctx.run((ts) => setProp(ts, 'weight', Math.round(Number(v))), 'Change font weight')} token={weightSpec} />
        ) : (
          <SelectField ariaLabel="Font weight" state={weightState} options={weightOptions} className="dp-grow" disabled={ctx.disabled} onPick={(v) => ctx.run((ts) => setProp(ts, 'weight', Number(v)), 'Change font weight')} token={weightSpec} />
        )}
        <Field className="dp-w96" label="Size" state={readField(targets, (n) => n.size)} format={num} parse={parsePositive} scrub={{ step: 1, min: 1 }} disabled={ctx.disabled} onCommit={(v) => ctx.run((ts) => setProp(ts, 'size', v), 'Change font size')} token={{ spec: propSpec('size', 'Font size'), ctx }} />
      </div>
      <div className="dp-row">
        <Field label="Line height" state={readField(targets, (n) => n.lineHeight)} format={num} parse={parsePositive} placeholder="Auto" scrub={{ step: 1, min: 1 }} disabled={ctx.disabled} onCommit={(v) => ctx.run((ts) => setProp(ts, 'lineHeight', v), 'Change line height')} token={{ spec: propSpec('lineHeight', 'Line height'), ctx }} />
        <Field
          label="Letter spacing"
          title="Letter spacing as a fraction of the font size (em)"
          state={readField(targets, (n) => n.letterSpacing ?? 0)}
          format={num}
          parse={(t) => parseNumber(t)}
          scrub={{ step: 0.01 }}
          disabled={ctx.disabled}
          onCommit={(v) => ctx.run((ts) => setProp(ts, 'letterSpacing', v), 'Change letter spacing')}
          token={{ spec: propSpec('letterSpacing', 'Letter spacing', (n) => n.letterSpacing ?? 0), ctx }}
        />
      </div>
      <div className="dp-row">
        <Segmented<'left' | 'center' | 'right' | 'justify'>
          label="Text align"
          className="dp-grow"
          options={[
            { value: 'left', icon: 'textAlignStart', title: 'Align left' },
            { value: 'center', icon: 'textAlignCenter', title: 'Align center' },
            { value: 'right', icon: 'textAlignEnd', title: 'Align right' },
            { value: 'justify', icon: 'textAlignJustify', title: 'Justify' },
          ]}
          value={align.mixed ? undefined : (align.value as 'left')}
          disabled={ctx.disabled}
          onPick={(v) => ctx.run((ts) => setProp(ts, 'align', v), 'Change text align')}
        />
      </div>
      <div className="dp-row">
        <Field label="Max lines" state={readField(targets, (n) => n.maxLines)} format={num} parse={parseMaxLines} placeholder="None" scrub={{ step: 1, min: 1, max: 1000 }} disabled={ctx.disabled} onCommit={(v) => ctx.run((ts) => setProp(ts, 'maxLines', v === null ? null : Math.round(Number(v))), 'Change max lines')} />
        <SelectField
          ariaLabel="Line breaks"
          state={readField(targets, (n) => n.wrapStyle ?? 'normal')}
          options={[
            ['normal', 'Normal'],
            ['balance', 'Balance'],
            ['pretty', 'Pretty'],
          ]}
          disabled={ctx.disabled}
          onPick={(v) => ctx.run((ts) => setProp(ts, 'wrapStyle', v === 'normal' ? null : v), 'Change line breaks')}
        />
      </div>
      {targets.some((t) => t.stored.indent) && (
        <div className="dp-row">
          <Field label="First line" state={readField(targets, (n) => n.indent ?? 0)} format={num} parse={(t) => parseNumber(t)} placeholder="0" scrub={{ step: 1 }} disabled={ctx.disabled} onCommit={(v) => ctx.run((ts) => setProp(ts, 'indent', Number(v) || null), 'Change first line indent')} />
        </div>
      )}
      {/* With a fill (gradient text) the letters no longer use this color. */}
      {!painted && (
        <ColorRow
          state={color}
          token={{ spec: propSpec('color', 'Color'), ctx }}
          placeholder="Default"
          disabled={ctx.disabled}
          onColor={(c) => {
            const next = changeColor(color.mixed ? undefined : color.resolved, c);
            if (next) ctx.run((ts) => setProp(ts, 'color', next), 'Change text color');
          }}
        />
      )}
      <div className="dp-labeled">
        <span className="dp-row-label">Highlight</span>
        <ColorRow
          state={highlight}
          placeholder="None"
          disabled={ctx.disabled}
          onRemove={highlight.mixed || highlight.value !== undefined ? () => ctx.run((ts) => setHighlight(ts, null), 'Remove highlight') : undefined}
          removeTitle="Remove highlight"
          onColor={(c) => {
            const next = changeColor(highlight.mixed ? undefined : highlight.resolved, c);
            if (next) ctx.run((ts) => setHighlight(ts, next), 'Change highlight');
          }}
        />
      </div>
    </Group>
  );
}

function IconGroup({ targets, ctx, doc, onCommit }: { targets: DesignTarget[]; ctx: Ctx; doc: LakarDocument | undefined; onCommit: (ops: DocOp[], description: string) => Promise<boolean> }) {
  const color = readField(targets, (n) => n.color);
  const [picking, setPicking] = useState(false);
  const which = readField(targets, (n) => `${String(n.lib)}/${String(n.icon)}`);
  const { lib, icon } = (targets[0]?.stored ?? {}) as { lib?: string; icon?: string };
  const own = !which.mixed && isCustomIcon(lib) && icon ? doc?.icons?.[icon] : undefined;
  const name = which.mixed ? 'Mixed' : (icon ?? '');
  return (
    <Group title="Icon">
      {doc && (
        <button type="button" className="dp-icon-pick" title="Change icon" aria-label={`Change icon, currently ${name}`} aria-haspopup="dialog" disabled={ctx.disabled} onClick={() => setPicking(true)}>
          {own ? <CustomIconImage icon={own} size={16} /> : !which.mixed && lib && icon && !isCustomIcon(lib) ? <img src={iconPreviewUrl(lib, icon)} alt="" width={16} height={16} /> : <Icon name="shapes" size={14} />}
          <span>{name}</span>
          <Icon name="chevronDown" size={12} />
        </button>
      )}
      {picking && doc && (
        <IconPicker
          title="Change icon"
          doc={doc}
          editable={!ctx.disabled}
          onCommit={onCommit}
          onClose={() => setPicking(false)}
          onPick={(next) => {
            setPicking(false);
            ctx.run((ts) => changeIcon(ts, next), 'Change icon');
          }}
        />
      )}
      <div className="dp-row">
        <Field className="dp-half" label="Size" state={readField(targets, (n) => n.size)} format={num} parse={parsePositive} scrub={{ step: 1, min: 1 }} disabled={ctx.disabled} onCommit={(v) => ctx.run((ts) => setProp(ts, 'size', v), 'Change icon size')} token={{ spec: propSpec('size', 'Icon size'), ctx }} />
      </div>
      <ColorRow
        state={color}
        token={{ spec: propSpec('color', 'Color'), ctx }}
        placeholder="Default"
        disabled={ctx.disabled}
        onColor={(c) => {
          const next = changeColor(color.mixed ? undefined : color.resolved, c);
          if (next) ctx.run((ts) => setProp(ts, 'color', next), 'Change icon color');
        }}
      />
      {keepsOwnColors(own) && <p className="dp-note">This icon keeps the colors of its SVG.</p>}
    </Group>
  );
}

/** Editor sebaris fill (klik swatch): jenis Solid/Linear/Radial, sudut, stop. */
/**
 * Editor paint di panel mengambang (paritas Figma): tab Solid/Linear/Radial; solid = color picker langsung; gradien =
 * sudut + daftar stop (klik untuk memilih) dan color picker untuk stop terpilih. Warna di-commit tiap gerakan selesai.
 */
function FillEditor({ index, fill, resolved, ctx, mask }: { index: number; fill: FillLike; resolved: FillLike; ctx: Ctx; /** Edits the mask of the layer instead of fill `index`. */ mask?: boolean }) {
  const kind = fill.type === 'solid' || fill.type === 'linear' || fill.type === 'radial' ? (fill.type as PaintKind) : undefined;
  const stops = Array.isArray(fill.stops) ? (fill.stops as Raw[]) : [];
  const rStops = Array.isArray(resolved.stops) ? (resolved.stops as Raw[]) : stops;
  const [stop, setStop] = useState(0);
  const sel = Math.min(stop, Math.max(0, stops.length - 1));
  const edit = (fn: (f: FillLike, r: FillLike) => FillLike | undefined, label: string) => ctx.run((ts) => (mask ? editMask(ts, fn) : editFill(ts, index, fn)), mask ? 'Change mask' : label);
  const hexOf = (c: unknown) => (typeof c === 'string' && /^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(c) ? c : undefined);
  return (
    <>
      {kind && (
        <Segmented<PaintKind>
          label="Fill type"
          className="paint-types"
          options={[
            ...(mask ? [] : [{ value: 'solid' as const, icon: 'paintSolid' as const, title: 'Solid' }]),
            { value: 'linear', icon: 'paintLinear', title: 'Linear' },
            { value: 'radial', icon: 'paintRadial', title: 'Radial' },
          ]}
          value={kind}
          disabled={ctx.disabled || !kind}
          onPick={(k) => edit((f, r) => convertFill(f, r, k), 'Change fill type')}
        />
      )}
      {fill.type === 'solid' && <ColorPickerBody key={`solid-${index}`} value={hexOf(resolved.color)} onChange={(hex) => edit((f, r) => solidColor(f, r, hex), 'Change fill')} />}
      {(fill.type === 'linear' || fill.type === 'conic') && (
        <div className="dp-row paint-angle">
          <Field
            label="Angle"
            state={{ mixed: false, value: fill.angle ?? 0, resolved: fill.angle ?? 0 }}
            format={num}
            parse={(t) => parseNumber(t.replace(/°$/, ''))}
            scrub={{ step: 1 }}
            disabled={ctx.disabled}
            onCommit={(v) => edit((f) => ({ ...f, angle: v }), 'Change gradient angle')}
          />
        </div>
      )}
      {stops.length > 0 && (
        <div className="paint-stops">
          {stops.map((s, k) => (
            <div key={k} className={`paint-stop${k === sel ? ' selected' : ''}`}>
              <PaintRow
                disabled={ctx.disabled}
                swatch={<Swatch background={swatchCss(rStops[k]?.color)} title={`Edit stop ${k + 1}`} disabled={ctx.disabled} onClick={() => setStop(k)} />}
                value={<ColorValue label="Stop color" stored={s.color} resolved={rStops[k]?.color} disabled={ctx.disabled} onHex={(hex) => edit((f, r) => editStop(f, r, k, { hex }), 'Change gradient stop')} token={mask ? undefined : { spec: stopColorSpec(index, k), ctx }} />}
                opacity={
                  <InlineInput
                    label="Stop position"
                    className="dp-opacity"
                    value={typeof s.offset === 'number' ? pctText(s.offset) : ''}
                    disabled={ctx.disabled}
                    onCommit={(t) => {
                      const n = parseNumber(t.replace(/%$/, ''));
                      if (n !== undefined) edit((f, r) => editStop(f, r, k, { offset: n / 100 }), 'Change gradient stop');
                    }}
                  />
                }
              />
            </div>
          ))}
        </div>
      )}
      {stops.length > 0 && <ColorPickerBody key={`stop-${index}-${sel}`} value={hexOf(rStops[sel]?.color)} onChange={(hex) => edit((f, r) => editStop(f, r, sel, { hex }), 'Change gradient stop')} />}
      {fill.type !== 'solid' && <PlacementFields fill={fill} disabled={ctx.disabled} onEdit={(change, label) => edit((f) => editPlacement(f, change), label)} />}
    </>
  );
}

/** Size, position and repeat of a gradient or image fill (v26). Empty fields use the default. */
function PlacementFields({ fill, disabled, onEdit }: { fill: FillLike; disabled: boolean; onEdit: (change: Parameters<typeof editPlacement>[1], label: string) => void }) {
  const p = (fill.placement ?? {}) as { size?: unknown[]; position?: unknown[]; repeat?: unknown };
  const field = (key: 'size' | 'position', i: 0 | 1, label: string) => (
    <Field
      label={label}
      ariaLabel={`Fill ${key === 'size' ? (i ? 'height' : 'width') : label}`}
      title="Pixels, or a percentage such as 50%"
      state={{ mixed: false, value: p[key]?.[i], resolved: p[key]?.[i] }}
      format={formatBoxLength}
      parse={(t) => parseBoxLength(t, key === 'size')}
      placeholder={key === 'size' ? 'Auto' : formatBoxLength(defaultPosition(fill))}
      disabled={disabled}
      onCommit={(v) => onEdit({ [key]: [i, v] }, key === 'size' ? 'Change fill size' : 'Change fill position')}
    />
  );
  return (
    <div className="paint-place">
      <div className="dp-row">
        {field('size', 0, 'W')}
        {field('size', 1, 'H')}
      </div>
      <div className="dp-row">
        {field('position', 0, 'X')}
        {field('position', 1, 'Y')}
      </div>
      <SelectField
        label="Repeat"
        state={{ mixed: false, value: p.repeat ?? 'default', resolved: p.repeat ?? 'default' }}
        options={[
          ['default', 'Default'],
          ['none', 'None'],
          ['both', 'Both ways'],
          ['x', 'Across'],
          ['y', 'Down'],
        ]}
        disabled={disabled}
        onPick={(v) => onEdit({ repeat: v === 'default' ? null : v }, 'Change fill repeat')}
      />
    </div>
  );
}

function FillGroup({ targets, ctx }: { targets: DesignTarget[]; ctx: Ctx }) {
  const all = readField(targets, (n) => n.fills);
  const [open, setOpen] = useState<{ index: number; el: HTMLElement } | undefined>(undefined);
  const [drag, setDrag] = useState<{ from: number; over?: number } | undefined>(undefined);
  // Text without fills uses its color; the first fill turns it into gradient text.
  const text = targets.every((t) => t.type === 'text');
  const add = <HeaderButton icon="plus" title={text ? 'Add gradient fill' : 'Add fill'} disabled={ctx.disabled} onClick={() => ctx.run((ts) => (text ? addTextFill(ts) : addFill(ts)), 'Add fill')} />;
  if (all.mixed) {
    return (
      <Group title="Fill" action={add}>
        {/* Baris "Mixed fills" (E2): swatch stripe + input hex (placeholder "Mixed fills"); satu warna meng-unify semua. */}
        <PaintRow
          disabled={ctx.disabled}
          onRemove={() => ctx.run((ts) => setAllFills(ts, null), 'Remove fills')}
          removeTitle="Remove fills"
          swatch={
            <Swatch
              background=""
              mixed
              title="Pick color"
              disabled={ctx.disabled}
              pick={(hex) => {
                const next = changeColor(undefined, { hex });
                if (next) ctx.run((ts) => setAllFills(ts, [{ type: 'solid', color: next }]), 'Change fill');
              }}
            />
          }
          value={
            <InlineInput
              label="Hex color"
              value=""
              placeholder="Mixed fills"
              disabled={ctx.disabled}
              onCommit={(t) => {
                const next = parseHex(t) && changeColor(undefined, { hex: t });
                if (next) ctx.run((ts) => setAllFills(ts, [{ type: 'solid', color: next }]), 'Change fill');
              }}
            />
          }
        />
      </Group>
    );
  }
  const rows = fillRows(targets[0]!);
  return (
    <Group title="Fill" action={add} empty={rows.length === 0}>
      {rows.map(({ index, fill, resolved }) => {
        const dragProps: DragProps = {
          over: drag?.over === index && drag.from !== index,
          onDragStart: (e) => {
            e.dataTransfer.effectAllowed = 'move';
            e.dataTransfer.setData('text/plain', String(index));
            setDrag({ from: index });
          },
          onDragOver: (e) => {
            if (!drag) return;
            e.preventDefault();
            if (drag.over !== index) setDrag({ ...drag, over: index });
          },
          onDragLeave: () => drag && setDrag({ from: drag.from }),
          onDrop: (e) => {
            e.preventDefault();
            if (drag && drag.from !== index) {
              setOpen(undefined);
              ctx.run((ts) => moveFill(ts, drag.from, index), 'Reorder fills');
            }
            setDrag(undefined);
          },
          onDragEnd: () => setDrag(undefined),
        };
        const remove = () => {
          setOpen(undefined);
          ctx.run((ts) => removeFill(ts, index), 'Remove fill');
        };
        const toggle = (el: HTMLElement) => setOpen((o) => (o?.index === index ? undefined : { index, el }));
        const isSolid = fill.type === 'solid';
        const editable = ['solid', 'linear', 'radial', 'conic', 'image'].includes(String(fill.type));
        const label =
          fill.type === 'image' ? `Image · ${String(fill.fit ?? '')}` : FILL_LABEL[String(fill.type)] ?? String(fill.type);
        return (
          <div key={index} className="dp-fill">
            <PaintRow
              drag={dragProps}
              grip
              disabled={ctx.disabled}
              onRemove={remove}
              removeTitle="Remove fill"
              swatch={<Swatch background={isSolid ? swatchCss(resolved.color) : fillCss(resolved)} title={editable ? 'Edit fill' : label} disabled={!editable} onClick={toggle} />}
              value={
                isSolid ? (
                  <ColorValue label="Hex color" stored={fill.color} resolved={resolved.color} disabled={ctx.disabled} onHex={(hex) => ctx.run((ts) => editFill(ts, index, (f, r) => solidColor(f, r, hex)), 'Change fill')} token={{ spec: fillColorSpec(index), ctx }} />
                ) : (
                  <span className="dp-muted">{label}</span>
                )
              }
              extra={isSolid && !isTokenRef(fill.color) ? <TokenButton spec={fillColorSpec(index)} ctx={ctx} /> : undefined}
              opacity={
                isSolid && isTokenRef(fill.color) ? undefined : isSolid ? (
                  <InlineInput
                    label="Fill opacity"
                    className="dp-opacity"
                    value={alphaText(resolved.color)}
                    disabled={ctx.disabled}
                    onCommit={(t) => {
                      const a = parsePercent(t);
                      if (a !== undefined) ctx.run((ts) => editFill(ts, index, (f, r) => solidAlpha(f, r, a)), 'Change fill opacity');
                    }}
                  />
                ) : (
                  <span className="dp-muted">100</span>
                )
              }
            />
            {open?.index === index && editable && (
              <FloatingPanel anchor={open.el} label="Fill" onClose={() => setOpen(undefined)}>
                <FillEditor index={index} fill={fill} resolved={resolved} ctx={ctx} />
              </FloatingPanel>
            )}
          </div>
        );
      })}
      {rows.length > 0 && isVectorSelection(targets) && (
        <SelectField
          label="Fill rule"
          state={readField(targets, (n) => vectorValue(n, 'fillRule'))}
          options={[
            ['nonzero', 'Nonzero'],
            ['evenodd', 'Evenodd'],
          ]}
          disabled={ctx.disabled}
          onPick={(v) => ctx.run((ts) => setVector(ts, 'fillRule', v), 'Change fill rule')}
        />
      )}
    </Group>
  );
}

/**
 * Bagian Stroke (desain badge 5): baris paint, lalu satu baris — select posisi (Inside/Center/Outside, menggantikan
 * segmented), field lebar, sides sebagai tombol menu (non-vektor; disabled pada path, E3), dan tombol settings yang
 * membuka blok lanjutan Cap/Join/Dash/Miter (hanya path). Settings disabled pada non-vektor.
 */
function StrokeGroup({ targets, ctx }: { targets: DesignTarget[]; ctx: Ctx }) {
  const has = targets.every((t) => t.stored.stroke !== undefined);
  const any = targets.some((t) => t.stored.stroke !== undefined);
  const color = readField(targets, (n) => (n.stroke as Raw | undefined)?.color);
  const width = readField(targets, (n) => (n.stroke as Raw | undefined)?.width);
  const align = readField(targets, (n) => (n.stroke as Raw | undefined)?.align);
  const sides = readField(targets, (n) => strokeSides(n.stroke));
  const vector = isVectorSelection(targets);
  // Blok lanjutan (E3) terbuka sendiri bila salah satu nilai bukan default — sama seperti padding/radius tuple.
  const advNonDefault = targets.some(
    (t) =>
      vectorValue(t.stored, 'strokeLinecap') !== VECTOR_DEFAULTS.strokeLinecap ||
      vectorValue(t.stored, 'strokeLinejoin') !== VECTOR_DEFAULTS.strokeLinejoin ||
      vectorValue(t.stored, 'strokeMiterlimit') !== VECTOR_DEFAULTS.strokeMiterlimit ||
      (Array.isArray(t.stored.strokeDasharray) && t.stored.strokeDasharray.length > 0),
  );
  const [adv, setAdv] = useState(advNonDefault);
  useEffect(() => {
    if (advNonDefault) setAdv(true);
  }, [advNonDefault]);
  const sideActive = (s: Side) => !sides.mixed && (sides.value as Side[]).includes(s);
  return (
    <Group
      title="Stroke"
      empty={!any}
      action={!has && <HeaderButton icon="plus" title="Add stroke" disabled={ctx.disabled} onClick={() => ctx.run((ts) => addStroke(ts), 'Add stroke')} />}
    >
      {any && (
        <>
          <ColorRow
            state={color}
            token={{ spec: strokeSpec('color', 'Stroke color'), ctx }}
            disabled={ctx.disabled || !has}
            onRemove={() => ctx.run((ts) => removeStroke(ts), 'Remove stroke')}
            removeTitle="Remove stroke"
            onColor={(c) => {
              const hex = c.hex;
              if (hex !== undefined) return ctx.run((ts) => strokeColor(ts, hex), 'Change stroke color');
              const next = changeColor(color.mixed ? undefined : color.resolved, c);
              if (next) ctx.run((ts) => setStroke(ts, { color: next }), 'Change stroke opacity');
            }}
          />
          <div className="dp-row">
            <SelectField
              ariaLabel="Stroke position"
              className="dp-grow"
              state={align}
              options={[
                ['inside', 'Inside'],
                ['center', 'Center'],
                ['outside', 'Outside'],
              ]}
              disabled={ctx.disabled || !has}
              onPick={(v) => ctx.run((ts) => setStroke(ts, { align: v }), 'Change stroke align')}
            />
            <Field className="dp-w64" label="Stroke weight" icon="minus" title="Stroke weight" state={width} format={num} parse={parseSize} scrub={{ step: 1, min: 0 }} disabled={ctx.disabled || !has} onCommit={(v) => ctx.run((ts) => setStroke(ts, { width: v }), 'Change stroke width')} token={{ spec: strokeSpec('width', 'Stroke weight'), ctx }} />
            {/* Sides adalah multi-pilih: menu tetap terbuka sesudah memilih agar beberapa sisi bisa digabung. */}
            <MenuButton
              icon="square"
              title="Stroke sides"
              closeOnPick={false}
              disabled={ctx.disabled || !has || vector}
              items={() =>
                SIDES.map((s) => ({
                  label: `${s[0]!.toUpperCase()}${s.slice(1)}`,
                  icon: `panel${s[0]!.toUpperCase()}${s.slice(1)}` as IconName,
                  checked: sideActive(s) ? true : undefined,
                  run: () => ctx.run((ts) => toggleSide(ts, s), 'Change stroke sides'),
                }))
              }
            />
            {/* Settings hanya untuk path (E3): disembunyikan pada non-vektor, bukan disabled permanen. */}
            {vector && (
              <button
                type="button"
                className={`dp-icon-btn boxed${adv ? ' active' : ''}`}
                title="Stroke settings"
                aria-label="Stroke settings"
                aria-expanded={adv}
                disabled={ctx.disabled || !has}
                onClick={() => setAdv((a) => !a)}
              >
                <Icon name="settings2" size={13} />
              </button>
            )}
          </div>
          {!vector && (
            <SelectField
              label="Style"
              state={readField(targets, (n) => (n.stroke as Raw | undefined)?.style ?? 'solid')}
              options={[
                ['solid', 'Solid'],
                ['dashed', 'Dashed'],
                ['dotted', 'Dotted'],
              ]}
              disabled={ctx.disabled || !has}
              onPick={(v) => ctx.run((ts) => setStrokeStyle(ts, v), 'Change stroke style')}
            />
          )}
          {vector && adv && <StrokeAdvanced targets={targets} ctx={ctx} disabled={ctx.disabled || !has} />}
        </>
      )}
    </Group>
  );
}

/** Blok lanjutan stroke path (desain E3): select Cap/Join, field Dash (ikon ellipsis) + Miter, strip pratinjau dash. */
function StrokeAdvanced({ targets, ctx, disabled }: { targets: DesignTarget[]; ctx: Ctx; disabled: boolean }) {
  const cap = readField(targets, (n) => vectorValue(n, 'strokeLinecap'));
  const join = readField(targets, (n) => vectorValue(n, 'strokeLinejoin'));
  const dash = readField(targets, (n) => n.strokeDasharray);
  const miter = readField(targets, (n) => vectorValue(n, 'strokeMiterlimit'));
  const dashText = dash.mixed ? '' : formatDash(dash.resolved ?? dash.value);
  return (
    <div className="dp-stroke-adv">
      <div className="dp-row">
        <SelectField label="Cap" className="dp-grow" state={cap} options={[['butt', 'Butt'], ['round', 'Round'], ['square', 'Square']]} disabled={disabled} onPick={(v) => ctx.run((ts) => setVector(ts, 'strokeLinecap', v), 'Change stroke cap')} />
        <SelectField label="Join" className="dp-grow" state={join} options={[['miter', 'Miter'], ['round', 'Round'], ['bevel', 'Bevel']]} disabled={disabled} onPick={(v) => ctx.run((ts) => setVector(ts, 'strokeLinejoin', v), 'Change stroke join')} />
      </div>
      <div className="dp-row">
        <Field
          className="dp-grow"
          label="Dash"
          icon="ellipsis"
          title="Dash pattern in px, e.g. 4 2"
          placeholder="None"
          state={dash}
          format={formatDash}
          parse={parseDash}
          disabled={disabled}
          onCommit={(v) => ctx.run((ts) => setVector(ts, 'strokeDasharray', v), 'Change stroke dash')}
        />
        <Field
          className="dp-grow"
          label="Miter"
          title="Miter limit"
          state={miter}
          format={num}
          parse={parseMiter}
          scrub={{ step: 0.1, min: 1, max: MITER_MAX }}
          disabled={disabled}
          onCommit={(v) => ctx.run((ts) => setVector(ts, 'strokeMiterlimit', v), 'Change miter limit')}
        />
      </div>
      {/* Strip pratinjau dash 20px (desain E3): garis `strokeDasharray` sesuai nilai field. */}
      <svg className="dp-dashline" aria-hidden="true" height="4" width="100%">
        <line x1="0" y1="2" x2="100%" y2="2" strokeDasharray={dashText || 'none'} />
      </svg>
    </div>
  );
}

/**
 * Bagian Appearance (desain badge 3): Opacity + Radius satu baris; blend mode = tombol droplet di header
 * (menampilkan mode aktif); toggle scan membuka 4 sudut radius (tuple, "Mixed" bila beda). Radius hanya untuk
 * tipe dengan `radius` di skema (frame/rect — RADIUS_TYPES); opacity/blend untuk semua tipe.
 */
function AppearanceGroup({ targets, ctx }: { targets: DesignTarget[]; ctx: Ctx }) {
  const blend = readField(targets, (n) => n.blend ?? 'normal');
  const blendText = blend.mixed ? 'Mixed' : (BLEND_OPTIONS.find(([v]) => v === blend.value)?.[1] ?? 'Normal');
  const canRadius = targets.every((t) => RADIUS_TYPES.has(t.type));
  const raw = readField(targets, (n) => n.radius);
  const resolvedAll = raw.mixed ? undefined : radiusAll(raw.resolved);
  const storedAll = raw.mixed ? undefined : radiusAll(raw.value);
  const allState: FieldState =
    raw.mixed || !storedAll || storedAll.mixed ? { mixed: true } : { mixed: false, value: storedAll.value ?? 0, resolved: resolvedAll && !resolvedAll.mixed ? resolvedAll.value : storedAll.value };
  const tuple = !raw.mixed && Array.isArray(raw.value);
  const [corners, setCorners] = useState(tuple);
  useEffect(() => {
    if (tuple) setCorners(true);
  }, [tuple]);
  const corner = (i: number): FieldState => {
    if (raw.mixed) return { mixed: true };
    const s = Array.isArray(raw.value) ? raw.value[i] : (raw.value ?? 0);
    const r = Array.isArray(raw.resolved) ? raw.resolved[i] : (raw.resolved ?? 0);
    return { mixed: false, value: s, resolved: r };
  };
  const CORNER_ICON: readonly IconName[] = ['arrowUpLeft', 'arrowUpRight', 'arrowDownRight', 'arrowDownLeft'];
  // Toggle independent corners: tombol 28×28 di ujung baris (desain E4) — saudara field, bukan `trailing`
  // (tombol token absolut di dalam field menutupi klik — temuan review #2).
  const cornerToggle = canRadius && (
    <button
      type="button"
      className={`dp-icon-btn boxed${corners ? ' active' : ''}`}
      title="Independent corners"
      aria-label="Independent corners"
      aria-pressed={corners}
      disabled={ctx.disabled}
      onClick={() => setCorners((c) => !c)}
    >
      <Icon name="scan" size={13} />
    </button>
  );
  return (
    <Group
      title="Appearance"
      summary={blendText}
      action={
        <MenuButton
          icon="droplet"
          className="dp-header-btn"
          title={`Blend mode: ${blendText}`}
          disabled={ctx.disabled}
          items={() =>
            BLEND_OPTIONS.map(([v, l]) => ({
              label: l,
              checked: !blend.mixed && blend.value === v,
              run: () => ctx.run((ts) => setProp(ts, 'blend', v), 'Change blend mode'),
            }))
          }
        />
      }
    >
      {/* Mode corners mengganti baris Opacity+Radius di tempat dengan grid 2×2 (desain E4). */}
      {canRadius && corners ? (
        <div className="dp-row">
          <div className="dp-corners">
            {CORNERS.map((c, i) => (
              <Field key={c} label={`${c} corner radius`} title={`${c} corner radius`} icon={CORNER_ICON[i]} state={corner(i)} format={num} parse={parseSize} scrub={{ step: 1, min: 0 }} disabled={ctx.disabled} onCommit={(v) => ctx.run((ts) => setRadiusCorner(ts, i, v), 'Change corner radius')} token={{ spec: radiusSpec(i, `${c} radius`), ctx }} />
            ))}
          </div>
          {cornerToggle}
        </div>
      ) : (
        <div className="dp-row">
          <Field
            label="Opacity"
            icon="blend"
            title="Opacity"
            className="dp-grow dp-half"
            state={readField(targets, (n) => n.opacity ?? 1)}
            format={(v) => (typeof v === 'number' ? formatPercent(v) : '')}
            parse={parsePercent}
            scrub={{ step: 0.01, min: 0, max: 1 }}
            disabled={ctx.disabled}
            onCommit={(v) => ctx.run((ts) => setProp(ts, 'opacity', v), 'Change opacity')}
          />
          {canRadius && (
            <Field
              label="Radius"
              icon="squareRoundCorner"
              title="Radius"
              className="dp-grow"
              state={allState}
              format={num}
              parse={parseSize}
              scrub={{ step: 1, min: 0 }}
              disabled={ctx.disabled}
              onCommit={(v) => ctx.run((ts) => setRadiusAll(ts, v), 'Change radius')}
              token={{ spec: radiusSpec(), ctx }}
            />
          )}
          {cornerToggle}
        </div>
      )}
    </Group>
  );
}

const EFFECT_LABEL: Record<EffectKind, string> = { drop: 'Drop shadow', inner: 'Inner shadow', blur: 'Layer blur', backdropBlur: 'Background blur' };
const EFFECT_KINDS: readonly EffectKind[] = ['drop', 'inner', 'blur', 'backdropBlur'];
const SCALAR_KIND = new Set<EffectKind>(['blur', 'backdropBlur']);

/**
 * Bagian Effects (desain badge 6): baris bertipe — tombol settings (editor sebaris), select jenis, "−". Menu "+"
 * menawarkan 4 jenis; blur/backdropBlur (skalar) maksimal satu baris. Per-baris eye FIGMA-ONLY (tak ada di model).
 * Spread shadow FIGMA-ONLY: model mengedit shadow sebagai objek {x,y,blur,color}; spread tersimpan tak dihapus.
 */
function EffectsGroup({ targets, ctx }: { targets: DesignTarget[]; ctx: Ctx }) {
  const shadows = readField(targets, (n) => n.shadows);
  const list = !shadows.mixed && Array.isArray(shadows.value) ? (shadows.value as Raw[]) : [];
  const rList = !shadows.mixed && Array.isArray(shadows.resolved) ? (shadows.resolved as Raw[]) : list;
  const blurState = readField(targets, (n) => n.blur);
  const backState = readField(targets, (n) => n.backdropBlur);
  const used = new Set<EffectKind>();
  for (const t of targets) for (const k of effectKindsOf(t.stored)) used.add(k);
  const [open, setOpen] = useState<string | undefined>(undefined);
  // Baris "Mixed" tetap digambar saat nilai skalar beda antar target (E2): tanpa itu nilai tak terlihat/dihapus.
  const rows: { key: string; kind: EffectKind; index: number }[] = [
    ...list.map((s, i) => ({ key: `s${i}`, kind: (s.type === 'inner' ? 'inner' : 'drop') as EffectKind, index: i })),
    ...(blurState.mixed || (typeof blurState.value === 'number' && blurState.value !== 0) ? [{ key: 'blur', kind: 'blur' as EffectKind, index: -1 }] : []),
    ...(backState.mixed || (typeof backState.value === 'number' && backState.value !== 0) ? [{ key: 'bd', kind: 'backdropBlur' as EffectKind, index: -1 }] : []),
  ];
  /** Editor sebaris satu baris: X/Y/Blur + warna untuk shadow; kolom Blur untuk blur skalar. */
  const editor = (row: (typeof rows)[number]) =>
    SCALAR_KIND.has(row.kind) ? (
      <div className="dp-fx-edit">
        <div className="dp-row">
          <Field
            label="Blur"
            className="dp-grow"
            state={row.kind === 'blur' ? blurState : backState}
            format={num}
            parse={parseSize}
            scrub={{ step: 1, min: 0 }}
            disabled={ctx.disabled}
            onCommit={(v) => ctx.run((ts) => setProp(ts, row.kind, v), `Change ${EFFECT_LABEL[row.kind].toLowerCase()}`)}
          />
        </div>
      </div>
    ) : (
      <ShadowEditor index={row.index} shadow={list[row.index]!} resolved={rList[row.index] ?? list[row.index]!} ctx={ctx} />
    );
  return (
    <Group
      title="Effects"
      action={
        <MenuButton
          icon="plus"
          className="dp-header-btn"
          title="Add effect"
          disabled={ctx.disabled}
          items={() => [
            ...EFFECT_KINDS.map((k) => ({
              label: EFFECT_LABEL[k],
              disabled: SCALAR_KIND.has(k) && used.has(k),
              run: () => ctx.run((ts) => addEffect(ts, k), `Add ${EFFECT_LABEL[k].toLowerCase()}`),
            })),
            ...webEffectItems(targets, ctx),
          ]}
        />
      }
    >
      {shadows.mixed && <PaintRow disabled={ctx.disabled} swatch={<Swatch background="transparent" title="Mixed" disabled />} value={<span className="dp-muted">Mixed shadows</span>} onRemove={() => ctx.run((ts) => setProp(ts, 'shadows', null), 'Remove shadows')} removeTitle="Remove shadows" />}
      {rows.map((row, ri) => {
        const isOpen = open === row.key;
        const scalar = SCALAR_KIND.has(row.kind) ? (row.kind === 'blur' ? blurState : backState) : undefined;
        return (
          <div key={row.key} className="dp-fx">
            <div className="dp-fx-row">
              <button
                type="button"
                className={`dp-icon-btn boxed${isOpen ? ' active' : ''}`}
                title={`${EFFECT_LABEL[row.kind]} settings`}
                aria-label={`${EFFECT_LABEL[row.kind]} settings`}
                aria-expanded={isOpen}
                disabled={ctx.disabled}
                onClick={() => setOpen((o) => (o === row.key ? undefined : row.key))}
              >
                <Icon name="settings2" size={13} />
              </button>
              <label className="dp-select dp-grow">
                <Select<EffectKind>
                  size="sm"
                  className="bare"
                  aria-label={`Effect type ${ri + 1}`}
                  value={row.kind}
                  disabled={ctx.disabled}
                  onChange={(k) => ctx.run((ts) => convertEffect(ts, row.index >= 0 ? { index: row.index } : (row.kind as 'blur' | 'backdropBlur'), k), 'Change effect type')}
                  options={EFFECT_KINDS.map((k) => ({ value: k, label: EFFECT_LABEL[k], disabled: k !== row.kind && SCALAR_KIND.has(k) && used.has(k) }))}
                />
                {/* Petunjuk nilai skalar di select (desain E3: "8"/"24" sebelum chevron); Mixed saat nilai beda. */}
                {scalar && <span className="dp-select-hint">{scalar.mixed ? 'Mixed' : num(scalar.value)}</span>}
                <Icon name="chevronDown" size={12} className="dp-select-chevron" />
              </label>
              <button
                type="button"
                className="dp-icon-btn"
                title={`Remove ${EFFECT_LABEL[row.kind].toLowerCase()}`}
                aria-label={`Remove ${EFFECT_LABEL[row.kind].toLowerCase()}`}
                disabled={ctx.disabled}
                onClick={() => {
                  setOpen(undefined);
                  ctx.run((ts) => removeEffect(ts, row.kind, Math.max(0, row.index)), `Remove ${EFFECT_LABEL[row.kind].toLowerCase()}`);
                }}
              >
                <Icon name="minus" size={14} />
              </button>
            </div>
            {isOpen && editor(row)}
          </div>
        );
      })}
      <FilterRows targets={targets} ctx={ctx} name="filters" label="Filters" />
      <FilterRows targets={targets} ctx={ctx} name="backdropFilters" label="Background filters" />
      <MaskRow targets={targets} ctx={ctx} />
      <ClipRow targets={targets} ctx={ctx} />
      <TransformRow targets={targets} ctx={ctx} />
    </Group>
  );
}

/** "+" menu entries for the v26 effects; the ones a layer can only have once are off while it has one. */
function webEffectItems(targets: DesignTarget[], ctx: Ctx): Item[] {
  const has = (key: string) => targets.some((t) => t.stored[key] !== undefined);
  const full = (key: FilterKey) => targets.some((t) => Array.isArray(t.stored[key]) && t.stored[key].length >= FILTERS_MAX);
  return [
    { label: 'Filter', separator: true, disabled: full('filters'), run: () => ctx.run((ts) => addFilter(ts, 'filters'), 'Add filter') },
    { label: 'Background filter', disabled: full('backdropFilters'), run: () => ctx.run((ts) => addFilter(ts, 'backdropFilters'), 'Add background filter') },
    { label: 'Mask', disabled: has('mask'), run: () => ctx.run((ts) => setProp(ts, 'mask', MASK_START), 'Add mask') },
    { label: 'Clip shape', disabled: has('clipPath'), run: () => ctx.run((ts) => setProp(ts, 'clipPath', CLIP_PRESETS.ellipse.value), 'Add clip shape') },
    { label: 'Transform', disabled: has('transform'), run: () => ctx.run((ts) => setProp(ts, 'transform', TRANSFORM_START), 'Add transform') },
  ];
}

/** Label, content and "−" of an effect that is a single value (mask, clip shape, transform, mixed filters). */
function EffectRow({ label, children, disabled, onRemove }: { label: string; children: ReactNode; disabled: boolean; onRemove: () => void }) {
  const title = `Remove ${label.toLowerCase()}`;
  return (
    <div className="dp-fx-row">
      <span className="dp-row-label">{label}</span>
      {children}
      <button type="button" className="dp-icon-btn" title={title} aria-label={title} disabled={disabled} onClick={onRemove}>
        <Icon name="minus" size={14} />
      </button>
    </div>
  );
}

/** One row per filter: kind, value, "−". A drop shadow opens the same editor as the shadows above. */
function FilterRows({ targets, ctx, name, label }: { targets: DesignTarget[]; ctx: Ctx; name: FilterKey; label: string }) {
  const state = readField(targets, (n) => n[name]);
  const [open, setOpen] = useState<number | undefined>(undefined);
  if (!state.mixed && !(Array.isArray(state.value) && state.value.length)) return null;
  if (state.mixed) {
    return (
      <EffectRow label={label} disabled={ctx.disabled} onRemove={() => ctx.run((ts) => setProp(ts, name, null), `Remove ${label.toLowerCase()}`)}>
        <span className="dp-muted dp-grow">Mixed</span>
      </EffectRow>
    );
  }
  const resolved = Array.isArray(state.resolved) ? (state.resolved as Raw[]) : [];
  return (
    <div className="dp-fx" role="group" aria-label={label}>
      <span className="dp-row-label">{label}</span>
      {(state.value as Raw[]).map((f, i) => {
        const type = f.type as FilterType;
        const shadow = type === 'dropShadow';
        return (
          <Fragment key={i}>
            <div className="dp-fx-row">
              <SelectField ariaLabel={`${label} ${i + 1}`} className="dp-grow" state={{ mixed: false, value: type, resolved: type }} options={FILTER_TYPES.map((t) => [t, FILTERS[t].label] as const)} disabled={ctx.disabled} onPick={(t) => ctx.run((ts) => editFilter(ts, name, i, { type: t }), 'Change filter')} />
              {shadow ? (
                <button type="button" className={`dp-icon-btn boxed${open === i ? ' active' : ''}`} title="Drop shadow settings" aria-label="Drop shadow settings" aria-expanded={open === i} disabled={ctx.disabled} onClick={() => setOpen((o) => (o === i ? undefined : i))}>
                  <Icon name="settings2" size={13} />
                </button>
              ) : (
                <InlineInput label={`${FILTERS[type].label} amount`} className="dp-fx-value" value={formatFilter(type, f.value)} disabled={ctx.disabled} onCommit={(t) => { const v = parseFilter(type, t); if (v !== undefined) ctx.run((ts) => editFilter(ts, name, i, { value: v }), 'Change filter'); }} />
              )}
              <button type="button" className="dp-icon-btn" title={`Remove ${FILTERS[type].label.toLowerCase()}`} aria-label={`Remove ${FILTERS[type].label.toLowerCase()}`} disabled={ctx.disabled} onClick={() => { setOpen(undefined); ctx.run((ts) => removeFilter(ts, name, i), 'Remove filter'); }}>
                <Icon name="minus" size={14} />
              </button>
            </div>
            {shadow && open === i && <ShadowFields shadow={f} resolved={resolved[i] ?? f} disabled={ctx.disabled} onEdit={(change, what) => ctx.run((ts) => editFilter(ts, name, i, change), what)} />}
          </Fragment>
        );
      })}
    </div>
  );
}

/** Mask: one gradient can be edited like a fill; several layers or an image show a summary. */
function MaskRow({ targets, ctx }: { targets: DesignTarget[]; ctx: Ctx }) {
  const mask = readField(targets, (n) => n.mask);
  const [anchor, setAnchor] = useState<HTMLElement | undefined>(undefined);
  if (!mask.mixed && mask.value === undefined) return null;
  const layers = mask.mixed ? [] : (((mask.value as Raw).layers ?? []) as FillLike[]);
  const rLayers = mask.mixed ? [] : ((((mask.resolved ?? mask.value) as Raw).layers ?? []) as FillLike[]);
  const first = layers.length === 1 ? layers[0] : undefined;
  return (
    <EffectRow label="Mask" disabled={ctx.disabled} onRemove={() => { setAnchor(undefined); ctx.run((ts) => setProp(ts, 'mask', null), 'Remove mask'); }}>
      <div className="dp-paint-box dp-grow">
        {!mask.mixed && <Swatch background={fillCss(rLayers[0] ?? {})} title={first ? 'Edit mask' : 'Mask'} disabled={ctx.disabled || !first} onClick={(el) => setAnchor((a) => (a ? undefined : el))} />}
        <span className="dp-muted">{mask.mixed ? 'Mixed' : maskSummary(mask.value)}</span>
      </div>
      {anchor && first && (
        <FloatingPanel anchor={anchor} label="Mask" onClose={() => setAnchor(undefined)}>
          <FillEditor index={0} fill={first} resolved={rLayers[0] ?? first} ctx={ctx} mask />
        </FloatingPanel>
      )}
    </EffectRow>
  );
}

/** Clip shape: pick a ready shape; any other shape keeps its own name until another one is picked. */
function ClipRow({ targets, ctx }: { targets: DesignTarget[]; ctx: Ctx }) {
  const clip = readField(targets, (n) => n.clipPath);
  if (!clip.mixed && clip.value === undefined) return null;
  const preset = clip.mixed ? undefined : (Object.keys(CLIP_PRESETS) as ClipPreset[]).find((k) => sameValue(CLIP_PRESETS[k].value, clip.value));
  const value = clip.mixed ? undefined : (preset ?? 'current');
  return (
    <EffectRow label="Clip shape" disabled={ctx.disabled} onRemove={() => ctx.run((ts) => setProp(ts, 'clipPath', null), 'Remove clip shape')}>
      <SelectField
        ariaLabel="Clip shape"
        className="dp-grow"
        state={clip.mixed ? clip : { mixed: false, value, resolved: value }}
        options={[...(value === 'current' ? [['current', clipSummary(clip.mixed ? undefined : clip.value)] as const] : []), ...(Object.keys(CLIP_PRESETS) as ClipPreset[]).map((k) => [k, CLIP_PRESETS[k].label] as const)]}
        disabled={ctx.disabled}
        onPick={(k) => ctx.run((ts) => (k === 'current' ? [] : setProp(ts, 'clipPath', CLIP_PRESETS[k as ClipPreset].value)), 'Change clip shape')}
      />
    </EffectRow>
  );
}

/** Transform: scale, skew and move of a flat matrix; anything else can only be removed. */
function TransformRow({ targets, ctx }: { targets: DesignTarget[]; ctx: Ctx }) {
  const all = targets.map((t) => t.stored.transform as Raw | undefined);
  if (all.every((t) => t === undefined)) return null;
  const flat = all.every((t) => readTransform(t?.matrix) !== undefined);
  const field = (key: keyof Transform2d, label: string, kind: 'scale' | 'skew' | 'move') => (
    <Field
      label={label}
      state={readField(targets, (n) => { const v = readTransform((n.transform as Raw | undefined)?.matrix)?.[key]; return v === undefined ? undefined : Math.round(v * 1e4) / 1e4; })}
      format={(v) => (typeof v !== 'number' ? '' : kind === 'scale' ? `${formatNumber(v * 100)}%` : kind === 'skew' ? `${formatNumber(v)}°` : formatNumber(v))}
      parse={kind === 'scale' ? parseScale : kind === 'skew' ? parseSkew : (t) => parseNumber(t)}
      scrub={kind === 'scale' ? { step: 0.01 } : kind === 'skew' ? { step: 1, min: -89, max: 89 } : { step: 1 }}
      disabled={ctx.disabled}
      onCommit={(v) => ctx.run((ts) => editTransform(ts, { [key]: Number(v) }), 'Change transform')}
    />
  );
  return (
    <div className="dp-fx">
      <EffectRow label="Transform" disabled={ctx.disabled} onRemove={() => ctx.run((ts) => setProp(ts, 'transform', null), 'Remove transform')}>
        <span className="dp-muted dp-grow">{flat ? '' : all.some(is3d) ? 'Custom 3D' : 'Custom'}</span>
      </EffectRow>
      {flat && (
        <div className="dp-fx-edit">
          <div className="dp-row">
            {field('scaleX', 'Scale X', 'scale')}
            {field('scaleY', 'Scale Y', 'scale')}
          </div>
          <div className="dp-row">
            {field('skewX', 'Skew X', 'skew')}
            {field('skewY', 'Skew Y', 'skew')}
          </div>
          <div className="dp-row">
            {field('moveX', 'Move X', 'move')}
            {field('moveY', 'Move Y', 'move')}
          </div>
        </div>
      )}
    </div>
  );
}

/** Editor sebaris shadow (desain E3-style): X, Y, Blur + baris warna (swatch + hex + alpha). */
function ShadowEditor({ index, shadow, resolved, ctx }: { index: number; shadow: Raw; resolved: Raw; ctx: Ctx }) {
  return <ShadowFields shadow={shadow} resolved={resolved} disabled={ctx.disabled} onEdit={(change, label) => ctx.run((ts) => editShadow(ts, index, (x) => ({ ...x, ...change })), label)} />;
}

/** Shared by layer shadows and the drop shadow filter. */
function ShadowFields({ shadow, resolved, disabled, onEdit }: { shadow: Raw; resolved: Raw; disabled: boolean; onEdit: (change: Raw, label: string) => void }) {
  const field = (key: 'x' | 'y' | 'blur', label: string) => (
    <Field
      label={label}
      className="dp-grow"
      state={{ mixed: false, value: shadow[key], resolved: resolved[key] }}
      format={num}
      parse={(t) => parseNumber(t, key === 'blur' ? { min: 0 } : undefined)}
      scrub={{ step: 1, ...(key === 'blur' ? { min: 0 } : {}) }}
      disabled={disabled}
      onCommit={(v) => onEdit({ [key]: v }, `Change shadow ${label.toLowerCase()}`)}
    />
  );
  return (
    <div className="dp-fx-edit">
      <div className="dp-row">
        {field('x', 'X')}
        {field('y', 'Y')}
        {field('blur', 'Blur')}
      </div>
      <ColorRow
        state={{ mixed: false, value: shadow.color, resolved: resolved.color }}
        disabled={disabled}
        onColor={(c) => {
          const next = changeColor(resolved.color, c);
          if (next) onEdit({ color: next }, 'Change shadow color');
        }}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Panel
// ---------------------------------------------------------------------------

export type DesignPanelProps = {
  targets: DesignTarget[];
  /** Jalur nama node primer (board → node). */
  path: string[];
  editable: boolean;
  fonts: FontFamily[];
  /** Node primer dari POST /inspect (Copy as, posisi terukur anak flow). */
  inspectNode: InspectNode | undefined;
  /** Rev dokumen yang tampil: antrean edit lanjut saat rev berubah. */
  rev: number;
  onCommit: Commit;
  /** Multi-seleksi (story 6, desain "Align & distribute" J8r8Gq): ketersediaan dan penjalan aksi align/distribute. */
  align?: { enabled: Record<EditAction, boolean>; run: (a: EditAction) => void } | undefined;
  /** `tokenModes` dokumen tampil (epic token-tema story 3): grup Theme mode untuk board. */
  tokenModes?: readonly string[] | undefined;
  /** Token dokumen tampil (epic token-tema story 4): Token Field dan Token Picker. */
  tokens?: TokenMap | undefined;
  /** Seleksi tunggal master/instance/isi instance (epic komponen story 4): header dan grup Instance. */
  component?: ComponentPanel | undefined;
  /** Penjalan aksi props/slot komponen (story 5): op dari dokumen terbaru, satu permintaan ops per aksi. */
  componentEdit?: ComponentEdit | undefined;
  /** Buka dialog Export code untuk node primer (epic kode story 5, seksi Code: `target` awal); undefined = item disembunyikan. */
  onExportCode?: ((id: string, target?: CodegenTarget) => void) | undefined;
  /** Mode edit titik path node primer (paste-vektor story 5, desain J7AmQi): grup Point menggantikan Position & size. */
  pathEdit?: PathEditPanel | undefined;
  /** Dokumen terkini untuk seksi Theme (spec-viewer-merged-design-tab); ops token lewat `onCommit`. */
  doc: LakarDocument;
  /** Halaman aktif: seksi Page (warna latar kanvas) saat tidak ada seleksi, paritas Figma. */
  page?: { id: string; background?: string | undefined } | undefined;
  /** Slug dokumen untuk seksi Export (route /viewer/docs/:slug/export-file). */
  slug: string;
  /** Target ekspor seleksi tunggal (seksi Export); undefined = tanpa seleksi sah. */
  exportSel?: ExportSel | undefined;
  /** Buka dialog Import (dipicu dari menu seksi Theme). */
  onImportCss?: (() => void) | undefined;
  onImportDtcg?: (() => void) | undefined;
  /** Dialog impor sedang terbuka (Escape di seksi tidak menelannya). */
  importOpen?: boolean;
  /** Toast hasil aksi header seksi Theme (Copy tokens as CSS). */
  onToast?: ((toast: ToastState) => void) | undefined;
};

/** Info komponen node primer untuk panel (dihitung Viewer dari dokumen tersimpan). */
export type ComponentPanel =
  | { kind: 'master'; instances: number; model?: MasterModel | undefined; onSelectInstances?: (() => void) | undefined }
  /** Beberapa instance terpilih (spec-swap-instance): tukar komponennya sekaligus. */
  | { kind: 'instances'; masterName: string; onSwap: (anchor: HTMLElement) => void; onSelectInstances: () => void }
  | {
      kind: 'instance';
      masterName: string;
      overrides: { count: number; text: string };
      onGoToMaster: () => void;
      /** Buka pemilih komponen pengganti di dekat `anchor`. */
      onSwap: (anchor: HTMLElement) => void;
      onSelectInstances: () => void;
      onDetach: () => void;
      onResetAll: () => void;
      /** Properties dan Slots (story 5); undefined bila master tidak ditemukan. */
      props?: InstancePanelProps | undefined;
    }
  | { kind: 'inside'; instanceName: string; masterName: string }
  /** Frame di dalam master (story 5): grup Slot. */
  | { kind: 'slotFrame'; frameId: string; masterId: string; masterName: string; slot: string | undefined };

/** Data Properties/Slots instance: model, master lain (sisip ke slot), dokumen tampil, pemilih alamat slot. */
export type InstancePanelProps = { model: InstanceModel; masters: readonly { id: string; name: string }[]; doc: LakarDocument; info: ComponentInfo; onSelect: (address: string) => void };

/** Nama komponen di chip: diklik membuka pemilih komponen pengganti. */
function SwapButton({ name, disabled, onSwap }: { name: string; disabled: boolean; onSwap: (anchor: HTMLElement) => void }) {
  return (
    <button type="button" className="dp-swap-btn" title="Swap component" aria-label={`Swap component, currently ${name}`} aria-haspopup="dialog" disabled={disabled} onClick={(e) => onSwap(e.currentTarget)}>
      <span>{name}</span>
      <Icon name="chevronDown" size={12} />
    </button>
  );
}

/** Beberapa instance terpilih: chip komponen bersama (atau "Mixed") dengan tukar dan pilih semua. */
function InstancesGroup({ info, disabled }: { info: Extract<ComponentPanel, { kind: 'instances' }>; disabled: boolean }) {
  return (
    <section className="dp-group">
      <div className="dp-instance-row">
        <div className="dp-component-chip">
          <Icon name="component" size={13} />
          <SwapButton name={info.masterName} disabled={disabled} onSwap={info.onSwap} />
          <button type="button" title="Select all instances" aria-label="Select all instances" onClick={info.onSelectInstances}>
            <Icon name="layers" size={13} />
          </button>
        </div>
      </div>
    </section>
  );
}

/** Master: jumlah instance, diklik memilih semuanya. */
function MasterInstancesRow({ count, onSelect }: { count: number; onSelect: () => void }) {
  return (
    <section className="dp-group">
      <button type="button" className="btn dp-select-instances" disabled={count === 0} onClick={onSelect}>
        <Icon name="layers" size={13} />
        {count === 0 ? 'No instances yet' : count === 1 ? 'Select 1 instance' : `Select all ${count} instances`}
      </button>
    </section>
  );
}

/**
 * Grup Instance (desain xTIr4 "Group Instance"): chip master (ke master), Detach, dan ringkasan override + Reset all.
 * Lalu Properties dan Slots instance (story 5) bila master punya props/slots.
 */
function InstanceGroup({ info, disabled, edit }: { info: Extract<ComponentPanel, { kind: 'instance' }>; disabled: boolean; edit: ComponentEdit | undefined }) {
  return (
    <section className="dp-group">
      <div className="dp-instance-row">
        <div className="dp-component-chip">
          <Icon name="component" size={13} />
          <SwapButton name={info.masterName} disabled={disabled} onSwap={info.onSwap} />
          <button type="button" title="Select all instances" aria-label="Select all instances" onClick={info.onSelectInstances}>
            <Icon name="layers" size={13} />
          </button>
          <button type="button" title="Go to component" aria-label="Go to component" onClick={info.onGoToMaster}>
            <Icon name="arrowUpRight" size={13} />
          </button>
        </div>
        <button type="button" className="btn dp-detach-btn" disabled={disabled} onClick={info.onDetach} title="Detach instance">
          <Icon name="unlink" size={13} />
          Detach
        </button>
      </div>
      {info.overrides.count > 0 && (
        <div className="dp-overrides-row">
          <i className="override-dot" aria-hidden="true" />
          <span title={info.overrides.text}>{info.overrides.text}</span>
          <button type="button" disabled={disabled} onClick={info.onResetAll}>
            Reset all
          </button>
        </div>
      )}
      {info.props && edit && <InstancePropsSlots {...info.props} edit={edit} disabled={disabled} />}
    </section>
  );
}

/** Warna halaman aktif untuk bagian "On this page" color picker (memo per rev dokumen). */
export function DesignPanel(props: DesignPanelProps) {
  const { doc, page } = props;
  const colors = useMemo(() => docColors(doc.pages.find((p) => p.id === page?.id) ?? doc.pages[0]), [doc, page?.id]);
  return (
    <DocColorsContext.Provider value={colors}>
      <DesignPanelBody {...props} />
    </DocColorsContext.Provider>
  );
}

function DesignPanelBody({ targets, path, editable, fonts, inspectNode, rev, onCommit, align, tokenModes, tokens, component, componentEdit, onExportCode, pathEdit, doc, page, slug, exportSel, onImportCss, onImportDtcg, importOpen, onToast }: DesignPanelProps) {
  const [menu, setMenu] = useState<{ x: number; y: number } | undefined>(undefined);
  const [picker, setPicker] = useState<{ anchor: HTMLElement; spec: TokenSpec; trigger: HTMLElement | undefined } | undefined>(undefined);
  // Picker ditutup saat seleksi berganti, panel menjadi baca-saja (pratinjau/offline), atau field jangkarnya hilang
  // sesudah rev baru (fill/stroke dihapus agen, undo): spec lama tidak boleh menulis ke slot yang sudah bergeser.
  const selKey = targets.map((t) => t.id).join(',');
  useEffect(() => setPicker(undefined), [selKey, editable]);
  useEffect(() => {
    if (picker && !picker.anchor.isConnected) setPicker(undefined);
  }, [rev, picker]);
  const [copied, setCopied] = useState<string | undefined>(undefined);
  // Antrean edit: patch fills/shadows/stroke berupa array/objek utuh, jadi edit berikutnya baru dibangun sesudah commit
  // sebelumnya tampil di dokumen (rev berubah) — tanpa itu edit cepat kedua menimpa yang pertama dengan data basi.
  const live = useRef({ targets, editable, rev, onCommit, tokens, tokenModes });
  live.current = { targets, editable, rev, onCommit, tokens, tokenModes };
  const queue = useRef<{ build: Build; label: string }[]>([]);
  const pending = useRef<{ rev: number; timer: ReturnType<typeof setTimeout> } | undefined>(undefined);
  const flush = useRef(() => {});
  flush.current = () => {
    if (pending.current) return;
    for (let job = queue.current.shift(); job; job = queue.current.shift()) {
      const cur = live.current;
      if (!cur.editable || cur.targets.length === 0) {
        queue.current = [];
        return;
      }
      const ops = job.build(cur.targets);
      if (ops.length === 0) continue;
      const timer = setTimeout(() => {
        if (pending.current?.timer !== timer) return;
        pending.current = undefined;
        flush.current();
      }, PENDING_MAX_MS);
      pending.current = { rev: cur.rev, timer };
      void cur.onCommit(ops, describeEdit(job.label, cur.targets.length)).then((ok) => {
        if (ok || pending.current?.timer !== timer) return;
        // Gagal: toast dari Viewer; edit yang mengantre dibuang (dibangun dari keadaan yang ditolak).
        clearTimeout(timer);
        pending.current = undefined;
        queue.current = [];
      });
      return;
    }
  };
  useEffect(() => {
    const p = pending.current;
    if (!p || p.rev === rev) return;
    clearTimeout(p.timer);
    pending.current = undefined;
    flush.current();
  }, [rev]);
  const primary = targets[targets.length - 1];
  if (!primary) {
    return (
      // Tanpa seleksi (paritas Figma): Page (latar kanvas), Theme (variabel), Export; lalu keyframe dan kode dokumen.
      <div className="inspect design-panel">
        {page && <PageSection page={page} editable={editable} onCommit={onCommit} />}
        <ThemeSection doc={doc} rev={rev} editable={editable} onCommit={onCommit} onImportCss={onImportCss} onImportDtcg={onImportDtcg} importOpen={importOpen} onToast={onToast} />
        {!isWebHost() && <ExportSection slug={slug} sel={undefined} />}
        <AnimationSection targets={[]} doc={doc} rev={rev} editable={editable} onCommit={onCommit} />
        <CodeSection sel={undefined} onExportCode={onExportCode} />
      </div>
    );
  }
  const multi = targets.length > 1;
  const groups = designGroups(targets);
  const ctx: Ctx = {
    disabled: !editable,
    run: (build, label) => {
      if (!editable) return;
      queue.current.push({ build, label });
      flush.current();
    },
    targets,
    tokens: tokens ?? {},
    modes: tokenModes ?? [],
    pickerKey: picker ? specKey(picker.spec) : undefined,
    openPicker: (anchor, spec) => {
      if (editable) setPicker({ anchor, spec, trigger: document.activeElement instanceof HTMLElement ? document.activeElement : undefined });
    },
    latest: () => ({ tokens: live.current.tokens ?? {}, modes: live.current.tokenModes ?? [] }),
  };
  const types = new Set(targets.map((t) => t.type));
  const typeLabel = TYPE_LABEL[primary.type] ?? primary.type;
  const parentPath = path.length > 1 ? ` · ${path.slice(0, -1).join(' / ')}` : '';
  // Header komponen (desain C2xbUQ/xTIr4/dQRib): master "Component · N instances", instance "Instance of <master> ·
  // <path>", isi instance "<Tipe> · inside <instance> (<master>)".
  const comp = multi && component?.kind !== 'instances' ? undefined : component;
  const points = !multi && pathEdit && pathEdit.nodeId === primary.id ? pathEdit : undefined;
  const subtitle = points
    ? `Path · editing points · ${points.selected} of ${points.total} selected`
    : comp?.kind === 'instances'
    ? `${targets.length} instances · ${comp.masterName}`
    : multi
    ? `${types.size === 1 ? `${typeLabel}s` : 'Layers'}${parentPath}`
    : comp?.kind === 'master'
      ? `Component · ${instancesText(comp.instances)}`
      : comp?.kind === 'instance'
        ? `Instance of ${comp.masterName}${parentPath}`
        : comp?.kind === 'inside'
          ? `${typeLabel} · inside ${comp.instanceName} (${comp.masterName})`
          : `${typeLabel}${parentPath}`;
  // Judul header (paritas Figma UI3): jenis layer, bukan nama — nama + konteks tetap di tooltip.
  const headTitle = points
    ? 'Path'
    : comp?.kind === 'instances'
      ? `${targets.length} instances`
    : multi
      ? types.size === 1
        ? `${targets.length} ${typeLabel === 'Text' ? 'Texts' : `${typeLabel}s`}`
        : `${targets.length} layers`
      : comp?.kind === 'master'
        ? 'Component'
        : comp?.kind === 'instance'
          ? 'Instance'
          : typeLabel;
  const node = inspectNode && inspectNode.id === primary.id ? inspectNode : undefined;
  const copy = async (format: CopyFormat) => {
    if (!node) return;
    try {
      await copyText(copyAs(format, node));
      setCopied(format);
      setTimeout(() => setCopied((c) => (c === format ? undefined : c)), 1500);
    } catch {
      // clipboard tidak tersedia
    }
  };
  // Posisi terukur relatif board (anak flow); hanya untuk seleksi tunggal.
  const bounds = node?.bounds;
  return (
    // `readonly` (E6): seluruh kontrol panel di-dim 60% bila keadaan baca-saja nyata (pratinjau versi/offline).
    <div className={`inspect design-panel${editable ? '' : ' readonly'}`}>
      <div className="selection-header">
        <div className={`selection-info${comp?.kind === 'master' || comp?.kind === 'instance' || comp?.kind === 'instances' ? ' component' : ''}`} title={multi ? subtitle : `${primary.name} · ${subtitle}`}>
          <strong>{headTitle}</strong>
          <span className="sr-only">{multi ? subtitle : `${primary.name} · ${subtitle}`}</span>
        </div>
        {!multi && (
          <button
            type="button"
            className={`dp-icon-btn copy-menu-btn${copied ? ' done' : ''}`}
            title={copied ? 'Copied' : 'Export code or copy as…'}
            aria-label="Export code or copy as"
            aria-haspopup="menu"
            disabled={!node && !onExportCode}
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              setMenu({ x: r.right - 160, y: r.bottom + 4 });
            }}
          >
            <Icon name={copied ? 'check' : 'codeXml'} size={14} />
          </button>
        )}
      </div>
      {menu && (
        <Menu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(undefined)}
          items={[
            ...(onExportCode
              ? [
                  {
                    label: 'Export code…',
                    icon: 'codeXml' as const,
                    run: () => {
                      setMenu(undefined);
                      onExportCode(primary.id);
                    },
                  },
                ]
              : []),
            ...COPY_FORMATS.map(([f, label]) => ({
              label: `Copy as ${label}`,
              icon: 'copy' as const,
              disabled: !node,
              run: () => {
                setMenu(undefined);
                void copy(f);
              },
            })),
          ]}
        />
      )}
      {picker && editable && <TokenPicker anchor={picker.anchor} trigger={picker.trigger} spec={picker.spec} ctx={ctx} onClose={() => setPicker(undefined)} />}
      <OverrideContext.Provider value={ctx}>
        <Fragment key={selKey}>
          {comp?.kind === 'instance' && <InstanceGroup info={comp} disabled={!editable} edit={componentEdit} />}
          {comp?.kind === 'instances' && <InstancesGroup info={comp} disabled={!editable} />}
          {comp?.kind === 'master' && comp.onSelectInstances && <MasterInstancesRow count={comp.instances} onSelect={comp.onSelectInstances} />}
          {comp?.kind === 'master' && comp.model && componentEdit && <MasterComponentGroup model={comp.model} edit={componentEdit} disabled={!editable} />}
          {comp?.kind === 'slotFrame' && componentEdit && <SlotFrameGroup {...comp} edit={componentEdit} disabled={!editable} />}
          {points && <PointGroup edit={points} disabled={!editable} />}
          {groups.includes('position') && !points && <PositionGroup targets={targets} ctx={ctx} bounds={bounds} align={align} dims={!groups.includes('autoLayout')} />}
          {groups.includes('autoLayout') && <AutoLayoutGroup targets={targets} ctx={ctx} />}
          {groups.includes('typography') && <TypographyGroup targets={targets} ctx={ctx} fonts={fonts} doc={doc} />}
          {groups.includes('icon') && <IconGroup targets={targets} ctx={ctx} doc={doc} onCommit={onCommit} />}
          {groups.includes('appearance') && <AppearanceGroup targets={targets} ctx={ctx} />}
          {groups.includes('fill') && <FillGroup targets={targets} ctx={ctx} />}
          {groups.includes('stroke') && <StrokeGroup targets={targets} ctx={ctx} />}
          {groups.includes('effects') && <EffectsGroup targets={targets} ctx={ctx} />}
        </Fragment>
      </OverrideContext.Provider>
      <AnimationSection targets={targets} doc={doc} rev={rev} editable={editable} onCommit={onCommit} />
      <ThemeSection
        doc={doc}
        rev={rev}
        editable={editable}
        onCommit={onCommit}
        boardTheme={
          tokenModes && tokenModes.length > 0 && targets.every((t) => t.type === 'board')
            ? { targets, modes: tokenModes, onPick: (m: string) => ctx.run((ts) => themeModeOps(ts, m, tokenModes), 'Change theme mode') }
            : undefined
        }
        onImportCss={onImportCss}
        onImportDtcg={onImportDtcg}
        importOpen={importOpen}
        onToast={onToast}
      />
      {/* Export dirender lakard — belum ada di web client. */}
      {!isWebHost() && <ExportSection slug={slug} sel={exportSel} />}
      <CodeSection sel={exportSel} onExportCode={onExportCode} />
      {!editable && (
        <div className="read-only-note">
          <Icon name="lock" size={14} />
          <span>Read only while previewing a version or offline.</span>
        </div>
      )}
    </div>
  );
}

