// JSON ops (AD-7) and inverse ops (AD-8): every op kind, combinations, undo → redo round trips, tokens and modes,
// token inference detach, op shape errors, local refs and conflicting inserts.
import { describe, expect, it } from 'vitest';
import { LakarError, type DocOp, type LakarDocument } from '@lakar/schema';
import { IdAllocator, applyOps, beginTransaction, createDocument, transact } from './index.js';

const seeded = (seed = 42) => {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 0x1_0000_0000);
};
const boardIn = (name = 'Home', x = 0) => ({ type: 'board', name, x, y: 0, width: 390, height: 844, screen: 'mobile' });

/** Board Home > frame Content (column) > [text Title, rect Line], frame Free (layout none) > rect Box; board Second. */
function fixture() {
  const tx = beginTransaction(createDocument(seeded(1)), { sessionId: 's', random: seeded(2) });
  const home = tx.add(null, boardIn('Home'));
  const body = tx.add(home, { type: 'frame', name: 'Content', layout: 'column', gap: 8, padding: 16 });
  const title = tx.add(body, { type: 'text', name: 'Title', content: 'Hello', size: 32 });
  const line = tx.add(body, { type: 'rect', name: 'Line', width: 100, height: 1 });
  const freeBoard = tx.add(home, { type: 'frame', name: 'Free', width: 200, height: 200 });
  const box = tx.add(freeBoard, { type: 'rect', name: 'Box', x: 10, y: 10, width: 20, height: 20 });
  const second = tx.add(null, boardIn('Second', 500));
  const doc = tx.commit('fixture').doc;
  return { doc, home, body, title, line, freeBoard, box, second };
}

const run = (doc: LakarDocument, ops: unknown) => transact(doc, { sessionId: 'viewer', description: 'ops' }, (tx) => applyOps(tx, ops));

/** Document content compared by undo (rev ignored; absent `tokens` ≡ `{}`). */
const content = (d: LakarDocument) => ({ pages: d.pages, tokens: d.tokens ?? {}, tokenModes: d.tokenModes, flows: d.flows });

/** Commit `ops`, undo with its inverse, then redo with the inverse of the undo; content must round-trip exactly. */
async function roundTrip(doc: LakarDocument, ops: DocOp[]) {
  const done = await run(doc, ops);
  expect(done.entry).not.toBeNull();
  expect(done.inverse.length).toBeGreaterThan(0);
  const undone = await run(done.doc, done.inverse);
  expect(undone.doc.rev).toBe(done.doc.rev + 1);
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
  return expect.unreachable('should throw') as never;
}

const find = (doc: LakarDocument, id: string): Record<string, any> | undefined => {
  const walk = (n: any): any => (n.id === id ? n : (n.children ?? []).map(walk).find(Boolean));
  for (const p of doc.pages) for (const b of p.children) {
    const hit = walk(b);
    if (hit) return hit;
  }
  return undefined;
};

describe('applyOps + inverse per op kind', () => {
  it('update: the inverse only has changed keys (old value or null)', async () => {
    const f = fixture();
    const { done } = await roundTrip(f.doc, [{ op: 'update', id: f.body, patch: { gap: 12, padding: null, opacity: 0.5 } }]);
    expect(done.inverse).toEqual([{ op: 'update', id: f.body, patch: { gap: 8, padding: 16, opacity: null } }]);
  });

  it('update x on a child of a layout none frame: the implicit position is restored too', async () => {
    const f = fixture();
    const tx = beginTransaction(f.doc, { sessionId: 's' });
    const free = tx.add(f.freeBoard, { type: 'rect', name: 'Plain', width: 5, height: 5 });
    const doc = tx.commit('plain').doc;
    const { done } = await roundTrip(doc, [{ op: 'update', id: free, patch: { x: 30 } }]);
    expect(done.inverse).toEqual([{ op: 'update', id: free, patch: { x: null, position: null } }]);
  });

  it('update without changes: commit (new rev) without inverse', async () => {
    const f = fixture();
    const r = await run(f.doc, [{ op: 'update', id: f.body, patch: { gap: 8 } }]);
    expect(r.doc.rev).toBe(f.doc.rev + 1);
    expect(r.inverse).toEqual([]);
  });

  it('replace (type change) and add/duplicate/remove/move', async () => {
    const f = fixture();
    await roundTrip(f.doc, [{ op: 'replace', id: f.line, node: { type: 'ellipse', name: 'Round', width: 10, height: 10 } }]);
    await roundTrip(f.doc, [{ op: 'add', parentId: f.body, node: { type: 'text', name: 'New', content: 'x', size: 12 } }]);
    await roundTrip(f.doc, [{ op: 'duplicate', id: f.body, patch: { name: 'Content 2' } }]);
    await roundTrip(f.doc, [{ op: 'remove', id: f.title }]);
    await roundTrip(f.doc, [{ op: 'move', id: f.line, parentId: f.body, index: 0 }]);
    await roundTrip(f.doc, [{ op: 'move', id: f.title, parentId: f.home }]);
    await roundTrip(f.doc, [{ op: 'move', id: f.second, parentId: null, index: 0 }]);
  });

  it('remove a frame with children → insert the whole subtree at its old position, same IDs', async () => {
    const f = fixture();
    const { done, undone } = await roundTrip(f.doc, [{ op: 'remove', id: f.body }]);
    expect(done.inverse).toEqual([{ op: 'insert', parentId: f.home, node: find(f.doc, f.body), index: 0 }]);
    expect(find(undone.doc, f.title)).toEqual(find(f.doc, f.title));
    expect(undone.created.map((c) => c.id)).toEqual([f.body, f.title, f.line]);
  });

  it('remove a board on the second page → insert into that page', async () => {
    const f = fixture();
    // Board Second is moved to the second page.
    const withPage: LakarDocument = structuredClone(f.doc);
    const second = withPage.pages[0]!.children.pop()!;
    expect(second.id).toBe(f.second);
    withPage.pages.push({ id: 'Pg2aaaaa', name: 'Page 2', children: [second] });
    const { done } = await roundTrip(withPage, [{ op: 'remove', id: f.second }]);
    expect(done.inverse[0]).toMatchObject({ op: 'insert', parentId: 'Pg2aaaaa', index: 0 });
  });

  it('setTokens and setTokenModes: the inverse has the old typed definitions or null', async () => {
    const f = fixture();
    const base = (await run(f.doc, [
      { op: 'setTokens', tokens: { 'colors.bg': { type: 'color', value: '#FFFFFF' } } },
      { op: 'setTokenModes', modes: ['light', 'dark'] },
    ])).doc;
    const { done } = await roundTrip(base, [
      { op: 'setTokens', tokens: { 'colors.bg': '#000000', 'spacing.2': 8 } },
      { op: 'setTokenModes', modes: ['light', 'dark', 'dim'] },
      { op: 'update', id: f.body, patch: { gap: { $token: 'spacing.2' } } },
    ]);
    expect(done.inverse).toEqual([
      { op: 'update', id: f.body, patch: { gap: 8 } },
      { op: 'setTokenModes', modes: ['light', 'dark'] },
      { op: 'setTokens', tokens: { 'colors.bg': { type: 'color', value: '#FFFFFF' }, 'spacing.2': null } },
    ]);
    await roundTrip(base, [{ op: 'setTokens', tokens: { 'colors.bg': null } }, { op: 'setTokenModes', modes: null }]);
  });

  it('setFlows (v13): whole list, inverse old flows or null; validates startBoardId and unique ids', async () => {
    const f = fixture();
    const flows = [{ id: 'Flow0001', name: 'Primary', startBoardId: f.home }];
    const base = (await run(f.doc, [{ op: 'setFlows', flows }])).doc;
    expect(base.flows).toEqual(flows);
    const { done } = await roundTrip(base, [{ op: 'setFlows', flows: [...flows, { id: 'Flow0002', name: 'Second', startBoardId: f.second }] }]);
    expect(done.inverse).toEqual([{ op: 'setFlows', flows }]);
    await roundTrip(base, [{ op: 'setFlows', flows: null }]);
    // startBoardId must be a board (not a child node / missing); flow ids must not repeat.
    let e = await rejects(run(f.doc, [{ op: 'setFlows', flows: [{ id: 'Flow0001', name: 'A', startBoardId: f.body }] }]));
    expect(e.code).toBe('SCHEMA_INVALID');
    e = await rejects(run(f.doc, [{ op: 'setFlows', flows: [{ id: 'Flow0001', name: 'A', startBoardId: f.home }, { id: 'Flow0001', name: 'B', startBoardId: f.second }] }]));
    expect(e.code).toBe('SCHEMA_INVALID');
    e = await rejects(run(f.doc, [{ op: 'setFlows', flows: 'x' }]));
    expect(e.code).toBe('SCHEMA_INVALID');
  });

  it('update patch interactions (v13): an array replaces an array, null removes the key', async () => {
    const f = fixture();
    const interactions = [{ id: 'Intr0001', trigger: 'tap', action: { kind: 'navigate', boardId: f.second }, transition: { kind: 'dissolve', durationMs: 200 } }];
    const withI = await run(f.doc, [{ op: 'update', id: f.box, patch: { interactions } }]);
    expect(find(withI.doc, f.box)!.interactions).toEqual(interactions);
    const { done } = await roundTrip(withI.doc, [{ op: 'update', id: f.box, patch: { interactions: null } }]);
    expect(find(done.doc, f.box)!.interactions).toBeUndefined();
    // A wrong interaction shape → SCHEMA_INVALID (validated by the node schema).
    const e = await rejects(run(f.doc, [{ op: 'update', id: f.box, patch: { interactions: [{ id: 'Intr0001', trigger: 'tap', action: { kind: 'navigate' } }] } }]));
    expect(e.code).toBe('SCHEMA_INVALID');
  });

  it('a new flat token that detaches the ref of another node: the inverse restores the ref', async () => {
    const f = fixture();
    const base = (await run(f.doc, [
      { op: 'setTokens', tokens: { n: { type: 'fontSize', value: 16 } } },
      { op: 'update', id: f.title, patch: { size: { $token: 'n' } } },
    ])).doc;
    const { done } = await roundTrip(base, [
      { op: 'setTokens', tokens: { n: null } },
      { op: 'update', id: f.body, patch: { gap: { $token: 'n' } } },
      { op: 'update', id: f.freeBoard, patch: { gap: { $token: 'n' } } },
      { op: 'setTokens', tokens: { n: 16 } },
    ]);
    expect(find(done.doc, f.title)!.size).toBe(16);
    expect(done.doc.tokens!.n!.type).toBe('spacing');
    expect(done.inverse[0]).toEqual({ op: 'update', id: f.title, patch: { size: { $token: 'n' } } });
  });

  it('combination + local refs: one commit, refs, created, opsSummary', async () => {
    const f = fixture();
    const ops: DocOp[] = [
      { op: 'add', parentId: f.home, node: { type: 'frame', name: 'Group', layout: 'row' }, ref: 'g' },
      { op: 'move', id: f.title, parentId: '@g' },
      { op: 'move', id: f.line, parentId: '@g', index: 0 },
      { op: 'update', id: '@g', patch: { gap: 4 } },
      { op: 'duplicate', id: '@g', ref: 'g2' },
      { op: 'update', id: '@g2', patch: { name: 'Group 2' } },
    ];
    const { done } = await roundTrip(f.doc, ops);
    expect(done.entry!.opsSummary).toBe('add×1, move×2, update×2, duplicate×1');
    const g = find(done.doc, done.value.refs.g!)!;
    expect(g.children.map((c: any) => c.name)).toEqual(['Line', 'Title']);
    expect(find(done.doc, done.value.refs.g2!)!.name).toBe('Group 2');
    expect(done.created[0]!.id).toBe(done.value.refs.g);
  });
});

describe('applyOps: more inverse cases', () => {
  it('replace: board, frame with children (children kept), absolute node in a layout none frame', async () => {
    const f = fixture();
    await roundTrip(f.doc, [{ op: 'replace', id: f.home, node: { type: 'board', name: 'New', x: 5, y: 5, width: 100, height: 100, screen: 'app' } }]);
    const { done } = await roundTrip(f.doc, [{ op: 'replace', id: f.body, node: { type: 'frame', name: 'Content', layout: 'row' } }]);
    expect(find(done.doc, f.body)!.children.map((c: any) => c.id)).toEqual([f.title, f.line]);
    await roundTrip(f.doc, [{ op: 'replace', id: f.box, node: { type: 'ellipse', name: 'Round', width: 4, height: 4 } }]);
  });

  it('insert a board into a page (page ID and null)', async () => {
    const f = fixture();
    const board = { ...find(f.doc, f.second)!, id: 'Newbrd01' };
    const byId = await run(f.doc, [{ op: 'insert', parentId: f.doc.pages[0]!.id, node: board, index: 0 }]);
    expect(byId.doc.pages[0]!.children[0]!.id).toBe('Newbrd01');
    const byNull = await run(f.doc, [{ op: 'insert', parentId: null, node: board }]);
    expect(byNull.doc.pages[0]!.children.at(-1)!.id).toBe('Newbrd01');
    expect(byNull.inverse).toEqual([{ op: 'remove', id: 'Newbrd01' }]);
  });

  it('reserve: inserted IDs are not allocated again by a later add', async () => {
    const f = fixture();
    const next = new IdAllocator([], seeded(7)).next();
    const tx = beginTransaction(f.doc, { sessionId: 's', random: seeded(7) });
    tx.insert(f.body, { type: 'rect', name: 'R', width: 1, height: 1, id: next });
    const added = tx.add(f.body, { type: 'rect', name: 'S', width: 1, height: 1 });
    expect(added).not.toBe(next);
  });

  it('a token touched twice in one transaction; tokenModes from absent', async () => {
    const f = fixture();
    await roundTrip(f.doc, [
      { op: 'setTokens', tokens: { 'colors.a': '#111111' } },
      { op: 'setTokens', tokens: { 'colors.a': '#222222' } },
      { op: 'setTokens', tokens: { 'colors.a': null, 'colors.b': { type: 'color', value: '#333333' } } },
      { op: 'setTokens', tokens: { 'colors.a': '#444444' } },
    ]);
    expect(f.doc.tokenModes).toBeUndefined();
    await roundTrip(f.doc, [{ op: 'setTokenModes', modes: ['light', 'dark'] }]);
  });

  it('no-effect ops (same token, removing a missing token, move to the same position) have no inverse', async () => {
    const f = fixture();
    const base = (await run(f.doc, [{ op: 'setTokens', tokens: { 'colors.a': { type: 'color', value: '#111111' } } }])).doc;
    const r = await run(base, [
      { op: 'setTokens', tokens: { 'colors.a': '#111111', 'colors.none': null } },
      { op: 'move', id: f.line, parentId: f.body },
      { op: 'move', id: f.title, parentId: f.body, index: 0 },
      { op: 'setTokenModes', modes: null },
    ]);
    expect(r.inverse).toEqual([]);
  });

  it('ref "__proto__" works like any ref', async () => {
    const f = fixture();
    const r = await run(f.doc, [
      { op: 'add', parentId: f.home, node: { type: 'rect', name: 'P', width: 1, height: 1 }, ref: '__proto__' },
      { op: 'update', id: '@__proto__', patch: { width: 2 } },
    ]);
    expect(find(r.doc, r.value.refs['__proto__']!)!.width).toBe(2);
  });
});

describe('applyOps: errors and rollback', () => {
  it('a middle op fails → its error with the ops[i] prefix, original document intact', async () => {
    const f = fixture();
    const before = structuredClone(f.doc);
    const e = await rejects(run(f.doc, [{ op: 'update', id: f.body, patch: { gap: 1 } }, { op: 'update', id: 'Zzzzzzzz', patch: { gap: 2 } }]));
    expect(e.code).toBe('NOT_FOUND');
    expect(e.message).toMatch(/^ops\[1\] update: node Zzzzzzzz does not exist/);
    expect(e.hint).not.toBe('');
    expect(f.doc).toEqual(before);
  });

  it('wrong op shape → SCHEMA_INVALID', async () => {
    const f = fixture();
    const bad: unknown[] = [
      'x',
      [],
      [1],
      [{ op: 'nope' }],
      [{ op: 'update', id: f.body }],
      [{ op: 'update', id: f.body, patch: {}, extra: 1 }],
      [{ op: 'add', parentId: f.home, node: { type: 'rect', name: 'r' }, ref: 'bad ref' }],
      [{ op: 'update', id: '@nope', patch: {} }],
      [
        { op: 'add', parentId: f.home, node: { type: 'rect', name: 'a' }, ref: 'a' },
        { op: 'add', parentId: f.home, node: { type: 'rect', name: 'b' }, ref: 'a' },
      ],
      Array.from({ length: 1001 }, () => ({ op: 'remove', id: f.title })),
    ];
    for (const ops of bad) expect((await rejects(run(f.doc, ops))).code, JSON.stringify(ops).slice(0, 80)).toBe('SCHEMA_INVALID');
  });

  it('insert: clashing ID → CONFLICT; board into frame / child into page → SCHEMA_INVALID; index out of bounds', async () => {
    const f = fixture();
    const title = find(f.doc, f.title)!;
    expect((await rejects(run(f.doc, [{ op: 'insert', parentId: f.home, node: title }]))).code).toBe('CONFLICT');
    const fresh = { ...title, id: 'Newid001' };
    const dup = { type: 'frame', name: 'D', id: 'Newid002', children: [fresh, fresh] };
    expect((await rejects(run(f.doc, [{ op: 'insert', parentId: f.home, node: dup }]))).code).toBe('CONFLICT');
    expect((await rejects(run(f.doc, [{ op: 'insert', parentId: null, node: fresh }]))).code).toBe('SCHEMA_INVALID');
    expect((await rejects(run(f.doc, [{ op: 'insert', parentId: f.body, node: { ...find(f.doc, f.second)!, id: 'Newid003' } }]))).code).toBe('SCHEMA_INVALID');
    expect((await rejects(run(f.doc, [{ op: 'insert', parentId: f.body, node: fresh, index: 9 }]))).code).toBe('SCHEMA_INVALID');
    expect((await rejects(run(f.doc, [{ op: 'insert', parentId: f.title, node: fresh }]))).code).toBe('SCHEMA_INVALID');
    const ok = await run(f.doc, [{ op: 'insert', parentId: f.body, node: fresh, index: 1 }]);
    expect(find(ok.doc, f.body)!.children.map((c: any) => c.id)).toEqual([f.title, 'Newid001', f.line]);
    expect(ok.inverse).toEqual([{ op: 'remove', id: 'Newid001' }]);
  });

  it('stale undo: the inverse target was removed by someone else → NOT_FOUND, no commit', async () => {
    const f = fixture();
    const done = await run(f.doc, [{ op: 'update', id: f.title, patch: { content: 'New' } }]);
    const agent = await run(done.doc, [{ op: 'remove', id: f.title }]);
    expect((await rejects(run(agent.doc, done.inverse))).code).toBe('NOT_FOUND');
  });
});

describe('applyOps: renameToken (epic token-tema story 2)', () => {
  it('rename through a JSON op: one commit, the inverse renames back, exact round trip', async () => {
    const f = fixture();
    const base = (await run(f.doc, [
      { op: 'setTokens', tokens: { 'colors.a': { type: 'color', value: '#111111' } } },
      { op: 'update', id: f.line, patch: { fills: [{ type: 'solid', color: { $token: 'colors.a' } }] } },
      { op: 'update', id: f.box, patch: { stroke: { color: { $token: 'colors.a' }, width: 1, align: 'inside' } } },
    ])).doc;
    const { done } = await roundTrip(base, [{ op: 'renameToken', from: 'colors.a', to: 'colors.ink' }]);
    expect(done.inverse).toEqual([{ op: 'renameToken', from: 'colors.ink', to: 'colors.a' }]);
    expect(find(done.doc, f.box)!.stroke.color).toEqual({ $token: 'colors.ink' });
    expect(done.entry!.opsSummary).toBe('renameToken×1');
  });

  it('wrong op shape → SCHEMA_INVALID; unknown token → TOKEN_UNKNOWN with the ops[i] prefix', async () => {
    const f = fixture();
    const shape = await rejects(run(f.doc, [{ op: 'renameToken', from: 'a' }]));
    expect(shape.code).toBe('SCHEMA_INVALID');
    expect(shape.message).toContain('to');
    const extra = await rejects(run(f.doc, [{ op: 'renameToken', from: 'a', to: 'b', x: 1 }]));
    expect(extra.message).toContain('unknown key x');
    const unknown = await rejects(run(f.doc, [{ op: 'renameToken', from: 'colors.nope', to: 'colors.b' }]));
    expect(unknown.code).toBe('TOKEN_UNKNOWN');
    expect(unknown.message.startsWith('ops[0] ')).toBe(true);
  });
});
