import { describe, expect, it } from 'vitest';
import { filterQuick, type QuickItem } from './quickFilter.js';
import { viewShortcut } from './editActions.js';

const item = (id: string, label: string, group = 'Actions'): QuickItem => ({ id, label, group, run: () => undefined });
const items = [item('g', 'Group'), item('u', 'Ungroup'), item('fh', 'Flip horizontal'), item('l1', 'Header group', 'Layers'), item('p', 'Go to Page 1', 'Pages')];

describe('filterQuick', () => {
  it('without a query: everything but layers', () => {
    expect(filterQuick(items, '').map((i) => i.id)).toEqual(['g', 'u', 'fh', 'p']);
  });
  it('every word must match; label prefixes go to the top', () => {
    expect(filterQuick(items, 'group').map((i) => i.id)).toEqual(['g', 'u', 'l1']);
    expect(filterQuick(items, 'flip hor').map((i) => i.id)).toEqual(['fh']);
    expect(filterQuick(items, 'layers header').map((i) => i.id)).toEqual(['l1']);
    expect(filterQuick(items, 'zzz')).toEqual([]);
  });
  it('⌘/ opens Quick actions; ⌘⇧/ stays the shortcuts panel', () => {
    const k = (o: Partial<{ ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }>) => viewShortcut({ key: '/', code: 'Slash', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...o });
    expect(k({ metaKey: true })).toEqual({ view: 'quick-actions' });
    expect(k({ ctrlKey: true })).toEqual({ view: 'quick-actions' });
    expect(k({ metaKey: true, shiftKey: true })).toEqual({ view: 'shortcuts' });
  });
});
