// Live agent changes (agen-di-canvas story 3): pure helpers for gesture rebase, held preview, selection, undo, Activity.
import { describe, expect, it } from 'vitest';
import type { DocOp } from '@lakar/schema';
import type { ActivityCall, SessionView } from './activity.ts';
import { indexGeo, moveOps, type GeoNode } from './gesture.ts';
import { commitRow, heldStatus, lastAgentLabel, missingTargets, pruneSelection, rebaseNodes, rebaseReorderNode, rebaseResize, selectionRead, shareBadgeText, undoSkippedFor, undoSkippedText } from './liveChanges.ts';

const geo = (id: string, x: number, y: number, over: Partial<GeoNode> = {}): GeoNode => ({
  id,
  type: 'rect',
  name: `N ${id}`,
  box: { x, y, w: 50, h: 20 },
  parentId: 'B1',
  absolute: true,
  x,
  y,
  layout: undefined,
  children: [],
  ...over,
});
const board = (children: GeoNode[]): GeoNode => ({ id: 'B1', type: 'board', name: 'Board', box: { x: 0, y: 0, w: 400, h: 400 }, parentId: undefined, absolute: true, x: 0, y: 0, layout: 'column', children });

describe('rebaseNodes', () => {
  it('uses the latest x/y: the agent moves A during a drag → commit = new value + Δ', () => {
    const before = [geo('A', 100, 10)];
    const after = indexGeo([board([geo('A', 300, 10)])]);
    const nodes = rebaseNodes(before, after, (n) => n.absolute);
    expect(moveOps(nodes, 40, 0)).toEqual([{ op: 'update', id: 'A', patch: { x: 340, y: 10 } }]);
  });

  it('nodes the agent deleted drop out; all gone → empty', () => {
    const before = [geo('A', 0, 0), geo('B', 10, 10)];
    expect(rebaseNodes(before, indexGeo([board([geo('B', 10, 10)])])).map((n) => n.id)).toEqual(['B']);
    expect(rebaseNodes(before, indexGeo([board([])]))).toEqual([]);
  });

  it('`keep` filters out nodes that are no longer absolute', () => {
    const after = indexGeo([board([geo('A', 0, 0, { absolute: false })])]);
    expect(rebaseNodes([geo('A', 0, 0)], after, (n) => n.absolute)).toEqual([]);
  });
});

describe('rebaseResize', () => {
  it('from from the new box, to = from + pointer Δ', () => {
    const after = indexGeo([board([geo('A', 20, 30)])]);
    const r = rebaseResize([geo('A', 0, 0)], after, 'se', { x: 10, y: 5 });
    expect(r?.from).toEqual({ x: 20, y: 30, w: 50, h: 20 });
    expect(r?.to).toEqual({ x: 20, y: 30, w: 60, h: 25 });
    expect(rebaseResize([geo('A', 0, 0)], after, 'se', undefined)?.to).toEqual({ x: 20, y: 30, w: 50, h: 20 });
  });
  it('all members gone → undefined', () => {
    expect(rebaseResize([geo('A', 0, 0)], indexGeo([board([])]), 'e', { x: 1, y: 1 })).toBeUndefined();
  });
});

describe('rebaseReorderNode', () => {
  it('still a flow child → new node; gone or absolute → undefined', () => {
    const flow = geo('A', 0, 0, { absolute: false });
    expect(rebaseReorderNode(flow, indexGeo([board([geo('A', 5, 5, { absolute: false })])]))?.box.x).toBe(5);
    expect(rebaseReorderNode(flow, indexGeo([board([])]))).toBeUndefined();
    expect(rebaseReorderNode(flow, indexGeo([board([geo('A', 0, 0)])]))).toBeUndefined();
  });
});

describe('heldStatus', () => {
  const boards = new Set(['B1', 'B2']);
  it('no mount yet → keep; mount from an old rev (agent first) → reapply; mount rev ≥ commit → release', () => {
    const h = { mounts: { B1: 2 }, rev: 8 };
    expect(heldStatus(h, { B1: 2 }, { B1: 6 }, boards)).toBe('keep');
    expect(heldStatus(h, { B1: 3 }, { B1: 7 }, boards)).toBe('reapply');
    expect(heldStatus(h, { B1: 3 }, { B1: 8 }, boards)).toBe('release');
  });
  it('commit rev unknown: remount → reapply; rev arrives after the new rev is mounted → release', () => {
    expect(heldStatus({ mounts: { B1: 1 } }, { B1: 2 }, { B1: 9 }, boards)).toBe('reapply');
    expect(heldStatus({ mounts: { B1: 2 }, rev: 9 }, { B1: 2 }, { B1: 9 }, boards)).toBe('release');
  });
  it('a missing board counts as done; another board not yet → keep', () => {
    expect(heldStatus({ mounts: { B3: 1 }, rev: 4 }, {}, {}, boards)).toBe('release');
    expect(heldStatus({ mounts: { B1: 1, B2: 1 }, rev: 4 }, { B1: 2, B2: 1 }, { B1: 4, B2: 3 }, boards)).toBe('keep');
  });
});

describe('pruneSelection', () => {
  const has = (ids: string[]) => (id: string) => ids.includes(id);
  it('deleted nodes are dropped; new nodes not loaded yet stay', () => {
    expect(pruneSelection(['A', 'B'], has(['A', 'B']), has(['B']))).toEqual(['B']);
    expect(pruneSelection(['N'], has(['A']), has(['A']))).toEqual(['N']);
  });
  it('no change → same array', () => {
    const sel = ['A'];
    expect(pruneSelection(sel, has(['A']), has(['A']))).toBe(sel);
  });
});

describe('missingTargets', () => {
  it('missing ids and parentIds, ordered, unique; @ references skipped', () => {
    const ops = [
      { op: 'update', id: 'Headline', patch: { x: 1 } },
      { op: 'move', id: 'Card0001', parentId: 'Gone0001', index: 0 },
      { op: 'move', id: 'Headline', parentId: '@group', index: 0 },
    ] as unknown as DocOp[];
    expect(missingTargets(ops, (id) => id === 'Card0001')).toEqual(['Headline', 'Gone0001']);
    expect(missingTargets(ops, () => true)).toEqual([]);
  });
  it('ids the entry itself creates (ungroup inverse: insert frame then move into it) are not missing targets', () => {
    const ops = [
      { op: 'insert', parentId: 'Board001', node: { id: 'Frame001', type: 'frame', name: 'Group', children: [{ id: 'Inner001', type: 'rect', name: 'R' }] }, index: 0 },
      { op: 'move', id: 'Child001', parentId: 'Frame001', index: 0 },
      { op: 'update', id: 'Inner001', patch: { x: 1 } },
    ] as unknown as DocOp[];
    expect(missingTargets(ops, (id) => id === 'Board001')).toEqual(['Child001']);
  });
});

describe('undoSkippedFor', () => {
  const ops = [{ op: 'update', id: 'Headline', patch: { x: 1 } }] as unknown as DocOp[];
  const names = (id: string) => (id === 'Headline' ? 'Headline' : undefined);
  it('404 with a target gone from the current document → skipped + name + agent', () => {
    expect(undoSkippedFor('undo', ops, { transient: false, message: 'update: node Headline does not exist' }, () => false, names, 'Claude Code')).toEqual({
      title: 'Undo skipped',
      description: 'Claude Code deleted “Headline” after your edit, so this step can’t be undone.',
    });
  });
  it('409 with the target still in the old document (not reloaded) → name from the error message (word boundary)', () => {
    const r = undoSkippedFor('redo', ops, { transient: false, message: 'conflict on Headline' }, () => true, names, undefined);
    expect(r).toEqual({ title: 'Redo skipped', description: '“Headline” was deleted after your edit, so this step can’t be redone.' });
    // Not a whole word → does not count as mentioned.
    expect(undoSkippedFor('undo', ops, { transient: false, message: 'XHeadlineX' }, () => true, names, 'Codex')?.description).toBe('This step can’t be undone because a newer change replaced what it targets.');
  });
  it('transient failure (offline/5xx) → undefined (old toast, entry comes back)', () => {
    expect(undoSkippedFor('undo', ops, { transient: true }, () => false, names, 'Claude Code')).toBeUndefined();
  });
});

describe('undoSkippedText', () => {
  it('with agent and name, name only, neither; redo', () => {
    expect(undoSkippedText('undo', 'Claude Code', 'Headline')).toEqual({ title: 'Undo skipped', description: 'Claude Code deleted “Headline” after your edit, so this step can’t be undone.' });
    expect(undoSkippedText('undo', undefined, 'Headline').description).toBe('“Headline” was deleted after your edit, so this step can’t be undone.');
    expect(undoSkippedText('redo', 'Codex', undefined)).toEqual({ title: 'Redo skipped', description: 'This step can’t be redone because a newer change replaced what it targets.' });
  });
});

const T0 = Date.parse('2026-11-22T10:00:00.000Z');
const call = (over: Partial<ActivityCall>): ActivityCall => ({ callId: 'c', session: 's', tool: 'execute', status: 'done', startedAt: new Date(T0).toISOString(), ...over });
const view = (client: string, calls: ActivityCall[]): SessionView => ({ session: { id: client, client, createdAt: new Date(T0).toISOString(), executes: 0 }, calls, live: true, running: false, lastCallAt: T0 });

describe('lastAgentLabel', () => {
  it('the harness with the latest successful execute; no execute → undefined', () => {
    const a = view('claude-code', [call({ rev: 3, durationMs: 100 })]);
    const b = view('codex', [call({ rev: 4, startedAt: new Date(T0 + 5000).toISOString() })]);
    expect(lastAgentLabel([a, b])).toBe('Codex');
    expect(lastAgentLabel([view('codex', [call({ status: 'error', rev: 4 })])])).toBeUndefined();
    // An agent execute before the user edit was recorded is not the culprit.
    expect(lastAgentLabel([a, b], T0 + 10_000)).toBeUndefined();
    expect(lastAgentLabel([a, b], T0 + 1000)).toBe('Codex');
  });
});

describe('commitRow', () => {
  it('successful execute with rev → meta + locate new nodes first', () => {
    expect(commitRow(call({ rev: 42, nodes: 3, created: ['N1'], bounds: { B1: [0, 0, 1, 1], N1: [0, 0, 1, 1] }, boards: ['B1'] }))).toEqual({ meta: 'rev 42 · 3 nodes changed', locate: 'N1' });
    expect(commitRow(call({ rev: 7, nodes: 1, boards: ['B1'] }))).toEqual({ meta: 'rev 7 · 1 node changed', locate: 'B1' });
    // Bounds loads the board first: the changed non-board node is picked.
    expect(commitRow(call({ rev: 8, nodes: 2, boards: ['B1'], bounds: { B1: [0, 0, 1, 1], T1: [0, 0, 1, 1] } }))?.locate).toBe('T1');
  });
  it('failed, running, no rev, or not execute → undefined', () => {
    expect(commitRow(call({ status: 'error', rev: 1 }))).toBeUndefined();
    expect(commitRow(call({ status: 'warning', rev: 1 }))).toBeUndefined();
    expect(commitRow(call({ status: 'running' }))).toBeUndefined();
    expect(commitRow(call({}))).toBeUndefined();
    expect(commitRow(call({ tool: 'inspect', rev: 1 }))).toBeUndefined();
    expect(commitRow(undefined)).toBeUndefined();
  });
});

describe('selectionRead & shareBadgeText', () => {
  it('latest finished get_selection', () => {
    const r = call({ callId: 'g2', tool: 'get_selection', target: 'H' });
    expect(selectionRead(view('claude-code', [call({ tool: 'get_selection', status: 'running' }), r]))).toBe(r);
    expect(selectionRead(view('claude-code', [call({})]))).toBeUndefined();
  });
  it('badge label with primary and remainder', () => {
    expect(shareBadgeText('Headline', 1)).toBe('Selection shared with agents · Headline');
    expect(shareBadgeText('Headline', 3)).toBe('Selection shared with agents · Headline +2');
    expect(shareBadgeText(undefined, 0)).toBe('Selection shared with agents');
  });
});
