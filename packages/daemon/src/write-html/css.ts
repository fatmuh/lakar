// Inline CSS parser and value mapper for `write_html`. Pure: no IO/DOM.
// Principle: valid values map to Lakar semantics; invalid/unsupported values are always reported.
import {
  boxShadowsFromCss,
  cssColorHex,
  cssPx,
  fontWeightFromCss,
  gradientFromCss,
  gridPlacementFromCss,
  gridTemplateFromCss,
  splitTopLevel,
  type ShadowValue,
  type TrackValue,
} from '@lakar/render';
import type { TokenDef, TokenType } from '@lakar/schema';
import type { Report, TokenMap } from './types.js';

export type TokenRef = { $token: string };
export type CssScalar = number | string | TokenRef;
export type Decl = { prop: string; value: string };

const LENGTH_TOKEN_TYPES: readonly TokenType[] = ['radius', 'spacing', 'container', 'breakpoint'];
const COLOR_TOKEN_TYPES: readonly TokenType[] = ['color'];

const round = (n: number, d = 4): number => {
  const v = +n.toFixed(d);
  return Object.is(v, -0) ? 0 : v;
};

/** Parse the style attribute tolerantly: `prop:value` split by `;`; broken declarations without `:` are ignored by the parser. */
export function parseInlineStyle(raw: string | undefined): Decl[] {
  if (!raw) return [];
  const out: Decl[] = [];
  for (const part of splitTopLevel(raw, ';' as ',')) {
    // splitTopLevel only accepts comma/space; a semicolon separator is harmless inside common CSS functions.
    const i = part.indexOf(':');
    if (i <= 0) continue;
    const prop = part.slice(0, i).trim().toLowerCase();
    let value = part.slice(i + 1).trim();
    value = value.replace(/\s*!important\s*$/i, '').trim();
    if (prop) out.push({ prop, value });
  }
  return out;
}

/** Style data of one element: last value per property + marks of processed properties. */
export type StyleData = {
  entries: Decl[];
  values: Map<string, string>;
  consumed: Set<string>;
};

export function styleData(raw: string | undefined): StyleData {
  const entries = parseInlineStyle(raw);
  const values = new Map<string, string>();
  for (const d of entries) values.set(d.prop, d.value);
  return { entries, values, consumed: new Set() };
}

export function take(st: StyleData, prop: string): string | undefined {
  st.consumed.add(prop);
  return st.values.get(prop);
}

export function hasDecl(st: StyleData, prop: string): boolean {
  return st.values.has(prop);
}

/** Mark a property as mapped/deliberately not mapped (e.g. a default value) so it is not reported twice. */
export function consume(st: StyleData, ...props: readonly string[]): void {
  for (const p of props) st.consumed.add(p);
}

/** Report every unprocessed declaration. Inline custom properties are reported clearly too. */
export function reportUnhandled(st: StyleData, path: string, report: Report): void {
  for (const d of st.entries) {
    if (st.consumed.has(d.prop)) continue;
    if (d.prop.startsWith('--')) {
      report.drop('property', d.prop, 'inline custom properties are not imported in v1; reference document tokens with var(--name) instead', { value: d.value, path });
    } else {
      report.drop('property', d.prop, 'CSS property is not supported by write_html v1', { value: d.value, path });
    }
    st.consumed.add(d.prop);
  }
}

type VarRef = { name: string; fallback?: string };

/** A whole `var(--name[, fallback])` → name+fallback; not a whole var → undefined. */
export function parseVarWhole(raw: string): VarRef | undefined {
  const s = raw.trim();
  const m = /^var\(\s*(--[A-Za-z0-9_-]+)\s*(?:,(.*))?\)$/s.exec(s);
  if (!m) return undefined;
  return { name: m[1]!, ...(m[2] !== undefined ? { fallback: m[2].trim() } : {}) };
}

/** Lakar token name from a CSS variable name: `--colors-text-primary` → `colors.text-primary`. */
export function tokenNameOfCssVar(v: string): string {
  return v.replace(/^--/, '').replace(/-/g, '.');
}

function tokenDef(tokens: TokenMap, cssName: string): { name: string; def: TokenDef } | undefined {
  return lookupCssVarToken(tokens, cssName);
}

/** Literal token value for substitution inside CSS functions (gradient/shadow); non-primitive → undefined. */
function tokenLiteral(def: TokenDef): string | undefined {
  const v = def.value;
  if (typeof v === 'number') return String(v);
  if (typeof v === 'string') return v;
  return undefined;
}

/**
 * Replace var() inside a complex value with the token literal/fallback. Missing token without fallback → undefined.
 * Only used for compound values; single values use a `{$token}` ref so they stay live.
 */
export function substituteVars(raw: string, tokens: TokenMap, depth = 0): string | undefined {
  if (depth > 4) return undefined;
  let out = '';
  let i = 0;
  while (i < raw.length) {
    const start = raw.indexOf('var(', i);
    if (start < 0) return out + raw.slice(i);
    out += raw.slice(i, start);
    let depthParen = 1;
    let j = start + 4;
    while (j < raw.length && depthParen > 0) {
      if (raw[j] === '(') depthParen++;
      else if (raw[j] === ')') depthParen--;
      j++;
    }
    if (depthParen !== 0) return undefined;
    const inner = raw.slice(start + 4, j - 1);
    const comma = splitTopLevel(inner, ',');
    const name = (comma[0] ?? '').trim();
    const hit = tokenDef(tokens, name);
    let sub = hit ? tokenLiteral(hit.def) : undefined;
    if (sub === undefined && comma.length > 1) {
      const fallback = rawFallback(inner);
      sub = fallback !== undefined ? substituteVars(fallback, tokens, depth + 1) : undefined;
    }
    if (sub === undefined) return undefined;
    out += sub;
    i = j;
  }
  return out;
}

function rawFallback(inner: string): string | undefined {
  const parts = splitTopLevel(inner, ',');
  return parts.length > 1 ? parts.slice(1).join(',').trim() : undefined;
}

/** Whole token ref when var() points to an existing token whose type the slot accepts; otherwise undefined. */
function tokenRefValue(raw: string, tokens: TokenMap, accepts: readonly TokenType[], report: Report, path: string, prop: string): TokenRef | undefined | null {
  const v = parseVarWhole(raw);
  if (!v) return undefined;
  const hit = tokenDef(tokens, v.name);
  if (!hit) {
    if (v.fallback !== undefined) return null; // the caller parses the literal fallback
    report.drop('value', prop, `CSS variable ${v.name} does not match a document token`, { value: raw, path });
    return undefined;
  }
  if (!accepts.includes(hit.def.type)) {
    report.drop('value', prop, `token ${hit.name} has type ${hit.def.type}, which this property cannot use`, { value: raw, path });
    return undefined;
  }
  return { $token: hit.name };
}

/** px/rem/0 length or length token ref. Negative values only when `negative` is true. */
export function cssLength(raw: string, tokens: TokenMap, report: Report, path: string, prop: string, opts: { negative?: boolean } = {}): number | TokenRef | undefined {
  const ref = tokenRefValue(raw, tokens, LENGTH_TOKEN_TYPES, report, path, prop);
  if (ref !== undefined && ref !== null) return ref;
  const source = ref === null ? (parseVarWhole(raw)?.fallback ?? '') : raw;
  const sub = substituteVars(source, tokens);
  if (sub === undefined) {
    report.drop('value', prop, 'length uses an unknown token reference or unsupported calc()/unit', { value: raw, path });
    return undefined;
  }
  let px = cssPx(sub);
  if (px === undefined) {
    const rem = /^(-?(?:\d+\.?\d*|\.\d+))rem$/i.exec(sub.trim());
    if (rem) px = round(Number(rem[1]) * 16);
  }
  if (px === undefined) {
    report.drop('value', prop, 'only px, rem, 0, and simple var(--token) lengths are supported in v1', { value: raw, path });
    return undefined;
  }
  if (!opts.negative && px < 0) {
    report.drop('value', prop, 'negative lengths are not valid for this Lakar property', { value: raw, path });
    return undefined;
  }
  return px;
}

/** Literal colour or color token ref. */
export function cssColor(raw: string, tokens: TokenMap, report: Report, path: string, prop: string): string | TokenRef | undefined {
  const ref = tokenRefValue(raw, tokens, COLOR_TOKEN_TYPES, report, path, prop);
  if (ref !== undefined && ref !== null) return ref;
  const source = ref === null ? (parseVarWhole(raw)?.fallback ?? '') : raw;
  const sub = substituteVars(source, tokens);
  const hex = sub !== undefined ? cssColorHex(sub) : undefined;
  if (!hex) {
    report.drop('value', prop, 'only hex/rgb(a)/hsl(a)/transparent/black/white colors and color tokens are supported', { value: raw, path });
    return undefined;
  }
  return hex;
}

/** width/height sizing value: number/length token, 100% → fill, fit/max/min-content → hug; auto → undefined. */
export function cssSize(raw: string, tokens: TokenMap, report: Report, path: string, prop: string): number | 'fill' | 'hug' | TokenRef | undefined {
  const s = raw.trim().toLowerCase();
  if (s === 'auto' || s === 'none') return undefined;
  if (s === '100%') return 'fill';
  if (s === 'fit-content' || s === 'max-content' || s === 'min-content') return 'hug';
  if (s.endsWith('%')) {
    report.drop('value', prop, 'percentage sizes other than 100% need a layout engine and are not supported in v1', { value: raw, path });
    return undefined;
  }
  return cssLength(raw, tokens, report, path, prop);
}

/** List of 1–4 box values (padding/margin/radius). */
export function expandBox(raw: string): string[] | undefined {
  const parts = splitTopLevel(raw, ' ');
  if (!parts.length || parts.length > 4) return undefined;
  const [a, b = a, c = a, d = b] = parts;
  return [a!, b!, c!, d!];
}

/** 1–4 value padding → schema shape (number/token, short when symmetric). */
export function paddingValue(vals: readonly (number | TokenRef)[], same: boolean): number | TokenRef | [number | TokenRef, number | TokenRef] | [number | TokenRef, number | TokenRef, number | TokenRef, number | TokenRef] | undefined {
  const [t, r, b, l] = vals as [number | TokenRef, number | TokenRef, number | TokenRef, number | TokenRef];
  const eq = (x: number | TokenRef, y: number | TokenRef) => JSON.stringify(x) === JSON.stringify(y);
  if (!same && eq(t, r) && eq(r, b) && eq(b, l)) return t;
  if (!same && eq(t, b) && eq(r, l)) return [t, r];
  return [t, r, b, l];
}

/** Shadow after literal token substitution. */
export function shadowsValue(raw: string, tokens: TokenMap, report: Report, path: string, prop: string): ShadowValue[] | undefined {
  const sub = substituteVars(raw, tokens);
  if (sub === undefined) {
    report.drop('value', prop, 'shadow uses an unknown token reference', { value: raw, path });
    return undefined;
  }
  const out = boxShadowsFromCss(sub);
  if (out === undefined) report.drop('value', prop, 'only simple px box-shadow lengths with literal/token colors are supported', { value: raw, path });
  return out;
}

/** Linear/conic gradient after literal token substitution. */
export function gradientValue(layer: string, tokens: TokenMap): ReturnType<typeof gradientFromCss> | undefined {
  const sub = substituteVars(layer, tokens);
  return sub === undefined ? undefined : gradientFromCss(sub, { w: 100, h: 100 });
}

/** Written grid template → schema tracks. */
export const gridTemplateValue = gridTemplateFromCss;

/** Grid placement from start+end shorthand/longhand. */
export function placementValue(start: string, end: string): ReturnType<typeof gridPlacementFromCss> {
  return gridPlacementFromCss(start, end);
}

/** Common numeric/keyword CSS weights → schema weight. */
export function fontWeightValue(raw: string): number | undefined {
  const s = raw.trim().toLowerCase();
  if (s === 'normal') return 400;
  if (s === 'bold') return 700;
  if (s === 'lighter' || s === 'bolder') return undefined;
  return fontWeightFromCss(s);
}

/** Opacity number 0..1 or percent. */
export function opacityValue(raw: string): number | undefined {
  const s = raw.trim();
  const n = s.endsWith('%') ? Number(s.slice(0, -1)) / 100 : Number(s);
  return Number.isFinite(n) ? round(Math.min(1, Math.max(0, n)), 4) : undefined;
}

export { splitTopLevel };
export type { ShadowValue, TrackValue };

/** Token definition from a CSS variable name (`--colors-text-primary` → `colors.text.primary` is not used; Lakar mapping: hyphens are part of a segment, dots become dashes). */
export function lookupCssVarToken(tokens: TokenMap, cssName: string): { name: string; def: TokenDef } | undefined {
  // Inverse of the renderer's cssVarName: `--` + dots become dashes. A variable name cannot tell a real dash
  // from a dot, so look for a token candidate whose CSS name matches exactly.
  for (const [name, def] of Object.entries(tokens)) {
    if (!def) continue;
    if (`--${name.replace(/\./g, '-')}` === cssName) return { name, def };
  }
  return undefined;
}
