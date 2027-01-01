// Board dan node yang berubah antara dua dokumen ter-resolve (bahan check dan bounds execute). Murni.
import { customIconNames, type ResolvedBoardNode as BoardNode, type ResolvedChildNode as ChildNode, type ResolvedDocument } from '@lakar/schema';

// Hanya board (v20: node bebas di halaman tidak diperiksa check per-board).
const boardsOf = (doc: ResolvedDocument): BoardNode[] => doc.pages.flatMap((p) => p.children.filter((c): c is BoardNode => c.type === 'board'));

type Root = ResolvedDocument['pages'][number]['children'][number];
const rootsOf = (doc: ResolvedDocument): Root[] => doc.pages.flatMap((p) => p.children);

/** Isi akar untuk pembandingan: node-nya dan gambar ikon dokumen yang dipakainya (v25; ganti SVG mengubah tampilan). */
function contentOf(doc: ResolvedDocument): (root: Root) => string {
  const icons = doc.icons;
  return (root) => JSON.stringify(icons ? [root, customIconNames(root).map((n) => icons[n])] : [root, []]);
}

/**
 * Akar halaman tersentuh (board atau node bebas v20): ada di `after` tetapi tidak di `before`, atau JSON-nya
 * (sudah ter-resolve, jadi perubahan token ikut terdeteksi) berbeda. Dipakai invalidasi render/ikon daemon.
 */
export function touchedRoots(before: ResolvedDocument, after: ResolvedDocument): string[] {
  const was = contentOf(before);
  const now = contentOf(after);
  const old = new Map(rootsOf(before).map((b) => [b.id, was(b)]));
  return rootsOf(after)
    .filter((b) => old.get(b.id) !== now(b))
    .map((b) => b.id);
}

/**
 * Board tersentuh: ada di `after` tetapi tidak di `before`, atau JSON-nya (sudah ter-resolve, jadi
 * perubahan token ikut terdeteksi) berbeda. Urutan dokumen `after`.
 */
export function touchedBoards(before: ResolvedDocument, after: ResolvedDocument): string[] {
  const was = contentOf(before);
  const now = contentOf(after);
  const old = new Map(boardsOf(before).map((b) => [b.id, was(b)]));
  return boardsOf(after)
    .filter((b) => old.get(b.id) !== now(b))
    .map((b) => b.id);
}

type Info = { props: string; parent: string; index: number };

function index(roots: readonly Root[]): Map<string, Info> {
  const out = new Map<string, Info>();
  const walk = (parentId: string, children: readonly ChildNode[]) => {
    children.forEach((c, i) => {
      const { children: _c, ...props } = c as ChildNode & { children?: unknown };
      out.set(c.id, { props: JSON.stringify(props), parent: parentId, index: i });
      if (c.type === 'frame') walk(c.id, c.children);
    });
  };
  for (const r of roots) if ('children' in r) walk(r.id, r.children);
  return out;
}

/**
 * Node turunan di akar halaman `rootIds` (board atau node bebas v20; dokumen `after`) yang baru, atau yang
 * properti, parent, atau indeksnya berubah. Urutan dokumen. Akarnya sendiri tidak dilaporkan — ia sudah ada di
 * daftar rootIds pemanggil.
 */
export function changedNodeIds(before: ResolvedDocument, after: ResolvedDocument, rootIds: readonly string[]): string[] {
  const want = new Set(rootIds);
  const old = index(rootsOf(before));
  const now = index(rootsOf(after).filter((r) => want.has(r.id)));
  const out: string[] = [];
  for (const [id, info] of now) {
    const prev = old.get(id);
    if (!prev || prev.props !== info.props || prev.parent !== info.parent || prev.index !== info.index) out.push(id);
  }
  return out;
}
