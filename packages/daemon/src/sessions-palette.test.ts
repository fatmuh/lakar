// Built-in helper palette per document (spec-skeleton-live-build): open_doc on another document removes keep.C/keep.FONT.
import { describe, expect, it } from 'vitest';
import { Sessions, setActiveDoc } from './sessions.js';

describe('setActiveDoc', () => {
  it('switching documents: palette removed, other keep entries stay; same document: unchanged', () => {
    const s = new Sessions().create('lakar-mcp');
    setActiveDoc(s, 'a');
    s.keep = { C: { acc: '#2DD4BF' }, FONT: { h: 'Manrope' }, board: 'Brd00001' };
    setActiveDoc(s, 'a');
    expect(s.keep).toEqual({ C: { acc: '#2DD4BF' }, FONT: { h: 'Manrope' }, board: 'Brd00001' });
    setActiveDoc(s, 'b');
    expect(s.activeSlug).toBe('b');
    expect(s.keep).toEqual({ board: 'Brd00001' });
  });

  it('first open_doc of a session (no active document yet) also starts without a palette', () => {
    const s = new Sessions().create();
    s.keep = { C: { acc: '#000000' } };
    setActiveDoc(s, 'a');
    expect(s.keep).toEqual({});
  });
});
