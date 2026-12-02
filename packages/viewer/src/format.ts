// Format tampilan: waktu relatif, nilai properti (token apa adanya), dan indeks pohon dokumen.
import type { LakarDocument } from '@lakar/schema';

export function relativeTime(iso: string | number, now = Date.now()): string {
  const t = typeof iso === 'number' ? iso : Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 10) return 'just now';
  if (s < 60) return `${s}s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  if (d < 30) return `${d} day${d === 1 ? '' : 's'} ago`;
  return new Date(t).toLocaleDateString();
}

export type TreeNode = { id: string; name: string; type: string; children?: TreeNode[] };
export type NodeInfo = { id: string; name: string; type: string; boardId: string; pageIndex: number; path: string[]; parentId: string | undefined };

/** Item level atas pohon Layers: node, atau baris section virtual pembungkus board (spec-layer-type-icons). */
export type TopLevel = { kind: 'node'; node: TreeNode } | { kind: 'section'; name: string; boards: TreeNode[] };

/** Kunci state lipat baris section; berprefiks agar tak bertabrakan dengan id node (8 karakter alnum). */
export const sectionKey = (name: string): string => `section:${name}`;

/**
 * Grupkan anak halaman untuk pohon Layers: board ber-`section` masuk baris section bernama pada posisi
 * kemunculan pertama di dokumen; board tanpa section (dan non-board defensif) tetap top-level. Murni —
 * `board.section` hanyalah label (v11), pengelompokan tidak mengubah model.
 */
export function groupTopLevel(nodes: readonly TreeNode[]): TopLevel[] {
  const out: TopLevel[] = [];
  const secs = new Map<string, Extract<TopLevel, { kind: 'section' }>>();
  for (const n of nodes) {
    const s = n.type === 'board' ? (n as { section?: unknown }).section : undefined;
    if (typeof s === 'string' && s) {
      let g = secs.get(s);
      if (!g) {
        g = { kind: 'section', name: s, boards: [] };
        secs.set(s, g);
        out.push(g);
      }
      g.boards.push(n);
    } else {
      out.push({ kind: 'node', node: n });
    }
  }
  return out;
}

/** id → info (board pemilik, halaman, jalur nama) untuk seluruh dokumen. */
export function indexDocument(doc: LakarDocument): Map<string, NodeInfo> {
  const out = new Map<string, NodeInfo>();
  doc.pages.forEach((page, pageIndex) => {
    for (const board of page.children as unknown as TreeNode[]) {
      const walk = (n: TreeNode, path: string[], parentId: string | undefined) => {
        const p = [...path, n.name];
        out.set(n.id, { id: n.id, name: n.name, type: n.type, boardId: board.id, pageIndex, path: p, parentId });
        for (const c of n.children ?? []) walk(c, p, n.id);
      };
      walk(board, [], undefined);
    }
  });
  return out;
}
