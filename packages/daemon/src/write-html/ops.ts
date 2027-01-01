// Forest hasil translator → op core untuk `write_html`. Semua penulisan tetap `add/duplicate/move/remove` biasa;
// tidak ada bentuk node khusus HTML. Pembukti urutan replace: clone diduplikasi dan dipindah keluar target SEBELUM
// target dihapus, sehingga clone dari subtree target sendiri tetap selamat dalam satu transaksi atomik.
import { OPS_MAX, type AnyNode, type BoardNode, type DocOp, type FrameNode, type LakarDocument, type Page } from '@lakar/schema';
import { WriteHtmlError, type WriteNode } from './types.js';

export type WriteHtmlTarget =
  | { kind: 'page'; page: Page }
  | { kind: 'container'; parent: BoardNode | FrameNode }
  | { kind: 'replace'; node: AnyNode; parent: BoardNode | FrameNode; index: number };

type Found = { node: AnyNode; parent: BoardNode | FrameNode | null; index: number; page: Page };

function findIn(list: readonly AnyNode[], page: Page, parent: BoardNode | FrameNode | null, id: string): Found | undefined {
  for (let i = 0; i < list.length; i++) {
    const n = list[i]!;
    if (n.id === id) return { node: n, parent, index: i, page };
    if ((n.type === 'board' || n.type === 'frame') && 'children' in n) {
      const hit = findIn(n.children, page, n, id);
      if (hit) return hit;
    }
  }
  return undefined;
}

/** Cari node tersimpan biasa (bukan isi slot instance) beserta parent/index. */
export function findNode(doc: LakarDocument, id: string): Found | undefined {
  for (const page of doc.pages) {
    const hit = findIn(page.children, page, null, id);
    if (hit) return hit;
  }
  return undefined;
}

export type ResolveTargetOptions = { targetId?: string; mode: 'children' | 'replace'; activePageId?: string };

/**
 * Target tulis: dokumen aktif implisit; `targetId` boleh ID dokumen (halaman aktif), halaman, board/frame
 * (children), atau node anak non-board (replace). Isi instance tidak didukung v1.
 */
export function resolveWriteTarget(doc: LakarDocument, opts: ResolveTargetOptions): WriteHtmlTarget {
  const page = doc.pages.find((p) => p.id === opts.activePageId) ?? doc.pages[0]!;
  if (opts.targetId === undefined || opts.targetId === doc.id) {
    if (opts.mode === 'replace') throw new WriteHtmlError('mode replace membutuhkan targetId node yang akan diganti');
    return { kind: 'page', page };
  }
  const byPage = doc.pages.find((p) => p.id === opts.targetId);
  if (byPage) {
    if (opts.mode === 'replace') throw new WriteHtmlError('halaman tidak bisa di-replace; target replace harus node anak');
    return { kind: 'page', page: byPage };
  }
  const hit = findNode(doc, opts.targetId);
  if (!hit) throw new WriteHtmlError(`target ${opts.targetId} tidak ada di dokumen aktif`);
  if (opts.mode === 'children') {
    if (hit.node.type !== 'board' && hit.node.type !== 'frame') {
      throw new WriteHtmlError(`target children ${opts.targetId} bertipe ${hit.node.type}; harus halaman, board, atau frame`);
    }
    return { kind: 'container', parent: hit.node as BoardNode | FrameNode };
  }
  if (hit.node.type === 'board') throw new WriteHtmlError('board tidak bisa di-replace oleh write_html');
  if (!hit.parent) throw new WriteHtmlError('node target tidak punya parent biasa yang bisa ditulis');
  return { kind: 'replace', node: hit.node, parent: hit.parent, index: hit.index };
}

/** Semua node-id clone di forest (pre-order). */
export function cloneIds(roots: readonly WriteNode[]): string[] {
  const out: string[] = [];
  const walk = (n: WriteNode) => {
    if (n.kind === 'clone') out.push(n.sourceId);
    else n.children.forEach(walk);
  };
  roots.forEach(walk);
  return out;
}

export type CreatedShape = { ref: string; write: WriteNode; children: CreatedShape[] };
export type WriteBoardInput = { name?: string; x?: number; y?: number; width?: number | 'hug'; height?: number | 'hug'; screen?: 'landing' | 'app' | 'mobile' };

const takeNode = (n: { children?: unknown } & Record<string, unknown>): Record<string, unknown> => {
  const { children: _children, ...rest } = n;
  return rest;
};

function autoBoardPosition(page: Page): { x: number; y: number } {
  let right = -Infinity;
  let y = 0;
  for (const b of page.children) {
    if (b.type !== 'board') continue;
    const r = b.x + b.width;
    if (r > right) {
      right = r;
      y = b.y;
    }
  }
  return right === -Infinity ? { x: 0, y: 0 } : { x: Math.round(right + 80), y };
}

function rootFixedSize(roots: readonly WriteNode[]): { width?: number; height?: number } {
  if (roots.length !== 1 || roots[0]!.kind !== 'node') return {};
  const n = roots[0]!.node;
  return {
    ...(typeof n.width === 'number' ? { width: n.width } : {}),
    ...(typeof n.height === 'number' ? { height: n.height } : {}),
  };
}

/**
 * Bangun op. Setiap node/clone mendapat ref `w<n>` supaya respons `createdNodes` dapat memetakan input → ID nyata.
 * Urutan children: node normal/commit append dan clone dipindah ke parent tujuan dalam urutan pre-order input.
 */
export function buildWriteHtmlOps(roots: readonly WriteNode[], target: WriteHtmlTarget, boardInput: WriteBoardInput = {}): { ops: DocOp[]; roots: CreatedShape[]; board?: CreatedShape } {
  const ops: DocOp[] = [];
  let seq = 0;
  const nextRef = () => `w${seq++}`;

  const shapeOf = (w: WriteNode): CreatedShape => ({
    ref: nextRef(),
    write: w,
    children: w.kind === 'node' ? w.children.map(shapeOf) : [],
  });
  const shapes = roots.map(shapeOf);

  const emitCloneInitial = (s: CreatedShape, temporaryParent: string | null) => {
    if (s.write.kind !== 'clone') return;
    ops.push({ op: 'duplicate', id: s.write.sourceId, ...(Object.keys(s.write.patch).length ? { patch: s.write.patch } : {}), ref: s.ref });
    // Pada replace, salinan lahir di dalam subtree yang akan dihapus bila sumber ada di sana. Segera keluarkan.
    ops.push({ op: 'move', id: `@${s.ref}`, parentId: temporaryParent });
  };
  const emitNode = (s: CreatedShape, parentId: string) => {
    if (s.write.kind === 'clone') {
      ops.push({ op: 'move', id: `@${s.ref}`, parentId });
      return;
    }
    ops.push({ op: 'add', parentId, node: takeNode(s.write.node), ref: s.ref });
    for (const c of s.write.children.length ? s.children : []) emitNode(c, `@${s.ref}`);
  };

  let contentParent: string;
  let boardShape: CreatedShape | undefined;
  if (target.kind === 'page') {
    const fixed = rootFixedSize(roots);
    const width = boardInput.width ?? fixed.width ?? 1440;
    const widthNum = typeof width === 'number' ? width : 1440;
    const auto = autoBoardPosition(target.page);
    const height = boardInput.height ?? fixed.height ?? 'hug';
    const boardNode = {
      type: 'board',
      name: boardInput.name ?? (roots[0]?.kind === 'node' ? roots[0].node.name.slice(0, 120) : 'HTML'),
      x: boardInput.x ?? auto.x,
      y: boardInput.y ?? auto.y,
      width: widthNum,
      height,
      screen: boardInput.screen ?? (widthNum <= 480 ? 'mobile' : widthNum <= 1024 ? 'app' : 'landing'),
    };
    boardShape = { ref: nextRef(), write: { kind: 'node', node: boardNode as never, children: [], sourcePath: '/board' }, children: shapes };
    ops.push({ op: 'add', parentId: target.page.id, node: boardNode, ref: boardShape.ref });
    contentParent = `@${boardShape.ref}`;
  } else if (target.kind === 'container') {
    contentParent = target.parent.id;
  } else {
    contentParent = target.parent.id;
  }

  if (target.kind === 'replace') {
    // Clone dulu → pindahkan sementara ke parent luar target → baru hapus target (lihat komentar modul).
    const pre = (s: CreatedShape) => {
      if (s.write.kind === 'clone') emitCloneInitial(s, target.parent.id);
      else s.children.forEach(pre);
    };
    shapes.forEach(pre);
    ops.push({ op: 'remove', id: target.node.id });
    for (const s of shapes) emitNode(s, contentParent);
    // Taruh semua root pengganti pada indeks target lama, berurutan.
    shapes.forEach((s, i) => ops.push({ op: 'move', id: `@${s.ref}`, parentId: contentParent, index: target.index + i }));
  } else {
    // Tanpa penghapusan, clone aman diduplikasi saat ditemui lalu langsung dipindah ke tujuannya.
    const emitFresh = (s: CreatedShape, parentId: string) => {
      if (s.write.kind === 'clone') {
        ops.push({ op: 'duplicate', id: s.write.sourceId, ...(Object.keys(s.write.patch).length ? { patch: s.write.patch } : {}), ref: s.ref });
        ops.push({ op: 'move', id: `@${s.ref}`, parentId });
        return;
      }
      ops.push({ op: 'add', parentId, node: takeNode(s.write.node), ref: s.ref });
      for (const c of s.children) emitFresh(c, `@${s.ref}`);
    };
    for (const s of shapes) emitFresh(s, contentParent);
  }

  if (ops.length > OPS_MAX) throw new WriteHtmlError(`HTML menghasilkan ${ops.length} op; maksimum ${OPS_MAX} op per write_html`);
  return { ops, roots: shapes, ...(boardShape ? { board: boardShape } : {}) };
}

export type CreatedNodeTree = { id: string; type: string; name: string; children?: CreatedNodeTree[] };

/** Materialisasi peta refs commit menjadi pohon input→ID untuk respons. */
export function createdTree(shapes: readonly CreatedShape[], refs: Record<string, string>, lookup: (id: string) => { type: string; name: string } | undefined): CreatedNodeTree[] {
  const one = (s: CreatedShape): CreatedNodeTree => {
    const id = refs[s.ref]!;
    const found = lookup(id);
    const fallback = s.write.kind === 'node' ? { type: s.write.node.type, name: s.write.node.name } : { type: 'clone', name: 'Clone' };
    const kids = createdTree(s.children, refs, lookup);
    return { id, type: found?.type ?? fallback.type, name: found?.name ?? fallback.name, ...(kids.length ? { children: kids } : {}) };
  };
  return shapes.map(one);
}
