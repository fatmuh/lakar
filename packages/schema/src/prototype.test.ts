// Flow analysis and smart-animate name-path matching (v18). Important cases: a renamed layer does not morph,
// duplicate siblings are deterministic (#2), names with a slash are not split, cycles are reported as SCCs.
import { describe, expect, it } from 'vitest';
import { analyzePrototypeFlows, matchPrototypeLayers, prototypeLayerIndex, type LakarDocument } from './index.js';

type N = { type: string; id: string; name: string; x?: number; y?: number; width?: number; height?: number; position?: string; screen?: string; interactions?: unknown[]; children?: N[] };
const rect = (id: string, name: string, children: N[] = [], interactions: unknown[] = []): N => ({
  type: 'frame', id, name, x: 0, y: 0, width: 100, height: 100, position: 'absolute', children, ...(interactions.length ? { interactions } : {}),
});
const nav = (id: string, boardId: string, trigger = 'click') => ({ id, trigger, action: { kind: 'navigate', boardId } });
const board = (id: string, name: string, children: N[] = [], interactions: unknown[] = []): N => ({ type: 'board', id, name, x: 0, y: 0, width: 390, height: 844, screen: 'mobile', children, ...(interactions.length ? { interactions } : {}) });
const doc = (boards: N[], flows?: unknown[]): LakarDocument => ({
  schemaVersion: 27,
  id: 'DocProto',
  rev: 0,
  tokens: {},
  pages: [{ id: 'Page0001', name: 'Page', children: boards }],
  ...(flows ? { flows } : {}),
}) as unknown as LakarDocument;

describe('prototypeLayerIndex + matchPrototypeLayers', () => {
  it('matched by nested name path; a rename or a parent move becomes unmatched', () => {
    const a = board('BoardA01', 'A', [rect('FrameA01', 'Card', [rect('TextA001', 'Title')])]);
    const b = board('BoardB01', 'B', [rect('FrameB01', 'Card', [rect('TextB001', 'Title')])]);
    const m = matchPrototypeLayers(a as never, b as never);
    expect(m.matches.map((x) => [x.path.join('/'), x.from.id, x.to.id])).toEqual([
      ['<root>', 'BoardA01', 'BoardB01'],
      ['Card', 'FrameA01', 'FrameB01'],
      ['Card/Title', 'TextA001', 'TextB001'],
    ]);
    const renamed = matchPrototypeLayers(a as never, board('BoardB01', 'B', [rect('FrameB01', 'Card', [rect('TextB001', 'Heading')])]) as never);
    expect(renamed.matches.map((x) => x.path.join('/'))).toEqual(['<root>', 'Card']);
    expect(renamed.unmatchedFrom.map((x) => x.id)).toEqual(['TextA001']);
    expect(renamed.unmatchedTo.map((x) => x.id)).toEqual(['TextB001']);
  });

  it('duplicate sibling names get the order suffix #2/#3 deterministically', () => {
    const b = board('BoardA01', 'A', [rect('Dup00001', 'Item'), rect('Dup00002', 'Item'), rect('Dup00003', 'Item')]);
    const idx = prototypeLayerIndex(b as never);
    expect(idx.entries.filter((e) => e.name === 'Item').map((e) => [e.id, e.path[0]])).toEqual([
      ['Dup00001', 'Item'],
      ['Dup00002', 'Item#2'],
      ['Dup00003', 'Item#3'],
    ]);
    const c = board('BoardB01', 'B', [rect('Dup00011', 'Item'), rect('Dup00012', 'Item')]);
    const m = matchPrototypeLayers(b as never, c as never);
    expect(m.matches.map((x) => [x.from.id, x.to.id])).toEqual([
      ['BoardA01', 'BoardB01'],
      ['Dup00001', 'Dup00011'],
      ['Dup00002', 'Dup00012'],
    ]);
    expect(m.unmatchedFrom.map((x) => x.id)).toEqual(['Dup00003']);
  });

  it('a slash in a layer name is one segment (the internal path is an array, not a string split)', () => {
    const a = board('BoardA01', 'A', [rect('Slash001', 'foo/bar')]);
    const b = board('BoardB01', 'B', [rect('Slash002', 'foo/bar')]);
    const m = matchPrototypeLayers(a as never, b as never);
    expect(m.matches.some((x) => x.from.id === 'Slash001' && x.to.id === 'Slash002' && x.path.join('/') === 'foo/bar')).toBe(true);
  });
});

describe('analyzePrototypeFlows', () => {
  it('linear graph: inferred start, all reachable, dead end at the end, no cycle', () => {
    const d = doc([
      board('BoardA01', 'A', [rect('Hot00001', 'Hot', [], [nav('Intr0001', 'BoardB01')])]),
      board('BoardB01', 'B', [rect('Hot00002', 'Hot', [], [nav('Intr0002', 'BoardC01')])]),
      board('BoardC01', 'C'),
    ]);
    const r = analyzePrototypeFlows(d);
    expect(r.startingPoints).toEqual([{ boardId: 'BoardA01', name: 'A', source: 'inferred' }]);
    expect(r.reachable).toEqual(['BoardA01', 'BoardB01', 'BoardC01']);
    expect(r.deadEnds).toEqual(['BoardC01']);
    expect(r.cycles).toEqual([]);
    expect(r.edges).toHaveLength(2);
  });

  it('an explicit flow becomes the starting point; boards outside the closure are reported unreachable', () => {
    const d = doc([
      board('BoardA01', 'A', [], [nav('Intr0001', 'BoardB01')]),
      board('BoardB01', 'B'),
      board('BoardC01', 'C'),
    ], [{ id: 'Flow0001', name: 'Main', startBoardId: 'BoardA01' }]);
    const r = analyzePrototypeFlows(d);
    expect(r.startingPoints[0]).toMatchObject({ boardId: 'BoardA01', source: 'flow' });
    expect(r.unreachable).toEqual(['BoardC01']);
    expect(r.flows[0]).toMatchObject({ valid: true, reachable: ['BoardA01', 'BoardB01'], unreachable: ['BoardC01'] });
  });

  it('a cycle is reported as an SCC and the analysis stops (no endless enumeration)', () => {
    const d = doc([
      board('BoardA01', 'A', [], [nav('Intr0001', 'BoardB01')]),
      board('BoardB01', 'B', [], [nav('Intr0002', 'BoardA01')]),
    ]);
    const r = analyzePrototypeFlows(d);
    expect(r.cycles).toEqual([['BoardA01', 'BoardB01']]);
    expect(r.startingPoints[0]?.source).toBe('first');
    expect(r.reachable).toEqual(['BoardA01', 'BoardB01']);
  });

  it('a missing target board becomes dangling; with no other valid edge the board is still a dead end', () => {
    const d = doc([board('BoardA01', 'A', [], [nav('Intr0001', 'Missing1')])]);
    const r = analyzePrototypeFlows(d);
    expect(r.edges).toEqual([]);
    expect(r.dangling).toEqual([{ interactionId: 'Intr0001', nodeId: 'BoardA01', fromBoardId: 'BoardA01', toBoardId: 'Missing1' }]);
    expect(r.deadEnds).toEqual(['BoardA01']);
  });
});
