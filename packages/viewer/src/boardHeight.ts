// `height:'hug'` board height in the viewer (spec-board-hug-height). A hug board's height is not stored in the document; the canvas
// measures it from the live DOM (or the screenshot PNG) and then all board geometry (frame, selection, handles, camera, markers,
// export) uses that measured number. Pure.
import { HUG_VIEWPORT_HEIGHT } from '@lakar/render';

/** Temporary height of a hug board not measured yet (same as the daemon's initial render viewport). */
export const HUG_PENDING_HEIGHT = HUG_VIEWPORT_HEIGHT;

/** Board with a resolved height: a number, plus a `hug` marker when the height follows the content. */
export type MeasuredHeight = { height: number; hug?: true };

/**
 * Document board → canvas board: `height:'hug'` is replaced by the measured height from `heights` (not measured →
 * `HUG_PENDING_HEIGHT`) and marked `hug: true`; a board with a numeric height is returned as is (same identity).
 */
export function measuredBoards<B extends { id: string; height?: unknown }>(boards: readonly B[], heights: ReadonlyMap<string, number>): (Omit<B, 'height'> & MeasuredHeight)[] {
  return boards.map((b) => {
    if (b.height !== 'hug') return b as unknown as Omit<B, 'height'> & MeasuredHeight;
    return { ...b, height: heights.get(b.id) ?? HUG_PENDING_HEIGHT, hug: true as const };
  });
}

/** Height map with entry `id` = `h` (rounded to 0.01); the same map when unchanged (setState without a render). */
export function withHeight(m: ReadonlyMap<string, number>, id: string, h: number): ReadonlyMap<string, number> {
  const v = Math.round(h * 100) / 100;
  if (!Number.isFinite(v) || m.get(id) === v) return m;
  return new Map(m).set(id, v);
}
