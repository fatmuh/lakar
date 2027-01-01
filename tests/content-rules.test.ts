// Banned phrases in check (`@lakar/schema` content-rules.ts) = DESIGN.md "Frasa terlarang"; the English ones = skill writing.md.
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { FORBIDDEN_PHRASES, forbiddenPhrasesIn } from '../packages/schema/src/content-rules.ts';

const root = (p: string) => fileURLToPath(new URL(`../${p}`, import.meta.url));
const WRITING = root('packages/skills/skills/writing.md');
const DESIGN = root('_bmad-output/initiative-lakar/ux-lakar/DESIGN.md');

const quoted = (line: string): string[] => [...line.matchAll(/"([^"]+)"/g)].map((m) => m[1]!);

describe('banned phrases = writing.md', () => {
  it('"Banned phrases (whole words)" line = the English phrases in order; the Indonesian ones are left to check', () => {
    const line = readFileSync(WRITING, 'utf8')
      .split('\n')
      .find((l) => l.startsWith('Banned phrases (whole words):'));
    expect(line, '"Banned phrases (whole words):" line in writing.md').toBeDefined();
    expect(quoted(line!.split('. ')[0]!)).toEqual([...FORBIDDEN_PHRASES.en]);
    expect(line).toContain('`check` (`LC-19`) also flags');
  });
});

describe.skipIf(!existsSync(DESIGN))('banned phrases = DESIGN.md', () => {
  const md = existsSync(DESIGN) ? readFileSync(DESIGN, 'utf8').split('\n') : [];
  for (const lang of ['id', 'en'] as const) {
    it(`- **${lang}:** = FORBIDDEN_PHRASES.${lang}`, () => {
      const line = md.find((l) => l.startsWith(`- **${lang}:** "`));
      expect(line, `- **${lang}:** line in DESIGN.md`).toBeDefined();
      expect(quoted(line!)).toEqual([...FORBIDDEN_PHRASES[lang]]);
    });
  }
});

describe('forbiddenPhrasesIn', () => {
  const hits = (s: string) => forbiddenPhrasesIn(s).map((h) => `${h.phrase} (${h.lang})`);
  it('whole words, any case, double spaces, hyphens', () => {
    expect(hits('Pelajari Lebih Lanjut →')).toEqual(['pelajari lebih lanjut (id)']);
    expect(hits('Unlock your data.')).toEqual(['unlock (en)']);
    expect(hits('Klik  di\nsini')).toEqual(['klik di sini (id)']);
    expect(hits('next-level')).toEqual(['next-level (en)']);
    expect(hits('next‑level tools, seamless!')).toEqual(['seamless (en)', 'next-level (en)']);
    expect(hits('(learn more)')).toEqual(['learn more (en)']);
  });
  it('not a whole word → no hit', () => {
    for (const s of ['unlocked', 'Seamlessly', 'pelajari lebih lanjutan', 'reunlock', 'unlock_2', 'nextlevel', '']) expect(hits(s), s).toEqual([]);
  });
});
