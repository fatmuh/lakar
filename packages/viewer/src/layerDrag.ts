// Drag baris panel Layers (paritas Figma): baris dilepas di atas/bawah baris lain (urutan di parent baris itu) atau
// di tengah baris kontainer (jadi anak terakhirnya). Fungsi murni atas geometri halaman (`GeoNode` dari canvas):
// menghasilkan op `move` (+ `update` posisi saat pindah parent) yang di-commit Viewer sebagai satu langkah undo.
import type { DocOp } from '@lakar/schema';
import { indexGeo, isLockedContainer, isPageRoot, reparentOps, type GeoNode } from './gesture.js';

/** Posisi lepas relatif baris tujuan. */
export type LayerDropZone = 'before' | 'after' | 'inside';

const rnd = (n: number) => Math.round(n);
const isFlow = (n: GeoNode) => n.layout === 'row' || n.layout === 'column' || n.layout === 'grid';
/** Kontainer yang bisa menerima anak lewat Layers: board dan frame biasa (bukan instance/isi instance). */
export const acceptsChildren = (n: GeoNode): boolean => (n.type === 'board' || n.type === 'frame') && !isLockedContainer(n);
/** Baris yang bisa di-drag: node tersimpan (bukan isi instance beralamat komposit). */
export const draggableLayer = (id: string): boolean => !id.includes('/');

/**
 * Zona lepas dari posisi pointer pada baris (0 = tepi atas, 1 = tepi bawah): kontainer punya zona tengah `inside`
 * (25–75%), baris lain dibagi dua. Board selalu `inside` untuk node biasa (board tidak bisa jadi saudara node).
 */
export function dropZone(ratio: number, container: boolean): LayerDropZone {
  if (container) return ratio < 0.25 ? 'before' : ratio > 0.75 ? 'after' : 'inside';
  return ratio < 0.5 ? 'before' : 'after';
}

/**
 * Op untuk melepas `dragId` pada `targetId` di `zone`. undefined = tidak boleh (mis. ke dalam dirinya sendiri, ke
 * isi instance, board ke dalam node); [] = posisi akhir sama (tanpa tulis).
 */
export function layerDropOps(scene: readonly GeoNode[], dragId: string, targetId: string, zone: LayerDropZone): DocOp[] | undefined {
  const idx = indexGeo(scene as GeoNode[]);
  const n = idx.get(dragId);
  const t = idx.get(targetId);
  if (!n || !t || n.id === t.id || !draggableLayer(n.id) || !draggableLayer(t.id)) return undefined;
  // Urutan akar halaman (board dan node bebas v20): move(id, null, index akhir) di antara anak halaman.
  const pageOrder = (): DocOp[] => {
    const from = scene.indexOf(n);
    const to = scene.indexOf(t) + (zone === 'after' ? 1 : 0);
    const final = from < to ? to - 1 : to;
    return final === from ? [] : [{ op: 'move', id: n.id, parentId: null, index: final }];
  };
  if (n.type === 'board') {
    // Board hanya di tingkat halaman: diurutkan sebelum/sesudah akar halaman lain.
    if (!isPageRoot(t) || zone === 'inside') return undefined;
    return pageOrder();
  }
  // Node bebas sebelum/sesudah board: tetap di tingkat halaman (urutan), bukan masuk ke board.
  if (isPageRoot(n) && isPageRoot(t) && zone !== 'inside') return pageOrder();
  if (isPageRoot(t) && t.type !== 'board' && zone !== 'inside') {
    // Sebelum/sesudah node bebas: ikut tingkat halaman. Node bebas → urutan; anak board → keluar jadi node bebas.
    const ops = reparentOps(n, n.box, { kind: 'page' });
    const index = scene.indexOf(t) + (zone === 'after' ? 1 : 0);
    return ops.map((op) => (op.op === 'move' ? { ...op, index } : op));
  }
  let parent: GeoNode | undefined;
  let index: number | undefined;
  if (zone === 'inside' || t.type === 'board') {
    if (!acceptsChildren(t)) return undefined;
    parent = t;
  } else {
    parent = t.parentId ? idx.get(t.parentId) : undefined;
    if (!parent || !acceptsChildren(parent)) return undefined;
    index = parent.children.indexOf(t) + (zone === 'after' ? 1 : 0);
  }
  for (let p: GeoNode | undefined = parent; p; p = p.parentId ? idx.get(p.parentId) : undefined) if (p.id === n.id) return undefined;
  const same = parent.id === n.parentId;
  if (same) {
    const from = parent.children.indexOf(n);
    const final = index === undefined ? parent.children.length - 1 : from < index ? index - 1 : index;
    return final === from ? [] : [{ op: 'move', id: n.id, parentId: parent.id, index: final }];
  }
  const ops: DocOp[] = [{ op: 'move', id: n.id, parentId: parent.id, ...(index !== undefined ? { index } : {}) }];
  // Pindah parent: ke auto layout → ikut flow; ke frame 'none'/board → absolute di posisi visualnya sekarang.
  if (isFlow(parent)) {
    if (n.absolute) ops.push({ op: 'update', id: n.id, patch: { position: null, x: null, y: null } });
  } else ops.push({ op: 'update', id: n.id, patch: { position: 'absolute', x: rnd(n.box.x - parent.box.x), y: rnd(n.box.y - parent.box.y) } });
  return ops;
}
