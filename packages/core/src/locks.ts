// Per-document async lock (AD-4): one lock is held from the start of a snippet until commit/rollback.
// Pure (Promises only), no IO.

/** FIFO queue per key. Different keys do not wait for each other; the lock is also released when `fn` throws. */
export class DocumentLocks {
  readonly #tails = new Map<string, Promise<void>>();

  async run<T>(key: string, fn: () => T | Promise<T>): Promise<T> {
    const prev = this.#tails.get(key) ?? Promise.resolve();
    let release!: () => void;
    const mine = new Promise<void>((r) => (release = r));
    const tail = prev.then(() => mine);
    this.#tails.set(key, tail);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      // Drop the entry when nobody queued behind us (the map does not grow without bound).
      if (this.#tails.get(key) === tail) this.#tails.delete(key);
    }
  }

  /** Number of keys being held or queued. */
  get size(): number {
    return this.#tails.size;
  }
}
