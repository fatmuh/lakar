// Aljabar override internal (spec-override-engine, fase 1): representasi logis pipih per properti di atas
// penyimpanan nested yang tetap menjadi format dokumen. Juga name-path master untuk carry variant dan
// penghitungan turunan kunci override untuk reset subtree. Murni: tanpa IO, input tidak dimutasi.
import type { ChildNode, InstanceNode } from './nodes.js';

/** Peta override tersimpan/legacy: kunci layer → patch properti. */
export type OverrideMap = Record<string, Record<string, unknown>>;
/** Kunci logis pipih `<layerKey>|<prop>`; hanya bentuk internal/diagnostik, bukan format file. */
export type FlatOverrideKey = string;
/** Resolver master efektif instance bersarang (sudah memperhitungkan variant instance itu). */
export type ResolveInstanceMaster = (instance: InstanceNode) => ChildNode | undefined;

/** Token name-path untuk akar master (bukan nama layer root, supaya rename root tidak memutus carry). */
export const ROOT_NAME_PATH = Object.freeze(['<root>'] as const);

/** Urai nested override ke entri pipih per properti. Urutan input dipertahankan; `null` tetap nilai override. */
export function flattenOverrides(overrides: OverrideMap | undefined): Map<FlatOverrideKey, unknown> {
  const out = new Map<FlatOverrideKey, unknown>();
  for (const [layerKey, patch] of Object.entries(overrides ?? {})) {
    for (const [prop, value] of Object.entries(patch)) out.set(`${layerKey}|${prop}`, value);
  }
  return out;
}

/** Pisahkan kunci pipih menjadi layer dan properti. */
export function splitFlatOverrideKey(key: FlatOverrideKey): { layerKey: string; prop: string } {
  const at = key.indexOf('|');
  return { layerKey: key.slice(0, at), prop: key.slice(at + 1) };
}

/** Kelompokkan entri pipih ke bentuk nested untuk batas kompatibilitas viewer/codegen/API. */
export function groupOverrides(flat: ReadonlyMap<FlatOverrideKey, unknown>): OverrideMap {
  const out: OverrideMap = {};
  for (const [flatKey, value] of flat) {
    const { layerKey, prop } = splitFlatOverrideKey(flatKey);
    (out[layerKey] ??= {})[prop] = value;
  }
  return out;
}

/** Gabungkan peta nested per properti; peta belakangan menang untuk `(layerKey, prop)` yang sama. */
export function mergeOverrideMaps(...maps: readonly (OverrideMap | undefined)[]): Map<FlatOverrideKey, unknown> {
  const out = new Map<FlatOverrideKey, unknown>();
  for (const map of maps) for (const [key, value] of flattenOverrides(map)) out.set(key, value);
  return out;
}

/** Name-path deterministik satu layer (array segmen; nama yang mengandung pemisah tidak perlu escaping). */
export type NamePath = readonly string[];

export type MasterLayer = {
  node: ChildNode;
  path: NamePath;
};

export type MasterLayerIndex = {
  byId: Map<string, MasterLayer>;
  byPath: Map<string, ChildNode>;
};

/** Kunci map internal name-path (serialisasi hanya untuk Map; pencocokan konseptual tetap array). */
const pathKey = (path: NamePath): string => JSON.stringify(path);
/** Label diagnostik name-path; bukan format pencocokan. */
export const namePathLabel = (path: NamePath): string => path.join('/');

const childrenOf = (node: ChildNode): ChildNode[] => (node.type === 'frame' ? node.children : []);

/**
 * Indeks layer master untuk carry variant. Nested instance adalah satu layer daun: isi komponennya bukan
 * bagian struktur master luar, sehingga hanya prefix instance-nya yang ikut dipindah oleh carry luar.
 * Nama duplikat di antara sibling mendapat suffix `#2`, `#3`, … sesuai urutan tersimpan.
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
  /** Override dalam koordinat master target; penyimpanan tetap nested. */
  overrides: OverrideMap;
  /** Entri layer yang kuncinya tidak berubah. */
  kept: number;
  /** Entri layer yang dipindahkan ke kunci target berbeda (termasuk kanonisasi root). */
  moved: number;
  /** Entri sumber yang tidak punya padanan dan dikeluarkan dari map aktif (undo-inverse memulihkan persis). */
  dropped: CarryDrop[];
};

/**
 * Terjemahkan override saat master sumber dan target berada dalam satu variant set. Pencocokan memakai
 * name-path; root ditulis ulang ke kunci kanonik `targetAnchorId` (`componentId` instance sesudah op).
 * Untuk nested instance, prefix dipindah hanya bila instance target pada name-path sama merujuk componentId
 * yang sama. Bila master efektif nested juga berpindah dalam satu variant set, bagian dalam diterjemahkan
 * rekursif dengan aturan yang sama; bila master efektifnya sama, bagian dalam dipertahankan setelah divalidasi.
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
    // Tabrakan alias (mis. root anchor + root master id) digabung per properti: entri belakangan menang,
    // sama dengan urutan penerapan override nested pada ekspansi.
    const targetPatch = (out[nextKey] ??= {});
    for (const [prop, value] of Object.entries(patch)) targetPatch[prop] = value;
  }
  return { overrides: out, kept, moved, dropped };
}

/**
 * Kunci override target beserta seluruh turunannya dalam struktur master efektif. Kunci normal Lakar tidak
 * hierarkis menurut frame (semua layer master memakai id datar), jadi turunan dihitung dari tree master dan
 * komponen nested — bukan prefix string. `layerKey = master.id` berarti seluruh subtree master.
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
