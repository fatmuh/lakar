// Latar kanvas halaman (v20 `page.background`, seksi Page panel Design tanpa seleksi, paritas Figma): op
// `setPageBackground` menyimpan/menghapus warna, validasi hex, invers mengembalikan nilai lama, dan lolos skema.
import { describe, expect, it } from 'vitest';
import { applyOps, createDocument, transact } from '../packages/core/src/index.ts';
import { LakarDocument } from '../packages/schema/src/index.ts';

describe('setPageBackground', () => {
  it('set → simpan hex; invers mengembalikan null; null menghapus field', async () => {
    const doc = createDocument();
    const id = doc.pages[0]!.id;
    const r = await transact(doc, { sessionId: 't', description: 'bg' }, (tx) => applyOps(tx, [{ op: 'setPageBackground', id, background: '#1E1E1E' }]));
    expect((r.doc.pages[0] as { background?: string }).background).toBe('#1E1E1E');
    expect(r.inverse).toEqual([{ op: 'setPageBackground', id, background: null }]);
    expect(LakarDocument.safeParse(r.doc).success).toBe(true);
    const back = await transact(r.doc, { sessionId: 't', description: 'undo' }, (tx) => applyOps(tx, r.inverse!));
    expect('background' in back.doc.pages[0]!).toBe(false);
  });

  it('nilai bukan hex ditolak; nilai sama = tanpa invers', async () => {
    const doc = createDocument();
    const id = doc.pages[0]!.id;
    await expect(transact(doc, { sessionId: 't', description: 'bg' }, (tx) => applyOps(tx, [{ op: 'setPageBackground', id, background: 'red' }]))).rejects.toThrow(/hex/);
    const same = await transact(doc, { sessionId: 't', description: 'bg' }, (tx) => applyOps(tx, [{ op: 'setPageBackground', id, background: null }]));
    expect(same.inverse ?? []).toEqual([]);
  });
});
