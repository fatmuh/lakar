// Ekspansi breakpoint board (v19, spec-breakpoints): breakpoint bukan duplikasi dokumen, melainkan salinan
// virtual isi base board yang sudah diekspansi instance, digambar pada width board breakpoint sendiri.
// Cascade desktop-first mengikuti media query max-width: breakpoint lebih sempit menang per properti.
import { breakpointIssues, hasBreakpoints } from './breakpoint-issues.js';
import { applyLenient, expandedNodeAt, expandInstances, type ExpandedHit } from './components.js';
import { LakarError } from './errors.js';
import { flattenOverrides, groupOverrides, type OverrideMap } from './override-map.js';
import {
  ExpandedLakarDocument,
  findBoard,
  type BoardNode,
  type ExpandedBoardNode,
  type ExpandedChildNode,
  type ExpandedDocument,
  type LakarDocument as Doc,
  zodToLakarError,
} from './nodes.js';

/** Diagnostik override breakpoint yang basi/tidak sah; render tetap jalan (lenient, sama seperti instance). */
export type BreakpointIssue = {
  boardId: string;
  baseId: string;
  /** Breakpoint sumber override dalam cascade (bisa breakpoint lebih lebar). */
  sourceBoardId: string;
  kind: 'override';
  key: string;
  detail: string;
};

const ISSUES = new WeakMap<object, readonly BreakpointIssue[]>();

/** Diagnostik milik hasil `expandBreakpoints`/`resolveDocument` (kosong untuk objek lain). */
export function breakpointOverrideIssues(doc: object): readonly BreakpointIssue[] {
  return ISSUES.get(doc) ?? [];
}

export function attachBreakpointIssues<T extends object>(doc: T, issues: readonly BreakpointIssue[]): T {
  if (issues.length) ISSUES.set(doc, Object.freeze([...issues]));
  return doc;
}

type Mut = Record<string, unknown> & { id: string; type: string; children?: Mut[] };
type BoardLike = Pick<BoardNode, 'id' | 'width' | 'breakpoint'>;
/** Anak halaman (v20): board, atau node bebas yang dilewati semua fungsi breakpoint. */
type PagesDoc = { pages: readonly { children: readonly { type: string }[] }[] };
const boardsOf = (p: { children: readonly { type: string }[] }): BoardLike[] => p.children.filter((c) => c.type === 'board') as unknown as BoardLike[];

/** Semua breakpoint satu base pada halaman yang sama, urut width menurun (wider lebih dulu). */
export function breakpointChain(doc: PagesDoc, board: BoardLike): BoardLike[] {
  if (!board.breakpoint) return [];
  for (const page of doc.pages) {
    const boards = boardsOf(page);
    if (!boards.some((b) => b.id === board.id)) continue;
    return boards
      .filter((b) => b.breakpoint?.baseId === board.breakpoint!.baseId && b.width >= board.width)
      .sort((a, b) => b.width - a.width);
  }
  return [];
}

/** Daftar breakpoint board dokumen (opsional dibatasi satu base), urut width menurun per halaman. */
export function breakpointBoards(doc: PagesDoc, baseId?: string): BoardLike[] {
  return doc.pages.flatMap((p) => boardsOf(p).filter((b) => b.breakpoint && (baseId === undefined || b.breakpoint.baseId === baseId)).sort((a, b) => b.width - a.width));
}

/**
 * Override cascade efektif untuk board breakpoint: semua breakpoint satu base dengan width >= width target,
 * digabung wider → narrower. Entri belakangan (lebih sempit) menang per `(layer, prop)`.
 */
export function cascadedBreakpointOverrides(doc: PagesDoc, board: BoardLike): OverrideMap {
  const flat = new Map<string, unknown>();
  for (const source of breakpointChain(doc, board)) {
    for (const [key, value] of flattenOverrides(source.breakpoint?.overrides as OverrideMap | undefined)) flat.set(key, value);
  }
  return groupOverrides(flat);
}

/** Salin node virtual dengan prefiks board breakpoint; penanda master tidak ikut ke salinan. */
function copyVirtual(node: ExpandedChildNode, prefix: string): Mut {
  const { children, ...rest } = node as ExpandedChildNode & { children?: ExpandedChildNode[] };
  const out = { ...rest, id: `${prefix}/${node.id}` } as Mut;
  delete out.component;
  delete out.variantOf;
  if (children) out.children = children.map((c) => copyVirtual(c, prefix));
  return out;
}

function assertBreakpointStructure(doc: ExpandedDocument): void {
  const structural = breakpointIssues(doc);
  if (structural.length) {
    throw new LakarError('SCHEMA_INVALID', `breakpoint tidak valid: ${structural.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`, {
      hint: 'breakpoint board harus satu halaman dengan base board biasa, children kosong, dan width unik per base',
    });
  }
}

/**
 * Ekspansi semua breakpoint board pada dokumen yang sudah melewati `expandInstances`. Board breakpoint tetap
 * membawa metadata `breakpoint` sebagai provenance, tetapi `children`-nya menjadi salinan virtual beralamat
 * `<breakpointId>/<layerBase>`. Input tidak dimutasi; dokumen tanpa breakpoint dikembalikan apa adanya.
 */
export function expandBreakpoints(doc: ExpandedDocument): ExpandedDocument {
  if (!hasBreakpoints(doc)) return doc;
  assertBreakpointStructure(doc);
  const issues: BreakpointIssue[] = [];
  const pages = doc.pages.map((page) => {
    const boards = page.children.filter((c): c is ExpandedBoardNode => c.type === 'board');
    const bases = new Map(boards.map((b) => [b.id, b] as const));
    return {
      ...page,
      children: page.children.map((board) => {
        if (board.type !== 'board') return board;
        const meta = board.breakpoint;
        if (!meta) return board;
        const base = bases.get(meta.baseId)!;
        const children = base.children.map((c) => copyVirtual(c, board.id));

        // Indeks target ber-key relatif base (tanpa prefiks breakpoint), termasuk alamat composite instance.
        const targets = new Map<string, Mut>();
        const index = (n: Mut) => {
          targets.set(n.id.slice(board.id.length + 1), n);
          n.children?.forEach(index);
        };
        children.forEach(index);

        // Wide → narrow. Nilai dan sumbernya ditulis ulang oleh breakpoint lebih sempit, persis cascade max-width.
        const chain = boards
          .filter((b) => b.breakpoint?.baseId === meta.baseId && b.width >= board.width)
          .sort((a, b) => b.width - a.width);
        const flat = new Map<string, { value: unknown; source: string }>();
        const mentioned = new Set<string>();
        for (const source of chain) {
          for (const key of Object.keys(source.breakpoint?.overrides ?? {})) mentioned.add(key);
          for (const [flatKey, value] of flattenOverrides(source.breakpoint?.overrides as OverrideMap | undefined)) {
            flat.set(flatKey, { value, source: source.id });
          }
        }
        const values = new Map<string, unknown>();
        const sources = new Map<string, string>();
        for (const [key, hit] of flat) {
          values.set(key, hit.value);
          sources.set(key, hit.source);
        }
        const patches = groupOverrides(values);
        for (const layerKey of new Set([...mentioned, ...Object.keys(patches)])) {
          const target = targets.get(layerKey);
          if (!target) {
            const source = chain.find((b) => b.breakpoint?.overrides?.[layerKey] !== undefined)?.id ?? board.id;
            issues.push({ boardId: board.id, baseId: meta.baseId, sourceBoardId: source, kind: 'override', key: layerKey, detail: 'layer base tidak ada lagi; override breakpoint diabaikan' });
            continue;
          }
          const patch = patches[layerKey];
          if (!patch) continue;
          const bad = applyLenient(target, patch);
          for (const prop of bad) {
            const source = sources.get(`${layerKey}|${prop}`) ?? board.id;
            issues.push({ boardId: board.id, baseId: meta.baseId, sourceBoardId: source, kind: 'override', key: layerKey, detail: `${prop} tidak sah lagi untuk ${target.type}; override properti itu diabaikan` });
          }
        }

        const out: ExpandedBoardNode = { ...board, children: children as unknown as ExpandedChildNode[] };
        // Properti root visual yang diwarisi: ketiadaan pada breakpoint berarti mengikuti base. Mengisi nilai
        // pada breakpoint adalah override root langsung (bukan bagian map override v1).
        if (out.fills === undefined && base.fills !== undefined) out.fills = base.fills;
        if (out.themeMode === undefined && base.themeMode !== undefined) out.themeMode = base.themeMode;
        return out;
      }),
    };
  });
  const out = { ...doc, pages };
  const parsed = ExpandedLakarDocument.safeParse(out);
  if (!parsed.success) {
    const e = zodToLakarError(parsed.error, 'breakpoint tidak valid');
    throw new LakarError('SCHEMA_INVALID', e.message, {
      hint: 'override breakpoint harus sah untuk node base efektif; null menghapus properti; struktur layer diubah di base board',
    });
  }
  return attachBreakpointIssues(parsed.data, issues);
}

/**
 * Node efektif pada alamat dokumen tersimpan. Alamat instance biasa didelegasikan ke `expandedNodeAt`;
 * alamat `<breakpointId>/<layerBase>` dicari pada ekspansi breakpoint. `parent` bernilai null untuk anak
 * langsung board (sama seperti akar instance: board bukan node anak).
 */
export function expandedDocumentNodeAt(doc: Doc, address: string): ExpandedHit | undefined {
  const root = address.split('/')[0]!;
  const board = findBoard(doc, root);
  if (!board?.breakpoint) return expandedNodeAt(doc, address);
  const expanded = expandBreakpoints(expandInstances(doc));
  const expandedBoard = findBoard(expanded, root);
  if (!expandedBoard) return undefined;
  const find = (n: ExpandedChildNode, parent: ExpandedChildNode | null, names: string[]): ExpandedHit | undefined => {
    const path = [...names, n.name];
    if (n.id === address) return { node: n, parentId: parent ? parent.id : null, parent, names: path };
    if (n.type === 'frame') {
      for (const c of n.children) {
        const hit = find(c, n, path);
        if (hit) return hit;
      }
    }
    return undefined;
  };
  for (const child of expandedBoard.children) {
    const hit = find(child, null, []);
    if (hit) return hit;
  }
  return undefined;
}
