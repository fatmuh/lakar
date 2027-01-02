import { describe, expect, it } from 'vitest';
import { seededRandom } from './index.js';

describe('seededRandom', () => {
  it('same seed → identical sequence (sync replay contract)', () => {
    const a = seededRandom('lakar-sync:room-token:1');
    const b = seededRandom('lakar-sync:room-token:1');
    const seqA = Array.from({ length: 64 }, () => a());
    const seqB = Array.from({ length: 64 }, () => b());
    expect(seqB).toEqual(seqA);
  });

  it('different seed → different sequence', () => {
    const seqA = Array.from({ length: 16 }, seededRandom('lakar-sync:room:1'));
    const seqB = Array.from({ length: 16 }, seededRandom('lakar-sync:room:2'));
    expect(seqB).not.toEqual(seqA);
  });

  it('values are always in [0,1)', () => {
    const r = seededRandom('test');
    for (let i = 0; i < 2000; i++) {
      const v = r();
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });

  it('an empty seed is still deterministic', () => {
    const a = Array.from({ length: 8 }, seededRandom(''));
    const b = Array.from({ length: 8 }, seededRandom(''));
    expect(b).toEqual(a);
    expect(a.some((v) => v !== a[0])).toBe(true);
  });
});
