// SVG → ikon milik dokumen (v25, spec-custom-icons). Memakai importer paste SVG (transform dipanggang, paint bertipe,
// yang tidak terpetakan dilaporkan), lalu memutuskan apakah ikon mengikuti warna node. Murni; dipakai viewer, web
// client, dan daemon.
import { CUSTOM_ICON_DATA_MAX, CUSTOM_ICON_NAME_MAX, CUSTOM_ICON_PATHS_MAX, CustomIcon, type CustomIconPath } from '@lakar/schema';
import { SvgImportError, importSvg, type ImportedNode, type PasteDropped } from './svg.js';

export type CustomIconImport = {
  icon: CustomIcon;
  /** Satu warna: `color` node icon mengganti warnanya. Multiwarna: warna SVG dipertahankan. */
  recolorable: boolean;
  /** Bagian SVG yang tidak didukung (gradien, filter, teks, …). */
  dropped: PasteDropped[];
  /** Nama dari `<title>` atau `id` SVG, bila ada. */
  title?: string;
};

type Stroke = { color: string; width: number };

/** Nama ikon yang sah dari nama file/judul: `Logo Kopi.svg` → `logo-kopi`; kosong → `icon`. */
export function iconNameFrom(raw: string | undefined, taken: (name: string) => boolean = () => false): string {
  const base =
    (raw ?? '')
      .replace(/\.svg$/i, '')
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9_]+/g, '-')
      .replace(/^[-_]+|[-_]+$/g, '')
      .slice(0, CUSTOM_ICON_NAME_MAX - 4)
      .replace(/[-_]+$/, '') || 'icon';
  if (!taken(base)) return base;
  for (let n = 2; ; n++) if (!taken(`${base}-${n}`)) return `${base}-${n}`;
}

const round = (n: number) => +n.toFixed(4);

/** SVG → ikon dokumen. Rusak, tanpa bentuk yang terlihat, atau terlalu rumit → SvgImportError. */
export function importCustomIcon(svg: string): CustomIconImport {
  const r = importSvg(svg, {});
  const shapes: ImportedNode[] = r.node.type === 'path' ? [r.node] : (r.node.children ?? []);
  const visible = shapes.filter((n) => (n.fills as unknown[] | undefined)?.length || n.stroke);
  if (!visible.length) throw new SvgImportError('tidak ada bentuk yang terlihat di SVG ini (gradien, gambar, dan teks tidak didukung)', 'empty');
  if (visible.length > CUSTOM_ICON_PATHS_MAX) throw new SvgImportError(`ikon terlalu rumit: ${visible.length} bentuk (maks ${CUSTOM_ICON_PATHS_MAX})`, 'too-complex');
  const viewBox = visible[0]!.viewBox as [number, number, number, number];
  // Importer menulis panjang stroke dalam px kotak hasil; ikon menyimpannya dalam satuan viewBox.
  const scale = Math.min((visible[0]!.width as number) / viewBox[2], (visible[0]!.height as number) / viewBox[3]);
  const unit = (v: number) => round(v / scale);

  const colors = new Set<string>();
  const paint = (c: string) => {
    colors.add(c.toUpperCase());
    return c.toUpperCase();
  };
  const paths = visible.map((n): CustomIconPath => {
    const fill = (n.fills as { color: string }[] | undefined)?.[0]?.color;
    const stroke = n.stroke as Stroke | undefined;
    const svgAttrs = (n.svg ?? {}) as Record<string, string>;
    const num = (k: string) => (svgAttrs[k] === undefined ? undefined : Number(svgAttrs[k]));
    const entries: [keyof CustomIconPath, unknown][] = [
      ['d', n.d],
      ['fill', fill && paint(fill)],
      ['fillRule', fill && n.fillRule],
      ['fillOpacity', fill && num('fill-opacity')],
      ['opacity', n.opacity],
    ];
    if (stroke) {
      entries.push(
        ['stroke', paint(stroke.color)],
        ['strokeWidth', unit(stroke.width)],
        ['strokeLinecap', n.strokeLinecap],
        ['strokeLinejoin', n.strokeLinejoin],
        ['strokeMiterlimit', n.strokeMiterlimit],
        ['strokeDasharray', (n.strokeDasharray as number[] | undefined)?.map(unit)],
        ['strokeDashoffset', num('stroke-dashoffset') === undefined ? undefined : unit(num('stroke-dashoffset')!)],
        ['strokeOpacity', num('stroke-opacity')],
      );
    }
    return Object.fromEntries(entries.filter(([, v]) => v !== undefined)) as CustomIconPath;
  });

  const recolorable = colors.size === 1;
  const only = [...colors][0]!;
  const icon = {
    viewBox,
    paths: recolorable ? paths.map((p) => ({ ...p, ...(p.fill ? { fill: 'currentColor' as const } : {}), ...(p.stroke ? { stroke: 'currentColor' as const } : {}) })) : paths,
    // Hitam adalah warna bawaan node icon; warna lain disimpan supaya ikon tampil seperti aslinya.
    ...(recolorable && only !== '#000000' ? { color: only } : {}),
  };
  const parsed = CustomIcon.safeParse(icon);
  if (!parsed.success) {
    const size = paths.reduce((n, p) => n + p.d.length, 0);
    throw new SvgImportError(size > CUSTOM_ICON_DATA_MAX ? `ikon terlalu besar: data gambar maks ${CUSTOM_ICON_DATA_MAX / 1024} KB` : `ikon tidak bisa disimpan: ${parsed.error.issues[0]?.message ?? 'bentuk tidak sah'}`, size > CUSTOM_ICON_DATA_MAX ? 'too-complex' : 'invalid');
  }
  return { icon: parsed.data, recolorable, dropped: r.dropped, ...(r.node.name !== 'SVG' && !/^Path \d+$/.test(r.node.name) ? { title: r.node.name } : {}) };
}
