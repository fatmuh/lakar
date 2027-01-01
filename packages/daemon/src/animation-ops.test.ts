// Input of the animation routes (v26): preset timing takes the new triggers, and old requests stay valid.
import { describe, expect, it } from 'vitest';
import { AnimationBody, animationOps, KeyframesBody } from './animation-ops.js';

const ops = (body: unknown) => animationOps(AnimationBody.parse(body)).ops;

describe('animation routes', () => {
  it('a preset can follow the scroll position, the cursor, or a parent hover', () => {
    for (const timing of [
      { trigger: 'scroll', scroll: { source: 'page', range: [0, 400], smoothMs: 200 } },
      { trigger: 'pointer', pointer: { axis: 'y', area: 'board' }, composition: 'add' },
      { trigger: 'hover', revert: true, hoverUp: 2, origin: [0, { pct: 1 }] },
      { durationMs: 200, trigger: 'inView' },
    ]) {
      expect(ops({ nodeIds: ['Node0001'], presetId: 'fade', timing })).toEqual([{ op: 'update', id: 'Node0001', patch: { animations: [{ presetId: 'fade', ...timing }] } }]);
    }
  });

  it('takes up to 16 animations', () => {
    const list = (n: number) => ({ nodeIds: ['Node0001'], animations: Array.from({ length: n }, () => ({ presetId: 'fade' })) });
    expect(AnimationBody.safeParse(list(16)).success).toBe(true);
    expect(AnimationBody.safeParse(list(17)).success).toBe(false);
  });

  it('rejects settings that do not belong to the trigger', () => {
    const bad = (a: object) => AnimationBody.safeParse({ nodeIds: ['Node0001'], animations: [{ presetId: 'fade', ...a }] }).success;
    expect(bad({ trigger: 'load', revert: true })).toBe(false);
    expect(bad({ trigger: 'pointer' })).toBe(false);
    expect(bad({ trigger: 'scroll', pointer: { axis: 'x' } })).toBe(false);
  });

  it('keyframes take per-step easing and the new properties', () => {
    const def = { steps: [{ offset: 0, props: { blur: 8, fill: '#FF0000' }, easing: 'easeIn' }, { offset: 1, props: { blur: 0, trim: [0, 1] } }] };
    expect(KeyframesBody.parse({ set: { glow: def } }).set).toEqual({ glow: def });
  });
});
