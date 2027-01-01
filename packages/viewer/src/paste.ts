// Paste SVG/HTML di viewer (epic paste-vektor story 3–4; desain G0vf1/nE6dL dan rkIyP/GXHxW, Toast r69qO, Paste Report
// w2am0). Murni, tanpa DOM dan tanpa IO: deteksi isi clipboard, target parent dari seleksi, dan teks toast/report dari
// laporan importer daemon (AD-15; importer tidak ada di viewer).
import { readCapture } from '@lakar/codegen/capture';
import { customIconNames, type LakarDocument } from '@lakar/schema';
import { containsPoint, type GeoNode, type Point } from './gesture.js';

/** Laporan importer (bentuk respons route paste daemon). */
export type PasteDropKind = 'element' | 'attribute' | 'value' | 'request' | 'property' | 'font' | 'layout';
export type PasteDrop = { kind: PasteDropKind; name: string; count: number; reason?: string; /** Font used instead (`kind: 'font'`). */ with?: string };
export type SvgPasteReport = { kind: 'svg'; paths: number; kept: string[]; dropped: PasteDrop[] };
export type HtmlPasteReport = { kind: 'html'; layers: number; autoLayout: number; texts: number; images: number; vectors: number; dropped: PasteDrop[]; /** Fonts added to the file; `check` = its license is not known to be open. */ fonts?: { family: string; license: 'open' | 'check'; source?: string }[]; /** Dari ekstensi Lakar Capture, bukan kode HTML. */ source?: 'capture'; components?: { masters: number; instances: number }; /** Playable import: what became editable motion. */ motion?: { exact: number; approximated: number; skipped: { name: string; reason: string; count: number }[] }; /** Moving drawings kept as a still image. */ live?: { nodeId: string; kind: string }[] };
export type ToolPasteReport = { kind: 'figma' | 'pen' | 'lakar'; layers: number; autoLayout: number; texts: number; images?: number; vectors?: number; dropped: PasteDrop[] };
export type ImagePasteReport = { kind: 'image'; layers: number; images: number; dropped: PasteDrop[] };
export type PasteReport = SvgPasteReport | HtmlPasteReport | ToolPasteReport | ImagePasteReport;

/**
 * Teks yang dianggap SVG: elemen pertama `<svg` sesudah BOM, spasi, komentar, prolog `<?xml …?>`, dan DOCTYPE.
 * Dokumen XML lain (mis. XHTML berisi SVG inline) bukan SVG.
 */
export function svgFromText(text: string | undefined): string | undefined {
  if (!text) return undefined;
  let s = text.replace(/^\uFEFF/, '').trimStart();
  for (;;) {
    const close = s.startsWith('<!--') ? '-->' : s.startsWith('<?') ? '?>' : /^<!doctype/i.test(s) ? '>' : undefined;
    if (!close) break;
    const end = s.indexOf(close);
    if (end === -1) return undefined;
    s = s.slice(end + close.length).trimStart();
  }
  return /^<svg[\s>/]/i.test(s) ? text : undefined;
}

/**
 * Pilihan paste dari clipboard: file SVG dulu (nama file = nama layer), lalu teks SVG; selain itu undefined (paste
 * dibiarkan, tanpa `preventDefault`).
 */
/** File gambar raster pertama (PNG/JPEG/WebP/GIF) dari clipboard/drop: Ctrl+V gambar dan drop file (paritas Figma). */
export function rasterImages<F extends { type: string; name: string }>(files: readonly F[]): F[] {
  return files.filter((f) => (f.type ? /^image\/(png|jpeg|webp|gif)$/.test(f.type) : /\.(png|jpe?g|webp|gif)$/i.test(f.name)));
}

export function clipboardSvg<F extends { type: string; name: string }>(input: { files: readonly F[]; text: string | undefined }): { file: F; name: string | undefined } | { text: string } | undefined {
  const file = input.files.find(isSvgFile);
  if (file) return { file, name: fileLayerName(file.name) };
  const text = svgFromText(input.text);
  return text ? { text } : undefined;
}

/** HTML clipboard tool desain: `<span data-buffer>` berisi payload fig-kiwi (Figma dan yang kompatibel). */
export const isFigmaEnvelope = (html: string | undefined): boolean => !!html && /data-buffer="<!--\(figma\)|data-buffer="[^"]{100,}"/i.test(html);

/**
 * Clipboard internal Lakar (spec-clipboard-internal): envelope `{"$lakar":1,"nodes":[…]}` di text/plain.
 * `nodes` = pohon node Lakar mentah (id ikut; daemon yang membuang). Ditulis `copySelection` sebagai
 * ClipboardItem text/plain + image/png (aplikasi lain menerima gambarnya).
 */
export function lakarEnvelope(nodes: readonly unknown[], keyframes: Record<string, unknown> = {}, icons: Record<string, unknown> = {}, fonts: Record<string, unknown> = {}): string {
  const deps = { ...(Object.keys(keyframes).length ? { keyframes } : {}), ...(Object.keys(icons).length ? { icons } : {}), ...(Object.keys(fonts).length ? { fonts } : {}) };
  return JSON.stringify(Object.keys(deps).length ? { $lakar: 2, nodes, ...deps } : { $lakar: 1, nodes });
}

/** Ikon dokumen yang dipakai node salinan, ikut ke clipboard supaya tempel di file lain tetap bergambar. */
export const iconsForNodes = (nodes: readonly unknown[], all: Readonly<Record<string, unknown>> | undefined): Record<string, unknown> =>
  Object.fromEntries(customIconNames(nodes).flatMap((n) => (all && Object.hasOwn(all, n) ? [[n, all[n]]] : [])));

/** Document fonts the copied layers use, so their text looks the same in another file. */
export function fontsForNodes(nodes: readonly unknown[], all: Readonly<Record<string, unknown>> | undefined): Record<string, unknown> {
  const used = new Set<string>();
  const scan = (v: unknown): void => {
    if (Array.isArray(v)) return v.forEach(scan);
    if (!v || typeof v !== 'object') return;
    for (const [k, x] of Object.entries(v)) {
      if (k === 'family' && typeof x === 'string') used.add(x.toLowerCase());
      else scan(x);
    }
  };
  if (all && Object.keys(all).length) scan(nodes);
  return Object.fromEntries(Object.entries(all ?? {}).filter(([name]) => used.has(name.toLowerCase())));
}

/** Kumpulkan definisi keyframes custom yang dirujuk node salinan (node, anak, slot, overrides). */
export function keyframesForNodes(nodes: readonly unknown[], all: Record<string, unknown> | undefined): Record<string, unknown> {
  const used = new Set<string>();
  const scan = (v: unknown): void => {
    if (Array.isArray(v)) return v.forEach(scan);
    if (!v || typeof v !== 'object') return;
    const o = v as Record<string, unknown>;
    if (typeof o.keyframesRef === 'string') used.add(o.keyframesRef);
    for (const x of Object.values(o)) scan(x);
  };
  scan(nodes);
  return Object.fromEntries([...used].filter((k) => all?.[k] !== undefined).map((k) => [k, all![k]]));
}

/** text/plain = envelope clipboard internal Lakar? Cek marker tanpa parse penuh, lalu validasi struktur. */
export function isLakarJson(text: string | undefined): boolean {
  const s = text?.trim();
  if (!s || !s.startsWith('{"$lakar"')) return false;
  try {
    const p = JSON.parse(s) as { $lakar?: unknown; nodes?: unknown };
    return (p.$lakar === 1 || p.$lakar === 2) && Array.isArray(p.nodes) && p.nodes.length > 0;
  } catch {
    return false;
  }
}

/** Copy/paste properties (Ctrl/⌘+Alt+C/V, paritas Figma): `{"$lakarProps":1,"props":{…}}` di text/plain. */
export function lakarPropsEnvelope(props: Record<string, unknown>): string {
  return JSON.stringify({ $lakarProps: 1, props });
}

/** text/plain = envelope properti Lakar (bukan pohon node — tidak lewat route paste; jadi op update). */
export function isLakarPropsJson(text: string | undefined): Record<string, unknown> | undefined {
  const s = text?.trim();
  if (!s || !s.startsWith('{"$lakarProps"')) return undefined;
  try {
    const p = JSON.parse(s) as { $lakarProps?: unknown; props?: unknown };
    return p.$lakarProps === 1 && p.props && typeof p.props === 'object' && Object.keys(p.props).length ? (p.props as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** text/plain JSON pohon node .pen (pen.dev): objek/array dengan properti `type` string di dalamnya. */
export function isPenJson(text: string | undefined): boolean {
  const s = text?.trim();
  if (!s || (s[0] !== '{' && s[0] !== '[') || !/"type"\s*:/.test(s)) return false;
  try {
    const p: unknown = JSON.parse(s);
    const nodes = Array.isArray(p) ? p : [p, ...(['objects', 'children', 'layers', 'nodes'] as const).map((k) => (p as Record<string, unknown>)?.[k])].flat().filter(Boolean);
    return nodes.some((n) => !!n && typeof n === 'object' && typeof (n as { type?: unknown }).type === 'string');
  } catch {
    return false;
  }
}

/** File clipboard kandidat raster: MIME image/* atau ekstensi raster umum. Format final diputus daemon dari magic bytes. */
export const isRasterFile = (f: { type: string; name: string }): boolean => f.type.startsWith('image/') || /\.(png|jpe?g|webp|gif|avif|bmp|tiff?|heic|heif)$/i.test(f.name);

/**
 * Pilihan paste dari clipboard (story 4 + spec-paste-design-tools): SVG lebih dulu (file, lalu teks), lalu
 * envelope Figma (`data-buffer` kiwi), JSON .pen, lalu `text/html` yang berisi markup; selain itu undefined.
 */
export function clipboardPaste<F extends { type: string; name: string }>(input: {
  files: readonly F[];
  text: string | undefined;
  html: string | undefined;
  /** Base64 buffer dari MIME kustom (application/x-figma-design, dst.) bila viewer membacanya. */
  toolBuffer?: string | undefined;
}): { file: F; name: string | undefined } | { images: readonly F[] } | { text: string } | { html: string } | { figma: string } | { pen: string } | { lakar: string } | { capture: string; page: boolean } | undefined {
  // Ekstensi Lakar Capture: `text/html` berisi penandanya; `text/plain` hanya petunjuk untuk aplikasi lain.
  const capture = readCapture(input.html);
  if (capture) return { capture: capture.payload, page: capture.mode === 'page' };
  if (input.toolBuffer) return { figma: input.toolBuffer };
  const svg = clipboardSvg(input);
  if (svg) return svg;
  if (isFigmaEnvelope(input.html)) return { figma: input.html! };
  // Envelope Lakar sebelum pen: `nodes`-nya cocok dengan deteksi isPenJson (objek bertipe).
  if (isLakarJson(input.text)) return { lakar: input.text! };
  // Envelope properti ($lakarProps) juga cocok isPenJson — bukan pohon node; Ctrl+V mengabaikannya (hanya Ctrl/⌘+Alt+V).
  if (isLakarPropsJson(input.text)) return undefined;
  if (isPenJson(input.text)) return { pen: input.text! };
  // Kode HTML disalin dari editor/chat: text/plain berisi markup (text/html, bila ada, hanya pewarnaan sintaks).
  if (htmlSource(input.text)) return { html: input.text! };
  const html = input.html?.trim() ? input.html : undefined;
  const images = input.files.filter(isRasterFile);
  // Salin gambar dari browser: file gambar + text/html satu <img>. HTML itu hanya pembungkus file — paste sebagai image.
  if (html && /<[a-z!]/i.test(html) && !(images.length && isImageOnly(html))) return { html };
  if (images.length) return { images };
  return undefined;
}

/** text/plain yang berupa kode HTML: diawali tag/DOCTYPE/komentar dan memuat tag penutup atau tag kosong. */
export function htmlSource(text: string | undefined): boolean {
  const s = text?.replace(/^\uFEFF/, '').trim() ?? '';
  return /^<(!doctype html|!--|[a-z][a-z0-9-]*[\s>/])/i.test(s) && /<\/[a-z][a-z0-9-]*\s*>|\/>\s*$/i.test(s);
}

/** HTML clipboard yang hanya membungkus satu <img> (meta/komentar/fragmen markers diabaikan). */
const isImageOnly = (html: string): boolean =>
  /^<img\b[^>]*>$/i.test(
    html
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/<\/?(html|head|body|meta)\b[^>]*>/gi, '')
      .trim(),
  );

/** "Undo paste" hanya bila entri paste masih teratas di tumpukan undo jendela ini. */
export const canUndoPaste = (undo: readonly unknown[], entry: unknown): boolean => entry !== undefined && undo[undo.length - 1] === entry;

/**
 * Paste tanpa toast (spec-shortcut-latency + spec-paste-raster-image): layer Lakar sendiri atau raster bersih yang
 * tidak membuang apa pun. Hasilnya sudah tampil dan terpilih; undo lewat Ctrl/⌘+Z. Impor lintas alat dan laporan
 * berisi yang dibuang tetap memakai toast karena laporannya informatif.
 */
export const silentPaste = (r: PasteReport): boolean => (r.kind === 'lakar' || r.kind === 'image') && r.dropped.length === 0;

/** File SVG dari clipboard/drop. */
export const isSvgFile = (f: { type: string; name: string }): boolean => f.type === 'image/svg+xml' || /\.svg$/i.test(f.name);

/** Nama layer dari nama file (`rocket.svg` → `rocket`). */
export function fileLayerName(name: string): string | undefined {
  const s = name.replace(/\.svg$/i, '').trim();
  return s ? s.slice(0, 120) : undefined;
}

export const PASTE_NO_TARGET = 'Select a board or frame to paste into.';

type TreeNode = { id: string; type: string; children?: TreeNode[] };

/**
 * Tujuan paste dari seleksi (alamat terakhir dipilih): board/frame terpilih itu sendiri, selain itu kontainer leluhur
 * terdekat. Alamat isi instance (`I/…`) memakai instance terluar; instance bukan tujuan, jadi naik ke parent-nya.
 */
export function pasteTarget(doc: Pick<LakarDocument, 'pages'>, selection: readonly string[], copied?: ReadonlySet<string>): { parentId: string } | { error: string } {
  const last = selection[selection.length - 1];
  if (!last) return { error: PASTE_NO_TARGET };
  const id = last.split('/')[0]!;
  const find = (n: TreeNode, chain: TreeNode[]): TreeNode[] | undefined => {
    const next = [...chain, n];
    if (n.id === id) return next;
    for (const c of n.children ?? []) {
      const hit = find(c, next);
      if (hit) return hit;
    }
    return undefined;
  };
  for (const p of doc.pages) {
    for (const b of p.children as unknown as TreeNode[]) {
      const chain = find(b, []);
      if (!chain) continue;
      for (let i = chain.length - 1; i >= 0; i--) {
        const n = chain[i]!;
        // Paritas Figma: menempel salinan frame yang sedang terpilih → di sebelahnya (parent-nya), bukan ke dalamnya.
        if (copied?.has(n.id)) continue;
        if (n.type === 'board' || n.type === 'frame') return { parentId: n.id };
      }
      // Tanpa kontainer: salinan board terpilih → board itu (daemon menaruh board baru di sebelahnya); node bebas
      // (v20) → halaman, hasil paste juga node bebas di kanvas.
      return chain[0]!.type === 'board' ? { parentId: chain[0]!.id } : { parentId: p.id };
    }
  }
  return { error: PASTE_NO_TARGET };
}

/** Kontainer board/frame terdalam yang memuat titik; isi instance/alamat komposit dilewati. */
function containerAt(scene: readonly GeoNode[], p: Point): GeoNode | undefined {
  let found: GeoNode | undefined;
  let list: readonly GeoNode[] = scene;
  for (;;) {
    let hit: GeoNode | undefined;
    for (let i = list.length - 1; i >= 0; i--) if (containsPoint(list[i]!.box, p)) {
      hit = list[i];
      break;
    }
    if (!hit || hit.id.includes('/') || hit.component === 'instance') break;
    if (hit.type === 'board' || hit.type === 'frame') found = hit;
    list = hit.children;
  }
  return found;
}

/**
 * Tujuan paste kanvas pada titik halaman saat tidak ada seleksi (spec-paste-empty-target): kontainer valid di bawah
 * titik itu bila ada; bila titik berada di luar semua kontainer (atau halaman masih kosong), tujuan adalah halaman
 * itu sendiri dengan koordinat halaman — daemon membuat/menaruh board baru tepat di titik tersebut. Mode `boards`
 * (clipboard berisi board) memilih board teratas sebagai jangkar koordinat, bukan frame terdalam.
 */
export function canvasPasteTarget(scene: readonly GeoNode[], p: Point, pageId: string, opts: { boards?: boolean } = {}): { parentId: string; x: number; y: number; center: true } | undefined {
  if (!pageId) return undefined;
  if (opts.boards) {
    for (let i = scene.length - 1; i >= 0; i--) {
      const b = scene[i]!;
      if (b.type === 'board' && containsPoint(b.box, p)) return { parentId: b.id, x: p.x - b.box.x, y: p.y - b.box.y, center: true };
    }
    return { parentId: pageId, x: p.x, y: p.y, center: true };
  }
  const found = containerAt(scene, p);
  if (found) return { parentId: found.id, x: p.x - found.box.x, y: p.y - found.box.y, center: true };
  return { parentId: pageId, x: p.x, y: p.y, center: true };
}

/** Envelope clipboard internal Lakar berisi akar board (paste board → sibling halaman, spec-board-drop-sibling)? */
export function lakarHasBoards(text: string): boolean {
  try {
    const p = JSON.parse(text) as { nodes?: unknown };
    return Array.isArray(p.nodes) && p.nodes.some((n) => !!n && typeof n === 'object' && (n as { type?: unknown }).type === 'board');
  } catch {
    return false;
  }
}

const KEPT_LABELS: Record<string, string> = {
  'fill-rule': 'fill-rule',
  'stroke-linecap': 'stroke caps',
  'stroke-linejoin': 'joins',
  'stroke-dasharray': 'dashes',
  'stroke-dashoffset': 'dash offsets',
  'stroke-miterlimit': 'miter limits',
  'fill-opacity': 'fill opacity',
  'stroke-opacity': 'stroke opacity',
  'paint-order': 'paint order',
  'shape-rendering': 'shape rendering',
  opacity: 'opacity',
  transform: 'transforms',
};

/** `a`, `a and b`, `a, b and c`. */
export function joinList(items: readonly string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Judul toast/report: "Pasted SVG as 4 paths" / "Pasted 14 layers from HTML" / "Pasted 8 layers from Figma". */
export const pasteTitle = (r: PasteReport): string =>
  r.kind === 'svg'
    ? `Pasted SVG as ${plural(r.paths, 'path')}`
    : r.kind === 'image'
      ? r.layers === 1
        ? 'Pasted image'
        : `Pasted ${plural(r.layers, 'image')}`
      : r.kind === 'lakar'
        ? `Pasted ${plural(r.layers, 'layer')}`
        : `Pasted ${plural(r.layers, 'layer')} from ${r.kind === 'html' ? (r.source === 'capture' ? 'your browser' : 'HTML') : r.kind === 'figma' ? 'Figma' : 'a design tool'}`;

const dropName = (d: PasteReport['dropped'][number]) => (d.kind === 'value' ? `${d.name} value` : d.name);
/** Maks nama yang disebut di toast; sisanya diringkas menjadi "N more". */
const TOAST_NAMES_MAX = 4;

/** Deskripsi toast: "Kept fill-rule, stroke caps and dashes. Not imported: filter, <mask> (no matching property)." */
export function pasteDescription(r: PasteReport): string {
  if (r.kind !== 'svg') return pasteMotion(r)?.text ?? htmlKept(r);
  const parts: string[] = [];
  const kept = r.kept.map((k) => KEPT_LABELS[k] ?? k);
  if (kept.length) parts.push(`Kept ${joinList(kept)}.`);
  if (r.dropped.length) {
    const names = r.dropped.map(dropName);
    const shown = names.length > TOAST_NAMES_MAX ? [...names.slice(0, TOAST_NAMES_MAX - 1), `${names.length - TOAST_NAMES_MAX + 1} more`] : names;
    const values = r.dropped.filter((d) => d.kind === 'value').length;
    const why = values === 0 ? 'no matching property' : values === r.dropped.length ? 'unsupported values' : 'no matching property or unsupported values';
    parts.push(`Not imported: ${shown.join(', ')} (${why}).`);
  }
  return parts.length ? parts.join(' ') : 'All attributes kept.';
}

/** "Auto layout, text and 2 images kept as layers" (desain rkIyP); tanpa rincian → "Layers kept". */
export function htmlKept(r: { autoLayout?: number; texts?: number; images?: number; vectors?: number }): string {
  const parts = [r.autoLayout ? 'auto layout' : '', r.texts ? 'text' : '', r.images ? plural(r.images, 'image') : '', r.vectors ? plural(r.vectors, 'vector') : ''].filter(Boolean);
  if (!parts.length) return 'Layers kept';
  const s = `${joinList(parts)} kept as layers`;
  return s[0]!.toUpperCase() + s.slice(1);
}

export type PasteReportItem = { icon: 'code' | 'paintbrush' | 'imageOff' | 'type'; what: string; why: string };

/** Nama laporan snapshot terpotong (daemon `paste/html.ts` TRUNCATED_NAME). */
const TRUNCATED_NAME = 'elements beyond the import limit';
/** Report name for characters no stored font can draw (daemon `paste/capture.ts`). */
const OTHER_LETTERS = 'other letters and symbols';
/** Alasan pembuangan per jenis (laporan HTML). */
const SCRIPT_WHY = 'Scripts never run and are not stored';
const REQUEST_PLURAL: Record<string, string> = { 'external image': 'external images', 'external stylesheet': 'external stylesheets', 'external font': 'external fonts', 'network request': 'network requests' };

/** Lines that say how something was kept, not that it was lost. */
const isNote = (d: PasteDrop) => d.kind === 'layout' || (d.kind === 'font' && d.with !== undefined);

/** "Not imported" lines of an HTML report: one per element, request or font; properties and values share a line. */
function htmlItems(r: HtmlPasteReport): PasteReportItem[] {
  const captured = r.source === 'capture';
  const out: PasteReportItem[] = [];
  const grouped = new Map<string, PasteReportItem>();
  const group = (key: string, name: string, why: string) => {
    const g = grouped.get(key);
    if (g) g.what = `${g.what}, ${name}`;
    else {
      const it: PasteReportItem = { icon: 'paintbrush', what: name, why };
      grouped.set(key, it);
      out.push(it);
    }
  };
  for (const d of r.dropped) {
    if (isNote(d)) continue;
    switch (d.kind) {
      case 'element':
        if (d.name === TRUNCATED_NAME) out.push({ icon: 'code', what: 'Elements beyond the import limit', why: captured ? 'Too many elements. Capture one part of the page instead' : 'Too many elements — paste a smaller snippet' });
        else out.push({ icon: 'code', what: d.count > 1 ? `${d.count} × ${d.name}` : d.name, why: d.name === '<script>' ? SCRIPT_WHY : 'No matching Lakar layer' });
        break;
      case 'attribute':
        out.push({ icon: 'code', what: d.count > 1 ? `${d.count} × ${d.name}` : d.name, why: /^on/i.test(d.name) ? SCRIPT_WHY : 'No matching Lakar property' });
        break;
      case 'request':
        out.push({ icon: 'imageOff', what: `${d.count} ${d.count === 1 ? d.name : (REQUEST_PLURAL[d.name] ?? d.name)}`, why: captured ? 'The site blocks reading it. Allow images from other sites in the extension’s options' : 'Network is blocked while importing' });
        break;
      case 'font':
        out.push({ icon: 'type', what: `font “${d.name}”`, why: 'Not installed — replaced with Inter' });
        break;
      case 'property':
        group('property', d.name, 'No matching Lakar property');
        break;
      default:
        group('value', d.name, 'Value not supported');
    }
  }
  return out;
}

/** Fonts whose license the user should check before using the file elsewhere. */
export function fontsToCheck(r: PasteReport): PasteReportItem | undefined {
  const names = r.kind === 'html' ? (r.fonts ?? []).filter((f) => f.license === 'check').map((f) => f.family) : [];
  return names.length ? { icon: 'type', what: names.join(', '), why: 'From the site. Make sure you’re allowed to use them' } : undefined;
}

/** What a playable import made of the site's motion: one sentence, and what does not move. */
export function pasteMotion(r: PasteReport): { text: string; still: PasteReportItem[] } | undefined {
  const m = r.kind === 'html' ? r.motion : undefined;
  if (!m || r.kind !== 'html') return undefined;
  const all = m.exact + m.approximated;
  const live = r.live?.length ?? 0;
  return {
    text: all ? `${plural(all, 'animation')} added${m.approximated ? `, ${m.approximated} of them close to the original` : ''}. Press Play on the board to see ${all === 1 ? 'it' : 'them'}.` : 'No motion was found that Lakar can play.',
    still: [
      ...(live ? [{ icon: 'code' as const, what: plural(live, 'moving drawing'), why: 'Kept as a still image. Ask your agent to rebuild it as live code' }] : []),
      ...m.skipped.map((s) => ({ icon: 'code' as const, what: s.count > 1 ? `${s.count} × ${s.name}` : s.name, why: s.reason })),
    ],
  };
}

/** Folded details: kept, but in another way than on the page. */
export function pasteReportNotes(r: PasteReport): PasteReportItem[] {
  if (r.kind !== 'html') return [];
  const fixed = r.dropped.filter((d) => d.kind === 'layout').map((d) => d.name);
  const made = r.components;
  return [
    ...(made ? [{ icon: 'code' as const, what: plural(made.masters, 'component'), why: `Repeated parts: ${plural(made.instances, 'instance')} follow${made.instances === 1 ? 's' : ''} them` }] : []),
    ...(fixed.length ? [{ icon: 'paintbrush' as const, what: fixed.join(', '), why: 'Kept with fixed positions' }] : []),
    ...r.dropped.filter((d) => d.kind === 'font' && d.with !== undefined).map((d) => ({ icon: 'type' as const, ...(d.name === OTHER_LETTERS ? { what: `${d.count} ${d.count === 1 ? 'letter or symbol' : 'letters and symbols'}`, why: 'Drawn with a font of your computer, so they can look different on another one' } : { what: d.name, why: `Shown in ${d.with}, which has the same letter widths` }) })),
  ];
}

/** Baris "Not imported" Paste Report (w2am0). */
export function pasteReportItems(r: PasteReport): PasteReportItem[] {
  if (r.kind === 'html') return htmlItems(r);
  if (r.kind === 'image')
    return r.dropped.map((d) => ({
      icon: 'imageOff' as const,
      what: d.count > 1 ? `${d.count} × ${dropName(d)}` : dropName(d),
      why: d.reason ? `${d.reason[0]!.toUpperCase()}${d.reason.slice(1)}` : 'Unsupported image format',
    }));
  if (r.kind === 'figma' || r.kind === 'pen')
    return r.dropped.map((d) => ({
      icon: 'code' as const,
      what: d.count > 1 ? `${d.count} × ${dropName(d)}` : dropName(d),
      why: 'No matching Lakar layer',
    }));
  return r.dropped.map((d) => ({
    icon: d.kind === 'element' ? 'code' : 'paintbrush',
    what: d.count > 1 ? `${d.count} × ${dropName(d)}` : dropName(d),
    why: d.kind === 'value' ? 'Value not supported' : 'No matching Lakar property',
  }));
}

/** Deskripsi header report: "4 paths in “Icon / Rocket” · 1 change in History" / "Auto layout and text kept as layers · 1 change in History". */
export const pasteReportDescription = (r: PasteReport, layer: string): string =>
  r.kind === 'svg' ? `${plural(r.paths, 'path')} in “${layer}” · 1 change in History` : `${htmlKept(r)} · 1 change in History`;

/** Teks "Copy report". */
export function pasteReportText(r: PasteReport, layer: string): string {
  const items = pasteReportItems(r);
  const lines = r.kind === 'svg' ? [pasteTitle(r), pasteReportDescription(r, layer), pasteDescription(r)] : [pasteTitle(r), pasteReportDescription(r, layer)];
  if (items.length) lines.push(`Not imported (${items.length}):`, ...items.map((i) => `- ${i.what}: ${i.why}`));
  const motion = pasteMotion(r);
  if (motion) lines.push(`Motion: ${motion.text}`, ...motion.still.map((i) => `- ${i.what}: ${i.why}`));
  const check = fontsToCheck(r);
  if (check) lines.push(`Fonts to check: ${check.what} (${check.why})`);
  const notes = pasteReportNotes(r);
  if (notes.length) lines.push('Details:', ...notes.map((i) => `- ${i.what}: ${i.why}`));
  return lines.join('\n');
}

/** ID akar envelope clipboard Lakar (asal salinan); bukan envelope → kosong. */
export function envelopeIds(content: string): Set<string> {
  try {
    const env = JSON.parse(content) as { nodes?: { id?: unknown }[] };
    return new Set((env.nodes ?? []).flatMap((n) => (n && typeof n.id === 'string' ? [n.id] : [])));
  } catch {
    return new Set();
  }
}

/** Isi dan jenis route paste untuk pilihan teks clipboard (selain file dan gambar). */
export function pickPaste(pick: Exclude<NonNullable<ReturnType<typeof clipboardPaste>>, { file: unknown } | { images: unknown }>): { content: string; kind: 'svg' | 'html' | 'figma' | 'pen' | 'lakar' | 'capture'; page?: true } {
  if ('capture' in pick) return { content: pick.capture, kind: 'capture', ...(pick.page ? { page: true as const } : {}) };
  if ('lakar' in pick) return { content: pick.lakar, kind: 'lakar' };
  if ('pen' in pick) return { content: pick.pen, kind: 'pen' };
  if ('figma' in pick) return { content: pick.figma, kind: 'figma' };
  if ('html' in pick) return { content: pick.html, kind: 'html' };
  return { content: pick.text, kind: 'svg' };
}
