// Flutter widget tree from the expanded document (spec-flutter-codegen story 1). The model → widget mapping follows
// the same CSS semantics as render (`@lakar/render` css.ts): fill/hug/fixed sizing, default align stretch, absolute
// children relative to the frame box (outside padding), fill[0] bottom layer, stroke inside/center/outside, σ blur
// = blur/2. Derived values that do not depend on CSS are reused from render (effectiveSizing, textWrapMode,
// frameLayout, hugBoardChild, ellipseShape, iconSvgSpec, vectorToSvg). Pure.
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
import { call, colorLit, flat, list, num, orElse, print, str, type DExpr, type DList } from './dart.js';
import { baselineShift } from './baseline.js';
import type { SupportSection } from './support.js';
import { tokenLiteral, tokenValueIn, type TokenField } from './tokens.js';

/** Flutter target warning (`CodegenWarning` with an extra `flutter-*` code). */
export type FlutterWarning = CodegenWarning;

export type FlutterCtx = {
  doc: LakarDocument;
  fields: Map<string, TokenField>;
  /** true = token ref → `t.<field>`; false = literal value of the board mode (without lakar_tokens.dart). */
  tokens: boolean;
  /** Token mode of the board being exported (for literals when `tokens:false`). */
  mode: string;
  assetBase: string;
  glyphs: Map<string, IconGlyph>;
  requested: Map<string, { lib: string; icon: string }>;
  /** Resolved nodes (token → board mode value) by id, for SVG (path/icon/arc). */
  resolved: Map<string, ResolvedChildNode>;
  warnings: FlutterWarning[];
  used: { tokens: boolean; svg: boolean; support: Set<SupportSection>; ui: boolean };
  /** Component builder (story 2b): instance → widget use; undefined = all instances are inlined. */
  components?: { usage(ctx: FlutterCtx, n: ExpandedChildNode, parent: ParentCtx): DExpr | undefined } | undefined;
  /** Slot frame (expanded id) being built: its children are replaced by a parameter or placeholder. */
  slots?: Map<string, SlotHook> | undefined;
  /** Components used by the file being written (for imports). */
  deps: Set<string>;
  /** Font faces used by text (all token modes) with their characters, per `family|weight|style`. */
  fonts: Map<string, FlutterFontUse>;
  /** Ids of image assets referenced by `AssetImage`. */
  assets: Set<string>;
};

/** One font face used by the export: the daemon bundles its file and checks glyph coverage of `chars`. */
export type FlutterFontUse = { family: string; weight: number; style: 'normal' | 'italic'; chars: Set<string> };

/**
 * Component slot: `param` writes `name ?? <default children>`; `placeholder` writes a marker (comparing the component tree
 * with a use) and records the original child list in `list`/`printed`.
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
// Values (literal or token ref)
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

/** Length in px (double). */
export function len(ctx: FlutterCtx, v: unknown): string | undefined {
  if (isNum(v)) return num(v);
  if (isTokenRef(v)) return tokenExpr(ctx, v);
  return undefined;
}

export function color(ctx: FlutterCtx, v: unknown): string | undefined {
  if (isTokenRef(v)) return tokenExpr(ctx, v);
  return colorLit(v);
}

/** Flutter only names the hundreds; the exact weight of a variable font goes to `fontVariations` (`fontAxes`). */
const weight = (ctx: FlutterCtx, v: unknown): string | undefined => (isNum(v) ? `FontWeight.w${Math.min(900, Math.max(100, Math.round(v / 100) * 100))}` : isTokenRef(v) ? tokenExpr(ctx, v) : undefined);
const family = (ctx: FlutterCtx, v: unknown): string | undefined => (typeof v === 'string' ? str(v) : isTokenRef(v) ? tokenExpr(ctx, v) : undefined);

/** `a / b` or `a * b` of two double expressions (folded when both are numbers). */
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
function stopArgs(ctx: FlutterCtx, nodeId: string, f: Record<string, unknown>): [string, DExpr][] {
  const s = (f.stops as readonly Stop[] | undefined) ?? [];
  const at = s.map((x) => (isNum(x.offset) ? x.offset : 0));
  // v26: Flutter stops stay within 0–1, repeat the whole 0–1 range and always mix in sRGB.
  if (at.some((o) => o < 0 || o > 1)) warn(ctx, 'flutter-approximated', nodeId, 'Gradient stops outside the box were moved to its edge.');
  else if (f.repeating === true && at.length && (Math.min(...at) > 0 || Math.max(...at) < 1)) warn(ctx, 'flutter-approximated', nodeId, 'The repeating gradient repeats once per box instead of once per set of stops.');
  if (typeof f.space === 'string') warn(ctx, 'flutter-approximated', nodeId, `Gradient colours are mixed in sRGB instead of ${f.space}.`);
  return [
    ['colors', list('Color', s.map((x) => color(ctx, x.color) ?? 'Color(0x00000000)'))],
    ['stops', list('double', at.map((o) => num(Math.min(1, Math.max(0, o)))))],
    ...(f.repeating === true ? ([['tileMode', 'TileMode.repeated']] as [string, DExpr][]) : []),
  ];
}

/** Box position (v26) → `Alignment`; only fractions of the box have an equivalent. */
function alignmentOf(p: unknown): string | undefined {
  if (!Array.isArray(p) || p.length !== 2) return undefined;
  const v = p.map((x) => (x === 0 ? 0 : isNum((x as { pct?: unknown } | null)?.pct) ? (x as { pct: number }).pct : undefined));
  return v.every(isNum) ? `Alignment(${num(v[0]! * 2 - 1)}, ${num(v[1]! * 2 - 1)})` : undefined;
}

const IMAGE_REPEAT: Readonly<Record<string, string>> = { both: 'ImageRepeat.repeat', x: 'ImageRepeat.repeatX', y: 'ImageRepeat.repeatY', none: 'ImageRepeat.noRepeat' };

const LINEAR_AXIS: Readonly<Record<number, [string, string]>> = {
  0: ['Alignment.bottomCenter', 'Alignment.topCenter'],
  90: ['Alignment.centerLeft', 'Alignment.centerRight'],
  180: ['Alignment.topCenter', 'Alignment.bottomCenter'],
  270: ['Alignment.centerRight', 'Alignment.centerLeft'],
};

/** One fill → BoxDecoration/ShapeDecoration argument (`color`/`gradient`/`image`); not mappable → undefined. */
function fillArgs(ctx: FlutterCtx, nodeId: string, f: Record<string, unknown>): [string, DExpr][] | undefined {
  const center = Array.isArray(f.center) ? (f.center as number[]) : [0.5, 0.5];
  const placement = f.placement as { size?: unknown; position?: unknown; repeat?: unknown } | undefined;
  if (placement && f.type !== 'image') {
    warn(ctx, 'flutter-unsupported', nodeId, 'A gradient with its own size or position was skipped; Flutter stretches gradients over the whole box.');
    return undefined;
  }
  switch (f.type) {
    case 'solid': {
      const c = color(ctx, f.color);
      return c ? [['color', c]] : undefined;
    }
    case 'linear': {
      const angle = isNum(f.angle) ? f.angle : 180;
      const norm = ((angle % 360) + 360) % 360;
      const axis = LINEAR_AXIS[norm];
      const stops = stopArgs(ctx, nodeId, f);
      if (axis) return [['gradient', call('LinearGradient', [['begin', axis[0]], ['end', axis[1]], ...stops])]];
      ctx.used.support.add('gradient');
      return [['gradient', call('LinearGradient', [['begin', 'Alignment.bottomCenter'], ['end', 'Alignment.topCenter'], ...stops, ['transform', `LakarLinearAngle(${num(angle)})`]])]];
    }
    case 'radial': {
      const oval = Array.isArray(f.radius) ? (f.radius as number[]) : undefined;
      ctx.used.support.add(oval ? 'oval' : 'gradient');
      const r = isNum(f.radius) ? f.radius : 0.5;
      const shape = oval ? `LakarRadialOval(${[...center, ...oval].map((v) => num(v)).join(', ')})` : `LakarRadialEllipse(${num(center[0]!)}, ${num(center[1]!)}, ${num(r)})`;
      return [['gradient', call('RadialGradient', [['center', 'Alignment.center'], ['radius', '0.5'], ...stopArgs(ctx, nodeId, f), ['transform', shape]])]];
    }
    case 'conic': {
      ctx.used.support.add('gradient');
      const a = isNum(f.angle) ? f.angle : 0;
      return [['gradient', call('SweepGradient', [['center', 'Alignment.center'], ...stopArgs(ctx, nodeId, f), ['transform', `LakarConicFrom(${num(a)}, ${num(center[0]!)}, ${num(center[1]!)})`]])]];
    }
    case 'image': {
      if (typeof f.assetId !== 'string') return undefined;
      ctx.assets.add(f.assetId);
      const img: [string | null, DExpr | undefined][] = [['image', `AssetImage(${str(`${ctx.assetBase}${f.assetId}`)})`]];
      if (f.fit === 'tile') img.push(['alignment', 'Alignment.topLeft'], ['fit', 'BoxFit.none'], ['repeat', 'ImageRepeat.repeat']);
      else img.push(['fit', f.fit === 'contain' ? 'BoxFit.contain' : f.fit === 'fill' ? 'BoxFit.fill' : 'BoxFit.cover']);
      if (placement) {
        const alignment = alignmentOf(placement.position);
        const keep = img.filter(([k]) => !(k === 'alignment' && alignment) && !(k === 'repeat' && placement.repeat));
        img.splice(0, img.length, ...keep, ['alignment', alignment], ['repeat', IMAGE_REPEAT[String(placement.repeat)]]);
        if (placement.size !== undefined || (placement.position !== undefined && !alignment)) warn(ctx, 'flutter-approximated', nodeId, 'The exact size or pixel position of an image fill was skipped; it uses its fit mode instead.');
      }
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

/** Converts a CSS blur (σ = blur/2) → `blurRadius` Flutter (σ = r·0.57735 + 0.5). */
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

/** Box stroke → `Border` (all sides or per `sides`); radius + sides: empty sides use the same color so it is uniform. */
function borderExpr(ctx: FlutterCtx, nodeId: string, s: unknown, oval: boolean): DExpr | undefined {
  if (!s || typeof s !== 'object') return undefined;
  const st = s as { color?: unknown; width?: unknown; align?: unknown; sides?: unknown; style?: unknown };
  if (st.style === 'dashed' || st.style === 'dotted') warn(ctx, 'flutter-approximated', nodeId, `The ${st.style} stroke is drawn as a solid line; Flutter has no ${st.style} borders.`);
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
 * Paint layers of one box: stacked DecoratedBoxes (fill[0] outermost = bottom, shadows on the bottom layer),
 * stroke as a foreground decoration over the content (the render `::after` overlay).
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
  const border = borderExpr(ctx, n.id, n.stroke, oval);
  if (border) {
    const d = oval ? call('ShapeDecoration', [['shape', border]]) : call('BoxDecoration', [['border', border], ['borderRadius', radius]]);
    out = call('DecoratedBox', [['position', 'DecorationPosition.foreground'], ['decoration', d], ['child', out]]);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Effects and parent context
// ---------------------------------------------------------------------------

/** 4×5 colour matrix of a CSS filter function (Filter Effects spec §shorthands); undefined = not a colour filter. */
function colorMatrix(type: unknown, v: number): number[] | undefined {
  const mix = (m: readonly number[], k: number) => m.map((x, i) => (i % 4 === 0 ? 1 - k : 0) + x * k);
  const rows = (m: readonly number[], offset = 0) => [0, 1, 2].flatMap((r) => [m[r * 3]!, m[r * 3 + 1]!, m[r * 3 + 2]!, 0, offset]).concat([0, 0, 0, 1, 0]);
  const scale = (k: number) => [k, 0, 0, 0, k, 0, 0, 0, k];
  const LUMA = [0.2126, 0.7152, 0.0722, 0.2126, 0.7152, 0.0722, 0.2126, 0.7152, 0.0722];
  const k = Math.min(1, Math.max(0, v));
  switch (type) {
    case 'brightness':
      return rows(scale(v));
    case 'contrast':
      return rows(scale(v), 127.5 * (1 - v));
    case 'saturate':
      return rows(mix(LUMA, 1 - v));
    case 'grayscale':
      return rows(mix(LUMA, k));
    case 'sepia':
      return rows(mix([0.393, 0.769, 0.189, 0.349, 0.686, 0.168, 0.272, 0.534, 0.131], k));
    case 'invert':
      return rows(scale(1 - 2 * k), 255 * k);
    case 'opacity':
      return [...rows(scale(1)).slice(0, 15), 0, 0, 0, k, 0];
    case 'hueRotate': {
      const c = Math.cos((v * Math.PI) / 180);
      const s = Math.sin((v * Math.PI) / 180);
      const luma = [0.213, 0.715, 0.072];
      const sin = [-0.213, -0.715, 0.928, 0.143, 0.14, -0.283, -0.787, 0.715, 0.072];
      return rows(sin.map((x, i) => luma[i % 3]! + c * ((i % 4 === 0 ? 1 : 0) - luma[i % 3]!) + s * x));
    }
    default:
      return undefined;
  }
}

/** Typed filters (v26) → `ImageFilter`/`ColorFilter` expressions in CSS order; `dropShadow` has no equivalent. */
function filterExprs(ctx: FlutterCtx, nodeId: string, filters: unknown): string[] {
  if (!Array.isArray(filters)) return [];
  return (filters as { type?: unknown; value?: unknown }[]).flatMap((f) => {
    if (f.type === 'dropShadow' || !isNum(f.value)) {
      warn(ctx, 'flutter-unsupported', nodeId, 'The drop shadow filter was skipped.');
      return [];
    }
    if (f.type === 'blur') {
      if (f.value <= 0) return [];
      ctx.used.ui = true;
      return [`ImageFilter.blur(sigmaX: ${num(f.value)}, sigmaY: ${num(f.value)})`];
    }
    const m = colorMatrix(f.type, f.value);
    return m ? [`const ColorFilter.matrix(<double>[${m.map((x) => num(+x.toFixed(5))).join(', ')}])`] : [];
  });
}

/** One gradient over a widget through `ShaderMask`: gradient text (`srcIn`) and alpha masks (`dstIn`). */
const shaderMask = (gradient: DExpr, blend: 'srcIn' | 'dstIn', child: DExpr): DExpr =>
  call('ShaderMask', [['blendMode', `BlendMode.${blend}`], ['shaderCallback', `(bounds) => ${flat(gradient)}.createShader(bounds)`], ['child', child]]);

const gradientOf = (ctx: FlutterCtx, nodeId: string, f: Record<string, unknown> | undefined): DExpr | undefined =>
  f && (f.type === 'linear' || f.type === 'radial' || f.type === 'conic') ? fillArgs(ctx, nodeId, f)?.find(([k]) => k === 'gradient')?.[1] : undefined;

/** v26 matrix → `Transform`; the origin is an alignment (fractions of the box) plus an offset (pixels). */
function matrixWidget(ctx: FlutterCtx, n: Record<string, unknown> & { id: string }, child: DExpr): DExpr {
  const t = n.transform as { matrix?: unknown; origin?: unknown } | undefined;
  const m = Array.isArray(t?.matrix) && t.matrix.every(isNum) ? (t.matrix as number[]) : undefined;
  if (!m) return child;
  const cells = m.length === 6 ? [m[0]!, m[1]!, 0, 0, m[2]!, m[3]!, 0, 0, 0, 0, 1, 0, m[4]!, m[5]!, 0, 1] : m;
  const origin = Array.isArray(t!.origin) ? (t!.origin as unknown[]) : undefined;
  const pct = (v: unknown) => (isNum(v) ? 0 : isNum((v as { pct?: unknown } | null)?.pct) ? (v as { pct: number }).pct : 0.5);
  const px = (v: unknown) => (isNum(v) ? v : 0);
  if (origin && ((isNum(n.rotation) && n.rotation) || n.flipX === true || n.flipY === true)) warn(ctx, 'flutter-approximated', n.id, 'Rotation and flip turn around the centre instead of the transform origin.');
  return call('Transform', [
    ['transform', `Matrix4(${cells.map((v) => String(+v.toFixed(8))).join(', ')})`],
    ['alignment', origin ? `Alignment(${num(pct(origin[0]) * 2 - 1)}, ${num(pct(origin[1]) * 2 - 1)})` : 'Alignment.center'],
    ['origin', origin && (px(origin[0]) || px(origin[1])) ? `Offset(${num(px(origin[0]))}, ${num(px(origin[1]))})` : undefined],
    ['child', child],
  ]);
}

function effects(ctx: FlutterCtx, n: Record<string, unknown> & { id: string }, w: DExpr, radius: string | undefined): DExpr {
  let out = w;
  if (typeof n.blend === 'string' && n.blend !== 'normal') warn(ctx, 'flutter-unsupported', n.id, `Layer blend mode "${n.blend}" was skipped.`);
  const behind: string[] = [];
  if (isNum(n.backdropBlur) && n.backdropBlur > 0) {
    ctx.used.ui = true;
    const s = num(n.backdropBlur / 2);
    behind.push(`ImageFilter.blur(sigmaX: ${s}, sigmaY: ${s})`);
  }
  behind.push(...filterExprs(ctx, n.id, n.backdropFilters));
  if (behind.length) {
    if (behind.length > 1) ctx.used.ui = true;
    const filter = behind.reduce((inner, outer) => `ImageFilter.compose(outer: ${outer}, inner: ${inner})`);
    out = call(radius ? 'ClipRRect' : 'ClipRect', [['borderRadius', radius], ['child', call('BackdropFilter', [['filter', filter], ['child', out]])]]);
  }
  if (isNum(n.blur) && n.blur > 0) {
    ctx.used.ui = true;
    const s = num(n.blur / 2);
    out = call('ImageFiltered', [['imageFilter', `ImageFilter.blur(sigmaX: ${s}, sigmaY: ${s})`], ['child', out]]);
  }
  for (const f of filterExprs(ctx, n.id, n.filters)) out = f.startsWith('const ColorFilter') ? call('ColorFiltered', [['colorFilter', f], ['child', out]]) : call('ImageFiltered', [['imageFilter', f], ['child', out]]);
  if (n.clipPath !== undefined) warn(ctx, 'flutter-unsupported', n.id, 'The clip shape was skipped; write a CustomClipper to cut this layer.');
  if (n.mask !== undefined) {
    const layers = (n.mask as { layers?: Record<string, unknown>[] }).layers ?? [];
    const g = layers.length === 1 ? gradientOf(ctx, n.id, layers[0]) : undefined;
    if (g) out = shaderMask(g, 'dstIn', out);
    else warn(ctx, 'flutter-unsupported', n.id, 'The mask was skipped; only a single gradient mask has a Flutter equivalent.');
  }
  if (isNum(n.opacity) && n.opacity < 1) out = call('Opacity', [['opacity', num(n.opacity)], ['child', out]]);
  out = matrixWidget(ctx, n, out);
  if (isNum(n.rotation) && n.rotation) out = call('Transform.rotate', [['angle', num((n.rotation * Math.PI) / 180)], ['child', out]]);
  // Mirroring (v20) after rotation, like CSS `scale()`; hidden = Visibility (only absolute layers and roots; hidden flow children are left out above).
  if (n.flipX === true || n.flipY === true)
    out = call('Transform.flip', [...(n.flipX === true ? [['flipX', 'true'] as [string, string]] : []), ...(n.flipY === true ? [['flipY', 'true'] as [string, string]] : []), ['child', out]]);
  if (n.hidden === true) out = call('Visibility', [['visible', 'false'], ['child', out]]);
  return out;
}

/** Parent layout context for one child. */
export type ParentCtx = {
  /** `root` = export root (no parent wrapper). */
  layout: 'row' | 'column' | 'wrap' | 'grid' | 'stack' | 'root';
  /** The parent stretches children without a cross size (default/stretch align, CSS align-items stretch). */
  stretch: boolean;
  /** Parent size in the design (for v14 constraints). */
  size?: { w?: number | undefined; h?: number | undefined } | undefined;
  /** Cumulative shift of a negative gap (second flow child onwards). */
  shift?: number | undefined;
  /** Unbounded main axis (scroll view content): a main-axis `fill` cannot become Expanded. */
  noFlex?: boolean | undefined;
};

type Sizing = { width?: unknown; height?: unknown; minWidth?: unknown; maxWidth?: unknown; minHeight?: unknown; maxHeight?: unknown };

/**
 * Definite size on an axis from the node's own size (number/token or fill). On purpose ignores parent stretch so that
 * widget content does not depend on context (component = use): tight bounds from the parent are still passed on by constraints.
 */
type Definite = { w: boolean; h: boolean };

function definiteOf(z: Sizing): Definite {
  const own = (v: unknown) => isNum(v) || isTokenRef(v) || v === 'fill';
  return { w: own(z.width), h: own(z.height) };
}

/**
 * Wraps with size, then the parent wrappers. The order follows CSS: cross stretch (align-self stretch) goes into the same
 * SizedBox as the fixed size and sits INSIDE ConstrainedBox, so min/max still limit the stretched width.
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

/** Absolute child: Positioned (x/y, fill → edge 0) or LakarPinned for v14 constraints other than start. */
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

/** Widget of one child node in its parent context (an instance equal to its component → component widget use). */
export function nodeWidget(ctx: FlutterCtx, n: ExpandedChildNode, parent: ParentCtx): DExpr {
  const use = ctx.components?.usage(ctx, n, parent);
  if (use !== undefined) return use;
  return placeNode(ctx, n, nodeBody(ctx, n), parent);
}

/** Size and parent wrappers for the body `body` of node `n` (also used for component uses). */
export function placeNode(ctx: FlutterCtx, n: ExpandedChildNode, body: DExpr, parent: ParentCtx): DExpr {
  return place(ctx, n, effectiveSizing(n as never) as Sizing, body, parent);
}

/** Node widget body without size/position against the parent: content, semantics, and effects. Free of parent context. */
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

/** Schema align → CrossAxisAlignment mapping (stretch/default → start + per-child stretch). */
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

/** Frame/board content: flow children in Row/Column/Wrap (+ padding), absolute children in a Stack, then clip and paint. */
function frameContent(ctx: FlutterCtx, n: ExpandedFrameNode | (ExpandedBoardNode & { layout?: undefined }), def: Definite, radius: string | undefined, board = false): DExpr {
  const f = n as ExpandedFrameNode;
  const layout = board ? 'column' : frameLayout(f);
  const kids = board ? (n as ExpandedBoardNode).children.map((c) => hugBoardChild(n as ExpandedBoardNode, c)) : f.children;
  // A hidden child is left out: `spacing` would keep its gap, while CSS `display: none` takes none.
  const flowKids = layout === 'none' ? [] : kids.filter((c) => (c as { position?: unknown }).position !== 'absolute' && (c as { hidden?: unknown }).hidden !== true);
  const absKids = kids.filter((c) => layout === 'none' || (c as { position?: unknown }).position === 'absolute');
  const size = { w: isNum(n.width) ? n.width : undefined, h: isNum(n.height) ? n.height : undefined };
  const align = board ? 'start' : (f.align as string | undefined);
  const stretch = align === undefined || align === 'stretch';
  // Scrolling frame (scrollY): content inside a vertical scroll view, so the frame does not limit content height.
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
      // Boards and clip frames: content larger than the box is cut silently (CSS overflow hidden). Flutter Flex throws
      // an overflow assertion, so the Flex is released on the main axis (OverflowBox: min = box, unbounded max); justify
      // still works while the content fits. Only when both axes are definite and there is no main-axis `fill` child (needs a bound).
      const fills = flowKids.filter((c) => (effectiveSizing(c as never) as Sizing)[row ? 'width' : 'height'] === 'fill');
      const mainFill = fills.length > 0;
      // CSS `flex: 1 1 0` uses item padding (border-box) as the minimum basis; Expanded splits evenly without padding.
      // Same result only when all fill siblings have the same main-axis padding.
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
      // Cross stretch of children needs a cross bound: when the frame is not definite on the cross axis, measure from content (CSS: row height = tallest child).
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
    // passthrough: flow content gets the frame constraints as they are (tight → fills the box, loose → content size), same
    // as a CSS flow child; absolute children are relative to the Stack box = the frame box.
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
 * Grid layout v4 → `LakarGrid` (lakar_support.dart). Tracks and gaps per axis as they are; `justify` → justify-content
 * of the column tracks. Children: width without size/fill stretches (justify-items normal), height without size stretches when
 * `align` is empty/stretch (align-items), otherwise positioned start/center/end in the cell.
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

/** Root board: SizedBox width/height (hug → no height) with a column of children (align flex-start). */
export function boardWidget(ctx: FlutterCtx, b: ExpandedBoardNode): DExpr {
  const def: Definite = { w: true, h: isNum(b.height) };
  const content = frameContent(ctx, b, def, undefined, true);
  return call('SizedBox', [['width', num(b.width)], ['height', isNum(b.height) ? num(b.height) : undefined], ['child', content]]);
}

// ---------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------

type TextStyleSrc = { family?: unknown; weight?: unknown; style?: unknown; size?: unknown; lineHeight?: unknown; letterSpacing?: unknown; color?: unknown; decoration?: unknown; fills?: unknown; background?: unknown; backgroundPadding?: unknown; backgroundRadius?: unknown; baselineShift?: unknown };

const DECORATION: Readonly<Record<string, string>> = { underline: 'TextDecoration.underline', strikethrough: 'TextDecoration.lineThrough', none: 'TextDecoration.none' };

/**
 * TextStyle from text properties. `full` = the full node style; otherwise a run override (only set keys).
 * `node` = node size and lineHeight: CSS inherits line-height as px, Flutter `height` is a multiplier, so
 * a run that changes size without lineHeight gets `height` = node px / run size.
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
  const fill = Array.isArray(s.fills) && s.fills.length === 1 && (s.fills[0] as { type?: unknown }).type === 'solid' ? (s.fills[0] as { color: unknown }).color : undefined;
  const ink = fill ?? s.color;
  if (full || ink !== undefined) args.push(['color', color(ctx, ink ?? '#000000') ?? 'Color(0xFF000000)']);
  const back = color(ctx, s.background);
  if (back) args.push(['backgroundColor', back]);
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

/**
 * Font axes (v26): the exact weight when Flutter has no name for it or the document font is variable, plus the node's
 * own axes. Undefined for ordinary fonts, so older documents keep their output.
 */
function fontAxes(ctx: FlutterCtx, n: { variations?: Readonly<Record<string, number>> | undefined }, fam: unknown, w: unknown): DExpr | undefined {
  const name = valueIn(ctx, fam ?? DEFAULT_FONT.family, ctx.mode);
  const value = valueIn(ctx, w ?? DEFAULT_FONT.weight, ctx.mode);
  const own = Object.entries(ctx.doc.fonts ?? {}).find(([k]) => k.toLowerCase() === String(name).toLowerCase())?.[1];
  const variable = own?.faces.some((f) => typeof f.weight !== 'number') === true;
  const axes = [...(isNum(value) && (variable || value % 100 !== 0) ? [`FontVariation('wght', ${num(value)})`] : []), ...Object.entries(n.variations ?? {}).map(([tag, v]) => `FontVariation(${str(tag)}, ${num(v)})`)];
  return axes.length ? list('FontVariation', axes) : undefined;
}

/** Gradient over a whole text (v26 `fills`): only the top layer, as `ShaderMask` takes one shader. */
function textGradient(ctx: FlutterCtx, n: { id: string; fills?: readonly unknown[] | undefined }): DExpr | undefined {
  const fills = (n.fills ?? []) as Record<string, unknown>[];
  if (!fills.length || (fills.length === 1 && fills[0]!.type === 'solid')) return undefined;
  const g = gradientOf(ctx, n.id, fills.at(-1));
  if (!g) warn(ctx, 'flutter-unsupported', n.id, 'The text fill was skipped; only a gradient has a Flutter equivalent.');
  else if (fills.length > 1) warn(ctx, 'flutter-approximated', n.id, 'Only the top fill of the text is drawn.');
  return g;
}

/** What a run (v26) loses in Flutter. */
function runWarnings(ctx: FlutterCtx, nodeId: string, st: TextStyleSrc, underGradient: boolean): void {
  const layered = Array.isArray(st.fills) && st.fills.length > 0 && !(st.fills.length === 1 && (st.fills[0] as { type?: unknown }).type === 'solid');
  if (layered) warn(ctx, 'flutter-approximated', nodeId, 'A gradient on part of a text is drawn in the plain text colour.');
  if (underGradient && (st.color !== undefined || st.background !== undefined || layered)) warn(ctx, 'flutter-approximated', nodeId, 'Colours on part of a gradient text are covered by the gradient.');
  if (st.backgroundPadding !== undefined || st.backgroundRadius !== undefined) warn(ctx, 'flutter-approximated', nodeId, 'The highlight is drawn without its padding and rounded corners.');
  if (isNum(st.baselineShift) && st.baselineShift) warn(ctx, 'flutter-approximated', nodeId, 'Raised or lowered text stays on the baseline.');
}

const TEXT_ALIGN: Readonly<Record<string, string>> = { left: 'TextAlign.left', center: 'TextAlign.center', right: 'TextAlign.right', justify: 'TextAlign.justify' };

function textWidget(ctx: FlutterCtx, n: Extract<ExpandedChildNode, { type: 'text' }>): DExpr {
  noteFonts(ctx, n);
  const extra: [string, DExpr | undefined][] = [];
  const features = [...(n.numeric === 'tabular' ? ['FontFeature.tabularFigures()'] : []), ...Object.entries(n.features ?? {}).map(([tag, v]) => `FontFeature(${str(tag)}, ${v})`)];
  if (features.length) extra.push(['fontFeatures', list('FontFeature', features)]);
  const axes = fontAxes(ctx, n, n.family, n.weight);
  if (axes) extra.push(['fontVariations', axes]);
  const gradient = textGradient(ctx, n);
  if (gradient && Array.isArray(n.shadows) && n.shadows.length) warn(ctx, 'flutter-approximated', n.id, 'Shadows on gradient text were skipped.');
  extra.push(['shadows', gradient ? undefined : textShadows(ctx, n)]);
  if (n.textStroke !== undefined) warn(ctx, 'flutter-unsupported', n.id, 'The letter outline was skipped.');
  if (n.indent) warn(ctx, 'flutter-approximated', n.id, 'Flutter text has no first-line indent; it was skipped.');
  if (n.wrapStyle !== undefined) warn(ctx, 'flutter-approximated', n.id, `Flutter breaks lines its own way; "${n.wrapStyle}" wrapping was skipped.`);
  // Under a gradient only the glyph coverage counts, so the text itself is opaque.
  const base = textStyle(ctx, gradient ? { ...n, color: '#000000', fills: undefined } : n, n, true, extra);
  const wrap = textWrapMode(n);
  const common: [string, DExpr | undefined][] = [
    ['style', base],
    ['textAlign', TEXT_ALIGN[String(n.align)]],
    ['softWrap', wrap === 'auto' ? 'false' : undefined],
    ['maxLines', n.maxLines === undefined ? undefined : String(n.maxLines)],
    ['overflow', n.maxLines === undefined ? 'TextOverflow.visible' : 'TextOverflow.ellipsis'],
    ['textHeightBehavior', n.lineHeight !== undefined ? call('const TextHeightBehavior', [['leadingDistribution', 'TextLeadingDistribution.even']]) : undefined],
  ];
  const runs = n.runs;
  const done = (w: DExpr): DExpr => alignBaseline(ctx, n, gradient ? shaderMask(gradient, 'srcIn', w) : w);
  if (!runs?.length) return done(call('Text', [[null, str(n.content)], ...common]));
  const spans: DExpr[] = [];
  let pos = 0;
  for (const run of runs) {
    if (run.start > pos) spans.push(call('TextSpan', [['text', str(n.content.slice(pos, run.start))]]));
    const st = run.style as TextStyleSrc;
    const runAxes = st.family !== undefined || st.weight !== undefined ? fontAxes(ctx, n, st.family ?? n.family, st.weight ?? n.weight) : undefined;
    runWarnings(ctx, n.id, st, gradient !== undefined);
    spans.push(call('TextSpan', [['text', str(n.content.slice(run.start, run.start + run.length))], ['style', Object.keys(st).length ? textStyle(ctx, st, n, false, runAxes ? [['fontVariations', runAxes]] : []) : undefined]]));
    pos = run.start + run.length;
  }
  if (pos < n.content.length) spans.push(call('TextSpan', [['text', str(n.content.slice(pos))]]));
  return done(call('Text.rich', [[null, call('TextSpan', [['children', list('InlineSpan', spans)]])], ...common]));
}

/**
 * Records the font faces of a text (node and runs) for every mode that can be active at runtime: all token modes when
 * `lakar_tokens.dart` is included, otherwise only the board mode. Characters are recorded per face for the glyph subset check.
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
      // Component text parameters are built as the sentinel `\ue000prop\ue001` (components.ts), not as text content.
      for (const ch of text.replace(/\ue000[^\ue001]*\ue001/g, '')) use.chars.add(ch);
      ctx.fonts.set(key, use);
    }
  }
}

/** Literal value or token ref in `mode` (undefined when it does not resolve). */
function valueIn(ctx: FlutterCtx, v: unknown, mode: string): unknown {
  if (!isTokenRef(v)) return v;
  const def = (ctx.doc.tokens as Record<string, TokenDef> | undefined)?.[v.$token];
  return def ? tokenValueIn(def, mode) : undefined;
}

/**
 * Wraps text with lineHeight in `Transform.translate` (paint only, layout unchanged) so its baseline matches
 * Chromium render (`baselineShift`). Skipped when runs change family/size/lineHeight (mixed line metrics),
 * the family is unknown, or the shift differs between token modes.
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
// Vectors and icons (flutter_svg)
// ---------------------------------------------------------------------------

/** Pure SvgSpec → SVG markup (attributes only; `style` only holds resolved token var()). */
export function svgMarkup(spec: SvgSpec): string {
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const attrs = spec.attrs.filter(([k]) => k !== 'aria-hidden').map(([k, v]) => ` ${k}="${esc(v)}"`).join('');
  const open = spec.tag === 'svg' ? `<svg xmlns="http://www.w3.org/2000/svg"${attrs}` : `<${spec.tag}${attrs}`;
  return spec.children.length ? `${open}>${spec.children.map(svgMarkup).join('')}</${spec.tag}>` : `${open}/>`;
}

/**
 * Path/ellipse arc → `SvgPicture.string` from `vectorToSvg` (AD-14 emitter) over the resolved node. When the box size
 * is numeric and differs from the viewBox, `d` is mapped into box space so the stroke width stays in px (render: non-scaling
 * stroke; flutter_svg does not support `vector-effect`).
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
      // `d` cannot be parsed: let flutter_svg scale the viewBox (the stroke scales too).
    }
  }
  const node = { ...res, type: 'path', d: dd, viewBox: vb, width: w, height: h, fillRule: rule, position: undefined, x: undefined, y: undefined, rotation: undefined, blur: undefined, backdropBlur: undefined, shadows: undefined, blend: undefined, opacity: undefined } as unknown as ResolvedPathNode;
  const out = vectorToSvg(node);
  for (const dr of out.dropped) if (dr.prop.startsWith('fills') || dr.prop.startsWith('stroke')) warn(ctx, 'flutter-approximated', n.id, `Vector ${dr.prop} has no SVG equivalent and was skipped.`);
  let svg = out.svg;
  // `paint-order` stroke-first (AD-14) is not supported by flutter_svg: write the stroke layer then the fill layer explicitly.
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
