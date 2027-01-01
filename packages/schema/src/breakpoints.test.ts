// Breakpoint boards v19 (spec-breakpoints): schema, structural invariants, cascade, virtual ids and lenient diagnostics.
import { describe, expect, it } from 'vitest';
import {
  LakarDocument,
  LakarError,
  NodeInput,
  SCHEMA_VERSION,
  breakpointIssues,
  breakpointOverrideIssues,
  cascadedBreakpointOverrides,
  expandBreakpoints,
  expandInstances,
  expandedDocumentNodeAt,
  jsonSchemas,
  resolveDocument,
  zodToLakarError,
  type BoardNode,
  type ExpandedBoardNode,
  type LakarDocument as Doc,
  type ResolvedBoardNode,
} from './index.js';

type Raw = Record<string, unknown>;

const BASE = 'Base0001';
const TABLET = 'Bp768001';
const PHONE = 'Bp390001';

const text = (id: string, extra: Raw = {}): Raw => ({ type: 'text', id, name: `Text ${id}`, content: 'Hello', size: 40, color: '#111111', ...extra });
const hero = (children: unknown[] = [text('Title001')]): Raw => ({
  type: 'frame',
  id: 'Hero0001',
  name: 'Hero',
  x: 80,
  y: 80,
  width: 1280,
  height: 420,
  position: 'absolute',
  layout: 'row',
  gap: 32,
  padding: 32,
  fills: [{ type: 'solid', color: '#F8FAFC' }],
  children,
});
const board = (id: string, width: number, children: unknown[], extra: Raw = {}): Raw => ({
  type: 'board',
  id,
  name: `Board ${id}`,
  x: 0,
  y: 0,
  width,
  height: 800,
  screen: 'app',
  children,
  ...extra,
});
const bp = (id: string, width: number, overrides: Raw = {}, extra: Raw = {}): Raw =>
  board(id, width, [], {
    breakpoint: { baseId: BASE, ...(Object.keys(overrides).length ? { overrides } : {}) },
    ...extra,
  });
const docOf = (boards: unknown[], extra: Raw = {}): Raw => ({
  schemaVersion: SCHEMA_VERSION,
  id: 'Dddddddd',
  rev: 0,
  ...extra,
  pages: [{ id: 'Pppppppp', name: 'P', children: boards }],
});
const parse = (raw: unknown): Doc => {
  const r = LakarDocument.safeParse(raw);
  if (!r.success) throw zodToLakarError(r.error, 'invalid document');
  return r.data;
};
const expand = (raw: unknown) => expandBreakpoints(expandInstances(parse(raw)));
const thrown = (fn: () => unknown): LakarError => {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(LakarError);
    return e as LakarError;
  }
  return expect.unreachable('seharusnya melempar') as never;
};
const at = (doc: { pages: { children: Raw[] }[] }, boardId: string, nodeId: string): Raw | undefined => {
  const board = doc.pages[0]!.children.find((b) => b.id === boardId);
  const walk = (n: Raw): Raw | undefined => {
    if (n.id === nodeId) return n;
    for (const c of (n.children as Raw[] | undefined) ?? []) {
      const hit = walk(c);
      if (hit) return hit;
    }
    return undefined;
  };
  return (board?.children as Raw[] | undefined)?.map(walk).find(Boolean);
};

describe('schema v19: breakpoint metadata', () => {
  it('a breakpoint board is valid and part of the JSON schema; old input without breakpoint stays valid', () => {
    const raw = docOf([board(BASE, 1440, [hero()]), bp(TABLET, 768, { Hero0001: { layout: 'column' } })]);
    expect(() => parse(raw)).not.toThrow();
    expect(NodeInput.safeParse({ type: 'board', name: 'B', x: 0, y: 0, width: 390, height: 800, screen: 'app' }).success).toBe(true);
    expect(JSON.stringify(jsonSchemas().document)).toContain('"baseId"');
  });

  it.each([
    ['base does not exist', [bp(TABLET, 768)]],
    ['base is a breakpoint', [board(BASE, 1440, [], { breakpoint: { baseId: 'Other001' } }), bp(TABLET, 768)]],
    ['children not empty', [board(BASE, 1440, []), bp(TABLET, 768, {}, { children: [text('Title001')] })]],
    ['duplicate width for the same base', [board(BASE, 1440, []), bp(TABLET, 768), bp(PHONE, 768)]],
    ['override root base', [board(BASE, 1440, []), bp(TABLET, 768, { [BASE]: { fills: [] } })]],
  ])('structural invariant refused: %s', (_label, boards) => {
    expect(thrown(() => parse(docOf(boards))).code).toBe('SCHEMA_INVALID');
  });

  it('breakpointIssues reports the path of the wrong board', () => {
    const issues = breakpointIssues(docOf([bp(TABLET, 768)]) as never);
    expect(issues[0]).toMatchObject({ path: ['pages', 0, 'children', 0, 'breakpoint', 'baseId'] });
  });
});

describe('breakpoint expansion: virtual ids and cascade', () => {
  it('without overrides a breakpoint draws the base content with prefixed ids and inherits the root fills', () => {
    const baseBoard = board(BASE, 1440, [hero()], { fills: [{ type: 'solid', color: '#EEEEEE' }] });
    const out = expand(docOf([baseBoard, bp(TABLET, 768)]));
    const tablet = out.pages[0]!.children[1]! as ExpandedBoardNode;
    expect(tablet.children).toHaveLength(1);
    expect(tablet.children[0]!.id).toBe(`${TABLET}/Hero0001`);
    expect(tablet.children[0]!).not.toHaveProperty('component');
    expect(tablet.fills).toEqual(baseBoard.fills);
    expect(((tablet.children[0] as Raw).children as Raw[])[0]!.id).toBe(`${TABLET}/Title001`);
    // The stored document stays empty; expansion does not mutate the input.
    expect(((parse(docOf([baseBoard, bp(TABLET, 768)])).pages[0]!.children[1] as BoardNode).children as unknown[]).length).toBe(0);
  });

  it('tablet overrides layout, phone overrides size: phone inherits the tablet layout plus its own size', () => {
    const out = expand(
      docOf([
        board(BASE, 1440, [hero()]),
        bp(TABLET, 768, { Hero0001: { layout: 'column', gap: 20 }, Title001: { color: '#FF0000' } }),
        bp(PHONE, 390, { Title001: { size: 28 } }),
      ]),
    );
    const heroPhone = at(out, PHONE, `${PHONE}/Hero0001`)!;
    const titlePhone = at(out, PHONE, `${PHONE}/Title001`)!;
    expect(heroPhone.layout).toBe('column');
    expect(heroPhone.gap).toBe(20);
    expect(titlePhone.color).toBe('#FF0000');
    expect(titlePhone.size).toBe(28);
    // The tablet does not receive the overrides of the narrower phone.
    expect(at(out, TABLET, `${TABLET}/Title001`)!.size).toBe(40);
  });

  it('the narrower breakpoint wins the same property; null removes an optional property', () => {
    const out = expand(
      docOf([
        board(BASE, 1440, [hero()]),
        bp(TABLET, 768, { Title001: { size: 34, color: '#FF0000' } }),
        bp(PHONE, 390, { Title001: { size: 28, color: null } }),
      ]),
    );
    const title = at(out, PHONE, `${PHONE}/Title001`)!;
    expect(title.size).toBe(28);
    expect(title).not.toHaveProperty('color');
    expect(cascadedBreakpointOverrides(parse(docOf([board(BASE, 1440, []), bp(TABLET, 768), bp(PHONE, 390)])), { id: PHONE, width: 390, breakpoint: { baseId: BASE } })).toEqual({});
  });

  it('composite overrides of a base instance apply at nested virtual addresses', () => {
    const master = { type: 'frame', id: 'Mstr0001', name: 'Master', component: { props: [], slots: [] }, children: [text('Txt00001')] };
    const inst = { type: 'instance', id: 'Inst0001', name: 'Inst', componentId: 'Mstr0001' };
    const out = expand(docOf([board(BASE, 1440, [master, inst]), bp(PHONE, 390, { 'Inst0001/Txt00001': { content: 'Mobile' } })]));
    const nested = at(out, PHONE, `${PHONE}/Inst0001/Txt00001`)!;
    expect(nested.content).toBe('Mobile');
    expect(nested).not.toHaveProperty('component');
  });

  it('orphan overrides and stale values are ignored but reported; expansion does not fail', () => {
    const out = expand(
      docOf([
        board(BASE, 1440, [hero()]),
        bp(TABLET, 768, { Gone0001: { content: 'x' }, Title001: { size: -1, color: '#00FF00' } }),
      ]),
    );
    const issues = breakpointOverrideIssues(out);
    expect(issues.some((i) => i.key === 'Gone0001' && i.detail.includes('no longer exists'))).toBe(true);
    expect(issues.some((i) => i.key === 'Title001' && i.detail.includes('size'))).toBe(true);
    expect(at(out, TABLET, `${TABLET}/Title001`)!.size).toBe(40);
    expect(at(out, TABLET, `${TABLET}/Title001`)!.color).toBe('#00FF00');
  });

  it('resolveDocument runs breakpoints before tokens and expandedDocumentNodeAt finds a virtual node', () => {
    const raw = docOf(
      [board(BASE, 1440, [hero()], { fills: [{ type: 'solid', color: { $token: 'colors.bg' } }] }), bp(PHONE, 390, { Title001: { size: 28 } })],
      { tokens: { 'colors.bg': { type: 'color', value: '#FFFFFF' } } },
    );
    const doc = parse(raw);
    const resolved = resolveDocument(doc);
    const phone = resolved.pages[0]!.children[1]! as ResolvedBoardNode;
    expect(phone.fills).toEqual([{ type: 'solid', color: '#FFFFFF' }]);
    expect(at(resolved as never, PHONE, `${PHONE}/Title001`)!.size).toBe(28);
    const hit = expandedDocumentNodeAt(doc, `${PHONE}/Title001`)!;
    expect((hit.node as { size?: number }).size).toBe(28);
    expect(hit.names).toEqual(['Hero', 'Text Title001']);
  });
});
