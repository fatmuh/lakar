import { describe, expect, it } from 'vitest';
import { ID_PATTERN, LakarError, type BoardNode, type LakarDocument } from '@lakar/schema';
import { IdAllocator, PACKAGE, beginTransaction, collectIds, createDocument, parseDocument } from './index.js';

const boardIn = { type: 'board', name: 'Tracer', x: 0, y: 0, width: 390, height: 844, screen: 'mobile' };
const fixedNow = () => new Date('2026-11-17T00:00:00.000Z');

describe('@lakar/core', () => {
  it('exports the package name', () => {
    expect(PACKAGE).toBe('@lakar/core');
  });

  it('createDocument: 1 page, rev 0, valid', () => {
    const doc = createDocument();
    expect(doc.rev).toBe(0);
    expect(doc.pages).toHaveLength(1);
    expect(parseDocument(JSON.parse(JSON.stringify(doc)))).toEqual(doc);
  });

  it('parseDocument: broken →  SCHEMA_INVALID', () => {
    expect(() => parseDocument({ schemaVersion: 1 })).toThrow(LakarError);
    try {
      parseDocument({ nope: true });
    } catch (e) {
      expect((e as LakarError).code).toBe('SCHEMA_INVALID');
    }
  });

  it('IdAllocator: 8 characters, unique, avoids existing IDs', () => {
    const a = new IdAllocator();
    const seen = new Set<string>();
    for (let i = 0; i < 2000; i++) {
      const id = a.next();
      expect(id).toMatch(ID_PATTERN);
      seen.add(id);
    }
    expect(seen.size).toBe(2000);
    // constant random source: the first ID equals an existing one → must differ / fail clearly
    const constant = new IdAllocator(['AAAAAAAA'], () => 0);
    expect(() => constant.next()).toThrow(/unique/);
  });

  it('commit: rev +1, history entry, created is a list (duplicate names kept)', () => {
    const doc = createDocument();
    const before = structuredClone(doc);
    const tx = beginTransaction(doc, { sessionId: 's1', now: fixedNow });
    const b = tx.add(null, boardIn);
    const f = tx.add(b, { type: 'frame', name: 'Content', layout: 'column', gap: 8 });
    tx.add(f, { type: 'text', name: 'Title', content: 'A', size: 32 });
    tx.add(f, { type: 'text', name: 'Title', content: 'B', size: 32 });
    const r = tx.commit('tracer board');
    expect(r.doc.rev).toBe(1);
    expect(r.entry).toEqual({ rev: 1, sessionId: 's1', description: 'tracer board', opsSummary: 'add×4', at: '2026-11-17T00:00:00.000Z' });
    expect(r.created.map((c) => c.path)).toEqual([['Tracer'], ['Tracer', 'Content'], ['Tracer', 'Content',  'Title'], ['Tracer', 'Content',  'Title']]);
    expect(new Set(r.created.map((c) => c.id)).size).toBe(4);
    expect(parseDocument(r.doc)).toEqual(r.doc);
    expect(doc).toEqual(before); // the original document is not mutated
    expect(tx.open).toBe(false);
    expect(() => tx.add(null, boardIn)).toThrow(/is closed/);
  });

  it('new IDs do not collide with IDs in the existing document', () => {
    let doc: LakarDocument = createDocument();
    for (let i = 0; i < 3; i++) {
      const tx = beginTransaction(doc, { sessionId: 's' });
      tx.add(null, boardIn);
      doc = tx.commit('x').doc;
    }
    const ids = collectIds(doc);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('rollback: the original document stays intact', () => {
    const doc = createDocument();
    const before = structuredClone(doc);
    const tx = beginTransaction(doc, { sessionId: 's' });
    tx.add(null, boardIn);
    tx.rollback();
    expect(doc).toEqual(before);
    expect(tx.open).toBe(false);
  });

  it.each([
    ['text on a page', null, { type: 'text', name: 'T', content: 'a', size: 12 }, 'SCHEMA_INVALID'],
    ['x on a flow text', 'BOARD', { type: 'text', name: 'T', content: 'a', size: 12, x: 10 }, 'SCHEMA_INVALID'],
    ['parent does not exist', 'ZZZZZZZZ', { type: 'text', name: 'T', content: 'a', size: 12 }, 'NOT_FOUND'],
    ['board inside a board', 'BOARD', boardIn, 'SCHEMA_INVALID'],
  ])('add refused: %s', (_l, parent, node, code) => {
    const tx = beginTransaction(createDocument(), { sessionId: 's' });
    const b = tx.add(null, boardIn);
    const parentId = parent === 'BOARD' ? b : parent;
    try {
      tx.add(parentId, node);
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(LakarError);
      expect((e as LakarError).code).toBe(code);
    }
  });

  it('createDocument has empty tokens', () => {
    expect(createDocument().tokens).toEqual({});
  });

  it.each([
    ['text', { type: 'text', name: 'T', content: 'a', size: 12 }],
    ['rect', { type: 'rect', name: 'R', width: 10, height: 10 }],
    ['ellipse', { type: 'ellipse', name: 'E', width: 10, height: 10, inner: 0.5 }],
    ['path', { type: 'path', name: 'P', d: 'M0 0L1 1', viewBox: [0, 0, 1, 1] }],
    ['icon', { type: 'icon', name: 'Icon / lucide / house', icon: 'house', lib: 'lucide', size: 16 }],
  ])('add leaf %s: no children, valid, and cannot be a parent', (type, node) => {
    const tx = beginTransaction(createDocument(), { sessionId: 's' });
    const b = tx.add(null, boardIn);
    const f = tx.add(b, { type: 'frame', name: 'F' });
    const leaf = tx.add(f, node);
    try {
      tx.add(leaf, { type: 'rect', name: 'Child' });
      expect.unreachable();
    } catch (e) {
      expect((e as LakarError).code).toBe('SCHEMA_INVALID');
      expect((e as LakarError).message).toContain(type);
    }
    const r = tx.commit('daun');
    const stored = ((r.doc.pages[0]!.children[0] as BoardNode).children[0] as { children: Record<string, unknown>[] }).children[0]!;
    expect(stored).toEqual({ ...node, id: leaf });
    expect('children' in stored).toBe(false);
    expect(parseDocument(r.doc)).toEqual(r.doc);
  });

  it('commit with an unknown token → TOKEN_UNKNOWN, transaction closed, original document intact', () => {
    const doc = createDocument();
    const before = structuredClone(doc);
    const tx = beginTransaction(doc, { sessionId: 's' });
    const b = tx.add(null, boardIn);
    tx.add(b, { type: 'text', name: 'T', content: 'a', size: 12, color: { $token: 'colors.text-primary' } });
    try {
      tx.commit('token');
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(LakarError);
      expect((e as LakarError).code).toBe('TOKEN_UNKNOWN');
      expect((e as LakarError).message).toContain('colors.text-primary');
    }
    expect(tx.open).toBe(false);
    expect(doc).toEqual(before);
  });

  it('commit with a token of the wrong type → SCHEMA_INVALID, transaction closed, original document intact', () => {
    const doc = { ...createDocument(), tokens: { 'spacing.2': { type: 'spacing' as const, value: 16 } } };
    const before = structuredClone(doc);
    const tx = beginTransaction(doc, { sessionId: 's' });
    const b = tx.add(null, boardIn);
    tx.add(b, { type: 'text', name: 'T', content: 'a', size: 12, color: { $token: 'spacing.2' } });
    try {
      tx.commit('token');
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(LakarError);
      expect((e as LakarError).code).toBe('SCHEMA_INVALID');
      expect((e as LakarError).message).toContain('spacing.2');
    }
    expect(tx.open).toBe(false);
    expect(doc).toEqual(before);
  });

  it('commit with a defined token: the ref is stored as is', () => {
    const doc = { ...createDocument(), tokens: { 'colors.text-primary': { type: 'color' as const, value: '#1A1A1A' } } };
    const tx = beginTransaction(doc, { sessionId: 's' });
    const b = tx.add(null, boardIn);
    tx.add(b, { type: 'text', name: 'T', content: 'a', size: 12, color: { $token: 'colors.text-primary' } });
    const r = tx.commit('token');
    expect((r.doc.pages[0]!.children[0] as BoardNode).children[0]).toMatchObject({ color: { $token: 'colors.text-primary' } });
  });
});
