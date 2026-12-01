// Model murni editor track grid (spec-design-batch item 2, desain ui-polish-batch.pen T1eNQ8 + e1lVR): kolom jumlah
// Columns/Rows di panel Design menjadi daftar track per sumbu. Satu baris = satu GridTrack skema (angka px · `{fr}` ·
// `'auto'` · `{minmax:[min, max]}`), maks GRID_TRACKS_MAX per sumbu. Setiap commit menulis seluruh array sumbu dalam
// satu op `update` (satu langkah undo); tidak ada op per kolom. Bagian DOM ada di GridTracks.tsx.
import { gridTrackCss } from '@lakar/render';
import { GRID_TRACKS_MAX, type DocOp, type GridTrack } from '@lakar/schema';
import { opsFor, type DesignTarget, type TrackAxis } from './designModel.js';
import { sameValue } from './designValues.js';

export type TrackKind = 'px' | 'fr' | 'auto' | 'minmax';
export const TRACK_KINDS: readonly TrackKind[] = ['px', 'fr', 'auto', 'minmax'];
/** Keterangan pilihan jenis track (popover pemilih jenis, desain e1lVR kartu a). */
export const TRACK_KIND_HINT: Readonly<Record<TrackKind, string>> = {
  px: 'Fixed width',
  fr: 'Share of free space',
  auto: 'Fits its content',
  minmax: 'Clamp between min and max',
};
/** Track baru saat Add: kolom `1fr`, baris `auto` (desain e1lVR spec note "One undo step"). */
export const NEW_TRACK: Readonly<Record<TrackAxis, GridTrack>> = { gridTemplateColumns: { fr: 1 }, gridTemplateRows: 'auto' };
/** Daftar bergulir sesudah 8 baris (max-height 252). */
export const TRACK_ROWS_VISIBLE = 8;
/** 1rem = 16 px (aturan yang sama dengan impor CSS variables). */
const ROOT_PX = 16;

type Fr = { fr: number };
type MinMax = { minmax: [number | 'auto', number | Fr | 'auto'] };
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isFr = (v: unknown): v is Fr => isObj(v) && isNum(v.fr);
const isMinMax = (v: unknown): v is MinMax => isObj(v) && Array.isArray(v.minmax) && v.minmax.length === 2;

/** Jenis track tersimpan; bentuk tak dikenal → undefined. */
export function trackKind(t: unknown): TrackKind | undefined {
  if (isNum(t)) return 'px';
  if (t === 'auto') return 'auto';
  if (isFr(t)) return 'fr';
  if (isMinMax(t)) return 'minmax';
  return undefined;
}

/** Track → teks CSS (`200px`, `1fr`, `auto`, `minmax(120px, 1fr)`); tak terpetakan → `?`. */
export const trackCss = (t: unknown): string => gridTrackCss(t) ?? '?';

/** Daftar track tersimpan sumbu `axis` (tanpa template → kosong). */
export const tracksOf = (n: Record<string, unknown>, axis: TrackAxis): GridTrack[] => (Array.isArray(n[axis]) ? (n[axis] as GridTrack[]) : []);

/** Baris pratinjau CSS di bawah daftar (`1fr 200px minmax(120px, 1fr)`); kosong → ''. */
export const templatePreview = (tracks: readonly unknown[]): string => tracks.map(trackCss).join(' ');

const round = (n: number, d = 2) => Math.round(n * 10 ** d) / 10 ** d;

/** Satu ukuran CSS → px/fr/auto. Angka tanpa unit = `bare`. */
type Size = { px: number } | { fr: number } | { auto: true } | { bare: number };
function parseSize(raw: string): Size | undefined {
  const t = raw.trim().toLowerCase();
  if (t === 'auto') return { auto: true };
  const m = /^(-?(?:\d+\.?\d*|\.\d+))(px|fr|rem|em)?$/.exec(t);
  if (!m) return undefined;
  const n = Number(m[1]);
  if (!Number.isFinite(n)) return undefined;
  switch (m[2]) {
    case 'px':
      return { px: n };
    case 'fr':
      return { fr: n };
    case 'rem':
    case 'em':
      return { px: round(n * ROOT_PX) };
    default:
      return { bare: n };
  }
}

export type TrackParse = { track: GridTrack; note?: string } | { error: string };

const FR_ERROR = 'fr must be greater than 0.';
/** px negatif dijepit ke 0 saat commit (desain e1lVR kartu c). */
const clampPx = (n: number) => Math.max(0, round(n));

/** Batas minmax dari teks: min = px|auto (CSS melarang fr), max = px|fr|auto. */
function parseBound(raw: string, which: 'min' | 'max', bareAs: 'px' | 'fr'): { value: number | Fr | 'auto' } | { error: string } {
  const s = parseSize(raw);
  if (!s) return { error: `Type a number, ${which === 'min' ? 'px or auto' : 'px, fr or auto'}.` };
  if ('auto' in s) return { value: 'auto' };
  const fr = 'fr' in s ? s.fr : 'bare' in s && bareAs === 'fr' ? s.bare : undefined;
  if (fr !== undefined) {
    if (which === 'min') return { error: 'fr can’t be a minimum — use px or auto.' };
    if (!(fr > 0)) return { error: FR_ERROR };
    return { value: { fr: round(fr) } };
  }
  const px = 'px' in s ? s.px : (s as { bare: number }).bare;
  return { value: clampPx(px) };
}

/**
 * Teks kolom nilai → track (desain e1lVR kartu d "Type a unit to switch"): angka tanpa unit = jenis saat ini
 * (`240` pada px → 240, pada fr → `{fr:240}`), `240px` → 240, `2fr` → `{fr:2}`, `auto`, `minmax(100px, 1fr)`,
 * `1.5rem` → 24. fr ≤ 0 → error; px negatif dijepit 0; teks bukan angka/unit → error (pemanggil memulihkan nilai).
 */
export function parseTrackInput(text: string, current: GridTrack): TrackParse {
  const t = text.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!t) return { error: 'Type a size like 200px, 1fr, auto or minmax(120px, 1fr).' };
  const mm = /^minmax\((.+),(.+)\)$/.exec(t);
  if (mm) {
    const lo = parseBound(mm[1]!, 'min', 'px');
    if ('error' in lo) return lo;
    const hi = parseBound(mm[2]!, 'max', 'px');
    if ('error' in hi) return hi;
    return { track: { minmax: [lo.value as number | 'auto', hi.value] } };
  }
  const s = parseSize(t);
  if (!s) return { error: 'Not a size — use a number, px, fr, rem, auto or minmax(…).' };
  if ('auto' in s) return { track: 'auto' };
  const kind = trackKind(current);
  const asFr = 'fr' in s || ('bare' in s && kind === 'fr');
  const n = 'fr' in s ? s.fr : 'px' in s ? s.px : s.bare;
  if (asFr) return n > 0 ? { track: { fr: round(n) } } : { error: FR_ERROR };
  return n < 0 ? { track: 0, note: 'Clamped to 0.' } : { track: clampPx(n) };
}

/**
 * Ganti batas minmax (`side` 0 = min, 1 = max) dari teks kolom min/max; angka tanpa unit mengikuti jenis batas saat
 * ini (max `{fr}` → fr).
 */
export function parseMinMaxSide(text: string, current: GridTrack, side: 0 | 1): TrackParse {
  const cur: MinMax = isMinMax(current) ? current : { minmax: ['auto', { fr: 1 }] };
  const bound = parseBound(text, side === 0 ? 'min' : 'max', side === 1 && isFr(cur.minmax[1]) ? 'fr' : 'px');
  if ('error' in bound) return bound;
  const next: MinMax = { minmax: [...cur.minmax] as MinMax['minmax'] };
  next.minmax[side] = bound.value as never;
  return { track: next };
}

/**
 * Ganti jenis track (pemilih jenis, desain e1lVR kartu a): angka dipertahankan bila cocok; `1fr → px` TIDAK memakai 1,
 * melainkan lebar terukur track (`renderedPx`, fallback 100). minmax dari px/fr memakai nilai itu sebagai batas.
 */
export function switchKind(t: GridTrack, kind: TrackKind, renderedPx?: number): GridTrack {
  const cur = trackKind(t);
  if (cur === kind) return t;
  const measured = renderedPx !== undefined && Number.isFinite(renderedPx) && renderedPx >= 0 ? Math.round(renderedPx) : 100;
  switch (kind) {
    case 'auto':
      return 'auto';
    case 'px':
      if (isMinMax(t) && isNum(t.minmax[0])) return t.minmax[0];
      return measured;
    case 'fr':
      if (isMinMax(t) && isFr(t.minmax[1])) return { fr: t.minmax[1].fr };
      return { fr: 1 };
    case 'minmax':
      if (isNum(t)) return { minmax: [t, { fr: 1 }] };
      if (isFr(t)) return { minmax: ['auto', { fr: t.fr }] };
      return { minmax: ['auto', { fr: 1 }] };
  }
}

/** Peringatan (bukan error) minmax min > max keduanya px (desain e1lVR kartu c). */
export function minMaxWarning(t: unknown): string | undefined {
  if (!isMinMax(t)) return undefined;
  const [lo, hi] = t.minmax;
  return isNum(lo) && isNum(hi) && lo > hi ? `Min is larger than max — the browser sizes this track at ${lo}px.` : undefined;
}

/**
 * Langkah ↑/↓ kolom nilai: ±1, Shift ±10, Alt ±0.1 untuk fr. px dijepit ≥ 0, fr ≥ 0.1 (fr harus > 0). `auto`/minmax
 * tidak berubah (kolom min/max punya langkah sendiri lewat `stepBound`).
 */
export function stepTrack(t: GridTrack, dir: 1 | -1, mods: { shift?: boolean; alt?: boolean } = {}): GridTrack {
  if (isNum(t)) return clampPx(t + dir * (mods.shift ? 10 : 1));
  if (isFr(t)) return { fr: Math.max(0.1, round(t.fr + dir * (mods.alt ? 0.1 : mods.shift ? 10 : 1))) };
  return t;
}

export type TrackListPlan = { tracks: GridTrack[] | null } | { error: string };

/** Tambah track di akhir (`NEW_TRACK`); penuh (GRID_TRACKS_MAX) → error. */
export function addTrack(tracks: readonly GridTrack[], axis: TrackAxis): TrackListPlan {
  if (tracks.length >= GRID_TRACKS_MAX) return { error: `${GRID_TRACKS_MAX} tracks max` };
  return { tracks: [...tracks, structuredClone(NEW_TRACK[axis])] };
}

/**
 * Hapus track `i`. Kolom minimal 1 (track terakhir tidak bisa dihapus); baris terakhir dihapus → template baris
 * dikosongkan (`null`, state "Auto").
 */
export function removeTrack(tracks: readonly GridTrack[], axis: TrackAxis, i: number): TrackListPlan {
  if (i < 0 || i >= tracks.length) return { error: 'No such track.' };
  if (tracks.length === 1) return axis === 'gridTemplateColumns' ? { error: 'A grid needs at least one column.' } : { tracks: null };
  return { tracks: tracks.filter((_, j) => j !== i) };
}

/** Ganti track `i` dengan `t`. */
export const replaceTrack = (tracks: readonly GridTrack[], i: number, t: GridTrack): GridTrack[] => tracks.map((x, j) => (j === i ? t : x));

/** Op: tulis seluruh array sumbu ke setiap target (null = hapus template). Satu op `update` per node = satu commit. */
export function setTracksOps(targets: readonly DesignTarget[], axis: TrackAxis, tracks: readonly GridTrack[] | null): DocOp[] {
  if (tracks && (tracks.length < 1 || tracks.length > GRID_TRACKS_MAX)) return [];
  return opsFor(targets, () => ({ [axis]: tracks ? structuredClone([...tracks]) : null }));
}

/**
 * Keadaan daftar sumbu untuk seleksi: sama di semua target → daftar; beda → mixed (desain e1lVR kartu e: "Editing
 * applies one list to both") dengan daftar target pertama sebagai usulan.
 */
export function readTracks(targets: readonly DesignTarget[], axis: TrackAxis): { mixed: false; tracks: GridTrack[] } | { mixed: true; first: GridTrack[]; firstName: string } {
  const first = targets[0];
  if (!first) return { mixed: false, tracks: [] };
  const list = tracksOf(first.stored, axis);
  if (targets.some((t) => !sameValue(tracksOf(t.stored, axis), list))) return { mixed: true, first: list, firstName: first.name };
  return { mixed: false, tracks: list };
}

// ---------------------------------------------------------------------------
// Pita track di canvas (desain T1eNQ8 "Hovering a track row highlights its band")
// ---------------------------------------------------------------------------

/**
 * Ukuran track terhitung dari `getComputedStyle(el).gridTemplateColumns|Rows` (browser mengembalikan daftar px,
 * mis. `"120px 200px 96.5px"`); nilai bukan px (layout belum ada) → kosong.
 */
export function computedTrackSizes(template: string): number[] {
  const parts = template.trim().split(/\s+/).filter(Boolean);
  const out: number[] = [];
  for (const p of parts) {
    const m = /^(-?\d*\.?\d+)px$/.exec(p);
    if (!m) return [];
    out.push(Number(m[1]));
  }
  return out;
}

/**
 * Pita setiap track di sepanjang sumbu (koordinat lokal kotak konten, px CSS tanpa skala): mulai di `start`
 * (border + padding), track dipisah `gap`.
 */
export function trackBands(sizes: readonly number[], gap: number, start: number): { offset: number; size: number }[] {
  let at = start;
  return sizes.map((size) => {
    const band = { offset: at, size };
    at += size + (Number.isFinite(gap) ? gap : 0);
    return band;
  });
}
