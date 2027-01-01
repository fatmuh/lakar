import { describe, expect, it } from 'vitest';
import { indexGeo, type Box, type GeoNode } from './gesture.js';
import { measure, snapCandidates, snapMove, snapResize } from './snap.js';

const node = (id: string, box: Box, opts: Partial<GeoNode> = {}): GeoNode => ({
  id,
  type: 'rect',
  name: id,
  box,
  parentId: undefined,
  absolute: true,
  x: box.x,
  y: box.y,
  layout: undefined,
  children: [],
  ...opts,
});
/** Set the children's parentId recursively (gesture.test.ts pattern). */
const tree = (n: GeoNode): GeoNode => {
  for (const c of n.children) {
    c.parentId = n.id;
    tree(c);
  }
  return n;
};

const TOL = 6;

describe('snapMove', () => {
  it('SNAP_EDGE: moving edge ≤ tol from a candidate edge → adjusted, guide v on that line', () => {
    // Left edge of moving at 104, right edge of the candidate at 100 → dx −4. y axis out of tol.
    const s = snapMove({ x: 104, y: 10, w: 50, h: 50 }, [{ x: 0, y: 0, w: 100, h: 100 }], TOL);
    expect(s.dx).toBe(-4);
    expect(s.dy).toBe(0);
    // Extent = union of the moving box (after snap: y 10..60) + candidate (0..100).
    expect(s.guides).toEqual([{ orientation: 'v', at: 100, from: 0, to: 100 }]);
  });

  it('no candidate ≤ tol: dx/dy zero, no guide', () => {
    const s = snapMove({ x: 110, y: 10, w: 50, h: 50 }, [{ x: 0, y: 0, w: 100, h: 100 }], TOL);
    expect(s.dx).toBe(0);
    expect(s.dy).toBe(0);
    expect(s.guides).toEqual([]);
    expect(s.gaps).toEqual([]);
  });

  it('SNAP_CENTER: moving points checked = start edge, centre, end edge', () => {
    // Moving y points: 33, 53, 73; candidates: 0, 50, 100 → 53 → 50 (d=−3) wins.
    const s = snapMove({ x: 200, y: 33, w: 40, h: 40 }, [{ x: 0, y: 0, w: 100, h: 100 }], TOL);
    expect(s.dy).toBe(-3);
    expect(s.dx).toBe(0);
    expect(s.guides).toEqual([{ orientation: 'h', at: 50, from: 0, to: 240 }]);
  });

  it('smallest offset wins; tie → the first pair in evaluation order', () => {
    // Minimum |Δ| = 2 (moving centre 105 → candidate edge 103), not edge 104 (d=+4).
    const s = snapMove({ x: 100, y: 0, w: 10, h: 10 }, [{ x: 104, y: 0, w: 10, h: 10 }, { x: 103, y: 20, w: 10, h: 10 }], TOL);
    expect(s.dx).toBe(-1); // 104 − 105 = −1 on the first candidate
    // Two candidates with the same edge at x=103: guide extent = union of all that coincide.
    const s2 = snapMove({ x: 100, y: 0, w: 10, h: 10 }, [
      { x: 103, y: 0, w: 10, h: 10 },
      { x: 103, y: 20, w: 10, h: 10 },
    ], TOL);
    expect(s2.dx).toBe(-2);
    expect(s2.guides[0]).toMatchObject({ orientation: 'v', at: 103, from: 0, to: 30 });
  });

  it('GAP_LABEL: a snapping, disjoint candidate → distance label; overlap/touching → no label', () => {
    // After the snap moving touches the candidate on the x axis and fully overlaps on y → no label.
    const s = snapMove({ x: 104, y: 10, w: 50, h: 50 }, [{ x: 0, y: 0, w: 100, h: 100 }], TOL);
    expect(s.dx).toBe(-4);
    expect(s.gaps).toEqual([]);
    // Snap on the x axis, disjoint on the y axis → y gap label = 10 (at = middle of the x projection overlap = 100).
    const s2 = snapMove({ x: 104, y: 110, w: 50, h: 50 }, [{ x: 0, y: 0, w: 100, h: 100 }], TOL);
    expect(s2.dx).toBe(-4);
    expect(s2.dy).toBe(0);
    expect(s2.gaps).toEqual([{ axis: 'y', from: 100, to: 110, at: 100, value: 10 }]);
  });
});

describe('snapResize', () => {
  const t = { x: 0, y: 0, w: 100, h: 100 };

  it('handle e: right edge out of tol → no snap', () => {
    // Right edge 204; candidate x points = 0, 50, 100 → all |Δ| > 6.
    const s = snapResize({ x: 120, y: 0, w: 84, h: 50 }, 'e', [t], TOL);
    expect(s.dx).toBe(0);
    expect(s.guides).toEqual([]);
  });

  it('handle e sticks to the candidate\'s right edge', () => {
    const s = snapResize({ x: 0, y: 0, w: 96, h: 50 }, 'e', [t], TOL);
    expect(s.dx).toBe(4); // 96 → 100
    expect(s.guides).toEqual([{ orientation: 'v', at: 100, from: 0, to: 100 }]);
  });

  it('handle w: left edge sticks, the other edge does not snap', () => {
    // Left edge 4 → 0; right edge 104 is not snapped even though 104−100=4 ≤ tol.
    const s = snapResize({ x: 4, y: 0, w: 100, h: 50 }, 'w', [t], TOL);
    expect(s.dx).toBe(-4);
    expect(s.guides).toEqual([{ orientation: 'v', at: 0, from: 0, to: 100 }]);
  });

  it('se corner: both axes snap', () => {
    const s = snapResize({ x: 0, y: 0, w: 97, h: 103 }, 'se', [t], TOL);
    expect(s.dx).toBe(3);
    expect(s.dy).toBe(-3);
    expect(s.guides).toHaveLength(2);
  });

  it('handle n: top edge sticks', () => {
    const s = snapResize({ x: 0, y: 5, w: 50, h: 45 }, 'n', [t], TOL);
    expect(s.dy).toBe(-5); // 5 → 0
    expect(s.guides).toEqual([{ orientation: 'h', at: 0, from: 0, to: 100 }]);
  });
});

describe('measure', () => {
  it('disjoint: value = gap between facing edges, segment in that gap, at = middle of the perpendicular overlap', () => {
    const a: Box = { x: 0, y: 0, w: 100, h: 100 };
    const b: Box = { x: 140, y: 20, w: 50, h: 50 };
    const [mx] = measure(a, b);
    expect(mx).toEqual({ axis: 'x', from: 100, to: 140, at: 45, value: 40 });
  });

  it('without overlap on the perpendicular axis: at = midpoint between facing edges', () => {
    const a: Box = { x: 0, y: 0, w: 100, h: 100 };
    const b: Box = { x: 140, y: 300, w: 50, h: 50 };
    const [mx, my] = measure(a, b);
    // x axis: at = middle of the y gap (100..300) = 200.
    expect(mx).toEqual({ axis: 'x', from: 100, to: 140, at: 200, value: 40 });
    // y axis: at = middle of the x gap (100..140) = 120.
    expect(my).toEqual({ axis: 'y', from: 100, to: 300, at: 120, value: 200 });
  });

  it('overlap on one axis: the overlap is not a distance, only the gap axis is reported', () => {
    const a: Box = { x: 0, y: 0, w: 100, h: 100 };
    const b: Box = { x: 80, y: 120, w: 50, h: 50 };
    // x overlap 80..100 is dropped; y disjoint 100..120 → reported, at = middle of the x projection overlap = 90.
    expect(measure(a, b)).toEqual([{ axis: 'y', from: 100, to: 120, at: 90, value: 20 }]);
  });

  it('overlap on all axes (or touching): no entry', () => {
    const a: Box = { x: 0, y: 0, w: 100, h: 100 };
    const b: Box = { x: 100, y: 0, w: 50, h: 50 };
    // x axis touching (gap false, value 0); y axis overlapping — neither is a distance.
    expect(measure(a, b)).toEqual([]);
  });
});

describe('snapCandidates', () => {
  // Board B (0,0 400×300) → Row (frame) → A, C; Abs is an absolute child of the board; board D is another board.
  const scene = () => [
    tree(
      node('B', { x: 0, y: 0, w: 400, h: 300 }, {
        type: 'board',
        layout: 'column',
        children: [
          node('Row', { x: 10, y: 10, w: 380, h: 100 }, { type: 'frame', layout: 'row', absolute: false, children: [node('A', { x: 10, y: 10, w: 50, h: 50 }), node('C', { x: 70, y: 10, w: 50, h: 50 })] }),
          node('Abs', { x: 200, y: 200, w: 50, h: 50 }),
        ],
      }),
    ),
    tree(node('D', { x: 500, y: 0, w: 300, h: 200 }, { type: 'board', layout: 'column' })),
  ];

  it('board child: siblings with the same parent + parent box + board box (without the node itself and other boards)', () => {
    const roots = scene();
    const index = indexGeo(roots);
    const a = index.get('Abs')!;
    const boxes = snapCandidates([a], index);
    const ids = [...index.values()].filter((n) => boxes.includes(n.box)).map((n) => n.id);
    expect(ids.sort()).toEqual(['B', 'Row']);
  });

  it('frame child: frame siblings + frame + board', () => {
    const roots = scene();
    const index = indexGeo(roots);
    const boxes = snapCandidates([index.get('A')!], index);
    const ids = [...index.values()].filter((n) => boxes.includes(n.box)).map((n) => n.id);
    expect(ids.sort()).toEqual(['B', 'C', 'Row']);
  });

  it('dragged board → other boards only', () => {
    const roots = scene();
    const index = indexGeo(roots);
    const boxes = snapCandidates([index.get('B')!], index);
    expect(boxes).toEqual([{ x: 500, y: 0, w: 300, h: 200 }]);
  });

  it('selection across parents: combined candidates of each node', () => {
    const roots = scene();
    const index = indexGeo(roots);
    const boxes = snapCandidates([index.get('A')!, index.get('Abs')!], index);
    const ids = [...index.values()].filter((n) => boxes.includes(n.box)).map((n) => n.id);
    expect(ids.sort()).toEqual(['B', 'C', 'Row']);
  });
});
