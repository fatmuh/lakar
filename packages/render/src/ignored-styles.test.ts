// Pure ignoredStyles rules (spec-ignored-styles-feedback): containers, grid items, parent none, wrapped text,
// icon fill, dedup, and missing nodes. No Chromium.
import { describe, expect, it } from 'vitest';
import { SCHEMA_VERSION, resolveDocument, type LakarDocument, type ResolvedDocument } from '@lakar/schema';
import { ignoredStylesForUpdates, type UpdatePatchLike } from './ignored-styles.js';

type Child = Record<string, unknown> & { id: string; type: string; name: string; children?: Child[] };

function docWith(children: Child[]): ResolvedDocument {
  const doc = {
    schemaVersion: SCHEMA_VERSION,
    id: 'Doc00001',
    rev: 0,
    tokens: {},
    pages: [
      {
        id: 'Page0001',
        name: 'Page 1',
        children: [{ type: 'board', id: 'Board001', name: 'Home', x: 0, y: 0, width: 390, height: 844, screen: 'mobile', children }],
      },
    ],
  } as unknown as LakarDocument;
  return resolveDocument(doc);
}

const frame = (id: string, layout: string, children: Child[] = [], extra: Record<string, unknown> = {}): Child => ({ type: 'frame', id, name: id, layout, children, ...extra });
const rect = (id: string, extra: Record<string, unknown> = {}): Child => ({ type: 'rect', id, name: id, width: 20, height: 20, ...extra });
const text = (id: string, extra: Record<string, unknown> = {}): Child => ({ type: 'text', id, name: id, content: 'Hello', size: 16, ...extra });
const icon = (id: string, lib: 'lucide' | 'simple-icons', extra: Record<string, unknown> = {}): Child => ({ type: 'icon', id, name: id, lib, icon: lib === 'lucide' ? 'house' : 'github', size: 20, ...extra });

const evaluate = (children: Child[], updates: UpdatePatchLike[]) => ignoredStylesForUpdates(docWith(children), updates);
const compact = (list: ReturnType<typeof ignoredStylesForUpdates>) => list.map((i) => [i.nodeId, i.property, i.reason]);

describe('ignoredStylesForUpdates', () => {
  it('a grid template on a non-grid frame is reported; on a grid layout it is not', () => {
    const f = frame('Frame001', 'row');
    const g = frame('Frame002', 'grid');
    const out = evaluate([f, g], [
      { id: f.id, patch: { gridTemplateColumns: [100, { fr: 1 }] } },
      { id: g.id, patch: { gridTemplateColumns: [100, { fr: 1 }] } },
    ]);
    expect(compact(out)).toEqual([[f.id, 'gridTemplateColumns', 'container-not-grid']]);
    expect(out[0]!.hint).toBe('gridTemplateColumns ignored: frame layout is "row"; grid templates only apply when layout is "grid"');
  });

  it('gap/align/justify on a layout none frame are reported; padding stays effective', () => {
    const f = frame('Frame001', 'none');
    const out = evaluate([f], [{ id: f.id, patch: { gap: 12, columnGap: 8, rowGap: 8, align: 'center', justify: 'end', padding: 16 } }]);
    expect(compact(out)).toEqual([
      [f.id, 'gap', 'container-layout-none'],
      [f.id, 'columnGap', 'container-layout-none'],
      [f.id, 'rowGap', 'container-layout-none'],
      [f.id, 'align', 'container-layout-none'],
      [f.id, 'justify', 'container-layout-none'],
    ]);
    expect(out[0]!.hint).toContain('frame layout is "none"');
  });

  it('wrap only applies to flex row/column; a negative grid gap is reported, a positive one is not', () => {
    const g = frame('Frame001', 'grid');
    const r = frame('Frame002', 'row');
    const out = evaluate([g, r], [
      { id: g.id, patch: { wrap: true, gap: -8 } },
      { id: r.id, patch: { wrap: true, gap: -8 } },
    ]);
    expect(compact(out)).toEqual([
      [g.id, 'wrap', 'container-not-flex'],
      [g.id, 'gap', 'negative-gap-grid'],
    ]);
  });

  it('gridColumn/gridRow: parent non-grid → parent-not-grid; absolute item → absolute-item', () => {
    const row = frame('Frame001', 'row', [rect('Rect0001')]);
    const grid = frame('Frame002', 'grid', [rect('Rect0002', { position: 'absolute', x: 4, y: 4 }), rect('Rect0003')]);
    const out = evaluate([row, grid], [
      { id: 'Rect0001', patch: { gridColumn: { span: 2 } } },
      { id: 'Rect0002', patch: { gridRow: { start: 2 } } },
      { id: 'Rect0003', patch: { gridColumn: { start: 1 } } },
    ]);
    expect(compact(out)).toEqual([
      ['Rect0001', 'gridColumn', 'parent-not-grid'],
      ['Rect0002', 'gridRow', 'absolute-item'],
    ]);
    expect(out[0]!.hint).toContain('parent layout is "row"');
  });

  it('children of a layout none frame are treated as absolute even without a stored position; updating position has no effect either', () => {
    const f = frame('Frame001', 'none', [rect('Rect0001')]);
    const out = evaluate([f], [
      { id: 'Rect0001', patch: { gridColumn: { span: 2 }, position: 'absolute' } },
    ]);
    expect(compact(out)).toEqual([
      ['Rect0001', 'gridColumn', 'absolute-item'],
      ['Rect0001', 'position', 'parent-always-absolute'],
    ]);
    expect(out[1]!.hint).toBe('position ignored: children of a frame with layout "none" are always positioned absolutely');
  });

  it('position in a flex parent still matters (in/out of flow), not reported', () => {
    const f = frame('Frame001', 'row', [rect('Rect0001')]);
    expect(evaluate([f], [{ id: 'Rect0001', patch: { position: 'absolute', x: 4, y: 4 } }])).toEqual([]);
  });

  it('height of wrapped text is content-driven; fixed wrap is not reported', () => {
    const wrapDefault = text('Text0001', { width: 120 });
    const wrapFixed = text('Text0002', { width: 120, wrap: 'fixed', height: 40 });
    const out = evaluate([frame('Frame001', 'column', [wrapDefault, wrapFixed])], [
      { id: 'Text0001', patch: { height: 80 } },
      { id: 'Text0002', patch: { height: 90 } },
    ]);
    expect(compact(out)).toEqual([['Text0001', 'height', 'text-wrap-height']]);
    expect(out[0]!.hint).toContain('wrapping text height is content-driven');
  });

  it('strokeWidth/filled on simple-icons reported; lucide not', () => {
    const simple = icon('Icon0001', 'simple-icons');
    const lucide = icon('Icon0002', 'lucide');
    const out = evaluate([frame('Frame001', 'row', [simple, lucide])], [
      { id: simple.id, patch: { strokeWidth: 3, filled: true } },
      { id: lucide.id, patch: { strokeWidth: 3, filled: true } },
    ]);
    expect(compact(out)).toEqual([
      [simple.id, 'strokeWidth', 'simple-icon-fill'],
      [simple.id, 'filled', 'simple-icon-fill'],
    ]);
  });

  it('repeated updates are collapsed per node+property; effective properties and missing nodes are skipped', () => {
    const row = frame('Frame001', 'row', [rect('Rect0001')]);
    const out = evaluate([row], [
      { id: 'Rect0001', patch: { gridColumn: { span: 2 }, width: 40 } },
      { id: 'Rect0001', patch: { gridColumn: { span: 3 } } },
      { id: 'Gone0001', patch: { gridColumn: { span: 2 } } },
    ]);
    expect(compact(out)).toEqual([['Rect0001', 'gridColumn', 'parent-not-grid']]);
  });
});
