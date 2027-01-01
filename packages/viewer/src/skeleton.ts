// Skeleton placeholders on the canvas (spec-skeleton-live-build, design section 04 "Skeleton build"). Pure, no DOM:
// a board's list of `[Skeleton] …` placeholders and the shadow root CSS drawing them. This style belongs to the viewer only:
// the document, daemon render, PNG export, and codegen treat placeholders as ordinary frames without extra style.
import { isSkeletonName, SKELETON_PREFIX, type ResolvedBoardNode, type ResolvedChildNode } from '@lakar/schema';

/** The skeleton fades when filled in place, together with the build line descending over its region (spec-agent-scan-build). */
export const SKELETON_FILL_MS = 600;
const EASE = 'cubic-bezier(.16,1,.3,1)';

/** `short` = shorter than `SKELETON_SHORT_PX` (e.g. a navbar): the label is centered vertically so it stays inside the box. */
export type SkeletonEntry = { id: string; label: string; short?: true };
export const SKELETON_SHORT_PX = 120;

/** Placeholder label: name without the `[Skeleton] ` prefix and without the `Section / ` convention (`Seksi / ` in older files). */
export const skeletonLabel = (name: string): string => name.slice(SKELETON_PREFIX.length).replace(/^(?:Section|Seksi) \/ /, '').trim() || 'Section';

/** Topmost placeholders of a board (document order); contents inside a placeholder are not counted. */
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

/** CSS string (`content` value): quotes, backslashes, and newlines are escaped. */
const cssString = (s: string): string => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/[\r\n]+/g, ' ')}"`;
const sel = (id: string): string => `[data-lakar-id=${cssString(id)}]`;

/** Counter-zoom scale for skeleton lines and labels (host has `transform: scale(zoom)`): stays ± screen size. */
export const skeletonScale = (zoom: number): number => Math.min(4, Math.max(1, Math.round(1 / zoom)));

/**
 * Board shadow root CSS: placeholder = tint + dashed line + section name label (`::before`). Its color is
 * `--lakar-skel` and scale `--lakar-skel-k` (set by Canvas on the host while Generating: agent session color and
 * `skeletonScale`); without them the leftover skeleton is neutral grey. The scan motion is drawn by AgentLayer, not here.
 * `filled` = ids that were placeholders on the previous mount and are now filled: their skeleton fades once.
 * Reduced motion → no fade. Empty when there is nothing to draw.
 */
export function skeletonCss(entries: readonly SkeletonEntry[], filled: readonly string[] = []): string {
  if (!entries.length && !filled.length) return '';
  const ink = 'var(--lakar-skel,#667085)';
  const px = (n: number) => `calc(${n}px*var(--lakar-skel-k,1))`;
  // 5px inside the node edge: adjacent sections do not stack two lines.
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
 * Newly filled ids: placeholders in the previous mount that are still on the board but no longer placeholders.
 * `present` = ids of nodes on the board now.
 */
export function filledSince(prev: ReadonlySet<string>, now: readonly SkeletonEntry[], present: (id: string) => boolean): string[] {
  const still = new Set(now.map((e) => e.id));
  return [...prev].filter((id) => !still.has(id) && present(id));
}
