// Pure touch layout functions (app 9): mobile bottom sheet snapping and canvas pinch geometry.
import type { Camera } from './viewState.js';

export type SheetState = 'collapsed' | 'half' | 'full';

// This constant must match the sheet height and mobile media query in app.css (54px, 356px, 8px gap, 767.98px).

/** Collapsed sheet height: 16px grabber + 38px tab strip. */
export const SHEET_COLLAPSED = 54;
/** Half sheet height limit (design "Viewer — Mobile": 356px sheet). */
export const SHEET_HALF_MAX = 356;
/** Gap of the full sheet from the top of the viewer. */
export const SHEET_FULL_GAP = 8;

/** Pick a panel tab: a collapsed sheet opens to half, other states stay. */
export const sheetForTab = (s: SheetState): SheetState => (s === 'collapsed' ? 'half' : s);

/** Grabber tap (no drag): collapsed ↔ half, full → half. */
export const grabberTap = (s: SheetState): SheetState => (s === 'half' ? 'collapsed' : 'half');

/** Height of each state for a sheet area of height `viewerH` (viewer minus top bar): collapsed 54, half min(356, 50%), full height − 8. */
export function sheetHeights(viewerH: number): Record<SheetState, number> {
  const full = Math.max(SHEET_COLLAPSED, viewerH - SHEET_FULL_GAP);
  return { collapsed: SHEET_COLLAPSED, half: Math.min(full, Math.max(SHEET_COLLAPSED, Math.min(SHEET_HALF_MAX, viewerH / 2))), full };
}

/** State nearest to height `height` after a drag is released (tie → the lower state). */
export function snapSheet(height: number, viewerH: number): SheetState {
  const h = sheetHeights(viewerH);
  let best: SheetState = 'collapsed';
  for (const s of ['half', 'full'] as const) if (Math.abs(h[s] - height) < Math.abs(h[best] - height)) best = s;
  return best;
}

export type Point = { x: number; y: number };

/**
 * Pinch camera: two fingers from (a0, b0) to (a1, b1), canvas relative coordinates. Zoom = finger distance ratio (clamped by
 * `clamp`); the document point under the initial midpoint stays under the current midpoint (zoom + pan at once).
 */
export function pinchCamera(start: Camera, a0: Point, b0: Point, a1: Point, b1: Point, clamp: (z: number) => number = (z) => z): Camera {
  const d0 = Math.hypot(b0.x - a0.x, b0.y - a0.y);
  const d1 = Math.hypot(b1.x - a1.x, b1.y - a1.y);
  const z = clamp(d0 > 0 && d1 > 0 ? start.z * (d1 / d0) : start.z);
  const k = z / start.z;
  const m0 = { x: (a0.x + b0.x) / 2, y: (a0.y + b0.y) / 2 };
  const m1 = { x: (a1.x + b1.x) / 2, y: (a1.y + b1.y) / 2 };
  return { z, x: m1.x - (m0.x - start.x) * k, y: m1.y - (m0.y - start.y) * k };
}

/** Maximum movement (px) of a mouse click / touch tap. */
export const CLICK_SLOP = 3;
export const TAP_SLOP = 8;

/**
 * Meaning of one pointer on the canvas: `pan` = movement moves the camera, `tap` = release without movement (≤ `slop`) selects/inserts.
 * Touch: Select/Hand pan, tap selects except with Hand. Mouse: Hand, Space, or middle button pan.
 */
export function pointerIntent({ touch, tool, spaceHeld, button }: { touch: boolean; tool: string; spaceHeld: boolean; button: number }): { pan: boolean; tap: boolean; slop: number } {
  if (touch) return { pan: tool === 'select' || tool === 'hand', tap: tool !== 'hand', slop: TAP_SLOP };
  const pan = tool === 'hand' || spaceHeld || button === 1;
  return { pan, tap: !pan, slop: CLICK_SLOP };
}

/** Box (page coordinates) from an insert tool drag. */
export type DrawBox = { x: number; y: number; w: number; h: number };

/**
 * Insert tool drag box from press point `a` to current point `b` (Figma-like): Shift = equal sides (1:1),
 * Alt = `a` is the box center. Any drag direction (left/up still gives positive w/h).
 */
export function drawBox(a: Point, b: Point, { square, center }: { square: boolean; center: boolean }): DrawBox {
  let dx = b.x - a.x;
  let dy = b.y - a.y;
  if (square) {
    const m = Math.max(Math.abs(dx), Math.abs(dy));
    dx = (dx < 0 ? -1 : 1) * m;
    dy = (dy < 0 ? -1 : 1) * m;
  }
  if (center) return { x: a.x - Math.abs(dx), y: a.y - Math.abs(dy), w: Math.abs(dx) * 2, h: Math.abs(dy) * 2 };
  return { x: Math.min(a.x, a.x + dx), y: Math.min(a.y, a.y + dy), w: Math.abs(dx), h: Math.abs(dy) };
}
