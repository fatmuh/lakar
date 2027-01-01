// Bottom sheet snap and pinch geometry: I/O matrix of spec app 9.
import { describe, expect, it } from 'vitest';
import { drawBox, grabberTap, pinchCamera, pointerIntent, sheetForTab, sheetHeights, snapSheet } from './sheet.ts';

describe('sheetHeights', () => {
  it('viewer 756: collapsed 54, half 356, full 748', () => {
    expect(sheetHeights(756)).toEqual({ collapsed: 54, half: 356, full: 748 });
  });
  it('viewer pendek: half = 50%', () => {
    expect(sheetHeights(500).half).toBe(250);
  });
});

describe('snapSheet', () => {
  it('released near a state → that state', () => {
    expect(snapSheet(60, 756)).toBe('collapsed');
    expect(snapSheet(330, 756)).toBe('half');
    expect(snapSheet(700, 756)).toBe('full');
  });
  it('midpoint collapsed–half: tie → the lower one', () => {
    expect(snapSheet((54 + 356) / 2, 756)).toBe('collapsed');
  });
  it('dragged past the limits → the end state', () => {
    expect(snapSheet(-40, 756)).toBe('collapsed');
    expect(snapSheet(2000, 756)).toBe('full');
  });
});

describe('pinchCamera', () => {
  const cam = { x: 10, y: 20, z: 1 };
  it('fingers moving 2× apart → 2× zoom at the midpoint', () => {
    const c = pinchCamera(cam, { x: 90, y: 100 }, { x: 110, y: 100 }, { x: 80, y: 100 }, { x: 120, y: 100 });
    expect(c.z).toBe(2);
    // The document point under the midpoint (100, 100) stays there: (100 − x) / z is the same before and after.
    expect((100 - c.x) / c.z).toBe((100 - cam.x) / cam.z);
    expect((100 - c.y) / c.z).toBe((100 - cam.y) / cam.z);
  });
  it('two fingers moving without changing distance → pan only', () => {
    const c = pinchCamera(cam, { x: 0, y: 0 }, { x: 50, y: 0 }, { x: 30, y: 15 }, { x: 80, y: 15 });
    expect(c).toEqual({ x: 40, y: 35, z: 1 });
  });
  it('zoom is limited by clamp, the midpoint stays anchored', () => {
    const c = pinchCamera(cam, { x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 0 }, { x: 1000, y: 0 }, (z) => Math.min(8, z));
    expect(c.z).toBe(8);
    expect((5 - cam.x) / cam.z).toBeCloseTo((500 - c.x) / c.z);
  });
  it('fingers at the same point (distance 0) → zoom unchanged', () => {
    expect(pinchCamera(cam, { x: 5, y: 5 }, { x: 5, y: 5 }, { x: 5, y: 5 }, { x: 5, y: 5 }).z).toBe(1);
  });
  it('fingers meeting (end distance 0) → zoom does not become 0', () => {
    expect(pinchCamera(cam, { x: 0, y: 0 }, { x: 10, y: 0 }, { x: 5, y: 0 }, { x: 5, y: 0 }).z).toBe(1);
  });
});

describe('pointerIntent', () => {
  const base = { touch: false, tool: 'select', spaceHeld: false, button: 0 };
  it('touch + Select → pan and tap', () => {
    expect(pointerIntent({ ...base, touch: true })).toEqual({ pan: true, tap: true, slop: 8 });
  });
  it('touch + Hand → pan without tap', () => {
    expect(pointerIntent({ ...base, touch: true, tool: 'hand' })).toEqual({ pan: true, tap: false, slop: 8 });
  });
  it('touch + insert tool → tap only', () => {
    expect(pointerIntent({ ...base, touch: true, tool: 'rect' })).toEqual({ pan: false, tap: true, slop: 8 });
  });
  it('mouse + Select → tap only', () => {
    expect(pointerIntent(base)).toEqual({ pan: false, tap: true, slop: 3 });
  });
  it('middle mouse button → pan only', () => {
    expect(pointerIntent({ ...base, button: 1 })).toEqual({ pan: true, tap: false, slop: 3 });
  });
  it('Space held → pan only', () => {
    expect(pointerIntent({ ...base, spaceHeld: true })).toEqual({ pan: true, tap: false, slop: 3 });
  });
});

describe('sheetForTab', () => {
  it('collapsed → half, others stay', () => {
    expect(sheetForTab('collapsed')).toBe('half');
    expect(sheetForTab('half')).toBe('half');
    expect(sheetForTab('full')).toBe('full');
  });
});

describe('grabberTap', () => {
  it('collapsed ↔ half, full → half', () => {
    expect(grabberTap('collapsed')).toBe('half');
    expect(grabberTap('half')).toBe('collapsed');
    expect(grabberTap('full')).toBe('half');
  });
});

describe('drawBox (drag tool sisip)', () => {
  const none = { square: false, center: false };
  it('bottom right: position of the press point, size = difference', () => {
    expect(drawBox({ x: 10, y: 20 }, { x: 110, y: 80 }, none)).toEqual({
      x: 10,
      y: 20,
      w: 100,
      h: 60,
    });
  });
  it('top left: box normalized, positive size', () => {
    expect(drawBox({ x: 110, y: 80 }, { x: 10, y: 20 }, none)).toEqual({
      x: 10,
      y: 20,
      w: 100,
      h: 60,
    });
  });
  it('Shift: equal sides following the longest axis, drag direction kept', () => {
    expect(drawBox({ x: 100, y: 100 }, { x: 40, y: 120 }, { square: true, center: false })).toEqual({ x: 40, y: 100, w: 60, h: 60 });
  });
  it('Alt: press point becomes the centre; Alt+Shift: centre and 1:1', () => {
    expect(drawBox({ x: 100, y: 100 }, { x: 130, y: 110 }, { square: false, center: true })).toEqual({ x: 70, y: 90, w: 60, h: 20 });
    expect(drawBox({ x: 100, y: 100 }, { x: 130, y: 110 }, { square: true, center: true })).toEqual({ x: 70, y: 70, w: 60, h: 60 });
  });
});