// The text fields of the v26 keyframe properties: every property has one, and text survives a round trip.
import { describe, expect, it } from 'vitest';
import { KeyframeProps } from '@lakar/schema';
import { KEYFRAME_FIELDS, parseLength, startValue } from './keyframeFields.js';

const field = (prop: string) => KEYFRAME_FIELDS.find((f) => f.prop === prop)!;

describe('keyframe fields', () => {
  it('cover every keyframe property that has no editor of its own', () => {
    const own = ['opacity', 'translate', 'rotate', 'scale'];
    const all = Object.keys((KeyframeProps as unknown as { def: { shape: object } }).def.shape);
    expect([...own, ...KEYFRAME_FIELDS.map((f) => f.prop)].sort()).toEqual(all.sort());
  });

  it('start with a valid value that reads back to itself', () => {
    for (const f of KEYFRAME_FIELDS) {
      expect(KeyframeProps.safeParse({ [f.prop]: f.start }).success, f.label).toBe(true);
      for (const i of f.inputs) expect(i.write(f.start, i.read(f.start)), i.label).toEqual(f.start);
    }
  });

  it('parse units, lists, and shadows', () => {
    expect([parseLength('12px'), parseLength('50%'), parseLength('wide')]).toEqual([12, { pct: 0.5 }, undefined]);
    expect(field('brightness').inputs[0]!.write(1, '120%')).toBe(1.2);
    expect(field('blur').inputs[0]!.write(0, '-1')).toBeUndefined();
    expect(field('radius').inputs[0]!.write(0, '1, 2, 3, 4')).toEqual([1, 2, 3, 4]);
    expect(field('radius').inputs[0]!.write(0, '1, 2')).toBeUndefined();
    expect(field('clip').inputs[2]!.write([0, 0, 0, 0], '100%')).toEqual([0, 0, { pct: 1 }, 0]);
    expect(field('matrix').inputs[0]!.write([1, 0, 0, 1, 0, 0], 'matrix(1, 0, 0, 1, 20, 0)')).toEqual([1, 0, 0, 1, 20, 0]);
    const shadow = field('shadows').inputs[0]!;
    expect(shadow.write([], '0 8 24 #00000033, inner 0 1 0 2 #FFF')).toEqual([{ x: 0, y: 8, blur: 24, color: '#00000033' }, { type: 'inner', x: 0, y: 1, blur: 0, spread: 2, color: '#FFFFFF' }]);
    expect(shadow.write([], 'none')).toEqual([]);
    expect(shadow.write([], '0 8')).toBeUndefined();
  });

  it('take the value of the nearest step, so adding a property does not jump', () => {
    const steps = [{ offset: 0, props: { blur: 3 } }, { offset: 0.5, props: { opacity: 1 } }, { offset: 0.9, props: { blur: 9 } }];
    expect(startValue(steps, 1, field('blur'))).toBe(9);
    expect(startValue(steps, 1, field('width'))).toBe(100);
  });
});
