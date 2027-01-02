// Reports the canvas selection to the daemon (AD-9, agent-on-canvas epic story 2). The selection is sent after a debounce, only when
// it differs from the last sent; resent when the `/viewer/events` stream reconnects (the daemon may have
// restarted with no selection); cleared when the Viewer closes. Send failures are ignored: selection is not document data.
import { SELECTION_MAX, isNodeAddress } from '@lakar/schema';

/** Debounce delay before the selection is sent. */
export const SELECTION_DEBOUNCE_MS = 150;

export type SelectionSend = (slug: string, addresses: string[]) => Promise<unknown>;

export type ReporterOptions = {
  debounceMs?: number;
  setTimeout?: (fn: () => void, ms: number) => unknown;
  clearTimeout?: (h: unknown) => void;
};

/** Addresses that may be sent: valid form, unique, max `SELECTION_MAX`. */
export function reportable(ids: readonly string[]): string[] {
  return [...new Set(ids.filter(isNodeAddress))].slice(0, SELECTION_MAX);
}

const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

export class SelectionReporter {
  readonly #slug: string;
  readonly #send: SelectionSend;
  readonly #ms: number;
  readonly #set: (fn: () => void, ms: number) => unknown;
  readonly #clear: (h: unknown) => void;
  /** Latest selection from Viewer. */
  #current: string[] = [];
  /** Last selection sent (not necessarily received). */
  #sent: string[] = [];
  #timer: unknown;
  #disposed = false;

  constructor(slug: string, send: SelectionSend, opts: ReporterOptions = {}) {
    this.#slug = slug;
    this.#send = send;
    this.#ms = opts.debounceMs ?? SELECTION_DEBOUNCE_MS;
    this.#set = opts.setTimeout ?? ((fn, ms) => globalThis.setTimeout(fn, ms));
    this.#clear = opts.clearTimeout ?? ((h) => globalThis.clearTimeout(h as ReturnType<typeof setTimeout>));
  }

  /** Viewer selection changed: schedule a send (debounce). */
  update(ids: readonly string[]): void {
    if (this.#disposed) return;
    this.#current = reportable(ids);
    this.#cancel();
    this.#timer = this.#set(() => {
      this.#timer = undefined;
      if (!same(this.#current, this.#sent)) this.#push(this.#current);
    }, this.#ms);
  }

  /** Stream reconnected: resend the latest selection if not empty (a new daemon does not remember it). */
  resend(): void {
    if (this.#disposed) return;
    this.#cancel();
    if (this.#current.length) this.#push(this.#current);
  }

  /** Viewer closed: cancel the schedule; a previously sent non-empty selection → clear it in the daemon. */
  dispose(): void {
    if (this.#disposed) return;
    this.#cancel();
    if (this.#sent.length) this.#push([]);
    this.#disposed = true;
  }

  #cancel() {
    if (this.#timer !== undefined) this.#clear(this.#timer);
    this.#timer = undefined;
  }

  #push(addresses: string[]) {
    const before = this.#sent;
    this.#sent = addresses;
    this.#send(this.#slug, addresses).catch(() => {
      // offline / document gone: selection is not document data, just ignore. Not delivered → may be sent again.
      if (this.#sent === addresses) this.#sent = before;
    });
  }
}

/**
 * Install the reporter for the Viewer of document `slug`: the initial selection is sent (debounced), stream reconnected → resend.
 * Returns `update` (selection changed) and `dispose` (Viewer closed). `listen` = `activityHub.listen`.
 */
export function attachSelectionReporter(
  slug: string,
  initial: readonly string[],
  send: SelectionSend,
  listen: (l: { onReconnect?: () => void }) => () => void,
  opts: ReporterOptions = {},
): { update: (ids: readonly string[]) => void; dispose: () => void } {
  const r = new SelectionReporter(slug, send, opts);
  r.update(initial);
  const off = listen({ onReconnect: () => r.resend() });
  return {
    update: (ids) => r.update(ids),
    dispose: () => {
      off();
      r.dispose();
    },
  };
}
