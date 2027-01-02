// Board breakpoint expansion (v19, spec-breakpoints): a breakpoint is not a document duplicate but a virtual copy
// of the instance-expanded content of the base board, drawn at the breakpoint board's own width.
// Desktop-first cascade that follows max-width media queries: the narrower breakpoint wins per property.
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

/** Diagnostic for a stale/invalid breakpoint override; render still runs (lenient, same as instances). */
export type BreakpointIssue = {
  boardId: string;
  baseId: string;
  /** Breakpoint that is the source of the override in the cascade (may be a wider breakpoint). */
  sourceBoardId: string;
  kind: 'override';
  key: string;
  detail: string;
};

const ISSUES = new WeakMap<object, readonly BreakpointIssue[]>();

/** Diagnostics of an `expandBreakpoints`/`resolveDocument` result (empty for other objects). */
export function breakpointOverrideIssues(doc: object): readonly BreakpointIssue[] {
  return ISSUES.get(doc) ?? [];
}

export function attachBreakpointIssues<T extends object>(doc: T, issues: readonly BreakpointIssue[]): T {
  if (issues.length) ISSUES.set(doc, Object.freeze([...issues]));
  return doc;
}

type Mut = Record<string, unknown> & { id: string; type: string; children?: Mut[] };
type BoardLike = Pick<BoardNode, 'id' | 'width' | 'breakpoint'>;
/** Page child (v20): a board, or a free node that every breakpoint function skips. */
type PagesDoc = { pages: readonly { children: readonly { type: string }[] }[] };
const boardsOf = (p: { children: readonly { type: string }[] }): BoardLike[] => p.children.filter((c) => c.type === 'board') as unknown as BoardLike[];

/** All breakpoints of one base on the same page, by descending width (wider first). */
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

/** The document's breakpoint board list (optionally limited to one base), by descending width per page. */
export function breakpointBoards(doc: PagesDoc, baseId?: string): BoardLike[] {
  return doc.pages.flatMap((p) => boardsOf(p).filter((b) => b.breakpoint && (baseId === undefined || b.breakpoint.baseId === baseId)).sort((a, b) => b.width - a.width));
}

/**
 * Effective cascade override for a breakpoint board: all breakpoints of one base with width >= the target width,
 * merged wider → narrower. The later (narrower) entry wins per `(layer, prop)`.
 */
export function cascadedBreakpointOverrides(doc: PagesDoc, board: BoardLike): OverrideMap {
  const flat = new Map<string, unknown>();
  for (const source of breakpointChain(doc, board)) {
    for (const [key, value] of flattenOverrides(source.breakpoint?.overrides as OverrideMap | undefined)) flat.set(key, value);
  }
  return groupOverrides(flat);
}

/** Copies a virtual node with the breakpoint board prefix; the master marker is not copied. */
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
    throw new LakarError('SCHEMA_INVALID', `invalid breakpoint: ${structural.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`, {
      hint: 'a breakpoint board must be on the same page as a regular base board, with empty children and a width unique per base',
    });
  }
}

/**
 * Expands all breakpoint boards of a document that already passed `expandInstances`. A breakpoint board keeps its
 * `breakpoint` metadata as provenance, but its `children` become a virtual copy addressed
 * `<breakpointId>/<baseLayer>`. The input is not mutated; a document without breakpoints is returned as is.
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

        // Target index keyed relative to the base (without the breakpoint prefix), including composite instance addresses.
        const targets = new Map<string, Mut>();
        const index = (n: Mut) => {
          targets.set(n.id.slice(board.id.length + 1), n);
          n.children?.forEach(index);
        };
        children.forEach(index);

        // Wide → narrow. Values and their sources are rewritten by narrower breakpoints, exactly like a max-width cascade.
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
            issues.push({ boardId: board.id, baseId: meta.baseId, sourceBoardId: source, kind: 'override', key: layerKey, detail: 'the base layer no longer exists; breakpoint override ignored' });
            continue;
          }
          const patch = patches[layerKey];
          if (!patch) continue;
          const bad = applyLenient(target, patch);
          for (const prop of bad) {
            const source = sources.get(`${layerKey}|${prop}`) ?? board.id;
            issues.push({ boardId: board.id, baseId: meta.baseId, sourceBoardId: source, kind: 'override', key: layerKey, detail: `${prop} is no longer valid for ${target.type}; that property override is ignored` });
          }
        }

        const out: ExpandedBoardNode = { ...board, children: children as unknown as ExpandedChildNode[] };
        // Inherited visual root properties: absent on the breakpoint means follow the base. Setting a value
        // on the breakpoint is a direct root override (not part of the v1 override map).
        if (out.fills === undefined && base.fills !== undefined) out.fills = base.fills;
        if (out.themeMode === undefined && base.themeMode !== undefined) out.themeMode = base.themeMode;
        // v27: the copied layers follow the same switches.
        if (out.switches === undefined && base.switches !== undefined) out.switches = base.switches;
        return out;
      }),
    };
  });
  const out = { ...doc, pages };
  const parsed = ExpandedLakarDocument.safeParse(out);
  if (!parsed.success) {
    const e = zodToLakarError(parsed.error, 'invalid breakpoint');
    throw new LakarError('SCHEMA_INVALID', e.message, {
      hint: 'a breakpoint override must be valid for the effective base node; null removes a property; change the layer structure on the base board',
    });
  }
  return attachBreakpointIssues(parsed.data, issues);
}

/**
 * Effective node at a stored document address. Regular instance addresses go to `expandedNodeAt`;
 * `<breakpointId>/<baseLayer>` addresses are looked up in the breakpoint expansion. `parent` is null for direct
 * board children (same as instance roots: a board is not a child node).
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
