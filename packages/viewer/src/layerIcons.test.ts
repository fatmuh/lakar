// Rules for picking Layers glyphs (spec-layer-type-icons; design layer-icons.json board 04): icon per type,
// group predicate from properties, line-path detection, and kind/masterExists priority.
import { describe, expect, it } from 'vitest';
import { isGroupFrame, isStraightLineD, layerIconName, type LayerIconNode } from './layerIcons.js';

const n = (type: string, extra: Record<string, unknown> = {}): LayerIconNode => ({ type, ...extra });

describe('layerIconName — containers', () => {
  it('board: screen landing/app → board; mobile → board-mobile', () => {
    expect(layerIconName(n('board', { screen: 'landing' }))).toBe('board');
    expect(layerIconName(n('board', { screen: 'app' }))).toBe('board');
    expect(layerIconName(n('board', { screen: 'mobile' }))).toBe('board-mobile');
    // screen not filled in (broken document) → generic board glyph.
    expect(layerIconName(n('board'))).toBe('board');
  });

  it('board + image fill: leaf → image; children keep it board/board-mobile', () => {
    const fill = { type: 'image', assetId: 'a'.repeat(64), fit: 'cover' };
    expect(layerIconName(n('board', { fills: [fill] }))).toBe('image');
    expect(layerIconName(n('board', { fills: [fill], children: [] }))).toBe('image');
    expect(layerIconName(n('board', { fills: [fill], screen: 'mobile', children: [] }))).toBe('image');
    expect(layerIconName(n('board', { fills: [fill], children: [n('rect')] }))).toBe('board');
    expect(layerIconName(n('board', { fills: [fill], screen: 'mobile', children: [n('rect')] }))).toBe('board-mobile');
    expect(layerIconName(n('board', { fills: [{ type: 'solid', color: '#fff' }], children: [] }))).toBe('board');
  });

  it('frame: layout row/column/grid → its flow glyph (wrap follows row/column)', () => {
    expect(layerIconName(n('frame', { layout: 'row' }))).toBe('frame-row');
    expect(layerIconName(n('frame', { layout: 'row', wrap: true }))).toBe('frame-row');
    expect(layerIconName(n('frame', { layout: 'column' }))).toBe('frame-column');
    expect(layerIconName(n('frame', { layout: 'grid' }))).toBe('frame-grid');
  });

  it('frame layout none + paint/clip/padding → #; bare → group', () => {
    expect(layerIconName(n('frame', { layout: 'none', fills: [{ type: 'solid', color: '#fff' }] }))).toBe('frame');
    expect(layerIconName(n('frame', { layout: 'none', stroke: { color: '#fff', width: 1, align: 'inside' } }))).toBe('frame');
    expect(layerIconName(n('frame', { clip: true }))).toBe('frame');
    expect(layerIconName(n('frame', { padding: 8 }))).toBe('frame');
    expect(layerIconName(n('frame', { shadows: [{ x: 0, y: 1, blur: 2, color: '#000' }] }))).toBe('frame');
    expect(layerIconName(n('frame', { layout: 'none' }))).toBe('group');
    expect(layerIconName(n('frame'))).toBe('group');
  });
});

describe('isGroupFrame', () => {
  const bare = { type: 'frame', layout: 'none' } as const;

  it.each([
    ['empty fills', { fills: [] }],
    ['empty shadows', { shadows: [] }],
    ['zero padding', { padding: 0 }],
    ['zero padding tuple', { padding: [0, 0] }],
    ['zero padding 4-tuple', { padding: [0, 0, 0, 0] }],
    ['clip false', { clip: false }],
    ['radius only (no visible paint/clip)', { radius: 8 }],
    ['tag only (export metadata)', { tag: 'nav' }],
  ])('still a group: %s', (_label, extra) => {
    expect(isGroupFrame({ ...bare, ...extra })).toBe(true);
  });

  it.each([
    ['filled fills', { fills: [{ type: 'solid', color: '#fff' }] }],
    ['stroke', { stroke: { color: '#fff', width: 1, align: 'inside' } }],
    ['opacity', { opacity: 0.5 }],
    ['blend', { blend: 'multiply' }],
    ['blur', { blur: 4 }],
    ['backdropBlur', { backdropBlur: 4 }],
    ['rotation', { rotation: 45 }],
    ['clip true', { clip: true }],
    ['padding > 0', { padding: 8 }],
    ['non-zero padding tuple', { padding: [8, 0] }],
    ['padding token', { padding: { $token: 'spacing.s' } }],
    ['layout row', { layout: 'row' }],
  ])('not a group: %s', (_label, extra) => {
    expect(isGroupFrame({ ...bare, ...extra })).toBe(false);
  });
});

describe('layerIconName — content and shapes', () => {
  it('rect → rect; rect + image fill → image', () => {
    expect(layerIconName(n('rect'))).toBe('rect');
    expect(layerIconName(n('rect', { fills: [{ type: 'solid', color: '#fff' }] }))).toBe('rect');
    expect(layerIconName(n('rect', { fills: [{ type: 'image', assetId: 'a'.repeat(64), fit: 'cover' }] }))).toBe('image');
  });

  it('text → text; icon → icon', () => {
    expect(layerIconName(n('text', { tag: 'p' }))).toBe('text');
    expect(layerIconName(n('icon', { lib: 'lucide', icon: 'arrow-right' }))).toBe('icon');
  });

  it('ellipse: inner>0 → ring; sweepDeg≠360 → arc; ring takes precedence', () => {
    expect(layerIconName(n('ellipse'))).toBe('ellipse');
    expect(layerIconName(n('ellipse', { sweepDeg: 360 }))).toBe('ellipse');
    expect(layerIconName(n('ellipse', { inner: 0.5 }))).toBe('ellipse-ring');
    expect(layerIconName(n('ellipse', { inner: 0.5, sweepDeg: 180 }))).toBe('ellipse-ring');
    expect(layerIconName(n('ellipse', { sweepDeg: 180 }))).toBe('ellipse-arc');
    expect(layerIconName(n('ellipse', { sweepDeg: -90 }))).toBe('ellipse-arc');
  });

  it('path: single line segment → path-line; curve/multiple segments → path', () => {
    expect(layerIconName(n('path', { d: 'M0 0L100 0' }))).toBe('path-line');
    expect(layerIconName(n('path', { d: 'M0 0C0 0 5 10 10 10Z' }))).toBe('path');
    expect(layerIconName(n('path', { d: 'M0 0L10 0L10 10' }))).toBe('path');
  });

  it('unknown type → rect (fallback, same as the old square)', () => {
    expect(layerIconName(n('unknown-type'))).toBe('rect');
  });
});

describe('isStraightLineD', () => {
  it.each([
    'M0 0L100 0',
    'M 0 0 L 100 50',
    'M0,0 L100,50',
    'm0 0l10 10',
    'M0 0L100 0Z',
    'M3.5 12.5l9-9',
    'M0 0H100',
    'M0 0V100',
    'M0 0h100z',
    'M-1.5 -2.5 L 3.5e1 .5',
  ])('line: %s', (d) => {
    expect(isStraightLineD(d)).toBe(true);
  });

  it.each([
    'M0 0L10 0L10 10',
    'M0 0C0 0 5 10 10 10',
    'M0 0L10 0L10 10Z',
    'M0 0Q5 5 10 0',
    'M0 0A5 5 0 0 1 10 0',
    'M0 0M5 5L10 10',
    'M0 0',
    'M0 0 Z',
    '',
    'not a path',
  ])('not a line: %s', (d) => {
    expect(isStraightLineD(d)).toBe(false);
  });

  it('non-string → false', () => {
    expect(isStraightLineD(undefined)).toBe(false);
    expect(isStraightLineD(42)).toBe(false);
  });
});

describe('layerIconName — components', () => {
  it('kind master → component; kind instance → instance / instance-missing', () => {
    expect(layerIconName(n('frame', { layout: 'column' }), 'master')).toBe('component');
    expect(layerIconName(n('frame', { layout: 'column' }), 'instance')).toBe('instance');
    expect(layerIconName(n('instance'), 'instance', false)).toBe('instance-missing');
    expect(layerIconName(n('instance'), 'instance', true)).toBe('instance');
  });

  it('kind wins over node type (an expanded instance root has the master\'s type)', () => {
    expect(layerIconName(n('frame', { layout: 'column', fills: [{}] }), 'instance')).toBe('instance');
    expect(layerIconName(n('rect'), 'master')).toBe('component');
  });

  it('without kind: derived from the node (stored tree when resolve fails)', () => {
    expect(layerIconName(n('instance', { componentId: 'Mast0001' }), undefined, false)).toBe('instance-missing');
    expect(layerIconName(n('instance', { componentId: 'Mast0001' }))).toBe('instance');
    expect(layerIconName(n('frame', { component: { props: [], slots: [] } }))).toBe('component');
    // a board cannot be a master (schema) — do not treat it as one even if the field is there.
    expect(layerIconName(n('board', { component: {} }))).toBe('board');
  });
});
