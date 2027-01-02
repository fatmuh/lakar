// Edit queue of the inspector sections (Animation, States): one commit at a time, each built from the newest document.
import { useCallback, useEffect, useRef } from 'react';
import type { DocOp } from '@lakar/schema';
import { ApiError } from './api';

export type Commit = (ops: DocOp[], description: string, onError?: (error: unknown) => void, onSuccess?: (rev: number) => void) => Promise<boolean>;
/** Builds one commit from the newest state; `done` runs after it is saved, `failed` when it is not. Undefined = nothing to do. */
export type QueueJob<S> = (state: S) => { ops: DocOp[]; label: string; done?: (() => void) | undefined; failed?: ((error: unknown) => void) | undefined } | undefined;
/** Adds an edit to the queue. */
export type Queue<S> = (job: QueueJob<S>) => void;

const PENDING_MAX_MS = 3000;

/** Inspector edit queue: quick input does not overwrite a stale document; jobs are evaluated on the latest document. */
export function useCommitQueue<S>(now: S, rev: number, onCommit: Commit, onError?: (error: unknown) => void): Queue<S> {
  const queue = useRef<QueueJob<S>[]>([]);
  const running = useRef(false);
  const state = useRef(now);
  state.current = now;
  const revNow = useRef(rev);
  revNow.current = rev;
  const commit = useRef(onCommit);
  commit.current = onCommit;
  const error = useRef(onError);
  error.current = onError;
  /** The previous commit rev that must be visible before the next queued job is built. */
  const waitRev = useRef<number | undefined>(undefined);

  const pump = useCallback(async () => {
    if (running.current) return;
    const job = queue.current.shift();
    if (!job) return;
    running.current = true;
    try {
      if (waitRev.current !== undefined) {
        const targetRev = waitRev.current;
        const started = Date.now();
        while (revNow.current < targetRev && Date.now() - started < PENDING_MAX_MS) await new Promise((r) => setTimeout(r, 40));
        waitRev.current = undefined;
      }
      const built = job(state.current);
      if (built?.ops.length) {
        let committedRev: number | undefined;
        const before = revNow.current;
        const ok = await commit.current(
          built.ops,
          built.label,
          (e) => (built.failed ?? error.current)?.(e),
          (rev) => {
            committedRev = rev;
            built.done?.();
          },
        );
        if (!ok) queue.current = [];
        else waitRev.current = committedRev ?? before + 1;
      }
    } finally {
      running.current = false;
    }
    void pump();
  }, []);

  useEffect(() => {
    void pump();
  }, [pump, rev]);

  return useCallback(
    (job: QueueJob<S>) => {
      queue.current.push(job);
      void pump();
    },
    [pump],
  );
}

export const commitErrorText = (e: unknown): string => (e instanceof ApiError ? `${e.message}${e.hint ? ` — ${e.hint}` : ''}` : e instanceof Error ? e.message : 'Commit failed.');
