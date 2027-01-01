// Transaksi operasi (AD-4): add | update | replace | move | duplicate | remove | insert | setTokens | setTokenModes |
// renameToken | setComponent | resetOverride | detach di atas salinan copy-on-write. Komponen (AD-12): update ke alamat
// komposit menjadi override instance terluar; parent `I/<frameSlot>` mengisi slot; master yang hilang men-detach
// instancenya di op yang sama. Setiap op atomik sendiri: semua validasi selesai sebelum salinan kerja diubah,
// sehingga op gagal yang ditangkap snippet tidak meninggalkan jejak. Setiap op sukses mencatat op inversnya (AD-8);
// commit mengembalikan daftar invers yang, diterapkan sebagai transaksi baru, mengembalikan isi dokumen. Tanpa IO.
import {
  CommentThread,
  ComponentDef,
  KEYFRAMES_MAX,
  KeyframeName,
  KeyframesDef,
  CONSTRAINTS_HINT,
  Flow,
  ID_PATTERN,
  Interaction,
  INSTANCE_KEYS,
  LakarError,
  NodeInput,
  OVERRIDABLE_PROPS,
  CODE_PROTOTYPES_MAX,
  CUSTOM_ICONS_MAX,
  DOCUMENT_FONTS_MAX,
  DocumentFonts,
  type DocumentFont,
  CodePrototype,
  CustomIcon,
  CustomIconName,
  Page,
  RESET_OVERRIDE_SCOPES,
  TokenDef,
  TokenModes,
  TokenName,
  TokenValue,
  XY_HINT,
  breakpointBoards,
  expandInstanceAt,
  expandedDocumentNodeAt,
  expandedNodeAt,
  findCustomIconUses,
  findKeyframeUses,
  isTokenValueOf,
  renameKeyframeRefs,
  resolveDocument,
  suggestTokens,
  zodToLakarError,
  type AnyNode,
  BoardNode,
  ChildNode,
  type DocOp,
  type CreatedEntry,
  type HistoryEntry,
  type InstanceNode,
  type LakarDocument as Doc,
  type PageChild,
  pageRootIssues,
  type ResetOverrideScope,
  type TokenDef as TokenDefT,
} from '@lakar/schema';
import { carryOverridesForVariant, detachedNode, instancesOf, isComposite, mastersIn, overrideSubtreeResetKeys, pruneSlots, remapAfterDetach, remapComponentIds, slotList, slotTarget } from './components.js';
import { remapIdsDeep } from './copy.js';
import { host } from './host.js';
import { isPlainObject } from './object.js';
import { IdAllocator, collectIds, type RandomSource } from './ids.js';
import { inferTokens, tokenTypeOfValue } from './tokens-infer.js';
import { indexNodes, isContainer, locate, parentAddress, subtree, type Container, type Location } from './tree.js';

export type OpKind =
  | 'add'
  | 'update'
  | 'replace'
  | 'move'
  | 'duplicate'
  | 'remove'
  | 'insert'
  | 'setTokens'
  | 'setTokenModes'
  | 'setFlows'
  | 'setInteractions'
  | 'renameToken'
  | 'setKeyframes'
  | 'setIcons'
  | 'setFonts'
  | 'renameKeyframe'
  | 'setComponent'
  | 'resetOverride'
  | 'detach'
  | 'setComments'
  | 'insertPage'
  | 'removePage'
  | 'renamePage'
  | 'setPageBackground'
  | 'movePage'
  | 'addCodePrototype'
  | 'updateCodePrototype'
  | 'removeCodePrototype';

/**
 * Hasil commit. `entry === null` berarti tidak ada op yang sukses: tidak ada revisi baru, `doc` adalah
 * dokumen asli (rev tetap), dan pemanggil tidak menulis file maupun riwayat. `inverse` (AD-8) = op yang, di-commit
 * sebagai transaksi baru pada `doc`, mengembalikan `pages`/`tokens`/`tokenModes` seperti sebelum commit ini
 * (ID node sama); kosong bila tidak ada op yang berefek.
 */
/** Patch op `update` yang sukses (nilai `undefined` tidak dicatat); dipakai feedback pasca-commit. */
export type RecordedUpdate = { id: string; patch: Record<string, unknown> };

export type CommitResult = { doc: Doc; entry: HistoryEntry | null; created: CreatedEntry[]; inverse: DocOp[]; updates: RecordedUpdate[] };

export interface Transaction {
  /**
   * Tambah node. `parentId` null = halaman pertama (khusus board); `parentId` = ID halaman → board ke halaman
   * itu (dipakai viewer untuk halaman aktif). Mengembalikan ID baru secara sinkron.
   */
  add(parentId: string | null, node: unknown): string;
  /** Merge dangkal properti; `null` menghapus kunci opsional. Tidak boleh mengubah `type`/`id`/`children`. */
  update(id: string, patch: unknown): void;
  /** Ganti semua properti (boleh ganti tipe); ID, posisi, dan anak (bila tipe baru kontainer) tetap. */
  replace(id: string, node: unknown): void;
  /** Pindah ke board/frame `parentId` pada `index` (default akhir). `null` = halaman (khusus board, reorder). */
  move(id: string, parentId: string | null, index?: number): void;
  /** Salin subtree dengan ID baru, sisipkan tepat setelah asal; `patch` di-merge ke akar salinan. */
  duplicate(id: string, patch?: unknown): string;
  /** Hapus node beserta subtree-nya. */
  remove(id: string): void;
  /**
   * Sisipkan node tersimpan utuh (dengan `id` dan `children`) beserta ID aslinya: `parentId` = ID halaman (board),
   * board/frame (node anak), atau `null` = halaman pertama; `index` default akhir. Dipakai invers `remove` (AD-8).
   * ID yang sudah ada di dokumen (atau ganda di subtree) → CONFLICT. Mengembalikan ID akar.
   */
  insert(parentId: string | null, node: unknown, index?: number): string;
  /**
   * Merge peta token ke `doc.tokens` (AD-11). Nilai: `null` menghapus; string/angka datar mengganti `value` token
   * yang ada (`type`/`modes` tetap) atau membuat token baru yang tipenya diinferensi saat commit; objek
   * `{type, value, modes?}` menggantikan token sepenuhnya.
   */
  setTokens(map: unknown): void;
  /** Ganti daftar mode tema dokumen (elemen pertama = default); `null` menghapus `tokenModes`. Konsistensi dicek saat commit. */
  setTokenModes(modes: unknown): void;
  /**
   * Ganti seluruh daftar flow prototipe (v11): array `{id, name, startBoardId}` (id unik, startBoardId harus
   * board yang ada) atau `null` untuk menghapus `flows`. Bukan patch per-flow — kirim daftar utuh.
   */
  setFlows(flows: unknown): void;
  /** Ganti daftar interactions satu node/board; `null` menghapus kunci. Alamat komposit menjadi override instance. */
  setInteractions(id: string, interactions: unknown): void;
  /**
   * Ganti nama token `from` → `to`: definisi pindah (posisi kunci tetap) dan setiap ref `{$token: from}` di semua
   * halaman ikut berganti. `from` tidak ada → TOKEN_UNKNOWN; `to` sudah ada → CONFLICT; `from === to` tanpa efek.
   */
  renameToken(from: unknown, to: unknown): void;
  /**
   * Patch tabel keyframes dokumen (v17): `null` menghapus; objek mengganti/menambah. Seluruh peta divalidasi
   * lebih dulu; menghapus definisi yang masih dirujuk animations mana pun → CONFLICT.
   */
  setKeyframes(map: unknown): void;
  /** Tambah/ganti (`{nama: CustomIcon}`) atau hapus (`null`) ikon dokumen; ikon yang masih dipakai tidak bisa dihapus. */
  setIcons(map: unknown): void;
  /** Tambah/ganti (`{keluarga: DocumentFont}`) atau hapus (`null`) font dokumen (v26). */
  setFonts(map: unknown): void;
  /** Ganti nama keyframes `from` → `to` beserta semua `keyframesRef` di node/slot/override secara atomik. */
  renameKeyframe(from: unknown, to: unknown): void;
  /**
   * Jadikan node anak master (`component` = `{props, slots}`) atau lepas status master (`null`): instance master
   * itu di-detach di op yang sama. Bind/slot harus menunjuk node di dalam master (slot: frame turunan).
   */
  setComponent(id: string, component: unknown): void;
  /** Hapus override pada `address`; `props` = hanya properti itu, `scope` = self/subtree/owner. */
  resetOverride(address: string, props?: unknown, scope?: unknown): void;
  /** Ganti instance dengan node biasa ber-ID baru; `null` bila akarnya disembunyikan prop sendiri (instance dihapus). */
  detach(id: string): string | null;
  /** Ganti seluruh daftar komentar dokumen; `null` menghapus field `comments`. Tiap entri divalidasi `CommentThread`. */
  setComments(comments: unknown): void;
  /**
   * Sisipkan halaman tersimpan utuh (`{id, name, children}`) pada `index` (default akhir). ID halaman dan semua
   * ID node di dalamnya harus belum dipakai → CONFLICT. Dipakai op `insertPage` (klien sync) dan invers `removePage`.
   */
  insertPage(page: unknown, index?: number): string;
  /** Hapus halaman `id` beserta seluruh board-nya; halaman terakhir tidak boleh dihapus. Inversnya `insertPage`. */
  removePage(id: string): void;
  /** Ganti nama halaman `id`; nama harus string tidak kosong. Inversnya renamePage ke nama lama. */
  renamePage(id: unknown, name: unknown): void;
  /** Warna latar kanvas halaman `id` (hex; `null` menghapus). Inversnya setPageBackground ke nilai lama. */
  setPageBackground(id: unknown, background: unknown): void;
  /** Pindahkan halaman `id` ke posisi `index` (0..jumlah-1); halaman lain bergeser. Inversnya movePage ke indeks lama. */
  movePage(id: unknown, index: unknown): void;
  /** Tambah prototype kode (v21) utuh; ID di payload harus belum dipakai, `pageId` harus ada. Inversnya hapus. */
  addCodePrototype(prototype: unknown): string;
  /** Patch prototype kode `id`; `id`/`pageId` tidak bisa diubah. Inversnya nilai lama kunci yang berubah. */
  updateCodePrototype(id: unknown, patch: unknown): void;
  /** Hapus prototype kode `id`. Inversnya `addCodePrototype`. */
  removeCodePrototype(id: unknown): void;
  /**
   * Salinan kerja hidup (melihat op yang sudah sukses di transaksi ini). Hanya-baca menurut kontrak:
   * pemanggil tidak boleh memutasinya. Melempar bila transaksi sudah ditutup.
   */
  view(): Doc;
  commit(description: string): CommitResult;
  rollback(): void;
  readonly open: boolean;
}

export type TransactionOptions = { sessionId: string; random?: RandomSource; now?: () => Date };

const ADDRESS_HINT = 'alamati node hanya dengan ID 8 karakter dari add()/duplicate() atau created[].id; nama dan path tidak diterima';
const FORBIDDEN_PATCH_KEYS: Record<string, string> = {
  type: 'untuk mengganti tipe pakai replace(id, {type, name, ...})',
  id: 'ID tidak bisa diubah; buat node baru dengan add() atau duplicate()',
  children: 'anak diubah lewat add/move/remove, bukan lewat patch',
};

const CONTENT_HINT =
  'isi instance diubah lewat update(alamat, patch) (menjadi override) atau resetOverride(alamat); untuk mengubah strukturnya ubah master atau detach(instanceId); slot diisi lewat parent "<instanceId>/<frameSlot>"';

const BREAKPOINT_CONTENT_HINT =
  'Layer breakpoint berasal dari board dasar. Tambah, pindah, atau hapus layer di board dasar; di breakpoint hanya style, teks, ukuran, dan visibility yang bisa diubah sebagai override. Gunakan resetOverride untuk kembali mewarisi.';

/** Board breakpoint pemilik alamat komposit (`<boardBreakpoint>/<layerBase>`), bila ada. */
function breakpointRoot(doc: Doc, address: unknown): BoardNode | undefined {
  if (typeof address !== 'string' || !address.includes('/')) return undefined;
  const loc = locate(doc, address.split('/')[0]!);
  return loc?.node.type === 'board' && loc.node.breakpoint !== undefined ? loc.node : undefined;
}

function refuseBreakpointStructure(op: string): never {
  throw new LakarError('SCHEMA_INVALID', `${op}: struktur layer breakpoint tidak bisa diubah langsung`, { hint: BREAKPOINT_CONTENT_HINT });
}

function requireId(op: OpKind, what: string, v: unknown): string {
  if (isComposite(v)) {
    throw new LakarError('SCHEMA_INVALID', `${op}: ${what} ${v} adalah alamat isi instance; ${op} hanya menerima ID node tersimpan`, { hint: CONTENT_HINT });
  }
  if (typeof v !== 'string' || !ID_PATTERN.test(v)) {
    throw new LakarError('SCHEMA_INVALID', `${op}: ${what} harus ID 8 karakter [A-Za-z0-9], bukan ${JSON.stringify(v) ?? 'undefined'}`, { hint: ADDRESS_HINT });
  }
  return v;
}

function mustLocate(doc: Doc, op: OpKind, id: string, what = 'node'): Location {
  const loc = locate(doc, id);
  if (!loc) {
    throw new LakarError('NOT_FOUND', `${op}: ${what} ${id} tidak ada`, {
      hint: 'pakai ID yang dikembalikan add()/duplicate() atau created[].id; node yang sudah di-remove tidak bisa dipakai lagi',
    });
  }
  return loc;
}

/** Properti node tanpa `id`/`children` (bentuk input `NodeInput`). */
function propsOf(n: AnyNode): Record<string, unknown> {
  const { id: _id, ...rest } = n as AnyNode & { children?: unknown };
  delete (rest as { children?: unknown }).children;
  return rest;
}

/** Kesamaan struktural nilai JSON (urutan kunci objek tidak diperhatikan). */
function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => sameValue(v, b[i]));
  }
  if (!isPlainObject(a) || !isPlainObject(b)) return false;
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  return ka.every((k) => Object.hasOwn(b, k) && sameValue(a[k], b[k]));
}

/**
 * Patch `update` yang mengubah properti `after` kembali ke `before`: hanya kunci yang berbeda, nilai lama atau
 * `null` (kunci dulu tidak ada). Kosong → `undefined`.
 */
const numOr = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

type Dims = { x?: number; y?: number; width?: number; height?: number };

/**
 * Propagasi `constraints` (v14) satu tingkat lalu rekursif ke anak yang ikut berubah ukuran (stretch/scale).
 * `kids` = anak node SESUDAH patch (objeknya dimutasi di tempat); `dw`/`dh` = delta ukuran parent;
 * `oldW`/`oldH` = ukuran parent SEBELUM (untuk 'scale'). Invers per anak didorong ke `inv` (urutan: parent
 * dulu, baru anak — replay undo menormalkan parent sebelum memulihkan posisi anak).
 */
function cascadeConstraints(kids: readonly AnyNode[], dw: number, dh: number, oldW: number | undefined, oldH: number | undefined, inv: DocOp[]): void {
  for (const c of kids) {
    const b = c as AnyNode & Dims & { children?: AnyNode[]; position?: unknown; constraints?: { h?: string; v?: string } };
    const con = b.constraints;
    if (!con || b.position !== 'absolute') continue;
    const old: Dims = { x: b.x, y: b.y, width: b.width, height: b.height };
    const patch: Record<string, number> = {};
    if (con.h === 'end' && b.x !== undefined) patch.x = b.x + dw;
    else if (con.h === 'center' && b.x !== undefined) patch.x = b.x + dw / 2;
    else if (con.h === 'stretch' && b.width !== undefined) patch.width = b.width + dw;
    else if (con.h === 'scale' && oldW) {
      const k = (oldW + dw) / oldW;
      if (b.x !== undefined) patch.x = b.x * k;
      if (b.width !== undefined) patch.width = b.width * k;
    }
    if (con.v === 'end' && b.y !== undefined) patch.y = b.y + dh;
    else if (con.v === 'center' && b.y !== undefined) patch.y = b.y + dh / 2;
    else if (con.v === 'stretch' && b.height !== undefined) patch.height = b.height + dh;
    else if (con.v === 'scale' && oldH) {
      const k = (oldH + dh) / oldH;
      if (b.y !== undefined) patch.y = b.y * k;
      if (b.height !== undefined) patch.height = b.height * k;
    }
    if (!Object.keys(patch).length) continue;
    Object.assign(b, patch);
    const back: Record<string, number | undefined> = {};
    for (const k of Object.keys(patch)) back[k] = (old as Record<string, number | undefined>)[k];
    inv.push({ op: 'update', id: b.id, patch: back });
    const nw = numOr(b.width);
    const nh = numOr(b.height);
    const dw2 = nw !== undefined && old.width !== undefined ? nw - old.width : 0;
    const dh2 = nh !== undefined && old.height !== undefined ? nh - old.height : 0;
    if ((dw2 || dh2) && b.children?.length) cascadeConstraints(b.children, dw2, dh2, old.width, old.height, inv);
  }
}

/** Patch `update` yang mengubah properti `after` kembali ke `before`: hanya kunci yang berbeda, nilai lama atau
 * `null` (kunci dulu tidak ada). Kosong → `undefined`.
 */
function revertPatch(before: AnyNode, after: AnyNode): Record<string, unknown> | undefined {
  const b = propsOf(before);
  const a = propsOf(after);
  const patch: Record<string, unknown> = {};
  for (const key of new Set([...Object.keys(b), ...Object.keys(a)])) {
    if (sameValue(b[key], a[key])) continue;
    patch[key] = Object.hasOwn(b, key) ? host.structuredClone(b[key]) : null;
  }
  return Object.keys(patch).length ? patch : undefined;
}

function parseInput(op: OpKind, raw: unknown): NodeInput {
  const parsed = NodeInput.safeParse(raw);
  if (!parsed.success) throw zodToLakarError(parsed.error, op);
  return parsed.data;
}

/** Aturan `update` (dipakai juga oleh `duplicate`): merge dangkal + validasi skema tipe node. */
function mergePatch(op: OpKind, node: AnyNode, patch: unknown): NodeInput {
  if (!isPlainObject(patch)) {
    throw new LakarError('SCHEMA_INVALID', `${op}: patch harus objek properti, bukan ${Array.isArray(patch) ? 'array' : JSON.stringify(patch) ?? 'undefined'}`, {
      hint: `contoh: ${op}(id, {gap: 12, padding: null}); null menghapus properti opsional`,
    });
  }
  for (const key of Object.keys(patch)) {
    if (Object.hasOwn(FORBIDDEN_PATCH_KEYS, key)) {
      throw new LakarError('SCHEMA_INVALID', `${op}: properti ${key} tidak bisa diubah lewat patch`, { hint: FORBIDDEN_PATCH_KEYS[key]! });
    }
  }
  const merged = propsOf(node);
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    if (value === null) delete merged[key];
    else merged[key] = value;
  }
  // Rich text (v15): patch yang mengubah `content` tanpa `runs` menghapus rentang bergaya — offset lama tidak
  // lagi menunjuk karakter yang sama (jelas & aman; agen yang menjaga gaya mengirim `runs` di patch yang sama).
  if (merged.type === 'text' && Object.hasOwn(patch, 'content') && !Object.hasOwn(patch, 'runs')) delete merged.runs;
  const parsed = NodeInput.safeParse(merged);
  if (!parsed.success) {
    const e = zodToLakarError(parsed.error, `${op} ${node.type} ${node.id}`);
    // x/y/constraints pada node flow sudah membawa hint spesifik; selain itu tambahkan cara menghapus/ganti tipe.
    const hint = e.hint === XY_HINT || e.hint === CONSTRAINTS_HINT ? e.hint : `${e.hint}; null menghapus properti opsional (properti wajib tidak bisa dihapus); ganti tipe → replace`;
    throw new LakarError('SCHEMA_INVALID', e.message, { hint });
  }
  return parsed.data;
}

/**
 * Anak frame `layout:'none'` selalu absolut: input/patch polos tanpa kunci `position` yang membawa x atau y
 * mendapat `position:'absolute'` eksplisit (dokumen tersimpan tetap valid terhadap skema per-node). Parent flow
 * (row/column) dan board tidak dinormalisasi: x/y tanpa position di sana tetap SCHEMA_INVALID + XY_HINT.
 */
function implicitAbsolute(parent: AnyNode | null | undefined, raw: unknown): unknown {
  if (!parent || parent.type !== 'frame' || (parent.layout ?? 'none') !== 'none') return raw;
  if (!isPlainObject(raw) || Object.hasOwn(raw, 'position') || raw.type === 'board') return raw;
  const has = (v: unknown) => v !== undefined && v !== null;
  return has(raw.x) || has(raw.y) ? { ...raw, position: 'absolute' } : raw;
}

/**
 * Node bebas (v20, anak non-board halaman) selalu absolut: input polos tanpa kunci `position` mendapat
 * `position:'absolute'` eksplisit, seperti anak frame `layout:'none'`. x/y tetap wajib (aturan `pageRootIssues`).
 */
function implicitPageAbsolute(raw: unknown): unknown {
  if (!isPlainObject(raw) || Object.hasOwn(raw, 'position') || raw.type === 'board') return raw;
  return { ...raw, position: 'absolute' };
}

/** Aturan node bebas (v20) segera saat op, supaya error menunjuk op itu (bukan validasi akhir dokumen). */
function assertPageRoot(opName: string, node: Record<string, unknown>): void {
  const issues = pageRootIssues(node);
  if (!issues.length) return;
  throw new LakarError('SCHEMA_INVALID', `${opName}: ${issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`, {
    hint: 'node bebas di halaman: {type, position:"absolute", x, y, ...} dengan x/y koordinat halaman; atau tambahkan ke board: add(boardId, {...})',
  });
}

/** Alamat asal untuk invers `move`: node bebas (v20) kembali ke halamannya lewat ID halaman, sisanya `parentAddress`. */
function rootAddress(loc: Location): string | null {
  return !loc.slot && !loc.parent && loc.node.type !== 'board' ? loc.page.id : parentAddress(loc);
}

/** Bangun node tersimpan dari input tervalidasi; anak hanya untuk kontainer. */
function buildNode(input: NodeInput, id: string, children: ChildNode[] | undefined): AnyNode {
  if (input.type === 'board' || input.type === 'frame') return { ...input, id, children: children ?? [] } as AnyNode;
  return { ...input, id } as AnyNode;
}

/**
 * Op yang memulihkan node pada lokasi `loc` sesudah node itu dicabut (invers remove/detach). Isi slot yatim
 * (nama slot tidak ada lagi di master) tidak punya alamat: dipulihkan dengan peta `slots` instance utuh.
 */
function reinsertOp(loc: Location): DocOp {
  const node = host.structuredClone(loc.node) as unknown as Record<string, unknown>;
  if (loc.slot) {
    if (loc.slot.address) return { op: 'insert', parentId: loc.slot.address, node, index: loc.index };
    return { op: 'update', id: loc.slot.instance.id, patch: { slots: host.structuredClone(loc.slot.instance.slots) } };
  }
  return { op: 'insert', parentId: loc.parent ? loc.parent.id : loc.page.id, node, index: loc.index };
}

const COMPONENT_HINT =
  "setComponent(id, {props:[{name:'title', type:'text', default:'Judul', binds:[{nodeId, prop:'content'}]}], slots:[{name:'body', nodeId:<frame turunan>}]}); null melepas status master (instancenya di-detach)";
const RESET_HINT = "resetOverride('<instanceId>/<idNodeMaster>', ['content']) atau resetOverride(instanceId) untuk override akar; tanpa props = semua properti kunci itu";
const OVERRIDE_HINT = 'override = properti node (mis. content, fills, color); type/id/children/component tidak bisa di-override';

const TOKENS_HINT =
  'setTokens({"colors.text-primary": "#1A1A1A", "spacing.2": 8}) atau bertipe {"colors.bg": {type:"color", value:"#FFFFFF", modes:{dark:"#000000"}}}; nama: segmen [a-z0-9-] dipisah titik; nilai datar: angka atau string tak kosong; null menghapus token';
const RENAME_HINT = "renameToken('colors.primary', 'colors.brand'): nama lama harus ada, nama baru belum dipakai; nama: segmen [a-z0-9-] dipisah titik";

function requireTokenName(what: string, v: unknown): string {
  if (typeof v !== 'string' || !TokenName.safeParse(v).success) {
    throw new LakarError('SCHEMA_INVALID', `renameToken: ${what} harus nama token (segmen [a-z0-9-] dipisah titik, maks 64), bukan ${JSON.stringify(v) ?? 'undefined'}`, { hint: RENAME_HINT });
  }
  return v;
}

const KEYFRAMES_HINT =
  'setKeyframes({rise:{steps:[{offset:0,props:{opacity:0}}]}, old:null}): nama [a-z0-9-] (maks 64), steps 1..100 dengan offset 0..1 urut naik; null menghapus definisi';
const KEYFRAME_RENAME_HINT = "renameKeyframe('rise', 'enter'): nama lama harus ada, nama baru belum dipakai; nama keyframes cocok [a-z0-9-]";

function requireKeyframeName(op: OpKind, what: string, v: unknown): string {
  if (typeof v !== 'string' || !KeyframeName.safeParse(v).success) {
    throw new LakarError('SCHEMA_INVALID', `${op}: ${what} harus nama keyframes [a-z0-9-] (maks 64), bukan ${JSON.stringify(v) ?? 'undefined'}`, { hint: op === 'renameKeyframe' ? KEYFRAME_RENAME_HINT : KEYFRAMES_HINT });
  }
  return v;
}

type KeyframePatchEntry = { name: string } & ({ kind: 'delete' } | { kind: 'def'; def: KeyframesDef });

/** Validasi seluruh patch keyframes sebelum tabel disentuh; satu entri salah → seluruh op ditolak. */
function parseKeyframePatch(map: unknown): KeyframePatchEntry[] {
  if (!isPlainObject(map)) {
    throw new LakarError('SCHEMA_INVALID', `setKeyframes: argumen harus objek {nama: definisi|null}, bukan ${Array.isArray(map) ? 'array' : JSON.stringify(map) ?? 'undefined'}`, { hint: KEYFRAMES_HINT });
  }
  const problems: string[] = [];
  const out: KeyframePatchEntry[] = [];
  for (const [name, value] of Object.entries(map)) {
    if (!KeyframeName.safeParse(name).success) problems.push(`nama keyframes tidak valid: ${JSON.stringify(name)}`);
    if (value === null) out.push({ name, kind: 'delete' });
    else {
      const d = KeyframesDef.safeParse(value);
      if (d.success) out.push({ name, kind: 'def', def: d.data });
      else problems.push(zodToLakarError(d.error, name).message);
    }
  }
  if (problems.length) throw new LakarError('SCHEMA_INVALID', `setKeyframes: ${problems.join('; ')}`, { hint: KEYFRAMES_HINT });
  return out;
}

const ICONS_HINT = "setIcons({'logo-kopi': {viewBox:[0,0,24,24], paths:[{d:'M4 4h16v16H4z', fill:'currentColor'}]}, lama: null}); null menghapus ikon";

/** Validasi seluruh patch ikon sebelum dokumen disentuh; satu entri salah → seluruh op ditolak. */
function parseIconPatch(map: unknown): [string, CustomIcon | null][] {
  if (!isPlainObject(map)) {
    throw new LakarError('SCHEMA_INVALID', `setIcons: argumen harus objek {nama: ikon|null}, bukan ${Array.isArray(map) ? 'array' : JSON.stringify(map) ?? 'undefined'}`, { hint: ICONS_HINT });
  }
  const problems: string[] = [];
  const out: [string, CustomIcon | null][] = [];
  for (const [name, value] of Object.entries(map)) {
    if (!CustomIconName.safeParse(name).success) problems.push(`nama ikon tidak valid: ${JSON.stringify(name)}`);
    if (value === null) out.push([name, null]);
    else {
      const r = CustomIcon.safeParse(value);
      if (r.success) out.push([name, r.data]);
      else problems.push(zodToLakarError(r.error, name).message);
    }
  }
  if (problems.length) throw new LakarError('SCHEMA_INVALID', `setIcons: ${problems.join('; ')}`, { hint: ICONS_HINT });
  return out;
}

const FONTS_HINT = "setFonts({'Site Sans': {license:'check', faces:[{assetId:'<sha256>', format:'woff2', weight:400, style:'normal'}]}, Lama: null}); null menghapus font";

/** Validasi seluruh patch font; satu entri salah → seluruh op ditolak. Nama dicocokkan tanpa membedakan huruf besar. */
function parseFontPatch(map: unknown): [string, DocumentFont | null][] {
  if (!isPlainObject(map)) {
    throw new LakarError('SCHEMA_INVALID', `setFonts: argumen harus objek {keluarga: font|null}, bukan ${Array.isArray(map) ? 'array' : JSON.stringify(map) ?? 'undefined'}`, { hint: FONTS_HINT });
  }
  const problems: string[] = [];
  const out: [string, DocumentFont | null][] = [];
  for (const [name, value] of Object.entries(map)) {
    if (value === null) {
      out.push([name, null]);
      continue;
    }
    const r = DocumentFonts.safeParse({ [name]: value });
    if (r.success) out.push([Object.keys(r.data)[0]!, Object.values(r.data)[0]!]);
    else problems.push(zodToLakarError(r.error, name).message);
  }
  if (problems.length) throw new LakarError('SCHEMA_INVALID', `setFonts: ${problems.join('; ')}`, { hint: FONTS_HINT });
  return out;
}

const keyframeUseLabel = (u: ReturnType<typeof findKeyframeUses>[number]): string => `${u.nodeId ?? 'node'} (${u.path.join('.')})`;

/** Ganti setiap ref `{$token: from}` di dalam nilai JSON (in place); mengembalikan jumlah ref yang diganti. */
function renameRefs(value: unknown, from: string, to: string): number {
  if (Array.isArray(value)) return value.reduce<number>((n, v) => n + renameRefs(v, from, to), 0);
  if (!isPlainObject(value)) return 0;
  const keys = Object.keys(value);
  if (keys.length === 1 && keys[0] === '$token') {
    if (value.$token !== from) return 0;
    value.$token = to;
    return 1;
  }
  let n = 0;
  for (const k of keys) n += renameRefs(value[k], from, to);
  return n;
}

const CODE_PROTOTYPE_HINT =
  'prototype kode: {id, pageId, name, x, y, width, height, html | url, sourceId?}; html = satu dokumen HTML mandiri (CSS dan JS di dalamnya), url = alamat http(s) aplikasi yang sedang berjalan';
const CODE_PROTOTYPE_PATCH_KEYS = ['name', 'x', 'y', 'width', 'height', 'html', 'url', 'sourceId'] as const;

/** Ganti daftar prototype kode; daftar kosong menghapus kuncinya. */
function setCodePrototypes(w: Doc, list: CodePrototype[]): void {
  if (list.length) w.codePrototypes = list;
  else delete w.codePrototypes;
}

function codePrototypeAt(w: Doc, opName: OpKind, id: unknown): { list: CodePrototype[]; i: number } {
  const list = w.codePrototypes ?? [];
  const i = list.findIndex((p) => p.id === id);
  if (i < 0) throw new LakarError('NOT_FOUND', `${opName}: prototype ${JSON.stringify(id) ?? 'undefined'} tidak ada`, { hint: 'pakai id dari read_prototype tanpa argumen' });
  return { list, i };
}

const TOKEN_MODES_HINT = 'setTokenModes(["light","dark"]): nama mode [a-z0-9-] (maks 32), minimal satu, tanpa duplikat, elemen pertama = default; null menghapus tokenModes';
const FLOWS_HINT =
  'setFlows([{id:"Ab12Cd34", name:"Onboarding", startBoardId:"Ef56Gh78"}]): daftar utuh (bukan patch); id unik 8 karakter, startBoardId harus ID board yang ada; null menghapus flows';

/** Satu entri `setTokens` tervalidasi: hapus, nilai datar, atau definisi bertipe lengkap. */
type TokenPatchEntry = { name: string } & ({ kind: 'delete' } | { kind: 'flat'; value: string | number } | { kind: 'def'; def: TokenDefT });

/**
 * Validasi seluruh peta token sebelum apa pun diubah; satu entri salah → seluruh peta ditolak. Nilai datar untuk
 * token yang sudah ada (dan bukan token baru di transaksi ini, `pending`) wajib sah untuk tipe token itu.
 */
function parseTokenPatch(map: unknown, existing: Readonly<Record<string, TokenDefT>>, pending: ReadonlySet<string>): TokenPatchEntry[] {
  if (!isPlainObject(map)) {
    throw new LakarError('SCHEMA_INVALID', `setTokens: argumen harus objek {nama: nilai}, bukan ${Array.isArray(map) ? 'array' : JSON.stringify(map) ?? 'undefined'}`, { hint: TOKENS_HINT });
  }
  const problems: string[] = [];
  const out: TokenPatchEntry[] = [];
  for (const [name, value] of Object.entries(map)) {
    if (!TokenName.safeParse(name).success) problems.push(`nama token tidak valid: ${JSON.stringify(name)}`);
    if (value === null) out.push({ name, kind: 'delete' });
    else if (isPlainObject(value)) {
      const d = TokenDef.safeParse(value);
      if (d.success) out.push({ name, kind: 'def', def: d.data });
      else problems.push(zodToLakarError(d.error, name).message);
    } else {
      const v = TokenValue.safeParse(value);
      if (!v.success) {
        problems.push(`${name}: nilai harus angka, string tak kosong, atau {type, value, modes?}, bukan ${JSON.stringify(value) ?? 'undefined'}`);
        continue;
      }
      const old = Object.hasOwn(existing, name) && !pending.has(name) ? existing[name] : undefined;
      if (old && !isTokenValueOf(old.type, v.data)) problems.push(`${name}: nilai ${JSON.stringify(v.data)} tidak sah untuk token bertipe ${old.type}`);
      else out.push({ name, kind: 'flat', value: v.data });
    }
  }
  if (problems.length) throw new LakarError('SCHEMA_INVALID', `setTokens: ${problems.join('; ')}`, { hint: TOKENS_HINT });
  return out;
}

/**
 * Kunci variabel CSS token (salinan aturan `cssVarName` @lakar/render tanpa prefiks `--`): titik → `-`, jadi
 * `a.b` dan `a-b` sama-sama `--a-b`. Core tidak bergantung pada render; kedua aturan harus tetap sama.
 */
export const tokenCssKey = (name: string): string => name.replace(/\./g, '-');

/**
 * Tolak commit yang MENCIPTAKAN tabrakan variabel CSS (spec-collab-backlog-gaps): nama token yang belum ada di
 * `before` dan memetakan ke variabel CSS yang sama dengan token lain di `after` → CONFLICT. Tabrakan lama yang
 * sudah ada di dokumen (dibuat sebelum guard ini) tidak menggagalkan commit lain — input lama tetap valid (AD-4).
 */
export function assertNoCssVarCollision(before: Readonly<Record<string, unknown>> | undefined, after: Readonly<Record<string, unknown>> | undefined): void {
  if (!after) return;
  const byKey = new Map<string, string[]>();
  for (const name of Object.keys(after)) {
    const key = tokenCssKey(name);
    const group = byKey.get(key);
    if (group) group.push(name);
    else byKey.set(key, [name]);
  }
  for (const [key, names] of byKey) {
    if (names.length < 2) continue;
    const fresh = names.find((n) => !before || !Object.hasOwn(before, n));
    if (fresh === undefined) continue;
    const other = names.find((n) => n !== fresh)!;
    throw new LakarError('CONFLICT', `token ${fresh} bertabrakan dengan token ${other}: keduanya menjadi variabel CSS --${key}`, {
      hint: 'titik dan tanda hubung sama-sama menjadi "-" di variabel CSS; pilih nama lain, atau rename/hapus token yang lama dulu',
    });
  }
}

/**
 * Transaksi copy-on-write (AD-4): semua op bekerja di `structuredClone(doc)`.
 * `commit` mengembalikan dokumen baru (rev +1) + entri riwayat; `rollback` membuang salinan kerja.
 * Dokumen asli tidak pernah dimutasi.
 */
export function beginTransaction(doc: Doc, opts: TransactionOptions): Transaction {
  let work: Doc | undefined = host.structuredClone(doc);
  const ids = IdAllocator.forDocument(doc, opts.random);
  /** ID node baru dalam urutan pembuatan; difilter ke yang masih ada saat commit. */
  const createdIds: string[] = [];
  const ops = new Map<OpKind, number>();
  /** Invers per op sukses, urut penerapan (AD-8); dibalik saat commit. */
  const inverses: DocOp[][] = [];
  /** Token baru dari nilai datar di transaksi ini: tipenya diinferensi saat commit (AD-11, seperti migrasi). */
  const pendingFlat = new Set<string>();
  /** Patch update yang sukses, urut pemanggilan; bukan invers/internal (cascade constraints tidak ikut). */
  const updates: RecordedUpdate[] = [];
  const now = opts.now ?? (() => new Date());

  /** Catat patch mentah op update yang sudah lolos dan diterapkan; kunci `undefined` bukan tulisan. */
  const recordUpdate = (id: string, patch: unknown): void => {
    if (!isPlainObject(patch)) return;
    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(patch)) if (v !== undefined) clean[k] = host.structuredClone(v);
    if (Object.keys(clean).length) updates.push({ id, patch: clean });
  };

  const live = (): Doc => {
    if (!work) throw new Error('transaksi sudah ditutup (commit/rollback)');
    return work;
  };
  /**
   * Jalankan op: hitung dan catat inversnya hanya bila sukses (op yang melempar tidak meninggalkan jejak).
   * `undo` dipanggil op sesudah validasi, dengan op yang membatalkan efeknya.
   */
  const op = <T>(kind: OpKind, fn: (w: Doc, undo: (inv: DocOp) => void) => T): T => {
    const inv: DocOp[] = [];
    const result = fn(live(), (o) => inv.push(o));
    ops.set(kind, (ops.get(kind) ?? 0) + 1);
    inverses.push(inv);
    return result;
  };
  /** Jalankan `f` yang memutasi lebih dari satu tempat; gagal di tengah → salinan kerja dipulihkan (op atomik). */
  const withRollback = <T>(f: () => T): T => {
    const snap = host.structuredClone(live());
    try {
      return f();
    } catch (e) {
      work = snap;
      throw e;
    }
  };

  /**
   * Detach instance `iid` (AD-12) di tempat: diganti salinan beku hasil ekspansinya (ID baru, isi slot tetap).
   * Mengembalikan ID akar baru (`null` = akar tersembunyi, instance dihapus) dan invers urut penerapan undo.
   */
  const detachOne = (w: Doc, opName: OpKind, iid: string): { id: string | null; inv: DocOp[] } => {
    const loc = mustLocate(w, opName, iid, 'instance');
    if (loc.node.type !== 'instance') {
      throw new LakarError('SCHEMA_INVALID', `${opName}: node ${loc.node.type} ${iid} bukan instance`, { hint: 'detach hanya untuk node bertipe instance' });
    }
    const inst = loc.node;
    const back = reinsertOp(loc);
    const expanded = expandInstanceAt(w, iid);
    if (!expanded) {
      loc.siblings.splice(loc.index, 1);
      if (loc.slot) pruneSlots(loc.slot.instance, loc.slot.name);
      return { id: null, inv: [back] };
    }
    const built = detachedNode(expanded, inst, () => ids.next());
    const parsed = ChildNode.safeParse(built.node);
    if (!parsed.success) throw zodToLakarError(parsed.error, `${opName} instance ${iid}`);
    const restore = remapAfterDetach(w, iid, built.map);
    loc.siblings[loc.index] = parsed.data;
    createdIds.push(...built.fresh);
    return { id: parsed.data.id, inv: [{ op: 'remove', id: parsed.data.id }, back, ...restore] };
  };

  /** Detach semua instance tersimpan dari `masters` di luar `exclude`; invers per langkah (urut penerapan). */
  const detachAll = (w: Doc, opName: OpKind, masters: ReadonlySet<string>, exclude?: ReadonlySet<string>): DocOp[][] =>
    instancesOf(w, masters, exclude).map((iid) => detachOne(w, opName, iid).inv);

  /** Catat invers langkah detach (langkah terakhir dibatalkan lebih dulu). */
  const undoSteps = (steps: DocOp[][], undo: (inv: DocOp) => void) => {
    for (const s of [...steps].reverse()) s.forEach(undo);
  };

  /**
   * Siapkan override `patch` pada `address` (ID instance = akar, atau komposit) milik instance `inst` tanpa
   * memutasi: validasi node efektif (`NodeInput`), lalu kembalikan penerap (mencari ulang instance) dan inversnya.
   */
  const prepareOverride = (w: Doc, opName: OpKind, inst: InstanceNode, address: string, patch: Record<string, unknown>) => {
    for (const key of Object.keys(patch)) {
      if (Object.hasOwn(FORBIDDEN_PATCH_KEYS, key) || key === 'component') {
        throw new LakarError('SCHEMA_INVALID', `${opName}: properti ${key} pada isi instance ${address} tidak bisa di-override`, { hint: OVERRIDE_HINT });
      }
      if (!OVERRIDABLE_PROPS.includes(key)) {
        throw new LakarError('SCHEMA_INVALID', `${opName}: properti ${key} tidak dikenal untuk override`, { hint: OVERRIDE_HINT });
      }
    }
    const hit = expandedNodeAt(w, address);
    if (!hit) {
      throw new LakarError('NOT_FOUND', `${opName}: isi instance ${address} tidak ada`, {
        hint: 'alamat = <instanceId>/<idNodeMaster>[/…] dari get()/find() atau seleksi; node yang disembunyikan prop boolean tidak bisa dialamati',
      });
    }
    const parent = hit.parent ?? (address === inst.id ? (locate(w, inst.id)?.parent ?? null) : null);
    const norm = implicitAbsolute(parent as AnyNode | null, patch) as Record<string, unknown>;
    mergePatch(opName, hit.node as unknown as AnyNode, norm);
    const key = address === inst.id ? inst.componentId : address.slice(inst.id.length + 1);
    const old = inst.overrides?.[key] ?? {};
    const restore: Record<string, unknown> = {};
    const fresh: string[] = [];
    for (const [p, v] of Object.entries(norm)) {
      if (v === undefined) continue;
      if (!Object.hasOwn(old, p)) fresh.push(p);
      else if (!sameValue(old[p], v)) restore[p] = host.structuredClone(old[p]);
    }
    const inv: DocOp[] = [];
    if (Object.keys(restore).length) inv.push({ op: 'update', id: address, patch: restore });
    if (fresh.length) inv.push({ op: 'resetOverride', id: address, props: fresh });
    const apply = () => {
      const target = locate(live(), inst.id)!.node as InstanceNode;
      const entry: Record<string, unknown> = { ...(target.overrides?.[key] ?? {}) };
      for (const [p, v] of Object.entries(norm)) if (v !== undefined) entry[p] = v;
      target.overrides = { ...(target.overrides ?? {}), [key]: entry };
    };
    return { apply, inv };
  };

  /**
   * Siapkan override breakpoint pada alamat `<boardBreakpoint>/<layerBase>` tanpa memutasi: validasi terhadap
   * node efektif hasil cascade, lalu tulis hanya ke map milik breakpoint board itu (bukan base/wider).
   */
  const prepareBreakpointOverride = (w: Doc, opName: OpKind, board: BoardNode, address: string, patch: Record<string, unknown>) => {
    for (const key of Object.keys(patch)) {
      if (Object.hasOwn(FORBIDDEN_PATCH_KEYS, key) || key === 'component') {
        throw new LakarError('SCHEMA_INVALID', `${opName}: properti ${key} pada layer breakpoint ${address} tidak bisa di-override`, { hint: OVERRIDE_HINT });
      }
      if (!OVERRIDABLE_PROPS.includes(key)) {
        throw new LakarError('SCHEMA_INVALID', `${opName}: properti ${key} tidak dikenal untuk override`, { hint: OVERRIDE_HINT });
      }
    }
    const hit = expandedDocumentNodeAt(w, address);
    if (!hit) {
      throw new LakarError('NOT_FOUND', `${opName}: layer breakpoint ${address} tidak ada`, {
        hint: 'alamat = <breakpointBoardId>/<idLayerBase> dari seleksi/inspect; layer yang dihapus di base tidak bisa dialamati',
      });
    }
    const norm = implicitAbsolute(hit.parent as AnyNode | null, patch) as Record<string, unknown>;
    mergePatch(opName, hit.node as unknown as AnyNode, norm);
    const key = address.slice(board.id.length + 1);
    const old = board.breakpoint?.overrides?.[key] ?? {};
    const restore: Record<string, unknown> = {};
    const fresh: string[] = [];
    for (const [prop, value] of Object.entries(norm)) {
      if (value === undefined) continue;
      if (!Object.hasOwn(old, prop)) fresh.push(prop);
      else if (!sameValue(old[prop], value)) restore[prop] = host.structuredClone(old[prop]);
    }
    const inv: DocOp[] = [];
    if (Object.keys(restore).length) inv.push({ op: 'update', id: address, patch: restore });
    if (fresh.length) inv.push({ op: 'resetOverride', id: address, props: fresh });
    const apply = () => {
      const target = locate(live(), board.id)!.node as BoardNode;
      const meta = { ...(target.breakpoint ?? { baseId: board.breakpoint!.baseId }) };
      const entry: Record<string, unknown> = { ...(meta.overrides?.[key] ?? {}) };
      for (const [prop, value] of Object.entries(norm)) if (value !== undefined) entry[prop] = value;
      meta.overrides = { ...(meta.overrides ?? {}), [key]: entry };
      target.breakpoint = meta;
    };
    return { apply, inv };
  };

  /** Kunci override breakpoint yang termasuk subtree alamat efektif `key` (fallback key sendiri untuk yatim). */
  const breakpointSubtreeKeys = (w: Doc, board: BoardNode, key: string): Set<string> => {
    const hit = expandedDocumentNodeAt(w, `${board.id}/${key}`);
    if (!hit) return new Set([key]);
    const prefix = `${board.id}/`;
    const out = new Set<string>([key]);
    const walk = (n: { id: string; type: string; children?: readonly unknown[] }) => {
      if (n.type !== 'frame') return;
      for (const c of n.children as { id: string; type: string; children?: readonly unknown[] }[]) {
        if (c.id.startsWith(prefix)) out.add(c.id.slice(prefix.length));
        walk(c);
      }
    };
    walk(hit.node as never);
    return out;
  };

  return {
    get open() {
      return work !== undefined;
    },

    view() {
      return live();
    },

    add(parentId, raw) {
      return op('add', (w, undo) => {
        if (isComposite(parentId)) {
          if (breakpointRoot(w, parentId)) refuseBreakpointStructure('add');
          // Isi slot instance (AD-12): parent = "<instanceId>/<frameSlot>".
          const t = slotTarget(w, 'add', parentId);
          const input = parseInput('add', implicitAbsolute(t.frame, raw));
          if (input.type === 'board') throw new LakarError('SCHEMA_INVALID', 'board hanya boleh menjadi anak halaman', { hint: 'pakai add(null, {type:"board",...})' });
          const id = ids.next();
          slotList(t).push(buildNode(input, id, undefined) as ChildNode);
          createdIds.push(id);
          undo({ op: 'remove', id });
          return id;
        }
        const pid = parentId === null ? null : requireId('add', 'parentId', parentId);
        // ID halaman (viewer: board baru di halaman aktif); halaman bukan node, jadi dicari terpisah.
        const page = pid === null ? w.pages[0]! : w.pages.find((p) => p.id === pid);
        const toPage = pid === null || page !== undefined;
        // Parent dicari tanpa throw dulu (normalisasi x/y); urutan error lama tetap (skema → parent).
        const input = parseInput('add', toPage ? implicitPageAbsolute(raw) : implicitAbsolute(locate(w, pid!)?.node, raw));
        let target: Container | null = null;
        if (toPage) {
          // Node non-board langsung di halaman = node bebas (v20, paritas Figma): koordinat halaman.
          if (input.type !== 'board') assertPageRoot(pid === null ? 'add(null, …)' : 'add(pageId, …)', input as Record<string, unknown>);
        } else {
          const parent = mustLocate(w, 'add', pid, 'parent');
          if (input.type === 'board') {
            throw new LakarError('SCHEMA_INVALID', 'board hanya boleh menjadi anak halaman', { hint: 'pakai add(null, {type:"board",...})' });
          }
          if (parent.node.type === 'board' && parent.node.breakpoint !== undefined) refuseBreakpointStructure('add');
          if (!isContainer(parent.node)) {
            throw new LakarError('SCHEMA_INVALID', `node ${parent.node.type} ${pid} tidak bisa punya anak`, {
              hint: 'hanya board dan frame yang bisa punya anak; tambahkan ke board atau frame',
            });
          }
          target = parent.node;
        }
        const id = ids.next();
        const node = buildNode(input, id, undefined);
        if (target === null) page!.children.push(node as PageChild);
        else target.children.push(node as ChildNode);
        createdIds.push(id);
        undo({ op: 'remove', id });
        return id;
      });
    },

    update(id, patch) {
      op('update', (w, undo) => {
        if (isComposite(id)) {
          const bp = breakpointRoot(w, id);
          if (bp) {
            if (!isPlainObject(patch)) mergePatch('update', bp, patch);
            const prep = prepareBreakpointOverride(w, 'update', bp, id, patch as Record<string, unknown>);
            prep.apply();
            prep.inv.forEach(undo);
            recordUpdate(id, patch);
            return;
          }
          // Alamat komposit (AD-12) → override pada instance terluar (segmen pertama).
          const iid = id.split('/')[0]!;
          const loc = mustLocate(w, 'update', iid, 'instance');
          if (loc.node.type !== 'instance') throw new LakarError('NOT_FOUND', `update: isi instance ${id} tidak ada (${iid} bukan instance)`, { hint: CONTENT_HINT });
          if (!isPlainObject(patch)) mergePatch('update', loc.node, patch);
          const prep = prepareOverride(w, 'update', loc.node, id, patch as Record<string, unknown>);
          prep.apply();
          prep.inv.forEach(undo);
          recordUpdate(id, patch);
          return;
        }
        const loc = mustLocate(w, 'update', requireId('update', 'id', id));
        let own: unknown = patch;
        let over: ReturnType<typeof prepareOverride> | undefined;
        if (loc.node.type === 'instance' && isPlainObject(patch)) {
          // Kunci non-instance pada instance = override akar (kunci componentId), mis. fills dari panel Design.
          const mine: Record<string, unknown> = {};
          const rest: Record<string, unknown> = {};
          for (const [k, v] of Object.entries(patch)) ((INSTANCE_KEYS.includes(k) && k !== 'animations') || Object.hasOwn(FORBIDDEN_PATCH_KEYS, k) ? mine : rest)[k] = v;
          if (Object.keys(rest).length) {
            over = prepareOverride(w, 'update', loc.node, loc.node.id, rest);
            own = mine;
          }
        }
        const input = mergePatch('update', loc.node, implicitAbsolute(loc.parent, own));
        // Carry variant (spec-override-engine): penukaran `variant` atau anchor `componentId` dalam satu set
        // menerjemahkan override lama by name-path. Patch overrides eksplisit tetap menang (mekanisme escape hatch).
        if (loc.node.type === 'instance' && isPlainObject(patch)) {
          const before = loc.node;
          const after = input as InstanceNode;
          const componentChanged = Object.hasOwn(patch, 'componentId') && after.componentId !== before.componentId;
          const variantChanged = Object.hasOwn(patch, 'variant') && !sameValue(after.variant, before.variant);
          if ((componentChanged || variantChanged) && patch.overrides === undefined) {
            const carried = carryOverridesForVariant(w, before, { componentId: after.componentId, variant: after.variant });
            if (carried) {
              if (Object.keys(carried.overrides).length) (input as { overrides?: unknown }).overrides = carried.overrides;
              else delete (input as { overrides?: unknown }).overrides;
            }
          }
        }
        const vanishing = loc.node.type !== 'board' && loc.node.type !== 'instance' && loc.node.component !== undefined && (input as { component?: unknown }).component === undefined;
        const apply = (steps: DocOp[][]) => {
          const at = steps.length ? mustLocate(live(), 'update', loc.node.id) : loc;
          const next = buildNode(input, at.node.id, 'children' in at.node ? at.node.children : undefined);
          const revert = revertPatch(at.node, next);
          at.siblings[at.index] = next;
          over?.apply();
          over?.inv.forEach(undo);
          if (revert) undo({ op: 'update', id: next.id, patch: revert });
          // Propagasi constraints (v14): resize width/height angka → anak absolute ber-constraints menyesuaikan
          // (rekursif untuk stretch/scale). Inversnya didaftarkan SESUDAH invers parent: undo menormalkan
          // ukuran parent dulu (constraint-nya berjalan lagi mundur), lalu posisi anak dipulihkan persis.
          const bw = numOr((at.node as Dims).width);
          const bh = numOr((at.node as Dims).height);
          const aw = numOr((next as Dims).width);
          const ah = numOr((next as Dims).height);
          const dw = aw !== undefined && bw !== undefined ? aw - bw : 0;
          const dh = ah !== undefined && bh !== undefined ? ah - bh : 0;
          if ((dw || dh) && 'children' in next && next.children.length) {
            const cinv: DocOp[] = [];
            cascadeConstraints(next.children, dw, dh, bw, bh, cinv);
            cinv.forEach(undo);
          }
          undoSteps(steps, undo);
        };
        // Lepas status master lewat patch component:null → instancenya di-detach dulu (AD-12).
        if (vanishing) withRollback(() => apply(detachAll(live(), 'update', new Set([loc.node.id]))));
        else apply([]);
        recordUpdate(id, patch);
      });
    },

    replace(id, raw) {
      op('replace', (w, undo) => {
        if (breakpointRoot(w, id)) refuseBreakpointStructure('replace');
        const loc = mustLocate(w, 'replace', requireId('replace', 'id', id));
        if (isPlainObject(raw) && (Object.hasOwn(raw, 'id') || Object.hasOwn(raw, 'children'))) {
          throw new LakarError('SCHEMA_INVALID', 'replace: node pengganti tidak boleh membawa id atau children', {
            hint: 'ID dan posisi dipertahankan otomatis; anak dipertahankan bila tipe baru frame/board',
          });
        }
        // Node bebas (v20): pengganti tetap absolute di halaman; x/y lama dipakai bila pengganti tidak membawanya.
        const freeRoot = !loc.parent && !loc.slot && loc.node.type !== 'board';
        const carried = freeRoot && isPlainObject(raw) && raw.type !== 'board' ? { x: (loc.node as { x?: unknown }).x, y: (loc.node as { y?: unknown }).y, ...implicitPageAbsolute(raw) as Record<string, unknown> } : raw;
        const input = parseInput('replace', freeRoot ? carried : implicitAbsolute(loc.parent, raw));
        if (freeRoot && input.type !== 'board') assertPageRoot('replace', input as Record<string, unknown>);
        const old = loc.node;
        if (old.type === 'board' && input.type !== 'board') {
          throw new LakarError('SCHEMA_INVALID', `replace: board ${old.id} hanya bisa diganti dengan board, bukan ${input.type}`, {
            hint: 'board hanya bisa diganti board; untuk mengubah properti board pakai update atau replace dengan {type:"board",...}',
          });
        }
        if (old.type !== 'board' && input.type === 'board') {
          throw new LakarError('SCHEMA_INVALID', `replace: ${old.type} ${old.id} tidak bisa menjadi board`, {
            hint: 'board hanya boleh menjadi anak halaman; buat board baru dengan add(null, {type:"board",...})',
          });
        }
        const children = 'children' in old ? old.children : [];
        if (children.length > 0 && input.type !== 'frame' && input.type !== 'board') {
          throw new LakarError('SCHEMA_INVALID', `replace: ${old.type} ${old.id} punya ${children.length} anak; tipe ${input.type} tidak bisa punya anak`, {
            hint: 'pindahkan anaknya (move) atau hapus (remove) dulu, atau ganti ke tipe frame agar anak dipertahankan',
          });
        }
        const back: DocOp = { op: 'replace', id: old.id, node: host.structuredClone(propsOf(old)) };
        const vanishing = old.type !== 'board' && old.type !== 'instance' && old.component !== undefined && (input as { component?: unknown }).component === undefined;
        if (!vanishing) {
          loc.siblings[loc.index] = buildNode(input, old.id, children);
          undo(back);
          return;
        }
        // Pengganti tanpa component = master hilang → instancenya di-detach dulu di op yang sama (AD-12).
        withRollback(() => {
          const steps = detachAll(live(), 'replace', new Set([old.id]));
          const at = mustLocate(live(), 'replace', old.id);
          at.siblings[at.index] = buildNode(input, old.id, 'children' in at.node ? at.node.children : []);
          undo(back);
          undoSteps(steps, undo);
        });
      });
    },

    move(id, parentId, index) {
      op('move', (w, undo) => {
        if (breakpointRoot(w, id) || breakpointRoot(w, parentId)) refuseBreakpointStructure('move');
        const loc = mustLocate(w, 'move', requireId('move', 'id', id));
        const node = loc.node;
        let dest: AnyNode[];
        let slot: ReturnType<typeof slotTarget> | undefined;
        const toPage = parentId === null ? loc.page : node.type !== 'board' && !isComposite(parentId) ? w.pages.find((p) => p.id === parentId) : undefined;
        if (toPage) {
          // Board: urutan di halamannya. Node lain → node bebas (v20) di halaman itu (null = halaman node sekarang);
          // pemanggil mengirim update position/x/y koordinat halaman di transaksi yang sama.
          dest = toPage.children;
        } else if (isComposite(parentId!)) {
          // Ke slot instance (AD-12); daftar slot baru dibuat hanya bila op lolos validasi.
          slot = slotTarget(w, 'move', parentId);
          if (node.type === 'board') throw new LakarError('SCHEMA_INVALID', 'move: board hanya boleh menjadi anak halaman', { hint: 'untuk mengubah urutan board pakai move(boardId, null, index)' });
          if (slot.instance.id === node.id || slot.loc.ancestors.some((a) => a.id === node.id)) {
            throw new LakarError('SCHEMA_INVALID', `move: ${node.id} tidak bisa dipindah ke slot di dalam dirinya sendiri (${parentId})`, { hint: 'pilih slot di luar subtree node yang dipindah' });
          }
          dest = slot.instance.slots?.[slot.name] ?? [];
        } else {
          const pid = requireId('move', 'parentId', parentId);
          const target = mustLocate(w, 'move', pid, 'parent');
          if (node.type === 'board') {
            throw new LakarError('SCHEMA_INVALID', 'move: board hanya boleh menjadi anak halaman', {
              hint: 'untuk mengubah urutan board pakai move(boardId, null, index)',
            });
          }
          if (pid === node.id || target.ancestors.some((a) => a.id === node.id)) {
            throw new LakarError('SCHEMA_INVALID', `move: ${node.id} tidak bisa dipindah ke dirinya sendiri atau keturunannya (${pid})`, {
              hint: 'pilih parent di luar subtree node yang dipindah',
            });
          }
          if (target.node.type === 'board' && target.node.breakpoint !== undefined) refuseBreakpointStructure('move');
          if (!isContainer(target.node)) {
            throw new LakarError('SCHEMA_INVALID', `move: node ${target.node.type} ${pid} tidak bisa punya anak`, {
              hint: 'hanya board dan frame yang bisa punya anak; pindahkan ke board atau frame',
            });
          }
          dest = target.node.children;
        }
        const max = dest.length - (dest === loc.siblings ? 1 : 0);
        if (index !== undefined && (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index > max)) {
          throw new LakarError('SCHEMA_INVALID', `move: index harus integer 0..${max}, bukan ${JSON.stringify(index) ?? 'undefined'}`, {
            hint: 'index = posisi akhir di antara anak parent tujuan; hilangkan index untuk menaruh di akhir',
          });
        }
        // Asal di slot yatim (tanpa alamat): invers memulihkan peta slots instance utuh.
        const orphanBack = loc.slot && !loc.slot.address ? reinsertOp(loc) : undefined;
        loc.siblings.splice(loc.index, 1);
        if (slot && dest.length === 0 && slot.instance.slots?.[slot.name] === undefined) dest = slotList(slot);
        const at = index ?? dest.length;
        dest.splice(at, 0, node);
        if (loc.slot) pruneSlots(loc.slot.instance, loc.slot.name);
        // Pindah ke posisi yang sama (wadah dan indeks akhir sama) tidak menghasilkan invers.
        if (dest === loc.siblings && at === loc.index) return;
        if (orphanBack) {
          undo({ op: 'remove', id: node.id });
          undo(orphanBack);
        } else undo({ op: 'move', id: node.id, parentId: rootAddress(loc), index: loc.index });
      });
    },

    duplicate(id, patch) {
      return op('duplicate', (w, undo) => {
        if (breakpointRoot(w, id)) refuseBreakpointStructure('duplicate');
        const loc = mustLocate(w, 'duplicate', requireId('duplicate', 'id', id));
        // Satu pintu salinan (spec-paste-id-uniqueness): ID baru untuk seluruh subtree termasuk isi slot instance;
        // bind/slot master salinan menunjuk node salinan; varian yang kombinasinya sudah dipakai dilepas dari set.
        const { node: copy, map, fresh } = remapIdsDeep(loc.node, ids, { doc: w });
        // Patch di atas salinan (isi slot ber-ID baru ikut, kecuali patch membawa slots sendiri); pesan error tetap
        // menyebut ID sumber.
        const root =
          patch === undefined
            ? copy
            : buildNode(mergePatch('duplicate', { ...copy, id: loc.node.id } as AnyNode, implicitAbsolute(loc.parent, patch)), copy.id, 'children' in copy ? copy.children : undefined);
        // `component` dari patch boleh menunjuk node asal: petakan ke salinan juga (idempoten untuk salinan).
        remapComponentIds(root, map);
        loc.siblings.splice(loc.index + 1, 0, root);
        createdIds.push(...fresh);
        undo({ op: 'remove', id: root.id });
        return root.id;
      });
    },

    remove(id) {
      op('remove', (w, undo) => {
        if (breakpointRoot(w, id)) refuseBreakpointStructure('remove');
        const loc = mustLocate(w, 'remove', requireId('remove', 'id', id));
        if (loc.node.type === 'board' && breakpointBoards(w, loc.node.id).length) {
          throw new LakarError('CONFLICT', `remove: base board ${loc.node.id} masih dirujuk breakpoint`, {
            hint: 'hapus breakpoint board yang merujuknya lebih dulu (boleh dalam transaksi yang sama), atau ubah baseId breakpoint itu',
          });
        }
        const masters = mastersIn(loc.node);
        const removeAt = (at: Location) => {
          // Board: parent = ID halamannya (bisa bukan halaman pertama); isi slot: alamat slot.
          const back = reinsertOp(at);
          at.siblings.splice(at.index, 1);
          if (at.slot) pruneSlots(at.slot.instance, at.slot.name);
          undo(back);
        };
        if (!masters.size) return removeAt(loc);
        // Master ikut terhapus → instancenya di luar subtree ini di-detach dulu, di op yang sama (AD-12).
        const inside = new Set(subtree(loc.node).map((n) => n.id));
        withRollback(() => {
          const steps = detachAll(live(), 'remove', masters, inside);
          removeAt(mustLocate(live(), 'remove', loc.node.id));
          undoSteps(steps, undo);
        });
      });
    },

    insert(parentId, raw, index) {
      return op('insert', (w, undo) => {
        if (breakpointRoot(w, parentId)) refuseBreakpointStructure('insert');
        const slot = isComposite(parentId) ? slotTarget(w, 'insert', parentId) : undefined;
        const pid = parentId === null || slot ? null : requireId('insert', 'parentId', parentId);
        if (!isPlainObject(raw)) {
          throw new LakarError('SCHEMA_INVALID', `insert: node harus objek node tersimpan, bukan ${Array.isArray(raw) ? 'array' : JSON.stringify(raw) ?? 'undefined'}`, {
            hint: 'insert menerima node utuh dengan id dan children (mis. dari op invers remove)',
          });
        }
        const page = slot ? undefined : pid === null ? w.pages[0]! : w.pages.find((p) => p.id === pid);
        let dest: AnyNode[];
        let node: AnyNode;
        if (slot) {
          if (raw.type === 'board') throw new LakarError('SCHEMA_INVALID', 'board hanya boleh menjadi anak halaman', { hint: 'insert(pageId | null, board)' });
          const parsed = ChildNode.safeParse(raw);
          if (!parsed.success) throw zodToLakarError(parsed.error, 'insert');
          dest = slot.instance.slots?.[slot.name] ?? [];
          node = parsed.data;
        } else if (page) {
          // Board, atau node bebas (v20) yang wajib absolute berkoordinat halaman.
          const parsed = raw.type === 'board' ? BoardNode.safeParse(raw) : ChildNode.safeParse(raw);
          if (!parsed.success) throw zodToLakarError(parsed.error, 'insert');
          if (raw.type !== 'board') assertPageRoot('insert(pageId, …)', parsed.data as Record<string, unknown>);
          dest = page.children;
          node = parsed.data;
        } else {
          const parent = mustLocate(w, 'insert', pid!, 'parent');
          if (raw.type === 'board') throw new LakarError('SCHEMA_INVALID', 'board hanya boleh menjadi anak halaman', { hint: 'insert(pageId | null, board)' });
          if (parent.node.type === 'board' && parent.node.breakpoint !== undefined) refuseBreakpointStructure('insert');
          if (!isContainer(parent.node)) {
            throw new LakarError('SCHEMA_INVALID', `node ${parent.node.type} ${pid} tidak bisa punya anak`, {
              hint: 'hanya board dan frame yang bisa punya anak; sisipkan ke board atau frame',
            });
          }
          const parsed = ChildNode.safeParse(raw);
          if (!parsed.success) throw zodToLakarError(parsed.error, 'insert');
          dest = parent.node.children;
          node = parsed.data;
        }
        if (index !== undefined && (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index > dest.length)) {
          throw new LakarError('SCHEMA_INVALID', `insert: index harus integer 0..${dest.length}, bukan ${JSON.stringify(index) ?? 'undefined'}`, {
            hint: 'index = posisi di antara anak parent tujuan; hilangkan index untuk menaruh di akhir',
          });
        }
        const fresh = subtree(node).map((n) => n.id);
        const taken = new Set(collectIds(w));
        const seen = new Set<string>();
        for (const nid of fresh) {
          if (taken.has(nid) || seen.has(nid)) {
            throw new LakarError('CONFLICT', `insert: ID ${nid} sudah dipakai di dokumen`, {
              hint: 'node dengan ID ini sudah ada (mis. undo yang sudah diterapkan); muat ulang dokumen',
            });
          }
          seen.add(nid);
        }
        if (slot && dest.length === 0) dest = slotList(slot);
        dest.splice(index ?? dest.length, 0, node);
        for (const nid of fresh) ids.reserve(nid);
        createdIds.push(...fresh);
        undo({ op: 'remove', id: node.id });
        return node.id;
      });
    },

    setTokens(map) {
      op('setTokens', (w, undo) => {
        const tokens = { ...(w.tokens ?? {}) };
        const entries = parseTokenPatch(map, tokens, pendingFlat);
        const prev = { ...tokens };
        for (const e of entries) {
          if (e.kind === 'delete') {
            delete tokens[e.name];
            pendingFlat.delete(e.name);
          } else if (e.kind === 'def') {
            tokens[e.name] = e.def;
            pendingFlat.delete(e.name);
          } else if (Object.hasOwn(tokens, e.name) && !pendingFlat.has(e.name)) {
            tokens[e.name] = { ...tokens[e.name]!, value: e.value } as TokenDefT;
          } else {
            // Tipe sementara dari nilai; diganti hasil inferensi pemakaian saat commit.
            tokens[e.name] = { type: tokenTypeOfValue(e.value), value: e.value } as TokenDefT;
            pendingFlat.add(e.name);
          }
        }
        w.tokens = tokens;
        // Invers hanya untuk token yang benar-benar berubah (set ke nilai sama / hapus token tak ada → tanpa invers).
        const revert: Record<string, unknown> = {};
        for (const e of entries) {
          if (sameValue(prev[e.name], tokens[e.name])) continue;
          revert[e.name] = Object.hasOwn(prev, e.name) ? host.structuredClone(prev[e.name]) : null;
        }
        if (Object.keys(revert).length) undo({ op: 'setTokens', tokens: revert });
      });
    },

    setKeyframes(map) {
      op('setKeyframes', (w, undo) => {
        const entries = parseKeyframePatch(map);
        const current = { ...(w.keyframes ?? {}) };
        const next = { ...current };
        for (const e of entries) {
          if (e.kind === 'delete') delete next[e.name];
          else next[e.name] = e.def;
        }
        if (Object.keys(next).length > KEYFRAMES_MAX) {
          throw new LakarError('SCHEMA_INVALID', `setKeyframes: hasilnya ${Object.keys(next).length} definisi; maksimum ${KEYFRAMES_MAX} per dokumen`, { hint: KEYFRAMES_HINT });
        }
        // Delete yang masih dirujuk ditolak sebelum tabel berubah; hint menyebut maksimal 5 pemakai pertama.
        const deleted = new Set(entries.filter((e) => e.kind === 'delete' && Object.hasOwn(current, e.name)).map((e) => e.name));
        if (deleted.size) {
          const uses = findKeyframeUses(w).filter((u) => deleted.has(u.name));
          if (uses.length) {
            const names = [...new Set(uses.map((u) => u.name))].join(', ');
            throw new LakarError('CONFLICT', `setKeyframes: keyframes ${names} masih dirujuk animations`, {
              hint: `pemakaian: ${uses.slice(0, 5).map(keyframeUseLabel).join('; ')}${uses.length > 5 ? '; …' : ''}. Hapus atau ganti keyframesRef pada node itu dulu`,
            });
          }
        }
        const revert: Record<string, unknown> = {};
        for (const e of entries) {
          if (sameValue(current[e.name], next[e.name])) continue;
          revert[e.name] = Object.hasOwn(current, e.name) ? host.structuredClone(current[e.name]) : null;
        }
        if (!Object.keys(revert).length) return;
        w.keyframes = next;
        undo({ op: 'setKeyframes', keyframes: revert });
      });
    },

    setIcons(map) {
      op('setIcons', (w, undo) => {
        const entries = parseIconPatch(map);
        const current = w.icons ?? {};
        const next: Record<string, CustomIcon> = { ...current };
        for (const [name, icon] of entries) {
          if (icon === null) delete next[name];
          else next[name] = icon;
        }
        if (Object.keys(next).length > CUSTOM_ICONS_MAX) {
          throw new LakarError('SCHEMA_INVALID', `setIcons: hasilnya ${Object.keys(next).length} ikon; maksimum ${CUSTOM_ICONS_MAX} per dokumen`, { hint: 'hapus ikon yang tidak dipakai dulu' });
        }
        const gone = new Set(entries.filter(([name, icon]) => icon === null && Object.hasOwn(current, name)).map(([name]) => name));
        if (gone.size) {
          const uses = findCustomIconUses(w).filter((u) => gone.has(u.name));
          if (uses.length) {
            const nodes = [...new Set(uses.map((u) => u.nodeId ?? 'node'))];
            throw new LakarError('CONFLICT', `setIcons: ikon ${[...new Set(uses.map((u) => u.name))].join(', ')} masih dipakai`, {
              hint: `dipakai node: ${nodes.slice(0, 5).join(', ')}${nodes.length > 5 ? ', …' : ''}. Ganti atau hapus node icon itu dulu`,
            });
          }
        }
        const revert: Record<string, unknown> = {};
        for (const [name] of entries) {
          if (sameValue(current[name], next[name])) continue;
          revert[name] = Object.hasOwn(current, name) ? host.structuredClone(current[name]) : null;
        }
        if (!Object.keys(revert).length) return;
        if (Object.keys(next).length) w.icons = next;
        else delete w.icons;
        undo({ op: 'setIcons', icons: revert });
      });
    },

    setFonts(map) {
      op('setFonts', (w, undo) => {
        const entries = parseFontPatch(map);
        const current = w.fonts ?? {};
        const next: Record<string, DocumentFont> = { ...current };
        for (const [name, font] of entries) {
          if (font === null) delete next[name];
          else next[name] = font;
        }
        if (Object.keys(next).length > DOCUMENT_FONTS_MAX) {
          throw new LakarError('SCHEMA_INVALID', `setFonts: hasilnya ${Object.keys(next).length} keluarga; maksimum ${DOCUMENT_FONTS_MAX} per dokumen`, { hint: 'hapus font yang tidak dipakai dulu' });
        }
        const revert: Record<string, unknown> = {};
        for (const [name] of entries) {
          if (sameValue(current[name], next[name])) continue;
          revert[name] = Object.hasOwn(current, name) ? host.structuredClone(current[name]) : null;
        }
        if (!Object.keys(revert).length) return;
        if (Object.keys(next).length) w.fonts = next;
        else delete w.fonts;
        undo({ op: 'setFonts', fonts: revert });
      });
    },

    renameKeyframe(fromRaw, toRaw) {
      op('renameKeyframe', (w, undo) => {
        const from = requireKeyframeName('renameKeyframe', 'from', fromRaw);
        const to = requireKeyframeName('renameKeyframe', 'to', toRaw);
        const table = w.keyframes ?? {};
        if (!Object.hasOwn(table, from)) {
          throw new LakarError('KEYFRAME_UNKNOWN', `renameKeyframe: keyframes ${from} tidak ada`, { hint: KEYFRAME_RENAME_HINT });
        }
        if (from === to) return;
        if (Object.hasOwn(table, to)) {
          throw new LakarError('CONFLICT', `renameKeyframe: nama ${to} sudah dipakai keyframes lain`, {
            hint: 'pilih nama baru yang belum ada, atau hapus keyframes itu dulu dengan setKeyframes({nama: null})',
          });
        }
        // Posisi kunci dipertahankan; semua referensi tersimpan/slot/override pindah dalam op yang sama.
        w.keyframes = Object.fromEntries(Object.entries(table).map(([k, v]) => [k === from ? to : k, v]));
        renameKeyframeRefs(w.pages, from, to);
        undo({ op: 'renameKeyframe', from: to, to: from });
      });
    },

    setTokenModes(modes) {
      op('setTokenModes', (w, undo) => {
        const revert: DocOp = { op: 'setTokenModes', modes: w.tokenModes ? [...w.tokenModes] : null };
        if (modes === null) {
          if (w.tokenModes !== undefined) undo(revert);
          delete w.tokenModes;
          return;
        }
        const r = TokenModes.safeParse(modes);
        if (!r.success) throw new LakarError('SCHEMA_INVALID', zodToLakarError(r.error, 'setTokenModes').message, { hint: TOKEN_MODES_HINT });
        if (!sameValue(w.tokenModes, r.data)) undo(revert);
        w.tokenModes = r.data;
      });
    },

    setInteractions(id, raw) {
      op('setInteractions', (w, undo) => {
        const r = raw === null ? { success: true as const, data: null } : Interaction.array().safeParse(raw);
        if (!r.success) throw new LakarError('SCHEMA_INVALID', zodToLakarError(r.error, 'setInteractions').message, { hint: 'setInteractions(id, interactions|null): interactions berisi objek Interaction v18; null menghapus kunci' });
        const value = r.data;
        const patch = { interactions: value };
        if (isComposite(id)) {
          const bp = breakpointRoot(w, id);
          if (bp) {
            const prep = prepareBreakpointOverride(w, 'setInteractions', bp, id, patch);
            prep.apply();
            prep.inv.forEach(undo);
            recordUpdate(id, patch);
            return;
          }
          const iid = id.split('/')[0]!;
          const loc = mustLocate(w, 'setInteractions', iid, 'instance');
          if (loc.node.type !== 'instance') throw new LakarError('NOT_FOUND', `setInteractions: isi instance ${id} tidak ada (${iid} bukan instance)`, { hint: CONTENT_HINT });
          const prep = prepareOverride(w, 'setInteractions', loc.node, id, patch);
          prep.apply();
          prep.inv.forEach(undo);
          recordUpdate(id, patch);
          return;
        }
        const loc = mustLocate(w, 'setInteractions', requireId('setInteractions', 'id', id));
        // Untuk instance, interactions adalah properti instance sendiri (bukan override root), sama seperti update.
        const input = mergePatch('setInteractions', loc.node, patch);
        const next = buildNode(input, loc.node.id, 'children' in loc.node ? loc.node.children : undefined);
        const revert = revertPatch(loc.node, next);
        loc.siblings[loc.index] = next;
        if (revert) undo({ op: 'update', id: next.id, patch: revert });
        recordUpdate(id, patch);
      });
    },

    setFlows(raw) {
      op('setFlows', (w, undo) => {
        const revert: DocOp = { op: 'setFlows', flows: w.flows ? (host.structuredClone(w.flows) as unknown as Record<string, unknown>[]) : null };
        if (raw === null) {
          if (w.flows !== undefined) undo(revert);
          delete w.flows;
          return;
        }
        const r = Flow.array().safeParse(raw);
        if (!r.success) throw new LakarError('SCHEMA_INVALID', zodToLakarError(r.error, 'setFlows').message, { hint: FLOWS_HINT });
        const flows = r.data;
        const seen = new Set<string>();
        for (const f of flows) {
          if (seen.has(f.id)) {
            throw new LakarError('SCHEMA_INVALID', `setFlows: id flow ${f.id} dipakai lebih dari sekali`, { hint: FLOWS_HINT });
          }
          seen.add(f.id);
        }
        const boards = new Set(w.pages.flatMap((p) => p.children.filter((b) => b.type === 'board').map((b) => b.id)));
        const dangling = flows.find((f) => !boards.has(f.startBoardId));
        if (dangling) {
          throw new LakarError('SCHEMA_INVALID', `setFlows: startBoardId ${dangling.startBoardId} pada flow ${dangling.id} bukan board dokumen`, {
            hint: 'startBoardId harus ID board yang ada; board baru di permintaan yang sama sudah bisa dipakai sesudah op add-nya',
          });
        }
        if (!sameValue(w.flows, flows)) undo(revert);
        w.flows = flows;
      });
    },

    renameToken(fromRaw, toRaw) {
      op('renameToken', (w, undo) => {
        const from = requireTokenName('from', fromRaw);
        const to = requireTokenName('to', toRaw);
        const tokens = w.tokens ?? {};
        if (!Object.hasOwn(tokens, from)) {
          const s = suggestTokens(from, Object.keys(tokens));
          throw new LakarError('TOKEN_UNKNOWN', `renameToken: token ${from} tidak ada${s.length ? ` (mungkin: ${s.join(', ')})` : ''}`, { hint: RENAME_HINT });
        }
        if (from === to) return;
        if (Object.hasOwn(tokens, to)) {
          throw new LakarError('CONFLICT', `renameToken: nama ${to} sudah dipakai token lain`, {
            hint: 'pilih nama baru yang belum ada, atau hapus token itu dulu dengan setTokens({nama: null})',
          });
        }
        // Posisi kunci dipertahankan (urutan panel Theme dan ekspor tetap).
        w.tokens = Object.fromEntries(Object.entries(tokens).map(([k, v]) => [k === from ? to : k, v]));
        renameRefs(w.pages, from, to);
        if (pendingFlat.delete(from)) pendingFlat.add(to);
        undo({ op: 'renameToken', from: to, to: from });
      });
    },

    setComponent(id, raw) {
      op('setComponent', (w, undo) => {
        const loc = mustLocate(w, 'setComponent', requireId('setComponent', 'id', id));
        const node = loc.node;
        if (node.type === 'board' || node.type === 'instance') {
          throw new LakarError('SCHEMA_INVALID', `setComponent: ${node.type} ${node.id} tidak bisa menjadi master`, {
            hint: 'master = node anak biasa (frame, text, rect, ellipse, path, icon); instance di-detach dulu bila ingin dijadikan master',
          });
        }
        const old = node.component;
        if (raw === null) {
          if (old === undefined) return;
          // Lepas status master → instancenya di-detach dulu di op yang sama (AD-12).
          withRollback(() => {
            const steps = detachAll(live(), 'setComponent', new Set([node.id]));
            const at = mustLocate(live(), 'setComponent', node.id).node as ChildNode & { component?: unknown };
            delete at.component;
            undo({ op: 'setComponent', id: node.id, component: host.structuredClone(old) as unknown as Record<string, unknown> });
            undoSteps(steps, undo);
          });
          return;
        }
        // Master tidak boleh bersarang atau berada di isi slot (componentIssues); ditolak di op supaya snippet bisa menangkapnya.
        const outer = loc.ancestors.find((a) => a.type !== 'board' && a.type !== 'instance' && a.component !== undefined);
        const innerMaster = [...mastersIn(node)].find((m) => m !== node.id);
        const where = loc.slot || loc.ancestors.some((a) => a.type === 'instance') ? 'berada di isi slot instance' : outer ? `berada di dalam master ${outer.id}` : innerMaster ? `memuat master ${innerMaster}` : undefined;
        if (old === undefined && where) {
          throw new LakarError('SCHEMA_INVALID', `setComponent: ${node.type} ${node.id} ${where}; master tidak boleh bersarang`, {
            hint: 'pakai instance komponen lain di dalam master (add(parent, {type:"instance", …})), atau pindahkan node keluar dari master/slot dulu',
          });
        }
        const parsed = ComponentDef.safeParse(raw);
        if (!parsed.success) throw new LakarError('SCHEMA_INVALID', zodToLakarError(parsed.error, 'setComponent').message, { hint: COMPONENT_HINT });
        const def = parsed.data;
        const inside = new Map(subtree(node).map((n) => [n.id, n] as const));
        const problems: string[] = [];
        for (const p of def.props) for (const b of p.binds) if (!inside.has(b.nodeId)) problems.push(`prop ${p.name}: bind ${b.nodeId} bukan node di dalam master ${node.id}`);
        for (const s of def.slots) {
          const target = inside.get(s.nodeId);
          if (!target || s.nodeId === node.id || target.type !== 'frame') problems.push(`slot ${s.name}: ${s.nodeId} harus frame turunan master ${node.id}`);
        }
        if (problems.length) throw new LakarError('SCHEMA_INVALID', `setComponent: ${problems.join('; ')}`, { hint: COMPONENT_HINT });
        if (sameValue(old, def)) return;
        (node as ChildNode & { component?: unknown }).component = def;
        undo({ op: 'setComponent', id: node.id, component: old === undefined ? null : (host.structuredClone(old) as unknown as Record<string, unknown>) });
      });
    },

    resetOverride(address, props, scope) {
      op('resetOverride', (w, undo) => {
        if (typeof address !== 'string' || !(ID_PATTERN.test(address) || isComposite(address))) {
          throw new LakarError('SCHEMA_INVALID', `resetOverride: alamat harus ID instance atau alamat komposit "<instanceId>/<idNodeMaster>", bukan ${JSON.stringify(address) ?? 'undefined'}`, { hint: RESET_HINT });
        }
        if (props !== undefined && (!Array.isArray(props) || props.length === 0 || props.some((p) => typeof p !== 'string' || !p))) {
          throw new LakarError('SCHEMA_INVALID', `resetOverride: props harus array nama properti tak kosong, bukan ${JSON.stringify(props) ?? 'undefined'}`, { hint: RESET_HINT });
        }
        if (scope !== undefined && (typeof scope !== 'string' || !RESET_OVERRIDE_SCOPES.includes(scope as ResetOverrideScope))) {
          throw new LakarError('SCHEMA_INVALID', `resetOverride: scope harus 'self', 'subtree', atau 'owner', bukan ${JSON.stringify(scope)}`, { hint: RESET_HINT });
        }
        const bp = breakpointRoot(w, address);
        if (bp) {
          const key = address.slice(bp.id.length + 1);
          const old = bp.breakpoint?.overrides;
          if (!old) return;
          const resetScope = (scope ?? 'self') as ResetOverrideScope;
          const keys = resetScope === 'owner' ? new Set(Object.keys(old)) : resetScope === 'subtree' ? breakpointSubtreeKeys(w, bp, key) : new Set([key]);
          const overrides = { ...old };
          let changed = false;
          for (const k of keys) {
            const entry = overrides[k];
            if (!entry) continue;
            const next = { ...entry };
            for (const prop of (props as string[] | undefined) ?? Object.keys(entry)) delete next[prop];
            if (Object.keys(next).length === Object.keys(entry).length) continue;
            changed = true;
            if (Object.keys(next).length) overrides[k] = next;
            else delete overrides[k];
          }
          if (!changed) return;
          const beforeMeta = host.structuredClone(bp.breakpoint);
          const target = locate(live(), bp.id)!.node as BoardNode;
          const meta = { ...(target.breakpoint ?? { baseId: bp.breakpoint!.baseId }) };
          if (Object.keys(overrides).length) meta.overrides = overrides;
          else delete meta.overrides;
          target.breakpoint = meta;
          undo({ op: 'update', id: bp.id, patch: { breakpoint: beforeMeta } });
          return;
        }
        const iid = address.split('/')[0]!;
        const loc = mustLocate(w, 'resetOverride', iid, 'instance');
        if (loc.node.type !== 'instance') {
          throw new LakarError('SCHEMA_INVALID', `resetOverride: node ${loc.node.type} ${iid} bukan instance`, { hint: RESET_HINT });
        }
        const inst = loc.node;
        const key = address === iid ? inst.componentId : address.slice(iid.length + 1);
        const old = inst.overrides;
        if (!old) return;
        const resetScope = (scope ?? 'self') as ResetOverrideScope;
        const keys =
          resetScope === 'owner'
            ? new Set(Object.keys(old))
            : resetScope === 'subtree'
              ? overrideSubtreeResetKeys(w, inst, key)
              : new Set([key]);
        const overrides = { ...old };
        let changed = false;
        for (const k of keys) {
          const entry = overrides[k];
          if (!entry) continue;
          const next = { ...entry };
          for (const p of (props as string[] | undefined) ?? Object.keys(entry)) delete next[p];
          if (Object.keys(next).length === Object.keys(entry).length) continue;
          changed = true;
          if (Object.keys(next).length) overrides[k] = next;
          else delete overrides[k];
        }
        if (!changed) return;
        if (Object.keys(overrides).length) inst.overrides = overrides;
        else delete inst.overrides;
        // Peta lama utuh: selalu bisa diterapkan, juga untuk kunci yatim atau nilai yang sudah basi.
        undo({ op: 'update', id: iid, patch: { overrides: host.structuredClone(old) } });
      });
    },

    detach(id) {
      return op('detach', (_w, undo) => {
        const iid = requireId('detach', 'id', id);
        const r = withRollback(() => detachOne(live(), 'detach', iid));
        r.inv.forEach(undo);
        return r.id;
      });
    },

    setComments(raw) {
      op('setComments', (w, undo) => {
        const revert: DocOp = { op: 'setComments', comments: w.comments ? host.structuredClone(w.comments) : null };
        if (raw === null) {
          // Hanya invers bila memang ada field sebelumnya — idempotent terhadap doc tanpa komentar.
          if (w.comments !== undefined) undo(revert);
          delete w.comments;
          return;
        }
        if (!Array.isArray(raw)) {
          throw new LakarError('SCHEMA_INVALID', `setComments: comments harus array CommentThread atau null, bukan ${JSON.stringify(raw) ?? 'undefined'}`, {
            hint: 'setComments menerima array CommentThread utuh ({id, pageId, nodeId?, x, y, status, messages[]}) atau null',
          });
        }
        const next: CommentThread[] = [];
        raw.forEach((t, i) => {
          const r = CommentThread.safeParse(t);
          if (!r.success) throw new LakarError('SCHEMA_INVALID', `setComments comments[${i}]: ${zodToLakarError(r.error, 'CommentThread').message}`, {
            hint: 'setComments menerima array CommentThread utuh ({id, pageId, nodeId?, x, y, status, messages[]}) atau null',
          });
          next.push(r.data);
        });
        if (!sameValue(w.comments ?? null, next.length ? next : null)) undo(revert);
        if (next.length === 0) delete w.comments;
        else w.comments = next;
      });
    },

    insertPage(raw, index) {
      return op('insertPage', (w, undo) => {
        if (!isPlainObject(raw)) {
          throw new LakarError('SCHEMA_INVALID', `insertPage: page harus objek {id, name, children}, bukan ${Array.isArray(raw) ? 'array' : JSON.stringify(raw) ?? 'undefined'}`, {
            hint: 'insertPage menerima halaman tersimpan utuh (mis. dari op invers removePage)',
          });
        }
        const parsed = Page.safeParse(raw);
        if (!parsed.success) throw zodToLakarError(parsed.error, 'insertPage');
        const page = parsed.data;
        if (index !== undefined && (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index > w.pages.length)) {
          throw new LakarError('SCHEMA_INVALID', `insertPage: index harus integer 0..${w.pages.length}, bukan ${JSON.stringify(index) ?? 'undefined'}`, {
            hint: 'index = posisi di daftar pages; hilangkan index untuk menaruh di akhir',
          });
        }
        // ID halaman + seluruh ID node di dalamnya harus unik (payload membawa ID sendiri).
        const fresh = [page.id, ...page.children.flatMap((b) => subtree(b).map((n) => n.id))];
        const taken = new Set(collectIds(w));
        const seen = new Set<string>();
        for (const nid of fresh) {
          if (taken.has(nid) || seen.has(nid)) {
            throw new LakarError('CONFLICT', `insertPage: ID ${nid} sudah dipakai di dokumen`, {
              hint: 'halaman dengan ID ini sudah ada (mis. undo yang sudah diterapkan); muat ulang dokumen',
            });
          }
          seen.add(nid);
        }
        w.pages.splice(index ?? w.pages.length, 0, page);
        for (const nid of fresh) ids.reserve(nid);
        undo({ op: 'removePage', id: page.id });
        return page.id;
      });
    },

    removePage(id) {
      op('removePage', (w, undo) => {
        const pid = requireId('removePage', 'id', id);
        const i = w.pages.findIndex((p) => p.id === pid);
        if (i < 0) {
          throw new LakarError('SCHEMA_INVALID', `removePage: halaman ${pid} tidak ada`, { hint: 'pakai id halaman dari list_pages' });
        }
        if (w.pages.length <= 1) {
          throw new LakarError('SCHEMA_INVALID', 'removePage: tidak bisa menghapus halaman terakhir dokumen', { hint: 'dokumen wajib punya minimal satu halaman' });
        }
        const page = w.pages.splice(i, 1)[0]!;
        // Thread komentar milik halaman ini ikut dihapus: `pageId` wajib di skema CommentThread,
        // jadi tidak boleh dibiarkan menggantung ke halaman yang sudah tidak ada. Invers memulihkan
        // daftar komentar utuh (setComments direplay sebelum insertPage — keduanya independen).
        if (w.comments?.some((t) => t.pageId === pid)) {
          undo({ op: 'setComments', comments: host.structuredClone(w.comments) });
          const kept = w.comments.filter((t) => t.pageId !== pid);
          if (kept.length) w.comments = kept;
          else delete w.comments;
        }
        // Invers menyimpan isi halaman + posisi (undo memulihkan utuh di tempat yang sama).
        undo({ op: 'insertPage', page: host.structuredClone(page), index: i });
        // Prototype kode halaman ini ikut dihapus; dipulihkan sesudah halamannya ada lagi.
        const gone = (w.codePrototypes ?? []).filter((p) => p.pageId === pid);
        if (gone.length) {
          setCodePrototypes(w, w.codePrototypes!.filter((p) => p.pageId !== pid));
          for (const p of gone) undo({ op: 'addCodePrototype', prototype: { ...p } });
        }
      });
    },

    addCodePrototype(raw) {
      return op('addCodePrototype', (w, undo) => {
        const r = CodePrototype.safeParse(raw);
        if (!r.success) throw new LakarError('SCHEMA_INVALID', zodToLakarError(r.error, 'addCodePrototype').message, { hint: CODE_PROTOTYPE_HINT });
        const list = w.codePrototypes ?? [];
        if (list.length >= CODE_PROTOTYPES_MAX) {
          throw new LakarError('SCHEMA_INVALID', `addCodePrototype: dokumen sudah punya ${list.length} prototype (maks ${CODE_PROTOTYPES_MAX})`, { hint: 'hapus prototype yang tidak dipakai dulu' });
        }
        if (!w.pages.some((p) => p.id === r.data.pageId)) {
          throw new LakarError('SCHEMA_INVALID', `addCodePrototype: halaman ${r.data.pageId} tidak ada`, { hint: 'pakai id halaman dari list_pages' });
        }
        if (collectIds(w).includes(r.data.id)) {
          throw new LakarError('CONFLICT', `addCodePrototype: ID ${r.data.id} sudah dipakai di dokumen`, { hint: 'prototype dengan ID ini sudah ada; muat ulang dokumen' });
        }
        ids.reserve(r.data.id);
        setCodePrototypes(w, [...list, r.data]);
        undo({ op: 'removeCodePrototype', id: r.data.id });
        return r.data.id;
      });
    },

    updateCodePrototype(id, patch) {
      op('updateCodePrototype', (w, undo) => {
        const { list, i } = codePrototypeAt(w, 'updateCodePrototype', id);
        if (!isPlainObject(patch) || Object.keys(patch).some((k) => !(CODE_PROTOTYPE_PATCH_KEYS as readonly string[]).includes(k))) {
          throw new LakarError('SCHEMA_INVALID', `updateCodePrototype: patch harus objek berisi ${CODE_PROTOTYPE_PATCH_KEYS.join('/')}`, { hint: CODE_PROTOTYPE_HINT });
        }
        const old = list[i]!;
        const merged: Record<string, unknown> = { ...old, ...patch };
        for (const k of ['html', 'url', 'sourceId']) if (merged[k] === null) delete merged[k];
        const r = CodePrototype.safeParse(merged);
        if (!r.success) throw new LakarError('SCHEMA_INVALID', zodToLakarError(r.error, 'updateCodePrototype').message, { hint: CODE_PROTOTYPE_HINT });
        const revert: Record<string, unknown> = {};
        for (const k of CODE_PROTOTYPE_PATCH_KEYS) if (old[k] !== r.data[k]) revert[k] = old[k] ?? null;
        if (!Object.keys(revert).length) return;
        undo({ op: 'updateCodePrototype', id: old.id, patch: revert });
        setCodePrototypes(w, list.with(i, r.data));
      });
    },

    removeCodePrototype(id) {
      op('removeCodePrototype', (w, undo) => {
        const { list, i } = codePrototypeAt(w, 'removeCodePrototype', id);
        undo({ op: 'addCodePrototype', prototype: { ...list[i]! } });
        setCodePrototypes(w, list.filter((_, j) => j !== i));
      });
    },

    setPageBackground(id, background) {
      op('setPageBackground', (w, undo) => {
        const pid = requireId('setPageBackground', 'id', id);
        if (background !== null && (typeof background !== 'string' || !/^#[0-9A-Fa-f]{6}(?:[0-9A-Fa-f]{2})?$/.test(background))) {
          throw new LakarError('SCHEMA_INVALID', `setPageBackground: background harus hex #RRGGBB/#RRGGBBAA atau null, bukan ${JSON.stringify(background) ?? 'undefined'}`, {
            hint: 'setPageBackground menerima {id, background}; null mengembalikan latar bawaan',
          });
        }
        const i = w.pages.findIndex((p) => p.id === pid);
        if (i < 0) throw new LakarError('SCHEMA_INVALID', `setPageBackground: halaman ${pid} tidak ada`, { hint: 'pakai id halaman dari list_pages' });
        const prev = (w.pages[i] as { background?: string }).background ?? null;
        if (prev === background) return;
        undo({ op: 'setPageBackground', id: pid, background: prev });
        const { background: _old, ...rest } = w.pages[i] as typeof w.pages[number] & { background?: string };
        w.pages[i] = (background === null ? rest : { ...rest, background }) as typeof w.pages[number];
      });
    },

    renamePage(id, name) {
      op('renamePage', (w, undo) => {
        const pid = requireId('renamePage', 'id', id);
        if (typeof name !== 'string' || name.trim() === '') {
          throw new LakarError('SCHEMA_INVALID', `renamePage: name harus string tidak kosong, bukan ${JSON.stringify(name) ?? 'undefined'}`, {
            hint: 'renamePage menerima {id, name}; id = ID halaman dari list_pages',
          });
        }
        const i = w.pages.findIndex((p) => p.id === pid);
        if (i < 0) {
          throw new LakarError('SCHEMA_INVALID', `renamePage: halaman ${pid} tidak ada`, { hint: 'pakai id halaman dari list_pages' });
        }
        const prev = w.pages[i]!.name;
        if (prev === name) return;
        undo({ op: 'renamePage', id: pid, name: prev });
        w.pages[i] = { ...w.pages[i]!, name };
      });
    },

    movePage(id, index) {
      op('movePage', (w, undo) => {
        const pid = requireId('movePage', 'id', id);
        const i = w.pages.findIndex((p) => p.id === pid);
        if (i < 0) {
          throw new LakarError('SCHEMA_INVALID', `movePage: halaman ${pid} tidak ada`, { hint: 'pakai id halaman dari list_pages' });
        }
        if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index >= w.pages.length) {
          throw new LakarError('SCHEMA_INVALID', `movePage: index harus integer 0..${w.pages.length - 1}, bukan ${JSON.stringify(index) ?? 'undefined'}`, {
            hint: 'index = posisi tujuan di daftar pages (0 = paling kiri)',
          });
        }
        if (i === index) return;
        undo({ op: 'movePage', id: pid, index: i });
        const page = w.pages.splice(i, 1)[0]!;
        w.pages.splice(index, 0, page);
      });
    },

    commit(description) {
      const w = live();
      work = undefined;
      if (ops.size === 0) return { doc, entry: null, created: [], inverse: [], updates: [] };
      const inverse = inverses.reverse().flat();
      // AD-11: token baru dari nilai datar mendapat tipe dari pemakaiannya (ref slot lain di-detach), seperti migrasi.
      const fresh = [...pendingFlat].filter((n) => Object.hasOwn(w.tokens ?? {}, n));
      if (fresh.length) {
        const flat = Object.fromEntries(fresh.map((n) => [n, w.tokens![n]!.value]));
        const inferred = inferTokens(flat, w.pages);
        w.tokens = { ...w.tokens, ...(inferred.tokens as Record<string, TokenDefT>) };
        if (inferred.detached > 0) {
          // Ref yang di-detach inferensi bisa ada di node yang tidak disentuh op: pulihkan lebih dulu (AD-8).
          const pre = indexNodes(w);
          const post = indexNodes({ ...w, pages: inferred.pages as Doc['pages'] });
          const restore: DocOp[] = [];
          for (const [nid, hit] of post) {
            const old = pre.get(nid);
            const revert = old && revertPatch(old.node, hit.node);
            if (revert) restore.push({ op: 'update', id: nid, patch: revert });
          }
          inverse.unshift(...restore);
        }
        w.pages = inferred.pages as Doc['pages'];
      }
      // Nama token baru yang memetakan ke variabel CSS yang sama dengan token lain → CONFLICT (saat commit).
      assertNoCssVarCollision(doc.tokens, w.tokens);
      // AD-16: ref token tak dikenal → TOKEN_UNKNOWN, token salah tipe → SCHEMA_INVALID, keduanya saat
      // commit. Transaksi sudah tertutup; dokumen asli tidak tersentuh (salinan kerja dibuang).
      resolveDocument(w);
      w.rev = doc.rev + 1;
      const opsSummary = [...ops].map(([kind, n]) => `${kind}×${n}`).join(', ');
      const entry: HistoryEntry = { rev: w.rev, sessionId: opts.sessionId, description, opsSummary, at: now().toISOString() };
      const index = indexNodes(w);
      const created: CreatedEntry[] = [];
      for (const cid of createdIds) {
        const hit = index.get(cid);
        if (hit) created.push({ id: cid, name: hit.node.name, path: hit.path });
      }
      return { doc: w, entry, created, inverse, updates };
    },

    rollback() {
      work = undefined;
    },
  };
}

export type TransactOptions = TransactionOptions & { description: string };

/**
 * Jalankan `body` di dalam satu transaksi. Body melempar → rollback penuh lalu error dilempar ulang
 * (dokumen asli utuh, tanpa entri riwayat). Body selesai → commit; kegagalan commit (mis. TOKEN_UNKNOWN)
 * juga dilempar. Body tidak boleh commit/rollback sendiri.
 */
export async function transact<T>(doc: Doc, opts: TransactOptions, body: (tx: Transaction) => T | Promise<T>): Promise<{ value: T } & CommitResult> {
  const { description, ...txOpts } = opts;
  const tx = beginTransaction(doc, txOpts);
  let value: T;
  try {
    value = await body(tx);
  } catch (e) {
    if (tx.open) tx.rollback();
    throw e;
  }
  if (!tx.open) throw new Error('transact: body tidak boleh commit/rollback sendiri');
  return { value, ...tx.commit(description) };
}
