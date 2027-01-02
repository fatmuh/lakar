// Ephemeral selection (AD-9, agent-on-canvas epic story 2). The viewer sends the canvas selection with
// `PUT /viewer/docs/:slug/selection`; the daemon keeps it only in memory per document (not in the file, history, or
// rev) and broadcasts changes as a `selection` event on `/viewer/events`. Agents read it through the MCP tool
// `get_selection` → `POST /viewer/selection` (session): address + node summary (type, name, board, measured bounds).
// Routes under `/viewer/*` so the server.ts Origin guard applies. Old routes unchanged (AD-4).
import type { FastifyInstance } from 'fastify';
import { glyphScan } from '@lakar/check';
import type { RenderPort } from '@lakar/ports';
import {
  LakarError,
  NODE_ADDRESS_PATTERN,
  SELECTION_MAX,
  SESSION_HEADER,
  SLUG_PATTERN,
  errorMessage,
  findRoot,
  resolveDocument,
  type LakarDocument,
  type ResolvedDocument,
} from '@lakar/schema';
import { z } from 'zod';
import { originOf, type ActivityBus, type DocChange } from './events.js';
import { boundsMap, locateNode, type BoundsTuple } from './inspect.js';
import type { FocusStore } from './focus.js';
import type { Sessions } from './sessions.js';
import type { DocStore } from './store.js';
import { peekDocument } from './viewer.js';
import { boardLike } from './free-nodes.js';

export type SelectionEntry = { addresses: string[]; origin?: string; updatedAt: string };

/** Unique addresses keeping first-appearance order. */
export const dedupeAddresses = (addresses: readonly string[]): string[] => [...new Set(addresses)];

const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * Last selection per slug, in memory only. Empty selection = entry deleted. Map order = change order
 * (a changed entry moves to the end), so `latest()` does not depend on clock resolution.
 */
export class SelectionStore {
  readonly #bySlug = new Map<string, SelectionEntry>();
  readonly #now: () => number;
  constructor(now: () => number = Date.now) {
    this.#now = now;
  }
  /**
   * Save the selection; `changed` = content differs from before (events only for changes). Same content → the old entry
   * stays (time and owner unchanged). Empty from another window (origin differs from the selection owner) does not
   * erase the owner window's selection: a closing window does not wipe the selection of another window still showing.
   */
  set(slug: string, addresses: readonly string[], origin?: string): { entry: SelectionEntry; changed: boolean } {
    const list = dedupeAddresses(addresses);
    const prev = this.#bySlug.get(slug);
    if (prev && sameList(prev.addresses, list)) return { entry: prev, changed: false };
    if (prev && !list.length && origin && prev.origin && prev.origin !== origin) return { entry: prev, changed: false };
    if (!prev && !list.length) return { entry: { addresses: [], updatedAt: new Date(this.#now()).toISOString() }, changed: false };
    const entry: SelectionEntry = { addresses: list, ...(origin ? { origin } : {}), updatedAt: new Date(this.#now()).toISOString() };
    this.#bySlug.delete(slug);
    if (list.length) this.#bySlug.set(slug, entry);
    return { entry, changed: true };
  }
  get(slug: string): SelectionEntry | undefined {
    return this.#bySlug.get(slug);
  }
  clear(slug: string): void {
    this.#bySlug.delete(slug);
  }
  /** Slug with the most recently changed selection. */
  latest(): string | undefined {
    let last: string | undefined;
    for (const slug of this.#bySlug.keys()) last = slug;
    return last;
  }
  get size(): number {
    return this.#bySlug.size;
  }
  /**
   * File change from the app: the selection of a renamed (old slug), archived, or deleted slug is dropped.
   * `delete` with `archived: true` = an archived copy was deleted; the active document of the same slug is untouched.
   */
  onFileChange(c: DocChange): void {
    if (c.kind === 'rename' && c.from) this.clear(c.from);
    if ((c.kind === 'archive' || c.kind === 'delete') && c.slug && !c.archived) this.clear(c.slug);
  }
}

export type SelectedNode = { address: string; id: string; type: string; name: string; boardId: string; bounds?: BoundsTuple };
export type Unmeasured = { boardId: string; code: string; message: string };
export type SelectionSummary = { nodes: SelectedNode[]; missing: string[] };

type AnyNode = { id: string; name: string; type?: string; children?: readonly AnyNode[] };

/**
 * Pure summary: addresses found in the stored document → nodes (type, name, board, bounds from `measured`
 * per board if any); the rest (deleted nodes) → `missing`. Composite addresses (`/`) are looked up in `expanded`
 * (resolved/expanded document, spec-perceptual-parity) so deep selections inside instances are no longer
 * reported missing; type/name of composite nodes come from the expanded copy.
 */
export function summarizeSelection(
  doc: { pages: readonly { id: string; name: string; children: readonly AnyNode[] }[] },
  addresses: readonly string[],
  measured: ReadonlyMap<string, ReadonlyMap<string, BoundsTuple>> = new Map(),
  expanded?: { pages: readonly { id: string; name: string; children: readonly AnyNode[] }[] },
): SelectionSummary {
  const nodes: SelectedNode[] = [];
  const missing: string[] = [];
  for (const address of addresses) {
    const hit = address.includes('/') ? (expanded ? locateNode(expanded, address) : undefined) : locateNode(doc, address);
    if (!hit) {
      missing.push(address);
      continue;
    }
    const bounds = measured.get(hit.board.id)?.get(hit.node.id);
    const type = (hit.node as AnyNode).type;
    nodes.push({ address, id: hit.node.id, type: typeof type === 'string' ? type : 'board', name: hit.node.name, boardId: hit.board.id, ...(bounds ? { bounds } : {}) });
  }
  return { nodes, missing };
}

const PutBody = z
  .object({
    addresses: z
      .array(z.string().regex(NODE_ADDRESS_PATTERN, 'a node address must be an 8-character [A-Za-z0-9] ID or a composite id/id address'))
      .max(SELECTION_MAX, `at most ${SELECTION_MAX} addresses`),
  })
  .strict();
const PUT_HINT = `send {addresses:[id, …]} (0–${SELECTION_MAX} addresses; [] clears the selection)`;
const ReadBody = z.object({ slug: z.string().optional() }).strict().optional();
const READ_HINT = "send {slug?} (empty = the session's active document, the document open in the viewer, or the document with the last selection)";
const SetBody = z
  .object({
    addresses: z
      .array(z.string().regex(NODE_ADDRESS_PATTERN, 'a node address must be an 8-character [A-Za-z0-9] ID or a composite id/id address'))
      .max(SELECTION_MAX, `at most ${SELECTION_MAX} addresses`),
    slug: z.string().optional(),
  })
  .strict();
const SET_HINT = `send {addresses:[id, …], slug?} (0–${SELECTION_MAX} addresses; [] clears; slug defaults to the session's active document)`;

export type SelectionRoutesOptions = {
  docs: Map<string, LakarDocument>;
  store: DocStore;
  sessions: Sessions;
  selections: SelectionStore;
  /** Document focused by the viewer: fallback before the last selection for sessions without an active document. */
  focus?: FocusStore;
  activity?: ActivityBus;
  render: RenderPort<ResolvedDocument>;
  /** Board icons unknown to the catalog → ICON_UNKNOWN (like inspect) before render. */
  assertIcons: (doc: ResolvedDocument, board: ResolvedDocument['pages'][number]['children'][number]) => void;
  /** Joined `@lakar/sync` rooms: a room slug reads the replica. */
  rooms?: { doc(slug: string): LakarDocument | undefined };
};

const zodMessage = (e: z.ZodError) => e.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; ');

export function registerSelectionRoutes(app: FastifyInstance, { docs, store, sessions, selections, focus, activity, render, assertIcons, rooms }: SelectionRoutesOptions): void {
  const checkSlug = (slug: string) => {
    if (!SLUG_PATTERN.test(slug)) {
      throw new LakarError('SCHEMA_INVALID', `invalid slug: ${JSON.stringify(slug)}`, {
        hint: `slug must match the pattern ${SLUG_PATTERN.source} (lowercase letters, digits, hyphens; at most 64)`,
      });
    }
  };
  /**
   * Latest document: the daemon memory copy, or from disk if not loaded. `peekDocument` has no side effects
   * (no lock, so it must not write back migrations/history like `DocStore.read`) and is not cached.
   */
  const loadDoc = async (slug: string): Promise<LakarDocument> => {
    const doc = docs.get(slug) ?? rooms?.doc(slug) ?? (await peekDocument(store, slug));
    if (!doc) throw new LakarError('NOT_FOUND', `document ${slug} does not exist`, { hint: 'use a slug from GET /viewer/docs' });
    return doc;
  };

  app.put<{ Params: { slug: string } }>('/viewer/docs/:slug/selection', async (req, reply) => {
    const { slug } = req.params;
    checkSlug(slug);
    const parsed = PutBody.safeParse(req.body);
    if (!parsed.success) throw new LakarError('SCHEMA_INVALID', zodMessage(parsed.error), { hint: PUT_HINT });
    const doc = await loadDoc(slug);
    const origin = originOf(req.headers);
    const { entry, changed } = selections.set(slug, parsed.data.addresses, origin);
    if (changed) activity?.selection({ slug, addresses: entry.addresses, rev: doc.rev, ...(origin ? { origin } : {}) });
    return reply.code(200).send({ ok: true, data: { slug, rev: doc.rev, addresses: entry.addresses } });
  });

  app.get<{ Params: { slug: string } }>('/viewer/docs/:slug/selection', async (req, reply) => {
    const { slug } = req.params;
    checkSlug(slug);
    const doc = await loadDoc(slug);
    const e = selections.get(slug);
    return reply.code(200).send({ ok: true, data: { slug, rev: doc.rev, addresses: e?.addresses ?? [], ...(e ? { updatedAt: e.updatedAt } : {}) } });
  });

  // MCP tool get_selection (session).
  app.post('/viewer/selection', async (req, reply) => {
    const session = sessions.require(req.headers[SESSION_HEADER]);
    const parsed = ReadBody.safeParse(req.body ?? undefined);
    if (!parsed.success) throw new LakarError('SCHEMA_INVALID', zodMessage(parsed.error), { hint: READ_HINT });
    const slug = parsed.data?.slug ?? session.activeSlug ?? focus?.current() ?? selections.latest();
    if (!slug) {
      throw new LakarError('NO_ACTIVE_DOC', 'this session has no active document, no document is open in the viewer, and there is no selection yet', {
        hint: 'ask the user to open a document or select a node in the Lakar app, or call open_doc {} then get_selection again',
      });
    }
    checkSlug(slug);
    const stored = await loadDoc(slug);
    const e = selections.get(slug);
    const addresses = e?.addresses ?? [];
    // Resolved document for composite addresses of instance content (spec-perceptual-parity F3): deep selections are valid.
    const resolved = addresses.some((a) => a.includes('/')) ? resolveDocument(stored) : undefined;
    const first = summarizeSelection(stored, addresses, new Map(), resolved);
    const measured = new Map<string, Map<string, BoundsTuple>>();
    const unmeasured: Unmeasured[] = [];
    if (first.nodes.length) {
      const forMeasure = resolved ?? resolveDocument(stored);
      for (const boardId of new Set(first.nodes.map((n) => n.boardId))) {
        const root = findRoot(forMeasure, boardId)?.root;
        if (!root) continue;
        try {
          assertIcons(forMeasure, root);
          const m = await render.measure(forMeasure, boardId, { allowGlyphs: glyphScan(boardLike(root)).allowGlyphs });
          measured.set(boardId, boundsMap(boardId, m));
        } catch (err) {
          const code = err instanceof LakarError ? err.code : 'EXEC_ERROR';
          unmeasured.push({ boardId, code, message: errorMessage(err) });
        }
      }
    }
    const { nodes, missing } = summarizeSelection(stored, addresses, measured, resolved);
    return reply.code(200).send({
      ok: true,
      data: {
        slug,
        rev: stored.rev,
        addresses,
        nodes,
        ...(missing.length ? { missing } : {}),
        ...(unmeasured.length ? { unmeasured } : {}),
        ...(e ? { updatedAt: e.updatedAt } : {}),
      },
    });
  });

  // MCP tool set_selection (session, spec-mcp-set-selection): the agent sets the canvas selection — the user sees
  // newly created/changed nodes highlighted in the viewer right away. Addresses are validated on the resolved document
  // (composite addresses of instance content can be selected). The selection has no origin: the user's windows may clear it.
  app.post('/viewer/selection/set', async (req, reply) => {
    const session = sessions.require(req.headers[SESSION_HEADER]);
    const parsed = SetBody.safeParse(req.body);
    if (!parsed.success) throw new LakarError('SCHEMA_INVALID', zodMessage(parsed.error), { hint: SET_HINT });
    const slug = parsed.data.slug ?? session.activeSlug ?? focus?.current();
    if (!slug) {
      throw new LakarError('NO_ACTIVE_DOC', 'this session has no active document and no document is open in the viewer', {
        hint: 'open_doc {slug} first, or send an explicit slug',
      });
    }
    checkSlug(slug);
    const stored = await loadDoc(slug);
    // Addresses are validated on the resolved document so composite addresses of instance content are recognised too.
    const resolved = resolveDocument(stored);
    const missing = parsed.data.addresses.filter((a) => !locateNode(resolved, a));
    if (missing.length) {
      throw new LakarError('NOT_FOUND', `addresses do not exist in document ${slug}: ${missing.join(', ')}`, {
        hint: 'use ids from execute created[] / list_boards / inspect; reach instance content through <instanceId>/<masterNodeId> addresses',
      });
    }
    const origin = originOf(req.headers);
    const { entry, changed } = selections.set(slug, parsed.data.addresses, origin);
    if (changed) activity?.selection({ slug, addresses: entry.addresses, rev: stored.rev, ...(origin ? { origin } : {}) });
    return reply.code(200).send({ ok: true, data: { slug, rev: stored.rev, addresses: entry.addresses, changed } });
  });
}
