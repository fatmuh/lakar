import { describe, expect, it } from 'vitest';
import { LakarDocument, SCHEMA_VERSION, resolveDocument, summarizeFindings, type Finding } from '@lakar/schema';
import { testLog } from '../../../tests/support/log.ts';
import {
  PACKAGE,
  boundsOf,
  changedNodeIds,
  checkBoard,
  emojiIn,
  glyphScan,
  isEmojiGrapheme,
  leadingIconGlyph,
  touchedBoards,
  touchedRoots,
} from './index.js';
import type { BoardMeasure, NodeBounds, TextMeasure } from '@lakar/ports';
import type { ResolvedBoardNode, ResolvedDocument } from '@lakar/schema';

// ---- Builders for synthetic documents + BoardMeasure (bounds written out explicitly).
type R = [number, number, number, number];
type Loose = Record<string, any>;

let seq = 0;
const nid = (): string => `N${String(++seq).padStart(7, '0')}`;

const text = (content: string, r: R, extra: Loose = {}): Loose => ({ type: 'text', id: nid(), name: 'Copy', content, size: 14, ...extra, _r: r });
const rect = (name: string, r: R, extra: Loose = {}): Loose => ({ type: 'rect', id: nid(), name, ...extra, _r: r });
const frame = (name: string, r: R, children: Loose[], extra: Loose = {}): Loose => ({
  type: 'frame',
  id: nid(),
  name,
  layout: 'column',
  ...extra,
  children,
  _r: r,
});

type BoardSpec = { name?: string; x?: number; y?: number; width?: number; height?: number; screen?: 'mobile' | 'app' | 'landing'; expectedSize?: { width: number; height: number }; children: Loose[]; id?: string; /** Board `height:'hug'` (v8): `height` = the measured height. */ hug?: true };

/** A one-page document with the `specs` boards; each board measure comes from every node `_r`. */
function docOf(specs: BoardSpec[], tokens?: Record<string, string | number>): { doc: ResolvedDocument; boards: string[]; measures: Map<string, BoardMeasure> } {
  const measures = new Map<string, BoardMeasure>();
  const boards = specs.map((s) => {
    const id = s.id ?? nid();
    const nodes: NodeBounds[] = [];
    const texts: TextMeasure[] = [];
    const strip = (children: Loose[]): Loose[] =>
      children.map(({ _r, _ink, _lines, _lh, children: kids, ...n }) => {
        const r = _r as R | undefined;
        // Without `_r`: a node with no measured bounds entry (tests the rule fallback).
        if (r) nodes.push({ id: n.id as string, x: r[0], y: r[1], width: r[2], height: r[3] });
        if (_ink || _lines || _lh) {
          const ink = _ink as R | undefined;
          texts.push({ id: n.id as string, lines: (_lines as number) ?? 1, lineHeight: (_lh as number) ?? r?.[3] ?? 0, ...(ink ? { ink: { x: ink[0], y: ink[1], width: ink[2], height: ink[3] } } : {}) });
        }
        return kids ? { ...n, children: strip(kids as Loose[]) } : n;
      });
    const width = s.width ?? 390;
    const height = s.height ?? 844;
    const children = strip(s.children);
    measures.set(id, { width, height, nodes, texts });
    return {
      type: 'board',
      id,
      name: s.name ?? 'Home',
      x: s.x ?? 0,
      y: s.y ?? 0,
      width,
      height: s.hug ? 'hug' : height,
      screen: s.screen ?? 'mobile',
      ...(s.expectedSize ? { expectedSize: s.expectedSize } : {}),
      children,
    };
  });
  const doc = { schemaVersion: SCHEMA_VERSION, id: 'Docu0001', rev: 1, ...(tokens ? { tokens } : {}), pages: [{ id: 'Page0001', name: 'Page 1', children: boards }] };
  return { doc: doc as unknown as ResolvedDocument, boards: boards.map((b) => b.id), measures };
}

/** All checkBoard findings (all levels and rules). */
const runAll = (spec: BoardSpec | BoardSpec[], which = 0): Finding[] => {
  const { doc, boards, measures } = docOf(Array.isArray(spec) ? spec : [spec]);
  return checkBoard({ doc, boardId: boards[which]!, measure: measures.get(boards[which]!)! });
};
/**
 * G1 rules: structural (story 4), typography/spacing (story 5), content/sections (story 6). G0 rule fixtures are deliberately synthetic (absolute
 * bars, rects without paint, free names, free font sizes/padding), so `run` filters them out; G1 fixtures use `runAll`.
 */
const G1_FILTERED = new Set(['LC-13', 'LC-14', 'LC-15', 'LC-16', 'LC-21', 'LC-22', 'LC-03', 'LC-06', 'LC-07', 'LC-08', 'LC-09', 'LC-10', 'LC-17', 'LC-19', 'LC-34', 'LC-35']);
const run = (spec: BoardSpec | BoardSpec[], which = 0): Finding[] => runAll(spec, which).filter((f) => !G1_FILTERED.has(f.rule));
const rules = (f: Finding[]) => f.map((x) => x.rule);
const only = (f: Finding[], rule: string) => f.filter((x) => x.rule === rule);
/** A clean 390×844 mobile board + extra children. */
const clean = (children: BoardSpec['children'], extra: Partial<BoardSpec> = {}): BoardSpec => ({ children, ...extra });

describe('@lakar/check', () => {
  it('exports the package name', () => {
    expect(PACKAGE).toBe('@lakar/check');
  });
});

describe('grid frame (v4): children are treated as flow, no crash', () => {
  const card = (name: string, r: R, kids: Loose[] = []) => frame(name, r, kids, { layout: 'column', padding: 12, radius: 12, fills: [{ type: 'solid', color: '#F2F4F7' }] });
  const gridSpec = () => {
    const a = card('Card A', [16, 16, 173, 80], [text('One', [28, 28, 149, 20], { color: '#101828' })]);
    const b = card('Card B', [201, 16, 173, 80], [text('Two', [213, 28, 149, 20], { color: '#101828' })]);
    const c = card('Wide card', [16, 108, 358, 80], [text('Three', [28, 120, 334, 20], { color: '#101828' })]);
    c.gridColumn = { span: 2 };
    const g = frame('Card grid', [0, 0, 390, 204], [a, b, c, rect('Overlay / Badge', [360, 0, 24, 24], { position: 'absolute', x: 360, y: 0 })], {
      layout: 'grid',
      gridTemplateColumns: [{ fr: 1 }, { fr: 1 }],
      gridTemplateRows: [80, 'auto'],
      columnGap: 12,
      rowGap: 12,
      padding: 16,
    });
    return clean([g]);
  };

  it('clean grid: no findings (including the row/column-specific rules)', () => {
    expect(run(gridSpec())).toEqual([]);
  });

  it('a grid child overflowing its parent is still reported (counted as flow)', () => {
    const t = text('A very long title that overflows', [16, 16, 420, 20], { color: '#101828' });
    const g = frame('Grid', [0, 0, 390, 52], [t], { layout: 'grid', gridTemplateColumns: [{ fr: 1 }], padding: 16, clip: true });
    let f: Finding[] = [];
    expect(() => (f = run(clean([g])))).not.toThrow();
    expect(rules(f)).toContain('LC-02a');
  });
});

describe('LC-01a emoji', () => {
  it.each(['Hello 👋', '✅ Paid', '⭐ 4,9', '❤️', '1️⃣ Pick', '🇮🇩', '👩‍💻', '👋🏽', '▶️ Play', '#️⃣', '1️'])('positive %s', (s) => {
    expect(emojiIn(s).length).toBeGreaterThan(0);
    expect(rules(run(clean([text(s, [0, 0, 100, 20])])))).toContain('LC-01a');
  });

  it.each(['© 2026 Coffee', 'Brand®', 'Coffee™', '©️', '#1 in Jakarta', 'Step 3*', 'Rp 25.000', '❤', '★', '✔'])('negative %s', (s) => {
    expect(emojiIn(s)).toEqual([]);
    expect(only(run(clean([text(s, [0, 0, 100, 20])])), 'LC-01a')).toEqual([]);
  });

  it('grapheme: ZWJ, flags, skin tone, keycap without VS16', () => {
    expect(isEmojiGrapheme('👨‍👩‍👧')).toBe(true);
    expect(isEmojiGrapheme('🇮🇩')).toBe(true);
    expect(isEmojiGrapheme('3⃣')).toBe(true);
    expect(isEmojiGrapheme('a')).toBe(false);
    expect(isEmojiGrapheme('®️')).toBe(false);
  });

  it('detail names the emoji, code point, and content; one finding per node', () => {
    const f = only(run(clean([text('Hello 👋 👋 🎉', [0, 0, 100, 20], { name: 'Greeting' })])), 'LC-01a');
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ level: 'error', nodeName: 'Greeting', expected: 'remove the emoji; use an icon node for icons (icon_search)' });
    expect(f[0]!.detail).toBe('emoji "👋" U+1F44B, "🎉" U+1F389 in "Hello 👋 👋 🎉"');
  });
});

describe('LC-01b glyph as icon', () => {
  it.each(['★★★★★', '☆ 4,9', '  ✓ Free shipping', '• Milk coffee', '→', '▶ Play', '▶︎ Play'])('positive %j', (s) => {
    expect(leadingIconGlyph(s)).toBeDefined();
    const f = run(clean([text(s, [0, 0, 100, 20])]));
    expect(rules(f)).toEqual(['LC-01b']);
  });

  it.each(['See all →', 'Jakarta → Bandung', 'Up 12% ↑', '4,9 ★', '▶️ Play'])('negative %j', (s) => {
    expect(only(run(clean([text(s, [0, 0, 100, 20])])), 'LC-01b')).toEqual([]);
  });

  it('expected suggests a lucide icon', () => {
    const [f] = run(clean([text('★★★★★', [0, 0, 100, 20], { name: 'Rating' })]));
    expect(f!.detail).toBe('glyph "★" U+2605 used as an icon in "★★★★★"');
    expect(f!.expected).toContain('lucide star');
  });
});

describe('glyphScan → allowGlyphs', () => {
  it('emoji + icon glyphs are allowed; ©, a mid-text →, and glyphs that also appear outside findings are not', () => {
    const { doc, boards } = docOf([
      clean([
        text('Hello 👋🏽', [0, 0, 1, 1]),
        text('→ ←', [0, 0, 1, 1]),
        text('▶ Play ↓', [0, 0, 1, 1]),
        text('© 2026', [0, 0, 1, 1]),
        text('See →', [0, 0, 1, 1]),
        text('©️', [0, 0, 1, 1]),
      ]),
    ]);
    const { findings, allowGlyphs } = glyphScan(doc.pages[0]!.children.find((b) => b.id === boards[0])! as ResolvedBoardNode);
    expect(rules(findings)).toEqual(['LC-01a', 'LC-01b', 'LC-01b']);
    // → also appears in "Lihat →" (not a finding) → not allowed, still FONT_MISSING at measure time.
    expect(allowGlyphs).toEqual([0x2190, 0x25b6, 0x1f3fd, 0x1f44b]);
  });

  it('a finding glyph also used outside findings on the same board is not allowed', () => {
    const scan = (...contents: string[]) => {
      const { doc, boards } = docOf([clean(contents.map((c) => text(c, [0, 0, 1, 1])))]);
      return glyphScan(doc.pages[0]!.children.find((b) => b.id === boards[0])! as ResolvedBoardNode);
    };
    // ❤️ (emoji) + "Suka ❤" (no VS16, not a finding): U+2764 must still be FONT_MISSING.
    const heart = scan('❤️ Favorite', 'Love ❤');
    expect(rules(heart.findings)).toEqual(['LC-01a']);
    expect(heart.allowGlyphs).toEqual([0xfe0f]);
    // VS16 from the emoji does not free "©️".
    expect(scan('▶️ Play', '©️ 2026').allowGlyphs).toEqual([0x25b6]);
    // "4,9 ★" is not measured along because "★★★★★" is on the same board.
    expect(scan('★★★★★', '4,9 ★').allowGlyphs).toEqual([]);
    expect(scan('★★★★★', '☆ 4,9').allowGlyphs).toEqual([0x2605, 0x2606]);
  });
});

describe('LC-02a clipped', () => {
  it('a 260 child in a 200 clip frame → 60 out on the right; 0.4 px → passes', () => {
    const child = rect('Wide', [10, 100, 260, 20]);
    const f = run(clean([frame('Card', [10, 100, 200, 40], [child], { clip: true })]));
    expect(rules(f)).toEqual(['LC-02a']);
    expect(f[0]).toMatchObject({ nodeId: child.id });
    expect(f[0]!.detail).toMatch(/^sticks out of clip Card \(\w+\) 60px on the right/);
    const ok = run(clean([frame('Card', [10, 100, 200, 40], [rect('Fits', [10, 100, 200.4, 20])], { clip: true })]));
    expect(ok).toEqual([]);
  });

  it('a board always clips; zero-area nodes are skipped', () => {
    expect(rules(run(clean([rect('Outside', [300, 0, 120, 10])])))).toEqual(['LC-02a']);
    expect(run(clean([rect('Line', [300, 0, 120, 0])]))).toEqual([]);
  });

  it('only the outermost node; descendants are still tested against deeper clips', () => {
    const inner = rect('Inner', [400, 0, 10, 10]);
    const deep = rect('Inner clip', [300, 50, 200, 10]);
    const wrap = frame('Wrap', [300, 0, 200, 100], [inner, frame('Clip', [300, 40, 50, 20], [deep], { clip: true })]);
    const f = run(clean([wrap]));
    expect(f.map((x) => x.nodeName)).toEqual(['Wrap', 'Inner clip']);
  });

  it('Crop: first 2 exempt, 3rd → "max 2"; Scroll exempts only the vertical axis; rotation exempt', () => {
    const crop = (i: number) => frame(`Crop / ${i}`, [0, i * 50, 100, 40], [rect(`Fill ${i}`, [-20, i * 50 - 20, 200, 100])], { clip: true });
    const f = run(clean([crop(1), crop(2), crop(3)]));
    expect(f.map((x) => x.nodeName)).toEqual(['Fill 3']);
    expect(f[0]!.detail).toContain('max 2');

    const scrollV = run(clean([frame('Scroll / Content', [0, 100, 390, 300], [rect('Long', [0, -100, 390, 900])], { clip: true, scrollY: 200 })]));
    expect(rules(scrollV)).toEqual(['LC-12']);
    const scrollH = run(clean([frame('Scroll / Content', [0, 100, 390, 300], [rect('Wide', [0, 100, 500, 10])], { clip: true })]));
    expect(rules(scrollH)).toEqual(['LC-02a']);

    const rotated = run(clean([frame('Tilted', [100, 100, 100, 100], [rect('Fill', [50, 50, 200, 200])], { clip: true, rotation: 12 })]));
    expect(rotated).toEqual([]);
  });
});

describe('LC-05 text < 12', () => {
  it.each([
    [11, 1],
    [11.5, 1],
    [12, 0],
  ])('size %d → %d findings', (size, n) => {
    const f = run(clean([text('Caption', [0, 0, 100, 20], { size })]));
    expect(only(f, 'LC-05')).toHaveLength(n);
    if (n) expect(f[0]).toMatchObject({ detail: `size ${size}px`, expected: '≥ 12' });
  });

  it('empty content / spaces are skipped', () => {
    expect(run(clean([text('  ', [0, 0, 10, 10], { size: 8 })]))).toEqual([]);
  });
});

describe('LC-12 board', () => {
  it('mobile 390×800 → size warning (not a gate)', () => {
    const f = run({ children: [], height: 800, name: 'Home · mobile' });
    expect(f).toEqual([
      {
        level: 'warning',
        rule: 'LC-12',
        nodeId: expect.any(String),
        nodeName: 'Home · mobile',
        detail: 'size 390×800',
        expected: 'width 390, height ≥ 844 (longer content: one long board)',
        // spec-check-autofix: size suggestion (additive).
        suggestions: [{ label: 'Resize to 390×844', ops: [{ op: 'update', id: f[0]!.nodeId, patch: { height: 844 } }] }],
      },
    ]);
    expect(summarizeFindings(f)).toEqual({ error: 0, warning: 1, gate: 0, info: 0 });
  });

  it('app 1440×900 and ×1024 pass; 1440×800 does not; landing height is free; expectedSize wins', () => {
    expect(run({ children: [], screen: 'app', width: 1440, height: 900 })).toEqual([]);
    expect(run({ children: [], screen: 'app', width: 1440, height: 1024 })).toEqual([]);
    expect(run({ children: [], screen: 'app', width: 1440, height: 800 })[0]!.expected).toBe('1440×900 or 1440×1024');
    expect(run({ children: [], screen: 'landing', width: 1440, height: 5123 })).toEqual([]);
    expect(run({ children: [], screen: 'landing', width: 1280, height: 900 })[0]!.expected).toBe('width 1440 (any height)');
    expect(run({ children: [], screen: 'app', width: 400, height: 300, expectedSize: { width: 400, height: 300 } })).toEqual([]);
  });

  const solidFill = { fills: [{ type: 'solid', color: '#FFFFFF' }] };
  const long = (H: number, lastBottom: number, extra: Loose[] = []) => ({
    height: H,
    children: [
      frame('Content', [0, 0, 390, lastBottom], [rect('Top', [16, 0, 358, lastBottom - 200], solidFill), rect('End', [16, lastBottom - 190, 358, 190], solidFill)]),
      ...extra,
    ],
  });
  const tabAt = (H: number) => frame('Overlay / Tab bar', [0, H - 98, 390, 64], [], { position: 'absolute', layout: 'row', ...solidFill });

  it('long mobile 390×1320 with a tab bar at H−98, content fits → no size finding; other width or < 844 → finding', () => {
    expect(run(long(1320, 1222 - 24, [tabAt(1320)]))).toEqual([]);
    expect(run(long(1177, 1177 - 24))).toEqual([]);
    expect(run({ children: [], width: 500, height: 1320 })[0]!.detail).toBe('size 500×1320');
    expect(run({ children: [], height: 700 })[0]!.expected).toContain('height ≥ 844');
  });

  it('long mobile not fitting: content ends 200 px above the zone → warning "fitting height = N"', () => {
    const f = only(run(long(1320, 1222 - 200, [tabAt(1320)])), 'LC-12');
    expect(f).toHaveLength(1);
    expect(f[0]!.detail).toBe('height 1320, content ends 200 px above the bottom zone: fitting height = 1144');
    expect(summarizeFindings(f).gate).toBe(0);
    // Without a zone: measured to the bottom edge of the board.
    expect(only(run(long(1320, 1000)), 'LC-12')[0]!.detail).toBe('height 1320, content ends 320 px above the bottom edge: fitting height = 1024');
    // An 844 board is not judged for fitting height.
    expect(run(long(844, 600))).toEqual([]);
    // Without a zone, with a Home indicator: content ends 24 above the home indicator → fits (no finding).
    const home = rect('Home indicator', [0, 1320 - 34, 390, 34], { position: 'absolute' });
    expect(only(run(long(1320, 1320 - 34 - 24, [home])), 'LC-12')).toEqual([]);
    const home2 = rect('Home indicator', [0, 1320 - 34, 390, 34], { position: 'absolute' });
    expect(only(run(long(1320, 1000, [home2])), 'LC-12')[0]!.detail).toBe('height 1320, content ends 286 px above the Home indicator: fitting height = 1058');
  });

  it('old pattern: Scroll / with scrollY > 0 → warning for the outdated two-board pattern', () => {
    const s = frame('Scroll / Content', [0, 0, 390, 844], [rect('Fill', [0, -300, 390, 1100])], { clip: true, scrollY: 300 });
    const f = only(run(clean([s])), 'LC-12');
    expect(f[0]!.detail).toBe('old two-board pattern (Scroll / Content scrollY 300)');
    expect(f[0]!.expected).toContain('one long 390 × H board');
    expect(only(run(clean([frame('Scroll / Content', [0, 0, 390, 844], [], { clip: true })])), 'LC-12')).toEqual([]);
  });

  // spec-board-height-fit: landing board height = bottom of content (landing-kopi-lereng incident: board 4074, content 4050).
  const section = (name: string, y: number, h: number) => frame(name, [0, y, 1440, h], [], solidFill);
  const landing = (H: number, kids: Loose[], name = 'Coffee / Home · landing · Clear') => ({ name, screen: 'landing' as const, width: 1440, height: H, children: kids });
  const pageOf = (end: number, extra: Loose = {}, pad = 0) => frame('Page', [0, 0, 1440, end + pad], [section('Section / Hero', 0, 900), section('Footer', 900, end - 900)], { width: 'fill', ...extra });

  it('landing: content ends 24 px above the bottom edge → warning "fitting height = N" with update', () => {
    const f = only(run(landing(4074, [pageOf(4050)])), 'LC-12');
    expect(f).toEqual([
      {
        level: 'warning',
        rule: 'LC-12',
        nodeId: expect.any(String),
        nodeName: 'Coffee / Home · landing · Clear',
        detail: 'height 4074, content ends 24 px above the bottom edge: fitting height = 4050',
        expected: 'height 4050 = bottom of the last section (slack ≤ 8 px; wrapper bottom padding counts as content): update(board, {height:4050})',
        // spec-check-autofix: safe fitting-height fix (additive).
        fix: { label: 'Fit height to 4050', ops: [{ op: 'update', id: f[0]!.nodeId, patch: { height: 4050 } }] },
      },
    ]);
    expect(summarizeFindings(f).gate).toBe(0);
  });

  it('landing: fits, slack ≤ 8 px, [WIP] , empty, or expectedSize → no height finding', () => {
    expect(run(landing(4050, [pageOf(4050)]))).toEqual([]);
    expect(run(landing(4058, [pageOf(4050)]))).toEqual([]);
    expect(only(run(landing(4059, [pageOf(4050)])), 'LC-12')).toHaveLength(1);
    expect(run(landing(2000, [pageOf(1400)], '[WIP] Coffee / Home · landing · Clear'))).toEqual([]);
    expect(run(landing(2000, []))).toEqual([]);
    expect(run({ ...landing(2000, [pageOf(1400)]), expectedSize: { width: 1440, height: 2000 } })).toEqual([]);
  });

  it('landing: wrapper bottom padding = content (not empty space); a board-height wrapper is judged by its children + padding', () => {
    // A hug wrapper with 40 bottom padding: wrapper bottom = content bottom.
    expect(run(landing(4090, [pageOf(4050, { padding: [0, 0, 40, 0] }, 40)]))).toEqual([]);
    // A height:'fill' wrapper as tall as the board, 40 bottom padding: content ends at 4050 + 40.
    const fill = frame('Page', [0, 0, 1440, 5000], [section('Section / Hero', 0, 900), section('Footer', 900, 3150)], { width: 'fill', height: 'fill', padding: [0, 0, 40, 0] });
    expect(only(run(landing(5000, [fill])), 'LC-12')[0]!.detail).toBe('height 5000, content ends 910 px above the bottom edge: fitting height = 4090');
    const pas = frame('Page', [0, 0, 1440, 4090], [section('Section / Hero', 0, 900), section('Footer', 900, 3150)], { width: 'fill', height: 'fill', padding: [0, 0, 40, 0] });
    expect(run(landing(4090, [pas]))).toEqual([]);
    // A numeric-height frame as tall as the board = a whole section (1440×900 hero on a 900 board), no finding.
    const hero = frame('Section / Hero', [0, 0, 1440, 900], [rect('Fill', [80, 96, 1280, 400], solidFill)], { width: 'fill', height: 900, padding: [96, 80], ...solidFill });
    expect(only(run(landing(900, [hero])), 'LC-12')).toEqual([]);
    // A fill wrapper with centered content (justify center / align-center row): the gap is split → counted as content, no finding.
    const kids = () => [section('Section / Hero', 400, 900), section('Footer', 1300, 3150)];
    expect(only(run(landing(5000, [frame('Page', [0, 0, 1440, 5000], kids(), { width: 'fill', height: 'fill', justify: 'center' })])), 'LC-12')).toEqual([]);
    expect(only(run(landing(5000, [frame('Page', [0, 0, 1440, 5000], kids(), { layout: 'row', width: 'fill', height: 'fill', align: 'center' })])), 'LC-12')).toEqual([]);
    // A fixed-height last section touching the bottom edge (deliberate footer bottom space) = content, no finding.
    const footer = frame('Footer', [0, 900, 1440, 400], [rect('Fill', [80, 964, 1280, 120], solidFill)], { height: 400, ...solidFill });
    expect(run(landing(1300, [frame('Page', [0, 0, 1440, 1300], [section('Section / Hero', 0, 900), footer], { width: 'fill' })]))).toEqual([]);
    // An absolute overlay below the content is not counted as content.
    const ov = frame('Overlay / Cookie', [0, 3990, 1440, 84], [], { position: 'absolute', ...solidFill });
    expect(only(run(landing(4074, [pageOf(4050), ov])), 'LC-12')[0]!.detail).toContain('fitting height = 4050');
  });

  it('collision with another board on the page → detail name+ID, expected place(w,h)', () => {
    const f = run([{ children: [], name: 'A', id: 'Aaaaaaaa' }, { children: [], name: 'B', x: 200 }], 1);
    expect(f[0]!.detail).toBe('collides with board A (Aaaaaaaa)');
    expect(f[0]!.expected).toContain('place(390, 844)');
    expect(run([{ children: [], name: 'A' }, { children: [], name: 'B', x: 390 }], 1)).toEqual([]);
  });

  // spec-board-hug-height: a `height:'hug'` board = content height by definition.
  it("landing height:'hug' with empty space below the content (measured height > content bottom) → no fitting-height sub-check", () => {
    expect(only(run({ ...landing(4074, [pageOf(4050)]), hug: true }), 'LC-12')).toEqual([]);
    // The same fixed board is still reported (AD-4: old behavior unchanged).
    expect(only(run(landing(4074, [pageOf(4050)])), 'LC-12')).toHaveLength(1);
  });

  it("long mobile height:'hug' → no fitting-height sub-check; wrong width and height < minimum are still reported", () => {
    expect(only(run({ ...long(1320, 1000), hug: true }), 'LC-12')).toEqual([]);
    expect(only(run({ children: [], width: 500, height: 1320, hug: true }), 'LC-12')[0]!.detail).toBe('size 500×1320');
    expect(only(run({ children: [], height: 600, hug: true }), 'LC-12')[0]!.expected).toContain('height ≥ 844');
  });

  it('spec-fast-first-paint: other phone widths and hug app/landing boards of free size are valid; a narrow phone still has a minimum height', () => {
    for (const width of [320, 360, 412, 430, 480]) expect(only(run({ children: [], width, height: 800, hug: true }), 'LC-12'), String(width)).toEqual([]);
    expect(only(run({ children: [], width: 360, height: 500 }), 'LC-12')[0]!.expected).toContain('height ≥ 560');
    expect(only(run({ children: [], screen: 'app', width: 768, height: 2200, hug: true }), 'LC-12')).toEqual([]);
    expect(only(run({ children: [], screen: 'landing', width: 768, height: 2200, hug: true }), 'LC-12')).toEqual([]);
    // A fixed height without expectedSize is still judged with the default size.
    expect(only(run({ children: [], screen: 'app', width: 768, height: 1024 }), 'LC-12')[0]!.detail).toBe('size 768×1024');
  });

  it('expectedSize on a hug board is judged with the measured height', () => {
    expect(run({ children: [], screen: 'app', width: 400, height: 300, hug: true, expectedSize: { width: 400, height: 300 } })).toEqual([]);
    expect(only(run({ children: [], screen: 'app', width: 400, height: 280, hug: true, expectedSize: { width: 400, height: 300 } }), 'LC-12')[0]!.detail).toBe('size 400×280');
  });

  it('hug board collision: measured height (own measure, `heights` for other boards); no size = 0', () => {
    const specs: BoardSpec[] = [
      { children: [], name: 'Landing', id: 'Hugboar1', screen: 'landing', width: 1440, height: 3000, hug: true },
      { children: [], name: 'Below', id: 'Belowbr1', screen: 'landing', width: 1440, height: 900, y: 2000 },
    ];
    const { doc, measures } = docOf(specs);
    // The hug board being judged: height = measure (3000) → hits the board at y 2000; expected place(w,'hug').
    const own = only(checkBoard({ doc, boardId: 'Hugboar1', measure: measures.get('Hugboar1')! }), 'LC-12');
    expect(own[0]!.detail).toBe('collides with board Below (Belowbr1)');
    expect(own[0]!.expected).toContain("place(1440, 'hug')");
    // Other board: hug height from `heights`; no entry = 0 (no collision).
    const other = (heights?: Map<string, number>) => only(checkBoard({ doc, boardId: 'Belowbr1', measure: measures.get('Belowbr1')!, heights }), 'LC-12');
    expect(other(new Map([['Hugboar1', 3000]]))[0]!.detail).toBe('collides with board Landing (Hugboar1)');
    expect(other(new Map([['Hugboar1', 1800]]))).toEqual([]);
    expect(other()).toEqual([]);
  });
});

describe('LC-20 content covered by the bottom bar', () => {
  const tab = () => rect('Overlay / Tab bar', [0, 780, 390, 64], { position: 'absolute' });

  it('largest flow wrapper, last child fully visible past y(O)−8 → finding on the wrapper', () => {
    const last = rect('Last card', [0, 600, 390, 180]);
    const wrap = frame('Content', [0, 0, 390, 780], [rect('Card', [0, 0, 390, 600]), last]);
    const f = run(clean([wrap, tab()]));
    expect(rules(f)).toEqual(['LC-20']);
    expect(f[0]).toMatchObject({ nodeId: wrap.id, nodeName: 'Content' });
    expect(f[0]!.detail).toBe(`last content Last card (${last.id}) ends at y 780, Overlay / Tab bar (${f[0]!.detail.match(/Tab bar \((\w+)\)/)![1]}) starts at y 780`);
    expect(f[0]!.expected).toBe('end ≤ 772 (y Overlay / Tab bar − 8); add bottom padding on Content');
  });

  it('ending exactly at y(O)−8 passes; a small bar / one far from the bottom is not a bottom bar', () => {
    expect(run(clean([frame('Content', [0, 0, 390, 772], [rect('A', [0, 0, 390, 772])]), tab()]))).toEqual([]);
    const badge = rect('Overlay / Badge', [300, 780, 60, 64], { position: 'absolute' });
    expect(run(clean([frame('Content', [0, 0, 390, 800], [rect('A', [0, 0, 390, 800])]), badge]))).toEqual([]);
  });

  it('Scroll: the start position (clipped, scrollY 0) is not evaluated; the end position (scrollY > 0) is', () => {
    const scroll = (scrollY: number, lastY: number) =>
      frame('Scroll / Content', [0, 0, 390, 844], [rect('Top', [0, lastY - 600, 390, 600]), rect('End', [0, lastY, 390, 200])], { clip: true, ...(scrollY ? { scrollY } : {}) });
    expect(run(clean([scroll(0, 700), tab()]))).toEqual([]);
    const f = run(clean([scroll(300, 600), tab()]));
    expect(rules(f)).toEqual(['LC-20', 'LC-12']);
    expect(f[0]!.nodeName).toBe('Scroll / Content');
  });

  it('a hug wrapper running past the board (start position, clipped by the board) → not evaluated', () => {
    const wrap = frame('Content', [0, 0, 390, 1200], [rect('Card', [0, 0, 390, 600]), rect('End', [0, 600, 390, 600])]);
    expect(only(run(clean([wrap, tab()])), 'LC-20')).toEqual([]);
  });

  it('wrapper without clip: a child past the wrapper bottom stays visible → evaluated; clip wrapper → clipped, not evaluated', () => {
    const kids = () => [rect('Card', [0, 0, 390, 590]), rect('End', [0, 590, 390, 200])];
    const f = run(clean([frame('Content', [0, 0, 390, 700], kids()), tab()]));
    expect(rules(f)).toEqual(['LC-20']);
    expect(f[0]!.nodeName).toBe('Content');
    expect(only(run(clean([frame('Content', [0, 0, 390, 700], kids(), { clip: true }), tab()])), 'LC-20')).toEqual([]);
  });

  it('without a frame → the board is the wrapper; absolute children and the Status bar are ignored', () => {
    const f = run(clean([rect('Status bar', [0, 0, 390, 44]), rect('Fill', [0, 44, 390, 760]), tab()]));
    expect(f.map((x) => [x.rule, x.nodeName])).toEqual([['LC-20', 'Home']]);
  });
});

describe('LC-20 structural bottom zone', () => {
  const solid = { fills: [{ type: 'solid', color: '#FFFFFF' }] };
  const abs = (name: string, r: R, extra: Loose = {}) => frame(name, r, [], { position: 'absolute', layout: 'row', ...solid, ...extra });
  const scroll = (kids: Loose[]) => frame('Scroll / Content', [0, 0, 390, 844], kids, { clip: true });
  const lc20 = (f: Finding[]) => only(f, 'LC-20');
  const C7 = /rubrik|juri|skor|golden/i;

  it('(a) card cut by an absolute action bar → one finding on the card (outermost unit only)', () => {
    const cardNode = frame('Card / Review', [16, 662, 358, 98], [text('Review body', [32, 678, 300, 20]), rect('Avatar', [32, 702, 40, 40], solid)], solid);
    const bar = abs('Action bar', [0, 738, 390, 106]);
    const f = run(clean([scroll([rect('Top', [0, 0, 390, 662]), cardNode, rect('Below', [0, 770, 390, 400])]), bar]));
    expect(f.map((x) => [x.rule, x.nodeId])).toEqual([['LC-20', cardNode.id]]);
    expect(f[0]!.detail).toBe(`card cut by the bottom zone: visible y 662–738, covered by "Action bar" (${bar.id}) from y 738`);
    expect(f[0]!.expected).toBe('fully above y 730 (zone − 8) or fully below the zone: move/tighten the content above, or end the first screen before this card');
    expect(`${f[0]!.detail} ${f[0]!.expected}`).not.toMatch(C7);
  });

  it('(a′) an absolute element before the content (z-order) or without fill is not a zone', () => {
    const kids = () => [rect('Top', [0, 0, 390, 662]), rect('Card', [16, 662, 358, 98], solid), rect('Below', [0, 770, 390, 400])];
    expect(lc20(run(clean([abs('Action bar', [0, 738, 390, 106]), scroll(kids())])))).toEqual([]);
    expect(lc20(run(clean([scroll(kids()), abs('Action bar', [0, 738, 390, 106], { fills: [] })])))).toEqual([]);
    expect(lc20(run(clean([scroll(kids()), abs('Action bar', [0, 738, 390, 106], { fills: undefined, backdropBlur: 20 })])))).toHaveLength(1);
    // Flow (non-absolute) children are never zone members; width < 50% is not either.
    expect(lc20(run(clean([scroll(kids()), frame('Action bar', [0, 738, 390, 106], [], solid)])))).toEqual([]);
    expect(lc20(run(clean([scroll(kids()), abs('FAB', [300, 738, 80, 80])])))).toEqual([]);
  });

  it('(b) orphan section title above mini player + tab bar → one finding on the title; section cards are not split', () => {
    const titleNode = text('New episode', [16, 650, 200, 22], { size: 22, name: 'Title' });
    const item = (y: number) => frame(`Item ${y}`, [16, y, 358, 100], [text('Eps. 1', [32, y + 16, 200, 20])], solid);
    const section = frame('Section / New episode', [0, 650, 390, 400], [titleNode, frame('List', [0, 686, 390, 364], [item(686), item(794)])], { gap: 14 });
    const f = run(clean([scroll([rect('Top', [0, 0, 390, 634]), section]), abs('Mini player', [8, 690, 374, 56]), abs('Tab bar', [0, 746, 390, 64])]));
    expect(f.map((x) => [x.rule, x.nodeId])).toEqual([['LC-20', titleNode.id]]);
    expect(f[0]!.detail).toBe(`section title "New episode" in Section / New episode (${section.id}) is visible, its content is covered by the bottom zone "Mini player" + "Tab bar" from y 690`);
    expect(f[0]!.expected).toBe('show ≥ 24 px of content above y 690 or move the whole section below the zone (end the first screen cleanly)');
  });

  it('(b′) title not larger than the body, or body visible ≥ 24 px → not an orphan title', () => {
    const mk = (size: number, listY: number) =>
      run(
        clean([
          scroll([rect('Top', [0, 0, 390, 634]), frame('Section', [0, 650, 390, 400], [text('Title', [16, 650, 200, 22], { size }), frame('List', [0, listY, 390, 364], [text('Fill', [16, listY, 200, 20], { size: 14 })])])]),
          abs('Mini player', [8, 690, 374, 56]),
          abs('Tab bar', [0, 746, 390, 64]),
        ]),
      );
    const heading = (f: Finding[]) => lc20(f).filter((x) => x.detail.startsWith('section title'));
    // 14 px title = 14 px body: not a title; the clipped body text is still reported as a unit.
    expect(heading(mk(14, 686))).toEqual([]);
    expect(lc20(mk(14, 686)).map((x) => x.detail.split(':')[0])).toEqual(['text cut by the bottom zone']);
    expect(lc20(mk(22, 660))).toEqual([]);
  });

  it('(b″) a screen-height absolute background at the start of the board does not break the zone stack', () => {
    const titleNode = text('New episode', [16, 650, 200, 22], { size: 22, name: 'Title' });
    const section = frame('Section', [0, 650, 390, 400], [titleNode, frame('List', [0, 686, 390, 364], [frame('Item', [16, 686, 358, 100], [text('Eps. 1', [32, 702, 200, 20])], solid)])]);
    const f = run(clean([abs('Backdrop', [0, 0, 390, 844]), scroll([rect('Top', [0, 0, 390, 634]), section]), abs('Mini player', [8, 690, 374, 56]), abs('Tab bar', [0, 746, 390, 64])]));
    expect(f.map((x) => [x.rule, x.nodeId])).toEqual([['LC-20', titleNode.id]]);
  });

  it('main wrapper / Scroll with an image fill is not a unit; a card cut by the scroll clip right at the zone edge → "clipped"', () => {
    const img = { fills: [{ type: 'image', assetId: 'a'.repeat(64), fit: 'cover' }] };
    const s = frame('Scroll / Content', [0, 0, 390, 844], [rect('Top', [0, 0, 390, 700]), rect('Next', [0, 790, 390, 400])], { clip: true, ...img });
    expect(lc20(run(clean([s, abs('Tab bar', [0, 780, 390, 64])])))).toEqual([]);
    const cardNode = rect('Card', [16, 640, 358, 150], solid);
    const feed = frame('Scroll / Feed', [0, 0, 390, 780], [rect('Top', [0, 0, 390, 630]), cardNode], { clip: true });
    const f = lc20(run(clean([feed, abs('Tab bar', [0, 780, 390, 64])])));
    expect(f.map((x) => x.nodeId)).toEqual([cardNode.id]);
    expect(f[0]!.detail).toMatch(/^card cut by the bottom zone: visible y 640–780/);
  });

  it('(c) absolute filled tab bar, content ends ≥ 8 px above it → no finding', () => {
    expect(run(clean([frame('Content', [0, 0, 390, 772], [rect('Card', [16, 600, 358, 172], solid)]), abs('Tab bar', [0, 780, 390, 64])]))).toEqual([]);
  });

  it('(d) scrolling screen: last card fully visible ≤ Z − 8, the next one entirely below the zone → no finding', () => {
    const kids = [rect('Card 1', [16, 0, 358, 550], solid), rect('Card 2', [16, 560, 358, 210], solid), rect('Card 3', [16, 786, 358, 200], solid)];
    expect(run(clean([scroll(kids), abs('Tab bar', [0, 780, 390, 64])]))).toEqual([]);
  });

  it('(e)(f) desktop landing without a bottom element; flow-child footer at the bottom edge → no finding', () => {
    const landing = (kids: Loose[]) => run({ screen: 'landing', width: 1440, height: 3000, children: kids });
    expect(landing([frame('Hero', [0, 0, 1440, 800], [], solid), frame('Features', [0, 800, 1440, 2200], [], solid)])).toEqual([]);
    expect(landing([frame('Fill', [0, 0, 1440, 2600], [rect('Block', [0, 2400, 1440, 200], solid)]), frame('Footer', [0, 2600, 1440, 400], [text('© Coffee', [80, 2700, 200, 20])], solid)])).toEqual([]);
  });

  it('a Crop is judged as one unit (its content is skipped)', () => {
    const img = { fills: [{ type: 'image', assetId: 'a'.repeat(64), fit: 'cover' }] };
    const crop = frame('Crop / Photo', [16, 700, 358, 100], [rect('Photo', [0, 650, 400, 300], img)], { clip: true });
    const f = lc20(run(clean([scroll([rect('Top', [0, 0, 390, 700]), crop, rect('Next', [0, 800, 390, 400])]), abs('Tab bar', [0, 780, 390, 64])])));
    expect(f.map((x) => x.nodeId)).toEqual([crop.id]);
    expect(f[0]!.detail).toMatch(/^image cut by the bottom zone: visible y 700–780/);
  });

  it('a partly stroked row is judged by its content; a text sliver without ink is not reported', () => {
    const line = { stroke: { color: '#E5E5E5', width: 1, align: 'inside', sides: ['bottom'] } };
    const row = (y: number) => frame(`Row ${y}`, [16, y, 358, 66], [text('Name', [32, y + 12, 200, 20], { size: 14 })], { layout: 'row', ...line });
    // Row 670–736 (content 682–702) is whole; row 736–802 has only 2 empty px above the zone.
    expect(lc20(run(clean([scroll([rect('Top', [0, 0, 390, 670]), row(670), row(736), row(802)]), abs('Bar', [0, 738, 390, 106])])))).toEqual([]);
    const cutRow = row(700);
    const f = lc20(run(clean([scroll([rect('Top', [0, 0, 390, 700]), cutRow, row(766), row(832)]), abs('Bar', [0, 738, 390, 106])])));
    expect(f.map((x) => x.nodeId)).toEqual([cutRow.id]);
    expect(f[0]!.detail).toMatch(/^row /);
    const sliver = text('Title', [16, 736, 200, 28], { size: 20, lineHeight: 28 });
    expect(lc20(run(clean([scroll([rect('Top', [0, 0, 390, 736]), sliver, rect('Next', [0, 764, 390, 400])]), abs('Bar', [0, 738, 390, 106])])))).toEqual([]);
  });

  it('end position: bottom padding of a transparent wrapper is not counted as content', () => {
    const wrap = frame('Content', [0, 0, 390, 690], [rect('Card', [16, 0, 358, 666], solid)], { padding: [0, 0, 24, 0] });
    const s = frame('Scroll / Content', [0, 0, 390, 844], [wrap], { clip: true, scrollY: 400 });
    expect(lc20(run(clean([s, abs('Mini player', [8, 690, 374, 56]), abs('Tab bar', [0, 746, 390, 64])])))).toEqual([]);
  });

  // Floating tab bar (gap below it): filled cards 64 tall, gap 8, in a Scroll that clips to 844.
  const card = (y: number) => frame(`Card ${y}`, [16, y, 358, 64], [text(`Eps. ${y}`, [32, y + 20, 200, 20])], solid);
  const floatBar = () => abs('Tab bar', [20, 756, 350, 64]);

  it('(B1) floating tab bar: card visible in the gap below it and cut by the board edge → one finding on the card', () => {
    const peek = card(830);
    const f = lc20(run(clean([scroll([rect('Top', [0, 0, 390, 676]), card(676), frame('Gap', [0, 748, 390, 74], []), peek]), floatBar()])));
    expect(f.map((x) => x.nodeId)).toEqual([peek.id]);
    expect(f[0]!.detail).toBe(`card visible in the gap below the floating bottom zone "Tab bar" (${f[0]!.detail.match(/\((\w+)\)/)![1]}) (y 830–844), cut`);
    expect(f[0]!.expected).toBe('do not let content show in the gap below a floating bar: end the list before the zone, add a covering background to the bottom edge, or attach the bar to the bottom edge');
    expect(`${f[0]!.detail} ${f[0]!.expected}`).not.toMatch(C7);
  });

  it('(B1′) card partly behind the zone peeking into the gap → finding; card entirely whole in the gap → none', () => {
    const behind = rect('Card', [16, 790, 358, 40], solid);
    const f = lc20(run(clean([scroll([rect('Top', [0, 0, 390, 676]), card(676), frame('Gap', [0, 748, 390, 42], []), behind, frame('Tail', [0, 838, 390, 300], [])]), floatBar()])));
    expect(f.map((x) => x.nodeId)).toEqual([behind.id]);
    expect(f[0]!.detail).toMatch(/\(y 820–830\), partly behind the zone$/);
    const whole = rect('Card', [16, 824, 358, 16], solid);
    expect(lc20(run(clean([scroll([rect('Top', [0, 0, 390, 676]), card(676), frame('Gap', [0, 748, 390, 76], []), whole, frame('Tail', [0, 848, 390, 300], [])]), floatBar()])))).toEqual([]);
  });

  it('(B1″) gap covered by a filled node after the content (filled Home indicator) → no finding', () => {
    const peek = card(830);
    const hi = rect('Home indicator', [0, 820, 390, 24], solid);
    expect(lc20(run(clean([scroll([rect('Top', [0, 0, 390, 676]), card(676), frame('Gap', [0, 748, 390, 74], []), peek]), floatBar(), hi])))).toEqual([]);
  });

  it('(B2) clean floating tab bar: last content ≤ zone − 8, gap empty → no finding', () => {
    expect(lc20(run(clean([scroll([rect('Top', [0, 0, 390, 676]), card(676)]), floatBar()])))).toEqual([]);
    expect(lc20(run(clean([scroll([rect('Top', [0, 0, 390, 676]), card(676), frame('Gap', [0, 748, 390, 300], [])]), floatBar()])))).toEqual([]);
  });

  it('(B3) floating capsule with a 60 px gap (> 48) is still a zone; card cut at its edge → finding', () => {
    const cardNode = rect('Card', [16, 700, 358, 72], solid);
    const capsule = abs('Capsule', [16, 720, 358, 64]);
    const f = lc20(run(clean([scroll([rect('Top', [0, 0, 390, 700]), cardNode, frame('Next', [0, 780, 390, 400], [])]), capsule])));
    expect(f.map((x) => x.nodeId)).toEqual([cardNode.id]);
    expect(f[0]!.detail).toBe(`card cut by the bottom zone: visible y 700–720, covered by "Capsule" (${capsule.id}) from y 720`);
    // Too tall for a floating bar (> 120) or too far (> 96) → not a zone.
    expect(lc20(run(clean([scroll([rect('Top', [0, 0, 390, 600]), rect('Card', [16, 600, 358, 72], solid)]), abs('Panel', [16, 620, 358, 164])])))).toEqual([]);
    expect(lc20(run(clean([scroll([rect('Top', [0, 0, 390, 600]), rect('Card', [16, 600, 358, 72], solid)]), abs('Capsule', [16, 620, 358, 64])])))).toEqual([]);
  });

  it('(B4) filled capsule inside a transparent absolute wrapper = zone member', () => {
    const cardNode = rect('Card', [16, 700, 358, 72], solid);
    const capsule = frame('Capsule', [16, 756, 358, 64], [], { layout: 'row', ...solid });
    const wrap = frame('Below', [0, 740, 390, 104], [capsule], { position: 'absolute' });
    const f = lc20(run(clean([scroll([rect('Top', [0, 0, 390, 700]), cardNode, frame('Next', [0, 780, 390, 400], [])]), wrap])));
    expect(f.map((x) => x.nodeId)).toEqual([cardNode.id]);
    expect(f[0]!.detail).toBe(`card cut by the bottom zone: visible y 700–756, covered by "Capsule" (${capsule.id}) from y 756`);
    // A filled wrapper is itself an ordinary candidate; a flow (non-absolute) wrapper is not a wrapper.
    expect(lc20(run(clean([scroll([rect('Top', [0, 0, 390, 700]), cardNode, frame('Next', [0, 780, 390, 400], [])]), frame('Below', [0, 740, 390, 104], [frame('Capsule', [16, 756, 358, 64], [], solid)])])))).toEqual([]);
  });

  // Two stacked bars with an 8 gap between them (mini player y674–738, tab bar y746–810); a filled Home indicator covers the rest.
  const mini = (h = 64) => abs('Mini player', [8, 674, 374, h]);
  const tabs = () => abs('Tab bar', [0, 746, 390, 64]);
  const home = () => rect('Home indicator', [0, 810, 390, 34], solid);

  it('(L1) gap between bars: a card below both bars peeks through the gap → one finding on the card', () => {
    const cardNode = rect('Card', [16, 700, 358, 80], solid);
    const f = lc20(run(clean([scroll([rect('Top', [0, 0, 390, 666]), frame('Gap', [0, 666, 390, 34], []), cardNode, frame('Next', [0, 780, 390, 400], [])]), mini(), tabs(), home()])));
    expect(f.map((x) => x.nodeId)).toEqual([cardNode.id]);
    expect(f[0]!.detail).toBe('card visible in the gap between bottom zone bars "Mini player" and "Tab bar" (y 738–746), partly covered by a bar');
    expect(f[0]!.expected).toBe('do not let content peek through the gap between bars: close the gap (0), put a covering background behind both, or end the list before the zone');
    expect(`${f[0]!.detail} ${f[0]!.expected}`).not.toMatch(C7);
  });

  it('(L1′) both bars inside a transparent `Overlay /` wrapper → still one finding on the card', () => {
    const cardNode = rect('Card', [16, 700, 358, 80], solid);
    const wrap = frame('Overlay / Bottom', [0, 674, 390, 136], [mini(), tabs()], { position: 'absolute', layout: 'none' });
    const f = lc20(run(clean([scroll([rect('Top', [0, 0, 390, 666]), frame('Gap', [0, 666, 390, 34], []), cardNode, frame('Next', [0, 780, 390, 400], [])]), wrap, home()])));
    expect(f.map((x) => x.nodeId)).toEqual([cardNode.id]);
    expect(f[0]!.detail).toBe('card visible in the gap between bottom zone bars "Mini player" and "Tab bar" (y 738–746), partly covered by a bar');
  });

  it('(L2) clean gap between bars: content ends ≤ zone − 8, or the gap is covered by a background panel / zone member → no finding', () => {
    expect(lc20(run(clean([scroll([rect('Top', [0, 0, 390, 594]), rect('Card', [16, 594, 358, 64], solid)]), mini(), tabs(), home()])))).toEqual([]);
    const body = () => scroll([rect('Top', [0, 0, 390, 666]), frame('Gap', [0, 666, 390, 34], []), rect('Card', [16, 700, 358, 80], solid), frame('Next', [0, 780, 390, 400], [])]);
    expect(lc20(run(clean([body(), rect('Backdrop', [0, 674, 390, 170], { position: 'absolute', ...solid }), mini(), tabs(), home()])))).toEqual([]);
    expect(lc20(run(clean([body(), mini(), abs('Divider', [0, 736, 390, 12]), tabs(), home()])))).toEqual([]);
  });

  it('(L3) touching bars (gap 0) → the between-bars sub-check does not fire', () => {
    expect(lc20(run(clean([scroll([rect('Top', [0, 0, 390, 666]), frame('Gap', [0, 666, 390, 34], []), rect('Card', [16, 700, 358, 80], solid), frame('Next', [0, 780, 390, 400], [])]), mini(72), tabs(), home()])))).toEqual([]);
  });

  it('(L4) a whole unit inside the gap between bars → not reported', () => {
    expect(lc20(run(clean([scroll([rect('Top', [0, 0, 390, 666]), frame('Gap', [0, 666, 390, 73], []), rect('Line', [16, 739, 358, 6], solid), frame('Next', [0, 745, 390, 400], [])]), mini(), tabs(), home()])))).toEqual([]);
  });
});

describe('LC-20 long mobile board', () => {
  const solid = { fills: [{ type: 'solid', color: '#FFFFFF' }] };
  const H = 1320;
  const tab = () => frame('Overlay / Tab bar', [0, H - 98, 390, 64], [], { position: 'absolute', layout: 'row', ...solid });
  const home = () => rect('Home indicator', [128, H - 13, 134, 5], { position: 'absolute', ...solid });
  const body = (padBottom: number) => {
    const end = H - 98 - padBottom;
    return frame('Content', [0, 0, 390, end], [rect('Top', [16, 60, 358, end - 260], solid), frame('Last item', [16, end - 190, 358, 190], [text('Oil change', [32, end - 170, 200, 20])], solid)]);
  };

  it('positive: last item under the tab bar stuck to the bottom of the board', () => {
    const f = only(run({ height: H, children: [body(-40), tab(), home()] }), 'LC-20');
    expect(f).toHaveLength(1);
    expect(f[0]!.detail).toContain(`starts at y ${H - 98}`);
  });

  it('negative: enough bottom padding', () => {
    expect(run({ height: H, children: [body(24), tab(), home()] })).toEqual([]);
  });
});

describe('LC-31 mockup cut flat', () => {
  const solid = { fills: [{ type: 'solid', color: '#FFFFFF' }] };
  const card = (r: R) => frame('Dashboard', r, [text('Bookings tonight', [r[0] + 24, r[1] + 24, 300, 24])], { ...solid, radius: 16 });
  const landing = (kids: Loose[]) => run({ screen: 'landing', width: 1440, height: 2000, children: kids });

  it('positive: card in a Crop / flush with the hero bottom edge → gate error', () => {
    const k = card([680, 300, 680, 520]);
    const crop = frame('Crop / Dashboard', [680, 300, 680, 420], [k], { clip: true, layout: 'none' });
    const hero = frame('Hero', [0, 0, 1440, 720], [crop], { layout: 'row', ...solid });
    const f = only(landing([hero, frame('Features', [0, 720, 1440, 1280], [], solid)]), 'LC-31');
    expect(f.map((x) => [x.nodeId, x.level, x.detail])).toEqual([[k.id, 'error', 'cut flat 100px at the bottom edge of Hero']]);
    expect(f[0]!.expected).toBe('show it whole (bottom padding ≥ 64) or reduce the content');
    expect(summarizeFindings(f).gate).toBe(1);
  });

  it('positive: only the outermost card; Crop edge flush with the mobile board bottom edge', () => {
    const inner = frame('Row', [32, 760, 326, 60], [text('Fill', [40, 770, 100, 20])], solid);
    const k = frame('Card', [16, 700, 358, 200], [text('Title', [32, 716, 200, 20]), inner], solid);
    const crop = frame('Crop / Preview', [16, 700, 358, 144], [k], { clip: true, layout: 'none' });
    const f = only(run({ children: [frame('Content', [0, 0, 390, 844], [rect('Top', [0, 0, 390, 700]), crop])] }), 'LC-31');
    expect(f.map((x) => [x.nodeId, x.detail])).toEqual([[k.id, 'cut flat 56px at the bottom edge of Home']]);
  });

  it('negative: whole hero with bottom padding; feature card in a Crop / narrower than 90% of the board', () => {
    const k = card([680, 300, 680, 320]);
    const hero = frame('Hero', [0, 0, 1440, 720], [frame('Crop / Dashboard', [680, 300, 680, 356], [k], { clip: true, layout: 'none' })], solid);
    expect(only(landing([hero]), 'LC-31')).toEqual([]);
    const panel = frame('Panel', [120, 900, 400, 300], [text('Graphic', [140, 920, 100, 20])], solid);
    const fitur = frame('Feature card', [80, 800, 440, 300], [frame('Crop / Panel', [100, 880, 400, 220], [panel], { clip: true, layout: 'none' })], { ...solid, padding: [24, 20, 0, 20] });
    expect(only(landing([frame('Features', [0, 760, 1440, 400], [fitur], solid)]), 'LC-31')).toEqual([]);
  });

  it('negative: no text, transparent, in Scroll /, Overlay /, or rotated', () => {
    const mk = (k: Loose) => only(landing([frame('Hero', [0, 0, 1440, 720], [frame('Crop / Dashboard', [680, 300, 680, 420], [k], { clip: true, layout: 'none' })], solid)]), 'LC-31');
    expect(mk(frame('Photo', [680, 300, 680, 520], [], solid))).toEqual([]);
    expect(mk(frame('Dashboard', [680, 300, 680, 520], [text('A', [700, 320, 100, 20])]))).toEqual([]);
    expect(mk(frame('Overlay / Dashboard', [680, 300, 680, 520], [text('A', [700, 320, 100, 20])], solid))).toEqual([]);
    expect(mk(frame('Dashboard', [680, 300, 680, 520], [text('A', [700, 320, 100, 20])], { ...solid, rotation: -4 }))).toEqual([]);
    const s = frame('Scroll / Body', [0, 0, 390, 844], [frame('Card', [16, 700, 358, 200], [text('A', [32, 716, 100, 20])], solid)], { clip: true });
    expect(only(run(clean([s])), 'LC-31')).toEqual([]);
  });

  it('a card already reported by LC-02a (plain clip) is not reported again', () => {
    const k = card([680, 300, 680, 520]);
    const hero = frame('Hero', [0, 0, 1440, 720], [k], { ...solid, clip: true });
    const f = landing([hero]);
    expect(rules(f)).toContain('LC-02a');
    expect(only(f, 'LC-31')).toEqual([]);
  });
});

describe('LC-02c non-text overflowing the wrapper content box', () => {
  const card = { fills: [{ type: 'solid', color: '#FFFFFF' }], stroke: { color: '#E4E7EC', width: 1, align: 'inside' } };
  const app = (kids: Loose[]) => run({ screen: 'app', width: 1440, height: 900, children: kids });
  /** P8 polish-4 KPI card: `Batang mini` (7×8, gap 4) in the space-between `Nilai` row runs into the card right padding. */
  const kpi = (barsX = 811.5) => {
    const bars = frame('Mini bars', [barsX, 168, 80, 40], [0, 1, 2, 3, 4, 5, 6].map((i) => rect('Days', [barsX + 12 * i, 180, 8, 28], { fills: [{ type: 'solid', color: '#9DB4E6' }] })), { layout: 'row', gap: 4 });
    const figure = frame('Number', [688, 160, 107.5, 48], [text('186', [688, 160, 76.4, 48], { size: 40 }), text('trip', [770.4, 184, 25.1, 24], { size: 16 })], { layout: 'row', gap: 6 });
    const valueRow = frame('Value', [688, 160, 184, 48], [figure, bars], { layout: 'row', gap: 16, justify: 'space-between' });
    const k = frame('Card / Shipping', [664, 104, 232, 160], [text('Shipments this week', [688, 128, 184, 20]), valueRow], { padding: 24, gap: 12, ...card });
    return { bars, k };
  };

  it('positive: minimal P8 KPI card → gate error on Mini bars (right overflow 19.5, 4.5 left)', () => {
    const { bars, k } = kpi();
    const f = only(app([k]), 'LC-02c');
    expect(f.map((x) => [x.level, x.nodeId, x.detail])).toEqual([
      ['error', bars.id, 'overflows Value content 19.5px on the right (4.5px left to Card / Shipping edge)'],
    ]);
    expect(f[0]!.expected).toBe('inside the wrapper content: shrink, wrap, or give room (distance to edge ≥ 8 or ≥ half the padding)');
    expect(summarizeFindings(f).gate).toBe(1);
    // bars inside the card content box → clean
    expect(only(app([kpi(792).k]), 'LC-02c')).toEqual([]);
  });

  it('positive: flow child spilling out of the card (negative room); small padding uses the padding/2 limit', () => {
    const r = rect('Bar', [16, 16, 220, 20], { fills: [{ type: 'solid', color: '#2563EB' }] });
    const f = only(app([frame('Card', [0, 0, 200, 52], [r], { padding: 16, ...card })]), 'LC-02c');
    expect(f.map((x) => [x.nodeId, x.detail])).toEqual([[r.id, 'overflows Card content 52px on the right (-36px left to Card edge)']]);
    // padding 8: room 3 < 4 → finding; room 5 ≥ 4 → none
    const tight = rect('Bar', [8, 8, 189, 20], { fills: [{ type: 'solid', color: '#2563EB' }] });
    expect(only(app([frame('Card', [0, 0, 200, 36], [tight], { padding: 8, ...card })]), 'LC-02c').map((x) => x.nodeId)).toEqual([tight.id]);
    const ok = rect('Bar', [8, 8, 187, 20], { fills: [{ type: 'solid', color: '#2563EB' }] });
    expect(only(app([frame('Card', [0, 0, 200, 36], [ok], { padding: 8, ...card })]), 'LC-02c')).toEqual([]);
  });

  it('nested: an overflowing frame with its children → one finding (outermost node)', () => {
    const inner = rect('Fill', [24, 24, 200, 20], { fills: [{ type: 'solid', color: '#2563EB' }] });
    const outer = frame('Row', [24, 24, 200, 20], [inner], { layout: 'row' });
    const f = only(app([frame('Card', [0, 0, 220, 68], [outer], { padding: 24, ...card })]), 'LC-02c');
    expect(f.map((x) => x.nodeId)).toEqual([outer.id]);
  });

  it('negative: small overflow into roomy padding, unpainted wrapper, Overlay /, Crop /, rotation, negative gap, Scroll /, absolute, LC-02a, text', () => {
    const blue = { fills: [{ type: 'solid', color: '#2563EB' }] };
    const k = (kids: Loose[], extra: Loose = {}) => frame('Card', [0, 0, 200, 100], kids, { padding: 24, ...card, ...extra });
    const wide = (extra: Loose = {}) => rect('Bar', [24, 24, 190, 20], { ...blue, ...extra });
    // 2px into padding 24 (22 left)
    expect(only(app([k([rect('Bar', [24, 24, 154, 20], blue)])]), 'LC-02c')).toEqual([]);
    // unpainted parent and ancestors (the board is not a visible wrapper)
    expect(only(app([frame('Cluster', [0, 0, 200, 100], [wide()], { padding: 24 })]), 'LC-02c')).toEqual([]);
    expect(only(app([k([wide({ name: 'Overlay / Spotlight' })])]), 'LC-02c')).toEqual([]);
    expect(only(app([frame('Crop / Photo', [0, 0, 200, 100], [wide()], { padding: 24, ...card })]), 'LC-02c')).toEqual([]);
    expect(only(app([k([frame('Crop / Preview', [24, 24, 152, 52], [wide()], { layout: 'column' })])]), 'LC-02c')).toEqual([]);
    expect(only(app([k([wide({ rotation: 4 })])]), 'LC-02c')).toEqual([]);
    // an `Overlay / …` or rotated ancestor in the chain
    expect(only(app([k([frame('Overlay / Spotlight', [24, 24, 152, 20], [wide()], { layout: 'row' })])]), 'LC-02c')).toEqual([]);
    expect(only(app([k([frame('Row', [24, 24, 152, 20], [wide()], { layout: 'row', rotation: 3 })])]), 'LC-02c')).toEqual([]);
    expect(only(app([k([wide()], { layout: 'row', gap: -8 })]), 'LC-02c')).toEqual([]);
    // vertical axis in Scroll / or scrollY (left/right sides are still judged)
    const tall = () => rect('List', [24, 24, 152, 120], blue);
    expect(only(app([frame('Scroll / Body', [0, 0, 200, 100], [tall()], { padding: 24, ...card })]), 'LC-02c')).toEqual([]);
    expect(only(app([k([tall()], { scrollY: 40 })]), 'LC-02c')).toEqual([]);
    expect(only(app([k([tall()])]), 'LC-02c')).toHaveLength(1);
    expect(only(app([k([wide({ position: 'absolute' })])]), 'LC-02c')).toEqual([]);
    // spilling out of a clipping card → LC-02a, not LC-02c
    const cut = rect('Bar', [24, 24, 220, 20], blue);
    const f = app([k([cut], { clip: true })]);
    expect(f.filter((x) => x.nodeId === cut.id).map((x) => x.rule)).toEqual(['LC-02a']);
    // descendant of an LC-02a node: a wide transparent row is still cut by the card clip, its child is wider → only LC-02a on the row
    const child = rect('Fill', [24, 24, 260, 20], blue);
    const row = frame('Row', [24, 24, 230, 20], [child], { layout: 'row' });
    const g = app([k([row], { clip: true })]);
    expect(g.filter((x) => x.rule === 'LC-02a' || x.rule === 'LC-02c').map((x) => [x.rule, x.nodeId])).toEqual([['LC-02a', row.id]]);
    // text is judged by LC-02b
    expect(only(app([k([text('A very long heading here', [24, 24, 190, 20])])]), 'LC-02c')).toEqual([]);
  });
});

describe('LC-31 content flush at the board/section bottom edge and flush lists', () => {
  const card = { fills: [{ type: 'solid', color: '#FFFFFF' }], stroke: { color: '#E4E7EC', width: 1, align: 'inside' } };
  const app = (kids: Loose[]) => run({ screen: 'app', width: 1440, height: 900, children: kids });
  const cardNode = (r: R, extra: Loose = {}) => frame('Card / Stock', r, [text('Warehouse stock', [r[0] + 20, r[1] + 20, 200, 20])], { padding: 20, ...card, ...extra });

  it('positive: card ending flush at the board bottom edge (−2..+1) → gate error', () => {
    const k = cardNode([300, 700, 600, 200]);
    const f = only(app([frame('Area', [0, 0, 1440, 900], [k], { layout: 'none' })]), 'LC-31');
    expect(f.map((x) => [x.nodeId, x.level, x.detail])).toEqual([[k.id, 'error', 'flush with the bottom edge of Home, no bottom space (0px left)']]);
    expect(summarizeFindings(f).gate).toBe(1);
    const k2 = cardNode([300, 700, 600, 198.5]);
    expect(only(app([frame('Area', [0, 0, 1440, 900], [k2], { layout: 'none' })]), 'LC-31').map((x) => x.detail)).toEqual(['flush with the bottom edge of Home, no bottom space (1.5px left)']);
  });

  it('positive: card flush at the bottom edge of a board-wide clipping section', () => {
    const k = cardNode([300, 500, 600, 300]);
    const section = frame('Section / Summary', [0, 400, 1440, 400], [k], { layout: 'none', clip: true, fills: [{ type: 'solid', color: '#F6F7F9' }] });
    const f = only(app([frame('Fill', [0, 0, 1440, 900], [section], { layout: 'none' })]), 'LC-31');
    expect(f.map((x) => [x.nodeId, x.detail])).toEqual([[k.id, 'flush with the bottom edge of Section / Summary, no bottom space (0px left)']]);
  });

  it('negative: full-height sidebar, board-wide footer/tab bar, card with bottom margin ≥ 3px', () => {
    const side = frame('Sidebar', [0, 0, 240, 900], [text('Menu', [20, 20, 100, 20])], card);
    const footer = frame('Footer', [0, 820, 1440, 80], [text('© Granary', [20, 840, 100, 20])], card);
    const k = cardNode([300, 697, 600, 200]);
    expect(only(app([frame('Area', [0, 0, 1440, 900], [side, footer, k], { layout: 'none' })]), 'LC-31')).toEqual([]);
  });

  it('negative: sidebar and work area below the header, middle column in a row below the header', () => {
    const header = frame('Header', [0, 0, 1440, 64], [text('Granary', [24, 20, 100, 24])], card);
    const side = frame('Sidebar', [0, 64, 240, 836], [text('Menu', [20, 84, 100, 20])], card);
    const main = frame('Work area', [240, 64, 1200, 836], [text('Summary', [272, 96, 200, 28])], card);
    expect(only(app([frame('Fill', [0, 0, 1440, 900], [header, side, main], { layout: 'none' })]), 'LC-31')).toEqual([]);
    const col = (name: string, x: number) => frame(name, [x, 64, 400, 836], [text(name, [x + 20, 84, 200, 20])], card);
    const body = frame('Body', [0, 64, 1440, 836], [col('Left', 0), col('Middle', 520), col('Right', 1040)], { layout: 'row', gap: 120 });
    expect(only(app([header, body]), 'LC-31')).toEqual([]);
  });

  /** P8 polish-4 table: clipping card with padding [20,0,0,0], last row flush at the card bottom edge. */
  const table = (pad: number | number[], lastFill = true) => {
    const x = 280;
    const row = (name: string, y: number, fill = true) =>
      frame(name, [x, y, 744, 48], [text(name.slice(8), [x + 24, y + 6, 272, 20])], {
        layout: 'row',
        padding: [0, 24],
        ...(fill ? { fills: [{ type: 'solid', color: '#FFFFFF' }], stroke: { color: '#E4E7EC', width: 1, align: 'inside', sides: ['bottom'] } } : {}),
      });
    const top = typeof pad === 'number' ? pad : pad[0]!;
    const kepala = frame('Heading', [x, 536 + top, 744, 28], [text('Outgoing orders', [x + 24, 536 + top, 150, 28], { size: 20 })], { layout: 'row', padding: [0, 24] });
    const y0 = 536 + top + 40;
    const header = frame('Table header', [x, y0, 744, 32], [text('Customer', [x + 24, y0 + 8, 272, 16], { size: 12 })], { layout: 'row', padding: [0, 24], fills: [{ type: 'solid', color: '#F2F4F8' }] });
    const rows = [0, 1, 2, 3].map((i) => row(`Row / Customer ${i + 1}`, y0 + 44 + 60 * i, i < 3 || lastFill));
    const bottomPad = typeof pad === 'number' ? pad : pad[2]!;
    const h = bottom(rows[3]!._r) + bottomPad - 536;
    const k = frame('Card / Outgoing orders', [x, 536, 744, h], [kepala, header, ...rows], { padding: pad, gap: 12, clip: true, ...card });
    return { k, last: rows[3]! };
  };
  const bottom = (r: R) => r[1] + r[3];

  it('positive: minimal P8 flush list → error on the last row', () => {
    const { k, last } = table([20, 0, 0, 0]);
    const f = only(app([frame('Work area', [240, 0, 1200, 900], [k], { layout: 'column', padding: 32 })]), 'LC-31');
    expect(f.map((x) => [x.nodeId, x.level, x.detail])).toEqual([[last.id, 'error', 'last row flush with the bottom edge of Card / Outgoing orders (bottom 0px, top 20px)']]);
    expect(f[0]!.expected).toBe('bottom padding equal to top padding, or show the row whole');
  });

  it('negative: lined list without top room, card with bottom padding, unpainted last row', () => {
    const wrap = (k: Loose) => only(app([frame('Work area', [240, 0, 1200, 900], [k], { layout: 'column', padding: 32 })]), 'LC-31');
    expect(wrap(table(0).k)).toEqual([]);
    expect(wrap(table(20).k)).toEqual([]);
    expect(wrap(table([20, 0, 0, 0], false).k)).toEqual([]);
  });

  it('last row hanging 30px below a card without clip → only LC-02c, not LC-31', () => {
    const { k, last } = table([20, 0, 0, 0]);
    k.clip = false;
    k._r = [k._r[0], k._r[1], k._r[2], k._r[3] - 30];
    const f = app([frame('Work area', [240, 0, 1200, 900], [k], { layout: 'column', padding: 32 })]);
    expect(only(f, 'LC-31')).toEqual([]);
    expect(only(f, 'LC-02c').map((x) => x.nodeId)).toEqual([last.id]);
  });
});

describe('six-rule fixture', () => {
  it('exactly 6 findings: LC-01a, LC-01b, LC-02a, LC-05, LC-20 (error) then LC-12 (warning); © is not a finding', () => {
    const copy = text('© 2026 Coffee', [0, 80, 100, 15], { size: 12, name: 'Copyright' });
    const spec: BoardSpec = {
      height: 800,
      children: [
        text('Hello 👋', [0, 0, 80, 20], { name: 'Greeting' }),
        text('★★★★★', [0, 20, 80, 20], { name: 'Rating' }),
        text('Small note', [0, 40, 80, 14], { size: 11, name: 'Caption' }),
        copy,
        frame('Card', [0, 95, 200, 40], [rect('Wide', [0, 95, 260, 20])], { clip: true }),
        frame('Content', [0, 135, 390, 625], [rect('Fill', [0, 135, 390, 625])]),
        rect('Overlay / Tab bar', [0, 736, 390, 64], { position: 'absolute' }),
      ],
    };
    const f = run(spec);
    expect(rules(f)).toEqual(['LC-01a', 'LC-01b', 'LC-05', 'LC-02a', 'LC-20', 'LC-12']);
    expect(f.some((x) => x.nodeId === copy.id)).toBe(false);
    expect(summarizeFindings(f)).toEqual({ error: 5, warning: 1, gate: 5, info: 0 });
  });
});

describe('touchedBoards / changedNodeIds', () => {
  const two = (tokens?: Record<string, string>) =>
    docOf(
      [
        { id: 'Bbbbbbb1', children: [text('A', [0, 0, 1, 1], { id: 'Tttttt01' })] },
        { id: 'Bbbbbbb2', x: 500, children: [text('B', [0, 0, 1, 1], { id: 'Tttttt02' }), rect('R', [0, 0, 1, 1], { id: 'Rrrrrr02' })] },
      ],
      tokens,
    ).doc;

  it('read-only → []; add board → new board; change node → its board; move board', () => {
    const a = two();
    expect(touchedBoards(a, structuredClone(a))).toEqual([]);
    const add = structuredClone(a);
    add.pages[0]!.children.push({ ...structuredClone(a.pages[0]!.children[0]!), id: 'Bbbbbbb3', x: 1000 });
    expect(touchedBoards(a, add)).toEqual(['Bbbbbbb3']);
    const upd = structuredClone(a);
    ((upd.pages[0]!.children[1] as ResolvedBoardNode).children[0] as { content: string }).content = 'B2';
    expect(touchedBoards(a, upd)).toEqual(['Bbbbbbb2']);
    expect(changedNodeIds(a, upd, ['Bbbbbbb2'])).toEqual(['Tttttt02']);
    const mv = structuredClone(a);
    mv.pages[0]!.children[0]!.x = 40;
    expect(touchedBoards(a, mv)).toEqual(['Bbbbbbb1']);
    expect(changedNodeIds(a, mv, ['Bbbbbbb1'])).toEqual([]);
  });

  it('a resolved token value changing on 2 boards → both are touched', () => {
    const a = two();
    const b = structuredClone(a);
    ((b.pages[0]!.children[0] as ResolvedBoardNode).children[0] as { color?: string }).color = '#111111';
    ((b.pages[0]!.children[1] as ResolvedBoardNode).children[0] as { color?: string }).color = '#111111';
    expect(touchedBoards(a, b)).toEqual(['Bbbbbbb1', 'Bbbbbbb2']);
  });

  it('reorder children → the index change is recorded', () => {
    const a = two();
    const b = structuredClone(a);
    (b.pages[0]!.children[1] as ResolvedBoardNode).children.reverse();
    expect(changedNodeIds(a, b, ['Bbbbbbb2'])).toEqual(['Rrrrrr02', 'Tttttt02']);
  });

  it('a v20 free node is recorded in touchedRoots, but touchedBoards stays board-only', () => {
    const a = two();
    const b = structuredClone(a);
    b.pages[0]!.children.push({ type: 'rect', id: 'Ffffff01', name: 'Free', position: 'absolute', x: 900, y: 20, width: 10, height: 10 } as never);
    expect(touchedBoards(a, b)).toEqual([]);
    expect(touchedRoots(a, b)).toEqual(['Ffffff01']);
    const c = structuredClone(b);
    c.pages[0]!.children.at(-1)!.x = 920;
    expect(touchedRoots(b, c)).toEqual(['Ffffff01']);
    expect(touchedRoots(b, structuredClone(b))).toEqual([]);
    const framed = structuredClone(b);
    framed.pages[0]!.children.push({ type: 'frame', id: 'Ffffff02', name: 'Free frame', position: 'absolute', x: 900, y: 80, layout: 'column', children: [{ type: 'text', id: 'Tfffff02', name: 'T', content: 'A', size: 12 }] } as never);
    const edited = structuredClone(framed);
    (((edited.pages[0]!.children.at(-1) as { children?: { content?: string }[] }).children ?? [])[0] ?? {}).content = 'B';
    expect(changedNodeIds(framed, edited, ['Ffffff02'])).toEqual(['Tfffff02']);
  });
});

describe('boundsOf', () => {
  it('rounded, board [0,0,w,h], max cap + truncated', () => {
    const { boards, measures } = docOf([{ children: [rect('A', [1.4, 2.6, 10.5, 3], { id: 'Aaaaaaa1' }), rect('B', [0, 0, 1, 1], { id: 'Aaaaaaa2' })] }]);
    expect(boundsOf(measures, [boards[0]!, 'Aaaaaaa1', 'Aaaaaaa2', 'Missing1'], 2)).toEqual({
      bounds: { [boards[0]!]: [0, 0, 390, 844], Aaaaaaa1: [1, 3, 11, 3] },
      truncated: 1,
    });
  });
});

describe('pure rule performance', () => {
  it('500 nodes ≤ 20 ms (loose assertion 100 ms)', () => {
    const children = Array.from({ length: 100 }, (_, i) =>
      frame(`Row ${i}`, [0, i * 8, 390, 8], [text(`Item ${i} ★`, [0, i * 8, 100, 8]), rect('R', [100, i * 8, 10, 8]), text('Rp 25.000', [200, i * 8, 50, 8], { size: 11 }), rect('S', [300, i * 8, 10, 8])], {
        clip: i % 2 === 0,
      }),
    );
    const { doc, boards, measures } = docOf([{ children, height: 844 }]);
    const measure = measures.get(boards[0]!)!;
    expect(measure.nodes).toHaveLength(500);
    // Fastest of several rounds: the cost of the rules themselves, without scheduling pauses while the whole
    // suite runs in parallel.
    const fastest = (run: () => void): number => {
      let best = Infinity;
      for (let i = 0; i < 5; i++) {
        const t = performance.now();
        run();
        best = Math.min(best, performance.now() - t);
      }
      return best;
    };
    const f = checkBoard({ doc, boardId: boards[0]!, measure });
    const ms = fastest(() => checkBoard({ doc, boardId: boards[0]!, measure }));
    testLog(`[check] G0 rules 500 nodes: ${ms.toFixed(2)} ms`);
    expect(f.length).toBeGreaterThan(0);
    expect(ms).toBeLessThan(100);
    // With a bottom zone (absolute filled tab bar): LC-20 judges every node.
    const z = docOf([{ children: [...children, rect('Tab bar', [0, 780, 390, 64], { position: 'absolute', fills: [{ type: 'solid', color: '#FFFFFF' }] })], height: 844 }]);
    const zm = z.measures.get(z.boards[0]!)!;
    checkBoard({ doc: z.doc, boardId: z.boards[0]!, measure: zm });
    const ms2 = fastest(() => checkBoard({ doc: z.doc, boardId: z.boards[0]!, measure: zm }));
    testLog(`[check] G0 rules 500 nodes + bottom zone: ${ms2.toFixed(2)} ms`);
    expect(ms2).toBeLessThan(100);
  });
});


// ---------------------------------------------------------------------------
// Polish rules (story 1.23)
// ---------------------------------------------------------------------------

const solidFill = (c: string) => ({ fills: [{ type: 'solid', color: c }] });
const badgeOf = (label: string, r: R, extra: Loose = {}) =>
  frame(`Badge / ${label}`, r, [text(label, [r[0] + 6, r[1] + 2, r[2] - 12, 16], { size: 12, name: 'Copy', color: '#0B5A2B' })], { layout: 'row', ...solidFill('#15803D1F'), radius: 9999, ...extra });

describe('LC-02b text ink overflowing its parent', () => {
  /** Round-2 B list row: 122 fill text column, hug title overflowing into the badge. */
  const row = (inkW: number, badgeX = 286) => {
    const titleNode = text('Upper body strength', [152, 10, 122, 20], { name: 'Title', size: 14, lineHeight: 20, _ink: [152, 10, inkW, 20], _lh: 20 });
    const textColumn = frame('Copy', [152, 10, 122, 40], [titleNode, text('40 min', [152, 30, 122, 20], { name: 'Meta', _ink: [152, 30, 40, 20], _lh: 20 })]);
    const badge = badgeOf('Up next', [badgeX, 18, 80, 24]);
    return { titleNode, spec: clean([frame('Item', [20, 0, 350, 60], [textColumn, badge], { layout: 'row', padding: [10, 16], ...solidFill('#241D18') })]) };
  };

  it('positive: ink passes the column and hits the badge', () => {
    const { titleNode, spec } = row(138.5, 286);
    const f = only(run(spec), 'LC-02b');
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ level: 'error', nodeId: titleNode.id });
    expect(f[0]!.detail).toContain('16.5px on the right');
  });

  it('negative: ink fits the column; small overflow into padding that still has room', () => {
    expect(only(run(row(120).spec), 'LC-02b')).toEqual([]);
    // card padding 16, text overflows 2px into the right padding → 14px left to the card edge
    const t = text('Composite patch', [16, 16, 100, 20], { _ink: [16, 16, 102, 20], _lh: 20 });
    expect(only(run(clean([frame('Card', [0, 0, 132, 52], [t], { padding: 16, ...solidFill('#F6F7F9') })])), 'LC-02b')).toEqual([]);
  });

  it('negative: inside Crop / or Overlay /', () => {
    const t = text('A really long title', [0, 0, 60, 20], { _ink: [0, 0, 160, 20] });
    expect(only(run(clean([frame('Crop / Photo', [0, 0, 80, 40], [t], { ...solidFill('#000000') })])), 'LC-02b')).toEqual([]);
  });
});

describe('LC-11 siblings partly overlapping', () => {
  it('positive: two absolute texts partly intersecting', () => {
    const a = text('Left label', [0, 0, 100, 20], { position: 'absolute' });
    const b = text('Right label', [80, 10, 100, 20], { position: 'absolute' });
    const f = only(run(clean([frame('Graphic', [0, 0, 300, 100], [a, b], { layout: 'none' })])), 'LC-11');
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ level: 'error', nodeId: b.id });
  });

  it('positive: flow text ink over a flow sibling', () => {
    const t = text('A title that runs too long', [0, 0, 100, 20], { _ink: [0, 0, 150, 20] });
    const i = { type: 'icon', id: nid(), name: 'Glyph', lib: 'lucide', icon: 'check', size: 20, _r: [120, 0, 20, 20] };
    expect(only(run(clean([frame('Row', [0, 0, 200, 20], [t, i], { layout: 'row' })])), 'LC-11')).toHaveLength(1);
  });

  it('negative: label fully contained in a shape (layout none), Overlay /, negative gap', () => {
    const ring = frame('Ring', [0, 0, 96, 96], [{ type: 'ellipse', id: nid(), name: 'Track', _r: [0, 0, 96, 96] }, frame('Middle', [0, 0, 96, 96], [text('60%', [30, 38, 36, 20])], { position: 'absolute' })], { layout: 'none' });
    expect(only(run(clean([ring])), 'LC-11')).toEqual([]);
    const ov = frame('Card', [0, 0, 300, 100], [text('A', [0, 0, 100, 20], { position: 'absolute' }), frame('Overlay / Badge', [80, 10, 100, 20], [text('B', [80, 10, 100, 20])], { position: 'absolute' })], { layout: 'none' });
    expect(only(run(clean([ov])), 'LC-11')).toEqual([]);
    const avatars = frame('Avatar', [0, 0, 100, 40], [frame('A1', [0, 0, 40, 40], [text('AB', [10, 10, 20, 20])]), frame('A2', [28, 0, 40, 40], [text('CD', [38, 10, 20, 20])])], { layout: 'row', gap: -12 });
    expect(only(run(clean([avatars])), 'LC-11')).toEqual([]);
  });
});

describe('LC-34 siblings overlapping by accident (warning)', () => {
  const IMG = { fills: [{ type: 'image', assetId: 'a'.repeat(64), fit: 'cover' }] };
  const ico = (r: R, extra: Loose = {}): Loose => ({ type: 'icon', id: nid(), name: 'Glyph', lib: 'lucide', icon: 'mail', size: r[2], position: 'absolute', x: r[0], y: r[1], ...extra, _r: r });
  /** Input with flow text `Placeholder` [12,10,160,20] and one sibling `k`. */
  const input = (k: Loose, extra: Loose = {}) => {
    const ph = text('Your email goes here', [12, 10, 160, 20], { name: 'Placeholder', _ink: [12, 10, 160, 20] });
    return { ph, spec: clean([frame('Input / Email', [0, 0, 300, 40], [ph, k], { layout: 'row', padding: [10, 12], ...extra })]) };
  };

  it('positive: absolute icon partly over flow text in Input / Email', () => {
    const i = ico([160, 10, 20, 20]);
    const { ph, spec } = input(i);
    const all = runAll(spec);
    const f = only(all, 'LC-34');
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ level: 'warning', nodeId: i.id });
    expect(f[0]!.detail).toContain('icon overlaps text Placeholder');
    expect(f[0]!.detail).toContain(`(${ph.id})`);
    expect(f[0]!.detail).toContain('in Input / Email');
    expect(f[0]!.detail).toContain('overlap [160,10,12,20]');
    expect(f[0]!.detail).toContain('60% of the smaller');
    expect(f[0]!.expected).toContain('Overlay /');
    expect(only(all, 'LC-11')).toEqual([]);
  });

  it('positive: absolute image partly over a group with text (area ratio < 5)', () => {
    const group = frame('Card', [0, 0, 200, 100], [text('Card title', [16, 16, 120, 20])], { padding: 16 });
    const img = rect('Photo', [150, 50, 100, 100], { position: 'absolute', x: 150, y: 50, ...IMG });
    const f = only(runAll(clean([frame('Section', [0, 0, 390, 200], [group, img])])), 'LC-34');
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ level: 'warning', nodeId: img.id });
    expect(f[0]!.detail).toContain(`image overlaps group Card (${group.id})`);
    expect(f[0]!.detail).toContain('overlap [150,50,50,50]');
  });

  it('negative: LC-11 domain (both flow, both with text)', () => {
    // Both flow: text ink over a flow icon → LC-11, not LC-34.
    const t = text('A title that runs too long', [0, 0, 100, 20], { _ink: [0, 0, 150, 20] });
    const i = { type: 'icon', id: nid(), name: 'Glyph', lib: 'lucide', icon: 'check', size: 20, _r: [120, 0, 20, 20] };
    const flow = runAll(clean([frame('Row', [0, 0, 200, 20], [t, i], { layout: 'row' })]));
    expect(only(flow, 'LC-11')).toHaveLength(1);
    expect(only(flow, 'LC-34')).toEqual([]);
    // Both have text (absolute).
    const a = text('Left label', [0, 0, 100, 20], { position: 'absolute' });
    const b = text('Right label', [80, 10, 100, 20], { position: 'absolute' });
    expect(only(runAll(clean([frame('Graphic', [0, 0, 300, 100], [a, b], { layout: 'none' })])), 'LC-34')).toEqual([]);
  });

  it('negative: fully contained, small badge over non-text, decorative shapes', () => {
    // Icon fully contained in an image (play button on a thumbnail).
    const thumb = rect('Thumbnail', [0, 0, 120, 80], IMG);
    expect(only(runAll(clean([frame('Video', [0, 0, 120, 80], [thumb, ico([50, 30, 20, 20])], { layout: 'none' })])), 'LC-34')).toEqual([]);
    // 10×10 badge on the edge of a 40×40 avatar (area × 5 ≤ avatar area).
    const avatar = rect('Avatar', [0, 0, 40, 40], IMG);
    const dot = ico([34, -4, 10, 10]);
    expect(only(runAll(clean([frame('Profile', [20, 20, 60, 60], [avatar, dot], { layout: 'none' })])), 'LC-34')).toEqual([]);
    // Rect/ellipse/path without an image and empty frames over text: decorative.
    for (const deco of [
      rect('Blob', [150, 0, 80, 40], { position: 'absolute', x: 150, y: 0, ...solidFill('#FFE4D6') }),
      { type: 'ellipse', id: nid(), name: 'Circle', position: 'absolute', x: 150, y: 0, _r: [150, 0, 80, 40] },
      { type: 'path', id: nid(), name: 'Line', d: 'M0 0L10 10', position: 'absolute', x: 150, y: 0, _r: [150, 0, 80, 40] },
      frame('Backdrop', [150, 0, 80, 40], [], { position: 'absolute', x: 150, y: 0 }),
    ]) {
      expect(only(runAll(input(deco).spec), 'LC-34'), deco.name).toEqual([]);
    }
  });

  it('negative: Overlay /, Crop /, rotation, opacity 0', () => {
    expect(only(runAll(input(ico([160, 10, 20, 20], { name: 'Overlay / Icon' })).spec), 'LC-34')).toEqual([]);
    expect(only(runAll(input(frame('Crop / Photo', [150, 0, 80, 40], [rect('Photo', [150, 0, 80, 40], IMG)], { position: 'absolute', x: 150, y: 0 })).spec), 'LC-34')).toEqual([]);
    expect(only(runAll(input(ico([160, 10, 20, 20], { rotation: 45 })).spec), 'LC-34')).toEqual([]);
    expect(only(runAll(input(ico([160, 10, 20, 20], { opacity: 0 })).spec), 'LC-34')).toEqual([]);
  });

  it('negative: negative-gap wrapper or inside Overlay / / Crop / / Chart /', () => {
    expect(only(runAll(input(ico([160, 10, 20, 20]), { gap: -8 }).spec), 'LC-34')).toEqual([]);
    for (const name of ['Overlay / Card', 'Crop / Card', 'Chart / Sales']) {
      const { spec } = input(ico([160, 10, 20, 20]));
      const wrapped = clean([frame(name, [0, 0, 300, 40], spec.children, { layout: 'none' })]);
      expect(only(runAll(wrapped), 'LC-34'), name).toEqual([]);
    }
    // A rotated or opacity 0 wrapper (or ancestor): its content is not judged.
    for (const extra of [{ rotation: 5 }, { opacity: 0 }]) {
      const { spec } = input(ico([160, 10, 20, 20]), extra);
      expect(only(runAll(spec), 'LC-34'), JSON.stringify(extra)).toEqual([]);
      const outer = clean([frame('Wrapper', [0, 0, 300, 40], spec.children, extra)]);
      expect(only(runAll(outer), 'LC-34'), `ancestor ${JSON.stringify(extra)}`).toEqual([]);
    }
  });

  it('negative: LC-20 bottom zone members and chrome (Status bar, Home indicator)', () => {
    const flowIco = (r: R) => ico(r, { position: undefined, x: undefined, y: undefined });
    // Bottom zone: absolute filled bar stuck to the board bottom, partly over a group with text.
    const konten = frame('Content', [0, 700, 390, 100], [text('Last content', [16, 716, 200, 20])], { padding: 16 });
    const tab = frame('Tab bar', [0, 780, 390, 64], [flowIco([40, 790, 24, 24])], { position: 'absolute', x: 0, y: 780, layout: 'row', ...solidFill('#FFFFFF') });
    expect(only(runAll(clean([konten, tab])), 'LC-34')).toEqual([]);
    // Chrome on top: Status bar / Home indicator are exempt; an ordinary bar with the same geometry is reported.
    const filler = frame('Fill', [0, 20, 390, 100], [text('Page title', [16, 36, 200, 20])], { padding: 16 });
    const bar = (name: string) => frame(name, [0, 0, 390, 40], [flowIco([340, 10, 24, 24])], { position: 'absolute', x: 0, y: 0, layout: 'row' });
    for (const name of ['Status bar', 'Home indicator']) expect(only(runAll(clean([filler, bar(name)])), 'LC-34'), name).toEqual([]);
    expect(only(runAll(clean([filler, bar('Top bar')])), 'LC-34')).toHaveLength(1);
  });

  it('limit: > 3 findings per board → 3 (cap), cap:false sees all', () => {
    const rows = Array.from({ length: 5 }, (_, n) => input(ico([160, 10 + n * 50, 20, 20])).spec.children[0]!);
    rows.forEach((r, n) => {
      r._r = [0, n * 50, 300, 40];
      r.children[0]._r = [12, 10 + n * 50, 160, 20];
      r.children[0]._ink = [12, 10 + n * 50, 160, 20];
    });
    expect(only(runAll(clean(rows)), 'LC-34')).toHaveLength(3);
    const { doc, boards, measures } = docOf([clean(rows)]);
    expect(only(checkBoard({ doc, boardId: boards[0]!, measure: measures.get(boards[0]!)!, cap: false }), 'LC-34')).toHaveLength(5);
  });
});

describe('LC-35 text leaving its parent frame (warning)', () => {
  /** Hug text [16,10,230,20] in a transparent Row [16,10,200,20]: overflows 30 px to the right without hitting anything. */
  const spill = (rowExtra: Loose = {}, textExtra: Loose = {}, wrap: (row: Loose) => Loose[] = (row) => [row]) => {
    const t = text('Prices from Rp 25.000 a month', [16, 10, 230, 20], { _ink: [16, 10, 230, 20], _lh: 20, ...textExtra });
    const row = frame('Row', [16, 10, 200, 20], [t], { layout: 'row', ...rowExtra });
    return { t, row, spec: clean(wrap(row)) };
  };

  it('positive: hug text in a transparent Row overflows 30 px to the right (LC-02b silent)', () => {
    const { t, row, spec } = spill();
    const all = runAll(spec);
    expect(only(all, 'LC-02b')).toEqual([]);
    const f = only(all, 'LC-35');
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ level: 'warning', nodeId: t.id });
    expect(f[0]!.detail).toBe(`text "Prices from Rp …" leaves frame Row (${row.id}) 30px on the right; text [16,10,230,20], frame [16,10,200,20]`);
    expect(f[0]!.expected).toContain("width:'fill'");
    expect(f[0]!.suggestions).toEqual([{ label: 'Wrap text', ops: [{ op: 'update', id: t.id, patch: { width: 'fill', wrap: 'wrap' } }] }]);
  });

  it('positive: text already fill+wrap → warning without suggestion; layout none parent → no suggestion', () => {
    const none = only(runAll(spill({ layout: 'none' }).spec), 'LC-35')[0]!;
    expect(none.suggestions).toBeUndefined();
    // Non-flow parent: width:'fill' does not apply, the hint does not suggest it.
    expect(none.expected).not.toContain("width:'fill'");
    expect(none.expected).toContain('move the text into the frame');
    const { spec } = spill({}, { width: 'fill', wrap: 'wrap' });
    const f = only(runAll(spec), 'LC-35');
    expect(f).toHaveLength(1);
    expect(f[0]!.suggestions).toBeUndefined();
  });

  it('vertical: text box taller than a fixed-height frame → warning without suggestion', () => {
    const t = text('Two lines', [16, 16, 100, 60], { _ink: [16, 16, 100, 60], _lines: 3, _lh: 20 });
    const box = frame('Box', [16, 16, 200, 40], [t], { layout: 'row', height: 40 });
    const f = only(runAll(clean([box])), 'LC-35');
    expect(f).toHaveLength(1);
    expect(f[0]!.detail).toContain('20px on the bottom');
    expect(f[0]!.suggestions).toBeUndefined();
  });

  it('negative: board parent, clip parent, Crop / / Overlay / / rotated ancestor', () => {
    // Board parent: text [0,0,100,20] inside the board is not judged (board edge = LC-02a).
    expect(only(runAll(clean([text('Directly on board', [0, 0, 100, 20])])), 'LC-35')).toEqual([]);
    const cases: [string, Loose[]][] = [
      ['clip', spill({ clip: true }).spec.children],
      ...['Crop / Photo', 'Overlay / Bar'].map((name): [string, Loose[]] => [name, spill({}, {}, (row) => [frame(name, [0, 0, 390, 40], [row])]).spec.children]),
      ['rotation', spill({}, {}, (row) => [frame('Rotated', [0, 0, 390, 40], [row], { rotation: 5 })]).spec.children],
    ];
    for (const [name, kids] of cases) expect(only(runAll(clean(kids)), 'LC-35'), name).toEqual([]);
  });

  it('negative: vertical axis under Scroll / or scrollY; the horizontal axis is still judged', () => {
    const tall = () => text('Long content', [16, 16, 100, 60], { _ink: [16, 16, 100, 60] });
    for (const extra of [{ name: 'Scroll / Body' }, { name: 'Fill', scrollY: 10 }]) {
      const box = frame('Box', [16, 16, 200, 40], [tall()], { layout: 'row', height: 40 });
      const sc = frame(extra.name, [0, 0, 390, 200], [box], 'scrollY' in extra ? { scrollY: extra.scrollY } : {});
      expect(only(runAll(clean([sc])), 'LC-35'), extra.name).toEqual([]);
    }
    expect(only(runAll(spill({}, {}, (row) => [frame('Scroll / Body', [0, 0, 390, 200], [row])]).spec), 'LC-35')).toHaveLength(1);
  });

  it('negative: text already LC-02b / LC-03; overflow ≤ 1 px; empty or invisible text', () => {
    // LC-02b: painted Row → the wrapper edge is hit (error), LC-35 silent.
    const painted = runAll(spill(solidFill('#F2F4F7')).spec);
    expect(only(painted, 'LC-02b')).toHaveLength(1);
    expect(only(painted, 'LC-35')).toEqual([]);
    // LC-03: ink passes the text box.
    const ink = runAll(spill({}, { _ink: [16, 10, 240, 20] }).spec);
    expect(only(ink, 'LC-03')).toHaveLength(1);
    expect(only(ink, 'LC-35')).toEqual([]);
    // 1 px overflow.
    expect(only(runAll(spill({}, { _ink: [16, 10, 201, 20] }, (row) => {
      row.children[0]._r = [16, 10, 201, 20];
      return [row];
    }).spec), 'LC-35')).toEqual([]);
    // Descendant of an LC-02a node (Card past the board edge): text overflowing its Row is not reported again.
    const cutT = text('Prices from Rp 25.000', [250, 10, 90, 20], { _ink: [250, 10, 90, 20], _lh: 20 });
    const cutRow = frame('Row', [250, 10, 60, 20], [cutT], { layout: 'row' });
    const cutAll = runAll(clean([frame('Card', [250, 0, 200, 40], [cutRow])]));
    expect(only(cutAll, 'LC-02a').length).toBeGreaterThan(0);
    expect(only(cutAll, 'LC-35')).toEqual([]);
    // Empty text.
    expect(only(runAll(spill({}, { content: '  ' }).spec), 'LC-35')).toEqual([]);
    // Invisible: outside an ancestor clip.
    const hidden = frame('Window', [0, 0, 390, 100], [frame('Row', [16, 200, 200, 20], [text('Completely hidden', [16, 200, 230, 20])], { layout: 'row' })], { clip: true, layout: 'none' });
    expect(only(runAll(clean([hidden])), 'LC-35')).toEqual([]);
  });

  it('[Skeleton] placeholders are not judged', () => {
    const { spec } = spill({ name: '[Skeleton] Row' });
    expect(only(runAll({ ...spec, name: '[WIP] Home' }), 'LC-35')).toEqual([]);
  });
});

describe('LC-04 text contrast', () => {
  it('positive: light gray on white (error, gate)', () => {
    const t = text('Description', [0, 0, 100, 20], { color: '#98A2B3' });
    const f = only(run(clean([t])), 'LC-04');
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ level: 'error', nodeId: t.id });
    expect(f[0]!.detail).toMatch(/contrast 2\.\d+:1 \(#98A2B3 on #FFFFFF\)/);
    expect(summarizeFindings(f).gate).toBe(1);
  });

  it('positive: light-tone badge text on a hex8 tint (composite)', () => {
    const t = text('Done', [6, 2, 50, 16], { size: 12, color: '#15803D' });
    const f = only(run(clean([frame('Badge / Done', [0, 0, 62, 20], [t], { layout: 'row', ...solidFill('#15803D1F') })])), 'LC-04');
    expect(f).toHaveLength(1);
    expect(f[0]!.detail).toContain('4.25:1');
  });

  it('negative: dark text; large text ≥ 3:1; dark tone on tint', () => {
    expect(only(run(clean([text('Title', [0, 0, 100, 20], { color: '#101828' })])), 'LC-04')).toEqual([]);
    expect(only(run(clean([text('Large title', [0, 0, 200, 32], { size: 24, color: '#8A8A8A' })])), 'LC-04')).toEqual([]);
    expect(only(run(clean([text('Small title', [0, 0, 200, 20], { size: 14, color: '#8A8A8A' })])), 'LC-04')).toHaveLength(1);
    const t = text('Done', [6, 2, 50, 16], { size: 12, color: '#0B5A2B' });
    expect(only(run(clean([frame('Badge / Done', [0, 0, 62, 20], [t], { layout: 'row', ...solidFill('#15803D1F') })])), 'LC-04')).toEqual([]);
  });

  it('skipped: text over a photo without scrim (only the scrim warning), or partly covered by a layer', () => {
    const img = { fills: [{ type: 'image', assetId: 'a'.repeat(64), fit: 'cover' }] };
    const onPhoto = only(run(clean([frame('Image / Cover', [0, 0, 200, 100], [text('Title', [10, 10, 100, 20], { color: '#FFFFFF' })], img)])), 'LC-04');
    expect(onPhoto.map((f) => [f.level, f.detail.split(' ')[0]])).toEqual([['warning', 'scrim:']]);
    const partial = frame('Card', [0, 0, 200, 100], [rect('Ribbon', [0, 0, 50, 100], { position: 'absolute', ...solidFill('#000000') }), text('Title', [10, 10, 100, 20], { color: '#FFFFFF', position: 'absolute' })], { layout: 'none', ...solidFill('#FFFFFF') });
    expect(only(run(clean([partial])), 'LC-04')).toEqual([]);
  });

  it('gradient or opacity → warning (worst stop), not counted in the gate', () => {
    const grad = { fills: [{ type: 'linear', angle: 90, stops: [{ offset: 0, color: '#0F172A' }, { offset: 1, color: '#94A3B8' }] }] };
    const f = only(run(clean([frame('Hero', [0, 0, 300, 100], [text('Title', [10, 10, 100, 20], { color: '#FFFFFF' })], grad)])), 'LC-04');
    expect(f).toHaveLength(1);
    expect(f[0]!.level).toBe('warning');
    expect(f[0]!.detail).toContain('#94A3B8');
    expect(summarizeFindings(f).gate).toBe(0);
    const op = only(run(clean([text('Dim', [0, 0, 100, 20], { color: '#667085', opacity: 0.6 })])), 'LC-04');
    expect(op.map((x) => x.level)).toEqual(['warning']);
  });
});

describe('LC-04 with v26 text paint', () => {
  const lc04 = (kids: Loose[]) => only(run(clean(kids)), 'LC-04');
  const gradient = (...colors: string[]) => ({ type: 'linear', angle: 90, stops: colors.map((color, i) => ({ offset: i, color })) });

  it('gradient text is judged by its gradient, not by the colour underneath', () => {
    const box: [number, number, number, number] = [0, 0, 200, 20];
    expect(lc04([text('Headline', box, { color: '#FFFFFF', fills: [gradient('#1D4ED8', '#BE123C')] })])).toEqual([]);
    // One stop that fades out is a design choice; a gradient without a readable stop is reported as an estimate.
    expect(lc04([text('Headline', box, { fills: [gradient('#1D4ED8', '#FFFFFF00')] })])).toEqual([]);
    expect(lc04([text('Headline', box, { color: '#000000', fills: [gradient('#CBD5E1', '#E2E8F0')] })]).map((f) => f.level)).toEqual(['warning']);
    expect(lc04([text('Headline', box, { color: '#FFFFFF', fills: [{ type: 'image', assetId: 'a'.repeat(64), fit: 'cover' }] })])).toEqual([]);
  });

  it('a highlighted run is judged against its own background', () => {
    const run4 = (style: Loose) => ({ runs: [{ start: 0, length: 4, style }] });
    expect(lc04([text('Sale', [0, 0, 60, 20], { color: '#FFFFFF', ...run4({ background: '#B91C1C' }) })])).toEqual([]);
    expect(lc04([text('Sale', [0, 0, 60, 20], { color: '#111827', ...run4({ background: '#1F2937' }) })])).toHaveLength(1);
    expect(lc04([text('Sale now', [0, 0, 90, 20], { color: '#FFFFFF', ...run4({ background: '#B91C1C' }) })]), 'the rest is still white on white').toHaveLength(1);
  });

  it('tiles, masks and clip shapes behind a text are not treated as a plain background', () => {
    const t = text('Title', [10, 10, 100, 20], { color: '#FFFFFF' });
    const over = (extra: Loose) => lc04([frame('Card', [0, 0, 200, 100], [t], { layout: 'none', fills: [{ ...gradient('#FFFFFF', '#F1F5F9'), ...extra }] })]).filter((f) => f.detail.startsWith('contrast'));
    expect(over({})).toHaveLength(1);
    expect(over({ placement: { size: [24, 24], repeat: 'both' } })).toEqual([]);
  });
});

describe('LC-04 complete: thresholds, control borders, unlabeled icons, scrim', () => {
  const lc04 = (kids: Loose[]) => only(run(clean(kids)), 'LC-04');
  const sub = (f: Finding[], prefix: string) => f.filter((x) => x.detail.startsWith(prefix));
  const white = { fills: [{ type: 'solid', color: '#FFFFFF' }] };
  const stroke = (color: string) => ({ stroke: { color, width: 1, align: 'inside' } });
  const img = { fills: [{ type: 'image', assetId: 'b'.repeat(64), fit: 'cover' }] };
  const t = (size: number, weight?: number, extra: Loose = {}) => text('Description', [16, 16, 200, Math.ceil(size * 1.3)], { size, color: '#949494', ...(weight ? { weight } : {}), ...extra });

  it('small 16px #949494 text on #FFF (3.03:1) → gate error ≥ 4.5', () => {
    const f = lc04([t(16)]);
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ level: 'error' });
    expect(f[0]!.detail).toMatch(/^contrast 3\.0\d:1 \(#949494 on #FFFFFF\)/);
    expect(f[0]!.expected).toMatch(/^≥ 4\.5:1/);
    expect(summarizeFindings(f).gate).toBe(1);
  });

  it('large text: ≥ 24px weight 400 passes 3:1; 23px errors', () => {
    expect(lc04([t(24)])).toEqual([]);
    expect(lc04([t(23)])).toHaveLength(1);
  });

  it('large bold text: 18.66px 700 passes; 18.66px 600 and 18px 700 error', () => {
    expect(lc04([t(18.66, 700)])).toEqual([]);
    expect(lc04([t(18.66, 600)])).toHaveLength(1);
    expect(lc04([t(18, 700)])).toHaveLength(1);
  });

  it('24px Placeholder layer is judged at 4.5:1, not 3:1', () => {
    const f = lc04([t(24, undefined, { name: 'Placeholder' })]);
    expect(f).toHaveLength(1);
    expect(f[0]!.level).toBe('error');
    expect(f[0]!.expected).toMatch(/^≥ 4\.5:1/);
  });

  const input = (extra: Loose, kids: Loose[] = [text('Search orders', [28, 28, 200, 20], { name: 'Placeholder', color: '#475467' })]) =>
    frame('Input / Search', [16, 16, 300, 44], kids, { layout: 'row', ...extra });

  it('control border fails: Input / stroke #D0D5DD on a #FFF board → gate error 1.47:1', () => {
    const k = input({ ...white, ...stroke('#D0D5DD') });
    const f = sub(lc04([k]), 'control border');
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ level: 'error', nodeId: k.id, detail: 'control border 1.47:1 (#D0D5DD on #FFFFFF)' });
    expect(f[0]!.expected).toContain('border-input stroke (#7D8798)');
    expect(summarizeFindings(f).gate).toBe(1);
  });

  it('control border passes: border-input stroke; accent fill without stroke; painted descendant ≥ 3:1', () => {
    expect(sub(lc04([input({ ...white, ...stroke('#7D8798') })]), 'control border')).toEqual([]);
    const checked = frame('Checkbox / Agree', [16, 16, 20, 20], [icon('lucide', [18, 18, 16, 16], { color: '#FFFFFF' })], { layout: 'row', fills: [{ type: 'solid', color: '#2563EB' }] });
    expect(sub(lc04([checked]), 'control border')).toEqual([]);
    const radio = frame('Radio / Send', [16, 16, 200, 24], [frame('Circle', [16, 16, 20, 20], [], { ...stroke('#7D8798') }), text('Send', [44, 18, 100, 20], { color: '#101828' })], { layout: 'row' });
    expect(sub(lc04([radio]), 'control border')).toEqual([]);
  });

  it('control without a border: #F6F7F9 fill without stroke, unpainted descendants → error 1.07:1 (fill)', () => {
    const f = sub(lc04([input({ fills: [{ type: 'solid', color: '#F6F7F9' }] })]), 'control border');
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ level: 'error', detail: 'control border 1.07:1 (#F6F7F9 on #FFFFFF)' });
  });

  it('control without any paint → error "no visible border"; nested controls are judged once (outermost)', () => {
    const f = sub(lc04([input({})]), 'control border');
    expect(f.map((x) => x.detail)).toEqual(['control border: no visible border (no stroke and no fill)']);
    const nested = frame('Input / Date', [16, 16, 300, 44], [frame('Checkbox / All day', [24, 24, 20, 20], [], { ...stroke('#D0D5DD') })], { layout: 'row', ...stroke('#7D8798') });
    expect(sub(lc04([nested]), 'control border')).toEqual([]);
  });

  it('control on a composite background (gradient / opacity) → warning; over a photo → skipped', () => {
    const grad = { fills: [{ type: 'linear', angle: 90, stops: [{ offset: 0, color: '#FFFFFF' }, { offset: 1, color: '#F2F4F7' }] }] };
    const onGrad = sub(lc04([frame('Panel', [0, 0, 390, 100], [input({ ...white, ...stroke('#D0D5DD') })], { layout: 'column', ...grad })]), 'control border');
    expect(onGrad.map((x) => x.level)).toEqual(['warning']);
    expect(onGrad[0]!.detail).toContain('estimate');
    const faded = sub(lc04([input({ ...white, ...stroke('#98A2B3'), opacity: 0.5 })]), 'control border');
    expect(faded.map((x) => x.level)).toEqual(['warning']);
    expect(sub(lc04([frame('Image / Backdrop', [0, 0, 390, 100], [input({ ...white, ...stroke('#D0D5DD') })], { layout: 'column', ...img })]), 'control border')).toEqual([]);
  });

  it('unlabeled icon fails: IconButton / Tutup #D0D5DD; Bintang row of 5 #F5B700 icons → error per icon', () => {
    const ib = frame('IconButton / Close', [16, 16, 44, 44], [icon('lucide', [26, 26, 24, 24], { color: '#D0D5DD' })], { layout: 'row' });
    const f = sub(lc04([ib]), 'unlabeled icon');
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ level: 'error', detail: 'unlabeled icon 1.47:1 (#D0D5DD on #FFFFFF)' });
    expect(f[0]!.expected).toContain('add a text label');
    const stars = frame('Stars', [16, 80, 120, 20], [0, 1, 2, 3, 4].map((i) => icon('lucide', [16 + i * 24, 80, 20, 20], { color: '#F5B700' })), { layout: 'row' });
    const card = frame('Card / Review', [0, 60, 390, 120], [text('Review by Rina', [16, 60, 200, 20], { color: '#101828' }), stars], { layout: 'column', ...white });
    const sf = sub(lc04([card]), 'unlabeled icon');
    expect(sf).toHaveLength(5);
    expect(sf.every((x) => x.level === 'error' && x.detail.startsWith('unlabeled icon 1.'))).toBe(true);
  });

  it('icon row: labeled by adjacent short value text ("4.8 from 312 reviews"); a long sentence or a name without a number is not a label', () => {
    const stars = (y: number) => frame('Stars', [16, y, 120, 20], [0, 1, 2, 3, 4].map((i) => icon('lucide', [16 + i * 24, y, 20, 20], { color: '#F5B700' })), { layout: 'row' });
    const rating = frame('Rating', [16, 16, 360, 20], [stars(16), text('4,8 from 312 owner reviews', [144, 16, 200, 20], { color: '#101828' })], { layout: 'row' });
    expect(sub(lc04([rating]), 'unlabeled icon')).toEqual([]);
    const skor = frame('Score', [16, 16, 120, 90], [text('4,8', [16, 16, 60, 40], { size: 32, color: '#101828' }), stars(60), text('1.284 reviews', [16, 84, 100, 20], { color: '#475467' })], { layout: 'column' });
    expect(sub(lc04([skor]), 'unlabeled icon')).toEqual([]);
    const quote = 'The monthly plan keeps my laundry spending at a steady Rp 165.000 a month.';
    const card = frame('Card / Testimonial', [0, 0, 390, 200], [stars(16), text(quote, [16, 44, 358, 60], { color: '#101828' }), text('Bima Prasetyo', [16, 120, 200, 20], { color: '#101828' })], { layout: 'column', ...white });
    expect(sub(lc04([card]), 'unlabeled icon')).toHaveLength(5);
  });

  it('stars without a direct wrapper in the row: a name is not a label (error per icon); value text "4,8" in that row → labeled', () => {
    const starsAt = () => [0, 1, 2, 3, 4].map((i) => icon('lucide', [16 + i * 24, 16, 20, 20], { icon: 'star', color: '#F5B700' }));
    const row = frame('Review row', [16, 16, 360, 20], [...starsAt(), text('Bima Prasetyo', [140, 16, 120, 20], { color: '#101828' })], { layout: 'row' });
    expect(sub(lc04([row]), 'unlabeled icon')).toHaveLength(5);
    const rated = frame('Review row', [16, 16, 360, 20], [...starsAt(), text('4,8', [140, 16, 40, 20], { color: '#101828' })], { layout: 'row' });
    expect(sub(lc04([rated]), 'unlabeled icon')).toEqual([]);
  });

  it('Checkbox / drawn with a square icon: the icon = the border (#7D8798 passes, #D0D5DD 1.47:1)', () => {
    const cb = (c: string) => frame('Checkbox / Agree', [16, 16, 200, 24], [icon('lucide', [16, 16, 24, 24], { icon: 'square', color: c }), text('Agree', [48, 18, 100, 20], { color: '#101828' })], { layout: 'row' });
    expect(sub(lc04([cb('#7D8798')]), 'control border')).toEqual([]);
    expect(sub(lc04([cb('#D0D5DD')]), 'control border').map((x) => x.detail)).toEqual(['control border 1.47:1 (#D0D5DD on #FFFFFF)']);
  });

  it('labeled or exempt icons: Button / icon + text; tint wrapper + title; simple-icons; Status bar', () => {
    const btn = frame('Button / Save', [16, 16, 120, 44], [icon('lucide', [28, 28, 20, 20], { color: '#D0D5DD' }), text('Save', [52, 28, 60, 20], { color: '#101828' })], { layout: 'row' });
    const tint = frame('Icon holder', [16, 16, 40, 40], [icon('lucide', [24, 24, 24, 24], { color: '#D0D5DD' })], { layout: 'row', fills: [{ type: 'solid', color: '#F2F4F7' }] });
    const card = frame('Card', [0, 0, 390, 120], [tint, text('Shipping', [16, 64, 200, 20], { color: '#101828' })], { layout: 'column', ...white });
    const logo = icon('simple-icons', [16, 200, 24, 24], { color: '#D0D5DD' });
    const bar = frame('Status bar', [0, 300, 390, 44], [icon('lucide', [350, 310, 20, 20], { color: '#D0D5DD' })], { layout: 'row' });
    expect(sub(lc04([btn, card, logo, bar]), 'unlabeled icon')).toEqual([]);
  });

  it('missing scrim: text on a photo, multi-hue gradient, and over a blur ≥ 24 blob → warning; the Status bar clock is skipped', () => {
    const onPhoto = frame('Image / Hero', [0, 0, 390, 200], [text('Morning coffee', [16, 16, 200, 30], { color: '#FFFFFF' })], { layout: 'column', ...img });
    const f = sub(lc04([onPhoto]), 'scrim:');
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ level: 'warning', detail: 'scrim: text over a photo without a scrim (solid fill ≥ 0.5) "Morning coffee"' });
    expect(summarizeFindings(f).gate).toBe(0);
    const multi = { fills: [{ type: 'linear', angle: 90, stops: [{ offset: 0, color: '#1D4ED8' }, { offset: 1, color: '#7E22CE' }] }] };
    expect(sub(lc04([frame('Hero', [0, 0, 390, 200], [text('Title', [16, 16, 200, 30], { color: '#FFFFFF' })], { layout: 'column', ...multi })]), 'scrim:').map((x) => x.detail)).toEqual([
      'scrim: text over a gradient without a scrim (solid fill ≥ 0.5) "Title"',
    ]);
    // Contrast fails on a multi-hue gradient → one LC-04 finding (contrast), no second scrim warning.
    const orange = { fills: [{ type: 'linear', angle: 90, stops: [{ offset: 0, color: '#2563EB' }, { offset: 1, color: '#F97316' }] }] };
    const once = lc04([frame('Hero', [0, 0, 390, 200], [text('Title', [16, 16, 200, 30], { color: '#FFFFFF' })], { layout: 'column', ...orange })]);
    expect(once.map((x) => [x.level, x.detail.split(' ')[0]])).toEqual([['warning', 'contrast']]);
    const blob = rect('Blob', [0, 0, 120, 300], { position: 'absolute', fills: [{ type: 'solid', color: '#7C3AED' }], blur: 40 });
    const fx = frame('Hero', [0, 0, 390, 300], [blob, text('Title', [100, 100, 100, 20], { color: '#101828', position: 'absolute' })], { layout: 'none' });
    expect(sub(lc04([fx]), 'scrim:').map((x) => x.detail)).toEqual(['scrim: text over an effect without a scrim (solid fill ≥ 0.5) "Title"']);
    const bar = frame('Status bar', [0, 0, 390, 44], [text('09:41', [24, 12, 50, 20], { color: '#FFFFFF' })], { layout: 'row' });
    expect(sub(lc04([frame('Image / Hero', [0, 0, 390, 300], [bar], { layout: 'column', ...img })]), 'scrim:')).toEqual([]);
  });

  it('scrim present: solid rect alpha ≥ 0.5 covering the ink; solid fill over a photo on the same node; ellipse covering all four ink corners', () => {
    const scrim = rect('Scrim', [0, 100, 390, 100], { position: 'absolute', fills: [{ type: 'solid', color: '#00000080' }] });
    const hero = frame('Image / Hero', [0, 0, 390, 200], [scrim, text('Morning coffee', [16, 150, 200, 30], { color: '#FFFFFF', position: 'absolute' })], { layout: 'none', ...img });
    expect(sub(lc04([hero]), 'scrim:')).toEqual([]);
    const faint = rect('Scrim', [0, 100, 390, 100], { position: 'absolute', fills: [{ type: 'solid', color: '#000000' }], opacity: 0.3 });
    expect(sub(lc04([frame('Image / Hero', [0, 0, 390, 200], [faint, text('Morning coffee', [16, 150, 200, 30], { color: '#FFFFFF', position: 'absolute' })], { layout: 'none', ...img })]), 'scrim:')).toHaveLength(1);
    const layered = { fills: [img.fills[0], { type: 'solid', color: '#0000008C' }] };
    expect(sub(lc04([frame('Image / Hero', [0, 0, 390, 200], [text('Morning coffee', [16, 16, 200, 30], { color: '#FFFFFF' })], { layout: 'column', ...layered })]), 'scrim:')).toEqual([]);
    const disc = (r: R) => ({ type: 'ellipse', id: nid(), name: 'Disc', position: 'absolute', fills: [{ type: 'solid', color: '#000000B3' }], _r: r });
    const inDisc = frame('Image / Hero', [0, 0, 390, 300], [disc([50, 50, 300, 200]), text('Coffee', [150, 135, 100, 30], { color: '#FFFFFF', position: 'absolute' })], { layout: 'none', ...img });
    expect(sub(lc04([inDisc]), 'scrim:')).toEqual([]);
    const edgeDisc = frame('Image / Hero', [0, 0, 390, 300], [disc([50, 50, 300, 200]), text('Coffee', [55, 55, 100, 30], { color: '#FFFFFF', position: 'absolute' })], { layout: 'none', ...img });
    expect(sub(lc04([edgeDisc]), 'scrim:')).toHaveLength(1);
  });

  it('single-hue gradient: no scrim warning, worst-stop contrast is still judged', () => {
    const tint = { fills: [{ type: 'linear', angle: 90, stops: [{ offset: 0, color: '#1E3A8A' }, { offset: 1, color: '#93C5FD' }] }] };
    const f = lc04([frame('Hero', [0, 0, 390, 200], [text('Title', [16, 16, 200, 30], { color: '#FFFFFF' })], { layout: 'column', ...tint })]);
    expect(sub(f, 'scrim:')).toEqual([]);
    expect(sub(f, 'contrast').map((x) => x.level)).toEqual(['warning']);
  });
});

describe('LC-23 gap between text and badge/button/icon', () => {
  const rowWith = (gapPx: number, name = 'Row') =>
    frame(name, [0, 0, 300, 24], [text('Milk coffee', [0, 2, 100, 20], { _ink: [0, 2, 100, 20] }), badgeOf('New', [100 + gapPx, 0, 50, 24])], { layout: 'row' });
  it('positive: gap 4 → warning', () => {
    const f = only(run(clean([rowWith(4)])), 'LC-23');
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ level: 'warning' });
    expect(f[0]!.detail).toContain('4px gap');
  });
  it('negative: gap 12; inside Button /; icon < 20', () => {
    expect(only(run(clean([rowWith(12)])), 'LC-23')).toEqual([]);
    expect(only(run(clean([frame('Button / Send', [0, 0, 300, 40], [rowWith(4, 'Fill')], { layout: 'row' })])), 'LC-23')).toEqual([]);
    const i = { type: 'icon', id: nid(), name: 'Glyph', lib: 'lucide', icon: 'check', size: 16, _r: [104, 4, 16, 16] };
    expect(only(run(clean([frame('Row', [0, 0, 300, 24], [text('Coffee', [0, 2, 100, 20]), i], { layout: 'row' })])), 'LC-23')).toEqual([]);
  });
});

describe('LC-24 badge proportion in a row', () => {
  const rowWith = (badgeH: number, wrapper = false) => {
    const b = badgeOf('Up next', [250, 0, 80, badgeH]);
    const kids = [frame('Copy', [0, 0, 200, 40], [text('Conversation', [0, 0, 200, 20], { size: 14, lineHeight: 20, _lh: 20 }), text('Unit 4', [0, 20, 200, 20], { size: 14, _lh: 20 })]), wrapper ? frame('Status', [250, 0, 100, badgeH], [b], { layout: 'row' }) : b];
    return { b, spec: clean([frame('Item', [0, 0, 350, 40], kids, { layout: 'row', gap: 12 })]) };
  };
  it('positive: 24 badge beside a line-height 20 title (also through a wrapper)', () => {
    for (const w of [false, true]) {
      const { b, spec } = rowWith(24, w);
      const f = only(run(spec), 'LC-24');
      expect(f).toHaveLength(1);
      expect(f[0]).toMatchObject({ level: 'warning', nodeId: b.id });
      expect(f[0]!.detail).toContain('height 24 > line-height 20');
    }
  });
  it('negative: sm 20 badge; badge in a column', () => {
    expect(only(run(rowWith(20).spec), 'LC-24')).toEqual([]);
    const col = frame('Legend', [0, 0, 200, 80], [text('Study minutes', [0, 0, 200, 20], { _lh: 20 }), badgeOf('+20', [0, 24, 60, 24])]);
    expect(only(run(clean([col])), 'LC-24')).toEqual([]);
  });
});

describe('LC-18 nested cards', () => {
  const inner = (extra: Loose) => frame('Inner card', [16, 16, 200, 80], [text('A', [32, 32, 50, 20]), text('B', [32, 52, 50, 20])], { padding: 16, ...extra });
  it('positive: outlined card inside a shadowed card', () => {
    const k = inner({ stroke: { color: '#E4E7EC', width: 1, align: 'inside' } });
    const outer = frame('Card', [0, 0, 232, 160], [k, text('C', [16, 100, 50, 20])], { padding: 16, ...solidFill('#FFFFFF'), shadows: [{ x: 0, y: 4, blur: 16, color: '#10182814' }] });
    const f = only(run(clean([outer])), 'LC-18');
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ level: 'warning', nodeId: k.id });
  });
  it('negative: tint area without outline/shadow inside a card; one-sided line', () => {
    const outer = (k: Loose) => frame('Card', [0, 0, 232, 160], [k, text('C', [16, 100, 50, 20])], { padding: 16, stroke: { color: '#E4E7EC', width: 1, align: 'inside' } });
    expect(only(run(clean([outer(inner(solidFill('#F6F7F9')))])), 'LC-18')).toEqual([]);
    expect(only(run(clean([outer(inner({ stroke: { color: '#E4E7EC', width: 1, align: 'inside', sides: ['bottom'] } }))])), 'LC-18')).toEqual([]);
  });
});

describe('LC-25 concentric radius', () => {
  const card = (ri: number, ro = 20, pad = 12) => {
    const c = frame('Glyph', [pad, pad, 40, 40], [], { radius: ri, ...solidFill('#E6F2F1') });
    return { c, spec: clean([frame('Item', [0, 0, 300, 64], [c, text('Title', [64, 22, 100, 20])], { layout: 'row', padding: pad, radius: ro, ...solidFill('#FFFFFF') })]) };
  };
  it('positive: outer 12, inner 12, padding 12', () => {
    const { c, spec } = card(12, 12);
    const f = only(run(spec), 'LC-25');
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ level: 'warning', nodeId: c.id });
    expect(f[0]!.detail).toContain('radius 12 at top left corner of Item (radius 12, padding 12)');
  });
  it('negative: outer = inner + padding; full-round parent; padding > 24', () => {
    expect(only(run(card(8, 20).spec), 'LC-25')).toEqual([]);
    expect(only(run(card(8, 9999).spec), 'LC-25')).toEqual([]);
    expect(only(run(card(8, 12, 32).spec), 'LC-25')).toEqual([]);
  });
});

describe('LC-26 heading rhythm', () => {
  const col = (above: number, below: number, prev: Loose) => {
    const h = text('Lesson of the day', [0, 0, 0, 0], { size: 20, weight: 600 });
    const y1 = 100 + above;
    h._r = [0, y1, 300, 28];
    return { h, spec: clean([frame('Content', [0, 0, 350, 400], [prev, h, frame('List', [0, y1 + 28 + below, 350, 100], [text('Item', [0, y1 + 28 + below, 100, 20])])])]) };
  };
  const card = () => frame('Card', [0, 0, 350, 100], [text('Weekly target', [0, 0, 200, 20], { size: 16 }), text('90 out of 150', [0, 24, 200, 20])]);
  it('positive: space above 24 = below 24', () => {
    const { h, spec } = col(24, 24, card());
    const f = only(run(spec), 'LC-26');
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ level: 'warning', nodeId: h.id });
  });
  it('negative: above 32 > below 12; preceded by an overline; price value', () => {
    expect(only(run(col(32, 12, card()).spec), 'LC-26')).toEqual([]);
    expect(only(run(col(8, 16, text('HOW IT WORKS', [0, 80, 100, 20], { size: 12 })).spec), 'LC-26')).toEqual([]);
    const { h, spec } = col(8, 8, card());
    h.content = 'Rp 79.000';
    expect(only(run(spec), 'LC-26')).toEqual([]);
  });
});

describe('LC-27/28/29/30 typography and punctuation', () => {
  it('LC-27: 7 sizes → warning; 6 → none', () => {
    const sizes = (n: number) => clean(Array.from({ length: n }, (_, i) => text(`T${i}`, [0, i * 30, 100, 20], { size: 12 + i * 2 })));
    expect(only(run(sizes(7)), 'LC-27')).toHaveLength(1);
    expect(only(run(sizes(6)), 'LC-27')).toEqual([]);
  });
  it('LC-28: average > 80 characters per line', () => {
    const long = 'a'.repeat(200);
    expect(only(run(clean([text(long, [0, 0, 380, 40], { _lines: 2 })])), 'LC-28')).toHaveLength(1);
    expect(only(run(clean([text('a'.repeat(120), [0, 0, 380, 40], { _lines: 2 })])), 'LC-28')).toEqual([]);
  });
  it('LC-29: weight < 400 below 18px', () => {
    expect(only(run(clean([text('Thin', [0, 0, 100, 20], { weight: 300 })])), 'LC-29')).toHaveLength(1);
    expect(only(run(clean([text('Thin large', [0, 0, 300, 40], { weight: 300, size: 32 })])), 'LC-29')).toEqual([]);
  });
  it.each(['09.00-10.00', '09:00 - 10:00', 'Rp 50-100 k', '5-10 minutes', 'Loading...'])('LC-30 positive %j', (s) => {
    expect(only(run(clean([text(s, [0, 0, 200, 20])])), 'LC-30')).toHaveLength(1);
  });
  it.each(['2026-11-18', '0812-3456-7890', 'PO-2611-084', 'SKU B-12', 'A1-B2', '09.00–10.00', 'Loading…'])('LC-30 negative %j', (s) => {
    expect(only(run(clean([text(s, [0, 0, 200, 20])])), 'LC-30')).toEqual([]);
  });
  it('LC-30: "..." in mono text (code snippet) is not counted', () => {
    expect(only(run(clean([text('fetch(url, ...)', [0, 0, 200, 20], { family: 'JetBrains Mono' })])), 'LC-30')).toEqual([]);
  });
});

describe('warning cap per rule per board', () => {
  it('12 texts of weight 300 at size 14 → 3 LC-29 findings, third one "(+9 similar)", detail ≤ 120', () => {
    const kids = Array.from({ length: 12 }, (_, i) => text(`Thin item number ${i + 1} with a description long enough to be cut off neatly here`, [0, i * 24, 380, 20], { weight: 300 }));
    const f = only(run(clean(kids)), 'LC-29');
    expect(f).toHaveLength(3);
    expect(f[2]!.detail.endsWith('(+9 similar)')).toBe(true);
    expect(f[0]!.detail.endsWith('similar)')).toBe(false);
    for (const x of f) expect([...x.detail].length).toBeLessThanOrEqual(120);
  });
  it('errors are not capped', () => {
    const kids = Array.from({ length: 5 }, (_, i) => text(`Gray ${i}`, [0, i * 24, 100, 20], { color: '#D0D5DD' }));
    expect(only(run(clean(kids)), 'LC-04')).toHaveLength(5);
  });
});

describe('LC-32 stale instance references (AD-12)', () => {
  const stored = (overrides?: Loose) =>
    LakarDocument.parse({
      schemaVersion: SCHEMA_VERSION,
      id: 'Docu0001',
      rev: 1,
      pages: [
        {
          id: 'Page0001',
          name: 'Page 1',
          children: [
            {
              type: 'board',
              id: 'Brd00001',
              name: 'Home',
              x: 0,
              y: 0,
              width: 390,
              height: 844,
              screen: 'mobile',
              children: [
                {
                  type: 'frame',
                  id: 'Mst00001',
                  name: 'Card',
                  layout: 'column',
                  padding: 12,
                  component: { props: [], slots: [] },
                  children: [{ type: 'text', id: 'Txt00001', name: 'Copy', content: 'Hello', size: 14, color: '#101828' }],
                },
                { type: 'instance', id: 'Ins00001', name: 'Card / A', componentId: 'Mst00001', ...(overrides ? { overrides } : {}) },
              ],
            },
          ],
        },
      ],
    });
  const measure: BoardMeasure = {
    width: 390,
    height: 844,
    nodes: [
      { id: 'Mst00001', x: 0, y: 0, width: 390, height: 44 },
      { id: 'Txt00001', x: 12, y: 12, width: 100, height: 20 },
      { id: 'Ins00001', x: 0, y: 60, width: 390, height: 44 },
      { id: 'Ins00001/Txt00001', x: 12, y: 72, width: 100, height: 20 },
    ],
    texts: [],
  };
  const check = (overrides?: Loose) => checkBoard({ doc: resolveDocument(stored(overrides)), boardId: 'Brd00001', measure });

  it('instance without stale references: no LC-32', () => {
    expect(only(check({ Txt00001: { content: 'Hi' } }), 'LC-32')).toEqual([]);
  });

  it('orphan override → one LC-32 warning on the instance, gate stays 0', () => {
    const f = check({ Gone0001: { content: 'x' }, Txt00001: { content: 'Hi' } });
    const lc32 = only(f, 'LC-32');
    expect(lc32).toEqual([expect.objectContaining({ level: 'warning', nodeId: 'Ins00001', nodeName: 'Card / A' })]);
    expect(lc32[0]!.detail).toContain('override Gone0001');
    expect(summarizeFindings(f).gate).toBe(0);
  });

  it('synthetic document without resolveDocument: LC-32 does not appear (no expansion report)', () => {
    expect(rules(run(clean([text('Hello', [0, 0, 100, 20], { color: '#101828' })])))).not.toContain('LC-32');
  });
});

describe('LC-32 per board (AD-12)', () => {
  it('two boards: each board only gets LC-32 for its own instances', () => {
    const board = (id: string, x: number, children: Loose[]) => ({ type: 'board', id, name: id, x, y: 0, width: 390, height: 844, screen: 'mobile', children });
    const m = { type: 'frame', id: 'Mst00001', name: 'Card', layout: 'column', component: { props: [], slots: [] }, children: [{ type: 'text', id: 'Txt00001', name: 'Copy', content: 'Hello', size: 14, color: '#101828' }] };
    const doc = resolveDocument(
      LakarDocument.parse({
        schemaVersion: SCHEMA_VERSION,
        id: 'Docu0001',
        rev: 1,
        pages: [
          {
            id: 'Page0001',
            name: 'Page 1',
            children: [
              board('Brd00001', 0, [m, { type: 'instance', id: 'Ins00001', name: 'A', componentId: 'Mst00001', overrides: { Gone0001: { content: 'x' } } }]),
              board('Brd00002', 500, [{ type: 'instance', id: 'Ins00002', name: 'B', componentId: 'Mst00001' }]),
            ],
          },
        ],
      }),
    );
    const measure = (ids: string[]): BoardMeasure => ({ width: 390, height: 844, nodes: ids.map((id, i) => ({ id, x: 0, y: i * 50, width: 390, height: 44 })), texts: [] });
    const a = only(checkBoard({ doc, boardId: 'Brd00001', measure: measure(['Mst00001', 'Txt00001', 'Ins00001', 'Ins00001/Txt00001']) }), 'LC-32');
    const b = only(checkBoard({ doc, boardId: 'Brd00002', measure: measure(['Ins00002', 'Ins00002/Txt00001']) }), 'LC-32');
    expect(a.map((f) => f.nodeId)).toEqual(['Ins00001']);
    expect(b).toEqual([]);
  });
});

// ===========================================================================
// G1 structural rules (story 4): LC-13, LC-14, LC-15, LC-16, LC-21, LC-22.
// ===========================================================================

const paint = (c = '#FFFFFF') => ({ fills: [{ type: 'solid', color: c }] });
const icon = (lib: string, r: R, extra: Loose = {}): Loose => ({ type: 'icon', id: nid(), name: `Icon / ${lib}`, lib, icon: 'check', size: r[2], ...extra, _r: r });
const path = (name: string, r: R, extra: Loose = {}): Loose => ({ type: 'path', id: nid(), name, d: 'M0 0L10 10', viewBox: [0, 0, 24, 24], ...paint('#111111'), ...extra, _r: r });

describe('LC-13 default layer name (info)', () => {
  it.each(['Rectangle 2', 'Group', 'svg12', 'Frame', 'Ellipse 3', 'Path', 'Image', 'Vector 7'])('positive %j', (name) => {
    const f = only(runAll(clean([rect(name, [0, 0, 100, 20], paint())])), 'LC-13');
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ level: 'info', nodeName: name });
  });
  it.each(['Image / Room', 'Copy', 'Large rectangle', 'Card / Price', 'Icon / lucide / check'])('negative %j', (name) => {
    expect(only(runAll(clean([rect(name, [0, 0, 100, 20], paint())])), 'LC-13')).toEqual([]);
  });
  it('a board with a default name is also reported', () => {
    expect(only(runAll(clean([], { name: 'Board 1' })), 'LC-13').map((f) => f.nodeName)).toEqual(['Board 1']);
  });
  it('max 3 info per board; third one "(+n similar)"', () => {
    const f = only(runAll(clean(Array.from({ length: 5 }, (_, i) => rect(`Rectangle ${i}`, [0, i * 30, 100, 20], paint())))), 'LC-13');
    expect(f).toHaveLength(3);
    expect(f[2]!.detail.endsWith('(+2 similar)')).toBe(true);
    expect(f[0]!.detail.endsWith('similar)')).toBe(false);
  });
});

describe('LC-14 absolute inside flex', () => {
  const abs = { position: 'absolute' };
  it('positive: absolute child in a row/column frame and in a board', () => {
    const kids = [
      frame('Row', [0, 0, 390, 40], [rect('Dot', [10, 10, 8, 8], { ...paint('#F00000'), ...abs })], { layout: 'row' }),
      frame('Column', [0, 40, 390, 200], [rect('Badge', [10, 50, 20, 20], { ...paint('#F00000'), ...abs })]),
      rect('Bottom bar', [0, 780, 390, 64], { ...paint(), ...abs }),
    ];
    const f = only(runAll(clean(kids)), 'LC-14');
    expect(f.map((x) => x.nodeName)).toEqual(['Dot', 'Badge', 'Bottom bar']);
    expect(f.every((x) => x.level === 'warning')).toBe(true);
    expect(f[0]!.detail).toContain('row layout Row');
    expect(f[2]!.detail).toContain('board');
  });
  it('negative: Overlay /, Crop /, Status bar, Home indicator, layout none parent, Overlay/Crop ancestor', () => {
    const kids = [
      frame('Overlay / Tab bar', [0, 780, 390, 64], [rect('Fill', [0, 780, 10, 10], { ...paint(), ...abs })], { ...abs, ...paint() }),
      frame('Crop / Effect', [0, 0, 390, 300], [rect('Blob', [0, 0, 200, 200], { ...paint('#FF0000'), ...abs })], { ...abs, clip: true }),
      rect('Status bar', [0, 0, 390, 44], abs),
      rect('Home indicator', [128, 830, 134, 5], { ...paint('#000000'), ...abs }),
      frame('Avatar', [0, 300, 48, 48], [rect('Dot', [36, 300, 12, 12], { ...paint('#00AA00'), ...abs })], { layout: 'none' }),
    ];
    expect(only(runAll(clean(kids)), 'LC-14')).toEqual([]);
  });
});

describe('LC-15 > 1 UI icon library', () => {
  it('lucide + another library (cast fixture) → 1 warning on the board', () => {
    const f = only(runAll(clean([icon('lucide', [0, 0, 24, 24]), icon('lucide', [30, 0, 24, 24]), icon('phosphor', [60, 0, 24, 24])])), 'LC-15');
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ level: 'warning', nodeName: 'Home', detail: '2 UI icon libraries: lucide 2, phosphor 1' });
  });
  it('lucide + simple-icons (logo) → none', () => {
    expect(only(runAll(clean([icon('lucide', [0, 0, 24, 24]), icon('simple-icons', [30, 0, 24, 24])])), 'LC-15')).toEqual([]);
  });
});

describe('LC-16 icon drawn by hand (error, not a gate)', () => {
  it('24×24 path named "Check" → error, summary gate does not grow', () => {
    const f = runAll(clean([path('Check', [0, 0, 24, 24])]));
    const lc16 = only(f, 'LC-16');
    expect(lc16).toHaveLength(1);
    expect(lc16[0]).toMatchObject({ level: 'error', nodeName: 'Check' });
    expect(lc16[0]!.detail).toBe('path 24×24 "Check" drawn by hand');
    const s = summarizeFindings(f);
    expect(s.error).toBe(1);
    expect(s.gate).toBe(0);
  });
  it('32 × 32 limit (+0.5); without measured size → numeric width/height, then viewBox', () => {
    expect(only(runAll(clean([path('Small icon', [0, 0, 32.4, 32])])), 'LC-16')).toHaveLength(1);
    expect(only(runAll(clean([path('Large icon', [0, 0, 33, 24])])), 'LC-16')).toEqual([]);
    const unmeasured = (extra: Loose) => {
      const { _r, ...p } = path('Unmeasured', [0, 0, 0, 0], extra);
      return only(runAll(clean([p])), 'LC-16').map((f) => f.detail);
    };
    // Fallback 1: numeric width/height (wins over viewBox).
    expect(unmeasured({ width: 20, height: 20, viewBox: [0, 0, 100, 100] })).toEqual(['path 20×20 "Unmeasured" drawn by hand']);
    expect(unmeasured({ width: 48, height: 48, viewBox: [0, 0, 24, 24] })).toEqual([]);
    // Fallback 2: viewBox when width/height are not numbers.
    expect(unmeasured({ width: 'hug', viewBox: [0, 0, 24, 24] })).toEqual(['path 24×24 "Unmeasured" drawn by hand']);
    expect(unmeasured({ viewBox: [0, 0, 64, 64] })).toEqual([]);
  });
  it('negative: hidden path (opacity 0, or completely outside the clip/board)', () => {
    const kids = [
      path('Check 0', [0, 0, 24, 24], { opacity: 0 }),
      path('Off the board', [500, 0, 24, 24], { position: 'absolute' }),
      frame('Box', [0, 40, 40, 40], [path('Fully clipped', [60, 40, 24, 24], { position: 'absolute' })], { clip: true, layout: 'none' }),
    ];
    expect(only(runAll(clean(kids)), 'LC-16')).toEqual([]);
  });
  it('negative: Chart /, Shape /, 88×32 path', () => {
    const kids = [path('Chart / Line', [0, 0, 24, 24]), path('Shape / Wave', [0, 30, 24, 24]), path('Sparkline', [0, 60, 88, 32])];
    expect(only(runAll(clean(kids)), 'LC-16')).toEqual([]);
  });
});

describe('LC-21 structural', () => {
  const lc21 = (f: Finding[], prefix: string) => only(f, 'LC-21').filter((x) => x.detail.startsWith(prefix));
  it('radius: 4 visible values besides 0 and full → 1 warning on the board', () => {
    const kids = [4, 8, 12, 20].map((r, i) => rect(`Card ${i}`, [0, i * 100, 200, 80], { ...paint('#EEEEEE'), radius: r }));
    const f = lc21(runAll(clean(kids)), 'radius:');
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ level: 'warning', nodeName: 'Home', detail: 'radius: 4 values (4, 8, 12, 20)' });
  });
  it('radius: 3 values + pill/circle, split tuples, unpainted nodes → none', () => {
    const kids = [
      rect('Card', [0, 0, 200, 80], { ...paint('#EEEEEE'), radius: [8, 8, 0, 0] }),
      rect('Panel', [0, 100, 200, 80], { ...paint('#EEEEEE'), radius: 12 }),
      rect('Button', [0, 200, 200, 40], { ...paint('#EEEEEE'), radius: 16 }),
      rect('Pill', [0, 300, 100, 32], { ...paint('#EEEEEE'), radius: 16 }),
      rect('Avatar', [0, 400, 48, 48], { ...paint('#EEEEEE'), radius: 999 }),
      frame('No paint', [0, 500, 200, 80], [text('Fill', [0, 500, 50, 20])], { radius: 6 }),
    ];
    expect(lc21(runAll(clean(kids)), 'radius:')).toEqual([]);
  });
  it('empty spacer: frame without children and paint, or rect without paint, flow child → warning', () => {
    const kids = [
      text('Top', [0, 0, 100, 20]),
      frame('Spacer', [0, 20, 390, 24], []),
      rect('Spacer 2', [0, 44, 390, 16], { fills: [{ type: 'solid', color: '#FFFFFF00' }] }),
      text('Below', [0, 60, 100, 20]),
      // An empty 0×0 frame takes no space: not a spacer.
      frame('Fill', [0, 80, 0, 0], [], { layout: 'row' }),
    ];
    const f = lc21(runAll(clean(kids)), 'empty spacer:');
    expect(f.map((x) => x.nodeName)).toEqual(['Spacer', 'Spacer 2']);
  });
  it('empty spacer: Image /, absolute, frame with fill/stroke/shadow → none', () => {
    const kids = [
      frame('Image / Room', [0, 0, 390, 200], []),
      frame('Decor', [0, 200, 390, 24], [], { position: 'absolute' }),
      frame('Line', [0, 224, 390, 1], [], paint('#E5E7EB')),
      frame('Border', [0, 230, 390, 40], [], { stroke: { color: '#E5E7EB', width: 1, align: 'inside' } }),
      frame('Shadow', [0, 280, 390, 40], [], { shadows: [{ x: 0, y: 2, blur: 8, color: '#0000001A' }] }),
    ];
    expect(lc21(runAll(clean(kids)), 'empty spacer:')).toEqual([]);
  });
  it('double padding: mobile board, unpainted frame as wide as the padded parent content under a padded ancestor → warning', () => {
    const inner = frame('List', [20, 0, 350, 100], [text('Item', [40, 0, 100, 20])], { padding: [0, 20] });
    const kids = [frame('Screen', [0, 0, 390, 844], [inner], { padding: 20, ...paint('#F8F8F8') })];
    const f = lc21(runAll(clean(kids)), 'doubled padding:');
    expect(f).toHaveLength(1);
    expect(f[0]!.nodeName).toBe('List');
    expect(f[0]!.detail).toContain('left padding 20 inside left padding 20 of Screen');
  });
  it('double padding: ancestors above a painted wrapper do not count; app/landing board, painted card, component → none', () => {
    const card = (name: string, extra: Loose) => frame(name, [20, 0, 350, 100], [text('Fill', [40, 0, 100, 20])], { padding: 16, ...extra });
    const screen = (kid: Loose) => [frame('Screen', [0, 0, 390, 844], [kid], { padding: 20 })];
    // Painted card and component: not double padding.
    expect(lc21(runAll(clean(screen(card('Card', paint('#FFFFFF'))))), 'doubled padding:')).toEqual([]);
    expect(lc21(runAll(clean(screen(card('Button / Primary', {})))), 'doubled padding:')).toEqual([]);
    // App/landing board.
    expect(lc21(runAll(clean(screen(card('List', {})), { screen: 'app', width: 1440, height: 900 })), 'doubled padding:')).toEqual([]);
    // A frame as wide as a painted card content (padding 0) in a padded screen: first painted ancestor = the card (no side padding) → stop.
    const inner = frame('Row', [20, 0, 350, 40], [text('Fill', [36, 0, 50, 20])], { padding: [0, 16] });
    const painted = frame('Card', [20, 0, 350, 100], [inner], paint('#FFFFFF'));
    expect(lc21(runAll(clean(screen(painted))), 'doubled padding:')).toEqual([]);
    // A frame narrower than the parent content → not full width.
    expect(lc21(runAll(clean(screen(frame('Narrow', [20, 0, 200, 100], [text('Fill', [40, 0, 50, 20])], { padding: 16 })))), 'doubled padding:')).toEqual([]);
  });
  it('text in table rows: ≥ 3 aligned row rows with direct text → warning per row', () => {
    const row = (y: number) =>
      frame('Row', [0, y, 390, 44], [text('Name', [0, y, 120, 20]), text('Status', [130, y, 100, 20]), text('Rp 10.000', [240, y, 100, 20])], { layout: 'row' });
    const f = lc21(runAll(clean([frame('Table', [0, 0, 390, 200], [row(0), row(44), row(88), row(132)])])), 'text in table row:');
    expect(f).toHaveLength(3);
    expect(f[2]!.detail.endsWith('(+1 similar)')).toBe(true);
    expect(f[0]!.detail).toContain('3 texts directly in the row (4 aligned rows in Table)');
  });
  it('text in table rows: icon+text+control list, framed cells, unaligned columns, < 3 rows → none', () => {
    const list = (y: number) =>
      frame('Item', [0, y, 390, 44], [icon('lucide', [0, y, 24, 24]), text('Notifications', [32, y, 200, 20]), rect('Toggle', [340, y, 44, 24], paint('#00AA00'))], { layout: 'row' });
    const cells = (y: number) =>
      frame('Row', [0, y, 390, 44], ['Name', 'Status', 'Price'].map((t, i) => frame(`Cell / ${t}`, [i * 130, y, 120, 44], [text(t, [i * 130, y, 100, 20])])), { layout: 'row' });
    const ragged = (y: number, dx: number) =>
      frame('Row', [0, y, 390, 44], [text('Name', [0, y, 120, 20]), text('Status', [130 + dx, y, 100, 20]), text('Price', [240, y, 100, 20])], { layout: 'row' });
    // Queue list: number (1 loose text) + initials avatar + text stack + status → not a table.
    const queue = (y: number) =>
      frame('Queue', [0, y, 390, 56], [
        text('02', [0, y, 20, 20]),
        frame('Avatar', [28, y, 40, 40], [text('FK', [36, y, 20, 20])], paint('#EEEEEE')),
        frame('Copy', [76, y, 200, 40], [text('Dawn', [76, y, 100, 20]), text('11.30', [76, y + 20, 100, 20])]),
        frame('Status', [290, y, 100, 40], [text('Waiting', [290, y, 80, 20])]),
      ], { layout: 'row' });
    const check = (kids: Loose[]) => lc21(runAll(clean([frame('List', [0, 0, 390, 400], kids)])), 'text in table row:');
    expect(check([queue(0), queue(56), queue(112)])).toEqual([]);
    expect(check([list(0), list(44), list(88)])).toEqual([]);
    expect(check([cells(0), cells(44), cells(88)])).toEqual([]);
    expect(check([ragged(0, 0), ragged(44, 6), ragged(88, 12)])).toEqual([]);
    expect(check([ragged(0, 0), ragged(44, 0)])).toEqual([]);
  });
  it('effect areas: two separate areas (mesh + blur blob) → 1 warning on the board', () => {
    const mesh = { fills: [{ type: 'mesh', columns: 2, rows: 2, colors: ['#FF0000', '#00FF00', '#0000FF', '#FFFF00'] }] };
    const kids = [rect('Hero mesh', [0, 0, 390, 300], mesh), rect('Blob', [100, 500, 200, 200], { ...paint('#7C3AED'), blur: 60 })];
    const f = lc21(runAll(clean(kids)), 'effect areas:');
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ nodeName: 'Home', detail: 'effect areas: 2 separate areas ("Hero mesh", "Blob")' });
    // Area label = the largest effect node: a small blob intersecting the mesh does not replace the mesh name.
    const withSmall = [rect('Blur dot', [0, 0, 60, 60], { ...paint('#22C55E'), blur: 30 }), ...kids];
    expect(lc21(runAll(clean(withSmall)), 'effect areas:')[0]!.detail).toBe('effect areas: 2 separate areas ("Hero mesh", "Blob")');
  });
  it('effect areas: a large multi-hue gradient = effect; one stacked/nested area, single-hue/scrim gradient, small ring → none', () => {
    const conic = { fills: [{ type: 'conic', stops: [{ offset: 0, color: '#FF0000' }, { offset: 1, color: '#0000FF' }] }] };
    const oneHue = { fills: [{ type: 'linear', angle: 90, stops: [{ offset: 0, color: '#2563EB' }, { offset: 1, color: '#1E40AF' }] }] };
    const scrim = { fills: [{ type: 'linear', angle: 180, stops: [{ offset: 0, color: '#00000000' }, { offset: 1, color: '#000000CC' }] }] };
    const mesh = { fills: [{ type: 'mesh', columns: 2, rows: 2, colors: ['#FF0000', '#00FF00', '#0000FF', '#FFFF00'] }] };
    // A nested effect area + intersecting blob = one area; a single-hue gradient and a scrim elsewhere are not effects.
    const field = frame('Crop / Effect', [0, 0, 390, 300], [rect('Mesh', [0, 0, 390, 300], mesh), rect('Blob', [200, 100, 150, 150], { ...paint('#F97316'), blur: 40, position: 'absolute' })], { clip: true, layout: 'none' });
    const kids = [field, rect('Blue card', [0, 320, 390, 300], oneHue), rect('Scrim', [0, 640, 390, 200], scrim), rect('Ring', [10, 700, 40, 40], conic)];
    expect(lc21(runAll(clean(kids)), 'effect areas:')).toEqual([]);
    // Two non-intersecting blur blobs in opposite corners of one `Crop /` or one clip frame = one area.
    const blob = (name: string, r: R) => rect(name, r, { ...paint('#F97316'), blur: 40, position: 'absolute' });
    for (const wrap of [{ name: 'Crop / Effect', extra: { clip: true } }, { name: 'Hero', extra: { clip: true } }]) {
      const box = frame(wrap.name, [0, 0, 390, 400], [blob('Top left blob', [0, 0, 100, 100]), blob('Bottom right blob', [290, 300, 100, 100])], { layout: 'none', ...wrap.extra });
      expect(lc21(runAll(clean([box])), 'effect areas:'), wrap.name).toEqual([]);
    }
    // A large multi-hue conic (≥ 20% of the screen) outside the first area → second area.
    expect(lc21(runAll(clean([field, rect('Conic backdrop', [0, 400, 390, 300], conic)])), 'effect areas:')).toHaveLength(1);
  });
});

describe('LC-22 convention node count (info)', () => {
  it('board with Crop/Overlay/Scroll/Ekstra → one info', () => {
    const kids = [
      frame('Scroll / Body', [0, 0, 390, 700], [frame('Crop / Effect', [0, 0, 390, 200], [], paint('#EEEEEE')), frame('Ekstra / Testimonial', [0, 200, 390, 200], [text('Fill', [0, 200, 50, 20])])]),
      frame('Overlay / Tab bar', [0, 780, 390, 64], [], { position: 'absolute', ...paint() }),
    ];
    const f = only(runAll(clean(kids)), 'LC-22');
    expect(f).toEqual([
      { level: 'info', rule: 'LC-22', nodeId: expect.any(String), nodeName: 'Home', detail: 'Crop 1, Overlay 1, Scroll 1, Ekstra 1', expected: 'mention in the artifact conventions: (limits Crop ≤ 2, Ekstra ≤ 1 per board)' },
    ]);
  });
  it('`Extra /` counts like the older `Ekstra /`', () => {
    const kids = ['Extra / Logos', 'Ekstra / Testimonial'].map((n, i) => frame(n, [0, i * 200, 390, 200], [text('Fill', [0, i * 200, 50, 20])]));
    expect(only(runAll(clean(kids)), 'LC-22')[0]!.detail).toBe('Crop 0, Overlay 0, Scroll 0, Ekstra 2');
  });
  it('board without convention nodes → no finding', () => {
    expect(only(runAll(clean([text('Hello', [0, 0, 100, 20])])), 'LC-22')).toEqual([]);
  });
  it('level order: error → warning → info', () => {
    const f = runAll(clean([rect('Rectangle', [0, 0, 100, 20], { position: 'absolute', ...paint() }), path('Check', [0, 40, 24, 24]), frame('Overlay / X', [0, 800, 390, 44], [], { position: 'absolute', ...paint() })]));
    const levels = f.map((x) => x.level);
    expect(levels).toEqual([...levels].sort((a, b) => ['error', 'warning', 'info'].indexOf(a) - ['error', 'warning', 'info'].indexOf(b)));
    // Within a level: document order (board LC-22 before node LC-13).
    expect(rules(f)).toEqual(['LC-16', 'LC-14', 'LC-22', 'LC-13']);
  });
});

// ===========================================================================
// G1 typography and spacing (story 5): LC-03, LC-06, LC-07, LC-08, LC-09, LC-10 (warning, no gate).
// ===========================================================================

const landing = (children: Loose[]): BoardSpec => ({ children, screen: 'landing', width: 1440, height: 900 });
const app = (children: Loose[]): BoardSpec => ({ children, screen: 'app', width: 1440, height: 900 });
const PARA = 'We help small shops record their stock and daily sales with no hassle';

describe('LC-03 fixed text at risk of overflowing', () => {
  it("positive: wrap:'fixed' measured at 2 lines → warning", () => {
    const f = only(runAll(clean([text('Palm sugar milk tea', [0, 0, 100, 40], { name: 'Title', wrap: 'fixed', _lines: 2, _lh: 20 })])), 'LC-03');
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ level: 'warning', nodeName: 'Title', expected: `wrap:'wrap' with a fill/numeric width, or give room` });
    expect(f[0]!.detail.startsWith('wrap fixed: 2 lines')).toBe(true);
    expect(summarizeFindings(f).gate).toBe(0);
  });
  it('positive: ink passes the box > 1px (left/right); lines × line-height passes the box height', () => {
    const wide = only(runAll(clean([text('Order detail', [0, 0, 100, 20], { _ink: [0, 2, 104, 16] })])), 'LC-03');
    expect(wide).toHaveLength(1);
    expect(wide[0]!.detail).toContain('passes its box by 4px');
    const left = only(runAll(clean([text('Name', [10, 0, 100, 20], { _ink: [7, 2, 50, 16] })])), 'LC-03');
    expect(left).toHaveLength(1);
    const tall = only(runAll(clean([text('Long content', [0, 0, 200, 40], { wrap: 'wrap', _lines: 3, _lh: 20 })])), 'LC-03');
    expect(tall).toHaveLength(1);
    expect(tall[0]!.detail.startsWith('3 lines × 20 > box height 40')).toBe(true);
  });
  it('one finding per text (fixed comes first)', () => {
    const f = only(runAll(clean([text('Milk coffee', [0, 0, 100, 20], { wrap: 'fixed', _lines: 2, _lh: 20, _ink: [0, 0, 110, 40] })])), 'LC-03');
    expect(f).toHaveLength(1);
    expect(f[0]!.detail.startsWith('wrap fixed')).toBe(true);
  });
  it('text already an LC-02b error (ink overflowing its parent) does not get LC-03 too', () => {
    const t = text('Long order detail', [0, 0, 100, 20], { _ink: [0, 2, 130, 16] });
    const all = runAll(clean([frame('Card', [0, 0, 100, 20], [t], { layout: 'row', ...paint() })]));
    expect(only(all, 'LC-02b').map((f) => f.nodeId)).toEqual([t.id]);
    expect(only(all, 'LC-03')).toEqual([]);
  });
  it('negative: fixed 1 line; ink 1px over; empty text; invisible text', () => {
    const kids = [
      text('One line', [0, 0, 100, 20], { wrap: 'fixed', _lines: 1, _lh: 20 }),
      text('Fits', [0, 30, 100, 20], { _ink: [0, 32, 101, 16] }),
      text('  ', [0, 60, 100, 20], { wrap: 'fixed', _lines: 2, _lh: 20 }),
      text('Off the board', [0, 900, 100, 20], { wrap: 'fixed', _lines: 2, _lh: 20 }),
    ];
    expect(only(runAll(clean(kids)), 'LC-03')).toEqual([]);
  });
});

describe('LC-06 paragraph below minimum', () => {
  it('positive: landing/mobile 14px paragraph outside a card; painted card 12px; app 12px', () => {
    for (const spec of [landing([text(PARA, [0, 0, 300, 40], { _lines: 2 })]), clean([text(PARA, [0, 0, 300, 40], { _lines: 2 })])]) {
      const f = only(runAll(spec), 'LC-06');
      expect(f).toHaveLength(1);
      expect(f[0]!.detail.startsWith('14px paragraph, 2 lines')).toBe(true);
      expect(f[0]!.expected).toBe('≥ 16px (body)');
    }
    const card = frame('Card / Feature', [0, 0, 340, 120], [text(PARA, [24, 24, 280, 32], { size: 12, _lines: 2 })], { padding: 24, ...paint() });
    const inCard = only(runAll(landing([card])), 'LC-06');
    expect(inCard).toHaveLength(1);
    expect(inCard[0]!.expected).toBe('≥ 14px (body-sm in a card)');
    const ap = only(runAll(app([text(PARA, [0, 0, 300, 32], { size: 12, _lines: 2 })])), 'LC-06');
    expect(ap).toHaveLength(1);
    expect(ap[0]!.expected).toBe('≥ 14px (body-sm)');
  });
  it('negative: app 14px; landing 14px in a painted card; 600 title; < 6 words; 1 line; inside a component', () => {
    expect(only(runAll(app([text(PARA, [0, 0, 300, 40], { _lines: 2 })])), 'LC-06')).toEqual([]);
    const card = frame('Card', [0, 0, 340, 120], [text(PARA, [24, 24, 280, 40], { _lines: 2 })], { padding: 24, ...paint() });
    expect(only(runAll(landing([card])), 'LC-06')).toEqual([]);
    const kids = [
      text(PARA, [0, 0, 300, 40], { weight: 600, _lines: 2 }),
      text('Coffee stock is almost out', [0, 50, 100, 40], { _lines: 2 }),
      text(PARA, [0, 100, 600, 20], { _lines: 1 }),
      frame('Chip / Filter', [0, 150, 120, 44], [text(PARA, [8, 150, 100, 40], { size: 12, _lines: 2 })], { layout: 'row' }),
      frame('Button / Send', [0, 200, 120, 44], [text(PARA, [8, 200, 100, 40], { _lines: 2 })], { layout: 'row' }),
    ];
    expect(only(runAll(landing(kids)), 'LC-06')).toEqual([]);
  });
});

describe('LC-07 spacing outside the set', () => {
  it('positive: gap 10 + padding [0,10] → one warning per frame listing the values; padding 112; Chip / height 28; IconButton / width 36', () => {
    const kids = [
      frame('List', [0, 0, 390, 100], [], { gap: 10, padding: [0, 10] }),
      frame('Section', [0, 100, 390, 300], [], { padding: [112, 20] }),
      frame('Chip / All', [0, 400, 80, 28], [], { height: 28, padding: [0, 12] }),
    ];
    const f = only(runAll(clean(kids)), 'LC-07');
    expect(f.map((x) => [x.nodeName, x.detail])).toEqual([
      ['List', 'gap 10, padding 10'],
      ['Section', 'padding 112'],
      ['Chip / All', 'height 28'],
    ]);
    expect(f[0]!.level).toBe('warning');
    const ib = only(runAll(clean([frame('IconButton / Close', [0, 0, 36, 44], [], { width: 36, height: 44 })])), 'LC-07');
    expect(ib.map((x) => x.detail)).toEqual(['width 36']);
  });
  it('cap: 5 frames → 3 findings, third one "(+2 similar)"', () => {
    const kids = Array.from({ length: 5 }, (_, i) => frame(`Row ${i}`, [0, i * 50, 390, 40], [], { gap: 10 }));
    const f = only(runAll(clean(kids)), 'LC-07');
    expect(f).toHaveLength(3);
    expect(f[2]!.detail).toBe('gap 10 (+2 similar)');
  });
  it('negative: token values, negative gap, bottom padding 34, Status bar/Home indicator + descendants, 44/56 components, free Button width, non-component frame', () => {
    const kids = [
      ...[0, 2, 4, 6, 8, 12, 16, 20, 24, 32, 40, 48, 64, 80, 96, 128].map((v, i) => frame(`F${i}`, [0, i * 10, 390, 10], [], { gap: v, padding: v })),
      frame('Stack', [0, 200, 390, 40], [], { gap: -8, layout: 'row' }),
      frame('Overlay / Bottom bar', [0, 700, 390, 144], [], { padding: [16, 20, 34, 20] }),
      frame('Status bar', [0, 0, 390, 54], [frame('Signal', [300, 10, 60, 20], [], { gap: 5, padding: 3 })], { padding: [21, 24, 0, 24] }),
      frame('Home indicator', [0, 810, 390, 34], [], { padding: [21, 127] }),
      frame('IconButton / Back', [0, 300, 44, 44], [], { width: 44, height: 44 }),
      frame('Button / Pay', [0, 400, 343, 56], [], { width: 343, height: 56, padding: [0, 24] }),
      frame('Card', [0, 500, 390, 52], [], { height: 52, width: 333 }),
    ];
    expect(only(runAll(clean(kids)), 'LC-07')).toEqual([]);
  });
});

describe('LC-08 type size and triple', () => {
  it('positive: size off the scale (13px, KPI / Nilai 56)', () => {
    const f = only(runAll(clean([text('09.30', [0, 0, 60, 20], { name: 'Clock', size: 13, lineHeight: 20 }), text('1.204', [0, 40, 200, 68], { name: 'KPI / Nilai', size: 56, lineHeight: 67.2 })])), 'LC-08');
    expect(f.map((x) => [x.nodeName, x.detail])).toEqual([
      ['Clock', '13/20 outside the scale'],
      ['KPI / Nilai', '56/67.2 outside the scale'],
    ]);
  });
  it('`KPI / Value` gets the same sizes as the older `KPI / Nilai`', () => {
    const kpi = (name: string, size: number, lineHeight: number) => only(runAll(clean([text('486', [0, 0, 100, 48], { name, size, lineHeight })])), 'LC-08').map((f) => [f.detail, f.expected]);
    for (const [size, lh] of [[28, 33.6], [40, 48], [28, 32], [56, 67.2]] as const) expect(kpi('KPI / Value', size, lh), `${size}`).toEqual(kpi('KPI / Nilai', size, lh));
    expect(kpi('KPI / Value', 28, 33.6)).toEqual([]);
    expect(kpi('Value', 28, 33.6)).toHaveLength(1);
  });
  it('positive: mismatched triple 16/20; 32 without lineHeight (measured 39); KPI / Nilai 28/32', () => {
    const f = only(runAll(clean([text('Fill', [0, 0, 100, 20], { size: 16, lineHeight: 20 }), text('Title', [0, 40, 200, 39], { size: 32, _lh: 39, _lines: 1 })])), 'LC-08');
    expect(f.map((x) => x.detail)).toEqual(['16/20 (token 16/24)', '32/39 (token 32/40)']);
    const kpi = only(runAll(clean([text('486', [0, 0, 100, 32], { name: 'KPI / Nilai', size: 28, lineHeight: 32 })])), 'LC-08');
    expect(kpi.map((x) => x.detail)).toEqual(['28/32 (KPI 28/33.6 or 28/36)']);
    expect(f[0]!.level).toBe('warning');
  });
  it('negative: 16/24, 20/28, 22/28, 12/16 ±0.5; KPI / Nilai 32/38.4 and 28/36 (scale triple); Display / 72/80; no measure; < 12px (LC-05)', () => {
    const kids = [
      text('A', [0, 0, 100, 24], { size: 16, lineHeight: 24 }),
      text('B', [0, 30, 100, 28], { size: 20, lineHeight: 28 }),
      text('C', [0, 60, 100, 28], { size: 22, _lh: 28, _lines: 1 }),
      text('D', [0, 90, 100, 16], { size: 12, lineHeight: 16.4 }),
      text('1.204', [0, 120, 100, 38], { name: 'KPI / Nilai', size: 32, lineHeight: 38.4 }),
      text('486', [0, 120, 100, 36], { name: 'KPI / Nilai', size: 28, lineHeight: 36 }),
      text('Coffee', [0, 170, 300, 80], { name: 'Display / Hero', size: 72, lineHeight: 80 }),
      text('E', [0, 260, 100, 20], { size: 14 }),
      text('Small', [0, 290, 100, 16], { name: 'Small', size: 11, lineHeight: 16 }),
    ];
    const f = runAll(clean(kids));
    expect(only(f, 'LC-08')).toEqual([]);
    // < 12px: only the LC-05 error, not reported again as LC-08.
    expect(only(f, 'LC-05').map((x) => x.nodeName)).toEqual(['Small']);
  });
});

describe('LC-09 font families', () => {
  it('3 non-mono families (empty = Inter) → one warning on the board', () => {
    const kids = [text('A', [0, 0, 100, 20]), text('B', [0, 30, 100, 20], { family: 'Plus Jakarta Sans' }), text('C', [0, 60, 100, 20], { family: 'Lora' })];
    const f = only(runAll(clean(kids)), 'LC-09');
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ nodeName: 'Home', level: 'warning', detail: '3 font families: Inter, Plus Jakarta Sans, Lora' });
  });
  it('2 families + JetBrains Mono → none; empty/invisible text is not counted', () => {
    const kids = [
      text('A', [0, 0, 100, 20]),
      text('B', [0, 30, 100, 20], { family: 'Plus Jakarta Sans' }),
      text('SKU-1', [0, 60, 100, 20], { family: 'JetBrains Mono' }),
      text(' ', [0, 90, 100, 20], { family: 'Lora' }),
      text('Far', [0, 1000, 100, 20], { family: 'Lora' }),
    ];
    expect(only(runAll(clean(kids)), 'LC-09')).toEqual([]);
  });
});

describe('LC-10 touch target on a mobile board', () => {
  const small = () => [
    frame('IconButton / Back', [0, 0, 40, 40], [], { width: 40, height: 40 }),
    text('All', [300, 60, 60, 20], { name: 'Link / All' }),
    frame('Tab / Home', [0, 100, 169, 40], [], { height: 40 }),
  ];
  it('positive: mobile 390: IconButton / 40×40, Link / text height 20, Tab / 169×40', () => {
    const f = only(runAll(clean(small())), 'LC-10');
    expect(f.map((x) => [x.nodeName, x.detail])).toEqual([
      ['IconButton / Back', '40×40 < 44×44'],
      ['Link / All', '60×20 < 44×44'],
      ['Tab / Home', '169×40 < 44×44'],
    ]);
    expect(summarizeFindings(f)).toEqual({ error: 0, warning: 3, gate: 0, info: 0 });
  });
  it('negative: app/landing board, mobile width 744, Button / 342×48, Badge / small, invisible node', () => {
    expect(only(runAll(app(small())), 'LC-10')).toEqual([]);
    expect(only(runAll(landing(small())), 'LC-10')).toEqual([]);
    expect(only(runAll({ children: small(), width: 744, height: 1133 }), 'LC-10')).toEqual([]);
    const kids = [
      frame('Button / Pay', [24, 700, 342, 48], [], { height: 48 }),
      frame('Badge / New', [0, 0, 40, 20], [], { height: 20 }),
      frame('IconButton / Far', [0, 900, 40, 40], [], { width: 40, height: 40 }),
    ];
    expect(only(runAll(clean(kids)), 'LC-10')).toEqual([]);
  });
});

// ---- Section content and structure (G1 story 6)

/** Landing section: 32 title + `layout:'row'` grid of `n` cards (frame + 20 title + 16 body) = 2 + 3n nodes. */
const section = (name: string, y: number, n: number, extra: Loose = {}): Loose =>
  frame(name, [0, y, 1440, 200], [
    text('Section title', [80, y + 24, 600, 40], { size: 32, name: 'Title' }),
    frame('Grid', [80, y + 80, 1280, 100], Array.from({ length: n }, (_, i) => frame(`Card ${i + 1}`, [80 + i * 300, y + 80, 280, 100], [
      text('Card title', [96 + i * 300, y + 96, 240, 28], { size: 20, name: 'Card title' }),
      text('Short card text', [96 + i * 300, y + 132, 240, 24], { size: 16, name: 'Fill' }),
    ])), { layout: 'row', gap: 16 }),
  ], extra);

describe('LC-17 similar section structure', () => {
  it('`Section /` layers count as sections, also next to older `Seksi /` ones', () => {
    for (const [x, y] of [['Section / Features', 'Section / Benefits'], ['Seksi / Fitur', 'Section / Benefits']] as const) {
      const [a, b] = [section(x, 0, 3), section(y, 220, 3)];
      // Two children inside one wrapper beside another section: only the named layers are compared.
      const f = only(runAll(landing([frame('Page', [0, 0, 1440, 900], [frame('Band', [0, 0, 1440, 420], [a, b]), frame('Footer', [0, 440, 1440, 200], [])])])), 'LC-17');
      expect(f.map((n) => [n.nodeId, n.detail]), y).toEqual([[b.id, `similar to ${x} (${a.id}): 100%`]]);
    }
  });
  it('positive: two Seksi / title + 3 identical cards → 1 warning on the second section', () => {
    const a = section('Seksi / Fitur', 0, 3);
    const b = section('Section / Benefits', 220, 3);
    const f = only(runAll(landing([a, b])), 'LC-17');
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ level: 'warning', nodeId: b.id, nodeName: 'Section / Benefits', detail: `similar to Seksi / Fitur (${a.id}): 100%` });
    expect(f[0]!.expected).toBe('vary the composition between sections (layout, content type), not repeated identical heading + cards');
    expect(summarizeFindings(f).gate).toBe(0);
  });
  it('three identical sections → one finding for the second and third sections (best pair = first section)', () => {
    const [a, b, c] = [section('Section / A', 0, 3), section('Section / B', 220, 3), section('Section / C', 440, 3)];
    const f = only(runAll(landing([a, b, c])), 'LC-17');
    expect(f.map((x) => [x.nodeId, x.detail])).toEqual([
      [b.id, `similar to Section / A (${a.id}): 100%`],
      [c.id, `similar to Section / A (${a.id}): 100%`],
    ]);
  });
  it('fallback without Seksi /: board → Page (only flow child, column) → two child frames with the same pattern', () => {
    const a = section('Features', 0, 3);
    const b = section('Price', 220, 3);
    const f = only(runAll(landing([frame('Page', [0, 0, 1440, 900], [a, b])])), 'LC-17');
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ nodeId: b.id, detail: `similar to Features (${a.id}): 100%` });
  });
  it('negative: 3 vs 4 cards (Jaccard < 0.9)', () => {
    expect(only(runAll(landing([section('Section / A', 0, 3), section('Section / B', 220, 4)])), 'LC-17')).toEqual([]);
  });
  it('negative: cards in one grid (row child) without Seksi /', () => {
    const card = (i: number) => frame(`Card ${i}`, [i * 300, 0, 280, 300], [
      text('Title', [i * 300, 0, 200, 28], { size: 20 }),
      text('Fill', [i * 300, 40, 200, 24], { size: 16 }),
      text('Fill', [i * 300, 70, 200, 24], { size: 16 }),
      text('Fill', [i * 300, 100, 200, 24], { size: 16 }),
      frame('Button / Order', [i * 300, 140, 120, 44], [text('Order', [i * 300 + 16, 150, 80, 24], { size: 16 })], { layout: 'row' }),
    ]);
    expect(only(runAll(landing([frame('Grid', [0, 0, 1440, 300], [card(0), card(1), card(2)], { layout: 'row' })])), 'LC-17')).toEqual([]);
  });
  it('negative: list rows (row layout children) in the main column stack without Seksi /', () => {
    const row = (y: number) => frame(`Item / ${y}`, [20, y, 350, 64], [
      frame('Glyph', [32, y + 12, 40, 40], [{ type: 'icon', id: nid(), name: 'Glyph', lib: 'lucide', icon: 'book', size: 20, _r: [42, y + 22, 20, 20] }], { layout: 'row' }),
      frame('Copy', [84, y + 12, 200, 40], [text('Title', [84, y + 12, 200, 20], { size: 16 }), text('Meta', [84, y + 34, 200, 18], { size: 14 })]),
      frame('Badge / Status', [290, y + 20, 70, 24], [text('On loan', [298, y + 22, 54, 20], { size: 12 })], { layout: 'row' }),
    ], { layout: 'row' });
    expect(only(runAll(clean([frame('List', [0, 0, 390, 300], [row(20), row(92), row(164)], { padding: 20, gap: 8 })])), 'LC-17')).toEqual([]);
  });
  it('negative: nested sections (ancestor–descendant)', () => {
    const inner = section('Section / Inner', 0, 3);
    const outer = frame('Section / Outer', [0, 0, 1440, 220], [inner]);
    expect(only(runAll(landing([outer])), 'LC-17')).toEqual([]);
  });
  it('negative: section < 6 visible nodes', () => {
    expect(only(runAll(landing([section('Section / A', 0, 1), section('Section / B', 220, 1)])), 'LC-17')).toEqual([]);
  });
  it('negative: main stack is a row (sidebar + main)', () => {
    const side = section('Sidebar', 0, 3);
    const main = section('Main', 0, 3);
    expect(only(runAll(app([frame('Screen', [0, 0, 1440, 900], [side, main], { layout: 'row' })])), 'LC-17')).toEqual([]);
  });
});

describe('LC-19 banned phrases', () => {
  it('positive: whole word, case-insensitive, double space, hyphen', () => {
    const kids = [
      text('Pelajari Lebih Lanjut →', [0, 0, 300, 20], { name: 'Link' }),
      text('Unlock your data.', [0, 30, 300, 20]),
      text('Klik  di sini', [0, 60, 300, 20]),
      text('Next-level analytics for shops', [0, 90, 300, 20]),
    ];
    const f = only(runAll(landing(kids)), 'LC-19');
    expect(f).toHaveLength(3);
    expect(f[0]).toMatchObject({ level: 'warning', nodeId: kids[0]!.id, detail: 'banned phrase "pelajari lebih lanjut" (id) in "Pelajari Lebih Lanjut →"', expected: 'replace with a specific action/claim from the content' });
    expect(f[1]!.detail).toBe('banned phrase "unlock" (en) in "Unlock your data."');
    expect(f[2]!.detail).toBe('banned phrase "klik di sini" (id) in "Klik  di sini" (+1 similar)');
    const all = only(runAll(landing([kids[3]!])), 'LC-19');
    expect(all[0]!.detail).toBe('banned phrase "next-level" (en) in "Next-level analytics for shops"');
    expect(summarizeFindings(f).gate).toBe(0);
  });
  it('several phrases in one text → one finding', () => {
    const f = only(runAll(landing([text('Seamless and next-level. Learn more', [0, 0, 400, 20])])), 'LC-19');
    expect(f).toHaveLength(1);
    expect(f[0]!.detail).toBe('banned phrase "learn more" (en), "seamless" (en), "next-level" (en) in "Seamless and next-level. Learn more"');
  });
  it('negative: not a whole word; inside Input /; named or descended from Label; invisible', () => {
    const kids = [
      text('unlocked', [0, 0, 300, 20]),
      text('Seamlessly', [0, 30, 300, 20]),
      text('pelajari lebih lanjutan', [0, 60, 300, 20]),
      frame('Input / Search', [0, 90, 300, 44], [text('Klik di sini untuk mencari', [12, 100, 260, 20], { name: 'Placeholder' })], { layout: 'row' }),
      text('Learn more', [0, 140, 300, 20], { name: 'Label' }),
      frame('Label', [0, 170, 300, 20], [text('Lorem ipsum', [0, 170, 300, 20])], { layout: 'row' }),
      text('Click here', [0, 1000, 300, 20]),
    ];
    expect(only(runAll(landing(kids)), 'LC-19')).toEqual([]);
  });
  it("positive: Label inside Button / Link / Tab is not exempt (Adam's decision 2026-11-19)", () => {
    const btn = frame('Button / Info', [0, 0, 200, 44], [text('Pelajari lebih lanjut', [16, 12, 168, 20], { name: 'Label' })], { layout: 'row' });
    const link = frame('Link / Info', [0, 60, 200, 20], [frame('Label', [0, 60, 200, 20], [text('Learn more', [0, 60, 200, 20])], { layout: 'row' })], { layout: 'row' });
    const f = only(runAll(landing([btn, link])), 'LC-19');
    expect(f.map((x) => x.detail)).toEqual(['banned phrase "pelajari lebih lanjut" (id) in "Pelajari lebih lanjut"', 'banned phrase "learn more" (en) in "Learn more"']);
  });
});

describe('skeleton (spec-skeleton-live-build): placeholders are not judged, LC-33 on a finished board', () => {
  const landing = (name: string, kids: Loose[]): BoardSpec => ({ name, screen: 'landing', width: 1440, height: 2000, hug: true, children: kids });
  // Two identical empty placeholders with minHeight (similar sections, empty spacer, off-token height if judged).
  const skel = (n: string, y: number, h: number, kids: Loose[] = []) => frame(`[Skeleton] Section / ${n}`, [0, y, 1440, h], kids, { width: 'fill', minHeight: h });
  const page = (kids: Loose[]) => frame('Page', [0, 0, 1440, 2000], kids, { width: 'fill' });
  const nav = () => frame('Navbar', [0, 0, 1440, 72], [text('Morning Bean', [80, 26, 100, 20], { color: '#101828', size: 16, lineHeight: 24 })], { layout: 'row', width: 'fill', height: 72, padding: [0, 80] });

  it('[WIP] board with empty placeholders: no findings at all (all rules)', () => {
    const f = runAll(landing('[WIP] Morning Bean / Home · landing · Clear', [page([nav(), skel('Hero', 72, 760), skel('Menu', 832, 640), skel('Schedule', 1472, 640)])]));
    expect(f).toEqual([]);
  });

  it('content inside a placeholder is skipped too (e.g. small text not tidied yet)', () => {
    const f = runAll(landing('[WIP] B · landing', [page([skel('Hero', 0, 760, [text('small', [80, 80, 40, 10], { size: 9 })])])]));
    expect(only(f, 'LC-05')).toEqual([]);
  });

  it('board without [WIP] with leftover placeholders → LC-33 warning per top placeholder, gate 0', () => {
    const b = landing('Morning Bean / Home · landing · Clear', [page([nav(), skel('Menu', 72, 640, [frame('[Skeleton] Inner', [0, 72, 1440, 100], [])]), skel('Footer', 712, 240)])]);
    const f = only(runAll(b), 'LC-33');
    expect(f.map((x) => [x.level, x.nodeName, x.detail])).toEqual([
      ['warning', '[Skeleton] Section / Menu', 'placeholder "Section / Menu" not filled yet'],
      ['warning', '[Skeleton] Section / Footer', 'placeholder "Section / Footer" not filled yet'],
    ]);
    expect(f[0]!.expected).toContain('Build(id');
    expect(summarizeFindings(f).gate).toBe(0);
  });

  it('fixed-height landing board without [WIP] with leftover placeholders: LC-12 fitting height counts the placeholders (not just the navbar)', () => {
    const fixed: BoardSpec = { name: 'Morning Bean / Home · landing · Clear', screen: 'landing', width: 1440, height: 1072, children: [frame('Page', [0, 0, 1440, 1072], [nav(), skel('Menu', 72, 1000)], { width: 'fill' })] };
    const f = runAll(fixed);
    expect(only(f, 'LC-12')).toEqual([]);
    expect(only(f, 'LC-33')).toHaveLength(1);
    // Real empty space below the placeholder is still reported, with a fitting height that includes the placeholder.
    const slack = only(runAll({ ...fixed, height: 1400 }), 'LC-12');
    expect(slack[0]?.detail).toContain('fitting height = 1072');
  });
  it('a filled placeholder (name without prefix) is judged as usual', () => {
    const filled = frame('Section / Menu', [0, 0, 1440, 400], [text('small', [80, 80, 40, 10], { size: 9, color: '#101828' })], { width: 'fill' });
    expect(rules(run(landing('B · landing', [page([filled])])))).toContain('LC-05');
  });
});
