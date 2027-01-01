// Per viewer window undo/redo stack (AD-8, editor-canvas story 4): entry = inverse ops from the ops route response.
// Pure and immutable; Viewer holds this state and runs the ops requests. Extended by story 6.
import type { DocOp } from '@lakar/schema';

/** `at` (ms): when the user edit was recorded; the "Undo skipped" toast only blames agent executes after it (story 3). */
export type UndoEntry = { ops: DocOp[]; label: string; at?: number };
export type UndoStacks = { readonly undo: readonly UndoEntry[]; readonly redo: readonly UndoEntry[] };
export type UndoDir = 'undo' | 'redo';

export const EMPTY_STACKS: UndoStacks = { undo: [], redo: [] };

/** New gesture commit: the inverse goes to undo, redo is cleared. Empty inverse (no effect) → unchanged. */
export function recordCommit(s: UndoStacks, inverse: DocOp[], label: string, at?: number): UndoStacks {
  return inverse.length ? { undo: [...s.undo, { ops: inverse, label, ...(at !== undefined ? { at } : {}) }], redo: [] } : s;
}

/** Take the top entry of direction `dir`; the stack without it (the entry is being sent). */
export function takeStep(s: UndoStacks, dir: UndoDir): { entry: UndoEntry | undefined; stacks: UndoStacks } {
  const from = s[dir];
  const entry = from[from.length - 1];
  return { entry, stacks: entry ? { ...s, [dir]: from.slice(0, -1) } : s };
}

/**
 * Result of step `dir` for `entry`: success → the response's inverse goes on the other stack; permanent failure (stale inverse,
 * e.g. the agent already deleted the node) → entry dropped (no partial undo); transient failure (offline/5xx) → entry returns.
 */
export function settleStep(s: UndoStacks, dir: UndoDir, entry: UndoEntry, outcome: { ok: true; inverse: DocOp[]; at?: number } | { ok: false; transient: boolean }): UndoStacks {
  if (outcome.ok) {
    const other: UndoDir = dir === 'undo' ? 'redo' : 'undo';
    const at = outcome.at;
    return outcome.inverse.length ? { ...s, [other]: [...s[other], { ops: outcome.inverse, label: entry.label, ...(at !== undefined ? { at } : {}) }] } : s;
  }
  return outcome.transient ? { ...s, [dir]: [...s[dir], entry] } : s;
}
