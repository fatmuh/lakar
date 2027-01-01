// Agent presence (app 5): derived purely from the activity stream + document index, no DOM.
import { describe, expect, it } from 'vitest';
import { activityReducer, initialActivity, sessionsForSlug, type ActivityCall, type ActivityEvent, type ActivityState } from './activity.ts';
import type { NodeInfo } from './format.ts';
import { CHANGED_MAX, agentPresence, callLocation, layerMarks } from './presence.ts';

const T0 = Date.parse('2026-11-22T10:00:00.000Z');
const iso = (ms: number) => new Date(ms).toISOString();

let seq = 0;
const ev = (call: Partial<ActivityCall> & Pick<ActivityCall, 'callId' | 'status'>): ActivityEvent => ({
  seq: ++seq,
  type: 'call',
  call: { session: 'sess0001', client: 'claude-code', tool: 'execute', slug: 'a', startedAt: iso(T0), ...call },
});
const run = (...events: ActivityEvent[]): ActivityState => events.reduce((s, event) => activityReducer(s, { type: 'event', event }), initialActivity);

const node = (id: string, boardId: string, parentId?: string): [string, NodeInfo] => [id, { id, name: `N ${id}`, type: id === boardId ? 'board' : 'frame', boardId, pageIndex: 0, path: [], parentId }];
const index = new Map<string, NodeInfo>([node('B1', 'B1'), node('B2', 'B2'), node('f1', 'B1', 'B1'), node('t1', 'B1', 'f1'), node('c1', 'B1', 'f1'), node('g1', 'B2', 'B2')]);

const presence = (state: ActivityState, now: number, idx = index) => agentPresence(sessionsForSlug(state, 'a', now), idx, now);

const execDone = (over: Partial<ActivityCall> = {}) =>
  ev({ callId: 'x1', status: 'done', durationMs: 500, rev: 1, created: ['c1'], boards: ['B1'], bounds: { B1: [0, 0, 390, 844], f1: [0, 0, 390, 200], c1: [16, 40, 120, 80] }, ...over });

describe('callLocation', () => {
  it('execute: first created id that has bounds, then the first non-board, then the board', () => {
    const base: ActivityCall = { callId: 'a', session: 's', tool: 'execute', status: 'done', startedAt: iso(T0), boards: ['B1'] };
    expect(callLocation({ ...base, created: ['zz', 'c1'], bounds: { B1: [0, 0, 1, 1], c1: [1, 2, 3, 4] } }, index)).toEqual({ boardId: 'B1', nodeId: 'c1', rect: [1, 2, 3, 4] });
    // created not in the index yet → skipped; first non-board.
    expect(callLocation({ ...base, created: ['new'], bounds: { new: [0, 0, 1, 1], B1: [0, 0, 1, 1], t1: [5, 6, 7, 8] } }, index)).toEqual({ boardId: 'B1', nodeId: 't1', rect: [5, 6, 7, 8] });
    expect(callLocation({ ...base, bounds: { B1: [0, 0, 1, 1] } }, index)).toEqual({ boardId: 'B1' });
    // error / running → no location.
    expect(callLocation({ ...base, status: 'error', bounds: { c1: [1, 2, 3, 4] } }, index)).toBeUndefined();
    expect(callLocation({ ...base, status: 'running' }, index)).toBeUndefined();
  });

  it('inspect: target (bounds from the event); screenshot/export/layout_check: the whole target board', () => {
    const base: ActivityCall = { callId: 'a', session: 's', tool: 'inspect', status: 'done', startedAt: iso(T0) };
    expect(callLocation({ ...base, target: 't1', bounds: { t1: [1, 1, 2, 2] } }, index)).toEqual({ boardId: 'B1', nodeId: 't1', rect: [1, 1, 2, 2] });
    expect(callLocation({ ...base, target: 't1' }, index)).toEqual({ boardId: 'B1', nodeId: 't1' });
    expect(callLocation({ ...base, target: 'B2' }, index)).toEqual({ boardId: 'B2' });
    expect(callLocation({ ...base, target: 'none' }, index)).toBeUndefined();
    expect(callLocation({ ...base, tool: 'screenshot', target: 'B2', boards: ['B2'] }, index)).toEqual({ boardId: 'B2' });
    expect(callLocation({ ...base, tool: 'export', target: 'g1' }, index)).toEqual({ boardId: 'B2' });
    expect(callLocation({ ...base, tool: 'layout_check', target: 'B1' }, index)).toEqual({ boardId: 'B1' });
    expect(callLocation({ ...base, tool: 'layout_check', boards: ['B1', 'B2'] }, index)).toBeUndefined();
    expect(callLocation({ ...base, tool: 'read_skill', target: 'webapp' }, index)).toBeUndefined();
  });
});

describe('agentPresence', () => {
  it('a finished execute creating a card → idle at c1, highlight c1 (primary, created) + other changed nodes', () => {
    const now = T0 + 2000;
    const [p] = presence(run(ev({ callId: 'x1', status: 'running' }), execDone()), now);
    expect(p).toMatchObject({ session: 'sess0001', label: 'Claude Code', color: 'lakar', working: false, boardId: 'B1', nodeId: 'c1', rect: [16, 40, 120, 80], primary: 'c1', changedKey: 'x1' });
    expect(p!.action).toBeUndefined();
    // Boards are not highlighted; primary node first.
    expect(p!.changed).toEqual([
      { id: 'c1', boardId: 'B1', rect: [16, 40, 120, 80], created: true },
      { id: 'f1', boardId: 'B1', rect: [0, 0, 390, 200], created: false },
    ]);
    // Story 3: touched board ("Just changed" tag) and first new node ("Added · name" tag).
    expect(p!.changedBoards).toEqual(['B1']);
    expect(p!.added).toEqual({ id: 'c1', name: 'N c1' });
  });

  // spec-design-batch item 4: the session model (`x-lakar-model`) goes into presence for the cursor tag.
  it('a session with a model → presence.model; without a model → no field', () => {
    const now = T0 + 2000;
    const hello: ActivityEvent = { seq: ++seq, type: 'session', session: { id: 'sess0001', client: 'lakar-mcp', agent: 'claude-code', model: 'Opus 5.5', createdAt: iso(T0), executes: 1 } };
    const [p] = presence(run(hello, ev({ callId: 'x1', status: 'running' }), execDone()), now);
    expect(p).toMatchObject({ label: 'Claude Code', model: 'Opus 5.5' });
    const [q] = presence(run(ev({ callId: 'x1', status: 'running' }), execDone()), now);
    expect(q && 'model' in q).toBe(false);
  });

  it('a new execute starting → cursor stays at c1, working with action "execute · …"', () => {
    const now = T0 + 3000;
    const [p] = presence(run(execDone(), ev({ callId: 'x2', status: 'running', startedAt: iso(T0 + 2500), description: 'Add pricing cards' })), now);
    expect(p).toMatchObject({ working: true, action: 'execute · Add pricing cards', boardId: 'B1', nodeId: 'c1' });
  });

  it('first execute of the session still running → no cursor', () => {
    expect(presence(run(ev({ callId: 'x1', status: 'running' })), T0 + 100)).toEqual([]);
  });

  it('running for more than 40 s without a done event → the working state clears itself', () => {
    const now = T0 + 45_000;
    const [p] = presence(run(execDone(), ev({ callId: 'x2', status: 'running', startedAt: iso(T0 + 4_000), description: 'Long running edit' })), now);
    expect(p).toMatchObject({ boardId: 'B1', nodeId: 'c1', working: false });
    expect(p!.action).toBeUndefined();
  });

  it('failed execute → location unchanged, no highlight', () => {
    const now = T0 + 4000;
    const s = run(
      ev({ callId: 'i1', tool: 'inspect', status: 'done', target: 't1', bounds: { t1: [1, 2, 3, 4] }, durationMs: 10 }),
      ev({ callId: 'x1', status: 'error', startedAt: iso(T0 + 1000), durationMs: 100, error: { code: 'EXEC_ERROR', message: 'x' } }),
    );
    const [p] = presence(s, now);
    expect(p).toMatchObject({ boardId: 'B1', nodeId: 't1', rect: [1, 2, 3, 4], changed: [], changedBoards: [] });
    expect(p!.changedKey).toBeUndefined();
    expect(p!.added).toBeUndefined();
  });

  it('an execute that only deletes nodes (no node bounds) → the board tag still lights up', () => {
    const [p] = presence(run(ev({ callId: 'x9', status: 'done', durationMs: 100, rev: 2, boards: ['B2'], bounds: { B2: [0, 0, 390, 844] } })), T0 + 1000);
    expect(p).toMatchObject({ changedKey: 'x9', changedBoards: ['B2'], changed: [] });
  });

  it('execute > 10 s ago (e.g. hello after reconnect) → no highlight; session not Live → no cursor', () => {
    const s = run(execDone());
    const [p] = presence(s, T0 + 500 + 10_001);
    expect(p).toMatchObject({ nodeId: 'c1', changed: [] });
    expect(presence(s, T0 + 120_000)).toEqual([]);
  });

  it('a node not in the index yet is skipped (appears after the document reloads)', () => {
    const before = new Map([...index].filter(([id]) => id !== 'c1'));
    const [p] = presence(run(execDone()), T0 + 1000, before);
    expect(p).toMatchObject({ boardId: 'B1', nodeId: 'f1' });
    expect(p!.changed.map((c) => c.id)).toEqual(['f1']);
    expect(p!.primary).toBe('f1');
  });

  it('highlight at most 12 nodes', () => {
    const many = new Map(index);
    const bounds: Record<string, [number, number, number, number]> = {};
    for (let i = 0; i < 20; i++) {
      many.set(`n${i}`, node(`n${i}`, 'B1')[1]);
      bounds[`n${i}`] = [i, i, 10, 10];
    }
    const [p] = presence(run(execDone({ created: [], bounds })), T0 + 1000, many);
    expect(p!.changed).toHaveLength(CHANGED_MAX);
  });

  it('a single Codex agent → Lakar colour; layout_check with a board target → the whole board', () => {
    const s = run(ev({ callId: 'l1', session: 'sess0002', client: 'codex-cli', tool: 'layout_check', target: 'B2', boards: ['B2'], status: 'warning', durationMs: 50 }));
    const [p] = presence(s, T0 + 1000);
    expect(p).toMatchObject({ label: 'Codex', color: 'lakar', boardId: 'B2', working: false });
    expect(p!.nodeId).toBeUndefined();
  });
});

describe('layerMarks', () => {
  it('agent (node location while working) > created > changed', () => {
    const now = T0 + 3000;
    const working = presence(run(execDone(), ev({ callId: 'x2', status: 'running', startedAt: iso(T0 + 2500) })), now);
    expect(layerMarks(working)).toEqual(
      new Map([
        ['c1', { mark: 'agent', color: 'lakar' }],
        ['f1', { mark: 'changed', color: 'lakar', key: 'x1' }],
      ]),
    );
    const idle = presence(run(execDone()), T0 + 1000);
    expect(layerMarks(idle)).toEqual(
      new Map([
        ['c1', { mark: 'created', color: 'lakar', key: 'x1' }],
        ['f1', { mark: 'changed', color: 'lakar', key: 'x1' }],
      ]),
    );
  });

  it('Codex and Claude Code mark the same node → colour and key from the winning session', () => {
    const s = run(
      // Claude Code: a finished execute changes t1 (changed).
      execDone({ created: [], bounds: { t1: [0, 0, 10, 10] } }),
      // Codex: inspect t1 then an execute running → agent at t1.
      ev({ callId: 'i9', session: 'sess0002', client: 'codex-cli', tool: 'inspect', target: 't1', status: 'done', durationMs: 5 }),
      ev({ callId: 'x9', session: 'sess0002', client: 'codex-cli', status: 'running', startedAt: iso(T0 + 1000) }),
    );
    const marks = layerMarks(presence(s, T0 + 1500));
    expect(marks.get('t1')).toEqual({ mark: 'agent', color: 'violet' });
    // The reverse: a Codex execute creating t1 (created) beats changed from Claude Code.
    const s2 = run(
      execDone({ created: [], bounds: { t1: [0, 0, 10, 10] } }),
      ev({ callId: 'x8', session: 'sess0002', client: 'codex-cli', status: 'done', durationMs: 5, created: ['t1'], bounds: { t1: [0, 0, 10, 10] } }),
    );
    expect(layerMarks(presence(s2, T0 + 1500)).get('t1')).toEqual({ mark: 'created', color: 'violet', key: 'x8' });
  });

  it('a board created by execute → created row, no node outline', () => {
    const [p] = presence(run(execDone({ created: ['B2', 'g1'], boards: ['B2'], bounds: { B2: [0, 0, 390, 844], g1: [0, 0, 10, 10] } })), T0 + 1000);
    expect(p!.changed.map((c) => c.id)).toEqual(['g1']);
    expect(p!.createdBoards).toEqual(['B2']);
    expect(layerMarks([p!]).get('B2')).toEqual({ mark: 'created', color: 'lakar', key: 'x1' });
  });
});

describe('primary', () => {
  it('inspecting another node after execute (≤ 10 s) → primary stays the execute node, changed order unchanged', () => {
    const now = T0 + 3000;
    const before = presence(run(execDone()), now)[0]!;
    const [p] = presence(run(execDone(), ev({ callId: 'i1', tool: 'inspect', target: 'g1', status: 'done', startedAt: iso(T0 + 1000), durationMs: 5 })), now);
    expect(p).toMatchObject({ boardId: 'B2', primary: 'c1' });
    expect(p!.changed).toEqual(before.changed);
  });
});
