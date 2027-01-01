import { describe, expect, it } from 'vitest';
import type { LakarDocument } from '@lakar/schema';
import { componentInfo } from './componentModel.js';
import { pickInstances, pickText, selectionMasters, swapCandidates, swapOps, swappableInstances } from './componentSwap.js';

type Obj = Record<string, unknown>;
const text = (id: string, name: string, extra: Obj = {}) => ({ id, type: 'text', name, content: name, size: 12, family: 'Inter', color: '#000000', ...extra });
const frame = (id: string, name: string, children: unknown[], extra: Obj = {}) => ({ id, type: 'frame', name, width: 100, height: 40, children, ...extra });
const inst = (id: string, name: string, componentId: string, extra: Obj = {}) => ({ id, type: 'instance', name, componentId, ...extra });
const comp = (props: unknown[] = [], slots: unknown[] = []) => ({ component: { props, slots } });
const label = { name: 'label', type: 'text', default: 'Go', binds: [] };

/** Components page (Button, Link, Chip, Card holding a Button) and Home page (instances). */
function doc(home: unknown[], more: unknown[] = []): LakarDocument {
  return {
    rev: 1,
    pages: [
      {
        id: 'PageComp',
        name: 'Components',
        children: [
          {
            id: 'BoardCmp', type: 'board', name: 'Kit', x: 0, y: 0, width: 800, height: 800,
            children: [
              frame('ButtonAA', 'Button', [text('BtnLabel', 'Label'), text('BtnHintA', 'Hint')], comp([label, { name: 'tone', type: 'enum', options: ['solid', 'soft'], default: 'solid', binds: [] }, { name: 'icon', type: 'boolean', default: true, binds: [] }], [{ name: 'extra', nodeId: 'BtnHintA' }])),
              frame('LinkAAAA', 'Link', [text('LnkLabel', 'Label')], comp([label, { name: 'tone', type: 'enum', options: ['solid', 'plain'], default: 'plain', binds: [] }, { name: 'icon', type: 'text', default: '', binds: [] }])),
              frame('PanelAAA', 'Panel', [frame('PanelExt', 'Extra', [])], comp([], [{ name: 'extra', nodeId: 'PanelExt' }])),
              text('ChipAAAA', 'Chip', comp()),
              frame('CardAAAA', 'Card', [inst('CardBtnA', 'Button', 'ButtonAA')], comp()),
              ...more,
            ],
          },
        ],
      },
      { id: 'PageHome', name: 'Home', children: [{ id: 'BoardHom', type: 'board', name: 'Home', x: 0, y: 0, width: 400, height: 400, children: home }] },
    ],
  } as unknown as LakarDocument;
}
const swap = (d: LakarDocument, ids: string[], to: string) => {
  const r = swapOps(d, componentInfo(d), ids, to);
  if ('error' in r) throw new Error(r.error);
  return r;
};
const patchOf = (d: LakarDocument, to: string, id = 'InstAAAA') => (swap(d, [id], to).ops[0] as { patch: Obj }).patch;

describe('swapOps', () => {
  it('props with matching name, type, and valid value come along; the rest are dropped', () => {
    const d = doc([inst('InstAAAA', 'Save', 'ButtonAA', { props: { label: 'Save', tone: 'soft', icon: false } })]);
    expect(patchOf(d, 'LinkAAAA')).toEqual({ componentId: 'LinkAAAA', props: { label: 'Save' } });
    // `tone: solid` exists in both components; all props come along except `icon`, which changes type.
    const e = doc([inst('InstAAAA', 'Save', 'ButtonAA', { props: { tone: 'solid' } })]);
    expect(patchOf(e, 'LinkAAAA')).toEqual({ componentId: 'LinkAAAA' });
  });

  it('overrides move to same-named layers; unmatched layers are dropped', () => {
    const d = doc([inst('InstAAAA', 'Save', 'ButtonAA', { overrides: { BtnLabel: { content: 'Save' }, BtnHintA: { content: 'x' }, ButtonAA: { opacity: 0.5 } } })]);
    expect(patchOf(d, 'LinkAAAA').overrides).toEqual({ LnkLabel: { content: 'Save' }, LinkAAAA: { opacity: 0.5 } });
  });

  it('properties invalid on the target layer are dropped (frame → text)', () => {
    const d = doc([inst('InstAAAA', 'Save', 'ButtonAA', { overrides: { ButtonAA: { opacity: 0.5, layout: 'row' } } })]);
    expect(patchOf(d, 'ChipAAAA').overrides).toEqual({ ChipAAAA: { opacity: 0.5 } });
    const e = doc([inst('InstAAAA', 'Save', 'ButtonAA', { overrides: { ButtonAA: { layout: 'row' } } })]);
    expect(patchOf(e, 'ChipAAAA').overrides).toBeNull();
  });

  it('the default name follows the new component; a user-changed name stays', () => {
    expect(patchOf(doc([inst('InstAAAA', 'Button', 'ButtonAA')]), 'LinkAAAA').name).toBe('Link');
    expect(patchOf(doc([inst('InstAAAA', 'Save', 'ButtonAA')]), 'LinkAAAA')).not.toHaveProperty('name');
  });

  it('same-named slot contents stay (without rewriting); unmatched slots are dropped and counted', () => {
    const d = doc([inst('InstAAAA', 'Save', 'ButtonAA', { slots: { extra: [text('SlotText', 'Mine')] } })]);
    expect(swap(d, ['InstAAAA'], 'PanelAAA')).toMatchObject({ lostSlots: 0, ops: [{ patch: { componentId: 'PanelAAA' } }] });
    expect(patchOf(d, 'PanelAAA')).not.toHaveProperty('slots');
    expect(swap(d, ['InstAAAA'], 'LinkAAAA')).toMatchObject({ lostSlots: 1, ops: [{ patch: { slots: null } }] });
  });

  it('instances inside another instance\'s slot: outer first, and those dropped with it are not written', () => {
    const d = doc([inst('InstAAAA', 'Outer', 'ButtonAA', { slots: { extra: [inst('InnerAAA', 'Inner', 'ButtonAA')] } })]);
    expect(swap(d, ['InnerAAA', 'InstAAAA'], 'PanelAAA').ops.map((o) => (o as { id: string }).id)).toEqual(['InstAAAA', 'InnerAAA']);
    expect(swap(d, ['InnerAAA', 'InstAAAA'], 'LinkAAAA').ops.map((o) => (o as { id: string }).id)).toEqual(['InstAAAA']);
  });

  it('variants are released, and choosing the same master on another variant still swaps', () => {
    const size = (v: string) => ({ variantOf: { set: 'Tag', props: { size: v } }, ...comp([{ name: 'size', type: 'enum', options: ['s', 'l'], default: 's', binds: [] }]) });
    const d = doc([inst('InstAAAA', 'Mine', 'TagSmall', { variant: { size: 'l' }, overrides: { TagBigTx: { content: 'Hi' } } })], [frame('TagSmall', 'Tag S', [text('TagSmlTx', 'Text')], size('s')), frame('TagLarge', 'Tag L', [text('TagBigTx', 'Text')], size('l'))]);
    expect(patchOf(d, 'LinkAAAA')).toMatchObject({ componentId: 'LinkAAAA', variant: null });
    expect(patchOf(d, 'TagSmall')).toEqual({ componentId: 'TagSmall', variant: null, overrides: { TagSmlTx: { content: 'Hi' } } });
  });

  it('several instances in one request; those already using the component are skipped', () => {
    const d = doc([inst('InstAAAA', 'A', 'ButtonAA'), inst('InstBBBB', 'B', 'LinkAAAA'), inst('InstCCCC', 'C', 'ChipAAAA')]);
    const r = swap(d, ['InstAAAA', 'InstBBBB', 'InstCCCC'], 'LinkAAAA');
    expect(r.ops.map((o) => (o as { id: string }).id)).toEqual(['InstAAAA', 'InstCCCC']);
    expect(r.label).toBe('Swap 2 instances for Link');
  });
});

describe('swapCandidates', () => {
  it('without components containing the instance, directly or through another component', () => {
    const d = doc([inst('InstAAAA', 'A', 'ButtonAA')], [frame('SheetAAA', 'Sheet', [inst('SheetCrd', 'Card', 'CardAAAA')], comp())]);
    const info = componentInfo(d);
    const names = (ids: string[]) => swapCandidates(info, ids).map((m) => m.name);
    expect(names(['InstAAAA'])).toEqual(['Button', 'Link', 'Panel', 'Chip', 'Card', 'Sheet']);
    expect(names(['CardBtnA'])).toEqual(['Button', 'Link', 'Panel', 'Chip']);
    expect(swapOps(d, info, ['CardBtnA'], 'SheetAAA')).toEqual({ error: "A component can't contain an instance of itself" });
  });
});

describe('selection', () => {
  const d = doc([
    inst('InstAAAA', 'A', 'ButtonAA'),
    frame('GroupAAA', 'Group', [inst('InstBBBB', 'B', 'ButtonAA')], { locked: true }),
    inst('InstCCCC', 'C', 'ButtonAA', { slots: { extra: [inst('InstDDDD', 'D', 'ButtonAA')] } }),
  ]);
  const info = componentInfo(d);

  it('swappableInstances only when the whole selection is instances', () => {
    expect(swappableInstances(info, ['InstAAAA', 'InstDDDD'])).toEqual(['InstAAAA', 'InstDDDD']);
    expect(swappableInstances(info, ['InstAAAA', 'GroupAAA'])).toEqual([]);
    expect(swappableInstances(info, ['InstAAAA/BtnLabel'])).toEqual([]);
  });

  it('selectionMasters from master, instance, and instance contents', () => {
    expect(selectionMasters(info, ['ButtonAA'])).toEqual(['ButtonAA']);
    expect(selectionMasters(info, ['InstAAAA', 'InstCCCC/BtnLabel', 'LinkAAAA'])).toEqual(['ButtonAA', 'LinkAAAA']);
    expect(selectionMasters(info, ['InstAAAA', 'GroupAAA'])).toEqual([]);
  });

  it('pickInstances on the active page, including slot contents, without locked ones', () => {
    expect(pickInstances(d, ['ButtonAA'], 'PageHome')).toEqual({ pageId: 'PageHome', ids: ['InstAAAA', 'InstCCCC', 'InstDDDD'], skipped: 1, elsewhere: 1 });
    expect(pickText(pickInstances(d, ['ButtonAA'], 'PageHome')!, 'Home', false)).toBe('Selected 3 instances · 1 more on other pages · 1 hidden or locked');
  });

  it('none on the active page → the first page that has one; none at all → undefined', () => {
    const e = doc([inst('InstAAAA', 'A', 'ChipAAAA')]);
    const pick = pickInstances(e, ['ChipAAAA'], 'PageComp')!;
    expect(pick).toEqual({ pageId: 'PageHome', ids: ['InstAAAA'], skipped: 0, elsewhere: 0 });
    expect(pickText(pick, 'Home', true)).toBe('Selected 1 instance on Home');
    expect(pickText(pick, 'Home', false)).toBeUndefined();
    expect(pickInstances(e, ['LinkAAAA'], 'PageHome')).toBeUndefined();
  });
});
