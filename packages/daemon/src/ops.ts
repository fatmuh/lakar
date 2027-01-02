// Viewer ops route (AD-7, AD-8): `POST /viewer/docs/:slug/ops` runs a list of JSON ops (`DocOp`) as one
// core transaction under the document lock. All or nothing: a failed op → rollback, the first op error is returned.
// Success → one rev + one history entry (session and client `lakar-viewer`) + snapshot via `store.commit`, then a
// `change` event of kind `edit` (like a viewer session execute). The response carries `inverse`: ops that, sent to this route,
// undo that commit (viewer undo/redo without restoring a rev). No render/check; icons of touched boards are checked against
// the catalog like `/execute`. Old route and execute sandbox unchanged.
import type { FastifyInstance } from 'fastify';
import { touchedRoots } from '@lakar/check';
import { applyOps, transact, type DocumentLocks } from '@lakar/core';
import { LakarError, OPS_MAX, SLUG_PATTERN, resolveDocument, type DocOp, type LakarDocument } from '@lakar/schema';
import { z } from 'zod';
import { assertIconRefs } from './custom-icons.js';
import { VIEWER_CLIENT, originOf, type ActivityBus } from './events.js';
import type { RoomRegistry } from './rooms.js';
import type { DocStore } from './store.js';
import { ignoredStylesAfter } from './ignored-styles.js';
import { rootIconRefs } from './free-nodes.js';

/** History description when the client sends no `description`. */
export const OPS_DEFAULT_DESCRIPTION = 'Edited in app';
export const OPS_DESCRIPTION_MAX = 200;

const OpsBody = z
  .object({
    ops: z.array(z.unknown()).min(1, 'ops must not be empty').max(OPS_MAX, `at most ${OPS_MAX} ops per request`),
    description: z
      .string()
      .transform((s) => s.trim())
      .pipe(z.string().min(1, 'description must not be empty').max(OPS_DESCRIPTION_MAX, `description must be at most ${OPS_DESCRIPTION_MAX} characters`))
      .optional(),
  })
  .strict();
const OPS_BODY_HINT = `send {ops:[{op:"update", id, patch}, …] (1–${OPS_MAX}), description?} (description 1–${OPS_DESCRIPTION_MAX} characters)`;

export type OpsRoutesOptions = {
  /** Daemon memory copies (AD-1); updated on every commit. */
  docs: Map<string, LakarDocument>;
  store: DocStore;
  docLocks: DocumentLocks;
  /** Activity bus: a commit is emitted as `change` `edit` so other viewer windows reload. */
  activity?: ActivityBus;
  /** Icon catalog: icon names on touched boards must be known (ICON_UNKNOWN), like `/execute`. */
  icons: { canonical(lib: string, icon: string): unknown };
  /** Joined `@lakar/sync` rooms: ops on a room slug are validated then committed through the room client. */
  rooms?: RoomRegistry;
};

export function registerOpsRoutes(app: FastifyInstance, { docs, store, docLocks, activity, icons, rooms }: OpsRoutesOptions): void {
  app.post<{ Params: { slug: string } }>('/viewer/docs/:slug/ops', async (req, reply) => {
    const { slug } = req.params;
    if (!SLUG_PATTERN.test(slug)) {
      throw new LakarError('SCHEMA_INVALID', `invalid slug: ${JSON.stringify(slug)}`, {
        hint: `slug must match the pattern ${SLUG_PATTERN.source} (lowercase letters, digits, hyphens; at most 64)`,
      });
    }
    const parsed = OpsBody.safeParse(req.body);
    if (!parsed.success) {
      throw new LakarError('SCHEMA_INVALID', parsed.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '), { hint: OPS_BODY_HINT });
    }
    const { ops, description = OPS_DEFAULT_DESCRIPTION } = parsed.data;
    // Room slug: validate ops on the replica (a rollback sends nothing), icon gate, then commit to the
    // room sequencer. The `change` edit event is emitted by RoomRegistry through the `onDoc` hook when the ack is applied
    // to the replica — do not emit twice here (rev and touched boards are already covered there).
    const room = rooms?.get(slug);
    if (room) {
      const base = room.client.doc();
      const preview = await transact(base, { sessionId: VIEWER_CLIENT, description }, (tx) => applyOps(tx, ops));
      const after = resolveDocument(preview.doc);
      const boards = touchedRoots(resolveDocument(base), after);
      for (const id of boards) assertIconRefs(icons, after, rootIconRefs(after, id));
      const r = await room.client.commitOps(ops as DocOp[], description);
      const ignoredStyles = ignoredStylesAfter(r.doc, preview.updates, preview.value.refs, r.refs);
      return reply.code(200).send({ ok: true, data: { slug, rev: r.doc.rev, created: r.created, inverse: r.inverse, refs: r.refs, ...(ignoredStyles.length ? { ignoredStyles } : {}) } });
    }
    const data = await docLocks.run(slug, async () => {
      // Document not loaded yet (nobody has opened it): load from disk like open_doc.
      const current = docs.get(slug) ?? (await store.read(slug));
      if (!current) throw new LakarError('NOT_FOUND', `document ${slug} does not exist`, { hint: 'use a slug from GET /viewer/docs' });
      const committed = await transact(current, { sessionId: VIEWER_CLIENT, description }, (tx) => applyOps(tx, ops));
      // Every successful op is counted, so a non-empty ops list always produces an entry.
      const entry = committed.entry!;
      const after = resolveDocument(committed.doc);
      const boards = touchedRoots(resolveDocument(current), after);
      for (const id of boards) assertIconRefs(icons, after, rootIconRefs(after, id));
      await store.commit(slug, committed.doc, { ...entry, client: VIEWER_CLIENT });
      docs.set(slug, committed.doc);
      const ignoredStyles = ignoredStylesAfter(committed.doc, committed.updates);
      return { slug, rev: committed.doc.rev, created: committed.created, inverse: committed.inverse, refs: committed.value.refs, boards, ...(ignoredStyles.length ? { ignoredStyles } : {}) };
    });
    const { boards, ...out } = data;
    const origin = originOf(req.headers);
    activity?.change({ kind: 'edit', slug, rev: out.rev, boards, ...(origin ? { origin } : {}) });
    return reply.code(200).send({ ok: true, data: out });
  });
}
