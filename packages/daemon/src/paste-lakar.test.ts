// spec-clipboard-internal tests: Lakar clipboard envelope importer: stored nodes are carried whole with their ids (the
// paste route gives new IDs with remapIdsDeep, spec-paste-id-uniqueness), non-node children are dropped, the multi-root
// wrapper (absolute bbox / hug column), and rejection of foreign payloads.
import { describe, expect, it } from 'vitest';
import { LakarImportError, importLakar } from './paste/lakar.js';

const env = (nodes: unknown[]) => JSON.stringify({ $lakar: 1, nodes });

const rect = (over: Record<string, unknown> = {}) => ({ id: 'R1', type: 'rect', name: 'Rect', x: 10, y: 20, width: 40, height: 24, fills: [{ type: 'solid', color: '#fff' }], ...over });

describe('importLakar', () => {
  it('one node: properties intact, id comes along (replaced by the paste route)', () => {
    const { node, report } = importLakar(env([rect()]));
    expect(node).toMatchObject({ id: 'R1', type: 'rect', name: 'Rect', x: 10, y: 20, width: 40, height: 24 });
    expect(report).toEqual({ kind: 'lakar', layers: 1, autoLayout: 0, texts: 0, vectors: 0, dropped: [] });
  });

  it('children and slot contents are carried whole with ids; non-node children are dropped', () => {
    const frame = { id: 'F1', type: 'frame', name: 'F', layout: 'column', children: [rect({ id: 'R9' }), { id: 'T1', type: 'text', name: 'T', content: 'hi' }, { not: 'node' }] };
    const inst = { id: 'I1', type: 'instance', name: 'Card', componentId: 'M1', slots: { body: [rect({ id: 'S1' })] } };
    const { node, report } = importLakar(env([frame]));
    expect(node.children!.map((c) => c.id)).toEqual(['R9', 'T1']);
    expect(importLakar(env([inst])).node).toEqual(inst);
    expect(report.autoLayout).toBe(1);
    expect(report.texts).toBe(1);
  });

  it('several roots with x/y: wrapped in a none frame, normalized to 0,0 with the bbox', () => {
    const { node } = importLakar(env([rect({ id: 'A', x: 100, y: 50, width: 40, height: 20 }), rect({ id: 'B', x: 130, y: 90, width: 30, height: 30 })]));
    expect(node).toMatchObject({ type: 'frame', layout: 'none', name: 'Pasted 2 layers' });
    const [a, b] = node.children!;
    expect(a).toMatchObject({ x: 0, y: 0, position: 'absolute' });
    expect(b).toMatchObject({ x: 30, y: 40, position: 'absolute' });
    expect(node.width).toBe(60); // 30 + 30
    expect(node.height).toBe(70); // 40 + 30
  });

  it('roots without x/y (flow children): wrapped in a hug column, order kept', () => {
    const { x: _ax, y: _ay, ...a } = rect({ id: 'A', name: 'First' });
    const { x: _bx, y: _by, ...b } = rect({ id: 'B', name: 'Second' });
    const { node } = importLakar(env([a, b]));
    expect(node).toMatchObject({ type: 'frame', layout: 'column', width: 'hug', height: 'hug' });
    expect(node.children!.map((c) => c.name)).toEqual(['First', 'Second']);
  });

  it('rejects a foreign payload', () => {
    expect(() => importLakar('not json')).toThrow(LakarImportError);
    expect(() => importLakar('{"a":1}')).toThrow(LakarImportError);
    expect(() => importLakar('{"$lakar":1,"nodes":[]}')).toThrow(LakarImportError);
    expect(() => importLakar('{"$lakar":1,"nodes":[{"type":"rect"}]}')).toThrow(LakarImportError); // no name
  });
});
