// Batch time budget (spec-daemon-render-hardening): a small monotonic deadline that can race work
// without cancelling the work itself. Work that loses the race keeps running in the background until done
// or until its owner's timeout (render pool), but its result is not part of the batch response.
import { performance } from 'node:perf_hooks';

/** Batch row not finished when the time budget ran out. */
export class OutOfTimeError extends Error {
  constructor(message = 'batch ran out of time') {
    super(message);
    this.name = 'OutOfTimeError';
  }
}

export type BatchDeadline = {
  /** Remaining ms (never negative). */
  remainingMs(): number;
  /** true when the deadline has passed. */
  expired(): boolean;
  /** Race work against the deadline; loses → OutOfTimeError. */
  race<T>(work: Promise<T>): Promise<T>;
};

/** Deadline `budgetMs` from now; `now` can be injected by tests. */
export function createDeadline(budgetMs: number, now: () => number = () => performance.now()): BatchDeadline {
  const stopAt = now() + Math.max(0, budgetMs);
  const remainingMs = () => Math.max(0, stopAt - now());
  return {
    remainingMs,
    expired: () => remainingMs() <= 0,
    race<T>(work: Promise<T>): Promise<T> {
      const left = remainingMs();
      if (left <= 0) {
        work.catch(() => {});
        return Promise.reject(new OutOfTimeError());
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new OutOfTimeError()), left);
      });
      // A timeout that loses the race is still handled; work that loses the race must not become unhandled either.
      timeout.catch(() => {});
      work.catch(() => {});
      return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
    },
  };
}
