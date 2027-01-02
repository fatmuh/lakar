// Skill text (`packages/skills/skills/*.md`): token limits, api.md up to date with api.ts (AD-12), icon names in icons.md
// exist in the installed catalog, font weight claims match the registry, code block structure, and English only.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { KEYFRAMES_MAX, LAYER_ANIMATIONS_MAX } from '../packages/schema/src/index.ts';
import { renderApiMarkdown } from '../packages/exec/src/api-md.ts';
import { HELPER_GLOBALS } from '../packages/exec/src/helpers.ts';
import { IconCatalog } from '../packages/icons/src/index.ts';
import { FontRegistry } from '../packages/daemon/src/fonts.ts';
import { DOMAIN_SKILLS, OPTIONAL_SKILLS, PROCESS_SKILLS, SCREEN_SKILLS, SKILL_NAMES, SKILLS_DIR, estimateTokens, splitCode } from '../packages/skills/src/index.ts';
import { CreateBoardInput, planSections } from '../packages/mcp/src/create-board.ts';
import { testLog } from './support/log.ts';

const read = (name: string) => readFileSync(join(SKILLS_DIR, `${name}.md`), 'utf8');
const REGEN = 'regenerate: /opt/node-26/bin/pnpm build && /opt/node-26/bin/node scripts/gen-skill-api.mjs';

/**
 * Token limits (DESIGN.md §Turunan): core total; eight domains total (ui also prose: it has an example); landing/mobile/webapp
 * prose + total. Total load per screen type (core + 8 domains + 1 screen type) ≤ LOAD_LIMIT; over the limit → tighten the text.
 * design-process (once per session, outside the per-screen load): spec-design-process-skill.
 * selection (read only when working from a selection, outside the per-screen load): spec-agen-4-variant-flow.
 * break-ui, variants, motion and states (optional, outside the per-screen load): spec-design-skills-emil, plan-skills-english-and-motion, plan-interactive-states.
 */
const LIMITS = {
  core: { total: 2600 },
  'design-process': { total: 2800 },
  layout: { total: 600 },
  typography: { total: 400 },
  color: { total: 550 },
  accessibility: { total: 400 },
  ui: { prose: 800, total: 1200 },
  interface: { total: 550 },
  writing: { total: 450 },
  review: { total: 550 },
  landing: { prose: 1100, total: 3200 },
  mobile: { prose: 1100, total: 3000 },
  webapp: { prose: 1000, total: 3000 },
  selection: { prose: 1200, total: 2600 },
  'break-ui': { total: 1800 },
  variants: { total: 1000 },
  'export-code': { total: 1800 },
  motion: { total: 2200 },
  states: { total: 1800 },
} as const;
/** Iteration 6 of story 2.16: 11,500 → 9,600 (cost of agent thinking); it may only go down. */
const LOAD_LIMIT = 9_600;

describe('skills: token limits (estimateTokens = characters / 3.2)', () => {
  it.each(Object.entries(LIMITS))('%s', (name, lim) => {
    const md = read(name);
    const total = estimateTokens(md);
    const prose = estimateTokens(splitCode(md).prose);
    testLog(`[skills] ${name}.md: total ${total} tokens, prose ${prose} tokens`);
    expect(total, `${name}.md total ${total} > ${lim.total}`).toBeLessThanOrEqual(lim.total);
    if ('prose' in lim) expect(prose, `${name}.md prose ${prose} > ${lim.prose}`).toBeLessThanOrEqual(lim.prose);
  });

  it('every process, domain, screen type, selection and optional skill has a limit', () => {
    expect(Object.keys(LIMITS).sort()).toEqual(['core', ...PROCESS_SKILLS, ...DOMAIN_SKILLS, ...SCREEN_SKILLS, 'selection', ...OPTIONAL_SKILLS].sort());
  });

  it('optional skills are outside the per-screen load and titled "# Lakar: <name>"', () => {
    for (const n of OPTIONAL_SKILLS) {
      expect([...DOMAIN_SKILLS, ...SCREEN_SKILLS, 'core'], n).not.toContain(n);
      expect(read(n).split(/\r?\n/)[0], n).toBe(`# Lakar: ${n}`);
    }
  });

  it.each(SCREEN_SKILLS)(`load %s: core + 8 domains + screen type skill ≤ ${LOAD_LIMIT}`, (screen) => {
    const names = ['core', ...DOMAIN_SKILLS, screen];
    const total = names.reduce((a, n) => a + estimateTokens(read(n)), 0);
    testLog(`[skills] load ${screen}: ${total} tokens (${names.join(' + ')})`);
    expect(total, `load ${screen} ${total} > ${LOAD_LIMIT}`).toBeLessThanOrEqual(LOAD_LIMIT);
  });

  it('skill list: 21 names, no polish; process/domain skills titled "# Lakar: <name>"', () => {
    expect(SKILL_NAMES).toHaveLength(21);
    expect(SKILL_NAMES).not.toContain('polish');
    for (const n of [...PROCESS_SKILLS, ...DOMAIN_SKILLS]) expect(read(n).split('\n')[0], n).toBe(`# Lakar: ${n}`);
  });
});

describe('skills: api.md is generated from api.ts', () => {
  it('api.md equals renderApiMarkdown()', () => {
    expect(read('api') === renderApiMarkdown(), `api.md is stale; ${REGEN}`).toBe(true);
  });
  it('says results are ordered by relevance (not the old term)', () => {
    expect(read('api')).toMatch(/ordered by relevance/i);
  });
});

describe('skills: review uses visual_diff (spec-agent-visual-diff)', () => {
  it('the fixing execute is followed by visual_diff; still within the review limit', () => {
    const step = read('review').split(/\r?\n/).find((l) => l.startsWith('3. '))!;
    expect(step).toContain('`visual_diff`');
    expect(estimateTokens(read('review'))).toBeLessThanOrEqual(LIMITS.review.total);
  });
});

describe('skills: design-process (spec-design-process-skill)', () => {
  it('has brief first, cheap orientation, exact values, six lenses, fix in place, craft and the reread instruction', () => {
    const md = read('design-process');
    expect(md).toContain('Read once per session');
    expect(md).toContain('reread `design-process`');
    expect(md).toContain('`get_page_tree` depth 2');
    expect(md).toContain('`list_fonts` before choosing');
    expect(md).toContain('Before the first design change');
    expect(md).toContain('Palette of 5–6 hex');
    expect(md).toContain('type scale');
    expect(md).toContain('one visual group per execute');
    expect(md).toContain('`duplicate`/instance from a master');
    expect(md).toContain('No “looks like 24 px” from an image');
    for (const lens of ['Space', 'Type', 'Contrast', 'Alignment', 'Fit', 'Variety']) expect(md).toContain(`| ${lens} |`);
    expect(md).toContain("Don't rebuild from scratch");
    expect(md).toContain('Normal text contrast ≥ 4.5:1');
    expect(md).toContain("Real copy in the user's language");
    expect(md).toContain('emoji/Unicode glyphs are not icons');
    expect(md).toContain('Run the `review` skill');
    const core = read('core');
    expect(core).toContain('`design-process` once per session');
    expect(core).toContain('short design brief');
  });
});

describe('skills: component reuse and layout verification rules (story 8.4, epic-adopsi-open-pencil)', () => {
  it.each([
    ['core', /use an existing master[^\n]*don't rebuild it; fill through `props`[^\n]*override only where there is no prop/],
    ['selection', /change it through the instance's `props` if a prop is bound[^\n]*override, only for properties without a prop/],
    ['layout', /`space-between`\/a `fill` child divides leftover space; a hug container has none/],
    ['layout', /`fill` chain: every container in between is `fill` too/],
    ['layout', /no guessed heights, `clip` or manual absolute siblings/],
    ['review', /^4\. After a board's `themeMode` changes[^\n]*check the geometry[^\n]*not just the colors/m],
    ['break-ui', /^6\. Theme modes:[^\n]*copy \(Flow 2\) per other mode[^\n]*check the geometry, not just the colors/m],
    ['break-ui', /^7\. Masters:[^\n]*instance `props`[^\n]*recheck every board that uses it/m],
  ] as const)('%s: %s', (name, rule) => {
    expect(read(name)).toMatch(rule);
  });
});

describe('skills: structure', () => {
  it.each(SKILL_NAMES)('%s.md starts with a title, every fenced block is js or text', (name) => {
    const md = read(name);
    expect(md.startsWith('# ')).toBe(true);
    const { blocks } = splitCode(md);
    for (const b of blocks) expect(['js', 'text'], `${name}.md has a "${b.lang}" block`).toContain(b.lang);
    expect((md.match(/^```/gm) ?? []).length).toBe(blocks.length * 2);
  });

  it('built-in sandbox prelude (spec-skeleton-live-build): core.md has one // prelude block (palette through keep), every helper is documented, examples do not rewrite the prelude', () => {
    const core = read('core');
    const preludes = splitCode(core).blocks.filter((b) => b.code.startsWith('// prelude'));
    expect(preludes).toHaveLength(1);
    expect(preludes[0]!.code).toMatch(/^Palette\(\{/m);
    // The palette is written whole through Palette (from the built-in values), not stacked on the previous one.
    for (const name of SKILL_NAMES) for (const b of splitCode(read(name)).blocks) expect(b.code, `${name}.md`).not.toMatch(/Object\.assign\((C|FONT),/);
    expect(core).toContain('do not rewrite them');
    for (const name of HELPER_GLOBALS) expect(core, name).toMatch(new RegExp(`(^|[^A-Za-z])${name}[ (]`, 'm'));
    for (const name of SKILL_NAMES) {
      for (const b of splitCode(read(name)).blocks) {
        expect(b.code, `${name}.md`).not.toMatch(/^\/\/ use prelude|^const (C|FONT|T|F|Row|Btn|Badge)=/m);
      }
    }
  });

  it('review: fix_check applies the safe check fixes before the fixing execute (spec-check-autofix)', () => {
    expect(read('review')).toMatch(/`fix_check` \(safe `check` fixes\), then one fixing execute/);
  });

  it('build in steps: create_board before the skills, then one block per execute for every screen type (spec-fast-first-paint)', () => {
    expect(read('core')).toMatch(/^1\. New screen: `create_board\([^\n]*FIRST/m);
    expect(read('core')).toContain('one block per execute');
    expect(read('mobile')).not.toMatch(/one complete board|No fourth execute/);
    for (const name of SCREEN_SKILLS) {
      const [first, ...rest] = splitCode(read(name)).blocks;
      // The skeleton is a tool call, not a snippet; its arguments are valid and its kind matches the skill.
      const call = /^create_board\((\{[^]*\})\)$/.exec(first!.code);
      expect(call, `${name}.md first block`).not.toBeNull();
      expect(CreateBoardInput.parse(JSON.parse(call![1]!)).kind).toBe(name === 'webapp' ? 'app' : name);
      const blocks = rest.filter((b) => b.lang === 'js').map((b) => b.code);
      expect(blocks.length, name).toBeGreaterThanOrEqual(4);
      for (const code of blocks) {
        expect(code, name).not.toMatch(/type:'board'/);
        expect(code.split('\n').length, `${name}: ${code.slice(0, 60)}`).toBeLessThanOrEqual(40);
      }
      // Every skeleton in the example is used (filled in place or removed).
      for (const s of planSections(CreateBoardInput.parse(JSON.parse(call![1]!)))) expect(blocks.join('\n'), `${name} ${s.key}`).toContain(`keep.s.${s.key}`);
    }
    // Landing: the board height is never set; mobile: locked once from the measured height in the last block.
    expect(read('landing')).not.toMatch(/update\(keep\.board,\s*\{[^}]*height|section estimate|exact height/);
    const mobile = splitCode(read('mobile')).blocks.filter((b) => b.lang === 'js').map((b) => b.code);
    expect(mobile.map((c) => c.includes('measuredHeight'))).toEqual(mobile.map((_, i) => i === mobile.length - 1));
  });

  it('font weight claims in core.md match the installed font registry', () => {
    const line = read('core')
      .split('\n')
      .find((l) => l.startsWith('Installed fonts'));
    expect(line).toBeDefined();
    const claims = [...line!.matchAll(/([A-Z][A-Za-z ]+?) (\d{3})–(\d{3})/g)].map((m) => ({ family: m[1]!.trim(), lo: Number(m[2]), hi: Number(m[3]) }));
    const reg = FontRegistry.load();
    expect(claims.map((c) => c.family).sort()).toEqual(reg.families().sort());
    for (const c of claims) {
      const w = reg.entry(c.family)!.weights;
      expect([Math.min(...w), Math.max(...w)], c.family).toEqual([c.lo, c.hi]);
    }
  });
});

describe('skills: icon names in icons.md exist in the installed catalog', () => {
  const cat = IconCatalog.load();
  const md = read('icons');
  const section = (head: string) => {
    const i = md.indexOf(head);
    expect(i, head).toBeGreaterThanOrEqual(0);
    const j = md.indexOf('\n## ', i + 1);
    return md.slice(i, j < 0 ? undefined : j);
  };
  const codes = (s: string) => [...s.matchAll(/`([a-z0-9-]+)`/g)].map((m) => m[1]!);

  it('concept → lucide table: ≥ 80 rows, all canonical names', () => {
    const rows = section('## Concept').split('\n').filter((l) => /^\| [^-|][^|]* \| `/.test(l));
    expect(rows.length).toBeGreaterThanOrEqual(80);
    const bad = rows.map((r) => codes(r.split('|')[2]!)[0]!).filter((n) => cat.resolve('lucide', n) !== n);
    expect(bad).toEqual([]);
  });

  it('old alias → canonical matches the catalog', () => {
    const rows = section('## Old aliases').split('\n').filter((l) => l.startsWith('| `'));
    expect(rows.length).toBeGreaterThanOrEqual(10);
    for (const r of rows) {
      const [, aliases, canon] = r.split('|');
      const target = codes(canon!)[0]!;
      expect(cat.resolve('lucide', target), target).toBe(target);
      for (const a of codes(aliases!)) expect(cat.resolve('lucide', a), a).toBe(target);
    }
  });

  it('simple-icons brand logos exist', () => {
    const names = codes(section('## Brand logos').split('\n').find((l) => l.startsWith('`'))!);
    expect(names.length).toBeGreaterThanOrEqual(10);
    expect(names.filter((n) => cat.resolve('simple-icons', n) !== n)).toEqual([]);
  });
});

describe('skills: written in English (plan-skills-english-and-motion)', () => {
  /** Frequent Indonesian words that are not English words or Lakar terms. api.md is generated from api.ts. */
  const INDONESIAN =
    /\b(yang|dan|atau|untuk|dengan|dari|ke|di|tidak|bukan|jangan|hanya|lalu|bila|tanpa|pakai|lewat|sesudah|sebelum|semua|setiap|tiap|satu|dua|tiga|lebih|juga|sudah|belum|boleh|harus|adalah|ini|itu|pada|oleh|saat|agar|supaya|karena|maka|warna|teks|judul|baris|kartu|halaman|seksi|isi|lebar|tinggi|jarak|huruf|ikon|angka|gambar|contoh|nilai|nama|aturan|alur|langkah|ringkasan|pengguna|desain|layar|bilah|kerangka|daftar|tombol|tautan|foto|bidang|kontras|perbaikan|temuan|keadaan|ukuran|ekstra|konten|aplikasi|jernih|malam|padat|lantang|ramah|baca|saja|beranda|kosong|salinan|tabel)\b/gi;
  it.each(SKILL_NAMES.filter((n) => n !== 'api'))('%s.md has no Indonesian words', (name) => {
    expect([...read(name).matchAll(INDONESIAN)].map((m) => m[0])).toEqual([]);
  });

  it('agents still write UI copy in the language of the request', () => {
    expect(read('writing')).toContain("UI copy in the language of the user's request");
  });
});

describe('skills: motion', () => {
  const md = read('motion');
  it('covers the triggers, composition, limits and the resting state', () => {
    for (const t of ["trigger:'load'", "trigger:'inView'", "trigger:'hover'", "trigger:'scroll'", "trigger:'pointer'", 'revert:true', 'hoverUp:1', "composition:'add'", 'trim:', "iterations:'infinite'"]) expect(md, t).toContain(t);
    expect(md).toContain('The resting board is the final state');
    expect(md).toContain(`${KEYFRAMES_MAX} keyframes per document, ${LAYER_ANIMATIONS_MAX} animations per layer`);
  });

  it('explains copying motion from a site without copying its scripts', () => {
    for (const t of ['import_url', 'report.motion', 'report.live', 'write_prototype', "Never copy the site's scripts"]) expect(md, t).toContain(t);
  });
});
