// Validasi struktural breakpoint board (v19, spec-breakpoints): hubungan lintas board yang tidak bisa
// dinyatakan skema per-node. Murni dan tanpa IO; dipakai superRefine dokumen tersimpan.

export type BreakpointStructureIssue = { path: (string | number)[]; message: string };

/** Anak halaman (v20: board atau node bebas); hanya `type:'board'` yang ikut aturan breakpoint. */
type BoardLike = {
  id: string;
  type?: string;
  width?: unknown;
  children?: readonly unknown[];
  breakpoint?: { baseId: string } | undefined;
};

/** Jumlah maksimum breakpoint per base pada satu halaman (pengaman cascade dan canvas). */
export const BREAKPOINTS_PER_BASE_MAX = 8;

/** Dokumen punya minimal satu breakpoint board? */
export function hasBreakpoints(doc: { pages: readonly { children: readonly BoardLike[] }[] }): boolean {
  return doc.pages.some((p) => p.children.some((b) => b.type === 'board' && b.breakpoint !== undefined));
}

/**
 * Invariant v19: base berada di halaman yang sama dan bukan breakpoint; isi breakpoint tidak disimpan;
 * width unik per base; jumlah breakpoint per base dibatasi. Override yang menunjuk layer hilang sengaja
 * tidak dijadikan error struktural — ia basi, diabaikan saat ekspansi, dan dilaporkan sebagai diagnostik.
 */
export function breakpointIssues(doc: { pages: readonly { children: readonly BoardLike[] }[] }): BreakpointStructureIssue[] {
  const out: BreakpointStructureIssue[] = [];
  doc.pages.forEach((page, pi) => {
    const boards = page.children;
    const byId = new Map(boards.map((b) => [b.id, b] as const));
    const perBase = new Map<string, BoardLike[]>();
    for (const b of boards) {
      if (b.type !== 'board' || !b.breakpoint) continue;
      (perBase.get(b.breakpoint.baseId) ?? perBase.set(b.breakpoint.baseId, []).get(b.breakpoint.baseId)!).push(b);
    }
    boards.forEach((b, bi) => {
      const bp = b.type === 'board' ? b.breakpoint : undefined;
      if (!bp) return;
      const at = (key: string) => ['pages', pi, 'children', bi, 'breakpoint', key];
      const base = byId.get(bp.baseId);
      if (!base || base.type !== 'board') {
        out.push({ path: at('baseId'), message: `base board ${bp.baseId} tidak ada di halaman yang sama` });
      } else if (base.breakpoint) {
        out.push({ path: at('baseId'), message: `base breakpoint harus board biasa, bukan breakpoint ${bp.baseId}` });
      }
      if ((b.children?.length ?? 0) > 0) {
        out.push({ path: ['pages', pi, 'children', bi, 'children'], message: 'children breakpoint board harus kosong; isi digambar live dari base board' });
      }
      for (const key of Object.keys((b.breakpoint as { overrides?: Record<string, unknown> }).overrides ?? {})) {
        if (key === bp.baseId) {
          out.push({ path: [...at('overrides'), key], message: 'override root board tidak didukung; ubah properti visual board breakpoint langsung' });
        }
      }
    });
    for (const [baseId, list] of perBase) {
      if (list.length > BREAKPOINTS_PER_BASE_MAX) {
        out.push({ path: ['pages', pi, 'children'], message: `base ${baseId} punya ${list.length} breakpoint; maksimum ${BREAKPOINTS_PER_BASE_MAX}` });
      }
      const widths = new Map<unknown, string>();
      for (const b of list) {
        const first = widths.get(b.width);
        if (first) out.push({ path: ['pages', pi, 'children', boards.indexOf(b), 'width'], message: `breakpoint ${b.id} dan ${first} sama-sama width ${b.width} untuk base ${baseId}` });
        else widths.set(b.width, b.id);
      }
    }
  });
  return out;
}
