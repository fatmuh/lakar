// Tes spec-clipboard-internal: importer envelope clipboard Lakar — node tersimpan dibawa utuh beserta id (route paste
// yang memberi ID baru lewat remapIdsDeep, spec-paste-id-uniqueness), anak bukan-node dibuang, pembungkus
// multi-akar (bbox absolut / kolom hug), dan penolakan payload asing.
import { describe, expect, it } from 'vitest';
import { LakarImportError, importLakar } from './paste/lakar.js';

const env = (nodes: unknown[]) => JSON.stringify({ $lakar: 1, nodes });

const rect = (over: Record<string, unknown> = {}) => ({ id: 'R1', type: 'rect', name: 'Rect', x: 10, y: 20, width: 40, height: 24, fills: [{ type: 'solid', color: '#fff' }], ...over });

describe('importLakar', () => {
  it('satu node: properti utuh, id ikut (diganti route paste)', () => {
    const { node, report } = importLakar(env([rect()]));
    expect(node).toMatchObject({ id: 'R1', type: 'rect', name: 'Rect', x: 10, y: 20, width: 40, height: 24 });
    expect(report).toEqual({ kind: 'lakar', layers: 1, autoLayout: 0, texts: 0, vectors: 0, dropped: [] });
  });

  it('children dan isi slot dibawa utuh beserta id; anak bukan-node dibuang', () => {
    const frame = { id: 'F1', type: 'frame', name: 'F', layout: 'column', children: [rect({ id: 'R9' }), { id: 'T1', type: 'text', name: 'T', content: 'hi' }, { bukan: 'node' }] };
    const inst = { id: 'I1', type: 'instance', name: 'Kartu', componentId: 'M1', slots: { body: [rect({ id: 'S1' })] } };
    const { node, report } = importLakar(env([frame]));
    expect(node.children!.map((c) => c.id)).toEqual(['R9', 'T1']);
    expect(importLakar(env([inst])).node).toEqual(inst);
    expect(report.autoLayout).toBe(1);
    expect(report.texts).toBe(1);
  });

  it('banyak akar ber-x/y: dibungkus frame none, dinormalisasi ke 0,0 dengan bbox', () => {
    const { node } = importLakar(env([rect({ id: 'A', x: 100, y: 50, width: 40, height: 20 }), rect({ id: 'B', x: 130, y: 90, width: 30, height: 30 })]));
    expect(node).toMatchObject({ type: 'frame', layout: 'none', name: 'Pasted 2 layers' });
    const [a, b] = node.children!;
    expect(a).toMatchObject({ x: 0, y: 0, position: 'absolute' });
    expect(b).toMatchObject({ x: 30, y: 40, position: 'absolute' });
    expect(node.width).toBe(60); // 30 + 30
    expect(node.height).toBe(70); // 40 + 30
  });

  it('akar tanpa x/y (anak flow): dibungkus kolom hug, urutan terjaga', () => {
    const { x: _ax, y: _ay, ...a } = rect({ id: 'A', name: 'Pertama' });
    const { x: _bx, y: _by, ...b } = rect({ id: 'B', name: 'Kedua' });
    const { node } = importLakar(env([a, b]));
    expect(node).toMatchObject({ type: 'frame', layout: 'column', width: 'hug', height: 'hug' });
    expect(node.children!.map((c) => c.name)).toEqual(['Pertama', 'Kedua']);
  });

  it('menolak payload asing', () => {
    expect(() => importLakar('bukan json')).toThrow(LakarImportError);
    expect(() => importLakar('{"a":1}')).toThrow(LakarImportError);
    expect(() => importLakar('{"$lakar":1,"nodes":[]}')).toThrow(LakarImportError);
    expect(() => importLakar('{"$lakar":1,"nodes":[{"type":"rect"}]}')).toThrow(LakarImportError); // tanpa name
  });
});
