// Design panel values (editor-canvas story 5): parsing field text → schema value and formatting schema value → field text.
// Pure (no DOM/React) so it can be tested. Semantics follow schema v3 and the css.ts render (AD-1, AD-5):
// `lineHeight` px, `letterSpacing` fraction of em, hex colors `#RRGGBB[AA]`, padding of 1/2/4 values.

export type TokenRef = { $token: string };

/** Value in the form of a token ref `{$token: name}` (AD-11). */
export const isTokenRef = (v: unknown): v is TokenRef =>
  typeof v === 'object' && v !== null && !Array.isArray(v) && typeof (v as { $token?: unknown }).$token === 'string';

/** Round to 2 decimals (display and scrub results). */
export const round2 = (n: number) => Math.round(n * 100) / 100;

/** Number → field text (at most 2 decimals, no trailing zeros). */
export const formatNumber = (n: number): string => String(round2(n));

export type NumberRules = { min?: number; max?: number; int?: boolean };

/**
 * Arithmetic expression in number fields like Figma (`100/2`, `8*3+4`, `-(10-4)`, `12px*2`): + − × ÷, parentheses, unary
 * minus, decimals, a `px` unit allowed on each number. A small recursive parser without `eval`; invalid → undefined.
 */
export function evalMath(text: string): number | undefined {
  const toks = text.replace(/px/gi, '').match(/\d+\.?\d*|\.\d+|[-+*/()]|\S/g);
  if (!toks) return undefined;
  let i = 0;
  const peek = () => toks[i];
  const expr = (): number => {
    let v = term();
    while (peek() === '+' || peek() === '-') v = toks[i++] === '+' ? v + term() : v - term();
    return v;
  };
  const term = (): number => {
    let v = unary();
    while (peek() === '*' || peek() === '/') v = toks[i++] === '*' ? v * unary() : v / unary();
    return v;
  };
  const unary = (): number => {
    if (peek() === '-') {
      i++;
      return -unary();
    }
    if (peek() === '+') {
      i++;
      return unary();
    }
    return atom();
  };
  const atom = (): number => {
    const t = toks[i++];
    if (t === '(') {
      const v = expr();
      if (toks[i++] !== ')') throw new Error('parenthesis');
      return v;
    }
    if (t === undefined || !/^(\d+\.?\d*|\.\d+)$/.test(t)) throw new Error('number');
    return Number(t);
  };
  try {
    const v = expr();
    return i === toks.length && Number.isFinite(v) ? v : undefined;
  } catch {
    return undefined;
  }
}

/** Field text → number. Accepts the `px` unit and arithmetic expressions (`evalMath`). Empty/invalid/out of range → undefined. */
export function parseNumber(text: string, rules: NumberRules = {}): number | undefined {
  const t = text.trim().replace(/px$/i, '').trim();
  const plain = /^[-+]?(\d+\.?\d*|\.\d+)$/.test(t);
  const m = plain ? Number(t) : /[-+*/()]/.test(t) ? evalMath(t) : undefined;
  if (m === undefined) return undefined;
  let n = plain ? m : round2(m);
  if (!Number.isFinite(n)) return undefined;
  if (rules.int) n = Math.round(n);
  if (rules.min !== undefined && n < rules.min) return undefined;
  if (rules.max !== undefined && n > rules.max) return undefined;
  return n;
}

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));

/** `50%` / `50` → 0.5 (clamped 0–1). Invalid → undefined. */
export function parsePercent(text: string): number | undefined {
  const n = parseNumber(text.trim().replace(/%$/, ''));
  return n === undefined ? undefined : clamp01(round2(n) / 100);
}

/** 0.5 → `50%`. */
export const formatPercent = (unit: number): string => `${Math.round(unit * 100)}%`;

/** Hex text (3/6/8 digits, `#` optional) → uppercase `#RRGGBB` / `#RRGGBBAA`. */
export function parseHex(text: string): string | undefined {
  const t = text.trim().replace(/^#/, '');
  if (!/^([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(t)) return undefined;
  const full = t.length === 3 ? [...t].map((c) => c + c).join('') : t;
  return `#${full.toUpperCase()}`;
}

/** `#RRGGBB[AA]` → `{hex: 'RRGGBB', alpha: 0..1}`; not hex → undefined. */
export function splitHex(color: unknown): { hex: string; alpha: number } | undefined {
  if (typeof color !== 'string' || !/^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(color)) return undefined;
  const hex = color.slice(1, 7).toUpperCase();
  const alpha = color.length === 9 ? round2(parseInt(color.slice(7, 9), 16) / 255) : 1;
  return { hex, alpha };
}

/** 6-digit hex (with/without `#`) + alpha → `#RRGGBB` (alpha 1) or `#RRGGBBAA`. */
export function joinHex(hex: string, alpha: number): string {
  const h = hex.replace(/^#/, '').slice(0, 6).toUpperCase();
  const a = clamp01(alpha);
  if (a >= 1) return `#${h}`;
  return `#${h}${Math.round(a * 255).toString(16).padStart(2, '0').toUpperCase()}`;
}

/** Replace the RGB part of a color, keeping the old alpha byte as is (8-digit input wins). */
export function withHex(prev: unknown, nextHex: string): string {
  const next = parseHex(nextHex);
  if (!next) return nextHex;
  if (next.length === 9) return next;
  // The alpha byte is copied, not rebuilt from the rounded alpha (e.g. 0x81 must not become 0x82).
  return typeof prev === 'string' && splitHex(prev) && prev.length === 9 ? `${next}${prev.slice(7, 9).toUpperCase()}` : next;
}

/**
 * New color from a hex change (old alpha kept) or an alpha change (old RGB kept) against the resolved
 * color `prev`; a non-hex `prev` (unresolved token, empty) counts as `#000000`. Invalid hex → undefined.
 */
export function changeColor(prev: unknown, change: { hex?: string; alpha?: number }): string | undefined {
  if (change.hex !== undefined) return parseHex(change.hex) ? withHex(prev, change.hex) : undefined;
  if (change.alpha !== undefined) return joinHex(splitHex(prev)?.hex ?? '000000', change.alpha);
  return undefined;
}

type Pad = number | TokenRef;
export type PaddingValue = Pad | [Pad, Pad] | [Pad, Pad, Pad, Pad];

const TOKEN_TEXT = /^\$([a-z0-9][a-z0-9-]*(\.[a-z0-9][a-z0-9-]*)*)$/;

/**
 * `8` | `8 16` | `8 16 8 16` (space/comma separated) → schema padding; `$name` = token ref (the `formatPadding` display form,
 * so a tokenized side stays a ref when another side is edited). 3 values/negative/invalid → undefined.
 */
export function parsePadding(text: string): PaddingValue | undefined {
  const parts = text.trim().split(/[\s,]+/).filter(Boolean);
  if (parts.length !== 1 && parts.length !== 2 && parts.length !== 4) return undefined;
  const nums = parts.map((p): Pad | undefined => {
    const tok = TOKEN_TEXT.exec(p);
    return tok ? { $token: tok[1]! } : parseNumber(p, { min: 0 });
  });
  if (nums.some((n) => n === undefined)) return undefined;
  const v = nums as Pad[];
  if (v.length === 1) return v[0]!;
  if (v.length === 2) return [v[0]!, v[1]!];
  return [v[0]!, v[1]!, v[2]!, v[3]!];
}

/** Schema padding → text (`8 16`); tokens inside a tuple → `$name`. */
export function formatPadding(v: unknown): string {
  const one = (x: unknown) => (typeof x === 'number' ? formatNumber(x) : isTokenRef(x) ? `$${x.$token}` : '0');
  if (Array.isArray(v)) return v.map(one).join(' ');
  return v === undefined ? '0' : one(v);
}

export type ShadowSpec = { type: 'drop' | 'inner'; x: number; y: number; blur: number; spread?: number };

/** `[drop|inner] x y blur [spread]` → geometry part of the shadow; negative/invalid blur → undefined. */
export function parseShadow(text: string, fallbackType: 'drop' | 'inner' = 'drop'): ShadowSpec | undefined {
  const parts = text.trim().split(/[\s,]+/).filter(Boolean);
  let type = fallbackType;
  const head = parts[0]?.toLowerCase();
  if (head === 'drop' || head === 'inner') {
    type = head;
    parts.shift();
  }
  if (parts.length !== 3 && parts.length !== 4) return undefined;
  const nums = parts.map((p) => parseNumber(p));
  if (nums.some((n) => n === undefined)) return undefined;
  const [x, y, blur, spread] = nums as number[];
  if (blur! < 0) return undefined;
  return { type, x: x!, y: y!, blur: blur!, ...(spread !== undefined ? { spread } : {}) };
}

/** Shadow → `Drop  0 8 24` (spread only when present and not 0). */
export function formatShadow(s: { type?: string | undefined; x?: unknown; y?: unknown; blur?: unknown; spread?: unknown }): string {
  const n = (v: unknown) => (typeof v === 'number' ? formatNumber(v) : '0');
  const label = s.type === 'inner' ? 'Inner' : 'Drop';
  const spread = typeof s.spread === 'number' && s.spread !== 0 ? ` ${n(s.spread)}` : '';
  return `${label}  ${n(s.x)} ${n(s.y)} ${n(s.blur)}${spread}`;
}

/** Font weight names for the Weight Select. */
export const WEIGHT_NAMES: Record<number, string> = {
  100: 'Thin',
  200: 'Extra Light',
  300: 'Light',
  400: 'Regular',
  500: 'Medium',
  600: 'Semi Bold',
  700: 'Bold',
  800: 'Extra Bold',
  900: 'Black',
};

/** Deep equality (JSON-like): used for "Mixed" and for skipping patches with no change. */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    const bb = b as unknown[];
    return a.length === bb.length && a.every((x, i) => sameValue(x, bb[i]));
  }
  const ka = Object.keys(a).filter((k) => (a as Record<string, unknown>)[k] !== undefined);
  const kb = Object.keys(b).filter((k) => (b as Record<string, unknown>)[k] !== undefined);
  return ka.length === kb.length && ka.every((k) => sameValue((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

/** Rotation degrees → range −180…180 (like Figma), rounded to 2 decimals; 0 stays 0 (not −0). */
export function normalizeDegrees(deg: number): number {
  const n = round2((((deg + 180) % 360) + 360) % 360 - 180);
  return n === 0 ? 0 : n === -180 ? 180 : n;
}
