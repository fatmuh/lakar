// Parser dan pemeta nilai CSS inline untuk `write_html`. Murni: tanpa IO/DOM.
// Prinsip: nilai yang valid dipetakan ke semantik Lakar; nilai yang tidak valid/tidak didukung selalu dilaporkan.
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

/** Urai atribut style secara toleran: `prop:value` dipisah `;`; deklarasi rusak tanpa `:` diabaikan parser. */
export function parseInlineStyle(raw: string | undefined): Decl[] {
  if (!raw) return [];
  const out: Decl[] = [];
  for (const part of splitTopLevel(raw, ';' as ',')) {
    // splitTopLevel hanya menerima koma/spasi; pemisah titik-koma tidak berbahaya di dalam fungsi CSS umum.
    const i = part.indexOf(':');
    if (i <= 0) continue;
    const prop = part.slice(0, i).trim().toLowerCase();
    let value = part.slice(i + 1).trim();
    value = value.replace(/\s*!important\s*$/i, '').trim();
    if (prop) out.push({ prop, value });
  }
  return out;
}

/** Data style satu elemen: nilai terakhir per properti + tanda properti yang sudah diproses. */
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

/** Tandai properti yang berhasil/ sengaja tidak dipetakan (mis. nilai default) agar tidak dilaporkan dua kali. */
export function consume(st: StyleData, ...props: readonly string[]): void {
  for (const p of props) st.consumed.add(p);
}

/** Laporkan semua deklarasi yang belum diproses. Custom property inline ikut dilaporkan jelas. */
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

/** `var(--name[, fallback])` utuh → nama+fallback; bukan var utuh → undefined. */
export function parseVarWhole(raw: string): VarRef | undefined {
  const s = raw.trim();
  const m = /^var\(\s*(--[A-Za-z0-9_-]+)\s*(?:,(.*))?\)$/s.exec(s);
  if (!m) return undefined;
  return { name: m[1]!, ...(m[2] !== undefined ? { fallback: m[2].trim() } : {}) };
}

/** Nama token Lakar dari nama variabel CSS: `--colors-text-primary` → `colors.text-primary`. */
export function tokenNameOfCssVar(v: string): string {
  return v.replace(/^--/, '').replace(/-/g, '.');
}

function tokenDef(tokens: TokenMap, cssName: string): { name: string; def: TokenDef } | undefined {
  return lookupCssVarToken(tokens, cssName);
}

/** Nilai literal token untuk substitusi di dalam fungsi CSS (gradien/bayangan); non-primitif → undefined. */
function tokenLiteral(def: TokenDef): string | undefined {
  const v = def.value;
  if (typeof v === 'number') return String(v);
  if (typeof v === 'string') return v;
  return undefined;
}

/**
 * Ganti var() di dalam nilai kompleks dengan literal token/fallback. Token yang tidak ada tanpa fallback → undefined.
 * Dipakai hanya untuk nilai majemuk; nilai tunggal memakai ref `{$token}` agar tetap hidup.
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

/** Ref token utuh bila var() menunjuk token yang ada dan tipenya diterima slot; selain itu undefined. */
function tokenRefValue(raw: string, tokens: TokenMap, accepts: readonly TokenType[], report: Report, path: string, prop: string): TokenRef | undefined | null {
  const v = parseVarWhole(raw);
  if (!v) return undefined;
  const hit = tokenDef(tokens, v.name);
  if (!hit) {
    if (v.fallback !== undefined) return null; // pemanggil mem-parse fallback literal
    report.drop('value', prop, `CSS variable ${v.name} does not match a document token`, { value: raw, path });
    return undefined;
  }
  if (!accepts.includes(hit.def.type)) {
    report.drop('value', prop, `token ${hit.name} has type ${hit.def.type}, which this property cannot use`, { value: raw, path });
    return undefined;
  }
  return { $token: hit.name };
}

/** Panjang px/rem/0 atau ref token panjang. Nilai negatif hanya bila `negative` true. */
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

/** Warna literal atau ref token color. */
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

/** Nilai sizing width/height: angka/token panjang, 100% → fill, fit/max/min-content → hug; auto → undefined. */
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

/** Daftar 1–4 nilai box (padding/margin/radius). */
export function expandBox(raw: string): string[] | undefined {
  const parts = splitTopLevel(raw, ' ');
  if (!parts.length || parts.length > 4) return undefined;
  const [a, b = a, c = a, d = b] = parts;
  return [a!, b!, c!, d!];
}

/** Padding 1–4 nilai → bentuk skema (angka/token, singkat bila simetris). */
export function paddingValue(vals: readonly (number | TokenRef)[], same: boolean): number | TokenRef | [number | TokenRef, number | TokenRef] | [number | TokenRef, number | TokenRef, number | TokenRef, number | TokenRef] | undefined {
  const [t, r, b, l] = vals as [number | TokenRef, number | TokenRef, number | TokenRef, number | TokenRef];
  const eq = (x: number | TokenRef, y: number | TokenRef) => JSON.stringify(x) === JSON.stringify(y);
  if (!same && eq(t, r) && eq(r, b) && eq(b, l)) return t;
  if (!same && eq(t, b) && eq(r, l)) return [t, r];
  return [t, r, b, l];
}

/** Bayangan setelah substitusi token literal. */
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

/** Gradien linear/conic setelah substitusi token literal. */
export function gradientValue(layer: string, tokens: TokenMap): ReturnType<typeof gradientFromCss> | undefined {
  const sub = substituteVars(layer, tokens);
  return sub === undefined ? undefined : gradientFromCss(sub, { w: 100, h: 100 });
}

/** Template grid tertulis → track skema. */
export const gridTemplateValue = gridTemplateFromCss;

/** Penempatan grid dari shorthand/longhand start+end. */
export function placementValue(start: string, end: string): ReturnType<typeof gridPlacementFromCss> {
  return gridPlacementFromCss(start, end);
}

/** Weight CSS angka/keyword umum → weight skema. */
export function fontWeightValue(raw: string): number | undefined {
  const s = raw.trim().toLowerCase();
  if (s === 'normal') return 400;
  if (s === 'bold') return 700;
  if (s === 'lighter' || s === 'bolder') return undefined;
  return fontWeightFromCss(s);
}

/** Angka opacity 0..1 atau persen. */
export function opacityValue(raw: string): number | undefined {
  const s = raw.trim();
  const n = s.endsWith('%') ? Number(s.slice(0, -1)) / 100 : Number(s);
  return Number.isFinite(n) ? round(Math.min(1, Math.max(0, n)), 4) : undefined;
}

export { splitTopLevel };
export type { ShadowValue, TrackValue };

/** Definisi token dari nama variabel CSS (`--colors-text-primary` → `colors.text.primary` tidak dipakai; pemetaan Lakar: tanda hubung adalah bagian segmen, titik menjadi dash). */
export function lookupCssVarToken(tokens: TokenMap, cssName: string): { name: string; def: TokenDef } | undefined {
  // Kebalikan cssVarName renderer: `--` + titik menjadi dash. Nama variabel tidak dapat membedakan dash asli
  // dan titik, jadi cari kandidat token yang nama CSS-nya sama persis.
  for (const [name, def] of Object.entries(tokens)) {
    if (!def) continue;
    if (`--${name.replace(/\./g, '-')}` === cssName) return { name, def };
  }
  return undefined;
}
