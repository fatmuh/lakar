import { describe, expect, it } from 'vitest';
import {
  normAngle,
  rotateDelta,
  boxFrom,
  committedBox,
  dropContainer,
  duplicateOps,
  hitPath,
  indexGeo,
  marqueeNested,
  marqueeSelect,
  moveOps,
  pickTarget,
  reorderHint,
  reorderTarget,
  reparentOps,
  reparentPlan,
  resizeBox,
  resizeBoxMod,
  lockAxis,
  resizeOp,
  scaleBox,
  SECTION_PAD,
  sectionDrop,
  sectionRegions,
  sizeBadge,
  toggleSelection,
  unionBox,
  type Box,
  type GeoNode,
} from './gesture.js';

const node = (id: string, box: Box, opts: Partial<GeoNode> = {}): GeoNode => ({
  id,
  type: 'rect',
  name: id,
  box,
  parentId: undefined,
  absolute: false,
  x: 0,
  y: 0,
  layout: undefined,
  children: [],
  ...opts,
});
/** Set the children's parentId recursively. */
const tree = (n: GeoNode): GeoNode => {
  for (const c of n.children) {
    c.parentId = n.id;
    tree(c);
  }
  return n;
};

// Board B (0,0 400x300, column) → Row (10,10 380x100, row) → cards A, Bc, C (each with a text inside);
// Abs (absolute, 200,200 50x50).
const text = (id: string, x: number) => node(id, { x: x + 5, y: 20, w: 40, h: 20 }, { type: 'text' });
const card = (id: string, x: number) => node(id, { x, y: 10, w: 100, h: 100 }, { type: 'frame', layout: 'none', children: [text(`t${id}`, x)] });
const makeBoard = () =>
  tree(
    node('B', { x: 0, y: 0, w: 400, h: 300 }, {
      type: 'board',
      absolute: true,
      layout: 'column',
      children: [
        node('Row', { x: 10, y: 10, w: 380, h: 100 }, { type: 'frame', layout: 'row', children: [card('A', 10), card('Bc', 120), card('C', 230)] }),
        node('Abs', { x: 200, y: 200, w: 50, h: 50 }, { absolute: true, x: 200, y: 190 }),
      ],
    }),
  );

describe('hitPath + pickTarget', () => {
  const b = makeBoard();
  const path = hitPath([b], { x: 20, y: 25 });
  it('path board → Row → card → text', () => expect(path.map((n) => n.id)).toEqual(['B', 'Row', 'A', 'tA']));
  it('first click picks a direct child of the board', () => expect(pickTarget(path, new Set(), new Set(), 'scope')?.id).toBe('Row'));
  it('siblings of the selected node (parent scope)', () => {
    const p2 = hitPath([b], { x: 130, y: 25 });
    expect(pickTarget(p2, new Set(['A']), new Set(['Row']), 'scope')?.id).toBe('Bc');
  });
  it('the selected node stays selected when clicked again', () => expect(pickTarget(path, new Set(['A']), new Set(['Row']), 'scope')?.id).toBe('A'));
  it('Ctrl/⌘ = deepest', () => expect(pickTarget(path, new Set(), new Set(), 'deep')?.id).toBe('tA'));
  it('double-click enters a child of the selected node', () => expect(pickTarget(path, new Set(['A']), new Set(['Row']), 'enter')?.id).toBe('tA'));
  it('board background → board', () => {
    const p = hitPath([b], { x: 300, y: 280 });
    expect(p.map((n) => n.id)).toEqual(['B']);
    expect(pickTarget(p, new Set(), new Set(), 'scope')?.id).toBe('B');
  });
  it('outside the board → empty', () => {
    expect(hitPath([b], { x: 500, y: 10 })).toEqual([]);
    expect(pickTarget([], new Set(), new Set(), 'scope')).toBeUndefined();
  });
  it('the last child containing the point wins (topmost)', () => {
    const top = tree(node('P', { x: 0, y: 0, w: 100, h: 100 }, { layout: 'none', children: [node('u', { x: 0, y: 0, w: 50, h: 50 }), node('o', { x: 0, y: 0, w: 50, h: 50 })] }));
    expect(hitPath([top], { x: 10, y: 10 }).map((n) => n.id)).toEqual(['P', 'o']);
  });
});

describe('selection', () => {
  it('toggleSelection adds then removes', () => {
    expect(toggleSelection(['A'], 'B')).toEqual(['A', 'B']);
    expect(toggleSelection(['A', 'B'], 'A')).toEqual(['B']);
  });
  it('intersecting marquee inside a board', () => {
    const b = makeBoard();
    expect(marqueeSelect(b.children, boxFrom({ x: 180, y: 180 }, { x: 260, y: 290 }))).toEqual(['Abs']);
    // Cuts Row and Abs → both (the marquee does not fully contain Row).
    expect(marqueeSelect(b.children, { x: 100, y: 50, w: 120, h: 180 })).toEqual(['Row', 'Abs']);
  });
  it('a marquee inside a container descends to its children', () => {
    const b = makeBoard();
    expect(marqueeSelect(b.children, { x: 112, y: 30, w: 50, h: 20 })).toEqual(['Bc']);
    expect(marqueeSelect(b.children, { x: 90, y: 30, w: 50, h: 20 })).toEqual(['A', 'Bc']);
    // Entirely inside card A → the text inside it.
    expect(marqueeSelect(b.children, { x: 12, y: 15, w: 20, h: 10 })).toEqual(['tA']);
  });
  it('a marquee on the page selects boards', () => {
    const b = makeBoard();
    const b2 = node('B2', { x: 500, y: 0, w: 100, h: 100 }, { type: 'board', absolute: true });
    expect(marqueeSelect([b, b2], { x: 350, y: -20, w: 200, h: 40 })).toEqual(['B', 'B2']);
  });
  it('unionBox + sizeBadge', () => {
    const u = unionBox([{ x: 0, y: 0, w: 10, h: 10 }, { x: 20, y: 5, w: 10, h: 20 }])!;
    expect(u).toEqual({ x: 0, y: 0, w: 30, h: 25 });
    expect(sizeBadge(1, u)).toBe('30 × 25');
    expect(sizeBadge(3, { x: 0, y: 0, w: 536.4, h: 149.6 })).toBe('3 selected · 536 × 150');
    expect(unionBox([])).toBeUndefined();
  });
  it('indexGeo holds the whole tree', () => expect([...indexGeo([makeBoard()]).keys()]).toContain('tC'));
});

describe('resize', () => {
  const s: Box = { x: 10, y: 10, w: 100, h: 50 };
  it('handle se/nw/n/w', () => {
    expect(resizeBox(s, 'se', 20, 10)).toEqual({ x: 10, y: 10, w: 120, h: 60 });
    expect(resizeBox(s, 'nw', 20, 10)).toEqual({ x: 30, y: 20, w: 80, h: 40 });
    expect(resizeBox(s, 'n', 50, -5)).toEqual({ x: 10, y: 5, w: 100, h: 55 });
    expect(resizeBox(s, 'e', 5, 99)).toEqual({ x: 10, y: 10, w: 105, h: 50 });
  });
  it('minimum size 1, the opposite side stays', () => {
    expect(resizeBox(s, 'w', 500, 0)).toEqual({ x: 109, y: 10, w: 1, h: 50 });
    expect(resizeBox(s, 's', 0, -500)).toEqual({ x: 10, y: 10, w: 100, h: 1 });
  });
  it('scaleBox maps members to the new bounding box', () => {
    expect(scaleBox({ x: 50, y: 0, w: 50, h: 10 }, { x: 0, y: 0, w: 100, h: 10 }, { x: 0, y: 0, w: 200, h: 20 })).toEqual({ x: 100, y: 0, w: 100, h: 20 });
  });
  it('resizeOp flow: only width/height change', () => {
    const n = node('n', s);
    expect(resizeOp(n, s, { x: 0, y: 10, w: 110, h: 50 })).toEqual({ op: 'update', id: 'n', patch: { width: 110 } });
    expect(resizeOp(n, s, s)).toBeUndefined();
  });
  it('resizeOp absolute includes x/y', () => {
    const n = node('n', s, { absolute: true, x: 4, y: 6 });
    expect(resizeOp(n, s, { x: 0, y: 10, w: 110.4, h: 70 })).toEqual({ op: 'update', id: 'n', patch: { width: 110, height: 70, x: -6 } });
  });
  it('committedBox: flow stays in place, icon is square, absolute as it is', () => {
    const to: Box = { x: 0, y: 5, w: 30, h: 20 };
    expect(committedBox(node('f', s), to)).toEqual({ x: 10, y: 10, w: 30, h: 20 });
    expect(committedBox(node('a', s, { absolute: true }), to)).toEqual(to);
    expect(committedBox(node('i', s, { type: 'icon', absolute: true }), to)).toEqual({ x: 0, y: 5, w: 30, h: 30 });
  });
  it('resizeOp of a stretched layer stores the size before the stretch', () => {
    // 100 wide at x 50, drawn 1.5 times as wide around its centre: 25 to 175.
    const n = node('n', { x: 25, y: 0, w: 150, h: 75 }, { absolute: true, x: 50, y: 12, scale: { x: 1.5, y: 1.5 } });
    const op = resizeOp(n, n.box, { x: 25, y: 0, w: 180, h: 75 });
    // The left edge that shows stays at 25: 55 + 60 - 180 / 2.
    expect(op).toEqual({ op: 'update', id: 'n', patch: { width: 120, x: 55 } });
  });
  it('resizeOp icon → size', () => {
    const n = node('i', { x: 0, y: 0, w: 24, h: 24 }, { type: 'icon' });
    expect(resizeOp(n, n.box, { x: 0, y: 0, w: 30, h: 28 })).toEqual({ op: 'update', id: 'i', patch: { size: 30 } });
  });
});

describe('move + reorder', () => {
  it('moveOps: absolute is rounded, flow and unchanged are skipped', () => {
    const b = makeBoard();
    const [row, abs] = b.children as [GeoNode, GeoNode];
    expect(moveOps([abs, row, b], 10.4, -0.2)).toEqual([
      { op: 'update', id: 'Abs', patch: { x: 210, y: 190 } },
      { op: 'update', id: 'B', patch: { x: 10, y: 0 } },
    ]);
    expect(moveOps([abs], 0.3, 0.4)).toEqual([]);
  });
  it('reorderTarget in Row: final index after the drop + 1-based position', () => {
    const b = makeBoard();
    const row = b.children[0]!;
    const a = row.children[0]!;
    // Between Bc and C: after A is lifted [Bc, C] → index 1, position 2.
    const t = reorderTarget(row, a, { x: 225, y: 50 });
    expect(t).toMatchObject({ containerId: 'Row', index: 1, position: 2, noop: false });
    expect(t.bar.x).toBeCloseTo(223.5);
    expect(reorderHint(t.position, row.name)).toBe('Move to position 2 in Row');
    // At the very end.
    expect(reorderTarget(row, a, { x: 380, y: 50 })).toMatchObject({ index: 2, position: 3, noop: false });
    // Stays in place.
    expect(reorderTarget(row, a, { x: 20, y: 50 })).toMatchObject({ index: 0, noop: true });
  });
  it('reorderTarget in a column skips absolute children', () => {
    const b = makeBoard();
    const abs = b.children[1]!;
    const extra = node('X', { x: 0, y: 120, w: 50, h: 20 });
    b.children.push(extra);
    extra.parentId = 'B';
    // Column board: [Row, Abs(absolute), X]; X above Row → index 0.
    expect(reorderTarget(b, extra, { x: 5, y: 15 })).toMatchObject({ index: 0, position: 1, noop: false });
    // Below Row: after Row = index 1 (before Abs).
    expect(reorderTarget(b, extra, { x: 5, y: 290 })).toMatchObject({ index: 1, position: 2, noop: true });
    expect(abs.absolute).toBe(true);
  });
  it('empty container → index 0', () => {
    const empty = node('E', { x: 0, y: 0, w: 100, h: 100 }, { type: 'frame', layout: 'column' });
    expect(reorderTarget(empty, node('z', { x: 0, y: 0, w: 1, h: 1 }), { x: 10, y: 10 })).toMatchObject({ index: 0, position: 1, noop: false });
  });
  it('dropContainer: deepest flow container, not a descendant of the node', () => {
    const b = makeBoard();
    const path = hitPath([b], { x: 20, y: 25 });
    expect(dropContainer(path, 'Abs')?.id).toBe('Row');
    expect(dropContainer(path, 'Row')?.id).toBe('B');
    expect(dropContainer(hitPath([b], { x: 300, y: 280 }), 'A')?.id).toBe('B');
  });
});

describe('instance content (epic komponen story 4)', () => {
  it('drop and marquee do not enter instances or composite addresses', () => {
    const inner = node('I/T', { x: 10, y: 10, w: 20, h: 20 }, { parentId: 'I' });
    const slot = node('I/S', { x: 0, y: 50, w: 100, h: 50 }, { type: 'frame', layout: 'column', parentId: 'I' });
    const inst = node('I', { x: 0, y: 0, w: 100, h: 100 }, { type: 'frame', layout: 'column', component: 'instance', parentId: 'B', children: [inner, slot] });
    const b = node('B', { x: 0, y: 0, w: 400, h: 400 }, { type: 'board', layout: 'column', absolute: true, children: [inst] });
    expect(dropContainer(hitPath([b], { x: 50, y: 70 }), 'X')?.id).toBe('B');
    expect(marqueeSelect([b], { x: 5, y: 5, w: 30, h: 30 })).toEqual(['I']);
  });
});

// Two boards for cross reparent (spec-figma-parity-next §D):
// B1 (0,0 400x300, column) → Row1 (10,10 380x100 row → cards A/Bc) + Abs (200,200 50x50, absolute);
// B2 (500,0 400x300, column) → Nf (520,20 100x100 'none') + Row2 (520,140 360x100 row → card D).
const makeBoards = (): [GeoNode, GeoNode] => [
  tree(
    node('B1', { x: 0, y: 0, w: 400, h: 300 }, {
      type: 'board',
      absolute: true,
      layout: 'column',
      children: [
        node('Row1', { x: 10, y: 10, w: 380, h: 100 }, { type: 'frame', layout: 'row', children: [card('A', 10), card('Bc', 120)] }),
        node('Abs', { x: 200, y: 200, w: 50, h: 50 }, { absolute: true, x: 200, y: 190 }),
      ],
    }),
  ),
  tree(
    node('B2', { x: 500, y: 0, w: 400, h: 300 }, {
      type: 'board',
      absolute: true,
      layout: 'column',
      children: [
        node('Nf', { x: 520, y: 20, w: 100, h: 100 }, { type: 'frame', layout: 'none' }),
        node('Row2', { x: 520, y: 140, w: 360, h: 100 }, { type: 'frame', layout: 'row', children: [node('D', { x: 530, y: 150, w: 100, h: 80 }, { type: 'frame', layout: 'none', children: [text('tD', 530)] })] }),
      ],
    }),
  ),
];

describe('reparent drop (spec-figma-parity-next §D)', () => {
  it('absolute → another none frame: absolute child at the drop point; move op + x/y updated in the new parent\'s space', () => {
    const [b1, b2] = makeBoards();
    const abs = b1.children[1]!;
    const p = { x: 560, y: 60 };
    const db = { x: 540, y: 30, w: 50, h: 50 };
    const plan = reparentPlan(hitPath([b1, b2], p), abs, db, p);
    expect(plan).toMatchObject({ kind: 'absolute', container: { id: 'Nf' } });
    // The screen position is kept: x/y = drop box − new parent box (540−520, 30−20).
    expect(reparentOps(abs, db, plan)).toEqual([
      { op: 'move', id: 'Abs', parentId: 'Nf' },
      { op: 'update', id: 'Abs', patch: { position: 'absolute', x: 20, y: 10 } },
    ]);
  });

  it('by-size: a node bigger than the deepest container jumps to the board outside it', () => {
    const [b1, b2] = makeBoards();
    const big = node('Big', { x: 0, y: 0, w: 250, h: 250 }, { type: 'frame', absolute: true, x: 0, y: 0, parentId: 'B1' });
    b1.children.push(big);
    const p = { x: 560, y: 60 };
    const db = { x: 520, y: 20, w: 250, h: 250 };
    const plan = reparentPlan(hitPath([b1, b2], p), big, db, p);
    // Nf (100×100) cannot hold 250×250 → B2 (400×300) takes it.
    expect(plan).toMatchObject({ kind: 'absolute', container: { id: 'B2' } });
  });

  it('a node bigger than every container → none (stays in the old parent)', () => {
    const [b1, b2] = makeBoards();
    const huge = node('Huge', { x: 0, y: 0, w: 500, h: 400 }, { type: 'frame', absolute: true, parentId: 'B1' });
    const p = { x: 560, y: 60 };
    expect(reparentPlan(hitPath([b1, b2], p), huge, { x: 0, y: 0, w: 500, h: 400 }, p)).toEqual({ kind: 'none' });
  });

  it('drop on its own parent → stay: absolute on the old board does not reparent', () => {
    const [b1] = makeBoards();
    const abs = b1.children[1]!;
    const p = { x: 230, y: 230 };
    const plan = reparentPlan(hitPath([b1], p), abs, { x: 220, y: 210, w: 50, h: 50 }, p);
    expect(plan).toEqual({ kind: 'stay' });
    expect(reparentOps(abs, { x: 220, y: 210, w: 50, h: 50 }, plan)).toEqual([]);
  });

  it('absolute → flow container: joins at the reorder index + drops position/x/y', () => {
    const [b1, b2] = makeBoards();
    const abs = b1.children[1]!;
    // The drop point in the Row2 area outside card D → deepest flow container = Row2.
    const p = { x: 700, y: 180 };
    const db = { x: 660, y: 160, w: 50, h: 50 };
    const plan = reparentPlan(hitPath([b1, b2], p), abs, db, p);
    expect(plan).toMatchObject({ kind: 'flow', container: { id: 'Row2' } });
    const ops = reparentOps(abs, db, plan);
    expect(ops[0]).toMatchObject({ op: 'move', id: 'Abs', parentId: 'Row2' });
    expect(ops[1]).toEqual({ op: 'update', id: 'Abs', patch: { position: null, x: null, y: null } });
  });

  it('a flow child leaving its container → absolute on the board (pop out), empty canvas → free node (page, v20)', () => {
    const [b1] = makeBoards();
    const a = b1.children[0]!.children[0]!; // card A, flow child of Row1
    const p = { x: 280, y: 240 };
    const db = { x: 250, y: 200, w: 100, h: 100 };
    const plan = reparentPlan(hitPath([b1], p), a, db, p);
    expect(plan).toMatchObject({ kind: 'absolute', container: { id: 'B1' } });
    expect(reparentOps(a, db, plan)).toEqual([
      { op: 'move', id: 'A', parentId: 'B1' },
      { op: 'update', id: 'A', patch: { position: 'absolute', x: 250, y: 200 } },
    ]);
    // Outside every container (Figma parity): goes out to the page as a free node in page coordinates.
    expect(reparentOps(a, db, reparentPlan([], a, db, { x: 450, y: 400 }))).toEqual([
      { op: 'move', id: 'A', parentId: null },
      {
        op: 'update',
        id: 'A',
        patch: { position: 'absolute', x: 250, y: 200, constraints: null },
      },
    ]);
    // Space held: reparent is suppressed — stays in the parent.
    expect(reparentOps(a, db, reparentPlan([], a, db, { x: 450, y: 400 }, true))).toEqual([]);
  });

  it('reorder inside its own parent stays a flow plan (same target → no ops)', () => {
    const [b1] = makeBoards();
    const a = b1.children[0]!.children[0]!;
    const p = { x: 20, y: 50 };
    const plan = reparentPlan(hitPath([b1], p), a, a.box, p);
    expect(plan).toMatchObject({ kind: 'flow', container: { id: 'Row1' } });
    expect(reparentOps(a, a.box, plan)).toEqual([]); // noop: position does not change
  });

  it('Space suppresses reparent both ways: absolute → stay, flow child → stays in the flow parent or none', () => {
    const [b1, b2] = makeBoards();
    const abs = b1.children[1]!;
    const p = { x: 560, y: 60 };
    // The same drop point without Space gives 'absolute'; with Space → stay.
    expect(reparentPlan(hitPath([b1, b2], p), abs, { x: 540, y: 30, w: 50, h: 50 }, p, true)).toEqual({ kind: 'stay' });
    const a = b1.children[0]!.children[0]!;
    // Pointer still over the flow parent → reorder inside the parent (not a reparent).
    const p2 = { x: 20, y: 50 };
    expect(reparentPlan(hitPath([b1], p2), a, a.box, p2, true)).toMatchObject({ kind: 'flow', container: { id: 'Row1' } });
    // Pointer outside the parent → none: a child cannot escape to absolute under Space.
    const p3 = { x: 280, y: 240 };
    expect(reparentPlan(hitPath([b1], p3), a, { x: 250, y: 200, w: 100, h: 100 }, p3, true)).toEqual({ kind: 'none' });
  });

  it('a board is never a child (#131): reparentPlan is always none', () => {
    const [b1, b2] = makeBoards();
    const p = { x: 560, y: 60 };
    expect(reparentPlan(hitPath([b1, b2], p), b1, { x: 500, y: 0, w: 400, h: 300 }, p)).toEqual({ kind: 'none' });
  });

  it('the dragged node and its descendants are not container candidates', () => {
    const host = tree(
      node('B', { x: 0, y: 0, w: 400, h: 300 }, {
        type: 'board',
        absolute: true,
        layout: 'column',
        children: [node('Fr', { x: 10, y: 10, w: 200, h: 200 }, { type: 'frame', layout: 'none', absolute: true, x: 10, y: 10, children: [node('In', { x: 20, y: 20, w: 50, h: 50 }, { absolute: true, x: 10, y: 10 })] })],
      }),
    );
    const fr = host.children[0]!;
    // Fr is dragged over itself (the path holds Fr→In): Fr/In are skipped → parent board → stay.
    const p = { x: 30, y: 30 };
    expect(reparentPlan(hitPath([host], p), fr, { x: 10, y: 10, w: 200, h: 200 }, p)).toEqual({ kind: 'stay' });
  });

  it('an instance is not a drop container: skipped to the board', () => {
    const inst = node('I', { x: 520, y: 20, w: 100, h: 100 }, { type: 'frame', layout: 'column', component: 'instance' });
    const b2 = tree(node('B2', { x: 500, y: 0, w: 400, h: 300 }, { type: 'board', absolute: true, layout: 'column', children: [inst] }));
    const abs = node('Abs', { x: 0, y: 0, w: 50, h: 50 }, { absolute: true, parentId: 'B1' });
    const p = { x: 560, y: 60 };
    expect(reparentPlan(hitPath([b2], p), abs, { x: 540, y: 30, w: 50, h: 50 }, p)).toMatchObject({ kind: 'absolute', container: { id: 'B2' } });
  });

  it('marqueeNested (Ctrl+drag): deepest intersecting node, not a fully contained container', () => {
    const b = makeBoard();
    // Rect inside card A: marqueeSelect descends only when fully contained; nested always descends → deepest text.
    expect(marqueeNested(b.children, { x: 12, y: 15, w: 20, h: 10 })).toEqual(['tA']);
    // Rect cuts Row and three cards (not fully containing): nested still descends — A and C (their text is not hit, the
    // edge intersects) plus tBc, which the rect really cuts.
    expect(marqueeNested(b.children, { x: 90, y: 30, w: 140, h: 20 })).toEqual(['A', 'tBc', 'C']);
    // Board edge cut with no child intersecting → the board itself; outside everything → empty.
    expect(marqueeNested([b], { x: 380, y: 180, w: 40, h: 40 })).toEqual(['B']);
    expect(marqueeNested([b], { x: 500, y: 400, w: 10, h: 10 })).toEqual([]);
  });

  it('marqueeNested: an intersecting container with no intersecting child selects the container itself', () => {
    const b = makeBoard();
    // A small rect cuts card A at its edge (its text child is not hit) → A is the deepest intersecting node.
    expect(marqueeNested(b.children, { x: 108, y: 12, w: 6, h: 6 })).toEqual(['A']);
    // Instances are not descended into: the instance itself is selected.
    const inst = node('I', { x: 0, y: 0, w: 100, h: 100 }, { type: 'frame', layout: 'column', component: 'instance', children: [node('I/T', { x: 10, y: 10, w: 20, h: 20 })] });
    expect(marqueeNested([inst], { x: 5, y: 5, w: 40, h: 40 })).toEqual(['I']);
  });

  it('section adoption: union area of member boards + pad; outside → undefined (section:null)', () => {
    const boards = [
      { id: 'B1', x: 0, y: 0, width: 400, height: 300, section: 'Header' },
      { id: 'B2', x: 440, y: 0, width: 400, height: 300, section: 'Header' },
      { id: 'B3', x: 0, y: 400, width: 400, height: 300 },
    ];
    const regions = sectionRegions(boards, SECTION_PAD);
    expect(regions).toHaveLength(1);
    expect(regions[0]!.box).toEqual({ x: -40, y: -40, w: 920, h: 380 });
    // Drop in the gap between two member boards (inside the section area) → 'Header'.
    expect(sectionDrop(regions, { x: 420, y: 10 })).toBe('Header');
    // In the edge pad (inside the frame, outside the boards) → 'Header'.
    expect(sectionDrop(regions, { x: -10, y: 10 })).toBe('Header');
    // Empty canvas outside the section → undefined → the op sends section:null.
    expect(sectionDrop(regions, { x: 20, y: 500 })).toBeUndefined();
  });
});

describe('resizeBoxMod (Figma-like resize modifiers)', () => {
  const b = { x: 100, y: 100, w: 200, h: 100 };
  it('without modifiers same as resizeBox', () => {
    for (const h of ['n', 'e', 's', 'w', 'ne', 'nw', 'se', 'sw'] as const) expect(resizeBoxMod(b, h, 30, -20)).toEqual(resizeBox(b, h, 30, -20));
  });
  it('Shift on a corner: 2:1 ratio kept, following the axis with the larger scale, opposite corner fixed', () => {
    expect(resizeBoxMod(b, 'se', 100, 10, { aspect: true })).toEqual({
      x: 100,
      y: 100,
      w: 300,
      h: 150,
    });
    expect(resizeBoxMod(b, 'nw', -10, -100, { aspect: true })).toEqual({
      x: -100,
      y: 0,
      w: 400,
      h: 200,
    });
  });
  it('Shift on a side: the other side scales too, symmetric about its centre', () => {
    expect(resizeBoxMod(b, 'e', 100, 0, { aspect: true })).toEqual({
      x: 100,
      y: 75,
      w: 300,
      h: 150,
    });
    expect(resizeBoxMod(b, 's', 0, 50, { aspect: true })).toEqual({
      x: 50,
      y: 100,
      w: 300,
      h: 150,
    });
  });
  it('Alt: both sides move, centre fixed; Alt+Shift: centre and ratio', () => {
    expect(resizeBoxMod(b, 'e', 20, 0, { center: true })).toEqual({
      x: 80,
      y: 100,
      w: 240,
      h: 100,
    });
    expect(resizeBoxMod(b, 'se', 50, 0, { center: true, aspect: true })).toEqual({ x: 50, y: 75, w: 300, h: 150 });
  });
  it('minimum size 1', () => {
    expect(resizeBoxMod(b, 'e', -500, 0, { center: true }).w).toBe(1);
  });
});

describe('lockAxis (Shift while dragging)', () => {
  it('the axis with the larger movement wins', () => {
    expect(lockAxis({ x: 30, y: -10 })).toEqual({
      d: { x: 30, y: 0 },
      axis: 'x',
    });
    expect(lockAxis({ x: 3, y: -10 })).toEqual({
      d: { x: 0, y: -10 },
      axis: 'y',
    });
  });
});

describe('Alt+drag duplicate with a drop plan (auto layout/frame/group child)', () => {
  it('in its own auto layout: the copy is inserted at the release index, the original stays (index counts the original)', () => {
    const [b1] = makeBoards();
    const row = b1.children[0]!;
    const a = row.children[0]!;
    // Release to the right of Bc (very end): [A, Bc, copy].
    const p = { x: 380, y: 50 };
    const db = { x: 300, y: 20, w: a.box.w, h: a.box.h };
    const plan = reparentPlan(hitPath([b1], p), a, db, p);
    expect(plan.kind).toBe('flow');
    expect(duplicateOps(a, db, plan, p)).toEqual([
      { op: 'duplicate', id: 'A', ref: 'dup0' },
      { op: 'move', id: '@dup0', parentId: 'Row1', index: 2 },
    ]);
    // Release to the left of A: copy in front.
    const p0 = { x: 12, y: 50 };
    expect(duplicateOps(a, db, reparentPlan(hitPath([b1], p0), a, db, p0), p0)[1]).toEqual({ op: 'move', id: '@dup0', parentId: 'Row1', index: 0 });
  });

  it('into another none frame → absolute copy in frame space; onto empty canvas → copy becomes a free node; no target → next to the original', () => {
    const [b1, b2] = makeBoards();
    const a = b1.children[0]!.children[0]!;
    const p = { x: 560, y: 60 };
    const db = { x: 530, y: 30, w: 20, h: 20 };
    const plan = reparentPlan(hitPath([b1, b2], p), a, db, p);
    expect(plan).toMatchObject({ kind: 'absolute', container: { id: 'Nf' } });
    expect(duplicateOps(a, db, plan, p)).toEqual([
      { op: 'duplicate', id: 'A', ref: 'dup0' },
      { op: 'move', id: '@dup0', parentId: 'Nf' },
      {
        op: 'update',
        id: '@dup0',
        patch: { position: 'absolute', x: 10, y: 10 },
      },
    ]);
    const out = duplicateOps(a, { x: 450, y: 400, w: 10, h: 10 }, { kind: 'page' }, { x: 455, y: 405 });
    expect(out.slice(1)).toEqual([
      { op: 'move', id: '@dup0', parentId: null },
      {
        op: 'update',
        id: '@dup0',
        patch: { position: 'absolute', x: 450, y: 400, constraints: null },
      },
    ]);
    expect(duplicateOps(a, db, { kind: 'none' }, p)).toEqual([{ op: 'duplicate', id: 'A', ref: 'dup0' }]);
  });
});
describe('rotateDelta / normAngle (rotate from a corner, Figma)', () => {
  it('Δ from the start angle, normalized; Shift rounds the total to 15°', () => {
    expect(normAngle(190)).toBe(-170);
    expect(normAngle(-180)).toBe(180);
    const c = { x: 0, y: 0 };
    expect(rotateDelta(c, 0, { x: 0, y: 10 }, 0, false)).toBe(90);
    expect(rotateDelta(c, 0, { x: 10, y: 2 }, 0, false)).toBeCloseTo(11.31, 2);
    expect(rotateDelta(c, 0, { x: 10, y: 2 }, 0, true)).toBe(15);
    // Stored rotation 10°: the total is rounded (10 + 11.31 → 15), so Δ = 5.
    expect(rotateDelta(c, 0, { x: 10, y: 2 }, 10, true)).toBe(5);
  });
});
