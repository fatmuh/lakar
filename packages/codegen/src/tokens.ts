// Token files (AD-11): CSS variables `:root` + `[data-theme="<mode>"]` per mode, and a Tailwind v4 theme (`@theme inline`).
// Variable names from `cssVarName`, values from `tokenValueCss` (`@lakar/render` css.ts), so they match
// Copy as, codegen, and can be imported again by `parseCssVariables`. Pure.
import { cssVarName, tokenValueCss, tokenVar } from '@lakar/render';
import type { LakarDocument, TokenDef, TokenType } from '@lakar/schema';

type TokenDoc = Pick<LakarDocument, 'tokens' | 'tokenModes'>;

const entries = (doc: TokenDoc): [string, TokenDef][] => Object.entries(doc.tokens ?? {}) as [string, TokenDef][];

/** Effective token value in mode `mode` (`modes[mode] ?? value`). */
const valueIn = (t: TokenDef, mode: string | undefined): unknown => (mode !== undefined ? ((t.modes as Record<string, unknown> | undefined)?.[mode] ?? t.value) : t.value);

/** Token pairs with the same CSS variable (`a.b` and `a-b`): `[variable, name[]]`. */
export function tokenVarCollisions(doc: TokenDoc): [string, string[]][] {
  const byVar = new Map<string, string[]>();
  for (const [name] of entries(doc)) {
    const v = cssVarName(name);
    byVar.set(v, [...(byVar.get(v) ?? []), name]);
  }
  return [...byVar].filter(([, names]) => names.length > 1);
}

function block(selector: string, decls: [string, string][]): string {
  return decls.length ? `${selector} {\n${decls.map(([p, v]) => `  ${p}: ${v};`).join('\n')}\n}\n` : `${selector} {}\n`;
}

/**
 * `tokens.css`: `:root` = default mode values (first `tokenModes` mode, or `value` without modes); every other
 * mode → `[data-theme="m"]` with the tokens whose value differs from `:root`. Token order = stored order.
 */
export function tokensCss(doc: TokenDoc): string {
  const modes = doc.tokenModes ?? [];
  const def = modes[0];
  const list = entries(doc);
  const root: [string, string][] = [];
  const rootValue = new Map<string, string>();
  for (const [name, t] of list) {
    const v = tokenValueCss(t.type, valueIn(t, def));
    if (v === undefined) continue;
    root.push([cssVarName(name), v]);
    rootValue.set(name, v);
  }
  const out = [block(':root', root)];
  for (const mode of modes.slice(1)) {
    const decls: [string, string][] = [];
    for (const [name, t] of list) {
      const v = tokenValueCss(t.type, valueIn(t, mode));
      if (v !== undefined && v !== rootValue.get(name)) decls.push([cssVarName(name), v]);
    }
    if (decls.length) out.push(block(`[data-theme="${mode}"]`, decls));
  }
  return out.join('\n');
}

/** Tailwind v4 theme namespace per token type. */
export const THEME_NAMESPACE: Readonly<Record<TokenType, string>> = {
  color: 'color',
  radius: 'radius',
  spacing: 'spacing',
  container: 'container',
  breakpoint: 'breakpoint',
  fontFamily: 'font',
  fontWeight: 'font-weight',
  fontSize: 'text',
  lineHeight: 'leading',
  letterSpacing: 'tracking',
};

/**
 * Tailwind v4 `theme.css`: imports `tokens.css`, then `@theme inline` mapping tokens into theme namespaces
 * (`--color-primary: var(--colors-primary)`). Key = token name without the first segment (dot → `-`); a clash within
 * one namespace → full name.
 */
export function tailwindThemeCss(doc: TokenDoc): string {
  const list = entries(doc);
  const short = (name: string) => {
    const segs = name.split('.');
    return (segs.length > 1 ? segs.slice(1) : segs).join('-');
  };
  const count = new Map<string, number>();
  for (const [name, t] of list) {
    const k = `${THEME_NAMESPACE[t.type]}|${short(name)}`;
    count.set(k, (count.get(k) ?? 0) + 1);
  }
  const lines = list.map(([name, t]) => {
    const ns = THEME_NAMESPACE[t.type];
    let key = count.get(`${ns}|${short(name)}`)! > 1 ? name.replace(/\./g, '-') : short(name);
    // A theme variable must not equal the token variable (`spacing.gap` → `--spacing-gap: var(--spacing-gap)` is circular).
    if (`--${ns}-${key}` === cssVarName(name)) key = name.replace(/\./g, '-');
    return `  --${ns}-${key}: ${tokenVar(name)};`;
  });
  return `@import "./tokens.css";\n\n@theme inline {\n${lines.join('\n')}${lines.length ? '\n' : ''}}\n`;
}
