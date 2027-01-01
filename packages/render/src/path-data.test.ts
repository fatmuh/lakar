// SVG path data (AD-14): parse every command (relative, implicit, packed numbers, exponents, packed arc flags),
// serializer, affine transform, arc → cubic, and bounding box.
import { describe, expect, it } from 'vitest';
import { PathDataError, arcToCubics, multiply, parsePath, pathBounds, serializePath, transformPath } from './path-data.js';

describe('parsePath', () => {
  it('absolute/relative commands are normalized; H/V → L; implicit lineto after M', () => {
    expect(serializePath(parsePath('M10 10h5v5H0V0z m1 1 2 2'))).toBe('M10 10L15 10L15 15L0 15L0 0ZM11 11L13 13');
  });

  it('packed numbers, exponents, and packed arc flags', () => {
    expect(parsePath('M1.5.5L-1e1,2e-1')).toEqual([
      { cmd: 'M', args: [1.5, 0.5] },
      { cmd: 'L', args: [-10, 0.2] },
    ]);
    expect(parsePath('M0 0a5 5 0 104 4')[1]).toEqual({ cmd: 'A', args: [5, 5, 0, 1, 0, 4, 4] });
  });

  it('S/T memantulkan titik kendali', () => {
    expect(serializePath(parsePath('M0 0C0 10 10 10 10 0S20-10 20 0'))).toBe('M0 0C0 10 10 10 10 0C10 -10 20 -10 20 0');
    expect(serializePath(parsePath('M0 0Q5 10 10 0T20 0'))).toBe('M0 0Q5 10 10 0Q15 -10 20 0');
  });

  it('errors: empty, not starting with M, missing arguments, foreign characters, wrong arc flag', () => {
    for (const bad of ['', 'L0 0', 'M0', 'M0 0L1', 'M0 0 X', 'M0 0A1 1 0 2 0 1 1', 'M1e999 0']) expect(() => parsePath(bad), bad).toThrow(PathDataError);
  });

  it('a large d (≈1 MB) parses in linear time', () => {
    const d = 'M0 0' + 'L1.25 2.5'.repeat(110_000);
    const t0 = performance.now();
    expect(parsePath(d)).toHaveLength(110_001);
    expect(performance.now() - t0).toBeLessThan(2000);
  });
});

describe('transforms and arcs', () => {
  it('transformPath applies the matrix; an arc becomes cubics with exact endpoints', () => {
    const m = multiply([1, 0, 0, 1, 2, 2], [2, 0, 0, 2, 0, 0]);
    expect(serializePath(transformPath(parsePath('M0 0L5 0'), m))).toBe('M2 2L12 2');
    const segs = transformPath(parsePath('M0 0A10 10 0 0 1 20 0'), [1, 0, 0, 1, 0, 0]);
    expect(segs.every((s) => s.cmd !== 'A')).toBe(true);
    expect(segs.at(-1)!.args.slice(-2)).toEqual([20, 0]);
  });

  it('arcToCubics: radius 0 → line; equal points → empty; half circle 2 cubics', () => {
    expect(arcToCubics([0, 0], [0, 5, 0, 0, 1, 10, 0])).toEqual([{ cmd: 'L', args: [10, 0] }]);
    expect(arcToCubics([1, 1], [5, 5, 0, 0, 1, 1, 1])).toEqual([]);
    const half = arcToCubics([0, 0], [10, 10, 0, 0, 1, 20, 0]);
    expect(half).toHaveLength(2);
    // The arc midpoint (sweep 1 left to right) is at y = -10.
    expect(half[0]!.args[5]).toBeCloseTo(-10);
  });

  it('pathBounds from endpoints and control points', () => {
    expect(pathBounds(parsePath('M10 20L30 60'))).toEqual([10, 20, 20, 40]);
  });
});
