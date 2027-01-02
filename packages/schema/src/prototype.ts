// Prototype read model (v18): flow graph between boards and name-path matching for smart-animate.
// Pure: no IO; input not mutated. The analysis reports SCCs on purpose, not an enumeration of all cycles.
import { copyRoots } from './components.js';
import { resolveDocument } from './resolve.js';
import type { Interaction, LakarDocument } from './nodes.js';
import { scrollTarget, type Switch } from './switches.js';
import type { ResolvedDocument } from './tokens.js';

type NodeEntry = {
  id: string;
  type?: string;
  name?: string;
  interactions?: Interaction[];
  children?: unknown[];
  slots?: Record<string, unknown[]>;
  switches?: Switch[];
};

const childrenOf = (n: NodeEntry): NodeEntry[] => [...(n.children ?? []), ...Object.values(n.slots ?? {}).flat()] as NodeEntry[];

/** Index id → node for a stored/resolved document, including instance slot content. */
export function prototypeNodeIndex(root: { pages: readonly { children: readonly unknown[] }[] }): Map<string, NodeEntry> {
  const m = new Map<string, NodeEntry>();
  const walk = (n: NodeEntry) => {
    m.set(n.id, n);
    for (const c of childrenOf(n)) walk(c);
  };
  for (const p of root.pages) for (const b of p.children) walk(b as NodeEntry);
  return m;
}

/** Interactions at a node address, including interactions stored on the outermost instance root. Deduped per id. */
export function prototypeInteractionsAt(resolved: ReadonlyMap<string, NodeEntry>, stored: ReadonlyMap<string, NodeEntry>, id: string): Interaction[] {
  const out = [...(resolved.get(id)?.interactions ?? [])];
  const s = stored.get(id.split('/')[0]!);
  if (s?.type === 'instance' && s.interactions) out.push(...s.interactions);
  const seen = new Set<string>();
  return out.filter((i) => !seen.has(i.id) && seen.add(i.id));
}

export type PrototypeBoardInfo = { id: string; name: string; pageId: string; pageName: string };
export type PrototypeEdge = { id: string; fromBoardId: string; toBoardId: string; trigger: Interaction['trigger']; nodeId: string; nodeName: string };
export type PrototypeFlowPart = {
  id: string;
  name: string;
  startBoardId: string;
  valid: boolean;
  reachable: string[];
  deadEnds: string[];
  unreachable: string[];
  cycles: string[][];
};
export type PrototypeFlowAnalysis = {
  boards: PrototypeBoardInfo[];
  edges: PrototypeEdge[];
  startingPoints: { boardId: string; name: string; source: 'flow' | 'inferred' | 'first' }[];
  reachable: string[];
  unreachable: string[];
  deadEnds: string[];
  cycles: string[][];
  flows: PrototypeFlowPart[];
  dangling: { interactionId: string; nodeId: string; fromBoardId: string; toBoardId: string }[];
  /** v27: in-board actions that do nothing because their switch, state or layer is not on the board. `target` names it. */
  missingTargets: { interactionId: string; nodeId: string; boardId: string; kind: 'switch' | 'state' | 'scrollTo'; target: string }[];
};

const unique = (list: Iterable<string>): string[] => [...new Set(list)];

/** Small deterministic Tarjan SCC; a self-loop is reported as a one-member cycle. */
function stronglyConnectedCycles(nodes: readonly string[], edges: readonly PrototypeEdge[]): string[][] {
  const adj = new Map(nodes.map((n) => [n, [] as string[]]));
  for (const e of edges) if (adj.has(e.fromBoardId) && adj.has(e.toBoardId)) adj.get(e.fromBoardId)!.push(e.toBoardId);
  for (const list of adj.values()) list.sort();
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const on = new Set<string>();
  const out: string[][] = [];
  let next = 0;
  const visit = (v: string) => {
    index.set(v, next);
    low.set(v, next);
    next++;
    stack.push(v);
    on.add(v);
    for (const w of adj.get(v) ?? []) {
      if (!index.has(w)) {
        visit(w);
        low.set(v, Math.min(low.get(v)!, low.get(w)!));
      } else if (on.has(w)) low.set(v, Math.min(low.get(v)!, index.get(w)!));
    }
    if (low.get(v) === index.get(v)) {
      const scc: string[] = [];
      for (;;) {
        const w = stack.pop()!;
        on.delete(w);
        scc.push(w);
        if (w === v) break;
      }
      const self = scc.length === 1 && (adj.get(scc[0]!) ?? []).includes(scc[0]!);
      if (scc.length > 1 || self) out.push(scc.sort());
    }
  };
  for (const n of [...nodes].sort()) if (!index.has(n)) visit(n);
  return out;
}

/** Analyzes the prototype graph of a stored document. Edges to missing targets are reported as dangling, not fatal. */
export function analyzePrototypeFlows(doc: LakarDocument): PrototypeFlowAnalysis {
  const resolved = resolveDocument(doc);
  const rIndex = prototypeNodeIndex(resolved);
  const sIndex = prototypeNodeIndex(doc);
  const boards: PrototypeBoardInfo[] = resolved.pages.flatMap((p) => p.children.filter((b) => b.type === 'board').map((b) => ({ id: b.id, name: b.name, pageId: p.id, pageName: p.name })));
  const boardIds = new Set(boards.map((b) => b.id));
  const isRoot = copyRoots(doc);
  const edges: PrototypeEdge[] = [];
  const dangling: PrototypeFlowAnalysis['dangling'] = [];
  const missingTargets: PrototypeFlowAnalysis['missingTargets'] = [];
  const edgeSeen = new Set<string>();
  const missingSeen = new Set<string>();
  for (const b of boards) {
    const root = rIndex.get(b.id);
    if (!root) continue;
    const onBoard = new Set<string>();
    const collect = (n: NodeEntry) => {
      onBoard.add(n.id);
      childrenOf(n).forEach(collect);
    };
    collect(root);
    const missing = (i: Interaction, nodeId: string): void => {
      const a = i.action;
      const sw = a.kind === 'setSwitch' ? root.switches?.find((s) => s.id === a.switchId) : undefined;
      const hit =
        a.kind === 'setSwitch'
          ? !sw
            ? ({ kind: 'switch', target: a.switchId } as const)
            : a.to !== undefined && !sw.states.includes(a.to)
              ? ({ kind: 'state', target: a.to } as const)
              : undefined
          : a.kind === 'scrollTo' && scrollTarget(nodeId, a.nodeId, (id) => onBoard.has(id), isRoot) === undefined
            ? ({ kind: 'scrollTo', target: a.nodeId } as const)
            : undefined;
      // Every layer inside an instance answers for the instance, so its own interactions are reported once.
      const key = JSON.stringify([b.id, nodeId.split('/')[0], i.id, a]);
      if (!hit || missingSeen.has(key)) return;
      missingSeen.add(key);
      missingTargets.push({ interactionId: i.id, nodeId, boardId: b.id, ...hit });
    };
    const walk = (n: NodeEntry) => {
      for (const i of prototypeInteractionsAt(rIndex, sIndex, n.id)) {
        missing(i, n.id);
        if (i.action.kind !== 'navigate') continue;
        const to = i.action.boardId;
        if (!boardIds.has(to)) {
          dangling.push({ interactionId: i.id, nodeId: n.id, fromBoardId: b.id, toBoardId: to });
          continue;
        }
        const key = `${i.id}|${n.id}|${b.id}|${to}`;
        if (!edgeSeen.has(key)) {
          edgeSeen.add(key);
          edges.push({ id: i.id, fromBoardId: b.id, toBoardId: to, trigger: i.trigger, nodeId: n.id, nodeName: n.name ?? n.id });
        }
      }
      for (const c of childrenOf(n)) walk(c);
    };
    walk(root);
  }

  const ids = boards.map((b) => b.id);
  const outgoing = new Map<string, PrototypeEdge[]>();
  const incoming = new Map<string, PrototypeEdge[]>();
  for (const id of ids) {
    outgoing.set(id, []);
    incoming.set(id, []);
  }
  for (const e of edges) {
    outgoing.get(e.fromBoardId)!.push(e);
    incoming.get(e.toBoardId)!.push(e);
  }
  const closure = (start: string): Set<string> => {
    const seen = new Set<string>();
    const queue = boardIds.has(start) ? [start] : [];
    for (const cur of queue) {
      if (seen.has(cur)) continue;
      seen.add(cur);
      queue.push(...(outgoing.get(cur) ?? []).map((e) => e.toBoardId));
    }
    return seen;
  };
  const allCycles = stronglyConnectedCycles(ids, edges);
  const deadEnds = ids.filter((id) => (outgoing.get(id) ?? []).length === 0);
  const validFlows = (doc.flows ?? []).filter((f) => boardIds.has(f.startBoardId));
  const inferred = ids.filter((id) => (incoming.get(id) ?? []).length === 0);
  const starts = validFlows.length
    ? unique(validFlows.map((f) => f.startBoardId)).map((boardId) => ({ boardId, name: boards.find((b) => b.id === boardId)!.name, source: 'flow' as const }))
    : inferred.length
      ? inferred.map((boardId) => ({ boardId, name: boards.find((b) => b.id === boardId)!.name, source: 'inferred' as const }))
      : ids.length
        ? [{ boardId: ids[0]!, name: boards[0]!.name, source: 'first' as const }]
        : [];
  const globalReachable = new Set<string>();
  for (const s of starts) for (const id of closure(s.boardId)) globalReachable.add(id);
  const reachable = ids.filter((id) => globalReachable.has(id));
  const unreachable = ids.filter((id) => !globalReachable.has(id));
  const flows = (doc.flows ?? []).map((f) => {
    const reach = closure(f.startBoardId);
    const reachableIds = ids.filter((id) => reach.has(id));
    const valid = boardIds.has(f.startBoardId);
    return {
      id: f.id,
      name: f.name,
      startBoardId: f.startBoardId,
      valid,
      reachable: reachableIds,
      deadEnds: reachableIds.filter((id) => deadEnds.includes(id)),
      unreachable: valid ? ids.filter((id) => !reach.has(id)) : ids,
      cycles: allCycles.map((c) => c.filter((id) => reach.has(id))).filter((c) => c.length > 0),
    };
  });
  return { boards, edges, startingPoints: starts, reachable, unreachable, deadEnds, cycles: allCycles, flows, dangling, missingTargets };
}

// ---------------------------------------------------------------------------
// Name-path smart-animate
// ---------------------------------------------------------------------------

export type PrototypeLayerEntry = { id: string; name: string; path: readonly string[]; node: unknown };
export type PrototypeLayerIndex = { byPath: Map<string, PrototypeLayerEntry>; entries: PrototypeLayerEntry[] };
export type PrototypeLayerMatch = { path: readonly string[]; from: PrototypeLayerEntry; to: PrototypeLayerEntry };
export type PrototypeLayerMatching = { matches: PrototypeLayerMatch[]; unmatchedFrom: PrototypeLayerEntry[]; unmatchedTo: PrototypeLayerEntry[] };

const pathKey = (path: readonly string[]) => JSON.stringify(path);

/**
 * Layer index of one board for smart-animate. The board root uses the token `<root>`; descendants use layer names,
 * with suffix `#2`, `#3`, … for duplicate names among siblings. The path is an array so `/` in names is safe.
 */
export function prototypeLayerIndex(board: NodeEntry): PrototypeLayerIndex {
  const entries: PrototypeLayerEntry[] = [{ id: board.id, name: board.name ?? board.id, path: ['<root>'], node: board }];
  const walk = (children: readonly NodeEntry[], prefix: readonly string[]) => {
    const counts = new Map<string, number>();
    for (const child of children) {
      const name = child.name ?? child.id;
      const n = (counts.get(name) ?? 0) + 1;
      counts.set(name, n);
      const segment = n === 1 ? name : `${name}#${n}`;
      const path = Object.freeze([...prefix, segment]);
      entries.push({ id: child.id, name, path, node: child });
      walk(childrenOf(child), path);
    }
  };
  walk(childrenOf(board), []);
  return { byPath: new Map(entries.map((e) => [pathKey(e.path), e])), entries };
}

/** Matches layers of two boards one to one by name path. Paths that are not exactly equal are never morphed. */
export function matchPrototypeLayers(fromBoard: NodeEntry, toBoard: NodeEntry): PrototypeLayerMatching {
  const a = prototypeLayerIndex(fromBoard);
  const b = prototypeLayerIndex(toBoard);
  const matches: PrototypeLayerMatch[] = [];
  const unmatchedFrom: PrototypeLayerEntry[] = [];
  for (const from of a.entries) {
    const to = b.byPath.get(pathKey(from.path));
    if (to) matches.push({ path: from.path, from, to });
    else unmatchedFrom.push(from);
  }
  const matchedTo = new Set(matches.map((m) => m.to));
  return { matches, unmatchedFrom, unmatchedTo: b.entries.filter((e) => !matchedTo.has(e)) };
}

/** Resolved board with its id; small helper for the player so it does not repeat the flatMap. */
export function resolvedBoard(doc: ResolvedDocument, boardId: string): NodeEntry | undefined {
  for (const p of doc.pages) for (const b of p.children) if ((b as NodeEntry).id === boardId && b.type === 'board') return b as NodeEntry;
  return undefined;
}
