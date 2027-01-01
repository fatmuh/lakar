import { describe, expect, it } from 'vitest';
import { LakarError, resolveDocument, type KeyframesDef, type LakarDocument, type ResolvedBoardNode } from '@lakar/schema';
import { applyOps, beginTransaction, createDocument, recordOps, transact } from './index.js';

const boardIn = () => ({ type: 'board', name: 'Home', x: 0, y: 0, width: 390, height: 844, screen: 'mobile' });
const rise: KeyframesDef = { steps: [{ offset: 0, props: { opacity: 0, translate: [0, 24] } }, { offset: 1, props: { opacity: 1, translate: [0, 0] } }] };
const code = (fn: () => unknown): string => {
  try { fn(); } catch (e) { expect(e).toBeInstanceOf(LakarError); return (e as LakarError).code; }
  return expect.unreachable('op seharusnya melempar') as never;
};

function fixture() {
  const tx = beginTransaction(createDocument(), { sessionId: 's' });
  const board = tx.add(null, boardIn());
  const rect = tx.add(board, { type: 'rect', name: 'Card', width: 100, height: 80 });
  return { doc: tx.commit('fixture').doc, board, rect };
}
const find = (doc: LakarDocument, id: string): any => {
  const walk = (n: any): any => (n.id === id ? n : (n.children ?? []).map(walk).find(Boolean));
  return doc.pages.flatMap((p) => p.children).map(walk).find(Boolean);
};

describe('animation v17: core ops', () => {
  it('setKeyframes adds/replaces/removes; the inverse only has the changed names', async () => {
    const { doc } = fixture();
    const a = await transact(doc, { sessionId: 's', description: 'kf' }, (tx) => {
      tx.setKeyframes({ rise, pulse2: rise });
      tx.setKeyframes({ pulse2: null });
    });
    expect(a.doc.keyframes).toEqual({ rise });
    expect(a.inverse).toEqual([{ op: 'setKeyframes', keyframes: { pulse2: rise } }, { op: 'setKeyframes', keyframes: { pulse2: null, rise: null } }]);
    const undo = await transact(a.doc, { sessionId: 's', description: 'undo' }, (tx) => applyOps(tx, a.inverse));
    expect(undo.doc.keyframes ?? {}).toEqual({});
  });

  it('one invalid definition refuses the whole map before the document changes', async () => {
    const { doc } = fixture();
    const before = structuredClone(doc);
    await expect(
      transact(doc, { sessionId: 's', description: 'bad' }, (tx) => tx.setKeyframes({ good: rise, bad: { steps: [{ offset: 0, props: {} }] } })),
    ).rejects.toMatchObject({ code: 'SCHEMA_INVALID' });
    expect(doc).toEqual(before);
  });

  it('an animation with missing keyframes fails the commit with KEYFRAME_UNKNOWN and the original document stays intact', () => {
    const { doc, rect } = fixture();
    const before = structuredClone(doc);
    const tx = beginTransaction(doc, { sessionId: 's' });
    tx.update(rect, { animations: [{ keyframesRef: 'missing' }] });
    expect(code(() => tx.commit('missing'))).toBe('KEYFRAME_UNKNOWN');
    expect(doc).toEqual(before);
  });

  it('delete without references is idempotent; deleting a referenced one → CONFLICT with its users', () => {
    const { doc, rect } = fixture();
    const tx = beginTransaction(doc, { sessionId: 's' });
    tx.setKeyframes({ rise });
    tx.update(rect, { animations: [{ keyframesRef: 'rise' }] });
    const animated = tx.commit('animate').doc;
    const idle = beginTransaction(animated, { sessionId: 's' });
    idle.setKeyframes({ absent: null });
    expect(idle.commit('noop').inverse).toEqual([]);
    const del = beginTransaction(animated, { sessionId: 's' });
    let err: LakarError | undefined;
    try { del.setKeyframes({ rise: null }); } catch (e) { err = e as LakarError; }
    expect(err).toMatchObject({ code: 'CONFLICT' });
    expect(err!.hint).toContain(rect);
    expect(err!.hint).toContain('Remove or replace keyframesRef');
    expect(animated.keyframes).toEqual({ rise });
  });

  it('renameKeyframe moves board/node/slot/override references atomically and its inverse restores them', async () => {
    const tx0 = beginTransaction(createDocument(), { sessionId: 's' });
    const board = tx0.add(null, boardIn());
    const master = tx0.add(board, { type: 'frame', name: 'Master', width: 100, height: 100, animations: [{ keyframesRef: 'rise' }] });
    const slot = tx0.add(master, { type: 'frame', name: 'Slot', width: 50, height: 50 });
    tx0.setComponent(master, { props: [], slots: [{ name: 'body', nodeId: slot }] });
    const inst = tx0.add(board, { type: 'instance', name: 'Inst', componentId: master, animations: [{ keyframesRef: 'rise', trigger: 'hover' }] });
    tx0.update(inst, { animations: [{ keyframesRef: 'rise', trigger: 'inView' }] });
    tx0.update(board, { animations: [{ keyframesRef: 'rise', trigger: 'prototype' }] });
    tx0.setKeyframes({ rise });
    const doc = tx0.commit('fixture').doc;
    const renamed = await transact(doc, { sessionId: 's', description: 'rename' }, (tx) => tx.renameKeyframe('rise', 'enter'));
    expect(Object.keys(renamed.doc.keyframes!)).toEqual(['enter']);
    expect(find(renamed.doc, board).animations[0].keyframesRef).toBe('enter');
    expect(find(renamed.doc, master).animations[0].keyframesRef).toBe('enter');
    expect(find(renamed.doc, inst).animations[0].keyframesRef).toBe('enter');
    expect(find(renamed.doc, inst).overrides[master].animations[0].keyframesRef).toBe('enter');
    expect(renamed.inverse).toEqual([{ op: 'renameKeyframe', from: 'enter', to: 'rise' }]);
    const undo = await transact(renamed.doc, { sessionId: 's', description: 'undo' }, (tx) => applyOps(tx, renamed.inverse));
    expect(Object.keys(undo.doc.keyframes!)).toEqual(['rise']);
  });

  it('renameKeyframe: missing source KEYFRAME_UNKNOWN, existing target CONFLICT, from===to no effect', () => {
    const { doc } = fixture();
    const tx = beginTransaction({ ...doc, keyframes: { rise, other: rise } }, { sessionId: 's' });
    expect(code(() => tx.renameKeyframe('missing', 'new'))).toBe('KEYFRAME_UNKNOWN');
    expect(code(() => tx.renameKeyframe('rise', 'other'))).toBe('CONFLICT');
    tx.renameKeyframe('rise', 'rise');
    expect(tx.commit('noop').inverse).toEqual([]);
  });

  it('instance animations and root overrides expand by priority', () => {
    const tx = beginTransaction(createDocument(), { sessionId: 's' });
    const board = tx.add(null, boardIn());
    const master = tx.add(board, { type: 'frame', name: 'Master', animations: [{ presetId: 'fade' }] });
    tx.setComponent(master, { props: [], slots: [] });
    const keep = tx.add(board, { type: 'instance', name: 'Keep', componentId: master });
    const replace = tx.add(board, { type: 'instance', name: 'Replace', componentId: master, animations: [{ presetId: 'pulse' }] });
    tx.setKeyframes({ custom: rise });
    tx.update(replace, { animations: [{ keyframesRef: 'custom' }] });
    const doc = tx.commit('components').doc;
    const resolved = resolveDocument(doc);
    const nodes = (resolved.pages[0]!.children[0] as ResolvedBoardNode).children as any[];
    expect(nodes.find((n) => n.id === keep).animations).toEqual([{ presetId: 'fade' }]);
    expect(nodes.find((n) => n.id === replace).animations).toEqual([{ keyframesRef: 'custom' }]);
  });

  it('applyOps/recordOps know the keyframes ops', async () => {
    const { doc } = fixture();
    const first = await transact(doc, { sessionId: 's', description: 'ops' }, (tx) => applyOps(tx, [
      { op: 'setKeyframes', keyframes: { rise } },
      { op: 'renameKeyframe', from: 'rise', to: 'enter' },
    ]));
    expect(Object.keys(first.doc.keyframes!)).toEqual(['enter']);
    const second = await transact(first.doc, { sessionId: 's', description: 'record' }, (inner) => {
      const rec = recordOps(inner);
      rec.tx.setKeyframes({ enter: null });
      return rec.ops;
    });
    expect(second.value).toEqual([{ op: 'setKeyframes', keyframes: { enter: null } }]);
  });
});
