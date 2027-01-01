// Skeleton placeholders (spec-skeleton-live-build): placeholder selection, shadow root CSS, and "just filled" detection.
import { describe, expect, it } from 'vitest';
import type { ResolvedBoardNode } from '@lakar/schema';
import { FOLLOW_SETTLE_MS, followWait, regionInView, regionTouchesView } from './agentEffects.ts';
import { filledSince, SKELETON_FILL_MS, skeletonCss, skeletonEntries, skeletonLabel, skeletonScale } from './skeleton.ts';

const fr = (id: string, name: string, children: unknown[] = []) => ({ type: 'frame', id, name, children });
const board = (children: unknown[]) => ({ type: 'board', id: 'Board001', name: '[WIP] B', children }) as unknown as ResolvedBoardNode;

describe('skeletonEntries / skeletonLabel', () => {
  it('top placeholders in document order; placeholder content is not counted; label without the prefix and "Seksi / "', () => {
    const b = board([fr('Halaman1', 'Halaman', [fr('Skel0001', '[Skeleton] Navbar'), fr('Skel0002', '[Skeleton] Seksi / Jadwal sangrai', [fr('Skel0003', '[Skeleton] Dalam')]), fr('Hero0001', 'Seksi / Hero')])]);
    expect(skeletonEntries(b)).toEqual([
      { id: 'Skel0001', label: 'Navbar' },
      { id: 'Skel0002', label: 'Jadwal sangrai' },
    ]);
    expect(skeletonEntries(undefined)).toEqual([]);
    expect(skeletonLabel('[Skeleton] ')).toBe('Section');
  });
});

describe('skeletonCss', () => {
  it('empty without placeholders and without anything newly filled', () => {
    expect(skeletonCss([])).toBe('');
  });

  it('outline: colour and scale from host variables, label escaped, no animation of its own (the scan belongs to AgentLayer)', () => {
    const css = skeletonCss([
      { id: 'Skel0001', label: 'Hero' },
      { id: 'Skel0002', label: 'Kata "kutip" \\ baris\nbaru' },
    ]);
    expect(css).toContain('content:"Kata \\"kutip\\" \\\\ baris baru"');
    expect(css).toContain('border:calc(1px*var(--lakar-skel-k,1)) dashed');
    expect(css).toContain('color:var(--lakar-skel,#667085)');
    expect(css).not.toMatch(/animation:|::after/);
  });

  it('short placeholder (navbar): label centred; height from height or minHeight', () => {
    const b = board([{ ...fr('Skel0001', '[Skeleton] Navbar'), minHeight: 72 }, { ...fr('Skel0002', '[Skeleton] Hero'), height: 876 }]);
    expect(skeletonEntries(b)).toEqual([{ id: 'Skel0001', label: 'Navbar', short: true }, { id: 'Skel0002', label: 'Hero' }]);
    const [nav, hero] = skeletonCss(skeletonEntries(b)).split('\n').filter((r) => r.includes('::before'));
    expect(nav).toContain('align-items:center');
    expect(hero).not.toContain('align-items:center');
  });

  it('inverse zoom scale: line ± 1 screen px, not thinner than 1 and not more than 4', () => {
    expect([2, 1, 0.5, 0.33, 0.1].map(skeletonScale)).toEqual([1, 1, 2, 3, 4]);
  });

  it('just filled: the tint fades once, no label; reduced motion turns it off', () => {
    const css = skeletonCss([], ['Skel0001']);
    expect(css).toContain(`[data-lakar-id="Skel0001"]::before{`);
    expect(css).toContain(`animation:lakar-skel-out ${SKELETON_FILL_MS}ms cubic-bezier(.16,1,.3,1) forwards`);
    expect(css).toMatch(/@media \(prefers-reduced-motion:reduce\)\{\[data-lakar-id="Skel0001"\]::before\{display:none/);
  });
});

describe('filledSince', () => {
  it('previous placeholders that still exist but are no longer placeholders', () => {
    const now = [{ id: 'Skel0002', label: 'Menu' }];
    expect(filledSince(new Set(['Skel0001', 'Skel0002', 'Gone0001']), now, (id: string) => id !== 'Gone0001')).toEqual(['Skel0001']);
    expect(filledSince(new Set(), now, () => true)).toEqual([]);
  });
});

describe('Follow berirama (regionInView, regionTouchesView, followWait)', () => {
  const cam = { x: 0, y: 0, z: 1 };
  it('a small block must be fully visible; a tall block needs ≥ 40% of the viewport; width needs 80%', () => {
    expect(regionInView({ x: 0, y: 100, width: 400, height: 60 }, cam, 800, 600)).toBe(true);
    expect(regionInView({ x: 0, y: 570, width: 400, height: 60 }, cam, 800, 600)).toBe(false);
    expect(regionInView({ x: 0, y: 300, width: 400, height: 900 }, cam, 800, 600)).toBe(true);
    expect(regionInView({ x: 0, y: 450, width: 400, height: 900 }, cam, 800, 600)).toBe(false);
    expect(regionInView({ x: -100, y: 100, width: 1440, height: 200 }, cam, 800, 600)).toBe(true);
    expect(regionInView({ x: -900, y: 100, width: 1440, height: 200 }, cam, 800, 600)).toBe(false);
  });
  it('board beririsan viewport', () => {
    expect(regionTouchesView({ x: 0, y: 500, width: 400, height: 2000 }, cam, 800, 600)).toBe(true);
    expect(regionTouchesView({ x: 0, y: 700, width: 400, height: 2000 }, cam, 800, 600)).toBe(false);
  });
  it('geseran berjarak ≥ FOLLOW_SETTLE_MS', () => {
    expect(followWait(undefined, 5000)).toBe(0);
    expect(followWait(5000, 5400)).toBe(FOLLOW_SETTLE_MS - 400);
    expect(followWait(5000, 5000 + FOLLOW_SETTLE_MS + 1)).toBe(0);
  });
});
