// Fake `/viewer/events` stream for the web client (spec-web-client): the viewer `activityHub` opens one
// EventSource per window; on the web that EventSource is `WebEventSource`, receiving events from
// `WebEventBus` (RoomSession hooks: change/peers/presence) — no HTTP connection. Event shape matches lakard
// SSE: `hello` first, then events numbered with `seq`.

type Listener = (ev: { data: string }) => void;

export class WebEventBus {
  #seq = 0;
  readonly #sources = new Set<WebEventSource>();

  /** Send event `type` with a payload (fields other than seq/type) to all open streams. */
  emit(type: string, payload: Record<string, unknown>): void {
    const data = JSON.stringify({ seq: ++this.#seq, type, ...payload });
    for (const s of this.#sources) s.dispatch(type, data);
  }

  /** @internal */
  attach(s: WebEventSource): void {
    this.#sources.add(s);
  }

  /** @internal */
  detach(s: WebEventSource): void {
    this.#sources.delete(s);
  }

  /** EventSource constructor bound to this bus (for `installViewerHost`). */
  eventSource(): new (url: string) => WebEventSource {
    const bus = this;
    return class extends WebEventSource {
      constructor(url: string) {
        super(url, bus);
      }
    };
  }
}

export class WebEventSource {
  onopen: ((ev: unknown) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  readonly url: string;
  readonly #listeners = new Map<string, Set<Listener>>();
  readonly #bus: WebEventBus;
  #closed = false;

  constructor(url: string, bus: WebEventBus) {
    this.url = url;
    this.#bus = bus;
    bus.attach(this);
    // Async `hello` (like SSE): the caller gets to attach listeners first.
    queueMicrotask(() => {
      if (this.#closed) return;
      this.onopen?.({});
      this.dispatch('hello', JSON.stringify({ sessions: [], recent: [] }));
    });
  }

  addEventListener(type: string, listener: Listener): void {
    let set = this.#listeners.get(type);
    if (!set) this.#listeners.set(type, (set = new Set()));
    set.add(listener);
  }

  /** @internal */
  dispatch(type: string, data: string): void {
    if (this.#closed) return;
    for (const l of this.#listeners.get(type) ?? []) l({ data });
  }

  close(): void {
    this.#closed = true;
    this.#bus.detach(this);
  }
}
