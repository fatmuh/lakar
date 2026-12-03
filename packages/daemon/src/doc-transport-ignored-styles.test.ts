// Mode server (`lakar --server`): feedback ignoredStyles dievaluasi pada preview lokal lalu nodeId node baru
// dipetakan ke ID final commit ber-seed lewat refs (spec-ignored-styles-feedback).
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
  it('execute memetakan nodeId preview ke refs final room', async () => {
    const b = backendSeeded();
    const transport = new DocTransport(b.backend);
    const code = [
      "const board=add(null,{type:'board',name:'Home',x:0,y:0,width:390,height:844,screen:'mobile'})",
      "const row=add(board,{type:'frame',name:'Row',layout:'row'})",
      "const box=add(row,{type:'rect',name:'Box',width:20,height:20})",
      "update(box,{gridColumn:{span:2}})",
    ].join(';');
    const r = await transport.call<any>('/execute', { code, description: 'uji grid column' });
    if (!r.ok) expect.unreachable(JSON.stringify(r.error));
    const refs = b.last()!.refs;
    expect(refs.r3).toMatch(/^[A-Za-z0-9]{8}$/);
    expect(r.data.ignoredStyles).toEqual([expect.objectContaining({ nodeId: refs.r3, property: 'gridColumn', reason: 'parent-not-grid' })]);
    expect(r.data.created.map((c: { id: string }) => c.id)).toEqual([refs.r1, refs.r2, refs.r3]);
  });
});
