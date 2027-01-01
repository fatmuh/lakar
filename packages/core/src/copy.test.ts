// spec-paste-id-uniqueness tests: `remapIdsDeep` (the single subtree copy entry point) and the `duplicate` op that uses it —
// new IDs at every level including slot content, internal refs remapped, instance masters unchanged, variants whose
// combination is already used are detached, and instances without a master are reported. Every case asserts zero
// duplicate IDs in the whole document (slot content included).
import { describe, expect, it } from 'vitest';
import { componentIssues, type AnyNode, type LakarDocument } from '@lakar/schema';
import { IdAllocator, applyOps, beginTransaction, createDocument, remapIdsDeep, transact } from './index.js';

const seeded = (seed = 42) => {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 0x1_0000_0000);
};
const boardIn = (name = 'Home', x = 0) => ({ type: 'board', name, x, y: 0, width: 390, height: 844, screen: 'mobile' });

type Raw = Record<string, any>;

/** Every stored ID of the document (pages, boards, children, slot content) — pre-order, duplicates included. */
function storedIds(doc: LakarDocument): string[] {
  const out: string[] = [];
  const walk = (n: Raw) => {
    out.push(n.id);
    for (const c of n.children ?? []) walk(c);
    for (const list of Object.values(n.slots ?? {}) as Raw[][]) for (const c of list) walk(c);
  };
  for (const p of doc.pages) {
    out.push(p.id);
    for (const b of p.children) walk(b as Raw);
  }
  return out;
}
/** Invariant: zero duplicate IDs in the document + no structural component issues. */
function expectUnique(doc: LakarDocument) {
  const ids = storedIds(doc);
  expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
  expect(componentIssues(doc)).toEqual([]);
}
function stored(doc: LakarDocument, id: string): Raw | undefined {
  const walk = (n: Raw): Raw | undefined => {
    if (n.id === id) return n;
    for (const c of n.children ?? []) {
      const hit = walk(c);
      if (hit) return hit;
    }
    for (const list of Object.values(n.slots ?? {}) as Raw[][]) for (const c of list) {
      const hit = walk(c);
      if (hit) return hit;
    }
    return undefined;
  };
  for (const p of doc.pages) for (const b of p.children) {
    const hit = walk(b as Raw);
    if (hit) return hit;
  }
  return undefined;
}

/**
 * Board Home: master Card (M) > [Title (T), Body (B, slot body) > Content (S0)], prop title → T.content; instance I1
 * with body slot content = [Wrap (W) > Slot text (SC)] and a Title override; board Detail with a button that navigates to Home.
 */
function fixture() {
  const tx = beginTransaction(createDocument(seeded(1)), { sessionId: 's', random: seeded(2) });
  const home = tx.add(null, boardIn('Home'));
  const m = tx.add(home, { type: 'frame', name: 'Kartu', layout: 'column', gap: 8 });
  const t = tx.add(m, { type: 'text', name: 'Judul', content: 'Halo', size: 16 });
  const b = tx.add(m, { type: 'frame', name: 'Body', layout: 'column' });
  const s0 = tx.add(b, { type: 'text', name: 'Content', content: 'Default', size: 14 });
  tx.setComponent(m, { props: [{ name: 'title', type: 'text', default: 'Halo', binds: [{ nodeId: t, prop: 'content' }] }], slots: [{ name: 'body', nodeId: b }] });
  const i1 = tx.add(home, { type: 'instance', name: 'Kartu A', componentId: m });
  const w = tx.add(`${i1}/${b}`, { type: 'frame', name: 'Wrap', layout: 'column' });
  const sc = tx.add(w, { type: 'text', name: 'Slot text', content: 'Content A', size: 12 });
  tx.update(`${i1}/${t}`, { content: 'Judul A' });
  const detail = tx.add(null, boardIn('Detail', 500));
  const btn = tx.add(detail, { type: 'frame', name: 'Button', layout: 'none', width: 80, height: 40, x: 10, y: 10, position: 'absolute', interactions: [{ id: 'Nav00001', trigger: 'tap', action: { kind: 'navigate', boardId: home } }] });
  const self = tx.add(detail, { type: 'frame', name: 'To self', layout: 'none', width: 80, height: 40, x: 10, y: 60, position: 'absolute', interactions: [{ id: 'Nav00002', trigger: 'tap', action: { kind: 'navigate', boardId: detail } }] });
  const doc = tx.commit('fixture').doc;
  expectUnique(doc);
  return { doc, home, m, t, b, s0, i1, w, sc, detail, btn, self };
}

const run = (doc: LakarDocument, ops: unknown) => transact(doc, { sessionId: 'viewer', description: 'ops' }, (tx) => applyOps(tx, ops));

describe('remapIdsDeep', () => {
  it('new IDs at every level including slot content; input not mutated; complete map', () => {
    const f = fixture();
    const src = stored(f.doc, f.i1) as AnyNode;
    const before = structuredClone(src);
    const r = remapIdsDeep(src, IdAllocator.forDocument(f.doc), { doc: f.doc });
    expect(src).toEqual(before);
    const copy = r.node as Raw;
    expect(copy.id).not.toBe(f.i1);
    expect(copy.slots.body[0].id).toBe(r.map.get(f.w));
    expect(copy.slots.body[0].children[0].id).toBe(r.map.get(f.sc));
    expect([...r.map.keys()]).toEqual([f.i1, f.w, f.sc]);
    expect(r.fresh).toEqual([...r.map.values()]);
    const taken = new Set(storedIds(f.doc));
    for (const id of r.fresh) expect(taken.has(id)).toBe(false);
    // The new instance still points at the old master, with its override keys.
    expect(copy.componentId).toBe(f.m);
    expect(Object.keys(copy.overrides)).toEqual([f.t]);
    expect(r.missing).toEqual([]);
  });

  it('master: bind/slot point at the copied nodes', () => {
    const f = fixture();
    const r = remapIdsDeep(stored(f.doc, f.m) as AnyNode, IdAllocator.forDocument(f.doc));
    const c = (r.node as Raw).component;
    expect(c.props[0].binds[0].nodeId).toBe(r.map.get(f.t));
    expect(c.slots[0].nodeId).toBe(r.map.get(f.b));
  });

  it('navigate to a board that is copied too is remapped; to other boards left alone', () => {
    const f = fixture();
    const r = remapIdsDeep(stored(f.doc, f.detail) as AnyNode, IdAllocator.forDocument(f.doc), { doc: f.doc });
    const kids = (r.node as Raw).children as Raw[];
    expect(kids[0]!.interactions[0].action.boardId).toBe(f.home);
    expect(kids[1]!.interactions[0].action.boardId).toBe(r.node.id);
  });

  it('target document without the master: instance+master copied together → the instance points at the copied master (overrides follow)', () => {
    const f = fixture();
    const home = stored(f.doc, f.home) as AnyNode;
    const other = createDocument(seeded(9));
    const r = remapIdsDeep(home, IdAllocator.forDocument(other), { doc: other });
    const inst = (r.node as Raw).children.find((c: Raw) => c.type === 'instance');
    expect(inst.componentId).toBe(r.map.get(f.m));
    expect(Object.keys(inst.overrides)).toEqual([r.map.get(f.t)]);
    expect(r.missing).toEqual([]);
    // Only the instance (no master) into another document → reported.
    const lone = remapIdsDeep(stored(f.doc, f.i1) as AnyNode, IdAllocator.forDocument(other), { doc: other });
    expect(lone.missing).toEqual([{ id: lone.node.id, name: 'Kartu A', componentId: f.m }]);
  });

  it('variant: a combination already used in the target → the variantOf of the copy is dropped; unused → kept', async () => {
    const f = fixture();
    const v = await run(f.doc, [
      { op: 'setComponent', id: f.m, component: { props: [{ name: 'size', type: 'enum', options: ['sm', 'lg'], default: 'sm', binds: [] }], slots: [] } },
      { op: 'update', id: f.m, patch: { variantOf: { set: 'Kartu', props: { size: 'sm' } } } },
    ]);
    const r = remapIdsDeep(stored(v.doc, f.m) as AnyNode, IdAllocator.forDocument(v.doc), { doc: v.doc });
    expect((r.node as Raw).variantOf).toBeUndefined();
    expect(r.released).toEqual([r.node.id]);
    const other = createDocument(seeded(5));
    const keep = remapIdsDeep(stored(v.doc, f.m) as AnyNode, IdAllocator.forDocument(other), { doc: other });
    expect((keep.node as Raw).variantOf).toEqual({ set: 'Kartu', props: { size: 'sm' } });
  });
});

describe('duplicate uses remapIdsDeep', () => {
  it('instance with nested slot content: zero duplicate IDs, master unchanged, two duplicates → different IDs', async () => {
    const f = fixture();
    const d = await run(f.doc, [
      { op: 'duplicate', id: f.i1, ref: 'a' },
      { op: 'duplicate', id: f.i1, patch: { name: 'Kartu A2' }, ref: 'b' },
    ]);
    expectUnique(d.doc);
    const a = stored(d.doc, d.value.refs.a!)!;
    const b = stored(d.doc, d.value.refs.b!)!;
    for (const c of [a, b]) {
      expect(c.componentId).toBe(f.m);
      expect(c.slots.body[0].id).not.toBe(f.w);
      expect(c.slots.body[0].children[0].id).not.toBe(f.sc);
    }
    expect(a.slots.body[0].id).not.toBe(b.slots.body[0].id);
    expect(b.name).toBe('Kartu A2');
    // created includes the copied slot content.
    expect(d.created.map((c) => c.id)).toEqual(expect.arrayContaining([a.slots.body[0].id, a.slots.body[0].children[0].id]));
  });

  it('board with master + instance + navigate-to-self: zero duplicate IDs, navigate points at the copy', async () => {
    const f = fixture();
    const d = await run(f.doc, [
      { op: 'duplicate', id: f.home, patch: { x: 1000 }, ref: 'h' },
      { op: 'duplicate', id: f.detail, patch: { x: 1500 }, ref: 'd' },
    ]);
    expectUnique(d.doc);
    const det = stored(d.doc, d.value.refs.d!)!;
    expect(det.children[1].interactions[0].action.boardId).toBe(d.value.refs.d);
    expect(det.children[0].interactions[0].action.boardId).toBe(f.home);
    const h = stored(d.doc, d.value.refs.h!)!;
    const m2 = h.children.find((c: Raw) => c.component);
    expect(m2.component.props[0].binds[0].nodeId).toBe(m2.children[0].id);
    // The instance on the copied board still points at the old master (not the copied one).
    expect(h.children.find((c: Raw) => c.type === 'instance').componentId).toBe(f.m);
  });

  it('variant master: duplicate is no longer refused with "variant combinations must be unique" (the copy leaves the set)', async () => {
    const f = fixture();
    const v = await run(f.doc, [
      { op: 'setComponent', id: f.m, component: { props: [{ name: 'size', type: 'enum', options: ['sm', 'lg'], default: 'sm', binds: [] }], slots: [] } },
      { op: 'update', id: f.m, patch: { variantOf: { set: 'Kartu', props: { size: 'sm' } } } },
    ]);
    const d = await run(v.doc, [{ op: 'duplicate', id: f.m, ref: 'c' }]);
    expectUnique(d.doc);
    expect(stored(d.doc, d.value.refs.c!)!.variantOf).toBeUndefined();
    // A patch that brings a new variantOf (e.g. "add variant") still applies.
    const e = await run(v.doc, [{ op: 'duplicate', id: f.m, patch: { variantOf: { set: 'Kartu', props: { size: 'lg' } } }, ref: 'c' }]);
    expect(stored(e.doc, e.value.refs.c!)!.variantOf).toEqual({ set: 'Kartu', props: { size: 'lg' } });
  });

  it('undo of duplicate restores the document exactly', async () => {
    const f = fixture();
    const d = await run(f.doc, [{ op: 'duplicate', id: f.i1 }]);
    const u = await run(d.doc, d.inverse);
    expect(u.doc.pages).toEqual(f.doc.pages);
  });
});
