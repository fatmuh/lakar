// Check's token numbers (`@lakar/schema` design-tokens.ts) = built-in prelude helpers (`TY`, Badge) and their reference in core.md (`TY`,
// the "Spacing:" line) = frontmatter DESIGN.md.
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  COMPONENT_SIZES,
  HOME_INDICATOR_INSET,
  KPI_LINE_HEIGHT_RATIO,
  KPI_SIZES,
  SPACING,
  SPACING_VALUES,
  TOUCH_MIN,
  TYPE_SCALE,
} from '../packages/schema/src/design-tokens.ts';
import { beginTransaction, createDocument } from '../packages/core/src/index.ts';
import { runSnippet } from '../packages/exec/src/index.ts';

const root = (p: string) => fileURLToPath(new URL(`../${p}`, import.meta.url));
const CORE = root('packages/skills/skills/core.md');
const DESIGN = root('_bmad-output/initiative-lakar/ux-lakar/DESIGN.md');
const HELPERS = root('packages/exec/src/helpers.ts');

/** `TY` name in the prelude → token name in DESIGN.md. */
const PRELUDE_NAME: Record<string, string> = { 'title-lg': 'mobile-title-lg', title: 'mobile-title', tab: 'tab-label' };

/** The sandbox's built-in `TY` helper (spec-skeleton-live-build: the core prelude is now built into exec, source `helpers.ts`). */
async function preludeTY(): Promise<Record<string, { size: number; lineHeight: number; weight: number; letterSpacing: number }>> {
  const tx = beginTransaction(createDocument(), { sessionId: 't' });
  const icons = { versions: {}, canonical: () => ({ icon: '', version: '' }), search: () => [], glyph: () => undefined } as unknown as Parameters<typeof runSnippet>[2]['icons'];
  const r = await runSnippet('TY', tx, { icons });
  if (!r.ok) throw r.error;
  return r.value as Awaited<ReturnType<typeof preludeTY>>;
}

/** `TY` reference in core.md (`role size/lineHeight[/weight]`, default weight 400) = built-in helper. */
function coreTY(): Record<string, { size: number; lineHeight: number; weight: number }> {
  const md = readFileSync(CORE, 'utf8').replace(/\r\n/g, '\n');
  const block = /TY role size\/lineHeight\/weight:([\s\S]*?)\nF\(/.exec(md)?.[1];
  expect(block, 'TY reference in core.md').toBeDefined();
  return Object.fromEntries([...block!.matchAll(/([a-z0-9-]+) (\d+)\/(\d+)(?:\/(\d+))?/g)].map((m) => [m[1]!, { size: Number(m[2]), lineHeight: Number(m[3]), weight: Number(m[4] ?? 400) }]));
}
function preludeSpacing(): number[] {
  const md = readFileSync(CORE, 'utf8');
  const line = md.split('\n').find((l) => l.startsWith('- Spacing:'));
  expect(line, '"- Spacing:" line in core.md').toBeDefined();
  const main = /- Spacing: ([\d, ]+)/.exec(line!)![1]!;
  const extra = /\(\+([\d, ]+) small components\)/.exec(line!)?.[1] ?? '';
  return [...main.split(','), ...extra.split(',')].map((s) => s.trim()).filter(Boolean).map(Number);
}

describe('design tokens = core.md prelude', () => {
  it('TY: size/lineHeight/weight/letterSpacing equal TYPE_SCALE (built-in helper and core.md reference)', async () => {
    const ty = await preludeTY();
    expect(coreTY()).toEqual(Object.fromEntries(Object.entries(ty).map(([k, v]) => [k, { size: v.size, lineHeight: v.lineHeight, weight: v.weight }])));
    const names = Object.keys(ty).map((k) => PRELUDE_NAME[k] ?? k);
    // Every token except `data` (not in the prelude).
    expect(names.sort()).toEqual(Object.keys(TYPE_SCALE).filter((k) => k !== 'data').sort());
    for (const [k, v] of Object.entries(ty)) {
      const t = TYPE_SCALE[(PRELUDE_NAME[k] ?? k) as keyof typeof TYPE_SCALE];
      expect(v, k).toEqual({ size: t.size, lineHeight: t.lineHeight, weight: t.weight, letterSpacing: t.letterSpacing });
    }
  });

  it('"Spacing:" line (+2, 6) = SPACING_VALUES', () => {
    expect(new Set(preludeSpacing())).toEqual(SPACING_VALUES);
  });
});

/** DESIGN.md frontmatter: top-level `key:` block → child lines (indented by 2). */
function frontmatterSection(md: string, key: string): Map<string, string> {
  const fm = /^---\n([\s\S]*?)\n---/.exec(md)![1]!.split('\n');
  const out = new Map<string, string>();
  const i = fm.indexOf(`${key}:`);
  expect(i, `frontmatter ${key}`).toBeGreaterThanOrEqual(0);
  for (const l of fm.slice(i + 1)) {
    if (/^\S/.test(l)) break;
    const m = /^ {2}'?([\w-]+)'?:\s*(.*?)\s*(#.*)?$/.exec(l);
    if (m) out.set(m[1]!, m[2]!);
  }
  return out;
}

function componentField(md: string, comp: string, field: string): string | undefined {
  const fm = /^---\n([\s\S]*?)\n---/.exec(md)![1]!.split('\n');
  const i = fm.indexOf(`  ${comp}:`);
  if (i < 0) return undefined;
  for (const l of fm.slice(i + 1)) {
    if (!/^ {4}/.test(l)) break;
    const m = new RegExp(`^ {4}${field}:\\s*(.*?)\\s*(#.*)?$`).exec(l);
    if (m) return m[1];
  }
  return undefined;
}

const px = (s: string): number => Number(/(-?[\d.]+)px/.exec(s)![1]);

describe.skipIf(!existsSync(DESIGN))('design tokens = DESIGN.md frontmatter', () => {
  const md = existsSync(DESIGN) ? readFileSync(DESIGN, 'utf8') : '';

  it('typography: size/lineHeight/weight = TYPE_SCALE; kpi = KPI_SIZES × 1.2', () => {
    const typo = frontmatterSection(md, 'typography');
    const kpi = typo.get('kpi')!;
    typo.delete('kpi');
    expect([...typo.keys()].sort()).toEqual(Object.keys(TYPE_SCALE).sort());
    for (const [k, v] of typo) {
      const t = TYPE_SCALE[k as keyof typeof TYPE_SCALE];
      expect(Number(/fontSize: (\d+)px/.exec(v)![1]), k).toBe(t.size);
      expect(Number(/lineHeight: (\d+)px/.exec(v)![1]), k).toBe(t.lineHeight);
      expect(Number(/fontWeight: '(\d+)'/.exec(v)![1]), k).toBe(t.weight);
      expect(Number(/letterSpacing: (-?[\d.]+)em/.exec(v)?.[1] ?? 0), k).toBe(t.letterSpacing);
    }
    expect(/fontSize: '([\d |]+)px'/.exec(kpi)![1]!.split('|').map((s) => Number(s.trim()))).toEqual([...KPI_SIZES]);
    expect(Number(/lineHeight: '([\d.]+)'/.exec(kpi)![1])).toBe(KPI_LINE_HEIGHT_RATIO);
  });

  it('spacing (without page-margin-*/content-max) = SPACING', () => {
    const sp = frontmatterSection(md, 'spacing');
    const tokens = Object.fromEntries([...sp].filter(([k]) => !k.startsWith('page-margin-') && k !== 'content-max').map(([k, v]) => [k, px(v)]));
    expect(tokens).toEqual(SPACING);
  });

  it('component sizes: icon-button, stepper, bottom bar ⊂ module', () => {
    const iconButton = px(componentField(md, 'icon-button', 'size')!);
    expect(iconButton).toBe(TOUCH_MIN);
    expect(COMPONENT_SIZES).toContain(iconButton);
    expect(COMPONENT_SIZES).toContain(px(componentField(md, 'stepper', 'button-size')!));
    expect(COMPONENT_SIZES).toContain(px(componentField(md, 'mobile-bottom-bar', 'button-height')!));
    expect(componentField(md, 'mobile-bottom-bar', 'padding')).toContain(`${HOME_INDICATOR_INSET}px`);
    expect(px(componentField(md, 'mobile-tab-bar', 'bottom-inset')!)).toBe(HOME_INDICATOR_INSET);
  });

  it('badge: height (md) and height-sm = Badge sizes of the core.md prelude (sm 20 / md 24, story 2.16)', () => {
    const m = /height: sm \? (\d+) : (\d+)/.exec(readFileSync(HELPERS, 'utf8'));
    expect(m, 'Badge helper height: sm ? <sm> : <md>').not.toBeNull();
    expect(px(componentField(md, 'badge', 'height-sm')!)).toBe(Number(m![1]));
    expect(px(componentField(md, 'badge', 'height')!)).toBe(Number(m![2]));
  });
});
