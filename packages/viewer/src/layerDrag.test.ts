// Drag baris Layers (paritas Figma): op move/update dari geometri halaman.
import { describe, expect, it } from 'vitest';
import type { GeoNode } from './gesture.js';
import { dropZone, layerDropOps } from './layerDrag.js';

const node = (id: string, type: string, box: [number, number, number, number], o: Partial<GeoNode> = {}): GeoNode => ({
  id,
  type,
  name: id,
  box: { x: box[0], y: box[1], w: box[2], h: box[3] },
  parentId: undefined,
  absolute: true,
  x: 0,
  y: 0,
  layout: 'none',
  children: [],
  ...o,
});
/** Board B1 (absolute) berisi a, b, c dan frame flow F berisi f1; board B2 kosong. */
function scene(): GeoNode[] {
  const b1 = node('B1', 'board', [0, 0, 400, 300]);
  const kids = ['a', 'b', 'c'].map((id, i) =>
    node(id, 'rect', [10 + i * 50, 10, 40, 40], {
      parentId: 'B1',
      x: 10 + i * 50,
      y: 10,
    }),
  );
  const f = node('F', 'frame', [200, 100, 100, 100], {
    parentId: 'B1',
    x: 200,
    y: 100,
    layout: 'column',
  });
  f.children = [node('f1', 'rect', [200, 100, 100, 20], { parentId: 'F', absolute: false })];
  b1.children = [...kids, f];
  const b2 = node('B2', 'board', [500, 0, 400, 300]);
  return [b1, b2];
}

describe('dropZone', () => {
  it('kontainer: atas/tengah/bawah; non-kontainer: dua bagian', () => {
    expect(dropZone(0.1, true)).toBe('before');
    expect(dropZone(0.5, true)).toBe('inside');
    expect(dropZone(0.9, true)).toBe('after');
    expect(dropZone(0.4, false)).toBe('before');
    expect(dropZone(0.6, false)).toBe('after');
  });
});

describe('layerDropOps', () => {
  it('urutan di parent sama: index akhir memperhitungkan posisi asal', () => {
    expect(layerDropOps(scene(), 'a', 'c', 'after')).toEqual([{ op: 'move', id: 'a', parentId: 'B1', index: 2 }]);
    expect(layerDropOps(scene(), 'c', 'a', 'before')).toEqual([{ op: 'move', id: 'c', parentId: 'B1', index: 0 }]);
    expect(layerDropOps(scene(), 'a', 'b', 'before')).toEqual([]);
  });
  it('ke kontainer flow: move + posisi absolute dilepas', () => {
    expect(layerDropOps(scene(), 'a', 'F', 'inside')).toEqual([
      { op: 'move', id: 'a', parentId: 'F' },
      { op: 'update', id: 'a', patch: { position: null, x: null, y: null } },
    ]);
  });
  it('ke board lain: move + absolute di posisi visual relatif board baru', () => {
    expect(layerDropOps(scene(), 'b', 'B2', 'before')).toEqual([
      { op: 'move', id: 'b', parentId: 'B2' },
      {
        op: 'update',
        id: 'b',
        patch: { position: 'absolute', x: -440, y: 10 },
      },
    ]);
  });
  it('anak flow keluar ke board: jadi absolute di posisinya', () => {
    expect(layerDropOps(scene(), 'f1', 'c', 'after')).toEqual([
      { op: 'move', id: 'f1', parentId: 'B1', index: 3 },
      {
        op: 'update',
        id: 'f1',
        patch: { position: 'absolute', x: 200, y: 100 },
      },
    ]);
  });
  it('board diurutkan di antara board; node ke dalam dirinya sendiri / board ke dalam node ditolak', () => {
    expect(layerDropOps(scene(), 'B1', 'B2', 'after')).toEqual([{ op: 'move', id: 'B1', parentId: null, index: 1 }]);
    expect(layerDropOps(scene(), 'B1', 'a', 'before')).toBeUndefined();
    expect(layerDropOps(scene(), 'F', 'f1', 'before')).toBeUndefined();
    expect(layerDropOps(scene(), 'a', 'b', 'inside')).toBeUndefined();
  });
});

describe('layerDropOps — node bebas di halaman (v20)', () => {
  /** scene() + node bebas R (rect di halaman 1000,0) setelah B2. */
  const withFree = () => [...scene(), node('R', 'rect', [1000, 0, 60, 30], { x: 1000, y: 0 })];

  it('node bebas diurutkan di antara akar halaman; board boleh sebelum/sesudah node bebas', () => {
    expect(layerDropOps(withFree(), 'R', 'B1', 'before')).toEqual([{ op: 'move', id: 'R', parentId: null, index: 0 }]);
    expect(layerDropOps(withFree(), 'B1', 'R', 'after')).toEqual([{ op: 'move', id: 'B1', parentId: null, index: 2 }]);
  });

  it('anak board diletakkan sebelum node bebas → keluar ke halaman di posisi visualnya', () => {
    expect(layerDropOps(withFree(), 'a', 'R', 'before')).toEqual([
      { op: 'move', id: 'a', parentId: null, index: 2 },
      {
        op: 'update',
        id: 'a',
        patch: { position: 'absolute', x: 10, y: 10, constraints: null },
      },
    ]);
  });

  it('node bebas ke dalam board → move + absolute relatif board', () => {
    expect(layerDropOps(withFree(), 'R', 'B2', 'inside')).toEqual([
      { op: 'move', id: 'R', parentId: 'B2' },
      { op: 'update', id: 'R', patch: { position: 'absolute', x: 500, y: 0 } },
    ]);
  });
});
