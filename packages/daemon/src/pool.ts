// AD-18 render pool: one chromium-headless-shell, N warm pages, exclusive FIFO leases.
// - Each lease holds one slot until done; host time limit per lease, the queue is limited to 2× that value.
// - Page failure (crash/close/evaluate failed/time limit) → ONLY that slot is discarded and recreated.
// - Browser disconnect → browser + all pages recreated.
// - LakarError from lease content (FONT_MISSING / NOT_FOUND / ICON_UNKNOWN / SCHEMA_INVALID) = document error:
//   the page stays in use.
import type { RenderStatus } from '@lakar/ports';
import { LakarError, errorMessage } from '@lakar/schema';
import type { Browser, Page } from 'playwright-core';

export type PoolOptions = {
  size: number;
  timeoutMs: number;
  /** Launch a new browser. */
  launch(): Promise<Browser>;
  /** Open a ready render page (`__lakarReady`) with pixel ratio `dpr`. */
  openPage(browser: Browser, dpr: 1 | 2): Promise<Page>;
};

/**
 * Browser launch failure whose message is already clear to users (e.g. "Chrome or Edge was not found"):
 * the pool uses the message as is in `lastError`, without the "failed to launch browser:" prefix.
 */
export class BrowserLaunchError extends Error {
  override name = 'BrowserLaunchError';
}

type Slot = {
  index: number;
  /** Goes up every time the slot is discarded: an old lease (e.g. past its time limit) must not touch the new page. */
  gen: number;
  page: Page | undefined;
  /** The slot's DPR 2 page (created lazily, leased together with its slot). */
  page2: Page | undefined;
  busy: boolean;
  /** Page crashed/closed while leased: discarded once the lease is released. */
  dead: boolean;
  /** Has had a page: the next creation counts as `recreated`. */
  hadPage: boolean;
  creating: Promise<Page> | undefined;
  /** DPR 2 page creation in progress (one per slot; parallel `page2()` calls share it). */
  creating2: Promise<Page> | undefined;
};

/** Page access during a lease. */
export type Lease = {
  /** This slot's DPR 1 page. */
  page: Page;
  /** This slot's DPR 2 page (created lazily). */
  page2(): Promise<Page>;
};

type Waiter = { resolve(slot: Slot): void; reject(e: Error): void; timer: NodeJS.Timeout };

const RETRY_HINT = 'try again; if it keeps failing run scripts/install-browser.sh then systemctl --user restart lakard';

const renderFailed = (message: string) => new LakarError('RENDER_FAILED', message, { hint: RETRY_HINT, retryable: true });

const firstLine = (e: unknown) => errorMessage(e).split('\n')[0]!;

export class RenderPool {
  readonly #opts: PoolOptions;
  readonly #slots: Slot[];
  readonly #waiters: Waiter[] = [];
  #browser: Browser | undefined;
  #browserPromise: Promise<Browser> | undefined;
  #browserVersion: string | undefined;
  #recreated = 0;
  #peakBusy = 0;
  #lastError: string | undefined;
  #closed = false;

  constructor(opts: PoolOptions) {
    this.#opts = opts;
    this.#slots = Array.from({ length: opts.size }, (_, index) => ({
      index,
      gen: 0,
      page: undefined,
      page2: undefined,
      busy: false,
      dead: false,
      hadPage: false,
      creating: undefined,
      creating2: undefined,
    }));
  }

  /** Create all warm pages. Never throws: failure → `lastError`, requests → RENDER_FAILED. */
  async warm(): Promise<void> {
    await Promise.all(this.#slots.map((s) => (s.busy ? undefined : this.#ensurePage(s).catch(() => {}))));
  }

  status(): RenderStatus {
    const ready = this.#slots.filter((s) => this.#live(s)).length;
    const busy = this.#slots.filter((s) => s.busy).length;
    return {
      size: this.#slots.length,
      ready,
      idle: this.#slots.filter((s) => !s.busy && this.#live(s)).length,
      busy,
      waiting: this.#waiters.length,
      recreated: this.#recreated,
      peakBusy: this.#peakBusy,
      ...(this.#browserVersion ? { browserVersion: this.#browserVersion } : {}),
      ...(this.#lastError ? { lastError: this.#lastError } : {}),
    };
  }

  /**
   * Lease one page exclusively for `fn`. Host time limit `timeoutMs` covers page preparation + `fn`.
   * Non-LakarError error or time limit → slot discarded (recreated in the background) and retryable RENDER_FAILED.
   */
  async lease<T>(fn: (lease: Lease) => Promise<T>, opts: { timeoutMs?: number } = {}): Promise<T> {
    if (this.#closed) throw renderFailed('the render pool is closed');
    const slot = await this.#acquire();
    const gen = slot.gen;
    const timeoutMs = opts.timeoutMs ?? this.#opts.timeoutMs;
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new LeaseTimeout(timeoutMs)), timeoutMs);
    });
    const work = (async () => {
      const page = await this.#ensurePage(slot);
      if (slot.gen !== gen) throw new Error('slot discarded during preparation');
      const lease: Lease = {
        page,
        page2: () => this.#ensurePage2(slot, gen),
      };
      return fn(lease);
    })();
        work.catch(() => {}); // the race winner can be the timeout; the old lease result is dropped without unhandled rejection
    try {
      return await Promise.race([work, timeout]);
    } catch (e) {
      // Document error: the page is healthy and stays in use.
      if (e instanceof LakarError && e.code !== 'RENDER_FAILED') throw e;
      const message =
        e instanceof LeaseTimeout
          ? `render exceeded the time limit of ${timeoutMs} ms; page recreated`
          : e instanceof BrowserLaunchError
            ? e.message
            : `Chromium render failed: ${firstLine(e)}`;
      this.#lastError = message;
      this.#discard(slot);
      throw renderFailed(message);
    } finally {
      clearTimeout(timer);
      this.#release(slot);
    }
  }

  async close(): Promise<void> {
    this.#closed = true;
    for (const w of this.#waiters.splice(0)) {
      clearTimeout(w.timer);
      w.reject(renderFailed('pool render ditutup'));
    }
    for (const s of this.#slots) {
      s.gen++;
      s.page = undefined;
      s.page2 = undefined;
      s.creating2 = undefined;
    }
    const b = this.#browser ?? (await this.#browserPromise?.catch(() => undefined));
    this.#browser = undefined;
    this.#browserPromise = undefined;
    if (b) await b.close().catch(() => {});
  }

  #live(s: Slot): boolean {
    return !!s.page && !s.dead && !s.page.isClosed() && !!this.#browser?.isConnected();
  }

  #acquire(): Promise<Slot> {
    const idle = this.#slots.filter((s) => !s.busy);
    const slot = idle.find((s) => this.#live(s)) ?? idle[0];
    if (slot && this.#waiters.length === 0) {
      this.#markBusy(slot);
      return Promise.resolve(slot);
    }
    const waitMs = 2 * this.#opts.timeoutMs;
    return new Promise<Slot>((resolve, reject) => {
      const waiter: Waiter = {
        resolve,
        reject,
        timer: setTimeout(() => {
          const i = this.#waiters.indexOf(waiter);
          if (i >= 0) this.#waiters.splice(i, 1);
          reject(renderFailed(`render queue full: no free page within ${waitMs} ms`));
        }, waitMs),
      };
      this.#waiters.push(waiter);
    });
  }

  #markBusy(slot: Slot): void {
    slot.busy = true;
    this.#peakBusy = Math.max(this.#peakBusy, this.#slots.filter((s) => s.busy).length);
  }

  #release(slot: Slot): void {
    if (slot.dead) this.#discard(slot);
    const next = this.#waiters.shift();
    if (next) {
      clearTimeout(next.timer);
            next.resolve(slot); // the slot stays busy and is handed over directly (FIFO)
      return;
    }
    slot.busy = false;
  }

  /** Discard the slot's page (this slot only); recreate in the background so the pool fills up again. */
  #discard(slot: Slot): void {
    slot.gen++;
    slot.dead = false;
    const pages = [slot.page, slot.page2];
    slot.page = undefined;
    slot.page2 = undefined;
    slot.creating = undefined;
    slot.creating2 = undefined;
    for (const p of pages) if (p) void p.context().close().catch(() => {});
    if (!this.#closed) void this.#ensurePage(slot).catch(() => {});
  }

  #ensureBrowser(): Promise<Browser> {
    if (this.#browser?.isConnected()) return Promise.resolve(this.#browser);
    if (!this.#browserPromise) {
      const p = (async () => {
        const b = await this.#opts.launch();
        if (this.#closed) {
          await b.close().catch(() => {});
          throw new Error('pool render ditutup');
        }
        this.#browser = b;
        this.#browserVersion = b.version();
        b.on('disconnected', () => this.#onDisconnected(b));
        return b;
      })();
      this.#browserPromise = p;
      p.catch((e: unknown) => {
        this.#lastError = e instanceof BrowserLaunchError ? e.message : `failed to launch browser: ${firstLine(e)}`;
        if (this.#browserPromise === p) this.#browserPromise = undefined;
      });
    }
    return this.#browserPromise;
  }

  /** Browser disconnected: all pages are recreated with a new browser. */
  #onDisconnected(b: Browser): void {
    if (this.#browser !== b) return;
    this.#browser = undefined;
    this.#browserPromise = undefined;
    if (this.#closed) return;
    this.#lastError = 'Chromium browser disconnected; browser and all pages recreated';
    for (const s of this.#slots) {
      // Busy slots fail on their own (evaluate rejects) and are discarded through the lease path.
      if (s.busy) continue;
      this.#discard(s);
    }
  }

  #ensurePage(slot: Slot): Promise<Page> {
    if (this.#live(slot)) return Promise.resolve(slot.page!);
    if (!slot.creating) {
      const gen = slot.gen;
      const p = (async () => {
        const browser = await this.#ensureBrowser();
        const page = await this.#opts.openPage(browser, 1);
        if (slot.gen !== gen || this.#closed) {
          await page.context().close().catch(() => {});
          throw new Error('slot discarded during page creation');
        }
        if (slot.hadPage) this.#recreated++;
        slot.hadPage = true;
        slot.page = this.#watch(slot, page);
        return page;
      })();
      slot.creating = p;
      const clear = () => {
        if (slot.creating === p) slot.creating = undefined;
      };
      p.then(clear, (e: unknown) => {
        clear();
        if (slot.gen === gen) this.#lastError = e instanceof BrowserLaunchError ? e.message : `failed to create render page: ${firstLine(e)}`;
      });
    }
    return slot.creating;
  }

  /**
   * The slot's DPR 2 page for lease generation `gen`. The page is opened into a local variable and only stored in the slot if
   * the generation is still the same; slot discarded while opening → that page is closed (no leak). Parallel
   * calls share one promise so only one context is opened.
   */
  #ensurePage2(slot: Slot, gen: number): Promise<Page> {
    if (slot.gen !== gen) return Promise.reject(new Error('slot already discarded'));
    if (slot.page2 && !slot.page2.isClosed()) return Promise.resolve(slot.page2);
    if (!slot.creating2) {
      const p = (async () => {
        const page = await this.#opts.openPage(await this.#ensureBrowser(), 2);
        if (slot.gen !== gen || this.#closed) {
          await page.context().close().catch(() => {});
          throw new Error('slot already discarded');
        }
        slot.page2 = this.#watch(slot, page);
        return page;
      })();
      slot.creating2 = p;
      const clear = () => {
        if (slot.creating2 === p) slot.creating2 = undefined;
      };
      p.then(clear, clear);
    }
    return slot.creating2;
  }

  /** Page crashed/closed outside a lease → slot discarded and recreated. While leased: that lease fails. */
  #watch(slot: Slot, page: Page): Page {
    const gen = slot.gen;
    const onDead = (why: string) => {
      if (slot.gen !== gen || this.#closed) return;
      if (slot.page !== page && slot.page2 !== page) return;
      this.#lastError = `render page ${why}`;
      if (slot.busy) slot.dead = true;
      else this.#discard(slot);
    };
    page.on('crash', () => onDead('crash'));
    page.on('close', () => onDead('closed'));
    return page;
  }
}

class LeaseTimeout extends Error {
  constructor(ms: number) {
    super(`lease exceeded ${ms} ms`);
  }
}
