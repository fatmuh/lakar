// Title bar tab logic: I/O matrix of spec app 7.
import { describe, expect, it } from 'vitest';
import { applyFileEvent, closeTab, onOpenInNewTab, openInNewTab, openTab, pruneTabs, readTabs, renameTab, serializeTabs } from './tabs.ts';

describe('openTab', () => {
  it('reopening an existing tab → no duplicate', () => {
    const tabs = ['a', 'b'];
    expect(openTab(tabs, 'a')).toBe(tabs);
  });
  it('a new tab goes at the end', () => {
    expect(openTab(['a', 'b'], 'c')).toEqual(['a', 'b', 'c']);
  });
});

describe('closeTab', () => {
  it('close the active one → right neighbour', () => {
    expect(closeTab(['a', 'b', 'c'], 'b', 'b')).toEqual({ tabs: ['a', 'c'], next: 'c' });
  });
  it('close the last active one → left', () => {
    expect(closeTab(['a', 'b', 'c'], 'c', 'c')).toEqual({ tabs: ['a', 'b'], next: 'b' });
  });
  it('the only one → Dashboard', () => {
    expect(closeTab(['a'], 'a', 'a')).toEqual({ tabs: [], next: undefined });
  });
  it('close a non-active one → active stays', () => {
    expect(closeTab(['a', 'b', 'c'], 'a', 'c')).toEqual({ tabs: ['b', 'c'], next: 'c' });
    expect(closeTab(['a', 'b'], 'a', undefined)).toEqual({ tabs: ['b'], next: undefined });
  });
});

describe('renameTab', () => {
  it('replace in place', () => {
    expect(renameTab(['a', 'b'], 'a', 'x')).toEqual(['x', 'b']);
  });
  it('target already exists → drop the duplicate', () => {
    expect(renameTab(['a', 'b', 'x'], 'a', 'x')).toEqual(['x', 'b']);
  });
  it('slug not in the list → unchanged', () => {
    const tabs = ['a'];
    expect(renameTab(tabs, 'z', 'y')).toBe(tabs);
  });
});

describe('readTabs / serializeTabs', () => {
  it('reload: localStorage + document hash', () => {
    expect(openTab(readTabs(serializeTabs(['a', 'b'])), 'c')).toEqual(['a', 'b', 'c']);
  });
  it.each([null, '', '{', '{"a":1}', '[1,2]', '["a",3]', '[""]', 'null'])('broken %j → []', (raw) => {
    expect(readTabs(raw)).toEqual([]);
  });
  it('duplicates are dropped', () => {
    expect(readTabs('["a","b","a"]')).toEqual(['a', 'b']);
  });
});

describe('pruneTabs', () => {
  it('slugs that no longer exist are dropped, `keep` is retained', () => {
    expect(pruneTabs(['a', 'b', 'c'], new Set(['a']))).toEqual(['a']);
    expect(pruneTabs(['a', 'b', 'c'], new Set(['a']), 'c')).toEqual(['a', 'c']);
  });
});

describe('applyFileEvent', () => {
  it('rename the active tab → tab replaced, route follows, state moves', () => {
    expect(applyFileEvent(['a', 'b'], 'a', { type: 'rename', from: 'a', to: 'x' })).toEqual({
      tabs: ['x', 'b'],
      navigate: true,
      next: 'x',
      view: { type: 'move', from: 'a', to: 'x' },
    });
  });
  it('rename a non-active one → route unchanged', () => {
    expect(applyFileEvent(['a', 'b'], 'b', { type: 'rename', from: 'a', to: 'x' })).toEqual({
      tabs: ['x', 'b'],
      navigate: false,
      next: 'b',
      view: { type: 'move', from: 'a', to: 'x' },
    });
  });
  it('archive the active tab → close, move to the neighbour, state dropped', () => {
    expect(applyFileEvent(['a', 'b', 'c'], 'b', { type: 'archive', slug: 'b' })).toEqual({
      tabs: ['a', 'c'],
      navigate: true,
      next: 'c',
      view: { type: 'drop', slug: 'b' },
    });
  });
  it('delete an active file (archived:false) that is not the active tab → close without changing route', () => {
    expect(applyFileEvent(['a', 'b'], undefined, { type: 'delete', slug: 'a', archived: false })).toEqual({
      tabs: ['b'],
      navigate: false,
      next: undefined,
      view: { type: 'drop', slug: 'a' },
    });
  });
  it('delete an archived copy (archived:true) → no change', () => {
    const tabs = ['a', 'b'];
    const r = applyFileEvent(tabs, 'a', { type: 'delete', slug: 'a', archived: true });
    expect(r).toEqual({ tabs: ['a', 'b'], navigate: false, next: 'a', view: { type: 'none' } });
    expect(r.tabs).toBe(tabs);
  });
});

describe('openInNewTab', () => {
  it('the listener receives the slug; after unsubscribing it no longer does', () => {
    const got: string[] = [];
    const off = onOpenInNewTab((s) => got.push(s));
    openInNewTab('a');
    off();
    openInNewTab('b');
    expect(got).toEqual(['a']);
  });
});
