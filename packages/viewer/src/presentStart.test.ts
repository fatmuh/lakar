import { describe, expect, it } from 'vitest';
import type { LakarDocument } from '@lakar/schema';
import { presentStart } from './presentStart.ts';

const board = (id: string, children: unknown[] = []) => ({ type: 'board', id, name: `Name ${id}`, children });
const doc = (flows?: unknown[]) =>
  ({
    pages: [
      { id: 'P1', children: [board('A'), board('B')] },
      { id: 'P2', children: [{ type: 'text', id: 'free' }, board('C'), board('D', [{ type: 'frame', id: 'f', children: [{ type: 'instance', id: 'i', slots: { body: [{ type: 'text', id: 's' }] } }] }])] },
      { id: 'P3', children: [] },
    ],
    ...(flows ? { flows } : {}),
  }) as unknown as LakarDocument;
const FLOW = [{ id: 'F1', name: 'Main', startBoardId: 'A' }, { id: 'F2', name: 'Other', startBoardId: 'D' }];

describe('presentStart', () => {
  it.each([
    ['a selected board', ['D'], 'D'],
    ['a layer inside it', ['f'], 'D'],
    ['a layer in a slot', ['s'], 'D'],
    ['a layer inside an instance', ['i/title'], 'D'],
    ['the last one of several', ['A', 'f'], 'D'],
  ])('starts at the board of %s, also when there are flows', (_, selection, want) => {
    expect(presentStart(doc(FLOW), selection, 'P2')).toEqual({ id: want, name: `Name ${want}` });
  });

  it('without a board selected starts at the flow of the page, else its first board', () => {
    expect(presentStart(doc(FLOW), [], 'P2')?.id).toBe('D');
    expect(presentStart(doc(), [], 'P2')?.id).toBe('C');
    expect(presentStart(doc(), ['free'], 'P2')?.id).toBe('C');
    expect(presentStart(doc([FLOW[0]]), ['gone'], 'P2')?.id).toBe('C');
  });

  it('leaves the choice to Present on a page without boards', () => {
    expect(presentStart(doc(FLOW), [], 'P3')).toBeUndefined();
    expect(presentStart(doc(FLOW), [])).toBeUndefined();
  });
});
