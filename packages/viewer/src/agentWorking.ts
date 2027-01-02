// "agent is working" indicator based on document mutations (spec-agent-working-indicator). Pure, no DOM:
// finished `call` events carrying a `mutation` are merged per target, refreshed by the next mutation,
// and expire 40 seconds after the last activity. Node positions use `bounds` when the daemon measured them;
// a target without bounds falls back to its artboard (no guessed geometry).
import { callEndMs, type ActivityCall, type SessionView } from './activity.js';
import { liveSessionColors, sessionColor, type AgentColor } from './agentEffects.js';
import type { NodeInfo } from './format.js';
import type { Rect } from './presence.js';

/** Default timeout of the working indicator (following the straye research pattern: 40 seconds). */
export const WORKING_INDICATOR_MS = 40_000;
/** Max exact nodes per mutation; the rest are still covered by the artboard marker. */
export const WORKING_NODES_MAX = 12;

export type WorkingMark = {
  /** Stable target key (`node:<id>` / `board:<id>`). */
  key: string;
  session: string;
  color: AgentColor;
  tool: string;
  boardId: string;
  nodeId?: string;
  rect?: Rect;
  created: boolean;
  /** Time of the last mutation of this target (epoch ms). */
  lastAt: number;
  expiresAt: number;
};

type Target = Omit<WorkingMark, 'key' | 'expiresAt'>;

const done = (c: ActivityCall) => (c.status === 'done' || c.status === 'warning') && c.mutation !== undefined;
const isBoard = (index: ReadonlyMap<string, NodeInfo>, id: string) => index.get(id)?.boardId === id;

function put(map: Map<string, Target>, key: string, target: Target): void {
  const prev = map.get(key);
  // Commits are serialized per document; at the same clock time, the event processed later counts as newer.
  if (!prev || target.lastAt >= prev.lastAt) map.set(key, target);
}

/**
 * Active working markers at `now`. `views` from `sessionsForSlug` for the shown document; `index` may not yet
 * hold new nodes — this function is called again after the document loads and the marker shows for the rest of the timeout.
 */
export function workingMarks(views: readonly SessionView[], index: ReadonlyMap<string, NodeInfo>, now: number, timeoutMs = WORKING_INDICATOR_MS): WorkingMark[] {
  const targets = new Map<string, Target>();
  const colors = liveSessionColors(views);
  for (const v of views) {
    const color = sessionColor(colors, v.session);
    for (const c of v.calls) {
      if (!done(c)) continue;
      const lastAt = callEndMs(c);
      if (lastAt + timeoutMs <= now) continue;
      const mutation = c.mutation!;
      const created = new Set(c.created ?? []);
      const base = { session: v.session.id, color, tool: c.tool, lastAt };
      const fallbackBoards = new Set<string>();
      for (const id of mutation.boards ?? []) if (isBoard(index, id)) fallbackBoards.add(id);
      for (const id of (mutation.nodes ?? []).slice(0, WORKING_NODES_MAX)) {
        const info = index.get(id);
        if (!info) continue;
        if (info.boardId === id) {
          fallbackBoards.add(id);
          continue;
        }
        const rect = c.bounds?.[id];
        if (!rect) {
          fallbackBoards.add(info.boardId);
          continue;
        }
        put(targets, `node:${id}`, { ...base, boardId: info.boardId, nodeId: id, rect, created: created.has(id) });
      }
      for (const boardId of fallbackBoards) {
        put(targets, `board:${boardId}`, { ...base, boardId, created: created.has(boardId) });
      }
    }
  }
  return [...targets.entries()]
    .map(([key, t]) => ({ key, ...t, expiresAt: t.lastAt + timeoutMs }))
    .sort((a, b) => a.expiresAt - b.expiresAt || a.key.localeCompare(b.key));
}

/** Next deadline for the viewer scheduler (`undefined` = no active marker). */
export function nextWorkingExpiry(marks: readonly WorkingMark[]): number | undefined {
  return marks.length ? Math.min(...marks.map((m) => m.expiresAt)) : undefined;
}
