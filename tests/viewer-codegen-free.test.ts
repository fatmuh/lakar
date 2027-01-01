// Kode sisip node bebas viewer (v20, paritas Figma): shape/teks/gambar di kanvas kosong → anak halaman absolute
// di koordinat halaman, dijalankan lewat exec + core sungguhan (bukan hanya bentuk string).
import { describe, expect, it } from 'vitest';
import { createDocument, transact } from '../packages/core/src/index.ts';
import { runSnippet } from '../packages/exec/src/index.ts';
import { IconCatalog } from '../packages/icons/src/index.ts';
import { canvasInsertTarget, insertFreeAt } from '../packages/viewer/src/codegen.ts';

const icons = IconCatalog.load();
const ASSET = 'a'.repeat(64);

async function baseDoc() {
  const r = await transact(createDocument(), { sessionId: 't', description: 'base' }, (tx) => {
    tx.add(null, { type: 'board', name: 'Desktop', x: 0, y: 0, width: 1440, height: 900, screen: 'landing' });
  });
  return r.doc;
}

async function run(doc: Awaited<ReturnType<typeof baseDoc>>, code: string) {
  return transact(doc, { sessionId: 'lakar-viewer', description: 'x' }, async (tx) => {
    const out = await runSnippet(code, tx, { timeoutMs: 2000, memoryBytes: 32 * 1024 * 1024, keep: {}, icons });
    if (!out.ok) throw out.error;
    return out;
  });
}

const rootOf = (doc: { pages: readonly { children: readonly unknown[] }[] }, id: string) => doc.pages[0]!.children.find((n) => (n as { id: string }).id === id) as Record<string, unknown> | undefined;

describe('insertFreeAt (node bebas di halaman)', () => {
  it('Rectangle drag di kanvas kosong → rect anak halaman, absolute di (x, y) halaman, seukuran drag', async () => {
    const doc = await baseDoc();
    const pageId = doc.pages[0]!.id;
    const { code, description } = insertFreeAt('rect', 1600.4, -40.6, pageId, {}, { width: 120.2, height: 80 });
    expect(description).toBe('Insert rectangle on canvas');
    const r = await run(doc, code);
    const id = r.created[0]!.id;
    expect(rootOf(r.doc, id)).toMatchObject({ type: 'rect', position: 'absolute', x: 1600, y: -41, width: 120, height: 80 });
    // Board lama tetap ada dan tidak menerima anak baru.
    expect((r.doc.pages[0]!.children[0] as { children: unknown[] }).children).toHaveLength(0);
  });

  it('tanpa pageId → halaman pertama; Text = lebar dari drag tanpa tinggi; gambar membawa fill image', async () => {
    const doc = await baseDoc();
    const t = await run(doc, insertFreeAt('text', 10, 1000, undefined, {}, { width: 200, height: 40 }).code);
    const text = rootOf(t.doc, t.created[0]!.id)!;
    expect(text).toMatchObject({ type: 'text', position: 'absolute', x: 10, y: 1000, width: 200 });
    expect(text.height).toBeUndefined();
    const im = await run(doc, insertFreeAt('image', 2000, 0, undefined, { image: { assetId: ASSET, width: 800, height: 600 } }, undefined, 'Photo').code);
    expect(rootOf(im.doc, im.created[0]!.id)).toMatchObject({ type: 'rect', name: 'Photo', position: 'absolute', x: 2000, y: 0, fills: [{ type: 'image', assetId: ASSET }] });
  });

  it('canvasInsertTarget di luar board → target halaman (tanpa board) untuk semua tipe', () => {
    const boards = [{ id: 'B1', name: 'Desktop', x: 0, y: 0, width: 400 }];
    expect(canvasInsertTarget('ellipse', { x: 900, y: 10, size: { width: 30, height: 30 } }, boards, { id: 'P1' })).toEqual({ kind: 'ellipse', x: 900, y: 10, pageId: 'P1', size: { width: 30, height: 30 } });
  });
});
