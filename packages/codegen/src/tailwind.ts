// CSS declaration → Tailwind v4 class. A utility is only used when it yields exactly the same property and value
// (keyword, or arbitrary value `prefix-[v]`); otherwise the arbitrary property `[prop:v]`. Pure.

/** Keyword utilities: property → value → class. */
const KEYWORD: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  position: { absolute: 'absolute', relative: 'relative' },
  display: { flex: 'flex', grid: 'grid', block: 'block' },
  'flex-direction': { row: 'flex-row', column: 'flex-col' },
  'flex-wrap': { wrap: 'flex-wrap', nowrap: 'flex-nowrap', 'wrap-reverse': 'flex-wrap-reverse' },
  'box-sizing': { 'border-box': 'box-border' },
  overflow: { hidden: 'overflow-hidden', visible: 'overflow-visible' },
  isolation: { isolate: 'isolate' },
  'align-items': { 'flex-start': 'items-start', center: 'items-center', 'flex-end': 'items-end', stretch: 'items-stretch' },
  'justify-content': { 'flex-start': 'justify-start', center: 'justify-center', 'flex-end': 'justify-end', 'space-between': 'justify-between' },
  'align-self': { stretch: 'self-stretch' },
  'justify-self': { stretch: 'justify-self-stretch' },
  'font-style': { italic: 'italic', normal: 'not-italic' },
  'text-align': { left: 'text-left', center: 'text-center', right: 'text-right', justify: 'text-justify' },
  'white-space': { pre: 'whitespace-pre', 'pre-wrap': 'whitespace-pre-wrap' },
  'pointer-events': { none: 'pointer-events-none' },
  'z-index': { auto: 'z-auto' },
  'mix-blend-mode': Object.fromEntries(
    ['multiply', 'screen', 'overlay', 'darken', 'lighten', 'color-dodge', 'color-burn', 'hard-light', 'soft-light', 'difference', 'exclusion', 'hue', 'saturation', 'color', 'luminosity'].map((b) => [
      b,
      `mix-blend-${b}`,
    ]),
  ),
};

/** Arbitrary value utilities: property → prefix (+ type hint for `var()` values on ambiguous utilities). */
const ARBITRARY: Readonly<Record<string, readonly [prefix: string, hint?: 'color' | 'length']>> = {
  width: ['w'],
  height: ['h'],
  'min-width': ['min-w'],
  'max-width': ['max-w'],
  'min-height': ['min-h'],
  'max-height': ['max-h'],
  left: ['left'],
  top: ['top'],
  right: ['right'],
  bottom: ['bottom'],
  inset: ['inset'],
  margin: ['m'],
  flex: ['flex'],
  gap: ['gap'],
  'column-gap': ['gap-x'],
  'row-gap': ['gap-y'],
  padding: ['p'],
  'grid-template-columns': ['grid-cols'],
  'grid-template-rows': ['grid-rows'],
  'grid-column': ['col'],
  'grid-row': ['row'],
  'border-radius': ['rounded'],
  opacity: ['opacity'],
  'background-color': ['bg', 'color'],
  color: ['text', 'color'],
  'font-size': ['text', 'length'],
  'line-height': ['leading'],
  'letter-spacing': ['tracking'],
};

/** Tailwind arbitrary value: `_` → `\_`, space → `_`, double quote → single quote (safe in JSX attributes). */
export const arbitraryValue = (v: string): string => v.replace(/_/g, '\\_').replace(/\s+/g, '_').replace(/"/g, "'");

/** One declaration → one Tailwind v4 class. */
export function declToTailwind(prop: string, value: string): string {
  const kw = KEYWORD[prop]?.[value];
  if (kw) return kw;
  if (prop === 'font-weight' && /^\d+$/.test(value)) return `font-[${value}]`;
  const arb = ARBITRARY[prop];
  if (arb) {
    const [prefix, hint] = arb;
    return `${prefix}-[${hint && value.startsWith('var(') ? `${hint}:` : ''}${arbitraryValue(value)}]`;
  }
  // Tailwind sorts `background-clip` before the `background` shorthand, which would reset it (gradient text, v26).
  return `[${prop}:${arbitraryValue(value)}]${prop.endsWith('background-clip') ? '!' : ''}`;
}

/**
 * Declarations written to the React `style` prop on the Tailwind target: data/asset url(), and values with a single quote or
 * with `&{}<>`, backtick, or `$` characters (they cannot be an arbitrary class in a plain JSX attribute without breaking the value/scanner, or inside the `String.raw` template of a class expression).
 */
export const needsInlineStyle = (value: string): boolean => /url\(|['&{}<>`$]/.test(value);
