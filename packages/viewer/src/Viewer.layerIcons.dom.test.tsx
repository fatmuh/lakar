// Layers panel: icon per node type, semantic tag chip, and section rows (spec-layer-type-icons).
// The tree renders from the resolved document; a document with a missing master falls back to the stored tree
// (resolve SCHEMA_INVALID) and the instance shows `instance-missing`.
import { waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { SCHEMA_VERSION, type LakarDocument } from '@lakar/schema';
import { dom, renderUi } from './test/dom';
import { SLUG } from './test/fixtures';
import { Viewer } from './Viewer';

const layer = (id: string) => document.querySelector<HTMLElement>(`[data-layer="${id}"]`);
const iconOf = (id: string) => layer(id)?.querySelector('svg[data-icon]')?.getAttribute('data-icon');
const section = (name: string) => document.querySelector<HTMLElement>(`[data-section="${name}"]`);

type Node = Record<string, unknown>;
const node = (id: string, type: string, extra: Node = {}): Node => ({ id, type, name: extra.name ?? id, ...extra });
const board = (id: string, name: string, extra: Node = {}, children: Node[] = []): Node =>
  node(id, 'board', { name, x: 0, y: 0, width: 400, height: 300, screen: 'landing', ...extra, children });

function doc(children: Node[]): LakarDocument {
  return { schemaVersion: SCHEMA_VERSION, id: 'Doc00001', rev: 1, tokens: {}, pages: [{ id: 'Page0001', name: 'Page', children }] } as unknown as LakarDocument;
}

const imageFill = { type: 'image', assetId: 'a'.repeat(64), fit: 'cover' };

const MASTER = node('Mast0001', 'frame', { name: 'Chip', layout: 'column', component: { props: [], slots: [] }, children: [node('MastTxt1', 'text', { name: 'Label', content: 'x', size: 14 })] });

const TREE = doc([
  board('BdSecA01', 'Hero — Desktop', { section: 'Marketing' }, [
    node('Nav00001', 'frame', { name: 'Nav', layout: 'row', tag: 'nav' }),
    node('Col00001', 'frame', { name: 'Content', layout: 'column' }),
    node('Grd00001', 'frame', { name: 'Grid', layout: 'grid', gridTemplateColumns: [100, 100] }),
    node('Grp00001', 'frame', { name: 'Decor', layout: 'none', children: [node('InGrp001', 'text', { name: 'Inner', content: 'x', size: 14 })] }),
    node('Crd00001', 'frame', { name: 'Card', layout: 'none', fills: [{ type: 'solid', color: '#FFFFFF' }] }),
    node('Ell00001', 'ellipse', { name: 'Glow' }),
    node('Ell00002', 'ellipse', { name: 'Orbit', inner: 0.4 }),
    node('Ell00003', 'ellipse', { name: 'Arc', sweepDeg: 180 }),
    node('Pth00001', 'path', { name: 'Squiggle', d: 'M0 0C0 0 5 10 10 10', viewBox: [0, 0, 10, 10] }),
    node('Pth00002', 'path', { name: 'Divider', d: 'M0 10L10 0', viewBox: [0, 0, 10, 10] }),
    node('Rct00001', 'rect', { name: 'Backdrop' }),
    node('Rct00002', 'rect', { name: 'Photo', fills: [imageFill] }),
    node('Ico00001', 'icon', { name: 'Logo', lib: 'lucide', icon: 'star', size: 16 }),
    node('Txt00001', 'text', { name: 'Pricing', content: 'Pricing', size: 14 }),
    MASTER,
    node('Ins00001', 'instance', { name: 'Chip inst', componentId: 'Mast0001' }),
  ]),
  board('BdSecA02', 'Hero — Mobile', { section: 'Marketing', screen: 'mobile' }),
  board('BdFree01', 'Loose'),
]);

async function openViewer(d: LakarDocument) {
  dom().daemon.on('GET', `/viewer/docs/${SLUG}`, () => ({ doc: d }));
  const view = renderUi(<Viewer slug={SLUG} />);
  await waitFor(() => expect(document.querySelector('[role="tree"]')).not.toBeNull());
  return view;
}

describe('Layers — icon per type (spec-layer-type-icons)', () => {
  it('containers: mobile board/screen, frame per layout, group from properties', async () => {
    await openViewer(TREE);
    expect(iconOf('BdSecA01')).toBe('board');
    expect(iconOf('BdSecA02')).toBe('board-mobile');
    expect(iconOf('Nav00001')).toBe('frame-row');
    expect(iconOf('Col00001')).toBe('frame-column');
    expect(iconOf('Grd00001')).toBe('frame-grid');
    expect(iconOf('Grp00001')).toBe('group');
    expect(iconOf('Crd00001')).toBe('frame');
  });

  it('content and shapes: text/icon/rect/image/ellipse/path', async () => {
    await openViewer(TREE);
    expect(iconOf('Txt00001')).toBe('text');
    expect(iconOf('Ico00001')).toBe('icon');
    expect(iconOf('Rct00001')).toBe('rect');
    expect(iconOf('Rct00002')).toBe('image');
    expect(iconOf('Ell00001')).toBe('ellipse');
    expect(iconOf('Ell00002')).toBe('ellipse-ring');
    expect(iconOf('Ell00003')).toBe('ellipse-arc');
    expect(iconOf('Pth00001')).toBe('path');
    expect(iconOf('Pth00002')).toBe('path-line');
  });

  it('image leaf board: image fill without children → image, including mobile screens; containers stay board', async () => {
    const d = doc([
      board('ImgLeaf1', 'Pasted image', { fills: [imageFill], screen: 'app' }),
      board('ImgLeaf2', 'Pasted mobile', { fills: [imageFill], screen: 'mobile' }),
      board('ImgNest1', 'Image container', { fills: [imageFill] }, [node('RctInImg', 'rect', { name: 'Inside' })]),
      board('Solid001', 'Solid empty', { fills: [{ type: 'solid', color: '#FFFFFF' }] }),
    ]);
    await openViewer(d);
    expect(iconOf('ImgLeaf1')).toBe('image');
    expect(iconOf('ImgLeaf2')).toBe('image');
    expect(iconOf('ImgNest1')).toBe('board');
    expect(iconOf('Solid001')).toBe('board');
  });

  it('breakpoint board with virtual children stays a board even though it inherits the base image fill', async () => {
    const d = doc([
      board('BaseImg1', 'Base image', { width: 1440, fills: [imageFill] }, [node('RctBase1', 'rect', { name: 'Base content' })]),
      board('Bp390001', 'Base image · 390px', { width: 390, screen: 'mobile', breakpoint: { baseId: 'BaseImg1' } }),
    ]);
    await openViewer(d);
    expect(iconOf('BaseImg1')).toBe('board');
    expect(iconOf('Bp390001')).toBe('board-mobile');
  });

  it('components: master = purple component, instance = purple diamond (component class, not missing)', async () => {
    await openViewer(TREE);
    expect(iconOf('Mast0001')).toBe('component');
    expect(iconOf('Ins00001')).toBe('instance');
    expect(layer('Mast0001')?.querySelector('.type-icon.component')).not.toBeNull();
    expect(layer('Ins00001')?.querySelector('.type-icon.component')).not.toBeNull();
    expect(layer('Ins00001')?.querySelector('.type-icon.missing')).toBeNull();
  });

  it('tag chip: a nav-tagged frame shows <nav>; no tag → no chip', async () => {
    await openViewer(TREE);
    expect(layer('Nav00001')?.querySelector('.layer-tag')?.textContent).toBe('<nav>');
    expect(layer('Col00001')?.querySelector('.layer-tag')).toBeNull();
  });
});

describe('Layers — section rows', () => {
  it('boards with a section group under a section row; free boards stay top-level', async () => {
    await openViewer(TREE);
    const sec = section('Marketing');
    expect(sec).not.toBeNull();
    expect(sec?.getAttribute('aria-expanded')).toBe('true');
    expect(sec?.querySelector('svg[data-icon="section"]')).not.toBeNull();
    // Row order: section, two member boards (indent 24px), then the free board (indent 8px).
    expect(layer('BdSecA01')?.style.paddingLeft).toBe('24px');
    expect(layer('BdSecA02')?.style.paddingLeft).toBe('24px');
    expect(layer('BdFree01')?.style.paddingLeft).toBe('8px');
  });

  it('clicking a section row folds its member boards; clicking again opens', async () => {
    const v = await openViewer(TREE);
    const sec = section('Marketing')!;
    await v.user.click(sec);
    await waitFor(() => expect(layer('BdSecA01')).toBeNull());
    expect(layer('BdSecA02')).toBeNull();
    expect(sec.getAttribute('aria-expanded')).toBe('false');
    expect(layer('BdFree01')).not.toBeNull();
    await v.user.click(sec);
    await waitFor(() => expect(layer('BdSecA01')).not.toBeNull());
  });
});

describe('Layers — missing instance master', () => {
  it('componentId tak terselesaikan → ikon instance-missing berkelas --danger', async () => {
    const d = doc([board('Brd00001', 'A', {}, [node('Ins00001', 'instance', { name: 'Legacy', componentId: 'MastXXXX' })])]);
    await openViewer(d);
    // Resolve failed → stored tree: the instance node shows with the dashed diamond glyph.
    await waitFor(() => expect(iconOf('Ins00001')).toBe('instance-missing'));
    expect(layer('Ins00001')?.querySelector('.type-icon.missing')).not.toBeNull();
  });
});
