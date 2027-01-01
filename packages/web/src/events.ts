// Stream `/viewer/events` tiruan untuk web client (spec-web-client): `activityHub` viewer membuka satu
// EventSource per jendela; di web, EventSource itu adalah `WebEventSource` yang menerima event dari
// `WebEventBus` (hook RoomSession: change/peers/presence) — tanpa koneksi HTTP. Bentuk event sama dengan
// SSE lakard: `hello` lebih dulu, lalu event bernomor `seq`.

type Listener = (ev: { data: string }) => void;

export class WebEventBus {
  #seq = 0;
  readonly #sources = new Set<WebEventSource>();

  /** Kirim event `type` dengan payload (field selain seq/type) ke semua stream terbuka. */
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

  /** Konstruktor EventSource terikat bus ini (untuk `installViewerHost`). */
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
    // `hello` asinkron (seperti SSE): pemanggil sempat memasang listener lebih dulu.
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
