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
/** Pasang parentId anak secara rekursif. */
const tree = (n: GeoNode): GeoNode => {
  for (const c of n.children) {
    c.parentId = n.id;
    tree(c);
  }
  return n;
};

// Board B (0,0 400x300, kolom) → Row (10,10 380x100, row) → kartu A, Bc, C (masing-masing teks di dalam);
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
  it('jalur board → Row → kartu → teks', () => expect(path.map((n) => n.id)).toEqual(['B', 'Row', 'A', 'tA']));
  it('klik pertama memilih anak langsung board', () => expect(pickTarget(path, new Set(), new Set(), 'scope')?.id).toBe('Row'));
  it('saudara seleksi terpilih (scope parent)', () => {
    const p2 = hitPath([b], { x: 130, y: 25 });
    expect(pickTarget(p2, new Set(['A']), new Set(['Row']), 'scope')?.id).toBe('Bc');
  });
  it('node terpilih tetap terpilih saat diklik lagi', () => expect(pickTarget(path, new Set(['A']), new Set(['Row']), 'scope')?.id).toBe('A'));
  it('Ctrl/⌘ = terdalam', () => expect(pickTarget(path, new Set(), new Set(), 'deep')?.id).toBe('tA'));
  it('dobel-klik masuk ke anak node terpilih', () => expect(pickTarget(path, new Set(['A']), new Set(['Row']), 'enter')?.id).toBe('tA'));
  it('latar board → board', () => {
    const p = hitPath([b], { x: 300, y: 280 });
    expect(p.map((n) => n.id)).toEqual(['B']);
    expect(pickTarget(p, new Set(), new Set(), 'scope')?.id).toBe('B');
  });
  it('di luar board → kosong', () => {
    expect(hitPath([b], { x: 500, y: 10 })).toEqual([]);
    expect(pickTarget([], new Set(), new Set(), 'scope')).toBeUndefined();
  });
  it('anak terakhir yang memuat titik menang (paling atas)', () => {
    const top = tree(node('P', { x: 0, y: 0, w: 100, h: 100 }, { layout: 'none', children: [node('u', { x: 0, y: 0, w: 50, h: 50 }), node('o', { x: 0, y: 0, w: 50, h: 50 })] }));
    expect(hitPath([top], { x: 10, y: 10 }).map((n) => n.id)).toEqual(['P', 'o']);
  });
});

describe('seleksi', () => {
  it('toggleSelection menambah lalu membuang', () => {
    expect(toggleSelection(['A'], 'B')).toEqual(['A', 'B']);
    expect(toggleSelection(['A', 'B'], 'A')).toEqual(['B']);
  });
  it('marquee beririsan dalam board', () => {
    const b = makeBoard();
    expect(marqueeSelect(b.children, boxFrom({ x: 180, y: 180 }, { x: 260, y: 290 }))).toEqual(['Abs']);
    // Memotong Row dan Abs → keduanya (Row tidak memuat penuh marquee).
    expect(marqueeSelect(b.children, { x: 100, y: 50, w: 120, h: 180 })).toEqual(['Row', 'Abs']);
  });
  it('marquee di dalam kontainer turun ke anaknya', () => {
    const b = makeBoard();
    expect(marqueeSelect(b.children, { x: 112, y: 30, w: 50, h: 20 })).toEqual(['Bc']);
    expect(marqueeSelect(b.children, { x: 90, y: 30, w: 50, h: 20 })).toEqual(['A', 'Bc']);
    // Seluruhnya di dalam kartu A → teks di dalamnya.
    expect(marqueeSelect(b.children, { x: 12, y: 15, w: 20, h: 10 })).toEqual(['tA']);
  });
  it('marquee di halaman memilih board', () => {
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
  it('indexGeo memuat seluruh pohon', () => expect([...indexGeo([makeBoard()]).keys()]).toContain('tC'));
});

describe('resize', () => {
  const s: Box = { x: 10, y: 10, w: 100, h: 50 };
  it('handle se/nw/n/w', () => {
    expect(resizeBox(s, 'se', 20, 10)).toEqual({ x: 10, y: 10, w: 120, h: 60 });
    expect(resizeBox(s, 'nw', 20, 10)).toEqual({ x: 30, y: 20, w: 80, h: 40 });
    expect(resizeBox(s, 'n', 50, -5)).toEqual({ x: 10, y: 5, w: 100, h: 55 });
    expect(resizeBox(s, 'e', 5, 99)).toEqual({ x: 10, y: 10, w: 105, h: 50 });
  });
  it('ukuran minimal 1, sisi seberang tetap', () => {
    expect(resizeBox(s, 'w', 500, 0)).toEqual({ x: 109, y: 10, w: 1, h: 50 });
    expect(resizeBox(s, 's', 0, -500)).toEqual({ x: 10, y: 10, w: 100, h: 1 });
  });
  it('scaleBox memetakan anggota ke bounding box baru', () => {
    expect(scaleBox({ x: 50, y: 0, w: 50, h: 10 }, { x: 0, y: 0, w: 100, h: 10 }, { x: 0, y: 0, w: 200, h: 20 })).toEqual({ x: 100, y: 0, w: 100, h: 20 });
  });
  it('resizeOp flow: hanya width/height yang berubah', () => {
    const n = node('n', s);
    expect(resizeOp(n, s, { x: 0, y: 10, w: 110, h: 50 })).toEqual({ op: 'update', id: 'n', patch: { width: 110 } });
    expect(resizeOp(n, s, s)).toBeUndefined();
  });
  it('resizeOp absolute ikut x/y', () => {
    const n = node('n', s, { absolute: true, x: 4, y: 6 });
    expect(resizeOp(n, s, { x: 0, y: 10, w: 110.4, h: 70 })).toEqual({ op: 'update', id: 'n', patch: { width: 110, height: 70, x: -6 } });
  });
  it('committedBox: flow tetap di posisinya, icon persegi, absolute apa adanya', () => {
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

describe('geser + reorder', () => {
  it('moveOps: absolute dibulatkan, flow dan tanpa perubahan dilewati', () => {
    const b = makeBoard();
    const [row, abs] = b.children as [GeoNode, GeoNode];
    expect(moveOps([abs, row, b], 10.4, -0.2)).toEqual([
      { op: 'update', id: 'Abs', patch: { x: 210, y: 190 } },
      { op: 'update', id: 'B', patch: { x: 10, y: 0 } },
    ]);
    expect(moveOps([abs], 0.3, 0.4)).toEqual([]);
  });
  it('reorderTarget di Row: indeks akhir sesudah dilepas + posisi 1-based', () => {
    const b = makeBoard();
    const row = b.children[0]!;
    const a = row.children[0]!;
    // Ke antara Bc dan C: sesudah A dilepas [Bc, C] → indeks 1, posisi 2.
    const t = reorderTarget(row, a, { x: 225, y: 50 });
    expect(t).toMatchObject({ containerId: 'Row', index: 1, position: 2, noop: false });
    expect(t.bar.x).toBeCloseTo(223.5);
    expect(reorderHint(t.position, row.name)).toBe('Move to position 2 in Row');
    // Paling akhir.
    expect(reorderTarget(row, a, { x: 380, y: 50 })).toMatchObject({ index: 2, position: 3, noop: false });
    // Tetap di tempat.
    expect(reorderTarget(row, a, { x: 20, y: 50 })).toMatchObject({ index: 0, noop: true });
  });
  it('reorderTarget kolom melewati anak absolute', () => {
    const b = makeBoard();
    const abs = b.children[1]!;
    const extra = node('X', { x: 0, y: 120, w: 50, h: 20 });
    b.children.push(extra);
    extra.parentId = 'B';
    // Kolom board: [Row, Abs(absolute), X]; X ke atas Row → indeks 0.
    expect(reorderTarget(b, extra, { x: 5, y: 15 })).toMatchObject({ index: 0, position: 1, noop: false });
    // Ke bawah Row: sesudah Row = indeks 1 (sebelum Abs).
    expect(reorderTarget(b, extra, { x: 5, y: 290 })).toMatchObject({ index: 1, position: 2, noop: true });
    expect(abs.absolute).toBe(true);
  });
  it('kontainer kosong → indeks 0', () => {
    const empty = node('E', { x: 0, y: 0, w: 100, h: 100 }, { type: 'frame', layout: 'column' });
    expect(reorderTarget(empty, node('z', { x: 0, y: 0, w: 1, h: 1 }), { x: 10, y: 10 })).toMatchObject({ index: 0, position: 1, noop: false });
  });
  it('dropContainer: kontainer flow terdalam, bukan turunan node', () => {
    const b = makeBoard();
    const path = hitPath([b], { x: 20, y: 25 });
    expect(dropContainer(path, 'Abs')?.id).toBe('Row');
    expect(dropContainer(path, 'Row')?.id).toBe('B');
    expect(dropContainer(hitPath([b], { x: 300, y: 280 }), 'A')?.id).toBe('B');
  });
});

describe('isi instance (epic komponen story 4)', () => {
  it('drop dan marquee tidak masuk ke instance atau alamat komposit', () => {
    const inner = node('I/T', { x: 10, y: 10, w: 20, h: 20 }, { parentId: 'I' });
    const slot = node('I/S', { x: 0, y: 50, w: 100, h: 50 }, { type: 'frame', layout: 'column', parentId: 'I' });
    const inst = node('I', { x: 0, y: 0, w: 100, h: 100 }, { type: 'frame', layout: 'column', component: 'instance', parentId: 'B', children: [inner, slot] });
    const b = node('B', { x: 0, y: 0, w: 400, h: 400 }, { type: 'board', layout: 'column', absolute: true, children: [inst] });
    expect(dropContainer(hitPath([b], { x: 50, y: 70 }), 'X')?.id).toBe('B');
    expect(marqueeSelect([b], { x: 5, y: 5, w: 30, h: 30 })).toEqual(['I']);
  });
});

// Dua board untuk reparent silang (spec-figma-parity-next §D):
// B1 (0,0 400x300, kolom) → Row1 (10,10 380x100 row → kartu A/Bc) + Abs (200,200 50x50, absolute);
// B2 (500,0 400x300, kolom) → Nf (520,20 100x100 'none') + Row2 (520,140 360x100 row → kartu D).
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
  it('absolute → frame none lain: anak absolute pada titik drop; op move + update x/y ruang parent baru', () => {
    const [b1, b2] = makeBoards();
    const abs = b1.children[1]!;
    const p = { x: 560, y: 60 };
    const db = { x: 540, y: 30, w: 50, h: 50 };
    const plan = reparentPlan(hitPath([b1, b2], p), abs, db, p);
    expect(plan).toMatchObject({ kind: 'absolute', container: { id: 'Nf' } });
    // Posisi layar dipertahankan: x/y = kotak drop − kotak parent baru (540−520, 30−20).
    expect(reparentOps(abs, db, plan)).toEqual([
      { op: 'move', id: 'Abs', parentId: 'Nf' },
      { op: 'update', id: 'Abs', patch: { position: 'absolute', x: 20, y: 10 } },
    ]);
  });

  it('by-size: node lebih besar dari kontainer terdalam melompat ke board di luarnya', () => {
    const [b1, b2] = makeBoards();
    const big = node('Big', { x: 0, y: 0, w: 250, h: 250 }, { type: 'frame', absolute: true, x: 0, y: 0, parentId: 'B1' });
    b1.children.push(big);
    const p = { x: 560, y: 60 };
    const db = { x: 520, y: 20, w: 250, h: 250 };
    const plan = reparentPlan(hitPath([b1, b2], p), big, db, p);
    // Nf (100×100) tidak memuat 250×250 → B2 (400×300) yang menampungnya.
    expect(plan).toMatchObject({ kind: 'absolute', container: { id: 'B2' } });
  });

  it('node lebih besar dari semua kontainer → none (tetap di parent lama)', () => {
    const [b1, b2] = makeBoards();
    const huge = node('Huge', { x: 0, y: 0, w: 500, h: 400 }, { type: 'frame', absolute: true, parentId: 'B1' });
    const p = { x: 560, y: 60 };
    expect(reparentPlan(hitPath([b1, b2], p), huge, { x: 0, y: 0, w: 500, h: 400 }, p)).toEqual({ kind: 'none' });
  });

  it('drop di parent sendiri → stay: absolute di board lama tidak reparent', () => {
    const [b1] = makeBoards();
    const abs = b1.children[1]!;
    const p = { x: 230, y: 230 };
    const plan = reparentPlan(hitPath([b1], p), abs, { x: 220, y: 210, w: 50, h: 50 }, p);
    expect(plan).toEqual({ kind: 'stay' });
    expect(reparentOps(abs, { x: 220, y: 210, w: 50, h: 50 }, plan)).toEqual([]);
  });

  it('absolute → kontainer flow: bergabung pada indeks reorder + lepas position/x/y', () => {
    const [b1, b2] = makeBoards();
    const abs = b1.children[1]!;
    // Titik drop di area Row2 di luar kartu D → kontainer flow terdalam = Row2.
    const p = { x: 700, y: 180 };
    const db = { x: 660, y: 160, w: 50, h: 50 };
    const plan = reparentPlan(hitPath([b1, b2], p), abs, db, p);
    expect(plan).toMatchObject({ kind: 'flow', container: { id: 'Row2' } });
    const ops = reparentOps(abs, db, plan);
    expect(ops[0]).toMatchObject({ op: 'move', id: 'Abs', parentId: 'Row2' });
    expect(ops[1]).toEqual({ op: 'update', id: 'Abs', patch: { position: null, x: null, y: null } });
  });

  it('anak flow keluar kontainer → absolute di board (pop out), kanvas kosong → node bebas (page, v20)', () => {
    const [b1] = makeBoards();
    const a = b1.children[0]!.children[0]!; // kartu A, anak flow Row1
    const p = { x: 280, y: 240 };
    const db = { x: 250, y: 200, w: 100, h: 100 };
    const plan = reparentPlan(hitPath([b1], p), a, db, p);
    expect(plan).toMatchObject({ kind: 'absolute', container: { id: 'B1' } });
    expect(reparentOps(a, db, plan)).toEqual([
      { op: 'move', id: 'A', parentId: 'B1' },
      { op: 'update', id: 'A', patch: { position: 'absolute', x: 250, y: 200 } },
    ]);
    // Di luar semua kontainer (paritas Figma): keluar ke halaman jadi node bebas di koordinat halaman.
    expect(reparentOps(a, db, reparentPlan([], a, db, { x: 450, y: 400 }))).toEqual([
      { op: 'move', id: 'A', parentId: null },
      {
        op: 'update',
        id: 'A',
        patch: { position: 'absolute', x: 250, y: 200, constraints: null },
      },
    ]);
    // Space ditahan: reparent ditekan — tetap di parent.
    expect(reparentOps(a, db, reparentPlan([], a, db, { x: 450, y: 400 }, true))).toEqual([]);
  });

  it('reorder dalam parent sendiri tetap plan flow (target sama → tanpa op)', () => {
    const [b1] = makeBoards();
    const a = b1.children[0]!.children[0]!;
    const p = { x: 20, y: 50 };
    const plan = reparentPlan(hitPath([b1], p), a, a.box, p);
    expect(plan).toMatchObject({ kind: 'flow', container: { id: 'Row1' } });
    expect(reparentOps(a, a.box, plan)).toEqual([]); // noop: posisi tidak berubah
  });

  it('Space menekan reparent dua arah: absolute → stay, anak flow → tetap di parent flow atau none', () => {
    const [b1, b2] = makeBoards();
    const abs = b1.children[1]!;
    const p = { x: 560, y: 60 };
    // Titik drop yang sama tanpa Space menghasilkan 'absolute'; dengan Space → stay.
    expect(reparentPlan(hitPath([b1, b2], p), abs, { x: 540, y: 30, w: 50, h: 50 }, p, true)).toEqual({ kind: 'stay' });
    const a = b1.children[0]!.children[0]!;
    // Pointer masih di atas parent flow → reorder dalam parent (bukan reparent).
    const p2 = { x: 20, y: 50 };
    expect(reparentPlan(hitPath([b1], p2), a, a.box, p2, true)).toMatchObject({ kind: 'flow', container: { id: 'Row1' } });
    // Pointer di luar parent → none: anak tidak bisa kabur ke absolute di bawah Space.
    const p3 = { x: 280, y: 240 };
    expect(reparentPlan(hitPath([b1], p3), a, { x: 250, y: 200, w: 100, h: 100 }, p3, true)).toEqual({ kind: 'none' });
  });

  it('board tidak pernah jadi anak (#131): reparentPlan selalu none', () => {
    const [b1, b2] = makeBoards();
    const p = { x: 560, y: 60 };
    expect(reparentPlan(hitPath([b1, b2], p), b1, { x: 500, y: 0, w: 400, h: 300 }, p)).toEqual({ kind: 'none' });
  });

  it('node yang digeser dan turunannya bukan kandidat kontainer', () => {
    const host = tree(
      node('B', { x: 0, y: 0, w: 400, h: 300 }, {
        type: 'board',
        absolute: true,
        layout: 'column',
        children: [node('Fr', { x: 10, y: 10, w: 200, h: 200 }, { type: 'frame', layout: 'none', absolute: true, x: 10, y: 10, children: [node('In', { x: 20, y: 20, w: 50, h: 50 }, { absolute: true, x: 10, y: 10 })] })],
      }),
    );
    const fr = host.children[0]!;
    // Fr digeser di atas dirinya sendiri (jalur memuat Fr→In): Fr/In dilewati → parent board → stay.
    const p = { x: 30, y: 30 };
    expect(reparentPlan(hitPath([host], p), fr, { x: 10, y: 10, w: 200, h: 200 }, p)).toEqual({ kind: 'stay' });
  });

  it('instance bukan kontainer drop: dilompati ke board', () => {
    const inst = node('I', { x: 520, y: 20, w: 100, h: 100 }, { type: 'frame', layout: 'column', component: 'instance' });
    const b2 = tree(node('B2', { x: 500, y: 0, w: 400, h: 300 }, { type: 'board', absolute: true, layout: 'column', children: [inst] }));
    const abs = node('Abs', { x: 0, y: 0, w: 50, h: 50 }, { absolute: true, parentId: 'B1' });
    const p = { x: 560, y: 60 };
    expect(reparentPlan(hitPath([b2], p), abs, { x: 540, y: 30, w: 50, h: 50 }, p)).toMatchObject({ kind: 'absolute', container: { id: 'B2' } });
  });

  it('marqueeNested (Ctrl+drag): node terdalam yang beririsan, bukan kontainer yang termuat penuh', () => {
    const b = makeBoard();
    // Rect di dalam kartu A: marqueeSelect turun hanya saat memuat penuh; nested selalu turun → teks terdalam.
    expect(marqueeNested(b.children, { x: 12, y: 15, w: 20, h: 10 })).toEqual(['tA']);
    // Rect memotong Row dan tiga kartu (tidak memuat penuh): nested tetap turun — A dan C (teksnya tidak kena, tepi
    // ikut beririsan) serta tBc yang benar-benar terpotong rect.
    expect(marqueeNested(b.children, { x: 90, y: 30, w: 140, h: 20 })).toEqual(['A', 'tBc', 'C']);
    // Tepi board terpotong tanpa anak beririsan → board sendiri; di luar semuanya → kosong.
    expect(marqueeNested([b], { x: 380, y: 180, w: 40, h: 40 })).toEqual(['B']);
    expect(marqueeNested([b], { x: 500, y: 400, w: 10, h: 10 })).toEqual([]);
  });

  it('marqueeNested: kontainer beririsan tanpa anak beririsan memilih kontainer itu sendiri', () => {
    const b = makeBoard();
    // Rect kecil memotong kartu A di tepinya (anak teksnya tidak kena) → A node terdalam yang beririsan.
    expect(marqueeNested(b.children, { x: 108, y: 12, w: 6, h: 6 })).toEqual(['A']);
    // Instance tidak dituruni: instance sendiri yang terpilih.
    const inst = node('I', { x: 0, y: 0, w: 100, h: 100 }, { type: 'frame', layout: 'column', component: 'instance', children: [node('I/T', { x: 10, y: 10, w: 20, h: 20 })] });
    expect(marqueeNested([inst], { x: 5, y: 5, w: 40, h: 40 })).toEqual(['I']);
  });

  it('adopsi section: wilayah union board anggota + pad; di luar → undefined (section:null)', () => {
    const boards = [
      { id: 'B1', x: 0, y: 0, width: 400, height: 300, section: 'Header' },
      { id: 'B2', x: 440, y: 0, width: 400, height: 300, section: 'Header' },
      { id: 'B3', x: 0, y: 400, width: 400, height: 300 },
    ];
    const regions = sectionRegions(boards, SECTION_PAD);
    expect(regions).toHaveLength(1);
    expect(regions[0]!.box).toEqual({ x: -40, y: -40, w: 920, h: 380 });
    // Drop di celah antara dua board anggota (di dalam wilayah section) → 'Header'.
    expect(sectionDrop(regions, { x: 420, y: 10 })).toBe('Header');
    // Di pad tepi (di dalam bingkai, di luar board) → 'Header'.
    expect(sectionDrop(regions, { x: -10, y: 10 })).toBe('Header');
    // Kanvas kosong di luar section → undefined → op mengirim section:null.
    expect(sectionDrop(regions, { x: 20, y: 500 })).toBeUndefined();
  });
});

describe('resizeBoxMod (modifier resize seperti Figma)', () => {
  const b = { x: 100, y: 100, w: 200, h: 100 };
  it('tanpa modifier sama dengan resizeBox', () => {
    for (const h of ['n', 'e', 's', 'w', 'ne', 'nw', 'se', 'sw'] as const) expect(resizeBoxMod(b, h, 30, -20)).toEqual(resizeBox(b, h, 30, -20));
  });
  it('Shift di sudut: rasio 2:1 dijaga mengikuti sumbu dengan skala terbesar, sudut berlawanan tetap', () => {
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
  it('Shift di sisi: sisi lain ikut berskala, simetris terhadap pusatnya', () => {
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
  it('Alt: kedua sisi bergerak, pusat tetap; Alt+Shift: pusat dan rasio', () => {
    expect(resizeBoxMod(b, 'e', 20, 0, { center: true })).toEqual({
      x: 80,
      y: 100,
      w: 240,
      h: 100,
    });
    expect(resizeBoxMod(b, 'se', 50, 0, { center: true, aspect: true })).toEqual({ x: 50, y: 75, w: 300, h: 150 });
  });
  it('ukuran minimum 1', () => {
    expect(resizeBoxMod(b, 'e', -500, 0, { center: true }).w).toBe(1);
  });
});

describe('lockAxis (Shift saat geser)', () => {
  it('sumbu dengan perpindahan terbesar menang', () => {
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

describe('Alt+drag duplikat dengan rencana drop (anak auto layout/frame/grup)', () => {
  it('di auto layout sendiri: salinan disisip di indeks titik lepas, asli tetap (indeks menghitung asli)', () => {
    const [b1] = makeBoards();
    const row = b1.children[0]!;
    const a = row.children[0]!;
    // Lepas di kanan Bc (paling akhir): [A, Bc, salinan].
    const p = { x: 380, y: 50 };
    const db = { x: 300, y: 20, w: a.box.w, h: a.box.h };
    const plan = reparentPlan(hitPath([b1], p), a, db, p);
    expect(plan.kind).toBe('flow');
    expect(duplicateOps(a, db, plan, p)).toEqual([
      { op: 'duplicate', id: 'A', ref: 'dup0' },
      { op: 'move', id: '@dup0', parentId: 'Row1', index: 2 },
    ]);
    // Lepas di kiri A: salinan di depan.
    const p0 = { x: 12, y: 50 };
    expect(duplicateOps(a, db, reparentPlan(hitPath([b1], p0), a, db, p0), p0)[1]).toEqual({ op: 'move', id: '@dup0', parentId: 'Row1', index: 0 });
  });

  it('ke frame none lain → salinan absolut di ruang frame; ke kanvas kosong → salinan jadi node bebas; tanpa tujuan → di sebelah asli', () => {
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
describe('rotateDelta / normAngle (putar di sudut, Figma)', () => {
  it('Δ dari sudut awal, dinormalisasi; Shift membulatkan total ke 15°', () => {
    expect(normAngle(190)).toBe(-170);
    expect(normAngle(-180)).toBe(180);
    const c = { x: 0, y: 0 };
    expect(rotateDelta(c, 0, { x: 0, y: 10 }, 0, false)).toBe(90);
    expect(rotateDelta(c, 0, { x: 10, y: 2 }, 0, false)).toBeCloseTo(11.31, 2);
    expect(rotateDelta(c, 0, { x: 10, y: 2 }, 0, true)).toBe(15);
    // Rotasi tersimpan 10°: total dibulatkan (10 + 11.31 → 15), jadi Δ = 5.
    expect(rotateDelta(c, 0, { x: 10, y: 2 }, 10, true)).toBe(5);
  });
});
