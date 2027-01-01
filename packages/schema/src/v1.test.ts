import { describe, expect, it } from 'vitest';
import {
  BoardNode,
  CATALOG_HINT,
  COLOR_HINT,
  LakarDocument,
  LakarError,
  NODE_TYPES,
  NodeInput,
  SCHEMA_VERSION,
  XY_HINT,
  findTokenRefs,
  jsonSchemas,
  resolveTokens,
  zodToLakarError,
  type LakarDocument as Doc,
  type ResolvedBoardNode,
} from './index.js';

const board = {
  type: 'board',
  name: 'Home',
  x: 0,
  y: 0,
  width: 1440,
  height: 900,
  screen: 'landing',
  expectedSize: { width: 1440, height: 900 },
  clip: true,
  fills: [{ type: 'solid', color: '#F7F5F0' }],
} as const;

const valid: Record<string, Record<string, unknown>> = {
  board,
  frame: {
    type: 'frame',
    name: 'Hero',
    layout: 'row',
    gap: -8,
    padding: [24, 32],
    align: 'stretch',
    justify: 'space-between',
    width: 'fill',
    height: 'hug',
    minWidth: 320,
    maxWidth: { $token: 'size.content' },
    clip: true,
    scrollY: 120,
    fills: [
      { type: 'linear', angle: 90, stops: [{ offset: 0, color: '#000000' }, { offset: 1, color: { $token: 'colors.accent' } }] },
      { type: 'radial', center: [0.5, 0.25], radius: 0.8, stops: [{ offset: 0, color: '#FFFFFF00' }, { offset: 1, color: '#FFFFFF' }] },
      { type: 'image', assetId: 'a'.repeat(64), fit: 'cover' },
    ],
    stroke: { color: '#E5E5E5', width: 1, align: 'inside', sides: ['bottom'] },
    radius: [12, 12, 0, 0],
    shadows: [{ type: 'drop', x: 0, y: 4, blur: 12, spread: -2, color: '#0000001A' }],
    opacity: 0.9,
    blend: 'multiply',
    blur: 0,
    backdropBlur: 8,
    rotation: -2,
  },
  text: {
    type: 'text',
    name: 'Title',
    content: 'Hello',
    family: 'Inter',
    weight: 600,
    style: 'italic',
    size: { $token: 'type.h1.size' },
    lineHeight: 40,
    letterSpacing: -0.02,
    align: 'center',
    wrap: 'fixed',
    numeric: 'tabular',
    color: { $token: 'colors.text-primary' },
    width: 400,
    opacity: 1,
    shadows: [{ x: 0, y: 1, blur: 2, color: '#00000033' }],
  },
  rect: { type: 'rect', name: 'Line', width: 'fill', height: 1, fills: [{ type: 'solid', color: '#E5E5E5' }], radius: { $token: 'rounded.md' } },
  ellipse: { type: 'ellipse', name: 'Cincin', width: 48, height: 48, startDeg: 0, sweepDeg: -270, inner: 0.8, stroke: { color: '#111111', width: 2, align: 'center' } },
  path: { type: 'path', name: 'Gelombang', d: 'M0 0 L24 24', viewBox: [0, 0, 24, 24], width: 24, height: 24, fills: [{ type: 'solid', color: '#111111' }] },
  icon: { type: 'icon', name: 'Icon / lucide / arrow-right', icon: 'arrow-right', lib: 'lucide', version: '1.74.0', size: 20, color: '#111111', strokeWidth: 1.5, filled: false, position: 'absolute', x: 4, y: 4 },
};

const issueOf = (input: unknown) => {
  const r = NodeInput.safeParse(input);
  expect(r.success).toBe(false);
  return zodToLakarError(r.error!, 'add');
};

describe('catalog v1', () => {
  it('NODE_TYPES is closed: 8 types (v5 adds instance)', () => {
    expect([...NODE_TYPES]).toEqual(['board', 'frame', 'text', 'rect', 'ellipse', 'path', 'icon', 'instance']);
  });

  it.each(Object.entries(valid))('valid example: %s', (_t, input) => {
    const r = NodeInput.safeParse(input);
    expect(r.success, JSON.stringify(r.error?.issues)).toBe(true);
  });

  it.each([
    ['rect', { type: 'rect', name: 'R', x: 4 }],
    ['ellipse', { type: 'ellipse', name: 'E', y: 4 }],
    ['path', { type: 'path', name: 'P', d: 'M0 0', viewBox: [0, 0, 1, 1], x: 1 }],
    ['icon', { type: 'icon', name: 'I', icon: 'x', lib: 'lucide', size: 16, x: 1 }],
    ['text', { type: 'text', name: 'T', content: 'a', size: 12, x: 1 }],
    ['frame', { type: 'frame', name: 'F', y: 1 }],
  ])('x/y on a flow %s →  SCHEMA_INVALID + XY_HINT', (_t, input) => {
    const e = issueOf(input);
    expect(e).toBeInstanceOf(LakarError);
    expect(e.code).toBe('SCHEMA_INVALID');
    expect(e.hint).toBe(XY_HINT);
  });

  it('simple-icons slugs with underscores pass; uppercase/leading _ refused', () => {
    const icon = (name: string) => ({ type: 'icon', name: 'I', icon: name, lib: 'simple-icons', size: 16 });
    expect(NodeInput.safeParse(icon('hive_blockchain')).success).toBe(true);
    expect(NodeInput.safeParse(icon('_x')).success).toBe(false);
    expect(NodeInput.safeParse(icon('Github')).success).toBe(false);
  });

  it('x/y on an absolute node passes (all child types)', () => {
    expect(NodeInput.safeParse({ type: 'ellipse', name: 'E', position: 'absolute', x: 4, y: 4 }).success).toBe(true);
    expect(NodeInput.safeParse({ type: 'rect', name: 'R', position: 'absolute', x: 4 }).success).toBe(true);
  });

  it('XY_HINT takes priority over the colour hint', () => {
    expect(issueOf({ type: 'rect', name: 'R', x: 4, fills: [{ type: 'solid', color: 'red' }] }).hint).toBe(XY_HINT);
  });

  it.each([
    ['text color by name', { type: 'text', name: 'T', content: 'a', size: 12, color: 'red' }],
    ['fill rgba', { type: 'rect', name: 'R', fills: [{ type: 'solid', color: 'rgba(0,0,0,1)' }] }],
    ['short stroke hex', { type: 'rect', name: 'R', stroke: { color: '#FFF', width: 1, align: 'inside' } }],
    ['shadow rgba', { type: 'rect', name: 'R', shadows: [{ x: 0, y: 0, blur: 1, color: 'rgba(0,0,0,.1)' }] }],
    ['stop gradien', { type: 'frame', name: 'F', fills: [{ type: 'linear', angle: 0, stops: [{ offset: 0, color: 'blue' }, { offset: 1, color: '#000000' }] }] }],
  ])('non-hex colour (%s) → SCHEMA_INVALID + colour hint', (_l, input) => {
    const e = issueOf(input);
    expect(e.code).toBe('SCHEMA_INVALID');
    expect(e.hint).toBe(COLOR_HINT);
  });

  it.each([{ type: 'image', name: 'I' }, { type: 'group', name: 'G' }, { name: 'no type' }])('type outside the catalog %j → catalog hint', (input) => {
    const e = issueOf(input);
    expect(e.code).toBe('SCHEMA_INVALID');
    expect(e.hint).toBe(CATALOG_HINT);
    expect(e.hint).toContain('board | frame | text | rect | ellipse | path | icon');
  });

  it('unknown fill type → SCHEMA_INVALID without the node catalog hint', () => {
    const e = issueOf({ type: 'rect', name: 'R', fills: [{ type: 'gradient', stops: [] }] });
    expect(e.code).toBe('SCHEMA_INVALID');
    expect(e.hint).not.toBe(CATALOG_HINT);
  });

  it('a stray x key inside a token ref → not XY_HINT', () => {
    const e = issueOf({ type: 'rect', name: 'R', width: { $token: 'a', x: 1 } });
    expect(e.code).toBe('SCHEMA_INVALID');
    expect(e.hint).not.toBe(XY_HINT);
  });

  it.each([
    ['ellipse inner 1.5', { type: 'ellipse', name: 'E', inner: 1.5 }],
    ['ellipse inner 1', { type: 'ellipse', name: 'E', inner: 1 }],
    ['ellipse sweepDeg 400', { type: 'ellipse', name: 'E', sweepDeg: 400 }],
    ['ellipse radius (does not exist)', { type: 'ellipse', name: 'E', radius: 4 }],
    ['path viewBox w=0', { type: 'path', name: 'P', d: 'M0 0', viewBox: [0, 0, 0, 24] }],
    ['empty path d', { type: 'path', name: 'P', d: '', viewBox: [0, 0, 24, 24] }],
    ['path viewBox with 3 numbers', { type: 'path', name: 'P', d: 'M0 0', viewBox: [0, 0, 24] }],
    ['unknown key', { type: 'rect', name: 'R', foo: 1 }],
    ['text stroke (not textStroke)', { type: 'text', name: 'T', content: 'a', size: 12, stroke: { color: '#000000', width: 1, align: 'inside' } }],
    ['text weight 1001', { type: 'text', name: 'T', content: 'a', size: 12, weight: 1001 }],
    ['opacity 2', { type: 'rect', name: 'R', opacity: 2 }],
    ['unknown blend', { type: 'rect', name: 'R', blend: 'add' }],
    ['stroke sides berulang', { type: 'rect', name: 'R', stroke: { color: '#000000', width: 1, align: 'inside', sides: ['top', 'top'] } }],
    ['empty stroke sides', { type: 'rect', name: 'R', stroke: { color: '#000000', width: 1, align: 'inside', sides: [] } }],
    ['gradien 1 stop', { type: 'rect', name: 'R', fills: [{ type: 'linear', angle: 0, stops: [{ offset: 0, color: '#000000' }] }] }],
    ['image assetId is not a hash', { type: 'rect', name: 'R', fills: [{ type: 'image', assetId: 'photo.png', fit: 'cover' }] }],
    ['radial radius 0', { type: 'rect', name: 'R', fills: [{ type: 'radial', radius: 0, stops: [{ offset: 0, color: '#000000' }, { offset: 1, color: '#000000' }] }] }],
    ['unknown icon lib', { type: 'icon', name: 'I', icon: 'x', lib: 'phosphor', size: 16 }],
    ['icon name not canonical', { type: 'icon', name: 'I', icon: 'Arrow Right', lib: 'lucide', size: 16 }],
    ['icon without the icon field', { type: 'icon', name: 'Icon / lucide / x', lib: 'lucide', size: 16 }],
    ['unknown width string', { type: 'rect', name: 'R', width: 'auto' }],
    ['unknown token name', { type: 'rect', name: 'R', width: { $token: 'Spacing.MD' } }],
    ['token with another key', { type: 'rect', name: 'R', width: { $token: 'a', x: 1 } }],
    ['board clip false', { ...board, clip: false }],
    ['padding with 3 values', { type: 'frame', name: 'F', padding: [1, 2, 3] }],
  ])('refused with SCHEMA_INVALID: %s', (_l, input) => {
    expect(issueOf(input).code).toBe('SCHEMA_INVALID');
  });
});

const doc = (pages: unknown[], tokens?: Record<string, unknown>): Doc =>
  LakarDocument.parse({ schemaVersion: SCHEMA_VERSION, id: 'Dddddddd', rev: 3, ...(tokens ? { tokens } : {}), pages });

const fullDoc = () =>
  doc(
    [
      {
        id: 'Pppppppp',
        name: 'Page 1',
        children: [
          {
            ...board,
            id: 'Bbbbbbbb',
            fills: [{ type: 'solid', color: { $token: 'colors.surface' } }],
            children: [
              {
                ...valid.frame,
                id: 'Ffffffff',
                children: [
                  { ...valid.text, id: 'Tttttttt' },
                  { ...valid.rect, id: 'Rrrrrrrr' },
                  { ...valid.ellipse, id: 'Eeeeeeee' },
                  { ...valid.path, id: 'Hhhhhhhh' },
                  { ...valid.icon, id: 'Iiiiiiii' },
                ],
              },
            ],
          },
        ],
      },
    ],
    {
      'colors.surface': { type: 'color', value: '#FFFFFF' },
      'colors.accent': { type: 'color', value: '#2F6BFF' },
      'colors.text-primary': { type: 'color', value: '#1A1A1A' },
      'type.h1.size': { type: 'fontSize', value: 40 },
      'rounded.md': { type: 'radius', value: 8 },
      'size.content': { type: 'container', value: 1200 },
    },
  );

describe('document and tokens', () => {
  it('a full document with tokens and all seven types passes', () => {
    expect(() => fullDoc()).not.toThrow();
  });

  it('the old tracer document (without clip/fills/tokens) still passes', () => {
    // Content of the v1 tracer document; the file version is raised by the 1→2 identity migration (@lakar/core, tested in migrate.test.ts).
    const tracer = {
      schemaVersion: SCHEMA_VERSION,
      id: 'Dddddddd',
      rev: 1,
      pages: [
        {
          id: 'Pppppppp',
          name: 'Page 1',
          children: [
            {
              type: 'board',
              name: 'Tracer',
              x: 0,
              y: 0,
              width: 390,
              height: 844,
              screen: 'mobile',
              id: 'Bbbbbbbb',
              children: [{ type: 'text', name: 'Title', content: 'Hello from Lakar', size: 32, id: 'Tttttttt' }],
            },
          ],
        },
      ],
    };
    expect(LakarDocument.safeParse(tracer).success).toBe(true);
  });

  it('stored node: an unknown type inside a frame is refused with the deepest path', () => {
    const r = BoardNode.safeParse({ ...board, id: 'Bbbbbbbb', children: [{ type: 'frame', name: 'F', id: 'Ffffffff', children: [{ type: 'image', name: 'I', id: 'Iiiiiiii' }] }] });
    expect(r.success).toBe(false);
    const e = zodToLakarError(r.error!, 'document');
    expect(e.message).toContain('children.0.children.0.type');
    expect(e.hint).toBe(CATALOG_HINT);
  });

  it('an invalid token name in the tokens map is refused', () => {
    expect(() => doc([{ id: 'Pppppppp', name: 'P', children: [] }], { 'Not A Name': { type: 'spacing', value: 1 } })).toThrow();
    expect(() => doc([{ id: 'Pppppppp', name: 'P', children: [] }], { 'a.b': { type: 'fontFamily', value: '' } })).toThrow();
  });

  it('token references are stored as they are; resolveTokens replaces them with values without mutating the input', () => {
    const d = fullDoc();
    const before = structuredClone(d);
    const text = ((d.pages[0]!.children[0] as BoardNode).children[0] as { children: { color?: unknown }[] }).children[0]!;
    expect(text.color).toEqual({ $token: 'colors.text-primary' });
    const r = resolveTokens(d);
    expect(d).toEqual(before);
    expect(findTokenRefs(r)).toEqual([]);
    const b = r.pages[0]!.children[0]! as ResolvedBoardNode;
    expect(b.fills).toEqual([{ type: 'solid', color: '#FFFFFF' }]);
    const frame = b.children[0]!;
    if (frame.type !== 'frame') throw new Error('frame');
    expect(frame.maxWidth).toBe(1200);
    expect(frame.fills![0]).toMatchObject({ stops: [{}, { color: '#2F6BFF' }] });
    const t = frame.children[0]!;
    if (t.type !== 'text') throw new Error('text');
    expect(t.color).toBe('#1A1A1A');
    expect(t.size).toBe(40);
    expect(frame.children[1]).toMatchObject({ radius: 8 });
  });

  it('findTokenRefs reports path and name', () => {
    expect(findTokenRefs({ a: [{ c: { $token: 'x.y' } }], b: { $token: 'z' } })).toEqual([
      { path: ['a', 0, 'c'], token: 'x.y' },
      { path: ['b'], token: 'z' },
    ]);
  });

  it('unknown token → TOKEN_UNKNOWN, every name reported + suggestions', () => {
    const d = fullDoc();
    const frame = (d.pages[0]!.children[0] as BoardNode).children[0] as { gap?: unknown; minWidth?: unknown };
    frame.gap = { $token: 'spacing.3' };
    frame.minWidth = { $token: 'colors.acent' };
    try {
      resolveTokens(d);
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(LakarError);
      const err = e as LakarError;
      expect(err.code).toBe('TOKEN_UNKNOWN');
      expect(err.message).toContain('spacing.3');
      expect(err.message).toContain('colors.acent');
      expect(err.message).toContain('colors.accent');
    }
  });

  it('unknown token with no tokens at all → TOKEN_UNKNOWN', () => {
    const d = doc([{ id: 'Pppppppp', name: 'P', children: [{ ...board, id: 'Bbbbbbbb', fills: [{ type: 'solid', color: { $token: 'colors.bg' } }], children: [] }] }]);
    expect(() => resolveTokens(d)).toThrow(expect.objectContaining({ code: 'TOKEN_UNKNOWN' }));
  });

  it('token of the wrong type (number in a colour slot) → SCHEMA_INVALID names path and token', () => {
    const d = fullDoc();
    d.tokens!['colors.text-primary'] = { type: 'spacing', value: 16 };
    try {
      resolveTokens(d);
      expect.unreachable();
    } catch (e) {
      const err = e as LakarError;
      expect(err.code).toBe('SCHEMA_INVALID');
      expect(err.message).toContain('pages.0.children.0.children.0.children.0.color');
      expect(err.message).toContain('colors.text-primary');
    }
  });

  it('string token in a number slot → SCHEMA_INVALID', () => {
    const d = fullDoc();
    d.tokens!['type.h1.size'] = { type: 'fontFamily', value: 'big' };
    expect(() => resolveTokens(d)).toThrow(expect.objectContaining({ code: 'SCHEMA_INVALID' }));
  });
});

describe('jsonSchemas', () => {
  const { document, node } = jsonSchemas();
  const text = JSON.stringify(node);

  it('includes all eight node types', () => {
    for (const t of NODE_TYPES) expect(text).toContain(`"const":"${t}"`);
    const docText = JSON.stringify(document);
    for (const t of NODE_TYPES) expect(docText).toContain(`"const":"${t}"`);
  });

  it('strict objects → additionalProperties:false', () => {
    expect(document.additionalProperties).toBe(false);
    const variants = (node as { oneOf?: { additionalProperties?: unknown }[]; anyOf?: { additionalProperties?: unknown }[] }).oneOf ?? (node as { anyOf: { additionalProperties?: unknown }[] }).anyOf;
    expect(variants).toHaveLength(NODE_TYPES.length);
    for (const v of variants) expect(v.additionalProperties).toBe(false);
  });

  it('includes the $token reference shape', () => {
    expect(text).toContain('"$token"');
    expect(text).toMatch(/"required":\["\$token"\]/);
  });
});
