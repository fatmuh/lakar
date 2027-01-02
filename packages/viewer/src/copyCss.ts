// Copy as CSS (Figma parity): tidies the inline declarations of a node's live element — render solid fills
// (`linear-gradient(X, X)`) become colors, rgb()/rgba() become hex, and technical render declarations are dropped.

import { documentFamily } from '@lakar/render';
import type { LakarDocument } from '@lakar/schema';

/** On the canvas a file's own font has an internal name; copied CSS uses the name people know. */
export const realFontNames = (cssText: string, fonts: LakarDocument['fonts']): string =>
  Object.keys(fonts ?? {}).reduce((css, name) => css.replaceAll(documentFamily(fonts, name), name), cssText);

/** Technical render declarations (not design styles) that are not copied. */
const NOISE = new Set(['box-sizing: border-box', 'margin: 0px', 'flex: 0 0 auto', 'min-width: 0px', 'min-height: 0px', 'transform-origin: 50% 50%']);

const hex2 = (n: number) => Math.round(Math.max(0, Math.min(255, n))).toString(16).padStart(2, '0').toUpperCase();

/** rgb(r, g, b) / rgba(r, g, b, a) → #RRGGBB / #RRGGBBAA. */
export const rgbToHex = (s: string): string =>
  s.replace(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)/g, (_m, r: string, g: string, b: string, a: string | undefined) => {
    const alpha = a === undefined ? 1 : a.endsWith('%') ? Number(a.slice(0, -1)) / 100 : Number(a);
    return `#${hex2(+r)}${hex2(+g)}${hex2(+b)}${alpha < 1 ? hex2(alpha * 255) : ''}`;
  });

/** `cssText` → tidy CSS lines prefixed with a layer name comment. */
export function tidyCss(name: string, cssText: string): string {
  const lines: string[] = [];
  for (const raw of cssText.split(/;\s*(?![^(]*\))/)) {
    let d = raw.trim();
    if (!d || NOISE.has(d)) continue;
    d = rgbToHex(d);
    // Render solid fill: a gradient layer with two stops of the same color → plain color.
    d = d.replace(/linear-gradient\((#[0-9A-F]{6,8}), \1\)/g, '$1');
    lines.push(`${d};`);
  }
  return `/* ${name.replace(/\*\//g, '* /')} */\n${lines.join('\n')}\n`;
}
