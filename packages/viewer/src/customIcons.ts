// Ikon milik dokumen di viewer (v25, spec-custom-icons): impor file/teks SVG, hitung pemakaian, dan pembangun op.
// Murni; importernya sama dengan tool agen (`@lakar/codegen/svg-import`), jadi web client tidak butuh daemon.
import { SvgImportError, iconNameFrom, importCustomIcon, type PasteDropped } from '@lakar/codegen/svg-import';
import { CUSTOM_ICONS_MAX, CUSTOM_ICON_LIB, findCustomIconUses, type CustomIcon, type DocOp, type LakarDocument } from '@lakar/schema';
import { opsFor, type DesignTarget } from './designModel';

export type IconTable = Readonly<Record<string, CustomIcon>>;
/** Satu SVG sumber: `name` = nama file, atau undefined untuk SVG yang ditempel. */
export type IconSource = { name: string | undefined; svg: string };
export type IconFailure = { name: string; reason: string };
export type IconImport = { icons: Record<string, CustomIcon>; /** Bagian SVG yang tidak ikut, per ikon. */ partial: { name: string; parts: string[] }[]; failed: IconFailure[] };

const REASON = {
  invalid: 'isn’t a valid SVG',
  empty: 'has no shapes Lakar can read',
  'too-complex': 'is too detailed for an icon',
} as const;

/** Bagian yang hilangnya tampak; `clipPath` bawaan ekspor Figma (kotak seukuran ikon) tidak dilaporkan. */
const PARTS: readonly [RegExp, string][] = [
  [/gradient|^fill$|^stroke$/i, 'gradients'],
  [/^<text|^<tspan/i, 'text'],
  [/^<image/i, 'images'],
  [/filter/i, 'effects'],
  [/mask/i, 'masks'],
  [/^<use|^<symbol/i, 'reused shapes'],
];
const partsOf = (dropped: readonly PasteDropped[]) => [...new Set(dropped.flatMap((d) => PARTS.find(([re]) => re.test(d.name))?.[1] ?? []))];

/** Teks clipboard berisi SVG (boleh didahului deklarasi XML atau komentar). */
export const isSvgText = (text: string): boolean => /^\s*(?:<\?xml[^>]*>\s*|<!DOCTYPE[^>]*>\s*|<!--[\s\S]*?-->\s*)*<svg[\s>]/i.test(text);

/** Impor SVG menjadi ikon bernama unik; yang gagal dilaporkan tanpa menahan yang lain. */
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

/** Ringkasan satu baris sesudah impor. */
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

/** Jumlah layer yang memakai tiap ikon. */
export function iconUsage(doc: LakarDocument): Map<string, number> {
  const out = new Map<string, number>();
  for (const u of findCustomIconUses(doc)) out.set(u.name, (out.get(u.name) ?? 0) + 1);
  return out;
}

/** Ukuran isi satu permintaan ops; di bawah batas body daemon (1 MB). */
const BATCH_BYTES = 700 * 1024;

/** Op `setIcons`, dipecah supaya impor banyak file tidak melewati batas satu permintaan. */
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

/** Ganti ikon layer terpilih; nama layer bawaan ikut, versi pustaka lama dibuang. Isi instance (alamat `a/b`) tidak diganti namanya. */
export const changeIcon = (targets: readonly DesignTarget[], icon: { lib: string; icon: string }): DocOp[] =>
  opsFor(targets, (t) => ({ lib: icon.lib, icon: icon.icon, version: null, ...(!t.id.includes('/') && t.name === defaultName(t.stored) ? { name: defaultName(icon) } : {}) }));

export const isCustomIcon = (lib: unknown): boolean => lib === CUSTOM_ICON_LIB;
/** Ikon multiwarna: `color` layer tidak berpengaruh. */
export const keepsOwnColors = (icon: CustomIcon | undefined): boolean => !!icon && !icon.paths.some((p) => p.fill === 'currentColor' || p.stroke === 'currentColor');
