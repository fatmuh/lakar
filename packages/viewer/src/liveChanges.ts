// Agent changes shown live (agent-on-canvas epic story 3, design section 06 "Agent on canvas"). Pure, no
// DOM and no IO: rebasing a local gesture onto the geometry after a board remount (AD-7: the commit still goes on the latest
// rev), releasing held previews per rev, pruning deleted nodes from the selection, missing undo targets
// (AD-8) and the "Undo skipped" toast text, plus Activity derivations (agent commit row, selection read by an agent).
import type { DocOp } from '@lakar/schema';
import { callEndMs, harnessLabel, whoOf, type ActivityCall, type SessionView } from './activity.js';
import { resizeBox, unionBox, type Box, type GeoNode, type Handle, type Point } from './gesture.js';

type GeoIndex = ReadonlyMap<string, GeoNode>;

/**
 * Gesture nodes are looked up again by id in the new geometry (stored x/y and latest box); missing nodes or ones not
 * passing `keep` are dropped. Original order kept.
 */
export function rebaseNodes(nodes: readonly GeoNode[], index: GeoIndex, keep: (n: GeoNode) => boolean = () => true): GeoNode[] {
  return nodes.flatMap((n) => {
    const m = index.get(n.id);
    return m && keep(m) ? [m] : [];
  });
}

/**
 * Resize after a remount: members are looked up again, `from` = union of the new boxes, `to` = `from` + pointer Δ (no Δ
 * = not moved yet). All members gone → undefined (gesture cancelled).
 */
export function rebaseResize(members: readonly GeoNode[], index: GeoIndex, handle: Handle, delta: Point | undefined): { members: GeoNode[]; from: Box; to: Box } | undefined {
  const next = rebaseNodes(members, index);
  const from = unionBox(next.map((n) => n.box));
  if (!from) return undefined;
  return { members: next, from, to: delta ? resizeBox(from, handle, delta.x, delta.y) : from };
}

/** Reorder node after a remount: must still exist, still be a flow child, and have a parent. */
export function rebaseReorderNode(node: GeoNode, index: GeoIndex): GeoNode | undefined {
  const n = index.get(node.id);
  return n && !n.absolute && n.parentId ? n : undefined;
}

/** Trace of a held preview: mount count of each touched board when held/re-applied, and the commit rev. */
export type HeldTrack = { mounts: Readonly<Record<string, number>>; rev?: number | undefined };

/**
 * Fate of a preview held after a commit:
 * - `release`: every touched board has been mounted from a document with rev ≥ the commit rev, or the board is gone;
 * - `reapply`: a board was remounted from an older document (e.g. an agent commit arrived first) → the preview DOM
 *   was replaced, apply it again;
 * - `keep`: nothing has changed yet.
 */
export function heldStatus(h: HeldTrack, mounts: Readonly<Record<string, number>>, mountRevs: Readonly<Record<string, number>>, boardIds: ReadonlySet<string>): 'keep' | 'reapply' | 'release' {
  let reapply = false;
  let settled = true;
  for (const [b, n] of Object.entries(h.mounts)) {
    if (!boardIds.has(b)) continue;
    if (h.rev !== undefined && (mountRevs[b] ?? -1) >= h.rev) continue;
    settled = false;
    if ((mounts[b] ?? 0) !== n) reapply = true;
  }
  return settled ? 'release' : reapply ? 'reapply' : 'keep';
}

/**
 * Selection after the current document changes: ids present in the previous document but gone in the new one are dropped
 * (deleted by the agent or another window). Ids never seen (new nodes selected before their document loads)
 * are kept. Unchanged → the same array.
 */
export function pruneSelection(selection: readonly string[], prevHas: (id: string) => boolean, nextHas: (id: string) => boolean): readonly string[] {
  const next = selection.filter((id) => nextHas(id) || !prevHas(id));
  return next.length === selection.length ? selection : next;
}

/**
 * Ids referenced by ops (`id`, `parentId`; `@ref` references skipped) that are not in the current document, first one first.
 * Ids created by the entry itself (`node.id` on add/insert/replace, e.g. the inverse of ungroup) are not missing targets.
 */
export function missingTargets(ops: readonly DocOp[], has: (id: string) => boolean): string[] {
  const out: string[] = [];
  const own = new Set<string>();
  for (const o of ops) {
    const node = (o as { node?: unknown }).node;
    if (node && typeof node === 'object') {
      const walk = (n: { id?: unknown; children?: unknown }) => {
        if (typeof n.id === 'string') own.add(n.id);
        if (Array.isArray(n.children)) for (const c of n.children) if (c && typeof c === 'object') walk(c as typeof n);
      };
      walk(node as { id?: unknown; children?: unknown });
    }
  }
  for (const o of ops) {
    for (const k of ['id', 'parentId'] as const) {
      const v = (o as Record<string, unknown>)[k];
      if (typeof v === 'string' && !v.startsWith('@') && !own.has(v) && !has(v) && !out.includes(v)) out.push(v);
    }
  }
  return out;
}

/** "Undo skipped" toast text (Toast design r69qO). */
export function undoSkippedText(dir: 'undo' | 'redo', agent: string | undefined, name: string | undefined): { title: string; description: string } {
  const verb = dir === 'undo' ? 'undone' : 'redone';
  const title = dir === 'undo' ? 'Undo skipped' : 'Redo skipped';
  const tail = `after your edit, so this step can’t be ${verb}.`;
  if (name && agent) return { title, description: `${agent} deleted “${name}” ${tail}` };
  if (name) return { title, description: `“${name}” was deleted ${tail}` };
  return { title, description: `This step can’t be ${verb} because a newer change replaced what it targets.` };
}

const committed = (c: ActivityCall) => c.tool === 'execute' && (c.status === 'done' || c.status === 'warning') && typeof c.rev === 'number';

/**
 * Harness name of the latest successful execute on this document (the nearest actor for the undo toast). `since` (ms): only
 * executes that finished after the user's edit are counted; without it (e.g. node deleted by another window) → undefined.
 */
export function lastAgentLabel(views: readonly SessionView[], since = -Infinity): string | undefined {
  let best: { at: number; label: string } | undefined;
  for (const v of views) {
    const c = v.calls.find(committed);
    if (!c) continue;
    const at = callEndMs(c);
    if (at < since) continue;
    if (!best || at > best.at) best = { at, label: harnessLabel(whoOf(v.session)) };
  }
  return best?.label;
}

/** Undo/redo request failure: `transient` = offline/5xx (the entry comes back); `message` = the daemon's error message. */
export type StepFailure = { transient: boolean; message?: string | undefined };

/**
 * "Undo skipped" toast for an undo/redo rejected by the daemon (AD-8): every permanent rejection (4xx) drops the entry and
 * uses this toast; a temporary failure → undefined (old toast, the entry goes back). Name = the op target missing from the current
 * document, or (document not reloaded yet) the target named by the error message; agent from `lastAgentLabel`.
 */
export function undoSkippedFor(
  dir: 'undo' | 'redo',
  ops: readonly DocOp[],
  failure: StepFailure,
  has: (id: string) => boolean,
  nameOf: (id: string) => string | undefined,
  agent: string | undefined,
): { title: string; description: string } | undefined {
  if (failure.transient) return undefined;
  const missing = missingTargets(ops, has);
  const msg = failure.message ?? '';
  const mentioned = missingTargets(ops, (id) => !new RegExp(`(^|[^A-Za-z0-9])${id}([^A-Za-z0-9]|$)`).test(msg));
  const name = (missing.length ? missing : mentioned).map(nameOf).find((n) => n !== undefined);
  return undoSkippedText(dir, name ? agent : undefined, name);
}

/**
 * Agent Commit Row (design b53rG): the latest call of a session that is a successful execute with a rev. Meta `rev N · K nodes
 * changed`; `locate` = the main node (created first, then changed nodes), or the first board.
 */
export function commitRow(call: ActivityCall | undefined): { meta: string; locate: string | undefined } | undefined {
  // An execute with check findings (warning status) stays a plain Tool Call Row so its warning is visible.
  if (!call || !committed(call) || call.status !== 'done') return undefined;
  const n = call.nodes;
  const meta = n !== undefined ? `rev ${call.rev} · ${n} node${n === 1 ? '' : 's'} changed` : `rev ${call.rev}`;
  // Main node: created first, then a changed node that is not a board, then the first board.
  const boards = new Set(call.boards ?? []);
  const bounds = Object.keys(call.bounds ?? {});
  const locate = call.created?.find((id) => bounds.includes(id) && !boards.has(id)) ?? bounds.find((id) => !boards.has(id)) ?? call.boards?.[0] ?? bounds[0];
  return { meta, locate };
}

/** This session's latest finished `get_selection` (context line "… read your selection"). */
export function selectionRead(view: SessionView): ActivityCall | undefined {
  return view.calls.find((c) => c.tool === 'get_selection' && c.status === 'done');
}

/** Canvas badge label (design RGOYW): `Selection shared with agents · {primary}` (+N for the rest). */
export function shareBadgeText(primary: string | undefined, count: number): string {
  if (!primary) return 'Selection shared with agents';
  return `Selection shared with agents · ${primary}${count > 1 ? ` +${count - 1}` : ''}`;
}
