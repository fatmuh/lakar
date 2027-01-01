// Tipe bersama importer `write_html`: HTML sumber agen → forest node Lakar + laporan dropped terstruktur.
// Berbeda dari paste HTML: input di sini adalah HTML/CSS tertulis (inline style), bukan computed style Chromium.
import type { TokenDef } from '@lakar/schema';

/** Node hasil impor (`NodeInput` + `children`), sama seperti importer paste. */
export type ImportedNode = { type: string; name: string; children?: ImportedNode[] } & Record<string, unknown>;

export type WriteDropKind = 'element' | 'attribute' | 'request' | 'property' | 'value' | 'font' | 'transform' | 'layout';

/** Satu deklarasi/tag/atribut yang tidak terpetakan. `path` = jalur elemen sumber 1-based per tag. */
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

/** Satu root/anak hasil terjemahan: node baru, atau elemen clone yang menjadi op duplicate. */
export type WriteNode =
  | { kind: 'node'; node: ImportedNode; children: WriteNode[]; sourcePath: string }
  | { kind: 'clone'; sourceId: string; patch: Record<string, unknown>; sourcePath: string };

export type WriteHtmlImport = {
  roots: WriteNode[];
  report: WriteReport;
  assets: PendingAsset[];
};

/** Token dokumen untuk resolusi `var(--…)`. */
export type TokenMap = Record<string, TokenDef | undefined>;

/** Famili terdaftar (registry font daemon). */
export type FontLookup = (family: string) => { family: string; weights: readonly number[]; styles: readonly string[] } | undefined;

export class WriteHtmlError extends Error {}

/** Akumulator laporan; setiap entri adalah kejadian nyata (tidak diagregasi). */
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
