/// <reference lib="dom" />
// Gestur editor di canvas live (editor-canvas story 4, desain bagian 05 "Editor"): klik/Shift/Ctrl/dobel-klik memilih
// node lewat hit-test geometri DOM live (`[data-lakar-id]` di shadow root), marquee, geser node absolute/board,
// urutkan ulang anak flow (termasuk pindah ke kontainer flow lain), dan resize 8 handle. Selama gestur hanya
// pratinjau lokal (gaya DOM sementara + overlay); satu `onCommit(ops)` di akhir gestur (AD-7). Escape membatalkan.
// Sesudah commit pratinjau ditahan sampai board tersentuh di-mount ulang dari rev baru (tanpa lompat balik).
// Hanya mouse/pen: pointer sentuh tidak masuk ke sini (Canvas mempertahankan pan/pinch/tap lama).
import { copyName, layerNamer } from './layerNames.js';
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from 'react';
import { findBoard } from '@lakar/render';
import { findRoot } from '@lakar/schema';
import type { DocOp, ResolvedDocument } from '@lakar/schema';
import {
  boxFrom,
  committedBox,
  HANDLES,
  hitPath,
  indexGeo,
  isPageRoot,
  lockAxis,
  marqueeNested,
  marqueeSelect,
  moveOps,
  normAngle,
  pickTarget,
  posBadge,
  reorderHint,
  duplicateOps,
  hugOps,
  duplicateTarget,
  reparentOps,
  reparentPlan,
  resizeBox,
  resizeBoxMod,
  resizeOp,
  rotateDelta,
  scaleBox,
  SECTION_PAD,
  sectionDrop,
  sectionRegions,
  sizeBadge,
  toggleSelection,
  unionBox,
  type Box,
  type DropPlan,
  type GeoNode,
  type Handle,
  type Point,
} from './gesture';
import { normalizeEditedText, textEditPlan } from './editActions';
import { measure, SNAP_TOLERANCE_PX, snapCandidates, snapMove, snapResize, type Guide, type Measure, type Snap } from './snap';
import { heldStatus, rebaseNodes, rebaseReorderNode, rebaseResize } from './liveChanges';
import { Icon } from './icons';
import { liveElement, measureBoard, measureRoot, pageGeometry } from './liveGeometry';
import { CLICK_SLOP } from './sheet';
import { instanceRootOf, isComposite, type ComponentInfo } from './componentModel';
import type { Camera } from './viewState';

export type EditBoard = { id: string; name: string; x: number; y: number; width: number; height: number; section?: string | undefined; free?: string | undefined };

/** Pengubah gaya sementara: nilai asli tiap properti disimpan sekali, `restore` mengembalikan semuanya. */
function styleSaver() {
  const saved = new Map<HTMLElement, Map<string, string>>();
  return {
    set(el: HTMLElement, prop: string, value: string) {
      let m = saved.get(el);
      if (!m) saved.set(el, (m = new Map()));
      if (!m.has(prop)) m.set(prop, el.style.getPropertyValue(prop));
      el.style.setProperty(prop, value);
    },
    restore() {
      for (const [el, m] of saved) for (const [p, v] of m) (v ? el.style.setProperty(p, v) : el.style.removeProperty(p));
      saved.clear();
    },
  };
}
type Saver = ReturnType<typeof styleSaver>;

/** `mounts` = hitungan mount board tersentuh saat gestur mulai (mount ulang di tengah gestur → rebase, story 3). */
type Base = { pointer: number; c0: Point; p0: Point; moved: boolean; mounts?: Record<string, number> };
type Gesture =
  | (Base & { kind: 'press'; picked: GeoNode; ids: string[]; collapse: string | undefined })
  | (Base & { kind: 'marquee'; p: Point; picked: GeoNode | undefined; candidates: GeoNode[]; base: string[]; shift: boolean; nested: boolean })
  | (Base & { kind: 'move'; d: Point; nodes: GeoNode[]; saver: Saver; snap?: Snap; p?: Point; plan?: DropPlan; ghosts?: Ghost[] })
  | (Base & { kind: 'reorder'; p: Point; node: GeoNode; plan: DropPlan; saver: Saver; ghost: HTMLElement | undefined; /** Alt ditahan: duplikat (asli tidak diredupkan). */ alt?: boolean })
  | (Base & { kind: 'resize'; handle: Handle; members: GeoNode[]; from: Box; to: Box; saver: Saver; p?: Point; snap?: Snap })
  /** Putar (Figma: tarik di luar sudut seleksi): Δ derajat terhadap rotasi tersimpan tiap anggota, di sekitar pusatnya. */
  | (Base & { kind: 'rotate'; members: GeoNode[]; center: Point; a0: number; delta: number; saver: Saver; p?: Point });

/**
 * Pratinjau yang ditahan sesudah commit (agen-di-canvas story 3): berlaku sampai setiap board tersentuh di-mount dari
 * dokumen ber-rev ≥ `rev` commit (`heldStatus`). Mount ulang dari rev lebih lama (commit agen tiba duluan) →
 * `apply` menerapkan ulang pratinjau ke DOM baru lewat `extra` (hanya elemen di shadow root, bukan host).
 */
/**
 * `awaitNew`: duplikat akar halaman (node bebas v20). Akar asli tidak berubah sehingga tidak di-mount ulang; pratinjau
 * dilepas begitu dokumen mencapai rev commit dan setiap akar halaman baru (salinan, id di luar `awaitNew`) ter-mount.
 */
type Held = { key: number; mounts: Record<string, number>; boxes: Map<string, Box>; saver: Saver; rev?: number; apply: (s: Saver) => void; extra?: Saver; ghosts?: Ghost[]; awaitNew?: ReadonlySet<string> };
/** Salinan visual node asli di posisi awal selama Alt+drag (duplikat ala Figma): asli tampak diam, salinan bergerak. */
type Ghost = { el: HTMLElement; box: Box };
/** Modifier aktif sebuah langkah gestur (pointer atau keyboard): Shift = kunci sumbu/rasio, Alt = duplikat/dari tengah. */
type Mods = { shift: boolean; alt: boolean };
const dropGhosts = (gs: readonly Ghost[] | undefined) => gs?.forEach((g) => g.el.remove());
let heldSeq = 0;

/** Jarak waktu maksimal dua tekan sebagai dobel-klik. */
const DOUBLE_MS = 400;

const HANDLE_CURSOR: Record<Handle, string> = { n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize', ne: 'nesw-resize', sw: 'nesw-resize', nw: 'nwse-resize', se: 'nwse-resize' };

export function useCanvasEdit({
  section,
  cam,
  boards,
  doc,
  active,
  hoverable,
  canEdit,
  selection,
  onSelectIds,
  onCommit,
  components,
  pastedTag,
  onEnterPath,
  pathEditing,
  measuring,
  spaceHeld,
  onDuplicate,
  externalHover,
  peerSelections,
}: {
  /** Seleksi peer room lain (ala Figma): outline + tag nama warna peer; tidak bisa diklik. `locks` = node yang sedang diedit peer. */
  peerSelections?: readonly { key: string; name: string; color: string; ids: readonly string[]; locks?: readonly string[] }[] | undefined;
  /** Sorotan dari luar canvas (hover baris Layers): digambar seperti hover canvas bila layer itu tidak terpilih. */
  externalHover?: string | undefined;
  /** Commit Alt+drag (op `duplicate` ber-`ref` dup0…): salinan terpilih sesudah sukses; rev commit atau undefined. */
  onDuplicate?: ((ops: DocOp[], description: string) => Promise<number | undefined>) | undefined;
  /** Info komponen dokumen tersimpan terkini (epic komponen story 4): penanda master/instance, tag, breadcrumb. */
  components?: ComponentInfo | undefined;
  /** Label "Pasted · nama" di bawah node hasil paste HTML (desain rkIyP Pasted Tag), selama node itu terpilih. */
  pastedTag?: { id: string; label: string } | undefined;
  /** Dobel-klik path → mode edit titik (story vektor 5); false = tidak bisa (mis. berotasi), klik biasa berlaku. */
  onEnterPath?: ((id: string) => boolean) | undefined;
  /** Mode edit titik atau pen berjalan: kotak seleksi, handle, dan hover tidak digambar (overlay milik pathTools). */
  pathEditing?: boolean | undefined;
  /** Alt ditahan (desain bagian 11 "Measure distance"): hover node lain menggambar pengukur jarak ke seleksi. */
  measuring?: boolean | undefined;
  /** Space ditahan di tengah gestur geser (§D): reparent dua arah ditekan — node tetap di parent lama. */
  spaceHeld?: boolean | undefined;
  section: RefObject<HTMLElement | null>;
  cam: Camera;
  boards: readonly EditBoard[];
  /** Dokumen ter-resolve terkini (mode live); undefined = jalur PNG, gestur nonaktif. */
  doc: ResolvedDocument | undefined;
  /** Seleksi/hover lewat geometri live aktif (live, bukan pratinjau versi). */
  active: boolean;
  /** Outline hover tampil (tool Select tanpa Space). */
  hoverable: boolean;
  /** Gestur edit (geser/reorder/resize) boleh (editable, tool Select). */
  canEdit: boolean;
  selection: readonly string[];
  onSelectIds: (ids: string[]) => void;
  /** Commit satu gestur lewat route ops: rev commit baru, atau undefined bila gagal. */
  onCommit: ((ops: DocOp[], description: string) => Promise<number | undefined>) | undefined;
}) {
  const hosts = useRef(new Map<string, HTMLDivElement>());
  const [mounts, setMounts] = useState<Record<string, number>>({});
  const mountsRef = useRef(mounts);
  mountsRef.current = mounts;
  /** Rev dokumen yang terakhir di-mount per board (pelepasan pratinjau tertahan). */
  const mountRevs = useRef<Record<string, number>>({});
  const onMounted = useCallback((id: string, host: HTMLDivElement, rev?: number) => {
    hosts.current.set(id, host);
    if (rev !== undefined) mountRevs.current = { ...mountRevs.current, [id]: rev };
    setMounts((m) => ({ ...m, [id]: (m[id] ?? 0) + 1 }));
  }, []);
  const [gesture, setGestureState] = useState<Gesture | null>(null);
  const gRef = useRef<Gesture | null>(null);
  const setGesture = (g: Gesture | null) => {
    gRef.current = g;
    setGestureState(g);
  };
  const [held, setHeldState] = useState<Held | null>(null);
  const heldRef = useRef<Held | null>(null);
  const setHeld = useCallback((h: Held | null) => {
    const old = heldRef.current;
    if (old?.ghosts && old.ghosts !== h?.ghosts) dropGhosts(old.ghosts);
    heldRef.current = h;
    setHeldState(h);
  }, []);
  const [hover, setHover] = useState<string | undefined>(undefined);
  const lastDown = useRef<{ t: number; x: number; y: number } | undefined>(undefined);
  /** Tekan handle terakhir (dobel-klik handle auto layout → Hug). */
  const lastHandle = useRef<{ t: number; x: number; y: number; handle: Handle } | undefined>(undefined);
  /** `startTextEdit` render terakhir (dipanggil tertunda dari dobel-klik). */
  const startTextRef = useRef<(id: string) => boolean>(() => false);

  // Geometri per board di-cache per mount + posisi/ukuran board (pan/zoom tidak mengukur ulang).
  const cache = useRef(new Map<string, { key: string; kinds: string; geo: GeoNode | undefined }>());
  const kinds = components?.kinds;
  // Tanda tangan isi (bukan identitas peta): `componentInfo` dibuat ulang tiap dokumen termuat, padahal penanda
  // master/instance jarang berubah; tanpa ini setiap rev mengukur ulang semua board.
  const kindsKey = useMemo(() => (kinds ? [...kinds].map(([id, k]) => `${id}:${k}`).join(',') : ''), [kinds]);
  const geometry = (): GeoNode[] => {
    if (!active || !doc) return [];
    // Board belum ter-mount: stub tanpa anak (pageGeometry), aksi board tetap tahu posisinya.
    return pageGeometry(boards, (id) => {
      const b = boards.find((x) => x.id === id)!;
      const n = mounts[b.id] ?? 0;
      const key = `${n}:${b.x}:${b.y}:${b.width}:${b.height}`;
      let c = cache.current.get(b.id);
      // Penanda master/instance ikut dokumen tersimpan (bisa berubah tanpa mount ulang): diukur ulang bila berganti.
      if (!c || c.key !== key || c.kinds !== kindsKey) {
        const host = hosts.current.get(b.id);
        const rb = findBoard(doc, b.id);
        // Node bebas (v20): akar halaman non-board, diukur dari pembungkus `mountRootNode`.
        const fr = rb ? undefined : findRoot(doc, b.id)?.root;
        const geo = host && n > 0 ? (rb ? measureBoard(host, rb, { x: b.x, y: b.y }, kinds) : fr && fr.type !== 'board' ? measureRoot(host, fr, { x: b.x, y: b.y }, kinds) : undefined) : undefined;
        c = { key, kinds: kindsKey, geo };
        cache.current.set(b.id, c);
      }
      return c.geo;
    });
  };
  const geo = geometry();
  const index = indexGeo(geo);
  const boardOf = (id: string): string | undefined => {
    let n = index.get(id);
    while (n?.parentId) n = index.get(n.parentId);
    return n?.id;
  };

  const toPage = (clientX: number, clientY: number): Point => {
    const r = section.current?.getBoundingClientRect();
    return { x: (clientX - (r?.left ?? 0) - cam.x) / cam.z, y: (clientY - (r?.top ?? 0) - cam.y) / cam.z };
  };

  const endGhost = (g: Gesture | null) => {
    if (g?.kind === 'reorder') g.ghost?.remove();
    if (g?.kind === 'move') dropGhosts(g.ghosts);
  };
  /** Batalkan gestur: pratinjau dipulihkan, tanpa request. */
  const cancel = useCallback(() => {
    const g = gRef.current;
    if (!g) return false;
    if (g.kind === 'move' || g.kind === 'reorder' || g.kind === 'resize' || g.kind === 'rotate') g.saver.restore();
    endGhost(g);
    setGesture(null);
    return true;
  }, []);

  // Board yang sedang digestur di-mount ulang (agen menulis, story 3): gestur di-rebase ke geometri baru (node dicari
  // ulang per id, pratinjau diterapkan ulang), bukan dibatalkan; op dihitung saat dilepas dari nilai terbaru (AD-7).
  // Pratinjau tertahan dilepas begitu board tersentuh di-mount dari rev commit; mount lebih lama → diterapkan ulang.
  // Board yang sudah tidak ada di halaman (dihapus) dianggap selesai.
  useEffect(() => {
    const g = gRef.current;
    if (g?.mounts && Object.entries(g.mounts).some(([b, n]) => (mounts[b] ?? 0) !== n)) rebase(g);
    const h = heldRef.current;
    if (!h) return;
    let status = heldStatus(h, mounts, mountRevs.current, new Set(boards.map((b) => b.id)));
    if (h.awaitNew && status === 'release') {
      // Salinan akar halaman: tunggu rev commit di dokumen dan mount akar baru (bukan mount ulang akar asli).
      const known = h.awaitNew;
      const ready = h.rev !== undefined && (doc?.rev ?? -1) >= h.rev && boards.every((b) => known.has(b.id) || (mountRevs.current[b.id] ?? -1) >= h.rev!);
      if (!ready) status = 'keep';
    }
    if (status === 'release') {
      h.extra?.restore();
      setHeld(null);
    } else if (status === 'reapply') {
      h.extra?.restore();
      const extra = styleSaver();
      h.apply(extra);
      setHeld({ ...h, extra, mounts: Object.fromEntries(Object.keys(h.mounts).map((b) => [b, mounts[b] ?? 0])) });
    }
  }, [mounts, boards, held, doc?.rev]);
  useEffect(() => () => void cancel(), [cancel]);

  const mountsOf = (ids: readonly string[]): Record<string, number> => {
    const out: Record<string, number> = {};
    for (const id of ids) {
      const b = boardOf(id);
      if (b) out[b] = mountsRef.current[b] ?? 0;
    }
    return out;
  };

  /**
   * Commit satu gestur; pratinjau ditahan sampai board tersentuh di-mount dari rev commit (`apply` menerapkannya ulang
   * bila mount lebih lama tiba lebih dulu), dipulihkan bila gagal.
   */
  const commit = (ops: DocOp[], description: string, ids: readonly string[], boxes: Map<string, Box>, saver: Saver, apply: (s: Saver) => void, opts: { fn?: typeof onCommit; ghosts?: Ghost[]; awaitNew?: boolean; /** Node yang root-nya ditunggu mount ulang (menggantikan `ids` ∩ op). */ track?: readonly string[] } = {}) => {
    const fn = opts.fn ?? onCommit;
    if (!ops.length || !fn) {
      saver.restore();
      dropGhosts(opts.ghosts);
      return;
    }
    // Hanya board yang benar-benar diubah op (anggota tanpa op tidak memicu mount ulang).
    const opIds = new Set(ops.flatMap((o) => ('id' in o ? [o.id] : [])));
    const key = ++heldSeq;
    // Duplikat akar halaman: akar asli tidak ditunggu (tidak di-mount ulang) — lihat `Held.awaitNew`.
    const tracked = opts.track ?? ids.filter((id) => opIds.has(id) && !(opts.awaitNew && index.get(id) && isPageRoot(index.get(id)!)));
    const awaitNew = opts.awaitNew ? new Set(boards.map((b) => b.id)) : undefined;
    setHeld({ key, mounts: mountsOf(tracked), boxes, saver, apply, ...(opts.ghosts ? { ghosts: opts.ghosts } : {}), ...(awaitNew ? { awaitNew } : {}) });
    void fn(ops, description).then((rev) => {
      const cur = heldRef.current;
      if (rev !== undefined) {
        if (cur?.key === key) setHeld({ ...cur, rev });
        return;
      }
      saver.restore();
      if (cur?.key === key) {
        cur.extra?.restore();
        setHeld(null);
      } else dropGhosts(opts.ghosts);
    });
  };

  /** Gestur berjalan sesudah board-nya di-mount ulang: rebase ke geometri baru; tidak ada yang tersisa → batal. */
  const rebase = (g: Gesture) => {
    switch (g.kind) {
      case 'move': {
        const nodes = rebaseNodes(g.nodes, index, (n) => n.absolute);
        if (!nodes.length) break;
        g.saver.restore();
        const next = { ...g, nodes, saver: styleSaver(), mounts: mountsOf(nodes.map((n) => n.id)) };
        previewMove(next.nodes, next.d, next.saver);
        setGesture(next);
        return;
      }
      case 'resize': {
        const r = rebaseResize(g.members, index, g.handle, g.moved && g.p ? { x: g.p.x - g.p0.x, y: g.p.y - g.p0.y } : undefined);
        if (!r) break;
        g.saver.restore();
        const next = { ...g, ...r, saver: styleSaver(), mounts: mountsOf(r.members.map((n) => n.id)) };
        if (next.moved) previewResize(next, next.to, next.saver, true);
        setGesture(next);
        return;
      }
      case 'reorder': {
        const node = rebaseReorderNode(g.node, index);
        if (!node) break;
        g.saver.restore();
        const saver = styleSaver();
        if (!g.alt) dimNode(node.id, saver);
        setGesture(updateReorder({ ...g, node, saver, mounts: mountsOf([node.id]) }, g.p));
        return;
      }
      default:
        break;
    }
    cancel();
  };
  /** Redupkan elemen asli node yang di-reorder (pratinjau). */
  const dimNode = (id: string, saver: Saver) => {
    const host = hostOf(id);
    const el = host && liveElement(host, id);
    if (el) saver.set(el, 'opacity', '0.35');
  };

  const hostOf = (id: string) => {
    const b = boardOf(id);
    return b ? hosts.current.get(b) : undefined;
  };
  /** Anggota tanpa leluhur yang juga anggota (leluhur yang digeser membawa turunannya). */
  const topMost = (ids: readonly string[]): GeoNode[] => {
    const set = new Set(ids);
    return ids.flatMap((id) => {
      const n = index.get(id);
      if (!n) return [];
      for (let p = n.parentId; p; p = index.get(p)?.parentId) if (set.has(p)) return [];
      return [n];
    });
  };

  const startDrag = (g: Gesture & { kind: 'press' }, p: Point) => {
    const nodes = topMost(g.ids);
    const base = { pointer: g.pointer, c0: g.c0, p0: g.p0, moved: true };
    const single = nodes.length === 1 ? nodes[0]! : undefined;
    if (single && !single.absolute && single.parentId) {
      // Isi instance (alamat komposit, AD-12) tidak bisa dipindah urutannya: hanya di-update (override).
      if (isComposite(single.id)) {
        setGesture(null);
        return;
      }
      // Reorder di dalam grid belum didukung (ditunda): jangan sampai drop memindahkan anak grid ke leluhur flex.
      if (index.get(single.parentId)?.layout === 'grid') {
        setGesture(null);
        return;
      }
      const saver = styleSaver();
      const el = hostOf(single.id) && liveElement(hostOf(single.id)!, single.id);
      let ghost: HTMLElement | undefined;
      if (el && section.current) {
        ghost = dragGhost(el, single.box);
        section.current.appendChild(ghost);
        dimNode(single.id, saver);
      }
      setGesture(updateReorder({ ...base, kind: 'reorder', p, node: single, plan: { kind: 'none' }, saver, ghost, mounts: mountsOf([single.id]) }, p));
      return;
    }
    // Isi instance (alamat komposit) tidak ikut gestur geser: hanya di-update lewat override (AD-12).
    const movable = nodes.filter((n) => n.absolute && !isComposite(n.id));
    if (!movable.length) {
      setGesture(null);
      return;
    }
    setGesture({ ...base, kind: 'move', d: { x: 0, y: 0 }, nodes: movable, saver: styleSaver(), mounts: mountsOf(movable.map((n) => n.id)) });
  };

  /** Rencana drop `node` pada titik `p` dengan delta `d` (§D): reparent by-size; Space menekannya dua arah. */
  // Akar yang diseret (node bebas) ikut bergerak di bawah pointer: jalur hit tanpa dirinya supaya board di bawahnya terbaca.
  const dropPlanFor = (node: GeoNode, p: Point, d: Point): DropPlan =>
    reparentPlan(hitPath(isPageRoot(node) ? geo.filter((r) => r.id !== node.id) : geo, p), node, { x: node.box.x + d.x, y: node.box.y + d.y, w: node.box.w, h: node.box.h }, p, spaceHeld);

  /** Rencana reparent gestur move: hanya node tunggal non-board (reparent multi-seleksi ditunda); stay/none → tanpa rencana. */
  const moveDropPlan = (g: Gesture & { kind: 'move' }, p: Point, d: Point): DropPlan | undefined => {
    const single = g.nodes.length === 1 ? g.nodes[0]! : undefined;
    if (!single || single.type === 'board') return undefined;
    const plan = dropPlanFor(single, p, d);
    return plan.kind === 'stay' || plan.kind === 'none' ? undefined : plan;
  };

  const updateReorder = (g: Gesture & { kind: 'reorder' }, p: Point): Gesture => {
    const d = { x: p.x - g.p0.x, y: p.y - g.p0.y };
    if (g.ghost) placeGhost(g.ghost, g.node.box, d, cam);
    const plan = dropPlanFor(g.node, p, d);
    // Alt (duplikat): bar sisip dihitung dengan aslinya tetap di tempat.
    return { ...g, p, plan: g.alt && plan.kind === 'flow' ? { ...plan, target: duplicateTarget(plan.container, p) } : plan };
  };
  /** Alt di gestur reorder: asli tampil utuh (duplikat) ↔ diredupkan (pindah). */
  const setReorderAlt = (g: Gesture & { kind: 'reorder' }, alt: boolean): Gesture & { kind: 'reorder' } => {
    if (!onDuplicate || alt === (g.alt ?? false)) return g;
    if (alt) g.saver.restore();
    else dimNode(g.node.id, g.saver);
    return { ...g, alt };
  };

  /** Pratinjau geser: elemen node absolute digeser lewat left/top (satuan board), board lewat kotak override. */
  const previewMove = (nodes: readonly GeoNode[], d: Point, saver: Saver) => {
    for (const n of nodes) {
      // Akar halaman (board, node bebas): host-nya digeser lewat kotak override, bukan left/top elemen.
      if (isPageRoot(n)) continue;
      const host = hostOf(n.id);
      const el = host && liveElement(host, n.id);
      if (!el) continue;
      saver.set(el, 'left', `${n.x + d.x}px`);
      saver.set(el, 'top', `${n.y + d.y}px`);
    }
  };
  /** Pratinjau putar: properti CSS `rotate` (dikomposisi sebelum `transform` node, pusat transform-origin 50%). */
  const previewRotate = (members: readonly GeoNode[], delta: number, s: Saver) => {
    for (const n of members) {
      const host = hostOf(n.id);
      const el = host && liveElement(host, n.id);
      if (el) s.set(el, 'rotate', `${delta}deg`);
    }
  };
  /** `withHost` false: hanya elemen di shadow root (penerapan ulang pratinjau tertahan; host milik React). */
  const previewResize = (g: { members: readonly GeoNode[]; from: Box }, to: Box, s: Saver, withHost: boolean) => {
    for (const n of g.members) {
      const b = memberBox(g, n, to);
      const host = hostOf(n.id);
      const el = host && liveElement(host, n.id);
      if (!el) continue;
      s.set(el, 'width', `${b.w}px`);
      s.set(el, 'height', `${b.h}px`);
      if (n.type !== 'board') {
        s.set(el, 'flex', '0 0 auto');
        // Node bebas: elemen anak flow pembungkus root (tanpa left/top); host ikut ukuran isinya.
        if (n.absolute && !isPageRoot(n)) {
          s.set(el, 'left', `${n.x + b.x - n.box.x}px`);
          s.set(el, 'top', `${n.y + b.y - n.box.y}px`);
          s.set(el, 'right', 'auto');
          s.set(el, 'bottom', 'auto');
        }
      } else if (host && withHost) {
        s.set(host, 'width', `${b.w}px`);
        s.set(host, 'height', `${b.h}px`);
      }
    }
  };

  /** Kotak pratinjau per node selama gestur (koordinat halaman). */
  const previewBoxes = new Map<string, Box>();
  if (gesture?.kind === 'move') for (const n of gesture.nodes) previewBoxes.set(n.id, { ...n.box, x: n.box.x + gesture.d.x, y: n.box.y + gesture.d.y });
  if (gesture?.kind === 'resize') for (const n of gesture.members) previewBoxes.set(n.id, memberBox(gesture, n, gesture.to));
  const boxOf = (id: string): Box | undefined => previewBoxes.get(id) ?? held?.boxes.get(id) ?? index.get(id)?.box;
  /** Kotak board yang sedang digeser/di-resize (atau tertahan sesudah commit). */
  const boardBox = (id: string): Box | undefined => previewBoxes.get(id) ?? held?.boxes.get(id);

  /** Kandidat marquee dari geometri terkini (board bisa di-mount ulang oleh agen selama marquee): overlay = hasil lepas. */
  const marqueeCandidates = (g: { picked: GeoNode | undefined; nested?: boolean }): GeoNode[] => (g.nested ? geo : g.picked ? (index.get(g.picked.id)?.children ?? []) : geo);

  const onPointerDown = (e: ReactPointerEvent<HTMLElement>): boolean => {
    if (!active) return false;
    const target = e.target as HTMLElement;
    const p = toPage(e.clientX, e.clientY);
    const c0 = { x: e.clientX, y: e.clientY };
    const base = { pointer: e.pointerId, c0, p0: p, moved: false };
    const sel = selection.filter((id) => index.has(id));
    const handle = target.closest<HTMLElement>('[data-handle]')?.dataset.handle as Handle | undefined;
    // Dobel-klik handle/sisi auto layout (paritas Figma): sumbu handle itu jadi Hug — frame membungkus anak terluar.
    const lastH = lastHandle.current;
    const doubleHandle = handle !== undefined && lastH !== undefined && lastH.handle === handle && e.timeStamp - lastH.t <= DOUBLE_MS && Math.hypot(e.clientX - lastH.x, e.clientY - lastH.y) <= 6;
    lastHandle.current = handle && !doubleHandle ? { t: e.timeStamp, x: e.clientX, y: e.clientY, handle } : undefined;
    if (doubleHandle && canEdit && sel.length === 1) {
      const ops = hugOps(index.get(sel[0]!), handle);
      if (ops.length && onCommitRef.current) {
        cancel();
        void onCommitRef.current(ops, `Hug contents of ${index.get(sel[0]!)!.name}`);
        return true;
      }
    }
    // Zona putar di luar sudut seleksi: anggota diputar di tempat (properti CSS `rotate` sebagai pratinjau, menumpuk
    // di atas transform node sehingga flip/rotasi tersimpan tetap; commit = rotation + Δ).
    if (target.closest('[data-rotate]') && canEdit && sel.length) {
      const members = topMost(sel).filter((n) => n.type !== 'board' && !n.id.includes('/'));
      const ub = unionBox(members.map((n) => n.box));
      if (ub && members.length) {
        const center = { x: ub.x + ub.w / 2, y: ub.y + ub.h / 2 };
        const a0 = (Math.atan2(p.y - center.y, p.x - center.x) * 180) / Math.PI;
        setGesture({ ...base, kind: 'rotate', members, center, a0, delta: 0, saver: styleSaver(), mounts: mountsOf(members.map((n) => n.id)) });
        return true;
      }
    }
    if (handle && canEdit && sel.length) {
      const members = topMost(sel);
      const from = unionBox(members.map((n) => n.box));
      if (from) {
        setGesture({ ...base, kind: 'resize', handle, members, from, to: from, saver: styleSaver(), mounts: mountsOf(members.map((n) => n.id)) });
        return true;
      }
    }
    const labelId = target.closest<HTMLElement>('[data-board-label]')?.dataset.boardLabel;
    const selSet = new Set(selection);
    const scope = new Set(selection.flatMap((id) => index.get(id)?.parentId ?? []));
    // Dobel-klik dideteksi sendiri (detail pointerdown selalu 0 di Chromium): dua tekan ≤ 400ms dan ≤ 4px.
    const last = lastDown.current;
    const double = last !== undefined && e.timeStamp - last.t <= DOUBLE_MS && Math.hypot(e.clientX - last.x, e.clientY - last.y) <= 4;
    lastDown.current = double ? undefined : { t: e.timeStamp, x: e.clientX, y: e.clientY };
    const mode = e.ctrlKey || e.metaKey ? 'deep' : double ? 'enter' : 'scope';
    const picked = labelId ? index.get(labelId) : pickTarget(hitPath(geo, p), selSet, scope, mode);
    setHover(undefined);
    // Dobel-klik teks → edit inline. Dimulai sesudah event mouse bawaan (fokus mousedown tidak langsung mem-blur-nya).
    if (double && !labelId && picked?.type === 'text' && canEdit) {
      e.preventDefault();
      const id = picked.id;
      onSelectIds([id]);
      setTimeout(() => startTextRef.current(id), 0);
      return true;
    }
    // Dobel-klik path → mode edit titik (desain J7AmQi); path terpilih tunggal.
    if (double && !labelId && picked?.type === 'path' && canEdit && onEnterPath) {
      const id = picked.id;
      onSelectIds([id]);
      if (onEnterPath(id)) {
        e.preventDefault();
        return true;
      }
    }
    // Ctrl+drag (§D marquee modifiers) = marquee bersarang di seluruh halaman: kandidatnya semua board, bukan node
    // yang diklik — Ctrl+klik tanpa gerak tetap memilih node terdalam lewat jalur klik marquee di pointerup.
    const nested = e.ctrlKey || e.metaKey;
    if (!picked || (picked.type === 'board' && !selSet.has(picked.id) && !labelId) || (nested && !labelId)) {
      setGesture({ ...base, kind: 'marquee', p, picked, candidates: nested ? geo : (picked ? picked.children : geo), base: e.shiftKey ? [...selection] : [], shift: e.shiftKey, nested });
      return true;
    }
    let ids: string[];
    let collapse: string | undefined;
    if (e.shiftKey) {
      ids = toggleSelection(selection, picked.id);
      onSelectIds(ids);
      if (!ids.includes(picked.id)) ids = [];
    } else if (!selSet.has(picked.id)) {
      ids = [picked.id];
      onSelectIds(ids);
    } else {
      ids = [...selection];
      if (selection.length > 1) collapse = picked.id;
    }
    setGesture({ ...base, kind: 'press', picked, ids, collapse });
    return true;
  };

  /** Posisi hover terakhir (tanpa tombol): menahan Ctrl/⌘ menghitung ulang hover di sini tanpa gerak pointer. */
  const hoverPos = useRef<{ x: number; y: number; ui: boolean } | undefined>(undefined);
  /** Hover (desain "Hover Outline"): target klik di bawah kursor; `deep` (Ctrl/⌘ ditahan) = layer terdalam, paritas Figma. */
  const hoverAt = (clientX: number, clientY: number, ui: boolean, deep: boolean) => {
    const p = toPage(clientX, clientY);
    const scope = new Set(selection.flatMap((id) => index.get(id)?.parentId ?? []));
    const t = ui ? undefined : pickTarget(hitPath(geo, p), new Set(selection), scope, deep ? 'deep' : 'scope');
    const id = t && !selection.includes(t.id) ? t.id : undefined;
    if (id !== hover) setHover(id);
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLElement>): boolean => {
    const g = gRef.current;
    if (!g) {
      // Hover (desain "Hover Outline"): target klik di bawah kursor.
      if (active && hoverable && e.pointerType !== 'touch' && e.buttons === 0) {
        const ui = (e.target as HTMLElement).closest('.canvas-overlay-ui, [data-handle], [data-rotate]') !== null;
        hoverPos.current = { x: e.clientX, y: e.clientY, ui };
        hoverAt(e.clientX, e.clientY, ui, e.ctrlKey || e.metaKey);
      }
      return false;
    }
    // Pointer lain (mis. jari kedua) bukan milik gestur ini: diteruskan ke Canvas.
    if (g.pointer !== e.pointerId) return false;
    const p = toPage(e.clientX, e.clientY);
    const moved = g.moved || Math.hypot(e.clientX - g.c0.x, e.clientY - g.c0.y) > CLICK_SLOP;
    if (!moved) return true;
    step(g, p, { shift: e.shiftKey, alt: e.altKey });
    return true;
  };

  /** Salinan visual node (bukan board) di posisi awal: Alt+drag menampilkan asli tetap di tempat. */
  const makeGhosts = (nodes: readonly GeoNode[]): Ghost[] => {
    const out: Ghost[] = [];
    for (const n of nodes) {
      if (n.type === 'board') continue;
      const host = hostOf(n.id);
      const el = host && liveElement(host, n.id);
      if (!el || !section.current) continue;
      const ghost = dragGhost(el, n.box);
      ghost.classList.add('edit-dup-ghost');
      section.current.appendChild(ghost);
      placeGhost(ghost, n.box, { x: 0, y: 0 }, cam);
      out.push({ el: ghost, box: n.box });
    }
    return out;
  };

  /** Satu langkah gestur di titik halaman `p` dengan modifier `mods` (dari pointermove atau Shift/Alt di keyboard). */
  const step = (g: Gesture, p: Point, mods: Mods) => {
    switch (g.kind) {
      case 'press':
        if (canEdit && g.ids.includes(g.picked.id)) {
          startDrag(g, p);
          // Langkah pertama langsung diterapkan di titik ini (tanpa satu frame tertahan), modifier ikut berlaku.
          const next = gRef.current;
          if (next?.kind === 'move') step(next, p, mods);
        } else setGesture({ ...g, moved: true });
        break;
      case 'marquee':
        setGesture({ ...g, moved: true, p });
        break;
      case 'move': {
        let d = { x: p.x - g.p0.x, y: p.y - g.p0.y };
        // Shift (Figma): gerak terkunci ke sumbu dominan; snap hanya pada sumbu itu.
        const lock = mods.shift ? lockAxis(d) : undefined;
        if (lock) d = lock.d;
        // Snapping (desain bagian 11): union box node pada posisi kandidat menempel ke saudara/parent/board.
        const moved = unionBox(g.nodes.map((n) => ({ ...n.box, x: n.box.x + d.x, y: n.box.y + d.y })));
        let snap: Snap | undefined;
        if (moved) {
          snap = snapMove(moved, snapCandidates(g.nodes, index), SNAP_TOLERANCE_PX / cam.z);
          d = { x: lock?.axis === 'y' ? d.x : d.x + snap.dx, y: lock?.axis === 'x' ? d.y : d.y + snap.dy };
        }
        // Alt (Figma): duplikat — salinan visual asli tetap di posisi awal selama Alt ditahan.
        let ghosts = g.ghosts;
        if (mods.alt && onDuplicate && !ghosts) ghosts = makeGhosts(g.nodes);
        else if (!mods.alt && ghosts) {
          dropGhosts(ghosts);
          ghosts = undefined;
        }
        previewMove(g.nodes, d, g.saver);
        // Duplikat tidak di-reparent (salinan tetap di parent asli).
        setGesture({ ...g, d, snap, p, plan: ghosts ? undefined : moveDropPlan(g, p, d), ghosts });
        break;
      }
      case 'reorder':
        setGesture(updateReorder(setReorderAlt(g, mods.alt), p));
        break;
      case 'rotate': {
        const delta = rotateDelta(g.center, g.a0, p, g.members.length === 1 ? (g.members[0]!.rotation ?? 0) : 0, mods.shift);
        previewRotate(g.members, delta, g.saver);
        setGesture({ ...g, moved: true, delta, p });
        break;
      }
      case 'resize': {
        const dx = p.x - g.p0.x;
        const dy = p.y - g.p0.y;
        let to: Box;
        let snap: Snap | undefined;
        if (mods.shift || mods.alt) {
          // Shift = jaga rasio, Alt = dari pusat (Figma); snap tepi dilewati agar rasio/pusat tidak bergeser.
          to = resizeBoxMod(g.from, g.handle, dx, dy, { aspect: mods.shift, center: mods.alt });
        } else {
          const raw = resizeBox(g.from, g.handle, dx, dy);
          // Snap hanya pada tepi yang digerakkan handle (SNAP_RESIZE); dx/dy menyesuaikan tepi itu.
          snap = snapResize(raw, g.handle, snapCandidates(g.members, index), SNAP_TOLERANCE_PX / cam.z);
          to = applyResizeSnap(raw, g.handle, snap);
        }
        previewResize(g, to, g.saver, true);
        setGesture({ ...g, moved: true, to, p, snap });
        break;
      }
    }
  };

  const onPointerUp = (e: ReactPointerEvent<HTMLElement>): boolean => {
    const g = gRef.current;
    if (!g) return false;
    if (g.pointer !== e.pointerId) return false;
    setGesture(null);
    // Salinan Alt+drag tetap tampil sampai board di-mount ulang (diteruskan ke pratinjau tertahan di commit).
    const dupReorder = g.kind === 'reorder' && e.altKey && onDuplicate !== undefined && g.moved;
    if (!(g.kind === 'move' && g.ghosts && onDuplicate) && !dupReorder) endGhost(g);
    const p = toPage(e.clientX, e.clientY);
    switch (g.kind) {
      case 'press':
        if (!g.moved && g.collapse) onSelectIds([g.collapse]);
        break;
      case 'marquee': {
        if (!g.moved) {
          // Klik tanpa gerak: latar board → pilih board (Shift: tambah/kurangi); area kosong → kosongkan.
          if (g.picked) onSelectIds(g.shift ? toggleSelection(selection, g.picked.id) : [g.picked.id]);
          else if (!g.shift) onSelectIds([]);
          break;
        }
        const rect = boxFrom(g.p0, g.p);
        const hits = (g.nested ? marqueeNested : marqueeSelect)(marqueeCandidates(g), rect);
        // Seperti Figma: Shift+drag menambahkan hasil marquee ke seleksi yang ada (`base`); tanpa Shift base kosong.
        onSelectIds([...g.base, ...hits.filter((id) => !g.base.includes(id))]);
        break;
      }
      case 'move': {
        if (g.ghosts && onDuplicate) {
          // Alt+drag: asli tetap, salinan di posisi lepas (op `duplicate` + patch x/y), salinan jadi seleksi.
          // Anak flow (auto layout): salinan ikut alur di sebelah aslinya, tanpa x/y (bukan dijadikan absolut).
          // Nama bawaan dinomori ulang (Figma: salinan "Frame 1" = "Frame 2"); nama manual tetap.
          const nameFor = layerNamer(doc);
          const dup: DocOp[] = g.nodes.map((n, i) => {
            const name = copyName(n.name, nameFor);
            const named = name ? { name } : {};
            return n.absolute ? { op: 'duplicate', id: n.id, patch: { x: Math.round(n.x + g.d.x), y: Math.round(n.y + g.d.y), ...named }, ref: `dup${i}` } : name ? { op: 'duplicate', id: n.id, patch: named, ref: `dup${i}` } : { op: 'duplicate', id: n.id, ref: `dup${i}` };
          });
          const boxes = new Map(g.nodes.map((n) => [n.id, { ...n.box, x: n.box.x + g.d.x, y: n.box.y + g.d.y }] as const));
          const label = g.nodes.length === 1 ? `Duplicate ${g.nodes[0]!.name}` : `Duplicate ${g.nodes.length} layers`;
          commit(dup, label, g.nodes.map((n) => n.id), boxes, g.saver, (s) => previewMove(g.nodes, g.d, s), { fn: onDuplicate, ghosts: g.ghosts, awaitNew: g.nodes.some(isPageRoot) });
          break;
        }
        const ops = moveOps(g.nodes, g.d.x, g.d.y);
        const boxes = new Map(g.nodes.map((n) => [n.id, { ...n.box, x: n.box.x + g.d.x, y: n.box.y + g.d.y }] as const));
        let label = g.nodes.length === 1 ? `Move ${g.nodes[0]!.name}` : `Move ${g.nodes.length} layers`;
        const single = g.nodes.length === 1 ? g.nodes[0]! : undefined;
        // Reparent di titik lepas (§D): dievaluasi ulang di posisi pointerup, bukan move terakhir.
        const plan = single ? moveDropPlan(g, p, g.d) : undefined;
        if (single && plan && plan.kind !== 'stay' && plan.kind !== 'none') {
          const rep = reparentOps(single, { x: single.box.x + g.d.x, y: single.box.y + g.d.y, w: single.box.w, h: single.box.h }, plan);
          if (rep.length) {
            ops.length = 0;
            ops.push(...rep);
            label = plan.kind === 'page' ? `Move ${single.name} out to canvas` : `Move ${single.name} to ${plan.container.name}`;
          }
        } else if (!spaceHeld) {
          // Adopsi section board (§D): update {section} saat board dilepas di wilayah section lain/kanvas kosong.
          const name = sectionDrop(sectionRegions(boards, SECTION_PAD), p);
          for (const n of g.nodes) {
            if (n.type !== 'board') continue;
            if ((boards.find((b) => b.id === n.id)?.section ?? undefined) !== name) ops.push({ op: 'update', id: n.id, patch: { section: name ?? null } });
          }
        }
        commit(ops, label, g.nodes.map((n) => n.id), boxes, g.saver, (s) => previewMove(g.nodes, g.d, s));
        break;
      }
      case 'reorder': {
        const d = { x: p.x - g.p0.x, y: p.y - g.p0.y };
        const db = { x: g.node.box.x + d.x, y: g.node.box.y + d.y, w: g.node.box.w, h: g.node.box.h };
        // Drop di luar kontainer flow layak (§D): anak jadi absolute di frame 'none'/board; kanvas kosong → kembali.
        const plan = reparentPlan(hitPath(geo, p), g.node, db, p, spaceHeld);
        if (dupReorder) {
          // Alt+drag anak auto layout (paritas Figma): salinan disisipkan di titik lepas, asli tetap. Ghost tetap tampil
          // di titik lepas sampai kontainer tujuan di-mount ulang dari rev commit.
          g.saver.restore();
          const dup = duplicateOps(g.node, db, plan, p, copyName(g.node.name, layerNamer(doc)));
          const dest = plan.kind === 'flow' || plan.kind === 'absolute' ? plan.container.id : plan.kind === 'page' ? undefined : g.node.id;
          const ghosts = g.ghost ? [{ el: g.ghost, box: db }] : undefined;
          commit(dup, `Duplicate ${g.node.name}`, [], new Map(), styleSaver(), () => undefined, { fn: onDuplicate, ...(ghosts ? { ghosts } : {}), track: dest ? [dest] : [], awaitNew: dest === undefined });
          break;
        }
        const ops = reparentOps(g.node, db, plan);
        if (!ops.length) {
          g.saver.restore();
          break;
        }
        // Asli tetap redup sampai board di-mount ulang dengan urutan/posisi baru; gagal → dipulihkan.
        const label = plan.kind === 'flow' ? `Reorder ${g.node.name}` : plan.kind === 'absolute' ? `Move ${g.node.name} to ${plan.container.name}` : plan.kind === 'page' ? `Move ${g.node.name} out to canvas` : `Move ${g.node.name}`;
        commit(ops, label, [g.node.id], plan.kind === 'absolute' || plan.kind === 'page' ? new Map([[g.node.id, db]]) : new Map(), g.saver, (s) => dimNode(g.node.id, s));
        break;
      }
      case 'rotate': {
        if (!g.moved || g.delta === 0) {
          g.saver.restore();
          break;
        }
        const ops: DocOp[] = g.members.map((n) => {
          const r = Math.round(normAngle((n.rotation ?? 0) + g.delta) * 100) / 100;
          return { op: 'update', id: n.id, patch: { rotation: r === 0 ? null : r } };
        });
        commit(ops, g.members.length === 1 ? `Rotate ${g.members[0]!.name}` : `Rotate ${g.members.length} layers`, g.members.map((n) => n.id), new Map(), g.saver, (s) => previewRotate(g.members, g.delta, s));
        break;
      }
      case 'resize': {
        if (!g.moved) {
          g.saver.restore();
          break;
        }
        const boxes = new Map<string, Box>();
        const ops: DocOp[] = [];
        for (const n of g.members) {
          const b = memberBox(g, n, g.to);
          boxes.set(n.id, b);
          const op = resizeOp(n, n.box, b);
          if (op) ops.push(op);
        }
        commit(ops, g.members.length === 1 ? `Resize ${g.members[0]!.name}` : `Resize ${g.members.length} layers`, g.members.map((n) => n.id), boxes, g.saver, (s) => previewResize(g, g.to, s, false));
        break;
      }
    }
    return true;
  };
  const onPointerCancel = (e: ReactPointerEvent<HTMLElement>): boolean => {
    const g = gRef.current;
    if (!g || g.pointer !== e.pointerId) return false;
    cancel();
    return true;
  };
  const onPointerLeave = () => {
    hoverPos.current = undefined;
    setHover(undefined);
  };

  // Ctrl/⌘ ditekan atau dilepas saat kursor diam di atas kanvas (paritas Figma): sorotan hover langsung pindah ke
  // layer terdalam di bawah kursor, atau kembali ke target biasa, tanpa harus menggerakkan mouse.
  const hoverAtRef = useRef(hoverAt);
  hoverAtRef.current = hoverAt;
  const deepHover = active && hoverable;
  useEffect(() => {
    if (!deepHover) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Control' && e.key !== 'Meta') return;
      const h = hoverPos.current;
      if (!h || gRef.current) return;
      hoverAtRef.current(h.x, h.y, h.ui, e.ctrlKey || e.metaKey);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('keyup', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keyup', onKey);
    };
  }, [deepHover]);

  // Shift/Alt ditekan atau dilepas di tengah geser/resize tanpa gerak pointer: langkah diulang di titik terakhir,
  // jadi kunci sumbu, rasio, dari-pusat, dan duplikat langsung berlaku seperti di Figma.
  const stepRef = useRef(step);
  stepRef.current = step;
  const modGesture = gesture?.kind === 'move' || gesture?.kind === 'resize' || gesture?.kind === 'reorder' || gesture?.kind === 'rotate';
  useEffect(() => {
    if (!modGesture) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Shift' && e.key !== 'Alt') return;
      const g = gRef.current;
      if (!g || (g.kind !== 'move' && g.kind !== 'resize' && g.kind !== 'reorder' && g.kind !== 'rotate') || !g.p) return;
      if (e.key === 'Alt') e.preventDefault();
      stepRef.current(g, g.p, { shift: e.shiftKey, alt: e.altKey });
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('keyup', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keyup', onKey);
    };
  }, [modGesture]);
  // Salinan Alt+drag mengikuti kamera (zoom/pan di tengah gestur atau selama menunggu mount ulang).
  useEffect(() => {
    const gs = [...(gesture?.kind === 'move' ? (gesture.ghosts ?? []) : []), ...(held?.ghosts ?? [])];
    for (const gh of gs) placeGhost(gh.el, gh.box, { x: 0, y: 0 }, cam);
  }, [cam, gesture, held]);

  // ---- Menu konteks (story 6) ----
  /**
   * Klik kanan di (clientX, clientY): target dipilih seperti klik biasa (scope seleksi); node yang sudah terpilih
   * mempertahankan seleksi banyak. Mengembalikan seleksi untuk menu (kosong = tanpa menu).
   */
  const contextSelect = (clientX: number, clientY: number): string[] => {
    if (!active) return [...selection];
    cancel();
    const p = toPage(clientX, clientY);
    const scope = new Set(selection.flatMap((id) => index.get(id)?.parentId ?? []));
    const picked = pickTarget(hitPath(geo, p), new Set(selection), scope, 'scope');
    if (!picked) {
      if (selection.length) onSelectIds([]);
      return [];
    }
    if (selection.includes(picked.id)) return [...selection];
    onSelectIds([picked.id]);
    return [picked.id];
  };

  // ---- Edit teks inline (story 6, desain "Text editing" UHOWY) ----
  // Elemen teks live di shadow root dijadikan contentEditable: tata letak, wrap, dan font persis sama dengan canvas.
  // Escape, Ctrl/⌘+Enter, atau blur = commit satu op `update {content}` (seperti Figma); Enter/Shift+Enter = baris baru.
  const textRef = useRef<{ id: string; name: string; board: string; mount: number; el: HTMLElement; host: HTMLElement; original: string; saver: Saver; style: HTMLStyleElement; abort: AbortController; latest: { text: string; br: boolean } } | null>(null);
  const [textId, setTextId] = useState<string | undefined>(undefined);
  const [, setTextTick] = useState(0);
  const onCommitRef = useRef(onCommit);
  onCommitRef.current = onCommit;
  const finishText = useCallback((commitIt: boolean) => {
    const t = textRef.current;
    if (!t) return;
    textRef.current = null;
    setTextId(undefined);
    t.abort.abort();
    // Elemen sudah terlepas (board di-mount ulang oleh agen): pakai isi terakhir yang diketik (dicatat tiap input).
    const src = t.el.isConnected ? { text: t.el.innerText, br: t.el.lastChild?.nodeName === 'BR' } : t.latest;
    const after = normalizeEditedText(src.text, src.br);
    t.el.removeAttribute('contenteditable');
    t.el.removeAttribute('data-lakar-editing');
    t.saver.restore();
    t.style.remove();
    if (t.el.isConnected) t.el.ownerDocument.getSelection()?.removeAllRanges();
    // Board di-mount ulang selama edit (agen menulis, story 3): teks yang sudah diketik di-commit di atas rev terbaru
    // (AD-7), tidak dibuang; edit inline selesai karena elemennya sudah diganti.
    const plan = commitIt ? textEditPlan(t.id, t.name, t.original, after) : undefined;
    const commitFn = onCommitRef.current;
    if (!plan || !commitFn) {
      t.el.textContent = t.original;
      return;
    }
    t.el.textContent = after;
    void commitFn(plan.ops, plan.label).then((rev) => {
      if (rev === undefined && t.el.isConnected) t.el.textContent = t.original;
    });
  }, []);
  useEffect(() => {
    const t = textRef.current;
    if (t && (mounts[t.board] ?? 0) !== t.mount) finishText(true);
  }, [mounts, finishText]);
  useEffect(() => () => finishText(false), [finishText]);

  /** Mulai edit teks `id` (teks live di halaman ini); false = tidak bisa (bukan teks, belum ter-mount, tidak editable). */
  const startTextEdit = (id: string): boolean => {
    if (!canEdit || textRef.current) return false;
    const n = index.get(id);
    const board = boardOf(id);
    const host = n?.type === 'text' ? hostOf(id) : undefined;
    const el = host && liveElement(host, id);
    if (!n || !board || !host || !el) return false;
    cancel();
    setHover(undefined);
    const saver = styleSaver();
    saver.set(host, 'pointer-events', 'auto');
    for (const [p, v] of [['pointer-events', 'auto'], ['user-select', 'text'], ['-webkit-user-select', 'text'], ['outline', 'none'], ['cursor', 'text']] as const) saver.set(el, p, v);
    const style = el.ownerDocument.createElement('style');
    // Highlight teks terseleksi dan caret sesuai desain (Text Selection #3B82F655, Caret accent).
    style.textContent = '[data-lakar-editing]::selection{background:#3B82F655}[data-lakar-editing]{caret-color:var(--accent,#3B82F6)}';
    host.shadowRoot?.appendChild(style);
    el.setAttribute('data-lakar-editing', '');
    try {
      el.contentEditable = 'plaintext-only';
    } catch {
      el.contentEditable = 'true';
    }
    const abort = new AbortController();
    const signal = abort.signal;
    // Tombol tidak diteruskan ke shortcut kanvas/Viewer (Delete, panah, Ctrl+A milik teks).
    el.addEventListener(
      'keydown',
      (e) => {
        // Kombo gaya teks Figma (Ctrl/⌘+B/I/U dan <> dengan Ctrl/⌘/Alt/Shift): diteruskan ke shortcut
        // kanvas — `textStyleOps` mem-patch properti node; kunci lain tetap milik kolom teks.
        const cs = e.ctrlKey || e.metaKey;
        const styleKey = (cs && !e.altKey && /^[biu]$/i.test(e.key)) || ((cs || e.altKey) && (e.code === 'Comma' || e.code === 'Period'));
        if (styleKey) return;
        e.stopPropagation();
        if (e.isComposing) return;
        // Seperti Figma: Escape (atau Ctrl/⌘+Enter) keluar dari edit dan menyimpan teks, layer tetap terpilih;
        // Enter/Shift+Enter = baris baru. Event tidak diteruskan ke shortcut kanvas (Escape tidak mengosongkan seleksi).
        if (e.key === 'Escape' || (e.key === 'Enter' && (e.metaKey || e.ctrlKey))) {
          e.preventDefault();
          e.stopPropagation();
          finishText(true);
        } else if (e.key === 'Enter') {
          e.preventDefault();
          el.ownerDocument.execCommand('insertText', false, '\n');
        }
      },
      { signal },
    );
    el.addEventListener('keyup', (e) => e.stopPropagation(), { signal });
    el.addEventListener('pointerdown', (e) => e.stopPropagation(), { signal });
    el.addEventListener(
      'input',
      () => {
        const cur = textRef.current;
        if (cur?.el === el) cur.latest = { text: el.innerText, br: el.lastChild?.nodeName === 'BR' };
        setTextTick((v) => v + 1);
      },
      { signal },
    );
    // Jendela kehilangan fokus (alt-tab): edit tetap berjalan; fokus kembali ke teks saat jendela aktif lagi.
    el.addEventListener('blur', () => el.ownerDocument.hasFocus() && finishText(true), { signal });
    textRef.current = { id, name: n.name, board, mount: mountsRef.current[board] ?? 0, el, host, original: el.textContent ?? '', saver, style, abort, latest: { text: el.innerText, br: el.lastChild?.nodeName === 'BR' } };
    setTextId(id);
    el.focus({ preventScroll: true });
    el.ownerDocument.execCommand('selectAll');
    return true;
  };
  startTextRef.current = startTextEdit;
  /** Kotak teks yang sedang diedit (ikut tumbuh saat mengetik), koordinat halaman. */
  const textBox = (): Box | undefined => {
    const t = textRef.current;
    if (!t) return undefined;
    const b = boards.find((x) => x.id === t.board);
    const boardEl = liveElement(t.host, t.board);
    if (!b || !boardEl) return index.get(t.id)?.box;
    const br = boardEl.getBoundingClientRect();
    const k = b.width > 0 && br.width > 0 ? br.width / b.width : 1;
    const r = t.el.getBoundingClientRect();
    return { x: b.x + (r.left - br.left) / k, y: b.y + (r.top - br.top) / k, w: r.width / k, h: r.height / k };
  };

  // ---- Overlay ----
  const scr = (b: Box) => ({ left: cam.x + b.x * cam.z, top: cam.y + b.y * cam.z, width: Math.max(1, b.w * cam.z), height: Math.max(1, b.h * cam.z) });
  /** Gaya smart guide (koordinat halaman → layar): garis 1px `danger` (desain Smart Guide `xUDJD`). */
  const guideStyle = (g: Guide): CSSProperties =>
    g.orientation === 'v'
      ? { left: cam.x + g.at * cam.z, top: cam.y + g.from * cam.z, width: 1, height: Math.max(1, (g.to - g.from) * cam.z) }
      : { left: cam.x + g.from * cam.z, top: cam.y + g.at * cam.z, width: Math.max(1, (g.to - g.from) * cam.z), height: 1 };
  /** Gaya label jarak (Distance Label `CVzUp`): pill di titik tengah segmen ukur. */
  const measureStyle = (m: Measure): CSSProperties =>
    m.axis === 'x'
      ? { left: cam.x + ((m.from + m.to) / 2) * cam.z, top: cam.y + m.at * cam.z }
      : { left: cam.x + m.at * cam.z, top: cam.y + ((m.from + m.to) / 2) * cam.z };
  const overlay: ReactNode[] = [];
  // Seleksi peer digambar lebih dulu (di bawah seleksi kita). Satu outline per node, tag nama di node pertama.
  // Node yang di-lock peer (sedang diedit) didahulukan: outline tebal dan tag "editing" menempel di sana.
  // Beberapa peer menandai node yang sama → tag mereka berderet di satu baris (yang mengedit di depan), tidak menumpuk.
  const peerTags = new Map<string, { s: { left: number; top: number }; tags: { key: string; color: string; text: string; editing: boolean }[] }>();
  for (const p of peerSelections ?? []) {
    const locked = new Set(p.locks ?? []);
    const ids = [...locked, ...p.ids.filter((id) => !locked.has(id))];
    let tagged = false;
    for (const id of ids) {
      const b = boxOf(id);
      if (!b) continue;
      const s = scr(b);
      const isLocked = locked.has(id);
      overlay.push(<div key={`peer:${p.key}:${id}`} className={`peer-selection ${p.color}${isLocked ? ' locked' : ''}`} style={s} aria-hidden="true" />);
      if (!tagged) {
        tagged = true;
        const at = peerTags.get(id) ?? { s: { left: s.left, top: s.top }, tags: [] };
        at.tags.push({ key: p.key, color: p.color, text: isLocked ? `${p.name} · editing` : p.name, editing: isLocked });
        peerTags.set(id, at);
      }
    }
  }
  for (const [id, { s, tags }] of peerTags) {
    tags.sort((a, b) => Number(b.editing) - Number(a.editing));
    overlay.push(
      <span key={`peer-tags:${id}`} className="peer-selection-tags" style={{ left: s.left, top: s.top }} aria-hidden="true">
        {tags.map((t) => (
          <span key={t.key} className={`peer-selection-tag ${t.color}`}>
            {t.text}
          </span>
        ))}
      </span>,
    );
  }
  if (active && !pathEditing) {
    const reorder = gesture?.kind === 'reorder' ? gesture : undefined;
    const marquee = gesture?.kind === 'marquee' && gesture.moved ? gesture : undefined;
    const hoverBox = hover && hoverable && !gesture && !textId ? boxOf(hover) : undefined;
    if (hoverBox) overlay.push(<div key="hover" className="edit-hover" style={scr(hoverBox)} />);
    const layerBox = externalHover && externalHover !== hover && !selection.includes(externalHover) && !gesture ? boxOf(externalHover) : undefined;
    if (layerBox) overlay.push(<div key="layer-hover" className="edit-hover" style={scr(layerBox)} />);
    // Ukur jarak Alt+hover (desain GSpGv): seleksi tetap accent, target hover outline biasa, jarak danger + pill
    // "Measuring to <nama> · Alt". Seleksi kosong atau tanpa jarak → tidak ada overlay.
    if (hoverBox && measuring && hover) {
      const selBox = unionBox(
        selection.flatMap((id) => {
          const b = boxOf(id);
          return b ? [b] : [];
        }),
      );
      if (selBox) {
        measure(selBox, hoverBox).forEach((m, i) => {
          overlay.push(<div key={`mg:${i}`} className="snap-guide" style={guideStyle({ orientation: m.axis === 'x' ? 'h' : 'v', at: m.at, from: m.from, to: m.to })} />);
          overlay.push(
            <span key={`ml:${i}`} className="snap-label" style={measureStyle(m)}>
              {Math.round(m.value)}
            </span>,
          );
        });
        const hs = scr(hoverBox);
        overlay.push(
          <div key="measure-hint" className="measure-hint" style={{ left: hs.left + hs.width / 2, top: hs.top - 6 }}>
            Measuring to {index.get(hover)?.name ?? hover} · Alt
          </div>,
        );
      }
    }
    if (marquee) {
      const rect = boxFrom(marquee.p0, marquee.p);
      for (const id of (marquee.nested ? marqueeNested : marqueeSelect)(marqueeCandidates(marquee), rect)) {
        const b = boxOf(id);
        if (b) overlay.push(<div key={`mq:${id}`} className="edit-hover" style={scr(b)} />);
      }
      overlay.push(<div key="marquee" className="edit-marquee" style={scr(rect)} />);
    }
    /** Visual kontainer tujuan drop (§D): outline `edit-drop-target`; untuk flow ditambah bar sisipan + hint seperti reorder. */
    const dropVisuals = (plan: DropPlan, kp: string): ReactNode[] => {
      // `page`: keluar ke kanvas kosong — tanpa kontainer tujuan untuk disorot.
      if (plan.kind === 'stay' || plan.kind === 'none' || plan.kind === 'page') return [];
      const c = plan.container.box;
      const out: ReactNode[] = [<div key={`${kp}target`} className="edit-drop-target" style={scr({ x: c.x - 4 / cam.z, y: c.y - 4 / cam.z, w: c.w + 8 / cam.z, h: c.h + 8 / cam.z })} />];
      if (plan.kind === 'flow') {
        const t = plan.target;
        const row = plan.container.layout === 'row';
        out.push(
          <div key={`${kp}bar`} className={`edit-drop-bar ${row ? 'row' : 'column'}`} style={scr(t.bar)}>
            <i />
            <i />
          </div>,
        );
        const bs = scr(t.bar);
        const cs = scr(c);
        out.push(
          <div key={`${kp}hint`} className="edit-drop-hint" style={row ? { left: bs.left + bs.width / 2, top: cs.top + cs.height + 10 } : { left: cs.left + cs.width / 2, top: bs.top + bs.height + 8 }}>
            <Icon name={row ? 'arrowLeftRight' : 'arrowUpDown'} size={10} />
            {reorderHint(t.position, plan.container.name)}
          </div>,
        );
      }
      return out;
    };
    const members = selection.flatMap((id) => {
      const b = boxOf(id);
      return b ? [{ id, b }] : [];
    });
    const bound = unionBox(members.map((m) => m.b));
    const tb = textId ? textBox() : undefined;
    if (tb) {
      // Desain "Text Edit Box": garis 1.5px accent, 0.75px di luar kotak teks, tanpa handle dan badge.
      overlay.push(<div key="text-edit" className="edit-text-box" style={scr({ x: tb.x - 0.75 / cam.z, y: tb.y - 0.75 / cam.z, w: tb.w + 1.5 / cam.z, h: tb.h + 1.5 / cam.z })} />);
    } else if (reorder) {
      overlay.push(<div key="ghost" className="edit-ghost-slot" style={scr(reorder.node.box)} />);
      overlay.push(...dropVisuals(reorder.plan, ''));
    } else if (bound && members.length) {
      // Seleksi master/instance saja: kotak, handle, dan badge ungu (desain xTIr4 "Selection" $component).
      const tone = members.every((m) => kinds?.has(m.id)) ? 'component' : undefined;
      if (members.length > 1) for (const m of members) overlay.push(<div key={`member:${m.id}`} className={`edit-member${tone ? ' component' : ''}`} style={scr(m.b)} />);
      overlay.push(
        // Saat move badge menunjukkan posisi bulat yang akan di-commit (desain fvbjN "664, 64").
        <SelectionBox
          key="selection"
          style={scr(bound)}
          handles={canEdit && !(gesture?.kind === 'move')}
          rotate={canEdit && gesture?.kind !== 'move' && members.every((m) => index.get(m.id)?.type !== 'board' && !m.id.includes('/'))}
          label={gesture?.kind === 'move' ? posBadge(members.length, bound) : gesture?.kind === 'rotate' && gesture.moved ? `${normAngle((gesture.members.length === 1 ? (gesture.members[0]!.rotation ?? 0) : 0) + gesture.delta).toFixed(0)}°` : sizeBadge(members.length, bound)}
          tone={tone}
        />,
      );
      // Pratinjau kontainer tujuan reparent selama geser (§D): outline board/frame 'none' atau bar+hint kontainer flow.
      if (gesture?.kind === 'move' && gesture.plan) overlay.push(...dropVisuals(gesture.plan, 'm:'));
    }
    // Smart guide + label jarak selama gestur move/resize (desain fvbjN): warna danger supaya beda dari accent.
    const snap = gesture && (gesture.kind === 'move' || gesture.kind === 'resize') ? gesture.snap : undefined;
    if (snap) {
      snap.guides.forEach((g, i) => overlay.push(<div key={`snap:${i}`} className="snap-guide" style={guideStyle(g)} />));
      snap.gaps.forEach((m, i) =>
        overlay.push(
          <span key={`gap:${i}`} className="snap-label" style={measureStyle(m)}>
            {Math.round(m.value)}
          </span>,
        ),
      );
    }
    if (components && !reorder && !marquee) overlay.push(...componentMarks(components, selection, index, boxOf, scr, onSelectIds));
    const pb = pastedTag && !gesture && selection.includes(pastedTag.id) ? boxOf(pastedTag.id) : undefined;
    if (pb) {
      const s = scr(pb);
      overlay.push(
        <span key="pasted-tag" className="change-tag pasted-tag" aria-hidden="true" style={{ left: s.left, top: s.top + s.height + 24 }}>
          <Icon name="clipboardPaste" size={10} />
          Pasted · {pastedTag!.label}
        </span>,
      );
    }
  }

  return {
    onMounted,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onPointerCancel,
    onPointerLeave,
    cancel,
    overlay,
    boardBox,
    dragging: gesture !== null && gesture.moved && gesture.kind !== 'marquee',
    /** Pohon geometri halaman (aksi edit story 6, editActions.ts). */
    scene: () => geo,
    /** Berubah tiap board di-mount ulang (geometri `scene` baru): pemilik ketersediaan aksi menghitung ulang. */
    sceneKey: boards.map((b) => `${b.id}:${mounts[b.id] ?? 0}`).join(','),
    contextSelect,
    startTextEdit,
    textEditing: textId !== undefined,
    /** Geometri live node (edit titik path, pathTools.tsx). */
    nodeGeo: (id: string): GeoNode | undefined => index.get(id),
    /** Elemen live node di shadow root board-nya (pratinjau `d`). */
    liveEl: (id: string): HTMLElement | undefined => {
      const host = hostOf(id);
      return host ? liveElement(host, id) : undefined;
    },
  };
}

/** Tag komponen di atas node (desain Component Tag gNzrP): master = isi ungu, instance = latar `component-soft`. */
function ComponentTag({ kind, label, at }: { kind: 'master' | 'instance'; label: string; at: { left: number; top: number } }) {
  return (
    <div className={`component-tag ${kind}`} style={{ left: at.left, top: at.top - 18 }}>
      <Icon name={kind === 'master' ? 'component' : 'diamond'} size={10} />
      <span>{label}</span>
    </div>
  );
}

/**
 * Penanda komponen (desain bagian 08): master terpilih → tag master + tag di setiap instancenya; instance terpilih → tag
 * instance; seleksi komposit (isi instance) → outline putus-putus + tag "<instance> · <master>" di instance terluar dan
 * breadcrumb "Esc to exit instance" di kiri atas kanvas.
 */
function componentMarks(
  info: ComponentInfo,
  selection: readonly string[],
  index: ReadonlyMap<string, GeoNode>,
  boxOf: (id: string) => Box | undefined,
  scr: (b: Box) => { left: number; top: number; width: number; height: number },
  onSelectIds: (ids: string[]) => void,
): ReactNode[] {
  const out: ReactNode[] = [];
  const masterName = (instanceId: string) => info.masterById.get(info.instances.get(instanceId)?.componentId as string)?.name ?? 'Component';
  const tagged = new Set<string>();
  const tag = (id: string, kind: 'master' | 'instance', label: string) => {
    const b = boxOf(id);
    if (!b || tagged.has(id)) return;
    tagged.add(id);
    out.push(<ComponentTag key={`tag:${id}`} kind={kind} label={label} at={scr(b)} />);
  };
  const roots = [...new Set(selection.filter(isComposite).map(instanceRootOf))];
  for (const r of roots) {
    const b = boxOf(r);
    if (!b) continue;
    out.push(<div key={`inst:${r}`} className="edit-instance-outline" style={scr(b)} />);
    tag(r, 'instance', `${index.get(r)?.name ?? info.stored.get(r)?.name ?? ''} · ${masterName(r)}`);
  }
  for (const id of selection) {
    const kind = info.kinds.get(id);
    if (kind === 'instance') tag(id, 'instance', masterName(id));
    else if (kind === 'master') {
      const m = info.masterById.get(id);
      tag(id, 'master', m?.name ?? '');
      for (const i of m?.instances ?? []) tag(i, 'instance', m!.name);
    }
  }
  const primary = selection[selection.length - 1];
  if (primary && isComposite(primary) && index.has(primary)) {
    const root = instanceRootOf(primary);
    out.push(
      <div key="instance-breadcrumb" className="instance-breadcrumb canvas-overlay-ui" role="navigation" aria-label="Instance">
        <button type="button" className="instance-breadcrumb-root" title="Select instance" onClick={() => onSelectIds([root])}>
          <Icon name="diamond" size={12} />
          <span>{index.get(root)?.name ?? info.stored.get(root)?.name ?? root}</span>
        </button>
        <Icon name="chevronRight" size={12} className="instance-breadcrumb-sep" />
        <span className="instance-breadcrumb-child">{index.get(primary)?.name}</span>
        <i className="instance-breadcrumb-divider" aria-hidden="true" />
        <span className="instance-breadcrumb-hint">Esc to exit instance</span>
      </div>,
    );
  }
  return out;
}

/** Terapkan penyesuaian snap pada kotak `to` hasil `resizeBox`: `e`/`s` menambah sisi, `w`/`n` menggeser
 * sisi jangkar. `x`/`y` dihitung dari tepi jangkar (bukan delta mentah) supaya clamp `w`/`h` ≥ 1 tidak
 * membuat tepi yang tidak digerakkan ikut melayang. */
const applyResizeSnap = (to: Box, handle: Handle, s: Snap): Box => {
  const w = Math.max(1, to.w + (handle.includes('e') ? s.dx : 0) - (handle.includes('w') ? s.dx : 0));
  const h = Math.max(1, to.h + (handle.includes('s') ? s.dy : 0) - (handle.includes('n') ? s.dy : 0));
  return {
    x: handle.includes('w') ? to.x + to.w - w : to.x,
    y: handle.includes('n') ? to.y + to.h - h : to.y,
    w,
    h,
  };
};

/** Kotak akhir anggota resize sebagaimana di-commit (`committedBox`): tunggal = kotak handle, multi = diskalakan. */
const memberBox = (g: { members: readonly GeoNode[]; from: Box }, n: GeoNode, to: Box): Box => committedBox(n, g.members.length === 1 ? to : scaleBox(n.box, g.from, to));

/** Kotak seleksi (desain "Selection"): garis 1.5px accent, 8 handle putih, badge ukuran di bawah. */
export function SelectionBox({ style, handles, label, tone, rotate }: { style: CSSProperties; handles: boolean; label: string; tone?: 'component' | undefined; rotate?: boolean | undefined }) {
  return (
    <div className={`selection${tone ? ` ${tone}` : ''}`} style={style}>
      {/* Sisi seleksi bisa ditarik di sepanjang garisnya (paritas Figma), bukan hanya di handle tengah; handle sudut di atasnya. */}
      {/* Zona putar (Figma): tepat di luar tiap sudut, di bawah handle sudut. */}
      {handles && rotate && (['nw', 'ne', 'se', 'sw'] as const).map((h) => <i key={`rot-${h}`} className={`rotate-zone ${h}`} data-rotate={h} />)}
      {handles && (['n', 'e', 's', 'w'] as const).map((h) => <i key={`edge-${h}`} className={`edge ${h}`} data-handle={h} style={{ cursor: HANDLE_CURSOR[h] }} />)}
      {HANDLES.map((h) => (
        <i key={h} className={`handle ${h}${handles ? ' active' : ''}`} data-handle={handles ? h : undefined} style={handles ? { cursor: HANDLE_CURSOR[h] } : undefined} />
      ))}
      <span className="size-badge">{label}</span>
    </div>
  );
}

/** Klon node untuk pratinjau drag reorder (desain "Drag Preview": opacity 0.92 + bayangan), di shadow root sendiri. */
function dragGhost(el: HTMLElement, box: Box): HTMLElement {
  const wrap = el.ownerDocument.createElement('div');
  wrap.className = 'edit-drag-preview';
  const shadow = wrap.attachShadow({ mode: 'open' });
  const style = el.ownerDocument.createElement('style');
  style.textContent = ':host{all:initial;display:block}';
  const inner = el.ownerDocument.createElement('div');
  inner.style.cssText = `position:relative;width:${box.w}px;height:${box.h}px;transform-origin:0 0`;
  const clone = el.cloneNode(true) as HTMLElement;
  Object.assign(clone.style, { position: 'absolute', left: '0', top: '0', right: 'auto', bottom: 'auto', margin: '0', width: `${box.w}px`, height: `${box.h}px`, opacity: '1' });
  inner.appendChild(clone);
  shadow.replaceChildren(style, inner);
  return wrap;
}
function placeGhost(ghost: HTMLElement, box: Box, d: Point, cam: Camera) {
  ghost.style.left = `${cam.x + (box.x + d.x) * cam.z}px`;
  ghost.style.top = `${cam.y + (box.y + d.y) * cam.z}px`;
  const inner = ghost.shadowRoot?.lastElementChild as HTMLElement | null;
  if (inner) inner.style.transform = `scale(${cam.z})`;
  ghost.style.width = `${box.w * cam.z}px`;
  ghost.style.height = `${box.h * cam.z}px`;
}
