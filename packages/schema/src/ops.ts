// Bentuk op JSON route ops viewer (AD-7) dan op invers (AD-8). Hanya tipe + batas; validasi isi node/patch/token
// dilakukan `Transaction` di @lakar/core, sama dengan API `execute`. Tanpa IO.

/** Batas jumlah op per permintaan `POST /viewer/docs/:slug/ops`. */
export const OPS_MAX = 1000;

/** Lingkup reset override (spec-override-engine fase 1). */
export const RESET_OVERRIDE_SCOPES = Object.freeze(['self', 'subtree', 'owner'] as const);
export type ResetOverrideScope = (typeof RESET_OVERRIDE_SCOPES)[number];

/** Pola nama ref lokal (`ref` pada add/duplicate, dipakai op berikutnya sebagai `"@<ref>"`). */
export const OP_REF_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;

type Props = Record<string, unknown>;

/**
 * Satu op dokumen. `id`/`parentId` = ID 8 karakter, atau `"@<ref>"` untuk node yang dibuat op sebelumnya di
 * permintaan yang sama. `parentId: null` = halaman pertama (add/insert) atau halaman board itu sendiri (move).
 * `insert` menyisipkan node tersimpan utuh (dengan `id` dan `children`) beserta ID aslinya; dipakai invers `remove`.
 * Komponen (AD-12): `id` pada `update`/`resetOverride` boleh alamat komposit `<instanceId>/<idNodeMaster>…` (menjadi
 * override instance terluar); `parentId` `<instanceId>/<idFrameSlot>` pada `add`/`move`/`insert` = isi slot instance.
 * `"@<ref>/…"` = alamat komposit di dalam node yang dibuat op sebelumnya.
 */
export type DocOp =
  | { op: 'add'; parentId: string | null; node: Props; ref?: string }
  | { op: 'update'; id: string; patch: Props }
  | { op: 'replace'; id: string; node: Props }
  | { op: 'move'; id: string; parentId: string | null; index?: number }
  | { op: 'duplicate'; id: string; patch?: Props; ref?: string }
  | { op: 'remove'; id: string }
  | { op: 'insert'; parentId: string | null; node: Props; index?: number }
  | { op: 'setTokens'; tokens: Record<string, unknown> }
  | { op: 'setTokenModes'; modes: string[] | null }
  /** Ganti seluruh daftar flow prototipe (v13); `null` menghapus kunci `flows`. */
  | { op: 'setFlows'; flows: Props[] | null }
  /** Ganti daftar interaksi satu node/board (v18); `null` menghapus kunci `interactions`. */
  | { op: 'setInteractions'; id: string; interactions: Props[] | null }
  /** Ganti nama token beserta semua ref `{$token}` (epic token-tema story 2); inversnya rename balik. */
  | { op: 'renameToken'; from: string; to: string }
  /** Patch tabel keyframes dokumen (v17): definisi mengganti/menambah, `null` menghapus. */
  | { op: 'setKeyframes'; keyframes: Record<string, unknown> }
  /** Tambah/ganti ikon dokumen (null = hapus; ikon yang masih dipakai ditolak CONFLICT). Inversnya `setIcons`. */
  | { op: 'setIcons'; icons: Record<string, unknown> }
  /** Tambah/ganti font dokumen (v26; null = hapus, teks yang memakainya kembali ke font terdaftar). Inversnya `setFonts`. */
  | { op: 'setFonts'; fonts: Record<string, unknown> }
  /** Ganti nama keyframes beserta semua `keyframesRef` (v17); inversnya rename balik. */
  | { op: 'renameKeyframe'; from: string; to: string }
  /** Jadikan node master (`component` = `{props, slots}`) atau lepas status master (`null`, instance di-detach). */
  | { op: 'setComponent'; id: string; component: Props | null }
  /** Hapus override pada alamat; tanpa `props` = seluruh entri. `scope` opsional: self (lama), subtree, owner. */
  | { op: 'resetOverride'; id: string; props?: string[]; scope?: ResetOverrideScope }
  /** Ganti instance dengan node biasa ber-ID baru (props, override, slot diterapkan); `ref` → ID akar baru. */
  | { op: 'detach'; id: string; ref?: string }
  /** Ganti seluruh daftar komentar dokumen (tiap entri = `CommentThread`); `null` menghapus field `comments`. */
  | { op: 'setComments'; comments: Props[] | null }
  /**
   * Sisipkan halaman tersimpan utuh (`{id, name, children}`) pada `index` (default akhir). ID halaman dan
   * semua ID node di dalamnya harus belum dipakai (payload membawa ID — replay deterministik tanpa seed).
   */
  | { op: 'insertPage'; page: Props; index?: number }
  /** Hapus halaman `id` beserta seluruh board-nya; halaman terakhir tidak boleh dihapus. Invers `insertPage`. */
  | { op: 'removePage'; id: string }
  /** Ganti nama halaman `id` menjadi `name` (1–100 karakter). Inversnya renamePage ke nama lama. */
  | { op: 'renamePage'; id: string; name: string }
  /** Warna latar kanvas halaman `id` (hex #RRGGBB/#RRGGBBAA; `null` = latar bawaan). Inversnya nilai lama. */
  | { op: 'setPageBackground'; id: string; background: string | null }
  /** Pindahkan halaman `id` ke posisi `index` di daftar `pages` (0..n-1). Inversnya movePage ke indeks lama. */
  | { op: 'movePage'; id: string; index: number }
  /** Tambah prototype kode (v21) utuh; payload membawa ID yang belum dipakai (replay deterministik tanpa seed). */
  | { op: 'addCodePrototype'; prototype: Props }
  /** Patch prototype kode `id` (`name`, `x`, `y`, `width`, `height`, `html`, `sourceId`; `sourceId: null` menghapus). */
  | { op: 'updateCodePrototype'; id: string; patch: Props }
  /** Hapus prototype kode `id`. Inversnya `addCodePrototype`. */
  | { op: 'removeCodePrototype'; id: string };

export type DocOpKind = DocOp['op'];
