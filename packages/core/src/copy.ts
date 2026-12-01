// Salinan subtree dengan ID baru (spec-paste-id-uniqueness): satu pintu untuk SEMUA jalur yang menduplikasi
// node — op `duplicate` dan paste clipboard internal (daemon `kind:'lakar'`). Invarian: setiap node salinan,
// termasuk anak bersarang dan isi slot instance (`slots.<nama>.<i>`), mendapat ID baru; ref yang menunjuk ke
// dalam subtree yang disalin ditulis ulang konsisten lewat peta idLama → idBaru; ref ke luar dibiarkan. Tanpa IO.
import type { AnyNode, LakarDocument as Doc } from '@lakar/schema';
import { allStored, remapComponentIds } from './components.js';
import { host } from './host.js';
import { collectIds } from './ids.js';
import { subtree } from './tree.js';

/** Sumber ID baru (mis. `IdAllocator` transaksi/dokumen tujuan). */
export type IdSource = { next(): string };

export type RemapOptions = {
  /**
   * Dokumen tujuan salinan. Bila diisi: (1) ref penunjuk (`componentId` instance, kunci `overrides`) yang
   * sumbernya TIDAK ada di tujuan tetapi ikut tersalin dipetakan ke salinan (paste antar-dokumen master+instance);
   * (2) master varian salinan yang kombinasi `variantOf`-nya sudah dipakai di tujuan dilepas dari set-nya
   * (kombinasi varian wajib unik); (3) instance yang master-nya tidak ada di tujuan maupun salinan dilaporkan di
   * `missing`. Tanpa `doc`: semua sumber dianggap masih ada (salinan di dokumen yang sama).
   */
  doc?: Doc;
};

export type RemapResult<T extends AnyNode> = {
  /** Salinan dalam (input tidak dimutasi). */
  node: T;
  /** idLama → idBaru untuk setiap node salinan (pre-order, termasuk isi slot). */
  map: Map<string, string>;
  /** ID baru urut pre-order (sama dengan nilai `map`). */
  fresh: string[];
  /** ID (baru) master salinan yang `variantOf`-nya dilepas karena kombinasinya sudah dipakai. */
  released: string[];
  /** Instance salinan yang master-nya tidak ada di `doc` tujuan maupun di salinan (hanya bila `doc` diisi). */
  missing: { id: string; name: string; componentId: string }[];
};

/** Kunci set+kombinasi varian (entri diurut agar {a,b} ≡ {b,a}), sama dengan validasi skema. */
const variantKey = (v: { set: string; props: Record<string, unknown> }) =>
  `${v.set}\n${Object.keys(v.props)
    .sort()
    .map((k) => `${k}=${String(v.props[k])}`)
    .join('\n')}`;

const isMaster = (n: AnyNode): n is Exclude<AnyNode, { type: 'board' } | { type: 'instance' }> => n.type !== 'board' && n.type !== 'instance' && n.component !== undefined;

/**
 * Salin `node` beserta seluruh subtree-nya (anak + isi slot) dengan ID baru dari `alloc`, lalu tulis ulang ref
 * internal: `component.props[].binds[].nodeId`/`component.slots[].nodeId` master salinan, `interactions[]
 * .action.boardId` (navigate) yang menunjuk node salinan. `componentId` instance ke master yang masih ada di
 * tujuan TIDAK diubah (instance baru tetap menunjuk master lama, beserta kunci override-nya).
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
  /** Ref penunjuk: dipetakan hanya bila targetnya ikut tersalin DAN sumbernya tidak ada di tujuan. */
  const pointer = (id: string) => (present && !present.has(id) ? (map.get(id) ?? id) : id);
  for (const n of nodes) {
    // Bind/slot master selalu menunjuk ke dalam master itu sendiri → selalu ke salinan.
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
