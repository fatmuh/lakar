// Placeholder skeleton di canvas (spec-skeleton-live-build, desain bagian 04 "Skeleton build"). Murni, tanpa DOM:
// daftar placeholder `[Skeleton] …` sebuah board dan CSS shadow root yang menggambarnya. Gaya ini hanya milik viewer:
// dokumen, render daemon, ekspor PNG, dan codegen memperlakukan placeholder sebagai frame biasa tanpa gaya tambahan.
import { isSkeletonName, SKELETON_PREFIX, type ResolvedBoardNode, type ResolvedChildNode } from '@lakar/schema';

/** Kerangka memudar saat diisi di tempat, bersamaan dengan garis build menuruni wilayahnya (spec-agent-scan-build). */
export const SKELETON_FILL_MS = 600;
const EASE = 'cubic-bezier(.16,1,.3,1)';

/** `short` = lebih pendek dari `SKELETON_SHORT_PX` (mis. navbar): label dipusatkan vertikal supaya tidak keluar kotak. */
export type SkeletonEntry = { id: string; label: string; short?: true };
export const SKELETON_SHORT_PX = 120;

/** Label placeholder: nama tanpa prefiks `[Skeleton] ` and without the `Section / ` convention (`Seksi / ` in older files). */
export const skeletonLabel = (name: string): string => name.slice(SKELETON_PREFIX.length).replace(/^(?:Section|Seksi) \/ /, '').trim() || 'Section';

/** Placeholder teratas board (urutan dokumen); isi di dalam placeholder tidak dihitung. */
export function skeletonEntries(board: ResolvedBoardNode | undefined): SkeletonEntry[] {
  const out: SkeletonEntry[] = [];
  const walk = (kids: readonly ResolvedChildNode[]) => {
    for (const c of kids) {
      if (isSkeletonName(c.name)) {
        const { height, minHeight } = c as { height?: unknown; minHeight?: unknown };
        const h = typeof height === 'number' ? height : minHeight;
        out.push({ id: c.id, label: skeletonLabel(c.name), ...(typeof h === 'number' && h < SKELETON_SHORT_PX ? { short: true as const } : {}) });
      } else if (c.type === 'frame') walk(c.children);
    }
  };
  if (board) walk(board.children);
  return out;
}

/** String CSS (konten `content`): kutip, backslash, dan baris baru di-escape. */
const cssString = (s: string): string => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/[\r\n]+/g, ' ')}"`;
const sel = (id: string): string => `[data-lakar-id=${cssString(id)}]`;

/** Skala balik zoom untuk garis dan label kerangka (host ber-`transform: scale(zoom)`): tetap ± ukuran layar. */
export const skeletonScale = (zoom: number): number => Math.min(4, Math.max(1, Math.round(1 / zoom)));

/**
 * CSS shadow root board: placeholder = tint + garis putus-putus + label nama seksi (`::before`). Warnanya
 * `--lakar-skel` dan skalanya `--lakar-skel-k` (diset Canvas di host selama Generating: warna sesi agen dan
 * `skeletonScale`); tanpa itu kerangka yang tertinggal abu-abu netral. Gerak scan digambar AgentLayer, bukan di sini.
 * `filled` = id yang pada mount sebelumnya masih placeholder dan kini sudah diisi: kerangkanya memudar sekali.
 * Reduced motion → tanpa pudar. Kosong bila tidak ada yang perlu digambar.
 */
export function skeletonCss(entries: readonly SkeletonEntry[], filled: readonly string[] = []): string {
  if (!entries.length && !filled.length) return '';
  const ink = 'var(--lakar-skel,#667085)';
  const px = (n: number) => `calc(${n}px*var(--lakar-skel-k,1))`;
  // Masuk 5px dari tepi node: seksi yang bersebelahan tidak menumpuk dua garis.
  const base =
    `content:"";position:absolute;inset:${px(5)};box-sizing:border-box;border:${px(1)} dashed color-mix(in srgb,${ink} 55%,transparent);border-radius:${px(4)};overflow:hidden;` +
    `background:color-mix(in srgb,${ink} 5%,transparent);pointer-events:none`;
  const rules: string[] = ['@keyframes lakar-skel-out{from{opacity:1}to{opacity:0}}'];
  for (const e of entries) {
    const s = sel(e.id);
    rules.push(`${s}{overflow:hidden}`, `${s}::before{${base};content:${cssString(e.label)};${e.short ? `inset:${px(3)} ${px(5)};display:flex;align-items:center;padding:0 ${px(8)}` : `padding:${px(6)} ${px(8)}`};font:500 ${px(11)}/1.3 Inter,system-ui,sans-serif;color:${ink}}`);
  }
  for (const id of filled) rules.push(`${sel(id)}::before{${base};animation:lakar-skel-out ${SKELETON_FILL_MS}ms ${EASE} forwards}`);
  if (filled.length) rules.push(`@media (prefers-reduced-motion:reduce){${filled.map((id) => `${sel(id)}::before`).join(',')}{display:none;animation:none}}`);
  return rules.join('\n');
}

/**
 * Id yang baru diisi: placeholder di mount sebelumnya yang masih ada di board tetapi tidak lagi placeholder.
 * `present` = id node yang ada di board sekarang.
 */
export function filledSince(prev: ReadonlySet<string>, now: readonly SkeletonEntry[], present: (id: string) => boolean): string[] {
  const still = new Set(now.map((e) => e.id));
  return [...prev].filter((id) => !still.has(id) && present(id));
}
