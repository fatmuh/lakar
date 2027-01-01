// Copy as CSS/Tailwind/JSON (app 2): pure mapping of a node from POST /inspect (stored properties, tokens as
// they are, plus measured `bounds`) to the copied text. All value mapping (token → var(), lengths, colors,
// gradients, radius, padding, shadows, text, align/justify, stroke → border) comes from the single CSS mapping
// in @lakar/render (AD-5), so values match the canvas. Here are only declaration order, measured sizes
// (`bounds`, rounded to 2 decimals), and the Tailwind format. Image/noise/mesh fills are skipped (no equivalent).
import {
  ALIGN,
  backgroundCss,
  boxShadowsCss,
  colorCss,
  fontFamilyCss,
  fontWeightCss,
  gridLineCss,
  gridTemplateCss,
  JUSTIFY,
  lengthCss,
  letterSpacingCss,
  lineHeightCss,
  paddingCss,
  radiusCss,
  strokeBorderDecls,
  textShadowCss,
  type CssDecl,
  type ShadowLike,
} from '@lakar/render';

export type CopyFormat = 'css' | 'tailwind' | 'json';

type Node = Record<string, unknown> & { type?: string; bounds?: readonly number[] };

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
/** Rounding specific to measured sizes (bounds), not stored values. */
const round = (n: number) => String(Math.round(n * 100) / 100);

/** Size: stored number/token; hug/fill → measured size (bounds) when present. */
function size(v: unknown, measured: number | undefined): string | undefined {
  return lengthCss(v) ?? (isNum(measured) ? `${round(measured)}px` : undefined);
}

/** Node CSS declarations (order: size, position, fill, stroke, radius, opacity, shadow, text, flex layout). */
export function cssDeclarations(node: Node): CssDecl[] {
  const out: CssDecl[] = [];
  const type = node.type;
  const text = type === 'text';
  const b = node.bounds;
  const push = (p: string, v: string | undefined) => v !== undefined && v !== '' && out.push([p, v]);

  if (type === 'icon') {
    push('width', lengthCss(node.size));
    push('height', lengthCss(node.size));
  } else {
    push('width', size(node.width, b?.[2]));
    push('height', size(node.height, b?.[3]));
  }
  if (node.position === 'absolute') {
    push('position', 'absolute');
    push('left', lengthCss(node.x));
    push('top', lengthCss(node.y));
  }
  if (!text && type !== 'icon') push('background', backgroundCss(node.fills));
  for (const [p, v] of strokeBorderDecls(node.stroke)) push(p, v);
  push('border-radius', radiusCss(node.radius));
  if (isNum(node.opacity)) push('opacity', String(node.opacity));
  if (Array.isArray(node.shadows)) {
    const shadows = node.shadows as ShadowLike[];
    push(text ? 'text-shadow' : 'box-shadow', text ? textShadowCss(shadows) : boxShadowsCss(shadows));
  }
  if (text) {
    push('font-family', fontFamilyCss(node.family));
    push('font-size', lengthCss(node.size));
    push('font-weight', fontWeightCss(node.weight));
    if (node.style === 'italic') push('font-style', 'italic');
    push('line-height', lineHeightCss(node.lineHeight));
    push('letter-spacing', letterSpacingCss(node.letterSpacing));
    push('color', colorCss(node.color));
    if (typeof node.align === 'string') push('text-align', node.align);
  }
  if (type === 'icon') push('color', colorCss(node.color));
  // One invalid padding entry → padding skipped (not "16px  8px").
  const pad = paddingCss(node.padding);
  // Grid cell placement (v4) belongs to the child; written as is (the parent is unknown here).
  push('grid-column', gridLineCss(node.gridColumn));
  push('grid-row', gridLineCss(node.gridRow));
  const flex = node.layout === 'row' || node.layout === 'column';
  if (type === 'frame' && (flex || node.layout === 'grid')) {
    if (flex) {
      push('display', 'flex');
      push('flex-direction', node.layout as string);
      if (node.wrap === true) push('flex-wrap', 'wrap');
    } else {
      push('display', 'grid');
      push('grid-template-columns', gridTemplateCss(node.gridTemplateColumns));
      push('grid-template-rows', gridTemplateCss(node.gridTemplateRows));
    }
    // Grid ignores negative gaps (render layout.ts); flex still copies the stored value as is.
    if (flex || !(isNum(node.gap) && node.gap < 0)) push('gap', lengthCss(node.gap));
    push('column-gap', lengthCss(node.columnGap));
    push('row-gap', lengthCss(node.rowGap));
    push('padding', pad);
    if (typeof node.align === 'string') push('align-items', ALIGN[node.align]);
    if (typeof node.justify === 'string') push('justify-content', JUSTIFY[node.justify]);
  } else if (type === 'frame') {
    push('padding', pad);
  }
  return out;
}

/** CSS with one declaration per line: `prop: value;`. */
export function toCss(node: Node): string {
  return cssDeclarations(node)
    .map(([p, v]) => `${p}: ${v};`)
    .join('\n');
}

/** Tailwind arbitrary value: spaces → `_`. `hint` (color/length) for utilities that are ambiguous when the value is var(). */
const arb = (v: string, hint?: 'color' | 'length') => `[${hint && v.startsWith('var(') ? `${hint}:` : ''}${v.replace(/\s+/g, '_')}]`;

/** Tailwind classes (arbitrary values where needed), e.g. `w-[298px] bg-[#F97316]`. */
export function toTailwind(node: Node): string {
  const cls: string[] = [];
  const decls = new Map(cssDeclarations(node));
  const get = (p: string) => decls.get(p);
  const add = (prefix: string, p: string, hint?: 'color' | 'length') => {
    const v = get(p);
    if (v !== undefined) cls.push(`${prefix}-${arb(v, hint)}`);
  };
  add('w', 'width');
  add('h', 'height');
  if (get('position') === 'absolute') cls.push('absolute');
  add('left', 'left');
  add('top', 'top');
  const bg = get('background');
  if (bg !== undefined) cls.push(`bg-${arb(bg, /gradient\(/.test(bg) ? undefined : 'color')}`);
  for (const [p, v] of decls) {
    const m = /^border(?:-(top|right|bottom|left))?$/.exec(p);
    if (!m) continue;
    const side = m[1] ? `-${m[1][0]}` : '';
    const [w, , ...c] = v.split(' ');
    cls.push(`border${side}-${arb(w!, 'length')}`, `border${side}-${arb(c.join(' '), 'color')}`);
  }
  const radius = get('border-radius');
  if (radius !== undefined) {
    const parts = radius.split(' ');
    if (parts.length === 4) ['tl', 'tr', 'br', 'bl'].forEach((c, i) => cls.push(`rounded-${c}-${arb(parts[i]!)}`));
    else cls.push(`rounded-${arb(radius)}`);
  }
  add('opacity', 'opacity');
  add('shadow', 'box-shadow');
  const ts = get('text-shadow');
  if (ts !== undefined) cls.push(`[text-shadow:${ts.replace(/\s+/g, '_')}]`);
  const fam = get('font-family');
  if (fam !== undefined) cls.push(fam.startsWith('var(') ? `font-[family-name:${fam}]` : `font-['${fam.replace(/^"|"$/g, '').replace(/\s+/g, '_')}']`);
  add('text', 'font-size', 'length');
  const weight = get('font-weight');
  if (weight !== undefined) cls.push(weight.startsWith('var(') ? `font-[number:${weight}]` : `font-[${weight}]`);
  if (get('font-style') === 'italic') cls.push('italic');
  add('leading', 'line-height');
  add('tracking', 'letter-spacing');
  add('text', 'color', 'color');
  const ta = get('text-align');
  if (ta !== undefined) cls.push(`text-${ta}`);
  if (get('display') === 'flex') cls.push('flex', get('flex-direction') === 'column' ? 'flex-col' : 'flex-row');
  const fw = get('flex-wrap');
  if (fw !== undefined) cls.push(`flex-${fw}`);
  if (get('display') === 'grid') cls.push('grid');
  add('grid-cols', 'grid-template-columns');
  add('grid-rows', 'grid-template-rows');
  add('col', 'grid-column');
  add('row', 'grid-row');
  add('gap', 'gap');
  add('gap-x', 'column-gap');
  add('gap-y', 'row-gap');
  const pad = get('padding');
  if (pad !== undefined) {
    const p = pad.split(' ');
    if (p.length === 1) cls.push(`p-${arb(p[0]!)}`);
    else if (p.length === 2) cls.push(`py-${arb(p[0]!)}`, `px-${arb(p[1]!)}`);
    else if (p.length === 3) cls.push(`pt-${arb(p[0]!)}`, `px-${arb(p[1]!)}`, `pb-${arb(p[2]!)}`);
    else if (p.length === 4) ['pt', 'pr', 'pb', 'pl'].forEach((k, i) => cls.push(`${k}-${arb(p[i]!)}`));
  }
  const ai = get('align-items');
  if (ai !== undefined) cls.push(`items-${ai.replace('flex-', '')}`);
  const jc = get('justify-content');
  if (jc !== undefined) cls.push(`justify-${jc.replace('flex-', '').replace('space-', '')}`);
  return cls.join(' ');
}

/** Text copied for `format`. JSON = old behavior (the inspect node as is). */
export function copyAs(format: CopyFormat, node: Node): string {
  if (format === 'css') return toCss(node);
  if (format === 'tailwind') return toTailwind(node);
  return JSON.stringify(node, null, 2);
}
