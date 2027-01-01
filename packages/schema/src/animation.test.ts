import { describe, expect, it } from 'vitest';
import {
  ANIMATION_PRESETS,
  ANIMATION_PRESET_IDS,
  BINDABLE_PROPS,
  KeyframesDef,
  LakarDocument,
  LayerAnimation,
  NodeInput,
  OVERRIDABLE_PROPS,
  SCHEMA_VERSION,
} from './index.js';

const validSteps = [
  { offset: 0, props: { opacity: 0, translate: [0, 24] } },
  { offset: 1, props: { opacity: 1, translate: [0, 0] } },
];

function docWith(node: Record<string, unknown>, keyframes?: Record<string, unknown>) {
  return {
    schemaVersion: SCHEMA_VERSION,
    id: 'Dddddddd',
    rev: 0,
    tokens: {},
    ...(keyframes ? { keyframes } : {}),
    pages: [
      {
        id: 'Pppppppp',
        name: 'Page',
        children: [{ type: 'board', id: 'Bbbbbbbb', name: 'Board', x: 0, y: 0, width: 390, height: 844, screen: 'mobile', children: [node] }],
      },
    ],
  };
}

describe('skema v17: keyframes bertipe', () => {
  it('definisi valid: properti tertutup, rotate axis-angle, translate/scale tuple', () => {
    const def = {
      steps: [
        { offset: 0, props: { opacity: 0, translate: [0, 24], rotate: { x: 0, y: 1, z: 0, angle: 90 }, scale: [0.8, 0.9] } },
        { offset: 0.5, props: { rotate: 12, scale: 1 } },
        { offset: 1, props: { opacity: 1 } },
      ],
    };
    expect(KeyframesDef.parse(def)).toEqual(def);
  });

  it.each([
    ['offset duplikat', { steps: [{ offset: 0, props: { opacity: 0 } }, { offset: 0, props: { opacity: 1 } }] }],
    ['offset turun', { steps: [{ offset: 0.8, props: { opacity: 0 } }, { offset: 0.2, props: { opacity: 1 } }] }],
    ['step kosong', { steps: [{ offset: 0, props: {} }] }],
    ['kunci asing', { steps: [{ offset: 0, props: { opacity: 0 }, css: 'x' }] }],
    ['rotate vektor nol', { steps: [{ offset: 0, props: { rotate: { x: 0, y: 0, z: 0, angle: 20 } } }] }],
    ['opacity di luar rentang', { steps: [{ offset: 0, props: { opacity: 1.2 } }] }],
    ['101 langkah', { steps: Array.from({ length: 101 }, (_, i) => ({ offset: i / 101, props: { opacity: 1 } })) }],
  ])('%s → invalid', (_label, def) => {
    expect(KeyframesDef.safeParse(def).success).toBe(false);
  });

  it('animasi valid pada node anak dan board root, termasuk perspective typed', () => {
    const node = {
      type: 'rect',
      id: 'Rrrrrrr1',
      name: 'Card',
      animations: [
        { keyframesRef: 'rise', durationMs: 700, delayMs: 20, perspective: 900 },
        { presetId: 'pulse', trigger: 'hover', iterations: 'infinite' },
      ],
    };
    const { id: _id, ...input } = node;
    const parsed = NodeInput.parse(input) as { animations?: unknown[] };
    expect(parsed.animations).toHaveLength(2);
    const doc = docWith(node, { rise: { steps: validSteps } });
    const withBoard = structuredClone(doc) as { pages: { children: Record<string, unknown>[] }[] };
    withBoard.pages[0]!.children[0]!.animations = [{ presetId: 'tilt3d', perspective: 1000 }];
    expect(LakarDocument.safeParse(withBoard).success).toBe(true);
  });

  it.each([
    ['tanpa referensi', { durationMs: 500 }],
    ['dua referensi', { keyframesRef: 'rise', presetId: 'fade' }],
    ['nama custom salah', { keyframesRef: 'Rise' }],
    ['durasi nol', { presetId: 'fade', durationMs: 0 }],
    ['delay pecahan', { presetId: 'fade', delayMs: 1.5 }],
    ['iterations terlalu kecil', { presetId: 'fade', iterations: 0.001 }],
    ['poster terlalu besar', { presetId: 'fade', posterTimeMs: 600001 }],
    ['perspective nol', { presetId: 'flip3d', perspective: 0 }],
    ['easing bebas', { presetId: 'fade', easing: 'cubic-bezier(0,0,1,1)' }],
    ['cubic x di luar rentang', { presetId: 'fade', easing: { cubicBezier: [-0.1, 0, 1, 1] } }],
    ['steps terlalu besar', { presetId: 'fade', easing: { steps: 1001 } }],
    ['trigger salah', { presetId: 'fade', trigger: 'focus' }],
  ])('%s → invalid', (_label, value) => {
    expect(LayerAnimation.safeParse(value).success).toBe(false);
  });

  it('maksimum 16 animasi per layer dan 512 definisi per dokumen', () => {
    const over = Array.from({ length: 17 }, () => ({ presetId: 'fade' }));
    expect(LakarDocument.safeParse(docWith({ type: 'rect', id: 'Rrrrrrr1', name: 'R', animations: over })).success).toBe(false);
    const many = Object.fromEntries(Array.from({ length: 513 }, (_, i) => [`kf-${i}`, { steps: validSteps }]));
    expect(LakarDocument.safeParse(docWith({ type: 'rect', id: 'Rrrrrrr1', name: 'R' }, many)).success).toBe(false);
  });

  it('12 preset typed immutable; flip3d/tilt3d membawa perspective default', () => {
    expect(Object.keys(ANIMATION_PRESETS).sort()).toEqual([...ANIMATION_PRESET_IDS].sort());
    expect(ANIMATION_PRESETS.fade.steps).toEqual(validSteps.map((s) => ({ ...s, props: { opacity: s.props.opacity } })));
    expect(ANIMATION_PRESETS.flip3d.perspective).toBe(800);
    expect(ANIMATION_PRESETS.tilt3d.perspective).toBe(800);
    expect(Object.isFrozen(ANIMATION_PRESETS)).toBe(true);
  });

  it('animations overridable tetapi tidak bindable sebagai prop komponen', () => {
    expect(OVERRIDABLE_PROPS).toContain('animations');
    expect(BINDABLE_PROPS).not.toContain('animations');
    expect(BINDABLE_PROPS).not.toContain('interactions');
    expect(OVERRIDABLE_PROPS).toContain('interactions');
  });
});
