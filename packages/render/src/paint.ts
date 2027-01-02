/// <reference lib="dom" />
// Shared visual properties → DOM (Design Notes story 8), used by board/frame/rect/ellipse/path/text/icon. Node elements
// NEVER get CSS `border`: inner stroke ink uses an internal overlay (without data-lakar-id), outer ink uses
// box-shadow spread. All values and declarations come from the single mapping in css.ts (AD-5);
// what remains here is only the mesh bitmap (canvas) and applying to the DOM.
import type { ResolvedFill as Fill, ResolvedShadow as Shadow } from '@lakar/schema';
import { DEFAULT_ASSET_BASE, dropShadowFilterList, effectDecls, fillLayerCss, fillsBlendModeCss, isClipText, strokeOverlayDecls, textClipDecls, type CssDecl, type EffectsLike, type StrokeLike } from './css.js';
import { meshLayer } from './effects.js';

export { boxShadowWithStrokeCss as boxShadowCss, DEFAULT_ASSET_BASE, DROP_SHADOW_BLUR_FACTOR } from './css.js';

/** Image asset URL: `assetBase` + sha256 (same format as the image layer in css.ts). */
export const assetUrl = (assetBase: string, assetId: string): string => `${assetBase}${assetId}`;

/** Fill layer context: asset prefix, DOM document (mesh canvas), and box size when already fixed (px). */
export type FillContext = { assetBase: string; doc?: Document | undefined; width?: number | undefined; height?: number | undefined };

/** Apply declarations to the element style (order kept; later declarations override earlier ones). */
export function applyDecls(st: CSSStyleDeclaration, decls: readonly CssDecl[]): void {
  for (const [p, v] of decls) st.setProperty(p, v);
}

/** One fill → one CSS `background` layer: mesh → canvas bitmap; others from css.ts. */
function fillLayer(f: Fill, fc: FillContext): string {
  if (f.type === 'mesh') {
    if (!fc.doc) throw new Error('a mesh fill needs a DOM document (canvas 2D)');
    return meshLayer(f, fc.width, fc.height, fc.doc);
  }
  return fillLayerCss(f, fc.assetBase ?? DEFAULT_ASSET_BASE)!;
}

/** fills → stacked CSS `background`: `fills[0]` at the bottom (CSS: the first layer is on top). */
export function fillsBackground(fills: readonly Fill[] | undefined, ctx: string | FillContext): string | undefined {
  if (!fills || fills.length === 0) return undefined;
  const fc = typeof ctx === 'string' ? { assetBase: ctx } : ctx;
  return fills
    .map((f) => fillLayer(f, fc))
    .reverse()
    .join(', ');
}

/** `background-blend-mode` per layer (see css.ts `fillsBlendModeCss`). */
export const fillsBlendMode = (fills: readonly Fill[] | undefined): string | undefined => fillsBlendModeCss(fills);

/** Apply fills to the element style: `background` + `background-blend-mode` (when there is noise). */
export function applyFills(st: CSSStyleDeclaration, fills: readonly Fill[] | undefined, fc: FillContext): boolean {
  const bg = fillsBackground(fills, fc);
  if (!bg) return false;
  st.background = bg;
  const blend = fillsBlendMode(fills);
  if (blend) st.backgroundBlendMode = blend;
  return true;
}

/** Glyph paint (v26): layered `fills` clipped to the glyphs; changes nothing without layered fills. */
export function applyTextFills(st: CSSStyleDeclaration, n: { readonly fills?: readonly Fill[] | undefined; readonly background?: unknown }, fc: FillContext): void {
  if (!isClipText(n)) return;
  applyDecls(st, textClipDecls(n.fills!.map((f) => fillLayer(f, fc)).reverse(), fillsBlendMode(n.fills), n.background));
}

/** Mask shape (arc ellipse, path): drop → `drop-shadow()`; spread and inner are not supported. */
export const dropShadowFilters = (shadows: readonly Shadow[] | undefined): string[] => dropShadowFilterList(shadows);

/**
 * Inner box stroke overlay: an internal div with the `strokeOverlayDecls` declarations, appended last
 * (above the children). No inner part → undefined.
 */
export function strokeOverlay(d: Document, s: StrokeLike, radius: string | undefined, clipped = false): HTMLElement | undefined {
  const decls = strokeOverlayDecls(s, radius, clipped);
  if (!decls) return undefined;
  const el = d.createElement('div');
  applyDecls(el.style, decls);
  return el;
}

/** Shared child node effects (text/icon included). */
export type Effects = EffectsLike;

/** Each element's transform without the v26 matrix: applied briefly while measuring, so measurements = layout boxes. */
const layoutTransforms = new WeakMap<Element, CssDecl[]>();

/** Applies `effectDecls` (opacity, blend, filter, backdrop, clip shape, mask, transform). */
export function applyEffects(el: HTMLElement, e: Effects, scrollY: number, filters: readonly string[] = [], perspective?: number, assetBase?: string): void {
  applyDecls(el.style, effectDecls(e, scrollY, filters, perspective, assetBase));
  if (e.transform !== undefined) layoutTransforms.set(el, effectDecls({ rotation: e.rotation, flipX: e.flipX, flipY: e.flipY }, scrollY, [], perspective));
}

/**
 * Runs `measure` with the v26 `transform` matrix (scale, skew, 3D) removed from `els`, then restores it. The matrix is
 * visual only; rotation, flips and scroll are still measured as before.
 */
export function withLayoutTransforms<T>(els: Iterable<HTMLElement>, measure: () => T): T {
  const restore: (() => void)[] = [];
  for (const el of els) {
    const decls = layoutTransforms.get(el);
    if (!decls) continue;
    const { transform, transformOrigin } = el.style;
    restore.push(() => Object.assign(el.style, { transform, transformOrigin }));
    el.style.transform = '';
    el.style.transformOrigin = '';
    applyDecls(el.style, decls);
  }
  try {
    return measure();
  } finally {
    for (const r of restore) r();
  }
}
