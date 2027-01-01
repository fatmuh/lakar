// Copy as CSS (paritas Figma): deklarasi inline elemen live node dirapikan — fill solid render
// (`linear-gradient(X, X)`) jadi warna, rgb()/rgba() jadi hex, dan deklarasi teknis render dibuang.

/** Deklarasi teknis render (bukan gaya desain) yang tidak ikut disalin. */
const NOISE = new Set(['box-sizing: border-box', 'margin: 0px', 'flex: 0 0 auto', 'min-width: 0px', 'min-height: 0px', 'transform-origin: 50% 50%']);

const hex2 = (n: number) => Math.round(Math.max(0, Math.min(255, n))).toString(16).padStart(2, '0').toUpperCase();

/** rgb(r, g, b) / rgba(r, g, b, a) → #RRGGBB / #RRGGBBAA. */
export const rgbToHex = (s: string): string =>
  s.replace(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)/g, (_m, r: string, g: string, b: string, a: string | undefined) => {
    const alpha = a === undefined ? 1 : a.endsWith('%') ? Number(a.slice(0, -1)) / 100 : Number(a);
    return `#${hex2(+r)}${hex2(+g)}${hex2(+b)}${alpha < 1 ? hex2(alpha * 255) : ''}`;
  });

/** `cssText` → baris CSS rapi berawalan komentar nama layer. */
export function tidyCss(name: string, cssText: string): string {
  const lines: string[] = [];
  for (const raw of cssText.split(/;\s*(?![^(]*\))/)) {
    let d = raw.trim();
    if (!d || NOISE.has(d)) continue;
    d = rgbToHex(d);
    // Fill solid render: lapisan gradien dua henti warna sama → warna polos.
    d = d.replace(/linear-gradient\((#[0-9A-F]{6,8}), \1\)/g, '$1');
    lines.push(`${d};`);
  }
  return `/* ${name.replace(/\*\//g, '* /')} */\n${lines.join('\n')}\n`;
}
