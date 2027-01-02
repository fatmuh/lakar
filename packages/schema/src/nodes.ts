// Lakar document schema v7 (AD-2, AD-11, AD-12, AD-13, AD-14, AD-15, AD-16): primitives, tokens, visual properties, node catalog, document.
// v2 (story 22) adds the `conic`, `noise`, `mesh` fills; v1 documents migrate as identity (`@lakar/core` MIGRATIONS[1]).
// v3 (epic model-dokumen story 2) replaces flat tokens with typed tokens + theme modes; v2 documents migrate
// through type inference (`@lakar/core` MIGRATIONS[2]).
// One source: the TS types are derived from the zod here. No IO.
import { z } from 'zod';
import { LakarError } from './errors.js';
import { ICON_NAME_PATTERN, NODE_ICON_LIBS } from './icons.js';
import { componentIssues } from './component-issues.js';
import { breakpointIssues } from './breakpoint-issues.js';
import { AnimationEasing, KeyframesTable, LayerAnimations } from './animation.js';
import { NODE_ADDRESS_PATTERN } from './selection.js';
import { StateStyles, SwitchId, Switches, SwitchState } from './switches.js';

// v4 (epic editor-canvas story 7, AD-13) adds `layout:'grid'` + typed tracks, `columnGap`/`rowGap`, and child
// placement `gridColumn`/`gridRow`; v3 documents migrate as identity (`@lakar/core` MIGRATIONS[3]).
// v5 (epic komponen story 2, AD-12) adds the master `component {props, slots}` and the `instance` node type; v4 documents
// migrate as identity (`@lakar/core` MIGRATIONS[4]). Instance expansion lives in components.ts.
// v6 (epic paste-vektor story 2, AD-14) adds typed SVG presentation attributes on `path` nodes (`fillRule`,
// `strokeLinecap`, `strokeLinejoin`, `strokeDasharray`, `strokeMiterlimit`) and an allowlisted `svg` record;
// v5 documents migrate as identity (`@lakar/core` MIGRATIONS[5]).
// v7 (epic paste-vektor story 4, AD-1) adds an optional semantic `tag` (allowlist `HTML_TAGS`) on frames and text
// for code export; canvas rendering ignores it. v6 documents migrate as identity (`@lakar/core` MIGRATIONS[6]).
// v8 (spec-board-hug-height) allows `height:'hug'` on boards: board height = flow content height, measured at render.
// v7 documents (board height always a number) migrate as identity (`@lakar/core` MIGRATIONS[7]).
// v9 (story flex-wrap, epic adopsi-open-pencil) adds `wrap?:boolean` on frames (flex row/column children wrap
// to the next line, CSS flex-wrap); v8 documents migrate as identity (`@lakar/core` MIGRATIONS[8]).
// v10 (canvas comments story, epic kolaborasi-agen) adds optional `comments` at the document root; v9 documents
// migrate as identity (`@lakar/core` MIGRATIONS[9]).
// v12 (spec-comment-to-fix) adds optional `fixRequest` on comment threads (the "ask the agent to fix" mailbox);
// v11 documents migrate as identity (`@lakar/core` MIGRATIONS[11]).
// v13 (spec-prototype-mode) adds optional `interactions` on child nodes and boards, and optional `flows` at the
// document root; v12 documents migrate as identity (`@lakar/core` MIGRATIONS[12]).
// v14 (spec-resize-constraints) adds optional `constraints` on `position:'absolute'` child nodes; v13 documents
// migrate as identity (`@lakar/core` MIGRATIONS[13]).
// v15 (spec-rich-text) adds optional `decoration` and `runs` (styles per character range) on text nodes;
// v14 documents migrate as identity (`@lakar/core` MIGRATIONS[14]).
// v16 (spec-variant-set) adds optional `variantOf` on masters and optional `variant` on instances;
// v15 documents migrate as identity (`@lakar/core` MIGRATIONS[15]).
// v17 (spec-animation) adds the document-level `keyframes` table, `animations` on child nodes and boards,
// and typed perspective properties; v16 documents migrate as identity (`@lakar/core` MIGRATIONS[16]).
// v18 (spec-prototype-interactions) widens the typed prototype triggers/transitions (`click`, `afterDelay`, `key`,
// smartAnimate/move/push/slideIn/slideOut) while keeping the v13 input aliases (`tap`, `drag`, `slide`);
// v17 documents migrate as identity (`@lakar/core` MIGRATIONS[17]).
// v19 (spec-breakpoints) adds optional `breakpoint` on boards: an overrides-only responsive variant that
// draws the live base board at its own width; v18 documents migrate as identity (`@lakar/core` MIGRATIONS[18]).
// v20 (spec-free-canvas-nodes, Figma parity) allows non-board nodes directly on a page ("free nodes"): they need
// `position:'absolute'` with x/y page coordinates, no `fill` size and no constraints; v19 documents
// migrate as identity (`@lakar/core` MIGRATIONS[19]).
// v21 (spec-code-prototype) adds optional `codePrototypes` to the document: live HTML pages written by an agent next to
// boards; v20 documents migrate as identity (`@lakar/core` MIGRATIONS[20]).
// v22 (spec-prototype-polish) adds optional `prototype` on comment threads: a pin on a code prototype element; v21
// documents migrate as identity (`@lakar/core` MIGRATIONS[21]).
// v23 (spec-app-preview) adds `url` on code prototypes as a replacement for `html`: a running application;
// v22 documents migrate as identity (`@lakar/core` MIGRATIONS[22]).
// v24 (spec-app-bridge) adds optional `path` on comment pins in a prototype: the running app page where the
// element lives; v23 documents migrate as identity (`@lakar/core` MIGRATIONS[23]).
// v25 (spec-custom-icons) adds optional `icons` to the document (user-owned icons) and `lib: 'custom'` on icon nodes;
// v24 documents migrate as identity (`@lakar/core` MIGRATIONS[24]).
// v26 (spec-import-exact) adds what real web pages need: document `fonts` (site/uploaded fonts), `filters`,
// `backdropFilters`, `clipPath`, `mask`, `transform` on child nodes, `placement`/`repeating`/`space` on fills, `style` on
// strokes, `fills`/`wrapStyle`/`maxLines`/`features`/`variations`/`textStroke` on text, backgrounds per text range, and more
// complete typed animations (animation.ts); font weight may be any integer. v25 documents migrate as identity
// (`@lakar/core` MIGRATIONS[25]).
// v27 (plan-interactive-states) adds `switches` on boards, `stateStyles` on child nodes (switches.ts) and the interaction
// actions `setSwitch` and `scrollTo`; v26 documents migrate as identity (`@lakar/core` MIGRATIONS[26]).
export const SCHEMA_VERSION = 27 as const;

// ---------------------------------------------------------------------------
// Primitif
// ---------------------------------------------------------------------------

export const ID_PATTERN = /^[A-Za-z0-9]{8}$/;
export const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;
/** Image asset ID: lowercase hex sha256 hash (`<dataDir>/assets/<sha256>`). */
export const ASSET_ID_PATTERN = /^[a-f0-9]{64}$/;
export const TOKEN_NAME_PATTERN = /^[a-z0-9][a-z0-9-]*(\.[a-z0-9][a-z0-9-]*)*$/;

/** Color issue message; `zodToLakarError` uses it to pick the color hint. */
export const COLOR_MESSAGE = 'color must be #RRGGBB or #RRGGBBAA';
export const COLOR_HINT = 'write colors as hex #RRGGBB or #RRGGBBAA (e.g. "#1A1A1AFF"), or as a token reference {$token:"colors.name"}; rgba()/color names are not supported';
export const XY_HINT = 'x/y is only for boards and absolute nodes (add position:"absolute" to the node, or remove x/y)';
export const CONSTRAINTS_HINT = 'constraints are only for position:"absolute" nodes (behavior when the parent is resized by update)';
export const RUNS_HINT = 'runs: ranges must be inside content (start+length <= character count), in order, and not overlapping';

export const Id = z.string().regex(ID_PATTERN, 'ID must be 8 characters [A-Za-z0-9]');
export const Slug = z.string().regex(SLUG_PATTERN, `slug must match ${SLUG_PATTERN.source}`);
export const HexColor = z.string().regex(/^#[0-9A-Fa-f]{6}(?:[0-9A-Fa-f]{2})?$/, COLOR_MESSAGE);
const Name = z.string().min(1);
const Px = z.number().finite();
const Size = z.number().finite().nonnegative();
const Positive = z.number().finite().positive();
const Unit = z.number().min(0).max(1);

// ---------------------------------------------------------------------------
// Tokens (AD-16): stored as `{$token}` references; resolved by `resolveTokens`.
// ---------------------------------------------------------------------------

export const TokenName = z
  .string()
  .max(64)
  .regex(TOKEN_NAME_PATTERN, 'token name: [a-z0-9-] segments separated by dots, e.g. "colors.text-primary"');
export const TokenRef = z.object({ $token: TokenName }).strict();
export type TokenRef = z.infer<typeof TokenRef>;
/** Flat token value (v2 shape; still accepted by `setTokens` and the v2 → v3 migration). */
export const TokenValue = z.union([z.number().finite(), z.string().min(1)]);
export type TokenValue = z.infer<typeof TokenValue>;

/** Closed set of token types (AD-11). This order is also the tie breaker of type inference (`@lakar/core` inferTokens). */
export const TOKEN_TYPES = ['color', 'radius', 'spacing', 'container', 'breakpoint', 'fontFamily', 'fontWeight', 'fontSize', 'lineHeight', 'letterSpacing'] as const;
export type TokenType = (typeof TOKEN_TYPES)[number];

export const MODE_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}$/;
export const ModeName = z.string().regex(MODE_NAME_PATTERN, `mode name must match ${MODE_NAME_PATTERN.source}`);
/** Document mode list: at least one, no duplicates; the first element is the default mode. */
export const TokenModes = z
  .array(ModeName)
  .min(1)
  .refine((m) => new Set(m).size === m.length, 'tokenModes must not contain duplicate names');

/** v26: any integer 1–1000 (variable fonts use e.g. 510); before that, multiples of 100. */
const Weight = z.number().int().min(1).max(1000);

/** Token weights stay multiples of 100 (token type inference depends on it). */
const TokenWeight = Weight.refine((w) => w >= 100 && w <= 900 && w % 100 === 0, 'weight must be a multiple of 100 (100–900)');

const FontFamily = z.string().min(1);

/** Value schema per token type; applies to `value` and every value in `modes`. CSS strings are not accepted. */
export const TOKEN_VALUE_SCHEMAS = {
  color: HexColor,
  radius: Size,
  spacing: Size,
  container: Size,
  breakpoint: Size,
  fontFamily: FontFamily,
  fontWeight: TokenWeight,
  fontSize: Size,
  lineHeight: Positive,
  letterSpacing: Px,
} as const satisfies Record<TokenType, z.ZodType>;

/** True when `value` is valid for token type `type`. */
export const isTokenValueOf = (type: TokenType, value: unknown): boolean => TOKEN_VALUE_SCHEMAS[type].safeParse(value).success;

const tokenDef = <T extends TokenType>(type: T) =>
  z
    .object({
      type: z.literal(type),
      value: TOKEN_VALUE_SCHEMAS[type],
      /** Value per mode; keys must be in the document's `tokenModes`. A mode without a value uses `value`. */
      modes: z.record(ModeName, TOKEN_VALUE_SCHEMAS[type]).optional(),
    })
    .strict();

/** Typed token definition (AD-11): `{type, value, modes?}`. */
export const TokenDef = z.discriminatedUnion('type', [
  tokenDef('color'),
  tokenDef('radius'),
  tokenDef('spacing'),
  tokenDef('container'),
  tokenDef('breakpoint'),
  tokenDef('fontFamily'),
  tokenDef('fontWeight'),
  tokenDef('fontSize'),
  tokenDef('lineHeight'),
  tokenDef('letterSpacing'),
]);
export type TokenDef = z.infer<typeof TokenDef>;
export const Tokens = z.record(TokenName, TokenDef);
export type Tokens = z.infer<typeof Tokens>;

/** Slot that may hold a direct value or a token reference. */
export const tok = <S extends z.ZodType>(s: S) => z.union([s, TokenRef]);

export const Color = tok(HexColor);
export type Color = z.infer<typeof Color>;

// ---------------------------------------------------------------------------
// Enum
// ---------------------------------------------------------------------------

export const Screen = z.enum(['landing', 'app', 'mobile']);
export const Layout = z.enum(['none', 'row', 'column', 'grid']);
export const Align = z.enum(['start', 'center', 'end', 'stretch']);
export const Justify = z.enum(['start', 'center', 'end', 'space-between']);
export const Blend = z.enum([
  'normal',
  'multiply',
  'screen',
  'overlay',
  'darken',
  'lighten',
  'color-dodge',
  'color-burn',
  'hard-light',
  'soft-light',
  'difference',
  'exclusion',
  'hue',
  'saturation',
  'color',
  'luminosity',
]);
export const StrokeSide = z.enum(['top', 'right', 'bottom', 'left']);

/** The closed v1 node catalog (AD-15). */
export const NODE_TYPES = ['board', 'frame', 'text', 'rect', 'ellipse', 'path', 'icon', 'instance'] as const;
export type NodeType = (typeof NODE_TYPES)[number];
export const CATALOG_HINT = `type must be one of the v1 catalog: ${NODE_TYPES.join(' | ')}`;

// ---------------------------------------------------------------------------
// Shared visual properties
// ---------------------------------------------------------------------------

/** `offset` may be outside 0–1 (v26): a CSS gradient may start or end outside the box. */
export const ColorStop = z.object({ offset: z.number().finite().min(-100).max(100), color: Color }).strict();
const Stops = z.array(ColorStop).min(2);

/** Effect fill limits (story 22). */
export const NOISE_SIZE_MIN = 0.5;
export const NOISE_SIZE_MAX = 8;
export const NOISE_SEED_MAX = 9999;
export const MESH_GRID_MIN = 2;
export const MESH_GRID_MAX = 5;
export const NOISE_BLENDS = ['normal', 'overlay', 'soft-light', 'multiply', 'screen'] as const;

const MeshGrid = z.number().int().min(MESH_GRID_MIN).max(MESH_GRID_MAX);
const MeshFill = z
  .object({
    type: z.literal('mesh'),
    columns: MeshGrid,
    rows: MeshGrid,
    /** Control point colors row by row (= columns × rows). */
    colors: z.array(Color).min(4).max(MESH_GRID_MAX * MESH_GRID_MAX),
    /** Control point positions relative to the box (= columns × rows); default is an even grid. */
    points: z.array(z.tuple([Unit, Unit])).min(4).max(MESH_GRID_MAX * MESH_GRID_MAX).optional(),
  })
  .strict()
  .superRefine((f, ctx) => {
    const n = f.columns * f.rows;
    if (f.colors.length !== n) ctx.addIssue({ code: 'custom', path: ['colors'], message: `mesh: colors must have ${n} colors (columns ${f.columns} × rows ${f.rows}, row by row), not ${f.colors.length}` });
    if (f.points && f.points.length !== n) ctx.addIssue({ code: 'custom', path: ['points'], message: `mesh: points must have ${n} [x,y] points (columns × rows), not ${f.points.length}` });
  });

/** Length relative to the node box (v26): number = px, `{pct}` = fraction of the box (0.5 = 50%). */
export const BoxLength = z.union([Px, z.object({ pct: Px }).strict()]);
export type BoxLength = z.infer<typeof BoxLength>;
const BoxPoint = z.tuple([BoxLength, BoxLength]);

/**
 * Size, position, and repetition of a fill layer (v26; CSS background-size/-position/-repeat). `size` overrides the size from
 * `fit`; `'auto'` = the image's own size. `position` follows CSS: `{pct}` aligns that point of the image with that point of
 * the box. Default: `fit` for images; the whole box without repetition for gradients.
 */
export const FillPlacement = z
  .object({
    size: z.tuple([z.union([BoxLength, z.literal('auto')]), z.union([BoxLength, z.literal('auto')])]).optional(),
    position: BoxPoint.optional(),
    repeat: z.enum(['both', 'x', 'y', 'none']).optional(),
  })
  .strict();
export type FillPlacement = z.infer<typeof FillPlacement>;

/** Gradient interpolation color space (v26); unset = sRGB. */
export const GRADIENT_SPACES = ['oklab', 'oklch', 'srgb-linear'] as const;
const gradientShape = {
  stops: Stops,
  placement: FillPlacement.optional(),
  /** `repeating-*-gradient()`. */
  repeating: z.boolean().optional(),
  space: z.enum(GRADIENT_SPACES).optional(),
};
/** Gradient center relative to the box; may be outside the box (v26). */
const GradientCenter = z.tuple([Px, Px]);
const LinearFill = z.object({ type: z.literal('linear'), angle: Px, ...gradientShape }).strict();
/** `radius`: fraction of the box; tuple = [fraction of width, fraction of height] (v26). */
const RadialFill = z.object({ type: z.literal('radial'), center: GradientCenter.optional(), radius: z.union([Positive, z.tuple([Positive, Positive])]).optional(), ...gradientShape }).strict();
/** Conic gradient: angle in degrees (0 = top, clockwise), center relative to the box. */
const ConicFill = z.object({ type: z.literal('conic'), angle: Px.optional(), center: GradientCenter.optional(), ...gradientShape }).strict();
const ImageFill = z
  .object({
    type: z.literal('image'),
    assetId: z.string().regex(ASSET_ID_PATTERN, 'assetId: 64-character sha256 hex hash'),
    fit: z.enum(['cover', 'contain', 'fill', 'tile']),
    placement: FillPlacement.optional(),
  })
  .strict();

export const Fill = z.discriminatedUnion('type', [
  z.object({ type: z.literal('solid'), color: Color }).strict(),
  LinearFill,
  RadialFill,
  ConicFill,
  /** Seeded grain/noise: deterministic feTurbulence tile, blended into the layer below with `blend`. */
  z
    .object({
      type: z.literal('noise'),
      opacity: Unit,
      size: z.number().finite().min(NOISE_SIZE_MIN).max(NOISE_SIZE_MAX).optional(),
      seed: z.number().int().min(0).max(NOISE_SEED_MAX).optional(),
      blend: z.enum(NOISE_BLENDS).optional(),
      mono: z.boolean().optional(),
    })
    .strict(),
  MeshFill,
  ImageFill,
]);
export type Fill = z.infer<typeof Fill>;

export const Stroke = z
  .object({
    color: Color,
    width: tok(Size),
    align: z.enum(['inside', 'center', 'outside']),
    sides: z
      .array(StrokeSide)
      .min(1)
      .refine((s) => new Set(s).size === s.length, 'sides must not repeat')
      .optional(),
    /** v26: dashed box outline (CSS border-style); unset = solid. Paths use `strokeDasharray`. */
    style: z.enum(['solid', 'dashed', 'dotted']).optional(),
  })
  .strict();
export type Stroke = z.infer<typeof Stroke>;

const RadiusValue = tok(Size);
export const Radius = z.union([RadiusValue, z.tuple([RadiusValue, RadiusValue, RadiusValue, RadiusValue])]);

export const Shadow = z
  .object({
    type: z.enum(['drop', 'inner']).optional(),
    x: Px,
    y: Px,
    blur: Size,
    spread: Px.optional(),
    color: Color,
  })
  .strict();
export type Shadow = z.infer<typeof Shadow>;

// ---------------------------------------------------------------------------
// Typed CSS effects (v26, spec-import-exact): filter, clipping, mask, and transform as structured values (AD-1).
// ---------------------------------------------------------------------------

export const FILTERS_MAX = 8;
export const FILTER_AMOUNTS = ['brightness', 'contrast', 'saturate', 'grayscale', 'sepia', 'invert', 'opacity'] as const;
/** One filter function, applied in order after the node's `blur`. Amount: 1 = no change (grayscale/sepia/invert: 0). */
export const FilterEffect = z.union([
  z.object({ type: z.enum(FILTER_AMOUNTS), value: z.number().finite().min(0).max(100) }).strict(),
  z.object({ type: z.literal('hueRotate'), value: Px }).strict(),
  z.object({ type: z.literal('blur'), value: Size }).strict(),
  z.object({ type: z.literal('dropShadow'), x: Px, y: Px, blur: Size, color: Color }).strict(),
]);
export type FilterEffect = z.infer<typeof FilterEffect>;
const Filters = z.array(FilterEffect).max(FILTERS_MAX);

export const CLIP_POINTS_MAX = 400;
export const CLIP_PATH_MAX = 20_000;
/** Node clip shape (CSS clip-path); different from `clip`, which clips content at the frame edge. */
export const ClipPath = z.discriminatedUnion('type', [
  z.object({ type: z.literal('inset'), top: BoxLength, right: BoxLength, bottom: BoxLength, left: BoxLength, radius: z.union([Size, z.tuple([Size, Size, Size, Size])]).optional() }).strict(),
  z.object({ type: z.literal('ellipse'), radius: BoxPoint, center: BoxPoint.optional() }).strict(),
  z.object({ type: z.literal('polygon'), points: z.array(BoxPoint).min(3).max(CLIP_POINTS_MAX), rule: z.enum(['nonzero', 'evenodd']).optional() }).strict(),
  /** `d` in px from the top left of the node. */
  z.object({ type: z.literal('path'), d: z.string().min(1).max(CLIP_PATH_MAX).regex(/^[MmLlHhVvCcSsQqTtAaZz0-9eE+\-.,\s]+$/, 'd must be SVG path data'), rule: z.enum(['nonzero', 'evenodd']).optional() }).strict(),
]);
export type ClipPath = z.infer<typeof ClipPath>;

export const MASK_LAYERS_MAX = 8;
/** Alpha mask (CSS mask): transparent parts of the layer hide the node. */
export const Mask = z
  .object({
    layers: z.array(z.discriminatedUnion('type', [LinearFill, RadialFill, ConicFill, ImageFill])).min(1).max(MASK_LAYERS_MAX),
    composite: z.enum(['add', 'intersect', 'subtract', 'exclude']).optional(),
  })
  .strict();
export type Mask = z.infer<typeof Mask>;

const Matrix2d = z.tuple([Px, Px, Px, Px, Px, Px]);
const Matrix3d = z.tuple([Px, Px, Px, Px, Px, Px, Px, Px, Px, Px, Px, Px, Px, Px, Px, Px]);
/** CSS order of `matrix(a,b,c,d,e,f)` or `matrix3d()` (perspective included). */
export const TransformMatrix = z.union([Matrix2d, Matrix3d]);
/** Display transform (v26): scale, skew, or 3D projection; layout size and position do not change. Applied after rotation/mirroring. */
export const Transform = z.object({ matrix: TransformMatrix, /** Default: center of the box. */ origin: BoxPoint.optional() }).strict();
export type Transform = z.infer<typeof Transform>;

/** Effects: every child node has them (text and icon included). */
const effectShape = {
  opacity: Unit.optional(),
  blend: Blend.optional(),
  blur: Size.optional(),
  backdropBlur: Size.optional(),
  /** v26: typed CSS filters, after `blur`; `backdropFilters` after `backdropBlur`. */
  filters: Filters.optional(),
  backdropFilters: Filters.optional(),
  clipPath: ClipPath.optional(),
  mask: Mask.optional(),
  transform: Transform.optional(),
  rotation: Px.optional(),
  shadows: z.array(Shadow).optional(),
  /** Horizontal/vertical mirroring (Figma ⇧H/⇧V parity, v20): `scale(-1,1)`/`scale(1,-1)` after rotation. */
  flipX: z.boolean().optional(),
  flipY: z.boolean().optional(),
  /** Hidden (Figma ⇧⌘H, v20): not rendered and takes no space in auto layout. */
  hidden: z.boolean().optional(),
  /** Locked (Figma ⇧⌘L, v20): cannot be selected or moved on the canvas; editor behavior only, rendering is unchanged. */
  locked: z.boolean().optional(),
};

/** Visuals without radius (ellipse, path). */
const paintShape = {
  fills: z.array(Fill).optional(),
  stroke: Stroke.optional(),
  ...effectShape,
};

const visualShape = { ...paintShape, radius: Radius.optional() };

// Sizing: a number (fixed) | 'hug' | 'fill' + min/max limits.
export const Dimension = z.union([tok(Size), z.literal('hug'), z.literal('fill')]);
const sizingShape = {
  width: Dimension.optional(),
  height: Dimension.optional(),
  minWidth: tok(Size).optional(),
  maxWidth: tok(Size).optional(),
  minHeight: tok(Size).optional(),
  maxHeight: tok(Size).optional(),
};

/**
 * Resize constraints (v14): how a `position:'absolute'` child behaves when the parent's `width`/`height` changes by `update`.
 * Axis: 'start' (fixed, default), 'end' (follows the far edge), 'center' (moves by half the delta), 'stretch' (size
 * follows the delta), 'scale' (position+size scaled by the ratio). Nothing else: it only moves the numeric
 * `x/y`/`width`/`height` at commit; it is not stored as render behavior.
 */
export const ConstraintAxis = z.enum(['start', 'end', 'center', 'stretch', 'scale']);
export type ConstraintAxis = z.infer<typeof ConstraintAxis>;
export const Constraints = z.object({ h: ConstraintAxis.optional(), v: ConstraintAxis.optional() }).strict();
export type Constraints = z.infer<typeof Constraints>;

/** Child node position: x/y only together with position:'absolute' (see `xyOnlyWhenAbsolute`). */
const positionShape = {
  position: z.literal('absolute').optional(),
  x: Px.optional(),
  y: Px.optional(),
  constraints: Constraints.optional(),
};

// ---------------------------------------------------------------------------
// Grid (v4, AD-13): typed tracks (no CSS strings) and child placement. The CSS mapping is in render css.ts.
// ---------------------------------------------------------------------------

/** Limits of the track count per axis, `span` values, and grid lines (±). */
export const GRID_TRACKS_MAX = 24;
export const GRID_SPAN_MAX = 24;
export const GRID_LINE_MAX = 25;

/** Track `fr`: `{fr: 1}` → `1fr`. */
export const GridFr = z.object({ fr: Positive }).strict();
/** Lower bound of minmax: px | 'auto' (CSS forbids fr as a min). */
const GridTrackMin = z.union([Size, z.literal('auto')]);
/** Upper bound of minmax: px | fr | 'auto'. */
const GridTrackMax = z.union([Size, GridFr, z.literal('auto')]);
/** One track: number (px) | `{fr}` | `'auto'` | `{minmax:[min, max]}`. */
export const GridTrack = z.union([Size, GridFr, z.literal('auto'), z.object({ minmax: z.tuple([GridTrackMin, GridTrackMax]) }).strict()]);
export type GridTrack = z.infer<typeof GridTrack>;
/** Template of one axis: 1..GRID_TRACKS_MAX tracks, written as they are (no repeat()). */
export const GridTemplate = z.array(GridTrack).min(1).max(GRID_TRACKS_MAX);
export type GridTemplate = z.infer<typeof GridTemplate>;

const GridLine = z
  .number()
  .int()
  .min(-GRID_LINE_MAX)
  .max(GRID_LINE_MAX)
  .refine((n) => n !== 0, 'grid line must not be 0 (starts at 1; negative counts from the end)');
/** Child placement in a grid parent: `{start?, end?, span?}`; at least one key, and not both `end` and `span`. */
export const GridPlacement = z
  .object({ start: GridLine.optional(), end: GridLine.optional(), span: z.number().int().min(1).max(GRID_SPAN_MAX).optional() })
  .strict()
  .refine((p) => p.start !== undefined || p.end !== undefined || p.span !== undefined, 'grid placement needs start, end, or span')
  .refine((p) => !(p.end !== undefined && p.span !== undefined), 'grid placement: use end or span, not both');
export type GridPlacement = z.infer<typeof GridPlacement>;

/** Cell placement: only applies to flow children of a `layout:'grid'` parent (ignored by render elsewhere). */
const gridItemShape = {
  gridColumn: GridPlacement.optional(),
  gridRow: GridPlacement.optional(),
};

// ---------------------------------------------------------------------------
// Prototype (v13): interactions on child nodes/boards and flows at the document root (spec-prototype-mode).
// ---------------------------------------------------------------------------

/** Prototype interaction trigger. `tap`/`drag` are v13 compatibility aliases; the new canonical triggers are
 * click/hover/press/afterDelay/key. */
export const INTERACTION_TRIGGERS = ['click', 'hover', 'press', 'afterDelay', 'key', 'tap', 'drag'] as const;
export type InteractionTrigger = (typeof INTERACTION_TRIGGERS)[number];

/** Transition kind between boards (Present mode). `slide` is a v13 compatibility alias for slideIn. */
export const PROTOTYPE_TRANSITION_KINDS = ['instant', 'dissolve', 'smartAnimate', 'moveIn', 'moveOut', 'push', 'slideIn', 'slideOut', 'slide'] as const;
export type PrototypeTransitionKind = (typeof PROTOTYPE_TRANSITION_KINDS)[number];

/**
 * Transition between boards. v18 uses the typed v17 easing; `string` is still accepted only for compatibility with v13
 * input, which allowed free CSS easing. Legacy values are not silently normalized in the document.
 */
export const Transition = z
  .object({
    kind: z.enum(PROTOTYPE_TRANSITION_KINDS),
    direction: z.enum(['left', 'right', 'up', 'down']).optional(),
    durationMs: Positive.optional(),
    easing: z.union([AnimationEasing, z.string().min(1)]).optional(),
  })
  .strict();
export type Transition = z.infer<typeof Transition>;

/**
 * Interaction action: `navigate` to a board (`boardId`), `back` to the previous board (Present history), `openLink`, and
 * since v27 `setSwitch` (move a switch of this board `to` a state, or one `step`) and `scrollTo` (a layer of this board).
 */
export const InteractionAction = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('navigate'), boardId: Id }).strict(),
  z.object({ kind: z.literal('back') }).strict(),
  z.object({ kind: z.literal('openLink'), url: z.string().min(1) }).strict(),
  z
    .object({ kind: z.literal('setSwitch'), switchId: SwitchId, to: SwitchState.optional(), step: z.enum(['next', 'previous']).optional() })
    .strict()
    .refine((a) => (a.to === undefined) !== (a.step === undefined), 'setSwitch: give either to (a state name) or step ("next" or "previous")'),
  z.object({ kind: z.literal('scrollTo'), nodeId: Id }).strict(),
]);
export type InteractionAction = z.infer<typeof InteractionAction>;

/** Prototype interaction of one node: trigger → action (+ optional transition). `id` is unique per node (UI key). */
export const Interaction = z
  .object({
    id: Id,
    trigger: z.enum(INTERACTION_TRIGGERS),
    action: InteractionAction,
    transition: Transition.optional(),
    /** Required for the `afterDelay` trigger: delay since the board became active, ms. */
    delayMs: z.number().int().min(1).max(600000).optional(),
    /** Required for the `key` trigger: a `KeyboardEvent.key` value (1–64 characters). */
    key: z.string().min(1).max(64).optional(),
  })
  .strict()
  .superRefine((i, ctx) => {
    if (i.trigger === 'afterDelay' && i.delayMs === undefined) ctx.addIssue({ code: 'custom', path: ['delayMs'], message: 'trigger afterDelay requires an integer delayMs 1..600000' });
    if (i.trigger !== 'afterDelay' && i.delayMs !== undefined) ctx.addIssue({ code: 'custom', path: ['delayMs'], message: 'delayMs is only for the afterDelay trigger' });
    if (i.trigger === 'key' && i.key === undefined) ctx.addIssue({ code: 'custom', path: ['key'], message: 'the key trigger needs key (a KeyboardEvent.key value)' });
    if (i.trigger !== 'key' && i.key !== undefined) ctx.addIssue({ code: 'custom', path: ['key'], message: 'key is only for the key trigger' });
  });
export type Interaction = z.infer<typeof Interaction>;

/** Prototype flow: entry point of Present mode. `startBoardId` must be a board id (validated when `setFlows` commits). */
export const Flow = z.object({ id: Id, name: Name, startBoardId: Id }).strict();
export type Flow = z.infer<typeof Flow>;

/** Interactions on child nodes (every childShape uses it through childBase) and boards. `id` unique per node (UI key/connection). */
const interactionShape = {
  interactions: z
    .array(Interaction)
    .superRefine((arr, ctx) => {
      const seen = new Set<string>();
      for (const i of arr) {
        if (seen.has(i.id)) ctx.addIssue({ code: 'custom', message: `interactions: id duplikat ${i.id}` });
        seen.add(i.id);
      }
    })
    .optional(),
};

/** Per-layer animation (v17): every childShape uses it through childBase, and the board root (spec-animation amendment). */
const animationShape = { animations: LayerAnimations.optional() };

/** Looks per switch state (v27): every child node, not the board itself. */
const stateShape = { stateStyles: StateStyles.optional() };

const childBase = { name: Name, ...positionShape, ...gridItemShape, ...interactionShape, ...animationShape, ...stateShape };

/**
 * Semantic HTML tag for export (v7, AD-1): only tags whose UA reset codegen writes (`tagResetDecls` in render
 * css.ts). Canvas rendering does not use it. Filled by the HTML importer (story 4) or an agent.
 */
export const HTML_TAGS = ['header', 'nav', 'main', 'section', 'article', 'aside', 'footer', 'figure', 'figcaption', 'blockquote', 'ul', 'ol', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'button', 'a'] as const;
export type HtmlTag = (typeof HTML_TAGS)[number];
const tagShape = { tag: z.enum(HTML_TAGS).optional() };

// ---------------------------------------------------------------------------
// Components (v5, AD-12): master = a non-instance child node that carries `component`; instance = node type `instance`.
// Expansion and cross-node validation live in components.ts.
// ---------------------------------------------------------------------------

/** Component prop/slot name: safe to use as a React prop name (AD-16). */
export const COMPONENT_NAME_PATTERN = /^[a-z][A-Za-z0-9]{0,31}$/;
export const COMPONENT_PROPS_MAX = 64;
export const COMPONENT_SLOTS_MAX = 32;
export const COMPONENT_BINDS_MAX = 32;
export const ENUM_OPTIONS_MAX = 32;
/** Boolean bind pseudo-property: `false` removes the bound node from the expansion result. */
export const VISIBLE_BIND = 'visible';

const ComponentName = z.string().regex(COMPONENT_NAME_PATTERN, `component prop/slot name must match ${COMPONENT_NAME_PATTERN.source} (e.g. "title", "showBadge")`);
/** Node properties that may be overridden/bound (filled after all shapes are defined; used at parse time). */
const overridableSet = new Set<string>();
/** Subset that may be the target of a component prop bind; the runtime arrays `animations`/`interactions`/`stateStyles` are not bindable. */
const bindableSet = new Set<string>();
const OverridableKey = z.string().refine((p) => overridableSet.has(p), {
  message: 'property cannot be overridden/bound (type, id, children, and component are forbidden; use node property names)',
});
const BindProp = z.string().refine((p) => p === VISIBLE_BIND || bindableSet.has(p), {
  message: `bind.prop must be a bindable node property (e.g. "content", "fills") or "${VISIBLE_BIND}"`,
});
export const ComponentBind = z.object({ nodeId: Id, prop: BindProp }).strict();
export type ComponentBind = z.infer<typeof ComponentBind>;
const Binds = z.array(ComponentBind).max(COMPONENT_BINDS_MAX);

export const ComponentProp = z.discriminatedUnion('type', [
  z.object({ name: ComponentName, type: z.literal('text'), default: z.string(), binds: Binds }).strict(),
  z.object({ name: ComponentName, type: z.literal('boolean'), default: z.boolean(), binds: Binds }).strict(),
  z
    .object({
      name: ComponentName,
      type: z.literal('enum'),
      options: z
        .array(z.string().min(1))
        .min(1)
        .max(ENUM_OPTIONS_MAX)
        .refine((o) => new Set(o).size === o.length, 'enum options must not repeat'),
      default: z.string().min(1),
      binds: Binds,
    })
    .strict()
    .refine((p) => p.options.includes(p.default), { message: 'enum default must be one of options', path: ['default'] }),
]);
export type ComponentProp = z.infer<typeof ComponentProp>;
export const ComponentSlot = z.object({ name: ComponentName, nodeId: Id }).strict();
export type ComponentSlot = z.infer<typeof ComponentSlot>;

/** Master definition: props and slots (both required, may be empty); names unique across props + slots. */
export const ComponentDef = z
  .object({ props: z.array(ComponentProp).max(COMPONENT_PROPS_MAX), slots: z.array(ComponentSlot).max(COMPONENT_SLOTS_MAX) })
  .strict()
  .superRefine((c, ctx) => {
    const seen = new Set<string>();
    const names: [string, (string | number)[]][] = [
      ...c.props.map((p, i): [string, (string | number)[]] => [p.name, ['props', i, 'name']]),
      ...c.slots.map((s, i): [string, (string | number)[]] => [s.name, ['slots', i, 'name']]),
    ];
    for (const [n, path] of names) {
      if (seen.has(n)) ctx.addIssue({ code: 'custom', path, message: `component prop/slot name ${JSON.stringify(n)} is used more than once` });
      seen.add(n);
    }
  });
export type ComponentDef = z.infer<typeof ComponentDef>;

/**
 * Map of variant axis → value (v16). Axis name = name of an `enum` prop declared by the master; value = one of its
 * `options` (validated structurally in `componentIssues`, not in this schema).
 */
export const VariantValues = z.record(ComponentName, z.string().min(1));
export type VariantValues = z.infer<typeof VariantValues>;

/** Variant set name (v16): free label, used by `variantOf.set` and error messages. */
export const VariantSetName = z.string().min(1).max(80);

/**
 * Variant master marker (v16): this master is a variant of set `set` at the axis values `props`. An instance
 * names the `componentId` of one of the set's masters and picks a variant with `variant` (axis → value); expansion
 * resolves the master whose axis values match. All masters in one set need the same axes and unique combinations.
 */
export const VariantOf = z.object({ set: VariantSetName, props: VariantValues }).strict();
export type VariantOf = z.infer<typeof VariantOf>;

/** The `component` key on node shapes that may be masters. */
const masterShape = {
  component: ComponentDef.optional(),
  /** v16: when set, the master is a variant in a named set; an instance picks it with `variant`. */
  variantOf: VariantOf.optional(),
};

/** Override key: a master node id, or a relative path into a nested instance (`<J>/<U>`). */
const OverrideKey = z.string().regex(NODE_ADDRESS_PATTERN, 'override key: a master node id or an id path separated by "/" (e.g. "Ab12Cd34/Ef56Gh78")');
/** Instance prop values. */
export const InstancePropValue = z.union([z.string(), z.boolean()]);

/** Instance shape without `slots` (slots hold stored nodes, defined per schema family). */
const instanceShape = {
  type: z.literal('instance'),
  ...childBase,
  componentId: Id,
  props: z.record(ComponentName, InstancePropValue).optional(),
  /** `{key: {property: value}}`; `null` removes the master property. Values are validated on the expanded node. */
  overrides: z.record(OverrideKey, z.record(OverridableKey, z.unknown())).optional(),
  /**
   * v16: pick a variant in the set of master `componentId` (axis → value, all set axes required). Expansion
   * resolves the master whose `variantOf.props` match; `props`/`overrides`/`slots` apply to that master.
   */
  variant: VariantValues.optional(),
};

const PadValue = tok(Size);
export const Padding = z.union([PadValue, z.tuple([PadValue, PadValue]), z.tuple([PadValue, PadValue, PadValue, PadValue])]);

// ---------------------------------------------------------------------------
// Shape per type (`add` input: no id, no children). `.strict()` rejects unknown keys.
// ---------------------------------------------------------------------------

/** Board height: a number (fixed) or `'hug'` (v8): follows the flow content, measured at render; no content = 0. */
export const BoardHeight = z.union([Size, z.literal('hug')]);
export type BoardHeight = z.infer<typeof BoardHeight>;
/** Is the board `height:'hug'`? (structural: also used for resolved boards and views). */
export const isHugBoard = (b: { readonly height?: unknown }): boolean => b.height === 'hug';

/** Board breakpoint metadata (v19): this board draws the content of the live base board and only stores overrides. */
export const BreakpointDef = z
  .object({
    /** ID of a regular base board on the same page. */
    baseId: Id,
    /** `{effectiveBaseLayer: {property: value}}`; the same nested format as instance overrides. */
    overrides: z.record(OverrideKey, z.record(OverridableKey, z.unknown())).optional(),
  })
  .strict();
export type BreakpointDef = z.infer<typeof BreakpointDef>;

const boardShape = {
  type: z.literal('board'),
  name: Name,
  x: Px,
  y: Px,
  width: Size,
  height: BoardHeight,
  screen: Screen,
  expectedSize: z.object({ width: Size, height: Size }).strict().optional(),
  /** A board always clips (AD-15); absent = true. */
  clip: z.literal(true).optional(),
  fills: z.array(Fill).optional(),
  /** Board theme mode (AD-11); must be in `tokenModes`. Unset = the first `tokenModes` mode. */
  themeMode: ModeName.optional(),
  /** Named section group (v11, spec-section-groups): name of the canvas group wrapping the board; unset = no section. */
  section: z.string().min(1).max(120).optional(),
  /** Board-level prototype interactions (v13); same shape as `childBase.interactions`. */
  ...interactionShape,
  /** Board root animation (v17, amendment: boards may be animated). */
  ...animationShape,
  /** v27: switches of this board; a breakpoint board without its own list has those of its base. */
  switches: Switches.optional(),
  /** v19: breakpoint metadata; absent = base/ordinary board. */
  breakpoint: BreakpointDef.optional(),
};

const frameShape = {
  type: z.literal('frame'),
  ...childBase,
  ...masterShape,
  ...tagShape,
  layout: Layout.optional(),
  gap: tok(Px).optional(),
  padding: Padding.optional(),
  align: Align.optional(),
  justify: Justify.optional(),
  /** Column/row tracks for `layout:'grid'` (ignored in other layouts). */
  gridTemplateColumns: GridTemplate.optional(),
  gridTemplateRows: GridTemplate.optional(),
  /** Gap per axis (CSS column-gap/row-gap); overrides `gap` on that axis. */
  columnGap: tok(Size).optional(),
  rowGap: tok(Size).optional(),
  /** v9: `true` = flex children wrap to the next line (CSS flex-wrap: wrap); only meaningful in row/column layout. */
  wrap: z.boolean().optional(),
  ...sizingShape,
  clip: z.boolean().optional(),
  scrollY: Size.optional(),
  ...visualShape,
};

/** Text decoration (v15): `none` removes the default decoration, `underline`, `strikethrough`. */
export const TEXT_DECORATIONS = ['none', 'underline', 'strikethrough'] as const;
export const TextDecoration = z.enum(TEXT_DECORATIONS);
export type TextDecoration = z.infer<typeof TextDecoration>;

/**
 * Style override for one character range (v15). The subset of text properties that apply per character; unset
 * properties inherit the node-level value. `size`/`lineHeight` here change line metrics (like Figma).
 */
export const TextRunStyle = z
  .object({
    family: tok(FontFamily).optional(),
    weight: tok(Weight).optional(),
    style: z.enum(['normal', 'italic']).optional(),
    size: tok(Positive).optional(),
    lineHeight: tok(Positive).optional(),
    letterSpacing: tok(Px).optional(),
    color: Color.optional(),
    decoration: TextDecoration.optional(),
    /** v26: letter paint (gradient/image) for this range; overrides `color`. */
    fills: z.array(Fill).max(8).optional(),
    /** v26: background behind the range, following each line; `backgroundPadding` = [vertical, horizontal] px. */
    background: Color.optional(),
    backgroundPadding: z.tuple([Size, Size]).optional(),
    backgroundRadius: Size.optional(),
    /** v26: baseline shift in px, positive = up (superscript). */
    baselineShift: Px.optional(),
  })
  .strict();
export type TextRunStyle = z.infer<typeof TextRunStyle>;

/**
 * One styled range inside `content` (v15): `start`/`length` in JS character units (UTF-16 code units,
 * like `String.slice`). Ranges must be inside `content`, ascending, and not overlapping,
 * checked by the `runsWithinContent` refine (message `RUNS_HINT`).
 */
export const TextRun = z
  .object({
    start: z.number().int().min(0),
    length: z.number().int().min(1),
    /** Style override for the range; may be {} as a boundary marker (inherits the node fully). */
    style: TextRunStyle,
  })
  .strict();
export type TextRun = z.infer<typeof TextRun>;

/** 4-character OpenType tag (`ss01`, `liga`) or variable font axis (`opsz`). */
const FontTag = z.string().regex(/^[\x21-\x7e]{4}$/, 'font tag must be 4 characters, e.g. "ss01"');
const fontSettings = <S extends z.ZodType>(value: S) => z.record(FontTag, value).refine((r) => Object.keys(r).length <= 32, 'at most 32 font settings');

const textShape = {
  type: z.literal('text'),
  ...childBase,
  ...masterShape,
  ...tagShape,
  content: z.string(),
  family: tok(FontFamily).optional(),
  weight: tok(Weight).optional(),
  style: z.enum(['normal', 'italic']).optional(),
  size: tok(Positive),
  lineHeight: tok(Positive).optional(),
  letterSpacing: tok(Px).optional(),
  align: z.enum(['left', 'center', 'right', 'justify']).optional(),
  wrap: z.enum(['auto', 'wrap', 'fixed']).optional(),
  numeric: z.enum(['proportional', 'tabular']).optional(),
  color: Color.optional(),
  /** v15: decoration for the whole text; overridden per range by `runs[].style.decoration`. */
  decoration: TextDecoration.optional(),
  /** v15: styles per character range on top of the node style (rich text). Patching `content` without `runs` resets them. */
  runs: z.array(TextRun).optional(),
  /** v26: letter paint (gradient/image) for the whole text; overrides `color`. */
  fills: z.array(Fill).max(8).optional(),
  /** v26: letter outline (CSS -webkit-text-stroke, centered on the edge). */
  textStroke: z.object({ color: Color, width: Size }).strict().optional(),
  /** v26: how lines are broken (CSS text-wrap). */
  wrapStyle: z.enum(['balance', 'pretty']).optional(),
  /** v26: maximum number of lines; the rest is cut with an ellipsis. */
  maxLines: z.number().int().min(1).max(1000).optional(),
  /** v26: indent of the first line in px; negative hangs it out (CSS text-indent). */
  indent: Px.optional(),
  /** v26: OpenType features (`{ss01: 1}`) and variable font axes other than weight (`{opsz: 32}`). */
  features: fontSettings(z.number().int().min(0).max(99)).optional(),
  variations: fontSettings(Px).optional(),
  /** v26: letters the font lacks are drawn with a font of the viewing computer instead of being refused. */
  fallback: z.literal('system').optional(),
  ...sizingShape,
  ...effectShape,
};

const rectShape = {
  type: z.literal('rect'),
  ...childBase,
  ...masterShape,
  ...sizingShape,
  ...visualShape,
};

const ellipseShape = {
  type: z.literal('ellipse'),
  ...childBase,
  ...masterShape,
  ...sizingShape,
  ...paintShape,
  /** 0 = 12 o'clock, positive is clockwise. */
  startDeg: Px.optional(),
  sweepDeg: z.number().min(-360).max(360).optional(),
  /** Hole ratio in [0, 1). */
  inner: z.number().min(0).lt(1).optional(),
};

// ---------------------------------------------------------------------------
// Vector (v6, AD-14): typed SVG presentation attributes + the `svg` allowlist. The mapping to SVG attributes is in render css.ts
// (`vectorSvgAttrs`). Stroke lengths (dash, dashoffset) are in px like `stroke.width` (non-scaling stroke).
// ---------------------------------------------------------------------------

export const FILL_RULES = ['nonzero', 'evenodd'] as const;
export const STROKE_LINECAPS = ['butt', 'round', 'square'] as const;
export const STROKE_LINEJOINS = ['miter', 'round', 'bevel'] as const;
export const STROKE_DASH_MAX = 16;
export const STROKE_MITERLIMIT_MAX = 100;

const OPACITY_ATTR = /^(?:(?:0|1)(?:\.0+)?|0?\.\d+|(?:100(?:\.0+)?|\d{1,2}(?:\.\d+)?)%)$/;
/** Value pattern per `svg` allowlist attribute (no `url()`, no free strings). */
export const SVG_ATTR_PATTERNS = {
  'fill-opacity': OPACITY_ATTR,
  'paint-order': /^(?:normal|(fill|stroke|markers)(?: (?!\1)(fill|stroke|markers)(?: (?!\1|\2)(?:fill|stroke|markers))?)?)$/,
  'shape-rendering': /^(?:auto|optimizeSpeed|crispEdges|geometricPrecision)$/,
  'stroke-dashoffset': /^-?(?:\d+(?:\.\d+)?|\.\d+)(?:px)?$/,
  'stroke-opacity': OPACITY_ATTR,
} as const;
export type SvgPresentationAttr = keyof typeof SVG_ATTR_PATTERNS;
/** Allowlist of SVG presentation attributes that have no typed property yet (alphabetical). */
export const SVG_PRESENTATION_ATTRS = Object.keys(SVG_ATTR_PATTERNS) as SvgPresentationAttr[];
const SVG_ALLOWLIST_MESSAGE = `svg attribute must be one of the allowlist: ${SVG_PRESENTATION_ATTRS.join(', ')}`;
export const SvgAttrs = z.strictObject(
  Object.fromEntries(
    SVG_PRESENTATION_ATTRS.map((k) => [k, z.string().regex(SVG_ATTR_PATTERNS[k], `svg ${k}: invalid value for this attribute`).optional()]),
  ) as { [K in SvgPresentationAttr]: z.ZodOptional<z.ZodString> },
  { error: (i) => (i.code === 'unrecognized_keys' ? `${SVG_ALLOWLIST_MESSAGE} (not ${i.keys.join(', ')})` : undefined) },
);
export type SvgAttrs = z.infer<typeof SvgAttrs>;

const vectorShape = {
  fillRule: z.enum(FILL_RULES).optional(),
  strokeLinecap: z.enum(STROKE_LINECAPS).optional(),
  strokeLinejoin: z.enum(STROKE_LINEJOINS).optional(),
  strokeDasharray: z.array(Size).min(1).max(STROKE_DASH_MAX).optional(),
  strokeMiterlimit: z.number().finite().min(1).max(STROKE_MITERLIMIT_MAX).optional(),
  svg: SvgAttrs.optional(),
};

const pathShape = {
  type: z.literal('path'),
  ...childBase,
  ...masterShape,
  d: z.string().min(1),
  viewBox: z.tuple([Px, Px, Positive, Positive]),
  ...sizingShape,
  ...paintShape,
  ...vectorShape,
};

const iconShape = {
  type: z.literal('icon'),
  ...childBase,
  ...masterShape,
  lib: z.enum(NODE_ICON_LIBS),
  // `name` (from childBase) = layer name (AD-3, e.g. "Icon / lucide / arrow-right"); the library's canonical
  // icon name is stored separately in `icon` so it does not collide with the layer name (AD-9 × AD-3).
  // `_` appears in some simple-icons slugs (e.g. "hive_blockchain").
  icon: z.string().regex(ICON_NAME_PATTERN, 'canonical icon name: lowercase letters/digits/hyphens/underscores, e.g. "arrow-right"'),
  version: z.string().min(1).optional(),
  size: tok(Positive),
  color: Color.optional(),
  strokeWidth: Positive.optional(),
  filled: z.boolean().optional(),
  ...effectShape,
};

type Positioned = { position?: 'absolute' | undefined; x?: number | undefined; y?: number | undefined; constraints?: unknown };
const xyOnlyWhenAbsolute = (v: Positioned, ctx: z.RefinementCtx) => {
  if (v.position !== 'absolute' && (v.x !== undefined || v.y !== undefined)) {
    ctx.addIssue({ code: 'custom', message: XY_HINT, path: [v.x !== undefined ? 'x' : 'y'] });
  }
  if (v.position !== 'absolute' && v.constraints !== undefined) {
    ctx.addIssue({ code: 'custom', message: CONSTRAINTS_HINT, path: ['constraints'] });
  }
};

/**
 * Free node (v20, non-board page child): placed in page coordinates; needs `position:'absolute'` and numeric
 * x/y; `fill` size and constraints have no meaning without a parent. Boards are not affected by this rule.
 */
export function pageRootIssues(n: { type?: unknown; position?: unknown; x?: unknown; y?: unknown; width?: unknown; height?: unknown; constraints?: unknown }): { path: string[]; message: string }[] {
  if (n.type === 'board') return [];
  const out: { path: string[]; message: string }[] = [];
  const hint = 'a node directly on the page (free node) needs position:"absolute" with x/y page coordinates';
  if (n.position !== 'absolute') out.push({ path: ['position'], message: hint });
  for (const k of ['x', 'y'] as const) if (typeof n[k] !== 'number') out.push({ path: [k], message: hint });
  for (const k of ['width', 'height'] as const) if (n[k] === 'fill') out.push({ path: [k], message: `a free node has no parent to fill: ${k} "fill" is not allowed (use a number or "hug")` });
  if (n.constraints !== undefined) out.push({ path: ['constraints'], message: 'a free node has no parent: constraints are not allowed' });
  return out;
}
const pageRootRefine = (p: { children: readonly Record<string, unknown>[] }, ctx: z.RefinementCtx) => {
  p.children.forEach((c, i) => {
    for (const issue of pageRootIssues(c)) ctx.addIssue({ code: 'custom', path: ['children', i, ...issue.path], message: issue.message });
  });
};

/** Board (not a free node): filter for page children in v20. */
export const isBoard = <N extends { type: string }>(n: N): n is Extract<N, { type: 'board' }> => n.type === 'board';
/** Page boards only (document order); free nodes are skipped. */
export const pageBoards = <N extends { type: string }>(p: { readonly children: readonly N[] }): Extract<N, { type: 'board' }>[] => p.children.filter(isBoard);

/** `runs` (v15): each range must be inside `content`, ascending, and not overlapping. */
const runsWithinContent = (
  v: { content?: unknown; runs?: readonly { start: number; length: number }[] | undefined },
  ctx: z.RefinementCtx,
) => {
  if (!v.runs?.length || typeof v.content !== 'string') return;
  const len = v.content.length;
  let end = -1;
  for (const r of v.runs) {
    if (r.start + r.length > len || r.start < end) {
      ctx.addIssue({ code: 'custom', message: RUNS_HINT, path: ['runs'] });
      return;
    }
    end = r.start + r.length;
  }
};

export const BoardInput = z.object(boardShape).strict();
export const FrameInput = z.object(frameShape).strict().superRefine(xyOnlyWhenAbsolute);
export const TextInput = z.object(textShape).strict().superRefine(xyOnlyWhenAbsolute).superRefine(runsWithinContent);
export const RectInput = z.object(rectShape).strict().superRefine(xyOnlyWhenAbsolute);
export const EllipseInput = z.object(ellipseShape).strict().superRefine(xyOnlyWhenAbsolute);
export const PathInput = z.object(pathShape).strict().superRefine(xyOnlyWhenAbsolute);
export const IconInput = z.object(iconShape).strict().superRefine(xyOnlyWhenAbsolute);
export type BoardInput = z.infer<typeof BoardInput>;
export type FrameInput = z.infer<typeof FrameInput>;
export type TextInput = z.infer<typeof TextInput>;
export type RectInput = z.infer<typeof RectInput>;
export type EllipseInput = z.infer<typeof EllipseInput>;
export type PathInput = z.infer<typeof PathInput>;
export type IconInput = z.infer<typeof IconInput>;
type InstanceFields = z.infer<z.ZodObject<typeof instanceShape>>;
/** Instance (AD-12): `slots` holds stored nodes (with ids) per slot name; master content is never stored expanded. */
export type InstanceInput = InstanceFields & { slots?: Record<string, ChildNode[]> | undefined };

// Keys that may be overridden/bound: all child node shape keys except type/id/children/component.
for (const shape of [frameShape, textShape, rectShape, ellipseShape, pathShape, iconShape]) {
  for (const k of Object.keys(shape)) {
    if (k === 'type' || k === 'component') continue;
    overridableSet.add(k);
    if (k !== 'animations' && k !== 'interactions' && k !== 'stateStyles') bindableSet.add(k);
  }
}
/** Properties that may be instance override keys (alphabetical). */
export const OVERRIDABLE_PROPS: readonly string[] = Object.freeze([...overridableSet].sort());
/** Properties that may be component prop bind targets (alphabetical; `animations`/`interactions`/`stateStyles` are not included). */
export const BINDABLE_PROPS: readonly string[] = Object.freeze([...bindableSet].sort());

// ---------------------------------------------------------------------------
// Stored nodes: input + id (+ children for containers, + slots for instances).
// ---------------------------------------------------------------------------

export type TextNode = TextInput & { id: string };
export type RectNode = RectInput & { id: string };
export type EllipseNode = EllipseInput & { id: string };
export type PathNode = PathInput & { id: string };
export type IconNode = IconInput & { id: string };
export type InstanceNode = InstanceInput & { id: string };
export type FrameNode = FrameInput & { id: string; children: ChildNode[] };
export type LeafNode = TextNode | RectNode | EllipseNode | PathNode | IconNode;
export type ChildNode = FrameNode | LeafNode | InstanceNode;
export type BoardNode = BoardInput & { id: string; children: ChildNode[] };
export type AnyNode = BoardNode | ChildNode;
/** Direct page child (v20): a board, or a free node (non-board, absolute, page coordinates). */
export type PageChild = BoardNode | ChildNode;
export type NodeInput = BoardInput | FrameInput | TextInput | RectInput | EllipseInput | PathInput | IconInput | InstanceInput;

/**
 * Node produced by instance expansion (AD-10/AD-12): no `instance`; `id` may be a composite address `<instanceId>/<masterNodeId>…`.
 * This is the shape render, check, and canvas receive (through `resolveDocument`).
 */
export type ExpandedFrameNode = FrameInput & { id: string; children: ExpandedChildNode[] };
export type ExpandedChildNode = ExpandedFrameNode | LeafNode;
export type ExpandedBoardNode = BoardInput & { id: string; children: ExpandedChildNode[] };
export type ExpandedPage = { id: string; name: string; children: (ExpandedBoardNode | ExpandedChildNode)[] };

/** Node address in an expanded document: a stored id or a composite address. */
const Address = z.string().regex(NODE_ADDRESS_PATTERN, 'node address: an 8 character ID [A-Za-z0-9] or IDs separated by "/"');

/** Container schema family (frame, instance, child union, board, page) on top of the given leaf schemas. */
function nodeBranch(id: z.ZodString, leaves: readonly z.ZodType[], withInstance: boolean) {
  // Filled after frame/instance; the recursive getters only read it at parse time.
  let child: z.ZodType;
  const frame = z
    .object({
      ...frameShape,
      id,
      get children() {
        return z.array(child);
      },
    })
    .strict()
    .superRefine(xyOnlyWhenAbsolute);
  const instance = z
    .object({
      ...instanceShape,
      id,
      get slots() {
        return z.record(ComponentName, z.array(child)).optional();
      },
    })
    .strict()
    .superRefine(xyOnlyWhenAbsolute);
  // discriminatedUnion (not a plain union) so issues point at the deepest path; options are cast (type cycle).
  const options = [frame, ...leaves, ...(withInstance ? [instance] : [])] as unknown as [typeof TextInput, ...(typeof TextInput)[]];
  child = z.discriminatedUnion('type', options);
  const board = z.object({ ...boardShape, id, children: z.array(child) }).strict();
  // v20: page child = board or free node (free node position rules are in `pageRootIssues`).
  const root = z.discriminatedUnion('type', [board, ...options] as unknown as [typeof TextInput, ...(typeof TextInput)[]]);
  // `background` (v20, parity with Figma's Page panel): page canvas color; unset = the app canvas color.
  const page = z.object({ id: Id, name: Name, background: HexColor.optional(), children: z.array(root) }).strict().superRefine(pageRootRefine);
  return { frame, instance, child, board, page };
}

export const TextNode = z.object({ ...textShape, id: Id }).strict().superRefine(xyOnlyWhenAbsolute).superRefine(runsWithinContent);
export const RectNode = z.object({ ...rectShape, id: Id }).strict().superRefine(xyOnlyWhenAbsolute);
export const EllipseNode = z.object({ ...ellipseShape, id: Id }).strict().superRefine(xyOnlyWhenAbsolute);
export const PathNode = z.object({ ...pathShape, id: Id }).strict().superRefine(xyOnlyWhenAbsolute);
export const IconNode = z.object({ ...iconShape, id: Id }).strict().superRefine(xyOnlyWhenAbsolute);
const stored = nodeBranch(Id, [TextNode, RectNode, EllipseNode, PathNode, IconNode], true);
export const FrameNode = stored.frame as unknown as z.ZodType<FrameNode>;
export const InstanceNode = stored.instance as unknown as z.ZodType<InstanceNode>;
export const ChildNode = stored.child as unknown as z.ZodType<ChildNode>;
export const BoardNode = stored.board as unknown as z.ZodType<BoardNode>;

/** Instance input (`add`/`update`): instance shape + `slots` with stored nodes. */
export const InstanceInput = z
  .object({
    ...instanceShape,
    get slots() {
      return z.record(ComponentName, z.array(ChildNode)).optional();
    },
  })
  .strict()
  .superRefine(xyOnlyWhenAbsolute);
export const NodeInput = z.discriminatedUnion('type', [
  BoardInput,
  FrameInput,
  TextInput,
  RectInput,
  EllipseInput,
  PathInput,
  IconInput,
  InstanceInput,
] as unknown as [typeof TextInput, ...(typeof TextInput)[]]) as unknown as z.ZodType<NodeInput>;

export const Page = stored.page as unknown as z.ZodType<{ id: string; name: string; background?: string; children: PageChild[] }>;
export type Page = { id: string; name: string; background?: string; children: PageChild[] };

// ---------------------------------------------------------------------------
// Canvas comments (v10, epic kolaborasi-agen; fixRequest v11, spec-comment-to-fix)
// ---------------------------------------------------------------------------

/** Comment message author: `user` (the app) or `agent` (MCP session; `name` = harness, e.g. "Claude Code"). */
export const CommentAuthor = z.object({ kind: z.enum(['user', 'agent']), name: z.string().min(1).max(80) }).strict();
export type CommentAuthor = z.infer<typeof CommentAuthor>;

/** Maximum length of one comment message (characters). */
export const COMMENT_TEXT_MAX = 4000;

export const CommentMessage = z
  .object({ author: CommentAuthor, text: z.string().min(1).max(COMMENT_TEXT_MAX), at: z.string().min(1) })
  .strict();
export type CommentMessage = z.infer<typeof CommentMessage>;

/**
 * "Agent, fix this comment" request (v11, spec-comment-to-fix): a mailbox on the thread. The user opens it from
 * the app (`open`, `agent` = the target harness if chosen), the agent closes it (`done`/`failed` + optional `note`,
 * `agent` = the closing harness), the user cancels it (`cancelled`). `at` = time of the last transition. A new request
 * may be opened again after a terminal status.
 */
export const CommentFixRequest = z
  .object({
    status: z.enum(['open', 'done', 'failed', 'cancelled']),
    agent: z.string().max(80).optional(),
    at: z.string(),
    note: z.string().max(COMMENT_TEXT_MAX).optional(),
  })
  .strict();
export type CommentFixRequest = z.infer<typeof CommentFixRequest>;

/** Maximum length of the CSS selector and element label on a prototype pin. */
export const PROTOTYPE_SELECTOR_MAX = 500;
export const PROTOTYPE_LABEL_MAX = 80;
export const PROTOTYPE_PATH_MAX = 500;
/** Path on the same origin: `//host` and `/\\host` would change origin. */
export const PROTOTYPE_PATH = /^\/(?![/\\])[^\s?]*$/;
const Fraction = z.number().min(0).max(1);

/**
 * Comment anchor on a code prototype (v22): `selector` = an element in its page (no selector = the prototype itself),
 * `label` = the element name when the comment was made, `at` = pin point relative to the element/prototype box (0–1, default top left).
 * `path` (v24) = running app page (`/settings`, or `/#/settings`); no query because it can carry tokens.
 */
export const CommentPrototype = z
  .object({
    id: Id,
    selector: z.string().min(1).max(PROTOTYPE_SELECTOR_MAX).optional(),
    label: z.string().min(1).max(PROTOTYPE_LABEL_MAX).optional(),
    at: z.tuple([Fraction, Fraction]).optional(),
    path: z.string().max(PROTOTYPE_PATH_MAX).regex(PROTOTYPE_PATH, 'path must start with one "/" and have no spaces or query').optional(),
  })
  .strict();
export type CommentPrototype = z.infer<typeof CommentPrototype>;

/**
 * Canvas comment thread: `nodeId` = pin on a layer (the comment follows that layer in the UI), without `nodeId` = a free
 * pin. `x,y` is always stored in page coordinates; for a layer pin it is the pin position when the comment was made
 * (fallback when the layer is deleted or moved). `prototype` (v22) = pin on a code prototype, not together with `nodeId`. `resolvedAt` exists only when `status:'resolved'`.
 */
export const CommentThread = z
  .object({
    id: Id,
    pageId: Id,
    nodeId: Id.optional(),
    prototype: CommentPrototype.optional(),
    x: z.number().finite(),
    y: z.number().finite(),
    status: z.enum(['open', 'resolved']),
    resolvedAt: z.string().optional(),
    fixRequest: CommentFixRequest.optional(),
    messages: z.array(CommentMessage).min(1),
  })
  .strict();
export type CommentThread = z.infer<typeof CommentThread>;

// ---------------------------------------------------------------------------
// Code prototypes (v21, spec-code-prototype)
// ---------------------------------------------------------------------------

/** HTML limit of one prototype (UTF-8 bytes): one op must still fit the sync server's 1 MiB frame after JSON escaping. */
export const CODE_PROTOTYPE_HTML_MAX = 400_000;
export const CODE_PROTOTYPE_NAME_MAX = 120;
/** Number of prototypes per document. */
export const CODE_PROTOTYPES_MAX = 30;

const utf8Length = (s: string): number => {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    // A surrogate pair = 4 bytes, counted as 2 per unit.
    n += c < 0x80 ? 1 : c < 0x800 || (c >= 0xd800 && c <= 0xdfff) ? 2 : 3;
  }
  return n;
};

export const APP_URL_MAX = 2000;
/** Application address: http(s) without credentials (`user:pass@`) so a shared document carries no secrets. */
export const AppUrl = z
  .url({ protocol: /^https?$/, error: 'url must be an http(s) address' })
  .max(APP_URL_MAX)
  .regex(/^https?:\/\/[^\s/?#@\\]+(?:[/?#]\S*)?$/i, 'url must be an http(s) address without spaces or credentials');

/**
 * Live HTML page on the canvas (`html` = one self-contained document with CSS and JS), the only place for raw code in the
 * document (AD-1 exception). Not a node: it takes no part in resolve, board render, codegen, or check. `sourceId` = the board
 * it came from (may dangle when the board is deleted). `x,y` are page coordinates on `pageId`. `url` (v23) replaces `html`:
 * the user's running application, shown from its address.
 */
export const CodePrototype = z
  .object({
    id: Id,
    pageId: Id,
    name: z.string().trim().min(1).max(CODE_PROTOTYPE_NAME_MAX),
    x: z.number().finite(),
    y: z.number().finite(),
    width: z.number().finite().min(120).max(10000),
    height: z.number().finite().min(120).max(10000),
    html: z
      .string()
      .min(1, 'html must not be empty')
      .refine((s) => utf8Length(s) <= CODE_PROTOTYPE_HTML_MAX, `html at most ${CODE_PROTOTYPE_HTML_MAX} bytes`)
      .optional(),
    url: AppUrl.optional(),
    sourceId: Id.optional(),
  })
  .strict()
  .refine((p) => (p.html === undefined) !== (p.url === undefined), 'a prototype has html OR url (exactly one)');
export type CodePrototype = z.infer<typeof CodePrototype>;

// ---------------------------------------------------------------------------
// Document icons (v25, spec-custom-icons)
// ---------------------------------------------------------------------------

export const CUSTOM_ICONS_MAX = 500;
export const CUSTOM_ICON_NAME_MAX = 64;
export const CUSTOM_ICON_PATHS_MAX = 200;
/** Total length of the `d` of all paths of one icon. */
export const CUSTOM_ICON_DATA_MAX = 64 * 1024;

export const CustomIconName = z.string().max(CUSTOM_ICON_NAME_MAX).regex(ICON_NAME_PATTERN, 'icon name: lowercase letters/digits/hyphens/underscores, e.g. "logo-coffee"');

/** `currentColor` = follows the icon node's `color`; hex = fixed color (multicolor icons). */
const IconPaint = z.union([z.literal('currentColor'), HexColor]);

/** One icon shape: typed geometry and paint (AD-1: raw SVG is never stored). No fill and no stroke = invisible. */
export const CustomIconPath = z
  .object({
    d: z.string().min(1).regex(/^[MmLlHhVvCcSsQqTtAaZz0-9eE+\-.,\s]+$/, 'd must be SVG path data'),
    fill: IconPaint.optional(),
    stroke: IconPaint.optional(),
    /** Icon grid units (viewBox). */
    strokeWidth: Positive.optional(),
    fillRule: z.enum(FILL_RULES).optional(),
    strokeLinecap: z.enum(STROKE_LINECAPS).optional(),
    strokeLinejoin: z.enum(STROKE_LINEJOINS).optional(),
    strokeMiterlimit: z.number().finite().min(1).max(STROKE_MITERLIMIT_MAX).optional(),
    strokeDasharray: z.array(Size).min(1).max(STROKE_DASH_MAX).optional(),
    strokeDashoffset: z.number().finite().optional(),
    fillOpacity: Unit.optional(),
    strokeOpacity: Unit.optional(),
    opacity: Unit.optional(),
  })
  .strict();
export type CustomIconPath = z.infer<typeof CustomIconPath>;

/** Document-owned icon. `color` = original color of a one-color icon, used while the icon node has no `color`. */
export const CustomIcon = z
  .object({
    viewBox: z.tuple([Px, Px, Positive, Positive]),
    paths: z.array(CustomIconPath).min(1).max(CUSTOM_ICON_PATHS_MAX),
    color: HexColor.optional(),
  })
  .strict()
  .refine((i) => i.paths.reduce((n, p) => n + p.d.length, 0) <= CUSTOM_ICON_DATA_MAX, `icon path data at most ${CUSTOM_ICON_DATA_MAX} characters`);
export type CustomIcon = z.infer<typeof CustomIcon>;
export const CustomIcons = z.record(CustomIconName, CustomIcon).refine((r) => Object.keys(r).length <= CUSTOM_ICONS_MAX, `at most ${CUSTOM_ICONS_MAX} icons per document`);

// ---------------------------------------------------------------------------
// Document fonts (v26, spec-import-exact)
// ---------------------------------------------------------------------------

export const DOCUMENT_FONTS_MAX = 64;
export const DOCUMENT_FONT_FACES_MAX = 128;
export const DOCUMENT_FONT_NAME_MAX = 120;
export const FONT_FORMATS = ['woff2', 'woff', 'truetype', 'opentype'] as const;
const MetricOverride = z.number().finite().min(0).max(10);

/** One document font file: bytes in the asset store (`assetId` = sha256). `weight` tuple = variable font range. */
export const DocumentFontFace = z
  .object({
    assetId: z.string().regex(ASSET_ID_PATTERN, 'assetId: 64-character sha256 hex hash'),
    format: z.enum(FONT_FORMATS),
    weight: z.union([Weight, z.tuple([Weight, Weight])]),
    style: z.enum(['normal', 'italic']),
    unicodeRange: z.string().max(8000).regex(/^U\+[0-9A-Fa-f?]+(?:-[0-9A-Fa-f]+)?(?:,\s*U\+[0-9A-Fa-f?]+(?:-[0-9A-Fa-f]+)?)*$/i, 'unicodeRange must be a U+… list').optional(),
    /** @font-face metric overrides as a fraction (1 = 100%). */
    ascentOverride: MetricOverride.optional(),
    descentOverride: MetricOverride.optional(),
    lineGapOverride: MetricOverride.optional(),
    sizeAdjust: MetricOverride.optional(),
  })
  .strict();
export type DocumentFontFace = z.infer<typeof DocumentFontFace>;

/**
 * Document-owned font families; they win over registered fonts with the same name. `license: 'check'` = permission to use
 * is not confirmed (paid site font or no license information), `'open'` = the file states an open license.
 */
export const DocumentFont = z
  .object({
    faces: z.array(DocumentFontFace).min(1).max(DOCUMENT_FONT_FACES_MAX),
    license: z.enum(['open', 'check']),
    licenseNote: z.string().max(300).optional(),
    /** Host the font came from, e.g. `example.com`. */
    source: z.string().max(253).optional(),
  })
  .strict();
export type DocumentFont = z.infer<typeof DocumentFont>;
export const DocumentFonts = z
  .record(z.string().trim().min(1).max(DOCUMENT_FONT_NAME_MAX).regex(/^[^"\\<>{};\x00-\x1f\x7f\u2028\u2029]+$/, 'font name must not contain " \\ < > { } ; or line breaks'), DocumentFont)
  .refine((r) => Object.keys(r).length <= DOCUMENT_FONTS_MAX, `at most ${DOCUMENT_FONTS_MAX} font families per document`);
export type DocumentFonts = z.infer<typeof DocumentFonts>;

const documentShape = {
  schemaVersion: z.literal(SCHEMA_VERSION),
  id: Id,
  rev: z.number().int().nonnegative(),
  /** Map of dotted names → typed tokens. Optional: a tracer document without tokens is still valid. */
  tokens: Tokens.optional(),
  /** Declared theme modes (AD-11); the first element is the default. */
  tokenModes: TokenModes.optional(),
  /** Canvas comment threads (v10); optional: a document without comments is still valid. */
  comments: z.array(CommentThread).optional(),
  /** Prototype flows (v13); a deleted `startBoardId` board is not cleaned up (Present falls back to the first board). */
  flows: z.array(Flow).optional(),
  /** Shared document-level keyframes table (v17); nodes refer to it with `keyframesRef`. */
  keyframes: KeyframesTable.optional(),
  /** Code prototypes on the canvas (v21); optional. */
  codePrototypes: z.array(CodePrototype).max(CODE_PROTOTYPES_MAX).optional(),
  /** Document-owned icons (v25), used by icon nodes with `lib: 'custom'`. */
  icons: CustomIcons.optional(),
  /** Document-owned fonts (v26), key = family name. */
  fonts: DocumentFonts.optional(),
};

export const LakarDocument = z
  .object({ ...documentShape, pages: z.array(Page).min(1) })
  .strict()
  .superRefine((d, ctx) => {
    for (const i of tokenModeIssues(d)) ctx.addIssue({ code: 'custom', path: i.path, message: i.message });
    for (const i of componentIssues(d)) ctx.addIssue({ code: 'custom', path: i.path, message: i.message });
    for (const i of breakpointIssues(d)) ctx.addIssue({ code: 'custom', path: i.path, message: i.message });
  });
export type LakarDocument = z.infer<typeof LakarDocument>;
export type ExpandedDocument = Omit<LakarDocument, 'pages'> & { pages: ExpandedPage[] };

const expandedLeaves = [
  z.object({ ...textShape, id: Address }).strict().superRefine(xyOnlyWhenAbsolute).superRefine(runsWithinContent),
  z.object({ ...rectShape, id: Address }).strict().superRefine(xyOnlyWhenAbsolute),
  z.object({ ...ellipseShape, id: Address }).strict().superRefine(xyOnlyWhenAbsolute),
  z.object({ ...pathShape, id: Address }).strict().superRefine(xyOnlyWhenAbsolute),
  z.object({ ...iconShape, id: Address }).strict().superRefine(xyOnlyWhenAbsolute),
];
const expanded = nodeBranch(Address, expandedLeaves, false);

/**
 * Shallow schema of an expanded node per type (no `children`, id = address). Expansion uses it to test bind/override
 * values per node: a value that would make the node invalid is ignored and reported (AD-12).
 */
export const EXPANDED_NODE_SHALLOW: Readonly<Record<string, z.ZodType>> = Object.freeze({
  frame: z.object({ ...frameShape, id: Address }).strict().superRefine(xyOnlyWhenAbsolute),
  text: expandedLeaves[0]!,
  rect: expandedLeaves[1]!,
  ellipse: expandedLeaves[2]!,
  path: expandedLeaves[3]!,
  icon: expandedLeaves[4]!,
});

/** Keys that belong to the instance node itself; other keys in `update(instanceId, …)` become root overrides. */
export const INSTANCE_KEYS: readonly string[] = Object.freeze([...Object.keys(instanceShape), 'slots']);

/**
 * Expanded document (result of `expandInstances`): same as `LakarDocument`, but node ids may be composite
 * addresses and there is no `instance` type. Component validation (cycles, masters) already ran on the stored document.
 */
export const ExpandedLakarDocument = z
  .object({ ...documentShape, pages: z.array(expanded.page).min(1) })
  .strict()
  .superRefine((d, ctx) => {
    for (const i of tokenModeIssues(d)) ctx.addIssue({ code: 'custom', path: i.path, message: i.message });
  }) as unknown as z.ZodType<ExpandedDocument>;

export type TokenModeIssue = { path: (string | number)[]; message: string };

/**
 * Mode consistency (AD-11): token `modes` keys and board `themeMode` must be in `tokenModes`; without
 * `tokenModes` both are forbidden. Used by `LakarDocument` and `resolveTokens`.
 */
export function tokenModeIssues(doc: {
  tokens?: Readonly<Record<string, { modes?: Readonly<Record<string, unknown>> | undefined }>> | undefined;
  tokenModes?: readonly string[] | undefined;
  pages: readonly { children: readonly { type?: string; themeMode?: string | undefined }[] }[];
}): TokenModeIssue[] {
  const out: TokenModeIssue[] = [];
  const declared = doc.tokenModes;
  const known = new Set(declared ?? []);
  const why = (m: string) =>
    declared ? `mode ${JSON.stringify(m)} is not in tokenModes [${declared.join(', ')}]` : `mode ${JSON.stringify(m)} is used but the document has no tokenModes`;
  for (const [name, def] of Object.entries(doc.tokens ?? {})) {
    for (const m of Object.keys(def.modes ?? {})) if (!known.has(m)) out.push({ path: ['tokens', name, 'modes', m], message: why(m) });
  }
  doc.pages.forEach((p, pi) =>
    p.children.forEach((b, bi) => {
      if (b.themeMode !== undefined && !known.has(b.themeMode)) out.push({ path: ['pages', pi, 'children', bi, 'themeMode'], message: why(b.themeMode) });
    }),
  );
  return out;
}

/**
 * Board `boardId` on any page (generic: stored or resolved documents), or undefined.
 * Render has its own copy (the render dist is loaded into Chromium without a bundler).
 */
export function findBoard<B extends { id: string; type: string }>(doc: { pages: readonly { children: readonly B[] }[] }, boardId: string): Extract<B, { type: 'board' }> | undefined {
  for (const p of doc.pages) for (const b of p.children) if (b.id === boardId && b.type === 'board') return b as Extract<B, { type: 'board' }>;
  return undefined;
}

/** Page child `rootId` (board or free node, v20) with its page, or undefined. */
export function findRoot<R extends { id: string }>(doc: { pages: readonly { id: string; children: readonly R[] }[] }, rootId: string): { root: R; pageId: string } | undefined {
  for (const p of doc.pages) for (const r of p.children) if (r.id === rootId) return { root: r, pageId: p.id };
  return undefined;
}

export type HistoryEntry = {
  rev: number;
  sessionId: string;
  description: string;
  opsSummary: string;
  at: string;
  /** Client of the writing session (optional; old entries and app entries do not have this field). */
  client?: string;
  /** Agent harness of the writing session (`x-lakar-agent`, e.g. `claude-code`; optional, since spec-agent-identity-history). */
  agent?: string;
};

/** `path` = list of names from the board to the node (names may contain " / "); for reading only, op addresses stay `id`. */
export type CreatedEntry = { id: string; name: string; path: string[] };

// ---------------------------------------------------------------------------
// Mapping zod issues â†’ LakarError SCHEMA_INVALID
// ---------------------------------------------------------------------------

type Issue = z.core.$ZodIssue;

function* walkIssues(issues: readonly Issue[]): Generator<Issue> {
  for (const i of issues) {
    yield i;
    if (i.code === 'invalid_union') for (const branch of i.errors) yield* walkIssues(branch);
  }
}

function describe(i: Issue): string {
  const path = i.path.join('.') || '(root)';
  if (i.code === 'invalid_union' && i.errors.length > 0) {
    const nested = [...new Set(i.errors.flat().map((e) => e.message))];
    return `${path}: ${nested.join(' | ')}`;
  }
  return `${path}: ${i.message}`;
}

/** Summarizes zod issues into one line + hint (core/daemon use it for SCHEMA_INVALID). Hint priority: x/y, constraints, color, catalog. */
export function zodToLakarError(err: z.ZodError, context: string): LakarError {
  const all = [...walkIssues(err.issues)];
  // x/y on a flow node is detected through the XY_HINT refinement on every child type (boards have x/y in their shape).
  const xyIssue = all.some((i) => i.message === XY_HINT);
  // constraints on a flow node are detected through the CONSTRAINTS_HINT refinement in the same way.
  const constraintsIssue = all.some((i) => i.message === CONSTRAINTS_HINT);
  // text runs that are out of range or out of order are detected through the RUNS_HINT refinement.
  const runsIssue = all.some((i) => i.message === RUNS_HINT);
  const colorIssue = all.some((i) => i.message === COLOR_MESSAGE);
  // Only the node discriminator (not e.g. Fill, which is also a discriminatedUnion on `type`).
  const catalogIssue = all.some(
    (i) =>
      i.code === 'invalid_union' &&
      i.errors.length === 0 &&
      i.path.at(-1) === 'type' &&
      ((i as { options?: unknown[] }).options ?? []).includes('rect'),
  );
  const hint = xyIssue
    ? XY_HINT
    : constraintsIssue
      ? CONSTRAINTS_HINT
      : runsIssue
        ? RUNS_HINT
        : colorIssue
          ? COLOR_HINT
          : catalogIssue
            ? CATALOG_HINT
            : `check the node properties against the Lakar v1 schema (${NODE_TYPES.join('/')})`;
  return new LakarError('SCHEMA_INVALID', `${context}: ${err.issues.map(describe).join('; ')}`, { hint });
}
