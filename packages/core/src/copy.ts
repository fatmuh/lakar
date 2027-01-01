// Subtree copy with new IDs (spec-paste-id-uniqueness): one door for ALL paths that duplicate
// nodes: the `duplicate` op and internal clipboard paste (daemon `kind:'lakar'`). Invariant: every copied node,
// nested children and instance slot content (`slots.<name>.<i>`) included, gets a new ID; refs that point
// inside the copied subtree are rewritten consistently through the oldId → newId map; refs that point outside are left. No IO.
import type { AnyNode, LakarDocument as Doc } from '@lakar/schema';
import { allStored, remapComponentIds } from './components.js';
import { host } from './host.js';
import { collectIds } from './ids.js';
import { subtree } from './tree.js';

/** Source of new IDs (e.g. the `IdAllocator` of the transaction/target document). */
export type IdSource = { next(): string };

export type RemapOptions = {
  /**
   * Target document of the copy. When set: (1) pointer refs (instance `componentId`, `overrides` keys) whose
   * source is NOT in the target but was copied along are mapped to the copy (cross-document paste of master+instance);
   * (2) a copied variant master whose `variantOf` combination is already used in the target leaves its set
   * (variant combinations must be unique); (3) instances whose master is in neither target nor copy are reported in
   * `missing`. Without `doc`: all sources are assumed to still exist (copy within the same document).
   */
  doc?: Doc;
};

export type RemapResult<T extends AnyNode> = {
  /** Deep copy (input not mutated). */
  node: T;
  /** oldId → newId for every copied node (pre-order, slot content included). */
  map: Map<string, string>;
  /** New IDs in pre-order (same as the values of `map`). */
  fresh: string[];
  /** (New) IDs of copied masters whose `variantOf` was dropped because the combination is taken. */
  released: string[];
  /** Copied instances whose master is in neither the target `doc` nor the copy (only when `doc` is set). */
  missing: { id: string; name: string; componentId: string }[];
};

/** Variant set+combination key (entries sorted so {a,b} ≡ {b,a}), same as schema validation. */
const variantKey = (v: { set: string; props: Record<string, unknown> }) =>
  `${v.set}\n${Object.keys(v.props)
    .sort()
    .map((k) => `${k}=${String(v.props[k])}`)
    .join('\n')}`;

const isMaster = (n: AnyNode): n is Exclude<AnyNode, { type: 'board' } | { type: 'instance' }> => n.type !== 'board' && n.type !== 'instance' && n.component !== undefined;

/**
 * Copies `node` with its whole subtree (children + slot content) with new IDs from `alloc`, then rewrites internal
 * refs: `component.props[].binds[].nodeId`/`component.slots[].nodeId` of copied masters, `interactions[]
 * .action.boardId` (navigate) that points at a copied node. The `componentId` of an instance whose master is still in
 * the target is NOT changed (the new instance still points at the old master, with its override keys).
 */
export function remapIdsDeep<T extends AnyNode>(node: T, alloc: IdSource, opts: RemapOptions = {}): RemapResult<T> {
  const copy = host.structuredClone(node);
  const nodes = subtree(copy);
  const map = new Map<string, string>();
  const fresh: string[] = [];
  for (const n of nodes) {
    const nid = alloc.next();
    map.set(n.id, nid);
    n.id = nid;
    fresh.push(nid);
  }
  const present = opts.doc ? new Set(collectIds(opts.doc)) : undefined;
  /** Pointer refs: mapped only when the target was copied along AND the source is not in the target document. */
  const pointer = (id: string) => (present && !present.has(id) ? (map.get(id) ?? id) : id);
  for (const n of nodes) {
    // Master binds/slots always point inside that master → always to the copy.
    remapComponentIds(n, map);
    if (n.interactions?.some((i) => i.action.kind === 'navigate' && map.has(i.action.boardId))) {
      n.interactions = n.interactions.map((i) => (i.action.kind === 'navigate' && map.has(i.action.boardId) ? { ...i, action: { ...i.action, boardId: map.get(i.action.boardId)! } } : i));
    }
    if (n.type === 'instance') {
      const cid = pointer(n.componentId);
      if (cid !== n.componentId) {
        n.componentId = cid;
        if (n.overrides) n.overrides = Object.fromEntries(Object.entries(n.overrides).map(([k, v]) => [k.split('/').map(pointer).join('/'), v]));
      }
    }
  }
  const released: string[] = [];
  const missing: RemapResult<T>['missing'] = [];
  if (opts.doc) {
    const taken = new Set<string>();
    for (const n of allStored(opts.doc)) if (isMaster(n) && n.variantOf) taken.add(variantKey(n.variantOf));
    for (const n of nodes) {
      if (!isMaster(n) || !n.variantOf) continue;
      const k = variantKey(n.variantOf);
      if (taken.has(k)) {
        delete n.variantOf;
        released.push(n.id);
      } else taken.add(k);
    }
    const copied = new Set(fresh);
    for (const n of nodes) if (n.type === 'instance' && !present!.has(n.componentId) && !copied.has(n.componentId)) missing.push({ id: n.id, name: n.name, componentId: n.componentId });
  }
  return { node: copy, map, fresh, released, missing };
}
