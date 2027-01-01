// Swap an instance's component (spec-swap-instance) and select all instances of the same component. Pure: computed from the
// stored document, the result is plain `DocOp` (`update` with a full patch), so undo is one step and core is unchanged.
//
// Content carry-over rules: what matches in the new component comes along, the rest is dropped (not left as orphan keys):
// - props: same name and type, and a valid value (enum option);
// - overrides: layer with the same name path (`carryOverridesByNamePath`), only properties valid on the target layer;
// - slot contents: same slot name;
// - instance name follows the new component while it is still the default name. Position and instance-owned keys are untouched.
import { applyLenient, carryOverridesByNamePath, masterForInstance, masterLayerIndex, type ChildNode, type DocOp, type InstanceNode, type LakarDocument } from '@lakar/schema';
import { instanceRootOf, isComposite, type ComponentInfo } from './componentModel.js';
import { findStored, masterDef } from './componentProps.js';

/** Stored instance ids when the whole selection is instances (instance contents excluded); otherwise empty. */
export function swappableInstances(info: ComponentInfo, ids: readonly string[]): string[] {
  return ids.length > 0 && ids.every((id) => info.instances.has(id)) ? [...ids] : [];
}

/** Master ids used by the selection: the master itself, an instance's master, or the master of the instance owning the content. */
export function selectionMasters(info: ComponentInfo, ids: readonly string[]): string[] {
  const out = new Set<string>();
  for (const id of ids) {
    const root = isComposite(id) ? instanceRootOf(id) : id;
    const master = info.masterById.has(root) ? root : (info.instances.get(root)?.componentId as string | undefined);
    if (!master || !info.masterById.has(master)) return [];
    out.add(master);
  }
  return [...out];
}

/** Masters containing stored node `id` (including through slot contents), same as the cycle edges of `componentIssues`. */
function enclosingMaster(info: ComponentInfo, id: string): string | undefined {
  for (let p = info.stored.get(id)?.parentId; p; p = info.stored.get(isComposite(p) ? instanceRootOf(p) : p)?.parentId) {
    const at = isComposite(p) ? instanceRootOf(p) : p;
    if (info.masterById.has(at)) return at;
  }
  return undefined;
}

/** Components that may be picked for instances `ids`: without those that would make a component contain itself. */
export function swapCandidates(info: ComponentInfo, ids: readonly string[]): readonly ComponentInfo['masters'][number][] {
  const hosts = new Set(ids.map((id) => enclosingMaster(info, id)).filter((x): x is string => x !== undefined));
  if (!hosts.size) return info.masters;
  /** Component → components that use it directly. */
  const usedBy = new Map<string, Set<string>>();
  for (const inst of info.instances.values()) {
    const host = enclosingMaster(info, inst.id);
    if (!host) continue;
    const cid = inst.componentId as string;
    (usedBy.get(cid) ?? usedBy.set(cid, new Set()).get(cid)!).add(host);
  }
  const blocked = new Set(hosts);
  for (const id of blocked) for (const user of usedBy.get(id) ?? []) blocked.add(user);
  return info.masters.filter((m) => !blocked.has(m.id));
}

const nonEmpty = <T extends object>(o: T): T | null => (Object.keys(o).length ? o : null);

/** Overrides carried to `target`: name path matches, without properties that are invalid on the target layer. */
function carryOverrides(doc: LakarDocument, inst: InstanceNode, source: ChildNode, target: ChildNode): Record<string, Record<string, unknown>> {
  const { overrides } = carryOverridesByNamePath({
    sourceMaster: source,
    targetMaster: target,
    sourceAnchorId: inst.componentId,
    targetAnchorId: target.id,
    overrides: (inst.overrides ?? {}) as Record<string, Record<string, unknown>>,
    resolveInstance: (n) => masterForInstance(doc, n),
  });
  const layers = masterLayerIndex(target).byId;
  const out: Record<string, Record<string, unknown>> = {};
  for (const [key, patch] of Object.entries(overrides)) {
    const layer = layers.get(key)?.node;
    // Key into a nested instance (`J/U`): the component is the same, so its properties stay valid.
    if (!layer) {
      out[key] = patch;
      continue;
    }
    const { children: _children, component: _component, ...flat } = layer as unknown as Record<string, unknown>;
    const bad = new Set(applyLenient(flat as Parameters<typeof applyLenient>[0], patch));
    const kept = Object.fromEntries(Object.entries(patch).filter(([prop]) => !bad.has(prop)));
    if (Object.keys(kept).length) out[key] = kept;
  }
  return out;
}

/** Visit the ids of stored node `n` and its descendants, including slot contents. */
function visitIds(n: { id: string; children?: unknown; slots?: unknown }, visit: (id: string) => void): void {
  visit(n.id);
  const lists = [n.children, ...Object.values((n.slots ?? {}) as Record<string, unknown>)];
  for (const list of lists) if (Array.isArray(list)) for (const c of list) visitIds(c as { id: string }, visit);
}

export type SwapResult = { ops: DocOp[]; label: string; /** Number of instances whose slot contents have no place in the new component. */ lostSlots: number };

/** Ops swapping components `ids` → `masterId`; instances already using that component are skipped. */
export function swapOps(doc: LakarDocument, info: ComponentInfo, ids: readonly string[], masterId: string): SwapResult | { error: string } {
  const target = findStored(doc, masterId) as unknown as ChildNode | undefined;
  const def = masterDef(doc, masterId);
  if (!target || !def) return { error: 'This component no longer exists' };
  if (!swapCandidates(info, ids).some((m) => m.id === masterId)) return { error: "A component can't contain an instance of itself" };
  const ops: DocOp[] = [];
  const names: string[] = [];
  let lostSlots = 0;
  // Document order (outer first): the outer instance's `slots` patch carries the old contents, so instances inside are swapped after it.
  const picked = new Set(ids);
  const gone = new Set<string>();
  const forget = (n: { id: string }) => visitIds(n, (id) => gone.add(id));
  for (const [id, raw] of info.instances) {
    if (!picked.has(id) || gone.has(id)) continue;
    const inst = raw as unknown as InstanceNode;
    const source = masterForInstance(doc, inst);
    if (inst.componentId === masterId && (!source || source.id === masterId)) continue;
    const given = Object.entries(inst.props ?? {});
    const props = given.filter(([name, value]) => {
      const p = def.props.find((x) => x.name === name);
      const was = source?.component?.props.find((x) => x.name === name);
      if (!p || (was && was.type !== p.type)) return false;
      if (p.type === 'boolean') return typeof value === 'boolean';
      return typeof value === 'string' && (p.type !== 'enum' || p.options.includes(value));
    });
    const filled = Object.entries(inst.slots ?? {});
    const slots = filled.filter(([name]) => def.slots.some((s) => s.name === name));
    const lost = filled.filter(([name]) => !def.slots.some((s) => s.name === name)).flatMap(([, list]) => list);
    lost.forEach(forget);
    if (lost.length) lostSlots++;
    const patch: Record<string, unknown> = { componentId: masterId };
    if (inst.variant !== undefined) patch.variant = null;
    if (props.length < given.length) patch.props = nonEmpty(Object.fromEntries(props));
    if (slots.length < filled.length) patch.slots = nonEmpty(Object.fromEntries(slots));
    if (inst.overrides !== undefined) patch.overrides = source ? nonEmpty(carryOverrides(doc, inst, source, target)) : null;
    const oldNames = [info.masterById.get(inst.componentId)?.name, source?.name];
    if (oldNames.includes(inst.name) && inst.name !== target.name) patch.name = target.name;
    ops.push({ op: 'update', id, patch } as DocOp);
    names.push(inst.name);
  }
  return { ops, label: ops.length === 1 ? `Swap ${names[0]} for ${target.name}` : `Swap ${ops.length} instances for ${target.name}`, lostSlots };
}

export type InstancePick = {
  /** Target page and the instances selected there. */
  pageId: string;
  ids: string[];
  /** Instances on other pages, and those skipped because they are hidden or locked (on the target page). */
  elsewhere: number;
  skipped: number;
};

/**
 * All instances of components `masterIds` on page `pageId`; if none, on the first page that has some (e.g. a master
 * on the Components page). Hidden or locked layers are skipped, like "Select all".
 */
export function pickInstances(doc: LakarDocument, masterIds: readonly string[], pageId: string | undefined): InstancePick | undefined {
  type Raw = Record<string, unknown> & { id: string; children?: Raw[]; slots?: Record<string, Raw[]> };
  const want = new Set(masterIds);
  const pages = doc.pages.map((page) => {
    const ids: string[] = [];
    let skipped = 0;
    const walk = (n: Raw, off: boolean) => {
      const skip = off || n.hidden === true || n.locked === true;
      if (n.type === 'instance' && want.has(n.componentId as string)) {
        if (skip) skipped++;
        else ids.push(n.id);
      }
      for (const c of n.children ?? []) walk(c, skip);
      for (const list of Object.values(n.slots ?? {})) for (const c of list ?? []) walk(c, skip);
    };
    for (const b of page.children as unknown as Raw[]) walk(b, false);
    return { pageId: page.id, ids, skipped };
  });
  const hit = pages.find((p) => p.pageId === pageId && p.ids.length > 0) ?? pages.find((p) => p.ids.length > 0);
  if (!hit) return undefined;
  const elsewhere = pages.reduce((n, p) => (p === hit ? n : n + p.ids.length + p.skipped), 0);
  return { ...hit, elsewhere };
}

/** Message after selecting; undefined when all instances are selected on the open page. */
export function pickText(pick: InstancePick, pageName: string, moved: boolean): string | undefined {
  const more = [pick.elsewhere ? `${pick.elsewhere} more on other pages` : '', pick.skipped ? `${pick.skipped} hidden or locked` : ''].filter(Boolean);
  if (!moved && !more.length) return undefined;
  return [`Selected ${pick.ids.length} instance${pick.ids.length === 1 ? '' : 's'}${moved ? ` on ${pageName}` : ''}`, ...more].join(' · ');
}
