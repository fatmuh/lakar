// Document focused by the viewer (spec-agent-open-doc). Each viewer window reports the document on screen
// via `PUT /viewer/focus {slug|null}` (null = window went back to the Dashboard or closed); the daemon keeps it only
// in memory per window origin (header `x-lakar-origin`), never in the document, history, or rev. `open_doc` without slug
// uses the latest focus; `list_documents` marks open and focused documents. Same pattern as
// `SelectionStore` (AD-9): Map order = change order, so `current()` does not depend on clock resolution.
// Route under `/viewer/*` so it is covered by the Origin guard in server.ts. No session.
import type { FastifyInstance } from 'fastify';
import { LakarError, SLUG_PATTERN } from '@lakar/schema';
import { z } from 'zod';
import { originOf, type DocChange } from './events.js';
import type { DocStore } from './store.js';

/** Window key without an origin header (CLI, tests): still one entry, no clash with legal origins (pattern `[A-Za-z0-9_-]`). */
const NO_ORIGIN = '#';

/** Focus per window, memory only. The most recently changed entry = current focus. */
export class FocusStore {
  readonly #byOrigin = new Map<string, string>();
  #lastOrigin: string | undefined;

  /**
   * Report from window `origin`: `slug` = document on screen, `null` = none (that window's entry is removed; other windows
   * stay). A report with the same slug still moves the entry to the end: the newly focused window wins.
   */
  set(origin: string | undefined, slug: string | null): void {
    const key = origin ?? NO_ORIGIN;
    this.#byOrigin.delete(key);
    if (slug !== null) this.#byOrigin.set(key, slug);
    if (origin !== undefined) this.#lastOrigin = origin;
  }

  /** Document last focused in any window. */
  current(): string | undefined {
    let last: string | undefined;
    for (const slug of this.#byOrigin.values()) last = slug;
    return last;
  }

  /** Document `slug` is on screen in one of the windows. */
  isOpen(slug: string): boolean {
    for (const s of this.#byOrigin.values()) if (s === slug) return true;
    return false;
  }

  /** Window that reported last (including a `null` report): target of "open tab" requests. */
  lastOrigin(): string | undefined {
    return this.#lastOrigin;
  }

  /** Window `origin` is gone (its stream closed): its entry and last-window status are dropped. */
  drop(origin: string): void {
    this.#byOrigin.delete(origin);
    if (this.#lastOrigin === origin) this.#lastOrigin = undefined;
  }

  get size(): number {
    return this.#byOrigin.size;
  }

  /** File changes from the app: rename → new slug; archive/delete of the active document → entry dropped. */
  onFileChange(c: DocChange): void {
    if (c.kind === 'rename' && c.from && c.slug) {
      for (const [k, s] of this.#byOrigin) if (s === c.from) this.#byOrigin.set(k, c.slug);
    }
    if ((c.kind === 'archive' || c.kind === 'delete') && c.slug && !c.archived) {
      for (const [k, s] of [...this.#byOrigin]) if (s === c.slug) this.#byOrigin.delete(k);
    }
  }
}

const PutBody = z.object({ slug: z.string().nullable() }).strict();
const PUT_HINT = 'send {slug} (the document shown in this window) or {slug:null} (Dashboard)';

export type FocusRoutesOptions = {
  docs: ReadonlyMap<string, unknown>;
  store: DocStore;
  focus: FocusStore;
  /** Joined rooms: a `room-*` slug is a valid document to focus (story 5). */
  rooms?: { has(slug: string): boolean };
};

export function registerFocusRoutes(app: FastifyInstance, { docs, store, focus, rooms }: FocusRoutesOptions): void {
  app.put('/viewer/focus', async (req, reply) => {
    const parsed = PutBody.safeParse(req.body);
    if (!parsed.success) {
      throw new LakarError('SCHEMA_INVALID', parsed.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '), { hint: PUT_HINT });
    }
    const { slug } = parsed.data;
    if (slug !== null) {
      if (!SLUG_PATTERN.test(slug)) {
        throw new LakarError('SCHEMA_INVALID', `invalid slug: ${JSON.stringify(slug)}`, {
          hint: `slug must match the pattern ${SLUG_PATTERN.source} (lowercase letters, digits, hyphens; at most 64)`,
        });
      }
      if (!docs.has(slug) && !rooms?.has(slug) && !(await store.exists(slug))) throw new LakarError('NOT_FOUND', `document ${slug} does not exist`, { hint: 'use a slug from GET /viewer/docs' });
    }
    focus.set(originOf(req.headers), slug);
    return reply.code(200).send({ ok: true, data: { slug, focused: focus.current() ?? null } });
  });
}
