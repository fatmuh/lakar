// What an element looks like at one moment, and that look as numbers a Lakar keyframe can hold. Reading keeps computed
// values as text (fast, done every frame); numbers are made later, relative to the pose the page was read in.
import { matrixOf } from '../prepare';

export type Which = '' | '::before' | '::after';
/** Computed values by CSS name; `m` = translate, rotate, scale and transform together, `at` = place set by CSS offsets. */
export type Look = Record<string, string>;

const BOX = ['opacity', 'visibility', 'filter', 'background-color', 'color', 'border-top-color', 'border-top-width', 'box-shadow', 'border-top-left-radius', 'border-top-right-radius', 'border-bottom-right-radius', 'border-bottom-left-radius', 'width', 'height', 'clip-path', 'letter-spacing', 'background-position', 'font-size'] as const;
const SHAPE = ['opacity', 'visibility', 'filter', 'fill', 'stroke', 'stroke-dasharray', 'stroke-dashoffset', 'd'] as const;
const inSvg = (el: Element) => !!(el as SVGElement).ownerSVGElement;

const px = (s: string | undefined) => Number.parseFloat(s ?? '') || 0;
const none = (s: string | undefined) => !s || s === 'none';

export const styleOf = (el: Element, which: Which) => getComputedStyle(el, which || undefined);
/** Size without transforms. */
export function sizeOf(el: Element, which: Which, cs = styleOf(el, which)): { w: number; h: number } {
  if (!which && el instanceof HTMLElement) return { w: el.offsetWidth, h: el.offsetHeight };
  if (!which && inSvg(el)) {
    try {
      const b = (el as SVGGraphicsElement).getBBox();
      return { w: b.width, h: b.height };
    } catch {
      return { w: 0, h: 0 };
    }
  }
  const edges = cs.boxSizing === 'border-box' ? 0 : 1;
  return { w: px(cs.width) + edges * (px(cs.paddingLeft) + px(cs.paddingRight) + px(cs.borderLeftWidth) + px(cs.borderRightWidth)), h: px(cs.height) + edges * (px(cs.paddingTop) + px(cs.paddingBottom) + px(cs.borderTopWidth) + px(cs.borderBottomWidth)) };
}

const flat = (m: DOMMatrix) => m.is2D || (m.m13 === 0 && m.m14 === 0 && m.m23 === 0 && m.m24 === 0 && m.m31 === 0 && m.m32 === 0 && m.m34 === 0 && m.m43 === 0);

function matrixText(el: Element, which: Which, cs: CSSStyleDeclaration): string {
  if (inSvg(el)) {
    // The attribute and the CSS property both end up here.
    const g = el as SVGGraphicsElement;
    const base = g.transform?.baseVal?.consolidate()?.matrix;
    if (none(cs.transform) && none(cs.translate) && none(cs.rotate) && none(cs.scale)) return base ? [base.a, base.b, base.c, base.d, base.e, base.f].join(' ') : '';
    const [ox, oy] = cs.transformOrigin.split(' ').map(px);
    const box = cs.transformBox === 'fill-box' ? g.getBBox() : { x: 0, y: 0 };
    const o = [box.x + (ox ?? 0), box.y + (oy ?? 0)] as const;
    const m = new DOMMatrix().translateSelf(o[0], o[1]).multiplySelf(matrixOf(el, cs, sizeOf(el, which, cs))).translateSelf(-o[0], -o[1]);
    return [m.a, m.b, m.c, m.d, m.e, m.f].join(' ');
  }
  if (none(cs.transform) && none(cs.translate) && none(cs.rotate) && none(cs.scale)) return '';
  let m = matrixOf(el, cs, which ? sizeOf(el, which, cs) : undefined);
  if (flat(m)) return [m.a, m.b, m.c, m.d, m.e, m.f].join(' ');
  const parent = which ? el : el.parentElement;
  const up = parent && getComputedStyle(parent);
  if (up && !none(up.perspective) && el instanceof HTMLElement && parent instanceof HTMLElement && !which) {
    const [vx, vy] = up.perspectiveOrigin.split(' ').map(px);
    const [ox, oy] = cs.transformOrigin.split(' ').map(px);
    const inside = el.offsetParent === parent;
    const dx = vx! - (el.offsetLeft - (inside ? 0 : parent.offsetLeft) + ox!), dy = vy! - (el.offsetTop - (inside ? 0 : parent.offsetTop) + oy!);
    const view = new DOMMatrix();
    view.m34 = -1 / Math.max(1, px(up.perspective));
    m = new DOMMatrix().translateSelf(dx, dy).multiplySelf(view).translateSelf(-dx, -dy).multiplySelf(m);
  }
  return [...m.toFloat64Array()].join(' ');
}

export function readLook(el: Element, which: Which = ''): Look {
  const cs = styleOf(el, which);
  const out: Look = { m: matrixText(el, which, cs) };
  for (const p of inSvg(el) ? SHAPE : BOX) out[p] = cs.getPropertyValue(p);
  if (!inSvg(el) && cs.position !== 'static') {
    const at = (s: string) => (s === 'auto' ? 0 : px(s));
    out.at = `${at(cs.left) + px(cs.marginLeft)} ${at(cs.top) + px(cs.marginTop)}`;
  } else if (!inSvg(el)) out.at = `${px(cs.marginLeft)} ${px(cs.marginTop)}`;
  // Where the layout puts it: what grows to the left or the top stays at neither of them.
  if (!which && el instanceof HTMLElement) out.off = `${el.offsetLeft} ${el.offsetTop}`;
  return out;
}

let pen: CanvasRenderingContext2D | null = null;
const colors = new Map<string, number[] | undefined>();
/** Any CSS colour → red, green, blue (0–255) and alpha (0–1). */
export function rgba(css: string | undefined): number[] | undefined {
  if (!css) return undefined;
  if (colors.has(css)) return colors.get(css);
  const m = /^rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\)$/.exec(css);
  let out = m ? [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])] : undefined;
  if (!out && css !== 'none' && !css.startsWith('url(')) {
    pen ??= new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true }) as unknown as CanvasRenderingContext2D;
    pen.clearRect(0, 0, 1, 1);
    pen.fillStyle = css;
    pen.fillRect(0, 0, 1, 1);
    const d = pen.getImageData(0, 0, 1, 1).data;
    out = [d[0]!, d[1]!, d[2]!, Math.round((d[3]! / 255) * 1000) / 1000];
  }
  if (colors.size > 5000) colors.clear();
  colors.set(css, out);
  return out;
}

const split = (s: string, by: string): string[] => {
  const out: string[] = [];
  let depth = 0, cur = '';
  for (const ch of s) {
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    if (depth === 0 && ch === by) {
      if (cur.trim()) out.push(cur.trim());
      cur = '';
    } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
};

/** One animated quantity of a layer: numbers that can be compared, averaged and fitted. */
export type Values = Record<string, number[]>;
const FILTERS: Record<string, [name: string, rest: number]> = { blur: ['blur', 0], brightness: ['brightness', 1], contrast: ['contrast', 1], saturate: ['saturate', 1], grayscale: ['grayscale', 0], 'hue-rotate': ['hueRotate', 0] };
const IDENTITY = [1, 0, 0, 1, 0, 0];

/** The parts of a look that change on their own, as numbers. What Lakar cannot animate goes to `lost`. */
export function numbers(look: Look, size: { w: number; h: number }, el: Element, lost: (css: string) => void): Values {
  const v: Values = {};
  const svg = inSvg(el);
  v.opacity = [look.visibility === 'hidden' || look.visibility === 'collapse' ? 0 : Number(look.opacity ?? 1)];
  if (!none(look.filter)) {
    for (const f of split(look.filter!, ' ')) {
      const m = /^([a-z-]+)\(\s*(-?[\d.e-]+)(px|deg|%)?\s*\)$/.exec(f);
      const known = m && FILTERS[m[1]!];
      if (known) v[known[0]] = [(Number(m[2]) / (m[3] === '%' ? 100 : 1)) * (known[0] === 'blur' ? 2 : 1)];
      else lost('filter');
    }
  }
  const m = look.m ? look.m.split(' ').map(Number) : IDENTITY;
  v.m = m.length === 16 ? m : [...m];
  const at = (look.at ?? '0 0').split(' ').map(Number);
  v.at = [at[0]!, at[1]!];
  if (look.off) v.off = look.off.split(' ').map(Number);
  if (svg) {
    const [fill, stroke] = [rgba(look.fill), rgba(look.stroke)];
    if (fill) v.fill = fill;
    if (stroke) v.strokeColor = stroke;
    const trim = trimOf(look, el, lost);
    if (trim) v.trim = trim;
    return v;
  }
  v.fill = rgba(look['background-color']) ?? [0, 0, 0, 0];
  v.color = rgba(look.color) ?? [0, 0, 0, 1];
  if (px(look['border-top-width'])) v.strokeColor = rgba(look['border-top-color']) ?? [0, 0, 0, 0];
  v.shadows = none(look['box-shadow']) ? [] : split(look['box-shadow']!, ',').flatMap((s) => {
    const parts = split(s, ' ');
    const inset = parts.includes('inset') ? 1 : 0;
    const lengths = parts.filter((p) => /^-?[\d.]+px$/.test(p)).map(px);
    const color = rgba(parts.find((p) => p !== 'inset' && !/^-?[\d.]+px$/.test(p))) ?? [0, 0, 0, 1];
    return [lengths[0] ?? 0, lengths[1] ?? 0, lengths[2] ?? 0, lengths[3] ?? 0, ...color, inset];
  });
  v.radius = ['border-top-left-radius', 'border-top-right-radius', 'border-bottom-right-radius', 'border-bottom-left-radius'].map((k) => {
    const first = (look[k] ?? '').split(' ')[0]!;
    return first.endsWith('%') ? (px(first) / 100) * size.w : px(first);
  });
  v.width = [size.w];
  v.height = [size.h];
  const clip = look['clip-path'];
  if (none(clip)) v.clip = [0, 0, 0, 0];
  else {
    const inset = /^inset\(([^)]*?)(?:\s+round\s.*)?\)$/.exec(clip!);
    const e = inset && inset[1]!.trim().split(/\s+/);
    if (e) v.clip = [e[0]!, e[1] ?? e[0]!, e[2] ?? e[0]!, e[3] ?? e[1] ?? e[0]!].map((s, i) => (s.endsWith('%') ? px(s) / 100 : px(s) / (i % 2 ? size.w || 1 : size.h || 1)));
    else v.shape = [hash(clip!)];
  }
  v.letterSpacing = [look['letter-spacing'] === 'normal' ? 0 : px(look['letter-spacing']) / (px(look['font-size']) || 16)];
  const pos = split(look['background-position'] ?? '', ',')[0]?.split(' ') ?? [];
  if (pos.length === 2 && pos.every((p) => /^-?[\d.]+(px|%)$/.test(p))) v[`fillPosition ${pos.map((p) => (p.endsWith('%') ? '%' : 'p')).join('')}`] = pos.map((p) => (p.endsWith('%') ? px(p) / 100 : px(p)));
  return v;
}

const hash = (s: string) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 1e9, 7);

/** A dashed line that draws itself → the visible part of the path. */
function trimOf(look: Look, el: Element, lost: (css: string) => void): number[] | undefined {
  if (none(look['stroke-dasharray'])) return [0, 1];
  const dash = look['stroke-dasharray']!.split(/[\s,]+/).map(px);
  const g = el as SVGGeometryElement;
  const own = Number(g.getAttribute('pathLength'));
  let length = own;
  try {
    if (!own) length = g.getTotalLength();
  } catch {
    return undefined;
  }
  if (!length) return undefined;
  const [on, off] = [dash[0]!, dash[1] ?? dash[0]!];
  // A dash pattern of its own, not one long dash.
  if (on + off < length * 0.98 || dash.length > 2) {
    if (px(look['stroke-dashoffset'])) lost('stroke-dashoffset');
    return undefined;
  }
  const from = -px(look['stroke-dashoffset']);
  let a = Math.min(1, Math.max(0, from / length)), b = Math.min(1, Math.max(0, (from + on) / length));
  // The next dash of the pattern.
  if (a >= 1 || b <= a) {
    const shift = from >= 0 ? -(on + off) : on + off;
    const [a2, b2] = [(from + shift) / length, (from + shift + on) / length].map((x) => Math.min(1, Math.max(0, x)));
    if (b2! - a2! > b - a) [a, b] = [a2!, b2!];
  }
  return [Math.min(a, b), b];
}

/** How far a quantity may be off before it shows, per number. */
export function tolerance(name: string, v: readonly number[], size: { w: number; h: number }): number[] {
  const side = Math.max(40, size.w, size.h) / 2;
  const key = name.split(' ')[0]!;
  const one: Record<string, number> = { translate: 0.6, rotate: Math.min(1, (0.8 / side) * 57.3), scale: Math.min(0.01, 0.8 / side), opacity: 0.012, blur: 0.6, brightness: 0.02, contrast: 0.02, saturate: 0.02, grayscale: 0.02, hueRotate: 2, radius: 0.6, width: 0.8, height: 0.8, clip: Math.min(0.01, 0.8 / side), letterSpacing: 0.002, trim: 0.005, shape: 0.5 };
  if (key === 'fill' || key === 'color' || key === 'strokeColor') return [4, 4, 4, 0.015];
  if (key === 'shadows') return v.map((_, i) => (i % 9 < 4 ? 0.8 : i % 9 < 7 ? 6 : i % 9 === 7 ? 0.02 : 0.5));
  if (key === 'fillPosition') return v.map((_, i) => (name.endsWith('%') || name.includes('%') ? Math.min(0.01, 0.8 / side) : 0.8) * (i < 2 ? 1 : 1));
  if (key === 'matrix') return v.length === 6 ? v.map((_, i) => (i < 4 ? Math.min(0.01, 0.8 / side) : 0.6)) : v.map((_, i) => (i === 12 || i === 13 ? 0.6 : i === 14 ? 2 : i % 4 === 3 ? 1e-5 : Math.min(0.01, 0.8 / side)));
  return v.map(() => one[key] ?? 0.5);
}

type Turn = { rot: number; sx: number; sy: number };
/** `scale` then `rotate`, or undefined when the matrix also skews. `near` = rotation (degrees) to stay close to. */
function turnOf([a, b, c, d]: readonly number[], near: number): Turn | undefined {
  let sx = Math.hypot(a!, b!), sy = Math.hypot(c!, d!);
  if (sx > 1e-4 && sy > 1e-4 && Math.abs(a! * c! + b! * d!) / (sx * sy) > 2e-3) return undefined;
  let rot = sx > 1e-4 ? (Math.atan2(b!, a!) * 180) / Math.PI : sy > 1e-4 ? (Math.atan2(-c!, d!) * 180) / Math.PI : near;
  if (a! * d! - b! * c! < 0) sy = -sy;
  // The same matrix is also a half turn with both scales mirrored.
  const away = (r: number) => Math.abs(((((r - near) % 360) + 540) % 360) - 180);
  if (away(rot + 180) + 1e-6 < away(rot)) {
    rot += 180;
    sx = -sx;
    sy = -sy;
  }
  while (rot - near > 180) rot -= 360;
  while (rot - near < -180) rot += 360;
  return { rot, sx, sy };
}

const invert = (m: readonly number[]): DOMMatrix => new DOMMatrix([...m]).inverse();

/**
 * Matrices over time → values for Lakar: `translate`, `rotate` and `scale` are applied outside the layer's own
 * transform, `matrix` inside it. `rest` is the matrix the layer already has, `turned` known full turns (degrees, per item).
 */
export function relative(list: readonly Values[], rest: Values, turned?: readonly (number | undefined)[]): Values[] {
  const shift = (v: Values) => [v.m!.length === 16 ? v.m![12]! : v.m![4]!, v.m!.length === 16 ? v.m![13]! : v.m![5]!].map((n, i) => n + v.at![i]!);
  const home = shift(rest);
  const moves = list.map((v) => shift(v).map((n, i) => n - home[i]!));
  const plain = rest.m!.length === 6 && list.every((v) => v.m!.length === 6);
  if (plain) {
    const own = turnOf(rest.m!, 0);
    const even = own && Math.abs(Math.abs(own.sx) - Math.abs(own.sy)) < 1e-3;
    let near = own?.rot ?? 0;
    const out: Values[] = [];
    for (const [i, v] of list.entries()) {
      const t = own && turnOf(v.m!, turned?.[i] ?? near);
      if (!t || !own.sx || !own.sy || !(even || Math.abs(own.rot % 180) < 0.01 || Math.abs(t.rot - own.rot) < 0.01 || Math.abs(t.sx / own.sx - t.sy / own.sy) < 1e-3)) break;
      near = t.rot;
      out.push({ translate: moves[i]!, rotate: [t.rot - own.rot], scale: [t.sx / own.sx, t.sy / own.sy] });
    }
    // Mirrored both ways all the time is half a turn.
    if (out.length && out.every((o) => o.scale![0]! < 0 && o.scale![1]! < 0)) for (const o of out) {
      o.rotate = [o.rotate![0]! + 180];
      o.scale = [-o.scale![0]!, -o.scale![1]!];
    }
    // A rest that is turned and then scaled differently on both sides only fits when the scale keeps its proportions.
    if (out.length === list.length && (Math.abs(own!.rot) < 0.01 || even || out.every((o) => Math.abs(o.scale![0]! - o.scale![1]!) < 1e-3))) {
      if (!even || Math.abs(own!.rot) < 0.01 || out.every((o) => Math.abs(o.scale![0]! - o.scale![1]!) < 1e-3)) return out;
    }
  }
  // Around the same origin: rest · X = now.
  const bare = (m: readonly number[], x: number, y: number) => (m.length === 16 ? [...m.slice(0, 12), x, y, m[14]!, m[15]!] : [...m.slice(0, 4), x, y]);
  const back = invert(bare(rest.m!, 0, 0));
  const deep = !plain;
  return list.map((v, i) => {
    const m = back.multiply(new DOMMatrix(bare(v.m!, moves[i]![0]!, moves[i]![1]!)));
    return { matrix: deep ? [...m.toFloat64Array()] : [m.a, m.b, m.c, m.d, m.e, m.f] };
  });
}

const r = (n: number, d: number) => {
  const k = 10 ** d;
  const v = Math.round(n * k) / k;
  return Object.is(v, -0) ? 0 : v;
};
const hex = (c: readonly number[]) => `#${[c[0]!, c[1]!, c[2]!, ...(c[3]! < 0.999 ? [c[3]! * 255] : [])].map((n) => Math.round(Math.min(255, Math.max(0, n))).toString(16).padStart(2, '0')).join('').toUpperCase()}`;

/** Fitted numbers → the keyframe property they stand for. */
export function propOf(name: string, v: readonly number[]): Record<string, unknown> {
  const [key, units] = name.split(' ');
  const low = (n: number) => Math.max(0, r(n, 3));
  switch (key) {
    case 'translate': return { translate: [r(v[0]!, 2), r(v[1]!, 2)] };
    case 'rotate': return { rotate: r(v[0]!, 2) };
    case 'scale': return { scale: Math.abs(v[0]! - v[1]!) < 5e-4 ? r(v[0]!, 4) : [r(v[0]!, 4), r(v[1]!, 4)] };
    case 'matrix': return { matrix: v.map((n) => r(n, 6)) };
    case 'opacity': return { opacity: Math.min(1, low(v[0]!)) };
    case 'hueRotate': return { hueRotate: r(v[0]!, 1) };
    case 'letterSpacing': return { letterSpacing: r(v[0]!, 4) };
    case 'fill': case 'color': case 'strokeColor': return { [key]: hex(v) };
    case 'radius': return { radius: v.every((n) => Math.abs(n - v[0]!) < 0.05) ? low(v[0]!) : v.map(low) };
    case 'clip': return { clip: v.map((n) => ({ pct: r(n, 4) })) };
    case 'trim': return { trim: v.map((n) => Math.min(1, low(n))) };
    case 'fillPosition': return { fillPosition: v.map((n, i) => (units?.[i] === '%' ? { pct: r(n, 4) } : r(n, 2))) };
    case 'shadows': {
      const out = [];
      for (let i = 0; i + 8 < v.length + 0; i += 9) out.push({ ...(v[i + 8]! > 0.5 ? { type: 'inner' } : {}), x: r(v[i]!, 1), y: r(v[i + 1]!, 1), blur: low(v[i + 2]!), ...(Math.abs(v[i + 3]!) > 0.05 ? { spread: r(v[i + 3]!, 1) } : {}), color: hex(v.slice(i + 4, i + 8)) });
      return { shadows: out.slice(0, 8) };
    }
    default: return { [key!]: low(v[0]!) };
  }
}

/** Shadow lists of different length get invisible shadows, so they can be compared; the same for missing filters. */
export function align(list: Values[]): void {
  const names = new Set(list.flatMap((v) => Object.keys(v)));
  for (const n of names) {
    if (n === 'shadows') {
      const most = Math.max(...list.map((v) => v.shadows?.length ?? 0));
      const full = list.find((v) => v.shadows?.length === most)?.shadows ?? [];
      for (const v of list) {
        const own = (v.shadows ??= []);
        for (let i = own.length; i < most; i++) own.push(i % 9 < 4 || i % 9 === 7 ? 0 : full[i]!);
      }
    } else if (Object.values(FILTERS).some(([f]) => f === n)) {
      const rest = Object.values(FILTERS).find(([f]) => f === n)![1];
      for (const v of list) v[n] ??= [rest];
    }
  }
}
