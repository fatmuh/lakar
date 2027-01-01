/// <reference lib="dom" />
// Render murni: dokumen (sudah di-resolve) → DOM (AD-5, AD-6).
// HANYA `import type` dari luar paket dan impor relatif `./x.js`: dist/*.js dimuat apa adanya sebagai
// module di halaman Chromium (dan nanti browser B), tanpa bundler, tanpa API Node.
// Dokumen yang diterima sudah di-resolve token-nya oleh daemon lewat pipa `resolveDocument` (AD-10), jadi tipe `Resolved*`.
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
// Pemetaan CSS tunggal (AD-5): dipakai render, Copy as viewer, dan codegen.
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
// Impor CSS variables (epic token-tema story 2): kebalikan cssVarName, dipakai execute (lewat daemon) dan viewer.
export { CSS_IMPORT_MODE_NAME, CSS_IMPORT_TOKEN_NAME, parseCssColor, parseCssVariables } from './css-vars.js';
// Tabel kebalikan AD-5 (epic paste-vektor story 4): computed style → nilai skema, dipakai importer HTML daemon.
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

/** Argumen Chromium bersama daemon dan harness tes (stabilitas golden). */
export const CHROMIUM_ARGS: readonly string[] = ['--font-render-hinting=none', '--force-color-profile=srgb', '--disable-lcd-text'];

/** Hasil `renderBoard`, serializable lintas `page.evaluate` (bukan exception). */
export type RenderResult =
  | { ok: true; measure: BoardMeasure }
  | { ok: false; code: 'FONT_MISSING'; missing: FontRequest[]; message: string; /** The font loads, but lacks some characters. */ glyphs?: true }
  | { ok: false; code: 'NOT_FOUND'; assets: string[]; message: string }
  | { ok: false; code: 'ICON_UNKNOWN'; icons: string[]; message: string };

export function findBoard(doc: LakarDocument, boardId: string): BoardNode | undefined {
  for (const p of doc.pages) for (const b of p.children) if (b.id === boardId && b.type === 'board') return b;
  return undefined;
}

/** Target render anak halaman (v20): board, atau node bebas beserta pembungkus semunya untuk penelusur font/aset. */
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

/** Tinggi viewport awal board `height:'hug'` (sebelum mount; tinggi akhir = hasil ukur). */
export const HUG_VIEWPORT_HEIGHT = 900;

/**
 * Viewport render board sebelum mount (stabilitas layout dan golden): ukuran board; board `height:'hug'` memakai
 * `HUG_VIEWPORT_HEIGHT`, lalu pemanggil menyamakan viewport dengan tinggi terukur sebelum screenshot.
 */
export function boardViewport(b: { readonly width: number; readonly height: number | 'hug' }): { width: number; height: number } {
  return { width: Math.max(1, Math.ceil(b.width)), height: Math.max(1, Math.ceil(typeof b.height === 'number' ? b.height : HUG_VIEWPORT_HEIGHT)) };
}

/** Lebar viewport awal node bebas hug/tanpa lebar angka; pembungkus max-content, angka ini hanya ruang layout awal. */
export const FREE_ROOT_VIEWPORT_WIDTH = 1440;

/**
 * Viewport render awal untuk akar halaman (board atau node bebas v20). Board memakai ukuran tetapnya; node bebas
 * hug memakai ruang lapang lalu pemanggil menyamakan viewport dengan hasil ukur sebelum screenshot.
 */
export function pageRootViewport(root: { readonly type?: unknown; readonly width?: unknown; readonly height?: unknown }): { width: number; height: number } {
  if (root.type === 'board' && typeof root.width === 'number') return boardViewport({ width: root.width, height: root.height === 'hug' ? 'hug' : typeof root.height === 'number' ? root.height : HUG_VIEWPORT_HEIGHT });
  const width = typeof root.width === 'number' && Number.isFinite(root.width) ? Math.max(FREE_ROOT_VIEWPORT_WIDTH, Math.ceil(root.width)) : FREE_ROOT_VIEWPORT_WIDTH;
  const height = typeof root.height === 'number' && Number.isFinite(root.height) ? Math.max(1, Math.ceil(root.height)) : HUG_VIEWPORT_HEIGHT;
  return { width, height };
}

/**
 * Ganti isi `root` dengan DOM board `boardId` (tanpa memuat font). Mengembalikan elemen board.
 * `icons` = data glyph (JSON); ikon tanpa glyph → elemen kosong berukuran size.
 */
export function mountBoard(
  doc: LakarDocument,
  boardId: string,
  root: HTMLElement,
  opts: { assetBase?: string; icons?: readonly IconGlyph[]; presets?: PresetTable; animationMode?: AnimationCompileMode; animationTimeMs?: number; prototypeAnimations?: boolean; posterWhenReduced?: boolean } = {},
): HTMLElement {
  const target = findTarget(doc, boardId);
  if (!target) throw new Error(`board ${boardId} tidak ada`);
  return mountTarget(target, root, { assetBase: opts.assetBase ?? DEFAULT_ASSET_BASE, icons: glyphMap(opts.icons, doc.icons), fonts: doc.fonts, keyframes: doc.keyframes ?? {}, ...(opts.presets ? { presets: opts.presets } : {}), ...(opts.animationMode ? { animationMode: opts.animationMode } : {}), ...(opts.animationTimeMs !== undefined ? { animationTimeMs: opts.animationTimeMs } : {}), ...(opts.prototypeAnimations !== undefined ? { prototypeAnimations: opts.prototypeAnimations } : {}), ...(opts.posterWhenReduced ? { posterWhenReduced: true } : {}) });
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
 * Render + ukur board. Alur: cek glyph setiap node icon (`opts.icons`, tidak lengkap → ICON_UNKNOWN)
 * → cek face untuk setiap varian teks → cek cakupan glyph (`unicode-range`, kecuali `allowGlyphs`)
 * → muat face → muat + decode aset gambar (gagal → NOT_FOUND) → mount → decode bitmap efek (data URL; gagal diabaikan) →
 * `fonts.ready` + 2 rAF → verifikasi ulang status `loaded` → ukur.
 * Board tidak ada → exception (bukan FONT_MISSING).
 */
export async function renderBoard(
  doc: LakarDocument,
  boardId: string,
  root: HTMLElement,
  opts: {
    fonts: readonly FontFaceSource[];
    assetBase?: string | undefined;
    icons?: readonly IconGlyph[] | undefined;
    /** Code point yang boleh di luar cakupan font (langkah 1b). Hanya untuk ukur check; PNG tidak memakainya. */
    allowGlyphs?: readonly number[] | undefined;
    presets?: PresetTable | undefined;
    animationMode?: AnimationCompileMode | undefined;
    animationTimeMs?: number | undefined;
    prototypeAnimations?: boolean | undefined;
  },
): Promise<RenderResult> {
  const target = findTarget(doc, boardId);
  if (!target) throw new Error(`board ${boardId} tidak ada`);
  // Node bebas (v20): penelusur font/aset/ikon memakai pembungkus semu; mount memakai `mountRootNode`.
  const board = target.board;
  const icons = glyphMap(opts.icons, doc.icons);
  const absentIcons = iconRefs(board)
    .map((r) => iconKey(r.lib, r.icon))
    .filter((k) => !icons.has(k));
  if (absentIcons.length) {
    return { ok: false, code: 'ICON_UNKNOWN', icons: absentIcons, message: `glyph ikon tidak diberikan: ${absentIcons.join(', ')}` };
  }
  const d = root.ownerDocument;
  const requests = fontRequests(board);
  const optional = runOnlyFonts(board);
  const absent = missingFaces(requests, opts.fonts).filter((r) => !optional.has(fontKey(r)));
  if (absent.length) return fontMissing(absent, 'font tidak diberikan');
  // 1b. Karakter di luar unicode-range face akan dirender Chromium dengan font sistem → tolak.
  const uncovered = uncoveredGlyphs(board, opts.fonts, opts.allowGlyphs ?? []);
  if (uncovered.length) {
    const missing = [...new Map(uncovered.map((u) => [fontKey(u.request), u.request])).values()];
    const chars = uncovered.map((u) => `${JSON.stringify(u.char)} ${codePointLabel(u.codePoint)} di teks ${u.nodeId} (${describe(u.request)})`);
    return { ok: false, code: 'FONT_MISSING', missing, glyphs: true, message: `karakter tidak tercakup font: ${chars.join(', ')}` };
  }
  const { failed, byRequest } = await loadFaces(d, usedFaces(board, opts.fonts));
  if (failed.length) return fontMissing(failed, 'font gagal dimuat');
  const assetBase = opts.assetBase ?? DEFAULT_ASSET_BASE;
  // `images` dipegang sampai pengukuran selesai (gambar ter-decode tidak dibuang sebelum dilukis).
  const { failed: absentAssets, images } = await decodeAssets(d, assetIds(board), assetBase);
  if (absentAssets.length) {
    return { ok: false, code: 'NOT_FOUND', assets: absentAssets, message: `aset gambar tidak bisa dimuat: ${absentAssets.join(', ')}` };
  }
  const mountOpts = { assetBase, icons, fonts: doc.fonts, keyframes: doc.keyframes ?? {}, ...(opts.presets ? { presets: opts.presets } : {}), ...(opts.animationTimeMs !== undefined ? { animationTimeMs: opts.animationTimeMs } : {}), ...(opts.prototypeAnimations !== undefined ? { prototypeAnimations: opts.prototypeAnimations } : {}) };
  const measureMode = opts.animationMode === 'static' ? 'measure' : opts.animationMode;
  const el = mountTarget(target, root, { ...mountOpts, ...(measureMode ? { animationMode: measureMode } : {}) });
  // Bitmap efek (mesh PNG, ubin noise SVG) di-decode sebelum 2 rAF dan ukur; dipegang sampai ukur selesai.
  const effectImages = await decodeDataUrls(d, inlineDataUrls(el));
  await d.fonts.ready;
  const w = d.defaultView!;
  await nextFrame(w);
  await nextFrame(w);
  const notLoaded = requests.filter((r) => (byRequest.get(fontKey(r)) ?? []).some((f) => f.status !== 'loaded' || !d.fonts.has(f)));
  if (notLoaded.length) return fontMissing(notLoaded, 'font tidak berstatus loaded');
  const measure = measureBoard(el);
  // Mode static: ukur dulu geometri dasar, baru aktifkan style freeze/poster di pass kedua.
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
