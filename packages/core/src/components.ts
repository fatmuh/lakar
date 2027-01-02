// Pure logic of the component ops (AD-12): slot addresses, instance search per master, detach result nodes, and
// remapping of override/bind keys after detach. Expansion stays in @lakar/schema (AD-10). No IO.
import { ID_PATTERN, LakarError, NODE_ADDRESS_PATTERN, carryOverridesByNamePath, copyRoots, scrollTarget, subtreeLayerKeys, type AnyNode, type ChildNode, type DocOp, type ExpandedChildNode, type InstanceNode, type LakarDocument as Doc, type OverrideMap, type VariantCarryResult } from '@lakar/schema';
import { host } from './host.js';
import { findMaster, locate, subtree, type Location } from './tree.js';


/** Key of a variant axis combination (entries sorted; same as the schema expansion mapping). */
const variantCombo = (props: Record<string, unknown>): string => Object.keys(props).sort().map((k) => `${k}=${String(props[k])}`).join('\n');

/** Effective master for `(componentId, variant)`; undefined when the anchor/combination does not exist. */
export function resolveComponentMaster(doc: Doc, componentId: string, variant: Record<string, string> | undefined): ChildNode | undefined {
  const anchor = findMaster(doc, componentId);
  if (!anchor) return undefined;
  const vo = (anchor as { variantOf?: { set: string; props: Record<string, string> } }).variantOf;
  if (!variant || !vo) return anchor;
  const wanted = variantCombo(variant);
  let found: ChildNode | undefined;
  for (const n of allStored(doc)) {
    if (n.type === 'board' || n.type === 'instance' || n.component === undefined) continue;
    const v = (n as { variantOf?: { set: string; props: Record<string, string> } }).variantOf;
    // A duplicated combination is an unhealthy document (LC-32), but expansion uses the last entry in the map;
    // the core resolver must match exactly so carry/reset do not differ from render.
    if (v?.set === vo.set && variantCombo(v.props) === wanted) found = n as ChildNode;
  }
  // Expansion falls back to the anchor when the variant combination does not exist (LC-32); the resolver must match.
  return found ?? anchor;
}

/** Effective master resolver of a stored instance (used by variant carry and subtree reset). */
export const instanceMasterResolver = (doc: Doc) => (inst: InstanceNode) => resolveComponentMaster(doc, inst.componentId, inst.variant as Record<string, string> | undefined);

/**
 * Carries the overrides of instance `before` into the target master coordinates of `after` when both are masters in the same
 * variant set. `undefined` = no carry (no overrides, same master and same anchor, or a swap outside the set).
 */
export function carryOverridesForVariant(
  doc: Doc,
  before: Pick<InstanceNode, 'componentId' | 'variant' | 'overrides'>,
  after: Pick<InstanceNode, 'componentId' | 'variant'>,
): VariantCarryResult | undefined {
  if (!before.overrides || Object.keys(before.overrides).length === 0) return undefined;
  const source = resolveComponentMaster(doc, before.componentId, before.variant as Record<string, string> | undefined);
  const target = resolveComponentMaster(doc, after.componentId, after.variant as Record<string, string> | undefined);
  if (!source || !target) return undefined;
  if (source.id === target.id && before.componentId === after.componentId) return undefined;
  const ss = (source as { variantOf?: { set?: string } }).variantOf?.set;
  const ts = (target as { variantOf?: { set?: string } }).variantOf?.set;
  if (!ss || ss !== ts) return undefined;
  return carryOverridesByNamePath({
    sourceMaster: source,
    targetMaster: target,
    sourceAnchorId: before.componentId,
    targetAnchorId: after.componentId,
    overrides: before.overrides as OverrideMap,
    resolveInstance: instanceMasterResolver(doc),
  });
}

/**
 * Override keys included in a subtree reset of `key` within the instance's effective master. The root recognizes both
 * old aliases (the `componentId` anchor and the resolved master id); orphan keys fall back to themselves
 * so existing stale overrides can still be cleaned up.
 */
export function overrideSubtreeResetKeys(doc: Doc, inst: InstanceNode, key: string): Set<string> {
  const master = resolveComponentMaster(doc, inst.componentId, inst.variant as Record<string, string> | undefined);
  if (!master) return new Set([key]);
  if (key === inst.componentId || key === master.id) {
    const out = subtreeLayerKeys(master, master.id, instanceMasterResolver(doc));
    out.add(inst.componentId);
    out.add(master.id);
    return out;
  }
  const out = subtreeLayerKeys(master, key, instanceMasterResolver(doc));
  return out.size ? out : new Set([key]);
}


/** Composite address (`I/…`, at least two ID segments). */
export const isComposite = (v: unknown): v is string => typeof v === 'string' && v.includes('/') && NODE_ADDRESS_PATTERN.test(v);

/** Slot target: stored instance, slot name, slot frame in the master (effective layout). */
export type SlotTarget = { instance: InstanceNode; name: string; frame: AnyNode | null; loc: Location };

const SLOT_HINT = 'slot parent = "<instanceId>/<masterSlotFrameId>" (a frame listed in the master component.slots); other instance content cannot be given children';

/**
 * Resolves address `I/F` as a slot of instance `I` (F = the slot `nodeId` in the master). Not a slot → SCHEMA_INVALID;
 * instance missing → NOT_FOUND.
 */
export function slotTarget(doc: Doc, op: string, address: string): SlotTarget {
  const segs = address.split('/');
  const [iid, fid] = segs;
  const loc = locate(doc, iid!);
  if (!loc) throw new LakarError('NOT_FOUND', `${op}: instance ${iid} does not exist`, { hint: SLOT_HINT });
  if (loc.node.type !== 'instance' || segs.length !== 2) {
    throw new LakarError('SCHEMA_INVALID', `${op}: ${address} is not an instance slot`, { hint: SLOT_HINT });
  }
  const inst = loc.node;
  const master = findMaster(doc, inst.componentId);
  const def = master && master.type !== 'instance' ? master.component?.slots.find((s) => s.nodeId === fid) : undefined;
  if (!def) throw new LakarError('SCHEMA_INVALID', `${op}: ${fid} is not a slot of master ${inst.componentId}`, { hint: SLOT_HINT });
  const frame = locate(doc, def.nodeId)?.node ?? null;
  return { instance: inst, name: def.name, frame, loc };
}

/** Slot content list (created when missing). */
export function slotList(t: SlotTarget): ChildNode[] {
  t.instance.slots ??= {};
  return (t.instance.slots[t.name] ??= []);
}

/**
 * Removes slot `name` that became empty because its last node left (back to the master default content), so the
 * inverse "insert into slot" restores the exact previous state; an empty `slots` is removed too. Other slots are untouched.
 */
export function pruneSlots(inst: InstanceNode, name: string): void {
  if (!inst.slots || inst.slots[name]?.length !== 0) return;
  delete inst.slots[name];
  if (Object.keys(inst.slots).length === 0) delete inst.slots;
}

/** All stored nodes of the document (pre-order, slot content included). */
export function allStored(doc: Doc): AnyNode[] {
  return doc.pages.flatMap((p) => p.children.flatMap((b) => subtree(b)));
}

/** IDs of stored instances (document order) that refer to one of `masters`, outside `exclude`. */
export function instancesOf(doc: Doc, masters: ReadonlySet<string>, exclude: ReadonlySet<string> = new Set()): string[] {
  if (!masters.size) return [];
  return allStored(doc)
    .filter((n) => n.type === 'instance' && masters.has(n.componentId) && !exclude.has(n.id))
    .map((n) => n.id);
}

/** Master IDs in the subtree of `n`. */
export function mastersIn(n: AnyNode): Set<string> {
  return new Set(subtree(n).filter((x) => x.type !== 'board' && x.type !== 'instance' && x.component !== undefined).map((x) => x.id));
}

/**
 * Regular nodes produced by detach from the expansion `expanded` of `inst`: every master descendant gets a new ID;
 * slot content of `inst` (roots addressed by plain stored ids) is replaced by its stored nodes. `map` = address → new ID.
 */
export function detachedNode(doc: Doc, expanded: ExpandedChildNode, inst: InstanceNode, next: () => string): { node: ChildNode; map: Map<string, string>; fresh: string[] } {
  const stored = new Map<string, ChildNode>();
  for (const list of Object.values(inst.slots ?? {})) for (const c of list) stored.set(c.id, c);
  const map = new Map<string, string>();
  const fresh: string[] = [];
  const build = (n: ExpandedChildNode): ChildNode => {
    const keep = n.id !== inst.id && ID_PATTERN.test(n.id) ? stored.get(n.id) : undefined;
    if (keep) return host.structuredClone(keep);
    const id = next();
    map.set(n.id, id);
    fresh.push(id);
    const out = { ...host.structuredClone({ ...n, children: undefined }), id } as Record<string, unknown>;
    delete out.children;
    if (n.type === 'frame') out.children = n.children.map(build);
    built.push({ from: n.id, node: out as unknown as ChildNode });
    return out as unknown as ChildNode;
  };
  const built: { from: string; node: ChildNode }[] = [];
  const node = build(expanded);
  // A `scrollTo` inside the master meant the copy in this instance, which now has an ID of its own.
  const isRoot = copyRoots(doc);
  for (const b of built) retargetScroll(b.node, (id) => map.get(scrollTarget(b.from, id, (a) => map.has(a), isRoot) ?? ''));
  return { node, map, fresh };
}

/** Points the `scrollTo` actions of `n` at `next(nodeId)`, where it gives one. Returns the old list when it changed. */
function retargetScroll(n: AnyNode, next: (nodeId: string) => string | undefined): AnyNode['interactions'] {
  const old = n.interactions;
  const list = old?.map((i) => {
    const to = i.action.kind === 'scrollTo' ? next(i.action.nodeId) : undefined;
    return to === undefined ? i : { ...i, action: { kind: 'scrollTo' as const, nodeId: to } };
  });
  if (!old || !list || list.every((i, k) => i === old[k])) return undefined;
  n.interactions = list;
  return old;
}

/**
 * Maps override keys of other instances that pass through `instId` (`…/instId/x`), and master `binds`/`slots` and
 * `scrollTo` actions that point at `instId`, to the detach result IDs (`map`). Mutates in place; returns the restoring `update` ops (old values).
 */
export function remapAfterDetach(doc: Doc, instId: string, map: ReadonlyMap<string, string>): DocOp[] {
  const restore: DocOp[] = [];
  const root = map.get(instId);
  for (const n of allStored(doc)) {
    const scrolls = root ? retargetScroll(n, (id) => (id === instId ? root : undefined)) : undefined;
    if (scrolls) restore.push({ op: 'update', id: n.id, patch: { interactions: host.structuredClone(scrolls) } });
    if (n.type === 'instance' && n.id !== instId && n.overrides) {
      const old = n.overrides;
      let changed = false;
      const next: typeof old = {};
      for (const [key, patch] of Object.entries(old)) {
        const segs = key.split('/');
        const at = segs.indexOf(instId);
        const mapped = at >= 0 ? map.get(segs.slice(at).join('/')) : undefined;
        if (mapped) {
          next[[...segs.slice(0, at), mapped].join('/')] = patch;
          changed = true;
        } else next[key] = patch;
      }
      if (changed) {
        restore.push({ op: 'update', id: n.id, patch: { overrides: host.structuredClone(old) } });
        n.overrides = next;
      }
    }
    if (root && n.type !== 'board' && n.type !== 'instance' && n.component) {
      const c = n.component;
      const hits = c.props.some((p) => p.binds.some((b) => b.nodeId === instId)) || c.slots.some((s) => s.nodeId === instId);
      if (hits) {
        restore.push({ op: 'update', id: n.id, patch: { component: host.structuredClone(c) } });
        n.component = {
          props: c.props.map((p) => ({ ...p, binds: p.binds.map((b) => (b.nodeId === instId ? { ...b, nodeId: root } : b)) })) as typeof c.props,
          slots: c.slots.map((s) => (s.nodeId === instId ? { ...s, nodeId: root } : s)),
        };
      }
    }
  }
  return restore;
}

/** Maps `binds`/`slots` of a `duplicate` copy master (old ID → copy ID). */
export function remapComponentIds(n: AnyNode, map: ReadonlyMap<string, string>): void {
  if (n.type === 'board' || n.type === 'instance' || !n.component) return;
  const c = n.component;
  const m = (id: string) => map.get(id) ?? id;
  n.component = {
    props: c.props.map((p) => ({ ...p, binds: p.binds.map((b) => ({ ...b, nodeId: m(b.nodeId) })) })) as typeof c.props,
    slots: c.slots.map((s) => ({ ...s, nodeId: m(s.nodeId) })),
  };
}
