// Tulis op core milik agen pada dokumen aktif sesinya (lokal atau room), dengan undo agen dan riwayat. Dipakai route
// sesi yang op-nya dibangun dari dokumen terkini: prototype kode dan ikon dokumen.
import { applyOps, transact, type DocumentLocks } from '@lakar/core';
import { LakarError, type DocOp, type LakarDocument } from '@lakar/schema';
import type { AgentSteps } from './agent-undo.js';
import type { DocCommitOutcome } from './doc-transport.js';
import { NO_ACTIVE_DOC_HINT, authorOf, type Session, type Sessions } from './sessions.js';
import type { DocStore } from './store.js';

/** Pembangun op; room memanggilnya ulang pada replika segar, jadi harus murni. */
export type AgentBuild = (doc: LakarDocument) => { ops: DocOp[]; description: string };

export type AgentCommitOptions = {
  docs: Map<string, LakarDocument>;
  store: DocStore;
  docLocks: DocumentLocks;
  sessions: Sessions;
  agentSteps?: AgentSteps;
  rooms?: { doc(slug: string): LakarDocument | undefined; get(slug: string): { client: { commit(build: AgentBuild): Promise<DocCommitOutcome> } } | undefined };
};

export function agentCommitter({ docs, store, docLocks, sessions, agentSteps, rooms }: AgentCommitOptions) {
  const noDoc = () => new LakarError('NO_ACTIVE_DOC', 'sesi ini belum punya dokumen aktif', { hint: NO_ACTIVE_DOC_HINT });
  return {
    active(header: string | string[] | undefined): { session: Session; slug: string } {
      const session = sessions.require(header);
      if (!session.activeSlug) throw noDoc();
      return { session, slug: session.activeSlug };
    },
    async read(slug: string): Promise<LakarDocument> {
      const doc = rooms?.doc(slug) ?? docs.get(slug) ?? (await store.read(slug));
      if (!doc) throw noDoc();
      return doc;
    },
    async commit(slug: string, session: Session, build: AgentBuild): Promise<LakarDocument> {
      const room = rooms?.get(slug);
      if (room) return (await room.client.commit(build)).doc;
      return docLocks.run(slug, async () => {
        const current = docs.get(slug) ?? (await store.read(slug));
        if (!current) throw noDoc();
        const built = build(current);
        const done = await transact(current, { sessionId: session.id, description: built.description }, (tx) => applyOps(tx, built.ops));
        // Op yang tidak mengubah apa pun tidak menghasilkan entri riwayat.
        if (!done.entry) return current;
        await store.commit(slug, done.doc, { ...done.entry, ...authorOf(session) });
        docs.set(slug, done.doc);
        agentSteps?.onAgentWrite(session, done.doc.id, current.rev, done.doc.rev, done.inverse, built.description);
        return done.doc;
      });
    },
  };
}
