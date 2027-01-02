import { describe, expect, it } from 'vitest';
import { LakarError, SCHEMA_VERSION, type BoardNode, type LakarDocument } from '@lakar/schema';
import { MIGRATIONS, collectIds, createDocument, inferTokenType, inferTokens, migrateDocument, parseDocument, tokenTypeOfValue, type MigrationRegistry } from './index.js';

const codeOf = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(LakarError);
    return (e as LakarError).code;
  }
  return expect.unreachable('should throw') as never;
};

/** Fake 1→2→3 chain: v2 adds `meta`, v3 renames `meta.note` → `meta.notes`. */
const chain: MigrationRegistry = {
  1: (d) => ({ ...d, schemaVersion: 2, meta: { note: 'v2' } }),
  2: (d) => {
    const meta = d.meta as { note: string };
    d.schemaVersion = 3; // may mutate the argument (it is already a copy)
    d.meta = { notes: [meta.note, 'v3'] };
    return d;
  },
};

describe('migrateDocument', () => {
  it('official registry: 1→2 identity, 2→3 typed tokens, 3→4 identity (grid), 4→5 identity (components), 5→6 identity (vectors), 6→7 identity (tag), 7→8 identity (board hug), 8→9 identity (frame wrap), 9→10 identity (comments), 10→11 identity (section), 11→12 identity (fixRequest), 12→13 identity (prototype), 13→14 identity (constraints), 14→15 identity (rich text), 15→16 identity (variant set), 16→17 identity (animation), 17→18 identity (prototype interactions), 18→19 identity (breakpoints), 19→20 identity (free nodes), 20→21 identity (code prototype), 21→22 identity (prototype comments), 22→23 identity (running app), 23→24 identity (app comment pins), 24→25 identity (document icons), 25→26 identity (exact page import), 26→27 identity (interactive states); current version → as is (same object)', () => {
    expect(Object.keys(MIGRATIONS)).toEqual(['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12', '13', '14', '15', '16', '17', '18', '19', '20', '21', '22', '23', '24', '25', '26']);
    const doc = JSON.parse(JSON.stringify(createDocument()));
    expect(doc.schemaVersion).toBe(SCHEMA_VERSION);
    expect(migrateDocument(doc)).toBe(doc);
  });

  it('official migration 1→2→3→4: an old v1 document (empty tokens) opens at the current version with no other change, input not mutated', () => {
    const v3 = JSON.parse(JSON.stringify(createDocument()));
    const v1 = { ...v3, schemaVersion: 1 };
    const snapshot = structuredClone(v1);
    const out = migrateDocument(v1) as Record<string, unknown>;
    expect(out).toEqual(v3);
    expect(v1).toEqual(snapshot);
    expect(parseDocument(v1)).toEqual(v3);
  });

  it('the 1→2→3 chain runs in order, input not mutated', () => {
    const raw = { schemaVersion: 1, id: 'Dddddddd' };
    const snapshot = structuredClone(raw);
    expect(migrateDocument(raw, { migrations: chain, target: 3 })).toEqual({ schemaVersion: 3, id: 'Dddddddd', meta: { notes: ['v2', 'v3'] } });
    expect(raw).toEqual(snapshot);
    expect(migrateDocument({ schemaVersion: 2, meta: { note: 'x' } }, { migrations: chain, target: 3 })).toEqual({ schemaVersion: 3, meta: { notes: ['x', 'v3'] } });
  });

  it.each([13, 14, 15, 16, 17, 18])('document v%s (real registry) → current version is an identity: only schemaVersion changes', (v) => {
    const old = { ...createDocument(), schemaVersion: v };
    expect(parseDocument(old)).toEqual({ ...old, schemaVersion: SCHEMA_VERSION });
  });

  it('newer than the target → VERSION_MISMATCH', () => {
    expect(codeOf(() => migrateDocument({ schemaVersion: SCHEMA_VERSION + 1 }))).toBe('VERSION_MISMATCH');
    expect(codeOf(() => parseDocument({ ...createDocument(), schemaVersion: 99 }))).toBe('VERSION_MISMATCH');
  });

  it('missing step → VERSION_MISMATCH (before any step runs)', () => {
    let ran = false;
    const gap: MigrationRegistry = {
      1: (d) => ((ran = true), { ...d, schemaVersion: 2 }),
    };
    expect(codeOf(() => migrateDocument({ schemaVersion: 1 }, { migrations: gap, target: 3 }))).toBe('VERSION_MISMATCH');
    expect(ran).toBe(false);
  });

  it.each([
    ['not an object', 'text'],
    ['array', [1]],
    ['null', null],
    ['no schemaVersion', { id: 'Dddddddd' }],
    ['versi 0', { schemaVersion: 0 }],
    ['fractional version', { schemaVersion: 1.5 }],
    ['versi string', { schemaVersion: '1' }],
  ])('%s → SCHEMA_INVALID', (_l, raw) => {
    expect(codeOf(() => migrateDocument(raw))).toBe('SCHEMA_INVALID');
  });

  it('a step producing the wrong version → a plain Error (migration bug)', () => {
    const bad: MigrationRegistry = { 1: (d) => ({ ...d, schemaVersion: 1 }) };
    expect(() => migrateDocument({ schemaVersion: 1 }, { migrations: bad, target: 2 })).toThrow(/migration 1 → 2/);
    try {
      migrateDocument({ schemaVersion: 1 }, { migrations: bad, target: 2 });
    } catch (e) {
      expect(e).not.toBeInstanceOf(LakarError);
    }
  });

  it('parseDocument = migrate, then validate', () => {
    const doc = createDocument();
    expect(parseDocument(JSON.parse(JSON.stringify(doc)))).toEqual(doc);
    expect(codeOf(() => parseDocument({ schemaVersion: 1, id: 'x' }))).toBe('SCHEMA_INVALID');
  });
});

// ---------------------------------------------------------------------------
// Migration 2 → 3 (AD-11): flat tokens → typed tokens by inference
// ---------------------------------------------------------------------------

type Raw = Record<string, unknown>;
const v2Doc = (tokens: Raw | undefined, children: Raw[]): Raw => ({
  schemaVersion: 2,
  id: 'Dddddddd',
  rev: 4,
  ...(tokens ? { tokens } : {}),
  pages: [{ id: 'Pppppppp', name: 'P', children: [{ type: 'board', id: 'Bbbbbbbb', name: 'B', x: 0, y: 0, width: 390, height: 844, screen: 'mobile', children }] }],
});
const nodes = (d: { pages: { children: unknown[] }[] }) => (d.pages[0]!.children[0] as { children: unknown[] }).children as Raw[];

describe('migration 2 → 3', () => {
  it('a colour referenced by a fill → color, ref kept', () => {
    const raw = v2Doc({ 'colors.a': '#111111' }, [{ type: 'rect', id: 'Rrrrrrr1', name: 'R', fills: [{ type: 'solid', color: { $token: 'colors.a' } }] }]);
    const doc = parseDocument(raw);
    expect(doc.schemaVersion).toBe(SCHEMA_VERSION);
    expect(doc.tokens).toEqual({ 'colors.a': { type: 'color', value: '#111111' } });
    expect(doc.tokenModes).toBeUndefined();
    expect(nodes(doc)[0]).toMatchObject({ fills: [{ color: { $token: 'colors.a' } }] });
  });

  it('length group: 1× padding + 1× radius → a tie → radius (TOKEN_TYPES order), both refs kept', () => {
    const raw = v2Doc({ 'size.x': 12 }, [{ type: 'frame', id: 'Fffffff1', name: 'F', padding: { $token: 'size.x' }, radius: { $token: 'size.x' }, children: [] }]);
    const doc = parseDocument(raw);
    expect(doc.tokens).toEqual({ 'size.x': { type: 'radius', value: 12 } });
    expect(nodes(doc)[0]).toMatchObject({ padding: { $token: 'size.x' }, radius: { $token: 'size.x' } });
  });

  it('across groups: 16 referenced 2× text size + 1× gap → fontSize; the gap ref is detached to 16', () => {
    const raw = v2Doc({ 'n.16': 16 }, [
      {
        type: 'frame',
        id: 'Fffffff1',
        name: 'F',
        layout: 'column',
        gap: { $token: 'n.16' },
        children: [
          { type: 'text', id: 'Tttttt01', name: 'A', content: 'a', size: { $token: 'n.16' } },
          { type: 'text', id: 'Tttttt02', name: 'B', content: 'b', size: { $token: 'n.16' } },
        ],
      },
    ]);
    const snapshot = structuredClone(raw);
    const doc = parseDocument(raw);
    expect(raw).toEqual(snapshot);
    expect(doc.tokens).toEqual({ 'n.16': { type: 'fontSize', value: 16 } });
    const frame = nodes(doc)[0] as { gap: unknown; children: Raw[] };
    expect(frame.gap).toBe(16);
    expect(frame.children.map((c) => c.size)).toEqual([{ $token: 'n.16' }, { $token: 'n.16' }]);
  });

  it('unreferenced token: hex → color, string → fontFamily, number ≥ 0 → spacing, < 0 → letterSpacing', () => {
    const doc = parseDocument(v2Doc({ 'a.hex': '#FFF000', 'a.font': 'Inter', 'a.num': 8, 'a.neg': -0.5, 'a.nol': 0 }, []));
    expect(doc.tokens).toEqual({
      'a.hex': { type: 'color', value: '#FFF000' },
      'a.font': { type: 'fontFamily', value: 'Inter' },
      'a.num': { type: 'spacing', value: 8 },
      'a.neg': { type: 'letterSpacing', value: -0.5 },
      'a.nol': { type: 'spacing', value: 0 },
    });
  });

  it('value invalid for the candidate type (negative gap) → type from the value, ref detached; same look', () => {
    const raw = v2Doc({ 'gap.neg': -8 }, [{ type: 'frame', id: 'Fffffff1', name: 'F', layout: 'row', gap: { $token: 'gap.neg' }, children: [] }]);
    const doc = parseDocument(raw);
    expect(doc.tokens).toEqual({ 'gap.neg': { type: 'letterSpacing', value: -8 } });
    expect(nodes(doc)[0]).toMatchObject({ gap: -8 });
  });

  it('a document without tokens only gets a new version', () => {
    const raw = v2Doc(undefined, [{ type: 'rect', id: 'Rrrrrrr1', name: 'R' }]);
    expect(migrateDocument(raw, { target: 3 })).toEqual({ ...raw, schemaVersion: 3 });
  });

  it('step 3 → 4 (grid): an identity that only raises the version, input not mutated', () => {
    const v3 = { ...JSON.parse(JSON.stringify(createDocument())), schemaVersion: 3 };
    const snapshot = structuredClone(v3);
    expect(MIGRATIONS[3]!(v3)).toEqual({ ...snapshot, schemaVersion: 4 });
    expect(v3).toEqual(snapshot);
    expect(parseDocument(v3).schemaVersion).toBe(SCHEMA_VERSION);
  });

  it('step 4 → 5 (components): an identity that only raises the version, input not mutated', () => {
    const v4 = { ...JSON.parse(JSON.stringify(createDocument())), schemaVersion: 4 };
    const snapshot = structuredClone(v4);
    expect(MIGRATIONS[4]!(v4)).toEqual({ ...snapshot, schemaVersion: 5 });
    expect(v4).toEqual(snapshot);
    expect(parseDocument(v4)).toEqual({ ...snapshot, schemaVersion: SCHEMA_VERSION });
  });

  it('step 5 → 6 (vectors): an identity that only raises the version, input not mutated', () => {
    const v5 = { ...JSON.parse(JSON.stringify(createDocument())), schemaVersion: 5 };
    const snapshot = structuredClone(v5);
    expect(MIGRATIONS[5]!(v5)).toEqual({ ...snapshot, schemaVersion: 6 });
    expect(v5).toEqual(snapshot);
    expect(parseDocument(v5)).toEqual({ ...snapshot, schemaVersion: SCHEMA_VERSION });
  });

  it('step 6 → 7 (semantic tag): an identity that only raises the version, input not mutated', () => {
    const v6 = { ...JSON.parse(JSON.stringify(createDocument())), schemaVersion: 6 };
    const snapshot = structuredClone(v6);
    expect(MIGRATIONS[6]!(v6)).toEqual({ ...snapshot, schemaVersion: 7 });
    expect(v6).toEqual(snapshot);
    expect(parseDocument(v6)).toEqual({ ...snapshot, schemaVersion: SCHEMA_VERSION });
  });

  it('step 7 → 8 (board hug): identity; a numeric board height stays numeric, input not mutated', () => {
    const base = JSON.parse(JSON.stringify(createDocument()));
    const board = { type: 'board', id: 'Bhug0001', name: 'Landing', x: 0, y: 0, width: 1440, height: 4050, screen: 'landing', children: [] };
    const v7 = { ...base, schemaVersion: 7, pages: [{ ...base.pages[0], children: [board] }] };
    const snapshot = structuredClone(v7);
    expect(MIGRATIONS[7]!(v7)).toEqual({ ...snapshot, schemaVersion: 8 });
    expect(v7).toEqual(snapshot);
    const doc = parseDocument(v7);
    expect(doc.schemaVersion).toBe(SCHEMA_VERSION);
    expect((doc.pages[0]!.children[0] as BoardNode).height).toBe(4050);
  });

  it("v8: a board accepts height:'hug', refuses 'fill'", () => {
    const base = JSON.parse(JSON.stringify(createDocument()));
    const board = { type: 'board', id: 'Bhug0001', name: 'Landing', x: 0, y: 0, width: 1440, height: 'hug', screen: 'landing', children: [] };
    const pages = [{ ...base.pages[0], children: [board] }];
    expect((parseDocument({ ...base, schemaVersion: 8, pages }).pages[0]!.children[0] as BoardNode).height).toBe('hug');
    expect(() => parseDocument({ ...base, schemaVersion: 8, pages: [{ ...pages[0], children: [{ ...board, height: 'fill' }] }] })).toThrow();
  });

  it('step 9 → 10 (canvas comments): an identity that only raises the version, input not mutated; old comments carried over', () => {
    const base = JSON.parse(JSON.stringify(createDocument()));
    const comments = [
      { id: 'Ttttttt1', pageId: base.pages[0].id, x: 5, y: 6, status: 'open', messages: [{ author: { kind: 'agent', name: 'claude-code' }, text: 'cek', at: '2026-11-24T00:00:00Z' }] },
    ];
    const v9 = { ...base, schemaVersion: 9, comments };
    const snapshot = structuredClone(v9);
    expect(MIGRATIONS[9]!(v9)).toEqual({ ...snapshot, schemaVersion: 10 });
    expect(v9).toEqual(snapshot);
    const doc = parseDocument(v9);
    expect(doc.schemaVersion).toBe(SCHEMA_VERSION);
    expect(doc.comments).toEqual(comments);
    // A v9 document without comments → valid v10 without the field.
    expect(parseDocument({ ...base, schemaVersion: 9 }).comments).toBeUndefined();
  });

  it('step 10 → 11 (section): an identity that only raises the version, input not mutated', () => {
    const base = JSON.parse(JSON.stringify(createDocument()));
    const board = { type: 'board', id: 'Bsec0001', name: 'Hero', x: 0, y: 0, width: 1440, height: 900, screen: 'landing', section: 'Landing', children: [] };
    const v10 = { ...base, schemaVersion: 10, pages: [{ ...base.pages[0], children: [board] }] };
    const snapshot = structuredClone(v10);
    expect(MIGRATIONS[10]!(v10)).toEqual({ ...snapshot, schemaVersion: 11 });
    expect(v10).toEqual(snapshot);
    const doc = parseDocument(v10);
    expect(doc.schemaVersion).toBe(SCHEMA_VERSION);
    expect((doc.pages[0]!.children[0] as { section?: string }).section).toBe('Landing');
    const plain = { ...board, section: undefined }; delete (plain as Record<string, unknown>).section;
    expect((parseDocument({ ...base, schemaVersion: SCHEMA_VERSION, pages: [{ ...base.pages[0], children: [plain] }] }).pages[0]!.children[0] as { section?: string }).section).toBeUndefined();
  });

  it('step 11 → 12 (fixRequest): an identity that only raises the version, input not mutated; old threads without fixRequest stay valid', () => {
    const base = JSON.parse(JSON.stringify(createDocument()));
    const comments = [
      { id: 'Ttttttt1', pageId: base.pages[0].id, x: 5, y: 6, status: 'open', messages: [{ author: { kind: 'agent', name: 'claude-code' }, text: 'cek', at: '2026-11-24T00:00:00Z' }] },
    ];
    const v11 = { ...base, schemaVersion: 11, comments };
    const snapshot = structuredClone(v11);
    expect(MIGRATIONS[11]!(v11)).toEqual({ ...snapshot, schemaVersion: 12 });
    expect(v11).toEqual(snapshot);
    const doc = parseDocument(v11);
    expect(doc.schemaVersion).toBe(SCHEMA_VERSION);
    expect(doc.comments).toEqual(comments);
    expect(doc.comments![0]!.fixRequest).toBeUndefined();
    // A v12 fixRequest is validated too when present in an old document opened again (the new field already has the right shape).
    const withFix = { ...base, schemaVersion: 11, comments: [{ ...comments[0], fixRequest: { status: 'open', at: '2026-11-24T01:00:00Z' } }] };
    expect(parseDocument(withFix).comments![0]!.fixRequest).toEqual({ status: 'open', at: '2026-11-24T01:00:00Z' });
    // A v11 document without comments → valid v12 without the field.
    expect(parseDocument({ ...base, schemaVersion: 11 }).comments).toBeUndefined();
  });

  it('step 12 → 13 (prototype): an identity that only raises the version, input not mutated; interactions/flows carried over', () => {
    const base = JSON.parse(JSON.stringify(createDocument()));
    const board = { type: 'board', id: 'Bbbbbbb1', name: 'B', x: 0, y: 0, width: 390, height: 844, screen: 'mobile', children: [{ type: 'rect', id: 'Rrrrrrr1', name: 'Button', interactions: [{ id: 'Intr0001', trigger: 'tap', action: { kind: 'navigate', boardId: 'Bbbbbbb2' }, transition: { kind: 'slide', direction: 'left' } }] }] };
    const board2 = { type: 'board', id: 'Bbbbbbb2', name: 'Detail', x: 480, y: 0, width: 390, height: 844, screen: 'mobile', children: [] };
    const flows = [{ id: 'Flow0001', name: 'Primary', startBoardId: 'Bbbbbbb1' }];
    const v12 = { ...base, schemaVersion: 12, pages: [{ ...base.pages[0], children: [board, board2] }], flows };
    const snapshot = structuredClone(v12);
    expect(MIGRATIONS[12]!(v12)).toEqual({ ...snapshot, schemaVersion: 13 });
    expect(v12).toEqual(snapshot);
    const doc = parseDocument(v12);
    expect(doc.schemaVersion).toBe(SCHEMA_VERSION);
    expect(doc.flows).toEqual(flows);
    // A v12 document without flows/interactions → valid v13 without the field.
    expect(parseDocument({ ...base, schemaVersion: 12 }).flows).toBeUndefined();
  });

  it('step 8 → 9 (frame wrap): an identity that only raises the version, input not mutated', () => {
    const base = JSON.parse(JSON.stringify(createDocument()));
    const frame = { type: 'frame', id: 'Fwrap001', name: 'F', layout: 'row', children: [] };
    const v8 = { ...base, schemaVersion: 8, pages: [{ ...base.pages[0], children: [{ type: 'board', id: 'Bbbbbbb1', name: 'B', x: 0, y: 0, width: 100, height: 100, screen: 'app', children: [frame] }] }] };
    const snapshot = structuredClone(v8);
    expect(MIGRATIONS[8]!(v8)).toEqual({ ...snapshot, schemaVersion: 9 });
    expect(v8).toEqual(snapshot);
    const doc = parseDocument(v8);
    expect(doc.schemaVersion).toBe(SCHEMA_VERSION);
    expect(((doc.pages[0]!.children[0] as BoardNode).children[0] as Record<string, unknown>).wrap).toBeUndefined();
  });

  it('v9: a frame accepts boolean wrap and refuses non-boolean values; other nodes refuse wrap', () => {
    const base = JSON.parse(JSON.stringify(createDocument()));
    const board = { type: 'board', id: 'Bbbbbbb1', name: 'B', x: 0, y: 0, width: 100, height: 100, screen: 'app', children: [] };
    const frame = (wrap: unknown) => ({ type: 'frame', id: 'Fwrap001', name: 'F', layout: 'row', ...(wrap !== undefined ? { wrap } : {}), children: [] });
    const doc = (children: unknown[]) => ({ ...base, schemaVersion: 9, pages: [{ ...base.pages[0], children: [{ ...board, children }] }] });
    for (const wrap of [true, false]) {
      expect(((parseDocument(doc([frame(wrap)])).pages[0]!.children[0] as BoardNode).children[0] as { wrap?: boolean }).wrap).toBe(wrap);
    }
    for (const wrap of ['wrap', 1, null]) {
      expect(codeOf(() => parseDocument(doc([frame(wrap)])))).toBe('SCHEMA_INVALID');
    }
    // The frame `wrap` does not apply to text (text has its own `wrap` enum) or to boards.
    expect(codeOf(() => parseDocument(doc([{ type: 'text', id: 'Tttttt01', name: 'T', content: 'x', size: 14, wrap: true }])))).toBe('SCHEMA_INVALID');
    expect(codeOf(() => parseDocument({ ...base, schemaVersion: 9, pages: [{ ...base.pages[0], children: [{ ...board, wrap: true }] }] }))).toBe('SCHEMA_INVALID');
  });

  it('step 2 is pure: input not mutated', () => {
    const raw = v2Doc({ 'n.16': 16 }, [{ type: 'frame', id: 'Fffffff1', name: 'F', gap: { $token: 'n.16' }, children: [{ type: 'text', id: 'Tttttt01', name: 'A', content: 'a', size: { $token: 'n.16' } }, { type: 'text', id: 'Tttttt02', name: 'B', content: 'b', size: { $token: 'n.16' } }] }]);
    const snapshot = structuredClone(raw);
    MIGRATIONS[2]!(raw);
    expect(raw).toEqual(snapshot);
  });
});

describe('token type inference', () => {
  it('tokenTypeOfValue', () => {
    expect(['#FFF000', '#11223344', 'Inter', 'fff000', 8, 0, -1].map(tokenTypeOfValue)).toEqual(['color', 'color', 'fontFamily', 'fontFamily', 'spacing', 'spacing', 'letterSpacing']);
  });

  it('inferTokenType: main type frequency, tie → TOKEN_TYPES order, no ref → from the value', () => {
    const s = (primary: string) => ({ slot: { slot: 'x', accepts: [primary] as never, primary: primary as never } });
    expect(inferTokenType(8, [s('spacing'), s('spacing'), s('radius')])).toBe('spacing');
    expect(inferTokenType(8, [s('spacing'), s('radius')])).toBe('radius');
    expect(inferTokenType(8, [])).toBe('spacing');
    expect(inferTokenType(500, [s('fontWeight')])).toBe('fontWeight');
    expect(inferTokenType(450, [s('fontWeight')])).toBe('spacing');
  });

  it('inferTokens only touches the requested names; raw pages are not mutated', () => {
    const pages = [{ id: 'P', name: 'P', children: [{ type: 'board', children: [{ type: 'text', size: { $token: 'a' }, color: { $token: 'b' } }] }] }];
    const snapshot = structuredClone(pages);
    const r = inferTokens({ a: 14 }, pages);
    expect(r.tokens).toEqual({ a: { type: 'fontSize', value: 14 } });
    expect(r.detached).toBe(0);
    expect(r.pages).toBe(pages);
    expect(pages).toEqual(snapshot);
  });
});

describe('collectIds (v5, AD-12)', () => {
  it('walks instance slot content so new IDs do not collide', () => {
    const doc = createDocument() as LakarDocument;
    const board = { type: 'board', id: 'Bbbbbbb1', name: 'B', x: 0, y: 0, width: 100, height: 100, screen: 'app', children: [] } as unknown as BoardNode;
    board.children.push(
      { type: 'frame', id: 'Mmmmmmm1', name: 'M', component: { props: [], slots: [{ name: 'body', nodeId: 'Ffffffe1' }] }, children: [{ type: 'frame', id: 'Ffffffe1', name: 'Slot', children: [] }] },
      { type: 'instance', id: 'Iiiiiii1', name: 'I', componentId: 'Mmmmmmm1', slots: { body: [{ type: 'text', id: 'Tsssss01', name: 'S', content: 'x', size: 14 }] } },
    );
    doc.pages[0]!.children.push(board);
    expect(collectIds(doc)).toEqual(expect.arrayContaining(['Mmmmmmm1', 'Ffffffe1', 'Iiiiiii1', 'Tsssss01']));
  });
});
