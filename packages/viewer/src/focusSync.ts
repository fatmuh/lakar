// Reports the document shown in this window to the daemon (spec-agent-open-doc): `open_doc` without a slug uses the
// document the user last focused. A window reports when the shown document changes (null = Dashboard), when the window
// is focused or visible again (it becomes the latest focus), and when the `/viewer/events` stream reconnects
// (the daemon may have restarted with no focus). Window closed → null. Send failures are swallowed: focus is not document
// data.

export type FocusSend = (slug: string | null, opts?: { keepalive?: boolean }) => Promise<unknown>;

/**
 * Reports are serialized: one PUT in flight. Values arriving meanwhile wait (latest only); when the
 * PUT finishes, the waiting value is sent if it differs from the last sent. So an old `refresh` and a new `update` cannot
 * reach the daemon out of order.
 */
export class FocusReporter {
  readonly #send: FocusSend;
  /** Document shown now (null = none). */
  #current: string | null;
  /** Last value sent or being sent (undefined = never). */
  #sent: string | null | undefined;
  #inflight = false;
  /** Latest value waiting for the previous PUT to finish. */
  #pending: { slug: string | null } | undefined;
  #disposed = false;

  constructor(send: FocusSend, initial: string | null) {
    this.#send = send;
    this.#current = initial;
  }

  /** The shown document changed: send if it differs from the last sent (or the waiting one). */
  update(slug: string | null): void {
    if (this.#disposed) return;
    this.#current = slug;
    const latest = this.#pending ? this.#pending.slug : this.#sent;
    if (slug !== latest) this.#push(slug);
  }

  /** The window is focused/visible again, or the stream reconnected: resend the current value whatever it is. */
  refresh(): void {
    if (this.#disposed) return;
    this.#push(this.#current);
  }

  /** Page closed/entering bfcache: release the document right now with `keepalive`, outside the queue. */
  hide(): void {
    if (this.#disposed) return;
    this.#current = null;
    this.#pending = undefined;
    this.#sent = null;
    this.#send(null, { keepalive: true }).catch(() => {});
  }

  /** Window closed: a previously reported document is released. */
  dispose(): void {
    if (this.#disposed) return;
    const latest = this.#pending ? this.#pending.slug : this.#sent;
    if (latest !== undefined && latest !== null) this.#push(null);
    this.#disposed = true;
  }

  #push(slug: string | null) {
    if (this.#inflight) {
      this.#pending = { slug };
      return;
    }
    const before = this.#sent;
    this.#sent = slug;
    this.#inflight = true;
    const settle = (ok: boolean) => {
      // Failed (offline / document missing): not delivered → may be sent again on the next change.
      if (!ok && this.#sent === slug) this.#sent = before;
      this.#inflight = false;
      const next = this.#pending;
      this.#pending = undefined;
      if (next && next.slug !== this.#sent) this.#push(next.slug);
    };
    this.#send(slug).then(
      () => settle(true),
      () => settle(false),
    );
  }
}

/** Source of "window active again" (window focus, visibilitychange → visible); returns the remover. */
export type ActivateSource = (fn: () => void) => () => void;

/** Browser default source: window `focus` and `visibilitychange` to visible. */
export const windowActivate: ActivateSource = (fn) => {
  const onVisible = () => {
    if (document.visibilityState === 'visible') fn();
  };
  window.addEventListener('focus', fn);
  document.addEventListener('visibilitychange', onVisible);
  return () => {
    window.removeEventListener('focus', fn);
    document.removeEventListener('visibilitychange', onVisible);
  };
};

/**
 * Install the reporter for this window: the initial value is sent right away, window active again or stream reconnected →
 * resend. `listen` = `activityHub.listen`. Returns `update` (shown document changed), `hide` (pagehide), and `dispose`.
 */
export function attachFocusReporter(
  initial: string | null,
  send: FocusSend,
  listen: (l: { onReconnect?: () => void }) => () => void,
  activate: ActivateSource,
): { update: (slug: string | null) => void; hide: () => void; dispose: () => void } {
  const r = new FocusReporter(send, initial);
  r.refresh();
  const offStream = listen({ onReconnect: () => r.refresh() });
  const offActivate = activate(() => r.refresh());
  return {
    update: (slug) => r.update(slug),
    hide: () => r.hide(),
    dispose: () => {
      offStream();
      offActivate();
      r.dispose();
    },
  };
}
