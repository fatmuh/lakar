// Indikator "agent is working" berbasis mutasi dokumen (spec-agent-working-indicator). Murni, tanpa DOM:
// event `call` selesai yang membawa `mutation` digabung per target, diperbarui oleh mutasi berikutnya,
// dan kedaluwarsa 40 detik setelah aktivitas terakhir. Posisi node memakai `bounds` bila daemon mengukurnya;
// target tanpa bounds jatuh ke artboard pemilik (tidak menebak geometri).
import { callEndMs, type ActivityCall, type SessionView } from './activity.js';
import { liveSessionColors, preferredColor, type AgentColor } from './agentEffects.js';
import type { NodeInfo } from './format.js';
import type { Rect } from './presence.js';

/** Timeout bawaan indikator working (sesuai pola riset straye: 40 detik). */
export const WORKING_INDICATOR_MS = 40_000;
/** Maks node persis per mutasi; sisanya tetap tercakup penanda artboard. */
export const WORKING_NODES_MAX = 12;

export type WorkingMark = {
  /** Kunci stabil target (`node:<id>` / `board:<id>`). */
  key: string;
  session: string;
  color: AgentColor;
  tool: string;
  boardId: string;
  nodeId?: string;
  rect?: Rect;
  created: boolean;
  /** Waktu mutasi terakhir target ini (ms epoch). */
  lastAt: number;
  expiresAt: number;
};

type Target = Omit<WorkingMark, 'key' | 'expiresAt'>;

const done = (c: ActivityCall) => (c.status === 'done' || c.status === 'warning') && c.mutation !== undefined;
const isBoard = (index: ReadonlyMap<string, NodeInfo>, id: string) => index.get(id)?.boardId === id;

function put(map: Map<string, Target>, key: string, target: Target): void {
  const prev = map.get(key);
  // Commit diserialkan dokumen; pada jam yang sama, event yang diproses belakangan dianggap lebih baru.
  if (!prev || target.lastAt >= prev.lastAt) map.set(key, target);
}

/**
 * Penanda working aktif pada `now`. `views` dari `sessionsForSlug` untuk dokumen yang tampil; `index` boleh belum
 * memuat node baru — fungsi ini dipanggil ulang setelah dokumen dimuat dan penanda muncul selama sisa timeout.
 */
export function workingMarks(views: readonly SessionView[], index: ReadonlyMap<string, NodeInfo>, now: number, timeoutMs = WORKING_INDICATOR_MS): WorkingMark[] {
  const targets = new Map<string, Target>();
  const colors = liveSessionColors(views);
  for (const v of views) {
    const color = colors.get(v.session.id) ?? preferredColor(v.session.agent ?? v.session.client);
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

/** Deadline berikutnya untuk scheduler viewer (`undefined` = tidak ada penanda aktif). */
export function nextWorkingExpiry(marks: readonly WorkingMark[]): number | undefined {
  return marks.length ? Math.min(...marks.map((m) => m.expiresAt)) : undefined;
}
