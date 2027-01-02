// Keyframe steps → CSS declarations for one node (v26). `opacity`/`translate`/`rotate`/`scale` map to their own CSS
// property and need no context. Everything else depends on the node: filters, transforms, and shadows are lists, so every
// step has to repeat the node's static values, and some properties paint on an inner element (a "part") instead of on
// the node. Static values are read back from the same css.ts declarations the renderer applies, never rebuilt here.
import type { AnimationEasing, AnyNode, KeyframeProps, KeyframeStep } from '@lakar/schema';
import { boxShadowWithStrokeCss, dropShadowFilterList, effectDecls, effectiveSizing, textShadowCss, type CssDecl, type ParentLayout, type ShadowLike, type StrokeLike } from './css.js';
import { splitTopLevel } from './css-reverse.js';
import { flattenArcs, parsePath } from './path-data.js';
import { ellipseShape, pathShape, type Shape } from './shape.js';
import { hexRgba, matrix16, sampleProp } from './animation-values.js';

/** Marks the inner elements that keyframes paint on; written only when an animation needs it. */
export const PART_ATTR = 'data-lakar-part';
/** `self` = the node element, `fill` = the fill layer of a path/arc, `stroke` = the inner stroke overlay. */
export type MotionPart = 'self' | 'fill' | 'stroke';
export const MOTION_PARTS: readonly MotionPart[] = ['self', 'fill', 'stroke'];

/** What a node looks like to the compiler. `scrollY`/`layout` come from its parent, as in the renderer. */
export type MotionContext = { node: AnyNode; layout: ParentLayout; scrollY: number; perspective?: number | undefined };
/** The bits of a resolved animation that shape its keyframes. */
export type MotionSource = { steps: readonly KeyframeStep[]; easing: AnimationEasing; composition: 'replace' | 'add' };
export type CssStep = { offset: number; easing?: AnimationEasing | undefined; decls: CssDecl[] };
export type NodeKeyframes = Partial<Record<MotionPart, CssStep[]>>;

type Prop = keyof KeyframeProps;
type NodeBag = Record<string, unknown> & { type?: unknown };
type Kind = 'box' | 'shape' | 'text' | 'icon' | 'other';

const FREE: ReadonlySet<string> = new Set(['opacity', 'translate', 'rotate', 'scale']);
const FILTER_FN = { blur: 'blur', brightness: 'brightness', contrast: 'contrast', saturate: 'saturate', grayscale: 'grayscale', hueRotate: 'hue-rotate' } as const;
type FilterProp = keyof typeof FILTER_FN;
const FILTER_PROPS = Object.keys(FILTER_FN) as FilterProp[];
const FILTER_NEUTRAL: Readonly<Record<FilterProp, number>> = { blur: 0, brightness: 1, contrast: 1, saturate: 1, grayscale: 0, hueRotate: 0 };
const IDENTITY6 = [1, 0, 0, 1, 0, 0] as const;

const num = (v: number) => String(+v.toFixed(4));
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const bag = (n: AnyNode) => n as unknown as NodeBag;

/** True when the steps only use the four properties whose CSS does not depend on the node. */
export const contextFree = (steps: readonly KeyframeStep[]): boolean => steps.every((s) => Object.keys(s.props).every((k) => FREE.has(k)));
const uses = (steps: readonly KeyframeStep[], ...props: Prop[]): boolean => steps.some((s) => props.some((p) => s.props[p] !== undefined));

function kindOf(n: AnyNode): Kind {
  const b = bag(n);
  if (b.type === 'path') return 'shape';
  if (b.type === 'ellipse') return ellipseShape(n as never) === 'box' ? 'box' : 'shape';
  if (b.type === 'text' || b.type === 'icon') return b.type;
  return b.type === 'board' || b.type === 'frame' || b.type === 'rect' ? 'box' : 'other';
}

const fillsOf = (n: AnyNode): readonly { type?: unknown; color?: unknown }[] => (Array.isArray(bag(n).fills) ? (bag(n).fills as { type?: unknown }[]) : []);
const strokeOf = (n: AnyNode): StrokeLike | undefined => bag(n).stroke as StrokeLike | undefined;

/** `fill` can change only a plain colour at the bottom of the fill stack (or an empty stack). */
const fillAnimatable = (n: AnyNode): boolean => {
  const fills = fillsOf(n);
  return !fills.length || fills[0]!.type === 'solid';
};

/** What the renderer and the code export have to prepare on a node for its animations and state looks. */
export type MotionNeeds = {
  /** Paint the bottom solid fill as `background-color`, so a colour keyframe is not hidden behind a gradient layer. */
  liftFill: boolean;
  /** Mark the fill layer / stroke overlay with `PART_ATTR`. */
  fillPart: boolean;
  strokePart: boolean;
  /** Draw the icon with `currentColor`. */
  iconColor: boolean;
};
export function motionNeeds(n: AnyNode, list: readonly { steps: readonly KeyframeStep[] }[]): MotionNeeds {
  const any = (...p: Prop[]) => list.some((a) => uses(a.steps, ...p));
  const kind = kindOf(n);
  const liftFill = (kind === 'box' || kind === 'shape') && any('fill') && fillAnimatable(n);
  return {
    liftFill,
    fillPart: kind === 'shape' && (liftFill || any('fillPosition')),
    strokePart: !!strokeOf(n) && ((kind === 'box' && any('strokeColor', 'radius')) || (kind === 'shape' && any('strokeColor', 'trim'))),
    iconColor: kind === 'icon' && any('fill', 'color', 'strokeColor'),
  };
}

const declOf = (decls: readonly CssDecl[], prop: string) => decls.find(([p]) => p === prop)?.[1];
const fnName = (fn: string) => fn.slice(0, Math.max(0, fn.indexOf('(')));
const fnNumber = (fn: string): number | undefined => {
  const m = /^[a-z-]+\(\s*(-?[\d.]+(?:e-?\d+)?)(px|deg|%)?\s*\)$/i.exec(fn);
  return m ? Number(m[1]) / (m[2] === '%' ? 100 : 1) : undefined;
};
const filterFn = (p: FilterProp, v: number) => `${FILTER_FN[p]}(${p === 'blur' ? `${num(v / 2)}px` : p === 'hueRotate' ? `${num(v)}deg` : num(v)})`;

const lengthOf = (v: unknown): string => (isNum(v) ? `${num(v)}px` : `${num(Number((v as { pct?: unknown })?.pct ?? 0) * 100)}%`);
const radiusValue = (v: unknown): string => (Array.isArray(v) ? v.map((x) => `${num(Number(x))}px`).join(' ') : `${num(Number(v))}px`);

const staticInset = (n: AnyNode): { edges: unknown[]; radius?: unknown } | undefined => {
  const c = bag(n).clipPath as { type?: unknown; top?: unknown; right?: unknown; bottom?: unknown; left?: unknown; radius?: unknown } | undefined;
  return c?.type === 'inset' ? { edges: [c.top, c.right, c.bottom, c.left], radius: c.radius } : undefined;
};

/** Resting value of one fill layer on the `background-position` axis pair. */
function layerPosition(f: { type?: unknown; fit?: unknown; placement?: unknown }): string {
  const p = (f.placement as { position?: unknown } | undefined)?.position;
  if (Array.isArray(p)) return `${lengthOf(p[0])} ${lengthOf(p[1])}`;
  return f.type === 'image' && (f.fit === 'cover' || f.fit === 'contain') ? '50% 50%' : '0% 0%';
}

// --- trim ------------------------------------------------------------------------------------------------------------

/** Length of the longest sub-path in viewBox units, scaled per axis, plus its horizontal and vertical travel. */
function contourLengths(shape: Shape, kx: number, ky: number): { length: number; h: number; v: number } {
  let best = { length: 0, h: 0, v: 0 }, cur = { length: 0, h: 0, v: 0 };
  let at: [number, number] = [0, 0], start: [number, number] = [0, 0];
  const line = (x: number, y: number) => {
    const dx = Math.abs(x - at[0]) * kx, dy = Math.abs(y - at[1]) * ky;
    cur.length += Math.hypot(dx, dy);
    cur.h += dx;
    cur.v += dy;
    at = [x, y];
    if (cur.length > best.length) best = { ...cur };
  };
  const curve = (f: (t: number) => [number, number]) => {
    const n = 48;
    for (let i = 1; i <= n; i++) line(...f(i / n));
  };
  for (const s of flattenArcs(parsePath(shape.d))) {
    const a = s.args as readonly number[];
    if (s.cmd === 'M') {
      cur = { length: 0, h: 0, v: 0 };
      at = [a[0]!, a[1]!];
      start = at;
    } else if (s.cmd === 'L') line(a[0]!, a[1]!);
    else if (s.cmd === 'Z') line(start[0], start[1]);
    else if (s.cmd === 'Q') {
      const [x0, y0] = at;
      curve((t) => [(1 - t) ** 2 * x0 + 2 * (1 - t) * t * a[0]! + t * t * a[2]!, (1 - t) ** 2 * y0 + 2 * (1 - t) * t * a[1]! + t * t * a[3]!]);
    } else if (s.cmd === 'C') {
      const [x0, y0] = at;
      const b = (t: number, i: 0 | 1, p0: number) => (1 - t) ** 3 * p0 + 3 * (1 - t) ** 2 * t * a[i]! + 3 * (1 - t) * t * t * a[2 + i]! + t ** 3 * a[4 + i]!;
      curve((t) => [b(t, 0, x0), b(t, 1, y0)]);
    }
  }
  return best;
}

const shapeOf = (n: AnyNode): Shape | undefined => {
  if (bag(n).type === 'path') return pathShape(n as never);
  const s = ellipseShape(n as never);
  return typeof s === 'string' ? undefined : s;
};

/** Stroke length as a CSS length factory. The stroke does not scale with the viewBox, so dashes are box pixels. */
function trimLength(ctx: MotionContext, sizeMoves: boolean): { at: (f: number) => string; container: boolean } | undefined {
  const shape = shapeOf(ctx.node);
  if (!shape) return undefined;
  const [, , w, h] = shape.viewBox;
  const size = effectiveSizing(bag(ctx.node) as never);
  if (!sizeMoves && isNum(size.width) && isNum(size.height)) {
    const { length } = contourLengths(shape, size.width / w, size.height / h);
    return { at: (f) => `${num(f * length)}px`, container: false };
  }
  // Size known only to the browser: container units. Exact for straight lines and for boxes that keep the viewBox
  // proportions; otherwise an upper bound, so the full stroke is always reachable.
  const l = contourLengths(shape, 1, 1);
  return {
    at: (f) =>
      f === 0
        ? '0px'
        : `min(${num((f * l.h * 100) / w)}cqw + ${num((f * l.v * 100) / h)}cqh, max(${num((f * l.length * 100) / w)}cqw, ${num((f * l.length * 100) / h)}cqh))`,
    container: true,
  };
}

/** Dash pattern in box pixels for a path of known size, at `k` pixels per viewBox unit; undefined = nothing visible. */
export function trimDash(n: AnyNode, k: readonly [number, number], t: readonly number[]): { visible: number; gap: number; offset: number } | undefined {
  const shape = shapeOf(n);
  const from = Math.min(t[0]!, t[1]!), to = Math.max(t[0]!, t[1]!);
  if (!shape || from === to) return undefined;
  const { length } = contourLengths(shape, k[0], k[1]);
  return { visible: +((to - from) * length + (to >= 1 ? 1 : 0)).toFixed(4), gap: +(2 * length + 2).toFixed(4), offset: +(-from * length).toFixed(4) };
}

function trimDecls(t: readonly number[], len: { at: (f: number) => string }): CssDecl[] {
  const from = Math.min(t[0]!, t[1]!), to = Math.max(t[0]!, t[1]!);
  const end = to >= 1 ? ' + 1px' : '';
  const offset = len.at(from);
  return [
    ['stroke-dasharray', `calc(${len.at(to - from)}${end}) calc(${len.at(2)} + 2px)`],
    ['stroke-dashoffset', from === 0 ? '0px' : `calc(-1 * ${offset})`],
    // A zero-length dash still draws round and square caps.
    ['visibility', from === to ? 'hidden' : 'visible'],
  ];
}

// --- steps -----------------------------------------------------------------------------------------------------------

/** Builds declarations for the animations of one node. */
export class NodeMotion {
  readonly kind: Kind;
  readonly warnings: string[] = [];
  /** Declarations the node element needs for its keyframes to work (not animated themselves). */
  readonly setup: CssDecl[] = [];
  private readonly statics: readonly CssDecl[];
  private readonly filters: string[];
  private readonly transforms: string[];
  private readonly trim: ReturnType<typeof trimLength>;
  private readonly shadowsInFilter: boolean;

  constructor(
    private readonly ctx: MotionContext,
    list: readonly { steps: readonly KeyframeStep[] }[],
  ) {
    const n = ctx.node;
    this.kind = kindOf(n);
    this.shadowsInFilter = this.kind === 'shape' || this.kind === 'icon';
    const drop = this.shadowsInFilter ? dropShadowFilterList(bag(n).shadows as ShadowLike[] | undefined) : [];
    this.statics = bag(n).type === 'board' ? [] : effectDecls(bag(n) as never, ctx.scrollY, drop, ctx.perspective);
    this.filters = splitTopLevel(declOf(this.statics, 'filter') ?? '', ' ').slice(drop.length);
    this.transforms = splitTopLevel(declOf(this.statics, 'transform') ?? '', ' ');
    const any = (...p: Prop[]) => list.some((a) => uses(a.steps, ...p));
    const sizeMoves = any('width', 'height');
    this.trim = any('trim') && this.kind === 'shape' && strokeOf(n) ? trimLength(ctx, sizeMoves) : undefined;
    if (this.trim?.container) this.setup.push(['container-type', 'size']);
    if (sizeMoves) this.setup.push(['interpolate-size', 'allow-keywords']);
    // Along the parent's direction a fixed size is also the flex basis, which would win over the animated size.
    const main = this.flows('row') ? 'width' : this.flows('column') ? 'height' : undefined;
    if (main && any(main) && isNum((effectiveSizing(bag(n) as never) as Record<string, unknown>)[main])) this.setup.push(['flex-basis', 'auto!important']);
    if (any('fill') && (this.kind === 'box' || this.kind === 'shape') && !fillAnimatable(n)) {
      this.warnings.push(`Fill colour animation on ${String(bag(n).name ?? 'layer')} is ignored: its bottom fill is not a solid colour.`);
    }
  }

  private flows(direction: 'row' | 'column'): boolean {
    return this.ctx.layout === direction && bag(this.ctx.node).position !== 'absolute' && bag(this.ctx.node).type !== 'board';
  }

  /** The node's own value of a property that lives in a list (or has no usable CSS starting value). */
  private base(p: Prop, add: boolean): unknown {
    const n = bag(this.ctx.node);
    if ((FILTER_PROPS as string[]).includes(p)) {
      const neutral = FILTER_NEUTRAL[p as FilterProp];
      const fn = add ? undefined : this.filters.find((f) => fnName(f) === FILTER_FN[p as FilterProp]);
      const v = fn ? fnNumber(fn) : undefined;
      return v === undefined ? neutral : p === 'blur' ? v * 2 : v;
    }
    switch (p) {
      case 'skew':
        return [0, 0];
      case 'matrix':
        return IDENTITY6;
      case 'shadows':
        return add ? [] : Array.isArray(n.shadows) ? n.shadows : [];
      case 'strokeColor':
        return strokeOf(this.ctx.node)?.color;
      case 'clip':
        return staticInset(this.ctx.node)?.edges.map((v) => v ?? 0) ?? [0, 0, 0, 0];
      case 'trim':
        return [0, 1];
      default:
        return undefined;
    }
  }

  private filterCss(at: (p: Prop) => unknown, used: readonly FilterProp[], shadows: boolean, pad: number, add: boolean): string {
    const list = add ? [] : [...this.filters];
    for (const p of used) {
      const css = filterFn(p, Number(at(p)));
      const i = list.findIndex((f) => fnName(f) === FILTER_FN[p]);
      if (i >= 0) list[i] = css;
      else list.push(css);
    }
    const own = (shadows ? at('shadows') : add ? [] : bag(this.ctx.node).shadows) as ShadowLike[] | undefined;
    const drop = dropShadowFilterList(own);
    // Filter lists only blend when their functions line up, so every step carries the same number of shadows.
    while (shadows && drop.length < pad) drop.push('drop-shadow(0px 0px 0px #00000000)');
    return [...drop, ...list].join(' ') || 'none';
  }

  private transformCss(at: (p: Prop) => unknown, skew: boolean, matrix: 0 | 6 | 16, add: boolean): string {
    const list = add ? [] : [...this.transforms];
    if (skew) {
      const s = at('skew') as number[];
      list.push(`skew(${num(s[0]!)}deg, ${num(s[1]!)}deg)`);
    }
    if (matrix) {
      const m = at('matrix') as readonly number[];
      const v = matrix === 16 ? matrix16(m) : m;
      list.push(`${matrix === 16 ? 'matrix3d' : 'matrix'}(${v.map((x) => +x.toFixed(6)).join(', ')})`);
    }
    return list.join(' ') || 'none';
  }

  /** Declarations of the properties that stand on their own in a step. */
  private plain(p: Readonly<KeyframeProps>, out: Record<MotionPart, CssDecl[]>): void {
    const { self, fill, stroke } = out;
    const n = this.ctx.node;
    self.push(...freeDecls(p));
    const glyph = this.kind === 'text' ? (p.color ?? p.fill) : this.kind === 'icon' ? (p.color ?? p.fill ?? p.strokeColor) : undefined;
    if (glyph) self.push(['color', glyph]);
    if (p.fill && (this.kind === 'box' || this.kind === 'shape') && fillAnimatable(n)) (this.kind === 'shape' ? fill : self).push(['background-color', p.fill]);
    if (p.strokeColor && strokeOf(n)) {
      if (this.kind === 'box') stroke.push(['border-color', p.strokeColor]);
      else if (this.kind === 'shape') stroke.push(['stroke', p.strokeColor]);
      else if (this.kind === 'text') self.push(['-webkit-text-stroke-color', p.strokeColor]);
    }
    if (p.radius !== undefined && this.kind === 'box') {
      self.push(['border-radius', radiusValue(p.radius)]);
      if (strokeOf(n)) stroke.push(['border-radius', radiusValue(p.radius)]);
    }
    for (const [key, axis] of [
      ['width', 'row'],
      ['height', 'column'],
    ] as const) {
      const v = p[key];
      if (v === undefined) continue;
      const css = `${num(v)}px`;
      self.push([key, css]);
      // A `fill` size comes from growing, so the keyframe has to stop that too.
      if (this.flows(axis) && bag(n)[key] === 'fill') self.push(['flex-basis', css], ['flex-grow', '0']);
    }
    if (p.letterSpacing !== undefined && this.kind === 'text') self.push(['letter-spacing', `${num(p.letterSpacing)}em`]);
    if (p.fillPosition && (this.kind === 'box' || this.kind === 'shape')) {
      const fills = fillsOf(n);
      const layers = [...fills].reverse();
      if (layers.length) {
        const rest = layers.slice(1).map((f) => layerPosition(f));
        (this.kind === 'shape' ? fill : self).push(['background-position', [`${lengthOf(p.fillPosition[0])} ${lengthOf(p.fillPosition[1])}`, ...rest].join(', ')]);
      }
    }
  }

  /** CSS keyframe steps of one animation, per part. A part without declarations is left out. */
  keyframes(a: MotionSource): NodeKeyframes {
    const add = a.composition === 'add';
    const used = (p: Prop) => uses(a.steps, p);
    const filterUsed = FILTER_PROPS.filter(used);
    const strokeInShadow = this.kind === 'box' && used('strokeColor') && !!boxShadowWithStrokeCss(strokeOf(this.ctx.node), undefined);
    const groups: { props: Prop[]; endpoints: boolean; decls: (at: (p: Prop) => unknown, out: Record<MotionPart, CssDecl[]>) => void }[] = [];
    const dropShadows = this.shadowsInFilter && used('shadows');
    if (filterUsed.length || dropShadows) {
      const shadowCount = Math.max(0, ...[...a.steps.map((s) => s.props.shadows), add ? [] : (this.base('shadows', false) as ShadowLike[])].map((s) => dropShadowFilterList(s as ShadowLike[] | undefined).length));
      groups.push({ props: [...filterUsed, ...(dropShadows ? (['shadows'] as const) : [])], endpoints: true, decls: (at, out) => void out.self.push(['filter', this.filterCss(at, filterUsed, dropShadows, shadowCount, add)]) });
    }
    if (used('skew') || used('matrix')) {
      const matrix = !used('matrix') ? 0 : a.steps.some((s) => s.props.matrix?.length === 16) ? 16 : 6;
      groups.push({ props: ['skew', 'matrix'], endpoints: true, decls: (at, out) => void out.self.push(['transform', this.transformCss(at, used('skew'), matrix, add)]) });
    }
    if (this.kind === 'box' && (used('shadows') || strokeInShadow)) {
      groups.push({
        props: ['shadows', 'strokeColor'],
        endpoints: false,
        decls: (at, out) => {
          const stroke = strokeOf(this.ctx.node);
          const painted = stroke && !add ? { ...stroke, color: used('strokeColor') ? at('strokeColor') : stroke.color } : undefined;
          const shadows = (used('shadows') ? at('shadows') : bag(this.ctx.node).shadows) as ShadowLike[] | undefined;
          out.self.push(['box-shadow', boxShadowWithStrokeCss(painted, shadows) ?? 'none']);
        },
      });
    }
    if (this.kind === 'text' && used('shadows')) groups.push({ props: ['shadows'], endpoints: false, decls: (at, out) => void out.self.push(['text-shadow', textShadowCss(at('shadows') as ShadowLike[]) ?? 'none']) });
    if (used('clip')) {
      const inset = staticInset(this.ctx.node);
      const round = inset?.radius !== undefined ? ` round ${radiusValue(inset.radius)}` : '';
      const other = bag(this.ctx.node).clipPath !== undefined && !inset;
      groups.push({ props: ['clip'], endpoints: !other, decls: (at, out) => void out.self.push(['clip-path', `inset(${(at('clip') as unknown[]).map(lengthOf).join(' ')}${round})`]) });
    }
    if (this.trim) {
      const len = this.trim;
      if (used('trim')) groups.push({ props: ['trim'], endpoints: true, decls: (at, out) => void out.stroke.push(...trimDecls(at('trim') as number[], len)) });
    }

    const withEnds = groups.some((g) => g.endpoints);
    const offsets = new Map<number, KeyframeStep | undefined>(a.steps.map((s) => [s.offset, s]));
    if (withEnds) for (const o of [0, 1]) if (!offsets.has(o)) offsets.set(o, undefined);
    const keyed = new Map<Prop, KeyframeStep[]>();
    /** Steps that set `p`, closed off with the node's own value at both ends, so a value exists at every offset. */
    const track = (p: Prop): KeyframeStep[] => {
      const hit = keyed.get(p);
      if (hit) return hit;
      const own = a.steps.filter((s) => s.props[p] !== undefined);
      const base = this.base(p, add);
      const end = (offset: number): KeyframeStep[] => (base === undefined ? [] : [{ offset, props: { [p]: base } as KeyframeProps }]);
      const out = [...(own[0]?.offset === 0 ? [] : end(0)), ...own, ...(own.at(-1)?.offset === 1 ? [] : end(1))];
      keyed.set(p, out);
      return out;
    };
    const result: NodeKeyframes = {};
    for (const [offset, step] of [...offsets].sort(([x], [y]) => x - y)) {
      const out: Record<MotionPart, CssDecl[]> = { self: [], fill: [], stroke: [] };
      if (step) this.plain(step.props, out);
      for (const g of groups) {
        const here = step && g.props.some((p) => step.props[p] !== undefined);
        if (!here && !(g.endpoints && (offset === 0 || offset === 1))) continue;
        g.decls((p) => step?.props[p] ?? sampleProp(track(p), p, offset, a.easing) ?? this.base(p, add), out);
      }
      for (const part of MOTION_PARTS) if (out[part].length) (result[part] ??= []).push({ offset, easing: step?.easing, decls: out[part] });
    }
    return result;
  }

  /**
   * The node held at one set of values (a hover or switch state): the same declarations a keyframe step would get. `also`:
   * values other states of the node use; the ones that share a CSS list with `props` are written out at rest, because a
   * browser only blends lists that line up.
   */
  state(props: KeyframeProps, also?: KeyframeProps): Partial<Record<MotionPart, CssDecl[]>> {
    const beside = also ? Object.fromEntries(this.families().filter((f) => f.some((p) => props[p] !== undefined)).flatMap((f) => f.flatMap((p) => (also[p] === undefined ? [] : [[p, also[p]]])))) : {};
    const steps = this.keyframes({ steps: [...(Object.keys(beside).length ? [{ offset: 0, props: beside as KeyframeProps }] : []), { offset: 1, props }], easing: 'linear', composition: 'replace' });
    return Object.fromEntries(MOTION_PARTS.flatMap((p) => (steps[p] ? [[p, steps[p]!.find((s) => s.offset === 1)?.decls ?? []]] : [])));
  }

  /** The node's rest values for the list-valued properties of a hover state, in the same shape as `state`. */
  rest(props: KeyframeProps, trimStart?: readonly number[]): Partial<Record<MotionPart, CssDecl[]>> {
    const steps = this.keyframes({ steps: [{ offset: 1, props }], easing: 'linear', composition: 'replace' });
    const out: Partial<Record<MotionPart, CssDecl[]>> = {};
    for (const p of MOTION_PARTS) {
      const decls = steps[p]?.find((s) => s.offset === 0)?.decls;
      if (decls) out[p] = decls;
    }
    if (trimStart && this.trim) out.stroke = trimDecls(trimStart, this.trim);
    return out;
  }

  /** Properties that end up in the same CSS property of this node, so one value cannot be set without the others. */
  families(): readonly (readonly Prop[])[] {
    return [
      this.shadowsInFilter ? [...FILTER_PROPS, 'shadows'] : FILTER_PROPS,
      ['skew', 'matrix'],
      ...(this.kind === 'box' && boxShadowWithStrokeCss(strokeOf(this.ctx.node), undefined) ? [['shadows', 'strokeColor'] as const] : []),
    ];
  }

  /** Whether a hover transition needs `value` spelled out at rest: the browser cannot blend from the node's own one. */
  needsRest(prop: string, value: string): boolean {
    const own = declOf(this.statics, prop);
    if (prop === 'filter') return own !== undefined && !value.startsWith(own);
    return prop === 'clip-path' || prop === 'stroke-dasharray' || prop === 'stroke-dashoffset' || prop === 'visibility';
  }

  /** Whether `props` leave the node where its static values already put it. */
  isRest(props: KeyframeProps): boolean {
    const n = bag(this.ctx.node);
    const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
    return Object.entries(props).every(([k, v]) => {
      switch (k as Prop) {
        case 'opacity':
          return v === (isNum(n.opacity) ? n.opacity : 1);
        case 'translate':
          return same(v, [0, 0]);
        case 'rotate':
          return (typeof v === 'number' ? v : (v as { angle: number }).angle) === 0;
        case 'scale':
          return same(v, 1) || same(v, [1, 1]);
        case 'fill':
        case 'color': {
          const own = k === 'fill' && (this.kind === 'box' || this.kind === 'shape') ? fillsOf(this.ctx.node)[0]?.color : n.color;
          return same(hexRgba(v), hexRgba(own));
        }
        case 'width':
        case 'height':
        case 'radius':
        case 'letterSpacing':
          return same(v, n[k]);
        case 'fillPosition':
          return false;
        default:
          return same(k === 'matrix' ? matrix16(v as number[]) : v, k === 'matrix' ? matrix16(IDENTITY6) : this.base(k as Prop, false));
      }
    });
  }
}

/** The four context-free properties, in the order released documents already rely on. */
export function freeDecls(props: Readonly<KeyframeProps>): CssDecl[] {
  const out: CssDecl[] = [];
  if (isNum(props.opacity)) out.push(['opacity', String(props.opacity)]);
  if (props.translate !== undefined) out.push(['translate', `${props.translate[0]}px ${props.translate[1]}px`]);
  if (props.rotate !== undefined) out.push(['rotate', typeof props.rotate === 'number' ? `${props.rotate}deg` : `${props.rotate.x} ${props.rotate.y} ${props.rotate.z} ${props.rotate.angle}deg`]);
  if (props.scale !== undefined) {
    const v = Array.isArray(props.scale) ? props.scale : [props.scale, props.scale];
    out.push(['scale', `${v[0]} ${v[1]}`]);
  }
  return out;
}

/** `transform-origin` for a pair of typed lengths. */
export const originCss = (o: readonly unknown[]): string => `${lengthOf(o[0])} ${lengthOf(o[1])}`;
