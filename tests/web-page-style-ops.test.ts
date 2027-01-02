// Design panel edits for v26 styles, run through the real core: every op passes the schema check, and undo brings
// the file back exactly.
import { expect, it } from 'vitest';
import type { DocOp, LakarDocument } from '../packages/schema/src/index.ts';
import { applyOps, createDocument, transact } from '../packages/core/src/index.ts';
import { convertFill, setStrokeStyle, type DesignTarget, type FillLike, type Raw } from '../packages/viewer/src/designModel.ts';
import { addFilter, addTextFill, CLIP_PRESETS, editFilter, editMask, editPlacement, editTransform, FILTER_TYPES, MASK_START, removeFilter, setHighlight, TRANSFORM_START } from '../packages/viewer/src/visualModel.ts';

const run = (doc: LakarDocument, ops: DocOp[]) => transact(doc, { sessionId: 'lakar-viewer', description: 'ops' }, (tx) => applyOps(tx, ops));
const faces = [{ assetId: 'a'.repeat(64), format: 'woff2' as const, weight: [200, 800] as [number, number], style: 'normal' as const }];

async function fixture() {
  const { doc } = await run(createDocument(), [
    { op: 'setFonts', fonts: { 'Site Sans': { license: 'check', source: 'example.com', faces } } },
    { op: 'add', parentId: null, ref: 'b', node: { type: 'board', name: 'Board', x: 0, y: 0, width: 400, height: 300, screen: 'landing' } },
    { op: 'add', parentId: '@b', node: { type: 'rect', name: 'Box', width: 100, height: 40, fills: [{ type: 'solid', color: '#2563EB' }], stroke: { color: '#111111', width: 1, align: 'inside' } } },
    { op: 'add', parentId: '@b', node: { type: 'text', name: 'Title', content: 'Hello world', size: 20, family: 'Site Sans', weight: 510 } },
  ] as DocOp[]);
  return doc;
}
const layer = (doc: LakarDocument, name: string): Raw => (doc.pages[0]!.children[0] as unknown as { children: Raw[] }).children.find((n) => n.name === name)!;
const target = (doc: LakarDocument, name: string): DesignTarget => {
  const n = layer(doc, name);
  return { id: n.id as string, type: n.type as string, name, stored: n, resolved: n, parentLayout: 'none' } as DesignTarget;
};

/** Applies each edit on top of the last one; undoing each must give back exactly what was there before. */
async function steps(name: string, edits: ((t: DesignTarget) => DocOp[])[]): Promise<Raw> {
  let doc = await fixture();
  for (const [i, edit] of edits.entries()) {
    const ops = edit(target(doc, name));
    expect(ops.length, `edit ${i} writes something`).toBeGreaterThan(0);
    const next = await run(doc, ops);
    const back = await run(next.doc, next.inverse);
    expect({ pages: back.doc.pages, fonts: back.doc.fonts }, `undo of edit ${i}`).toEqual({ pages: doc.pages, fonts: doc.fonts });
    doc = next.doc;
  }
  return layer(doc, name);
}
const set = (patch: Raw) => (t: DesignTarget): DocOp[] => [{ op: 'update', id: t.id, patch } as DocOp];

it('filters of every kind can be added, changed and removed', async () => {
  const kinds = FILTER_TYPES.slice(0, 8);
  const box = await steps('Box', [
    ...kinds.map((k) => (t: DesignTarget) => addFilter([t], 'filters', k)),
    (t) => editFilter([t], 'filters', 0, { type: 'dropShadow' }),
    (t) => editFilter([t], 'filters', 1, { type: 'blur' }),
    (t) => removeFilter([t], 'filters', 2),
    (t) => addFilter([t], 'backdropFilters', 'blur'),
    (t) => removeFilter([t], 'backdropFilters', 0),
  ]);
  expect((box.filters as Raw[]).map((f) => f.type)).toEqual(['dropShadow', 'blur', ...kinds.slice(3)]);
  expect(box).not.toHaveProperty('backdropFilters');
});

it('mask, clip shape, transform and line style', async () => {
  const box = await steps('Box', [
    set({ mask: MASK_START }),
    (t) => editMask([t], (l) => ({ ...l, angle: 90 })),
    ...Object.values(CLIP_PRESETS).map((p) => set({ clipPath: p.value })),
    set({ transform: TRANSFORM_START }),
    (t) => editTransform([t], { skewX: 10 }),
    (t) => setStrokeStyle([t], 'dashed'),
    (t) => setStrokeStyle([t], 'solid'),
    set({ mask: null, clipPath: null, transform: null }),
  ]);
  for (const key of ['mask', 'clipPath', 'transform']) expect(box).not.toHaveProperty(key);
});

it('fill kind, position, size and repeat', async () => {
  const first = (t: DesignTarget) => (t.stored.fills as FillLike[])[0]!;
  const fill = (edit: (f: FillLike) => FillLike) => (t: DesignTarget) => set({ fills: [edit(first(t))] })(t);
  const box = await steps('Box', [
    ...(['linear', 'radial'] as const).map((k) => fill((f) => convertFill(f, f, k)!)),
    fill((f) => ({ ...f, repeating: true, space: 'oklch' })),
    fill((f) => editPlacement(f, { size: [0, 24] })),
    fill((f) => editPlacement(f, { position: [1, { pct: 0.5 }] })),
    fill((f) => editPlacement(f, { repeat: 'x' })),
  ]);
  expect(first({ stored: box } as unknown as DesignTarget)).toMatchObject({ type: 'radial', repeating: true, space: 'oklch', placement: { repeat: 'x' } });
});

it('gradient text, highlight, max lines and line breaks', async () => {
  const title = await steps('Title', [
    (t) => addTextFill([t]),
    (t) => setHighlight([t], '#FEF08A'),
    (t) => setHighlight([t], null),
    set({ maxLines: 2, wrapStyle: 'balance' }),
    set({ maxLines: null, wrapStyle: null, fills: null }),
  ]);
  expect(title).toMatchObject({ weight: 510 });
  expect(title).not.toHaveProperty('fills');
});

it('a font removed from the file comes back on undo, and its texts keep their settings', async () => {
  const doc = await fixture();
  const gone = await run(doc, [{ op: 'setFonts', fonts: { 'Site Sans': null } }]);
  expect(gone.doc.fonts?.['Site Sans']).toBeUndefined();
  expect(layer(gone.doc, 'Title')).toMatchObject({ family: 'Site Sans', weight: 510 });
  expect((await run(gone.doc, gone.inverse)).doc.fonts).toEqual(doc.fonts);
});
