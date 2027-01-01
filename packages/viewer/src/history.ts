// Logika murni tab History: pengelompokan per hari (Today, Yesterday, tanggal lokal), ketersediaan
// pratinjau/Compare/Restore dari snapshot, pasangan rev Compare, dan board yang berubah antara dua versi
// (per board, bukan diff per node). Tanpa impor relatif supaya bisa dites langsung di Node.

const dayKey = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;

/** Label grup hari: Today, Yesterday, atau tanggal lokal; `at` tidak valid → "Unknown date". */
export function dayLabel(at: string, now = new Date()): string {
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return 'Unknown date';
  if (dayKey(d) === dayKey(now)) return 'Today';
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  if (dayKey(d) === dayKey(y)) return 'Yesterday';
  return d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}) });
}

/** Entri (urut rev turun) dikelompokkan per hari berurutan; urutan entri dipertahankan. */
export function groupByDay<E extends { at: string }>(entries: readonly E[], now = new Date()): { label: string; entries: E[] }[] {
  const out: { label: string; entries: E[] }[] = [];
  for (const e of entries) {
    const label = dayLabel(e.at, now);
    const last = out.at(-1);
    if (last && last.label === label) last.entries.push(e);
    else out.push({ label, entries: [e] });
  }
  return out;
}

/** Bentuk minimum entri riwayat yang dipakai di sini (lihat `HistoryEntry` di api.ts). */
export type RevEntry = { rev: number; at: string; description: string; snapshot?: boolean };

/** Tooltip tombol nonaktif untuk entri tanpa snapshot. */
export const NO_SNAPSHOT = 'No snapshot for this version';

/**
 * Isi versi `entry` bisa dibaca: ada snapshot, atau entri ini rev terkini (dokumen kini = versi itu).
 * Dipakai untuk pratinjau dan Compare (sisi After).
 */
export const hasVersion = (entry: RevEntry, latestRev: number): boolean => entry.snapshot === true || entry.rev === latestRev;

/** Restore hanya untuk versi lama yang punya snapshot (memulihkan rev terkini tidak berarti apa-apa). */
export const canRestore = (entry: RevEntry, latestRev: number): boolean => entry.snapshot === true && entry.rev !== latestRev;

/**
 * Pasangan rev Compare untuk `entry` dalam `entries` (urut rev turun): After = rev entri, Before = entri tepat
 * sebelumnya bila versinya terbaca; tidak ada entri sebelumnya / tanpa snapshot → `before` undefined.
 */
export function comparePair(entries: readonly RevEntry[], entry: RevEntry, latestRev: number): { before?: number; after: number } {
  const older = entries.filter((e) => e.rev < entry.rev).sort((a, b) => b.rev - a.rev)[0];
  return older && hasVersion(older, latestRev) ? { before: older.rev, after: entry.rev } : { after: entry.rev };
}

/**
 * Jeda diam yang menutup satu checkpoint autosave (paritas Figma): perubahan di antara dua jeda digabung menjadi satu
 * versi di riwayat. Sama dengan `AUTOSAVE_IDLE_MS` daemon (store.ts), yang mem-pin snapshot checkpoint ini.
 */
export const AUTOSAVE_IDLE_MS = 30 * 60_000;

/** Satu baris version history: versi terkini, versi bernama (judul + deskripsi), atau checkpoint autosave. */
export type VersionItem<E> = {
  kind: 'current' | 'named' | 'autosave';
  /** Revisi yang diwakili (terbaru di kelompoknya): dipratinjau, dibandingkan, dan dipulihkan. */
  entry: E;
  /** Revisi yang digabung ke versi ini (termasuk `entry`), terbaru dulu. */
  revs: E[];
};

/**
 * Susun version history dari entri revisi (urut bebas): hanya versi terkini, versi bernama, dan checkpoint autosave
 * (revisi terakhir sebelum jeda diam ≥ `idleMs`) yang tampil; revisi lain digabung ke versi di atasnya.
 */
export function versionItems<E extends RevEntry & { label?: string }>(entries: readonly E[], idleMs = AUTOSAVE_IDLE_MS, now = Date.now()): VersionItem<E>[] {
  const desc = [...entries].sort((a, b) => b.rev - a.rev);
  const time = (e: E) => new Date(e.at).getTime();
  const out: VersionItem<E>[] = [];
  for (const [i, e] of desc.entries()) {
    // Jeda sampai revisi berikutnya (lebih baru); revisi terbaru dibandingkan dengan sekarang.
    const newer = desc[i - 1];
    const checkpoint = (newer ? time(newer) : now) - time(e) >= idleMs;
    const kind = i === 0 ? 'current' : e.label !== undefined ? 'named' : checkpoint ? 'autosave' : undefined;
    if (kind) out.push({ kind, entry: e, revs: [e] });
    else out.at(-1)?.revs.push(e);
  }
  return out;
}

/** Teks banner pratinjau: `Previewing 14:29 · Tightened headline tracking`. */
export function previewLabel(entry: RevEntry, time: (at: string) => string): string {
  const t = time(entry.at);
  return `Previewing ${t ? `${t} · ` : `r${entry.rev} · `}${entry.description}`;
}

type BoardLike = { id: string; name: string };
type DocLike = { pages: readonly { children: readonly BoardLike[] }[] };
export type BoardChange = { id: string; name: string; change: 'added' | 'removed' | 'changed' };

const boardsOf = (doc: DocLike | undefined) => new Map((doc?.pages ?? []).flatMap((p) => p.children.map((b) => [b.id, b] as const)));

/**
 * Board yang berbeda antara `before` dan `after` (dibandingkan utuh per board, urutan dokumen After lalu
 * board yang dihapus). `before` undefined → semua board After dianggap baru.
 */
export function changedBoards(before: DocLike | undefined, after: DocLike): BoardChange[] {
  const a = boardsOf(after);
  const b = boardsOf(before);
  const out: BoardChange[] = [];
  for (const [id, board] of a) {
    const prev = b.get(id);
    if (!prev) out.push({ id, name: board.name, change: 'added' });
    else if (JSON.stringify(prev) !== JSON.stringify(board)) out.push({ id, name: board.name, change: 'changed' });
  }
  for (const [id, board] of b) if (!a.has(id)) out.push({ id, name: board.name, change: 'removed' });
  return out;
}

// ---------------------------------------------------------------------------
// Compare with current (spec-design-batch item 3, desain ui-polish-batch.pen kT7CL + L9M0S6): diff per node antara
// versi `n` dan dokumen kini. Per id node: added = ada sekarang, tidak di n · removed = ada di n, tidak sekarang ·
// changed = ada di keduanya dengan properti berbeda (geser posisi saja juga dihitung changed). Anak tidak ikut
// dibandingkan sebagai properti induk (anak baru tidak membuat induknya "changed").
// ---------------------------------------------------------------------------

/** Properti yang tidak tampil di render: perubahan hanya di sini → "No visible difference". */
export const NON_VISUAL_PROPS: ReadonlySet<string> = new Set(['name', 'locked']);

export type NodeChange = { id: string; name: string; type: string; change: 'added' | 'removed' | 'changed'; detail: string; visual: boolean };
export type ChangeCounts = { added: number; changed: number; removed: number };
export type BoardDiff = { id: string; name: string; change: 'added' | 'removed' | 'changed' | 'unchanged'; nodes: NodeChange[]; counts: ChangeCounts };
export type DocDiff = {
  /** Board berubah dulu (urutan dokumen kini, lalu yang dihapus), lalu yang tidak berubah. */
  boards: BoardDiff[];
  counts: ChangeCounts;
  /** Ada perubahan, tetapi tidak satu pun yang tampil di render (name, locked). */
  invisibleOnly: boolean;
  /** Tidak ada perubahan sama sekali (Restore nonaktif: "Already current"). */
  identical: boolean;
};

type AnyNode = { id: string; name?: string; type?: string; children?: readonly AnyNode[] } & Record<string, unknown>;
type AnyDoc = { pages: readonly { children: readonly AnyNode[] }[] };

/** Semua node board (termasuk board) → id → node. */
function nodesOf(board: AnyNode): Map<string, AnyNode> {
  const out = new Map<string, AnyNode>();
  const walk = (n: AnyNode) => {
    out.set(n.id, n);
    for (const c of n.children ?? []) walk(c);
  };
  walk(board);
  return out;
}

const fmtValue = (v: unknown): string => {
  if (typeof v === 'number') return String(Math.round(v * 100) / 100).replace('-', '−');
  if (typeof v === 'string') return v.length > 24 ? `${v.slice(0, 23)}…` : v;
  return JSON.stringify(v)?.slice(0, 24) ?? 'none';
};

/** Kunci properti berbeda (tanpa `children` dan `id`). */
function diffKeys(a: AnyNode, b: AnyNode): string[] {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  keys.delete('children');
  keys.delete('id');
  return [...keys].filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k])).sort();
}

/** Keterangan perubahan satu node: satu properti skalar → `letterSpacing −0.2 → −0.5`, teks → isi baru dalam kutip. */
function changeDetail(a: AnyNode, b: AnyNode, keys: readonly string[]): string {
  if (keys.length === 1) {
    const k = keys[0]!;
    if ((k === 'text' || k === 'content') && typeof b[k] === 'string') return `"${fmtValue(b[k])}"`;
    const av = a[k];
    const bv = b[k];
    if (av === undefined) return `${k} added`;
    if (bv === undefined) return `${k} removed`;
    if (typeof av !== 'object' && typeof bv !== 'object') return `${k} ${fmtValue(av)} → ${fmtValue(bv)}`;
    return `${k} changed`;
  }
  return keys.length <= 3 ? keys.join(', ') : `${keys.slice(0, 3).join(', ')} +${keys.length - 3} more`;
}

const zero = (): ChangeCounts => ({ added: 0, changed: 0, removed: 0 });
const bump = (c: ChangeCounts, change: NodeChange['change']) => {
  c[change]++;
};

/** Diff versi `before` (rev n) terhadap `after` (dokumen kini), per board lalu per node. */
export function compareDocs(before: AnyDoc, after: AnyDoc): DocDiff {
  const boards = (doc: AnyDoc) => new Map(doc.pages.flatMap((p) => p.children.map((b) => [b.id, b] as const)));
  const was = boards(before);
  const now = boards(after);
  const changed: BoardDiff[] = [];
  const same: BoardDiff[] = [];
  const counts = zero();
  let visible = false;
  const nodeOf = (n: AnyNode, change: NodeChange['change'], detail: string, visual: boolean): NodeChange => ({
    id: n.id,
    name: n.name ?? n.id,
    type: n.type ?? 'node',
    change,
    detail,
    visual,
  });
  const ids = [...now.keys(), ...[...was.keys()].filter((id) => !now.has(id))];
  for (const id of ids) {
    const a = was.get(id);
    const b = now.get(id);
    const board = (b ?? a)!;
    const nodes: NodeChange[] = [];
    const bc = zero();
    if (!a || !b) {
      // Board baru/terhapus: semua node di dalamnya ikut dihitung.
      const change = !a ? 'added' : 'removed';
      for (const n of nodesOf(board).values()) {
        nodes.push(nodeOf(n, change, n.id === board.id ? (change === 'added' ? 'Created after this version' : 'Deleted since this version') : `${change === 'added' ? 'new' : 'removed'} ${n.type ?? 'node'}`, true));
        bump(bc, change);
      }
      visible = true;
      changed.push({ id, name: board.name ?? id, change, nodes, counts: bc });
    } else {
      const na = nodesOf(a);
      const nb = nodesOf(b);
      for (const [nid, n] of nb) {
        const prev = na.get(nid);
        if (!prev) {
          nodes.push(nodeOf(n, 'added', `new ${n.type ?? 'node'}`, true));
          bump(bc, 'added');
          visible = true;
          continue;
        }
        const keys = diffKeys(prev, n);
        if (!keys.length) continue;
        const visual = keys.some((k) => !NON_VISUAL_PROPS.has(k));
        visible ||= visual;
        nodes.push(nodeOf(n, 'changed', changeDetail(prev, n, keys), visual));
        bump(bc, 'changed');
      }
      for (const [nid, n] of na) {
        if (nb.has(nid)) continue;
        nodes.push(nodeOf(n, 'removed', `${n.type ?? 'node'} removed`, true));
        bump(bc, 'removed');
        visible = true;
      }
      (nodes.length ? changed : same).push({ id, name: b.name ?? id, change: nodes.length ? 'changed' : 'unchanged', nodes, counts: bc });
    }
    counts.added += bc.added;
    counts.changed += bc.changed;
    counts.removed += bc.removed;
  }
  const total = counts.added + counts.changed + counts.removed;
  return { boards: [...changed, ...same], counts, invisibleOnly: total > 0 && !visible, identical: total === 0 };
}

/** Ringkasan strip: `across 2 boards` (hanya board berubah). */
export const acrossBoards = (diff: DocDiff): string => {
  const n = diff.boards.filter((b) => b.change !== 'unchanged').length;
  return `across ${n} ${n === 1 ? 'board' : 'boards'}`;
};

/** Bentuk minimum entri untuk keterangan file (lihat `HistoryEntry` di api.ts). */
export type MetaEntry = { at: string; client?: string; agent?: string };

/**
 * Keterangan di bawah nama file (desain "File Header"): belum ada revisi → `Opened 10s ago · no changes yet`;
 * satu revisi dari aplikasi (New file) → `Created just now · 1 board`; selain itu `Updated just now by Claude Code`.
 * `label` = nama harness dari agent/client (`You` untuk aplikasi), `ago` = waktu relatif.
 */
export function fileMeta(
  history: { count: number; top?: MetaEntry } | undefined,
  boardCount: number,
  openedAt: number,
  ago: (t: string | number) => string,
  label: (client: string | undefined) => string,
): string {
  if (!history) return `Opened ${ago(openedAt)}`;
  const { count, top } = history;
  if (count === 0 || !top) return `Opened ${ago(openedAt)} · no changes yet`;
  const author = top.agent ?? top.client;
  const who = author ? label(author) : 'an agent';
  if (count === 1 && who === 'You') return `Created ${ago(top.at)} · ${boardCount} ${boardCount === 1 ? 'board' : 'boards'}`;
  return `Updated ${ago(top.at)} by ${who === 'You' ? 'you' : who}`;
}
