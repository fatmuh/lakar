// Koreksi baseline teks Flutter terhadap render Chromium (acuan 1:1). Chromium membulatkan ascent/descent font ke px
// CSS bulat lalu membagi leading dengan floor, sehingga baseline dalam line box selalu bilangan bulat:
//   chromium = round(a·fs) + floor((lh − round(a·fs) − round(d·fs)) / 2)
// Flutter (`height` + `TextLeadingDistribution.even`) memakai metrik pecahan:
//   flutter  = (lh − (a + d)·fs) / 2 + a·fs
// Selisihnya (−0,3…+0,7 px) tidak bergantung device pixel ratio dan sama untuk setiap baris paragraf; diukur di
// chromium-headless-shell untuk DSF 1/2,625/3 dan ukuran/line-height bulat maupun pecahan. Murni.

/** Metrik vertikal hhea (= OS/2 typo, lineGap 0) per keluarga registry Fontsource daemon, seragam di semua face. */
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
 * Geser vertikal (px, negatif = naik) agar baseline Flutter jatuh di baseline Chromium; undefined bila keluarga tidak
 * dikenal atau nilai tidak valid. Dibulatkan 4 desimal; |Δ| < 0,005 → 0.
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
