// SVG/HTML paste in the viewer (epic paste-vektor stories 3–4; designs G0vf1/nE6dL and rkIyP/GXHxW, Toast r69qO, Paste Report
// w2am0). Pure, no DOM and no IO: clipboard content detection, parent target from the selection, and toast/report text from
// the daemon importer's report (AD-15; the importer is not in the viewer).
import { readCapture } from '@lakar/codegen/capture';
import { customIconNames, type LakarDocument } from '@lakar/schema';
import { containsPoint, type GeoNode, type Point } from './gesture.js';

/** Importer report (shape of the daemon paste route response). */
export type PasteDropKind = 'element' | 'attribute' | 'value' | 'request' | 'property' | 'font' | 'layout';
export type PasteDrop = { kind: PasteDropKind; name: string; count: number; reason?: string; /** Font used instead (`kind: 'font'`). */ with?: string };
export type SvgPasteReport = { kind: 'svg'; paths: number; kept: string[]; dropped: PasteDrop[] };
export type HtmlPasteReport = { kind: 'html'; layers: number; autoLayout: number; texts: number; images: number; vectors: number; dropped: PasteDrop[]; /** Fonts added to the file; `check` = its license is not known to be open. */ fonts?: { family: string; license: 'open' | 'check'; source?: string }[]; /** From the Lakar Capture extension, not HTML code. */ source?: 'capture'; components?: { masters: number; instances: number }; /** Playable import: what became editable motion. */ motion?: { exact: number; approximated: number; skipped: { name: string; reason: string; count: number }[] }; /** Playable import: what the page's controls do on the board. */ controls?: { working: number; links: number; skipped: { name: string; reason: string; count: number }[] }; /** Moving drawings kept as a still image. */ live?: { nodeId: string; kind: string }[] };
export type ToolPasteReport = { kind: 'figma' | 'pen' | 'lakar'; layers: number; autoLayout: number; texts: number; images?: number; vectors?: number; dropped: PasteDrop[] };
export type ImagePasteReport = { kind: 'image'; layers: number; images: number; dropped: PasteDrop[] };
export type PasteReport = SvgPasteReport | HtmlPasteReport | ToolPasteReport | ImagePasteReport;

/**
 * Text treated as SVG: the first element is `<svg` after the BOM, spaces, comments, the `<?xml …?>` prolog and DOCTYPE.
 * Other XML documents (e.g. XHTML with inline SVG) are not SVG.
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
 * Paste pick from the clipboard: an SVG file first (file name = layer name), then SVG text; otherwise undefined (the
 * paste is left alone, without `preventDefault`).
 */
/** First raster image file (PNG/JPEG/WebP/GIF) from the clipboard/drop: Ctrl+V an image and file drop (Figma parity). */
export function rasterImages<F extends { type: string; name: string }>(files: readonly F[]): F[] {
  return files.filter((f) => (f.type ? /^image\/(png|jpeg|webp|gif)$/.test(f.type) : /\.(png|jpe?g|webp|gif)$/i.test(f.name)));
}

export function clipboardSvg<F extends { type: string; name: string }>(input: { files: readonly F[]; text: string | undefined }): { file: F; name: string | undefined } | { text: string } | undefined {
  const file = input.files.find(isSvgFile);
  if (file) return { file, name: fileLayerName(file.name) };
  const text = svgFromText(input.text);
  return text ? { text } : undefined;
}

/** Design tool clipboard HTML: `<span data-buffer>` with a fig-kiwi payload (Figma and compatible tools). */
export const isFigmaEnvelope = (html: string | undefined): boolean => !!html && /data-buffer="<!--\(figma\)|data-buffer="[^"]{100,}"/i.test(html);

/**
 * Lakar internal clipboard (spec-clipboard-internal): envelope `{"$lakar":1,"nodes":[…]}` in text/plain.
 * `nodes` = raw Lakar node trees (ids included; the daemon replaces them). Written by `copySelection` as a
 * ClipboardItem with text/plain + image/png (other apps get the picture).
 */
export function lakarEnvelope(nodes: readonly unknown[], keyframes: Record<string, unknown> = {}, icons: Record<string, unknown> = {}, fonts: Record<string, unknown> = {}): string {
  const deps = { ...(Object.keys(keyframes).length ? { keyframes } : {}), ...(Object.keys(icons).length ? { icons } : {}), ...(Object.keys(fonts).length ? { fonts } : {}) };
  return JSON.stringify(Object.keys(deps).length ? { $lakar: 2, nodes, ...deps } : { $lakar: 1, nodes });
}

/** Document icons used by the copied nodes, put on the clipboard so pasting into another file keeps their drawings. */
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

/** Collect the custom keyframes definitions the copied nodes refer to (nodes, children, slots, overrides). */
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

/** Is text/plain a Lakar internal clipboard envelope? Check the marker without a full parse, then validate the structure. */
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

/** Copy/paste properties (Ctrl/⌘+Alt+C/V, Figma parity): `{"$lakarProps":1,"props":{…}}` in text/plain. */
export function lakarPropsEnvelope(props: Record<string, unknown>): string {
  return JSON.stringify({ $lakarProps: 1, props });
}

/** text/plain = Lakar properties envelope (not a node tree; it skips the paste route and becomes an update op). */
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

/** text/plain JSON of a .pen (pen.dev) node tree: an object/array with a string `type` property inside. */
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

/** Clipboard file that may be raster: MIME image/* or a common raster extension. The daemon decides the final format from magic bytes. */
export const isRasterFile = (f: { type: string; name: string }): boolean => f.type.startsWith('image/') || /\.(png|jpe?g|webp|gif|avif|bmp|tiff?|heic|heif)$/i.test(f.name);

/**
 * Paste pick from the clipboard (story 4 + spec-paste-design-tools): SVG first (file, then text), then the
 * Figma envelope (`data-buffer` kiwi), .pen JSON, then `text/html` with markup; otherwise undefined.
 */
export function clipboardPaste<F extends { type: string; name: string }>(input: {
  files: readonly F[];
  text: string | undefined;
  html: string | undefined;
  /** Base64 buffer from a custom MIME (application/x-figma-design, etc.) when the viewer reads it. */
  toolBuffer?: string | undefined;
}): { file: F; name: string | undefined } | { images: readonly F[] } | { text: string } | { html: string } | { figma: string } | { pen: string } | { lakar: string } | { capture: string; page: boolean } | undefined {
  // Lakar Capture extension: `text/html` carries its marker; `text/plain` is only a hint for other apps.
  const capture = readCapture(input.html);
  if (capture) return { capture: capture.payload, page: capture.mode === 'page' };
  if (input.toolBuffer) return { figma: input.toolBuffer };
  const svg = clipboardSvg(input);
  if (svg) return svg;
  if (isFigmaEnvelope(input.html)) return { figma: input.html! };
  // Lakar envelope before pen: its `nodes` match the isPenJson detection (typed objects).
  if (isLakarJson(input.text)) return { lakar: input.text! };
  // The properties envelope ($lakarProps) also matches isPenJson but is not a node tree; Ctrl+V ignores it (only Ctrl/⌘+Alt+V).
  if (isLakarPropsJson(input.text)) return undefined;
  if (isPenJson(input.text)) return { pen: input.text! };
  // HTML code copied from an editor/chat: text/plain holds the markup (text/html, if any, is only syntax coloring).
  if (htmlSource(input.text)) return { html: input.text! };
  const html = input.html?.trim() ? input.html : undefined;
  const images = input.files.filter(isRasterFile);
  // Copying an image from a browser: an image file + text/html with one <img>. That HTML only wraps the file, so paste it as an image.
  if (html && /<[a-z!]/i.test(html) && !(images.length && isImageOnly(html))) return { html };
  if (images.length) return { images };
  return undefined;
}

/** text/plain that is HTML code: starts with a tag/DOCTYPE/comment and has a closing tag or an empty tag. */
export function htmlSource(text: string | undefined): boolean {
  const s = text?.replace(/^\uFEFF/, '').trim() ?? '';
  return /^<(!doctype html|!--|[a-z][a-z0-9-]*[\s>/])/i.test(s) && /<\/[a-z][a-z0-9-]*\s*>|\/>\s*$/i.test(s);
}

/** Clipboard HTML that only wraps one <img> (meta/comments/fragment markers ignored). */
const isImageOnly = (html: string): boolean =>
  /^<img\b[^>]*>$/i.test(
    html
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/<\/?(html|head|body|meta)\b[^>]*>/gi, '')
      .trim(),
  );

/** "Undo paste" only while the paste entry is still on top of this window's undo stack. */
export const canUndoPaste = (undo: readonly unknown[], entry: unknown): boolean => entry !== undefined && undo[undo.length - 1] === entry;

/**
 * Paste without a toast (spec-shortcut-latency + spec-paste-raster-image): Lakar's own layers or a clean raster that
 * drops nothing. The result is already shown and selected; undo with Ctrl/⌘+Z. Imports from other tools and reports
 * with dropped items still get a toast because the report is informative.
 */
export const silentPaste = (r: PasteReport): boolean => (r.kind === 'lakar' || r.kind === 'image') && r.dropped.length === 0;

/** SVG file from the clipboard/drop. */
export const isSvgFile = (f: { type: string; name: string }): boolean => f.type === 'image/svg+xml' || /\.svg$/i.test(f.name);

/** Layer name from a file name (`rocket.svg` → `rocket`). */
export function fileLayerName(name: string): string | undefined {
  const s = name.replace(/\.svg$/i, '').trim();
  return s ? s.slice(0, 120) : undefined;
}

export const PASTE_NO_TARGET = 'Select a board or frame to paste into.';

type TreeNode = { id: string; type: string; children?: TreeNode[] };

/**
 * Paste target from the selection (last selected address): the selected board/frame itself, otherwise the nearest
 * ancestor container. An instance content address (`I/…`) uses the outermost instance; an instance is not a target, so go up to its parent.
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
        // Figma parity: pasting a copy of the selected frame puts it next to it (in its parent), not inside it.
        if (copied?.has(n.id)) continue;
        if (n.type === 'board' || n.type === 'frame') return { parentId: n.id };
      }
      // No container: a copy of the selected board → that board (the daemon puts the new board next to it); a free node
      // (v20) → the page, and the paste result is also a free node on the canvas.
      return chain[0]!.type === 'board' ? { parentId: chain[0]!.id } : { parentId: p.id };
    }
  }
  return { error: PASTE_NO_TARGET };
}

/** Deepest board/frame container that holds the point; instance content and composite addresses are skipped. */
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
 * Canvas paste target at a page point when nothing is selected (spec-paste-empty-target): the valid container under
 * the point if there is one; if the point is outside every container (or the page is still empty), the target is the page
 * itself in page coordinates, and the daemon creates/places a new board at that point. `boards` mode
 * (the clipboard holds boards) picks the top board as the coordinate anchor, not the deepest frame.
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

/** Does the Lakar internal clipboard envelope hold root boards (pasting a board → page sibling, spec-board-drop-sibling)? */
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

/** Toast/report title: "Pasted SVG as 4 paths" / "Pasted 14 layers from HTML" / "Pasted 8 layers from Figma". */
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
/** Most names listed in a toast; the rest are summed up as "N more". */
const TOAST_NAMES_MAX = 4;

/** Toast description: "Kept fill-rule, stroke caps and dashes. Not imported: filter, <mask> (no matching property)." */
export function pasteDescription(r: PasteReport): string {
  if (r.kind !== 'svg') {
    const [motion, clicks] = [pasteMotion(r), pasteClicks(r)];
    if (!motion) return htmlKept(r);
    return clicks?.any ? `${motion.any ? `${motion.text} ` : ''}${clicks.text}` : motion.text;
  }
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

/** "Auto layout, text and 2 images kept as layers" (design rkIyP); with no details → "Layers kept". */
export function htmlKept(r: { autoLayout?: number; texts?: number; images?: number; vectors?: number }): string {
  const parts = [r.autoLayout ? 'auto layout' : '', r.texts ? 'text' : '', r.images ? plural(r.images, 'image') : '', r.vectors ? plural(r.vectors, 'vector') : ''].filter(Boolean);
  if (!parts.length) return 'Layers kept';
  const s = `${joinList(parts)} kept as layers`;
  return s[0]!.toUpperCase() + s.slice(1);
}

export type PasteReportItem = { icon: 'code' | 'paintbrush' | 'imageOff' | 'type'; what: string; why: string };

/** Report name for a truncated snapshot (daemon `paste/html.ts` TRUNCATED_NAME). */
const TRUNCATED_NAME = 'elements beyond the import limit';
/** Report name for characters no stored font can draw (daemon `paste/capture.ts`). */
const OTHER_LETTERS = 'other letters and symbols';
/** Drop reasons per kind (HTML report). */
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

/** What a playable import made of the site's motion: one sentence, and what does not move (one line per reason). */
export function pasteMotion(r: PasteReport): { text: string; any: boolean; still: PasteReportItem[] } | undefined {
  const m = r.kind === 'html' ? r.motion : undefined;
  if (!m || r.kind !== 'html') return undefined;
  const all = m.exact + m.approximated;
  const live = r.live?.length ?? 0;
  return {
    any: all > 0,
    text: all ? `${plural(all, 'animation')} added${m.approximated ? `, ${m.approximated} of them close to the original` : ''}. Press Play on the board to see ${all === 1 ? 'it' : 'them'}.` : 'No motion was found that Lakar can play.',
    still: [
      ...(live ? [{ icon: 'code' as const, what: plural(live, 'moving drawing'), why: 'Kept as a still image. Ask your agent to rebuild it as live code' }] : []),
      ...byReason(m.skipped),
    ],
  };
}

/** One line for everything that was left out for the same reason. */
function byReason(skipped: readonly { name: string; reason: string; count: number }[]): PasteReportItem[] {
  const reasons = new Map<string, string[]>();
  for (const s of skipped) reasons.set(s.reason, [...(reasons.get(s.reason) ?? []), s.count > 1 && !s.name.startsWith(`${s.count} `) ? `${s.count} × ${s.name}` : s.name]);
  return [...reasons].map(([reason, names]) => ({ icon: 'code' as const, what: names.join(', '), why: `${reason.slice(0, 1).toUpperCase()}${reason.slice(1)}` }));
}

/** What the buttons, tabs, menus and links of a playable import do, and which ones do nothing. */
export function pasteClicks(r: PasteReport): { text: string; any: boolean; still: PasteReportItem[] } | undefined {
  const c = r.kind === 'html' ? r.controls : undefined;
  if (!c) return undefined;
  const works = [...(c.working ? [plural(c.working, 'control')] : []), ...(c.links ? [plural(c.links, 'link')] : [])];
  const one = c.working + c.links === 1;
  return {
    any: works.length > 0,
    text: works.length ? `${works.join(' and ')} ${one ? 'works' : 'work'} like on the page. Press Play on the board to try ${one ? 'it' : 'them'}.` : 'No button, tab or menu of the page could be kept.',
    still: byReason(c.skipped),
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

/** "Not imported" rows of the Paste Report (w2am0). */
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

/** Report header description: "4 paths in “Icon / Rocket” · 1 change in History" / "Auto layout and text kept as layers · 1 change in History". */
export const pasteReportDescription = (r: PasteReport, layer: string): string =>
  r.kind === 'svg' ? `${plural(r.paths, 'path')} in “${layer}” · 1 change in History` : `${htmlKept(r)} · 1 change in History`;

/** "Copy report" text. */
export function pasteReportText(r: PasteReport, layer: string): string {
  const items = pasteReportItems(r);
  const lines = r.kind === 'svg' ? [pasteTitle(r), pasteReportDescription(r, layer), pasteDescription(r)] : [pasteTitle(r), pasteReportDescription(r, layer)];
  if (items.length) lines.push(`Not imported (${items.length}):`, ...items.map((i) => `- ${i.what}: ${i.why}`));
  const motion = pasteMotion(r);
  if (motion) lines.push(`Motion: ${motion.text}`, ...motion.still.map((i) => `- ${i.what}: ${i.why}`));
  const clicks = pasteClicks(r);
  if (clicks) lines.push(`Clicks: ${clicks.text}`, ...clicks.still.map((i) => `- ${i.what}: ${i.why}`));
  const check = fontsToCheck(r);
  if (check) lines.push(`Fonts to check: ${check.what} (${check.why})`);
  const notes = pasteReportNotes(r);
  if (notes.length) lines.push('Details:', ...notes.map((i) => `- ${i.what}: ${i.why}`));
  return lines.join('\n');
}

/** Root ids of a Lakar clipboard envelope (where the copy came from); not an envelope → empty. */
export function envelopeIds(content: string): Set<string> {
  try {
    const env = JSON.parse(content) as { nodes?: { id?: unknown }[] };
    return new Set((env.nodes ?? []).flatMap((n) => (n && typeof n.id === 'string' ? [n.id] : [])));
  } catch {
    return new Set();
  }
}

/** Content and paste route kind for a clipboard text pick (anything but files and images). */
export function pickPaste(pick: Exclude<NonNullable<ReturnType<typeof clipboardPaste>>, { file: unknown } | { images: unknown }>): { content: string; kind: 'svg' | 'html' | 'figma' | 'pen' | 'lakar' | 'capture'; page?: true } {
  if ('capture' in pick) return { content: pick.capture, kind: 'capture', ...(pick.page ? { page: true as const } : {}) };
  if ('lakar' in pick) return { content: pick.lakar, kind: 'lakar' };
  if ('pen' in pick) return { content: pick.pen, kind: 'pen' };
  if ('figma' in pick) return { content: pick.figma, kind: 'figma' };
  if ('html' in pick) return { content: pick.html, kind: 'html' };
  return { content: pick.text, kind: 'svg' };
}
