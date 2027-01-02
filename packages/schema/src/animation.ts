// Per-layer animation (v17): typed document-level keyframes, node animation entries, immutable presets,
// and reference scanning. Pure: no IO; CSS compilation and poster evaluation are in @lakar/render.
import { z } from 'zod';
import { visitStored } from './component-issues.js';
import { LakarError } from './errors.js';

export const KEYFRAME_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;
/** v26: 512 (importing web pages brings many motions); before that 128. */
export const KEYFRAMES_MAX = 512;
export const KEYFRAME_STEPS_MAX = 100;
/** v26: 16; 8 before that. */
export const LAYER_ANIMATIONS_MAX = 16;
export const ANIMATION_TIME_MAX = 600_000;
export const ANIMATION_STEPS_MAX = 1000;
export const ANIMATION_ITERATIONS_MAX = 1000;

/** Keyframes name: stable reference and agent-facing label (slug-safe for CSS names). */
export const KeyframeName = z.string().regex(KEYFRAME_NAME_PATTERN, `keyframes name must match ${KEYFRAME_NAME_PATTERN.source}`);
export type KeyframeName = z.infer<typeof KeyframeName>;

const Finite = z.number().finite();

/** 3D rotation axis + angle (degrees). A zero vector has no rotation direction. */
export const RotateAxisAngle = z
  .object({ x: Finite, y: Finite, z: Finite, angle: Finite })
  .strict()
  .refine((r) => r.x !== 0 || r.y !== 0 || r.z !== 0, { message: 'rotate 3D: the axis vector must not be [0,0,0]' });
export type RotateAxisAngle = z.infer<typeof RotateAxisAngle>;

const NonNegative = Finite.min(0);
/** Keyframe color: hex only (keyframes are shared by all theme modes, so tokens cannot be resolved here). */
const KeyframeColor = z.string().regex(/^#[0-9A-Fa-f]{6}(?:[0-9A-Fa-f]{2})?$/, 'color must be #RRGGBB or #RRGGBBAA');
/** Number = px, `{pct}` = fraction of the box; same as `BoxLength` in nodes.ts. */
const Length = z.union([Finite, z.object({ pct: Finite }).strict()]);
const KeyframeShadow = z.object({ type: z.enum(['drop', 'inner']).optional(), x: Finite, y: Finite, blur: NonNegative, spread: Finite.optional(), color: KeyframeColor }).strict();

/** Animatable properties, all typed (no raw CSS). The v26 rows are marked below. */
export const KeyframeProps = z
  .object({
    opacity: z.number().finite().min(0).max(1).optional(),
    /** Translation in px `[x,y]` (not percent or unit strings). */
    translate: z.tuple([Finite, Finite]).optional(),
    /** Number = degrees around the z axis; object = 3D axis + degrees. */
    rotate: z.union([Finite, RotateAxisAngle]).optional(),
    /** Uniform factor or `[x,y]`; 0 and negative are allowed for mathematical flips. */
    scale: z.union([Finite, z.tuple([Finite, Finite])]).optional(),
    // --- v26 (spec-import-exact) ---
    /** Derajat `[x,y]`. */
    skew: z.tuple([Finite, Finite]).optional(),
    /** Full transform (`matrix()`/`matrix3d()`) for motion that does not decompose; composed after the node's static transform. */
    matrix: z.union([z.tuple([Finite, Finite, Finite, Finite, Finite, Finite]), z.array(Finite).length(16)]).optional(),
    /** Node filter; 1 = no change (`grayscale`: 0). */
    blur: NonNegative.optional(),
    brightness: NonNegative.optional(),
    contrast: NonNegative.optional(),
    saturate: NonNegative.optional(),
    grayscale: NonNegative.optional(),
    hueRotate: Finite.optional(),
    /** Fill color: box or shape background. */
    fill: KeyframeColor.optional(),
    /** Letter or icon color. */
    color: KeyframeColor.optional(),
    strokeColor: KeyframeColor.optional(),
    /** Replaces all of the node's `shadows`; `[]` = no shadow. */
    shadows: z.array(KeyframeShadow).max(8).optional(),
    radius: z.union([NonNegative, z.tuple([NonNegative, NonNegative, NonNegative, NonNegative])]).optional(),
    /** Size in px; affects the layout of siblings. */
    width: NonNegative.optional(),
    height: NonNegative.optional(),
    /** Edge clipping `[top, right, bottom, left]` (CSS clip-path inset). */
    clip: z.tuple([Length, Length, Length, Length]).optional(),
    /** Fraction of the font size, same as the text `letterSpacing`. */
    letterSpacing: Finite.optional(),
    /** Visible part of the path line `[start, end]` 0–1 (a line that draws itself). */
    trim: z.tuple([Finite.min(0).max(1), Finite.min(0).max(1)]).optional(),
    /** Position of the top fill layer (moving shine). */
    fillPosition: z.tuple([Length, Length]).optional(),
  })
  .strict()
  .refine((p) => Object.keys(p).length > 0, { message: 'a keyframes step must have at least one animation property' });
export type KeyframeProps = z.infer<typeof KeyframeProps>;


const CubicBezier = z
  .object({ cubicBezier: z.tuple([Finite, Finite, Finite, Finite]) })
  .strict()
  .superRefine((e, ctx) => {
    const [x1, , x2] = e.cubicBezier;
    if (x1 < 0 || x1 > 1 || x2 < 0 || x2 > 1) {
      ctx.addIssue({ code: 'custom', path: ['cubicBezier'], message: 'cubicBezier: the first and third x components must be in 0..1' });
    }
  });

const StepsEasing = z.object({ steps: z.number().int().min(1).max(ANIMATION_STEPS_MAX), position: z.enum(['start', 'end']).optional() }).strict();

/** Typed easing (not a free CSS string). */
export const AnimationEasing = z.union([
  z.enum(['linear', 'easeIn', 'easeOut', 'easeInOut', 'easeInBack', 'easeOutBack', 'easeInOutBack']),
  CubicBezier,
  StepsEasing,
]);
export type AnimationEasing = z.infer<typeof AnimationEasing>;

/** `easing` (v26) = motion from this step to the next; unset uses the animation's `easing`. */
export const KeyframeStep = z.object({ offset: z.number().finite().min(0).max(1), props: KeyframeProps, easing: AnimationEasing.optional() }).strict();
export type KeyframeStep = z.infer<typeof KeyframeStep>;

/** Shared keyframes definition. Offsets must be strictly ascending; 0/1 may be missing (CSS semantics). */
export const KeyframesDef = z
  .object({ steps: z.array(KeyframeStep).min(1).max(KEYFRAME_STEPS_MAX) })
  .strict()
  .superRefine((def, ctx) => {
    let prev = -1;
    def.steps.forEach((s, i) => {
      if (s.offset <= prev) ctx.addIssue({ code: 'custom', path: ['steps', i, 'offset'], message: 'keyframes offsets must be strictly ascending without duplicates' });
      prev = s.offset;
    });
  });
export type KeyframesDef = z.infer<typeof KeyframesDef>;

/** Document-level keyframes table; the root object makes names unique. */
export const KeyframesTable = z.record(KeyframeName, KeyframesDef).superRefine((table, ctx) => {
  if (Object.keys(table).length > KEYFRAMES_MAX) ctx.addIssue({ code: 'custom', message: `at most ${KEYFRAMES_MAX} keyframes definitions per document` });
});
export type KeyframesTable = z.infer<typeof KeyframesTable>;

export const ANIMATION_PRESET_IDS = ['fade', 'slide-up', 'slide-down', 'slide-left', 'slide-right', 'scale', 'spin', 'float', 'pulse', 'shake', 'flip3d', 'tilt3d'] as const;
export const AnimationPresetId = z.enum(ANIMATION_PRESET_IDS);
export type AnimationPresetId = z.infer<typeof AnimationPresetId>;

export const AnimationDirection = z.enum(['normal', 'reverse', 'alternate', 'alternate-reverse']);
export type AnimationDirection = z.infer<typeof AnimationDirection>;
export const AnimationFillMode = z.enum(['none', 'forwards', 'backwards', 'both']);
export type AnimationFillMode = z.infer<typeof AnimationFillMode>;
/**
 * v26: `scroll` = progress follows scrolling (`scroll`), `pointer` = progress follows the cursor (`pointer`); neither
 * uses time, so `durationMs`/`delayMs`/`iterations` are ignored.
 */
export const AnimationTrigger = z.enum(['load', 'hover', 'inView', 'prototype', 'scroll', 'pointer']);
export type AnimationTrigger = z.infer<typeof AnimationTrigger>;

/**
 * Scroll mapping (v26). `view`: `range` is a fraction of the layer's trip across the screen (0 = its top edge enters from
 * below, 1 = its bottom edge leaves at the top). `page`: `range` in px scrolled from the top of the page. `smoothMs` = catch-up lag.
 */
export const AnimationScroll = z
  .object({ source: z.enum(['view', 'page']).optional(), range: z.tuple([Finite, Finite]).optional(), smoothMs: NonNegative.max(5000).optional() })
  .strict();
export type AnimationScroll = z.infer<typeof AnimationScroll>;
/** Cursor mapping (v26): keyframes 0→1 along `axis` from the start edge to the end edge of `area`; outside the area it returns to 0.5. */
export const AnimationPointer = z.object({ axis: z.enum(['x', 'y']), area: z.enum(['self', 'board']).optional(), smoothMs: NonNegative.max(5000).optional() }).strict();
export type AnimationPointer = z.infer<typeof AnimationPointer>;
/** Distance of the ancestor that triggers hover. */
export const HOVER_UP_MAX = 32;

/**
 * One animation on a node. `perspective` = depth in px for 3D rotation (the compiler maps it without replacing
 * the static transform); other unset values follow the compiler defaults.
 */
export const LayerAnimation = z
  .object({
    keyframesRef: KeyframeName.optional(),
    presetId: AnimationPresetId.optional(),
    durationMs: z.number().int().min(1).max(ANIMATION_TIME_MAX).optional(),
    delayMs: z.number().int().min(0).max(ANIMATION_TIME_MAX).optional(),
    easing: AnimationEasing.optional(),
    iterations: z.union([z.number().finite().min(0.01).max(ANIMATION_ITERATIONS_MAX), z.literal('infinite')]).optional(),
    direction: AnimationDirection.optional(),
    fillMode: AnimationFillMode.optional(),
    trigger: AnimationTrigger.optional(),
    posterTimeMs: z.number().finite().min(0).max(ANIMATION_TIME_MAX).optional(),
    /** Perspective depth in px for 3D rotation; must be positive so the projection matrix is defined. */
    perspective: z.number().finite().positive().optional(),
    /** v26, hover: return smoothly to the original state when the cursor leaves (CSS transition), using the last keyframes step. */
    revert: z.boolean().optional(),
    /** v26, hover: the trigger is the nth ancestor (1 = parent), e.g. an icon that moves when its card is hovered. */
    hoverUp: z.number().int().min(1).max(HOVER_UP_MAX).optional(),
    /** v26: only with trigger `scroll` / `pointer`. */
    scroll: AnimationScroll.optional(),
    pointer: AnimationPointer.optional(),
    /** v26: `add` = added to other animations on the same property (cursor motion on the x + y axes). */
    composition: z.enum(['replace', 'add']).optional(),
    /** v26: pivot of rotate/scale/skew; the centre by default. */
    origin: z.tuple([Length, Length]).optional(),
  })
  .strict()
  .superRefine((a, ctx) => {
    if (a.scroll && a.trigger !== 'scroll') ctx.addIssue({ code: 'custom', path: ['scroll'], message: 'scroll is only for the "scroll" trigger' });
    if (a.pointer && a.trigger !== 'pointer') ctx.addIssue({ code: 'custom', path: ['pointer'], message: 'pointer is only for the "pointer" trigger' });
    if (a.trigger === 'pointer' && !a.pointer) ctx.addIssue({ code: 'custom', path: ['pointer'], message: 'trigger "pointer" butuh pointer {axis}' });
    if ((a.revert !== undefined || a.hoverUp !== undefined) && a.trigger !== 'hover') ctx.addIssue({ code: 'custom', message: 'revert and hoverUp are only for the "hover" trigger' });
    const refs = Number(a.keyframesRef !== undefined) + Number(a.presetId !== undefined);
    if (refs !== 1) ctx.addIssue({ code: 'custom', message: 'an animation must use exactly one of keyframesRef or presetId' });
  });
export type LayerAnimation = z.infer<typeof LayerAnimation>;

/** Animation list of one node (deterministic v1 maximum). */
export const LayerAnimations = z.array(LayerAnimation).max(LAYER_ANIMATIONS_MAX);
export type LayerAnimations = z.infer<typeof LayerAnimations>;

/** Immutable preset definition: the document stores the id, not a copy of the steps. */
export type AnimationPreset = {
  id: AnimationPresetId;
  label: string;
  durationMs: number;
  easing: AnimationEasing;
  iterations: number | 'infinite';
  direction: AnimationDirection;
  fillMode: AnimationFillMode;
  trigger: AnimationTrigger;
  perspective?: number;
  steps: readonly KeyframeStep[];
};

const axisY = (angle: number) => ({ x: 0, y: 1, z: 0, angle });
const tiltAxis = (angle: number) => ({ x: 0.7, y: -0.7, z: 0, angle });

/** Built-in v17 presets. The meaning of a released value must not change; big changes use a new id. */
export const ANIMATION_PRESETS: Readonly<Record<AnimationPresetId, AnimationPreset>> = Object.freeze({
  fade: {
    id: 'fade',
    label: 'Fade',
    durationMs: 500,
    easing: 'easeOut',
    iterations: 1,
    direction: 'normal',
    fillMode: 'both',
    trigger: 'load',
    steps: [
      { offset: 0, props: { opacity: 0 } },
      { offset: 1, props: { opacity: 1 } },
    ],
  },
  'slide-up': {
    id: 'slide-up',
    label: 'Slide up',
    durationMs: 600,
    easing: 'easeOut',
    iterations: 1,
    direction: 'normal',
    fillMode: 'both',
    trigger: 'load',
    steps: [
      { offset: 0, props: { opacity: 0, translate: [0, 24] } },
      { offset: 1, props: { opacity: 1, translate: [0, 0] } },
    ],
  },
  'slide-down': {
    id: 'slide-down',
    label: 'Slide down',
    durationMs: 600,
    easing: 'easeOut',
    iterations: 1,
    direction: 'normal',
    fillMode: 'both',
    trigger: 'load',
    steps: [
      { offset: 0, props: { opacity: 0, translate: [0, -24] } },
      { offset: 1, props: { opacity: 1, translate: [0, 0] } },
    ],
  },
  'slide-left': {
    id: 'slide-left',
    label: 'Slide left',
    durationMs: 600,
    easing: 'easeOut',
    iterations: 1,
    direction: 'normal',
    fillMode: 'both',
    trigger: 'load',
    steps: [
      { offset: 0, props: { opacity: 0, translate: [24, 0] } },
      { offset: 1, props: { opacity: 1, translate: [0, 0] } },
    ],
  },
  'slide-right': {
    id: 'slide-right',
    label: 'Slide right',
    durationMs: 600,
    easing: 'easeOut',
    iterations: 1,
    direction: 'normal',
    fillMode: 'both',
    trigger: 'load',
    steps: [
      { offset: 0, props: { opacity: 0, translate: [-24, 0] } },
      { offset: 1, props: { opacity: 1, translate: [0, 0] } },
    ],
  },
  scale: {
    id: 'scale',
    label: 'Scale',
    durationMs: 600,
    easing: 'easeOutBack',
    iterations: 1,
    direction: 'normal',
    fillMode: 'both',
    trigger: 'load',
    steps: [
      { offset: 0, props: { opacity: 0, scale: 0.82 } },
      { offset: 1, props: { opacity: 1, scale: 1 } },
    ],
  },
  spin: {
    id: 'spin',
    label: 'Spin',
    durationMs: 1200,
    easing: 'linear',
    iterations: 'infinite',
    direction: 'normal',
    fillMode: 'both',
    trigger: 'load',
    steps: [
      { offset: 0, props: { rotate: 0 } },
      { offset: 1, props: { rotate: 360 } },
    ],
  },
  float: {
    id: 'float',
    label: 'Float',
    durationMs: 3000,
    easing: 'easeInOut',
    iterations: 'infinite',
    direction: 'normal',
    fillMode: 'both',
    trigger: 'load',
    steps: [
      { offset: 0, props: { translate: [0, 0] } },
      { offset: 0.5, props: { translate: [0, -8] } },
      { offset: 1, props: { translate: [0, 0] } },
    ],
  },
  pulse: {
    id: 'pulse',
    label: 'Pulse',
    durationMs: 1600,
    easing: 'easeInOut',
    iterations: 'infinite',
    direction: 'normal',
    fillMode: 'both',
    trigger: 'load',
    steps: [
      { offset: 0, props: { scale: 1 } },
      { offset: 0.5, props: { scale: 1.06 } },
      { offset: 1, props: { scale: 1 } },
    ],
  },
  shake: {
    id: 'shake',
    label: 'Shake',
    durationMs: 500,
    easing: 'easeInOut',
    iterations: 1,
    direction: 'normal',
    fillMode: 'both',
    trigger: 'load',
    steps: [
      { offset: 0, props: { translate: [0, 0] } },
      { offset: 0.1, props: { translate: [-8, 0] } },
      { offset: 0.2, props: { translate: [8, 0] } },
      { offset: 0.3, props: { translate: [-6, 0] } },
      { offset: 0.4, props: { translate: [6, 0] } },
      { offset: 0.5, props: { translate: [-4, 0] } },
      { offset: 0.6, props: { translate: [4, 0] } },
      { offset: 0.7, props: { translate: [-2, 0] } },
      { offset: 0.8, props: { translate: [2, 0] } },
      { offset: 1, props: { translate: [0, 0] } },
    ],
  },
  flip3d: {
    id: 'flip3d',
    label: 'Flip 3D',
    durationMs: 900,
    easing: 'easeInOut',
    iterations: 1,
    direction: 'normal',
    fillMode: 'both',
    trigger: 'load',
    perspective: 800,
    steps: [
      { offset: 0, props: { opacity: 0, rotate: axisY(90) } },
      { offset: 1, props: { opacity: 1, rotate: axisY(0) } },
    ],
  },
  tilt3d: {
    id: 'tilt3d',
    label: 'Tilt 3D',
    durationMs: 4000,
    easing: 'easeInOut',
    iterations: 'infinite',
    direction: 'normal',
    fillMode: 'both',
    trigger: 'load',
    perspective: 800,
    steps: [
      { offset: 0, props: { rotate: tiltAxis(0) } },
      { offset: 0.25, props: { rotate: tiltAxis(8) } },
      { offset: 0.5, props: { rotate: tiltAxis(0) } },
      { offset: 0.75, props: { rotate: tiltAxis(-8) } },
      { offset: 1, props: { rotate: tiltAxis(0) } },
    ],
  },
});

export type KeyframeUse = { name: string; path: (string | number)[]; nodeId?: string };

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** All `keyframesRef` references in one `animations` value (tolerant of raw input). */
function scanAnimations(value: unknown, path: (string | number)[], nodeId: string | undefined, out: KeyframeUse[]): void {
  if (!Array.isArray(value)) return;
  value.forEach((a, i) => {
    if (isObj(a) && typeof a.keyframesRef === 'string') out.push({ name: a.keyframesRef, path: [...path, i, 'keyframesRef'], ...(nodeId ? { nodeId } : {}) });
  });
}

/** All custom keyframes references in stored nodes/boards/slots/instance overrides (document order). */
export function findKeyframeUses(doc: unknown): KeyframeUse[] {
  const out: KeyframeUse[] = [];
  const scanNode = (node: Obj, path: (string | number)[]) => {
    const id = typeof node.id === 'string' ? node.id : undefined;
    scanAnimations(node.animations, [...path, 'animations'], id, out);
    if (isObj(node.overrides)) {
      for (const [key, patch] of Object.entries(node.overrides)) {
        if (isObj(patch)) scanAnimations(patch.animations, [...path, 'overrides', key, 'animations'], id, out);
      }
    }
  };
  if (isObj(doc) && Array.isArray(doc.pages)) {
    doc.pages.forEach((p, pi) => {
      if (!isObj(p) || !Array.isArray(p.children)) return;
      p.children.forEach((b, bi) => {
        if (isObj(b)) scanNode(b, ['pages', pi, 'children', bi]);
      });
    });
  }
  visitStored(doc, ({ node, path }) => scanNode(node, path));
  return out;
}

/** Validates keyframes references before expansion/resolution; a missing name → KEYFRAME_UNKNOWN. */
export function assertKeyframesKnown(doc: unknown): void {
  const table = isObj(doc) && isObj(doc.keyframes) ? doc.keyframes : {};
  const unknown = [...new Set(findKeyframeUses(doc).filter((u) => !Object.hasOwn(table, u.name)).map((u) => u.name))];
  if (!unknown.length) return;
  throw new LakarError('KEYFRAME_UNKNOWN', `unknown keyframes: ${unknown.join(', ')}`, {
    hint: 'define those keyframes with setKeyframes, or remove/replace keyframesRef in the node animations',
  });
}

/**
 * Replaces every `keyframesRef` property with value `from` inside the JSON (in place). Returns the number of references
 * rewritten; used by atomic rename and cross-document paste.
 */
export function renameKeyframeRefs(value: unknown, from: string, to: string): number {
  if (Array.isArray(value)) return value.reduce<number>((n, v) => n + renameKeyframeRefs(v, from, to), 0);
  if (!isObj(value)) return 0;
  let n = 0;
  for (const [k, v] of Object.entries(value)) {
    if (k === 'keyframesRef' && v === from) {
      value[k] = to;
      n++;
    } else n += renameKeyframeRefs(v, from, to);
  }
  return n;
}
