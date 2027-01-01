// Layer manual (aplikasi 4): kode snippet `execute` untuk sisip/hapus layer dari viewer. Fungsi murni: nilai
// selalu lewat JSON.stringify (nama board/ikon dari dokumen tidak pernah disisipkan mentah ke kode).
// Deskripsi execute selalu 3–8 kata (aturan daemon), mis. "Insert rectangle into Desktop board".

export type InsertKind = 'frame' | 'rect' | 'ellipse' | 'text' | 'image' | 'icon';

/** Preset perangkat untuk board baru (spec-viewer-device-presets): nama/ukuran/screen menggantikan default 400×300 'Frame'. */
export type BoardPreset = { name: string; width: number; height: number; screen: 'landing' | 'app' | 'mobile' };

/** Urutan tool/menu sisip dengan label UI dan shortcut. */
export const INSERT_KINDS: readonly { kind: InsertKind; label: string; key: string }[] = [
  { kind: 'frame', label: 'Frame', key: 'F' },
  { kind: 'rect', label: 'Rectangle', key: 'R' },
  { kind: 'ellipse', label: 'Ellipse', key: 'O' },
  { kind: 'text', label: 'Text', key: 'T' },
  { kind: 'image', label: 'Image', key: 'Shift+Ctrl+K' },
  { kind: 'icon', label: 'Icon', key: 'I' },
];

/** Board baru dari tool Frame di area kanvas kosong. */
export const NEW_BOARD = { width: 400, height: 300 } as const;
/** Sisipan dari menu "+": kiri atas board + 40px. */
export const MENU_OFFSET = 40;
/** Lebar maksimum node gambar (rasio dijaga). */
export const IMAGE_MAX_WIDTH = 400;
/** Batas unggahan gambar (sama dengan `ASSET_UPLOAD_MAX` daemon). */
export const IMAGE_MAX_BYTES = 20 * 1024 * 1024;
export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const;

/** Data tambahan per tipe: gambar terunggah dan ikon terpilih. */
/** `textColor`: warna teks otomatis kontras terhadap latar titik sisip (alat Text). */
export type InsertExtra = { image?: { assetId: string; width: number; height: number }; icon?: { lib: string; icon: string }; textColor?: string };

const SHAPE_FILL = [{ type: 'solid', color: '#D9D9D9' }];

/** Ukuran node gambar: lebar ≤ 400, rasio dijaga (1200×800 → 400×267). */
export function imageBox(width: number, height: number): { width: number; height: number } {
  const w = Math.max(1, Math.min(IMAGE_MAX_WIDTH, Math.round(width)));
  return { width: w, height: Math.max(1, Math.round((height * w) / Math.max(1, width))) };
}

/** Properti node default per tipe (tanpa posisi). Image/Icon butuh `extra`. */
export function nodeProps(kind: InsertKind, extra: InsertExtra = {}): Record<string, unknown> {
  switch (kind) {
    case 'frame':
      return { type: 'frame', name: 'Frame', layout: 'none', width: 200, height: 200 };
    case 'rect':
      return { type: 'rect', name: 'Rectangle', width: 200, height: 120, fills: SHAPE_FILL };
    case 'ellipse':
      return { type: 'ellipse', name: 'Ellipse', width: 120, height: 120, fills: SHAPE_FILL };
    case 'text':
      return { type: 'text', name: 'Text', content: 'Text', family: 'Inter', size: 16, color: extra.textColor ?? '#111111' };
    case 'image': {
      if (!extra.image) throw new Error('image butuh assetId');
      return { type: 'rect', name: 'Image', ...imageBox(extra.image.width, extra.image.height), fills: [{ type: 'image', assetId: extra.image.assetId, fit: 'cover' }] };
    }
    case 'icon': {
      const { lib, icon } = extra.icon ?? { lib: 'lucide', icon: 'star' };
      return { type: 'icon', name: `Icon / ${lib} / ${icon}`, lib, icon, size: 24 };
    }
  }
}

const KIND_WORD: Record<InsertKind, string> = { frame: 'frame', rect: 'rectangle', ellipse: 'ellipse', text: 'text', image: 'image', icon: 'icon' };

/** Kata-kata nama (maks `max`), tanpa karakter kontrol; kosong → []. */
function nameWords(name: string, max: number): string[] {
  return name
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, max);
}

const sentence = (...parts: (string | string[])[]) => parts.flat().join(' ');

const r = (n: number) => Math.round(n);

/**
 * Tipe yang ukurannya bisa dibentuk dengan drag tool sisip; Image/Icon memakai ukuran default. Text (Figma): klik =
 * lebar otomatis, drag = kotak berlebar tetap (teks membungkus, tinggi hug) — hanya lebar drag yang dipakai.
 */
export const SIZED_INSERT_KINDS: ReadonlySet<InsertKind> = new Set<InsertKind>(['frame', 'rect', 'ellipse', 'text']);

/** Ukuran hasil drag tool sisip (px, dibulatkan, minimal 1). */
export type InsertSize = { width: number; height: number };
const sized = (size: InsertSize, kind?: InsertKind) =>
  kind === 'text' ? { width: Math.max(1, r(size.width)) } : { width: Math.max(1, r(size.width)), height: Math.max(1, r(size.height)) };

/** Sisip node `kind` ke board `board` di (x, y) koordinat board; `size` (drag) menggantikan ukuran default. */
export function insertIntoBoard(kind: InsertKind, board: { id: string; name: string }, x: number, y: number, extra: InsertExtra = {}, size?: InsertSize, name?: string): { code: string; description: string } {
  const node = { ...nodeProps(kind, extra), ...(name ? { name } : {}), ...(size && SIZED_INSERT_KINDS.has(kind) ? sized(size, kind) : {}), position: 'absolute', x: r(x), y: r(y) };
  const words = nameWords(board.name, 4);
  return {
    code: `add(${JSON.stringify(board.id)}, ${JSON.stringify(node)});`,
    description: sentence('Insert', KIND_WORD[kind], 'into', words, 'board'),
  };
}

/**
 * Node bebas (v20, paritas Figma): shape/teks/gambar/ikon langsung di kanvas pada (x, y) koordinat halaman `pageId`
 * (tanpa itu halaman pertama), di luar board mana pun. `size` = ukuran hasil drag (hanya `SIZED_INSERT_KINDS`).
 */
export function insertFreeAt(kind: InsertKind, x: number, y: number, pageId?: string, extra: InsertExtra = {}, size?: InsertSize, name?: string): { code: string; description: string } {
  const node = { ...nodeProps(kind, extra), ...(name ? { name } : {}), ...(size && SIZED_INSERT_KINDS.has(kind) ? sized(size, kind) : {}), position: 'absolute', x: r(x), y: r(y) };
  return {
    code: `add(${pageId ? JSON.stringify(pageId) : 'null'}, ${JSON.stringify(node)});`,
    description: sentence('Insert', KIND_WORD[kind], 'on canvas'),
  };
}

/** Kontainer tujuan gambar yang di-paste/di-drop: ukuran untuk menengahkan; `flow` = auto layout (gambar ikut aliran). */
export type ImageParent = { id: string; name: string; w: number; h: number; flow: boolean };

/**
 * Gambar raster dari clipboard/drop file (paritas Figma) ke kontainer `parent`. `at` = titik koordinat parent yang
 * menjadi pusat gambar (titik drop / pusat viewport); tanpa itu gambar di tengah parent. Auto layout: tanpa posisi.
 */
export function insertImageInto(parent: ImageParent, image: { assetId: string; width: number; height: number }, at?: { x: number; y: number }, fileName?: string): { code: string; description: string } {
  const props = nodeProps('image', { image });
  const box = imageBox(image.width, image.height);
  const base = fileName?.replace(/\.[a-z0-9]+$/i, '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  const name = base && !/^image$/i.test(base) ? base.slice(0, 80) : 'Image';
  const c = at ?? { x: parent.w / 2, y: parent.h / 2 };
  const node = parent.flow ? { ...props, name } : { ...props, name, position: 'absolute', x: r(c.x - box.width / 2), y: r(c.y - box.height / 2) };
  return { code: `add(${JSON.stringify(parent.id)}, ${JSON.stringify(node)});`, description: sentence('Paste image into', nameWords(parent.name, 4)) };
}

const boardNode = (x: string, y: string, preset?: BoardPreset, size?: InsertSize, name?: string) => {
  const p = preset ?? { name: name ?? 'Frame', ...(size ? sized(size) : NEW_BOARD), screen: 'app' as const };
  return `{type: 'board', name: ${JSON.stringify(p.name)}, x: ${x}, y: ${y}, width: ${p.width}, height: ${p.height}, screen: ${JSON.stringify(p.screen)}, fills: [{type: 'solid', color: '#FFFFFF'}]}`;
};

/** Jarak board baru tanpa klik dari board terakhir halaman. */
export const BOARD_GAP = 80;

/** Posisi board baru tanpa klik: kanan board terakhir halaman + 80 (y sama), atau (0, 0) bila halaman kosong. */
export function nextBoardPosition(boards: readonly { x: number; y: number; width: number }[]): { x: number; y: number } {
  const last = boards.at(-1);
  return last ? { x: last.x + last.width + BOARD_GAP, y: last.y } : { x: 0, y: 0 };
}

/**
 * Board baru di (x, y) koordinat halaman (tool Frame di area kosong). `pageId` = halaman aktif (`add(pageId, …)`);
 * tanpa itu halaman pertama (`add(null, …)`). `preset` menggantikan default 400×300 'Frame' (spec-viewer-device-presets).
 */
export function insertBoardAt(x: number, y: number, pageId?: string, preset?: BoardPreset, size?: InsertSize, name?: string): { code: string; description: string } {
  return {
    code: `add(${pageId ? JSON.stringify(pageId) : 'null'}, ${boardNode(String(r(x)), String(r(y)), preset, size, name)});`,
    description: preset ? sentence('Insert', nameWords(preset.name, 4), 'board') : 'Add new frame board to page',
  };
}

/** Board baru tanpa klik (menu "+" / preset device) di halaman `pageId`: posisi dari `nextBoardPosition`. */
export function insertBoardPlaced(pageId: string, boards: readonly { x: number; y: number; width: number }[], preset?: BoardPreset, name?: string): { code: string; description: string } {
  const p = nextBoardPosition(boards);
  return insertBoardAt(p.x, p.y, pageId, preset, undefined, name);
}

// Tujuan sisipan (aplikasi 8): board baru dari viewer membawa ID halaman aktif.

type BoardBox = { id: string; name: string; x: number; y: number; width: number };

/**
 * Tujuan sisipan yang sudah ditentukan (klik kanvas atau menu "+"); Image/Icon menunggu file/ikon dulu. Tanpa
 * `board`: board baru di halaman `pageId` pada (x, y), atau `placed` = kanan board terakhir `pageBoards`. `size` =
 * ukuran hasil drag tool sisip (hanya `SIZED_INSERT_KINDS`).
 */
export type InsertTarget = {
  kind: InsertKind;
  board?: { id: string; name: string };
  x: number;
  y: number;
  size?: InsertSize;
  pageId?: string;
  placed?: { pageId: string; pageBoards: readonly { x: number; y: number; width: number }[] };
};

/** Klik/drag kanvas: di atas board → sisip ke board itu; area kosong → board baru di halaman aktif `page`. */
export function canvasInsertTarget(kind: InsertKind, at: { boardId?: string | undefined; x: number; y: number; size?: InsertSize | undefined }, boards: readonly BoardBox[], page: { id: string } | undefined): InsertTarget {
  const b = at.boardId ? boards.find((x) => x.id === at.boardId) : undefined;
  const size = at.size && SIZED_INSERT_KINDS.has(kind) ? { size: at.size } : {};
  return b ? { kind, board: { id: b.id, name: b.name }, x: at.x, y: at.y, ...size } : { kind, x: at.x, y: at.y, ...(page ? { pageId: page.id } : {}), ...size };
}

/**
 * Menu "+" Layers: `menuBoard` → kiri atas + 40px; tanpa board → Frame jadi board baru di halaman aktif (kanan board
 * terakhir). Tipe lain tanpa board → undefined.
 */
export function menuInsertTarget(kind: InsertKind, menuBoard: BoardBox | undefined, boards: readonly BoardBox[], page: { id: string } | undefined): InsertTarget | undefined {
  if (menuBoard) return { kind, board: { id: menuBoard.id, name: menuBoard.name }, x: MENU_OFFSET, y: MENU_OFFSET };
  if (kind === 'frame' && page) return { kind, x: 0, y: 0, placed: { pageId: page.id, pageBoards: boards } };
  return undefined;
}

/** Jumlah kata deskripsi (sama dengan aturan daemon). */
export const wordCount = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;

/**
 * Teks toast untuk execute gagal: pesan + hint, tanpa bagian perbaikan `editId` (khusus agen).
 */
export function failureText(message: string, hint: string): string {
  const useful = hint
    .split(/;\s*/)
    .map((h) => h.trim())
    .filter((h) => h && !/editId|execute\(/.test(h))
    .join('; ');
  return useful ? `${message} (${useful})` : message;
}

/** Validasi file gambar sebelum unggah: tipe raster dan ukuran. Undefined = boleh. */
export function imageFileProblem(file: { name: string; type: string; size: number }): string | undefined {
  // Sebagian sistem tidak mengisi `type` (mis. .webp): jatuh ke ekstensi. Daemon tetap memeriksa magic bytes.
  const ok = file.type ? (IMAGE_TYPES as readonly string[]).includes(file.type) : /\.(png|jpe?g|webp|gif)$/i.test(file.name);
  if (!ok) return 'Choose a PNG, JPEG, WebP, or GIF image.';
  if (file.size > IMAGE_MAX_BYTES) return 'Image is larger than 20 MB.';
  return undefined;
}
