import { describe, expect, it } from 'vitest';
import { CONSTRAINTS_HINT, LakarError, RUNS_HINT, XY_HINT, type LakarDocument } from '@lakar/schema';
import { applyOps, beginTransaction, createDocument, parseDocument, transact, type Transaction } from './index.js';

const fixedNow = () => new Date('2026-11-17T00:00:00.000Z');
/** Deterministic random source (LCG) so two transactions produce the same IDs. */
const seeded = (seed = 42) => {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 0x1_0000_0000);
};
const boardIn = (name = 'Home', x = 0) => ({ type: 'board', name, x, y: 0, width: 390, height: 844, screen: 'mobile' });

function code(fn: () => unknown): string {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(LakarError);
    return (e as LakarError).code;
  }
  return expect.unreachable('the op should throw') as never;
}
function caught(fn: () => unknown): LakarError {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(LakarError);
    return e as LakarError;
  }
  return expect.unreachable('the op should throw') as never;
}

/** Starting document: board Home > frame Content (column) > [text Title, rect Line]; board Second empty. */
function fixture() {
  const tx = beginTransaction(createDocument(seeded(1)), { sessionId: 's', random: seeded(2) });
  const home = tx.add(null, boardIn('Home'));
  const body = tx.add(home, { type: 'frame', name: 'Content', layout: 'column', gap: 8, padding: 16 });
  const title = tx.add(body, { type: 'text', name: 'Title', content: 'Hello', size: 32 });
  const line = tx.add(body, { type: 'rect', name: 'Line', width: 100, height: 1 });
  const second = tx.add(null, boardIn('Second', 500));
  const doc = tx.commit('fixture').doc;
  return { doc, home, body, title, line, second };
}

const find = (doc: LakarDocument, id: string): Record<string, any> | undefined => {
  const walk = (n: any): any => (n.id === id ? n : (n.children ?? []).map(walk).find(Boolean));
  return doc.pages.flatMap((p) => p.children).map(walk).find(Boolean);
};
const childIds = (doc: LakarDocument, id: string): string[] => (find(doc, id)!.children as { id: string }[]).map((c) => c.id);

/**
 * Atomicity of a caught failing op: transaction A runs `setup` + a failing op (caught) then commits,
 * transaction B runs only `setup` then commits, with the same random source. The results must be identical.
 */
function expectAtomic(doc: LakarDocument, setup: (tx: Transaction) => void, failing: (tx: Transaction) => void, expected: string) {
  const a = beginTransaction(doc, { sessionId: 's', random: seeded(7), now: fixedNow });
  setup(a);
  expect(code(() => failing(a))).toBe(expected);
  const b = beginTransaction(doc, { sessionId: 's', random: seeded(7), now: fixedNow });
  setup(b);
  const ra = a.commit('x');
  const rb = b.commit('x');
  expect(ra.doc).toEqual(rb.doc);
  expect(ra.entry).toEqual(rb.entry);
}

describe('add to a page', () => {
  /** Fixture + an empty second page (agents never see page IDs; the viewer uses them). */
  const twoPages = () => {
    const f = fixture();
    const doc = structuredClone(f.doc);
    doc.pages.push({ id: 'PageTwo2', name: 'Page 2', children: [] });
    return { ...f, doc };
  };

  it('add(pageId, board) → a board on that page; add(null) is still the first page', () => {
    const { doc } = twoPages();
    const tx = beginTransaction(doc, { sessionId: 's' });
    const b = tx.add('PageTwo2', boardIn('New'));
    const c = tx.add(null, boardIn('First'));
    const r = tx.commit('add');
    expect(r.doc.pages[1]!.children.map((n) => n.id)).toEqual([b]);
    expect(r.doc.pages[0]!.children.map((n) => n.id)).toContain(c);
    expect(r.created.map((e) => e.id)).toEqual([b, c]);
    expect(parseDocument(r.doc)).toEqual(r.doc);
  });

  it('add(pageId, not a board) → SCHEMA_INVALID, unchanged', () => {
    const { doc, home } = twoPages();
    expectAtomic(doc, (tx) => tx.update(home, { name: 'H' }), (tx) => tx.add('PageTwo2', { type: 'rect', name: 'R' }), 'SCHEMA_INVALID');
  });
});

describe('update', () => {
  it('shallow merge; null removes an optional key; the result is valid', () => {
    const { doc, body } = fixture();
    const tx = beginTransaction(doc, { sessionId: 's' });
    tx.update(body, { gap: 12, padding: null, name: 'New Content' });
    const r = tx.commit('update');
    const n = find(r.doc, body)!;
    expect(n).toMatchObject({ type: 'frame', id: body, name: 'New Content', gap: 12, layout: 'column' });
    expect('padding' in n).toBe(false);
    expect(n.children).toHaveLength(2);
    expect(parseDocument(r.doc)).toEqual(r.doc);
    expect(r.entry!.opsSummary).toBe('update×1');
  });

  it('updates metadata: successful patches are recorded raw, undefined dropped, failed ops left out', () => {
    const { doc, home, body, title } = fixture();
    const tx = beginTransaction(doc, { sessionId: 's' });
    tx.update(body, { gap: 12, padding: undefined });
    expect(code(() => tx.update(title, { x: 1 }))).toBe('SCHEMA_INVALID');
    tx.update(title, { content: 'New' });
    const none = tx.add(home, { type: 'frame', name: 'Free', layout: 'none', width: 100, height: 100 });
    const c = tx.add(none, { type: 'text', name: 'Label', content: 'A', size: 12 });
    tx.update(c, { x: 5 });
    const r = tx.commit('updates');
    expect(r.updates).toEqual([
      { id: body, patch: { gap: 12 } },
      { id: title, patch: { content: 'New' } },
      // implicitAbsolute adds position to the document, but feedback judges the patch the agent asked for.
      { id: c, patch: { x: 5 } },
    ]);
  });

  it.each([
    ['type', { type: 'rect' }, /replace/],
    ['id', { id: 'AAAAAAAA' }, /ID cannot change/],
    ['children', { children: [] }, /add\/move\/remove/],
  ])('patch with %s → SCHEMA_INVALID, working copy unchanged', (_k, patch, hint) => {
    const { doc, body } = fixture();
    expectAtomic(doc, (tx) => tx.update(body, { gap: 4 }), (tx) => tx.update(body, patch), 'SCHEMA_INVALID');
    const e = caught(() => beginTransaction(doc, { sessionId: 's' }).update(body, patch));
    expect(e.hint).toMatch(hint);
  });

  it('x on a flow node → SCHEMA_INVALID + XY_HINT; x with position absolute → ok', () => {
    const { doc, title } = fixture();
    expectAtomic(doc, () => {}, (tx) => tx.update(title, { x: 10 }), 'SCHEMA_INVALID');
    expect(caught(() => beginTransaction(doc, { sessionId: 's' }).update(title, { x: 10 })).hint).toBe(XY_HINT);
    const tx = beginTransaction(doc, { sessionId: 's' });
    tx.update(title, { position: 'absolute', x: 10, y: 4 });
    expect(find(tx.commit('abs').doc, title)).toMatchObject({ position: 'absolute', x: 10, y: 4 });
  });

  it('child of a layout none frame: x/y without position accepted, position:absolute added (add/update/replace/duplicate)', () => {
    const { doc, home, body, title } = fixture();
    const tx = beginTransaction(doc, { sessionId: 's' });
    const none = tx.add(home, { type: 'frame', name: 'Free', layout: 'none', width: 100, height: 100 });
    const dflt = tx.add(home, { type: 'frame', name: 'Default', width: 100, height: 100 });
    // X1 + X4: add with x/y to a none frame (explicit or default).
    const a = tx.add(none, { type: 'rect', name: 'Dot', x: 10, y: 20, width: 4, height: 4 });
    const b = tx.add(dflt, { type: 'rect', name: 'Dot', y: 3, width: 4, height: 4 });
    // X2: update x without position on a child of a none frame.
    const c = tx.add(none, { type: 'text', name: 'Label', content: 'A', size: 12 });
    tx.update(c, { x: 5 });
    tx.replace(a, { type: 'ellipse', name: 'Round', x: 1, y: 2, width: 4, height: 4 });
    const d = tx.duplicate(c, { y: 9 });
    // Without x/y or with x null: no position added.
    const e = tx.add(none, { type: 'rect', name: 'Plain', width: 4, height: 4 });
    const out = tx.commit('none').doc;
    expect(find(out, a)).toMatchObject({ type: 'ellipse', position: 'absolute', x: 1, y: 2 });
    expect(find(out, b)).toMatchObject({ position: 'absolute', y: 3 });
    expect(find(out, c)).toMatchObject({ position: 'absolute', x: 5 });
    expect(find(out, d)).toMatchObject({ position: 'absolute', x: 5, y: 9 });
    expect('position' in find(out, e)!).toBe(false);
    expect(parseDocument(out)).toEqual(out);
    // X3: a flow parent (column frame, board) is still SCHEMA_INVALID + XY_HINT.
    const t2 = beginTransaction(doc, { sessionId: 's' });
    expect(caught(() => t2.add(body, { type: 'rect', name: 'R', x: 1, width: 4, height: 4 })).hint).toBe(XY_HINT);
    expect(caught(() => t2.add(home, { type: 'rect', name: 'R', x: 1, width: 4, height: 4 })).hint).toBe(XY_HINT);
    expect(caught(() => t2.update(title, { x: 1 })).hint).toBe(XY_HINT);
    expect(caught(() => t2.replace(title, { type: 'rect', name: 'R', y: 1, width: 4, height: 4 })).hint).toBe(XY_HINT);
    // Old add error order: bad schema into a missing parent → SCHEMA_INVALID; missing parent → NOT_FOUND.
    expect(code(() => t2.add('ZZZZZZZZ', { type: 'rect', name: 'R', x: 1, width: -1, height: 4 }))).toBe('SCHEMA_INVALID');
    expect(code(() => t2.add('ZZZZZZZZ', { type: 'rect', name: 'R', width: 4, height: 4 }))).toBe('NOT_FOUND');
  });

  it('removing a required field / bad value / non-object patch → SCHEMA_INVALID, unchanged', () => {
    const { doc, title } = fixture();
    expectAtomic(doc, () => {}, (tx) => tx.update(title, { content: null }), 'SCHEMA_INVALID');
    expectAtomic(doc, () => {}, (tx) => tx.update(title, { size: -1 }), 'SCHEMA_INVALID');
    expectAtomic(doc, () => {}, (tx) => tx.update(title, ['x']), 'SCHEMA_INVALID');
    expectAtomic(doc, () => {}, (tx) => tx.update(title, null), 'SCHEMA_INVALID');
  });

  it('update board: board properties are validated by the board schema', () => {
    const { doc, home } = fixture();
    const tx = beginTransaction(doc, { sessionId: 's' });
    tx.update(home, { x: 1000, name: '[WIP] Home' });
    expect(code(() => tx.update(home, { screen: 'tv' }))).toBe('SCHEMA_INVALID');
    const r = tx.commit('board');
    expect(find(r.doc, home)).toMatchObject({ x: 1000, name: '[WIP] Home', screen: 'mobile' });
  });

  it('update board section (v11): set a name, update {section:null} removes it; empty/non-string → SCHEMA_INVALID', () => {
    const { doc, home } = fixture();
    const tx = beginTransaction(doc, { sessionId: 's' });
    tx.update(home, { section: 'Hero' });
    expect(code(() => tx.update(home, { section: '' }))).toBe('SCHEMA_INVALID');
    expect(code(() => tx.update(home, { section: 5 }))).toBe('SCHEMA_INVALID');
    const r = tx.commit('section');
    expect(find(r.doc, home)).toMatchObject({ section: 'Hero' });
    const tx2 = beginTransaction(r.doc, { sessionId: 's' });
    tx2.update(home, { section: null });
    const r2 = tx2.commit('unsection');
    expect((find(r2.doc, home) as { section?: string }).section).toBeUndefined();
  });

  it('constraints (v14): resizing the parent adjusts absolute children per axis; children without constraints stay', () => {
    const { doc, home } = fixture();
    const tx = beginTransaction(doc, { sessionId: 's' });
    const canvas = tx.add(home, { type: 'frame', name: 'Canvas', layout: 'none', width: 200, height: 100 });
    const end = tx.add(canvas, { type: 'rect', name: 'End', x: 150, y: 80, width: 20, height: 10, constraints: { h: 'end', v: 'end' } });
    const center = tx.add(canvas, { type: 'rect', name: 'Center', x: 90, y: 40, width: 20, height: 10, constraints: { h: 'center' } });
    const stretch = tx.add(canvas, { type: 'rect', name: 'Stretch', x: 0, y: 0, width: 200, height: 20, constraints: { h: 'stretch', v: 'start' } });
    const scale = tx.add(canvas, { type: 'rect', name: 'Scale', x: 50, y: 25, width: 40, height: 10, constraints: { h: 'scale', v: 'scale' } });
    const freeBoard = tx.add(canvas, { type: 'rect', name: 'Free', x: 10, y: 10, width: 5, height: 5 });
    tx.update(canvas, { width: 300, height: 200 });
    const d = tx.commit('resize').doc;
    expect(parseDocument(d)).toEqual(d);
    expect(find(d, end)).toMatchObject({ x: 250, y: 180, width: 20, height: 10 });
    expect(find(d, center)).toMatchObject({ x: 140, y: 40 });
    expect(find(d, stretch)).toMatchObject({ x: 0, y: 0, width: 300, height: 20 });
    expect(find(d, scale)).toMatchObject({ x: 75, y: 50, width: 60, height: 20 });
    expect(find(d, freeBoard)).toMatchObject({ x: 10, y: 10, width: 5, height: 5 });
  });

  it('constraints propagate recursively when a stretch/scale child changes size', () => {
    const { doc, home } = fixture();
    const tx = beginTransaction(doc, { sessionId: 's' });
    const outer = tx.add(home, { type: 'frame', name: 'Outer', layout: 'none', width: 100, height: 100 });
    const inner = tx.add(outer, { type: 'frame', name: 'Inner', layout: 'none', x: 0, y: 0, width: 50, height: 50, constraints: { h: 'stretch', v: 'stretch' } });
    const grandchild = tx.add(inner, { type: 'rect', name: 'Grandchild', x: 40, y: 10, width: 10, height: 10, constraints: { h: 'end' } });
    tx.update(outer, { width: 200 });
    const d = tx.commit('resize').doc;
    expect(find(d, inner)).toMatchObject({ width: 150, height: 50 });
    expect(find(d, grandchild)).toMatchObject({ x: 140, y: 10 });
  });

  it('constraints on a flow node → SCHEMA_INVALID + CONSTRAINTS_HINT', () => {
    const { doc, body, title } = fixture();
    expect(code(() => beginTransaction(doc, { sessionId: 's' }).update(title, { constraints: { h: 'end' } }))).toBe('SCHEMA_INVALID');
    const e = caught(() => beginTransaction(doc, { sessionId: 's' }).add(body, { type: 'rect', name: 'R', width: 10, height: 10, constraints: { v: 'end' } }));
    expect(e.code).toBe('SCHEMA_INVALID');
    expect(e.hint).toBe(CONSTRAINTS_HINT);
    const tx = beginTransaction(doc, { sessionId: 's' });
    tx.update(title, { position: 'absolute', x: 0, y: 0, constraints: { h: 'center' } });
    expect(find(tx.commit('c').doc, title)).toMatchObject({ position: 'absolute', constraints: { h: 'center' } });
  });

  it('runs (v15): range styles are validated; a content patch without runs resets them', () => {
    const { doc, body } = fixture();
    const tx = beginTransaction(doc, { sessionId: 's' });
    const textId = tx.add(body, { type: 'text', name: 'Mixed', content: 'Hello world', size: 16, runs: [{ start: 6, length: 5, style: { weight: 700, color: '#FF0000' } }] });
    const d1 = tx.commit('runs').doc;
    expect(find(d1, textId)).toMatchObject({ runs: [{ start: 6, length: 5, style: { weight: 700, color: '#FF0000' } }] });
    // Content patch without runs → old ranges removed (offsets no longer mean anything).
    const tx2 = beginTransaction(d1, { sessionId: 's' });
    tx2.update(textId, { content: 'Hello' });
    expect(find(tx2.commit('reset').doc, textId)!.runs).toBeUndefined();
    // Content + runs patched together → the new ranges are validated and stored.
    const tx3 = beginTransaction(d1, { sessionId: 's' });
    tx3.update(textId, { content: 'Hello all', runs: [{ start: 0, length: 4, style: { style: 'italic' } }] });
    expect(find(tx3.commit('both').doc, textId)).toMatchObject({ runs: [{ start: 0, length: 4, style: { style: 'italic' } }] });
  });

  it('runs out of bounds / unsorted / overlapping → SCHEMA_INVALID + RUNS_HINT', () => {
    const { doc, body } = fixture();
    const base = { type: 'text' as const, name: 'R', content: 'abcd', size: 16 };
    expect(code(() => beginTransaction(doc, { sessionId: 's' }).add(body, { ...base, runs: [{ start: 3, length: 5, style: {} }] }))).toBe('SCHEMA_INVALID');
    expect(code(() => beginTransaction(doc, { sessionId: 's' }).add(body, { ...base, runs: [{ start: 1, length: 2, style: {} }, { start: 2, length: 1, style: {} }] }))).toBe('SCHEMA_INVALID');
    const e = caught(() => beginTransaction(doc, { sessionId: 's' }).add(body, { ...base, runs: [{ start: 9, length: 1, style: {} }] }));
    expect(e.code).toBe('SCHEMA_INVALID');
    expect(e.hint).toBe(RUNS_HINT);
  });

  it('decoration (v15): underline/strikethrough/none on the node and per range', () => {
    const { doc, body } = fixture();
    const tx = beginTransaction(doc, { sessionId: 's' });
    const t = tx.add(body, {
      type: 'text', name: 'D', content: 'abc def', size: 16, decoration: 'underline',
      runs: [{ start: 4, length: 3, style: { decoration: 'strikethrough' } }],
    });
    const d = tx.commit('deco').doc;
    expect(parseDocument(d)).toEqual(d);
    expect(find(d, t)).toMatchObject({ decoration: 'underline', runs: [{ start: 4, length: 3, style: { decoration: 'strikethrough' } }] });
    expect(code(() => beginTransaction(doc, { sessionId: 's' }).add(body, { type: 'text', name: 'X', content: 'x', size: 16, decoration: 'blink' }))).toBe('SCHEMA_INVALID');
  });
});

describe('replace', () => {
  it('childless frame → rect: ID & position kept, all old properties replaced', () => {
    const tx0 = beginTransaction(fixture().doc, { sessionId: 's' });
    const { home } = fixture();
    const blank = tx0.add(home, { type: 'frame', name: 'Empty', layout: 'row', gap: 4 });
    tx0.add(home, { type: 'rect', name: 'After' });
    const doc = tx0.commit('x').doc;
    const tx = beginTransaction(doc, { sessionId: 's' });
    tx.replace(blank, { type: 'rect', name: 'R' });
    const r = tx.commit('replace');
    expect(find(r.doc, blank)).toEqual({ type: 'rect', name: 'R', id: blank });
    expect(childIds(r.doc, home).indexOf(blank)).toBe(childIds(doc, home).indexOf(blank));
    expect(parseDocument(r.doc)).toEqual(r.doc);
  });

  it('frame with children → another frame: children kept; leaf → frame: children []', () => {
    const { doc, body, line } = fixture();
    const tx = beginTransaction(doc, { sessionId: 's' });
    tx.replace(body, { type: 'frame', name: 'Row', layout: 'row' });
    tx.replace(line, { type: 'frame', name: 'Container' });
    const r = tx.commit('replace');
    expect(find(r.doc, body)).toMatchObject({ name: 'Row', layout: 'row' });
    expect(find(r.doc, body)!.gap).toBeUndefined();
    expect(find(r.doc, body)!.children).toHaveLength(2);
    expect(find(r.doc, line)).toEqual({ type: 'frame', name: 'Container', id: line, children: [] });
    expect(parseDocument(r.doc)).toEqual(r.doc);
  });

  it('frame with children → leaf type refused (the subtree is not dropped silently)', () => {
    const { doc, body } = fixture();
    expectAtomic(doc, () => {}, (tx) => tx.replace(body, { type: 'rect', name: 'R' }), 'SCHEMA_INVALID');
    expect(caught(() => beginTransaction(doc, { sessionId: 's' }).replace(body, { type: 'rect', name: 'R' })).hint).toMatch(/move.*remove/);
  });

  it.each([
    ['board → non-board', 'home', { type: 'frame', name: 'F' }],
    ['child → board', 'body', boardIn('B')],
    ['carrying id', 'line', { type: 'rect', name: 'R', id: 'AAAAAAAA' }],
    ['carrying children', 'body', { type: 'frame', name: 'F', children: [] }],
    ['bad schema', 'title', { type: 'text', name: 'T' }],
  ] as const)('%s → SCHEMA_INVALID', (_l, key, node) => {
    const f = fixture();
    expectAtomic(f.doc, () => {}, (tx) => tx.replace(f[key], node), 'SCHEMA_INVALID');
  });

  it('board → board: children kept', () => {
    const { doc, home, body } = fixture();
    const tx = beginTransaction(doc, { sessionId: 's' });
    tx.replace(home, { ...boardIn('Home 2'), screen: 'app' });
    const r = tx.commit('x');
    expect(find(r.doc, home)).toMatchObject({ name: 'Home 2', screen: 'app' });
    expect(childIds(r.doc, home)).toEqual([body]);
  });
});

describe('move', () => {
  it('into a frame/board at an index; default end', () => {
    const { doc, home, body, title, line } = fixture();
    const tx = beginTransaction(doc, { sessionId: 's' });
    tx.move(line, body, 0);
    tx.move(title, home);
    const r = tx.commit('move');
    expect(childIds(r.doc, body)).toEqual([line]);
    expect(childIds(r.doc, home)).toEqual([body, title]);
    expect(r.entry!.opsSummary).toBe('move×2');
  });

  it('null = page, boards only (reorder)', () => {
    const { doc, home, second } = fixture();
    const tx = beginTransaction(doc, { sessionId: 's' });
    tx.move(second, null, 0);
    expect(tx.commit('x').doc.pages[0]!.children.map((b) => b.id)).toEqual([second, home]);
  });

  it('index = final position in the same parent (0..len-1)', () => {
    const { doc, body, title, line } = fixture();
    const tx = beginTransaction(doc, { sessionId: 's' });
    tx.move(title, body, 1);
    expect(childIds(tx.commit('x').doc, body)).toEqual([line, title]);
    expect(code(() => beginTransaction(doc, { sessionId: 's' }).move(title, body, 2))).toBe('SCHEMA_INVALID');
  });

  it.each([
    ['into itself', (f: ReturnType<typeof fixture>) => [f.body, f.body]],
    ['into its own descendant', (f: ReturnType<typeof fixture>) => [f.home, f.body]],
    ['into a leaf', (f: ReturnType<typeof fixture>) => [f.line, f.title]],
    ['board into a frame', (f: ReturnType<typeof fixture>) => [f.second, f.body]],
    ['fractional index', (f: ReturnType<typeof fixture>) => [f.title, f.home, 0.5]],
    ['negative index', (f: ReturnType<typeof fixture>) => [f.title, f.home, -1]],
    ['index > len', (f: ReturnType<typeof fixture>) => [f.title, f.home, 3]],
  ])('%s → SCHEMA_INVALID, unchanged', (_l, args) => {
    const f = fixture();
    const [id, parent, index] = args(f) as [string, string | null, number | undefined];
    expectAtomic(f.doc, (tx) => tx.update(f.title, { content: 'x' }), (tx) => tx.move(id, parent, index), 'SCHEMA_INVALID');
  });

  it('into a deep descendant (grandchild frame) → SCHEMA_INVALID, unchanged', () => {
    const f = fixture();
    const t0 = beginTransaction(f.doc, { sessionId: 's' });
    const inner = t0.add(f.body, { type: 'frame', name: 'Inner' });
    const grandchild = t0.add(inner, { type: 'frame', name: 'Grandchild' });
    const doc = t0.commit('x').doc;
    expectAtomic(doc, () => {}, (tx) => tx.move(f.body, grandchild), 'SCHEMA_INVALID');
    expect(caught(() => beginTransaction(doc, { sessionId: 's' }).move(f.body, grandchild)).message).toMatch(/descendants/);
  });

  it('missing parent → NOT_FOUND', () => {
    const f = fixture();
    expectAtomic(f.doc, () => {}, (tx) => tx.move(f.title, 'ZZZZZZZZ'), 'NOT_FOUND');
  });
});

describe('duplicate', () => {
  it('frame with children: a deep copy with all new IDs, right after the original, patch on the root', () => {
    const { doc, home, body } = fixture();
    const tx = beginTransaction(doc, { sessionId: 's' });
    const copy = tx.duplicate(body, { name: 'Content 2', gap: 24 });
    const r = tx.commit('dup');
    expect(childIds(r.doc, home)).toEqual([body, copy]);
    const orig = find(r.doc, body)!;
    const dup = find(r.doc, copy)!;
    expect(dup).toMatchObject({ name: 'Content 2', gap: 24, layout: 'column', padding: 16 });
    expect(dup.children.map((c: any) => c.name)).toEqual(['Title', 'Line']);
    const origIds = [orig.id, ...orig.children.map((c: any) => c.id)];
    const dupIds = [dup.id, ...dup.children.map((c: any) => c.id)];
    expect(dupIds.filter((i) => origIds.includes(i))).toEqual([]);
    expect(r.created.map((c) => c.id)).toEqual(dupIds);
    expect(r.created.map((c) => c.path)).toEqual([['Home', 'Content 2'], ['Home', 'Content 2', 'Title'], ['Home', 'Content 2', 'Line']]);
    expect(parseDocument(r.doc)).toEqual(r.doc);
  });

  it('board: the copy sits on the page right after the original (two-board pattern)', () => {
    const { doc, home, second } = fixture();
    const tx = beginTransaction(doc, { sessionId: 's' });
    const copy = tx.duplicate(home, { name: 'Home / Scroll', x: 1000 });
    const r = tx.commit('dup');
    expect(r.doc.pages[0]!.children.map((b) => b.id)).toEqual([home, copy, second]);
    expect(find(r.doc, copy)).toMatchObject({ name: 'Home / Scroll', x: 1000 });
  });

  it('illegal patch / missing ID → refused, unchanged', () => {
    const f = fixture();
    expectAtomic(f.doc, () => {}, (tx) => tx.duplicate(f.body, { type: 'rect' }), 'SCHEMA_INVALID');
    expectAtomic(f.doc, () => {}, (tx) => tx.duplicate(f.title, { x: 4 }), 'SCHEMA_INVALID');
    expectAtomic(f.doc, () => {}, (tx) => tx.duplicate('ZZZZZZZZ'), 'NOT_FOUND');
  });
});

describe('remove', () => {
  it('node + subtree gone; the next op on that ID → NOT_FOUND', () => {
    const { doc, home, body, title } = fixture();
    const tx = beginTransaction(doc, { sessionId: 's' });
    tx.remove(body);
    expect(code(() => tx.update(title, { content: 'x' }))).toBe('NOT_FOUND');
    expect(code(() => tx.remove(body))).toBe('NOT_FOUND');
    const r = tx.commit('rm');
    expect(childIds(r.doc, home)).toEqual([]);
    expect(find(r.doc, title)).toBeUndefined();
    expect(r.entry!.opsSummary).toBe('remove×1');
  });

  it('missing ID → NOT_FOUND, unchanged', () => {
    const f = fixture();
    expectAtomic(f.doc, () => {}, (tx) => tx.remove('ZZZZZZZZ'), 'NOT_FOUND');
  });
});

describe('addressing by ID only', () => {
  it.each([
    ['name', 'Title'],
    ['path', 'Home/Content/Title'],
    ['list', ['Home', 'Content']],
    ['number', 12],
  ])('%s as an address → SCHEMA_INVALID + ID hint', (_l, addr) => {
    const f = fixture();
    const tx = beginTransaction(f.doc, { sessionId: 's' });
    const a = addr as string;
    for (const fn of [() => tx.update(a, {}), () => tx.remove(a), () => tx.move(a, null), () => tx.duplicate(a), () => tx.replace(a, { type: 'rect', name: 'R' }), () => tx.add(a, { type: 'rect', name: 'R' }), () => tx.move(f.title, a)]) {
      const e = caught(fn);
      expect(e.code).toBe('SCHEMA_INVALID');
      expect(e.hint).toMatch(/8 character ID/);
    }
  });
});

describe('setTokens', () => {
  it('merges into doc.tokens (created when missing); null removes', () => {
    const base = createDocument();
    delete (base as { tokens?: unknown }).tokens;
    const tx = beginTransaction({ ...base, tokens: undefined } as LakarDocument, { sessionId: 's' });
    tx.setTokens({ 'colors.a': '#111111', 'spacing.2': 8 });
    tx.setTokens({ 'spacing.2': null, 'colors.b': '#222222' });
    const r = tx.commit('tokens');
    expect(r.doc.tokens).toEqual({ 'colors.a': { type: 'color', value: '#111111' }, 'colors.b': { type: 'color', value: '#222222' } });
    expect(r.entry!.opsSummary).toBe('setTokens×2');
  });

  it.each([
    ['invalid name', { 'Colors.A': '#111111' }],
    ['empty value', { 'colors.a': '' }],
    ['object value', { 'colors.a': { r: 1 } }],
    ['not an object', ['colors.a']],
    ['one bad among many', { 'colors.ok': '#111111', 'bad name': 1 }],
  ])('%s → SCHEMA_INVALID, the whole map refused', (_l, map) => {
    const doc = { ...createDocument(), tokens: { 'colors.x': { type: 'color' as const, value: '#000000' } } };
    expectAtomic(doc, (tx) => tx.setTokens({ 'colors.y': '#FFFFFF' }), (tx) => tx.setTokens(map), 'SCHEMA_INVALID');
  });

  it('a removed token still referenced → TOKEN_UNKNOWN at commit, transaction closed, document intact', () => {
    const doc0 = { ...createDocument(), tokens: { 'colors.a': { type: 'color' as const, value: '#111111' } } };
    const t0 = beginTransaction(doc0, { sessionId: 's' });
    const b = t0.add(null, boardIn());
    t0.add(b, { type: 'text', name: 'T', content: 'a', size: 12, color: { $token: 'colors.a' } });
    const doc = t0.commit('x').doc;
    const before = structuredClone(doc);
    const tx = beginTransaction(doc, { sessionId: 's' });
    tx.setTokens({ 'colors.a': null });
    expect(code(() => tx.commit('remove token'))).toBe('TOKEN_UNKNOWN');
    expect(tx.open).toBe(false);
    expect(doc).toEqual(before);
  });
});

describe('commit', () => {
  it('opsSummary per kind in order of first use, successful ops only', () => {
    const { doc, body, title } = fixture();
    const tx = beginTransaction(doc, { sessionId: 's1', now: fixedNow });
    tx.add(body, { type: 'rect', name: 'A' });
    tx.update(title, { content: 'B' });
    try {
      tx.remove('ZZZZZZZZ');
    } catch {}
    tx.add(body, { type: 'rect', name: 'C' });
    tx.add(body, { type: 'rect', name: 'D' });
    const r = tx.commit('summarize');
    expect(r.entry).toEqual({ rev: doc.rev + 1, sessionId: 's1', description: 'summarize', opsSummary: 'add×3, update×1', at: '2026-11-17T00:00:00.000Z' });
  });

  it('empty (no successful op): original document, rev unchanged, entry null, created []', () => {
    const { doc, title } = fixture();
    const tx = beginTransaction(doc, { sessionId: 's' });
    try {
      tx.update(title, { x: 1 });
    } catch {}
    const r = tx.commit('read only');
    expect(r).toEqual({ doc, entry: null, created: [], inverse: [], updates: [] });
    expect(r.doc).toBe(doc);
    expect(tx.open).toBe(false);
  });

  it('created: duplicate names kept; removed/moved/renamed nodes are computed from the final document', () => {
    const { doc, home, body } = fixture();
    const tx = beginTransaction(doc, { sessionId: 's' });
    const a = tx.add(body, { type: 'text', name: 'Label', content: '1', size: 12 });
    const b = tx.add(body, { type: 'text', name: 'Label', content: '2', size: 12 });
    const gone = tx.add(body, { type: 'rect', name: 'Temporary' });
    const card = tx.add(home, { type: 'frame', name: 'Hero / Card' });
    tx.remove(gone);
    tx.move(b, card);
    tx.update(a, { name: 'Label / Main' });
    const r = tx.commit('created');
    expect(r.created).toEqual([
      { id: a, name: 'Label / Main', path: ['Home', 'Content',  'Label / Main'] },
      { id: b, name: 'Label', path: ['Home', 'Hero / Card', 'Label'] },
      { id: card, name: 'Hero / Card', path: ['Home', 'Hero / Card'] },
    ]);
  });

  it('the original document is never mutated by any op', () => {
    const { doc, home, body, title, line, second } = fixture();
    const before = structuredClone(doc);
    const tx = beginTransaction(doc, { sessionId: 's' });
    tx.update(title, { content: 'x' });
    tx.replace(line, { type: 'ellipse', name: 'E' });
    tx.move(title, home, 0);
    tx.duplicate(body);
    tx.remove(second);
    tx.setTokens({ 'colors.a': '#000000' });
    tx.commit('all');
    expect(doc).toEqual(before);
  });
});

describe('transact', () => {
  it('uncaught error → full rollback: document intact, no entry, error rethrown', async () => {
    const { doc, body, title } = fixture();
    const before = structuredClone(doc);
    let seen: Transaction | undefined;
    const boom = new LakarError('EXEC_ERROR', 'failed halfway');
    await expect(
      transact(doc, { sessionId: 's', description: 'failed' }, (tx) => {
        seen = tx;
        tx.add(body, { type: 'rect', name: 'A' });
        tx.update(title, { content: 'changed' });
        tx.remove(body);
        throw boom;
      }),
    ).rejects.toBe(boom);
    expect(seen!.open).toBe(false);
    expect(doc).toEqual(before);
  });

  it('an uncaught async error also rolls back, original code kept', async () => {
    const { doc, body } = fixture();
    const r = transact(doc, { sessionId: 's', description: 'x' }, async (tx) => {
      tx.add(body, { type: 'rect', name: 'A' });
      await Promise.resolve();
      tx.add(body, { type: 'text', name: 'T' }); // uncaught SCHEMA_INVALID
    });
    await expect(r).rejects.toMatchObject({ code: 'SCHEMA_INVALID' });
  });

  it('caught error → the commit holds only the successful ops', async () => {
    const { doc, body } = fixture();
    const r = await transact(doc, { sessionId: 's', description: 'partial', now: fixedNow }, (tx) => {
      const a = tx.add(body, { type: 'rect', name: 'A' });
      try {
        tx.add(body, { type: 'nope', name: 'X' });
      } catch {}
      return a;
    });
    expect(r.entry).toMatchObject({ rev: doc.rev + 1, opsSummary: 'add×1', description: 'partial' });
    expect(r.created).toEqual([{ id: r.value, name: 'A', path: ['Home', 'Content',  'A'] }]);
  });

  it('commit: rev +1 and exactly one history entry; created list with duplicate names', async () => {
    const doc = createDocument();
    const r = await transact(doc, { sessionId: 's9', description: 'two titles', now: fixedNow }, (tx) => {
      const b = tx.add(null, boardIn('Home'));
      tx.add(b, { type: 'text', name: 'Title', content: 'A', size: 20 });
      tx.add(b, { type: 'text', name: 'Title', content: 'B', size: 20 });
      return 'ok';
    });
    expect(r.value).toBe('ok');
    expect(r.doc.rev).toBe(doc.rev + 1);
    expect(r.entry).toEqual({ rev: 1, sessionId: 's9', description: 'two titles', opsSummary: 'add×3', at: '2026-11-17T00:00:00.000Z' });
    expect(Array.isArray(r.created)).toBe(true);
    expect(r.created.map((c) => c.name)).toEqual(['Home', 'Title', 'Title']);
    expect(r.created.map((c) => c.path)).toEqual([['Home'], ['Home', 'Title'], ['Home', 'Title']]);
    expect(new Set(r.created.map((c) => c.id)).size).toBe(3);
  });

  it('no op → entry null, original document', async () => {
    const doc = createDocument();
    const r = await transact(doc, { sessionId: 's', description: 'read' }, () => 2);
    expect(r).toEqual({ value: 2, doc, entry: null, created: [], inverse: [], updates: [] });
  });

  it('a failed commit (TOKEN_UNKNOWN) is thrown, document intact', async () => {
    const doc = createDocument();
    const before = structuredClone(doc);
    await expect(
      transact(doc, { sessionId: 's', description: 'x' }, (tx) => {
        const b = tx.add(null, boardIn());
        tx.add(b, { type: 'text', name: 'T', content: 'a', size: 12, color: { $token: 'colors.nope' } });
      }),
    ).rejects.toMatchObject({ code: 'TOKEN_UNKNOWN' });
    expect(doc).toEqual(before);
  });
});

describe('view', () => {
  it('live working copy: sees successful ops; original document unchanged; closed → throws', () => {
    const doc = createDocument(seeded());
    const tx = beginTransaction(doc, { sessionId: 's', random: seeded(7), now: fixedNow });
    expect(tx.view().pages[0]!.children).toHaveLength(0);
    const b = tx.add(null, boardIn());
    expect(tx.view().pages[0]!.children.map((n) => n.id)).toEqual([b]);
    expect(doc.pages[0]!.children).toHaveLength(0);
    tx.rollback();
    expect(() => tx.view()).toThrow(/is closed/);
  });
});

// ---------------------------------------------------------------------------
// Typed tokens v3 (AD-11): new-style setTokens + setTokenModes
// ---------------------------------------------------------------------------

describe('typed setTokens (v3)', () => {
  const base = () => createDocument(seeded(3));
  const colorDark = { 'colors.a': { type: 'color' as const, value: '#FFFFFF', modes: { dark: '#000000' } } };

  it('new flat token + ref in the same snippet → type inferred at commit (radius)', () => {
    const tx = beginTransaction(base(), { sessionId: 's' });
    tx.setTokens({ 'radius.md': 8 });
    const b = tx.add(null, boardIn());
    tx.add(b, { type: 'rect', name: 'R', width: 10, height: 10, radius: { $token: 'radius.md' } });
    const r = tx.commit('radius');
    expect(r.doc.tokens!['radius.md']).toEqual({ type: 'radius', value: 8 });
  });

  it('new flat token referenced 2× text size + 1× gap → fontSize, gap detached at commit', () => {
    const tx = beginTransaction(base(), { sessionId: 's' });
    tx.setTokens({ 'n.16': 16 });
    const b = tx.add(null, boardIn());
    const f = tx.add(b, { type: 'frame', name: 'F', layout: 'column', gap: { $token: 'n.16' } });
    tx.add(f, { type: 'text', name: 'A', content: 'a', size: { $token: 'n.16' } });
    tx.add(f, { type: 'text', name: 'B', content: 'b', size: { $token: 'n.16' } });
    const r = tx.commit('detach');
    expect(r.doc.tokens!['n.16']).toEqual({ type: 'fontSize', value: 16 });
    expect(find(r.doc, f)!.gap).toBe(16);
  });

  it('new flat token without refs → type from the value', () => {
    const tx = beginTransaction(base(), { sessionId: 's' });
    tx.setTokens({ 'a.hex': '#FFF000', 'a.font': 'Inter', 'a.num': 8, 'a.neg': -0.5 });
    expect(tx.commit('x').doc.tokens).toEqual({
      'a.hex': { type: 'color', value: '#FFF000' },
      'a.font': { type: 'fontFamily', value: 'Inter' },
      'a.num': { type: 'spacing', value: 8 },
      'a.neg': { type: 'letterSpacing', value: -0.5 },
    });
  });

  it('flat value into an existing token → value replaced, type/modes kept', () => {
    const doc = { ...base(), tokenModes: ['light', 'dark'], tokens: colorDark };
    const tx = beginTransaction(doc, { sessionId: 's' });
    tx.setTokens({ 'colors.a': '#222222' });
    expect(tx.commit('x').doc.tokens).toEqual({ 'colors.a': { type: 'color', value: '#222222', modes: { dark: '#000000' } } });
  });

  it('flat value into an existing token of another type → SCHEMA_INVALID, atomic', () => {
    const doc = { ...base(), tokenModes: ['light', 'dark'], tokens: colorDark };
    expectAtomic(doc, (tx) => tx.setTokens({ 'colors.y': '#FFFFFF' }), (tx) => tx.setTokens({ 'colors.a': 16 }), 'SCHEMA_INVALID');
  });

  it('typed → stored as is (replaces the token entirely)', () => {
    const doc = { ...base(), tokenModes: ['light', 'dark'], tokens: colorDark };
    const tx = beginTransaction(doc, { sessionId: 's' });
    tx.setTokens({ 'colors.b': { type: 'color', value: '#FFFFFF' }, 'colors.a': { type: 'color', value: '#333333' } });
    expect(tx.commit('x').doc.tokens).toEqual({ 'colors.a': { type: 'color', value: '#333333' }, 'colors.b': { type: 'color', value: '#FFFFFF' } });
  });

  it.each([
    ['value of the wrong type', { 'colors.b': { type: 'color', value: 16 } }],
    ['unknown type', { 'colors.b': { type: 'shadow', value: '#000000' } }],
    ['CSS string', { 'colors.b': { type: 'color', value: 'rgba(0,0,0,1)' } }],
    ['unknown key', { 'colors.b': { type: 'color', value: '#000000', extra: 1 } }],
    ['mode value of the wrong type', { 'colors.b': { type: 'color', value: '#000000', modes: { dark: 4 } } }],
    ['fontWeight not a multiple of 100', { 'w.x': { type: 'fontWeight', value: 450 } }],
    ['lineHeight 0', { 'lh.x': { type: 'lineHeight', value: 0 } }],
    ['one bad among many', { 'colors.ok': '#111111', 'colors.b': { type: 'color', value: 16 } }],
  ])('%s → SCHEMA_INVALID, the whole map refused, document unchanged', (_l, map) => {
    const doc = { ...base(), tokens: { 'colors.x': { type: 'color' as const, value: '#000000' } } };
    expectAtomic(doc, (tx) => tx.setTokens({ 'colors.y': '#FFFFFF' }), (tx) => tx.setTokens(map), 'SCHEMA_INVALID');
  });

  it('color token referenced in padding → commit fails with SCHEMA_INVALID naming path, token, type', () => {
    const doc = { ...base(), tokens: { 'colors.a': { type: 'color' as const, value: '#111111' } } };
    const tx = beginTransaction(doc, { sessionId: 's' });
    const b = tx.add(null, boardIn());
    tx.add(b, { type: 'frame', name: 'F', padding: { $token: 'colors.a' } });
    const e = caught(() => tx.commit('wrong slot'));
    expect(e.code).toBe('SCHEMA_INVALID');
    expect(e.message).toContain('pages.0.children.0.children.0.padding');
    expect(e.message).toContain('colors.a');
    expect(e.message).toContain('color');
    expect(tx.open).toBe(false);
  });
});

describe('setTokenModes', () => {
  it('setTokenModes then update board themeMode → commit succeeds', () => {
    const tx = beginTransaction(createDocument(seeded(4)), { sessionId: 's' });
    const b = tx.add(null, boardIn());
    tx.setTokenModes(['light', 'dark']);
    tx.update(b, { themeMode: 'dark' });
    const r = tx.commit('mode');
    expect(r.doc.tokenModes).toEqual(['light', 'dark']);
    expect(find(r.doc, b)!.themeMode).toBe('dark');
    expect(r.entry!.opsSummary).toBe('add×1, setTokenModes×1, update×1');
  });

  it('setTokenModes(null) while a mode is still used → SCHEMA_INVALID at commit; unused → key removed', () => {
    const tx0 = beginTransaction(createDocument(seeded(5)), { sessionId: 's' });
    const b = tx0.add(null, boardIn());
    tx0.setTokenModes(['light', 'dark']);
    tx0.update(b, { themeMode: 'dark' });
    const doc = tx0.commit('x').doc;
    const tx = beginTransaction(doc, { sessionId: 's' });
    tx.setTokenModes(null);
    expect(code(() => tx.commit('remove mode'))).toBe('SCHEMA_INVALID');
    const ok = beginTransaction(doc, { sessionId: 's' });
    ok.update(b, { themeMode: null });
    ok.setTokenModes(null);
    expect('tokenModes' in ok.commit('remove').doc).toBe(false);
  });

  it('unlisted token mode → SCHEMA_INVALID at commit', () => {
    const tx = beginTransaction(createDocument(seeded(6)), { sessionId: 's' });
    tx.setTokenModes(['light', 'dark']);
    tx.setTokens({ 'colors.a': { type: 'color', value: '#FFFFFF', modes: { sepia: '#704214' } } });
    expect(code(() => tx.commit('sepia'))).toBe('SCHEMA_INVALID');
  });

  it.each([
    ['empty', []],
    ['duplicate', ['light', 'light']],
    ['invalid name', ['Light']],
    ['not an array', 'light'],
  ])('%s → SCHEMA_INVALID immediately, atomic', (_l, modes) => {
    expectAtomic(createDocument(seeded(8)), (tx) => tx.setTokens({ 'colors.y': '#FFFFFF' }), (tx) => tx.setTokenModes(modes), 'SCHEMA_INVALID');
  });
});

// token-tema epic story 2: renameToken moves the definition and every ref in one commit (AD-2, AD-8).
describe('renameToken', () => {
  /** Fixture + tokens `colors.a` (Line fill, Content gradient stop), `spacing.s` (Content padding tuple), `colors.z`. */
  const withTokens = () => {
    const f = fixture();
    const tx = beginTransaction(f.doc, { sessionId: 's', random: seeded(3) });
    tx.setTokens({ 'colors.z': { type: 'color', value: '#000000' }, 'colors.a': { type: 'color', value: '#111111' }, 'spacing.s': { type: 'spacing', value: 4 } });
    tx.update(f.line, { fills: [{ type: 'solid', color: { $token: 'colors.a' } }] });
    tx.update(f.body, {
      padding: [{ $token: 'spacing.s' }, 16],
      fills: [{ type: 'linear', angle: 90, stops: [{ offset: 0, color: { $token: 'colors.a' } }, { offset: 1, color: '#FFFFFF' }] }],
    });
    return { ...f, doc: tx.commit('token').doc };
  };

  it('moves the definition (same position) and every ref; the inverse restores the document', () => {
    const f = withTokens();
    const tx = beginTransaction(f.doc, { sessionId: 's' });
    tx.renameToken('colors.a', 'colors.brand');
    const r = tx.commit('rename');
    expect(Object.keys(r.doc.tokens!)).toEqual(['colors.z', 'colors.brand', 'spacing.s']);
    expect(r.doc.tokens!['colors.brand']).toEqual({ type: 'color', value: '#111111' });
    expect(find(r.doc, f.line)!.fills[0].color).toEqual({ $token: 'colors.brand' });
    expect(find(r.doc, f.body)!.fills[0].stops[0].color).toEqual({ $token: 'colors.brand' });
    expect(find(r.doc, f.body)!.padding).toEqual([{ $token: 'spacing.s' }, 16]);
    expect(JSON.stringify(r.doc)).not.toContain('"colors.a"');
    expect(r.entry!.opsSummary).toBe('renameToken×1');
    expect(r.inverse).toEqual([{ op: 'renameToken', from: 'colors.brand', to: 'colors.a' }]);
    expect(f.doc.tokens!['colors.a']).toBeDefined();
    const back = beginTransaction(r.doc, { sessionId: 's' });
    back.renameToken('colors.brand', 'colors.a');
    const b = back.commit('undo');
    expect({ pages: b.doc.pages, tokens: b.doc.tokens }).toEqual({ pages: f.doc.pages, tokens: f.doc.tokens });
  });

  it('errors: unknown → TOKEN_UNKNOWN + suggestions; clash → CONFLICT; bad name → SCHEMA_INVALID; atomic', () => {
    const f = withTokens();
    const e = caught(() => beginTransaction(f.doc, { sessionId: 's' }).renameToken('colors.b', 'colors.c'));
    expect(e.code).toBe('TOKEN_UNKNOWN');
    expect(e.message).toContain('colors.a');
    expectAtomic(f.doc, () => {}, (tx) => tx.renameToken('colors.a', 'colors.z'), 'CONFLICT');
    expectAtomic(f.doc, () => {}, (tx) => tx.renameToken('colors.a', 'Bad Name'), 'SCHEMA_INVALID');
    expectAtomic(f.doc, () => {}, (tx) => tx.renameToken(42, 'colors.b'), 'SCHEMA_INVALID');
  });

  // spec-collab-backlog-gaps: `a.b` and `a-b` are both `--a-b` in CSS → the commit that creates this is CONFLICT.
  it('CSS variable collision: setTokens/renameToken that creates it → CONFLICT at commit; an old collision does not block other commits', () => {
    const f = withTokens();
    const viaSet = beginTransaction(f.doc, { sessionId: 's' });
    viaSet.setTokens({ 'colors-a': '#222222' });
    const e1 = caught(() => viaSet.commit('set collision'));
    expect(e1.code).toBe('CONFLICT');
    expect(e1.message).toContain('--colors-a');
    const viaRename = beginTransaction(f.doc, { sessionId: 's' });
    viaRename.renameToken('colors.z', 'colors-a');
    expect(caught(() => viaRename.commit('rename collision')).code).toBe('CONFLICT');
    // Remove the old one + add the formerly clashing name in one transaction → passes (checked on the final result).
    const swap = beginTransaction(f.doc, { sessionId: 's' });
    swap.setTokens({ 'spacing.s': null, 'spacing-s': { type: 'spacing', value: 4 } });
    swap.update(f.body, { padding: [{ $token: 'spacing-s' }, 16] });
    expect(swap.commit('manual rename').doc.tokens!['spacing-s']).toBeDefined();
    // An old document that already holds a clashing pair: other commits still work (AD-4).
    const legacy: LakarDocument = { ...f.doc, tokens: { ...f.doc.tokens, 'colors-a': { type: 'color', value: '#222222' } } };
    const other = beginTransaction(legacy, { sessionId: 's' });
    other.setTokens({ 'colors.z': '#333333' });
    other.update(f.title, { name: 'New Title' });
    expect(other.commit('other commit').doc.tokens!['colors.z']).toMatchObject({ value: '#333333' });
  });

  it('from === to has no effect and no inverse', () => {
    const f = withTokens();
    const tx = beginTransaction(f.doc, { sessionId: 's' });
    tx.renameToken('colors.a', 'colors.a');
    const r = tx.commit('noop');
    expect(r.inverse).toEqual([]);
    expect(r.doc.tokens).toEqual(f.doc.tokens);
  });

  it('a new flat token in the same transaction is renamed too and still inferred at commit', () => {
    const f = fixture();
    const tx = beginTransaction(f.doc, { sessionId: 's' });
    tx.setTokens({ 'radius.tmp': 8 });
    tx.update(f.line, { radius: { $token: 'radius.tmp' } });
    tx.renameToken('radius.tmp', 'radius.md');
    const r = tx.commit('flat');
    expect(r.doc.tokens!['radius.md']).toEqual({ type: 'radius', value: 8 });
    expect(find(r.doc, f.line)!.radius).toEqual({ $token: 'radius.md' });
  });
});

describe('free nodes on a page (v20, Figma parity: shapes outside boards)', () => {
  const rect = { type: 'rect', name: 'Box', width: 80, height: 40 } as const;

  it('add(null | pageId, shape) with x/y → an absolute free node on the page; position filled in automatically when absent', () => {
    const f = fixture();
    const tx = beginTransaction(f.doc, { sessionId: 's' });
    const a = tx.add(null, { ...rect, x: 900, y: -40 });
    const pageId = f.doc.pages[0]!.id;
    const b = tx.add(pageId, { ...rect, name: 'B', position: 'absolute', x: 10, y: 10 });
    const doc = tx.commit('x').doc;
    const roots = doc.pages[0]!.children.map((c) => c.id);
    expect(roots).toEqual([f.home, f.second, a, b]);
    expect(find(doc, a)).toMatchObject({ type: 'rect', position: 'absolute', x: 900, y: -40 });
  });

  it('no x/y, fill size or constraints → SCHEMA_INVALID, unchanged', () => {
    const f = fixture();
    expectAtomic(f.doc, () => {}, (tx) => tx.add(null, rect), 'SCHEMA_INVALID');
    expectAtomic(f.doc, () => {}, (tx) => tx.add(null, { ...rect, x: 0, y: 0, width: 'fill' }), 'SCHEMA_INVALID');
    expect(caught(() => beginTransaction(f.doc, { sessionId: 's' }).add(null, rect)).message).toMatch(/free node/);
  });

  it('moving a board child to the page + updating page x/y = one commit; the inverse returns it to the board', async () => {
    const f = fixture();
    const tx = beginTransaction(f.doc, { sessionId: 's' });
    tx.move(f.title, null);
    tx.update(f.title, { position: 'absolute', x: 1200, y: 30 });
    const r = tx.commit('x');
    expect(r.doc.pages[0]!.children.at(-1)).toMatchObject({ id: f.title, position: 'absolute', x: 1200, y: 30 });
    const undone = (await transact(r.doc, { sessionId: 's', description: 'undo' }, (tx) => applyOps(tx, r.inverse))).doc;
    expect(childIds(undone, f.body)).toEqual([f.title, f.line]);
    expect(find(undone, f.title)!.position).toBeUndefined();
  });

  it('move to the page without a position update → commit SCHEMA_INVALID (flow child without x/y)', () => {
    const f = fixture();
    const tx = beginTransaction(f.doc, { sessionId: 's' });
    tx.move(f.title, null);
    expect(code(() => tx.commit('x'))).toBe('SCHEMA_INVALID');
  });

  it('a free node into a board: move(id, boardId) + update x/y relative to the board', () => {
    const f = fixture();
    const t0 = beginTransaction(f.doc, { sessionId: 's' });
    const a = t0.add(null, { ...rect, x: 600, y: 600 });
    const doc = t0.commit('x').doc;
    const tx = beginTransaction(doc, { sessionId: 's' });
    tx.move(a, f.second);
    tx.update(a, { x: 20, y: 30 });
    const out = tx.commit('x').doc;
    expect(childIds(out, f.second)).toEqual([a]);
    expect(out.pages[0]!.children.map((c) => c.id)).toEqual([f.home, f.second]);
  });
});
