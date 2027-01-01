// Pure logic of the History tab: grouping per day (Today, Yesterday, local date), availability of
// preview/Compare/Restore from snapshots, Compare rev pairs, and the boards that changed between two versions
// (per board, not a per node diff). No relative imports so it can be tested directly in Node.

const dayKey = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;

/** Day group label: Today, Yesterday, or the local date; invalid `at` → "Unknown date". */
export function dayLabel(at: string, now = new Date()): string {
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return 'Unknown date';
  if (dayKey(d) === dayKey(now)) return 'Today';
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  if (dayKey(d) === dayKey(y)) return 'Yesterday';
  return d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}) });
}

/** Entries (descending rev) grouped per consecutive day; entry order is kept. */
export function groupByDay<E extends { at: string }>(entries: readonly E[], now = new Date()): { label: string; entries: E[] }[] {
  const out: { label: string; entries: E[] }[] = [];
  for (const e of entries) {
    const label = dayLabel(e.at, now);
    const last = out.at(-1);
    if (last && last.label === label) last.entries.push(e);
    else out.push({ label, entries: [e] });
  }
  return out;
}

/** Minimal shape of the history entry used here (see `HistoryEntry` in api.ts). */
export type RevEntry = { rev: number; at: string; description: string; snapshot?: boolean };

/** Disabled button tooltip for entries without a snapshot. */
export const NO_SNAPSHOT = 'No snapshot for this version';

/**
 * The contents of version `entry` can be read: there is a snapshot, or this entry is the current rev (current document = that version).
 * Used for preview and Compare (After side).
 */
export const hasVersion = (entry: RevEntry, latestRev: number): boolean => entry.snapshot === true || entry.rev === latestRev;

/** Restore only for old versions with a snapshot (restoring the current rev means nothing). */
export const canRestore = (entry: RevEntry, latestRev: number): boolean => entry.snapshot === true && entry.rev !== latestRev;

/**
 * Compare rev pair for `entry` within `entries` (descending rev): After = the entry's rev, Before = the entry right
 * before it if that version is readable; no earlier entry / no snapshot → `before` undefined.
 */
export function comparePair(entries: readonly RevEntry[], entry: RevEntry, latestRev: number): { before?: number; after: number } {
  const older = entries.filter((e) => e.rev < entry.rev).sort((a, b) => b.rev - a.rev)[0];
  return older && hasVersion(older, latestRev) ? { before: older.rev, after: entry.rev } : { after: entry.rev };
}

/**
 * Idle gap that closes one autosave checkpoint (Figma parity): changes between two gaps are merged into one
 * version in history. Same as the daemon's `AUTOSAVE_IDLE_MS` (store.ts), which pins this checkpoint's snapshot.
 */
export const AUTOSAVE_IDLE_MS = 30 * 60_000;

/** One version history row: current version, named version (title + description), or autosave checkpoint. */
export type VersionItem<E> = {
  kind: 'current' | 'named' | 'autosave';
  /** Revision it represents (latest in its group): previewed, compared, and restored. */
  entry: E;
  /** Revisions merged into this version (including `entry`), newest first. */
  revs: E[];
};

/**
 * Build the version history from revision entries (any order): only the current version, named versions, and autosave
 * checkpoints (last revision before an idle gap ≥ `idleMs`) show; other revisions are merged into the version above.
 */
export function versionItems<E extends RevEntry & { label?: string }>(entries: readonly E[], idleMs = AUTOSAVE_IDLE_MS, now = Date.now()): VersionItem<E>[] {
  const desc = [...entries].sort((a, b) => b.rev - a.rev);
  const time = (e: E) => new Date(e.at).getTime();
  const out: VersionItem<E>[] = [];
  for (const [i, e] of desc.entries()) {
    // Gap to the next (newer) revision; the latest revision is compared with now.
    const newer = desc[i - 1];
    const checkpoint = (newer ? time(newer) : now) - time(e) >= idleMs;
    const kind = i === 0 ? 'current' : e.label !== undefined ? 'named' : checkpoint ? 'autosave' : undefined;
    if (kind) out.push({ kind, entry: e, revs: [e] });
    else out.at(-1)?.revs.push(e);
  }
  return out;
}

/** Preview banner text: `Previewing 14:29 · Tightened headline tracking`. */
export function previewLabel(entry: RevEntry, time: (at: string) => string): string {
  const t = time(entry.at);
  return `Previewing ${t ? `${t} · ` : `r${entry.rev} · `}${entry.description}`;
}

type BoardLike = { id: string; name: string };
type DocLike = { pages: readonly { children: readonly BoardLike[] }[] };
export type BoardChange = { id: string; name: string; change: 'added' | 'removed' | 'changed' };

const boardsOf = (doc: DocLike | undefined) => new Map((doc?.pages ?? []).flatMap((p) => p.children.map((b) => [b.id, b] as const)));

/**
 * Boards that differ between `before` and `after` (compared whole per board, After document order then
 * deleted boards). `before` undefined → all After boards count as new.
 */
export function changedBoards(before: DocLike | undefined, after: DocLike): BoardChange[] {
  const a = boardsOf(after);
  const b = boardsOf(before);
  const out: BoardChange[] = [];
  for (const [id, board] of a) {
    const prev = b.get(id);
    if (!prev) out.push({ id, name: board.name, change: 'added' });
    else if (JSON.stringify(prev) !== JSON.stringify(board)) out.push({ id, name: board.name, change: 'changed' });
  }
  for (const [id, board] of b) if (!a.has(id)) out.push({ id, name: board.name, change: 'removed' });
  return out;
}

// ---------------------------------------------------------------------------
// Compare with current (spec-design-batch item 3, design ui-polish-batch.pen kT7CL + L9M0S6): per node diff between
// version `n` and the current document. Per node id: added = present now, not in n · removed = in n, not now ·
// changed = in both with different properties (a position move alone also counts as changed). Children are not
// compared as parent properties (a new child does not make its parent "changed").
// ---------------------------------------------------------------------------

/** Properties not visible in the render: changes only here → "No visible difference". */
export const NON_VISUAL_PROPS: ReadonlySet<string> = new Set(['name', 'locked']);

export type NodeChange = { id: string; name: string; type: string; change: 'added' | 'removed' | 'changed'; detail: string; visual: boolean };
export type ChangeCounts = { added: number; changed: number; removed: number };
export type BoardDiff = { id: string; name: string; change: 'added' | 'removed' | 'changed' | 'unchanged'; nodes: NodeChange[]; counts: ChangeCounts };
export type DocDiff = {
  /** Changed boards first (current document order, then deleted ones), then unchanged. */
  boards: BoardDiff[];
  counts: ChangeCounts;
  /** There are changes but none visible in the render (name, locked). */
  invisibleOnly: boolean;
  /** No changes at all (Restore disabled: "Already current"). */
  identical: boolean;
};

type AnyNode = { id: string; name?: string; type?: string; children?: readonly AnyNode[] } & Record<string, unknown>;
type AnyDoc = { pages: readonly { children: readonly AnyNode[] }[] };

/** All board nodes (including the board) → id → node. */
function nodesOf(board: AnyNode): Map<string, AnyNode> {
  const out = new Map<string, AnyNode>();
  const walk = (n: AnyNode) => {
    out.set(n.id, n);
    for (const c of n.children ?? []) walk(c);
  };
  walk(board);
  return out;
}

const fmtValue = (v: unknown): string => {
  if (typeof v === 'number') return String(Math.round(v * 100) / 100).replace('-', '−');
  if (typeof v === 'string') return v.length > 24 ? `${v.slice(0, 23)}…` : v;
  return JSON.stringify(v)?.slice(0, 24) ?? 'none';
};

/** Differing property keys (without `children` and `id`). */
function diffKeys(a: AnyNode, b: AnyNode): string[] {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  keys.delete('children');
  keys.delete('id');
  return [...keys].filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k])).sort();
}

/** One node's change note: one scalar property → `letterSpacing −0.2 → −0.5`, text → the new content in quotes. */
function changeDetail(a: AnyNode, b: AnyNode, keys: readonly string[]): string {
  if (keys.length === 1) {
    const k = keys[0]!;
    if ((k === 'text' || k === 'content') && typeof b[k] === 'string') return `"${fmtValue(b[k])}"`;
    const av = a[k];
    const bv = b[k];
    if (av === undefined) return `${k} added`;
    if (bv === undefined) return `${k} removed`;
    if (typeof av !== 'object' && typeof bv !== 'object') return `${k} ${fmtValue(av)} → ${fmtValue(bv)}`;
    return `${k} changed`;
  }
  return keys.length <= 3 ? keys.join(', ') : `${keys.slice(0, 3).join(', ')} +${keys.length - 3} more`;
}

const zero = (): ChangeCounts => ({ added: 0, changed: 0, removed: 0 });
const bump = (c: ChangeCounts, change: NodeChange['change']) => {
  c[change]++;
};

/** Diff version `before` (rev n) against `after` (current document), per board then per node. */
export function compareDocs(before: AnyDoc, after: AnyDoc): DocDiff {
  const boards = (doc: AnyDoc) => new Map(doc.pages.flatMap((p) => p.children.map((b) => [b.id, b] as const)));
  const was = boards(before);
  const now = boards(after);
  const changed: BoardDiff[] = [];
  const same: BoardDiff[] = [];
  const counts = zero();
  let visible = false;
  const nodeOf = (n: AnyNode, change: NodeChange['change'], detail: string, visual: boolean): NodeChange => ({
    id: n.id,
    name: n.name ?? n.id,
    type: n.type ?? 'node',
    change,
    detail,
    visual,
  });
  const ids = [...now.keys(), ...[...was.keys()].filter((id) => !now.has(id))];
  for (const id of ids) {
    const a = was.get(id);
    const b = now.get(id);
    const board = (b ?? a)!;
    const nodes: NodeChange[] = [];
    const bc = zero();
    if (!a || !b) {
      // New/deleted board: all nodes in it are counted.
      const change = !a ? 'added' : 'removed';
      for (const n of nodesOf(board).values()) {
        nodes.push(nodeOf(n, change, n.id === board.id ? (change === 'added' ? 'Created after this version' : 'Deleted since this version') : `${change === 'added' ? 'new' : 'removed'} ${n.type ?? 'node'}`, true));
        bump(bc, change);
      }
      visible = true;
      changed.push({ id, name: board.name ?? id, change, nodes, counts: bc });
    } else {
      const na = nodesOf(a);
      const nb = nodesOf(b);
      for (const [nid, n] of nb) {
        const prev = na.get(nid);
        if (!prev) {
          nodes.push(nodeOf(n, 'added', `new ${n.type ?? 'node'}`, true));
          bump(bc, 'added');
          visible = true;
          continue;
        }
        const keys = diffKeys(prev, n);
        if (!keys.length) continue;
        const visual = keys.some((k) => !NON_VISUAL_PROPS.has(k));
        visible ||= visual;
        nodes.push(nodeOf(n, 'changed', changeDetail(prev, n, keys), visual));
        bump(bc, 'changed');
      }
      for (const [nid, n] of na) {
        if (nb.has(nid)) continue;
        nodes.push(nodeOf(n, 'removed', `${n.type ?? 'node'} removed`, true));
        bump(bc, 'removed');
        visible = true;
      }
      (nodes.length ? changed : same).push({ id, name: b.name ?? id, change: nodes.length ? 'changed' : 'unchanged', nodes, counts: bc });
    }
    counts.added += bc.added;
    counts.changed += bc.changed;
    counts.removed += bc.removed;
  }
  const total = counts.added + counts.changed + counts.removed;
  return { boards: [...changed, ...same], counts, invisibleOnly: total > 0 && !visible, identical: total === 0 };
}

/** Strip summary: `across 2 boards` (changed boards only). */
export const acrossBoards = (diff: DocDiff): string => {
  const n = diff.boards.filter((b) => b.change !== 'unchanged').length;
  return `across ${n} ${n === 1 ? 'board' : 'boards'}`;
};

/** Minimal shape of the entry for the file note (see `HistoryEntry` in api.ts). */
export type MetaEntry = { at: string; client?: string; agent?: string };

/**
 * Note under the file name (design "File Header"): no revision yet → `Opened 10s ago · no changes yet`;
 * one revision from the app (New file) → `Created just now · 1 board`; otherwise `Updated just now by Claude Code`.
 * `label` = harness name from agent/client (`You` for the app), `ago` = relative time.
 */
export function fileMeta(
  history: { count: number; top?: MetaEntry } | undefined,
  boardCount: number,
  openedAt: number,
  ago: (t: string | number) => string,
  label: (client: string | undefined) => string,
): string {
  if (!history) return `Opened ${ago(openedAt)}`;
  const { count, top } = history;
  if (count === 0 || !top) return `Opened ${ago(openedAt)} · no changes yet`;
  const author = top.agent ?? top.client;
  const who = author ? label(author) : 'an agent';
  if (count === 1 && who === 'You') return `Created ${ago(top.at)} · ${boardCount} ${boardCount === 1 ? 'board' : 'boards'}`;
  return `Updated ${ago(top.at)} by ${who === 'You' ? 'you' : who}`;
}
