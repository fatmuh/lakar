// Shared LC-04 contrast thresholds for check and the MCP descriptions. No IO.
// Source = DESIGN.md contrast thresholds (WCAG 2.2 AA) and the LC-04 row of Appendix A; `tests/contrast-rules.test.ts`
// keeps them in step. The check rules import the numbers from here, they do not copy them.

/** Minimum WCAG 2 contrast ratio per element kind. */
export const CONTRAST_MIN = {
  /** Normal text. */
  text: 4.5,
  /** Large text (`isLargeText`). */
  large: 3,
  /** Control borders (`CONTROL_PREFIXES`) and icons without a text label. */
  nonText: 3,
  /** Layers named exactly `Placeholder`, whatever their size. */
  placeholder: 4.5,
} as const;

/** Large text: ≥ `size` px, or ≥ `boldSize` px with weight ≥ `boldWeight` (WCAG 18pt / 14pt bold). */
export const LARGE_TEXT = { size: 24, boldSize: 18.66, boldWeight: 700 } as const;

/** Default text weight when unset. */
export const DEFAULT_TEXT_WEIGHT = 400;

/** Scrim: a solid fill with color alpha × path opacity ≥ this value, between a photo/gradient/effect and the text. */
export const SCRIM_MIN_ALPHA = 0.5;

/** Controls whose border must be ≥ `CONTRAST_MIN.nonText` against the background. */
export const CONTROL_PREFIXES = ['Input /', 'Radio /', 'Checkbox /'] as const;

/** A row of icons (e.g. rating stars) labeled by adjacent value text: has a digit, length ≤ this value (characters). */
export const ICON_GROUP_LABEL_MAX = 40;

/** Placeholder layer name (always `CONTRAST_MIN.placeholder`). */
export const PLACEHOLDER_LAYER = 'Placeholder';

/** Large text according to `LARGE_TEXT`. */
export const isLargeText = (t: { size: number; weight?: number | undefined }): boolean =>
  t.size >= LARGE_TEXT.size || (t.size >= LARGE_TEXT.boldSize && (t.weight ?? DEFAULT_TEXT_WEIGHT) >= LARGE_TEXT.boldWeight);

/** Minimum contrast for one text (placeholder → 4.5 whatever the size). */
export const textContrastMin = (t: { name: string; size: number; weight?: number | undefined }): number =>
  t.name === PLACEHOLDER_LAYER ? CONTRAST_MIN.placeholder : isLargeText(t) ? CONTRAST_MIN.large : CONTRAST_MIN.text;
