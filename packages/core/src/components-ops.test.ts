// Component ops (component epic story 3, AD-12 + AD-8): the matrix of spec komponen-3-ops — setComponent, override through
// composite addresses, resetOverride, slot, detach, removing a master that detaches instances, and round-trip inverses.
import { describe, expect, it } from 'vitest';
import { LakarError, instanceIssues, resolveDocument, type BoardNode, type DocOp, type LakarDocument } from '@lakar/schema';
import { applyOps, beginTransaction, createDocument, transact } from './index.js';

const seeded = (seed = 42) => {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 0x1_0000_0000);
};
const boardIn = (name = 'Home', x = 0) => ({ type: 'board', name, x, y: 0, width: 390, height: 844, screen: 'mobile' });

/**
 * Board Home: master frame Card (M) > [text Title (T), frame Body (B, slot body) > text Content (S0)], prop `title`
 * bound to T content; two instances I1, I2.
 */
function fixture() {
  const tx = beginTransaction(createDocument(seeded(1)), { sessionId: 's', random: seeded(2) });
  const home = tx.add(null, boardIn('Home'));
  const m = tx.add(home, { type: 'frame', name: 'Card', layout: 'column', gap: 8, fills: [{ type: 'solid', color: '#FFFFFF' }] });
  const t = tx.add(m, { type: 'text', name: 'Title', content: 'Hello', size: 16, color: '#000000' });
  const b = tx.add(m, { type: 'frame', name: 'Body', layout: 'column' });
  const s0 = tx.add(b, { type: 'text', name: 'Content', content: 'Default', size: 14 });
  tx.setComponent(m, { props: [{ name: 'title', type: 'text', default: 'Hello', binds: [{ nodeId: t, prop: 'content' }] }], slots: [{ name: 'body', nodeId: b }] });
  const i1 = tx.add(home, { type: 'instance', name: 'Kartu A', componentId: m });
  const i2 = tx.add(home, { type: 'instance', name: 'Kartu B', componentId: m });
  const doc = tx.commit('fixture').doc;
  return { doc, home, m, t, b, s0, i1, i2 };
}

const run = (doc: LakarDocument, ops: unknown) => transact(doc, { sessionId: 'viewer', description: 'ops' }, (tx) => applyOps(tx, ops));
const content = (d: LakarDocument) => ({ pages: d.pages, tokens: d.tokens ?? {}, tokenModes: d.tokenModes });

async function roundTrip(doc: LakarDocument, ops: DocOp[]) {
  const done = await run(doc, ops);
  expect(done.inverse.length).toBeGreaterThan(0);
  const undone = await run(done.doc, done.inverse);
  expect(content(undone.doc)).toEqual(content(doc));
  const redone = await run(undone.doc, undone.inverse);
  expect(content(redone.doc)).toEqual(content(done.doc));
  return { done, undone, redone };
}

async function rejects(p: Promise<unknown>): Promise<LakarError> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(LakarError);
    return e as LakarError;
  }
  return expect.unreachable('seharusnya melempar') as never;
}

type Raw = Record<string, any>;
/** Stored node (slot content included) by id. */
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
/** resolveDocument node by address. */
function effective(doc: LakarDocument, address: string): Raw | undefined {
  const walk = (n: Raw): Raw | undefined => (n.id === address ? n : (n.children ?? []).map(walk).find(Boolean));
  for (const p of resolveDocument(doc).pages) for (const b of p.children) {
    const hit = walk(b as Raw);
    if (hit) return hit;
  }
  return undefined;
}
/** Effective shape without ids (detach comparison: same look, different IDs). */
const shape = (n: Raw | undefined): unknown => n && { ...n, id: undefined, children: n.children?.map(shape) };
const instancesOf = (doc: LakarDocument, m: string) => {
  const out: string[] = [];
  const walk = (n: Raw) => {
    if (n.type === 'instance' && n.componentId === m) out.push(n.id);
    (n.children ?? []).forEach(walk);
    for (const list of Object.values(n.slots ?? {}) as Raw[][]) list.forEach(walk);
  };
  for (const p of doc.pages) for (const b of p.children) walk(b as Raw);
  return out;
};

describe('setComponent', () => {
  it('makes a node a master (empty default) and its inverse removes it; the same value has no inverse', async () => {
    const f = fixture();
    const tx = beginTransaction(f.doc, { sessionId: 's' });
    const r = tx.add(f.home, { type: 'rect', name: 'Box', width: 10, height: 10 });
    const doc = tx.commit('rect').doc;
    const { done } = await roundTrip(doc, [{ op: 'setComponent', id: r, component: { props: [], slots: [] } }]);
    expect(stored(done.doc, r)!.component).toEqual({ props: [], slots: [] });
    expect(done.inverse).toEqual([{ op: 'setComponent', id: r, component: null }]);
    const same = await run(done.doc, [{ op: 'setComponent', id: r, component: { props: [], slots: [] } }]);
    expect(same.inverse).toEqual([]);
  });

  it('board, instance, non-frame slot, root slot, bind outside the master → SCHEMA_INVALID', async () => {
    const f = fixture();
    const bad = async (id: string, component: unknown) => (await rejects(run(f.doc, [{ op: 'setComponent', id, component }]))).code;
    expect(await bad(f.home, { props: [], slots: [] })).toBe('SCHEMA_INVALID');
    expect(await bad(f.i1, { props: [], slots: [] })).toBe('SCHEMA_INVALID');
    expect(await bad(f.m, { props: [], slots: [{ name: 'body', nodeId: f.t }] })).toBe('SCHEMA_INVALID');
    expect(await bad(f.m, { props: [], slots: [{ name: 'body', nodeId: f.m }] })).toBe('SCHEMA_INVALID');
    expect(await bad(f.m, { props: [{ name: 'x', type: 'text', default: '', binds: [{ nodeId: f.home, prop: 'content' }] }], slots: [] })).toBe('SCHEMA_INVALID');
    expect(await bad(f.m, { props: 'x' })).toBe('SCHEMA_INVALID');
  });

  it('null removes the master status and detaches its instances in the same commit', async () => {
    const f = fixture();
    const { done } = await roundTrip(f.doc, [{ op: 'setComponent', id: f.m, component: null }]);
    expect(stored(done.doc, f.m)!.component).toBeUndefined();
    expect(instancesOf(done.doc, f.m)).toEqual([]);
    expect(stored(done.doc, f.i1)).toBeUndefined();
  });
});

describe('override through a composite address', () => {
  it('update I/T becomes an override; master changes do not overwrite it; the inverse is resetOverride', async () => {
    const f = fixture();
    const addr = `${f.i1}/${f.t}`;
    const { done } = await roundTrip(f.doc, [{ op: 'update', id: addr, patch: { content: 'Promo' } }]);
    expect(stored(done.doc, f.i1)!.overrides).toEqual({ [f.t]: { content: 'Promo' } });
    expect(done.inverse).toEqual([{ op: 'resetOverride', id: addr, props: ['content'] }]);
    expect(done.updates).toEqual([{ id: addr, patch: { content: 'Promo' } }]);
    const edited = await run(done.doc, [{ op: 'update', id: f.t, patch: { content: 'New', color: '#FF0000' } }]);
    expect(effective(edited.doc, addr)).toMatchObject({ content: 'Promo', color: '#FF0000' });
    expect(effective(edited.doc, `${f.i2}/${f.t}`)).toMatchObject({ content: 'Hello', color: '#FF0000' });
  });

  it('existing override: the inverse restores the old value per property', async () => {
    const f = fixture();
    const addr = `${f.i1}/${f.t}`;
    const first = await run(f.doc, [{ op: 'update', id: addr, patch: { content: 'A' } }]);
    const { done } = await roundTrip(first.doc, [{ op: 'update', id: addr, patch: { content: 'B', size: 20 } }]);
    expect(done.inverse).toEqual([
      { op: 'update', id: addr, patch: { content: 'A' } },
      { op: 'resetOverride', id: addr, props: ['size'] },
    ]);
  });

  it('update instance: instance keys go to the instance, node keys become root overrides', async () => {
    const f = fixture();
    const fills = [{ type: 'solid', color: '#FEF3C7' }];
    const { done } = await roundTrip(f.doc, [{ op: 'update', id: f.i1, patch: { name: 'Promo card', fills } }]);
    const inst = stored(done.doc, f.i1)!;
    expect(inst.name).toBe('Promo card');
    expect(inst.overrides).toEqual({ [f.m]: { fills } });
    expect(effective(done.doc, f.i1)).toMatchObject({ name: 'Promo card', fills });
  });

  it('missing address → NOT_FOUND; invalid value/key → SCHEMA_INVALID; no trace', async () => {
    const f = fixture();
    expect((await rejects(run(f.doc, [{ op: 'update', id: `${f.i1}/Zzzzzzzz`, patch: { content: 'x' } }]))).code).toBe('NOT_FOUND');
    expect((await rejects(run(f.doc, [{ op: 'update', id: `${f.t}/${f.t}`, patch: { content: 'x' } }]))).code).toBe('NOT_FOUND');
    for (const patch of [{ size: -1 }, { children: [] }, { component: { props: [], slots: [] } }, { bogus: 1 }, { type: 'rect' }]) {
      expect((await rejects(run(f.doc, [{ op: 'update', id: `${f.i1}/${f.t}`, patch }]))).code).toBe('SCHEMA_INVALID');
    }
    expect((await rejects(run(f.doc, [{ op: 'update', id: f.i1, patch: { size: 'big' } }]))).code).toBe('SCHEMA_INVALID');
  });

  it('master changes type: stale overrides ignored, commit succeeds, reported', async () => {
    const f = fixture();
    const o = await run(f.doc, [{ op: 'update', id: `${f.i1}/${f.t}`, patch: { content: 'Promo', name: 'Judul promo' } }]);
    const r = await run(o.doc, [{ op: 'replace', id: f.t, node: { type: 'rect', name: 'Line', width: 10, height: 2 } }]);
    const eff = effective(r.doc, `${f.i1}/${f.t}`)!;
    expect(eff.type).toBe('rect');
    expect(eff.content).toBeUndefined();
    expect(eff.name).toBe('Judul promo');
    const issues = instanceIssues(resolveDocument(r.doc));
    expect(issues.some((i) => i.instanceId === f.i1 && i.kind === 'override' && i.key === f.t && i.detail.includes('content'))).toBe(true);
    // binding the text prop to content is no longer valid for a rect either: ignored and reported.
    expect(issues.some((i) => i.kind === 'bind')).toBe(true);
  });

  it('applyOps: ref in the first segment of a composite address', async () => {
    const f = fixture();
    const r = await run(f.doc, [
      { op: 'add', parentId: f.home, node: { type: 'instance', name: 'New', componentId: f.m }, ref: 'k' },
      { op: 'update', id: `@k/${f.t}`, patch: { content: 'Through ref' } },
    ]);
    expect(effective(r.doc, `${r.value.refs.k}/${f.t}`)!.content).toBe('Through ref');
  });
});

describe('resetOverride', () => {
  it('per property, whole entry, orphan key; inverse = the old overrides map', async () => {
    const f = fixture();
    const addr = `${f.i1}/${f.t}`;
    const o = await run(f.doc, [
      { op: 'update', id: addr, patch: { content: 'A', size: 20 } },
      { op: 'update', id: f.i1, patch: { overrides: { [f.t]: { content: 'A', size: 20 }, Gone1234: { content: 'x' } } } },
    ]);
    const one = await roundTrip(o.doc, [{ op: 'resetOverride', id: addr, props: ['size'] }]);
    expect(stored(one.done.doc, f.i1)!.overrides[f.t]).toEqual({ content: 'A' });
    expect(one.done.inverse).toEqual([{ op: 'update', id: f.i1, patch: { overrides: stored(o.doc, f.i1)!.overrides } }]);
    const all = await roundTrip(o.doc, [{ op: 'resetOverride', id: addr }, { op: 'resetOverride', id: `${f.i1}/Gone1234` }]);
    expect(stored(all.done.doc, f.i1)!.overrides).toBeUndefined();
    expect(effective(all.done.doc, addr)!.content).toBe('Hello');
    const none = await run(o.doc, [{ op: 'resetOverride', id: f.i2 }]);
    expect(none.inverse).toEqual([]);
  });

  it('not an instance / bad props → SCHEMA_INVALID; missing → NOT_FOUND', async () => {
    const f = fixture();
    expect((await rejects(run(f.doc, [{ op: 'resetOverride', id: f.t }]))).code).toBe('SCHEMA_INVALID');
    expect((await rejects(run(f.doc, [{ op: 'resetOverride', id: f.i1, props: [] }]))).code).toBe('SCHEMA_INVALID');
    expect((await rejects(run(f.doc, [{ op: 'resetOverride', id: 'Zzzzzzzz' }]))).code).toBe('NOT_FOUND');
  });
});

describe('slot', () => {
  it('add to I/B fills the slot; the last node leaving removes the slot key; round-trip inverse', async () => {
    const f = fixture();
    const slot = `${f.i1}/${f.b}`;
    const added = await roundTrip(f.doc, [{ op: 'add', parentId: slot, node: { type: 'text', name: 'Content A', content: 'Hello slot', size: 14 }, ref: 's' }]);
    const sid = added.done.value.refs.s!;
    expect(stored(added.done.doc, f.i1)!.slots).toEqual({ body: [expect.objectContaining({ id: sid })] });
    expect(effective(added.done.doc, `${f.i1}/${f.b}`)!.children.map((c: Raw) => c.id)).toEqual([sid]);
    expect(added.done.created.map((c) => c.id)).toEqual([sid]);
    const out = await roundTrip(added.done.doc, [{ op: 'move', id: sid, parentId: f.home }]);
    expect(stored(out.done.doc, f.i1)!.slots).toBeUndefined();
    const back = await roundTrip(out.done.doc, [{ op: 'move', id: sid, parentId: slot, index: 0 }]);
    expect(stored(back.done.doc, f.i1)!.slots.body[0].id).toBe(sid);
    // slot content can be updated, duplicated (new ID) and removed through its stored ID.
    const dup = await roundTrip(added.done.doc, [{ op: 'update', id: sid, patch: { content: 'X' } }, { op: 'duplicate', id: sid, ref: 'd' }]);
    expect(stored(dup.done.doc, f.i1)!.slots.body.map((n: Raw) => n.content)).toEqual(['X', 'X']);
    await roundTrip(added.done.doc, [{ op: 'remove', id: sid }]);
  });

  it('address that is not a slot, a board into a slot, or moving into a slot inside itself → SCHEMA_INVALID', async () => {
    const f = fixture();
    const text = { type: 'text', name: 'x', content: 'x', size: 12 };
    expect((await rejects(run(f.doc, [{ op: 'add', parentId: `${f.i1}/${f.t}`, node: text }]))).code).toBe('SCHEMA_INVALID');
    expect((await rejects(run(f.doc, [{ op: 'add', parentId: `${f.i1}/${f.b}`, node: boardIn() }]))).code).toBe('SCHEMA_INVALID');
    expect((await rejects(run(f.doc, [{ op: 'move', id: f.i1, parentId: `${f.i1}/${f.b}` }]))).code).toBe('SCHEMA_INVALID');
    expect((await rejects(run(f.doc, [{ op: 'add', parentId: `Zzzzzzzz/${f.b}`, node: text }]))).code).toBe('NOT_FOUND');
  });

  it('orphaned slot content (slot name gone from the master): remove and move still have inverses', async () => {
    const f = fixture();
    const a = await run(f.doc, [{ op: 'add', parentId: `${f.i1}/${f.b}`, node: { type: 'text', name: 'Content A', content: 'A', size: 14 }, ref: 's' }]);
    const sid = a.value.refs.s!;
    const orphan = await run(a.doc, [{ op: 'setComponent', id: f.m, component: { props: [], slots: [] } }]);
    await roundTrip(orphan.doc, [{ op: 'remove', id: sid }]);
    await roundTrip(orphan.doc, [{ op: 'move', id: sid, parentId: f.home }]);
  });
});

describe('detach and master removal', () => {
  it('detach: plain nodes with new IDs and the same look, slot content keeps its ID; the inverse restores the instance', async () => {
    const f = fixture();
    const prep = await run(f.doc, [
      { op: 'update', id: `${f.i1}/${f.t}`, patch: { content: 'Promo' } },
      { op: 'add', parentId: `${f.i1}/${f.b}`, node: { type: 'text', name: 'Content A', content: 'A', size: 14 }, ref: 's' },
    ]);
    const before = effective(prep.doc, f.i1);
    const { done } = await roundTrip(prep.doc, [{ op: 'detach', id: f.i1, ref: 'd' }]);
    const nid = done.value.refs.d!;
    expect(nid).not.toBe(f.i1);
    const node = stored(done.doc, nid)!;
    expect(node.type).toBe('frame');
    expect(node.component).toBeUndefined();
    expect(shape(effective(done.doc, nid))).toEqual(shape(before));
    expect(node.children[0].content).toBe('Promo');
    expect(node.children[1].children[0].id).toBe(prep.value.refs.s);
    expect(stored(done.doc, f.i1)).toBeUndefined();
    expect(done.inverse[0]).toEqual({ op: 'remove', id: nid });
  });

  it('detach of a non-instance → SCHEMA_INVALID; an instance hidden by its own prop → null, removed', async () => {
    const f = fixture();
    expect((await rejects(run(f.doc, [{ op: 'detach', id: f.t }]))).code).toBe('SCHEMA_INVALID');
    const def = {
      props: [{ name: 'show', type: 'boolean', default: true, binds: [{ nodeId: f.m, prop: 'visible' }] }],
      slots: [{ name: 'body', nodeId: f.b }],
    };
    const hid = await run(f.doc, [{ op: 'setComponent', id: f.m, component: def }, { op: 'update', id: f.i1, patch: { props: { show: false } } }]);
    const tx = beginTransaction(hid.doc, { sessionId: 's' });
    expect(tx.detach(f.i1)).toBeNull();
    tx.rollback();
    await roundTrip(hid.doc, [{ op: 'detach', id: f.i1 }]);
  });

  it('removing a master detaches every instance in one rev; the inverse restores master and instances (same IDs)', async () => {
    const f = fixture();
    const prep = await run(f.doc, [{ op: 'update', id: `${f.i2}/${f.t}`, patch: { content: 'Two' } }]);
    const before = [effective(prep.doc, f.i1), effective(prep.doc, f.i2)].map(shape);
    const { done } = await roundTrip(prep.doc, [{ op: 'remove', id: f.m }]);
    expect(done.doc.rev).toBe(prep.doc.rev + 1);
    expect(stored(done.doc, f.m)).toBeUndefined();
    expect(instancesOf(done.doc, f.m)).toEqual([]);
    const home = done.doc.pages[0]!.children[0]! as BoardNode;
    expect(home.children.map((c) => c.type)).toEqual(['frame', 'frame']);
    expect(home.children.map((c) => shape(effective(done.doc, c.id)))).toEqual(before);
  });

  it('replacing a master without component, and update {component:null}, also detach', async () => {
    const f = fixture();
    const r = await roundTrip(f.doc, [{ op: 'replace', id: f.m, node: { type: 'frame', name: 'Not a master', layout: 'row' } }]);
    expect(instancesOf(r.done.doc, f.m)).toEqual([]);
    const u = await roundTrip(f.doc, [{ op: 'update', id: f.m, patch: { component: null } }]);
    expect(instancesOf(u.done.doc, f.m)).toEqual([]);
  });

  it('instance inside another master: override keys of the outer instance are remapped, override text kept', async () => {
    const f = fixture();
    const tx = beginTransaction(f.doc, { sessionId: 's', random: seeded(9) });
    const n = tx.add(f.home, { type: 'frame', name: 'List', layout: 'column' });
    const j = tx.add(n, { type: 'instance', name: 'Inner card', componentId: f.m });
    tx.setComponent(n, { props: [{ name: 'tampil', type: 'boolean', default: true, binds: [{ nodeId: j, prop: 'visible' }] }], slots: [] });
    const x = tx.add(f.home, { type: 'instance', name: 'List A', componentId: n });
    tx.update(`${x}/${j}/${f.t}`, { content: 'From outside' });
    const doc = tx.commit('nested').doc;
    expect(stored(doc, x)!.overrides).toEqual({ [`${j}/${f.t}`]: { content: 'From outside' } });
    const { done } = await roundTrip(doc, [{ op: 'remove', id: f.m }]);
    const newJ = stored(done.doc, n)!.children[0];
    expect(newJ.type).toBe('frame');
    const newT = newJ.children[0].id;
    expect(stored(done.doc, x)!.overrides).toEqual({ [newT]: { content: 'From outside' } });
    expect(stored(done.doc, n)!.component.props[0].binds[0].nodeId).toBe(newJ.id);
    expect(effective(done.doc, `${x}/${newT}`)!.content).toBe('From outside');
    expect(instanceIssues(resolveDocument(done.doc))).toEqual([]);
  });

  it('removing a frame holding a master and its own instance: only outside instances are detached', async () => {
    const f = fixture();
    const tx = beginTransaction(f.doc, { sessionId: 's' });
    const wrap = tx.add(f.home, { type: 'frame', name: 'Bungkus', layout: 'column' });
    tx.move(f.m, wrap);
    const inner = tx.add(wrap, { type: 'instance', name: 'Inner', componentId: f.m });
    const doc = tx.commit('wrap').doc;
    const { done } = await roundTrip(doc, [{ op: 'remove', id: wrap }]);
    expect(stored(done.doc, inner)).toBeUndefined();
    expect(instancesOf(done.doc, f.m)).toEqual([]);
    expect((done.doc.pages[0]!.children[0] as BoardNode).children.map((c) => c.type)).toEqual(['frame', 'frame']);
  });
});

describe('tree and addresses', () => {
  it('composite address in move/remove/replace/duplicate/detach/setComponent → SCHEMA_INVALID with a hint', async () => {
    const f = fixture();
    const addr = `${f.i1}/${f.t}`;
    for (const o of [
      { op: 'remove', id: addr },
      { op: 'move', id: addr, parentId: f.home },
      { op: 'replace', id: addr, node: { type: 'rect', name: 'r' } },
      { op: 'duplicate', id: addr },
      { op: 'detach', id: addr },
      { op: 'setComponent', id: addr, component: null },
    ]) {
      const e = await rejects(run(f.doc, [o]));
      expect(e.code).toBe('SCHEMA_INVALID');
      expect(e.hint).toContain('update(address, patch)');
    }
  });

  it('duplicate master: bind/slot point at the copy; duplicate instance with slots: new slot content IDs', async () => {
    const f = fixture();
    const d = await run(f.doc, [{ op: 'duplicate', id: f.m, ref: 'm2' }]);
    const m2 = stored(d.doc, d.value.refs.m2!)!;
    const [t2, b2] = m2.children.map((c: Raw) => c.id);
    expect(m2.component.props[0].binds[0].nodeId).toBe(t2);
    expect(m2.component.slots[0].nodeId).toBe(b2);
    const s = await run(f.doc, [{ op: 'add', parentId: `${f.i1}/${f.b}`, node: { type: 'text', name: 'Content', content: 'A', size: 12 }, ref: 's' }]);
    const di = await run(s.doc, [{ op: 'duplicate', id: f.i1, ref: 'c' }]);
    const copy = stored(di.doc, di.value.refs.c!)!;
    expect(copy.slots.body[0].id).not.toBe(s.value.refs.s);
    // Review k3: duplicate with a patch (e.g. a move) also gives the copied slot content new IDs.
    const dp = await roundTrip(s.doc, [{ op: 'duplicate', id: f.i1, patch: { name: 'Kartu A salinan' }, ref: 'c' }]);
    const copy2 = stored(dp.done.doc, dp.done.value.refs.c!)!;
    expect(copy2.name).toBe('Kartu A salinan');
    expect(copy2.slots.body[0].id).not.toBe(s.value.refs.s);
  });

  it('setComponent on a node inside a master, holding a master, or in slot content → SCHEMA_INVALID at the op (catchable)', async () => {
    const f = fixture();
    const nested = await rejects(run(f.doc, [{ op: 'setComponent', id: f.b, component: { props: [], slots: [] } }]));
    expect(nested.code).toBe('SCHEMA_INVALID');
    expect(nested.message).toContain(`ops[0] setComponent`);
    expect(nested.message).toContain(`inside master ${f.m}`);
    const tx = beginTransaction(f.doc, { sessionId: 's' });
    const wrap = tx.add(f.home, { type: 'frame', name: 'Bungkus' });
    tx.move(f.m, wrap);
    expect(() => tx.setComponent(wrap, { props: [], slots: [] })).toThrow(/contains master/);
    const s = tx.add(`${f.i1}/${f.b}`, { type: 'frame', name: 'In slot' });
    expect(() => tx.setComponent(s, { props: [], slots: [] })).toThrow(/isi slot/);
    // a failed op leaves no trace; the transaction can still be committed.
    expect(tx.commit('still valid').entry).not.toBeNull();
  });
});

// spec-override-engine phase 1: variant carry by name path and general reset semantics.
describe('override carry when the variant changes', () => {
  const tone = { name: 'tone', type: 'enum', options: ['solid', 'ghost'], default: 'solid', binds: [] };
  /**
   * Solid/ghost masters of one set. Same name paths: Label, Label#2, Row/Label, Row/Part.
   * Part is an instance of component C holding a text Inner — tests the nested key `J/X`.
   */
  function variantFixture() {
    const tx = beginTransaction(createDocument(seeded(11)), { sessionId: 's', random: seeded(12) });
    const home = tx.add(null, boardIn('Home'));
    const c = tx.add(home, { type: 'frame', name: 'Part master', layout: 'column' });
    const x = tx.add(c, { type: 'text', name: 'Inner', content: 'inner', size: 11 });
    tx.setComponent(c, { props: [], slots: [] });
    const make = (name: string, toneValue: 'solid' | 'ghost') => {
      const m = tx.add(home, { type: 'frame', name, layout: 'column', fills: [{ type: 'solid', color: '#FFFFFF' }] });
      const title = tx.add(m, { type: 'text', name: 'Label', content: `${toneValue} utama`, size: 14 });
      const second = tx.add(m, { type: 'text', name: 'Label', content: `${toneValue} kedua`, size: 12 });
      const row = tx.add(m, { type: 'frame', name: 'Row', layout: 'row' });
      const caption = tx.add(row, { type: 'text', name: 'Label', content: `${toneValue} caption`, size: 10 });
      const part = tx.add(m, { type: 'instance', name: 'Part', componentId: c });
      const body = tx.add(m, { type: 'frame', name: 'Body', layout: 'column' });
      const label = { name: 'label', type: 'text', default: `${toneValue} utama`, binds: [{ nodeId: title, prop: 'content' }] };
      tx.setComponent(m, { props: [tone, label], slots: [{ name: 'body', nodeId: body }] });
      tx.update(m, { variantOf: { set: 'button', props: { tone: toneValue } } });
      return { m, title, second, row, caption, part, body };
    };
    const solid = make('Button solid', 'solid');
    const ghost = make('Button ghost', 'ghost');
    const i = tx.add(home, { type: 'instance', name: 'Button', componentId: solid.m, props: { label: 'Keep me' } });
    const doc = tx.commit('variant fixture').doc;
    return { doc, home, c, x, solid, ghost, i };
  }

  it('root alias, duplicate sibling #2, layer inside a frame and nested instance are carried deterministically; exact undo', async () => {
    const f = variantFixture();
    const rootFill = [{ type: 'solid', color: '#FEF3C7' }];
    const withOverrides = await run(f.doc, [
      { op: 'update', id: f.i, patch: { fills: rootFill } },
      { op: 'update', id: `${f.i}/${f.solid.title}`, patch: { content: 'Judul override' } },
      { op: 'update', id: `${f.i}/${f.solid.second}`, patch: { color: '#FF0000' } },
      { op: 'update', id: `${f.i}/${f.solid.caption}`, patch: { size: 13 } },
      { op: 'update', id: `${f.i}/${f.solid.part}/${f.x}`, patch: { content: 'nested override' } },
      { op: 'add', parentId: `${f.i}/${f.solid.body}`, node: { type: 'text', name: 'Slot content', content: 'slot stays', size: 12 }, ref: 'slotText' },
    ]);
    const before = content(withOverrides.doc);
    const slotsBefore = stored(withOverrides.doc, f.i)!.slots;
    const { done, undone, redone } = await roundTrip(withOverrides.doc, [{ op: 'update', id: f.i, patch: { variant: { tone: 'ghost' } } }]);
    expect(stored(done.doc, f.i)!.overrides).toEqual({
      [f.solid.m]: { fills: rootFill },
      [f.ghost.title]: { content: 'Judul override' },
      [f.ghost.second]: { color: '#FF0000' },
      [f.ghost.caption]: { size: 13 },
      [`${f.ghost.part}/${f.x}`]: { content: 'nested override' },
    });
    expect(effective(done.doc, `${f.i}/${f.ghost.title}`)!.content).toBe('Judul override');
    expect(effective(done.doc, `${f.i}/${f.ghost.part}/${f.x}`)!.content).toBe('nested override');
    // Props and slot content are not overrides: not translated, not dropped.
    expect(stored(done.doc, f.i)!.props).toEqual({ label: 'Keep me' });
    expect(stored(done.doc, f.i)!.slots).toEqual(slotsBefore);
    expect(content(undone.doc)).toEqual(before);
    expect(content(redone.doc)).toEqual(content(done.doc));

    // variant:null carries overrides back from the ghost master to the solid anchor with the same rules.
    const back = await roundTrip(done.doc, [{ op: 'update', id: f.i, patch: { variant: null } }]);
    expect(stored(back.done.doc, f.i)!.overrides).toEqual({
      [f.solid.m]: { fills: rootFill },
      [f.solid.title]: { content: 'Judul override' },
      [f.solid.second]: { color: '#FF0000' },
      [f.solid.caption]: { size: 13 },
      [`${f.solid.part}/${f.x}`]: { content: 'nested override' },
    });
  });

  it('a layer renamed in the target is not carried and is still restored exactly by undo', async () => {
    const f = variantFixture();
    const renamed = await run(f.doc, [{ op: 'update', id: f.ghost.caption, patch: { name: 'Caption' } }]);
    const withOverrides = await run(renamed.doc, [
      { op: 'update', id: `${f.i}/${f.solid.caption}`, patch: { size: 13 } },
      { op: 'update', id: `${f.i}/${f.solid.second}`, patch: { color: '#FF0000' } },
    ]);
    const before = content(withOverrides.doc);
    const { done, undone } = await roundTrip(withOverrides.doc, [{ op: 'update', id: f.i, patch: { variant: { tone: 'ghost' } } }]);
    expect(stored(done.doc, f.i)!.overrides).toEqual({ [f.ghost.second]: { color: '#FF0000' } });
    expect(content(undone.doc)).toEqual(before);
  });

  it('switching componentId to another anchor in the set carries; to a master outside the set does not', async () => {
    const f = variantFixture();
    const withOverrides = await run(f.doc, [{ op: 'update', id: `${f.i}/${f.solid.title}`, patch: { content: 'Judul override' } }]);
    const carried = await roundTrip(withOverrides.doc, [{ op: 'update', id: f.i, patch: { componentId: f.ghost.m } }]);
    expect(stored(carried.done.doc, f.i)!.overrides).toEqual({ [f.ghost.title]: { content: 'Judul override' } });

    const tx = beginTransaction(carried.done.doc, { sessionId: 's', random: seeded(13) });
    const outside = tx.add(f.home, { type: 'frame', name: 'Outside', layout: 'column' });
    const outsideTitle = tx.add(outside, { type: 'text', name: 'Label', content: 'outside', size: 14 });
    tx.setComponent(outside, { props: [], slots: [] });
    const seededDoc = tx.commit('outside master').doc;
    // Move the anchor back to solid with ghost overrides that are still valid as stored keys.
    const back = await run(seededDoc, [{ op: 'update', id: f.i, patch: { componentId: f.solid.m, overrides: { [f.solid.title]: { content: 'kept' } } } }]);
    const moved = await run(back.doc, [{ op: 'update', id: f.i, patch: { componentId: outside } }]);
    expect(stored(moved.doc, f.i)!.overrides).toEqual({ [f.solid.title]: { content: 'kept' } });
    expect(stored(moved.doc, f.i)!.overrides![outsideTitle]).toBeUndefined();
  });

  it('an explicit overrides patch on the same op wins over carry (escape hatch)', async () => {
    const f = variantFixture();
    const withOverrides = await run(f.doc, [{ op: 'update', id: `${f.i}/${f.solid.title}`, patch: { content: 'Judul override' } }]);
    const explicit = { Zzzzzzz1: { content: 'manual' } };
    const done = await run(withOverrides.doc, [{ op: 'update', id: f.i, patch: { variant: { tone: 'ghost' }, overrides: explicit } }]);
    expect(stored(done.doc, f.i)!.overrides).toEqual(explicit);
  });
});

describe('resetOverride scope subtree/owner', () => {
  it('subtree clears the target and its master tree descendants (not a string prefix); self is still only the target entry', async () => {
    const f = fixture();
    const withOverrides = await run(f.doc, [
      { op: 'update', id: `${f.i1}/${f.t}`, patch: { content: 'Judul override' } },
      { op: 'update', id: `${f.i1}/${f.b}`, patch: { gap: 20 } },
      { op: 'update', id: `${f.i1}/${f.s0}`, patch: { content: 'Content override' } },
    ]);
    const before = content(withOverrides.doc);
    const { done, undone } = await roundTrip(withOverrides.doc, [{ op: 'resetOverride', id: `${f.i1}/${f.b}`, scope: 'subtree' }]);
    expect(stored(done.doc, f.i1)!.overrides).toEqual({ [f.t]: { content: 'Judul override' } });
    expect(content(undone.doc)).toEqual(before);

    const self = await run(withOverrides.doc, [{ op: 'resetOverride', id: `${f.i1}/${f.b}` }]);
    expect(stored(self.doc, f.i1)!.overrides).toEqual({
      [f.t]: { content: 'Judul override' },
      [f.s0]: { content: 'Content override' },
    });
  });

  it('selective props apply to every subtree entry; owner also clears orphan keys', async () => {
    const f = fixture();
    const base = await run(f.doc, [
      { op: 'update', id: `${f.i1}/${f.b}`, patch: { gap: 20, padding: 8 } },
      { op: 'update', id: `${f.i1}/${f.s0}`, patch: { content: 'Content override', color: '#FF0000' } },
    ]);
    const withOrphan = await run(base.doc, [
      { op: 'update', id: f.i1, patch: { overrides: { ...stored(base.doc, f.i1)!.overrides, Zzzzzzz1: { content: 'basi' } } } },
    ]);
    const partial = await roundTrip(withOrphan.doc, [{ op: 'resetOverride', id: `${f.i1}/${f.b}`, props: ['gap', 'color'], scope: 'subtree' }]);
    expect(stored(partial.done.doc, f.i1)!.overrides).toEqual({
      [f.b]: { padding: 8 },
      [f.s0]: { content: 'Content override' },
      Zzzzzzz1: { content: 'basi' },
    });
    const owner = await roundTrip(withOrphan.doc, [{ op: 'resetOverride', id: f.i1, scope: 'owner' }]);
    expect(stored(owner.done.doc, f.i1)!.overrides).toBeUndefined();
  });

  it('a nested instance subtree includes J/X keys; an invalid scope is refused with an actionable error', async () => {
    const tx = beginTransaction(createDocument(seeded(21)), { sessionId: 's', random: seeded(22) });
    const home = tx.add(null, boardIn('Home'));
    const c = tx.add(home, { type: 'frame', name: 'Part master', layout: 'column' });
    const x = tx.add(c, { type: 'text', name: 'Inner', content: 'inner', size: 11 });
    tx.setComponent(c, { props: [], slots: [] });
    const m = tx.add(home, { type: 'frame', name: 'Master', layout: 'column' });
    const j = tx.add(m, { type: 'instance', name: 'Part', componentId: c });
    const sibling = tx.add(m, { type: 'text', name: 'Sibling', content: 'sibling', size: 12 });
    tx.setComponent(m, { props: [], slots: [] });
    const i = tx.add(home, { type: 'instance', name: 'Inst', componentId: m });
    const doc = tx.commit('nested fixture').doc;
    const withOverrides = await run(doc, [
      { op: 'update', id: `${i}/${j}`, patch: { fills: [{ type: 'solid', color: '#EEEEEE' }] } },
      { op: 'update', id: `${i}/${j}/${x}`, patch: { content: 'nested override' } },
      { op: 'update', id: `${i}/${sibling}`, patch: { content: 'sibling override' } },
    ]);
    const done = await roundTrip(withOverrides.doc, [{ op: 'resetOverride', id: `${i}/${j}`, scope: 'subtree' }]);
    expect(stored(done.done.doc, i)!.overrides).toEqual({ [sibling]: { content: 'sibling override' } });
    expect((await rejects(run(withOverrides.doc, [{ op: 'resetOverride', id: `${i}/${j}`, scope: 'everything' as never }]))).code).toBe('SCHEMA_INVALID');
  });
});
