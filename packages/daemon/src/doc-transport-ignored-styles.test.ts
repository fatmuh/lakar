// Server mode (`lakar --server`): ignoredStyles feedback is evaluated on the local preview, then the new node nodeId
// is mapped to the final seeded commit ID through refs (spec-ignored-styles-feedback).
import { describe, expect, it } from 'vitest';
import { applyOps, createDocument, transact } from '@lakar/core';
import { seededRandom, type LakarDocument } from '@lakar/schema';
import { DocTransport, type DocCommitOutcome, type DocTransportBackend } from './doc-transport.js';

function backendSeeded() {
  let doc: LakarDocument = createDocument(seededRandom('doc'));
  let last: DocCommitOutcome | undefined;
  const backend: DocTransportBackend = {
    doc: () => doc,
    slug: () => 'room-test',
    async commit(build) {
      const payload = await build(doc);
      if (!payload) return { doc, inverse: [], created: [], refs: {} };
      const committed = await transact(doc, { sessionId: 'room', description: payload.description, random: seededRandom('commit-seed') }, (tx) => applyOps(tx, payload.ops));
      doc = committed.doc;
      last = { doc: committed.doc, inverse: committed.inverse, created: committed.created, refs: committed.value.refs };
      return last;
    },
  };
  return { backend, last: () => last };
}

describe('DocTransport ignoredStyles', () => {
  it('execute maps preview nodeId to the final room refs', async () => {
    const b = backendSeeded();
    const transport = new DocTransport(b.backend);
    const code = [
      "const board=add(null,{type:'board',name:'Home',x:0,y:0,width:390,height:844,screen:'mobile'})",
      "const row=add(board,{type:'frame',name:'Row',layout:'row'})",
      "const box=add(row,{type:'rect',name:'Box',width:20,height:20})",
      "update(box,{gridColumn:{span:2}})",
    ].join(';');
    const r = await transport.call<any>('/execute', { code, description: 'test grid column' });
    if (!r.ok) expect.unreachable(JSON.stringify(r.error));
    const refs = b.last()!.refs;
    expect(refs.r3).toMatch(/^[A-Za-z0-9]{8}$/);
    expect(r.data.ignoredStyles).toEqual([expect.objectContaining({ nodeId: refs.r3, property: 'gridColumn', reason: 'parent-not-grid' })]);
    expect(r.data.created.map((c: { id: string }) => c.id)).toEqual([refs.r1, refs.r2, refs.r3]);
  });
});


describe('DocTransport free roots', () => {
  it('inspect a v20 free node and its descendants (list_boards parity)', async () => {
    const b = backendSeeded();
    const transport = new DocTransport(b.backend);
    const e = await transport.call<{ created: { id: string }[] }>('/execute', {
      code: `const fr=add(null,{type:'frame',name:'Free Frame',position:'absolute',x:1500,y:0,width:200,height:150}); add(fr,{type:'rect',name:'Inside',position:'absolute',x:10,y:10,width:50,height:40})`,
      description: 'free node for inspect',
    });
    if (!e.ok) expect.unreachable(JSON.stringify(e.error));
    const [freeId, childId] = e.data.created.map((c) => c.id);
    const boards = await transport.call<{ freeNodes?: { id: string }[] }>('/boards', {});
    expect(boards.ok && boards.data.freeNodes?.some((x) => x.id === freeId)).toBe(true);
    for (const id of [freeId, childId]) {
      const r = await transport.call<{ boardId: string; node: { id: string } }>('/inspect', { id, depth: 2 });
      expect(r.ok, `${id}: ${!r.ok && JSON.stringify(r.error)}`).toBe(true);
      if (r.ok) {
        expect(r.data.boardId).toBe(freeId);
        expect(r.data.node.id).toBe(id);
      }
    }
  });
});
