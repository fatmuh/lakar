import { describe, expect, it } from 'vitest';
import {
  BoardNode,
  ErrorCode,
  FrameInput,
  LakarDocument,
  LakarError,
  NodeInput,
  PACKAGE,
  SCHEMA_VERSION,
  Slug,
  XY_HINT,
  zodToLakarError,
} from './index.js';

const board = { type: 'board', name: 'B', x: 0, y: 0, width: 390, height: 844, screen: 'mobile' } as const;

describe('@lakar/schema', () => {
  it('exports the package name', () => {
    expect(PACKAGE).toBe('@lakar/schema');
  });

  it('the AD-11 ErrorCode enum has 16 codes (NOT_SUPPORTED file transport, FORBIDDEN sync server)', () => {
    expect(ErrorCode.options).toHaveLength(16);
    expect(ErrorCode.options).toContain('E_NO_SNAPSHOT');
    expect(ErrorCode.options).toContain('VERSION_MISMATCH');
    expect(ErrorCode.options).toContain('NOT_SUPPORTED');
    expect(ErrorCode.options).toContain('FORBIDDEN');
  });

  it.each([
    ['board valid', board, true],
    ['board without screen', { ...board, screen: undefined }, false],
    ['unknown board screen', { ...board, screen: 'tablet' }, false],
    ['text valid', { type: 'text', name: 'T', content: 'hi', size: 16 }, true],
    ['text color hex8', { type: 'text', name: 'T', content: 'hi', size: 16, color: '#11223344' }, true],
    ['text color rgba refused', { type: 'text', name: 'T', content: 'hi', size: 16, color: 'rgba(0,0,0,1)' }, false],
    ['text with family (v1)', { type: 'text', name: 'T', content: 'a', size: 16, family: 'Inter' }, true],
    ['text with x refused (flow)', { type: 'text', name: 'T', content: 'a', size: 16, x: 10 }, false],
    ['text without name refused', { type: 'text', content: 'a', size: 16 }, false],
    ['frame flow', { type: 'frame', name: 'F', layout: 'row', gap: -4, padding: 8, align: 'center', justify: 'space-between' }, true],
    ['flow frame with x refused', { type: 'frame', name: 'F', x: 1 }, false],
    ['absolute frame with x/y', { type: 'frame', name: 'F', position: 'absolute', x: 1, y: 2 }, true],
    ['unknown frame layout', { type: 'frame', name: 'F', layout: 'wrap' }, false],
    ['frame wrap true (v9)', { type: 'frame', name: 'F', layout: 'row', wrap: true }, true],
    ['frame wrap false (v9)', { type: 'frame', name: 'F', layout: 'row', wrap: false }, true],
    ['non-boolean frame wrap refused', { type: 'frame', name: 'F', layout: 'row', wrap: 'wrap' }, false],
    ['null frame wrap refused', { type: 'frame', name: 'F', layout: 'row', wrap: null }, false],
    ['wrap on another node refused', { type: 'rect', name: 'R', wrap: true }, false],
    ['wrap true on text refused (enum auto|wrap|fixed)', { type: 'text', name: 'T', content: 'x', size: 14, wrap: true }, false],
    ['rect is now in the catalog', { type: 'rect', name: 'R' }, true],
    ['unknown type', { type: 'image', name: 'I' }, false],
  ])('NodeInput: %s', (_label, input, ok) => {
    expect(NodeInput.safeParse(input).success).toBe(ok);
  });

  it('x on a flow node → SCHEMA_INVALID with an x/y hint', () => {
    const r = NodeInput.safeParse({ type: 'text', name: 'T', content: 'a', size: 16, x: 10 });
    expect(r.success).toBe(false);
    const e = zodToLakarError(r.error!, 'add');
    expect(e).toBeInstanceOf(LakarError);
    expect(e.code).toBe('SCHEMA_INVALID');
    expect(e.hint).toBe(XY_HINT);
    const f = FrameInput.safeParse({ type: 'frame', name: 'F', y: 3 });
    expect(zodToLakarError(f.error!, 'add').hint).toBe(XY_HINT);
  });

  it('BoardNode is recursive (frame inside frame)', () => {
    const node = {
      ...board,
      id: 'AAAAAAAA',
      children: [{ type: 'frame', name: 'F', id: 'BBBBBBBB', children: [{ type: 'text', name: 'T', id: 'CCCCCCCC', content: 'x', size: 12 }] }],
    };
    expect(BoardNode.safeParse(node).success).toBe(true);
    expect(BoardNode.safeParse({ ...node, id: 'short' }).success).toBe(false);
  });

  it('LakarDocument: schemaVersion = SCHEMA_VERSION (27) and at least 1 page; v1..v26 only through migration (@lakar/core)', () => {
    expect(SCHEMA_VERSION).toBe(27);
    const doc = { schemaVersion: SCHEMA_VERSION, id: 'Dddddddd', rev: 0, pages: [{ id: 'Pppppppp', name: 'Page 1', children: [] }] };
    expect(LakarDocument.safeParse(doc).success).toBe(true);
    expect(LakarDocument.safeParse({ ...doc, schemaVersion: 16 }).success).toBe(false);
    expect(LakarDocument.safeParse({ ...doc, schemaVersion: 10 }).success).toBe(false);
    expect(LakarDocument.safeParse({ ...doc, schemaVersion: 9 }).success).toBe(false);
    expect(LakarDocument.safeParse({ ...doc, schemaVersion: 8 }).success).toBe(false);
    expect(LakarDocument.safeParse({ ...doc, schemaVersion: 7 }).success).toBe(false);
    expect(LakarDocument.safeParse({ ...doc, schemaVersion: 6 }).success).toBe(false);
    expect(LakarDocument.safeParse({ ...doc, schemaVersion: 5 }).success).toBe(false);
    expect(LakarDocument.safeParse({ ...doc, schemaVersion: 4 }).success).toBe(false);
    expect(LakarDocument.safeParse({ ...doc, schemaVersion: 3 }).success).toBe(false);
    expect(LakarDocument.safeParse({ ...doc, schemaVersion: 2 }).success).toBe(false);
    expect(LakarDocument.safeParse({ ...doc, schemaVersion: 1 }).success).toBe(false);
    expect(LakarDocument.safeParse({ ...doc, pages: [] }).success).toBe(false);
  });

  it('comments (v10): optional; strict threads — layer pin/free point, status open/resolved, optional resolvedAt', () => {
    const doc = { schemaVersion: SCHEMA_VERSION, id: 'Dddddddd', rev: 0, pages: [{ id: 'Pppppppp', name: 'Page 1', children: [] }] };
    const msg = { author: { kind: 'agent', name: 'claude-code' }, text: 'hello', at: '2026-11-24T00:00:00Z' };
    const thread = { id: 'Ttttttt1', pageId: 'Pppppppp', x: 10, y: 20, status: 'open', messages: [msg] };
    expect(LakarDocument.safeParse({ ...doc, comments: [thread] }).success).toBe(true);
    expect(LakarDocument.safeParse({ ...doc, comments: [{ ...thread, nodeId: 'Nnnnnnn1' }] }).success).toBe(true);
    expect(LakarDocument.safeParse({ ...doc, comments: [{ ...thread, status: 'resolved', resolvedAt: '2026-11-24T01:00:00Z' }] }).success).toBe(true);
    // Unknown status, empty messages, unknown fields and non-array comments are refused (strict).
    expect(LakarDocument.safeParse({ ...doc, comments: [{ ...thread, status: 'closed' }] }).success).toBe(false);
    expect(LakarDocument.safeParse({ ...doc, comments: [{ ...thread, messages: [] }] }).success).toBe(false);
    expect(LakarDocument.safeParse({ ...doc, comments: [{ ...thread, foo: 1 }] }).success).toBe(false);
    expect(LakarDocument.safeParse({ ...doc, comments: [{ ...thread, messages: [{ ...msg, author: { kind: 'robot', name: 'x' } }] }] }).success).toBe(false);
    expect(LakarDocument.safeParse({ ...doc, comments: {} }).success).toBe(false);
  });

  it('fixRequest (v12): optional; status open/done/failed/cancelled, optional agent+note, unknown fields refused (strict)', () => {
    const doc = { schemaVersion: SCHEMA_VERSION, id: 'Dddddddd', rev: 0, pages: [{ id: 'Pppppppp', name: 'Page 1', children: [] }] };
    const msg = { author: { kind: 'user', name: 'You' }, text: 'hello', at: '2026-11-24T00:00:00Z' };
    const thread = { id: 'Ttttttt1', pageId: 'Pppppppp', x: 10, y: 20, status: 'open', messages: [msg] };
    const open = { status: 'open', at: '2026-11-24T01:00:00Z' };
    // Without fixRequest and every status is valid; agent and note are optional.
    expect(LakarDocument.safeParse({ ...doc, comments: [thread] }).success).toBe(true);
    expect(LakarDocument.safeParse({ ...doc, comments: [{ ...thread, fixRequest: open }] }).success).toBe(true);
    expect(LakarDocument.safeParse({ ...doc, comments: [{ ...thread, fixRequest: { status: 'done', agent: 'claude-code', at: 'x', note: 'done' } }] }).success).toBe(true);
    expect(LakarDocument.safeParse({ ...doc, comments: [{ ...thread, fixRequest: { status: 'failed', agent: 'codex', at: 'x', note: 'failed' } }] }).success).toBe(true);
    expect(LakarDocument.safeParse({ ...doc, comments: [{ ...thread, fixRequest: { status: 'cancelled', at: 'x' } }] }).success).toBe(true);
    // Unknown status, missing at, agent/note over the limit and unknown fields are refused.
    expect(LakarDocument.safeParse({ ...doc, comments: [{ ...thread, fixRequest: { status: 'working', at: 'x' } }] }).success).toBe(false);
    expect(LakarDocument.safeParse({ ...doc, comments: [{ ...thread, fixRequest: { status: 'open' } }] }).success).toBe(false);
    expect(LakarDocument.safeParse({ ...doc, comments: [{ ...thread, fixRequest: { ...open, agent: 'a'.repeat(81) } }] }).success).toBe(false);
    expect(LakarDocument.safeParse({ ...doc, comments: [{ ...thread, fixRequest: { ...open, note: 'n'.repeat(4001) } }] }).success).toBe(false);
    expect(LakarDocument.safeParse({ ...doc, comments: [{ ...thread, fixRequest: { ...open, foo: 1 } }] }).success).toBe(false);
  });

  it('interactions/flows (v13): optional; strict — navigate/back/openLink, trigger enum, transition', () => {
    const doc = { schemaVersion: SCHEMA_VERSION, id: 'Dddddddd', rev: 0, pages: [{ id: 'Pppppppp', name: 'Page 1', children: [{ ...board, id: 'Bbbbbbb1', children: [] }] }] };
    const tap = { id: 'Intr0001', trigger: 'tap', action: { kind: 'navigate', boardId: 'Bbbbbbb1' } };
    const node = (interactions: unknown) => ({ type: 'rect', name: 'R', id: 'Rrrrrrr1', ...(interactions !== undefined ? { interactions } : {}) });
    const docWith = (children: unknown[], flows?: unknown) => ({ ...doc, pages: [{ id: 'Pppppppp', name: 'Page 1', children }], ...(flows !== undefined ? { flows } : {}) });
    // Child nodes and boards may have interactions; both the full and minimal shapes are valid.
    expect(LakarDocument.safeParse(docWith([{ ...board, id: 'Bbbbbbb1', children: [node([tap])] }])).success).toBe(true);
    expect(LakarDocument.safeParse(docWith([{ ...board, id: 'Bbbbbbb1', interactions: [{ ...tap, action: { kind: 'back' } }], children: [] }])).success).toBe(true);
    expect(LakarDocument.safeParse(docWith([{ ...board, id: 'Bbbbbbb1', children: [node([{ ...tap, transition: { kind: 'slide', direction: 'left', durationMs: 250, easing: 'ease-out' } }])] }])).success).toBe(true);
    expect(LakarDocument.safeParse(docWith([{ ...board, id: 'Bbbbbbb1', children: [node([{ ...tap, action: { kind: 'openLink', url: 'https://example.com' } }])] }])).success).toBe(true);
    // Unknown triggers/actions/keys and short ids are refused.
    expect(LakarDocument.safeParse(docWith([{ ...board, id: 'Bbbbbbb1', children: [node([{ ...tap, trigger: 'click' }])] }])).success).toBe(true);
    expect(LakarDocument.safeParse(docWith([{ ...board, id: 'Bbbbbbb1', children: [node([{ ...tap, trigger: 'wheel' }])] }])).success).toBe(false);
    expect(LakarDocument.safeParse(docWith([{ ...board, id: 'Bbbbbbb1', children: [node([{ ...tap, action: { kind: 'setVariable', nodeId: 'Rrrrrrr1' } }])] }])).success).toBe(false);
    expect(LakarDocument.safeParse(docWith([{ ...board, id: 'Bbbbbbb1', children: [node([{ ...tap, id: 'short' }])] }])).success).toBe(false);
    expect(LakarDocument.safeParse(docWith([{ ...board, id: 'Bbbbbbb1', children: [node([{ ...tap, foo: 1 }])] }])).success).toBe(false);
    // flows: {id, name, startBoardId}; strict.
    const flow = { id: 'Flow0001', name: 'Primary', startBoardId: 'Bbbbbbb1' };
    expect(LakarDocument.safeParse(docWith([{ ...board, id: 'Bbbbbbb1', children: [] }], [flow])).success).toBe(true);
    expect(LakarDocument.safeParse(docWith([{ ...board, id: 'Bbbbbbb1', children: [] }], [{ ...flow, foo: 1 }])).success).toBe(false);
    expect(LakarDocument.safeParse(docWith([{ ...board, id: 'Bbbbbbb1', children: [] }], [{ ...flow, startBoardId: 'x' }])).success).toBe(false);
  });

  it.each([
    ['tracer-a', true],
    ['a', true],
    ['../x', false],
    ['A B', false],
    ['', false],
    ['-a', false],
    ['a'.repeat(65), false],
  ])('Slug %j → %s', (slug, ok) => {
    expect(Slug.safeParse(slug).success).toBe(ok);
  });
});
