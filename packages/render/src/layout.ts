/// <reference lib="dom" />
// Document → DOM/CSS flexbox (AD-5). Sizing/gap/position/text/effect rules are written once as declarations in css.ts
// (also used by codegen); here there is only element creation and applying declarations in a fixed order.
// Node elements do NOT use CSS `border` (padding-box = border-box for absolute x/y); strokes use an
// internal overlay + box-shadow (paint.ts) or an SVG overlay (shape.ts).
import type {
  DocumentFonts,
  IconGlyph,
  ResolvedBoardNode as BoardNode,
  ResolvedChildNode as ChildNode,
  ResolvedEllipseNode as EllipseNode,
  ResolvedFrameNode as FrameNode,
  ResolvedPathNode as PathNode,
  ResolvedRectNode as RectNode,
  ResolvedTextNode as TextNode,
} from '@lakar/schema';
import { cssFamily, documentFamily, textFont } from './fonts.js';
import { boardDecls, BOARD_DEFAULT_BACKGROUND, boxPaintDecls, childLayoutDecls, frameDecls, hugBoardChild, frameLayout, isClipText, radiusCss, runPaint, textDecls, textRunDecls, type ParentLayout } from './css.js';
import { applyDecls, applyEffects, applyTextFills, DEFAULT_ASSET_BASE, dropShadowFilters, applyFills, strokeOverlay } from './paint.js';
import { ellipseShape, fillLayer, pathShape, strokeSvg, type Shape } from './shape.js';
import { iconKey, renderIconElement } from './icon.js';
import { animationNeeds, compileAnimationCss, resolveAnimation, type AnimationCompileMode, type PresetTable } from './animation.js';
import { PART_ATTR, type MotionNeeds, type MotionPart } from './animation-css.js';
import { SWITCH_ATTR } from './state-css.js';
import { switchWords } from './switch-driver.js';

/** Node marker attribute in the DOM; the daemon uses it to screenshot board elements. */
export const NODE_ATTR = 'data-lakar-id';

type Dim = number | 'hug' | 'fill' | undefined;

/** Parent context: flow direction (`none` = all children absolute) and the `scrollY` shift of its children. */
type Parent = { layout: ParentLayout; scrollY: number };

/** Render context: image asset URL prefix, icon glyphs (key `lib/icon`) and the document's own fonts (v26). */
export type RenderContext = { assetBase: string; fonts?: DocumentFonts | undefined; icons: ReadonlyMap<string, IconGlyph>; keyframes?: Readonly<Record<string, any>>; presets?: PresetTable; animationMode?: AnimationCompileMode; animationTimeMs?: number; prototypeAnimations?: boolean; posterWhenReduced?: boolean; /** v27: states to show instead of the initial ones, by switch id. */ switchStates?: Readonly<Record<string, string>> };
const DEFAULT_CTX: RenderContext = { assetBase: DEFAULT_ASSET_BASE, icons: new Map() };

/** Mount a board into `root` (replaces its content). Board: flex column from the top left, fixed size (or hug height), always clips. */
export function mountBoardNode(board: BoardNode, root: HTMLElement, ctx: RenderContext = DEFAULT_CTX): HTMLElement {
  const d = root.ownerDocument;
  const el = d.createElement('div');
  el.setAttribute(NODE_ATTR, board.id);
  if (board.switches?.length) el.setAttribute(SWITCH_ATTR, switchWords(board.switches, ctx.switchStates));
  applyDecls(el.style, boardDecls(board));
  if (!paintFills(el.style, board.fills, { assetBase: ctx.assetBase, doc: d, width: board.width, height: typeof board.height === 'number' ? board.height : undefined }, needsOf(board, ctx))) el.style.background = BOARD_DEFAULT_BACKGROUND;
  appendChildren(d, el, board.children.map((c) => hugBoardChild(board, c)), { layout: 'column', scrollY: 0 }, undefined, ctx);
  const animated = compileAnimationCss(board, {
    keyframes: ctx.keyframes,
    presets: ctx.presets ?? {},
    mode: ctx.animationMode ?? 'canvas',
    ...(ctx.animationTimeMs !== undefined ? { timeMs: ctx.animationTimeMs } : {}),
    ...(ctx.prototypeAnimations !== undefined ? { prototype: ctx.prototypeAnimations } : {}),
    ...(ctx.posterWhenReduced ? { posterWhenReduced: true } : {}),
  });
  if (animated.css) {
    const style = d.createElement('style');
    style.setAttribute('data-lakar-animations', '');
    style.textContent = animated.css;
    root.replaceChildren(style, el);
  } else root.replaceChildren(el);
  return el;
}

/**
 * Mount a free node (v20, non-board child of a page) into `root` (replaces its content): no board background or clip, size
 * follows the node (number or hug). The page position (x/y) is the caller's — the node is rendered as a flow child in the
 * `data-lakar-root` wrapper. Returns the node element (with `data-lakar-id`), like `mountBoardNode`.
 */
export function mountRootNode(node: ChildNode, root: HTMLElement, ctx: RenderContext = DEFAULT_CTX): HTMLElement {
  const d = root.ownerDocument;
  const wrap = d.createElement('div');
  wrap.setAttribute('data-lakar-root', node.id);
  applyDecls(wrap.style, [
    ['position', 'relative'],
    ['display', 'flex'],
    ['flex-direction', 'column'],
    ['align-items', 'flex-start'],
    ['width', 'max-content'],
    ['height', 'max-content'],
    ['isolation', 'isolate'],
  ]);
  const { position: _position, x: _x, y: _y, ...flow } = node as ChildNode & { position?: unknown; x?: unknown; y?: unknown };
  appendChildren(d, wrap, [flow as ChildNode], { layout: 'column', scrollY: 0 }, undefined, ctx);
  const animated = compileAnimationCss(rootContainer(node), {
    keyframes: ctx.keyframes,
    presets: ctx.presets ?? {},
    mode: ctx.animationMode ?? 'canvas',
    ...(ctx.animationTimeMs !== undefined ? { timeMs: ctx.animationTimeMs } : {}),
    ...(ctx.prototypeAnimations !== undefined ? { prototype: ctx.prototypeAnimations } : {}),
    ...(ctx.posterWhenReduced ? { posterWhenReduced: true } : {}),
  });
  if (animated.css) {
    const style = d.createElement('style');
    style.setAttribute('data-lakar-animations', '');
    style.textContent = animated.css;
    root.replaceChildren(style, wrap);
  } else root.replaceChildren(wrap);
  return wrap.firstElementChild as HTMLElement;
}

/** Pseudo wrapper of a free node for the board based walkers (fonts, assets, icons, animations): one child = that node. */
export function rootContainer(node: ChildNode): BoardNode {
  return { type: 'board', id: node.id, name: node.name, x: 0, y: 0, width: 0, height: 'hug', children: [node] } as unknown as BoardNode;
}

const needsOf = (n: unknown, ctx: RenderContext): MotionNeeds | undefined => {
  const node = n as Parameters<typeof animationNeeds>[0];
  return node.animations?.length || (node as { stateStyles?: readonly unknown[] }).stateStyles?.length ? animationNeeds(node, ctx.keyframes, ctx.presets ?? {}) : undefined;
};
const markPart = (el: Element | undefined, part: MotionPart) => el?.setAttribute(PART_ATTR, part);

/** `applyFills`, with the bottom solid moved to `background-color` when a colour animation has to reach it. */
function paintFills(st: CSSStyleDeclaration, fills: RectNode['fills'], fc: Parameters<typeof applyFills>[2], needs: MotionNeeds | undefined): boolean {
  const bottom = fills?.[0];
  if (!needs?.liftFill || bottom?.type !== 'solid') return applyFills(st, fills, fc);
  applyFills(st, fills!.slice(1), fc);
  st.backgroundColor = bottom.color;
  return true;
}

function appendChildren(
  d: Document,
  el: HTMLElement,
  children: readonly ChildNode[],
  parent: Parent,
  gap: number | undefined,
  ctx: RenderContext,
): void {
  let flowIndex = 0;
  for (const c of children) {
    // Negative gap: CSS `gap` rejects values < 0 → margin on the 2nd and later flow children (childLayoutDecls). Absolute
    // children are skipped. Only flex row/column; grid ignores negative gap.
    let negativeGap: number | undefined;
    if (gap !== undefined && gap < 0 && (parent.layout === 'row' || parent.layout === 'column') && c.position !== 'absolute') {
      if (flowIndex > 0) negativeGap = gap;
      flowIndex++;
    }
    el.appendChild(renderChild(d, c, parent, ctx, negativeGap));
  }
}

function renderChild(d: Document, n: ChildNode, parent: Parent, ctx: RenderContext, negativeGap: number | undefined): HTMLElement {
  let el: HTMLElement;
  /** Leading filters (mask shape drop-shadow) that come before blur. */
  let filters: string[] = [];
  switch (n.type) {
    case 'frame':
      el = renderFrame(d, n, ctx);
      break;
    case 'text':
      el = renderText(d, n, ctx);
      // Glyphs painted by background layers: their shadows follow the glyph shapes through a filter, behind the paint.
      if (isClipText(n)) filters = dropShadowFilters(n.shadows);
      break;
    case 'rect':
      el = renderBox(d, n, radiusCss(n.radius), ctx);
      break;
    case 'ellipse': {
      const shape = ellipseShape(n);
      if (shape === 'box') el = renderBox(d, n, '50%', ctx);
      else {
        el = renderShape(d, n, shape === 'empty' ? undefined : shape, ctx);
        if (shape !== 'empty') filters = dropShadowFilters(n.shadows);
      }
      break;
    }
    case 'path':
      el = renderShape(d, n, pathShape(n), ctx);
      filters = dropShadowFilters(n.shadows);
      break;
    case 'icon':
      el = renderIconElement(d, n, ctx.icons.get(iconKey(n.lib, n.icon)), NODE_ATTR, needsOf(n, ctx)?.iconColor);
      // Drop shadow follows the glyph shape (like path); inner/spread are not supported.
      filters = dropShadowFilters(n.shadows);
      break;
  }
  applyDecls(el.style, childLayoutDecls(n, parent.layout, { negativeGap }));
  // Shared effects (text/icon included) + parent scrollY shift before the rotation.
  const perspective = (n.animations ?? [])
    .map((a) => resolveAnimation(a, ctx.keyframes, ctx.presets ?? {})?.perspective)
    .find((v): v is number => typeof v === 'number');
  applyEffects(el, n, parent.scrollY, filters, perspective, ctx.assetBase);
  return el;
}

/**
 * Box paint (full frame/rect/ellipse): fills → stacked background, radius, box-shadow (outer stroke +
 * shadows). Returns the inner stroke overlay that must be appended LAST (above the children).
 */
function paintBox(
  el: HTMLElement,
  n: Pick<RectNode, 'fills' | 'stroke' | 'shadows' | 'width' | 'height'>,
  radius: string | undefined,
  ctx: RenderContext,
): HTMLElement | undefined {
  const needs = needsOf(n, ctx);
  paintFills(el.style, n.fills, fillContext(el.ownerDocument, n, ctx), needs);
  applyDecls(el.style, boxPaintDecls(n, radius));
  const overlay = n.stroke ? strokeOverlay(el.ownerDocument, n.stroke, radius, (n as { clip?: unknown }).clip === true) : undefined;
  if (needs?.strokePart) markPart(overlay, 'stroke');
  return overlay;
}

/** Node fill context: box size only when fixed (number); hug/fill → default mesh bitmap. */
function fillContext(d: Document, n: { width?: Dim; height?: Dim }, ctx: RenderContext) {
  return { assetBase: ctx.assetBase, doc: d, width: typeof n.width === 'number' ? n.width : undefined, height: typeof n.height === 'number' ? n.height : undefined };
}

/** rect and ellipse without arc: CSS box. */
function renderBox(d: Document, n: RectNode | EllipseNode, radius: string | undefined, ctx: RenderContext): HTMLElement {
  const el = d.createElement('div');
  el.setAttribute(NODE_ATTR, n.id);
  el.style.position = 'relative'; // reference for the stroke overlay
  const overlay = paintBox(el, n, radius, ctx);
  if (overlay) el.appendChild(overlay);
  return el;
}

/** Arc ellipse and path: masked fill layer + SVG stroke overlay. `shape` undefined = nothing drawn. */
function renderShape(d: Document, n: EllipseNode | PathNode, shape: Shape | undefined, ctx: RenderContext): HTMLElement {
  const el = d.createElement('div');
  el.setAttribute(NODE_ATTR, n.id);
  el.style.position = 'relative';
  if (!shape) return el;
  // Mesh on a shape follows the same mask (masked fill layer).
  const layer = fillLayer(d, shape);
  const needs = needsOf(n, ctx);
  // A colour animation needs the layer even when the shape has no fill of its own.
  if (paintFills(layer.style, n.fills, fillContext(d, n, ctx), needs) || needs?.liftFill) el.appendChild(layer);
  const stroke = n.stroke ? strokeSvg(d, shape, n.stroke) : undefined;
  if (needs?.fillPart) markPart(layer, 'fill');
  if (needs?.strokePart) markPart(stroke?.lastElementChild ?? undefined, 'stroke');
  // `paint-order` stroke before fill (AD-14): the stroke overlay goes below the fill layer.
  if (stroke) el.insertBefore(stroke, shape.strokeUnder ? el.firstChild : null);
  return el;
}

function renderFrame(d: Document, n: FrameNode, ctx: RenderContext): HTMLElement {
  const el = d.createElement('div');
  el.setAttribute(NODE_ATTR, n.id);
  applyDecls(el.style, frameDecls(n));
  const overlay = paintBox(el, n, radiusCss(n.radius), ctx);
  appendChildren(d, el, n.children, { layout: frameLayout(n), scrollY: n.scrollY ?? 0 }, n.gap, ctx);
  // Inner stroke above the children (like Figma), not affected by scrollY.
  if (overlay) el.appendChild(overlay);
  return el;
}

function renderText(d: Document, n: TextNode, ctx: RenderContext): HTMLElement {
  const el = d.createElement('div');
  el.setAttribute(NODE_ATTR, n.id);
  el.dataset.lakarText = '';
  // One registered family, no generic fallback (cssFamily); the rest from css.ts.
  const family = (name: string) => cssFamily(documentFamily(ctx.fonts, name));
  applyDecls(el.style, textDecls(n, family(textFont(n).family)));
  applyTextFills(el.style, n, fillContext(d, n, ctx));
  // v15: `runs` splits content into plain text + one <span> per styled range (ordered, non overlapping).
  const runs = n.runs;
  if (!runs?.length) {
    el.textContent = n.content;
    return el;
  }
  let pos = 0;
  for (const run of runs) {
    if (run.start > pos) el.appendChild(d.createTextNode(n.content.slice(pos, run.start)));
    const span = d.createElement('span');
    const fam = typeof run.style.family === 'string' ? family(run.style.family) : undefined;
    const style = runPaint(run.style, n);
    applyDecls(span.style, textRunDecls(style, fam));
    applyTextFills(span.style, style, { assetBase: ctx.assetBase, doc: d });
    span.textContent = n.content.slice(run.start, run.start + run.length);
    el.appendChild(span);
    pos = run.start + run.length;
  }
  if (pos < n.content.length) el.appendChild(d.createTextNode(n.content.slice(pos)));
  return el;
}
