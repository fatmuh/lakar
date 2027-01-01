// Agent undo/redo (spec-agent-undo): MCP tools `undo`/`redo` revert or repeat the agent session's own steps,
// never steps of the user or another session. One step = one execute/paste commit of the session. Mechanism: the commit's
// inverse ops (AD-8, `CommitResult.inverse`) are kept per session per document, then run as a new commit through a
// core transaction, like viewer undo. Simple staleness gate: the document rev must equal the last rev written by
// this session (`head`); any later rev (user, another agent, restore) → rejected, the agent fixes forward through
// execute. The stack lives in memory only (like sessions): lost when the daemon restarts.
//
// New routes (AD-4, under `/viewer/*`): `POST /viewer/undo` and `POST /viewer/redo` with the session header, body
// `{steps?}`. Activity events (`undo`/`redo`) are emitted by the `TOOL_ROUTES` hook, so the viewer reloads as for execute.
import type { FastifyInstance } from 'fastify';
import { touchedRoots } from '@lakar/check';
import { assertIconRefs } from './custom-icons.js';
import { rootIconRefs } from './free-nodes.js';
import { applyOps, transact, type DocumentLocks } from '@lakar/core';
import { LakarError, SESSION_HEADER, resolveDocument, type DocOp, type HistoryEntry, type LakarDocument } from '@lakar/schema';
import { z } from 'zod';
import { VIEWER_CLIENT, agentOf } from './events.js';
import { roomCall, type RoomRegistry } from './rooms.js';
import { NO_ACTIVE_DOC_HINT, authorOf, noteWrite, type Session, type Sessions } from './sessions.js';
import type { DocStore } from './store.js';

/** Number of steps remembered per session per document (oldest dropped). */
export const AGENT_UNDO_MAX = 50;

export type UndoDir = 'undo' | 'redo';
/** Kinds of agent writes for `onAgentWrite`: a new step (execute, paste, later fix_check) or an undo/redo commit. */
export type AgentWriteKind = 'step' | UndoDir;

/** One stack step: the ops run when this step is taken, and the history label of the original step. */
type Step = { ops: DocOp[]; description: string };
/** One session's stack on one document. `head` = last rev this session wrote to that document. */
type DocSteps = { head: number; undo: Step[]; redo: Step[] };

/**
 * Agent undo/redo stacks per session (WeakMap: lives as long as the session object) per document id (survives slug rename). Invariant:
 * each stack forms a contiguous rev chain ending at `head`, so undo only has to check
 * `doc.rev === head`.
 */
export class AgentSteps {
  readonly #by = new WeakMap<Session, Map<string, DocSteps>>();

  /** The session's stack on document `docId`, if any. */
  of(session: Session, docId: string): DocSteps | undefined {
    return this.#by.get(session)?.get(docId);
  }

  /**
   * Single agent write hook (spec-agent-visual-diff X1). Every commit on behalf of an agent session calls it: execute,
   * agent paste, agent undo/redo, and later `fix_check` (#33). Two trackers are kept in step in one place:
   * - the `visual_diff` baseline (`session.bases`): `baseRev` = rev before this write, for all kinds;
   * - the undo stack: only `kind:'step'` (the undo/redo routes manage their own stack per commit).
   * `inverse` = the commit's inverse ops (empty for undo/redo), `label` = the step's history label.
   */
  onAgentWrite(session: Session, docId: string, baseRev: number, rev: number, inverse: DocOp[], label: string, kind: AgentWriteKind = 'step'): void {
    noteWrite(session, docId, baseRev);
    if (kind === 'step') this.#record(session, docId, baseRev, rev, inverse, label);
  }

  /** Drop the session's stack on document `docId` (the chain cannot be restored any more). */
  drop(session: Session, docId: string): void {
    this.#by.get(session)?.delete(docId);
  }

  /**
   * Record a new step commit of the session from `baseRev` to `rev`. Redo is always emptied. Another rev between the previous
   * step and this one (`baseRev !== head`) → chain broken: the old stack is dropped entirely (old steps cannot
   * be undone without also reverting someone else's changes). Empty inverse (commit with no effect) does not become
   * a step, but `head` still moves forward.
   */
  #record(session: Session, docId: string, baseRev: number, rev: number, inverse: DocOp[], description: string): void {
    let perDoc = this.#by.get(session);
    if (!perDoc) this.#by.set(session, (perDoc = new Map()));
    const prev = perDoc.get(docId);
    if (prev && prev.head !== baseRev) perDoc.delete(docId);
    const undo = perDoc.get(docId)?.undo ?? [];
    if (inverse.length) undo.push({ ops: inverse, description });
    if (undo.length > AGENT_UNDO_MAX) undo.splice(0, undo.length - AGENT_UNDO_MAX);
    perDoc.set(docId, { head: rev, undo, redo: [] });
  }
}

export const StepsBody = z.object({ steps: z.number().int().min(1).max(AGENT_UNDO_MAX).optional() }).strict().optional();
export const BODY_HINT = `send {steps?} (integer 1–${AGENT_UNDO_MAX}, default 1)`;

export const FIX_FORWARD = 'use inspect/list_boards to see the current state, then fix forward with execute';

/** Who wrote the first rev after `head` (for the rejection message); unreadable history → generic. */
export async function laterAuthor(store: DocStore, slug: string, head: number): Promise<{ who: string; entry?: HistoryEntry }> {
  let entries: HistoryEntry[] = [];
  try {
    entries = await store.readHistory(slug);
  } catch {
    entries = [];
  }
  const entry = entries.find((e) => e.rev > head);
  if (!entry) return { who: 'another change' };
  if (entry.client === VIEWER_CLIENT || entry.sessionId === VIEWER_CLIENT) return { who: 'the user (Lakar app)', entry };
  return { who: `another agent (${entry.agent ?? entry.client ?? 'another session'})`, entry };
}

export type AgentUndoRoutesOptions = {
  docs: Map<string, LakarDocument>;
  store: DocStore;
  docLocks: DocumentLocks;
  sessions: Sessions;
  steps: AgentSteps;
  /** Icon catalog: touched boards are checked like the ops route (ICON_UNKNOWN). */
  icons: { canonical(lib: string, icon: string): unknown };
  /** Joined `@lakar/sync` rooms: undo/redo is delegated to the room DocTransport. */
  rooms?: RoomRegistry;
};

export function registerAgentUndoRoutes(app: FastifyInstance, { docs, store, docLocks, sessions, steps, icons, rooms }: AgentUndoRoutesOptions): void {
  for (const dir of ['undo', 'redo'] as const) {
    const other: UndoDir = dir === 'undo' ? 'redo' : 'undo';
    const Verb = dir === 'undo' ? 'Undo' : 'Redo';
    app.post(`/viewer/${dir}`, async (req, reply) => {
      const session = sessions.require(req.headers[SESSION_HEADER]);
      const parsed = StepsBody.safeParse(req.body ?? undefined);
      if (!parsed.success) {
        throw new LakarError('SCHEMA_INVALID', parsed.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '), { hint: BODY_HINT });
      }
      const n = parsed.data?.steps ?? 1;
      const slug = session.activeSlug;
      if (!slug) throw new LakarError('NO_ACTIVE_DOC', 'this session has no active document yet', { hint: NO_ACTIVE_DOC_HINT });
      const room = rooms?.get(slug);
      if (room) {
        // Room undo/redo is run by the sequencer (DocTransport /undo|/redo); the local undo stack is not used.
        return roomCall(room, `/${dir}`, { ...(parsed.data?.steps !== undefined ? { steps: n } : {}) }, reply, agentOf(req.headers));
      }
      const data = await docLocks.run(slug, async () => {
        const current = docs.get(slug) ?? (await store.read(slug));
        if (!current) throw new LakarError('NO_ACTIVE_DOC', `document ${slug} no longer exists`, { hint: NO_ACTIVE_DOC_HINT });
        const ds = steps.of(session, current.id);
        const stack = ds?.[dir] ?? [];
        if (!ds || stack.length === 0) {
          throw new LakarError('NOT_FOUND', `no step of this session to ${dir} in document ${slug}`, {
            hint:
              dir === 'undo'
                ? `undo only covers this session's execute/paste on the active document since the daemon started (not steps by the user or other agents); ${FIX_FORWARD}`
                : 'redo only repeats steps this session just undid; a new execute/paste empties redo',
          });
        }
        if (current.rev !== ds.head) {
          const { who, entry } = await laterAuthor(store, slug, ds.head);
          const what = entry ? ` (rev ${entry.rev}, "${entry.description}")` : '';
          // Chain permanently broken: drop the stack so the next call honestly says NOT_FOUND (review 31-1).
          steps.drop(session, current.id);
          throw new LakarError('CONFLICT', `${dir} rejected: ${who} edited document ${slug} after this session's last step${what}; the document is now at rev ${current.rev}`, {
            hint: `an agent never undoes edits by the user or another session; ${FIX_FORWARD}`,
          });
        }
        if (n > stack.length) {
          throw new LakarError('NOT_FOUND', `only ${stack.length} ${dir} steps available, ${n} requested`, { hint: `${dir} {steps:${stack.length}} or fewer` });
        }
        const done: { description: string; rev: number }[] = [];
        const boards = new Set<string>();
        let doc = current;
        // One commit per step (one rev, one history entry), all under one document lock. The whole call
        // (even if it fails halfway) is recorded once through the agent write hook: visual_diff base = rev before this undo/redo.
        try {
          for (let i = 0; i < n; i++) {
            const step = stack[stack.length - 1]!;
            const committed = await transact(doc, { sessionId: session.id, description: `${Verb}: ${step.description}` }, (tx) => applyOps(tx, step.ops));
            if (committed.entry === null) throw new Error(`${dir}: the step op had no effect`);
            const before = resolveDocument(doc);
            const after = resolveDocument(committed.doc);
            const touched = touchedRoots(before, after);
            for (const id of touched) assertIconRefs(icons, after, rootIconRefs(after, id));
            await store.commit(slug, committed.doc, { ...committed.entry, ...authorOf(session) });
            docs.set(slug, committed.doc);
            // The stack is updated per commit: a failure at a later step does not desynchronize the chain.
            stack.pop();
            ds[other].push({ ops: committed.inverse, description: step.description });
            ds.head = committed.doc.rev;
            for (const b of touched) boards.add(b);
            done.push({ description: step.description, rev: committed.doc.rev });
            doc = committed.doc;
          }
        } finally {
          if (doc.rev !== current.rev) steps.onAgentWrite(session, current.id, current.rev, doc.rev, [], Verb, dir);
        }
        return {
          docId: doc.id,
          slug,
          rev: doc.rev,
          [dir === 'undo' ? 'undone' : 'redone']: done,
          boards: [...boards],
          available: { undo: ds.undo.length, redo: ds.redo.length },
          target: { slug, name: slug, boardIds: doc.pages.flatMap((p) => p.children.filter((b) => b.type === 'board').map((b) => b.id)) },
        };
      });
      return reply.code(200).send({ ok: true, data });
    });
  }
}
