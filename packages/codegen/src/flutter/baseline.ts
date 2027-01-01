// Flutter text baseline correction against Chromium render (the 1:1 reference). Chromium rounds font ascent/descent to
// whole CSS px and splits leading with floor, so the baseline in a line box is always an integer:
//   chromium = round(a·fs) + floor((lh − round(a·fs) − round(d·fs)) / 2)
// Flutter (`height` + `TextLeadingDistribution.even`) uses fractional metrics:
//   flutter  = (lh − (a + d)·fs) / 2 + a·fs
// The difference (−0.3…+0.7 px) does not depend on device pixel ratio and is the same for every line of a paragraph; measured in
// chromium-headless-shell at DSF 1/2.625/3 and with whole and fractional size/line-height. Pure.

/** hhea vertical metrics (= OS/2 typo, lineGap 0) per family of the daemon's Fontsource registry, uniform across faces. */
const FONT_METRICS: Readonly<Record<string, { upm: number; ascent: number; descent: number }>> = {
  inter: { upm: 2048, ascent: 1984, descent: 494 },
  'plus jakarta sans': { upm: 1000, ascent: 1038, descent: 222 },
  'jetbrains mono': { upm: 1000, ascent: 1020, descent: 300 },
  manrope: { upm: 2000, ascent: 2132, descent: 600 },
  'ibm plex mono': { upm: 1000, ascent: 1025, descent: 275 },
  'bricolage grotesque': { upm: 1000, ascent: 930, descent: 270 },
  'dm sans': { upm: 1000, ascent: 992, descent: 310 },
  'dm mono': { upm: 1000, ascent: 992, descent: 310 },
};

/**
 * Vertical shift (px, negative = up) so the Flutter baseline lands on the Chromium baseline; undefined when the family is
 * unknown or the value invalid. Rounded to 4 decimals; |Δ| < 0.005 → 0.
 */
export function baselineShift(family: string, fontSize: number, lineHeight: number): number | undefined {
  const m = FONT_METRICS[family.trim().toLowerCase()];
  if (!m || !(fontSize > 0) || !(lineHeight > 0)) return undefined;
  const a = (m.ascent / m.upm) * fontSize;
  const d = (m.descent / m.upm) * fontSize;
  const ra = Math.round(a);
  const chromium = ra + Math.floor((lineHeight - ra - Math.round(d)) / 2);
  const flutter = (lineHeight - (a + d)) / 2 + a;
  const shift = Math.round((chromium - flutter) * 1e4) / 1e4;
  return Math.abs(shift) < 0.005 ? 0 : shift;
}
