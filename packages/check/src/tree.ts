// Board tree traversal (document order) for the check rules. Pure.
import type { ResolvedBoardNode as BoardNode, ResolvedChildNode as ChildNode, ResolvedFrameNode as FrameNode } from '@lakar/schema';
import type { BoardMeasure, NodeBounds, TextMeasure } from '@lakar/ports';
import { isSkeletonName } from '@lakar/schema';

export type Container = BoardNode | FrameNode;
export type Rect = { x: number; y: number; width: number; height: number };

/** Toleransi pembulatan (px). */
export const TOLERANCE = 0.5;

export const area = (r: Rect): number => Math.max(0, r.width) * Math.max(0, r.height);
export const bottom = (r: Rect): number => r.y + r.height;
export const right = (r: Rect): number => r.x + r.width;

/** Flow (non-absolute) children of a parent: a board is always a column; frame `layout` defaults to `none`. */
export function isFlowChild(parent: Container, child: ChildNode): boolean {
  const layout = parent.type === 'board' ? 'column' : (parent.layout ?? 'none');
  return layout !== 'none' && child.position !== 'absolute';
}

export const named = (n: { name: string }, prefix: string): boolean => n.name.startsWith(prefix);

/** Context of one board: bounds per id and document order. */
export type BoardContext = {
  board: BoardNode;
  measure: BoardMeasure;
  boardRect: Rect;
  bounds: ReadonlyMap<string, NodeBounds>;
  /** id → document order index (board = 0). */
  order: ReadonlyMap<string, number>;
  /** All child nodes, document order. */
  nodes: readonly ChildNode[];
  parentOf: ReadonlyMap<string, Container>;
  /** Measured text ink (text id → glyph box relative to the board); no entry = use bounds. */
  ink: ReadonlyMap<string, Rect>;
  /** Text measurements per id (lines, line height). */
  textMeasure: ReadonlyMap<string, TextMeasure>;
};

export function boardContext(board: BoardNode, measure: BoardMeasure): BoardContext {
  const order = new Map<string, number>([[board.id, 0]]);
  const nodes: ChildNode[] = [];
  const parentOf = new Map<string, Container>();
  const walk = (parent: Container) => {
    for (const c of parent.children) {
      order.set(c.id, order.size);
      nodes.push(c);
      parentOf.set(c.id, parent);
      if (c.type === 'frame') walk(c);
    }
  };
  walk(board);
  return {
    board,
    measure,
    boardRect: { x: 0, y: 0, width: measure.width, height: measure.height },
    bounds: new Map(measure.nodes.map((n) => [n.id, n])),
    order,
    nodes,
    parentOf,
    ink: new Map(measure.texts.flatMap((t) => (t.ink ? [[t.id, t.ink] as const] : []))),
    textMeasure: new Map(measure.texts.map((t) => [t.id, t])),
  };
}

/**
 * Board copy without `[Skeleton] …` placeholder subtrees (spec-skeleton-live-build): check rules do not judge
 * placeholders that are not filled yet (an empty frame with minHeight is not a spacer, twin section, or component height). A board
 * without skeletons is returned as is. Render measurements (`measure`) stay: placeholders still take room.
 */
export function withoutSkeletons(board: BoardNode): BoardNode {
  let found = false;
  /** Children without placeholders; a wrapper holding only placeholders (e.g. `Page` in a skeleton execute) is skipped too. */
  const prune = <T extends Container>(p: T): T | undefined => {
    const kids: ChildNode[] = [];
    let dropped = false;
    for (const c of p.children) {
      if (isSkeletonName(c.name)) {
        found = dropped = true;
        continue;
      }
      const k = c.type === 'frame' ? prune(c) : c;
      if (k) kids.push(k);
      else dropped = true;
    }
    if (dropped && !kids.length && p.type === 'frame') return undefined;
    return { ...p, children: kids } as T;
  };
  const out = prune(board);
  return found && out ? out : board;
}

/** Ancestors of `n` from the direct parent up to the board (inclusive). */
export function ancestors(ctx: BoardContext, n: { id: string }): Container[] {
  const out: Container[] = [];
  for (let p = ctx.parentOf.get(n.id); p; p = ctx.parentOf.get(p.id)) out.push(p);
  return out;
}

/** Ink box of a text (measured ink, or bounds when none). */
export function inkRect(ctx: BoardContext, n: { id: string }): Rect | undefined {
  return ctx.ink.get(n.id) ?? ctx.bounds.get(n.id);
}

/** `a` contains `b` (rounding tolerance). */
export function contains(a: Rect, b: Rect, tol = TOLERANCE): boolean {
  return b.x >= a.x - tol && b.y >= a.y - tol && right(b) <= right(a) + tol && bottom(b) <= bottom(a) + tol;
}

/** Union of two boxes. */
export function union(a: Rect, b: Rect): Rect {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, width: Math.max(right(a), right(b)) - x, height: Math.max(bottom(a), bottom(b)) - y };
}

/** All descendants of `n` (without `n`). */
export function descendants(n: ChildNode): ChildNode[] {
  if (n.type !== 'frame') return [];
  const out: ChildNode[] = [];
  for (const c of n.children) out.push(c, ...descendants(c));
  return out;
}

/** Short number for finding text (at most 1 decimal). */
export const num = (v: number): string => String(Math.round(v * 10) / 10);

/** Quotes text content, cut to 40 characters. */
export function quote(s: string): string {
  const chars = [...s];
  return JSON.stringify(chars.length > 40 ? `${chars.slice(0, 40).join('')}…` : s);
}

/** Intersection of two rectangles; undefined when empty (width or height ≤ 0). */
export function intersect(a: Rect, b: Rect): Rect | undefined {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const w = Math.min(right(a), right(b)) - x;
  const h = Math.min(bottom(a), bottom(b)) - y;
  return w > 0 && h > 0 ? { x, y, width: w, height: h } : undefined;
}

/**
 * Visible part of `n`: bounds ∩ every `clip:true` ancestor frame ∩ board (always clips).
 * undefined when it has no size or is not visible at all.
 */
export function visibleRect(ctx: BoardContext, n: ChildNode): Rect | undefined {
  const r = ctx.bounds.get(n.id);
  let vis = r ? intersect(r, ctx.boardRect) : undefined;
  for (let p = ctx.parentOf.get(n.id); vis && p && p.type === 'frame'; p = ctx.parentOf.get(p.id)) {
    if (p.clip !== true) continue;
    const pr = ctx.bounds.get(p.id);
    vis = pr ? intersect(vis, pr) : undefined;
  }
  return vis;
}
