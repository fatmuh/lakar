// Contrast thresholds in check (`@lakar/schema` contrast-rules.ts) = the contrast table of DESIGN.md + the LC-04 row of Appendix A.
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { EFFECT_BLUR_MIN } from '../packages/check/src/rules.ts';
import { CONTRAST_MIN, CONTROL_PREFIXES, ICON_GROUP_LABEL_MAX, isLargeText, LARGE_TEXT, SCRIM_MIN_ALPHA, textContrastMin } from '../packages/schema/src/contrast-rules.ts';

const root = (p: string) => fileURLToPath(new URL(`../${p}`, import.meta.url));
const DESIGN = root('_bmad-output/initiative-lakar/ux-lakar/DESIGN.md');

/** Number with a decimal comma ("18,66", "0,5") → number. */
const n = (s: string): number => Number(s.replace(',', '.'));
const cells = (line: string): string[] => line.split('|').slice(1, -1).map((c) => c.trim());

describe('isLargeText / textContrastMin', () => {
  it('≥ 24px or ≥ 18.66px with weight ≥ 700; placeholder is always 4.5', () => {
    expect(isLargeText({ size: 24 })).toBe(true);
    expect(isLargeText({ size: 23 })).toBe(false);
    expect(isLargeText({ size: 18.66, weight: 700 })).toBe(true);
    expect(isLargeText({ size: 18.66, weight: 600 })).toBe(false);
    expect(isLargeText({ size: 18, weight: 700 })).toBe(false);
    expect(textContrastMin({ name: 'Placeholder', size: 32 })).toBe(CONTRAST_MIN.placeholder);
    expect(textContrastMin({ name: 'Title', size: 32 })).toBe(CONTRAST_MIN.large);
    expect(textContrastMin({ name: 'Body', size: 14 })).toBe(CONTRAST_MIN.text);
  });
});

describe.skipIf(!existsSync(DESIGN))('contrast thresholds = DESIGN.md', () => {
  const md = existsSync(DESIGN) ? readFileSync(DESIGN, 'utf8').split('\n') : [];
  const start = md.findIndex((l) => l.startsWith('### Ambang kontras'));
  const table: string[][] = [];
  for (let i = start + 1; i < md.length && !md[i]!.startsWith('#'); i++) if (md[i]!.startsWith('| ') && !md[i]!.startsWith('| Elemen')) table.push(cells(md[i]!));
  const row = (re: RegExp) => {
    const r = table.find((c) => re.test(c[0]!));
    expect(r, `row ${re} in the contrast table`).toBeDefined();
    return r!;
  };
  const ratio = (s: string) => n(/^([\d,.]+):1/.exec(s)![1]!);

  it('the table is found', () => {
    expect(start).toBeGreaterThanOrEqual(0);
    expect(table.length).toBeGreaterThanOrEqual(5);
  });

  it('large text: ≥ 24px, or ≥ 18.66px with weight ≥ 700 → 3:1; normal text 4.5:1', () => {
    const large = row(/^Teks besar/);
    const m = /≥ (\d+)px, atau ≥ ([\d,]+)px dengan berat ≥ (\d+)/.exec(large[0]!);
    expect(m, large[0]).not.toBeNull();
    expect([n(m![1]!), n(m![2]!), n(m![3]!)]).toEqual([LARGE_TEXT.size, LARGE_TEXT.boldSize, LARGE_TEXT.boldWeight]);
    expect(ratio(large[1]!)).toBe(CONTRAST_MIN.large);
    expect(ratio(row(/^Teks biasa/)[1]!)).toBe(CONTRAST_MIN.text);
  });

  it('control border and unlabeled icon 3:1; controls = CONTROL_PREFIXES', () => {
    const r = row(/^Batas kontrol/);
    expect(ratio(r[1]!)).toBe(CONTRAST_MIN.nonText);
    expect([...r[0]!.matchAll(/`([^`]+)`/g)].map((x) => x[1])).toEqual([...CONTROL_PREFIXES]);
    expect(r[0]).toContain('ikon tanpa label');
  });

  it('placeholder 4.5:1; solid scrim fill ≥ 0.5', () => {
    expect(ratio(row(/^Placeholder/)[1]!)).toBe(CONTRAST_MIN.placeholder);
    const scrim = row(/foto, gradien, atau efek/);
    expect(n(/opacity ≥ ([\d,]+)/.exec(scrim[1]!)![1]!)).toBe(SCRIM_MIN_ALPHA);
  });

  it('the LC-04 row of Appendix A uses the same numbers, without "not checked yet"', () => {
    const line = md.find((l) => l.startsWith('| LC-04 |'));
    expect(line, 'LC-04 row of Appendix A').toBeDefined();
    const how = cells(line!)[3]!;
    const m = /Minimum ([\d.,]+):1, atau ([\d.,]+):1 untuk teks besar \(≥ (\d+)px, atau ≥ ([\d,]+)px dengan berat ≥ (\d+)/.exec(how);
    expect(m, how.slice(0, 200)).not.toBeNull();
    expect(m!.slice(1).map(n)).toEqual([CONTRAST_MIN.text, CONTRAST_MIN.large, LARGE_TEXT.size, LARGE_TEXT.boldSize, LARGE_TEXT.boldWeight]);
    expect(how).toContain(`\`Placeholder\` selalu ${CONTRAST_MIN.placeholder}:1`);
    expect(how).toContain(`< ${CONTRAST_MIN.nonText}:1`);
    expect(how).toContain(`≥ ${String(SCRIM_MIN_ALPHA).replace('.', ',')}`);
    for (const p of CONTROL_PREFIXES) expect(how).toContain(`\`${p}\``);
    expect(how).toContain(`≤ ${ICON_GROUP_LABEL_MAX} karakter`);
    expect(how).toContain(`blur ≥ ${EFFECT_BLUR_MIN}`);
    expect(how).not.toMatch(/belum dicek/);
  });
});
