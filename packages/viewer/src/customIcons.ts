// Document-owned icons in the viewer (v25, spec-custom-icons): import SVG files/text, count usage, and build ops.
// Pure; the importer is the same as the agent tool's (`@lakar/codegen/svg-import`), so the web client needs no daemon.
import { SvgImportError, iconNameFrom, importCustomIcon, type PasteDropped } from '@lakar/codegen/svg-import';
import { CUSTOM_ICONS_MAX, CUSTOM_ICON_LIB, findCustomIconUses, type CustomIcon, type DocOp, type LakarDocument } from '@lakar/schema';
import { opsFor, type DesignTarget } from './designModel';

export type IconTable = Readonly<Record<string, CustomIcon>>;
/** One source SVG: `name` = file name, or undefined for a pasted SVG. */
export type IconSource = { name: string | undefined; svg: string };
export type IconFailure = { name: string; reason: string };
export type IconImport = { icons: Record<string, CustomIcon>; /** SVG parts left out, per icon. */ partial: { name: string; parts: string[] }[]; failed: IconFailure[] };

const REASON = {
  invalid: 'isn’t a valid SVG',
  empty: 'has no shapes Lakar can read',
  'too-complex': 'is too detailed for an icon',
} as const;

/** Parts whose loss is visible; Figma export's built-in `clipPath` (an icon sized box) is not reported. */
const PARTS: readonly [RegExp, string][] = [
  [/gradient|^fill$|^stroke$/i, 'gradients'],
  [/^<text|^<tspan/i, 'text'],
  [/^<image/i, 'images'],
  [/filter/i, 'effects'],
  [/mask/i, 'masks'],
  [/^<use|^<symbol/i, 'reused shapes'],
];
const partsOf = (dropped: readonly PasteDropped[]) => [...new Set(dropped.flatMap((d) => PARTS.find(([re]) => re.test(d.name))?.[1] ?? []))];

/** Clipboard text containing SVG (an XML declaration or comments may come first). */
export const isSvgText = (text: string): boolean => /^\s*(?:<\?xml[^>]*>\s*|<!DOCTYPE[^>]*>\s*|<!--[\s\S]*?-->\s*)*<svg[\s>]/i.test(text);

/** Import SVGs as uniquely named icons; failures are reported without holding back the others. */
export function importIcons(sources: readonly IconSource[], existing: IconTable): IconImport {
  const out: IconImport = { icons: {}, partial: [], failed: [] };
  const room = CUSTOM_ICONS_MAX - Object.keys(existing).length;
  for (const s of sources) {
    const label = s.name ?? 'The pasted SVG';
    if (Object.keys(out.icons).length >= room) {
      out.failed.push({ name: label, reason: `doesn’t fit: a file holds up to ${CUSTOM_ICONS_MAX} icons` });
      continue;
    }
    try {
      const r = importCustomIcon(s.svg);
      const name = iconNameFrom(s.name ?? r.title, (n) => Object.hasOwn(existing, n) || Object.hasOwn(out.icons, n));
      out.icons[name] = r.icon;
      const parts = partsOf(r.dropped);
      if (parts.length) out.partial.push({ name, parts });
    } catch (e) {
      if (!(e instanceof SvgImportError)) throw e;
      out.failed.push({ name: label, reason: REASON[e.reason] });
    }
  }
  return out;
}

const list = (names: readonly string[]) => (names.length <= 2 ? names.join(' and ') : `${names.slice(0, 2).join(', ')} and ${names.length - 2} more`);

/** One line summary after the import. */
export function importSummary(r: IconImport): { text: string; error: boolean } {
  const names = Object.keys(r.icons);
  const text = [
    names.length ? `Added ${list(names)}.` : '',
    ...r.failed.slice(0, 2).map((f) => `${f.name} ${f.reason}.`),
    r.failed.length > 2 ? `${r.failed.length - 2} more files were skipped.` : '',
    r.partial.length ? `Left out of ${list(r.partial.map((p) => p.name))}: ${[...new Set(r.partial.flatMap((p) => p.parts))].join(', ')}.` : '',
  ];
  return { text: text.filter(Boolean).join(' '), error: r.failed.length > 0 };
}

/** Number of layers using each icon. */
export function iconUsage(doc: LakarDocument): Map<string, number> {
  const out = new Map<string, number>();
  for (const u of findCustomIconUses(doc)) out.set(u.name, (out.get(u.name) ?? 0) + 1);
  return out;
}

/** Content size of one ops request; below the daemon body limit (1 MB). */
const BATCH_BYTES = 700 * 1024;

/** `setIcons` ops, split so that importing many files does not exceed the limit of one request. */
export function addIconBatches(icons: Readonly<Record<string, CustomIcon>>): DocOp[][] {
  const out: DocOp[][] = [];
  let batch: Record<string, CustomIcon> = {};
  let size = 0;
  const flush = () => {
    if (Object.keys(batch).length) out.push([{ op: 'setIcons', icons: batch }]);
    batch = {};
    size = 0;
  };
  for (const [name, icon] of Object.entries(icons)) {
    const n = JSON.stringify(icon).length;
    if (size + n > BATCH_BYTES) flush();
    batch[name] = icon;
    size += n;
  }
  flush();
  return out;
}

const defaultName = (n: { lib?: unknown; icon?: unknown }) => `Icon / ${String(n.lib)} / ${String(n.icon)}`;

/** Change the icon of the selected layers; default layer names follow, the old library version is dropped. Instance contents (address `a/b`) are not renamed. */
export const changeIcon = (targets: readonly DesignTarget[], icon: { lib: string; icon: string }): DocOp[] =>
  opsFor(targets, (t) => ({ lib: icon.lib, icon: icon.icon, version: null, ...(!t.id.includes('/') && t.name === defaultName(t.stored) ? { name: defaultName(icon) } : {}) }));

export const isCustomIcon = (lib: unknown): boolean => lib === CUSTOM_ICON_LIB;
/** Multicolor icon: the layer's `color` has no effect. */
export const keepsOwnColors = (icon: CustomIcon | undefined): boolean => !!icon && !icon.paths.some((p) => p.fill === 'currentColor' || p.stroke === 'currentColor');
