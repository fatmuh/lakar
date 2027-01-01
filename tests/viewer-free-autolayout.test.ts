// Shift+A / Group pada node bebas di kanvas (v20, paritas Figma): op rencana viewer diterapkan core sungguhan —
// frame pembungkus jadi node bebas halaman, anggota pindah ke dalamnya (flow untuk auto layout).
import { describe, expect, it } from 'vitest';
import { applyOps, createDocument, transact } from '../packages/core/src/index.ts';
import type { GeoNode } from '../packages/viewer/src/gesture.ts';
import { planAction } from '../packages/viewer/src/editActions.ts';

async function docWithFree() {
  const r = await transact(createDocument(), { sessionId: 't', description: 'base' }, (tx) => {
    tx.add(null, { type: 'board', name: 'Desktop', x: 0, y: 0, width: 400, height: 300, screen: 'landing' });
    tx.add(null, { type: 'rect', name: 'A', position: 'absolute', x: 600, y: 100, width: 40, height: 40 });
    tx.add(null, { type: 'rect', name: 'B', position: 'absolute', x: 660, y: 100, width: 40, height: 40 });
  });
  return r.doc;
}

/** Geometri halaman setara viewer (kotak = x/y/ukuran tersimpan; node bebas tanpa parent). */
const sceneOf = (doc: Awaited<ReturnType<typeof docWithFree>>): GeoNode[] =>
  (doc.pages[0]!.children as unknown as { id: string; type: string; name: string; x: number; y: number; width: number; height: number }[]).map((n) => ({
    id: n.id,
    type: n.type,
    name: n.name,
    box: { x: n.x, y: n.y, w: n.width, h: typeof n.height === 'number' ? n.height : 0 },
    parentId: undefined,
    absolute: true,
    x: n.x,
    y: n.y,
    layout: n.type === 'board' ? 'column' : undefined,
    children: [],
  }));

describe('auto layout / group node bebas lewat core', () => {
  it('Shift+A dua rect bebas → satu frame auto layout bebas di halaman berisi keduanya (flow, gap 20)', async () => {
    const doc = await docWithFree();
    const page = doc.pages[0]!;
    const [, a, b] = page.children as unknown as { id: string }[];
    const plan = planAction('auto-layout', sceneOf(doc), [a!.id, b!.id], page.id);
    if (!plan || !('ops' in plan)) throw new Error('tanpa plan');
    const r = await transact(doc, { sessionId: 'v', description: plan.label }, (tx) => applyOps(tx, plan.ops));
    const kids = r.doc.pages[0]!.children as unknown as Record<string, unknown>[];
    expect(kids.map((k) => k.type)).toEqual(['board', 'frame']);
    expect(kids[1]).toMatchObject({ name: 'Auto layout', layout: 'row', gap: 20, position: 'absolute', x: 600, y: 100 });
    const inner = kids[1]!.children as Record<string, unknown>[];
    expect(inner.map((c) => c.id)).toEqual([a!.id, b!.id]);
    for (const c of inner) {
      expect(c.position).toBeUndefined();
      expect(c.x).toBeUndefined();
    }
  });

  it('Group dua rect bebas → frame bebas berukuran union, anak absolut relatif frame', async () => {
    const doc = await docWithFree();
    const page = doc.pages[0]!;
    const [, a, b] = page.children as unknown as { id: string }[];
    const plan = planAction('group', sceneOf(doc), [a!.id, b!.id], page.id);
    if (!plan || !('ops' in plan)) throw new Error('tanpa plan');
    const r = await transact(doc, { sessionId: 'v', description: plan.label }, (tx) => applyOps(tx, plan.ops));
    const g = (r.doc.pages[0]!.children as unknown as Record<string, unknown>[])[1]!;
    expect(g).toMatchObject({ type: 'frame', name: 'Group', position: 'absolute', x: 600, y: 100, width: 100, height: 40 });
    expect((g.children as Record<string, unknown>[]).map((c) => [c.x, c.y])).toEqual([
      [0, 0],
      [60, 0],
    ]);
  });
});
