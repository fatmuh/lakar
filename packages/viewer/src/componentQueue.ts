// Queue of component prop/slot actions (component epic story 5): actions run in order; op builders are evaluated on the
// latest document after the previous action's rev has loaded, so two quick edits do not overwrite each other's master
// definition (`setComponent` writes the whole definition). Pure regarding IO: all effects (ops route, document load, toast, selection)
// are injected by Viewer, so order and error handling can be tested without a DOM.
import type { DocOp } from '@lakar/schema';

/** Op builder result: list of ops, error (toast without a request), or undefined (nothing sent). */
export type BuildResult = DocOp[] | { error: string } | undefined;

export type QueueDeps<D, I> = {
  /** Latest stored document (undefined = not loaded). */
  latest: () => D | undefined;
  editable: () => boolean;
  info: (doc: D) => I;
  /** One ops request; undefined on failure (the toast is the caller's). */
  apply: (ops: DocOp[], label: string) => Promise<{ rev: number; refs: Readonly<Record<string, string>> } | undefined>;
  /** Resolves when the rev `rev` document (or newer) is loaded, or the time limit passes. */
  waitRev: (rev: number) => Promise<void>;
  toast: (message: string) => void;
  select: (id: string) => void;
};

export type Enqueue<D, I> = (label: string, build: (doc: D, info: I) => BuildResult, select?: (refs: Readonly<Record<string, string>>) => string | undefined) => Promise<void>;

/** Sequential queue; the returned promise resolves when that action is done (never rejects). */
export function createActionQueue<D, I>(deps: QueueDeps<D, I>): Enqueue<D, I> {
  let tail: Promise<void> = Promise.resolve();
  return (label, build, select) => {
    const run = async () => {
      const doc = deps.latest();
      if (!deps.editable() || !doc) return;
      const ops = build(doc, deps.info(doc));
      if (!ops) return;
      if (!Array.isArray(ops)) {
        deps.toast(ops.error);
        return;
      }
      if (ops.length === 0) return;
      const r = await deps.apply(ops, label);
      if (!r) return;
      // Selection after the rev loads: new nodes/slot contents are already known to the Viewer index.
      await deps.waitRev(r.rev);
      const id = select?.(r.refs);
      if (id) deps.select(id);
    };
    // One action failing (builder throws, etc.) must not kill the next actions.
    tail = tail.then(run).catch((e: unknown) => deps.toast(e instanceof Error ? e.message : String(e)));
    return tail;
  };
}
