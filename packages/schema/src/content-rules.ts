// Shared content rules (banned phrases LC-19) for check and the MCP descriptions. No IO.
// Source = DESIGN.md "Frasa terlarang" (per language) and, for `en`, the `writing.md` skill ("Banned phrases (whole words)" line);
// `tests/content-rules.test.ts` keeps them in step. The check rules import the lists from here, they do not copy them.

/** Banned phrases per language, in the same order as DESIGN.md. Matched ignoring case, as whole words. */
export const FORBIDDEN_PHRASES = {
  id: ['solusi terbaik', 'revolusioner', 'tingkatkan produktivitas', 'pelajari lebih lanjut', 'klik di sini', 'lorem ipsum', 'judul fitur'],
  en: ['learn more', 'click here', 'unlock', 'seamless', 'next-level', 'game changer', 'empower your'],
} as const satisfies { id: readonly string[]; en: readonly string[] };

export type ForbiddenLang = keyof typeof FORBIDDEN_PHRASES;

/**
 * Exceptions (applied in check LC-19, not here): text inside `Input /` (placeholder/field) and text named exactly
 * `Label` or with a `Label` ancestor (DESIGN.md: "Teks di dalam `Input /` dan layer `Label` dikecualikan").
 */
/**
 * LC-19 exception: text inside `Input /`, and `Label` layers (form labels). Adam's decision 2026-11-19 (G1):
 * the `Label` exception does not apply inside action components (`Button /`, `IconButton /`, `Link /`, `Tab /`),
 * because generic button text is the anti-pattern we want to catch.
 */
export const FORBIDDEN_EXEMPT = { inside: 'Input /', layer: 'Label', labelNotInside: ['Button /', 'IconButton /', 'Link /', 'Tab /'] } as const;

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** A space in a phrase = one or more whitespace; a hyphen = ASCII hyphen, U+2010, or U+2011. */
const pattern = (p: string): string => escape(p).replace(/ /g, '\\s+').replace(/-/g, '[-‐‑]');

const PHRASES: readonly { phrase: string; lang: ForbiddenLang }[] = (Object.keys(FORBIDDEN_PHRASES) as ForbiddenLang[]).flatMap((lang) =>
  FORBIDDEN_PHRASES[lang].map((phrase) => ({ phrase, lang })),
);
const MATCHERS = PHRASES.map((p) => ({ ...p, re: new RegExp(`(?<![\\p{L}\\p{N}_])${pattern(p.phrase)}(?![\\p{L}\\p{N}_])`, 'iu') }));

/** Banned phrases that appear in `text` (whole words, ignoring case), in list order, without duplicates. */
export function forbiddenPhrasesIn(text: string): { phrase: string; lang: ForbiddenLang }[] {
  return MATCHERS.filter((m) => m.re.test(text)).map(({ phrase, lang }) => ({ phrase, lang }));
}
