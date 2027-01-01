import { describe, expect, it } from 'vitest';
import { hugOps, type GeoNode } from './gesture.js';

const node = (type: string, layout: GeoNode['layout']): GeoNode => ({
  id: 'N',
  type,
  name: 'N',
  box: { x: 0, y: 0, w: 300, h: 200 },
  parentId: 'B',
  absolute: true,
  x: 0,
  y: 0,
  layout,
  children: [],
});

describe('dobel-klik handle auto layout → Hug (paritas Figma)', () => {
  it('sisi kiri/kanan → lebar hug; atas/bawah → tinggi hug; sudut → keduanya', () => {
    const al = node('frame', 'row');
    expect(hugOps(al, 'e')).toEqual([{ op: 'update', id: 'N', patch: { width: 'hug' } }]);
    expect(hugOps(al, 'w')).toEqual([{ op: 'update', id: 'N', patch: { width: 'hug' } }]);
    expect(hugOps(al, 's')).toEqual([{ op: 'update', id: 'N', patch: { height: 'hug' } }]);
    expect(hugOps(al, 'se')).toEqual([{ op: 'update', id: 'N', patch: { width: 'hug', height: 'hug' } }]);
  });

  it('board hanya tinggi; frame tanpa auto layout / shape → tanpa op', () => {
    expect(hugOps(node('board', 'column'), 'se')).toEqual([{ op: 'update', id: 'N', patch: { height: 'hug' } }]);
    expect(hugOps(node('board', 'column'), 'e')).toEqual([]);
    expect(hugOps(node('frame', 'none'), 'e')).toEqual([]);
    expect(hugOps(node('rect', undefined), 'e')).toEqual([]);
    expect(hugOps(undefined, 'e')).toEqual([]);
  });
});
