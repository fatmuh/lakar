// Model editor track grid (spec-design-batch item 2, desain ui-polish-batch.pen T1eNQ8 + e1lVR).
import { describe, expect, it } from 'vitest';
import { GRID_TRACKS_MAX, type GridTrack } from '@lakar/schema';
import type { DesignTarget, Raw } from './designModel.js';
import {
  addTrack,
  computedTrackSizes,
  minMaxWarning,
  parseMinMaxSide,
  parseTrackInput,
  readTracks,
  removeTrack,
  setTracksOps,
  stepTrack,
  switchKind,
  templatePreview,
  trackBands,
  trackKind,
} from './gridTracks.js';

const t = (id: string, stored: Raw): DesignTarget => ({ id, type: 'frame', name: id, stored: { id, ...stored }, resolved: { id, ...stored }, parentLayout: 'column' });

describe('jenis track dan pratinjau CSS', () => {
  it('trackKind + templatePreview untuk keempat jenis', () => {
    const list: GridTrack[] = [80, { fr: 1 }, 'auto', { minmax: ['auto', { fr: 2 }] }, { minmax: [120, 'auto'] }];
    expect(list.map(trackKind)).toEqual(['px', 'fr', 'auto', 'minmax', 'minmax']);
    expect(templatePreview(list)).toBe('80px 1fr auto minmax(auto, 2fr) minmax(120px, auto)');
  });
});

describe('parseTrackInput — ketik unit untuk ganti jenis (desain e1lVR kartu d)', () => {
  it('angka tanpa unit mengikuti jenis saat ini; unit mengganti jenis; rem ×16', () => {
    expect(parseTrackInput('240', 100)).toEqual({ track: 240 });
    expect(parseTrackInput('3', { fr: 1 })).toEqual({ track: { fr: 3 } });
    expect(parseTrackInput('240px', { fr: 1 })).toEqual({ track: 240 });
    expect(parseTrackInput('2fr', 100)).toEqual({ track: { fr: 2 } });
    expect(parseTrackInput('auto', 100)).toEqual({ track: 'auto' });
    expect(parseTrackInput('minmax(100px,1fr)', 'auto')).toEqual({ track: { minmax: [100, { fr: 1 }] } });
    expect(parseTrackInput('minmax(auto, 300px)', 'auto')).toEqual({ track: { minmax: ['auto', 300] } });
    expect(parseTrackInput('1.5rem', 100)).toEqual({ track: 24 });
  });

  it('validasi: fr = 0 error, px negatif dijepit 0, teks bukan ukuran error, fr sebagai min ditolak', () => {
    expect(parseTrackInput('0', { fr: 1 })).toEqual({ error: 'fr must be greater than 0.' });
    expect(parseTrackInput('0fr', 100)).toEqual({ error: 'fr must be greater than 0.' });
    expect(parseTrackInput('-40', 100)).toEqual({ track: 0, note: 'Clamped to 0.' });
    expect(parseTrackInput('wide', 100)).toHaveProperty('error');
    expect(parseTrackInput('', 100)).toHaveProperty('error');
    expect(parseTrackInput('minmax(1fr, 2fr)', 'auto')).toHaveProperty('error');
  });

  it('parseMinMaxSide: min px|auto, max mengikuti fr bila max saat ini fr', () => {
    const cur: GridTrack = { minmax: [120, { fr: 1 }] };
    expect(parseMinMaxSide('80', cur, 0)).toEqual({ track: { minmax: [80, { fr: 1 }] } });
    expect(parseMinMaxSide('auto', cur, 0)).toEqual({ track: { minmax: ['auto', { fr: 1 }] } });
    expect(parseMinMaxSide('2', cur, 1)).toEqual({ track: { minmax: [120, { fr: 2 }] } });
    expect(parseMinMaxSide('300px', cur, 1)).toEqual({ track: { minmax: [120, 300] } });
    expect(parseMinMaxSide('1fr', cur, 0)).toHaveProperty('error');
  });

  it('minMaxWarning: min > max (keduanya px) → peringatan, bukan error', () => {
    expect(minMaxWarning({ minmax: [300, 200] })).toBe('Min is larger than max — the browser sizes this track at 300px.');
    expect(minMaxWarning({ minmax: [100, 200] })).toBeUndefined();
    expect(minMaxWarning({ minmax: ['auto', { fr: 1 }] })).toBeUndefined();
  });
});

describe('switchKind — pemilih jenis (desain e1lVR kartu a)', () => {
  it('1fr → px memakai lebar terukur track, bukan 1; tanpa ukuran → 100', () => {
    expect(switchKind({ fr: 1 }, 'px', 187.6)).toBe(188);
    expect(switchKind({ fr: 1 }, 'px')).toBe(100);
  });
  it('angka dipertahankan bila cocok: px/fr → minmax, minmax → px/fr', () => {
    expect(switchKind(200, 'minmax')).toEqual({ minmax: [200, { fr: 1 }] });
    expect(switchKind({ fr: 2 }, 'minmax')).toEqual({ minmax: ['auto', { fr: 2 }] });
    expect(switchKind({ minmax: [120, { fr: 3 }] }, 'px')).toBe(120);
    expect(switchKind({ minmax: [120, { fr: 3 }] }, 'fr')).toEqual({ fr: 3 });
    expect(switchKind(200, 'fr')).toEqual({ fr: 1 });
    expect(switchKind(200, 'auto')).toBe('auto');
    expect(switchKind('auto', 'auto')).toBe('auto');
  });
});

describe('langkah ↑/↓', () => {
  it('px ±1 / Shift ±10 dijepit ≥ 0; fr Alt ±0.1, minimal 0.1', () => {
    expect(stepTrack(10, 1)).toBe(11);
    expect(stepTrack(5, -1, { shift: true })).toBe(0);
    expect(stepTrack({ fr: 1 }, 1, { alt: true })).toEqual({ fr: 1.1 });
    expect(stepTrack({ fr: 0.1 }, -1, { alt: true })).toEqual({ fr: 0.1 });
    expect(stepTrack('auto', 1)).toBe('auto');
  });
});

describe('daftar: tambah, hapus, batas, mixed, op', () => {
  it('Add menambah 1fr (kolom) / auto (baris); 24 track → error "24 tracks max"', () => {
    expect(addTrack([{ fr: 1 }], 'gridTemplateColumns')).toEqual({ tracks: [{ fr: 1 }, { fr: 1 }] });
    expect(addTrack([], 'gridTemplateRows')).toEqual({ tracks: ['auto'] });
    const full = Array.from({ length: GRID_TRACKS_MAX }, () => ({ fr: 1 }));
    expect(addTrack(full, 'gridTemplateColumns')).toEqual({ error: '24 tracks max' });
  });

  it('kolom terakhir tidak bisa dihapus; baris terakhir → template kosong (null)', () => {
    expect(removeTrack([{ fr: 1 }], 'gridTemplateColumns', 0)).toHaveProperty('error');
    expect(removeTrack([40], 'gridTemplateRows', 0)).toEqual({ tracks: null });
    expect(removeTrack([1, 2, 3], 'gridTemplateColumns', 1)).toEqual({ tracks: [1, 3] });
  });

  it('setTracksOps menulis seluruh array sumbu dalam satu update per node; null menghapus template', () => {
    const a = t('a', { gridTemplateColumns: [{ fr: 1 }] });
    expect(setTracksOps([a], 'gridTemplateColumns', [{ fr: 1 }, 200])).toEqual([{ op: 'update', id: 'a', patch: { gridTemplateColumns: [{ fr: 1 }, 200] } }]);
    expect(setTracksOps([t('b', { gridTemplateRows: [40] })], 'gridTemplateRows', null)).toEqual([{ op: 'update', id: 'b', patch: { gridTemplateRows: null } }]);
    // Tidak berubah → tanpa op.
    expect(setTracksOps([a], 'gridTemplateColumns', [{ fr: 1 }])).toEqual([]);
    expect(setTracksOps([a], 'gridTemplateColumns', [])).toEqual([]);
  });

  it('readTracks: daftar beda antar grid → mixed dengan usulan daftar grid pertama', () => {
    const row = t('Row', { gridTemplateColumns: [{ fr: 1 }, 200, 'auto'] });
    const cards = t('Cards', { gridTemplateColumns: [{ fr: 1 }, { fr: 1 }] });
    expect(readTracks([row, cards], 'gridTemplateColumns')).toEqual({ mixed: true, first: [{ fr: 1 }, 200, 'auto'], firstName: 'Row' });
    expect(readTracks([row], 'gridTemplateColumns')).toEqual({ mixed: false, tracks: [{ fr: 1 }, 200, 'auto'] });
  });
});

describe('pita canvas', () => {
  it('computedTrackSizes membaca daftar px terhitung browser; selain px → kosong', () => {
    expect(computedTrackSizes('120px 200px 96.5px')).toEqual([120, 200, 96.5]);
    expect(computedTrackSizes('none')).toEqual([]);
    expect(computedTrackSizes('1fr 200px')).toEqual([]);
  });
  it('trackBands: mulai di border+padding, dipisah gap', () => {
    expect(trackBands([100, 50, 80], 10, 16)).toEqual([
      { offset: 16, size: 100 },
      { offset: 126, size: 50 },
      { offset: 186, size: 80 },
    ]);
  });
});
