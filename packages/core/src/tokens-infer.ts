// Token type inference (AD-11): one pure function used by the v2 → v3 migration (`MIGRATIONS[2]`) and commit
// (`setTokens` with a flat value for a new token). No IO; input not mutated.
import { HexColor, TOKEN_TYPES, findTokenUses, isTokenValueOf, type TokenType, type TokenUse } from '@lakar/schema';
import { isPlainObject } from './object.js';

/** Type from the value alone (unreferenced token): hex → color, other string → fontFamily, number ≥ 0 → spacing, < 0 → letterSpacing. */
export function tokenTypeOfValue(value: string | number): TokenType {
  if (typeof value === 'string') return HexColor.safeParse(value).success ? 'color' : 'fontFamily';
  return value < 0 ? 'letterSpacing' : 'spacing';
}

/**
 * Type of a token referenced by `uses`: the primary type of the most frequent slot; ties are broken by `TOKEN_TYPES` order.
 * Candidates that do not accept `value` are skipped; with no valid candidate (or no ref with a slot) → `tokenTypeOfValue`.
 */
export function inferTokenType(value: string | number, uses: readonly Pick<TokenUse, 'slot'>[]): TokenType {
  const counts = new Map<TokenType, number>();
  for (const u of uses) if (u.slot) counts.set(u.slot.primary, (counts.get(u.slot.primary) ?? 0) + 1);
  const ranked = [...counts].sort((a, b) => b[1] - a[1] || TOKEN_TYPES.indexOf(a[0]) - TOKEN_TYPES.indexOf(b[0]));
  for (const [type] of ranked) if (isTokenValueOf(type, value)) return type;
  return tokenTypeOfValue(value);
}

export type InferredTokens = {
  /** Typed token `{type, value}` for each flat entry (entries that are not string/number are left as they are). */
  tokens: Record<string, unknown>;
  /** Copy of `pages` where refs from slots that do not accept the chosen type are replaced by literal values (detach). */
  pages: unknown;
  /** Number of detached refs. */
  detached: number;
};

const pathKey = (p: readonly (string | number)[]) => p.join('\u0000');

/**
 * Gives types to the flat tokens `flat` based on their use in `pages` (AD-11), then detaches refs whose slot
 * does not accept that type. Only refs to names in `flat` are considered; `pages` may be raw (v2 documents).
 */
export function inferTokens(flat: Readonly<Record<string, unknown>>, pages: unknown): InferredTokens {
  const uses = findTokenUses(pages);
  const byName = new Map<string, TokenUse[]>();
  for (const u of uses) {
    if (!Object.hasOwn(flat, u.token)) continue;
    const list = byName.get(u.token);
    if (list) list.push(u);
    else byName.set(u.token, [u]);
  }
  const tokens: Record<string, unknown> = {};
  const detach = new Map<string, string | number>();
  for (const [name, value] of Object.entries(flat)) {
    if (typeof value !== 'string' && typeof value !== 'number') {
      tokens[name] = value;
      continue;
    }
    const refs = byName.get(name) ?? [];
    const type = inferTokenType(value, refs);
    tokens[name] = { type, value };
    for (const u of refs) if (u.slot && !u.slot.accepts.includes(type)) detach.set(pathKey(u.path.slice(1)), value);
  }
  if (detach.size === 0) return { tokens, pages, detached: 0 };
  // `findTokenUses` gives paths from the document root (`pages`, …); here paths are relative to `pages`.
  const rebuild = (v: unknown, path: (string | number)[]): unknown => {
    const hit = detach.get(pathKey(path));
    if (hit !== undefined) return hit;
    if (Array.isArray(v)) return v.map((x, i) => rebuild(x, [...path, i]));
    if (isPlainObject(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, rebuild(x, [...path, k])]));
    return v;
  };
  return { tokens, pages: rebuild(pages, []), detached: detach.size };
}
