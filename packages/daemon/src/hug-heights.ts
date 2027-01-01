// Measured height of `height:'hug'` boards (spec-board-hug-height). A hug board height is not stored in the document; it is
// a render result. This record keeps the last size per (document, rev) so render-free paths (exec `place`,
// `measuredHeight`, `list_boards`, export response sizes) use the same number as the render. Memory only.
import { glyphScan } from '@lakar/check';
import type { BoardMeasure, RenderPort } from '@lakar/ports';
import { isHugBoard, pageBoards, type ResolvedDocument } from '@lakar/schema';

type Entry = { rev: number; heights: Map<string, number> };

/** Hug boards of the document (all pages). */
export function hugBoardIds(doc: Pick<ResolvedDocument, 'pages'>): string[] {
  return doc.pages.flatMap((p) => pageBoards(p).filter((b) => isHugBoard(b)).map((b) => b.id));
}

export class HugHeights {
  /** Keyed by document id (survives slug rename). */
  readonly #docs = new Map<string, Entry>();

  /**
   * Record `measures` sizes (only hug boards in `doc`) at rev `doc.rev`. Sizes of other boards from `baseRev` are reused
   * only when the previous record is at `baseRev` (untouched boards do not change height).
   */
  record(doc: Pick<ResolvedDocument, 'id' | 'rev' | 'pages'>, measures: ReadonlyMap<string, Pick<BoardMeasure, 'height'>>, baseRev = doc.rev): void {
    const hug = new Set(hugBoardIds(doc));
    const prev = this.#docs.get(doc.id);
    const heights = new Map<string, number>();
    if (prev && (prev.rev === baseRev || prev.rev === doc.rev)) for (const [id, h] of prev.heights) if (hug.has(id)) heights.set(id, h);
    for (const [id, m] of measures) if (hug.has(id)) heights.set(id, m.height);
    this.#docs.set(doc.id, { rev: doc.rev, heights });
  }

  /** Recorded heights for rev `doc.rev` (empty when the record is from another rev). */
  known(doc: Pick<ResolvedDocument, 'id' | 'rev'>): Map<string, number> {
    const e = this.#docs.get(doc.id);
    return e && e.rev === doc.rev ? new Map(e.heights) : new Map();
  }

  /**
   * Heights of all hug boards of `doc` at its rev: unrecorded ones are measured (parallel render). Boards that fail to render
   * (font/icon/asset) are skipped: the caller treats them as not measured yet, not as an error.
   */
  async ensure(render: RenderPort<ResolvedDocument>, doc: ResolvedDocument): Promise<Map<string, number>> {
    const have = this.known(doc);
    const missing = hugBoardIds(doc).filter((id) => !have.has(id));
    if (!missing.length) return have;
    const settled = await Promise.allSettled(
      missing.map((id) => {
        const board = doc.pages.flatMap((p) => pageBoards(p)).find((b) => b.id === id)!;
        return render.measure(doc, id, { allowGlyphs: glyphScan(board).allowGlyphs });
      }),
    );
    const measured = new Map<string, Pick<BoardMeasure, 'height'>>();
    settled.forEach((r, i) => r.status === 'fulfilled' && measured.set(missing[i]!, r.value));
    this.record(doc, measured);
    return this.known(doc);
  }

  /** Height of board `b` for responses: numbers as is; hug = measured (not measured → undefined). */
  static heightOf(b: { id: string; height: number | 'hug' }, heights: ReadonlyMap<string, number>): number | undefined {
    return typeof b.height === 'number' ? b.height : heights.get(b.id);
  }
}
