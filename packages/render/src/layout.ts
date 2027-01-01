/// <reference lib="dom" />
// Dokumen → DOM/CSS flexbox (AD-5). Aturan sizing/gap/posisi/teks/efek ditulis sekali sebagai deklarasi di css.ts
// (dipakai juga codegen); di sini hanya pembuatan elemen dan penerapan deklarasi dengan urutan tetap.
// Elemen node TIDAK memakai CSS `border` (padding-box = border-box untuk x/y absolute); stroke memakai
// overlay internal + box-shadow (paint.ts) atau overlay SVG (shape.ts).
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

/** Atribut penanda node di DOM; daemon memakainya untuk screenshot elemen board. */
export const NODE_ATTR = 'data-lakar-id';

type Dim = number | 'hug' | 'fill' | undefined;

/** Konteks parent: arah flow (`none` = semua anak absolute) dan geser `scrollY` anak-anaknya. */
type Parent = { layout: ParentLayout; scrollY: number };

/** Render context: image asset URL prefix, icon glyphs (key `lib/icon`) and the document's own fonts (v26). */
export type RenderContext = { assetBase: string; fonts?: DocumentFonts | undefined; icons: ReadonlyMap<string, IconGlyph>; keyframes?: Readonly<Record<string, any>>; presets?: PresetTable; animationMode?: AnimationCompileMode; animationTimeMs?: number; prototypeAnimations?: boolean; posterWhenReduced?: boolean };
const DEFAULT_CTX: RenderContext = { assetBase: DEFAULT_ASSET_BASE, icons: new Map() };

/** Mount board ke `root` (ganti isinya). Board: kolom flex dari kiri atas, ukuran fixed (atau tinggi hug), selalu clip. */
export function mountBoardNode(board: BoardNode, root: HTMLElement, ctx: RenderContext = DEFAULT_CTX): HTMLElement {
  const d = root.ownerDocument;
  const el = d.createElement('div');
  el.setAttribute(NODE_ATTR, board.id);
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
 * Mount node bebas (v20, anak non-board halaman) ke `root` (ganti isinya): tanpa latar dan clip board, ukuran
 * mengikuti node (angka atau hug). Posisi halaman (x/y) milik pemanggil — node dirender sebagai anak flow di
 * pembungkus `data-lakar-root`. Mengembalikan elemen node (ber-`data-lakar-id`), seperti `mountBoardNode`.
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

/** Pembungkus semu node bebas untuk penelusur berbasis board (font, aset, ikon, animasi): satu anak = node itu. */
export function rootContainer(node: ChildNode): BoardNode {
  return { type: 'board', id: node.id, name: node.name, x: 0, y: 0, width: 0, height: 'hug', children: [node] } as unknown as BoardNode;
}

const needsOf = (n: unknown, ctx: RenderContext): MotionNeeds | undefined => {
  const node = n as Parameters<typeof animationNeeds>[0];
  return node.animations?.length ? animationNeeds(node, ctx.keyframes, ctx.presets ?? {}) : undefined;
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
    // Gap negatif: CSS `gap` menolak nilai < 0 → margin pada anak flow ke-2 dst. (childLayoutDecls). Anak absolute
    // dilewati. Hanya flex row/column; grid mengabaikan gap negatif.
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
  /** Filter awal (drop-shadow bentuk mask) yang mendahului blur. */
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
      // Drop shadow mengikuti bentuk glyph (seperti path); inner/spread tidak didukung.
      filters = dropShadowFilters(n.shadows);
      break;
  }
  applyDecls(el.style, childLayoutDecls(n, parent.layout, { negativeGap }));
  // Efek bersama (termasuk text/icon) + geser scrollY parent di depan rotasi.
  const perspective = (n.animations ?? [])
    .map((a) => resolveAnimation(a, ctx.keyframes, ctx.presets ?? {})?.perspective)
    .find((v): v is number => typeof v === 'number');
  applyEffects(el, n, parent.scrollY, filters, perspective, ctx.assetBase);
  return el;
}

/**
 * Paint box (frame/rect/ellipse penuh): fills → background berlapis, radius, box-shadow (stroke luar +
 * shadows). Mengembalikan overlay stroke dalam yang harus ditambahkan TERAKHIR (di atas anak).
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

/** Konteks fill node: ukuran kotak hanya bila tetap (angka); hug/fill → bitmap mesh default. */
function fillContext(d: Document, n: { width?: Dim; height?: Dim }, ctx: RenderContext) {
  return { assetBase: ctx.assetBase, doc: d, width: typeof n.width === 'number' ? n.width : undefined, height: typeof n.height === 'number' ? n.height : undefined };
}

/** rect dan ellipse tanpa busur: box CSS. */
function renderBox(d: Document, n: RectNode | EllipseNode, radius: string | undefined, ctx: RenderContext): HTMLElement {
  const el = d.createElement('div');
  el.setAttribute(NODE_ATTR, n.id);
  el.style.position = 'relative'; // acuan overlay stroke
  const overlay = paintBox(el, n, radius, ctx);
  if (overlay) el.appendChild(overlay);
  return el;
}

/** Ellipse busur dan path: lapisan fill ber-mask + overlay stroke SVG. `shape` undefined = tidak tergambar. */
function renderShape(d: Document, n: EllipseNode | PathNode, shape: Shape | undefined, ctx: RenderContext): HTMLElement {
  const el = d.createElement('div');
  el.setAttribute(NODE_ATTR, n.id);
  el.style.position = 'relative';
  if (!shape) return el;
  // Mesh pada bentuk ikut mask yang sama (lapisan fill ber-mask).
  const layer = fillLayer(d, shape);
  const needs = needsOf(n, ctx);
  // A colour animation needs the layer even when the shape has no fill of its own.
  if (paintFills(layer.style, n.fills, fillContext(d, n, ctx), needs) || needs?.liftFill) el.appendChild(layer);
  const stroke = n.stroke ? strokeSvg(d, shape, n.stroke) : undefined;
  if (needs?.fillPart) markPart(layer, 'fill');
  if (needs?.strokePart) markPart(stroke?.lastElementChild ?? undefined, 'stroke');
  // `paint-order` stroke sebelum fill (AD-14): overlay stroke dipasang di bawah lapisan fill.
  if (stroke) el.insertBefore(stroke, shape.strokeUnder ? el.firstChild : null);
  return el;
}

function renderFrame(d: Document, n: FrameNode, ctx: RenderContext): HTMLElement {
  const el = d.createElement('div');
  el.setAttribute(NODE_ATTR, n.id);
  applyDecls(el.style, frameDecls(n));
  const overlay = paintBox(el, n, radiusCss(n.radius), ctx);
  appendChildren(d, el, n.children, { layout: frameLayout(n), scrollY: n.scrollY ?? 0 }, n.gap, ctx);
  // Stroke dalam di atas anak (seperti Figma), tidak ikut scrollY.
  if (overlay) el.appendChild(overlay);
  return el;
}

function renderText(d: Document, n: TextNode, ctx: RenderContext): HTMLElement {
  const el = d.createElement('div');
  el.setAttribute(NODE_ATTR, n.id);
  el.dataset.lakarText = '';
  // Satu keluarga terdaftar, tanpa generic fallback (cssFamily); sisanya dari css.ts.
  const family = (name: string) => cssFamily(documentFamily(ctx.fonts, name));
  applyDecls(el.style, textDecls(n, family(textFont(n).family)));
  applyTextFills(el.style, n, fillContext(d, n, ctx));
  // v15: `runs` memecah content menjadi teks polos + <span> per rentang bergaya (urut, tak tumpang-tindih).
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
