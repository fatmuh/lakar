// Pohon widget Flutter dari dokumen ter-ekspansi (spec-flutter-codegen story 1). Pemetaan model → widget mengikuti
// semantik CSS yang sama dengan render (`@lakar/render` css.ts): sizing fill/hug/fixed, align default stretch, anak
// absolute relatif kotak frame (di luar padding), fill[0] lapisan paling bawah, stroke inside/center/outside, σ blur
// = blur/2. Nilai turunan yang tidak bergantung CSS dipakai ulang dari render (effectiveSizing, textWrapMode,
// frameLayout, hugBoardChild, ellipseShape, iconSvgSpec, vectorToSvg). Murni.
import {
  BOARD_DEFAULT_BACKGROUND,
  DEFAULT_FONT,
  effectiveSizing,
  ellipseShape,
  frameLayout,
  hugBoardChild,
  iconKey,
  iconSvgSpec,
  isTokenRef,
  parsePath,
  serializePath,
  strokeBeforeFill,
  textWrapMode,
  transformPath,
  vectorToSvg,
  type SvgSpec,
} from '@lakar/render';
import {
  type ExpandedBoardNode,
  type ExpandedChildNode,
  type ExpandedFrameNode,
  type IconGlyph,
  type LakarDocument,
  type ResolvedChildNode,
  type ResolvedPathNode,
  type TokenDef,
} from '@lakar/schema';
import type { CodegenWarning } from '../tree.js';
import { call, colorLit, list, num, orElse, print, str, type DExpr, type DList } from './dart.js';
import { baselineShift } from './baseline.js';
import type { SupportSection } from './support.js';
import { tokenLiteral, tokenValueIn, type TokenField } from './tokens.js';

/** Peringatan target Flutter (`CodegenWarning` dengan kode `flutter-*` tambahan). */
export type FlutterWarning = CodegenWarning;

export type FlutterCtx = {
  doc: LakarDocument;
  fields: Map<string, TokenField>;
  /** true = ref token → `t.<field>`; false = literal nilai mode board (tanpa lakar_tokens.dart). */
  tokens: boolean;
  /** Mode token board yang sedang diekspor (untuk literal saat `tokens:false`). */
  mode: string;
  assetBase: string;
  glyphs: Map<string, IconGlyph>;
  requested: Map<string, { lib: string; icon: string }>;
  /** Node ter-resolve (token → nilai mode board) per id, untuk SVG (path/ikon/busur). */
  resolved: Map<string, ResolvedChildNode>;
  warnings: FlutterWarning[];
  used: { tokens: boolean; svg: boolean; support: Set<SupportSection>; ui: boolean };
  /** Pembangun komponen (story 2b): instance → pemakaian widget; undefined = semua instance di-inline. */
  components?: { usage(ctx: FlutterCtx, n: ExpandedChildNode, parent: ParentCtx): DExpr | undefined } | undefined;
  /** Frame slot (id ter-ekspansi) yang sedang dibangun: isi anaknya diganti parameter atau placeholder. */
  slots?: Map<string, SlotHook> | undefined;
  /** Komponen yang dipakai berkas yang sedang ditulis (untuk impor). */
  deps: Set<string>;
  /** Face font yang dipakai teks (semua mode token) beserta karakternya, per `family|weight|style`. */
  fonts: Map<string, FlutterFontUse>;
  /** Id aset gambar yang dirujuk `AssetImage`. */
  assets: Set<string>;
};

/** Satu face font yang dipakai ekspor: daemon membundel berkasnya dan memeriksa cakupan glyph `chars`. */
export type FlutterFontUse = { family: string; weight: number; style: 'normal' | 'italic'; chars: Set<string> };

/**
 * Slot komponen: `param` menulis `nama ?? <anak default>`; `placeholder` menulis penanda (perbandingan pohon komponen
 * dengan pemakaian) dan mencatat daftar anak aslinya di `list`/`printed`.
 */
export type SlotHook = { name: string; mode: 'param' | 'placeholder'; list?: DList | undefined; printed?: string | undefined };

export const slotPlaceholder = (name: string) => `__lakar_slot_${name}__`;

function slotChildren(hook: SlotHook | undefined, children: DList): DExpr {
  if (!hook) return children;
  if (hook.mode === 'param') return orElse(hook.name, children);
  hook.list = children;
  hook.printed = print(children);
  return slotPlaceholder(hook.name);
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const INF = 'double.infinity';

const warn = (ctx: FlutterCtx, code: FlutterWarning['code'], nodeId: string, message: string) => {
  if (!ctx.warnings.some((w) => w.code === code && w.nodeId === nodeId && w.message === message)) ctx.warnings.push({ code, nodeId, message });
};

// ---------------------------------------------------------------------------
// Nilai (literal atau ref token)
// ---------------------------------------------------------------------------

function tokenExpr(ctx: FlutterCtx, ref: { $token: string }): string | undefined {
  const f = ctx.fields.get(ref.$token);
  if (!f) return undefined;
  if (ctx.tokens) {
    ctx.used.tokens = true;
    return `t.${f.field}`;
  }
  const def = (ctx.doc.tokens as Record<string, TokenDef> | undefined)?.[ref.$token];
  return def ? tokenLiteral(def.type, tokenValueIn(def, ctx.mode)) : undefined;
}

/** Panjang px (double). */
export function len(ctx: FlutterCtx, v: unknown): string | undefined {
  if (isNum(v)) return num(v);
  if (isTokenRef(v)) return tokenExpr(ctx, v);
  return undefined;
}

export function color(ctx: FlutterCtx, v: unknown): string | undefined {
  if (isTokenRef(v)) return tokenExpr(ctx, v);
  return colorLit(v);
}

const weight = (ctx: FlutterCtx, v: unknown): string | undefined => (isNum(v) ? `FontWeight.w${v}` : isTokenRef(v) ? tokenExpr(ctx, v) : undefined);
const family = (ctx: FlutterCtx, v: unknown): string | undefined => (typeof v === 'string' ? str(v) : isTokenRef(v) ? tokenExpr(ctx, v) : undefined);

/** `a / b` atau `a * b` dari dua ekspresi double (dilipat bila keduanya angka). */
function arith(a: unknown, op: '/' | '*', b: unknown, ea: string, eb: string): string {
  if (isNum(a) && isNum(b)) return num(op === '/' ? (b === 0 ? 0 : a / b) : a * b);
  return `${ea} ${op} ${eb}`;
}

// ---------------------------------------------------------------------------
// Paint
// ---------------------------------------------------------------------------

function radiusExpr(ctx: FlutterCtx, r: unknown): string | undefined {
  if (Array.isArray(r)) {
    const v = r.map((x) => len(ctx, x));
    if (v.length !== 4 || v.some((x) => x === undefined)) return undefined;
    if (v.every((x) => x === v[0])) return `BorderRadius.circular(${v[0]})`;
    const [tl, tr, br, bl] = v as string[];
    const part = (k: string, x: string) => (x === '0' ? undefined : `${k}: Radius.circular(${x})`);
    const parts = [part('topLeft', tl!), part('topRight', tr!), part('bottomRight', br!), part('bottomLeft', bl!)].filter(Boolean);
    return parts.length ? `BorderRadius.only(${parts.join(', ')})` : undefined;
  }
  const v = len(ctx, r);
  return v === undefined || v === '0' ? undefined : `BorderRadius.circular(${v})`;
}

type Stop = { offset?: unknown; color?: unknown };
function stopArgs(ctx: FlutterCtx, stops: readonly Stop[] | undefined): [string, DExpr][] {
  const s = stops ?? [];
  return [
    ['colors', list('Color', s.map((x) => color(ctx, x.color) ?? 'Color(0x00000000)'))],
    ['stops', list('double', s.map((x) => num(isNum(x.offset) ? x.offset : 0)))],
  ];
}

const LINEAR_AXIS: Readonly<Record<number, [string, string]>> = {
  0: ['Alignment.bottomCenter', 'Alignment.topCenter'],
  90: ['Alignment.centerLeft', 'Alignment.centerRight'],
  180: ['Alignment.topCenter', 'Alignment.bottomCenter'],
  270: ['Alignment.centerRight', 'Alignment.centerLeft'],
};

/** Satu fill → argumen BoxDecoration/ShapeDecoration (`color`/`gradient`/`image`); tak terpetakan → undefined. */
function fillArgs(ctx: FlutterCtx, nodeId: string, f: Record<string, unknown>): [string, DExpr][] | undefined {
  const center = Array.isArray(f.center) ? (f.center as number[]) : [0.5, 0.5];
  switch (f.type) {
    case 'solid': {
      const c = color(ctx, f.color);
      return c ? [['color', c]] : undefined;
    }
    case 'linear': {
      const angle = isNum(f.angle) ? f.angle : 180;
      const norm = ((angle % 360) + 360) % 360;
      const axis = LINEAR_AXIS[norm];
      const stops = stopArgs(ctx, f.stops as Stop[]);
      if (axis) return [['gradient', call('LinearGradient', [['begin', axis[0]], ['end', axis[1]], ...stops])]];
      ctx.used.support.add('gradient');
      return [['gradient', call('LinearGradient', [['begin', 'Alignment.bottomCenter'], ['end', 'Alignment.topCenter'], ...stops, ['transform', `LakarLinearAngle(${num(angle)})`]])]];
    }
    case 'radial': {
      ctx.used.support.add('gradient');
      const r = isNum(f.radius) ? f.radius : 0.5;
      return [['gradient', call('RadialGradient', [['center', 'Alignment.center'], ['radius', '0.5'], ...stopArgs(ctx, f.stops as Stop[]), ['transform', `LakarRadialEllipse(${num(center[0]!)}, ${num(center[1]!)}, ${num(r)})`]])]];
    }
    case 'conic': {
      ctx.used.support.add('gradient');
      const a = isNum(f.angle) ? f.angle : 0;
      return [['gradient', call('SweepGradient', [['center', 'Alignment.center'], ...stopArgs(ctx, f.stops as Stop[]), ['transform', `LakarConicFrom(${num(a)}, ${num(center[0]!)}, ${num(center[1]!)})`]])]];
    }
    case 'image': {
      if (typeof f.assetId !== 'string') return undefined;
      ctx.assets.add(f.assetId);
      const img: [string | null, DExpr | undefined][] = [['image', `AssetImage(${str(`${ctx.assetBase}${f.assetId}`)})`]];
      if (f.fit === 'tile') img.push(['alignment', 'Alignment.topLeft'], ['fit', 'BoxFit.none'], ['repeat', 'ImageRepeat.repeat']);
      else img.push(['fit', f.fit === 'contain' ? 'BoxFit.contain' : f.fit === 'fill' ? 'BoxFit.fill' : 'BoxFit.cover']);
      return [['image', call('DecorationImage', img)]];
    }
    case 'mesh':
      warn(ctx, 'mesh-fill', nodeId, 'Mesh fill has no Flutter equivalent and was skipped.');
      return undefined;
    case 'noise':
      warn(ctx, 'flutter-approximated', nodeId, 'Noise fill was skipped; Flutter has no built-in grain layer.');
      return undefined;
    default:
      return undefined;
  }
}

/** Konversi blur CSS (σ = blur/2) → `blurRadius` Flutter (σ = r·0.57735 + 0.5). */
export function blurRadius(blur: number): string {
  if (!(blur > 0)) return '0';
  return num(Math.max(0.0001, (blur / 2 - 0.5) / 0.57735));
}

function boxShadows(ctx: FlutterCtx, nodeId: string, shadows: unknown): DExpr | undefined {
  if (!Array.isArray(shadows) || !shadows.length) return undefined;
  const items: DExpr[] = [];
  for (const sh of shadows as Record<string, unknown>[]) {
    if (sh.type === 'inner') {
      warn(ctx, 'flutter-approximated', nodeId, 'Inner shadow was skipped; BoxShadow only draws outer shadows.');
      continue;
    }
    items.push(
      call('BoxShadow', [
        ['color', color(ctx, sh.color) ?? 'Color(0x00000000)'],
        ['offset', `Offset(${num(isNum(sh.x) ? sh.x : 0)}, ${num(isNum(sh.y) ? sh.y : 0)})`],
        ['blurRadius', blurRadius(isNum(sh.blur) ? sh.blur : 0)],
        ['spreadRadius', isNum(sh.spread) && sh.spread !== 0 ? num(sh.spread) : undefined],
      ]),
    );
  }
  return items.length ? list('BoxShadow', items) : undefined;
}

const STROKE_ALIGN: Readonly<Record<string, string>> = {
  inside: 'BorderSide.strokeAlignInside',
  center: 'BorderSide.strokeAlignCenter',
  outside: 'BorderSide.strokeAlignOutside',
};

/** Stroke box → `Border` (semua sisi atau per `sides`); radius + sides: sisi kosong memakai warna yang sama agar seragam. */
function borderExpr(ctx: FlutterCtx, s: unknown, oval: boolean): DExpr | undefined {
  if (!s || typeof s !== 'object') return undefined;
  const st = s as { color?: unknown; width?: unknown; align?: unknown; sides?: unknown };
  const w = len(ctx, st.width);
  const c = color(ctx, st.color);
  if (!w || w === '0' || !c) return undefined;
  const align = STROKE_ALIGN[String(st.align)] ?? STROKE_ALIGN.inside!;
  const side = call('BorderSide', [['color', c], ['width', w], ['strokeAlign', align]]);
  if (oval) return call('OvalBorder', [['side', side]]);
  if (!Array.isArray(st.sides)) return call('Border.all', [['color', c], ['width', w], ['strokeAlign', align]]);
  const none = call('BorderSide', [['color', c], ['width', '0'], ['style', 'BorderStyle.none'], ['strokeAlign', align]]);
  const sides = new Set(st.sides as string[]);
  return call('Border', (['top', 'right', 'bottom', 'left'] as const).map((k): [string, DExpr] => [k, sides.has(k) ? side : none]));
}

/**
 * Lapisan paint satu box: DecoratedBox bertumpuk (fill[0] paling luar = paling bawah, bayangan di lapisan bawah),
 * stroke sebagai dekorasi foreground di atas isi (overlay `::after` render).
 */
function decorate(ctx: FlutterCtx, n: { id: string; fills?: unknown; stroke?: unknown; shadows?: unknown; radius?: unknown }, child: DExpr | undefined, shape: 'box' | 'oval'): DExpr | undefined {
  const oval = shape === 'oval';
  const radius = oval ? undefined : radiusExpr(ctx, n.radius);
  const layers: [string, DExpr][][] = [];
  for (const f of Array.isArray(n.fills) ? (n.fills as Record<string, unknown>[]) : []) {
    const a = fillArgs(ctx, n.id, f);
    if (a) layers.push(a);
  }
  const shadows = boxShadows(ctx, n.id, n.shadows);
  if (shadows && !layers.length) layers.push([]);
  const deco = (args: [string, DExpr][], extra: [string, DExpr | undefined][]): DExpr =>
    oval ? call('ShapeDecoration', [...args, ['shape', 'const OvalBorder()'], ...extra.map(([k, v]): [string, DExpr | undefined] => [k === 'boxShadow' ? 'shadows' : k, v])]) : call('BoxDecoration', [...args, ['borderRadius', radius], ...extra]);
  let out = child;
  for (let i = layers.length - 1; i >= 0; i--) {
    out = call('DecoratedBox', [['decoration', deco(layers[i]!, i === 0 ? [['boxShadow', shadows]] : [])], ['child', out]]);
  }
  const border = borderExpr(ctx, n.stroke, oval);
  if (border) {
    const d = oval ? call('ShapeDecoration', [['shape', border]]) : call('BoxDecoration', [['border', border], ['borderRadius', radius]]);
    out = call('DecoratedBox', [['position', 'DecorationPosition.foreground'], ['decoration', d], ['child', out]]);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Efek dan konteks parent
// ---------------------------------------------------------------------------

function effects(ctx: FlutterCtx, n: Record<string, unknown> & { id: string }, w: DExpr, radius: string | undefined): DExpr {
  let out = w;
  if (typeof n.blend === 'string' && n.blend !== 'normal') warn(ctx, 'flutter-unsupported', n.id, `Layer blend mode "${n.blend}" was skipped.`);
  if (isNum(n.backdropBlur) && n.backdropBlur > 0) {
    ctx.used.ui = true;
    const s = num(n.backdropBlur / 2);
    out = call(radius ? 'ClipRRect' : 'ClipRect', [['borderRadius', radius], ['child', call('BackdropFilter', [['filter', `ImageFilter.blur(sigmaX: ${s}, sigmaY: ${s})`], ['child', out]])]]);
  }
  if (isNum(n.blur) && n.blur > 0) {
    ctx.used.ui = true;
    const s = num(n.blur / 2);
    out = call('ImageFiltered', [['imageFilter', `ImageFilter.blur(sigmaX: ${s}, sigmaY: ${s})`], ['child', out]]);
  }
  if (isNum(n.opacity) && n.opacity < 1) out = call('Opacity', [['opacity', num(n.opacity)], ['child', out]]);
  if (isNum(n.rotation) && n.rotation) out = call('Transform.rotate', [['angle', num((n.rotation * Math.PI) / 180)], ['child', out]]);
  // Cermin (v20) sesudah rotasi, seperti `scale()` CSS; tersembunyi = Visibility (tidak mengambil ruang layout).
  if (n.flipX === true || n.flipY === true)
    out = call('Transform.flip', [...(n.flipX === true ? [['flipX', 'true'] as [string, string]] : []), ...(n.flipY === true ? [['flipY', 'true'] as [string, string]] : []), ['child', out]]);
  if (n.hidden === true) out = call('Visibility', [['visible', 'false'], ['child', out]]);
  return out;
}

/** Konteks layout parent untuk satu anak. */
export type ParentCtx = {
  /** `root` = akar ekspor (tanpa pembungkus parent). */
  layout: 'row' | 'column' | 'wrap' | 'grid' | 'stack' | 'root';
  /** Parent meregangkan anak tanpa ukuran silang (align default/stretch, CSS align-items stretch). */
  stretch: boolean;
  /** Ukuran parent di desain (untuk constraints v14). */
  size?: { w?: number | undefined; h?: number | undefined } | undefined;
  /** Geser kumulatif gap negatif (anak flow ke-2 dst.). */
  shift?: number | undefined;
  /** Sumbu utama tak terbatas (isi scroll view): `fill` utama tidak bisa menjadi Expanded. */
  noFlex?: boolean | undefined;
};

type Sizing = { width?: unknown; height?: unknown; minWidth?: unknown; maxWidth?: unknown; minHeight?: unknown; maxHeight?: unknown };

/**
 * Ukuran pasti di sumbu dari ukuran node sendiri (angka/token atau fill). Sengaja tidak memakai regangan parent supaya
 * isi widget tidak bergantung konteks (komponen = pemakaian): batas ketat dari parent tetap diteruskan constraints.
 */
type Definite = { w: boolean; h: boolean };

function definiteOf(z: Sizing): Definite {
  const own = (v: unknown) => isNum(v) || isTokenRef(v) || v === 'fill';
  return { w: own(z.width), h: own(z.height) };
}

/**
 * Bungkus ukuran lalu pembungkus parent. Urutan mengikuti CSS: regangan silang (align-self stretch) masuk SizedBox
 * yang sama dengan ukuran tetap dan berada DI DALAM ConstrainedBox, supaya min/max tetap membatasi lebar regangan.
 */
function place(ctx: FlutterCtx, n: ExpandedChildNode, z: Sizing, inner: DExpr, parent: ParentCtx): DExpr {
  const flex = parent.layout === 'row' || parent.layout === 'column';
  const row = parent.layout === 'row';
  const cross = row ? z.height : z.width;
  const stretchCross = flex && (cross === 'fill' || (cross === undefined && parent.stretch));
  const width = len(ctx, z.width) ?? (stretchCross && !row ? INF : undefined);
  const height = len(ctx, z.height) ?? (stretchCross && row ? INF : undefined);
  let w = inner;
  if (width !== undefined || height !== undefined) {
    w = call('SizedBox', [['width', width], ['height', height], ['child', w === 'const SizedBox.shrink()' || w === 'const SizedBox.expand()' ? undefined : w]]);
  }
  const mm: [string, string | undefined][] = [
    ['minWidth', len(ctx, z.minWidth)],
    ['maxWidth', len(ctx, z.maxWidth)],
    ['minHeight', len(ctx, z.minHeight)],
    ['maxHeight', len(ctx, z.maxHeight)],
  ];
  if (mm.some(([, v]) => v !== undefined)) w = call('ConstrainedBox', [['constraints', call('BoxConstraints', mm)], ['child', w]]);
  if (parent.layout === 'stack') return positioned(ctx, n, z, w, parent);
  if (parent.layout === 'root' || parent.layout === 'grid') return w;
  if (parent.layout === 'wrap') {
    if (z.width === 'fill' || z.height === 'fill') warn(ctx, 'flutter-approximated', n.id, 'Fill sizing inside a wrapping layout has no Flutter equivalent; the child keeps its own size.');
    return w;
  }
  if (parent.shift) w = call('Transform.translate', [['offset', row ? `Offset(${num(parent.shift)}, 0)` : `Offset(0, ${num(parent.shift)})`], ['child', w]]);
  if ((row ? z.width : z.height) === 'fill') {
    if (parent.noFlex) warn(ctx, 'flutter-approximated', n.id, 'Fill sizing inside a scrolling frame keeps the child at its own size.');
    else w = call('Expanded', [['child', w]]);
  }
  return w;
}

/** Anak absolute: Positioned (x/y, fill → tepi 0) atau LakarPinned untuk constraints v14 selain start. */
function positioned(ctx: FlutterCtx, n: ExpandedChildNode, z: Sizing, w: DExpr, parent: ParentCtx): DExpr {
  const p = n as { x?: unknown; y?: unknown; constraints?: { h?: string; v?: string } };
  const x = isNum(p.x) ? p.x : 0;
  const y = isNum(p.y) ? p.y : 0;
  const h = p.constraints?.h ?? 'start';
  const v = p.constraints?.v ?? 'start';
  if (h !== 'start' || v !== 'start') {
    const pw = parent.size?.w;
    const ph = parent.size?.h;
    if (isNum(pw) && isNum(ph) && isNum(z.width) && isNum(z.height)) {
      ctx.used.support.add('pinned');
      return call('LakarPinned', [
        ['design', `Rect.fromLTWH(${num(x)}, ${num(y)}, ${num(z.width)}, ${num(z.height)})`],
        ['parent', `Size(${num(pw)}, ${num(ph)})`],
        ['h', h === 'start' ? undefined : `LakarPin.${h}`],
        ['v', v === 'start' ? undefined : `LakarPin.${v}`],
        ['child', w],
      ]);
    }
    warn(ctx, 'flutter-approximated', n.id, 'Resize constraints need a fixed child and parent size; exported as a start-pinned child.');
  }
  return call('Positioned', [
    ['left', num(x)],
    ['top', num(y)],
    ['right', z.width === 'fill' ? '0' : undefined],
    ['bottom', z.height === 'fill' ? '0' : undefined],
    ['child', w],
  ]);
}

// ---------------------------------------------------------------------------
// Node
// ---------------------------------------------------------------------------

const SEMANTIC_TAG: Readonly<Record<string, string>> = { button: 'button: true', a: 'link: true' };
function semantics(tag: unknown, w: DExpr): DExpr {
  if (typeof tag !== 'string') return w;
  if (/^h[1-6]$/.test(tag)) return call('Semantics', [['header', 'true'], ['child', w]]);
  const s = SEMANTIC_TAG[tag];
  return s ? call('Semantics', [[s.split(':')[0]!, 'true'], ['child', w]]) : w;
}

/** Widget satu node anak dalam konteks parent-nya (instance yang setara komponennya → pemakaian widget komponen). */
export function nodeWidget(ctx: FlutterCtx, n: ExpandedChildNode, parent: ParentCtx): DExpr {
  const use = ctx.components?.usage(ctx, n, parent);
  if (use !== undefined) return use;
  return placeNode(ctx, n, nodeBody(ctx, n), parent);
}

/** Ukuran dan pembungkus parent untuk badan `body` node `n` (dipakai juga untuk pemakaian komponen). */
export function placeNode(ctx: FlutterCtx, n: ExpandedChildNode, body: DExpr, parent: ParentCtx): DExpr {
  return place(ctx, n, effectiveSizing(n as never) as Sizing, body, parent);
}

/** Badan widget node tanpa ukuran/posisi terhadap parent: isi, semantik, dan efek. Bebas konteks parent. */
export function nodeBody(ctx: FlutterCtx, n: ExpandedChildNode): DExpr {
  const z = effectiveSizing(n as never) as Sizing;
  const def = definiteOf(z);
  const r = n as unknown as Record<string, unknown> & { id: string };
  let inner: DExpr;
  let radius: string | undefined;
  switch (n.type) {
    case 'frame':
      radius = radiusExpr(ctx, n.radius);
      inner = frameContent(ctx, n, def, radius);
      break;
    case 'text':
      inner = textWidget(ctx, n);
      break;
    case 'rect':
      radius = radiusExpr(ctx, n.radius);
      inner = decorate(ctx, n, undefined, 'box') ?? 'const SizedBox.shrink()';
      if (inner === 'const SizedBox.shrink()' && (len(ctx, z.width) || len(ctx, z.height) || z.width === 'fill' || z.height === 'fill')) inner = 'const SizedBox.expand()';
      break;
    case 'ellipse': {
      const shape = ellipseShape(n);
      if (shape === 'box') inner = decorate(ctx, n, undefined, 'oval') ?? 'const SizedBox.shrink()';
      else if (shape === 'empty') inner = 'const SizedBox.shrink()';
      else inner = svgShape(ctx, n, shape.d, shape.viewBox, shape.rule, z);
      if (shape !== 'box') shapeShadowWarning(ctx, n);
      break;
    }
    case 'path':
      inner = svgShape(ctx, n, n.d, n.viewBox, n.fillRule === 'evenodd' ? 'evenodd' : 'nonzero', z);
      shapeShadowWarning(ctx, n);
      break;
    case 'icon':
      inner = iconWidget(ctx, n);
      shapeShadowWarning(ctx, n);
      break;
    default:
      inner = 'const SizedBox.shrink()';
  }
  inner = semantics((n as { tag?: unknown }).tag, inner);
  return effects(ctx, r, inner, radius);
}

function shapeShadowWarning(ctx: FlutterCtx, n: { id: string; shadows?: unknown }): void {
  if (Array.isArray(n.shadows) && n.shadows.length) warn(ctx, 'flutter-approximated', n.id, 'Shadows on vector shapes and icons were skipped.');
}

/** Pemetaan align skema → CrossAxisAlignment (stretch/default → start + regangan per anak). */
const CROSS: Readonly<Record<string, string>> = { center: 'CrossAxisAlignment.center', end: 'CrossAxisAlignment.end' };
const MAIN: Readonly<Record<string, string>> = { center: 'MainAxisAlignment.center', end: 'MainAxisAlignment.end', 'space-between': 'MainAxisAlignment.spaceBetween' };
const WRAP_MAIN: Readonly<Record<string, string>> = { center: 'WrapAlignment.center', end: 'WrapAlignment.end', 'space-between': 'WrapAlignment.spaceBetween' };
const WRAP_CROSS: Readonly<Record<string, string>> = { center: 'WrapCrossAlignment.center', end: 'WrapCrossAlignment.end' };

function paddingExpr(ctx: FlutterCtx, p: unknown): string | undefined {
  const v = Array.isArray(p) ? p.map((x) => len(ctx, x)) : [len(ctx, p)];
  if (v.some((x) => x === undefined)) return undefined;
  const [t, r, b, l] = v.length === 1 ? [v[0], v[0], v[0], v[0]] : v.length === 2 ? [v[0], v[1], v[0], v[1]] : v;
  if ([t, r, b, l].every((x) => x === '0')) return undefined;
  if (t === r && r === b && b === l) return `EdgeInsets.all(${t})`;
  if (t === b && l === r) return `EdgeInsets.symmetric(vertical: ${t}, horizontal: ${l})`;
  return `EdgeInsets.fromLTRB(${l}, ${t}, ${r}, ${b})`;
}

/** Isi frame/board: anak flow di Row/Column/Wrap (+ padding), anak absolute di Stack, lalu clip dan paint. */
function frameContent(ctx: FlutterCtx, n: ExpandedFrameNode | (ExpandedBoardNode & { layout?: undefined }), def: Definite, radius: string | undefined, board = false): DExpr {
  const f = n as ExpandedFrameNode;
  const layout = board ? 'column' : frameLayout(f);
  const kids = board ? (n as ExpandedBoardNode).children.map((c) => hugBoardChild(n as ExpandedBoardNode, c)) : f.children;
  const flowKids = layout === 'none' ? [] : kids.filter((c) => (c as { position?: unknown }).position !== 'absolute');
  const absKids = kids.filter((c) => layout === 'none' || (c as { position?: unknown }).position === 'absolute');
  const size = { w: isNum(n.width) ? n.width : undefined, h: isNum(n.height) ? n.height : undefined };
  const align = board ? 'start' : (f.align as string | undefined);
  const stretch = align === undefined || align === 'stretch';
  // Frame bergulir (scrollY): isi di dalam scroll view vertikal, jadi tinggi isi tidak dibatasi frame.
  const scroll = !board && isNum(f.scrollY) && flowKids.length > 0 && def.h;
  const inner: Definite = scroll ? { w: def.w, h: false } : def;
  let flow: DExpr | undefined;
  const hook = board ? undefined : ctx.slots?.get(n.id);
  if (layout === 'grid') {
    flow = gridWidget(ctx, f, flowKids, align, hook);
  } else if (layout === 'row' || layout === 'column') {
    const isWrap = f.wrap === true;
    const row = layout !== 'column';
    const gap = f.gap;
    const mainGap = row ? (f.columnGap ?? gap) : (f.rowGap ?? gap);
    const crossGap = row ? (f.rowGap ?? gap) : (f.columnGap ?? gap);
    const negative = !isWrap && isNum(mainGap) && mainGap < 0 ? mainGap : undefined;
    let flowIndex = 0;
    const parent = (): ParentCtx => ({ layout: isWrap ? 'wrap' : row ? 'row' : 'column', stretch: !isWrap && stretch, size, shift: negative !== undefined ? negative * flowIndex++ : undefined, noFlex: scroll && !row });
    const children = flowKids.map((c) => nodeWidget(ctx, c, parent()));
    if (negative !== undefined && flowKids.length > 1) warn(ctx, 'flutter-approximated', n.id, 'Negative gap is drawn with per-child translation; the hug size stays as if the gap were 0.');
    const sp = negative !== undefined ? undefined : len(ctx, mainGap);
    if (isWrap) {
      flow = call('Wrap', [
        ['direction', row ? undefined : 'Axis.vertical'],
        ['alignment', WRAP_MAIN[String(f.justify)]],
        ['crossAxisAlignment', WRAP_CROSS[String(align)]],
        ['spacing', sp === '0' ? undefined : sp],
        ['runSpacing', (() => { const v = len(ctx, crossGap); return v === '0' ? undefined : v; })()],
        ['children', slotChildren(hook, list('Widget', children))],
      ]);
    } else {
      const mainDefinite = row ? inner.w : inner.h;
      // Board dan frame clip: isi yang melebihi kotak terpotong diam-diam (CSS overflow hidden). Flex Flutter melempar
      // assertion overflow, jadi Flex dilepas di sumbu utama (OverflowBox: min = kotak, max tak terbatas) — justify
      // tetap bekerja selama isi muat. Hanya bila kedua sumbu pasti dan tidak ada anak `fill` utama (butuh batas).
      const fills = flowKids.filter((c) => (effectiveSizing(c as never) as Sizing)[row ? 'width' : 'height'] === 'fill');
      const mainFill = fills.length > 0;
      // CSS `flex: 1 1 0` memakai padding item (border-box) sebagai basis minimum; Expanded membagi rata tanpa padding.
      // Hasil sama hanya bila semua saudara fill punya padding sumbu utama yang sama.
      const mainPad = (c: ExpandedChildNode) => {
        const p = c.type === 'frame' ? c.padding : undefined;
        if (p === undefined) return 0;
        const v = Array.isArray(p) ? p : [p];
        const at = (i: number) => (isNum(v[i]) ? (v[i] as number) : NaN);
        return v.length === 1 ? 2 * at(0) : v.length === 2 ? 2 * at(row ? 1 : 0) : row ? at(1) + at(3) : at(0) + at(2);
      };
      if (new Set(fills.map(mainPad)).size > 1) warn(ctx, 'flutter-approximated', n.id, 'Fill children with different padding share space equally in Flutter; CSS adds each padding to its share.');
      const overflow = (board || f.clip === true) && !scroll && inner.w && inner.h && !mainFill;
      flow = call(row ? 'Row' : 'Column', [
        ['mainAxisSize', mainDefinite && !overflow ? undefined : 'MainAxisSize.min'],
        ['mainAxisAlignment', MAIN[String(f.justify)]],
        ['crossAxisAlignment', CROSS[String(align)] ?? 'CrossAxisAlignment.start'],
        ['spacing', sp === '0' ? undefined : sp],
        ['children', slotChildren(hook, list('Widget', children))],
      ]);
      // Regangan silang anak butuh batas silang: bila frame tidak pasti di sumbu silang, ukur dari isi (CSS: tinggi baris = anak tertinggi).
      const crossDefinite = row ? inner.h : inner.w;
      const stretches = flowKids.some((c) => {
        const cz = effectiveSizing(c as never) as Sizing;
        const cross = row ? cz.height : cz.width;
        return cross === 'fill' || (cross === undefined && stretch);
      });
      if (!crossDefinite && stretches) flow = call(row ? 'IntrinsicHeight' : 'IntrinsicWidth', [['child', flow]]);
      if (overflow) flow = call('OverflowBox', [['alignment', 'Alignment.topLeft'], [row ? 'maxWidth' : 'maxHeight', INF], ['child', flow]]);
    }
  }
  const pad = paddingExpr(ctx, f.padding);
  if (pad && flow) flow = call('Padding', [['padding', pad], ['child', flow]]);
  if (scroll && flow) {
    if (f.scrollY) ctx.used.support.add('scroll');
    flow = f.scrollY ? call('LakarScroll', [['offset', num(f.scrollY as number)], ['child', flow]]) : call('SingleChildScrollView', [['child', flow]]);
  }
  let body: DExpr;
  if (absKids.length) {
    const parent: ParentCtx = { layout: 'stack', stretch: false, size };
    const positionedKids = absKids.map((c) => nodeWidget(ctx, c, parent));
    const base: DExpr = flow ?? (pad ? call('Padding', [['padding', pad], ['child', 'const SizedBox.shrink()']]) : 'const SizedBox.shrink()');
    // passthrough: isi flow menerima constraints frame apa adanya (ketat → mengisi kotak, longgar → ukuran isi), sama
    // dengan anak flow CSS; anak absolute relatif kotak Stack = kotak frame.
    body = call('Stack', [['clipBehavior', 'Clip.none'], ['fit', flow ? 'StackFit.passthrough' : undefined], ['children', list('Widget', [base, ...positionedKids])]]);
  } else body = flow ?? (pad ? call('Padding', [['padding', pad], ['child', 'const SizedBox.shrink()']]) : def.w || def.h ? 'const SizedBox.expand()' : 'const SizedBox.shrink()');
  if (board) body = call('ClipRect', [['child', body]]);
  else if (f.clip === true) body = call(radius ? 'ClipRRect' : 'ClipRect', [['borderRadius', radius], ['child', body]]);
  if (board) {
    const fills = Array.isArray(n.fills) && n.fills.length ? n.fills : [{ type: 'solid', color: BOARD_DEFAULT_BACKGROUND }];
    return decorate(ctx, { id: n.id, fills }, body, 'box')!;
  }
  return decorate(ctx, f, body, 'box') ?? body;
}

function trackExpr(t: unknown): string {
  if (isNum(t)) return `LakarTrack.px(${num(t)})`;
  if (t === 'auto') return 'LakarTrack.auto()';
  if (t && typeof t === 'object') {
    const o = t as { fr?: unknown; minmax?: unknown };
    if (isNum(o.fr)) return `LakarTrack.fr(${num(o.fr)})`;
    if (Array.isArray(o.minmax) && o.minmax.length === 2) return `LakarTrack.minmax(${trackExpr(o.minmax[0])}, ${trackExpr(o.minmax[1])})`;
  }
  return 'LakarTrack.auto()';
}

function lineExpr(p: unknown): DExpr | undefined {
  if (!p || typeof p !== 'object') return undefined;
  const o = p as { start?: unknown; end?: unknown; span?: unknown };
  const args: [string, DExpr | undefined][] = [
    ['start', isNum(o.start) ? String(o.start) : undefined],
    ['end', isNum(o.end) ? String(o.end) : undefined],
    ['span', isNum(o.span) ? String(o.span) : undefined],
  ];
  return args.some(([, v]) => v !== undefined) ? call('LakarGridLine', args) : undefined;
}

/**
 * Layout grid v4 → `LakarGrid` (lakar_support.dart). Track dan gap per sumbu apa adanya; `justify` → justify-content
 * track kolom. Anak: lebar tanpa ukuran/fill meregang (justify-items normal), tinggi tanpa ukuran meregang bila
 * `align` kosong/stretch (align-items), selain itu diposisikan start/center/end di sel.
 */
function gridWidget(ctx: FlutterCtx, f: ExpandedFrameNode, kids: readonly ExpandedChildNode[], align: string | undefined, hook: SlotHook | undefined): DExpr {
  ctx.used.support.add('grid');
  const gapOk = (isNum(f.gap) && f.gap >= 0) || isTokenRef(f.gap) ? f.gap : undefined;
  const cg = len(ctx, f.columnGap ?? gapOk);
  const rg = len(ctx, f.rowGap ?? gapOk);
  const alignY = align === 'center' ? '0' : align === 'end' ? '1' : undefined;
  const children = kids.map((c) => {
    const z = effectiveSizing(c as never) as Sizing;
    const sw = z.width === 'fill' || z.width === undefined;
    const sh = z.height === 'fill' || (z.height === undefined && (align === undefined || align === 'stretch'));
    const g = c as { gridColumn?: unknown; gridRow?: unknown };
    return call('LakarGridItem', [
      ['column', lineExpr(g.gridColumn)],
      ['row', lineExpr(g.gridRow)],
      ['stretchWidth', sw ? undefined : 'false'],
      ['stretchHeight', sh ? undefined : 'false'],
      ['alignY', sh ? undefined : alignY],
      ['child', nodeWidget(ctx, c, { layout: 'grid', stretch: false })],
    ]);
  });
  const cols = Array.isArray(f.gridTemplateColumns) ? f.gridTemplateColumns : [];
  const rows = Array.isArray(f.gridTemplateRows) ? f.gridTemplateRows : [];
  const justify: Readonly<Record<string, string>> = { start: 'LakarGridJustify.start', center: 'LakarGridJustify.center', end: 'LakarGridJustify.end', 'space-between': 'LakarGridJustify.spaceBetween' };
  return call('LakarGrid', [
    ['columns', list('LakarTrack', cols.map(trackExpr))],
    ['rows', rows.length ? list('LakarTrack', rows.map(trackExpr)) : undefined],
    ['columnGap', cg === '0' ? undefined : cg],
    ['rowGap', rg === '0' ? undefined : rg],
    ['justify', justify[String(f.justify)]],
    ['children', slotChildren(hook, list('Widget', children))],
  ]);
}

/** Board akar: SizedBox lebar/tinggi (hug → tanpa tinggi) berisi kolom anak (align flex-start). */
export function boardWidget(ctx: FlutterCtx, b: ExpandedBoardNode): DExpr {
  const def: Definite = { w: true, h: isNum(b.height) };
  const content = frameContent(ctx, b, def, undefined, true);
  return call('SizedBox', [['width', num(b.width)], ['height', isNum(b.height) ? num(b.height) : undefined], ['child', content]]);
}

// ---------------------------------------------------------------------------
// Teks
// ---------------------------------------------------------------------------

type TextStyleSrc = { family?: unknown; weight?: unknown; style?: unknown; size?: unknown; lineHeight?: unknown; letterSpacing?: unknown; color?: unknown; decoration?: unknown };

const DECORATION: Readonly<Record<string, string>> = { underline: 'TextDecoration.underline', strikethrough: 'TextDecoration.lineThrough', none: 'TextDecoration.none' };

/**
 * TextStyle dari properti teks. `full` = gaya node lengkap; selain itu override run (hanya kunci yang diisi).
 * `node` = ukuran dan lineHeight node: CSS mewariskan line-height sebagai px, Flutter `height` sebagai pengali, jadi
 * run yang mengubah ukuran tanpa lineHeight mendapat `height` = px node / ukuran run.
 */
function textStyle(ctx: FlutterCtx, s: TextStyleSrc, node: { size?: unknown; lineHeight?: unknown }, full: boolean, extra: [string, DExpr | undefined][] = []): DExpr {
  const nodeSize = node.size;
  const size = s.size ?? nodeSize;
  const sizeE = len(ctx, size) ?? '16';
  const args: [string, DExpr | undefined][] = [];
  if (full || s.family !== undefined) args.push(['fontFamily', family(ctx, s.family ?? DEFAULT_FONT.family)]);
  if (full || s.size !== undefined) args.push(['fontSize', sizeE]);
  if (full || s.weight !== undefined) args.push(['fontWeight', weight(ctx, s.weight ?? 400) ?? 'FontWeight.w400']);
  if (s.style === 'italic') args.push(['fontStyle', 'FontStyle.italic']);
  else if (!full && s.style === 'normal') args.push(['fontStyle', 'FontStyle.normal']);
  const lhSrc = s.lineHeight ?? (!full && s.size !== undefined ? node.lineHeight : undefined);
  const lh = len(ctx, lhSrc);
  if (lh !== undefined) args.push(['height', arith(lhSrc, '/', size, lh, sizeE)]);
  const ls = len(ctx, s.letterSpacing);
  if (ls !== undefined) args.push(['letterSpacing', arith(s.letterSpacing, '*', size, ls, sizeE)]);
  if (full || s.color !== undefined) args.push(['color', color(ctx, s.color ?? '#000000') ?? 'Color(0xFF000000)']);
  const deco = DECORATION[String(s.decoration)];
  if (deco) args.push(['decoration', deco]);
  args.push(...extra);
  return call('TextStyle', args);
}

function textShadows(ctx: FlutterCtx, n: { id: string; shadows?: unknown }): DExpr | undefined {
  if (!Array.isArray(n.shadows) || !n.shadows.length) return undefined;
  const items: DExpr[] = [];
  for (const sh of n.shadows as Record<string, unknown>[]) {
    if (sh.type === 'inner') {
      warn(ctx, 'flutter-approximated', n.id, 'Inner shadow on text was skipped.');
      continue;
    }
    items.push(
      call('Shadow', [
        ['color', color(ctx, sh.color) ?? 'Color(0x00000000)'],
        ['offset', `Offset(${num(isNum(sh.x) ? sh.x : 0)}, ${num(isNum(sh.y) ? sh.y : 0)})`],
        ['blurRadius', blurRadius(isNum(sh.blur) ? sh.blur : 0)],
      ]),
    );
  }
  return items.length ? list('Shadow', items) : undefined;
}

const TEXT_ALIGN: Readonly<Record<string, string>> = { left: 'TextAlign.left', center: 'TextAlign.center', right: 'TextAlign.right', justify: 'TextAlign.justify' };

function textWidget(ctx: FlutterCtx, n: Extract<ExpandedChildNode, { type: 'text' }>): DExpr {
  noteFonts(ctx, n);
  const extra: [string, DExpr | undefined][] = [];
  if (n.numeric === 'tabular') extra.push(['fontFeatures', list('FontFeature', ['FontFeature.tabularFigures()'])]);
  extra.push(['shadows', textShadows(ctx, n)]);
  const base = textStyle(ctx, n, n, true, extra);
  const wrap = textWrapMode(n);
  const common: [string, DExpr | undefined][] = [
    ['style', base],
    ['textAlign', TEXT_ALIGN[String(n.align)]],
    ['softWrap', wrap === 'auto' ? 'false' : undefined],
    ['overflow', 'TextOverflow.visible'],
    ['textHeightBehavior', n.lineHeight !== undefined ? call('const TextHeightBehavior', [['leadingDistribution', 'TextLeadingDistribution.even']]) : undefined],
  ];
  const runs = n.runs;
  if (!runs?.length) return alignBaseline(ctx, n, call('Text', [[null, str(n.content)], ...common]));
  const spans: DExpr[] = [];
  let pos = 0;
  for (const run of runs) {
    if (run.start > pos) spans.push(call('TextSpan', [['text', str(n.content.slice(pos, run.start))]]));
    const st = run.style as TextStyleSrc;
    spans.push(call('TextSpan', [['text', str(n.content.slice(run.start, run.start + run.length))], ['style', Object.keys(st).length ? textStyle(ctx, st, n, false) : undefined]]));
    pos = run.start + run.length;
  }
  if (pos < n.content.length) spans.push(call('TextSpan', [['text', str(n.content.slice(pos))]]));
  return alignBaseline(ctx, n, call('Text.rich', [[null, call('TextSpan', [['children', list('InlineSpan', spans)]])], ...common]));
}

/**
 * Catat face font teks (node dan run) untuk setiap mode yang bisa aktif saat runtime: semua mode token bila
 * `lakar_tokens.dart` ikut, selain itu hanya mode board. Karakter dicatat per face untuk pemeriksaan subset glyph.
 */
function noteFonts(ctx: FlutterCtx, n: Extract<ExpandedChildNode, { type: 'text' }>): void {
  const segs: [string, TextStyleSrc][] = [];
  let pos = 0;
  for (const run of n.runs ?? []) {
    if (run.start > pos) segs.push([n.content.slice(pos, run.start), {}]);
    segs.push([n.content.slice(run.start, run.start + run.length), run.style as TextStyleSrc]);
    pos = run.start + run.length;
  }
  if (pos < n.content.length || !segs.length) segs.push([n.content.slice(pos), {}]);
  const modes = ctx.tokens && ctx.doc.tokenModes?.length ? ctx.doc.tokenModes : [ctx.mode];
  for (const [text, st] of segs) {
    for (const m of modes) {
      const family = valueIn(ctx, st.family ?? n.family ?? DEFAULT_FONT.family, m);
      const weight = valueIn(ctx, st.weight ?? n.weight ?? DEFAULT_FONT.weight, m);
      const style = (st.style ?? n.style) === 'italic' ? 'italic' : 'normal';
      if (typeof family !== 'string' || !isNum(weight)) continue;
      const key = `${family.toLowerCase()}|${weight}|${style}`;
      const use = ctx.fonts.get(key) ?? { family, weight, style, chars: new Set<string>() };
      // Parameter teks komponen dibangun sebagai sentinel `\ue000prop\ue001` (components.ts), bukan isi teks.
      for (const ch of text.replace(/\ue000[^\ue001]*\ue001/g, '')) use.chars.add(ch);
      ctx.fonts.set(key, use);
    }
  }
}

/** Nilai literal atau ref token di `mode` (undefined bila tidak ter-resolve). */
function valueIn(ctx: FlutterCtx, v: unknown, mode: string): unknown {
  if (!isTokenRef(v)) return v;
  const def = (ctx.doc.tokens as Record<string, TokenDef> | undefined)?.[v.$token];
  return def ? tokenValueIn(def, mode) : undefined;
}

/**
 * Bungkus teks ber-lineHeight dengan `Transform.translate` (paint saja, layout tetap) agar baseline-nya sama dengan
 * render Chromium (`baselineShift`). Dilewati bila run mengubah keluarga/ukuran/lineHeight (metrik baris campuran),
 * keluarga tidak dikenal, atau geser berbeda antar mode token.
 */
function alignBaseline(ctx: FlutterCtx, n: Extract<ExpandedChildNode, { type: 'text' }>, text: DExpr): DExpr {
  if (n.lineHeight === undefined) return text;
  if (n.runs?.some((r) => { const st = r.style as TextStyleSrc; return st.family !== undefined || st.size !== undefined || st.lineHeight !== undefined; })) return text;
  const modes = ctx.doc.tokenModes?.length ? ctx.doc.tokenModes : [ctx.mode];
  let shift: number | undefined;
  for (const m of modes) {
    const fam = valueIn(ctx, n.family ?? DEFAULT_FONT.family, m);
    const size = valueIn(ctx, n.size ?? 16, m);
    const lh = valueIn(ctx, n.lineHeight, m);
    const s = typeof fam === 'string' && isNum(size) && isNum(lh) ? baselineShift(fam, size, lh) : undefined;
    if (s === undefined || (shift !== undefined && s !== shift)) return text;
    shift = s;
  }
  if (!shift) return text;
  return call('Transform.translate', [['offset', `Offset(0, ${num(shift)})`], ['child', text]]);
}

// ---------------------------------------------------------------------------
// Vektor dan ikon (flutter_svg)
// ---------------------------------------------------------------------------

/** SvgSpec murni → markup SVG (atribut saja; `style` hanya berisi var() token yang sudah ter-resolve). */
export function svgMarkup(spec: SvgSpec): string {
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const attrs = spec.attrs.filter(([k]) => k !== 'aria-hidden').map(([k, v]) => ` ${k}="${esc(v)}"`).join('');
  const open = spec.tag === 'svg' ? `<svg xmlns="http://www.w3.org/2000/svg"${attrs}` : `<${spec.tag}${attrs}`;
  return spec.children.length ? `${open}>${spec.children.map(svgMarkup).join('')}</${spec.tag}>` : `${open}/>`;
}

/**
 * Path/busur ellipse → `SvgPicture.string` dari `vectorToSvg` (emitter AD-14) atas node ter-resolve. Bila ukuran
 * kotak angka dan berbeda dari viewBox, `d` dipetakan ke ruang kotak agar lebar stroke tetap px (render: stroke
 * non-scaling; flutter_svg tidak mendukung `vector-effect`).
 */
function svgShape(ctx: FlutterCtx, n: ExpandedChildNode, d: string, viewBox: readonly number[], rule: 'nonzero' | 'evenodd', z: Sizing): DExpr {
  const res = (ctx.resolved.get(n.id) ?? n) as unknown as Record<string, unknown>;
  const w = isNum(z.width) ? z.width : viewBox[2]!;
  const h = isNum(z.height) ? z.height : viewBox[3]!;
  let dd = d;
  let vb: [number, number, number, number] = [viewBox[0]!, viewBox[1]!, viewBox[2]!, viewBox[3]!];
  if (w > 0 && h > 0 && (w !== vb[2] || h !== vb[3] || vb[0] !== 0 || vb[1] !== 0)) {
    const sx = w / vb[2];
    const sy = h / vb[3];
    try {
      dd = serializePath(transformPath(parsePath(d), [sx, 0, 0, sy, -vb[0] * sx, -vb[1] * sy]));
      vb = [0, 0, w, h];
    } catch {
      // `d` tak terurai: biarkan flutter_svg menskalakan viewBox (stroke ikut skala).
    }
  }
  const node = { ...res, type: 'path', d: dd, viewBox: vb, width: w, height: h, fillRule: rule, position: undefined, x: undefined, y: undefined, rotation: undefined, blur: undefined, backdropBlur: undefined, shadows: undefined, blend: undefined, opacity: undefined } as unknown as ResolvedPathNode;
  const out = vectorToSvg(node);
  for (const dr of out.dropped) if (dr.prop.startsWith('fills') || dr.prop.startsWith('stroke')) warn(ctx, 'flutter-approximated', n.id, `Vector ${dr.prop} has no SVG equivalent and was skipped.`);
  let svg = out.svg;
  // `paint-order` stroke-dulu (AD-14) tidak didukung flutter_svg: tulis lapisan stroke lalu lapisan fill secara eksplisit.
  const attrs = res.svg as Record<string, unknown> | undefined;
  if (node.stroke && node.fills?.length && strokeBeforeFill(attrs?.['paint-order'])) {
    const strokeOnly = vectorToSvg({ ...node, fills: undefined } as ResolvedPathNode).svg;
    const fillOnly = vectorToSvg({ ...node, stroke: undefined } as ResolvedPathNode).svg;
    const inner = (s: string) => s.slice(s.indexOf('>') + 1, s.lastIndexOf('</svg>'));
    svg = `${strokeOnly.slice(0, strokeOnly.indexOf('>') + 1)}${inner(strokeOnly)}${inner(fillOnly)}</svg>`;
  }
  if (typeof attrs?.['stroke-dashoffset'] === 'string' && node.stroke) warn(ctx, 'flutter-approximated', n.id, 'stroke-dashoffset is not applied by flutter_svg; the dash pattern starts at the path start.');
  ctx.used.svg = true;
  return call('SvgPicture.string', [[null, str(svg)], ['fit', 'BoxFit.fill']]);
}

function iconWidget(ctx: FlutterCtx, n: Extract<ExpandedChildNode, { type: 'icon' }>): DExpr {
  const key = iconKey(n.lib, n.icon);
  if (!ctx.requested.has(key)) ctx.requested.set(key, { lib: n.lib, icon: n.icon });
  const glyph = ctx.glyphs.get(key);
  if (!glyph) {
    warn(ctx, 'icon-glyph-missing', n.id, `Icon ${n.lib}/${n.icon} has no glyph data; exported as an empty box.`);
    return 'const SizedBox.shrink()';
  }
  const res = (ctx.resolved.get(n.id) ?? n) as Parameters<typeof iconSvgSpec>[0];
  ctx.used.svg = true;
  return call('SvgPicture.string', [[null, str(svgMarkup(iconSvgSpec(res, glyph)))], ['fit', 'BoxFit.fill']]);
}
