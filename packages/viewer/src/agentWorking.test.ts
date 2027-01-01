// Mutation based "agent is working" indicator (spec-agent-working-indicator): 40 s timeout, refresh,
// artboard fallback, and many targets/sessions. Pure, no DOM.
import { describe, expect, it } from 'vitest';
import type { ActivityCall, SessionView } from './activity.ts';
import { nextWorkingExpiry, WORKING_INDICATOR_MS, WORKING_NODES_MAX, workingMarks } from './agentWorking.ts';
import type { NodeInfo } from './format.ts';

const T0 = Date.parse('2026-12-03T10:00:00.000Z');
const iso = (ms: number) => new Date(ms).toISOString();

const node = (id: string, boardId: string, parentId?: string): [string, NodeInfo] => [id, { id, name: `N ${id}`, type: id === boardId ? 'board' : 'frame', boardId, pageIndex: 0, path: [], parentId }];
const index = new Map<string, NodeInfo>([node('B1', 'B1'), node('B2', 'B2'), node('f1', 'B1', 'B1'), node('t1', 'B1', 'f1'), node('g1', 'B2', 'B2')]);

const call = (over: Partial<ActivityCall> = {}): ActivityCall => ({
  callId: 'c1',
  session: 'sess0001',
  client: 'lakar-mcp',
  agent: 'claude-code',
  tool: 'execute',
  slug: 'a',
  status: 'done',
  startedAt: iso(T0),
  durationMs: 500,
  rev: 1,
  ...over,
});
const mutationExec = (over: Partial<ActivityCall> = {}) =>
  call({
    mutation: { boards: ['B1'], nodes: ['f1', 't1'] },
    bounds: { B1: [0, 0, 390, 844], f1: [0, 0, 390, 200], t1: [16, 40, 120, 32] },
    created: ['t1'],
    ...over,
  });
const view = (calls: ActivityCall[], over: Partial<SessionView['session']> = {}): SessionView => ({
  session: { id: 'sess0001', client: 'lakar-mcp', agent: 'claude-code', createdAt: iso(T0), executes: 1, ...over },
  calls,
  live: true,
  running: false,
  lastCallAt: T0,
});

describe('workingMarks', () => {
  it('node with bounds → node marker; touched board → artboard marker; 40 s deadline', () => {
    const now = T0 + 1000;
    const marks = workingMarks([view([mutationExec()])], index, now);
    expect(marks).toEqual([
      expect.objectContaining({ key: 'board:B1', boardId: 'B1', lastAt: T0 + 500, expiresAt: T0 + 500 + WORKING_INDICATOR_MS, color: 'lakar' }),
      expect.objectContaining({ key: 'node:f1', boardId: 'B1', nodeId: 'f1', rect: [0, 0, 390, 200], created: false }),
      expect.objectContaining({ key: 'node:t1', boardId: 'B1', nodeId: 't1', rect: [16, 40, 120, 32], created: true }),
    ]);
    expect(nextWorkingExpiry(marks)).toBe(T0 + 500 + WORKING_INDICATOR_MS);
  });

  it('the next mutation on the same target refreshes the deadline; an old mutation does not win', () => {
    const older = mutationExec({ callId: 'old', startedAt: iso(T0), durationMs: 100 });
    const newer = mutationExec({ callId: 'new', startedAt: iso(T0 + 10_000), durationMs: 100, agent: undefined });
    const marks = workingMarks([view([newer, older])], index, T0 + 20_000);
    expect(marks.find((m) => m.key === 'node:t1')).toMatchObject({ lastAt: T0 + 10_100, expiresAt: T0 + 10_100 + WORKING_INDICATOR_MS });
  });

  it('expires right after the timeout; without mutation/status error/running are ignored', () => {
    const at = T0 + 500;
    expect(workingMarks([view([mutationExec()])], index, at + WORKING_INDICATOR_MS - 1).length).toBeGreaterThan(0);
    expect(workingMarks([view([mutationExec()])], index, at + WORKING_INDICATOR_MS)).toEqual([]);
    const bad = [mutationExec({ mutation: undefined }), mutationExec({ status: 'error' }), mutationExec({ status: 'running' })];
    expect(workingMarks([view(bad)], index, T0 + 1000)).toEqual([]);
  });

  it('a node without bounds falls back to its artboard; a node not in the index yet is skipped', () => {
    const marks = workingMarks([view([mutationExec({ mutation: { boards: [], nodes: ['f1', 'missing'] }, bounds: {} })])], index, T0 + 1000);
    expect(marks.map((m) => m.key)).toEqual(['board:B1']);
  });

  it('several nodes/boards and sessions lit together; the same target uses the latest mutation', () => {
    const a = view([mutationExec({ mutation: { boards: ['B1'], nodes: ['f1'] } })]);
    const b = view([
      mutationExec({
        session: 'sess0002',
        callId: 'c2',
        startedAt: iso(T0 + 2000),
        durationMs: 100,
        mutation: { boards: ['B2'], nodes: ['g1'] },
        bounds: { g1: [4, 4, 20, 20] },
      }),
    ], { id: 'sess0002', agent: 'codex' });
    const marks = workingMarks([a, b], index, T0 + 3000);
    expect(marks.map((m) => m.key)).toEqual(expect.arrayContaining(['board:B1', 'node:f1', 'board:B2', 'node:g1']));
    expect(marks.find((m) => m.key === 'node:g1')).toMatchObject({ color: 'violet', session: 'sess0002' });
  });

  it('exact nodes are limited to WORKING_NODES_MAX per mutation', () => {
    const many = new Map(index);
    const nodes: string[] = [];
    const bounds: Record<string, [number, number, number, number]> = {};
    for (let i = 0; i < WORKING_NODES_MAX + 3; i++) {
      const id = `n${i}`;
      many.set(id, node(id, 'B1')[1]);
      nodes.push(id);
      bounds[id] = [i, i, 10, 10];
    }
    const marks = workingMarks([view([mutationExec({ mutation: { boards: [], nodes }, bounds })])], many, T0 + 1000);
    expect(marks.filter((m) => m.nodeId)).toHaveLength(WORKING_NODES_MAX);
  });
});
