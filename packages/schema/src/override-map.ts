// Internal override algebra (spec-override-engine, phase 1): a flat per-property logical form on top of the nested
// storage, which stays the document format. Also master name paths for variant carry, and
// computation of descendant override keys for subtree reset. Pure: no IO, input not mutated.
import type { ChildNode, InstanceNode } from './nodes.js';

/** Stored/legacy override map: layer key → property patch. */
export type OverrideMap = Record<string, Record<string, unknown>>;
/** Flat logical key `<layerKey>|<prop>`; internal/diagnostic form only, not the file format. */
export type FlatOverrideKey = string;
/** Resolver of the effective master of a nested instance (already accounts for that instance's variant). */
export type ResolveInstanceMaster = (instance: InstanceNode) => ChildNode | undefined;

/** Name-path token for the master root (not the root layer name, so renaming the root does not break the carry). */
export const ROOT_NAME_PATH = Object.freeze(['<root>'] as const);

/** Splits nested overrides into flat per-property entries. Input order is kept; `null` stays an override value. */
export function flattenOverrides(overrides: OverrideMap | undefined): Map<FlatOverrideKey, unknown> {
  const out = new Map<FlatOverrideKey, unknown>();
  for (const [layerKey, patch] of Object.entries(overrides ?? {})) {
    for (const [prop, value] of Object.entries(patch)) out.set(`${layerKey}|${prop}`, value);
  }
  return out;
}

/** Splits a flat key into layer and property. */
export function splitFlatOverrideKey(key: FlatOverrideKey): { layerKey: string; prop: string } {
  const at = key.indexOf('|');
  return { layerKey: key.slice(0, at), prop: key.slice(at + 1) };
}

/** Groups flat entries into the nested form for the viewer/codegen/API compatibility boundary. */
export function groupOverrides(flat: ReadonlyMap<FlatOverrideKey, unknown>): OverrideMap {
  const out: OverrideMap = {};
  for (const [flatKey, value] of flat) {
    const { layerKey, prop } = splitFlatOverrideKey(flatKey);
    (out[layerKey] ??= {})[prop] = value;
  }
  return out;
}

/** Merges nested maps per property; the later map wins for the same `(layerKey, prop)`. */
export function mergeOverrideMaps(...maps: readonly (OverrideMap | undefined)[]): Map<FlatOverrideKey, unknown> {
  const out = new Map<FlatOverrideKey, unknown>();
  for (const map of maps) for (const [key, value] of flattenOverrides(map)) out.set(key, value);
  return out;
}

/** Deterministic name path of one layer (array of segments; names containing the separator need no escaping). */
export type NamePath = readonly string[];

export type MasterLayer = {
  node: ChildNode;
  path: NamePath;
};

export type MasterLayerIndex = {
  byId: Map<string, MasterLayer>;
  byPath: Map<string, ChildNode>;
};

/** Internal name-path map key (serialized only for the Map; matching is conceptually still on arrays). */
const pathKey = (path: NamePath): string => JSON.stringify(path);
/** Diagnostic name-path label; not the matching format. */
export const namePathLabel = (path: NamePath): string => path.join('/');

const childrenOf = (node: ChildNode): ChildNode[] => (node.type === 'frame' ? node.children : []);

/**
 * Master layer index for variant carry. A nested instance is one leaf layer: its component content is not
 * part of the outer master structure, so only its instance prefix moves with the outer carry.
 * Duplicate names among siblings get the suffix `#2`, `#3`, … in stored order.
 */
export function masterLayerIndex(master: ChildNode): MasterLayerIndex {
  const byId = new Map<string, MasterLayer>();
  const byPath = new Map<string, ChildNode>();
  const put = (node: ChildNode, path: NamePath) => {
    byId.set(node.id, { node, path });
    byPath.set(pathKey(path), node);
  };
  put(master, ROOT_NAME_PATH);
  const walk = (children: readonly ChildNode[], prefix: readonly string[]) => {
    const counts = new Map<string, number>();
    for (const child of children) {
      const n = (counts.get(child.name) ?? 0) + 1;
      counts.set(child.name, n);
      const segment = n === 1 ? child.name : `${child.name}#${n}`;
      const path = Object.freeze([...prefix, segment]);
      put(child, path);
      if (child.type === 'frame') walk(child.children, path);
    }
  };
  if (master.type === 'frame') walk(master.children, ROOT_NAME_PATH);
  return { byId, byPath };
}

const variantSetOf = (node: ChildNode): string | undefined => {
  const vo = (node as { variantOf?: { set?: unknown } }).variantOf;
  return typeof vo?.set === 'string' ? vo.set : undefined;
};

const MAX_COMPONENT_DEPTH = 64;

type CarryDrop = { key: string; reason: 'source-missing' | 'target-missing' | 'nested-mismatch' };

export type VariantCarryResult = {
  /** Overrides in target master coordinates; storage stays nested. */
  overrides: OverrideMap;
  /** Layer entries whose key did not change. */
  kept: number;
  /** Layer entries moved to a different target key (root canonicalization included). */
  moved: number;
  /** Source entries without a counterpart that are dropped from the active map (undo inverse restores them exactly). */
  dropped: CarryDrop[];
};

/**
 * Translates overrides when the source and target masters are in one variant set. Matching uses
 * name paths; the root is rewritten to the canonical key `targetAnchorId` (the instance `componentId` after the op).
 * For nested instances, the prefix moves only when the target instance on the same name path refers to the same
 * componentId. When the effective nested master also changes within one variant set, the inside is translated
 * recursively by the same rules; when the effective master is the same, the inside is kept after validation.
 */
export function carryOverridesByNamePath(args: {
  sourceMaster: ChildNode;
  targetMaster: ChildNode;
  sourceAnchorId: string;
  targetAnchorId: string;
  overrides: OverrideMap;
  resolveInstance: ResolveInstanceMaster;
}): VariantCarryResult {
  const { sourceMaster, targetMaster, sourceAnchorId, targetAnchorId, overrides, resolveInstance } = args;
  const cache = new WeakMap<ChildNode, MasterLayerIndex>();
  const index = (master: ChildNode) => {
    const hit = cache.get(master);
    if (hit) return hit;
    const made = masterLayerIndex(master);
    cache.set(master, made);
    return made;
  };

  const keyExists = (master: ChildNode, key: string, depth: number): boolean => {
    if (depth > MAX_COMPONENT_DEPTH) return false;
    const [head, ...rest] = key.split('/');
    const hit = index(master).byId.get(head ?? '');
    if (!hit) return false;
    if (rest.length === 0) return true;
    if (hit.node.type !== 'instance') return false;
    const inner = resolveInstance(hit.node);
    return inner !== undefined && keyExists(inner, rest.join('/'), depth + 1);
  };

  const translateInside = (source: ChildNode, target: ChildNode, key: string, depth: number): string | undefined => {
    if (depth > MAX_COMPONENT_DEPTH) return undefined;
    const [head, ...rest] = key.split('/');
    const sourceHit = index(source).byId.get(head ?? '');
    if (!sourceHit) return undefined;
    const targetNode = index(target).byPath.get(pathKey(sourceHit.path));
    if (!targetNode) return undefined;
    if (rest.length === 0) return targetNode.id;
    if (sourceHit.node.type !== 'instance' || targetNode.type !== 'instance') return undefined;
    if (sourceHit.node.componentId !== targetNode.componentId) return undefined;
    const sourceInner = resolveInstance(sourceHit.node);
    const targetInner = resolveInstance(targetNode);
    if (!sourceInner || !targetInner) return undefined;
    const innerKey = rest.join('/');
    if (sourceInner.id === targetInner.id) {
      return keyExists(sourceInner, innerKey, depth + 1) ? `${targetNode.id}/${innerKey}` : undefined;
    }
    const sourceSet = variantSetOf(sourceInner);
    if (sourceSet === undefined || sourceSet !== variantSetOf(targetInner)) return undefined;
    const movedInner = translateInside(sourceInner, targetInner, innerKey, depth + 1);
    return movedInner === undefined ? undefined : `${targetNode.id}/${movedInner}`;
  };

  const out: OverrideMap = {};
  const dropped: CarryDrop[] = [];
  let kept = 0;
  let moved = 0;
  for (const [key, patch] of Object.entries(overrides)) {
    let nextKey: string | undefined;
    let drop: CarryDrop['reason'] | undefined;
    if (key === sourceAnchorId || key === sourceMaster.id) {
      nextKey = targetAnchorId;
    } else {
      const [head, ...rest] = key.split('/');
      const sourceHit = index(sourceMaster).byId.get(head ?? '');
      if (!sourceHit) drop = 'source-missing';
      else {
        const targetNode = index(targetMaster).byPath.get(pathKey(sourceHit.path));
        if (!targetNode) drop = 'target-missing';
        else if (rest.length === 0) nextKey = targetNode.id;
        else {
          const movedNested = translateInside(sourceMaster, targetMaster, key, 0);
          if (movedNested !== undefined) nextKey = movedNested;
          else drop = 'nested-mismatch';
        }
      }
    }
    if (nextKey === undefined) {
      dropped.push({ key, reason: drop ?? 'source-missing' });
      continue;
    }
    if (nextKey === key) kept += 1;
    else moved += 1;
    // Alias collisions (e.g. root anchor + root master id) merge per property: the later entry wins,
    // same as the order nested overrides are applied at expansion.
    const targetPatch = (out[nextKey] ??= {});
    for (const [prop, value] of Object.entries(patch)) targetPatch[prop] = value;
  }
  return { overrides: out, kept, moved, dropped };
}

/**
 * Target override key and all its descendants in the effective master structure. Normal Lakar keys are not
 * hierarchical by frame (all master layers use flat ids), so descendants are computed from the master tree and
 * nested components, not from string prefixes. `layerKey = master.id` means the whole master subtree.
 */
export function subtreeLayerKeys(master: ChildNode, layerKey: string, resolveInstance: ResolveInstanceMaster): Set<string> {
  const parent = new Map<string, string | undefined>();
  const visitChildren = (children: readonly ChildNode[], keyPrefix: string, parentKey: string, depth: number) => {
    if (depth > MAX_COMPONENT_DEPTH) return;
    for (const child of children) {
      const key = keyPrefix ? `${keyPrefix}/${child.id}` : child.id;
      parent.set(key, parentKey);
      if (child.type === 'frame') visitChildren(child.children, keyPrefix, key, depth);
      else if (child.type === 'instance') {
        const inner = resolveInstance(child);
        if (inner) visitChildren(childrenOf(inner), key, key, depth + 1);
      }
    }
  };
  visitChildren(childrenOf(master), '', master.id, 0);
  if (layerKey === master.id) return new Set([master.id, ...parent.keys()]);
  if (!parent.has(layerKey)) return new Set();
  const out = new Set<string>([layerKey]);
  for (const key of parent.keys()) {
    const seen = new Set<string>();
    let at = parent.get(key);
    while (at !== undefined && !seen.has(at)) {
      if (at === layerKey) {
        out.add(key);
        break;
      }
      seen.add(at);
      at = parent.get(at);
    }
  }
  return out;
}
