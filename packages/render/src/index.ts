/// <reference lib="dom" />
// Pure render: (resolved) document → DOM (AD-5, AD-6).
// ONLY `import type` from outside the package and relative `./x.js` imports: dist/*.js is loaded as is as a
// module in a Chromium page (and later browser B), without a bundler, without Node APIs.
// The document received already has its tokens resolved by the daemon through the `resolveDocument` pipeline (AD-10), hence the `Resolved*` types.
import type { IconGlyph, ResolvedBoardNode as BoardNode, ResolvedDocument as LakarDocument } from '@lakar/schema';
import { codePointLabel, fontKey, fontRequests, loadFaces, missingFaces, runOnlyFonts, uncoveredGlyphs, usedFaces, type FontFaceSource, type FontRequest } from './fonts.js';
import { assetIds, decodeAssets, decodeDataUrls, inlineDataUrls } from './assets.js';
import { mountBoardNode, mountRootNode, rootContainer } from './layout.js';
import { glyphMap, iconKey, iconRefs } from './icon.js';
import { DEFAULT_ASSET_BASE } from './paint.js';
import { measureBoard, type BoardMeasure } from './measure.js';
import type { AnimationCompileMode, PresetTable } from './animation.js';

export const PACKAGE = '@lakar/render';
export { NODE_ATTR } from './layout.js';
export {
  DEFAULT_FONT,
  documentFaces,
  documentFamily,
  fontFaceInit,
  fontRequests,
  fontKey,
  parseUnicodeRange,
  runOnlyFonts,
  uncoveredGlyphs,
  usedFaces,
  type DocumentFaceSource,
  type FontFaceSource,
  type FontRequest,
  type FontStyle,
  type UncoveredGlyph,
} from './fonts.js';
export { assetIds } from './assets.js';
export { DEFAULT_ICON_COLOR, DEFAULT_ICON_STROKE_WIDTH, customIconGlyph, glyphMap, iconKey, iconRefs, type IconRef } from './icon.js';
export { DEFAULT_ASSET_BASE, DROP_SHADOW_BLUR_FACTOR } from './paint.js';
export { ellipseShape, pathShape, shapeFillLayerDecls, strokeSvgSpec, svgPaint, type Shape, type ViewBox } from './shape.js';
export { iconColor, iconSvgSpec } from './icon.js';
export { vectorToSvg, type SvgDropped, type SvgExport } from './svg.js';
export { ignoredStylesForUpdates, type IgnoredStyle, type IgnoredStyleReason, type UpdatePatchLike } from './ignored-styles.js';
export { IDENTITY, PathDataError, arcToCubics, flattenArcs, isIdentity, multiply, parsePath, pathBounds, serializePath, transformPath, type Matrix, type PathSeg } from './path-data.js';
// Single CSS mapping (AD-5): used by render, viewer Copy as, and codegen.
export {
  BOARD_DEFAULT_BACKGROUND,
  boardDecls,
  hugBoardChild,
  boxPaintDecls,
  boxShadowWithStrokeCss,
  childLayoutDecls,
  clipPathCss,
  codeBackgroundDecls,
  codeTextFillDecls,
  DEFAULT_TEXT_COLOR,
  dropShadowFilterList,
  effectDecls,
  effectiveSizing,
  fillLayerCss,
  fillsBlendModeCss,
  filterFunctionsCss,
  isClipText,
  maskDecls,
  textPaint,
  frameDecls,
  frameLayout,
  runPaint,
  strokeOverlayDecls,
  textDecls,
  textRunDecls,
  decorationCss,
  textWrapMode,
  strokeBeforeFill,
  vectorSvgAttrs,
  type SvgAttr,
  type VectorLike,
  type VectorSvgAttrs,
  tokenValueCss,
  type ChildLike,
  type EffectsLike,
  type FillLike,
  type FrameLike,
  type ParentLayout,
  type SizingLike,
  type StrokeLike,
  type SvgSpec,
  type TextLike,
  ALIGN,
  backgroundCss,
  boxShadowsCss,
  colorCss,
  cssVarName,
  fontFamilyCss,
  fontWeightCss,
  gradientLayerCss,
  gridLineCss,
  gridTemplateCss,
  gridTrackCss,
  isTokenRef,
  JUSTIFY,
  lengthCss,
  letterSpacingCss,
  lineHeightCss,
  paddingCss,
  percentCss,
  radiusCss,
  shadowCss,
  stopsCss,
  strokeBorderDecls,
  textShadowCss,
  textShadowItemCss,
  tagResetDecls,
  tokenVar,
  type CssDecl,
  type PaintLike,
  type ShadowLike,
  type StopLike,
  type TokenRef,
} from './css.js';
// CSS variables import (token-theme epic story 2): reverse of cssVarName, used by execute (through the daemon) and the viewer.
export { CSS_IMPORT_MODE_NAME, CSS_IMPORT_TOKEN_NAME, parseCssColor, parseCssVariables } from './css-vars.js';
// AD-5 reverse tables (paste-vector epic story 4): computed style → schema values, used by the daemon HTML importer.
export {
  BLEND_MODES,
  alignFromCss,
  blendFromCss,
  blurFromFilterCss,
  boxShadowsFromCss,
  cssColorHex,
  cssPx,
  fontWeightFromCss,
  gradientFromCss,
  gridPlacementFromCss,
  gridTemplateFromCss,
  gridTracksFromPx,
  isClearHex,
  justifyFromCss,
  letterSpacingFromCss,
  lineHeightFromCss,
  radiusFromCss,
  rotationFromTransformCss,
  splitTopLevel,
  textAlignFromCss,
  textShadowsFromCss,
  type GradientFill,
  type PlacementValue,
  type ShadowValue,
  type StopValue,
  type TrackValue,
  boxLengthFromCss,
  clipPathFromCss,
  filtersFromCss,
  fontSettingsFromCss,
  fullGradientFromCss,
  maskFromCss,
  placedGradientFromCss,
  placementFromCss,
  transformFromCss,
  type BoxLengthValue,
  type PlacementFill,
} from './css-reverse.js';
export { measureBoard, type BoardMeasure, type NodeBounds, type TextMeasure } from './measure.js';
export { PART_ATTR, type MotionNeeds, type MotionPart } from './animation-css.js';
export { startMotion, type MotionOptions, type MotionSpec } from './motion-driver.js';
export { SWITCH_ATTR } from './state-css.js';
export { startStates, type ClickAction } from './switch-page.js';
export { startSwitches, switchWords, type SwitchDriver, type SwitchOptions, type SwitchSpec } from './switch-driver.js';
export {
  animationNeeds,
  animationPosterTime,
  compileAnimationCss,
  evaluateAnimation,
  evaluateAnimations,
  DEFAULT_PAGE_RANGE,
  DEFAULT_VIEW_RANGE,
  hasInViewAnimations,
  motionSpecs,
  resolveAnimation,
  restPose,
  usesRichMotion,
  type AnimationCompileMode,
  type AnimationCompileOptions,
  type AnimationIndexEntry,
  type AnimationPose,
  type AnimationWarning,
  type CompiledAnimations,
  type PresetTable,
  type ResolvedAnimation,
} from './animation.js';

/** Chromium arguments shared by the daemon and the test harness (golden stability). */
export const CHROMIUM_ARGS: readonly string[] = ['--font-render-hinting=none', '--force-color-profile=srgb', '--disable-lcd-text'];

/** Result of `renderBoard`, serializable across `page.evaluate` (not an exception). */
export type RenderResult =
  | { ok: true; measure: BoardMeasure }
  | { ok: false; code: 'FONT_MISSING'; missing: FontRequest[]; message: string; /** The font loads, but lacks some characters. */ glyphs?: true }
  | { ok: false; code: 'NOT_FOUND'; assets: string[]; message: string }
  | { ok: false; code: 'ICON_UNKNOWN'; icons: string[]; message: string };

export function findBoard(doc: LakarDocument, boardId: string): BoardNode | undefined {
  for (const p of doc.pages) for (const b of p.children) if (b.id === boardId && b.type === 'board') return b;
  return undefined;
}

/** Page child render target (v20): a board, or a free node with its pseudo wrapper for the font/asset walkers. */
type RenderTarget = { kind: 'board'; board: BoardNode } | { kind: 'root'; node: ChildNode; board: BoardNode };
function findTarget(doc: LakarDocument, id: string): RenderTarget | undefined {
  for (const p of doc.pages)
    for (const r of p.children) {
      if (r.id !== id) continue;
      return r.type === 'board' ? { kind: 'board', board: r } : { kind: 'root', node: r as unknown as ChildNode, board: rootContainer(r as never) as unknown as BoardNode };
    }
  return undefined;
}
const mountTarget = (t: RenderTarget, root: HTMLElement, ctx: Parameters<typeof mountBoardNode>[2]): HTMLElement =>
  t.kind === 'board' ? mountBoardNode(t.board as never, root, ctx) : mountRootNode(t.node as never, root, ctx);

/** Initial viewport height of a `height:'hug'` board (before mount; the final height = measured). */
export const HUG_VIEWPORT_HEIGHT = 900;

/**
 * Board render viewport before mount (layout and golden stability): the board size; a `height:'hug'` board uses
 * `HUG_VIEWPORT_HEIGHT`, then the caller matches the viewport to the measured height before the screenshot.
 */
export function boardViewport(b: { readonly width: number; readonly height: number | 'hug' }): { width: number; height: number } {
  return { width: Math.max(1, Math.ceil(b.width)), height: Math.max(1, Math.ceil(typeof b.height === 'number' ? b.height : HUG_VIEWPORT_HEIGHT)) };
}

/** Initial viewport width of a free node that is hug/without a numeric width; the wrapper is max-content, this is only the initial layout space. */
export const FREE_ROOT_VIEWPORT_WIDTH = 1440;

/**
 * Initial render viewport for a page root (board or v20 free node). A board uses its fixed size; a hug free node
 * uses generous space, then the caller matches the viewport to the measurement before the screenshot.
 */
export function pageRootViewport(root: { readonly type?: unknown; readonly width?: unknown; readonly height?: unknown }): { width: number; height: number } {
  if (root.type === 'board' && typeof root.width === 'number') return boardViewport({ width: root.width, height: root.height === 'hug' ? 'hug' : typeof root.height === 'number' ? root.height : HUG_VIEWPORT_HEIGHT });
  const width = typeof root.width === 'number' && Number.isFinite(root.width) ? Math.max(FREE_ROOT_VIEWPORT_WIDTH, Math.ceil(root.width)) : FREE_ROOT_VIEWPORT_WIDTH;
  const height = typeof root.height === 'number' && Number.isFinite(root.height) ? Math.max(1, Math.ceil(root.height)) : HUG_VIEWPORT_HEIGHT;
  return { width, height };
}

/**
 * Replace the content of `root` with the DOM of board `boardId` (without loading fonts). Returns the board element.
 * `icons` = glyph data (JSON); an icon without a glyph → an empty element of its size.
 */
export function mountBoard(
  doc: LakarDocument,
  boardId: string,
  root: HTMLElement,
  opts: { assetBase?: string; icons?: readonly IconGlyph[]; presets?: PresetTable; animationMode?: AnimationCompileMode; animationTimeMs?: number; prototypeAnimations?: boolean; posterWhenReduced?: boolean; switchStates?: Readonly<Record<string, string>> } = {},
): HTMLElement {
  const target = findTarget(doc, boardId);
  if (!target) throw new Error(`board ${boardId} does not exist`);
  return mountTarget(target, root, { assetBase: opts.assetBase ?? DEFAULT_ASSET_BASE, icons: glyphMap(opts.icons, doc.icons), fonts: doc.fonts, keyframes: doc.keyframes ?? {}, ...(opts.presets ? { presets: opts.presets } : {}), ...(opts.animationMode ? { animationMode: opts.animationMode } : {}), ...(opts.animationTimeMs !== undefined ? { animationTimeMs: opts.animationTimeMs } : {}), ...(opts.prototypeAnimations !== undefined ? { prototypeAnimations: opts.prototypeAnimations } : {}), ...(opts.posterWhenReduced ? { posterWhenReduced: true } : {}), ...(opts.switchStates ? { switchStates: opts.switchStates } : {}) });
}

const describe = (r: FontRequest) => `${r.family} ${r.weight} ${r.style}`;
const fontMissing = (missing: FontRequest[], why: string): RenderResult => ({
  ok: false,
  code: 'FONT_MISSING',
  missing,
  message: `${why}: ${missing.map(describe).join(', ')}`,
});

const nextFrame = (w: Window) => new Promise<void>((r) => w.requestAnimationFrame(() => r()));

/**
 * Render + measure a board. Flow: check the glyph of every icon node (`opts.icons`, incomplete → ICON_UNKNOWN)
 * → check a face for every text variant → check glyph coverage (`unicode-range`, except `allowGlyphs`)
 * → load faces → load + decode image assets (failure → NOT_FOUND) → mount → decode effect bitmaps (data URLs; failure ignored) →
 * `fonts.ready` + 2 rAF → re-verify `loaded` status → measure.
 * Missing board → exception (not FONT_MISSING).
 */
export async function renderBoard(
  doc: LakarDocument,
  boardId: string,
  root: HTMLElement,
  opts: {
    fonts: readonly FontFaceSource[];
    assetBase?: string | undefined;
    icons?: readonly IconGlyph[] | undefined;
    /** Code points allowed outside font coverage (step 1b). Only for check measurement; PNG does not use it. */
    allowGlyphs?: readonly number[] | undefined;
    presets?: PresetTable | undefined;
    animationMode?: AnimationCompileMode | undefined;
    animationTimeMs?: number | undefined;
    prototypeAnimations?: boolean | undefined;
    /** v27: switch states to show instead of the initial ones. */
    switchStates?: Readonly<Record<string, string>> | undefined;
  },
): Promise<RenderResult> {
  const target = findTarget(doc, boardId);
  if (!target) throw new Error(`board ${boardId} does not exist`);
  // Free node (v20): the font/asset/icon walkers use the pseudo wrapper; mounting uses `mountRootNode`.
  const board = target.board;
  const icons = glyphMap(opts.icons, doc.icons);
  const absentIcons = iconRefs(board)
    .map((r) => iconKey(r.lib, r.icon))
    .filter((k) => !icons.has(k));
  if (absentIcons.length) {
    return { ok: false, code: 'ICON_UNKNOWN', icons: absentIcons, message: `icon glyphs not provided: ${absentIcons.join(', ')}` };
  }
  const d = root.ownerDocument;
  const requests = fontRequests(board);
  const optional = runOnlyFonts(board);
  const absent = missingFaces(requests, opts.fonts).filter((r) => !optional.has(fontKey(r)));
  if (absent.length) return fontMissing(absent, 'font not provided');
  // 1b. Characters outside the face unicode-range would be rendered by Chromium with a system font → reject.
  const uncovered = uncoveredGlyphs(board, opts.fonts, opts.allowGlyphs ?? []);
  if (uncovered.length) {
    const missing = [...new Map(uncovered.map((u) => [fontKey(u.request), u.request])).values()];
    const chars = uncovered.map((u) => `${JSON.stringify(u.char)} ${codePointLabel(u.codePoint)} in text ${u.nodeId} (${describe(u.request)})`);
    return { ok: false, code: 'FONT_MISSING', missing, glyphs: true, message: `characters not covered by the font: ${chars.join(', ')}` };
  }
  const { failed, byRequest } = await loadFaces(d, usedFaces(board, opts.fonts));
  if (failed.length) return fontMissing(failed, 'font failed to load');
  const assetBase = opts.assetBase ?? DEFAULT_ASSET_BASE;
  // `images` is held until measurement is done (decoded images are not dropped before painting).
  const { failed: absentAssets, images } = await decodeAssets(d, assetIds(board), assetBase);
  if (absentAssets.length) {
    return { ok: false, code: 'NOT_FOUND', assets: absentAssets, message: `image assets could not be loaded: ${absentAssets.join(', ')}` };
  }
  const mountOpts = { assetBase, icons, fonts: doc.fonts, keyframes: doc.keyframes ?? {}, ...(opts.presets ? { presets: opts.presets } : {}), ...(opts.animationTimeMs !== undefined ? { animationTimeMs: opts.animationTimeMs } : {}), ...(opts.prototypeAnimations !== undefined ? { prototypeAnimations: opts.prototypeAnimations } : {}), ...(opts.switchStates ? { switchStates: opts.switchStates } : {}) };
  const measureMode = opts.animationMode === 'static' ? 'measure' : opts.animationMode;
  const el = mountTarget(target, root, { ...mountOpts, ...(measureMode ? { animationMode: measureMode } : {}) });
  // Effect bitmaps (mesh PNG, SVG noise tile) are decoded before the 2 rAF and measurement; held until measurement is done.
  const effectImages = await decodeDataUrls(d, inlineDataUrls(el));
  await d.fonts.ready;
  const w = d.defaultView!;
  await nextFrame(w);
  await nextFrame(w);
  const notLoaded = requests.filter((r) => (byRequest.get(fontKey(r)) ?? []).some((f) => f.status !== 'loaded' || !d.fonts.has(f)));
  if (notLoaded.length) return fontMissing(notLoaded, 'font is not in loaded state');
  const measure = measureBoard(el);
  // Static mode: measure the base geometry first, then enable the freeze/poster style in the second pass.
  if (opts.animationMode === 'static') {
    mountTarget(target, root, { ...mountOpts, animationMode: 'static' });
    await decodeDataUrls(d, inlineDataUrls(root));
    await nextFrame(w);
    await nextFrame(w);
  }
  images.length = 0;
  effectImages.length = 0;
  return { ok: true, measure };
}
