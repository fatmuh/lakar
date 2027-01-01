// Shared types of the `write_html` importer: agent source HTML → Lakar node forest + structured dropped report.
// Unlike HTML paste: the input here is written HTML/CSS (inline style), not Chromium computed style.
import type { TokenDef } from '@lakar/schema';

/** Imported node (`NodeInput` + `children`), same as the paste importer. */
export type ImportedNode = { type: string; name: string; children?: ImportedNode[] } & Record<string, unknown>;

export type WriteDropKind = 'element' | 'attribute' | 'request' | 'property' | 'value' | 'font' | 'transform' | 'layout';

/** One declaration/tag/attribute that was not mapped. `path` = source element path, 1-based per tag. */
export type WriteDropped = {
  kind: WriteDropKind;
  name: string;
  value?: string;
  path?: string;
  reason: string;
};

export type WriteReport = {
  kind: 'write-html';
  layers: number;
  autoLayout: number;
  texts: number;
  images: number;
  vectors: number;
  clones: number;
  dropped: WriteDropped[];
};

export type PendingAsset = { sha: string; bytes: Buffer };

/** One translated root/child: a new node, or a clone element that becomes a duplicate op. */
export type WriteNode =
  | { kind: 'node'; node: ImportedNode; children: WriteNode[]; sourcePath: string }
  | { kind: 'clone'; sourceId: string; patch: Record<string, unknown>; sourcePath: string };

export type WriteHtmlImport = {
  roots: WriteNode[];
  report: WriteReport;
  assets: PendingAsset[];
};

/** Document tokens for `var(--…)` resolution. */
export type TokenMap = Record<string, TokenDef | undefined>;

/** Registered families (daemon font registry). */
export type FontLookup = (family: string) => { family: string; weights: readonly number[]; styles: readonly string[] } | undefined;

export class WriteHtmlError extends Error {}

/** Report accumulator; every entry is a real occurrence (not aggregated). */
export class Report {
  readonly dropped: WriteDropped[] = [];
  layers = 0;
  autoLayout = 0;
  texts = 0;
  images = 0;
  vectors = 0;
  clones = 0;

  drop(kind: WriteDropKind, name: string, reason: string, opts: { value?: string; path?: string } = {}): void {
    this.dropped.push({ kind, name, reason, ...(opts.value !== undefined ? { value: opts.value } : {}), ...(opts.path !== undefined ? { path: opts.path } : {}) });
  }

  finish(): WriteReport {
    return {
      kind: 'write-html',
      layers: this.layers,
      autoLayout: this.autoLayout,
      texts: this.texts,
      images: this.images,
      vectors: this.vectors,
      clones: this.clones,
      dropped: this.dropped,
    };
  }
}
