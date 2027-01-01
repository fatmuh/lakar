import { describe, expect, it } from 'vitest';
import { NODE_ATTR } from '@lakar/render';
import type { BoardNode } from '@lakar/schema';
import { measureBoard, measureLiveSize, pageGeometry } from './liveGeometry.js';

/** Fake host: a shadow root with `data-lakar-id` elements and screen boxes (scale 0.5, board on screen at (100, 50)). */
function fakeHost(rects: Record<string, [number, number, number, number]>) {
  const els = Object.entries(rects).map(([id, [x, y, w, h]]) => ({
    getAttribute: () => id,
    getBoundingClientRect: () => ({ left: x, top: y, width: w, height: h }),
  }));
  return { shadowRoot: { querySelectorAll: () => els } } as unknown as HTMLElement;
}

const board = {
  type: 'board',
  id: 'BBBBBBBB',
  name: 'B',
  x: 1000,
  y: 0,
  width: 400,
  height: 300,
  screen: 'app',
  children: [
    { type: 'frame', id: 'FFFFFFFF', name: 'Free', children: [{ type: 'rect', id: 'RRRRRRRR', name: 'R', x: 10, y: 20 }] },
    { type: 'frame', id: 'WWWWWWWW', name: 'Row', layout: 'row', children: [{ type: 'rect', id: 'AAAAAAAA', name: 'A', position: 'absolute', x: 5, y: 6 }, { type: 'rect', id: 'CCCCCCCC', name: 'C' }] },
    { type: 'rect', id: 'MMMMMMMM', name: 'Missing' },
  ],
} as unknown as BoardNode;

describe('measureBoard', () => {
  const host = fakeHost({
    BBBBBBBB: [100, 50, 200, 150],
    FFFFFFFF: [100, 50, 100, 50],
    RRRRRRRR: [105, 60, 10, 10],
    WWWWWWWW: [100, 100, 200, 50],
    AAAAAAAA: [102.5, 103, 10, 10],
    CCCCCCCC: [110, 100, 20, 20],
  });
  const g = measureBoard(host, board, { x: board.x, y: board.y })!;
  const [free, row] = g.children as [NonNullable<typeof g>, NonNullable<typeof g>];

  it('board = absolute column with page x/y', () => {
    expect(g).toMatchObject({ id: 'BBBBBBBB', layout: 'column', absolute: true, x: 1000, y: 0, box: { x: 1000, y: 0, w: 400, h: 300 } });
  });
  it('boxes are divided by the scale and shifted to the page position', () => {
    expect(row.box).toEqual({ x: 1000, y: 100, w: 400, h: 100 });
    expect(row.children[1]!.box).toEqual({ x: 1020, y: 100, w: 40, h: 40 });
  });
  it('child of a frame without layout is absolute with stored x/y; flow child x/y 0; position absolute in a row', () => {
    expect(free.layout).toBe('none');
    expect(free.absolute).toBe(false);
    expect(free.children[0]).toMatchObject({ id: 'RRRRRRRR', absolute: true, x: 10, y: 20, parentId: 'FFFFFFFF' });
    expect(row.children[0]).toMatchObject({ id: 'AAAAAAAA', absolute: true, x: 5, y: 6 });
    expect(row.children[1]).toMatchObject({ id: 'CCCCCCCC', absolute: false, x: 0, y: 0, layout: undefined });
  });
  it('nodes without an element are skipped; board not mounted → undefined', () => {
    expect(g.children.map((c) => c.id)).toEqual(['FFFFFFFF', 'WWWWWWWW']);
    expect(measureBoard(fakeHost({}), board, { x: 0, y: 0 })).toBeUndefined();
  });
  it('kinds (epic komponen story 4): master/instance nodes are marked `component`, other nodes are not', () => {
    const k = measureBoard(host, board, { x: board.x, y: board.y }, new Map([['FFFFFFFF', 'master' as const], ['CCCCCCCC', 'instance' as const]]))!;
    const [f, w] = k.children as [NonNullable<typeof k>, NonNullable<typeof k>];
    expect(f.component).toBe('master');
    expect(w.children[1]!.component).toBe('instance');
    expect(w.component).toBeUndefined();
    expect(k.component).toBeUndefined();
  });
});

describe('measureLiveSize', () => {
  // Natural host 400 px, shown 200 px (zoom 0.5). Selectors must be exactly the Canvas (`data-live-board`) and
  // render (`NODE_ATTR`) attributes. An SVG element 50×25 px on screen → 100×50 design; HTML elements use offsetWidth/Height.
  const svg = { getBoundingClientRect: () => ({ left: 0, top: 0, width: 50, height: 25 }) };
  const html = { offsetWidth: 120, offsetHeight: 40, getBoundingClientRect: () => ({ left: 0, top: 0, width: 999, height: 999 }) };
  const nodes: Record<string, unknown> = { [`[${NODE_ATTR}="NNNNNNNN"]`]: svg, [`[${NODE_ATTR}="HHHHHHHH"]`]: html };
  const host = {
    offsetWidth: 400,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 200, height: 150 }),
    shadowRoot: { querySelector: (sel: string) => nodes[sel] ?? null },
  };
  const root = { querySelector: (sel: string) => (sel === '[data-live-board="BBBBBBBB"]' ? host : null) } as unknown as ParentNode;
  it('SVG: screen size divided by host scale; HTML: layout size without transform (rotation does not inflate it)', () => {
    expect(measureLiveSize(root, 'BBBBBBBB', 'NNNNNNNN')).toEqual({ w: 100, h: 50 });
    expect(measureLiveSize(root, 'BBBBBBBB', 'HHHHHHHH')).toEqual({ w: 120, h: 40 });
  });
  it('board or node not mounted → undefined', () => {
    expect(measureLiveSize(root, 'XXXXXXXX', 'NNNNNNNN')).toBeUndefined();
    expect(measureLiveSize(root, 'BBBBBBBB', 'ZZZZZZZZ')).toBeUndefined();
  });
});

describe('pageGeometry', () => {
  it('a measured board is used as is; an unmounted board → childless stub with the document box, page order', () => {
    const measured = { id: 'B1', type: 'board', name: 'One', box: { x: 0, y: 0, w: 10, h: 10 }, parentId: undefined, absolute: true, x: 0, y: 0, layout: 'column' as const, children: [] };
    const boards = [
      { id: 'B1', name: 'One', x: 0, y: 0, width: 10, height: 10 },
      { id: 'B2', name: 'Two', x: 50, y: 5, width: 20, height: 30 },
    ];
    const geo = pageGeometry(boards, (id) => (id === 'B1' ? measured : undefined));
    expect(geo[0]).toBe(measured);
    expect(geo[1]).toEqual({ id: 'B2', type: 'board', name: 'Two', box: { x: 50, y: 5, w: 20, h: 30 }, parentId: undefined, absolute: true, x: 50, y: 5, layout: 'column', children: [] });
  });
});
