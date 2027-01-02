// Internal override algebra + carry by name-path + subtree reset (spec-override-engine phase 1).
import { describe, expect, it } from 'vitest';
import {
  ROOT_NAME_PATH,
  carryOverridesByNamePath,
  flattenOverrides,
  groupOverrides,
  masterLayerIndex,
  mergeOverrideMaps,
  subtreeLayerKeys,
  type ChildNode,
  type InstanceNode,
} from './index.ts';

type Raw = Record<string, any>;
const frame = (id: string, name: string, children: ChildNode[] = []): ChildNode => ({ type: 'frame', id, name, x: 0, y: 0, width: 100, height: 100, children }) as unknown as ChildNode;
const text = (id: string, name: string): ChildNode => ({ type: 'text', id, name, x: 0, y: 0, width: 10, height: 10, content: id, size: 12 }) as unknown as ChildNode;
const inst = (id: string, name: string, componentId: string): InstanceNode => ({ type: 'instance', id, name, x: 0, y: 0, componentId }) as unknown as InstanceNode;
const resolver = (masters: Record<string, ChildNode>) => (i: InstanceNode) => masters[`${i.id}:${i.componentId}`] ?? masters[i.componentId];

describe('internal flat override algebra', () => {
  it('flatten/group round-trip; null is a removing value, different from an absent property', () => {
    const nested = { Tttttt01: { content: 'A', color: null }, Ffffff01: { fills: [{ type: 'solid', color: '#fff' }] } };
    const flat = flattenOverrides(nested);
    expect(flat.get('Tttttt01|color')).toBeNull();
    expect(flat.has('Tttttt01|size')).toBe(false);
    expect(groupOverrides(flat)).toEqual(nested);
  });

  it('merge happens per property, not by replacing the whole layer entry', () => {
    const merged = mergeOverrideMaps(
      { Tttttt01: { content: 'A', size: 12, color: '#111111' } },
      { Tttttt01: { size: null }, Tttttt02: { content: 'B' } },
    );
    expect(groupOverrides(merged)).toEqual({ Tttttt01: { content: 'A', size: null, color: '#111111' }, Tttttt02: { content: 'B' } });
  });
});

describe('name-path master', () => {
  it('the root is <root>; duplicate sibling names get suffix #2/#3 in order; a nested instance stays a leaf', () => {
    const inner = frame('Mmmmmmm2', 'Inner', [text('Xxxxxxx1', 'Inner child')]);
    const j = inst('Jjjjjjj1', 'Slot', 'Ccccccc1');
    const root = frame('Mmmmmmm1', 'Root', [text('Aaaaaaa1', 'Item'), text('Aaaaaaa2', 'Item'), text('Aaaaaaa3', 'Item'), frame('Ffffff01', 'Group', [j, text('Uuuuuuu1', 'Leaf')])]);
    void inner;
    const ix = masterLayerIndex(root);
    expect(ix.byId.get(root.id)?.path).toEqual([...ROOT_NAME_PATH]);
    expect(ix.byId.get('Aaaaaaa2')?.path).toEqual(['<root>', 'Item#2']);
    expect(ix.byId.get('Aaaaaaa3')?.path).toEqual(['<root>', 'Item#3']);
    expect(ix.byId.get('Uuuuuuu1')?.path).toEqual(['<root>', 'Group', 'Leaf']);
    expect(ix.byId.get('Jjjjjjj1')?.path).toEqual(['<root>', 'Group', 'Slot']);
  });
});

describe('carry override by name-path', () => {
  it('root alias, direct layers and nested instance content are translated; undoing a drop is still the job of the whole inverse map', () => {
    const inner = frame('Ccccccc1', 'Inner', [text('Xxxxxxx1', 'Label')]);
    const source = frame('Sssssss1', 'Root', [text('Aaaaaaa1', 'Title'), frame('Ffffff01', 'Row', [text('Bbbbbbb1', 'Label'), inst('Jjjjjjj1', 'Part', 'Ccccccc1')])]);
    const target = frame('Tttttt01', 'Root', [text('Aaaaaaa2', 'Title'), frame('Ffffff02', 'Row', [text('Bbbbbbb2', 'Label'), inst('Jjjjjjj2', 'Part', 'Ccccccc1')])]);
    const r = carryOverridesByNamePath({
      sourceMaster: source,
      targetMaster: target,
      sourceAnchorId: 'Anchor001',
      targetAnchorId: 'Anchor002',
      overrides: {
        Anchor001: { fills: null },
        Sssssss1: { radius: 8 },
        Aaaaaaa1: { content: 'X' },
        Bbbbbbb1: { color: '#FF0000' },
        'Jjjjjjj1/Xxxxxxx1': { content: 'Inner' },
      },
      resolveInstance: resolver({ Ccccccc1: inner }),
    });
    expect(r.overrides).toEqual({
      Anchor002: { fills: null, radius: 8 },
      Aaaaaaa2: { content: 'X' },
      Bbbbbbb2: { color: '#FF0000' },
      'Jjjjjjj2/Xxxxxxx1': { content: 'Inner' },
    });
    expect(r.dropped).toEqual([]);
    expect(r.moved).toBe(5);
  });

  it('colliding root aliases are merged per property, the last override winning', () => {
    const source = frame('Sssssss1', 'Root', []);
    const target = frame('Tttttt01', 'Root', []);
    const r = carryOverridesByNamePath({
      sourceMaster: source,
      targetMaster: target,
      sourceAnchorId: 'Anchor001',
      targetAnchorId: 'Anchor002',
      overrides: { Anchor001: { fills: null, radius: 4 }, Sssssss1: { radius: 8, padding: 12 } },
      resolveInstance: resolver({}),
    });
    expect(r.overrides).toEqual({ Anchor002: { fills: null, radius: 8, padding: 12 } });
  });

  it('a nested instance with the same componentId but a different effective variant translates inner segments recursively', () => {
    const innerSolid = frame('Isolid001', 'Inner solid', [text('Xsolid001', 'Label')]) as Raw;
    const innerGhost = frame('Ighost001', 'Inner ghost', [text('Xghost001', 'Label')]) as Raw;
    innerSolid.variantOf = { set: 'part', props: { tone: 'solid' } };
    innerGhost.variantOf = { set: 'part', props: { tone: 'ghost' } };
    const js = inst('Jjjjjjj1', 'Part', 'Isolid001') as Raw;
    const jt = inst('Jjjjjjj2', 'Part', 'Isolid001') as Raw;
    jt.variant = { tone: 'ghost' };
    const source = frame('Sssssss1', 'Root', [js as InstanceNode]);
    const target = frame('Tttttt01', 'Root', [jt as InstanceNode]);
    const r = carryOverridesByNamePath({
      sourceMaster: source,
      targetMaster: target,
      sourceAnchorId: 'Sssssss1',
      targetAnchorId: 'Tttttt01',
      overrides: { 'Jjjjjjj1/Xsolid001': { content: 'inner' } },
      resolveInstance: (i) => (i.variant?.tone === 'ghost' ? (innerGhost as ChildNode) : (innerSolid as ChildNode)),
    });
    expect(r.overrides).toEqual({ 'Jjjjjjj2/Xghost001': { content: 'inner' } });
    expect(r.dropped).toEqual([]);
  });

  it('rename/different structure path and nested mismatch drop the whole key', () => {
    const inner = frame('Ccccccc1', 'Inner', [text('Xxxxxxx1', 'Label')]);
    const other = frame('Ccccccc2', 'Other', [text('Xxxxxxx2', 'Label')]);
    const source = frame('Sssssss1', 'Root', [text('Aaaaaaa1', 'Title'), inst('Jjjjjjj1', 'Part', 'Ccccccc1')]);
    const target = frame('Tttttt01', 'Root', [text('Aaaaaaa2', 'Renamed'), inst('Jjjjjjj2', 'Part', 'Ccccccc2')]);
    const r = carryOverridesByNamePath({
      sourceMaster: source,
      targetMaster: target,
      sourceAnchorId: 'Sssssss1',
      targetAnchorId: 'Tttttt01',
      overrides: { Aaaaaaa1: { content: 'X' }, 'Jjjjjjj1/Xxxxxxx1': { content: 'Y' }, Zzzzzzz1: { size: 1 } },
      resolveInstance: resolver({ 'Jjjjjjj1:Ccccccc1': inner, 'Jjjjjjj2:Ccccccc2': other, Ccccccc1: inner, Ccccccc2: other }),
    });
    expect(r.overrides).toEqual({});
    expect(r.dropped).toEqual([
      { key: 'Aaaaaaa1', reason: 'target-missing' },
      { key: 'Jjjjjjj1/Xxxxxxx1', reason: 'nested-mismatch' },
      { key: 'Zzzzzzz1', reason: 'source-missing' },
    ]);
  });
});

describe('subtree override keys', () => {
  it('descendants are computed from the master/nested instance tree, not a string prefix', () => {
    const inner = frame('Ccccccc1', 'Inner', [frame('Xxxxxxx1', 'Box', [text('Yyyyyyy1', 'Leaf')])]);
    const j = inst('Jjjjjjj1', 'Part', 'Ccccccc1');
    const root = frame('Mmmmmmm1', 'Root', [frame('Ffffff01', 'Group', [text('Uuuuuuu1', 'Leaf')]), j, text('Uxxyyyy1', 'Prefixed-looking')]);
    const res = resolver({ Ccccccc1: inner });
    expect([...subtreeLayerKeys(root, 'Ffffff01', res)].sort()).toEqual(['Ffffff01', 'Uuuuuuu1']);
    expect([...subtreeLayerKeys(root, 'Jjjjjjj1', res)].sort()).toEqual(['Jjjjjjj1', 'Jjjjjjj1/Xxxxxxx1', 'Jjjjjjj1/Yyyyyyy1']);
    expect(subtreeLayerKeys(root, 'Uuuuuuu1', res).has('Uxxyyyy1')).toBe(false);
    expect(subtreeLayerKeys(root, 'Mmmmmmm1', res).has('Jjjjjjj1/Yyyyyyy1')).toBe(true);
  });
});
