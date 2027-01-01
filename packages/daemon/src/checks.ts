// Latest check results per document (app 11): the Checks column in the Dashboard List view without running a new
// check. Filled from checks that already ran (execute: touched boards; layout_check). Memory only, lost on restart.
import type { LakarDocument } from '@lakar/schema';

export type CheckCounts = { error: number; warning: number };

type Entry = { rev: number; boards: Map<string, CheckCounts> };

export class CheckLedger {
  /** Keyed by document id (survives slug rename). */
  readonly #docs = new Map<string, Entry>();

  /**
   * Record the check results of `boards` at rev `rev`. Results of other boards are reused only when the previous record is at
   * `baseRev` (the rev before the change): otherwise there is an unchecked revision in between, so the record starts over.
   */
  record(docId: string, baseRev: number, rev: number, boards: readonly { id: string; summary: CheckCounts }[]): void {
    const prev = this.#docs.get(docId);
    const map = prev && prev.rev === baseRev ? new Map(prev.boards) : new Map<string, CheckCounts>();
    for (const b of boards) map.set(b.id, { error: b.summary.error, warning: b.summary.warning });
    this.#docs.set(docId, { rev, boards: map });
  }

  /** Finding count of the document, only when the record is at the document rev and covers every board. */
  forDoc(doc: Pick<LakarDocument, 'id' | 'rev'>, boardIds: readonly string[]): CheckCounts | undefined {
    const e = this.#docs.get(doc.id);
    if (!e || e.rev !== doc.rev || boardIds.length === 0) return undefined;
    const out: CheckCounts = { error: 0, warning: 0 };
    for (const id of boardIds) {
      const c = e.boards.get(id);
      if (!c) return undefined;
      out.error += c.error;
      out.warning += c.warning;
    }
    return out;
  }
}
