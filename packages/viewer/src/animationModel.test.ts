// Pure model tests of the Animation section (spec-animation-inspector): ops per row position, typed keyframes validation, and reference preflight.
import { describe, expect, it } from 'vitest';
import { LAYER_ANIMATIONS_MAX, type LakarDocument, type LayerAnimation } from '@lakar/schema';
import {
  addAnimationOps,
  addKeyframeStep,
  animationListsDiffer,
  animationsOf,
  keyframeUsages,
  moveAnimationOps,
  parseCubicBezier,
  parseIterations,
  patchAnimationOps,
  presetKeyframes,
  removeAnimationOps,
  removeKeyframeStep,
  effectiveDurationMs,
  setAnimationSourceOps,
  setKeyframeStep,
  uniqueKeyframeName,
  validKeyframeName,
  validateKeyframes,
} from './animationModel.js';
import type { DesignTarget, Raw } from './designModel.js';

const target = (id: string, animations?: LayerAnimation[]): DesignTarget => ({
  id,
  type: 'frame',
  name: id,
  stored: { id, type: 'frame', name: id, ...(animations ? { animations } : {}) } as Raw,
  resolved: {},
  parentLayout: 'column',
});

const fade: LayerAnimation = { presetId: 'fade', durationMs: 300, trigger: 'load' };
const spin: LayerAnimation = { presetId: 'spin', durationMs: 1200, iterations: 'infinite' };

describe('animationModel — animation list ops', () => {
  it('add appends an entry on all targets; targets at the maximum are skipped', () => {
    const full = target('full', Array.from({ length: LAYER_ANIMATIONS_MAX }, () => fade));
    expect(addAnimationOps([target('a'), full, target('b', [spin])], fade)).toEqual([
      { op: 'update', id: 'a', patch: { animations: [fade] } },
      { op: 'update', id: 'b', patch: { animations: [spin, fade] } },
    ]);
  });

  it('patching one position writes the whole array per node; undefined removes optional keys', () => {
    const a = target('a', [{ ...fade, delayMs: 100 }]);
    expect(patchAnimationOps([a], 0, { durationMs: 500, delayMs: undefined })).toEqual([{ op: 'update', id: 'a', patch: { animations: [{ presetId: 'fade', durationMs: 500, trigger: 'load' }] } }]);
    expect(patchAnimationOps([a], 1, { durationMs: 500 })).toEqual([]);
    expect(patchAnimationOps([a], 0, { durationMs: 300 })).toEqual([]);
  });

  it('remove/reorder are positional and do not write targets without that row', () => {
    const a = target('a', [fade, spin]);
    const b = target('b', [spin]);
    expect(removeAnimationOps([a, b], 1)).toEqual([{ op: 'update', id: 'a', patch: { animations: [fade] } }]);
    expect(moveAnimationOps([a, b], 1, -1)).toEqual([{ op: 'update', id: 'a', patch: { animations: [spin, fade] } }]);
    expect(removeAnimationOps([a], 1)).toEqual([{ op: 'update', id: 'a', patch: { animations: [fade] } }]);
  });

  it('an empty array is written as null (canonical delete form)', () => {
    expect(removeAnimationOps([target('a', [fade])], 0)).toEqual([{ op: 'update', id: 'a', patch: { animations: null } }]);
  });

  it('changing the source drops the old source kind\'s reference in the same entry', () => {
    const a = target('a', [{ keyframesRef: 'rise', durationMs: 300 }]);
    expect(setAnimationSourceOps([a], 0, { kind: 'preset', id: 'fade' })).toEqual([{ op: 'update', id: 'a', patch: { animations: [{ durationMs: 300, presetId: 'fade' }] } }]);
    expect(animationListsDiffer([target('a', [fade]), target('b', [spin])])).toBe(true);
    expect(animationsOf(target('x'))).toEqual([]);
    expect(effectiveDurationMs({ presetId: 'spin' })).toBe(1200);
    expect(effectiveDurationMs({ keyframesRef: 'rise' })).toBe(600);
  });
});

describe('animationModel — keyframes typed', () => {
  const rise = { steps: [{ offset: 0, props: { opacity: 0, translate: [0, 12] as [number, number] } }, { offset: 1, props: { opacity: 1, translate: [0, 0] as [number, number] } }] };

  it('validation accepts a valid definition and rejects descending offsets/empty properties/out of range values', () => {
    expect(validateKeyframes(rise)).toBeUndefined();
    expect(validateKeyframes({ steps: [] })).toMatch(/at least one step/);
    expect(validateKeyframes({ steps: [{ offset: 0.8, props: { opacity: 0 } }, { offset: 0.4, props: { opacity: 1 } }] })).toMatch(/increase/);
    expect(validateKeyframes({ steps: [{ offset: 0, props: {} }] })).toMatch(/at least one animated property/);
    expect(validateKeyframes({ steps: [{ offset: 0, props: { opacity: 2 } }] })).toMatch(/opacity/);
  });

  it('unique valid names and deep copied presets (immutable presets do not leak)', () => {
    expect(validKeyframeName('rise-2')).toBe(true);
    expect(validKeyframeName('Rise')).toBe(false);
    expect(uniqueKeyframeName({ rise }, 'Rise up!!')).toBe('rise-up');
    expect(uniqueKeyframeName({ custom: rise, 'custom-2': rise }, 'custom')).toBe('custom-3');
    const copy = presetKeyframes('fade');
    expect(copy.steps).not.toBe(presetKeyframes('fade').steps);
    copy.steps[0]!.props.opacity = 0.4;
    expect(presetKeyframes('fade').steps[0]!.props.opacity).toBe(0);
  });

  it('adding a step in the largest gap copies the previous step\'s properties; controlled delete/replace', () => {
    const added = addKeyframeStep(rise);
    expect(added.steps.map((s) => s.offset)).toEqual([0, 0.5, 1]);
    expect(added.steps[1]!.props).toEqual(rise.steps[0]!.props);
    expect(removeKeyframeStep(added, 1).steps).toHaveLength(2);
    expect(setKeyframeStep(rise, 0, { offset: 0, props: { scale: 0.8 } }).steps[0]!.props).toEqual({ scale: 0.8 });
  });

  it('usage preflight groups references per node with node names', () => {
    const doc = {
      keyframes: { rise },
      pages: [
        {
          id: 'Page0001',
          children: [
            {
              id: 'Board001',
              type: 'board',
              name: 'Home',
              animations: [{ keyframesRef: 'rise' }],
              children: [{ id: 'Frame001', type: 'frame', name: 'Card', animations: [{ keyframesRef: 'rise' }, { keyframesRef: 'rise' }] }],
            },
          ],
        },
      ],
    } as unknown as LakarDocument;
    expect(keyframeUsages(doc, 'rise')).toEqual([
      { nodeId: 'Board001', nodeName: 'Home', count: 1 },
      { nodeId: 'Frame001', nodeName: 'Card', count: 2 },
    ]);
  });
});

describe('animationModel — easing/iteration parsing', () => {
  it('cubic-bezier accepts the CSS form or bare numbers and rejects x out of range', () => {
    expect(parseCubicBezier('cubic-bezier(0.4, 0, 0.2, 1)')).toEqual({ cubicBezier: [0.4, 0, 0.2, 1] });
    expect(parseCubicBezier('0.1 0.2 0.3 0.4')).toEqual({ cubicBezier: [0.1, 0.2, 0.3, 0.4] });
    expect(parseCubicBezier('2, 0, 0.2, 1')).toBeUndefined();
    expect(parseCubicBezier('1,2,3')).toBeUndefined();
  });

  it('iterations: empty=clear, infinite, valid number; invalid undefined', () => {
    expect(parseIterations('')).toBeNull();
    expect(parseIterations('infinite')).toBe('infinite');
    expect(parseIterations('2.5')).toBe(2.5);
    expect(parseIterations('0')).toBeUndefined();
    expect(parseIterations('abc')).toBeUndefined();
  });
});
