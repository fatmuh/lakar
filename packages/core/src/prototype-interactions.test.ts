// `setInteractions` op (v18): atomic writes through core, undo inverse, v13 legacy input and instance composite addresses.
import { describe, expect, it } from 'vitest';
import { LakarError, type Interaction, type LakarDocument } from '@lakar/schema';
import { applyOps, beginTransaction, createDocument, parseDocument, transact } from './index.js';

const seeded = (seed = 42) => {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 0x1_0000_0000);
};
const boardIn = (name: string, x = 0) => ({ type: 'board', name, x, y: 0, width: 390, height: 844, screen: 'mobile' });
const interaction = (over: Partial<Interaction> = {}): Interaction => ({
  id: 'Intr0001',
  trigger: 'click',
  action: { kind: 'navigate', boardId: 'BoardB01' },
  transition: { kind: 'smartAnimate', durationMs: 300, easing: 'easeInOut' },
  ...over,
});
const find = (doc: LakarDocument, id: string): Record<string, any> | undefined => {
  const walk = (n: any): any => (n.id === id ? n : (n.children ?? []).map(walk).find(Boolean));
  for (const p of doc.pages) for (const b of p.children) {
    const hit = walk(b);
    if (hit) return hit;
  }
  return undefined;
};
function fixture() {
  const tx = beginTransaction(createDocument(seeded(1)), { sessionId: 's', random: seeded(2) });
  const home = tx.add(null, boardIn('Home'));
  const detail = tx.add(null, boardIn('Detail', 480));
  const card = tx.add(home, { type: 'frame', name: 'Card', width: 300, height: 120 });
  return { doc: tx.commit('fixture').doc, home, detail, card };
}
const code = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(LakarError);
    return (e as LakarError).code;
  }
  return expect.unreachable('op seharusnya melempar') as never;
};

describe('Transaction.setInteractions', () => {
  it('writes a canonical array on the node and the resulting document stays valid', () => {
    const f = fixture();
    const tx = beginTransaction(f.doc, { sessionId: 's' });
    const inter = interaction({ action: { kind: 'navigate', boardId: f.detail } });
    tx.setInteractions(f.card, [inter]);
    const r = tx.commit('set interactions');
    expect(find(r.doc, f.card)?.interactions).toEqual([inter]);
    expect(parseDocument(r.doc)).toEqual(r.doc);
    expect(r.entry?.opsSummary).toBe('setInteractions×1');
  });

  it('null removes the key; the inverse op returns the old value', async () => {
    const f = fixture();
    const inter = interaction({ action: { kind: 'navigate', boardId: f.detail } });
    const put = await transact(f.doc, { sessionId: 's', description: 'set' }, (tx) => applyOps(tx, [{ op: 'setInteractions', id: f.card, interactions: [inter] }]));
    expect(find(put.doc, f.card)?.interactions).toEqual([inter]);
    const removed = await transact(put.doc, { sessionId: 's', description: 'clear' }, (tx) => applyOps(tx, [{ op: 'setInteractions', id: f.card, interactions: null }]));
    expect(find(removed.doc, f.card)?.interactions).toBeUndefined();
    const undone = await transact(removed.doc, { sessionId: 's', description: 'undo' }, (tx) => applyOps(tx, removed.inverse));
    expect(find(undone.doc, f.card)?.interactions).toEqual([inter]);
  });

  it('legacy tap+slide+easing string input stays valid; an unknown trigger is refused atomically', () => {
    const f = fixture();
    const tx = beginTransaction(f.doc, { sessionId: 's' });
    tx.setInteractions(f.card, [{ id: 'Intr0001', trigger: 'tap', action: { kind: 'navigate', boardId: f.detail }, transition: { kind: 'slide', direction: 'left', easing: 'ease-out' } }]);
    expect(parseDocument(tx.commit('legacy').doc)).toBeTruthy();
    const bad = beginTransaction(f.doc, { sessionId: 's' });
    expect(code(() => bad.setInteractions(f.card, [{ id: 'Intr0001', trigger: 'wheel', action: { kind: 'navigate', boardId: f.detail } }]))).toBe('SCHEMA_INVALID');
    expect(find(bad.view(), f.card)?.interactions).toBeUndefined();
  });

  it('afterDelay/key without required fields refused; conditional fields on another trigger refused', () => {
    const f = fixture();
    for (const inter of [
      { id: 'Intr0001', trigger: 'afterDelay', action: { kind: 'navigate', boardId: f.detail } },
      { id: 'Intr0001', trigger: 'key', action: { kind: 'navigate', boardId: f.detail } },
      { id: 'Intr0001', trigger: 'click', delayMs: 500, action: { kind: 'navigate', boardId: f.detail } },
    ]) {
      const tx = beginTransaction(f.doc, { sessionId: 's' });
      expect(code(() => tx.setInteractions(f.card, [inter]))).toBe('SCHEMA_INVALID');
      expect(find(tx.view(), f.card)?.interactions).toBeUndefined();
    }
  });

  it('a composite address writes an interactions override on instance content', () => {
    const base = fixture();
    const setup = beginTransaction(base.doc, { sessionId: 's', random: seeded(4) });
    const master = setup.add(base.home, { type: 'frame', name: 'Master', width: 100, height: 80 });
    const inner = setup.add(master, { type: 'text', name: 'Label', content: 'x', size: 12 });
    setup.setComponent(master, { props: [], slots: [] });
    const inst = setup.add(base.home, { type: 'instance', name: 'Inst', componentId: master });
    const doc = setup.commit('component').doc;
    const tx = beginTransaction(doc, { sessionId: 's' });
    const inter = interaction({ action: { kind: 'navigate', boardId: base.detail } });
    tx.setInteractions(`${inst}/${inner}`, [inter]);
    const r = tx.commit('override interactions');
    const stored = find(r.doc, inst);
    expect(stored?.overrides?.[inner]?.interactions).toEqual([inter]);
    expect(parseDocument(r.doc)).toEqual(r.doc);
  });
});
