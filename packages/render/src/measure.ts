/// <reference lib="dom" />
// DOM measurement of the render result (AD-5): the only source of bounds and text lines.
import { NODE_ATTR } from './layout.js';
import { withLayoutTransforms } from './paint.js';

import type { BoardMeasure, NodeBounds, TextMeasure } from '@lakar/ports';

// Measurement result types are defined in ports (shared with check and daemon).
export type { BoardMeasure, NodeBounds, TextMeasure };

const half = (v: number) => Math.round(v * 2) / 2;

/** Measure a mounted board (call after `fonts.ready` + 2 rAF). */
export function measureBoard(el: HTMLElement): BoardMeasure {
  return withLayoutTransforms([el, ...el.querySelectorAll<HTMLElement>(`[${NODE_ATTR}]`)], () => measure(el));
}

function measure(el: HTMLElement): BoardMeasure {
  const origin = el.getBoundingClientRect();
  const nodes: NodeBounds[] = [];
  const texts: TextMeasure[] = [];
  for (const n of el.querySelectorAll<HTMLElement>(`[${NODE_ATTR}]`)) {
    const id = n.getAttribute(NODE_ATTR)!;
    const r = n.getBoundingClientRect();
    nodes.push({ id, x: r.left - origin.left, y: r.top - origin.top, width: r.width, height: r.height });
    if (n.dataset.lakarText !== undefined) texts.push({ id, ...measureLines(n, r.height, origin) });
  }
  return { width: origin.width, height: origin.height, nodes, texts };
}

/**
 * Lines = number of distinct `top` values (rounded to 0.5px) from `Range.getClientRects()` of the text node.
 * Ink = union of the Range boxes of each run of non space characters (trailing/wrapping spaces add no width),
 * relative to the board; each box is normalized vertically to the line box (glyph box center ± line-height/2).
 */
function measureLines(el: HTMLElement, height: number, origin: DOMRect): Omit<TextMeasure, 'id'> {
  const tops = new Set<number>();
  const range = el.ownerDocument.createRange();
  const css = parseFloat(el.ownerDocument.defaultView!.getComputedStyle(el).lineHeight);
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  // `maxLines` (v26): lines after the ellipsis still have Range boxes but are not visible.
  const clamped = el.style.getPropertyValue('-webkit-line-clamp') !== '';
  const end = el.getBoundingClientRect().bottom;
  const shown = (r: DOMRect) => !clamped || r.top + r.height / 2 < end;
  for (const child of el.childNodes) {
    if (child.nodeType !== 3 /* TEXT_NODE */) continue;
    range.selectNodeContents(child);
    for (const r of range.getClientRects()) if (shown(r)) tops.add(half(r.top));
    const data = (child as Text).data;
    for (const m of data.matchAll(/\S+/gu)) {
      range.setStart(child, m.index);
      range.setEnd(child, m.index + m[0].length);
      for (const r of range.getClientRects()) {
        if ((r.width <= 0 && r.height <= 0) || !shown(r)) continue;
        const cy = r.top + r.height / 2;
        const h = Number.isFinite(css) ? css : r.height;
        x0 = Math.min(x0, r.left);
        x1 = Math.max(x1, r.right);
        y0 = Math.min(y0, cy - h / 2);
        y1 = Math.max(y1, cy + h / 2);
      }
    }
  }
  range.detach();
  const lines = tops.size;
  const lineHeight = Number.isFinite(css) ? css : lines > 0 ? height / lines : 0;
  const out: Omit<TextMeasure, 'id'> = { lines, lineHeight };
  if (x1 > x0) out.ink = { x: x0 - origin.left, y: y0 - origin.top, width: x1 - x0, height: y1 - y0 };
  return out;
}
