import { describe, expect, it } from 'vitest';
import { CODE_PROTOTYPE_HTML_MAX, CODE_PROTOTYPES_MAX, LakarError, type DocOp, type LakarDocument } from '@lakar/schema';
import { applyOps, createDocument, transact } from './index.js';

const META = { sessionId: 's', description: 'd' };
const run = (doc: LakarDocument, ops: DocOp[]) => transact(doc, META, (tx) => applyOps(tx, ops));
const codeOf = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return (e as LakarError).code;
  }
  return undefined;
};
const base = () => createDocument();
const proto = (doc: LakarDocument, over: Record<string, unknown> = {}) => ({ id: 'Proto001', pageId: doc.pages[0]!.id, name: 'P', x: 0, y: 0, width: 1440, height: 800, html: '<p>a</p>', ...over });

describe('code prototype (v21)', () => {
  it('add, patch, remove: every inverse restores the original document', async () => {
    const d0 = base();
    const a = await run(d0, [{ op: 'addCodePrototype', prototype: proto(d0) }]);
    expect(a.doc.codePrototypes).toHaveLength(1);
    expect((await run(a.doc, a.inverse)).doc.codePrototypes).toBeUndefined();

    const b = await run(a.doc, [{ op: 'updateCodePrototype', id: 'Proto001', patch: { x: 40, sourceId: 'Board001' } }]);
    expect(b.doc.codePrototypes![0]).toMatchObject({ x: 40, sourceId: 'Board001', html: '<p>a</p>' });
    // The inverse only carries changed keys: moving does not overwrite the HTML.
    expect(b.inverse).toEqual([{ op: 'updateCodePrototype', id: 'Proto001', patch: { x: 0, sourceId: null } }]);
    expect((await run(b.doc, b.inverse)).doc.codePrototypes).toEqual(a.doc.codePrototypes);

    const c = await run(b.doc, [{ op: 'removeCodePrototype', id: 'Proto001' }]);
    expect('codePrototypes' in c.doc).toBe(false);
    expect((await run(c.doc, c.inverse)).doc.codePrototypes).toEqual(b.doc.codePrototypes);
  });

  it('running app (v23): changing url can be undone; html and url never together', async () => {
    const d0 = base();
    const { html: _, ...app } = { ...proto(d0), url: 'http://localhost:3000/' };
    const a = await run(d0, [{ op: 'addCodePrototype', prototype: app }]);
    const b = await run(a.doc, [{ op: 'updateCodePrototype', id: 'Proto001', patch: { url: 'http://localhost:4000/' } }]);
    expect(b.inverse).toEqual([{ op: 'updateCodePrototype', id: 'Proto001', patch: { url: 'http://localhost:3000/' } }]);
    expect((await run(b.doc, b.inverse)).doc.codePrototypes).toEqual(a.doc.codePrototypes);
    expect(await codeOf(run(a.doc, [{ op: 'updateCodePrototype', id: 'Proto001', patch: { html: '<p>' } }]))).toBe('SCHEMA_INVALID');
    // Switch kinds through null, and back through the inverse.
    const c = await run(a.doc, [{ op: 'updateCodePrototype', id: 'Proto001', patch: { url: null, html: '<p>' } }]);
    expect((await run(c.doc, c.inverse)).doc.codePrototypes).toEqual(a.doc.codePrototypes);
  });

  it('removing a page removes its prototypes; undo restores the page, then the prototypes', async () => {
    const d0 = base();
    const two = await run(d0, [{ op: 'insertPage', page: { id: 'PageTwo1', name: 'Two', children: [] } }]);
    const d = await run(two.doc, [
      { op: 'addCodePrototype', prototype: proto(d0) },
      { op: 'addCodePrototype', prototype: proto(d0, { id: 'Proto002', pageId: 'PageTwo1' }) },
    ]);
    const gone = await run(d.doc, [{ op: 'removePage', id: 'PageTwo1' }]);
    expect(gone.doc.codePrototypes!.map((p) => p.id)).toEqual(['Proto001']);
    const back = await run(gone.doc, gone.inverse);
    expect(back.doc.pages.map((p) => p.id)).toContain('PageTwo1');
    expect(back.doc.codePrototypes!.map((p) => p.id)).toEqual(['Proto001', 'Proto002']);
  });

  it('bad input is refused without changing the document', async () => {
    const d0 = base();
    const { doc } = await run(d0, [{ op: 'addCodePrototype', prototype: proto(d0) }]);
    expect(await codeOf(run(doc, [{ op: 'addCodePrototype', prototype: proto(d0) }]))).toBe('CONFLICT');
    expect(await codeOf(run(doc, [{ op: 'addCodePrototype', prototype: proto(d0, { id: 'Proto002', pageId: 'Zzzzzzzz' }) }]))).toBe('SCHEMA_INVALID');
    expect(await codeOf(run(doc, [{ op: 'updateCodePrototype', id: 'Zzzzzzzz', patch: { x: 1 } }]))).toBe('NOT_FOUND');
    expect(await codeOf(run(doc, [{ op: 'updateCodePrototype', id: 'Proto001', patch: { pageId: 'Zzzzzzzz' } }]))).toBe('SCHEMA_INVALID');
    expect(await codeOf(run(doc, [{ op: 'updateCodePrototype', id: 'Proto001', patch: { html: 'x'.repeat(CODE_PROTOTYPE_HTML_MAX + 1) } }]))).toBe('SCHEMA_INVALID');
    // The limit is counted in UTF-8 bytes, not characters.
    expect(await codeOf(run(doc, [{ op: 'updateCodePrototype', id: 'Proto001', patch: { html: '漢'.repeat(CODE_PROTOTYPE_HTML_MAX / 2) } }]))).toBe('SCHEMA_INVALID');
    const many = Array.from({ length: CODE_PROTOTYPES_MAX }, (_, i): DocOp => ({ op: 'addCodePrototype', prototype: proto(d0, { id: `Many${String(i).padStart(4, '0')}` }) }));
    expect(await codeOf(run(doc, many))).toBe('SCHEMA_INVALID');
  });
});
