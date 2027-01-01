// Matematika gestur canvas editor (editor-canvas story 4, desain bagian 05): hit-test pohon kotak, target klik per
// scope seleksi, marquee, resize 8 handle, skala multi-seleksi, indeks reorder anak flow, dan op hasil gestur.
// Murni: tanpa DOM dan tanpa IO. Semua kotak dalam koordinat halaman (board.x + posisi di board), satuan dokumen.
import type { DocOp } from '@lakar/schema';

/** Bulat ke integer tanpa -0. */
const rnd = (v: number): number => Math.round(v) + 0;

export type Box = { x: number; y: number; w: number; h: number };
export type Point = { x: number; y: number };
export type FlowLayout = 'row' | 'column';

/** Node terukur. `layout` = tata letak anaknya (board = kolom, frame = `layout ?? 'none'`; daun tanpa layout). */
export type GeoNode = {
  id: string;
  type: string;
  name: string;
  box: Box;
  parentId: string | undefined;
  /** Board atau node absolute (`position:'absolute'` / anak frame `none`): digeser lewat x/y. */
  absolute: boolean;
  /** x/y tersimpan (board: posisi di halaman; anak absolute: relatif parent; flow: 0). */
  x: number;
  y: number;
  layout: FlowLayout | 'grid' | 'none' | undefined;
  children: GeoNode[];
  /** Master atau instance tersimpan (epic komponen story 4); isi instance = alamat komposit (id memuat `/`). */
  component?: 'master' | 'instance' | undefined;
  /** Ukuran tersimpan `fill` per sumbu: dibekukan ke ukuran terukur saat node jadi node bebas (tanpa parent). */
  fill?: { w: boolean; h: boolean } | undefined;
  /** Status layer tersimpan (v20): tersembunyi/terkunci dilewati hit-test kanvas; flip untuk toggle. */
  hidden?: boolean | undefined;
  locked?: boolean | undefined;
  flipX?: boolean | undefined;
  flipY?: boolean | undefined;
  /** How much the layer's v26 `transform` stretches it: `box` is what shows, the stored size is `box / scale`. */
  scale?: { x: number; y: number } | undefined;
  /** Rotasi tersimpan (derajat) — titik awal gestur putar di sudut seleksi. */
  rotation?: number | undefined;
};

/** Normalisasi sudut ke (-180, 180]. */
export const normAngle = (deg: number): number => {
  const a = (((deg + 180) % 360) + 360) % 360 - 180;
  return a === -180 ? 180 : a;
};

/**
 * Sudut putar gestur (Figma: kursor di luar sudut seleksi): Δ dari sudut awal `a0` ke titik `p` mengelilingi `c`.
 * Shift = total rotasi (`base` + Δ) dibulatkan ke kelipatan 15°. Hasil Δ dibulatkan 0.01°.
 */
export function rotateDelta(c: Point, a0: number, p: Point, base: number, snap: boolean): number {
  const a = (Math.atan2(p.y - c.y, p.x - c.x) * 180) / Math.PI;
  let d = normAngle(a - a0);
  if (snap) d = Math.round((base + d) / 15) * 15 - base;
  return Math.round(d * 100) / 100;
}

/** Tidak bisa dipilih di kanvas (Figma): tersembunyi atau terkunci — beserta turunannya. */
export const isUnpickable = (n: GeoNode): boolean => n.hidden === true || n.locked === true;

/** Akar halaman: board atau node bebas (v20) — posisinya koordinat halaman, tanpa parent. */
export const isPageRoot = (n: GeoNode): boolean => n.parentId === undefined;

/** Node yang isinya bukan node tersimpan: instance (akar) dan isi instance (alamat komposit, AD-12). */
export const isLockedContainer = (n: GeoNode): boolean => n.component === 'instance' || n.id.includes('/');

export type Handle = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';
export const HANDLES: readonly Handle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];

export const containsPoint = (b: Box, p: Point): boolean => p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h;
export const intersects = (a: Box, b: Box): boolean => a.x <= b.x + b.w && b.x <= a.x + a.w && a.y <= b.y + b.h && b.y <= a.y + a.h;
export const containsBox = (outer: Box, inner: Box): boolean => inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.w <= outer.x + outer.w && inner.y + inner.h <= outer.y + outer.h;

/** Kotak dari dua titik (marquee). */
export const boxFrom = (a: Point, b: Point): Box => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) });

export function unionBox(boxes: readonly Box[]): Box | undefined {
  if (!boxes.length) return undefined;
  const x = Math.min(...boxes.map((b) => b.x));
  const y = Math.min(...boxes.map((b) => b.y));
  const r = Math.max(...boxes.map((b) => b.x + b.w));
  const btm = Math.max(...boxes.map((b) => b.y + b.h));
  return { x, y, w: r - x, h: btm - y };
}

/** id → node untuk seluruh pohon. */
export function indexGeo(roots: readonly GeoNode[]): Map<string, GeoNode> {
  const out = new Map<string, GeoNode>();
  const walk = (n: GeoNode) => {
    out.set(n.id, n);
    n.children.forEach(walk);
  };
  roots.forEach(walk);
  return out;
}

/**
 * Jalur hit dari board ke node terdalam yang memuat `p`. Di tiap tingkat menang anak terakhir yang memuat titik
 * (dilukis paling atas). Board meng-clip: anak di luar kotak board tidak kena.
 */
export function hitPath(boards: readonly GeoNode[], p: Point): GeoNode[] {
  const top = (list: readonly GeoNode[]) => {
    for (let i = list.length - 1; i >= 0; i--) if (!isUnpickable(list[i]!) && containsPoint(list[i]!.box, p)) return list[i];
    return undefined;
  };
  const path: GeoNode[] = [];
  let cur = top(boards);
  while (cur) {
    path.push(cur);
    cur = top(cur.children);
  }
  return path;
}

export type PickMode = 'scope' | 'deep' | 'enter';

/**
 * Target klik dari jalur hit. `deep` (Ctrl/⌘) = terdalam. `enter` (dobel-klik) = anak node terpilih di jalur.
 * `scope` = node terdalam yang sudah terpilih atau saudara node terpilih (parent sama); tanpa itu anak langsung board.
 */
export function pickTarget(path: readonly GeoNode[], selected: ReadonlySet<string>, scopeParents: ReadonlySet<string>, mode: PickMode): GeoNode | undefined {
  if (!path.length) return undefined;
  if (mode === 'deep') return path[path.length - 1];
  if (mode === 'enter') {
    for (let i = path.length - 1; i >= 0; i--) if (selected.has(path[i]!.id)) return path[i + 1] ?? path[i];
  }
  for (let i = path.length - 1; i >= 1; i--) {
    const n = path[i]!;
    if (selected.has(n.id) || (n.parentId !== undefined && scopeParents.has(n.parentId))) return n;
  }
  // Node bebas (v20) = layer teratas sendiri (seperti anak langsung board); board → anak langsungnya.
  if (path[0]!.type !== 'board') return path[0];
  return path[1] ?? path[0];
}

/** Shift-klik: tambah bila belum ada, buang bila sudah. */
export const toggleSelection = (sel: readonly string[], id: string): string[] => (sel.includes(id) ? sel.filter((s) => s !== id) : [...sel, id]);

/**
 * Node yang dipilih marquee di antara `candidates`: kandidat yang memuat penuh marquee dan punya anak → turun ke
 * anaknya; selain itu kandidat yang beririsan dipilih (urutan dokumen).
 */
export function marqueeSelect(candidates: readonly GeoNode[], rect: Box): string[] {
  const out: string[] = [];
  for (const c of candidates) {
    if (isUnpickable(c) || !intersects(c.box, rect)) continue;
    if (c.children.length && !isLockedContainer(c) && containsBox(c.box, rect)) out.push(...marqueeSelect(c.children, rect));
    else out.push(c.id);
  }
  return out;
}

/** Kotak sesudah handle `h` ditarik (dx, dy); sisi seberang tetap, ukuran minimal `min`. */
export function resizeBox(start: Box, h: Handle, dx: number, dy: number, min = 1): Box {
  let { x, y, w, h: hh } = start;
  if (h.includes('e')) w = Math.max(min, start.w + dx);
  if (h.includes('s')) hh = Math.max(min, start.h + dy);
  if (h.includes('w')) {
    w = Math.max(min, start.w - dx);
    x = start.x + start.w - w;
  }
  if (h.includes('n')) {
    hh = Math.max(min, start.h - dy);
    y = start.y + start.h - hh;
  }
  return { x, y, w, h: hh };
}

/**
 * Resize dengan modifier seperti Figma: `aspect` (Shift) menjaga rasio w/h kotak awal, `center` (Alt) menarik kedua
 * sisi berlawanan sekaligus sehingga pusat kotak tetap. Handle sisi + `aspect`: sisi lain ikut berskala, simetris
 * terhadap pusatnya. Tanpa modifier hasilnya sama dengan `resizeBox`.
 */
export function resizeBoxMod(start: Box, h: Handle, dx: number, dy: number, { aspect = false, center = false }: { aspect?: boolean; center?: boolean } = {}, min = 1): Box {
  const k = center ? 2 : 1;
  const horiz = h.includes('e') || h.includes('w');
  const vert = h.includes('n') || h.includes('s');
  let w = start.w;
  let hh = start.h;
  if (h.includes('e')) w = start.w + k * dx;
  if (h.includes('w')) w = start.w - k * dx;
  if (h.includes('s')) hh = start.h + k * dy;
  if (h.includes('n')) hh = start.h - k * dy;
  w = Math.max(min, w);
  hh = Math.max(min, hh);
  if (aspect && start.w > 0 && start.h > 0) {
    const r = start.w / start.h;
    if (horiz && vert) {
      if (w / start.w >= hh / start.h) hh = Math.max(min, w / r);
      else w = Math.max(min, hh * r);
    } else if (horiz) hh = Math.max(min, w / r);
    else w = Math.max(min, hh * r);
  }
  const cx = start.x + start.w / 2;
  const cy = start.y + start.h / 2;
  if (center) return { x: cx - w / 2, y: cy - hh / 2, w, h: hh };
  const x = h.includes('w') ? start.x + start.w - w : h.includes('e') ? start.x : cx - w / 2;
  const y = h.includes('n') ? start.y + start.h - hh : h.includes('s') ? start.y : cy - hh / 2;
  return { x, y, w, h: hh };
}

/** Shift saat geser (Figma): gerak dikunci ke sumbu dengan perpindahan terbesar. */
export function lockAxis(d: Point): { d: Point; axis: 'x' | 'y' } {
  return Math.abs(d.x) >= Math.abs(d.y) ? { d: { x: d.x, y: 0 }, axis: 'x' } : { d: { x: 0, y: d.y }, axis: 'y' };
}

/** Petakan kotak anggota dari bounding box `from` ke `to` (resize multi-seleksi). */
export function scaleBox(b: Box, from: Box, to: Box): Box {
  const sx = from.w > 0 ? to.w / from.w : 1;
  const sy = from.h > 0 ? to.h / from.h : 1;
  return { x: to.x + (b.x - from.x) * sx, y: to.y + (b.y - from.y) * sy, w: Math.max(1, b.w * sx), h: Math.max(1, b.h * sy) };
}

export const isFlowContainer = (n: GeoNode): boolean => n.layout === 'row' || n.layout === 'column';
/** Anak flow (ikut tata letak parent row/column), bisa diurutkan ulang. */
export const isFlowChild = (n: GeoNode): boolean => !n.absolute;

/**
 * Kontainer flow tujuan drop: kontainer flow terdalam di jalur hit yang bukan node itu sendiri atau turunannya.
 * Jalur berhenti di node yang di-drag (yang di bawahnya turunannya).
 */
export function dropContainer(path: readonly GeoNode[], draggedId: string): GeoNode | undefined {
  let found: GeoNode | undefined;
  for (const n of path) {
    if (n.id === draggedId) break;
    if (isFlowContainer(n) && !isLockedContainer(n)) found = n;
  }
  return found;
}

export type ReorderTarget = {
  containerId: string;
  /** Indeks akhir di antara anak kontainer sesudah node dilepas (arti `index` op `move`). */
  index: number;
  /** Posisi flow 1-based (hint "Move to position N"). */
  position: number;
  /** Bar drop (koordinat halaman). */
  bar: Box;
  /** Drop tidak mengubah apa pun (parent dan indeks sama). */
  noop: boolean;
};

/** Ketebalan bar drop (desain "Drop Indicator": 3px). */
const BAR = 3;

/** Indeks drop di `container` untuk node `dragged` dengan kursor `p` (sumbu = arah layout kontainer). */
export function reorderTarget(container: GeoNode, dragged: GeoNode, p: Point): ReorderTarget {
  const row = container.layout === 'row';
  const start = (b: Box) => (row ? b.x : b.y);
  const end = (b: Box) => (row ? b.x + b.w : b.y + b.h);
  const at = row ? p.x : p.y;
  const siblings = container.children.filter((c) => c.id !== dragged.id);
  const flow = siblings.filter(isFlowChild);
  const fi = flow.findIndex((c) => (start(c.box) + end(c.box)) / 2 > at);
  let index: number;
  let pos: number;
  if (fi >= 0) {
    const f = flow[fi]!;
    index = siblings.indexOf(f);
    const prev = flow[fi - 1];
    pos = prev ? (end(prev.box) + start(f.box)) / 2 : start(f.box) - BAR;
  } else {
    const last = flow[flow.length - 1];
    index = last ? siblings.indexOf(last) + 1 : siblings.length;
    pos = last ? end(last.box) + BAR : start(container.box) + BAR;
  }
  const c = container.box;
  const bar = row ? { x: pos - BAR / 2, y: c.y, w: BAR, h: c.h } : { x: c.x, y: pos - BAR / 2, w: c.w, h: BAR };
  const position = (fi >= 0 ? fi : flow.length) + 1;
  // Tanpa perubahan bila node tetap di kontainer yang sama pada urutan flow yang sama (anak absolute tidak dihitung).
  const orig = container.children.filter(isFlowChild).findIndex((x) => x.id === dragged.id);
  return { containerId: container.id, index, position, bar, noop: orig >= 0 && orig + 1 === position };
}

/**
 * Marquee bersarang (Ctrl+drag, spec-figma-parity-next §D): turun ke setiap kontainer yang beririsan dan memilih
 * node terdalam yang beririsan — kebalikan `marqueeSelect` yang hanya turun bila rect termuat penuh kontainer.
 */
export function marqueeNested(candidates: readonly GeoNode[], rect: Box): string[] {
  const out: string[] = [];
  for (const c of candidates) {
    if (isUnpickable(c) || !intersects(c.box, rect)) continue;
    // Kontainer bebas: pilih anak-anak terdalam yang beririsan; kalau tidak ada yang beririsan, kontainer
    // ini sendirilah node terdalam yang kena rect.
    if (c.children.length && !isLockedContainer(c)) {
      const inner = marqueeNested(c.children, rect);
      if (inner.length) {
        out.push(...inner);
        continue;
      }
    }
    out.push(c.id);
  }
  return out;
}

/** Node lebih kecil dari kontainer (aturan by-size Figma: objek kecil jadi anak, besar tetap sibling/top-level). */
export const fitsInside = (node: Box, container: Box): boolean => node.w <= container.w && node.h <= container.h;

/** Rencana drop akhir gestur geser (spec-figma-parity-next §D): reparent by-size dua arah (absolute ↔ flow). */
export type DropPlan =
  /** Tidak ada kontainer layak di bawah pointer (kanvas kosong): tetap di parent lama. */
  | { kind: 'none' }
  /** Parent lama dengan hasil yang sama (anak 'none'/board tetap absolute): tidak reparent. */
  | { kind: 'stay' }
  /** Anak absolute pada titik drop (frame 'none' atau board). */
  | { kind: 'absolute'; container: GeoNode }
  /** Anak flow pada indeks reorder kontainer flow. */
  | { kind: 'flow'; container: GeoNode; target: ReorderTarget }
  /** Dilepas di kanvas kosong (v20, paritas Figma): keluar dari parent jadi node bebas di halaman. */
  | { kind: 'page' };

/**
 * Evaluasi reparent saat `node` dilepas di titik `p` dengan kotak drop `box` (ukuran tak berubah). Kontainer layak
 * = board atau frame di jalur hit, bukan node sendiri/turunannya, bukan instance/isi instance, bukan grid (ditunda).
 * Terdalam lebih dulu; kontainer yang tidak memuat node (by-size) dilompat ke kontainer lebih luar.
 * Board diperlakukan 'none' untuk reparent silang (anak absolute pada titik drop). Parent sendiri: untuk node
 * absolute → `stay` (hasil sama — anak absolute dalam kontainer flow tidak bergabung ke flow saat digeser);
 * untuk anak flow → `flow` (reorder di dalamnya). Board tidak pernah reparent (anak halaman, aturan #131).
 * `suppress` (Space ditahan): reparent dua arah dimatikan — node absolute `stay` (x/y tetap berubah di parent lama),
 * anak flow tetap di parent flow-nya (reorder bila pointer masih di atasnya, selain itu `none`).
 */
export function reparentPlan(path: readonly GeoNode[], node: GeoNode, box: Box, p: Point, suppress = false): DropPlan {
  if (node.type === 'board') return { kind: 'none' };
  if (suppress) {
    if (node.absolute) return { kind: 'stay' };
    const parent = node.parentId ? path.find((n) => n.id === node.parentId) : undefined;
    return parent && isFlowContainer(parent) ? { kind: 'flow', container: parent, target: reorderTarget(parent, node, p) } : { kind: 'none' };
  }
  const stop = path.findIndex((n) => n.id === node.id);
  for (let i = (stop < 0 ? path.length : stop) - 1; i >= 0; i--) {
    const c = path[i]!;
    if (c.type !== 'board' && c.type !== 'frame') continue;
    if (isLockedContainer(c)) continue;
    const own = c.id === node.parentId;
    if (c.type === 'board') {
      if (own) return node.absolute ? { kind: 'stay' } : { kind: 'flow', container: c, target: reorderTarget(c, node, p) };
      if (fitsInside(box, c.box)) return { kind: 'absolute', container: c };
      continue;
    }
    if (c.layout === 'grid') {
      if (own) return { kind: 'stay' };
      continue;
    }
    if (isFlowContainer(c)) {
      // Parent flow sendiri: anak flow reorder di dalamnya; anak absolute tetap absolute (hasil sama —
      // di Figma anak absolute dalam auto-layout tidak bergabung ke flow saat digeser di parentnya).
      if (own) return node.absolute ? { kind: 'stay' } : { kind: 'flow', container: c, target: reorderTarget(c, node, p) };
      if (fitsInside(box, c.box)) return { kind: 'flow', container: c, target: reorderTarget(c, node, p) };
      continue;
    }
    if (own) return { kind: 'stay' };
    if (fitsInside(box, c.box)) return { kind: 'absolute', container: c };
  }
  // Pointer di kanvas kosong (tidak di atas board/node mana pun): anak keluar dari parent-nya jadi node bebas.
  if (node.parentId !== undefined && !isLockedContainer(node) && path.length === 0) return { kind: 'page' };
  return { kind: 'none' };
}

/**
 * Op hasil rencana drop (§D): `absolute` = move ke parent baru + position/x/y di ruangnya; `flow` = move pada indeks
 * reorder (+ lepas position/x/y untuk node yang tadinya absolute). `stay`/`none`/`flow` noop → tanpa op.
 */
export function reparentOps(node: GeoNode, box: Box, plan: DropPlan): DocOp[] {
  if (plan.kind === 'absolute') {
    const c = plan.container;
    return [
      { op: 'move', id: node.id, parentId: c.id },
      { op: 'update', id: node.id, patch: { position: 'absolute', x: rnd(box.x - c.box.x), y: rnd(box.y - c.box.y) } },
    ];
  }
  if (plan.kind === 'flow') {
    if (plan.target.noop) return [];
    const ops: DocOp[] = [{ op: 'move', id: node.id, parentId: plan.target.containerId, index: plan.target.index }];
    if (node.absolute) ops.push({ op: 'update', id: node.id, patch: { position: null, x: null, y: null } });
    return ops;
  }
  if (plan.kind === 'page') {
    // Node bebas: koordinat halaman; `fill` dibekukan ke ukuran terukur, constraints dilepas (tanpa parent).
    const patch: Record<string, unknown> = { position: 'absolute', x: rnd(box.x), y: rnd(box.y), constraints: null };
    if (node.fill?.w) patch.width = rnd(box.w / (node.scale?.x ?? 1));
    if (node.fill?.h) patch.height = rnd(box.h / (node.scale?.y ?? 1));
    return [
      { op: 'move', id: node.id, parentId: null },
      { op: 'update', id: node.id, patch },
    ];
  }
  return [];
}

/** Node semu (tidak ada di kontainer mana pun): indeks sisip salinan dihitung atas semua anak, termasuk aslinya. */
const NO_NODE = { id: '\u0000dup', box: { x: 0, y: 0, w: 0, h: 0 } } as GeoNode;

/** Target sisip salinan Alt+drag di kontainer flow: aslinya tetap ada, jadi tidak dikecualikan (indeks op `move`). */
export const duplicateTarget = (container: GeoNode, p: Point): ReorderTarget => ({ ...reorderTarget(container, NO_NODE, p), noop: false });

/**
 * Op Alt+drag duplikat dengan rencana drop (paritas Figma; anak auto layout/frame/grup): `duplicate` ber-ref `dup0`
 * (salinan sesudah asli di parent yang sama), lalu salinan dipindah ke tujuan rencana — flow: indeks sisip di titik
 * `p`; absolute: x/y di ruang kontainer; page: node bebas. `stay`/`none`: salinan tetap di sebelah aslinya.
 */
export function duplicateOps(node: GeoNode, box: Box, plan: DropPlan, p: Point, name?: string): DocOp[] {
  const ops: DocOp[] = [name ? { op: 'duplicate', id: node.id, patch: { name }, ref: 'dup0' } : { op: 'duplicate', id: node.id, ref: 'dup0' }];
  const copy = { ...node, id: '@dup0' };
  if (plan.kind === 'flow') {
    const t = duplicateTarget(plan.container, p);
    ops.push({ op: 'move', id: '@dup0', parentId: t.containerId, index: t.index });
    if (node.absolute) ops.push({ op: 'update', id: '@dup0', patch: { position: null, x: null, y: null } });
  } else if (plan.kind === 'absolute' || plan.kind === 'page') ops.push(...reparentOps(copy, box, plan));
  return ops;
}

/** Tebal pad bingkai section di kanvas (spec-section-groups): dipakai `SectionLayer` di Canvas dan wilayah adopsi §D. */
export const SECTION_PAD = 40;

/** Wilayah section di kanvas (§D): union kotak board anggota + pad, sama dengan bingkai `SectionLayer` di Canvas. */
export type SectionRegion = { name: string; box: Box };
export function sectionRegions(boards: readonly { x: number; y: number; width: number; height: number; section?: string | undefined }[], pad: number): SectionRegion[] {
  const groups = new Map<string, Box>();
  for (const b of boards) {
    if (!b.section) continue;
    const g = groups.get(b.section);
    if (!g) groups.set(b.section, { x: b.x, y: b.y, w: b.width, h: b.height });
    else {
      const x = Math.min(g.x, b.x);
      const y = Math.min(g.y, b.y);
      groups.set(b.section, { x, y, w: Math.max(g.x + g.w, b.x + b.width) - x, h: Math.max(g.y + g.h, b.y + b.height) - y });
    }
  }
  return [...groups].map(([name, g]) => ({ name, box: { x: g.x - pad, y: g.y - pad, w: g.w + pad * 2, h: g.h + pad * 2 } }));
}

/** Section yang mengadopsi titik drop `p`: wilayah terakhir (paling atas digambar) yang memuatnya; `undefined` = kanvas kosong. */
export function sectionDrop(regions: readonly SectionRegion[], p: Point): string | undefined {
  let found: string | undefined;
  for (const r of regions) if (containsPoint(r.box, p)) found = r.name;
  return found;
}

/** Op geser: node absolute/board dengan Δ (satuan dokumen), dibulatkan; node yang tidak berubah dilewati. */
export function moveOps(nodes: readonly GeoNode[], dx: number, dy: number): DocOp[] {
  const ops: DocOp[] = [];
  for (const n of nodes) {
    if (!n.absolute) continue;
    const x = rnd(n.x + dx);
    const y = rnd(n.y + dy);
    if (x !== n.x || y !== n.y) ops.push({ op: 'update', id: n.id, patch: { x, y } });
  }
  return ops;
}

/**
 * Op resize satu node dari kotak `from` ke `to`: `width/height` angka (icon: `size` = sisi terbesar); x/y ikut hanya
 * untuk node absolute/board. Kunci yang nilai bulatnya tidak berubah tidak dikirim (width `hug` tetap hug).
 */
export function resizeOp(n: GeoNode, from: Box, to: Box): DocOp | undefined {
  const patch: Record<string, number> = {};
  const k = n.scale ?? { x: 1, y: 1 };
  const w = Math.max(1, rnd(to.w / k.x));
  const h = Math.max(1, rnd(to.h / k.y));
  if (n.type === 'icon') {
    const size = Math.max(w, h);
    if (size !== rnd(Math.max(from.w / k.x, from.h / k.y))) patch.size = size;
  } else {
    if (w !== rnd(from.w / k.x)) patch.width = w;
    if (h !== rnd(from.h / k.y)) patch.height = h;
  }
  if (n.absolute) {
    // The layer is stretched around its centre, so its stored edge moves less than the edge that shows.
    const edge = (at: number, was: number, size: number, old: number, s: number) => at - was + ((size - old) * (1 - 1 / s)) / 2;
    const x = rnd(n.x + edge(to.x, from.x, to.w, from.w, k.x));
    const y = rnd(n.y + edge(to.y, from.y, to.h, from.h, k.y));
    if (x !== n.x) patch.x = x;
    if (y !== n.y) patch.y = y;
  }
  return Object.keys(patch).length ? { op: 'update', id: n.id, patch } : undefined;
}

/**
 * Kotak yang benar-benar dihasilkan resize: node flow tetap di posisinya (hanya width/height di-commit), icon
 * persegi (`size` = sisi terbesar). Dipakai pratinjau dan kotak tertahan agar sama dengan hasil commit.
 */
export function committedBox(n: GeoNode, b: Box): Box {
  const out = n.absolute ? { ...b } : { ...b, x: n.box.x, y: n.box.y };
  if (n.type === 'icon') out.w = out.h = Math.max(out.w, out.h);
  return out;
}

/** Teks hint reorder (desain "Drop Hint"). */
export const reorderHint = (position: number, parentName: string): string => `Move to position ${position} in ${parentName}`;

/** Teks badge ukuran: tunggal `W × H`, multi `N selected · W × H`. */
export function sizeBadge(count: number, b: Box): string {
  const size = `${rnd(b.w)} × ${rnd(b.h)}`;
  return count > 1 ? `${count} selected · ${size}` : size;
}

/** Teks badge posisi saat move (desain bagian 11: posisi bulat yang akan di-commit, `664, 64`). */
export function posBadge(count: number, b: Box): string {
  const pos = `${rnd(b.x)}, ${rnd(b.y)}`;
  return count > 1 ? `${count} selected · ${pos}` : pos;
}

/**
 * Dobel-klik handle auto layout (Figma "resize to fit" pada auto layout): sisi kiri/kanan → lebar Hug, atas/bawah →
 * tinggi Hug, sudut → keduanya. Board (kolom) hanya tinggi (lebar board selalu tetap). Bukan auto layout → tanpa op.
 */
export function hugOps(n: GeoNode | undefined, handle: Handle): DocOp[] {
  if (!n || (n.layout !== 'row' && n.layout !== 'column' && n.layout !== 'grid')) return [];
  if (n.type !== 'frame' && n.type !== 'board') return [];
  const patch: Record<string, unknown> = {};
  if ((handle.includes('e') || handle.includes('w')) && n.type !== 'board') patch.width = 'hug';
  if (handle.includes('n') || handle.includes('s')) patch.height = 'hug';
  return Object.keys(patch).length ? [{ op: 'update', id: n.id, patch }] : [];
}
