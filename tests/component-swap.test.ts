// Swap component (spec-swap-instance): ops from componentSwap.ts run through the real core `applyOps`. The result is
// checked on `resolveDocument` (what the canvas renders), without stale references, and undo restores the document exactly (AD-8).
import { describe, expect, it } from 'vitest';
import { instanceIssues, resolveDocument, type DocOp, type LakarDocument } from '../packages/schema/src/index.ts';
import { applyOps, beginTransaction, createDocument, transact } from '../packages/core/src/index.ts';
import { componentInfo } from '../packages/viewer/src/componentModel.ts';
import { swapOps } from '../packages/viewer/src/componentSwap.ts';

const seeded = (seed: number) => {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 0x1_0000_0000);
};

/** Button master (Label, Hint, slot Extra), Link (Label), Panel (slot Extra), Card holding a Button; two Button instances. */
function fixture() {
  const tx = beginTransaction(createDocument(seeded(1)), { sessionId: 's', random: seeded(2) });
  const b = tx.add(null, { type: 'board', name: 'Home', x: 0, y: 0, width: 800, height: 600, screen: 'app' });
  const master = (name: string, slot: boolean) => {
    const root = tx.add(b, { type: 'frame', name, layout: 'row', fills: [{ type: 'solid', color: '#FFFFFF' }] });
    const label = tx.add(root, { type: 'text', name: 'Label', content: name, size: 16 });
    const extra = slot ? tx.add(root, { type: 'frame', name: 'Extra', layout: 'row' }) : undefined;
    tx.setComponent(root, { props: [{ name: 'label', type: 'text', default: name, binds: [{ nodeId: label, prop: 'content' }] }], slots: extra ? [{ name: 'extra', nodeId: extra }] : [] });
    return { root, label, extra };
  };
  const button = master('Button', true);
  const link = master('Link', false);
  const panel = master('Panel', true);
  const card = tx.add(b, { type: 'frame', name: 'Card', layout: 'column' });
  const inCard = tx.add(card, { type: 'instance', name: 'Button', componentId: button.root });
  tx.setComponent(card, { props: [], slots: [] });
  const one = tx.add(b, { type: 'instance', name: 'Button', componentId: button.root, props: { label: 'Save' }, position: 'absolute', x: 40, y: 50 });
  const two = tx.add(b, { type: 'instance', name: 'Mine', componentId: button.root });
  tx.update(one, { opacity: 0.5, width: 240 });
  tx.update(`${one}/${button.label}`, { color: '#FF0000' });
  const nested = tx.add(`${one}/${button.extra}`, { type: 'instance', name: 'Nested', componentId: button.root });
  return { doc: tx.commit('fixture').doc, button, link, panel, card, inCard, one, two, nested };
}

const run = (doc: LakarDocument, ops: DocOp[]) => transact(doc, { sessionId: 'lakar-viewer', description: 'ops' }, (tx) => applyOps(tx, ops));
async function swap(doc: LakarDocument, ids: string[], to: string) {
  const r = swapOps(doc, componentInfo(doc), ids, to);
  if ('error' in r) throw new Error(r.error);
  const done = await run(doc, r.ops);
  expect((await run(done.doc, done.inverse)).doc.pages).toEqual(doc.pages);
  expect(instanceIssues(resolveDocument(done.doc))).toEqual([]);
  return { doc: done.doc, lostSlots: r.lostSlots };
}
const resolved = (doc: LakarDocument, id: string): Record<string, any> | undefined => {
  const walk = (n: any): any => (n.id === id ? n : (n.children ?? []).map(walk).find(Boolean));
  for (const p of resolveDocument(doc).pages) for (const b of p.children) {
    const hit = walk(b);
    if (hit) return hit;
  }
  return undefined;
};

describe('swap through core applyOps', () => {
  it('text, color, size, and position carry over; slot content without a place is dropped', async () => {
    const f = fixture();
    const r = await swap(f.doc, [f.one], f.link.root);
    expect(r.lostSlots).toBe(1);
    expect(resolved(r.doc, f.one)).toMatchObject({ name: 'Link', opacity: 0.5, width: 240, x: 40, y: 50 });
    expect(resolved(r.doc, `${f.one}/${f.link.label}`)).toMatchObject({ content: 'Save', color: '#FF0000' });
    expect(resolved(r.doc, f.nested)).toBeUndefined();
  });

  it('same-named slot content stays, including instances inside it that are swapped too', async () => {
    const f = fixture();
    const r = await swap(f.doc, [f.nested, f.one, f.two], f.panel.root);
    expect(r.lostSlots).toBe(0);
    expect(resolved(r.doc, `${f.nested}/${f.panel.label}`)).toMatchObject({ content: 'Panel' });
    expect(resolved(r.doc, `${f.two}/${f.panel.label}`)).toMatchObject({ content: 'Panel' });
    expect(resolved(r.doc, f.two)).toMatchObject({ name: 'Mine' });
  });

  it('swapping an instance inside a master → all instances of that master follow; cycles are refused without an op', async () => {
    const f = fixture();
    const r = await swap(f.doc, [f.inCard], f.link.root);
    expect(resolved(r.doc, `${f.inCard}/${f.link.label}`)).toMatchObject({ content: 'Link' });
    expect(swapOps(f.doc, componentInfo(f.doc), [f.inCard], f.card)).toEqual({ error: "A component can't contain an instance of itself" });
  });
});
