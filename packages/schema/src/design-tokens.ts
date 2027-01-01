// Shared design tokens (spacing numbers, type scale, component sizes) for check. No IO.
// Source = DESIGN.md frontmatter (Lakar Output Standard) and the `core.md` skill prelude (`TY`, the spacing line);
// `tests/design-tokens.test.ts` keeps them in step. The check rules import the numbers from here, they do not copy them.

/** DESIGN.md spacing tokens (`spacing`, without `page-margin-*`/`content-max`) → px. 2 and 6 are only for small components. */
export const SPACING = {
  '0-25': 2,
  '0-5': 4,
  '0-75': 6,
  '1': 8,
  '1-5': 12,
  '2': 16,
  '2-5': 20,
  '3': 24,
  '4': 32,
  '5': 40,
  '6': 48,
  '8': 64,
  '10': 80,
  '12': 96,
  '16': 128,
} as const satisfies Record<string, number>;

/** Set of valid spacing values (gap/padding): 0 ∪ the `SPACING` values. */
export const SPACING_VALUES: ReadonlySet<number> = new Set([0, ...Object.values(SPACING)]);

export type TypeToken = { size: number; lineHeight: number; weight: number; letterSpacing: number };

/** DESIGN.md type scale (`typography`, without `kpi`): px; `letterSpacing` in em. */
export const TYPE_SCALE = {
  'display-xl': { size: 64, lineHeight: 72, weight: 700, letterSpacing: -0.02 },
  'display-lg': { size: 48, lineHeight: 56, weight: 700, letterSpacing: -0.02 },
  h1: { size: 40, lineHeight: 48, weight: 700, letterSpacing: -0.015 },
  h2: { size: 32, lineHeight: 40, weight: 700, letterSpacing: -0.01 },
  'mobile-title-lg': { size: 28, lineHeight: 36, weight: 700, letterSpacing: -0.01 },
  h3: { size: 24, lineHeight: 32, weight: 600, letterSpacing: 0 },
  'mobile-title': { size: 22, lineHeight: 28, weight: 700, letterSpacing: 0 },
  h4: { size: 20, lineHeight: 28, weight: 600, letterSpacing: 0 },
  'body-lg': { size: 18, lineHeight: 28, weight: 400, letterSpacing: 0 },
  body: { size: 16, lineHeight: 24, weight: 400, letterSpacing: 0 },
  'body-sm': { size: 14, lineHeight: 20, weight: 400, letterSpacing: 0 },
  label: { size: 14, lineHeight: 20, weight: 600, letterSpacing: 0 },
  caption: { size: 12, lineHeight: 16, weight: 500, letterSpacing: 0 },
  'tab-label': { size: 12, lineHeight: 16, weight: 600, letterSpacing: 0 },
  overline: { size: 12, lineHeight: 16, weight: 600, letterSpacing: 0.08 },
  data: { size: 14, lineHeight: 20, weight: 500, letterSpacing: 0 },
} as const satisfies Record<string, TypeToken>;

/** Sizes of `KPI / Nilai` (DESIGN.md `typography.kpi`); line-height = size × `KPI_LINE_HEIGHT_RATIO`. */
export const KPI_SIZES: readonly number[] = [28, 32, 40];
export const KPI_LINE_HEIGHT_RATIO = 1.2;
/** Extra `Display / …` sizes (large hero); line-height is not checked. */
export const DISPLAY_SIZES: readonly number[] = [72, 80];

/**
 * Component sizes outside the spacing set: 44 (icon-button, stepper, compact table-row) and 56 (table-row,
 * mobile bottom bar button).
 */
export const COMPONENT_SIZES: readonly number[] = [44, 56];
/** Home indicator inset (bottom padding of a mobile bottom bar / tab bar). */
export const HOME_INDICATOR_INSET = 34;
/** Minimum touch target (px) on mobile boards. */
export const TOUCH_MIN = 44;
/** Minimum paragraph text size per `screen`. */
export const PARAGRAPH_MIN = { landing: 16, mobile: 16, app: 14 } as const;
/** Minimum paragraph size inside a painted card (card description = body-sm, DESIGN.md §Landing feature card). */
export const PARAGRAPH_MIN_IN_CARD = 14;
