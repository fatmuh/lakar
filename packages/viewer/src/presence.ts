// Agent presence on the canvas (app 5, design section 04): derived purely from the activity stream per Live session —
// cursor location (board + node), working/idle state, and nodes just changed by execute ("Just changed" highlight).
// The target of a running execute is not guessed from code: the cursor stays at the last location with state working.
import { callEndMs, callTitle, harnessLabel, whoOf, type ActivityCall, type SessionView } from './activity.js';
import { liveSessionColors, type AgentColor, type FadePlan } from './agentEffects.js';
import { WORKING_INDICATOR_MS } from './agentWorking.js';
import type { NodeInfo } from './format.js';

/** `[x, y, w, h]` relative to the board. */
export type Rect = [number, number, number, number];
/** Highlight window after an execute finishes. */
export const CHANGED_WINDOW_MS = 10_000;
/** Maximum changed node outlines per execute. */
export const CHANGED_MAX = 12;

export type ChangedNode = { id: string; boardId: string; rect: Rect; created: boolean };

export type AgentPresence = {
  /** Public session id. */
  session: string;
  /** Harness name (Claude Code, Codex, …). */
  label: string;
  /** Model name from the session handshake (`x-lakar-model`, optional); not drawn on the canvas (cursor without tag). */
  model?: string;
  /** Session color (`AGENT_COLORS` palette, unique per session while the palette lasts). */
  color: AgentColor;
  /** There is a running call on this document. */
  working: boolean;
  /**
   * Between calls (spec-progressive-live-build): not working, but the location board is still `[WIP] ` and this document
   * is still the Live session's active document. The Generating label stays while the agent writes the next section's execute.
   */
  building?: boolean;
  /** The location board is still `[WIP] ` (being built): the scan covers the whole board, not only the location node. */
  drafting?: boolean;
  /** Action line while working: `"{tool} · {call title}"`. */
  action?: string;
  /** Board of the cursor location. */
  boardId: string;
  /** Location node (not a board); no value → cursor in the middle of the board. */
  nodeId?: string;
  /** Location node bounds relative to the board. */
  rect?: Rect;
  /** Nodes changed/new from executes that finished ≤ `CHANGED_WINDOW_MS` ago (max 12, without boards). */
  changed: ChangedNode[];
  /** Boards created by the same execute (only the Layers `created` row, no outline). */
  createdBoards: string[];
  /** Highlight key (execute callId): changes → the animation replays. */
  changedKey?: string;
  /** Primary highlighted node. */
  primary?: string;
  /** Board touched by the highlight execute (the board label switches to the "Just changed · {label}" tag, story 3). */
  changedBoards: string[];
  /** First new node of the highlight execute ("Added · {name}" tag, story 3). */
  added?: { id: string; name: string };
};

type Index = ReadonlyMap<string, NodeInfo>;
type Location = { boardId: string; nodeId?: string; rect?: Rect };

const isBoard = (index: Index, id: string) => index.get(id)?.boardId === id;
/** Prefix of boards still being built (core skill; LC-12 landing lets them pass). */
const WIP_PREFIX = '[WIP] ';
const isWip = (index: Index, boardId: string) => index.get(boardId)?.name.startsWith(WIP_PREFIX) === true;
/** This document is still the session's active document (the session has not moved to another with open_doc). */
const stillHere = (v: SessionView) => {
  const slug = v.calls.find((c) => c.slug !== undefined)?.slug;
  return slug !== undefined && v.session.activeSlug === slug;
};
const finished = (c: ActivityCall) => c.status === 'done' || c.status === 'warning';

/** Location from node `id` (must be in the index); board → the whole board. */
function at(index: Index, id: string, rect: Rect | undefined): Location | undefined {
  const info = index.get(id);
  if (!info) return undefined;
  if (info.boardId === id) return { boardId: id };
  return { boardId: info.boardId, nodeId: id, ...(rect ? { rect } : {}) };
}

/** Location pointed at by a finished call, or undefined when this call has none. */
export function callLocation(c: ActivityCall, index: Index): Location | undefined {
  if (!finished(c)) return undefined;
  switch (c.tool) {
    case 'execute': {
      const bounds = c.bounds ?? {};
      const created = c.created?.find((id) => bounds[id] && index.has(id));
      if (created) return at(index, created, bounds[created]);
      const other = Object.keys(bounds).find((id) => index.has(id) && !isBoard(index, id));
      if (other) return at(index, other, bounds[other]);
      const board = c.boards?.[0];
      return board && isBoard(index, board) ? { boardId: board } : undefined;
    }
    case 'inspect':
      return c.target ? at(index, c.target, c.bounds?.[c.target]) : undefined;
    case 'screenshot':
    case 'export':
    case 'layout_check': {
      const info = c.target ? index.get(c.target) : undefined;
      return info ? { boardId: info.boardId } : undefined;
    }
    default:
      return undefined;
  }
}

/** Presence of each Live session with a location on this document. `views` from `sessionsForSlug` (newest call first). */
export function agentPresence(views: readonly SessionView[], index: Index, now: number): AgentPresence[] {
  const out: AgentPresence[] = [];
  const nameOf = (id: string) => index.get(id)?.name;
  // Colors are shared among Live sessions only: an old idle session does not take a new session's harness color.
  const colors = liveSessionColors(views);
  for (const v of views) {
    if (!v.live) continue;
    let loc: Location | undefined;
    for (const c of v.calls) {
      loc = callLocation(c, index);
      if (loc) break;
    }
    if (!loc) continue;
    // Running without news must not stay lit forever: like the mutation marker, the working state
    // expires after WORKING_INDICATOR_MS even if the finish event never arrives.
    const running = v.calls.find((c) => c.status === 'running' && now - Date.parse(c.startedAt) < WORKING_INDICATOR_MS);
    const p: AgentPresence = {
      session: v.session.id,
      label: harnessLabel(whoOf(v.session)),
      ...(v.session.model ? { model: v.session.model } : {}),
      color: colors.get(v.session.id) ?? 'lakar',
      working: running !== undefined,
      ...(running ? { action: `${running.tool} · ${callTitle(running, nameOf)}` } : {}),
      ...(isWip(index, loc.boardId) ? { drafting: true } : {}),
      ...(!running && isWip(index, loc.boardId) && stillHere(v) ? { building: true } : {}),
      ...loc,
      changed: [],
      createdBoards: [],
      changedBoards: [],
    };
    // Highlight: the latest finished execute, if successful and still within the 10 s window (failed → no highlight).
    const exec = v.calls.find((c) => c.tool === 'execute' && c.status !== 'running');
    if (exec && finished(exec) && now - callEndMs(exec) <= CHANGED_WINDOW_MS) {
      const bounds = exec.bounds ?? {};
      // Main node from the execute itself (not from the latest location call, e.g. a later inspect).
      const lead = callLocation(exec, index)?.nodeId;
      const all = Object.keys(bounds).filter((id) => index.has(id) && !isBoard(index, id));
      // The main node is always included (first in order, the stagger starts from it).
      const ids = lead && all.includes(lead) ? [lead, ...all.filter((id) => id !== lead)] : all;
      const created = new Set(exec.created ?? []);
      p.changed = ids.slice(0, CHANGED_MAX).map((id) => ({ id, boardId: index.get(id)!.boardId, rect: bounds[id]!, created: created.has(id) }));
      // New board: only Layers row feedback (no node outline).
      p.createdBoards = [...created].filter((id) => isBoard(index, id));
      // A touched board also lights the highlight (an execute that only removes nodes still gets the "Just changed" tag).
      const touched = (exec.boards ?? []).filter((id) => isBoard(index, id));
      if (p.changed.length || p.createdBoards.length || touched.length) p.changedKey = exec.callId;
      const primary = p.changed.length ? (lead && ids.includes(lead) ? lead : p.changed[0]!.id) : undefined;
      if (primary) p.primary = primary;
      if (p.changedKey) p.changedBoards = [...new Set([...touched, ...p.changed.map((c) => c.boardId)])].filter((id) => isBoard(index, id));
      const added = p.changed.find((c) => c.created);
      if (added) p.added = { id: added.id, name: nameOf(added.id) ?? added.id };
    }
    out.push(p);
  }
  return out;
}

export type LayerMark = 'agent' | 'created' | 'changed';
const RANK: Record<LayerMark, number> = { agent: 3, created: 2, changed: 1 };

/** Row marker: color and key from the winning session (key = `changedKey` for created/changed). */
export type LayerMarkInfo = { mark: LayerMark; color: AgentColor; key?: string };

/** Layers row state: location node while working → agent; new node/board → created; other changed node → changed. */
export function layerMarks(presence: readonly AgentPresence[]): Map<string, LayerMarkInfo> {
  const out = new Map<string, LayerMarkInfo>();
  const put = (id: string, mark: LayerMark, p: AgentPresence) => {
    const prev = out.get(id);
    if (prev && RANK[mark] <= RANK[prev.mark]) return;
    out.set(id, { mark, color: p.color, ...(mark !== 'agent' && p.changedKey ? { key: p.changedKey } : {}) });
  };
  for (const p of presence) {
    if (p.working) put(p.nodeId ?? p.boardId, 'agent', p);
    for (const c of p.changed) put(c.id, c.created ? 'created' : 'changed', p);
    for (const id of p.createdBoards) put(id, 'created', p);
  }
  return out;
}

/**
 * New node fade-in plan (spec-canvas-agent-effects): each session's latest finished execute that creates nodes and
 * has a rev. No document index: the event arrives before the document reloads, so new nodes are not in the index yet.
 * `FadeQueue` filters old/new (only executes finished after the canvas was opened).
 */
export function fadePlans(views: readonly SessionView[]): FadePlan[] {
  const out: FadePlan[] = [];
  for (const v of views) {
    const exec = v.calls.find((c) => c.tool === 'execute' && c.status !== 'running');
    if (!exec || !finished(exec) || !exec.created?.length || typeof exec.rev !== 'number') continue;
    out.push({ key: exec.callId, rev: exec.rev, endMs: callEndMs(exec), ids: exec.created });
  }
  return out;
}

/** A Live session running execute on this document that has no location yet (the session's first execute). */
export type PendingAgent = { session: string; label: string; color: AgentColor; action: string };

/**
 * A session's first execute (spec-progressive-live-build): its target board is unknown until the call finishes, and
 * the spec-app-5 rule forbids guessing the target. Only the document is certain, so the canvas shows a document level
 * Generating label (not on a board) until the call finishes and the session gets a location.
 */
export function pendingAgents(views: readonly SessionView[], index: Index): PendingAgent[] {
  const out: PendingAgent[] = [];
  const colors = liveSessionColors(views);
  const nameOf = (id: string) => index.get(id)?.name;
  for (const v of views) {
    if (!v.live) continue;
    const running = v.calls.find((c) => c.status === 'running' && c.tool === 'execute');
    if (!running || v.calls.some((c) => callLocation(c, index) !== undefined)) continue;
    out.push({ session: v.session.id, label: harnessLabel(whoOf(v.session)), color: colors.get(v.session.id) ?? 'lakar', action: callTitle(running, nameOf) });
  }
  return out;
}

/**
 * Follow region of a finished execute (spec-progressive-live-build): union of the bounds of nodes the execute created
 * (without boards), board relative. Daemon bounds (max 60 entries) hold new nodes in creation order, so the new section
 * root is always present and the union = the new section. No new node (a fix-up execute) → undefined: Follow falls back to
 * board behavior (pan only when the board is not visible), so a small fix does not move the camera.
 */
export function followRect(c: Pick<ActivityCall, 'boards' | 'created' | 'bounds'>): Rect | undefined {
  const bounds = c.bounds ?? {};
  const boards = new Set(c.boards ?? []);
  // Bounds are relative to their own board: an execute touching several boards cannot be unioned.
  if (boards.size > 1) return undefined;
  const ids = (c.created ?? []).filter((id) => !boards.has(id) && bounds[id] && bounds[id]![2] > 0 && bounds[id]![3] > 0);
  if (!ids.length) return undefined;
  const rs = ids.map((id) => bounds[id]!);
  const x = Math.min(...rs.map((r) => r[0]));
  const y = Math.min(...rs.map((r) => r[1]));
  const r = Math.max(...rs.map((q) => q[0] + q[2]));
  const b = Math.max(...rs.map((q) => q[1] + q[3]));
  return [x, y, r - x, b - y];
}
