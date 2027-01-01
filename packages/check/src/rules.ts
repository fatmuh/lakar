// G0 rules (AD-8): one function per rule. Input: resolved board + render measurements. Pure.
import {
  CUSTOM_ICON_LIB,
  COMPONENT_SIZES,
  CONTRAST_MIN,
  CONTROL_PREFIXES,
  DISPLAY_SIZES,
  ICON_GROUP_LABEL_MAX,
  FORBIDDEN_EXEMPT,
  forbiddenPhrasesIn,
  G0_RULES,
  HOME_INDICATOR_INSET,
  instanceIssues,
  isSkeletonName,
  KPI_LINE_HEIGHT_RATIO,
  KPI_SIZES,
  PARAGRAPH_MIN,
  PARAGRAPH_MIN_IN_CARD,
  SCRIM_MIN_ALPHA,
  SKELETON_PREFIX,
  SPACING_VALUES,
  textContrastMin,
  TOUCH_MIN,
  TYPE_SCALE,
  type Finding,
  type FindingFix,
  type ResolvedDocument,
  type ResolvedFill,
  type ResolvedTextNode as TextNode,
} from '@lakar/schema';
import { cpLabel, codePoints, emojiIn, GLYPH_ICON, graphemes, isEmojiGrapheme, leadingIconGlyph, onlyIconGlyphs } from './glyphs.js';
import { mapPadding, nearestOf, patchFix, remove, scaleLineHeight, snapComponent, snapSpacing, update } from './fixes.js';
import {
  ancestors,
  area,
  bottom,
  contains,
  descendants,
  inkRect,
  union,
  isFlowChild,
  named,
  num,
  quote,
  right,
  TOLERANCE,
  intersect,
  visibleRect,
  type BoardContext,
  type Container,
  type Rect,
} from './tree.js';
import type { ResolvedChildNode as ChildNode, ResolvedFrameNode as FrameNode } from '@lakar/schema';

/** Optional structured fix (spec-check-autofix): a safe `fix` and/or `suggestions`; empty → no field. */
type FixExtra = { fix?: FindingFix | undefined; suggestions?: (FindingFix | undefined)[] | undefined };

const finding = (rule: Finding['rule'], level: Finding['level'], n: { id: string; name: string }, detail: string, expected: string, extra?: FixExtra): Finding => {
  const out: Finding = { level, rule, nodeId: n.id, nodeName: n.name, detail, expected };
  if (extra?.fix) out.fix = extra.fix;
  const sugg = extra?.suggestions?.filter((x): x is FindingFix => x !== undefined);
  if (sugg?.length) out.suggestions = sugg;
  return out;
};

const texts = (ctx: BoardContext): TextNode[] => ctx.nodes.filter((n): n is TextNode => n.type === 'text');

// ---------------------------------------------------------------------------
// LC-01a · emoji
// ---------------------------------------------------------------------------

/** Text without emoji; double spaces collapsed, ends trimmed. */
const withoutEmoji = (content: string): string =>
  graphemes(content)
    .filter((g) => !isEmojiGrapheme(g))
    .join('')
    .replace(/ {2,}/g, ' ')
    .trim();
/** Text without the leading icon glyph and the space after it. */
const withoutLeadingGlyph = (content: string, grapheme: string): string => content.slice(content.indexOf(grapheme) + grapheme.length).replace(/^ +/, '');
/** Suggestion to replace the text content; empty or unchanged content → no suggestion. */
const contentFix = (label: string, t: TextNode, content: string): FindingFix | undefined =>
  content.trim() === '' || content === t.content ? undefined : patchFix(label, t.id, { content });

export function lc01a(ctx: BoardContext): Finding[] {
  const out: Finding[] = [];
  for (const t of texts(ctx)) {
    if (t.fallback) continue; // imported text, drawn with the computer's own font on purpose
    const found = [...new Set(emojiIn(t.content))];
    if (!found.length) continue;
    const list = found
      .slice(0, 3)
      .map((g) => `${JSON.stringify(g)} ${codePoints(g).map(cpLabel).join(' ')}`)
      .join(', ');
    const more = found.length > 3 ? ` (+${found.length - 3} more)` : '';
    out.push(finding('LC-01a', 'error', t, `emoji ${list}${more} in ${quote(t.content)}`, 'remove the emoji; use an icon node for icons (icon_search)', { suggestions: [contentFix('Remove emoji', t, withoutEmoji(t.content))] }));
  }
  return out;
}

// ---------------------------------------------------------------------------
// LC-01b · Unicode glyph used as an icon
// ---------------------------------------------------------------------------

export function lc01b(ctx: BoardContext): Finding[] {
  const out: Finding[] = [];
  for (const t of texts(ctx)) {
    if (t.fallback) continue;
    const g = leadingIconGlyph(t.content);
    if (!g) continue;
    const icon = GLYPH_ICON[String.fromCodePoint(g.codePoint)];
    out.push(
      finding(
        'LC-01b',
        'error',
        t,
        `glyph ${JSON.stringify(String.fromCodePoint(g.codePoint))} ${cpLabel(g.codePoint)} used as an icon in ${quote(t.content)}`,
        `remove the glyph; use an icon node${icon ? ` (e.g. lucide ${icon})` : ''} through icon_search`,
        { suggestions: [onlyIconGlyphs(t.content) ? undefined : contentFix('Remove glyph', t, withoutLeadingGlyph(t.content, g.grapheme))] },
      ),
    );
  }
  return out;
}

// ---------------------------------------------------------------------------
// LC-02a · cut off by a clip
// ---------------------------------------------------------------------------

const SIDES = ['left', 'top', 'right', 'bottom'] as const;

function overflow(n: Rect, p: Rect): Record<(typeof SIDES)[number], number> {
  return { left: p.x - n.x, top: p.y - n.y, right: right(n) - right(p), bottom: bottom(n) - bottom(p) };
}

export function lc02a(ctx: BoardContext): Finding[] {
  const crops = ctx.nodes.filter((n): n is FrameNode => n.type === 'frame' && named(n, 'Crop /'));
  const freeCrops = new Set(crops.slice(0, 2).map((c) => c.id));
  const out: Finding[] = [];
  /** `path` = nodes from clip P (inclusive) to the parent of the node being checked (inclusive). */
  const walk = (children: readonly ChildNode[], clip: Container, clipRect: Rect, path: readonly Container[], suppressed: boolean) => {
    for (const n of children) {
      let reported = false;
      const r = ctx.bounds.get(n.id);
      if (!suppressed && r && area(r) > 0) {
        let h = false;
        let v = false;
        let extraCrop: FrameNode | undefined;
        for (const p of path) {
          if (p.type !== 'frame') continue;
          if (named(p, 'Crop /')) {
            if (freeCrops.has(p.id)) h = v = true;
            else extraCrop ??= p;
          }
          if (named(p, 'Scroll /')) v = true;
          if ((p.rotation ?? 0) !== 0) h = v = true;
        }
        const o = overflow(r, clipRect);
        const sides = SIDES.filter((s) => o[s] > TOLERANCE && !((s === 'left' || s === 'right') ? h : v));
        if (sides.length) {
          reported = true;
          const crop = extraCrop ? `; "${extraCrop.name}" is the 3rd or later Crop (max 2 Crops per board) so it does not exempt` : '';
          out.push(
            finding(
              'LC-02a',
              'error',
              n,
              `sticks out of clip ${clip.name} (${clip.id}) ${sides.map((s) => `${num(o[s])}px on the ${s}`).join(', ')}${crop}`,
              `fully inside ${clip.name}; shrink or move the node (intentional cut: frame "Crop / …", max 2 per board)`,
            ),
          );
        }
      }
      if (n.type === 'frame') {
        if (n.clip === true) {
          const nr = ctx.bounds.get(n.id);
          if (nr) walk(n.children, n, nr, [n], false);
        } else walk(n.children, clip, clipRect, [...path, n], suppressed || reported);
      }
    }
  };
  walk(ctx.board.children, ctx.board, ctx.boardRect, [ctx.board], false);
  return out;
}

// ---------------------------------------------------------------------------
// LC-05 · text < 12px
// ---------------------------------------------------------------------------

export const MIN_TEXT_SIZE = 12;

/**
 * Suggests text size `size` + the line-height of that size's scale token (if any), also for text without a stored line-height:
 * the default render line-height (≈ 1.2 × size) outside the tokens would trigger a new LC-08 (smoke spec-check-autofix).
 */
function sizeFix(t: TextNode, size: number): FindingFix {
  const lh = scaleLineHeight(size);
  return patchFix(`Size ${num(size)}`, t.id, { size, ...(lh !== undefined ? { lineHeight: lh } : {}) });
}

export function lc05(ctx: BoardContext): Finding[] {
  return texts(ctx)
    .filter((t) => t.size < MIN_TEXT_SIZE && t.content.trim() !== '')
    .map((t) => finding('LC-05', 'error', t, `size ${num(t.size)}px`, `≥ ${MIN_TEXT_SIZE}`, { suggestions: [sizeFix(t, MIN_TEXT_SIZE)] }));
}

// ---------------------------------------------------------------------------
// LC-12 · board size and position (warning)
// ---------------------------------------------------------------------------

/**
 * Default size per `screen` when there is no `expectedSize`. Empty `heights` = free height; `minHeight` = minimum
 * height (mobile: one long scrolling board is valid, height ≥ 844).
 */
export const SCREEN_SIZES = {
  mobile: { width: 390, heights: [], minHeight: 844 },
  app: { width: 1440, heights: [900, 1024], minHeight: 0 },
  landing: { width: 1440, heights: [], minHeight: 0 },
} as const satisfies Record<string, { width: number; heights: readonly number[]; minHeight: number }>;

/** Other valid phone widths for `screen:'mobile'` (360, 375, 412, 430, …) and their minimum screen height. */
const PHONE_WIDTHS = { min: 320, max: 480, minHeight: 560 };
/** Long mobile board: space left below the main content (to the bottom zone or board edge) > 32 px → suggest the fitting height. */
export const FIT_SLACK_MAX = 32;
/** Distance of the last content to the bottom zone / board edge used to compute the fitting height (px). */
export const FIT_CLEARANCE = 24;
/**
 * Landing board (spec-board-height-fit): board height = content bottom; empty space below the last flow child > 8 px
 * (after the bottom padding of full-height wrappers) → suggest the fitting height. `[WIP] ` boards are skipped (sections still coming).
 */
export const LANDING_SLACK_MAX = 8;
/** Gap between boards for the LC-12 "move" suggestion (= default `place` gap). */
const BOARD_GAP = 80;
/** Name prefix of boards still being built (core.md). */
const WIP_PREFIX = '[WIP] ';

/**
 * Content bottom of a landing board (px, relative to the board). Start at the board, take the lowest flow child; when that child is a full-height
 * wrapper (frame `height:'fill'` with top-aligned content), go down to its lowest flow child and add the wrapper bottom
 * padding. Any other child (hug, or a frame with a numeric height) = content, padding included. No flow child → undefined.
 */
const topAligned = (f: FrameNode): boolean =>
  f.layout === 'column' ? (f.justify ?? 'start') === 'start' : f.layout === 'row' ? f.align === undefined || f.align === 'start' || f.align === 'stretch' : false;

function stackBottom(ctx: BoardContext): number | undefined {
  const lastFlow = (c: Container): { node: ChildNode; rect: Rect } | undefined => {
    let last: { node: ChildNode; rect: Rect } | undefined;
    for (const k of c.children) {
      if (!isFlowChild(c, k)) continue;
      const r = ctx.bounds.get(k.id);
      if (!r || area(r) <= 0) continue;
      if (!last || bottom(r) > bottom(last.rect)) last = { node: k, rect: r };
    }
    return last;
  };
  let pad = 0;
  let last = lastFlow(ctx.board);
  while (last) {
    const k = last.node;
    // Full-height wrapper: `height:'fill'`, or a fixed height spanning from the top to the board bottom edge.
    // A fixed-height section that happens to touch the bottom edge (footer 300) = content, not unwrapped.
    const r = last.rect;
    // Only `height:'fill'` counts as a wrapper: a frame with a numeric height (hero 900 on a 900 board) = a whole section.
    // A wrapper whose content is not top-aligned (column justify ≠ start, row align center/end, grid) counts as content:
    // its gaps are shared out, so the bottom of the last child is not the content bottom.
    const wrapper = k.type === 'frame' && bottom(r) >= ctx.boardRect.height - TOLERANCE && k.height === 'fill' && topAligned(k);
    if (!wrapper) return bottom(r) + pad;
    const inner = lastFlow(k as FrameNode);
    if (!inner) return bottom(last.rect) + pad;
    pad += paddingOf(k as FrameNode).b;
    last = inner;
  }
  return undefined;
}

const near = (a: number, b: number) => Math.abs(a - b) <= TOLERANCE;

/** Bottom of the board's main content: last flow child of the main container (the board's largest flow child, or the board), going down through transparent wrappers. */
function contentBottom(ctx: BoardContext, zone: BottomZone | undefined): number | undefined {
  const { board } = ctx;
  const excluded = new Set<string>();
  for (const n of [...(zone?.members.map((m) => m.node) ?? []), ...ctx.nodes.filter(isChrome)]) {
    excluded.add(n.id);
    for (const d of descendants(n)) excluded.add(d.id);
  }
  let best: { node: Container; rect: Rect } | undefined;
  for (const c of board.children) {
    if (c.type !== 'frame' || !isFlowChild(board, c) || excluded.has(c.id)) continue;
    const r = ctx.bounds.get(c.id);
    if (r && (!best || area(r) > area(best.rect))) best = { node: c, rect: r };
  }
  const lastOf = (c: Container): { node: ChildNode; rect: Rect } | undefined => {
    let last: { node: ChildNode; rect: Rect } | undefined;
    for (const k of c.children) {
      if (!isFlowChild(c, k) || excluded.has(k.id)) continue;
      const r = ctx.bounds.get(k.id);
      if (!r || area(r) <= 0) continue;
      if (!last || bottom(r) > bottom(last.rect)) last = { node: k, rect: r };
    }
    return last;
  };
  // A full-height main container (screen background) is not content: judge its children.
  let last = best && best.rect.height >= ctx.boardRect.height - TOLERANCE ? lastOf(best.node) : lastOf(board);
  for (let k = last?.node; last && k && k.type === 'frame' && !hasFills(k) && !hasStroke(k); ) {
    const inner = lastOf(k);
    if (!inner) break;
    last = inner;
    k = inner.node;
  }
  return last ? bottom(last.rect) : undefined;
}

/**
 * Board height for cross-board geometry (LC-12 collisions): a number as is; `height:'hug'` = measured height
 * (`heights`, the board being judged = `self`), without a measurement = 0.
 */
export function boardHeightOf(b: { id: string; height: number | 'hug' }, heights?: ReadonlyMap<string, number>, self?: { id: string; height: number }): number {
  if (typeof b.height === 'number') return b.height;
  if (self && self.id === b.id) return self.height;
  return heights?.get(b.id) ?? 0;
}

export function lc12(ctx: BoardContext, doc: ResolvedDocument, heights?: ReadonlyMap<string, number>): Finding[] {
  const b = ctx.board;
  // `height:'hug'` (spec-board-hug-height): height = content by definition, so the "fitting height" sub-check is skipped.
  const hug = b.height === 'hug';
  const details: string[] = [];
  const expected: string[] = [];
  // spec-check-autofix: fitting height of a landing = safe fix; size, mobile fitting height, and collision = suggestions.
  let fix: FindingFix | undefined;
  const suggestions: (FindingFix | undefined)[] = [];
  /** Resize suggestion; a hug board is not given a numeric height (hug semantics are kept). */
  const resize = (width: number, height: number | undefined): FindingFix | undefined => {
    const patch: Record<string, unknown> = {};
    if (!near(b.width, width)) patch.width = width;
    if (height !== undefined && !hug && !near(h, height)) patch.height = height;
    return Object.keys(patch).length ? patchFix(`Resize to ${num(width)}×${num(height ?? h)}`, b.id, patch) : undefined;
  };
  const w = ctx.measure.width;
  const h = ctx.measure.height;
  const size = `${num(w)}×${num(h)}`;
  if (b.expectedSize) {
    const e = b.expectedSize;
    if (!near(w, e.width) || !near(h, e.height)) {
      details.push(`size ${size}`);
      expected.push(`${num(e.width)}×${num(e.height)} (expectedSize)`);
      suggestions.push(resize(e.width, e.height));
    }
  } else {
    const size0 = SCREEN_SIZES[b.screen];
    const phone = b.screen === 'mobile' && !near(w, size0.width) && w >= PHONE_WIDTHS.min && w <= PHONE_WIDTHS.max;
    // spec-fast-first-paint: other phone widths are valid; a non-mobile hug board (long page/dashboard, tablet, email) has free size.
    const d = phone ? { ...size0, width: w, minHeight: PHONE_WIDTHS.minHeight } : hug && b.screen !== 'mobile' ? { width: w, heights: [], minHeight: 0 } : size0;
    const heights: readonly number[] = d.heights;
    // A mobile board that still holds skeletons: height is not final (content replaces estimates), so not judged yet.
    const growing = b.screen === 'mobile' && b.name.startsWith(WIP_PREFIX) && ctx.nodes.some((n) => isSkeletonName(n.name));
    if (!near(w, d.width) || (heights.length > 0 && !heights.some((x) => near(h, x))) || (!growing && h < d.minHeight - TOLERANCE)) {
      details.push(`size ${size}`);
      expected.push(
        heights.length
          ? heights.map((x) => `${d.width}×${x}`).join(' or ')
          : d.minHeight
            ? `width ${d.width}, height ≥ ${d.minHeight} (longer content: one long board)`
            : `width ${d.width} (any height)`,
      );
      suggestions.push(resize(d.width, heights.length ? nearestOf(heights, h) : h < d.minHeight - TOLERANCE ? d.minHeight : undefined));
    } else if (b.screen === 'mobile' && !hug && !growing && h > d.minHeight + TOLERANCE) {
      // Long mobile board: height must fit the content (no large empty space above the bottom zone / bottom edge).
      const zone = bottomZone(ctx);
      // Without a bottom zone: the limit is the top of `Home indicator` (if any), not the board edge.
      const home = zone ? undefined : ctx.nodes.find((n) => named(n, 'Home indicator'));
      const homeRect = home ? ctx.bounds.get(home.id) : undefined;
      const limit = zone ? zone.top : homeRect ? homeRect.y : h;
      const end = contentBottom(ctx, zone);
      if (end !== undefined && limit - end > FIT_SLACK_MAX + TOLERANCE) {
        const fit = Math.max(d.minHeight, Math.round(h - (limit - end) + FIT_CLEARANCE));
        details.push(`height ${num(h)}, content ends ${num(limit - end)} px above the ${zone ? 'bottom zone' : homeRect ? 'Home indicator' : 'bottom edge'}: fitting height = ${fit}`);
        expected.push(`height ${fit} (slack ≤ ${FIT_SLACK_MAX} px); move the bottom zone with the new height`);
        // Suggestion: fitting height + absolute direct board children below the content (bottom zone, Home indicator) move up too.
        const delta = h - fit;
        const shift = b.children
          .filter((c) => c.position === 'absolute' && typeof c.y === 'number' && (ctx.bounds.get(c.id)?.y ?? -Infinity) >= end - TOLERANCE)
          .map((c) => update(c.id, { y: (c.y as number) - delta }));
        suggestions.push({ label: `Fit height to ${fit}`, ops: [update(b.id, { height: fit }), ...shift] });
      }
    } else if (b.screen === 'landing' && !hug && !b.name.startsWith(WIP_PREFIX)) {
      // Finished landing board: height = content bottom (spec-board-height-fit), not a guessed number.
      const end = stackBottom(ctx);
      if (end !== undefined && h - end > LANDING_SLACK_MAX + TOLERANCE) {
        const fit = Math.round(end);
        details.push(`height ${num(h)}, content ends ${num(Math.round(h - end))} px above the bottom edge: fitting height = ${fit}`);
        expected.push(`height ${fit} = bottom of the last section (slack ≤ ${LANDING_SLACK_MAX} px; wrapper bottom padding counts as content): update(board, {height:${fit}})`);
        // Review 33-2: stackBottom only counts flow children. A visible absolute node (or one inside an absolute node)
        // that passes `fit` would be cut → the fitting height is only a suggestion, not a safe fix.
        const fitFix = patchFix(`Fit height to ${fit}`, b.id, { height: fit });
        const cropsAbsolute = ctx.nodes.some((n) => {
          if (n.position !== 'absolute' && !ancestors(ctx, n).some((a) => a.type !== 'board' && a.position === 'absolute')) return false;
          const r = ctx.bounds.get(n.id);
          return !!r && area(r) > 0 && visibleRect(ctx, n) !== undefined && bottom(r) > fit + TOLERANCE;
        });
        if (cropsAbsolute) suggestions.push(fitFix);
        else fix = fitFix;
      }
    }
  }
  if (b.screen === 'mobile') {
    const legacy = ctx.nodes.find((n) => n.type === 'frame' && named(n, 'Scroll /') && (n.scrollY ?? 0) > 0);
    if (legacy) {
      details.push(`old two-board pattern (${legacy.name} scrollY ${num((legacy as FrameNode).scrollY ?? 0)})`);
      expected.push('use one long 390 × H board (no duplicate/scrollY)');
    }
  }
  const page = doc.pages.find((p) => p.children.some((x) => x.id === b.id));
  const self = { id: b.id, height: h };
  const bh = boardHeightOf(b, heights, self);
  const others = (page?.children ?? []).filter((x): x is typeof b => x.type === 'board');
  for (const o of others) {
    if (o.id === b.id) continue;
    const ix = Math.min(b.x + b.width, o.x + o.width) - Math.max(b.x, o.x);
    const iy = Math.min(b.y + bh, o.y + boardHeightOf(o, heights, self)) - Math.max(b.y, o.y);
    if (ix > 0 && iy > 0) {
      details.push(`collides with board ${o.name} (${o.id})`);
      expected.push(`no collision; get a new position with place(${num(b.width)}, ${hug ? "'hug'" : num(bh)})`);
      // Suggestion: move all other boards on the page to the right (gap 80, like place without near).
      const xRight = Math.max(...others.filter((x) => x.id !== b.id).map((x) => x.x + x.width));
      suggestions.push(patchFix('Move clear of other boards', b.id, { x: Math.round(xRight + BOARD_GAP) }));
      break;
    }
  }
  if (!details.length) return [];
  return [finding('LC-12', 'warning', b, details.join('; '), expected.join('; '), { fix, suggestions })];
}

// ---------------------------------------------------------------------------
// LC-20 · content covered by the bottom zone
// ---------------------------------------------------------------------------

/** Max distance of a zone seed to the board bottom edge, min width relative to the board, and the safe gap above the zone. */
export const BOTTOM_BAR_MAX_GAP = 48;
/** Floating bar: also a zone seed when the gap to the bottom edge ≤ 96 px and height ≤ 120 px. */
export const FLOAT_MAX_GAP = 96;
export const FLOAT_MAX_H = 120;
/** Minimum visible height of a unit part in the gap below a floating zone to be reported (px). */
export const PEEK_MIN = 2;
const BOTTOM_BAR_MIN_WIDTH_RATIO = 0.5;
export const BOTTOM_BAR_CLEARANCE = 8;
/** Minimum section content that must show above the zone so its title is not orphaned (px). */
export const ORPHAN_MIN_BODY = 24;
const HEADING_MAX_H = 80;
const CARD_MAX_H_RATIO = 0.5;
/** Board child frames at least this wide (ratio) count as screens (their absolute children may be zone members). */
const SCREEN_MIN_W_RATIO = 0.9;

const isChrome = (n: ChildNode) => named(n, 'Overlay /') || named(n, 'Status bar') || named(n, 'Home indicator');

type Painted = { fills?: readonly { type: string }[] | undefined; stroke?: unknown; backdropBlur?: number | undefined };
const hasFills = (n: ChildNode): boolean => ((n as Painted).fills?.length ?? 0) > 0;
const hasStroke = (n: ChildNode): boolean => (n as Painted).stroke !== undefined;
const hasImage = (n: ChildNode): boolean => (n as Painted).fills?.some((f) => f.type === 'image') ?? false;

type ZoneMember = { node: ChildNode; rect: Rect; order: number; legacy: boolean };
/** Board bottom zone: members (in y order) and its top edge. */
export type BottomZone = { members: ZoneMember[]; top: number };

/**
 * Bottom zone: `Overlay /` (any depth) + absolute frames/rects with a fill (or backdropBlur) that are board or screen
 * children, or direct filled children of a wrapper (transparent absolute frame that is a board/screen child, width ≥ 50% board,
 * height ≤ 50% board); width ≥ 50% board. Seed: bottom ≤ 48 px from the bottom edge, or a floating bar (≤ 96 px,
 * height ≤ 120 px); then whatever is stacked against it from above.
 */
export function bottomZone(ctx: BoardContext): BottomZone | undefined {
  const { board, boardRect } = ctx;
  const isScreen = (p: Container | undefined): boolean => {
    if (!p || p.type !== 'frame' || ctx.parentOf.get(p.id) !== board) return false;
    const r = ctx.bounds.get(p.id);
    return !!r && r.width >= SCREEN_MIN_W_RATIO * boardRect.width;
  };
  const painted = (n: ChildNode) => hasFills(n) || (n as Painted).backdropBlur! > 0;
  /** Wrapper: absolute frame without fill/blur that is a board/screen child, width ≥ 50% board, height ≤ 50% board. */
  const isWrapper = (p: Container | undefined): boolean => {
    if (!p || p.type !== 'frame' || painted(p)) return false;
    const pp = ctx.parentOf.get(p.id);
    if (!pp || isFlowChild(pp, p) || !(pp === board || isScreen(pp))) return false;
    const r = ctx.bounds.get(p.id);
    return !!r && r.width >= BOTTOM_BAR_MIN_WIDTH_RATIO * boardRect.width && r.height <= CARD_MAX_H_RATIO * boardRect.height;
  };
  const cands: ZoneMember[] = [];
  for (const n of ctx.nodes) {
    const r = ctx.bounds.get(n.id);
    if (!r || area(r) <= 0 || r.width < BOTTOM_BAR_MIN_WIDTH_RATIO * boardRect.width) continue;
    const legacy = named(n, 'Overlay /');
    if (!legacy) {
      if ((n.type !== 'frame' && n.type !== 'rect') || named(n, 'Status bar') || named(n, 'Home indicator')) continue;
      const parent = ctx.parentOf.get(n.id)!;
      const direct = !isFlowChild(parent, n) && (parent === board || isScreen(parent));
      if (!direct && !isWrapper(parent)) continue;
      if (!painted(n)) continue;
      // A full-screen background/scrim is not a bottom bar (without this the zone top becomes 0 and stacking stops).
      if (r.height > CARD_MAX_H_RATIO * boardRect.height) continue;
    }
    cands.push({ node: n, rect: r, order: ctx.order.get(n.id)!, legacy });
  }
  const members = cands.filter((c) => {
    const gap = boardRect.height - bottom(c.rect);
    return gap <= BOTTOM_BAR_MAX_GAP || (gap <= FLOAT_MAX_GAP && c.rect.height <= FLOAT_MAX_H);
  });
  if (!members.length) return undefined;
  let top = Math.min(...members.map((m) => m.rect.y));
  for (let grew = true; grew; ) {
    grew = false;
    for (const c of cands) {
      if (members.includes(c) || bottom(c.rect) < top - BOTTOM_BAR_CLEARANCE - TOLERANCE || c.rect.y >= top) continue;
      members.push(c);
      top = c.rect.y;
      grew = true;
    }
  }
  // Candidates inside a transparent member (e.g. `Overlay / Bawah` without fill holding a mini player + tab bar) become members too,
  // so the gaps between its content can be judged (sub-check 5). The zone top does not change (its content is within the wrapper).
  for (const m of [...members]) {
    if (painted(m.node)) continue;
    const inside = new Set(descendants(m.node).map((d) => d.id));
    for (const c of cands) if (!members.includes(c) && inside.has(c.node.id)) members.push(c);
  }
  return { members: members.sort((a, b) => a.rect.y - b.rect.y || a.order - b.order), top };
}

/** Zone members that cover a node of order `order` and x range `r` (z-order: members after it; Overlay always). */
function covering(zone: BottomZone, order: number, r: Rect): { members: ZoneMember[]; top: number; label: string; legacyLabel: string } | undefined {
  const members = zone.members.filter((m) => (m.legacy || m.order > order) && m.rect.x < right(r) && r.x < right(m.rect));
  if (!members.length) return undefined;
  const one = members.length === 1 ? members[0]!.node : undefined;
  return {
    members,
    top: Math.min(...members.map((m) => m.rect.y)),
    label: one ? `"${one.name}" (${one.id})` : members.map((m) => `"${m.node.name}"`).join(' + '),
    legacyLabel: one ? `${one.name} (${one.id})` : members.map((m) => m.node.name).join(' + '),
  };
}

const maxTextSize = (n: ChildNode): number => {
  let best = 0;
  for (const t of [n, ...descendants(n)]) if (t.type === 'text' && t.content.trim() !== '') best = Math.max(best, t.size);
  return best;
};

export function lc20(ctx: BoardContext): Finding[] {
  const zone = bottomZone(ctx);
  if (!zone) return [];
  const { board, boardRect } = ctx;
  const out: Finding[] = [];
  const orderOf = (n: { id: string }) => ctx.order.get(n.id) ?? 0;

  // Excluded: zone members and chrome (with their descendants).
  const excluded = new Set<string>();
  for (const n of [...zone.members.map((m) => m.node), ...ctx.nodes.filter(isChrome)]) {
    if (excluded.has(n.id)) continue;
    excluded.add(n.id);
    for (const d of descendants(n)) excluded.add(d.id);
  }

  // Main containers: `Scroll /` frames and the board's largest flow child.
  let best: { node: Container; rect: Rect } | undefined;
  for (const c of board.children) {
    if (c.type !== 'frame' || !isFlowChild(board, c) || isChrome(c) || excluded.has(c.id)) continue;
    const r = ctx.bounds.get(c.id);
    if (r && (!best || area(r) > area(best.rect))) best = { node: c, rect: r };
  }
  const scrolls = ctx.nodes.filter((n): n is FrameNode => n.type === 'frame' && named(n, 'Scroll /') && !excluded.has(n.id));
  const mains = new Set<string>([...scrolls.map((s) => s.id), ...(best ? [best.node.id] : [])]);

  // Sub-check 1 (end position): the last content of a container ends > zone y − 8.
  const reported = new Set<string>();
  let containers: { node: Container; rect: Rect }[] = scrolls.flatMap((n) => {
    const r = ctx.bounds.get(n.id);
    return r && covering(zone, orderOf(n), r) ? [{ node: n as Container, rect: r }] : [];
  });
  if (!containers.length) containers = [best ?? { node: board, rect: boardRect }];
  for (const { node: c, rect: cr } of containers) {
    const cov = covering(zone, c === board ? -1 : orderOf(c), cr);
    if (!cov) continue;
    let last: { node: ChildNode; rect: Rect } | undefined;
    for (const k of c.children) {
      if (!isFlowChild(c, k) || isChrome(k) || excluded.has(k.id)) continue;
      const r = ctx.bounds.get(k.id);
      if (!r || area(r) <= 0) continue;
      if (!last || bottom(r) > bottom(last.rect)) last = { node: k, rect: r };
    }
    if (!last) continue;
    const outer = last.rect;
    // A transparent wrapper (no fill/stroke) is not content: go down to its last content (bottom padding not counted).
    for (let k = last.node; k.type === 'frame' && !hasFills(k) && !hasStroke(k); ) {
      let inner: { node: ChildNode; rect: Rect } | undefined;
      for (const x of k.children) {
        const r = ctx.bounds.get(x.id);
        if (!isFlowChild(k, x) || !r || area(r) <= 0) continue;
        if (!inner || bottom(r) > bottom(inner.rect)) inner = { node: x, rect: r };
      }
      if (!inner) break;
      last = inner;
      k = inner.node;
    }
    const scrollY = c.type === 'frame' ? (c.scrollY ?? 0) : 0;
    // Lower visible limit of C: cut by C itself if it clips, ancestor clip frames, and the board (always clips).
    // A frame without clip still shows children that pass its bottom.
    let visibleBottom = c.type === 'frame' && c.clip !== true ? boardRect.height : Math.min(bottom(cr), boardRect.height);
    for (let p = ctx.parentOf.get(c.id); p && p.type === 'frame'; p = ctx.parentOf.get(p.id)) {
      const pr = p.clip === true ? ctx.bounds.get(p.id) : undefined;
      if (pr) visibleBottom = Math.min(visibleBottom, bottom(pr));
    }
    const final = scrollY > 0 || bottom(outer) <= visibleBottom + TOLERANCE;
    if (!final) continue;
    const limit = cov.top - BOTTOM_BAR_CLEARANCE;
    if (bottom(last.rect) > limit + TOLERANCE) {
      reported.add(c.id);
      const one = cov.members.length === 1 ? cov.members[0]!.node.name : 'bottom zone';
      out.push(
        finding(
          'LC-20',
          'error',
          c,
          `last content ${last.node.name} (${last.node.id}) ends at y ${num(bottom(last.rect))}, ${cov.legacyLabel} starts at y ${num(cov.top)}`,
          `end ≤ ${num(limit)} (y ${one} − ${BOTTOM_BAR_CLEARANCE}); add bottom padding on ${c.name}`,
        ),
      );
    }
  }
  if (reported.has(board.id)) return out;

  const lineHeights = new Map(ctx.measure.texts.map((t) => [t.id, t.lineHeight]));

  const unitKind = (n: ChildNode): string | undefined => {
    if (n.type === 'text') return n.content.trim() !== '' ? 'text' : undefined;
    if (n.type === 'icon') return 'icon';
    if (n.type === 'frame' && named(n, 'Crop /')) return 'image';
    if (named(n, 'Scroll /') || mains.has(n.id)) return undefined;
    const r = ctx.bounds.get(n.id);
    if (!r || r.height > CARD_MAX_H_RATIO * boardRect.height) return undefined;
    if (hasImage(n)) return 'image';
    if (n.type !== 'frame' && n.type !== 'rect') return undefined;
    if (hasFills(n)) return 'card';
    if (!hasStroke(n)) return undefined;
    // Stroke on all sides = outlined card; partial stroke (row divider) = row, judged by its content.
    const sides = (n as { stroke?: { sides?: readonly string[] } }).stroke?.sides;
    return !sides || sides.length >= 4 ? 'card' : n.type === 'frame' ? 'row' : undefined;
  };

  /** Visible part of a unit: text without half-leading (+0.1 em at the top), row = union of the visible content. */
  const unitVisible = (n: ChildNode, kind: string): Rect | undefined => {
    if (kind === 'row' && n.type === 'frame') {
      let u: Rect | undefined;
      for (const k of n.children) {
        const v = visibleRect(ctx, k);
        if (!v) continue;
        u = u ? { x: Math.min(u.x, v.x), y: Math.min(u.y, v.y), width: Math.max(right(u), right(v)) - Math.min(u.x, v.x), height: Math.max(bottom(u), bottom(v)) - Math.min(u.y, v.y) } : v;
      }
      return u;
    }
    const vis = visibleRect(ctx, n);
    if (!vis || n.type !== 'text') return vis;
    const r = ctx.bounds.get(n.id)!;
    const lead = Math.max(0, ((lineHeights.get(n.id) ?? n.lineHeight ?? 1.2 * n.size) - n.size) / 2);
    return intersect(vis, { x: r.x, y: r.y + lead + 0.1 * n.size, width: r.width, height: r.height - 2 * lead - 0.1 * n.size });
  };

  /** Sub-check 2: unit cut by or touching the zone top. true when reported. */
  const cut = (n: ChildNode): boolean => {
    const kind = unitKind(n);
    if (!kind) return false;
    const vis = unitVisible(n, kind);
    if (!vis) return false;
    const cov = covering(zone, orderOf(n), vis);
    if (!cov) return false;
    const z = cov.top;
    if (!(vis.y < z - TOLERANCE && bottom(vis) > z - BOTTOM_BAR_CLEARANCE + TOLERANCE)) return false;
    const shown = Math.min(bottom(vis), z);
    // Cut = part of the unit below the zone edge (also when a scroll clip cuts it right at the zone edge).
    const rawBottom = kind === 'text' || kind === 'row' ? bottom(vis) : Math.max(bottom(vis), bottom(ctx.bounds.get(n.id)!));
    const what = rawBottom > z + TOLERANCE ? `cut by the bottom zone: visible y ${num(vis.y)}–${num(shown)}` : `touches the bottom zone: ends at y ${num(bottom(vis))}`;
    out.push(
      finding(
        'LC-20',
        'error',
        n,
        `${kind} ${what}, covered by ${cov.label} from y ${num(z)}`,
        `fully above y ${num(z - BOTTOM_BAR_CLEARANCE)} (zone − ${BOTTOM_BAR_CLEARANCE}) or fully below the zone: move/tighten the content above, or end the first screen before this ${kind}`,
      ),
    );
    return true;
  };

  /** Raw bottom of a unit (before clipping): text without the lower half-leading, row = union of content. */
  const rawBottomOf = (n: ChildNode, kind: string): number => {
    const r = ctx.bounds.get(n.id)!;
    if (n.type === 'text') return bottom(r) - Math.max(0, ((lineHeights.get(n.id) ?? n.lineHeight ?? 1.2 * n.size) - n.size) / 2);
    if (kind === 'row' && n.type === 'frame') {
      let b = -Infinity;
      for (const k of n.children) {
        const kr = ctx.bounds.get(k.id);
        if (kr && area(kr) > 0) b = Math.max(b, bottom(kr));
      }
      return Number.isFinite(b) ? b : bottom(r);
    }
    return bottom(r);
  };

  /** Sub-check 4: unit visible in the gap between a floating zone and the board bottom edge, cut or partly behind the zone. */
  const gap = (n: ChildNode): boolean => {
    const kind = unitKind(n);
    if (!kind) return false;
    const vis = unitVisible(n, kind);
    if (!vis) return false;
    const cov = covering(zone, orderOf(n), vis);
    if (!cov) return false;
    const x0 = Math.min(...cov.members.map((m) => m.rect.x));
    const x1 = Math.max(...cov.members.map((m) => right(m.rect)));
    let floor = Math.max(...cov.members.map((m) => bottom(m.rect)));
    // Gap cover: filled/blurred nodes after the unit (z-order) as wide as the zone range that sit below it (e.g. a filled Home indicator).
    const order = orderOf(n);
    const own = new Set(descendants(n).map((d) => d.id));
    for (let grew = true; grew; ) {
      grew = false;
      for (const c of ctx.nodes) {
        const cr = ctx.bounds.get(c.id);
        if (!cr || orderOf(c) <= order || own.has(c.id) || !(hasFills(c) || (c as Painted).backdropBlur! > 0)) continue;
        if (cr.x > x0 + TOLERANCE || right(cr) < x1 - TOLERANCE || cr.y > floor + TOLERANCE || bottom(cr) <= floor + TOLERANCE) continue;
        floor = bottom(cr);
        grew = true;
      }
    }
    if (boardRect.height - floor <= TOLERANCE) return false;
    const peek = intersect(vis, { x: x0, y: floor, width: x1 - x0, height: boardRect.height - floor });
    if (!peek || peek.height < PEEK_MIN) return false;
    const cut = rawBottomOf(n, kind) > bottom(vis) + TOLERANCE;
    const behind = vis.y < floor - TOLERANCE;
    if (!cut && !behind) return false;
    out.push(
      finding(
        'LC-20',
        'error',
        n,
        `${kind} visible in the gap below the floating bottom zone ${cov.label} (y ${num(peek.y)}–${num(bottom(peek))}), ${cut ? 'cut' : 'partly behind the zone'}`,
        `do not let content show in the gap below a floating bar: end the list before the zone, add a covering background to the bottom edge, or attach the bar to the bottom edge`,
      ),
    );
    return true;
  };

  /**
   * Sub-check 5: unit visible in the gap between two stacked bottom zone bars (e.g. a mini player above a tab bar),
   * partly covered by a bar. Gaps covered by filled/blurred nodes after the unit (z-order) do not count.
   */
  const between = (n: ChildNode): boolean => {
    const kind = unitKind(n);
    if (!kind) return false;
    const vis = unitVisible(n, kind);
    if (!vis) return false;
    const cov = covering(zone, orderOf(n), vis);
    if (!cov || cov.members.length < 2) return false;
    const order = orderOf(n);
    const own = new Set(descendants(n).map((d) => d.id));
    // A transparent wrapper (no fill/blur) holding other zone members does not cover the gaps between its content.
    const memberIds = new Set(cov.members.map((m) => m.node.id));
    const wraps = (m: ZoneMember) => !(hasFills(m.node) || (m.node as Painted).backdropBlur! > 0) && descendants(m.node).some((d) => memberIds.has(d.id));
    const ms = cov.members.filter((m) => !wraps(m)).sort((a, b) => a.rect.y - b.rect.y || a.order - b.order);
    if (ms.length < 2) return false;
    let upper = ms[0]!;
    for (const lower of ms.slice(1)) {
      const holeTop = bottom(upper.rect);
      if (lower.rect.y > holeTop + TOLERANCE) {
        const x0 = Math.max(upper.rect.x, lower.rect.x);
        const x1 = Math.min(right(upper.rect), right(lower.rect));
        if (x1 > x0) {
          // Hole cover: filled/blurred nodes after the unit as wide as the x overlap of the two bars, tightened from top and bottom.
          let top = holeTop;
          let low = lower.rect.y;
          for (let grew = true; grew && low - top > TOLERANCE; ) {
            grew = false;
            for (const c of ctx.nodes) {
              const cr = ctx.bounds.get(c.id);
              if (!cr || orderOf(c) <= order || own.has(c.id) || !(hasFills(c) || (c as Painted).backdropBlur! > 0)) continue;
              if (cr.x > x0 + TOLERANCE || right(cr) < x1 - TOLERANCE) continue;
              if (cr.y <= top + TOLERANCE && bottom(cr) > top + TOLERANCE) {
                top = Math.min(bottom(cr), low);
                grew = true;
              } else if (bottom(cr) >= low - TOLERANCE && cr.y < low - TOLERANCE && cr.y > top) {
                low = cr.y;
                grew = true;
              }
            }
          }
          if (low - top > TOLERANCE) {
            const peek = intersect(vis, { x: x0, y: top, width: x1 - x0, height: low - top });
            if (peek && peek.height >= PEEK_MIN && (vis.y < top - TOLERANCE || bottom(vis) > low + TOLERANCE)) {
              out.push(
                finding(
                  'LC-20',
                  'error',
                  n,
                  `${kind} visible in the gap between bottom zone bars "${upper.node.name}" and "${lower.node.name}" (y ${num(peek.y)}–${num(bottom(peek))}), partly covered by a bar`,
                  `do not let content peek through the gap between bars: close the gap (0), put a covering background behind both, or end the list before the zone`,
                ),
              );
              return true;
            }
          }
        }
      }
      if (bottom(lower.rect) > bottom(upper.rect)) upper = lower;
    }
    return false;
  };

  const headingLike = (h: ChildNode): boolean => {
    if (h.type === 'text') return h.content.trim() !== '';
    if (h.type !== 'frame' || hasFills(h) || hasStroke(h)) return false;
    return descendants(h).every((d) => d.type === 'text' || d.type === 'icon' || (d.type === 'frame' && !hasFills(d)));
  };

  /** Sub-check 3: section title visible, its content covered by the zone. true when reported. */
  const orphan = (f: ChildNode): boolean => {
    if (f.type !== 'frame' || f.layout !== 'column' || named(f, 'Crop /')) return false;
    const flow = f.children.filter((k) => {
      const r = ctx.bounds.get(k.id);
      return isFlowChild(f, k) && !isChrome(k) && !!r && area(r) > 0;
    });
    if (flow.length < 2) return false;
    const h = flow[0]!;
    const hr = ctx.bounds.get(h.id)!;
    if (hr.height > HEADING_MAX_H || !headingLike(h)) return false;
    const hv = visibleRect(ctx, h);
    if (!hv || Math.abs(hv.y - hr.y) > TOLERANCE || Math.abs(bottom(hv) - bottom(hr)) > TOLERANCE) return false;
    const cov = covering(zone, orderOf(h), hr);
    if (!cov) return false;
    const z = cov.top;
    if (bottom(hr) > z + TOLERANCE) return false;
    let below = false;
    for (const b of flow.slice(1)) {
      const v = visibleRect(ctx, b);
      const above = v ? Math.max(0, Math.min(bottom(v), z) - v.y) : 0;
      if (above >= ORPHAN_MIN_BODY) return false;
      if (bottom(ctx.bounds.get(b.id)!) > z + TOLERANCE) below = true;
    }
    if (!below) return false;
    const hSize = maxTextSize(h);
    const nextSize = maxTextSize(flow[1]!);
    if (nextSize > 0 && !(hSize > nextSize)) return false;
    const title = [h, ...descendants(h)].find((t): t is TextNode => t.type === 'text' && t.content.trim() !== '' && t.size === hSize);
    out.push(
      finding(
        'LC-20',
        'error',
        h,
        `section title ${title ? quote(title.content) : h.name} in ${f.name} (${f.id}) is visible, its content is covered by the bottom zone ${cov.label} from y ${num(z)}`,
        `show ≥ ${ORPHAN_MIN_BODY} px of content above y ${num(z)} or move the whole section below the zone (end the first screen cleanly)`,
      ),
    );
    return true;
  };

  // Sub-checks 2 + 4 + 5 + 3, top to bottom: only the outermost one is reported.
  const walk = (children: readonly ChildNode[]) => {
    for (const n of children) {
      if (excluded.has(n.id) || reported.has(n.id)) continue;
      if (cut(n)) continue;
      if (gap(n)) continue;
      if (between(n)) continue;
      if (n.type === 'frame' && named(n, 'Crop /')) continue;
      if (orphan(n)) continue;
      if (n.type === 'frame') walk(n.children);
    }
  };
  walk(board.children);
  return out;
}

// ===========================================================================
// Polish rules (story 1.23): ink overflow, overlap, contrast (error); spacing, proportion, typography (warning).
// ===========================================================================

const levelOf = (rule: Finding['rule']): Finding['level'] => G0_RULES[rule].level;
const nonEmpty = (t: TextNode): boolean => t.content.trim() !== '';
const rotated = (n: { rotation?: number | undefined }): boolean => (n.rotation ?? 0) !== 0;
/** Components: spacing/proportion rules do not judge their inner content. */
const COMPONENTS = ['Button /', 'IconButton /', 'Badge /', 'Chip /', 'Tab /', 'Link /', 'Input /'];
const isComponent = (n: { name: string }): boolean => COMPONENTS.some((c) => named(n, c));
const inComponent = (ctx: BoardContext, n: ChildNode): boolean => isComponent(n) || ancestors(ctx, n).some((a) => a.type === 'frame' && isComponent(a));

type Pad = { t: number; r: number; b: number; l: number };
const ZERO_PAD: Pad = { t: 0, r: 0, b: 0, l: 0 };

/** Frame padding per side (`n` | `[v,h]` | `[t,r,b,l]`); board = 0. */
export function paddingOf(n: Container): Pad {
  if (n.type === 'board' || n.padding === undefined) return ZERO_PAD;
  const p = n.padding as number | readonly number[];
  if (typeof p === 'number') return { t: p, r: p, b: p, l: p };
  if (p.length === 2) return { t: p[0]!, r: p[1]!, b: p[0]!, l: p[1]! };
  return { t: p[0]!, r: p[1]!, b: p[2]!, l: p[3]! };
}

const textsIn = (n: ChildNode): TextNode[] => [n, ...descendants(n)].filter((t): t is TextNode => t.type === 'text' && nonEmpty(t));
const lineHeightOf = (ctx: BoardContext, t: TextNode): number => ctx.textMeasure.get(t.id)?.lineHeight ?? t.lineHeight ?? 1.2 * t.size;
const fillsOf = (n: ChildNode | Container): readonly ResolvedFill[] => ((n as { fills?: readonly ResolvedFill[] }).fills ?? []);
const strokeAll = (n: ChildNode): boolean => {
  const s = (n as { stroke?: { sides?: readonly string[] } }).stroke;
  return s !== undefined && (!s.sides || s.sides.length >= 4);
};
const dropShadow = (n: ChildNode): boolean => ((n as { shadows?: readonly { type?: string }[] }).shadows ?? []).some((s) => s.type !== 'inner');

/** Painted: opaque fill, stroke, or outer shadow. */
const paintedCard = (n: ChildNode): boolean =>
  fillsOf(n).some((f) => f.type !== 'solid' || parseHex((f as { color: string }).color)[3] > 0) || (n as { stroke?: unknown }).stroke !== undefined || dropShadow(n);

/** Keep warning details ≤ 120 characters. */
const clip120 = (s: string): string => ([...s].length > 120 ? `${[...s].slice(0, 119).join('')}…` : s);

// ---------------------------------------------------------------------------
// LC-02b · text ink overflows the parent content box
// ---------------------------------------------------------------------------

/** Overflow > 1 px counts (Range ink may differ from bounds by a sub-pixel). */
export const INK_OVERFLOW_MIN = 1;
/**
 * An overflow is a defect only when the distance left from the ink to the nearest visible edge on that side is < 4 px: the edge
 * of the nearest painted (fill/stroke) or clipping wrapper, the board edge, or a sibling (from the text up to that wrapper) in the way on that side.
 * A small overflow into padding that still has room does not look like a defect.
 */
export const INK_CLEARANCE_MIN = 4;

type Side = (typeof SIDES)[number];
const painted = (n: Container): boolean => n.type === 'board' || fillsOf(n).length > 0 || (n as { stroke?: unknown }).stroke !== undefined || n.clip === true;

/** Distance left from the ink to the visible edge on `side` (negative = collides); `by` = name of the obstacle. */
function clearance(ctx: BoardContext, t: TextNode, ink: Rect, side: Side): { gap: number; by: string } {
  let best = { gap: Infinity, by: '' };
  const take = (gap: number, by: string) => {
    if (gap < best.gap) best = { gap, by };
  };
  let unit: ChildNode = t;
  for (const a of ancestors(ctx, t)) {
    const ur = unit.type === 'text' ? ink : ctx.bounds.get(unit.id);
    for (const s of a.children) {
      if (s === unit || named(s, 'Overlay /') || named(s, 'Crop /') || !ur) continue;
      const sr = s.type === 'text' ? (nonEmpty(s) ? inkRect(ctx, s) : undefined) : ctx.bounds.get(s.id);
      if (!sr || area(sr) <= 0 || !visibleRect(ctx, s)) continue;
      const hOverlap = Math.min(bottom(sr), bottom(ink)) - Math.max(sr.y, ink.y) > 0;
      const vOverlap = Math.min(right(sr), right(ink)) - Math.max(sr.x, ink.x) > 0;
      if (side === 'right' && hOverlap && sr.x >= right(ur) - TOLERANCE) take(sr.x - right(ink), `${s.name} (${s.id})`);
      if (side === 'left' && hOverlap && right(sr) <= ur.x + TOLERANCE) take(ink.x - right(sr), `${s.name} (${s.id})`);
      if (side === 'bottom' && vOverlap && sr.y >= bottom(ur) - TOLERANCE) take(sr.y - bottom(ink), `${s.name} (${s.id})`);
      if (side === 'top' && vOverlap && bottom(sr) <= ur.y + TOLERANCE) take(ink.y - bottom(sr), `${s.name} (${s.id})`);
    }
    if (painted(a)) {
      const r = a.type === 'board' ? ctx.boardRect : ctx.bounds.get(a.id);
      if (r) {
        const o = overflow(ink, r);
        take(-o[side], `edge of ${a.name} (${a.id})`);
      }
      break;
    }
    if (a.type === 'board') break;
    unit = a;
  }
  return best;
}

export function lc02b(ctx: BoardContext): Finding[] {
  const out: Finding[] = [];
  for (const t of texts(ctx)) {
    if (!nonEmpty(t) || rotated(t) || named(t, 'Overlay /')) continue;
    const ink = ctx.ink.get(t.id);
    if (!ink || !visibleRect(ctx, t)) continue;
    const anc = ancestors(ctx, t);
    if (anc.some((a) => a.type === 'frame' && (named(a, 'Crop /') || named(a, 'Overlay /') || rotated(a)))) continue;
    const parent = anc[0]!;
    const pr = parent.type === 'board' ? ctx.boardRect : ctx.bounds.get(parent.id);
    if (!pr) continue;
    // Flow child: content box (bounds − padding); absolute child / layout none frame: padding box (= bounds).
    const pad = isFlowChild(parent, t) ? paddingOf(parent) : ZERO_PAD;
    const box: Rect = { x: pr.x + pad.l, y: pr.y + pad.t, width: pr.width - pad.l - pad.r, height: pr.height - pad.t - pad.b };
    const o = overflow(ink, box);
    const scrolled = parent.type === 'frame' && (parent.scrollY ?? 0) > 0;
    const hits = SIDES.flatMap((s) => {
      if (o[s] <= INK_OVERFLOW_MIN || (scrolled && (s === 'top' || s === 'bottom'))) return [];
      const c = clearance(ctx, t, ink, s);
      return c.gap < INK_CLEARANCE_MIN ? [{ s, c }] : [];
    });
    if (!hits.length) continue;
    out.push(
      finding(
        'LC-02b',
        levelOf('LC-02b'),
        t,
        `text ${quote(t.content)} overflows the content of ${parent.name} (${parent.id}) ${hits.map(({ s, c }) => `${num(o[s])}px on the ${s} (${num(c.gap)}px left to ${c.by})`).join(', ')}`,
        `inside the parent content: text width:'fill' (wraps) or widen/shorten; in a Row, text fill and badge/icon hug`,
      ),
    );
  }
  return out;
}

// ---------------------------------------------------------------------------
// LC-02c · non-text overflows a visible wrapper content
// ---------------------------------------------------------------------------

/** Overflow > 1 px from the content box counts. */
export const BOX_OVERFLOW_MIN = 1;
/**
 * A non-text overflow is a defect only when the distance left to the visible wrapper edge on that side is < min(8, wrapper padding on that side / 2)
 * (negative = spills out). A small overflow into padding that still has room does not look like a defect.
 */
export const BOX_CLEARANCE_MAX = 8;

const padSide = (p: Pad, s: Side): number => (s === 'left' ? p.l : s === 'right' ? p.r : s === 'top' ? p.t : p.b);
const contentBox = (r: Rect, p: Pad): Rect => ({ x: r.x + p.l, y: r.y + p.t, width: r.width - p.l - p.r, height: r.height - p.t - p.b });

/**
 * A non-text flow child `n` (parent `P`) that passes the content box of `P` by > 1 px and the content box of the visible wrapper `W` by > 1 px, with
 * the distance left to the `W` edge < min(8, `W` padding / 2). `W` = nearest painted ancestor (from `P`, not the board) reached
 * through a chain of flow children. Excluded: `Overlay /`/`Crop /` (node/ancestor), rotation in the chain, negative parent gap, the
 * top/bottom sides under `Scroll /`/`scrollY`, and LC-02a nodes (`skip`). Only the outermost node.
 */
export function lc02c(ctx: BoardContext, skip: ReadonlySet<string> = new Set()): Finding[] {
  const out: Finding[] = [];
  const reported = new Set<string>();
  for (const n of ctx.nodes) {
    if (n.type === 'text' || skip.has(n.id) || rotated(n) || named(n, 'Overlay /') || named(n, 'Crop /')) continue;
    const r = ctx.bounds.get(n.id);
    if (!r || area(r) <= 0) continue;
    const anc = ancestors(ctx, n);
    // Descendants of LC-02a nodes (silenced in lc02a) and of already reported LC-02c nodes are skipped.
    if (anc.some((a) => reported.has(a.id) || skip.has(a.id))) continue;
    const parent = anc[0]!;
    if (parent.type === 'board' || !isFlowChild(parent, n) || ((parent.gap ?? 0) as number) < 0) continue;
    if (anc.some((a) => a.type === 'frame' && (named(a, 'Overlay /') || named(a, 'Crop /') || rotated(a)))) continue;
    // Visible wrapper: nearest painted ancestor through a chain of flow children.
    let wrap: FrameNode | undefined;
    for (let i = 0; i < anc.length; i++) {
      const a = anc[i]!;
      if (a.type === 'board') break;
      if (paintedCard(a)) {
        wrap = a;
        break;
      }
      if (!isFlowChild(anc[i + 1]!, a)) break;
    }
    if (!wrap) continue;
    const pr = ctx.bounds.get(parent.id);
    const wr = ctx.bounds.get(wrap.id);
    if (!pr || !wr) continue;
    const wp = paddingOf(wrap);
    const fromP = overflow(r, contentBox(pr, paddingOf(parent)));
    const fromW = overflow(r, contentBox(wr, wp));
    const edge = overflow(r, wr);
    const scrolled = anc.some((a) => a.type === 'frame' && (named(a, 'Scroll /') || (a.scrollY ?? 0) > 0));
    const hits = SIDES.filter(
      (s) =>
        !(scrolled && (s === 'top' || s === 'bottom')) &&
        fromP[s] > BOX_OVERFLOW_MIN &&
        fromW[s] > BOX_OVERFLOW_MIN &&
        -edge[s] < Math.min(BOX_CLEARANCE_MAX, padSide(wp, s) / 2),
    );
    if (!hits.length) continue;
    reported.add(n.id);
    out.push(
      finding(
        'LC-02c',
        levelOf('LC-02c'),
        n,
        clip120(`overflows ${parent.name} content ${hits.map((s) => `${num(fromW[s])}px on the ${s} (${num(-edge[s])}px left to ${wrap.name} edge)`).join(', ')}`),
        'inside the wrapper content: shrink, wrap, or give room (distance to edge ≥ 8 or ≥ half the padding)',
      ),
    );
  }
  return out;
}

// ---------------------------------------------------------------------------
// LC-11 · siblings partly overlap
// ---------------------------------------------------------------------------

export function lc11(ctx: BoardContext): Finding[] {
  const out: Finding[] = [];
  const containers: Container[] = [ctx.board, ...ctx.nodes.filter((n): n is FrameNode => n.type === 'frame')];
  for (const c of containers) {
    if (c.type === 'frame' && ((c.gap ?? 0) as number) < 0) continue;
    const kids = c.children.flatMap((k) => {
      if (named(k, 'Overlay /') || named(k, 'Crop /') || rotated(k) || (k.opacity ?? 1) <= 0) return [];
      if (!visibleRect(ctx, k)) return [];
      const r = k.type === 'text' ? inkRect(ctx, k) : ctx.bounds.get(k.id);
      if (!r || area(r) <= 0) return [];
      const hasText = k.type === 'text' ? nonEmpty(k) : textsIn(k).length > 0;
      return [{ k, r, flow: isFlowChild(c, k), hasText }];
    });
    for (let j = 1; j < kids.length; j++) {
      const b = kids[j]!;
      for (let i = 0; i < j; i++) {
        const a = kids[i]!;
        if (!(a.flow && b.flow) && !(a.hasText && b.hasText)) continue;
        const ix = intersect(a.r, b.r);
        if (!ix || ix.width < 1 || ix.height < 1) continue;
        // Fully contained in a shape/wrapper (e.g. a label in the middle of a ring) is not a collision; text ink covering a sibling still is.
        if ((a.k.type !== 'text' && contains(a.r, b.r)) || (b.k.type !== 'text' && contains(b.r, a.r))) continue;
        out.push(
          finding(
            'LC-11',
            levelOf('LC-11'),
            b.k,
            `overlaps ${a.k.name} (${a.k.id}) by ${num(ix.width)}×${num(ix.height)}px in ${c.name}`,
            `separate them (shrink/wrap text, gap ≥ 8); intentional stack: frame "Overlay / …"`,
          ),
        );
        break;
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// LC-34 · siblings overlap by accident (warning)
// ---------------------------------------------------------------------------

/** Badge: small node area × 5 ≤ large node area (the large one not text) counts as a valid stack. */
export const BADGE_AREA_RATIO = 5;

/** Box `[x,y,w,h]` rounded for finding text. */
const boxText = (r: Rect): string => `[${[r.x, r.y, r.width, r.height].map((v) => Math.round(v)).join(',')}]`;

type ContentKind = 'text' | 'icon' | 'image' | 'group';
const isContentLeaf = (n: ChildNode): boolean => (n.type === 'text' && nonEmpty(n)) || n.type === 'icon' || hasImage(n);
/** Content class of a node; undefined = decorative (background, blob, line, empty frame). */
function contentKind(n: ChildNode): ContentKind | undefined {
  if (n.type === 'text') return nonEmpty(n) ? 'text' : undefined;
  if (n.type === 'icon') return 'icon';
  if (n.type === 'frame' && descendants(n).some(isContentLeaf)) return 'group';
  return hasImage(n) ? 'image' : undefined;
}

/**
 * Pairs of content siblings (text, icon, image, group with content) that intersect ≥ 1×1 without containing each other, outside
 * the LC-11 domain (not both flow, not both with text). Excluded: a small badge on non-text, `Overlay /`,
 * `Crop /`, rotation, opacity 0, negative gap containers or inside `Overlay /`/`Crop /`/`Chart /`, LC-20 bottom zone
 * members and chrome. One finding per node (the later one in document order).
 */
export function lc34(ctx: BoardContext): Finding[] {
  const out: Finding[] = [];
  const zone = bottomZone(ctx);
  const excluded = new Set<string>();
  for (const n of [...(zone?.members.map((m) => m.node) ?? []), ...ctx.nodes.filter(isChrome)]) {
    excluded.add(n.id);
    for (const d of descendants(n)) excluded.add(d.id);
  }
  // Intentional stacks, rotated or invisible (opacity 0) containers: their content is not judged.
  const layered = (a: Container): boolean => a.type === 'frame' && (named(a, 'Overlay /') || named(a, 'Crop /') || named(a, 'Chart /') || rotated(a) || (a.opacity ?? 1) <= 0);
  const containers: Container[] = [ctx.board, ...ctx.nodes.filter((n): n is FrameNode => n.type === 'frame')];
  for (const c of containers) {
    if (c.type === 'frame' && (((c.gap ?? 0) as number) < 0 || excluded.has(c.id) || layered(c) || ancestors(ctx, c).some(layered))) continue;
    const kids = c.children.flatMap((k) => {
      if (excluded.has(k.id) || named(k, 'Overlay /') || named(k, 'Crop /') || rotated(k) || (k.opacity ?? 1) <= 0) return [];
      const kind = contentKind(k);
      if (!kind || !visibleRect(ctx, k)) return [];
      const r = k.type === 'text' ? inkRect(ctx, k) : ctx.bounds.get(k.id);
      if (!r || area(r) <= 0) return [];
      const hasText = k.type === 'text' ? nonEmpty(k) : textsIn(k).length > 0;
      return [{ k, r, kind, flow: isFlowChild(c, k), hasText }];
    });
    for (let j = 1; j < kids.length; j++) {
      const b = kids[j]!;
      for (let i = 0; i < j; i++) {
        const a = kids[i]!;
        // LC-11 domain: both flow or both with text.
        if ((a.flow && b.flow) || (a.hasText && b.hasText)) continue;
        const ix = intersect(a.r, b.r);
        if (!ix || ix.width < 1 || ix.height < 1) continue;
        if (contains(a.r, b.r) || contains(b.r, a.r)) continue;
        const [small, big] = area(a.r) <= area(b.r) ? [a, b] : [b, a];
        if (big.k.type !== 'text' && area(small.r) * BADGE_AREA_RATIO <= area(big.r)) continue;
        const pct = Math.round((100 * area(ix)) / area(small.r));
        out.push(
          finding(
            'LC-34',
            levelOf('LC-34'),
            b.k,
            clip120(`${b.kind} overlaps ${a.kind} ${a.k.name} (${a.k.id}) in ${c.name}; overlap ${boxText(ix)} (${pct}% of the smaller)`),
            `separate them (move, shrink, or give room with padding/gap); intentional stack: frame "Overlay / …"`,
          ),
        );
        break;
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// LC-35 · text leaves its parent frame (warning)
// ---------------------------------------------------------------------------

/** Quotes short text content (≤ 16 characters) so the bounds in the detail are not cut by the 120 character limit. */
const shortQuote = (s: string): string => {
  const chars = [...s];
  return JSON.stringify(chars.length > 16 ? `${chars.slice(0, 15).join('')}…` : s);
};

/**
 * Text (box ∪ measured ink) that leaves the outer box of a parent frame without clip by > 1 px. Excluded: board parent,
 * `clip:true` parent, `Crop /`/`Overlay /`/rotated ancestors, the vertical axis under `Scroll /`/`scrollY`, empty or
 * invisible text, and text already reported by LC-02a/LC-02b/LC-03 (`skip`). The `Wrap text` suggestion is only for left/right
 * overflow in a flow parent with layout.
 */
export function lc35(ctx: BoardContext, skip: ReadonlySet<string> = new Set()): Finding[] {
  const out: Finding[] = [];
  for (const t of texts(ctx)) {
    if (!nonEmpty(t) || skip.has(t.id) || rotated(t) || named(t, 'Overlay /') || !visibleRect(ctx, t)) continue;
    const anc = ancestors(ctx, t);
    const parent = anc[0]!;
    if (parent.type === 'board' || parent.clip === true) continue;
    // Descendants of already reported nodes (e.g. an LC-02a frame) are skipped too, same silencing as lc02a/lc02c.
    if (anc.some((a) => skip.has(a.id) || (a.type === 'frame' && (named(a, 'Crop /') || named(a, 'Overlay /') || rotated(a))))) continue;
    const b = ctx.bounds.get(t.id);
    const pr = ctx.bounds.get(parent.id);
    if (!b || !pr || area(pr) <= 0) continue;
    const ink = ctx.ink.get(t.id);
    const rect = ink ? union(b, ink) : b;
    const o = overflow(rect, pr);
    const scrolled = anc.some((a) => a.type === 'frame' && (named(a, 'Scroll /') || (a.scrollY ?? 0) > 0));
    const sides = SIDES.filter((s) => o[s] > INK_OVERFLOW_MIN && !(scrolled && (s === 'top' || s === 'bottom')));
    if (!sides.length) continue;
    const horizontal = sides.some((s) => s === 'left' || s === 'right');
    const wrapped = t.width === 'fill' && t.wrap === 'wrap';
    const flow = isFlowChild(parent, t);
    const wrapFix = horizontal && flow && !wrapped ? patchFix('Wrap text', t.id, { width: 'fill', wrap: 'wrap' }) : undefined;
    out.push(
      finding(
        'LC-35',
        levelOf('LC-35'),
        t,
        clip120(
          `text ${shortQuote(t.content)} leaves frame ${parent.name} (${parent.id}) ${sides.map((s) => `${num(o[s])}px on the ${s}`).join(', ')}; text ${boxText(rect)}, frame ${boxText(pr)}`,
        ),
        !horizontal
          ? `inside the parent frame: frame height hug/larger, or shorten the content`
          : flow
            ? `inside the parent frame: text width:'fill' + wrap:'wrap', widen the frame, or shorten the content`
            : `inside the parent frame: move the text into the frame, give a numeric width + wrap:'wrap', widen the frame, or shorten the content`,
        { suggestions: [wrapFix] },
      ),
    );
  }
  return out;
}

// ---------------------------------------------------------------------------
// LC-04 · text contrast after compositing
// ---------------------------------------------------------------------------

type RGB = [number, number, number];
type RGBA = [number, number, number, number];

export function parseHex(hex: string): RGBA {
  const h = hex.replace('#', '');
  const v = (i: number) => parseInt(h.slice(i, i + 2), 16) / 255;
  return [v(0), v(2), v(4), h.length >= 8 ? v(6) : 1];
}
const over = (top: RGBA, bottom: RGB, alpha = 1): RGB => {
  const a = top[3] * alpha;
  return [top[0] * a + bottom[0] * (1 - a), top[1] * a + bottom[1] * (1 - a), top[2] * a + bottom[2] * (1 - a)];
};
const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const luminance = (c: RGB) => 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]);
/** WCAG 2 contrast ratio. */
export function contrastRatio(a: RGB, b: RGB): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p) as [number, number];
  return (x + 0.05) / (y + 0.05);
}
const toHex = (c: RGB) => `#${c.map((v) => Math.round(v * 255).toString(16).padStart(2, '0')).join('').toUpperCase()}`;

const MAX_CANDIDATES = 64;
type Effects = {
  opacity?: number | undefined;
  blend?: string | undefined;
  backdropBlur?: number | undefined;
  filters?: readonly unknown[] | undefined;
  backdropFilters?: readonly unknown[] | undefined;
  clipPath?: unknown;
  mask?: unknown;
  transform?: unknown;
};
/** v26: filters change the colours, so a ratio is only an estimate. */
const recoloured = (e: Effects): boolean => (e.filters?.length ?? 0) > 0 || e.mask !== undefined;
/** v26: the visible shape is not the measured box (clip shape, mask, scale/skew/3D). */
const reshaped = (e: Effects): boolean => e.clipPath !== undefined || e.mask !== undefined || e.transform !== undefined;
const effectsOf = (n: unknown): Effects => n as Effects;
const isPainter = (n: ChildNode): boolean => (n.type === 'frame' || n.type === 'rect' || n.type === 'ellipse' || n.type === 'path') && fillsOf(n).length > 0;
const stopsOf = (f: ResolvedFill): string[] => (f.type === 'solid' ? [f.color] : (f as { stops: { color: string }[] }).stops.map((s) => s.color));
/** Colour under the text is not predictable: picture, effect, or a tile/part of the box (v26 `placement`). */
const busyFill = (f: ResolvedFill): boolean => f.type === 'image' || f.type === 'noise' || f.type === 'mesh' || (f as { placement?: unknown }).placement !== undefined;

/** Opacity of the node path + its ancestor frames (alpha) and whether opacity < 1 / blend is on the path (estimate). */
function pathAlpha(ctx: BoardContext, n: ChildNode): { alpha: number; warn: boolean } {
  let alpha = 1;
  let warn = false;
  for (const x of [n, ...ancestors(ctx, n).filter((a): a is FrameNode => a.type === 'frame')]) {
    const e = effectsOf(x);
    if (e.opacity !== undefined && e.opacity < 1) {
      alpha *= e.opacity;
      warn = true;
    }
    if ((e.blend && e.blend !== 'normal') || recoloured(e)) warn = true;
  }
  return { alpha, warn };
}

/** Effective background behind `rect`: color candidates (gradient stops → several) or a skip reason (undetermined). */
type Backdrop = { cands: RGB[]; warn: boolean } | { skip: 'image' | 'partial' | 'cover' | 'many' };

/**
 * LC-04 effective background for a target rectangle (text ink, icon/control bounds) with document order `order`. Layers = filled
 * nodes before `order` that intersect `rect` (target ancestors, or containing `rect` fully; partial/ellipse/path → undetermined),
 * except ids in `exclude`; filled nodes after `order` that intersect → undetermined; image/noise/mesh → undetermined;
 * gradient/opacity/blend/backdrop blur → `warn`. Composited from the top layer down to an opaque fill (no fill: board, then white).
 */
function backdrop(ctx: BoardContext, painters: readonly ChildNode[], rect: Rect, order: number, ancIds: ReadonlySet<string>, exclude: ReadonlySet<string>): Backdrop {
  let warn = false;
  for (const p of painters) {
    if (ctx.order.get(p.id)! <= order || exclude.has(p.id)) continue;
    const v = visibleRect(ctx, p);
    if (v && intersect(v, rect)) return { skip: 'cover' };
  }
  type Layer = { node: ChildNode | Container; partial: boolean; alpha: number };
  const layers: Layer[] = [];
  for (const p of painters) {
    if (ctx.order.get(p.id)! >= order || exclude.has(p.id)) continue;
    const isAnc = ancIds.has(p.id);
    const v = visibleRect(ctx, p);
    if (!v || !intersect(v, rect)) continue;
    const shape = p.type === 'ellipse' || p.type === 'path';
    let partial = shape || (!isAnc && !contains(v, rect));
    let alpha = 1;
    for (const n of [p, ...ancestors(ctx, p).filter((a) => a.type === 'frame' && !ancIds.has(a.id))]) {
      const e = effectsOf(n);
      if (!isAnc && reshaped(e)) partial = true;
      if (recoloured(e) || (e.backdropFilters?.length ?? 0) > 0) warn = true;
      if (e.opacity !== undefined && e.opacity < 1) alpha *= e.opacity;
      if ((e.opacity !== undefined && e.opacity < 1) || (e.blend && e.blend !== 'normal') || (e.backdropBlur ?? 0) > 0) warn = true;
    }
    layers.push({ node: p, partial, alpha });
  }
  layers.sort((a, b) => (ctx.order.get(a.node.id) ?? 0) - (ctx.order.get(b.node.id) ?? 0));
  // Go down from the top layer to a fully opaque fill (the base).
  type Paint = { fill: ResolvedFill; alpha: number };
  const above: Paint[] = [];
  let base: RGB[] | undefined;
  scan: for (let i = layers.length - 1; i >= 0; i--) {
    const l = layers[i]!;
    if (l.partial) return { skip: 'partial' };
    const fills = fillsOf(l.node);
    for (let j = fills.length - 1; j >= 0; j--) {
      const f = fills[j]!;
      if (busyFill(f)) return { skip: 'image' };
      const stops = stopsOf(f);
      if (f.type !== 'solid') warn = true;
      if (l.alpha >= 1 && stops.every((c) => parseHex(c)[3] >= 1)) {
        base = stops.map((c) => parseHex(c).slice(0, 3) as RGB);
        break scan;
      }
      above.push({ fill: f, alpha: l.alpha });
    }
  }
  if (!base) {
    const bf = fillsOf(ctx.board);
    if (bf.some(busyFill)) return { skip: 'image' };
    base = [[1, 1, 1]];
    for (const f of bf) {
      if (f.type !== 'solid') warn = true;
      const stops = stopsOf(f);
      base = base.flatMap((c) => stops.map((s) => over(parseHex(s), c)));
    }
  }
  let cands = base;
  for (let k = above.length - 1; k >= 0; k--) {
    const { fill: f, alpha } = above[k]!;
    const stops = stopsOf(f);
    cands = cands.flatMap((c) => stops.map((s) => over(parseHex(s), c, alpha)));
    if (cands.length > MAX_CANDIDATES) return { skip: 'many' };
  }
  return { cands, warn };
}

/** Worst ratio of color `fg` (alpha × `alpha`) composited over each background candidate. */
function worstOver(fg: RGBA, alpha: number, cands: readonly RGB[]): { ratio: number; fg: RGB; bg: RGB } | undefined {
  let worst: { ratio: number; fg: RGB; bg: RGB } | undefined;
  for (const bg of cands) {
    const c = over(fg, bg, alpha);
    const ratio = contrastRatio(c, bg);
    if (!worst || ratio < worst.ratio) worst = { ratio, fg: c, bg };
  }
  return worst;
}

const floor2 = (r: number): number => Math.floor(r * 100) / 100;
const idsOf = (n: ChildNode): Set<string> => new Set([n.id, ...descendants(n).map((d) => d.id)]);

const CONTROL_EXPECTED = `≥ ${CONTRAST_MIN.nonText}:1 against the background: border-input stroke (#7D8798) or a contrasting control fill`;

/** `Input /`, `Radio /`, `Checkbox /` control borders (outermost) ≥ 3:1 against the background. */
function controlIssues(ctx: BoardContext, painters: readonly ChildNode[]): Finding[] {
  const out: Finding[] = [];
  for (const k of ctx.nodes) {
    if (k.type !== 'frame' || !namedAny(k, CONTROL_PREFIXES)) continue;
    const anc = ancestors(ctx, k);
    if (anc.some((a) => a.type === 'frame' && namedAny(a, CONTROL_PREFIXES))) continue;
    const v = visibleRect(ctx, k);
    if (!v || area(v) <= 0) continue;
    const path = pathAlpha(ctx, k);
    if (path.alpha <= 0) continue;
    const bd = backdrop(ctx, painters, v, ctx.order.get(k.id)!, new Set(anc.map((a) => a.id)), idsOf(k));
    if ('skip' in bd) continue;
    // Border paint: control stroke + fill; without both → painted frame/rect/ellipse descendants (not text/icon).
    type BorderPaint = { colors: string[]; alpha: number };
    const own = (n: ChildNode, alpha: number): BorderPaint[] | undefined => {
      const paints: BorderPaint[] = [];
      const s = (n as { stroke?: { color: string } }).stroke;
      if (s) paints.push({ colors: [s.color], alpha });
      for (const f of fillsOf(n)) {
        if (busyFill(f)) return undefined;
        const colors = stopsOf(f);
        if (colors.some((c) => parseHex(c)[3] > 0)) paints.push({ colors, alpha });
      }
      return paints;
    };
    let paints = own(k, path.alpha);
    if (paints === undefined) continue;
    let warn = path.warn || bd.warn;
    if (paints.length === 0) {
      const iconBorder = namedAny(k, ['Checkbox /', 'Radio /']);
      for (const d of descendants(k)) {
        // Checkbox/Radio drawn with an icon (e.g. lucide square/circle): the icon = the border.
        if (iconBorder && d.type === 'icon' && visibleRect(ctx, d)) {
          const dp = pathAlpha(ctx, d);
          if (dp.alpha <= 0) continue;
          warn ||= dp.warn;
          paints.push({ colors: [d.color ?? '#000000'], alpha: dp.alpha });
          continue;
        }
        if ((d.type !== 'frame' && d.type !== 'rect' && d.type !== 'ellipse') || !visibleRect(ctx, d)) continue;
        const dp = pathAlpha(ctx, d);
        if (dp.alpha <= 0) continue;
        const p = own(d, dp.alpha);
        if (p === undefined) {
          paints = undefined;
          break;
        }
        if (p.length) warn ||= dp.warn;
        paints.push(...p);
      }
      if (paints === undefined) continue;
    }
    const level = warn ? 'warning' : levelOf('LC-04');
    if (paints.length === 0) {
      out.push(finding('LC-04', level, k, 'control border: no visible border (no stroke and no fill)', CONTROL_EXPECTED));
      continue;
    }
    // Ratio = maximum over the border paints; each paint is judged against the worst background candidate (worst gradient stop).
    let best: { ratio: number; fg: RGB; bg: RGB } | undefined;
    for (const p of paints) {
      let worst: { ratio: number; fg: RGB; bg: RGB } | undefined;
      for (const c of p.colors) {
        const w = worstOver(parseHex(c), p.alpha, bd.cands);
        if (w && (!worst || w.ratio < worst.ratio)) worst = w;
      }
      if (worst && (!best || worst.ratio > best.ratio)) best = worst;
    }
    if (!best || best.ratio >= CONTRAST_MIN.nonText) continue;
    out.push(
      finding(
        'LC-04',
        level,
        k,
        clip120(`control border ${floor2(best.ratio)}:1 (${toHex(best.fg)} on ${toHex(best.bg)}${warn ? ', gradient/opacity/blend: estimate' : ''})`),
        CONTROL_EXPECTED,
      ),
    );
  }
  return out;
}

/** Components whose label = text inside the nearest component. */
const LABEL_COMPONENTS = ['Button /', 'IconButton /', 'Tab /', 'Link /', 'Chip /', 'Badge /', 'Input /', 'Radio /', 'Checkbox /', 'Stepper /'];
/** System chrome (drawn by the OS above everything): its icons and text are not judged as unlabeled icon/scrim. */
const SYSTEM_CHROME = ['Status bar', 'Home indicator'];
const ICON_BRAND_LIBS = new Set(['simple-icons']);

/** Visible content for icon label search: non-empty text, icon, path, painted node, or a frame holding those. */
const hasContent = (n: ChildNode): boolean =>
  n.type === 'text'
    ? nonEmpty(n)
    : n.type === 'icon' || n.type === 'path' || fillsOf(n).length > 0 || (n as { stroke?: unknown }).stroke !== undefined || (n.type === 'frame' && n.children.some(hasContent));
const hasVisibleText = (ctx: BoardContext, scope: Container): boolean =>
  (scope.type === 'board' ? ctx.nodes : [scope, ...descendants(scope)]).some((t) => t.type === 'text' && nonEmpty(t) && (t.opacity ?? 1) > 0 && visibleRect(ctx, t) !== undefined);

const iconOnly = (n: ChildNode): boolean => n.type === 'icon' || (n.type === 'frame' && n.children.length > 0 && n.children.every(iconOnly));
/** Short value text: visible, has a digit, ≤ ICON_GROUP_LABEL_MAX characters. */
const valueLabel = (ctx: BoardContext, c: ChildNode): boolean =>
  c.type === 'text' && nonEmpty(c) && /\d/.test(c.content) && [...c.content.trim()].length <= ICON_GROUP_LABEL_MAX && (c.opacity ?? 1) > 0 && visibleRect(ctx, c) !== undefined;

/**
 * Labeled icon: the nearest component holds text; without a component, the first ancestor with another content child holds text.
 * A row of only icons (the other children of that ancestor are only icons, e.g. a star rating) is labeled when the first ancestor with
 * non-icon content has adjacent short value text (direct child, has a digit, ≤ 40 characters: "4.8", "1,284 reviews").
 */
function iconLabeled(ctx: BoardContext, n: ChildNode, anc: readonly Container[]): boolean {
  const comp = anc.find((a) => a.type === 'frame' && namedAny(a, LABEL_COMPONENTS));
  if (comp) return hasVisibleText(ctx, comp);
  let cur: { id: string } = n;
  let group = false;
  for (const a of anc) {
    const others = a.children.filter((c) => c.id !== cur.id && hasContent(c));
    cur = a;
    if (!others.length) continue;
    if (!group) {
      if (others.every(iconOnly)) {
        group = true;
        continue;
      }
      // An icon row without a wrapper (e.g. stars directly in a row): labeled only by value text, same as a wrapped row.
      if (n.type === 'icon' && others.some((c) => c.type === 'icon' && c.lib === n.lib && c.icon === n.icon)) return others.some((c) => valueLabel(ctx, c));
      return hasVisibleText(ctx, a);
    }
    if (others.every(iconOnly)) continue;
    return others.some((c) => valueLabel(ctx, c));
  }
  return false;
}

const ICON_EXPECTED = `≥ ${CONTRAST_MIN.nonText}:1 against the background (e.g. dark amber for stars), or add a text label (e.g. the rating value in that row)`;

/** UI icons without a text label ≥ 3:1 against the background (`simple-icons` logos and chrome icons skipped). */
function iconIssues(ctx: BoardContext, painters: readonly ChildNode[]): Finding[] {
  const out: Finding[] = [];
  for (const n of ctx.nodes) {
    if (n.type !== 'icon' || ICON_BRAND_LIBS.has(n.lib)) continue;
    const v = visibleRect(ctx, n);
    if (!v || area(v) <= 0) continue;
    const anc = ancestors(ctx, n);
    if (anc.some((a) => namedAny(a, SYSTEM_CHROME))) continue;
    const path = pathAlpha(ctx, n);
    if (path.alpha <= 0 || iconLabeled(ctx, n, anc)) continue;
    const bd = backdrop(ctx, painters, v, ctx.order.get(n.id)!, new Set(anc.map((a) => a.id)), new Set([n.id]));
    if ('skip' in bd) continue;
    const worst = worstOver(parseHex(n.color ?? '#000000'), path.alpha, bd.cands);
    if (!worst || worst.ratio >= CONTRAST_MIN.nonText) continue;
    const warn = path.warn || bd.warn;
    out.push(
      finding(
        'LC-04',
        warn ? 'warning' : levelOf('LC-04'),
        n,
        clip120(`unlabeled icon ${floor2(worst.ratio)}:1 (${toHex(worst.fg)} on ${toHex(worst.bg)}${warn ? ', gradient/opacity/blend: estimate' : ''})`),
        ICON_EXPECTED,
      ),
    );
  }
  return out;
}

/** All four corners of `r` inside the ellipse that fills `v`. */
const inEllipse = (v: Rect, r: Rect): boolean => {
  const cx = v.x + v.width / 2;
  const cy = v.y + v.height / 2;
  const rx = v.width / 2;
  const ry = v.height / 2;
  if (rx <= 0 || ry <= 0) return false;
  return [
    [r.x, r.y],
    [right(r), r.y],
    [r.x, bottom(r)],
    [right(r), bottom(r)],
  ].every(([x, y]) => ((x! - cx) / rx) ** 2 + ((y! - cy) / ry) ** 2 <= 1);
};

const SCRIM_EXPECTED = `put a solid fill scrim with opacity ≥ ${String(SCRIM_MIN_ALPHA)} between the image/effect and the text, or move to a calm area`;

/** Text over a photo/multi-hue gradient/blur effect without a scrim (solid fill alpha × opacity ≥ 0.5 containing the ink) → warning; system chrome skipped. */
function scrimIssues(ctx: BoardContext): Finding[] {
  const out: Finding[] = [];
  const layersAll = ctx.nodes.filter((p) => (p.type === 'frame' || p.type === 'rect' || p.type === 'ellipse' || p.type === 'path') && (fillsOf(p).length > 0 || ((p as { blur?: number }).blur ?? 0) > 0));
  for (const t of texts(ctx)) {
    if (!nonEmpty(t) || (t.opacity ?? 1) <= 0 || !visibleRect(ctx, t)) continue;
    const ink = inkRect(ctx, t);
    if (!ink || area(ink) <= 0) continue;
    const anc = ancestors(ctx, t);
    if (anc.some((a) => namedAny(a, SYSTEM_CHROME))) continue;
    const order = ctx.order.get(t.id)!;
    const ancIds = new Set(anc.map((a) => a.id));
    const under: (ChildNode | Container)[] = [ctx.board];
    for (const p of layersAll) {
      if (ctx.order.get(p.id)! >= order) continue;
      const v = visibleRect(ctx, p);
      if (v && intersect(v, ink)) under.push(p);
    }
    // Solid fill ≥ SCRIM_MIN_ALPHA (color alpha × path opacity outside the text ancestors) containing the ink; `from` = first fill index.
    const scrimFill = (p: ChildNode | Container, from = 0): boolean => {
      if (p.type === 'path') return false;
      const v = p.type === 'board' ? ctx.boardRect : visibleRect(ctx, p);
      if (!v || !contains(v, ink)) return false;
      if (p.type === 'ellipse' && !inEllipse(ctx.bounds.get(p.id) ?? v, ink)) return false;
      let a = 1;
      if (p.type !== 'board')
        for (const q of [p, ...ancestors(ctx, p)]) {
          const o = effectsOf(q).opacity;
          if (o !== undefined && !ancIds.has(q.id)) a *= o;
        }
      return fillsOf(p)
        .slice(from)
        .some((f) => f.type === 'solid' && parseHex(f.color)[3] * a >= SCRIM_MIN_ALPHA);
    };
    let busy = -1;
    let busyAt = 0;
    let kind = '';
    under.forEach((p, i) => {
      const fills = fillsOf(p);
      const img = fills.findLastIndex((f) => f.type === 'image');
      const fx = fills.findLastIndex((f) => f.type === 'noise' || f.type === 'mesh');
      const grad = fills.findLastIndex(multiHue);
      const top = Math.max(img, fx, grad);
      if (top >= 0) {
        busy = i;
        busyAt = top + 1;
        kind = top === img ? 'a photo' : top === grad ? 'a gradient' : 'an effect';
      } else if (p.type !== 'board' && ((p as { blur?: number }).blur ?? 0) >= EFFECT_BLUR_MIN && !scrimFill(p)) {
        busy = i;
        busyAt = fills.length;
        kind = 'an effect';
      }
    });
    if (busy < 0) continue;
    // Scrim: a solid fill above the busy layer (on the same node after the busy fill, or a later layer).
    if (scrimFill(under[busy]!, busyAt) || under.slice(busy + 1).some((p) => scrimFill(p))) continue;
    out.push(
      finding(
        'LC-04',
        'warning',
        t,
        clip120(`scrim: text over ${kind} without a scrim (solid fill ≥ ${String(SCRIM_MIN_ALPHA)}) ${quote(t.content)}`),
        SCRIM_EXPECTED,
      ),
    );
  }
  return out;
}

type TextStyleLike = { color?: string | undefined; fills?: readonly ResolvedFill[] | undefined; background?: string | undefined };

/** Colours the glyphs are painted with: a plain colour, the stops of the top gradient (v26 `fills`), or unknown (picture). */
function glyphColors(own: TextStyleLike, base?: TextStyleLike): string[] | undefined {
  const s = own.fills?.length || own.color !== undefined ? own : (base ?? own);
  const top = s.fills?.at(-1);
  if (!top) return [s.color ?? '#000000'];
  return busyFill(top) ? undefined : stopsOf(top);
}

/**
 * Parts of a text to judge: the text itself, then every run with its own paint or background (v26). The text itself is
 * left out when such runs cover all of its characters.
 */
function textPaints(t: TextNode): { colors: string[]; background?: string | undefined; estimate: boolean }[] {
  const special = (t.runs ?? []).filter((r) => r.style.background !== undefined || r.style.fills?.length);
  const out: { colors: string[]; background?: string | undefined; estimate: boolean }[] = [];
  let rest = t.content;
  for (const r of special) rest = rest.slice(0, r.start) + ' '.repeat(r.length) + rest.slice(r.start + r.length);
  const add = (colors: string[] | undefined, background?: string) => {
    if (colors) out.push({ colors, background, estimate: colors.length > 1 });
  };
  if (rest.trim()) add(glyphColors(t));
  for (const r of special) add(glyphColors(r.style, t), r.style.background);
  return out;
}

export function lc04(ctx: BoardContext): Finding[] {
  const out: Finding[] = [];
  const painters = ctx.nodes.filter(isPainter);
  for (const t of texts(ctx)) {
    if (!nonEmpty(t) || (t.opacity ?? 1) <= 0) continue;
    const ink = inkRect(ctx, t);
    if (!ink || area(ink) <= 0 || !visibleRect(ctx, t)) continue;
    const anc = ancestors(ctx, t);
    const path = pathAlpha(ctx, t);
    const bd = backdrop(ctx, painters, ink, ctx.order.get(t.id)!, new Set(anc.map((a) => a.id)), new Set());
    if ('skip' in bd) continue;
    let warn = path.warn || bd.warn;
    let worst: ReturnType<typeof worstOver>;
    for (const p of textPaints(t)) {
      const cands = p.background === undefined ? bd.cands : bd.cands.map((c) => over(parseHex(p.background!), c, path.alpha));
      // Gradient text is judged by its most readable stop: a stop that fades out on purpose is not a finding.
      const best = p.colors.map((c) => worstOver(parseHex(c), path.alpha, cands)).reduce((a, b) => (!a || (b && b.ratio > a.ratio) ? b : a), undefined);
      if (!best || (worst && best.ratio >= worst.ratio)) continue;
      worst = best;
      warn = path.warn || bd.warn || p.estimate;
    }
    if (!worst) continue;
    const min = textContrastMin(t);
    if (worst.ratio >= min) continue;
    out.push(
      finding(
        'LC-04',
        warn ? 'warning' : levelOf('LC-04'),
        t,
        clip120(`contrast ${floor2(worst.ratio)}:1 (${toHex(worst.fg)} on ${toHex(worst.bg)}${warn ? ', gradient/opacity/blend: estimate' : ''}) ${quote(t.content)}`),
        `≥ ${min}:1 after compositing: darker/lighter text or a more contrasting background; acc2/yellow are not for small text`,
      ),
    );
  }
  // Text that already has a contrast finding gets no scrim warning too (one cap slot per text).
  const flagged = new Set(out.map((f) => f.nodeId));
  return [...out, ...controlIssues(ctx, painters), ...iconIssues(ctx, painters), ...scrimIssues(ctx).filter((f) => !flagged.has(f.nodeId))];
}

// ---------------------------------------------------------------------------
// LC-23 · gap between text and badge/button/icon in a Row < 8 (warning)
// ---------------------------------------------------------------------------

export const ROW_GAP_MIN = 8;

export function lc23(ctx: BoardContext): Finding[] {
  const out: Finding[] = [];
  const isTarget = (n: ChildNode) => (n.type === 'frame' && (named(n, 'Badge /') || named(n, 'Button /') || named(n, 'IconButton /'))) || (n.type === 'icon' && n.size >= 20);
  /** Text or a frame with text (not the target): box = bounds ∪ text ink inside it. */
  const textExtent = (n: ChildNode): Rect | undefined => {
    if (isTarget(n)) return undefined;
    if (n.type === 'text') return nonEmpty(n) ? inkRect(ctx, n) : undefined;
    const ts = textsIn(n);
    if (!ts.length) return undefined;
    let r: Rect | undefined = ctx.bounds.get(n.id);
    for (const t of ts) {
      const i = ctx.ink.get(t.id);
      if (r && i) r = union(r, i);
    }
    return r;
  };
  for (const row of ctx.nodes) {
    if (row.type !== 'frame' || row.layout !== 'row' || inComponent(ctx, row)) continue;
    const flow = row.children.filter((k) => isFlowChild(row, k) && !!visibleRect(ctx, k));
    for (let i = 1; i < flow.length; i++) {
      const a = flow[i - 1]!;
      const b = flow[i]!;
      let gap: number | undefined;
      let target: ChildNode | undefined;
      let other: ChildNode | undefined;
      const ea = textExtent(a);
      const eb = textExtent(b);
      if (ea && isTarget(b)) {
        gap = ctx.bounds.get(b.id)!.x - right(ea);
        [target, other] = [b, a];
      } else if (isTarget(a) && eb) {
        gap = eb.x - right(ctx.bounds.get(a.id)!);
        [target, other] = [a, b];
      }
      if (gap === undefined || gap >= ROW_GAP_MIN - TOLERANCE) continue;
      // Suggestion only when the Row's own gap < 8 (gaps from other causes need judgment).
      const rowGap = typeof row.gap === 'number' && row.gap >= 0 && row.gap < ROW_GAP_MIN ? patchFix(`Row gap ${ROW_GAP_MIN}`, row.id, { gap: ROW_GAP_MIN }) : undefined;
      out.push(finding('LC-23', 'warning', target!, `${num(gap)}px gap to text ${other!.name} (${other!.id})`, `≥ ${ROW_GAP_MIN}: Row gap ≥ 8, text width:'fill', badge/icon hug`, { suggestions: [rowGap] }));
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// LC-24 · badge proportion in a row (warning)
// ---------------------------------------------------------------------------

export function lc24(ctx: BoardContext): Finding[] {
  const out: Finding[] = [];
  const isBadge = (n: ChildNode) => n.type === 'frame' && named(n, 'Badge /');
  /** Sibling text (depth ≤ 2 from the row), without badge content. */
  const siblingTexts = (row: Container, unit: ChildNode): TextNode[] => {
    const outT: TextNode[] = [];
    for (const k of row.children) {
      if (k === unit || isBadge(k) || !isFlowChild(row, k)) continue;
      if (k.type === 'text' && nonEmpty(k)) outT.push(k);
      if (k.type === 'frame') for (const g of k.children) if (g.type === 'text' && nonEmpty(g)) outT.push(g);
    }
    return outT;
  };
  for (const b of ctx.nodes) {
    if (!isBadge(b) || !visibleRect(ctx, b)) continue;
    if (ancestors(ctx, b).some((a) => a.type === 'frame' && isComponent(a))) continue;
    let unit: ChildNode = b;
    let row = ctx.parentOf.get(b.id)!;
    let sib = siblingTexts(row, unit);
    // Wrapper with only badges (e.g. a status column, badge group): go up at most 2 levels.
    for (let up = 0; !sib.length && up < 2 && row.type === 'frame'; up++) {
      unit = row;
      row = ctx.parentOf.get(row.id)!;
      sib = siblingTexts(row, unit);
    }
    if (!sib.length || row.type !== 'frame' || row.layout !== 'row') continue;
    const big = sib.reduce((m, t) => (t.size > m.size || (t.size === m.size && lineHeightOf(ctx, t) > lineHeightOf(ctx, m)) ? t : m));
    const lh = lineHeightOf(ctx, big);
    const h = ctx.bounds.get(b.id)?.height ?? 0;
    const own = textsIn(b);
    const ownSize = Math.max(0, ...own.map((t) => t.size));
    const ownLines = Math.max(0, ...own.map((t) => ctx.textMeasure.get(t.id)?.lines ?? 1));
    const issues: string[] = [];
    if (h > lh + TOLERANCE) issues.push(`height ${num(h)} > line-height ${num(lh)}`);
    if (ownSize > 0 && ownSize >= big.size) issues.push(`text ${num(ownSize)} ≥ ${num(big.size)}`);
    if (ownLines > 1) issues.push(`text on ${ownLines} lines`);
    if (!issues.length) continue;
    out.push(finding('LC-24', 'warning', b, `${issues.join(', ')} next to ${quote(big.content)}`, `Badge sm (20, text 12) in rows; md (24) only beside titles ≥ 18; 1 line, hug`));
  }
  return out;
}

// ---------------------------------------------------------------------------
// LC-18 · nested cards (warning)
// ---------------------------------------------------------------------------

export function lc18(ctx: BoardContext): Finding[] {
  const isCard = (n: ChildNode | Container): n is FrameNode => {
    if (n.type !== 'frame' || isComponent(n) || named(n, 'Overlay /') || n.children.length < 2) return false;
    if (!(fillsOf(n).length > 0 || strokeAll(n))) return false;
    const p = paddingOf(n);
    return Math.min(p.t, p.r, p.b, p.l) >= 12;
  };
  const elevated = (n: ChildNode) => strokeAll(n) || dropShadow(n);
  const out: Finding[] = [];
  for (const c of ctx.nodes) {
    if (!isCard(c) || !elevated(c) || !visibleRect(ctx, c)) continue;
    const outer = ancestors(ctx, c).find((a): a is FrameNode => isCard(a) && elevated(a));
    if (!outer) continue;
    out.push(finding('LC-18', 'warning', c, `card with ${strokeAll(c) ? 'an outline' : 'a shadow'} inside card ${outer.name} (${outer.id})`, 'one layer: make the inner card a row/area without outline and shadow, or put the title outside the card'));
  }
  return out;
}

// ---------------------------------------------------------------------------
// LC-25 · radius not concentric (warning)
// ---------------------------------------------------------------------------

export const CONCENTRIC_MAX_PAD = 24;
const CORNERS = [
  { key: 'top left', i: 0, h: 'l', v: 't' },
  { key: 'top right', i: 1, h: 'r', v: 't' },
  { key: 'bottom right', i: 2, h: 'r', v: 'b' },
  { key: 'bottom left', i: 3, h: 'l', v: 'b' },
] as const;

/** Radius with corner `i` replaced by `v`; a numeric radius (all corners equal) stays a number. */
function setCorner(r: number | readonly number[] | undefined, i: number, v: number): number | number[] {
  if (r === undefined || typeof r === 'number') return v;
  const out = [...r];
  out[i] = v;
  return out;
}

export function lc25(ctx: BoardContext): Finding[] {
  const out: Finding[] = [];
  const radii = (n: { radius?: number | readonly number[] | undefined }): [number, number, number, number] => {
    const r = n.radius ?? 0;
    return typeof r === 'number' ? [r, r, r, r] : [r[0]!, r[1]!, r[2]!, r[3]!];
  };
  for (const p of ctx.nodes) {
    if (p.type !== 'frame' || !p.children.length) continue;
    const pr = ctx.bounds.get(p.id);
    if (!pr) continue;
    const ro = radii(p);
    const full = Math.min(pr.width, pr.height) / 2 - TOLERANCE;
    const pad = paddingOf(p);
    for (const c of p.children) {
      if ((c.type !== 'frame' && c.type !== 'rect') || !(fillsOf(c).length > 0 || c.stroke !== undefined)) continue;
      const cr = ctx.bounds.get(c.id);
      if (!cr || area(cr) <= 0) continue;
      const ri = radii(c);
      const cFull = Math.min(cr.width, cr.height) / 2 - TOLERANCE;
      for (const k of CORNERS) {
        const Ro = ro[k.i];
        const Ri = ri[k.i];
        const ph = pad[k.h];
        const pv = pad[k.v];
        if (Ro <= 0 || Ro >= full || Ri >= cFull) continue;
        if (ph <= 0 || pv <= 0 || ph > CONCENTRIC_MAX_PAD || pv > CONCENTRIC_MAX_PAD || Math.abs(ph - pv) > 2) continue;
        const ex = k.h === 'l' ? pr.x + ph : right(pr) - ph;
        const ey = k.v === 't' ? pr.y + pv : bottom(pr) - pv;
        const cx = k.h === 'l' ? cr.x : right(cr);
        const cy = k.v === 't' ? cr.y : bottom(cr);
        if (Math.abs(cx - ex) > 1 || Math.abs(cy - ey) > 1) continue;
        const pp = Math.min(ph, pv);
        if (Math.abs(Ro - (Ri + pp)) <= 2) continue;
        const inner = Ro - pp;
        out.push(
          finding(
            'LC-25',
            'warning',
            c,
            `radius ${num(Ri)} at ${k.key} corner of ${p.name} (radius ${num(Ro)}, padding ${num(pp)})`,
            inner >= 6 ? `outer = inner + padding: inner radius ${num(inner)} or outer ${num(Ri + pp)}` : `outer = inner + padding: outer ${num(Math.max(Ri, 6) + pp)} (inner ≥ 6) or less padding`,
            {
              suggestions:
                inner >= 6
                  ? [patchFix(`Inner radius ${num(inner)}`, c.id, { radius: setCorner(c.radius, k.i, inner) }), patchFix(`Outer radius ${num(Ri + pp)}`, p.id, { radius: setCorner(p.radius, k.i, Ri + pp) })]
                  : [patchFix(`Outer radius ${num(Math.max(Ri, 6) + pp)}`, p.id, { radius: setCorner(p.radius, k.i, Math.max(Ri, 6) + pp) })],
            },
          ),
        );
        break;
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// LC-26 · heading rhythm: space above ≤ space below (warning)
// ---------------------------------------------------------------------------

/** A value (price, number, time), not a heading: has a digit and ≤ 4 letters. */
const isValue = (s: string): boolean => /\d/.test(s) && (s.match(/\p{L}/gu)?.length ?? 0) <= 4;

export function lc26(ctx: BoardContext): Finding[] {
  const out: Finding[] = [];
  /** Previous content group: text > 14 or ≥ 2 texts (overline/kicker, icons, badges do not count). */
  const isContent = (n: ChildNode) => {
    if (n.type === 'frame' && named(n, 'Badge /')) return false;
    const ts = textsIn(n);
    return ts.length >= 2 || ts.some((t) => t.size > 14);
  };
  for (const h of texts(ctx)) {
    if (!nonEmpty(h) || h.size < 20 || (h.weight ?? 400) < 600 || named(h, 'KPI /') || named(h, 'Display /') || isValue(h.content)) continue;
    let unit: ChildNode = h;
    let col = ctx.parentOf.get(h.id)!;
    if (col.type === 'frame' && col.layout === 'row') {
      const biggest = Math.max(...textsIn(col).map((t) => t.size));
      const pp = ctx.parentOf.get(col.id);
      if (h.size < biggest || !pp || !isFlowChild(pp, col)) continue;
      unit = col;
      col = pp;
    }
    const isColumn = col.type === 'board' || (col.layout ?? 'none') === 'column';
    if (!isColumn || !isFlowChild(col, unit)) continue;
    const flow = col.children.filter((k) => {
      const r = ctx.bounds.get(k.id);
      return isFlowChild(col, k) && !!r && area(r) > 0;
    });
    const i = flow.indexOf(unit);
    if (i <= 0 || i >= flow.length - 1) continue;
    const prev = flow[i - 1]!;
    if (!isContent(prev)) continue;
    const ur = ctx.bounds.get(unit.id)!;
    const above = ur.y - bottom(ctx.bounds.get(prev.id)!);
    const below = ctx.bounds.get(flow[i + 1]!.id)!.y - bottom(ur);
    if (above > below + TOLERANCE) continue;
    out.push(finding('LC-26', 'warning', h, `heading ${quote(h.content)}: space above ${num(above)} ≤ below ${num(below)}`, 'heading + content in one group (gap 8–16), between groups ≥ 2× (e.g. 24–32)'));
  }
  return out;
}

// ---------------------------------------------------------------------------
// LC-27 · font sizes per board (warning)
// ---------------------------------------------------------------------------

export const MAX_TEXT_SIZES = 6;

export function lc27(ctx: BoardContext): Finding[] {
  const sizes = [...new Set(texts(ctx).filter((t) => nonEmpty(t) && visibleRect(ctx, t)).map((t) => t.size))].sort((a, b) => a - b);
  if (sizes.length <= MAX_TEXT_SIZES) return [];
  return [finding('LC-27', 'warning', ctx.board, `${sizes.length} font sizes: ${sizes.map(num).join(', ')}`, `≤ ${MAX_TEXT_SIZES} (ideally ±5): merge roles that are close`)];
}

// ---------------------------------------------------------------------------
// LC-28 · line length (warning)
// ---------------------------------------------------------------------------

export const MAX_LINE_CHARS = 80;

export function lc28(ctx: BoardContext): Finding[] {
  const out: Finding[] = [];
  for (const t of texts(ctx)) {
    const lines = ctx.textMeasure.get(t.id)?.lines ?? 0;
    if (lines < 2 || !nonEmpty(t)) continue;
    const avg = [...t.content.replace(/\n/g, '')].length / lines;
    if (avg <= MAX_LINE_CHARS) continue;
    // Suggestion: ±75 characters (average glyph width ≈ 0.5 em) → max width size × 37.5, rounded to a multiple of 8.
    const max = Math.round((t.size * 37.5) / 8) * 8;
    const limit = typeof t.width === 'number' ? { width: max } : { maxWidth: max };
    out.push(finding('LC-28', 'warning', t, `${Math.round(avg)} characters per line on average (${lines} lines)`, `45–75 characters: narrow the text width (e.g. 560–680 for 16px)`, { suggestions: [patchFix(`Limit width to ${max}`, t.id, limit)] }));
  }
  return out;
}

// ---------------------------------------------------------------------------
// LC-29 · thin weight on small text (warning)
// ---------------------------------------------------------------------------

export function lc29(ctx: BoardContext): Finding[] {
  return texts(ctx)
    .filter((t) => nonEmpty(t) && (t.weight ?? 400) < 400 && t.size < 18)
    .map((t) => finding('LC-29', 'warning', t, `weight ${t.weight} at ${num(t.size)}px ${quote(t.content)}`, 'weight ≥ 400 for text < 18px (thin only ≥ 28px)', { fix: patchFix('Weight 400', t.id, { weight: 400 }) }));
}

// ---------------------------------------------------------------------------
// LC-30 · punctuation (warning)
// ---------------------------------------------------------------------------

/** Number/time ranges with a hyphen (`09.00-10.00`, `5-10`); ISO dates, phone numbers, codes do not match. */
const NUM = String.raw`\d{1,3}(?:[.,:]\d{1,3})*`;
export const RANGE_HYPHEN = new RegExp(String.raw`(?<![\p{L}\d.,:/#+-])${NUM} ?- ?${NUM}(?![\p{L}\d/-])`, 'u');

const RANGE_HYPHEN_ALL = new RegExp(RANGE_HYPHEN.source, 'gu');

/**
 * LC-30 fix: hyphenated number ranges → en dash without spaces; "..." → "…" when `ellipsis`. `spaced:false`
 * (safe fix, review 33-3) only replaces ranges without spaces (`09.00-17.00`); a spaced `a - b` may be a subtraction.
 */
export function punctuated(content: string, ellipsis: boolean, spaced = true): string {
  const ranged = content.replace(RANGE_HYPHEN_ALL, (m) => (spaced || !/ /.test(m) ? m.replace(/ ?- ?/, '–') : m));
  return ellipsis ? ranged.replace(/\.\.\./g, '…') : ranged;
}

export function lc30(ctx: BoardContext): Finding[] {
  const out: Finding[] = [];
  for (const t of texts(ctx)) {
    const issues: string[] = [];
    // Mono text may be a code snippet: "..." there is not a prose ellipsis.
    if (t.content.includes('...') && !/mono/i.test(t.family ?? '')) issues.push('"..." (use "…")');
    const m = RANGE_HYPHEN.exec(t.content);
    if (m) issues.push(`hyphen in range ${JSON.stringify(m[0])} (use "–")`);
    if (issues.length) {
      // Review 33-3: mono (code) text never gets a safe fix; spaced ranges (`10 - 5`) are suggestions only.
      const mono = /mono/i.test(t.family ?? '');
      const safe = mono ? t.content : punctuated(t.content, true, false);
      const full = punctuated(t.content, !mono);
      out.push(
        finding('LC-30', 'warning', t, `${issues.join('; ')} in ${quote(t.content)}`, 'en dash for ranges (09.00–10.00), the … character for ellipses', {
          fix: safe !== t.content ? patchFix('Fix punctuation', t.id, { content: safe }) : undefined,
          suggestions: [full !== safe ? patchFix('Use en dash in ranges', t.id, { content: full }) : undefined],
        }),
      );
    }
  }
  return out;
}

// ===========================================================================
// Typography and spacing (story G1 5): LC-03, LC-06, LC-07, LC-08, LC-09, LC-10 (warning). Numbers from design-tokens.
// ===========================================================================

/** Small components: their content is not paragraphs (LC-06) and their height is judged against tokens (LC-07). */
const SMALL_COMPONENTS = ['Button /', 'IconButton /', 'Badge /', 'Chip /', 'Tab /', 'Link /', 'Input /', 'Radio /', 'Checkbox /', 'Stepper /'];
/** Square controls: width is judged too (LC-07). */
const SQUARE_CONTROLS = ['IconButton /', 'Checkbox /', 'Radio /'];
/** Interactive components whose touch target is judged (LC-10). */
const TOUCH_COMPONENTS = ['Button /', 'IconButton /', 'Tab /', 'Input /', 'Radio /', 'Checkbox /', 'Stepper /', 'Link /'];
const namedAny = (n: { name: string }, prefixes: readonly string[]): boolean => prefixes.some((p) => named(n, p));
/** Key number layer names: `KPI / Value`, and the Indonesian name that older boards use. */
const KPI_VALUE_NAMES = ['KPI / Value', 'KPI / Nilai'];
const ancestorFrames = (ctx: BoardContext, n: ChildNode): FrameNode[] => ancestors(ctx, n).filter((a): a is FrameNode => a.type === 'frame');
const visibleTexts = (ctx: BoardContext): TextNode[] => texts(ctx).filter((t) => nonEmpty(t) && visibleRect(ctx, t) !== undefined);

// ---------------------------------------------------------------------------
// LC-03 · fixed text risks overflowing (warning)
// ---------------------------------------------------------------------------

/** Ink passes the text box (left/right) or line heights pass the box height by > 1 px. */
export const TEXT_BOX_OVERFLOW_MIN = 1;

export function lc03(ctx: BoardContext, skip: ReadonlySet<string> = new Set()): Finding[] {
  const out: Finding[] = [];
  const expected = `wrap:'wrap' with a fill/numeric width, or give room`;
  for (const t of visibleTexts(ctx)) {
    if (skip.has(t.id)) continue;
    const tm = ctx.textMeasure.get(t.id);
    if (t.wrap === 'fixed' && tm && tm.lines >= 2) {
      const width = typeof t.width === 'number' || t.width === 'fill' ? {} : { width: 'fill' };
      out.push(finding('LC-03', levelOf('LC-03'), t, clip120(`wrap fixed: ${tm.lines} lines measured in ${quote(t.content)}`), expected, { suggestions: [patchFix('Wrap text', t.id, { wrap: 'wrap', ...width })] }));
      continue;
    }
    const b = ctx.bounds.get(t.id);
    if (!b) continue;
    const ink = ctx.ink.get(t.id);
    const ox = ink ? Math.max(b.x - ink.x, right(ink) - right(b)) : 0;
    if (ox > TEXT_BOX_OVERFLOW_MIN) {
      out.push(finding('LC-03', levelOf('LC-03'), t, clip120(`text passes its box by ${num(ox)}px (wrap ${t.wrap ?? 'auto'}) in ${quote(t.content)}`), expected));
      continue;
    }
    if (tm && tm.lines * tm.lineHeight > b.height + TEXT_BOX_OVERFLOW_MIN) {
      out.push(
        finding('LC-03', levelOf('LC-03'), t, clip120(`${tm.lines} lines × ${num(tm.lineHeight)} > box height ${num(b.height)} in ${quote(t.content)}`), expected),
      );
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// LC-06 · paragraph below the minimum (warning)
// ---------------------------------------------------------------------------

/** Paragraph = ≥ 2 measured lines, ≥ 6 words, weight < 600. */
export const PARAGRAPH_MIN_WORDS = 6;
const PARAGRAPH_MAX_WEIGHT = 600;

/** Scale token name with weight 400 for the minimum size (16 → body, 14 → body-sm). */
const tokenFor = (size: number): string => Object.entries(TYPE_SCALE).find(([, t]) => t.size === size && t.weight === 400)?.[0] ?? `${size}px`;

export function lc06(ctx: BoardContext): Finding[] {
  const out: Finding[] = [];
  for (const t of visibleTexts(ctx)) {
    const lines = ctx.textMeasure.get(t.id)?.lines ?? 0;
    if (lines < 2 || (t.weight ?? 400) >= PARAGRAPH_MAX_WEIGHT) continue;
    if (t.content.trim().split(/\s+/).length < PARAGRAPH_MIN_WORDS) continue;
    const frames = ancestorFrames(ctx, t);
    if (namedAny(t, SMALL_COMPONENTS) || frames.some((a) => namedAny(a, SMALL_COMPONENTS))) continue;
    const inCard = frames.some((a) => paintedCard(a));
    const min = inCard ? PARAGRAPH_MIN_IN_CARD : PARAGRAPH_MIN[ctx.board.screen];
    if (t.size >= min) continue;
    const where = inCard ? 'in a card' : `on a ${ctx.board.screen} board`;
    out.push(
      finding('LC-06', levelOf('LC-06'), t, clip120(`${num(t.size)}px paragraph, ${lines} lines ${where}: ${quote(t.content)}`), `≥ ${min}px (${tokenFor(min)}${inCard ? ' in a card' : ''})`, {
        suggestions: [sizeFix(t, min)],
      }),
    );
  }
  return out;
}

// ---------------------------------------------------------------------------
// LC-07 · component spacing and sizes outside the token set (warning)
// ---------------------------------------------------------------------------

const CHROME_FRAMES = ['Status bar', 'Home indicator'];
const LC07_EXPECTED = `spacing tokens ${[...SPACING_VALUES].sort((a, b) => a - b).join('/')}; components also ${COMPONENT_SIZES.join('/')}`;
const componentSizeOk = (v: number): boolean => SPACING_VALUES.has(v) || COMPONENT_SIZES.includes(v);

/** LC-07 suggestion: gap, padding (bottom home indicator padding kept), and component sizes to the nearest token value. */
function spacingFix(n: FrameNode): FindingFix | undefined {
  const patch: Record<string, unknown> = {};
  if (typeof n.gap === 'number' && n.gap >= 0 && !SPACING_VALUES.has(n.gap)) patch.gap = snapSpacing(n.gap);
  const before = mapPadding(n.padding, (v) => v);
  const pad = mapPadding(n.padding, (v, side) => (SPACING_VALUES.has(v) || (side === 2 && v === HOME_INDICATOR_INSET) ? v : snapSpacing(v)));
  if (JSON.stringify(pad) !== JSON.stringify(before)) patch.padding = pad;
  if (namedAny(n, SMALL_COMPONENTS)) {
    if (typeof n.height === 'number' && !componentSizeOk(n.height)) patch.height = snapComponent(n.height);
    if (namedAny(n, SQUARE_CONTROLS) && typeof n.width === 'number' && !componentSizeOk(n.width)) patch.width = snapComponent(n.width);
  }
  return Object.keys(patch).length ? patchFix('Snap spacing to scale', n.id, patch) : undefined;
}

export function lc07(ctx: BoardContext): Finding[] {
  const out: Finding[] = [];
  for (const n of ctx.nodes) {
    if (n.type !== 'frame') continue;
    if (namedAny(n, CHROME_FRAMES) || ancestorFrames(ctx, n).some((a) => namedAny(a, CHROME_FRAMES))) continue;
    const bad: string[] = [];
    if (typeof n.gap === 'number' && n.gap >= 0 && !SPACING_VALUES.has(n.gap)) bad.push(`gap ${num(n.gap)}`);
    const p = paddingOf(n);
    const pads = [p.t, p.r, p.l, ...(p.b === HOME_INDICATOR_INSET ? [] : [p.b])];
    const off = [...new Set(pads.filter((v) => !SPACING_VALUES.has(v)))];
    if (off.length) bad.push(`padding ${off.map(num).join('/')}`);
    if (namedAny(n, SMALL_COMPONENTS)) {
      if (typeof n.height === 'number' && !componentSizeOk(n.height)) bad.push(`height ${num(n.height)}`);
      if (namedAny(n, SQUARE_CONTROLS) && typeof n.width === 'number' && !componentSizeOk(n.width)) bad.push(`width ${num(n.width)}`);
    }
    if (bad.length) out.push(finding('LC-07', levelOf('LC-07'), n, clip120(bad.join(', ')), LC07_EXPECTED, { suggestions: [spacingFix(n)] }));
  }
  return out;
}

// ---------------------------------------------------------------------------
// LC-08 · size outside the scale or mismatched triple (warning)
// ---------------------------------------------------------------------------

/** Line-height tolerance against the token (px). */
export const LINE_HEIGHT_TOL = 0.5;
const SCALE = Object.values(TYPE_SCALE);
const SCALE_SIZES: ReadonlySet<number> = new Set(SCALE.map((t) => t.size));
const LC08_EXPECTED = `DESIGN.md type scale (TY): ${[...new Set(SCALE.map((t) => `${t.size}/${t.lineHeight}`))].sort((a, b) => parseFloat(a) - parseFloat(b)).join(', ')}`;

export function lc08(ctx: BoardContext): Finding[] {
  const out: Finding[] = [];
  const expected = LC08_EXPECTED;
  for (const t of visibleTexts(ctx)) {
    // < 12px is already an LC-05 error; not reported twice.
    if (t.size < MIN_TEXT_SIZE) continue;
    const lh = t.lineHeight ?? ctx.textMeasure.get(t.id)?.lineHeight;
    const triple = `${num(t.size)}/${lh === undefined ? '?' : num(lh)}`;
    const kpi = namedAny(t, KPI_VALUE_NAMES);
    if (named(t, 'Display /')) {
      if (!SCALE_SIZES.has(t.size) && !DISPLAY_SIZES.includes(t.size)) {
        const to = nearestOf([...SCALE_SIZES, ...DISPLAY_SIZES], t.size);
        out.push(finding('LC-08', levelOf('LC-08'), t, `${triple} outside the scale`, `Display: type scale or ${DISPLAY_SIZES.join('/')}`, { suggestions: [sizeFix(t, to)] }));
      }
      continue;
    }
    const tokens = [...new Set(SCALE.filter((s) => s.size === t.size).map((s) => s.lineHeight))];
    const fits = (x: number) => lh !== undefined && Math.abs(x - lh) <= LINE_HEIGHT_TOL;
    if (kpi && KPI_SIZES.includes(t.size)) {
      // KPI: size × 1.2, or a type scale triple of the same size (e.g. 28/36, 32/40) is valid too.
      const want = t.size * KPI_LINE_HEIGHT_RATIO;
      if (lh !== undefined && !fits(want) && !tokens.some(fits)) {
        out.push(
          finding('LC-08', levelOf('LC-08'), t, `${triple} (KPI ${[num(want), ...tokens.map(num)].map((x) => `${num(t.size)}/${x}`).join(' or ')})`, `KPI / Value: line-height = size × ${KPI_LINE_HEIGHT_RATIO} or a scale token`, {
            suggestions: [patchFix(`Line height ${num(Math.round(want))}`, t.id, { lineHeight: Math.round(want) })],
          }),
        );
      }
      continue;
    }
    if (!SCALE_SIZES.has(t.size)) {
      const to = nearestOf(kpi ? KPI_SIZES : SCALE_SIZES, t.size);
      out.push(finding('LC-08', levelOf('LC-08'), t, `${triple} outside the scale`, kpi ? `KPI / Value: ${KPI_SIZES.join('/')} or the type scale` : expected, { suggestions: [sizeFix(t, to)] }));
      continue;
    }
    if (lh !== undefined && !tokens.some(fits)) {
      const lhTo = nearestOf(tokens, lh);
      out.push(
        finding('LC-08', levelOf('LC-08'), t, `${triple} (token ${tokens.map((x) => `${num(t.size)}/${x}`).join(' or ')})`, expected, {
          suggestions: [patchFix(`Line height ${num(lhTo)}`, t.id, { lineHeight: lhTo })],
        }),
      );
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// LC-09 · more than 2 font families (warning)
// ---------------------------------------------------------------------------

export const MAX_FONT_FAMILIES = 2;
/** Default renderer family when `family` is unset. */
const DEFAULT_FAMILY = 'Inter';

export function lc09(ctx: BoardContext): Finding[] {
  const fams = [...new Set(visibleTexts(ctx).map((t) => t.family ?? DEFAULT_FAMILY))].filter((f) => !/mono/i.test(f));
  if (fams.length <= MAX_FONT_FAMILIES) return [];
  return [finding('LC-09', levelOf('LC-09'), ctx.board, clip120(`${fams.length} font families: ${fams.join(', ')}`), `≤ ${MAX_FONT_FAMILIES} families (heading + body); mono only for code/SKU`)];
}

// ---------------------------------------------------------------------------
// LC-10 · small touch target on mobile boards (warning)
// ---------------------------------------------------------------------------

/** Mobile board = `screen:'mobile'` with measured width ≤ 430 (not a tablet). */
export const MOBILE_MAX_WIDTH = 430;

export function lc10(ctx: BoardContext): Finding[] {
  if (ctx.board.screen !== 'mobile' || ctx.boardRect.width > MOBILE_MAX_WIDTH) return [];
  const out: Finding[] = [];
  for (const n of ctx.nodes) {
    if (!namedAny(n, TOUCH_COMPONENTS) || !visibleRect(ctx, n)) continue;
    const b = ctx.bounds.get(n.id)!;
    if (b.width >= TOUCH_MIN - TOLERANCE && b.height >= TOUCH_MIN - TOLERANCE) continue;
    // Suggestion (frames only): min size 44 on the short axis; stored height/width is not changed.
    const grow: Record<string, unknown> = {};
    if (b.width < TOUCH_MIN - TOLERANCE) grow.minWidth = TOUCH_MIN;
    if (b.height < TOUCH_MIN - TOLERANCE) grow.minHeight = TOUCH_MIN;
    out.push(
      finding('LC-10', levelOf('LC-10'), n, `${num(b.width)}×${num(b.height)} < ${TOUCH_MIN}×${TOUCH_MIN}`, `touch target ≥ ${TOUCH_MIN}×${TOUCH_MIN}: increase height/width or padding`, {
        suggestions: [n.type === 'frame' ? patchFix(`Grow to ${TOUCH_MIN}×${TOUCH_MIN}`, n.id, grow) : undefined],
      }),
    );
  }
  return out;
}

// ===========================================================================
// Content and section structure (story G1 6): LC-17, LC-19 (warning). Phrases from content-rules.
// ===========================================================================

// ---------------------------------------------------------------------------
// LC-17 · similar section structure (warning)
// ---------------------------------------------------------------------------

/** Minimum multiset similarity (Jaccard Σmin/Σmax) between sections, and minimum visible nodes per section. */
export const SECTION_SIMILARITY_MIN = 0.9;
export const SECTION_MIN_NODES = 6;
/** Section layer names: `Section /`, and the Indonesian name that older boards use. */
const SECTION_PREFIXES = ['Section /', 'Seksi /'];

/**
 * Main board stack without `Section /` (or `Seksi /`): go down from the board while the container has a single visible flow child (besides chrome)
 * that is a frame. Section candidates = flow frame children of that container that are not `layout:'row'` (list rows, not sections), only
 * when the container is a column (board or `layout:'column'`).
 */
function stackSections(ctx: BoardContext): FrameNode[] {
  let c: Container = ctx.board;
  for (;;) {
    const flow: ChildNode[] = c.children.filter((k) => isFlowChild(c, k) && !isChrome(k) && visibleRect(ctx, k));
    if (flow.length === 1 && flow[0]!.type === 'frame') {
      c = flow[0]!;
      continue;
    }
    const column = c.type === 'board' || c.layout === 'column';
    return column ? flow.filter((k): k is FrameNode => k.type === 'frame' && k.layout !== 'row') : [];
  }
}

/** Multiset of visible descendants (full depth; repeated children counted): `text <size>` for text, the type for others. */
function sectionBag(ctx: BoardContext, sec: FrameNode): Map<string, number> {
  const bag = new Map<string, number>();
  const walk = (n: Container) => {
    for (const c of n.children) {
      if (!visibleRect(ctx, c)) continue;
      const k = c.type === 'text' ? `text ${num(c.size)}` : c.type;
      bag.set(k, (bag.get(k) ?? 0) + 1);
      if (c.type === 'frame') walk(c);
    }
  };
  walk(sec);
  return bag;
}

function jaccard(a: ReadonlyMap<string, number>, b: ReadonlyMap<string, number>): number {
  let min = 0;
  let max = 0;
  for (const k of new Set([...a.keys(), ...b.keys()])) {
    const x = a.get(k) ?? 0;
    const y = b.get(k) ?? 0;
    min += Math.min(x, y);
    max += Math.max(x, y);
  }
  return max > 0 ? min / max : 0;
}

export function lc17(ctx: BoardContext): Finding[] {
  const named17 = ctx.nodes.filter((n): n is FrameNode => n.type === 'frame' && namedAny(n, SECTION_PREFIXES) && visibleRect(ctx, n) !== undefined);
  const secs = (named17.length ? named17 : stackSections(ctx))
    .map((s) => ({ s, bag: sectionBag(ctx, s) }))
    .filter((x) => [...x.bag.values()].reduce((a, b) => a + b, 0) >= SECTION_MIN_NODES);
  const nested = (a: FrameNode, b: FrameNode) => ancestors(ctx, b).includes(a) || ancestors(ctx, a).includes(b);
  const out: Finding[] = [];
  for (let j = 1; j < secs.length; j++) {
    const B = secs[j]!;
    let best: { s: FrameNode; sim: number } | undefined;
    for (let i = 0; i < j; i++) {
      const A = secs[i]!;
      if (nested(A.s, B.s)) continue;
      const sim = jaccard(A.bag, B.bag);
      if (sim >= SECTION_SIMILARITY_MIN && sim > (best?.sim ?? -1)) best = { s: A.s, sim };
    }
    if (!best) continue;
    out.push(
      finding(
        'LC-17',
        levelOf('LC-17'),
        B.s,
        clip120(`similar to ${best.s.name} (${best.s.id}): ${Math.round(best.sim * 100)}%`),
        'vary the composition between sections (layout, content type), not repeated identical heading + cards',
      ),
    );
  }
  return out;
}

// ---------------------------------------------------------------------------
// LC-19 · banned phrase (warning)
// ---------------------------------------------------------------------------

function exemptFromPhrases(ctx: BoardContext, t: TextNode): boolean {
  const chain: { name: string }[] = [t, ...ancestorFrames(ctx, t)];
  if (chain.some((n) => named(n, FORBIDDEN_EXEMPT.inside))) return true;
  const label = chain.some((n) => n.name === FORBIDDEN_EXEMPT.layer);
  return label && !chain.some((n) => namedAny(n, FORBIDDEN_EXEMPT.labelNotInside));
}

export function lc19(ctx: BoardContext): Finding[] {
  const out: Finding[] = [];
  for (const t of visibleTexts(ctx)) {
    if (exemptFromPhrases(ctx, t)) continue;
    const hits = forbiddenPhrasesIn(t.content);
    if (!hits.length) continue;
    const list = hits.map((h) => `"${h.phrase}" (${h.lang})`).join(', ');
    out.push(finding('LC-19', levelOf('LC-19'), t, clip120(`banned phrase ${list} in ${quote(t.content)}`), 'replace with a specific action/claim from the content'));
  }
  return out;
}

// ---------------------------------------------------------------------------
// Warning limit per board
// ---------------------------------------------------------------------------

export const MAX_WARNINGS_PER_RULE = 3;

/**
 * At most 3 warnings (and at most 3 info) per rule; the rest are noted in the detail of the third finding as `(+n similar)`. Detail ≤ 120
 * characters. Errors are not limited.
 */
export function capWarnings(findings: readonly Finding[]): Finding[] {
  const key = (f: Finding) => `${f.level} ${f.rule}`;
  const count = new Map<string, number>();
  for (const f of findings) if (f.level !== 'error') count.set(key(f), (count.get(key(f)) ?? 0) + 1);
  const seen = new Map<string, number>();
  const out: Finding[] = [];
  for (const f of findings) {
    if (f.level === 'error') {
      out.push(f);
      continue;
    }
    const k = (seen.get(key(f)) ?? 0) + 1;
    seen.set(key(f), k);
    if (k > MAX_WARNINGS_PER_RULE) continue;
    const extra = k === MAX_WARNINGS_PER_RULE ? count.get(key(f))! - MAX_WARNINGS_PER_RULE : 0;
    const suffix = extra > 0 ? ` (+${extra} similar)` : '';
    const room = 120 - [...suffix].length;
    const d = [...f.detail];
    out.push({ ...f, detail: (d.length > room ? `${d.slice(0, room - 1).join('')}…` : f.detail) + suffix });
  }
  return out;
}

// ---------------------------------------------------------------------------
// LC-31 · content cut flat at the bottom edge
// ---------------------------------------------------------------------------

/** Minimum overflow below the clip edge (px) and "flush" tolerance between the clip edge and the section/board bottom edge (px). */
export const CUT_OVER_MIN = 1;
export const FLUSH_TOL = 2;
/** Section = ancestor at least 90% as wide as the board. */
const SECTION_MIN_W_RATIO = 0.9;
/** Flush list: minimum top space (px) that shows bottom space is expected. */
export const LIST_TOP_MIN = 8;

/**
 * Flush list: a painted `layout:'column'` frame `k` (not in `Crop /`) whose last two flow children are painted frames with
 * text, the last row ends ≤ 2 px from the bottom edge of `k` (hanging no more than 2 px), while the first flow child starts ≥ 8 px from the top edge.
 */
function flushListRow(ctx: BoardContext, k: FrameNode, kr: Rect): { row: FrameNode; below: number; above: number } | undefined {
  if (k.layout !== 'column' || ancestors(ctx, k).some((a) => a.type === 'frame' && named(a, 'Crop /'))) return undefined;
  const flow = k.children.filter((c) => isFlowChild(k, c) && (ctx.bounds.get(c.id)?.height ?? 0) > 0);
  if (flow.length < 2) return undefined;
  const isRow = (c: ChildNode): c is FrameNode => c.type === 'frame' && paintedCard(c) && textsIn(c).length > 0;
  const last = flow[flow.length - 1]!;
  if (!isRow(last) || !isRow(flow[flow.length - 2]!)) return undefined;
  const below = bottom(kr) - bottom(ctx.bounds.get(last.id)!);
  const above = ctx.bounds.get(flow[0]!.id)!.y - kr.y;
  return below <= FLUSH_TOL && below >= -FLUSH_TOL && above >= LIST_TOP_MIN ? { row: last, below, above } : undefined;
}

/**
 * Painted frames with text (outermost only) that are cut or flush at the bottom edge:
 * (a) passes the bottom edge of the nearest clip (`clip:true` frame, `Crop /` included, or the board) by > 1 px, with the clip bottom edge
 * flush (≤ 2 px) with the bottom edge of a section (ancestor ≥ 90% board width) or the board;
 * (b) same, but the node bottom is flush with the clip edge (−2..+1 px), node width < 90% board, not starting at the top edge of
 * the clip or of its parent content, and not touching the left/right board edges (≤ 2 px) (not a sidebar, footer, tab bar, or
 * full panel);
 * (c) flush list (`flushListRow`): finding on the last row.
 * Excluded: `Scroll /` ancestors, rotation, `Overlay /`, and nodes already reported by LC-02a (`skip`).
 */
export function lc31(ctx: BoardContext, skip: ReadonlySet<string> = new Set()): Finding[] {
  const out: Finding[] = [];
  const done = new Set<string>();
  const minW = SECTION_MIN_W_RATIO * ctx.boardRect.width;
  const walk = (children: readonly ChildNode[]) => {
    for (const n of children) {
      if (skip.has(n.id) || done.has(n.id) || rotated(n) || named(n, 'Overlay /') || named(n, 'Scroll /')) continue;
      if (n.type !== 'frame') continue;
      const r = ctx.bounds.get(n.id);
      const anc = ancestors(ctx, n);
      if (r && area(r) > 0 && paintedCard(n) && textsIn(n).length > 0 && !anc.some((a) => a.type === 'frame' && rotated(a))) {
        const clipIdx = anc.findIndex((a) => a.type === 'board' || a.clip === true);
        const clip = anc[clipIdx]!;
        const cr = clip.type === 'board' ? ctx.boardRect : ctx.bounds.get(clip.id);
        const over = cr ? bottom(r) - bottom(cr) : 0;
        const cut = over > CUT_OVER_MIN;
        // Full panel (not a card): starts at the clip top edge, touches the left/right board edge, or starts at the top edge of its parent content.
        const par = anc[0]!;
        const parR = par.type === 'board' ? ctx.boardRect : ctx.bounds.get(par.id);
        const panel =
          cr === undefined ||
          r.y <= cr.y + FLUSH_TOL ||
          r.x <= FLUSH_TOL ||
          right(r) >= ctx.boardRect.width - FLUSH_TOL ||
          (parR !== undefined && r.y <= parR.y + paddingOf(par).t + FLUSH_TOL);
        const flush = !cut && over >= -FLUSH_TOL && r.width < minW - TOLERANCE && !panel;
        if (cr && (cut || flush) && r.y < bottom(cr) - CUT_OVER_MIN) {
          // Flush section: the clip itself or an ancestor ≥ 90% board width whose bottom edge is flush with the clip edge; or the board.
          let section: Container | undefined = Math.abs(ctx.boardRect.height - bottom(cr)) <= FLUSH_TOL ? ctx.board : undefined;
          for (const a of anc.slice(clipIdx)) {
            if (section) break;
            if (a.type === 'board') continue;
            const ar = ctx.bounds.get(a.id);
            if (ar && ar.width >= minW - TOLERANCE && Math.abs(bottom(ar) - bottom(cr)) <= FLUSH_TOL) section = a;
          }
          if (section) {
            out.push(
              cut
                ? finding('LC-31', levelOf('LC-31'), n, `cut flat ${num(over)}px at the bottom edge of ${section.name}`, 'show it whole (bottom padding ≥ 64) or reduce the content')
                : finding(
                    'LC-31',
                    levelOf('LC-31'),
                    n,
                    clip120(`flush with the bottom edge of ${section.name}, no bottom space (${num(-over)}px left)`),
                    'give bottom space (padding or margin ≥ 24) or show it whole',
                  ),
            );
            continue;
          }
        }
        const list = flushListRow(ctx, n, r);
        if (list && !skip.has(list.row.id)) {
          done.add(list.row.id);
          out.push(
            finding(
              'LC-31',
              levelOf('LC-31'),
              list.row,
              clip120(`last row flush with the bottom edge of ${n.name} (bottom ${num(list.below)}px, top ${num(list.above)}px)`),
              'bottom padding equal to top padding, or show the row whole',
            ),
          );
        }
      }
      walk(n.children);
    }
  };
  // Scroll / ancestors are skipped entirely (old docs with a scroll position).
  walk(ctx.board.children);
  return out;
}

// ---------------------------------------------------------------------------
// LC-32 · stale instance references (AD-12)
// ---------------------------------------------------------------------------

const LC32_EXPECTED: Record<string, string> = {
  override: 'reset that override, or edit the master so its node exists again',
  prop: 'use a prop that exists on the master with a matching type, or remove the value',
  slot: 'fill a slot that exists on the master (frame), or remove that slot content',
  bind: 'fix the bind/slot in the master definition so it points at an existing master node',
};

/**
 * `instanceIssues` expansion report (from `resolveDocument`) for this board: orphan overrides, unknown or
 * wrongly typed props/slots, and master binds/slots to missing nodes. Non-gate warnings; one finding per report.
 */
export function lc32(doc: ResolvedDocument, boardId: string): Finding[] {
  return instanceIssues(doc)
    .filter((i) => i.boardId === boardId)
    .map((i) => finding('LC-32', 'warning', { id: i.instanceId, name: i.instanceName }, `${i.kind} ${i.key}: ${i.detail}`, LC32_EXPECTED[i.kind]!));
}

// ---------------------------------------------------------------------------
// LC-33 · skeleton not filled yet (spec-skeleton-live-build)
// ---------------------------------------------------------------------------

/** Ids of `[Skeleton] …` placeholders on this board with all descendants (skipped by other rules). */
export function skeletonIds(ctx: BoardContext): Set<string> {
  const out = new Set<string>();
  for (const n of ctx.nodes) {
    if (!isSkeletonName(n.name)) continue;
    out.add(n.id);
    for (const d of descendants(n)) out.add(d.id);
  }
  return out;
}

/**
 * Skeleton placeholders left on a board already declared done (name without `[WIP] `): one warning per
 * outermost placeholder. A `[WIP] ` board is being built, so its placeholders are valid.
 */
export function lc33(ctx: BoardContext): Finding[] {
  if (ctx.board.name.startsWith(WIP_PREFIX)) return [];
  const skel = skeletonIds(ctx);
  return ctx.nodes
    .filter((n) => isSkeletonName(n.name) && !ancestors(ctx, n).some((a) => skel.has(a.id)))
    .map((n) =>
      finding('LC-33', 'warning', n, `placeholder ${quote(n.name.slice(SKELETON_PREFIX.length))} not filled yet`, 'fill it in place with Build(id,{…}) then add its content, or remove(id); drop [WIP] after all skeletons are filled'),
    );
}

// ===========================================================================
// G1 structural rules (story 4): LC-13, LC-14, LC-15, LC-16, LC-21, LC-22.
// ===========================================================================

// ---------------------------------------------------------------------------
// LC-13 · default layer name (info)
// ---------------------------------------------------------------------------

/** Default editor names (Appendix A) + AD-15 node type equivalents, optionally followed by a number. */
export const DEFAULT_LAYER_NAME = /^(rectangle|ellipse|path|group|board|image|svg|frame|rect|text|icon|vector)\s*\d*$/i;

export function lc13(ctx: BoardContext): Finding[] {
  return [ctx.board, ...ctx.nodes]
    .filter((n) => DEFAULT_LAYER_NAME.test(n.name.trim()))
    .map((n) => finding('LC-13', levelOf('LC-13'), n, clip120(`default name ${quote(n.name)} (${n.type})`), 'a meaningful name for the role (e.g. "Card / Price", "Image / Room", "Title")'));
}

// ---------------------------------------------------------------------------
// LC-14 · absolute inside flex without Overlay / (warning)
// ---------------------------------------------------------------------------

/** Names that may be absolute: intentional stacks and effect areas (`Overlay /`, `Crop /`) and device chrome. */
const ABSOLUTE_OK = ['Overlay /', 'Crop /', 'Status bar', 'Home indicator'];

export function lc14(ctx: BoardContext): Finding[] {
  const out: Finding[] = [];
  for (const n of ctx.nodes) {
    if (n.position !== 'absolute' || ABSOLUTE_OK.some((p) => named(n, p))) continue;
    const parent = ctx.parentOf.get(n.id)!;
    const layout = parent.type === 'board' ? 'column' : (parent.layout ?? 'none');
    if (layout === 'none') continue;
    if (ancestors(ctx, n).some((a) => a.type === 'frame' && (named(a, 'Overlay /') || named(a, 'Crop /')))) continue;
    out.push(
      finding(
        'LC-14',
        levelOf('LC-14'),
        n,
        clip120(`absolute inside ${parent.type === 'board' ? 'board' : `${layout} layout`} ${parent.name} (${parent.id})`),
        'make it a flow child (gap/padding); intentional stack: name "Overlay / …", cut effect area: "Crop / …"',
        // The first suggestion keeps the look (marks an intentional stack); the second makes it a flow child (layout changes).
        { suggestions: [patchFix('Mark as overlay', n.id, { name: `Overlay / ${n.name}` }), patchFix('Make flow child', n.id, { position: null, x: null, y: null })] },
      ),
    );
  }
  return out;
}

// ---------------------------------------------------------------------------
// LC-15 · > 1 UI icon library (warning)
// ---------------------------------------------------------------------------

/** Not UI icon libraries: brand logos, and document-owned icons (the user's choice, often used with lucide). */
const BRAND_ICON_LIBS = new Set<string>(['simple-icons', CUSTOM_ICON_LIB]);

export function lc15(ctx: BoardContext): Finding[] {
  const libs = new Map<string, number>();
  for (const n of ctx.nodes) if (n.type === 'icon' && !BRAND_ICON_LIBS.has(n.lib)) libs.set(n.lib, (libs.get(n.lib) ?? 0) + 1);
  if (libs.size <= 1) return [];
  const list = [...libs].map(([lib, k]) => `${lib} ${k}`).join(', ');
  return [finding('LC-15', levelOf('LC-15'), ctx.board, clip120(`${libs.size} UI icon libraries: ${list}`), 'one UI icon library per board (simple-icons for logos does not count)')];
}

// ---------------------------------------------------------------------------
// LC-16 · icon drawn by hand (error, not gate)
// ---------------------------------------------------------------------------

/** Maximum `path` size that counts as an icon (px). */
export const DRAWN_ICON_MAX = 32;

export function lc16(ctx: BoardContext): Finding[] {
  const out: Finding[] = [];
  for (const n of ctx.nodes) {
    if (n.type !== 'path' || named(n, 'Chart /') || named(n, 'Shape /') || (n.opacity ?? 1) <= 0) continue;
    const b = ctx.bounds.get(n.id);
    // Has bounds but is not visible at all (outside clip/board): not a shown icon.
    if (b && !visibleRect(ctx, n)) continue;
    const w = b?.width ?? (typeof n.width === 'number' ? n.width : n.viewBox[2]);
    const h = b?.height ?? (typeof n.height === 'number' ? n.height : n.viewBox[3]);
    if (w > DRAWN_ICON_MAX + TOLERANCE || h > DRAWN_ICON_MAX + TOLERANCE) continue;
    out.push(
      finding(
        'LC-16',
        levelOf('LC-16'),
        n,
        clip120(`path ${num(w)}×${num(h)} ${quote(n.name)} drawn by hand`),
        'use an icon node (icon_search); intentional shape: name "Shape / …", chart part: "Chart / …"',
      ),
    );
  }
  return out;
}

// ---------------------------------------------------------------------------
// LC-21 · cheap structural checks (warning): radius, empty spacers, doubled padding, text in table rows, effect areas
// ---------------------------------------------------------------------------

export const MAX_RADII = 3;
/** Effect areas: minimum decorative blur (px) and minimum multi-hue gradient area (screen ratio). */
export const EFFECT_BLUR_MIN = 24;
export const EFFECT_AREA_RATIO = 0.2;
/** Screen height for effect area size: long boards are counted per screen. */
const SCREEN_H = { mobile: 844, other: 900 };
/** Tolerance of table column alignment and parent content width (px). */
const ALIGN_TOL = 1;

/** Painted: opaque fill, stroke, outer shadow, or backdrop blur. */
const paintedAny = (n: ChildNode): boolean => paintedCard(n) || ((n as { backdropBlur?: number }).backdropBlur ?? 0) > 0;

/** RGB [0,1] → [hue°, HSL saturation]. */
function hueSat(r: number, g: number, b: number): [number, number] {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  const l = (max + min) / 2;
  if (d === 0) return [0, 0];
  const sat = d / (1 - Math.abs(2 * l - 1));
  let h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h *= 60;
  return [h < 0 ? h + 360 : h, sat];
}

/** Multi-hue gradient: ≥ 2 chromatic stops (saturation ≥ 0.2, alpha ≥ 0.15) with hues ≥ 30° apart. */
function multiHue(f: ResolvedFill): boolean {
  if (f.type !== 'linear' && f.type !== 'radial' && f.type !== 'conic') return false;
  const hues: number[] = [];
  for (const s of f.stops) {
    const [r, g, b, a] = parseHex(s.color);
    const [h, sat] = hueSat(r, g, b);
    if (sat >= 0.2 && a >= 0.15) hues.push(h);
  }
  for (let i = 0; i < hues.length; i++)
    for (let j = i + 1; j < hues.length; j++) {
      const d = Math.abs(hues[i]! - hues[j]!);
      if (Math.min(d, 360 - d) >= 30) return true;
    }
  return false;
}

function radiusIssue(ctx: BoardContext): Finding[] {
  const values = new Set<number>();
  for (const n of ctx.nodes) {
    if ((n.type !== 'frame' && n.type !== 'rect') || (n.opacity ?? 1) <= 0) continue;
    if (!(paintedAny(n) || (n.type === 'frame' && n.clip === true))) continue;
    const v = visibleRect(ctx, n);
    const r = ctx.bounds.get(n.id);
    if (!v || !r || area(v) <= 0) continue;
    const full = Math.min(r.width, r.height) / 2 - TOLERANCE;
    const raw = n.radius ?? 0;
    for (const x of typeof raw === 'number' ? [raw] : raw) if (x > 0 && x < full) values.add(x);
  }
  if (values.size <= MAX_RADII) return [];
  const list = [...values].sort((a, b) => a - b).map(num).join(', ');
  return [finding('LC-21', levelOf('LC-21'), ctx.board, clip120(`radius: ${values.size} values (${list})`), `≤ ${MAX_RADII} radius values per board (e.g. small/medium/large) + pill/circle`)];
}

function spacerIssue(ctx: BoardContext): Finding[] {
  const out: Finding[] = [];
  for (const n of ctx.nodes) {
    if (n.type !== 'frame' && n.type !== 'rect') continue;
    if ((n.type === 'frame' && n.children.length > 0) || paintedAny(n) || named(n, 'Image /')) continue;
    const parent = ctx.parentOf.get(n.id)!;
    if (!isFlowChild(parent, n)) continue;
    const r = ctx.bounds.get(n.id);
    // A point-sized node (0×0) takes no space: not a spacer.
    if (r && r.width <= TOLERANCE && r.height <= TOLERANCE) continue;
    const size = r ? ` ${num(r.width)}×${num(r.height)}` : '';
    out.push(
      finding('LC-21', levelOf('LC-21'), n, clip120(`empty spacer: ${n.type}${size} without content or paint in ${parent.name} (${parent.id})`), 'remove it; space with the parent gap/padding', {
        suggestions: [{ label: 'Remove spacer', ops: [remove(n.id)] }],
      }),
    );
  }
  return out;
}

function doublePaddingIssue(ctx: BoardContext): Finding[] {
  if (ctx.board.screen !== 'mobile') return [];
  const out: Finding[] = [];
  for (const n of ctx.nodes) {
    if (n.type !== 'frame' || !n.children.length || paintedAny(n) || inComponent(ctx, n)) continue;
    const parent = ctx.parentOf.get(n.id)!;
    if (!isFlowChild(parent, n)) continue;
    const pad = paddingOf(n);
    if (pad.l <= 0 && pad.r <= 0) continue;
    const r = ctx.bounds.get(n.id);
    const pr = parent.type === 'board' ? ctx.boardRect : ctx.bounds.get(parent.id);
    if (!r || !pr) continue;
    const pp = paddingOf(parent);
    if (Math.abs(r.width - (pr.width - pp.l - pp.r)) > ALIGN_TOL) continue;
    let hit: { side: 'left' | 'right'; own: number; outer: number; by: Container } | undefined;
    for (const a of ancestors(ctx, n)) {
      const ap = paddingOf(a);
      if (pad.l > 0 && ap.l > 0) hit = { side: 'left', own: pad.l, outer: ap.l, by: a };
      else if (pad.r > 0 && ap.r > 0) hit = { side: 'right', own: pad.r, outer: ap.r, by: a };
      if (hit || a.type === 'board' || paintedAny(a)) break;
    }
    if (!hit) continue;
    out.push(
      finding(
        'LC-21',
        levelOf('LC-21'),
        n,
        clip120(`doubled padding: ${hit.side} padding ${num(hit.own)} inside ${hit.side} padding ${num(hit.outer)} of ${hit.by.name} (${hit.by.id})`),
        'one layer of horizontal padding per screen (outer wrapper); full-width children without side padding',
        { suggestions: [patchFix('Remove inner side padding', n.id, { padding: mapPadding(n.padding, (v, side) => (side === 1 || side === 3 ? 0 : v)) })] },
      ),
    );
  }
  return out;
}

function tableTextIssue(ctx: BoardContext): Finding[] {
  const out: Finding[] = [];
  const containers: Container[] = [ctx.board, ...ctx.nodes.filter((n): n is FrameNode => n.type === 'frame')];
  for (const c of containers) {
    const rows = c.children.flatMap((k) => {
      if (k.type !== 'frame' || k.layout !== 'row') return [];
      const kids = k.children.filter((x) => isFlowChild(k, x));
      const xs = kids.map((x) => ctx.bounds.get(x.id)?.x);
      if (kids.length < 3 || xs.some((x) => x === undefined)) return [];
      return [{ row: k, kids, xs: xs as number[] }];
    });
    const grouped = new Set<string>();
    for (const ref of rows) {
      if (grouped.has(ref.row.id)) continue;
      const group = rows.filter((o) => !grouped.has(o.row.id) && o.kids.length === ref.kids.length && o.xs.every((x, i) => Math.abs(x - ref.xs[i]!) <= ALIGN_TOL));
      if (group.length < 3) continue;
      for (const g of group) grouped.add(g.row.id);
      for (const g of group) {
        const withText = g.kids.filter((x) => textsIn(x).length > 0).length;
        const direct = g.kids.filter((x) => x.type === 'text' && nonEmpty(x)).length;
        // A list (number/meta + text stack + status) has ≤ 1 loose text; a table row has ≥ 2 loose text cells.
        if (withText < 3 || direct < 2) continue;
        out.push(
          finding(
            'LC-21',
            levelOf('LC-21'),
            g.row,
            clip120(`text in table row: ${direct} texts directly in the row (${group.length} aligned rows in ${c.name})`),
            'each cell = a fixed/fill width frame (the cell holds the text), columns aligned across rows',
          ),
        );
      }
    }
  }
  return out;
}

function effectFieldIssue(ctx: BoardContext): Finding[] {
  const screenH = Math.min(ctx.boardRect.height, ctx.board.screen === 'mobile' ? SCREEN_H.mobile : SCREEN_H.other);
  const minArea = EFFECT_AREA_RATIO * ctx.boardRect.width * screenH;
  const effects: { n: ChildNode; v: Rect }[] = [];
  for (const n of ctx.nodes) {
    const fills = fillsOf(n);
    if (!fills.length || (n.opacity ?? 1) <= 0) continue;
    const v = visibleRect(ctx, n);
    if (!v || area(v) <= 0) continue;
    const blur = (n as { blur?: number }).blur ?? 0;
    const isEffect =
      fills.some((f) => f.type === 'mesh') ||
      (blur >= EFFECT_BLUR_MIN && fills.some((f) => f.type !== 'image')) ||
      (fills.some(multiHue) && area(v) >= minArea);
    if (isEffect) effects.push({ n, v });
  }
  if (effects.length < 2) return [];
  // Union-find: an effect node nested in another effect node or intersecting it = one area.
  const root = effects.map((_, i) => i);
  const find = (i: number): number => (root[i] === i ? i : (root[i] = find(root[i]!)));
  // Also one area: effect nodes with the same nearest clipping wrapper (`Crop /` ancestor or `clip:true` frame, not the board).
  const holder = effects.map((e) => ancestors(ctx, e.n).find((a) => a.type === 'frame' && (named(a, 'Crop /') || a.clip === true))?.id);
  for (let i = 0; i < effects.length; i++) {
    const inside = new Set(descendants(effects[i]!.n).map((d) => d.id));
    for (let j = i + 1; j < effects.length; j++) {
      const same = holder[i] !== undefined && holder[i] === holder[j];
      if (same || inside.has(effects[j]!.n.id) || intersect(effects[i]!.v, effects[j]!.v)) root[find(j)] = find(i);
    }
  }
  // Area label = the largest effect node in that area (document order of areas is kept).
  const fields = new Map<number, { n: ChildNode; v: Rect }>();
  effects.forEach((e, i) => {
    const cur = fields.get(find(i));
    if (!cur || area(e.v) > area(cur.v)) fields.set(find(i), e);
  });
  if (fields.size < 2) return [];
  const names = [...fields.values()].map((e) => `"${e.n.name}"`).join(', ');
  return [
    finding(
      'LC-21',
      levelOf('LC-21'),
      ctx.board,
      clip120(`effect areas: ${fields.size} separate areas (${names})`),
      'at most 1 expressive effect area per board (mesh, decorative blur, wide multicolor gradient); the rest solid',
    ),
  ];
}

export function lc21(ctx: BoardContext): Finding[] {
  return [...radiusIssue(ctx), ...spacerIssue(ctx), ...doublePaddingIssue(ctx), ...tableTextIssue(ctx), ...effectFieldIssue(ctx)];
}

// ---------------------------------------------------------------------------
// LC-22 · number of nodes following the conventions (info)
// ---------------------------------------------------------------------------

/** `Ekstra` also counts `Extra /`, the name the skills use now; the reported label stays the same. */
export const CONVENTIONS = ['Crop', 'Overlay', 'Scroll', 'Ekstra'] as const;

export function lc22(ctx: BoardContext): Finding[] {
  const counts = CONVENTIONS.map((c) => ctx.nodes.filter((n) => named(n, `${c} /`) || (c === 'Ekstra' && named(n, 'Extra /'))).length);
  if (counts.every((k) => k === 0)) return [];
  return [
    finding(
      'LC-22',
      levelOf('LC-22'),
      ctx.board,
      CONVENTIONS.map((c, i) => `${c} ${counts[i]}`).join(', '),
      'mention in the artifact conventions: (limits Crop ≤ 2, Ekstra ≤ 1 per board)',
    ),
  ];
}
