// Manual layers (app 4): `execute` snippet code to insert/delete layers from the viewer. Pure functions: values
// always go through JSON.stringify (board/icon names from the document are never inserted raw into code).
// Execute descriptions are always 3–8 words (daemon rule), e.g. "Insert rectangle into Desktop board".

export type InsertKind = 'frame' | 'rect' | 'ellipse' | 'text' | 'image' | 'icon';

/** Device preset for a new board (spec-viewer-device-presets): name/size/screen replace the default 400×300 'Frame'. */
export type BoardPreset = { name: string; width: number; height: number; screen: 'landing' | 'app' | 'mobile' };

/** Insert tool/menu order with UI labels and shortcuts. */
export const INSERT_KINDS: readonly { kind: InsertKind; label: string; key: string }[] = [
  { kind: 'frame', label: 'Frame', key: 'F' },
  { kind: 'rect', label: 'Rectangle', key: 'R' },
  { kind: 'ellipse', label: 'Ellipse', key: 'O' },
  { kind: 'text', label: 'Text', key: 'T' },
  { kind: 'image', label: 'Image', key: 'Shift+Ctrl+K' },
  { kind: 'icon', label: 'Icon', key: 'I' },
];

/** New board from the Frame tool on empty canvas. */
export const NEW_BOARD = { width: 400, height: 300 } as const;
/** Insert from the "+" menu: board top left + 40px. */
export const MENU_OFFSET = 40;
/** Max image node width (ratio kept). */
export const IMAGE_MAX_WIDTH = 400;
/** Image upload limit (same as the daemon's `ASSET_UPLOAD_MAX`). */
export const IMAGE_MAX_BYTES = 20 * 1024 * 1024;
export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const;

/** Extra data per type: uploaded image and chosen icon. */
/** `textColor`: automatic text color contrasting with the background at the insert point (Text tool). */
export type InsertExtra = { image?: { assetId: string; width: number; height: number }; icon?: { lib: string; icon: string }; textColor?: string };

const SHAPE_FILL = [{ type: 'solid', color: '#D9D9D9' }];

/** Image node size: width ≤ 400, ratio kept (1200×800 → 400×267). */
export function imageBox(width: number, height: number): { width: number; height: number } {
  const w = Math.max(1, Math.min(IMAGE_MAX_WIDTH, Math.round(width)));
  return { width: w, height: Math.max(1, Math.round((height * w) / Math.max(1, width))) };
}

/** Default node properties per type (without position). Image/Icon need `extra`. */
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
      if (!extra.image) throw new Error('image needs assetId');
      return { type: 'rect', name: 'Image', ...imageBox(extra.image.width, extra.image.height), fills: [{ type: 'image', assetId: extra.image.assetId, fit: 'cover' }] };
    }
    case 'icon': {
      const { lib, icon } = extra.icon ?? { lib: 'lucide', icon: 'star' };
      return { type: 'icon', name: `Icon / ${lib} / ${icon}`, lib, icon, size: 24 };
    }
  }
}

const KIND_WORD: Record<InsertKind, string> = { frame: 'frame', rect: 'rectangle', ellipse: 'ellipse', text: 'text', image: 'image', icon: 'icon' };

/** Words of a name (max `max`), without control characters; empty → []. */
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
 * Types whose size can be shaped by dragging an insert tool; Image/Icon use default sizes. Text (Figma): click =
 * auto width, drag = fixed width box (text wraps, height hug) — only the drag width is used.
 */
export const SIZED_INSERT_KINDS: ReadonlySet<InsertKind> = new Set<InsertKind>(['frame', 'rect', 'ellipse', 'text']);

/** Size from an insert tool drag (px, rounded, at least 1). */
export type InsertSize = { width: number; height: number };
const sized = (size: InsertSize, kind?: InsertKind) =>
  kind === 'text' ? { width: Math.max(1, r(size.width)) } : { width: Math.max(1, r(size.width)), height: Math.max(1, r(size.height)) };

/** Insert a node `kind` into board `board` at (x, y) board coordinates; `size` (drag) replaces the default size. */
export function insertIntoBoard(kind: InsertKind, board: { id: string; name: string }, x: number, y: number, extra: InsertExtra = {}, size?: InsertSize, name?: string): { code: string; description: string } {
  const node = { ...nodeProps(kind, extra), ...(name ? { name } : {}), ...(size && SIZED_INSERT_KINDS.has(kind) ? sized(size, kind) : {}), position: 'absolute', x: r(x), y: r(y) };
  const words = nameWords(board.name, 4);
  return {
    code: `add(${JSON.stringify(board.id)}, ${JSON.stringify(node)});`,
    description: sentence('Insert', KIND_WORD[kind], 'into', words, 'board'),
  };
}

/**
 * Free node (v20, Figma parity): shape/text/image/icon directly on the canvas at (x, y) page coordinates of `pageId`
 * (without it the first page), outside any board. `size` = size from the drag (only `SIZED_INSERT_KINDS`).
 */
export function insertFreeAt(kind: InsertKind, x: number, y: number, pageId?: string, extra: InsertExtra = {}, size?: InsertSize, name?: string): { code: string; description: string } {
  const node = { ...nodeProps(kind, extra), ...(name ? { name } : {}), ...(size && SIZED_INSERT_KINDS.has(kind) ? sized(size, kind) : {}), position: 'absolute', x: r(x), y: r(y) };
  return {
    code: `add(${pageId ? JSON.stringify(pageId) : 'null'}, ${JSON.stringify(node)});`,
    description: sentence('Insert', KIND_WORD[kind], 'on canvas'),
  };
}

/** Target container of a pasted/dropped image: size for centring; `flow` = auto layout (the image joins the flow). */
export type ImageParent = { id: string; name: string; w: number; h: number; flow: boolean };

/**
 * Raster image from clipboard/file drop (Figma parity) into container `parent`. `at` = the point in parent coordinates that
 * becomes the image centre (drop point / viewport centre); without it the image is centred in the parent. Auto layout: no position.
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

/** Gap of a new board without a click from the page's last board. */
export const BOARD_GAP = 80;

/** Position of a new board without a click: right of the page's last board + 80 (same y), or (0, 0) on an empty page. */
export function nextBoardPosition(boards: readonly { x: number; y: number; width: number }[]): { x: number; y: number } {
  const last = boards.at(-1);
  return last ? { x: last.x + last.width + BOARD_GAP, y: last.y } : { x: 0, y: 0 };
}

/**
 * New board at (x, y) page coordinates (Frame tool on empty space). `pageId` = active page (`add(pageId, …)`);
 * without it the first page (`add(null, …)`). `preset` replaces the default 400×300 'Frame' (spec-viewer-device-presets).
 */
export function insertBoardAt(x: number, y: number, pageId?: string, preset?: BoardPreset, size?: InsertSize, name?: string): { code: string; description: string } {
  return {
    code: `add(${pageId ? JSON.stringify(pageId) : 'null'}, ${boardNode(String(r(x)), String(r(y)), preset, size, name)});`,
    description: preset ? sentence('Insert', nameWords(preset.name, 4), 'board') : 'Add new frame board to page',
  };
}

/** New board without a click ("+" menu / device preset) on page `pageId`: position from `nextBoardPosition`. */
export function insertBoardPlaced(pageId: string, boards: readonly { x: number; y: number; width: number }[], preset?: BoardPreset, name?: string): { code: string; description: string } {
  const p = nextBoardPosition(boards);
  return insertBoardAt(p.x, p.y, pageId, preset, undefined, name);
}

// Insert target (app 8): new boards from the viewer carry the active page ID.

type BoardBox = { id: string; name: string; x: number; y: number; width: number };

/**
 * An insert target already decided (canvas click or "+" menu); Image/Icon wait for a file/icon first. Without
 * `board`: new board on page `pageId` at (x, y), or `placed` = right of the last of `pageBoards`. `size` =
 * size from the insert tool drag (only `SIZED_INSERT_KINDS`).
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

/** Canvas click/drag: over a board → insert into that board; empty area → new board on the active page `page`. */
export function canvasInsertTarget(kind: InsertKind, at: { boardId?: string | undefined; x: number; y: number; size?: InsertSize | undefined }, boards: readonly BoardBox[], page: { id: string } | undefined): InsertTarget {
  const b = at.boardId ? boards.find((x) => x.id === at.boardId) : undefined;
  const size = at.size && SIZED_INSERT_KINDS.has(kind) ? { size: at.size } : {};
  return b ? { kind, board: { id: b.id, name: b.name }, x: at.x, y: at.y, ...size } : { kind, x: at.x, y: at.y, ...(page ? { pageId: page.id } : {}), ...size };
}

/**
 * Layers "+" menu: `menuBoard` → top left + 40px; without a board → Frame becomes a new board on the active page (right of
 * the last board). Other types without a board → undefined.
 */
export function menuInsertTarget(kind: InsertKind, menuBoard: BoardBox | undefined, boards: readonly BoardBox[], page: { id: string } | undefined): InsertTarget | undefined {
  if (menuBoard) return { kind, board: { id: menuBoard.id, name: menuBoard.name }, x: MENU_OFFSET, y: MENU_OFFSET };
  if (kind === 'frame' && page) return { kind, x: 0, y: 0, placed: { pageId: page.id, pageBoards: boards } };
  return undefined;
}

/** Description word count (same as the daemon rule). */
export const wordCount = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;

/**
 * Toast text for a failed execute: message + hint, without the `editId` fix part (agent only).
 */
export function failureText(message: string, hint: string): string {
  const useful = hint
    .split(/;\s*/)
    .map((h) => h.trim())
    .filter((h) => h && !/editId|execute\(/.test(h))
    .join('; ');
  return useful ? `${message} (${useful})` : message;
}

/** Validate an image file before upload: raster type and size. Undefined = allowed. */
export function imageFileProblem(file: { name: string; type: string; size: number }): string | undefined {
  // Some systems do not fill `type` (e.g. .webp): fall back to the extension. The daemon still checks magic bytes.
  const ok = file.type ? (IMAGE_TYPES as readonly string[]).includes(file.type) : /\.(png|jpe?g|webp|gif)$/i.test(file.name);
  if (!ok) return 'Choose a PNG, JPEG, WebP, or GIF image.';
  if (file.size > IMAGE_MAX_BYTES) return 'Image is larger than 20 MB.';
  return undefined;
}
