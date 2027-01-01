// Pages panel (app 8): the active page is tracked by ID, the neighbour on delete, and the drag drop index.
import { describe, expect, it } from 'vitest';
import { dropTarget, resolvePageIndex } from './pages.ts';

const pages = (...ids: string[]) => ids.map((id) => ({ id }));

describe('resolvePageIndex', () => {
  it('by ID: stays the same after reorder', () => {
    expect(resolvePageIndex(pages('A', 'B', 'C'), 'B', 1)).toBe(1);
    expect(resolvePageIndex(pages('B', 'A', 'C'), 'B', 1)).toBe(0);
  });
  it('deleted → the previous one, or the next if it was the first page', () => {
    expect(resolvePageIndex(pages('A', 'C'), 'B', 1)).toBe(0);
    expect(resolvePageIndex(pages('B', 'C'), 'A', 0)).toBe(0);
    expect(resolvePageIndex(pages('A', 'B'), 'C', 2)).toBe(1);
  });
  it('without ID → stored index (clamped)', () => {
    expect(resolvePageIndex(pages('A', 'B'), undefined, 1)).toBe(1);
    expect(resolvePageIndex(pages('A'), undefined, 4)).toBe(0);
    expect(resolvePageIndex([], 'A', 3)).toBe(0);
  });
});

describe('dropTarget', () => {
  it('the gap before/after the origin row → unchanged; others give the final index', () => {
    expect(dropTarget(1, 1)).toBeUndefined();
    expect(dropTarget(1, 2)).toBeUndefined();
    expect(dropTarget(2, 0)).toBe(0);
    expect(dropTarget(0, 3)).toBe(2);
    expect(dropTarget(0, 2)).toBe(1);
  });
});
