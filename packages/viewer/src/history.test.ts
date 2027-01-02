// Per-day History grouping with a fixed `now` (local time).
import { describe, expect, it } from 'vitest';
import { acrossBoards, canRestore, changedBoards, compareDocs, comparePair, dayLabel, fileMeta, groupByDay, hasVersion, previewLabel } from './history.ts';

/** 1 March 2026 10:00 local time: the previous day crosses a month boundary (28 February). */
const NOW = new Date(2026, 2, 1, 10, 0, 0);
const local = (m: number, d: number, h = 12) => new Date(2026, m, d, h, 0, 0).toISOString();

describe('dayLabel', () => {
  it('same day → Today', () => {
    expect(dayLabel(local(2, 1, 0), NOW)).toBe('Today');
    expect(dayLabel(local(2, 1, 23), NOW)).toBe('Today');
  });
  it('previous calendar day across a month boundary → Yesterday', () => {
    expect(dayLabel(local(1, 28, 23), NOW)).toBe('Yesterday');
    expect(dayLabel(local(1, 28, 0), NOW)).toBe('Yesterday');
  });
  it('older → date label', () => {
    const at = local(1, 27);
    const label = dayLabel(at, NOW);
    expect(label).not.toMatch(/^(Today|Yesterday)$/);
    expect(label).toBe(new Date(at).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' }));
  });
  it('invalid → Unknown date', () => {
    expect(dayLabel('not a date', NOW)).toBe('Unknown date');
  });
});

describe('groupByDay', () => {
  it('entries descending across days → groups in order, entry order kept', () => {
    const entries = [
      { rev: 5, at: local(2, 1, 9) },
      { rev: 4, at: local(2, 1, 8) },
      { rev: 3, at: local(1, 28, 20) },
      { rev: 2, at: local(1, 20) },
      { rev: 1, at: local(1, 20, 8) },
    ];
    const groups = groupByDay(entries, NOW);
    expect(groups.map((g) => [g.label, g.entries.map((e) => e.rev)])).toEqual([
      ['Today', [5, 4]],
      ['Yesterday', [3]],
      [dayLabel(local(1, 20), NOW), [2, 1]],
    ]);
  });
});

describe('version availability (snapshot)', () => {
  const e = (rev: number, snapshot?: boolean) => ({ rev, at: local(2, 1, 9), description: `rev ${rev}`, ...(snapshot !== undefined ? { snapshot } : {}) });
  it('preview/Compare: has a snapshot or is the current rev; Restore: only old versions with a snapshot', () => {
    expect(hasVersion(e(3, true), 7)).toBe(true);
    expect(hasVersion(e(3), 7)).toBe(false);
    expect(hasVersion(e(7), 7)).toBe(true);
    expect(canRestore(e(3, true), 7)).toBe(true);
    expect(canRestore(e(3, false), 7)).toBe(false);
    expect(canRestore(e(7, true), 7)).toBe(false);
  });
  it('comparePair: Before = the entry just before, if readable', () => {
    const list = [e(7, true), e(6, true), e(5), e(4, true)];
    expect(comparePair(list, list[0]!, 7)).toEqual({ before: 6, after: 7 });
    expect(comparePair(list, list[1]!, 7)).toEqual({ after: 6 });
    expect(comparePair(list, list[3]!, 7)).toEqual({ after: 4 });
  });
  it('previewLabel: time · description; no time → rev', () => {
    expect(previewLabel(e(3, true), () => '14:29')).toBe('Previewing 14:29 · rev 3');
    expect(previewLabel({ ...e(3, true), description: 'Tightened headline tracking' }, () => '')).toBe('Previewing r3 · Tightened headline tracking');
  });
});

describe('changedBoards', () => {
  const doc = (boards: { id: string; name: string; w?: number }[]) => ({ pages: [{ children: boards.map((b) => ({ id: b.id, name: b.name, width: b.w ?? 100 })) }] });
  it('changed, new and deleted per board; identical boards are skipped', () => {
    const before = doc([{ id: 'A', name: 'Home' }, { id: 'B', name: 'About' }, { id: 'C', name: 'Old' }]);
    const after = doc([{ id: 'A', name: 'Home', w: 200 }, { id: 'B', name: 'About' }, { id: 'D', name: 'New' }]);
    expect(changedBoards(before, after)).toEqual([
      { id: 'A', name: 'Home', change: 'changed' },
      { id: 'D', name: 'New', change: 'added' },
      { id: 'C', name: 'Old', change: 'removed' },
    ]);
  });
  it('no Before → all After boards are new; identical versions → empty', () => {
    const a = doc([{ id: 'A', name: 'Home' }]);
    expect(changedBoards(undefined, a)).toEqual([{ id: 'A', name: 'Home', change: 'added' }]);
    expect(changedBoards(a, doc([{ id: 'A', name: 'Home' }]))).toEqual([]);
  });
});

describe('fileMeta', () => {
  const ago = (t: string | number) => (t === 1000 ? '10s ago' : 'just now');
  const label = (c: string | undefined) => (c === 'lakar-viewer' ? 'You' : c === 'claude-code' ? 'Claude Code' : (c ?? 'Agent'));
  it('history not loaded yet → only the opened time', () => {
    expect(fileMeta(undefined, 0, 1000, ago, label)).toBe('Opened 10s ago');
  });
  it('no revision yet → no changes yet', () => {
    expect(fileMeta({ count: 0 }, 0, 1000, ago, label)).toBe('Opened 10s ago · no changes yet');
  });
  it('one revision from the app (New file) → Created · board count', () => {
    expect(fileMeta({ count: 1, top: { at: 'x', client: 'lakar-viewer' } }, 1, 1000, ago, label)).toBe('Created just now · 1 board');
    expect(fileMeta({ count: 1, top: { at: 'x', client: 'lakar-viewer' } }, 3, 1000, ago, label)).toBe('Created just now · 3 boards');
  });
  it('last revision by an agent → Updated by harness; by the app → by you', () => {
    expect(fileMeta({ count: 4, top: { at: 'x', client: 'claude-code' } }, 2, 1000, ago, label)).toBe('Updated just now by Claude Code');
    expect(fileMeta({ count: 4, top: { at: 'x', client: 'lakar-viewer' } }, 2, 1000, ago, label)).toBe('Updated just now by you');
    expect(fileMeta({ count: 2, top: { at: 'x' } }, 2, 1000, ago, label)).toBe('Updated just now by an agent');
  });
});

// spec-design-batch item 3 (design kT7CL + L9M0S6): per-node diff of version n vs the current document.
describe('compareDocs', () => {
  const doc = (boards: unknown[]) => ({ pages: [{ children: boards }] }) as never;
  const grid = (kids: unknown[], extra: Record<string, unknown> = {}) => ({ id: 'B1', type: 'board', name: 'Feature grid', ...extra, children: kids });
  const text = (id: string, extra: Record<string, unknown> = {}) => ({ id, type: 'text', name: id, text: 'Hi', ...extra });

  it('added / changed / removed per node, per board; unchanged boards last', () => {
    const before = doc([grid([text('T1', { letterSpacing: -0.2 }), text('T2'), { id: 'P1', type: 'rect', name: 'Placeholder' }]), { id: 'B2', type: 'board', name: 'Footer', children: [] }]);
    const after = doc([{ id: 'B2', type: 'board', name: 'Footer', children: [] }, grid([text('T1', { letterSpacing: -0.5 }), text('T2', { text: 'Spatial design' }), text('T3')])]);
    const d = compareDocs(before, after);
    expect(d.counts).toEqual({ added: 1, changed: 2, removed: 1 });
    expect(d.identical).toBe(false);
    expect(d.invisibleOnly).toBe(false);
    expect(d.boards.map((b) => [b.name, b.change])).toEqual([
      ['Feature grid', 'changed'],
      ['Footer', 'unchanged'],
    ]);
    const nodes = d.boards[0]!.nodes.map((n) => [n.id, n.change, n.detail]);
    expect(nodes).toEqual([
      ['T1', 'changed', 'letterSpacing −0.2 → −0.5'],
      ['T2', 'changed', '"Spatial design"'],
      ['T3', 'added', 'new text'],
      ['P1', 'removed', 'rect removed'],
    ]);
    expect(acrossBoards(d)).toBe('across 1 board');
  });

  it('moving only still counts as changed; new/deleted boards count all their nodes', () => {
    const before = doc([grid([text('T1', { x: 0 })]), { id: 'B9', type: 'board', name: 'Promo', children: [text('X1')] }]);
    const after = doc([grid([text('T1', { x: 12 })]), { id: 'B3', type: 'board', name: 'New', children: [] }]);
    const d = compareDocs(before, after);
    expect(d.boards.map((b) => [b.name, b.change, b.counts])).toEqual([
      ['Feature grid', 'changed', { added: 0, changed: 1, removed: 0 }],
      ['New', 'added', { added: 1, changed: 0, removed: 0 }],
      ['Promo', 'removed', { added: 0, changed: 0, removed: 2 }],
    ]);
  });

  it('only name/locked changed → invisibleOnly; no change → identical', () => {
    const before = doc([grid([text('T1')])]);
    expect(compareDocs(before, doc([grid([text('T1', { name: 'Title', locked: true })])]))).toMatchObject({ invisibleOnly: true, identical: false, counts: { changed: 1 } });
    expect(compareDocs(before, doc([grid([text('T1')])]))).toMatchObject({ invisibleOnly: false, identical: true });
  });
});
