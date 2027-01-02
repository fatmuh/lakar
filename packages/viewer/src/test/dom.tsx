/// <reference lib="dom" />
// Component/DOM test harness of the viewer (spec-viewer-dom-harness). Used by `*.dom.test.tsx` (vitest project
// `viewer-dom`, jsdom environment). Contents:
// - `FakeDaemon`: `fetch` replacement per lakard route (`{ok,data}` / `{ok:false,error}` AD-11), records every request.
// - `FakeEventSource`: `EventSource` replacement for `activityHub` (`/viewer/events`); `stream.*` emits events.
// - Stubs of browser APIs missing in jsdom: `matchMedia` (incl. prefers-reduced-motion), `ResizeObserver`,
//   `Element.animate` (Web Animations), pointer capture, `scrollIntoView`, `CSS.escape`, `URL.createObjectURL`.
// - `renderUi`: RTL render + a ready `userEvent`. The viewer uses no React context/provider; shared
//   state (api, activityHub) is module singletons reset per test file by vitest module isolation.
import { act, render, type RenderOptions } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { vi } from 'vitest';

// ---- fetch ----

export type FakeRequest = { method: string; path: string; query: URLSearchParams; body: unknown; headers: Record<string, string>; keepalive: boolean };
/** Route handler: return `data` (wrapped `{ok:true,data}`), or throw `fail(...)` for an AD-11 error. */
export type FakeHandler = (req: FakeRequest, match: RegExpMatchArray) => unknown;

/** AD-11 error from a handler (`throw fail('NOT_FOUND', 404)`). */
export class FakeFailure {
  constructor(
    readonly code: string,
    readonly status: number,
    readonly message = code,
  ) {}
}
export const fail = (code: string, status = 400, message = code) => new FakeFailure(code, status, message);

export class FakeDaemon {
  readonly requests: FakeRequest[] = [];
  readonly #routes: { method: string; path: RegExp; handler: FakeHandler }[] = [];

  /** Register a route; a string `path` = exact match (without query), RegExp = pattern. The last route wins. */
  on(method: string, path: string | RegExp, handler: FakeHandler): this {
    const re = typeof path === 'string' ? new RegExp(`^${path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) : path;
    this.#routes.unshift({ method, path: re, handler });
    return this;
  }

  /** Requests matching method + path (exact string or RegExp). */
  find(method: string, path: string | RegExp): FakeRequest[] {
    return this.requests.filter((r) => r.method === method && (typeof path === 'string' ? r.path === path : path.test(r.path)));
  }

  fetch = async (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, 'http://127.0.0.1:7466');
    const method = (init.method ?? 'GET').toUpperCase();
    const headers = Object.fromEntries(Object.entries((init.headers as Record<string, string> | undefined) ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
    const body = typeof init.body === 'string' ? (JSON.parse(init.body) as unknown) : init.body;
    const req: FakeRequest = { method, path: url.pathname, query: url.searchParams, body, headers, keepalive: init.keepalive === true };
    this.requests.push(req);
    for (const r of this.#routes) {
      const m = r.method === method ? url.pathname.match(r.path) : null;
      if (!m) continue;
      try {
        const data = await r.handler(req, m);
        // Ready-made responses (e.g. PNG bytes of an export route) are passed through as they are.
        if (data instanceof Response) return data;
        return json({ ok: true, data: data ?? null });
      } catch (e) {
        if (e instanceof FakeFailure) return json({ ok: false, error: { code: e.code, message: e.message, hint: '' } }, e.status);
        throw e;
      }
    }
    return json({ ok: false, error: { code: 'NOT_FOUND', message: `no fake route for ${method} ${url.pathname}`, hint: '' } }, 404);
  };
}

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });

// ---- EventSource ----

type EsListener = (ev: { data: string }) => void;

export class FakeEventSource {
  static instances: FakeEventSource[] = [];
  onopen: ((ev: unknown) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  closed = false;
  readonly #listeners = new Map<string, EsListener[]>();
  constructor(readonly url: string) {
    FakeEventSource.instances.push(this);
  }
  addEventListener(type: string, l: EsListener) {
    this.#listeners.set(type, [...(this.#listeners.get(type) ?? []), l]);
  }
  close() {
    this.closed = true;
  }
  emit(type: string, data: unknown) {
    for (const l of this.#listeners.get(type) ?? []) l({ data: JSON.stringify(data) });
  }
}

/** The currently open `/viewer/events` stream (the last instance not yet closed). */
function openStream(): FakeEventSource {
  const es = FakeEventSource.instances.filter((s) => !s.closed).at(-1);
  if (!es) throw new Error('no open EventSource (has the component not subscribed to activityHub?)');
  return es;
}

let seq = 0;
/** seq of the next stream event (also used for events in the `recent` of the hello snapshot, so the order matches). */
export const nextSeq = () => ++seq;
/** Stream event emitter inside `act` (React state is updated before asserting). */
export const stream = {
  current: openStream,
  hello(hello: { sessions?: unknown[]; recent?: unknown[] } = {}) {
    act(() => openStream().emit('hello', { sessions: [], recent: [], ...hello }));
  },
  /** Event after hello; `seq` is filled in automatically if missing. */
  event(type: 'call' | 'session' | 'change' | 'selection' | 'openTab' | 'peers' | 'presence' | 'auth', payload: Record<string, unknown>) {
    const ev = { seq: nextSeq(), type, ...payload };
    act(() => openStream().emit(type, ev));
  },
  /** Stream dropped (onerror): the hub reconnects after a backoff. */
  drop() {
    act(() => openStream().onerror?.({}));
  },
};

// ---- matchMedia ----

let mediaMatches: (query: string) => boolean = () => false;
/** Set the `matchMedia` result (e.g. reduced motion) for the next test; reset to "no match" each test. */
export function setMedia(fn: (query: string) => boolean) {
  mediaMatches = fn;
}
export const reducedMotion = (on: boolean) => setMedia((q) => on && q.includes('prefers-reduced-motion: reduce'));

function matchMediaStub(query: string): MediaQueryList {
  return {
    matches: mediaMatches(query),
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  } as MediaQueryList;
}

// ---- Installation ----

export type DomStubs = { daemon: FakeDaemon; animate: ReturnType<typeof vi.fn> };
let current: DomStubs | undefined;

/** Per-test stubs (called by setup.ts in `beforeEach`). */
export function installDomStubs(): DomStubs {
  const daemon = new FakeDaemon();
  vi.stubGlobal('fetch', daemon.fetch);
  FakeEventSource.instances = [];
  vi.stubGlobal('EventSource', FakeEventSource);
  mediaMatches = () => false;
  vi.stubGlobal('matchMedia', matchMediaStub);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  if (typeof (globalThis as { CSS?: unknown }).CSS === 'undefined') vi.stubGlobal('CSS', { escape: (s: string) => s.replace(/["\\]/g, '\\$&') });
  // Web Animations: animated elements are recorded in `animate.mock.contexts`.
  const animate = vi.fn(function (this: Element) {
    return { cancel() {}, finish() {}, finished: Promise.resolve(), onfinish: null } as unknown as Animation;
  });
  Element.prototype.animate = animate as unknown as Element['animate'];
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.scrollIntoView = () => {};
  URL.createObjectURL = () => 'blob:fake';
  URL.revokeObjectURL = () => {};
  current = { daemon, animate };
  return current;
}

/** Stubs of the running test. */
export function dom(): DomStubs {
  if (!current) throw new Error('installDomStubs not called yet (setupFiles of the viewer-dom project?)');
  return current;
}

/** RTL render + installed `userEvent` (user-event's fake clipboard is active too). */
export function renderUi(ui: ReactElement, options?: RenderOptions) {
  const user = userEvent.setup();
  return { user, ...render(ui, options) };
}

/** Value of the custom `Select` (role=combobox trigger) — replaces `(el as HTMLSelectElement).value`. */
export function selectValue(trigger: HTMLElement): string {
  return trigger.getAttribute('data-value') ?? '';
}

/**
 * Pick option `value` on the custom `Select`: open the menu (click the trigger) then click the option — replaces
 * `user.selectOptions`/`fireEvent.change` on a native `<select>`.
 */
export function pickOption(trigger: HTMLElement, value: string): void {
  act(() => trigger.click());
  const list = document.getElementById(trigger.getAttribute('aria-controls') ?? '');
  const opt = list?.querySelector<HTMLElement>(`[role="option"][data-value="${CSS.escape(value)}"]`);
  if (!opt) throw new Error(`option ${value} not found in ${trigger.getAttribute('aria-label') ?? 'select'}`);
  act(() => opt.click());
}
