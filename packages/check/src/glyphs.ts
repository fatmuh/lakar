// Detection of emoji (LC-01a) and Unicode glyphs used as icons (LC-01b). Pure; text is used as is.
// The base definitions (emoji, glyph list) are in @lakar/schema (one source across packages).
import { codePoints, graphemes, isEmojiGrapheme, LC01B_CODEPOINTS, VS15 } from '@lakar/schema';

export { codePoints, cpLabel, graphemes, isEmojiGrapheme, LC01B_GLYPHS } from '@lakar/schema';

/** Emoji graphemes in `content` (in order of appearance, duplicates included). */
export function emojiIn(content: string): string[] {
  return graphemes(content).filter(isEmojiGrapheme);
}

/** Leading icon glyph (LC-01b): first non-space grapheme, U+FE0E removed, base in the list, not an emoji. */
export function leadingIconGlyph(content: string): { glyph: string; codePoint: number; grapheme: string } | undefined {
  const first = graphemes(content).find((g) => g.trim() !== '');
  if (first === undefined || isEmojiGrapheme(first)) return undefined;
  const glyph = String.fromCodePoint(...codePoints(first).filter((cp) => cp !== VS15));
  const base = glyph.codePointAt(0);
  if (base === undefined || !LC01B_CODEPOINTS.has(base)) return undefined;
  return { glyph, codePoint: base, grapheme: first };
}

/** Text holds only glyphs of the LC-01b list (± U+FE0E) and spaces. */
export function onlyIconGlyphs(content: string): boolean {
  let any = false;
  for (const cp of codePoints(content)) {
    if (cp === VS15 || String.fromCodePoint(cp).trim() === '') continue;
    if (!LC01B_CODEPOINTS.has(cp)) return false;
    any = true;
  }
  return any;
}

/** Replacement lucide icon for an LC-01b glyph (suggestion in the finding). */
export const GLYPH_ICON: Readonly<Record<string, string>> = {
  '★': 'star',
  '☆': 'star',
  '✓': 'check',
  '✔': 'check',
  '✗': 'x',
  '→': 'arrow-right',
  '←': 'arrow-left',
  '↑': 'arrow-up',
  '↓': 'arrow-down',
  '↗': 'arrow-up-right',
  '↘': 'arrow-down-right',
  '▶': 'play',
  '◀': 'chevron-left',
  '•': 'dot',
};
