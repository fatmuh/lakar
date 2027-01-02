// Subtree copy with new IDs (spec-paste-id-uniqueness): one door for ALL paths that duplicate
// nodes: the `duplicate` op and internal clipboard paste (daemon `kind:'lakar'`). Invariant: every copied node,
// nested children and instance slot content (`slots.<name>.<i>`) included, gets a new ID; refs that point
// inside the copied subtree are rewritten consistently through the oldId → newId map; refs that point outside are left. No IO.
import { copyRoots, scrollTarget, type AnyNode, type ChildNode, type InstanceNode, type Interaction, type LakarDocument as Doc } from '@lakar/schema';
import { allStored, instanceMasterResolver, remapComponentIds } from './components.js';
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
 * Interactions with the boards and layers they point at replaced by their copies; undefined when nothing was copied.
 * A `scrollTo` whose layer `keep` accepts stays as it is.
 */
function remapInteractions(list: readonly Interaction[], map: ReadonlyMap<string, string>, keep: (nodeId: string) => boolean = () => false): Interaction[] | undefined {
  let changed = false;
  const out = list.map((i): Interaction => {
    const a = i.action;
    const to = a?.kind === 'navigate' ? map.get(a.boardId) : a?.kind === 'scrollTo' && !keep(a.nodeId) ? map.get(a.nodeId) : undefined;
    if (to === undefined) return i;
    changed = true;
    return { ...i, action: a.kind === 'navigate' ? { ...a, boardId: to } : { kind: 'scrollTo', nodeId: to } };
  });
  return changed ? out : undefined;
}

type OverrideTable = Record<string, Record<string, unknown>>;
/** The same inside the overrides of an instance or a breakpoint board. */
function remapOverrideInteractions(overrides: OverrideTable | undefined, map: ReadonlyMap<string, string>): void {
  for (const patch of Object.values(overrides ?? {})) {
    const next = Array.isArray(patch.interactions) ? remapInteractions(patch.interactions as Interaction[], map) : undefined;
    if (next) patch.interactions = next;
  }
}

const scrollsTo = (list: unknown, ids: ReadonlyMap<string, string>): boolean =>
  Array.isArray(list) && (list as Interaction[]).some((i) => i.action?.kind === 'scrollTo' && ids.has(i.action.nodeId));

/** Some `scrollTo` among `nodes` (own or in overrides) names a layer of `ids`. */
const anyScrollsTo = (nodes: readonly AnyNode[], ids: ReadonlyMap<string, string>): boolean =>
  nodes.some((n) => scrollsTo(n.interactions, ids) || (n.type === 'instance' && Object.values((n.overrides ?? {}) as OverrideTable).some((p) => scrollsTo(p.interactions, ids))));

/**
 * The `scrollTo` actions inside copied instance `inst`, which still uses its old master. One that means a layer of the
 * instance keeps the name that layer has in the master. One that means a layer outside it, copied along, gets the copy;
 * when it comes from the master, as an override on this instance.
 */
function remapInstanceScrolls(doc: Doc, inst: InstanceNode, map: ReadonlyMap<string, string>, isCopyRoot: ReturnType<typeof copyRoots>): void {
  const masterOf = instanceMasterResolver(doc);
  const overridesOf = (i: InstanceNode) => (i.overrides ?? {}) as OverrideTable;
  const top = masterOf(inst);
  if (!top) return;
  /** Layers inside the instance: address → override key and the interactions that count there. */
  const layers = new Map<string, { key: string; list: readonly Interaction[] }>();
  type Level = { inst: InstanceNode; address: string; rootKeys: string[] };
  const visit = (node: ChildNode, address: string, levels: readonly Level[]): void => {
    if (node.type === 'instance') {
      // Slot content stored with the nested instance belongs to the level around it.
      for (const c of Object.values(node.slots ?? {}).flat()) visit(c, `${levels.at(-1)!.address}/${c.id}`, levels);
      const master = masterOf(node);
      if (master) visit(master, address, [...levels, { inst: node, address, rootKeys: [node.componentId, master.id] }]);
      return;
    }
    // The outermost override wins.
    let list: unknown;
    let key = '';
    levels.forEach((l, n) => {
      const keys = address === l.address ? l.rootKeys : [address.slice(l.address.length + 1)];
      const set = keys.find((k) => overridesOf(l.inst)[k]?.interactions !== undefined);
      if (n === 0) key = set ?? keys[0]!;
      if (list === undefined && set !== undefined) list = overridesOf(l.inst)[set]!.interactions;
    });
    layers.set(address, { key, list: (list === undefined ? node.interactions : (list as Interaction[] | null)) ?? [] });
    if (node.type === 'frame') for (const c of node.children) visit(c, `${levels.at(-1)!.address}/${c.id}`, levels);
  };
  const rootKeys = [inst.componentId, top.id];
  visit(top, inst.id, [{ inst, address: inst.id, rootKeys }]);
  const isRoot = (owner: string, id: string) => (owner === inst.id ? rootKeys.includes(id) : isCopyRoot(owner, id));
  const next: OverrideTable = {};
  for (const [address, { key, list }] of layers) {
    const keep = (id: string) => scrollTarget(address, id, (a) => layers.has(a), isRoot) !== undefined;
    const own = overridesOf(inst)[key]?.interactions !== undefined;
    if (!own && !list.some((i) => i.action?.kind === 'scrollTo' && map.has(i.action.nodeId) && !keep(i.action.nodeId))) continue;
    const mapped = remapInteractions(list, map, keep);
    if (mapped) next[key] = { ...overridesOf(inst)[key], interactions: mapped };
  }
  if (Object.keys(next).length) inst.overrides = { ...inst.overrides, ...next } as InstanceNode['overrides'];
}

/**
 * Copies `node` with its whole subtree (children + slot content) with new IDs from `alloc`, then rewrites internal
 * refs: `component.props[].binds[].nodeId`/`component.slots[].nodeId` of copied masters, and interactions (own and in
 * overrides) whose `navigate` board or `scrollTo` layer was copied along. The `componentId` of an instance whose master is still in
 * the target is NOT changed (the new instance still points at the old master, with its override keys; `remapInstanceScrolls`).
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
  // Instances that keep their master need a closer look only when something scrolls to a layer that was copied.
  const isCopyRoot = opts.doc && anyScrollsTo([...allStored(opts.doc), ...nodes], map) ? copyRoots(opts.doc) : undefined;
  for (const n of nodes) {
    // Master binds/slots always point inside that master → always to the copy.
    remapComponentIds(n, map);
    const interactions = n.interactions && remapInteractions(n.interactions, map);
    if (interactions) n.interactions = interactions;
    if (n.type === 'instance') {
      if (isCopyRoot && pointer(n.componentId) === n.componentId) remapInstanceScrolls(opts.doc!, n, map, isCopyRoot);
      else remapOverrideInteractions(n.overrides as OverrideTable | undefined, map);
    }
    if (n.type === 'board') remapOverrideInteractions(n.breakpoint?.overrides as OverrideTable | undefined, map);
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
