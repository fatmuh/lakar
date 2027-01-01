// Pure model of the inspector Animation section (spec-animation-inspector): transforms a node's `animations` list and
// typed v17 keyframes into DocOps. No React/DOM; a future timeline can use the same builders.
import {
  ANIMATION_PRESETS,
  KEYFRAME_NAME_PATTERN,
  KEYFRAME_STEPS_MAX,
  LAYER_ANIMATIONS_MAX,
  KeyframesDef,
  findKeyframeUses,
  type AnimationEasing,
  type AnimationPresetId,
  type DocOp,
  type KeyframeProps,
  type KeyframeStep,
  type KeyframesDef as KeyframesDefType,
  type LakarDocument,
  type LayerAnimation,
} from '@lakar/schema';
import type { DesignTarget } from './designModel.js';
import { sameValue } from './designValues.js';

export type KeyframesTable = Record<string, KeyframesDefType>;
export type Mixed<T> = { mixed: true } | { mixed: false; value: T | undefined };

/** Stored animation list of one target (the document is already schema validated). */
export const animationsOf = (target: DesignTarget): LayerAnimation[] => (Array.isArray(target.stored.animations) ? (target.stored.animations as LayerAnimation[]) : []);

/** Target lists differ from each other (mixed-selection note; edits are still per row position). */
export const animationListsDiffer = (targets: readonly DesignTarget[]): boolean => {
  const first = targets[0];
  return !!first && targets.slice(1).some((t) => !sameValue(animationsOf(t), animationsOf(first)));
};


/** Effective duration for the summary: explicit → preset → compiler default 600ms. */
export const effectiveDurationMs = (a: LayerAnimation): number => a.durationMs ?? (a.presetId ? ANIMATION_PRESETS[a.presetId].durationMs : 600);

export const animationCountMax = (targets: readonly DesignTarget[]): number => targets.reduce((n, t) => Math.max(n, animationsOf(t).length), 0);

/** Combined value of one field across the row entries that exist. */
export function across<T>(entries: readonly (LayerAnimation | undefined)[], pick: (a: LayerAnimation) => T | undefined): Mixed<T> {
  const present = entries.filter((a): a is LayerAnimation => !!a);
  const first = present[0];
  if (!first) return { mixed: false, value: undefined };
  const value = pick(first);
  return present.some((a) => !sameValue(pick(a), value)) ? { mixed: true } : { mixed: false, value };
}

/** Row `index` entry per target; undefined = the target has no such row. */
export const rowEntries = (targets: readonly DesignTarget[], index: number): (LayerAnimation | undefined)[] => targets.map((t) => animationsOf(t)[index]);

export type AnimationSource = { kind: 'preset'; id: AnimationPresetId } | { kind: 'custom'; name: string };
export const animationSource = (a: LayerAnimation): AnimationSource => (a.presetId ? { kind: 'preset', id: a.presetId } : { kind: 'custom', name: a.keyframesRef ?? '' });
export const sourceKey = (a: LayerAnimation): string => {
  const s = animationSource(a);
  return s.kind === 'preset' ? `preset:${s.id}` : `custom:${s.name}`;
};
export const sourceLabel = (a: LayerAnimation, keyframes: KeyframesTable): string => {
  const s = animationSource(a);
  if (s.kind === 'preset') return ANIMATION_PRESETS[s.id].label;
  return Object.hasOwn(keyframes, s.name) ? s.name : `${s.name} (missing)`;
};

type MutateList = (list: LayerAnimation[], target: DesignTarget) => LayerAnimation[] | undefined;

/** Update ops for all targets; an empty array is written as null (core's canonical delete form). */
function animationListOps(targets: readonly DesignTarget[], mutate: MutateList): DocOp[] {
  const ops: DocOp[] = [];
  for (const t of targets) {
    const cur = animationsOf(t);
    const next = mutate([...cur], t);
    if (!next || sameValue(cur, next)) continue;
    ops.push({ op: 'update', id: t.id, patch: { animations: next.length ? next : null } });
  }
  return ops;
}

export const addAnimationOps = (targets: readonly DesignTarget[], entry: LayerAnimation): DocOp[] =>
  animationListOps(targets, (list) => (list.length >= LAYER_ANIMATIONS_MAX ? undefined : [...list, { ...entry }]));

export const removeAnimationOps = (targets: readonly DesignTarget[], index: number): DocOp[] =>
  animationListOps(targets, (list) => (index < 0 || index >= list.length ? undefined : list.filter((_, i) => i !== index)));

export const moveAnimationOps = (targets: readonly DesignTarget[], index: number, delta: -1 | 1): DocOp[] =>
  animationListOps(targets, (list) => {
    const to = index + delta;
    if (index < 0 || index >= list.length || to < 0 || to >= list.length) return undefined;
    const next = [...list];
    const [item] = next.splice(index, 1);
    if (!item) return undefined;
    next.splice(to, 0, item);
    return next;
  });

/** Patch one entry; keys present in `patch` with value undefined are removed from the resulting entry. */
export const patchAnimationOps = (targets: readonly DesignTarget[], index: number, patch: Partial<LayerAnimation>): DocOp[] =>
  animationListOps(targets, (list) => {
    const cur = list[index];
    if (!cur) return undefined;
    const next: LayerAnimation = { ...cur };
    const record = next as unknown as Record<string, unknown>;
    for (const [key, value] of Object.entries(patch) as [keyof LayerAnimation, unknown][]) {
      if (value === undefined) delete record[String(key)];
      else record[String(key)] = value;
    }
    if (sameValue(cur, next)) return undefined;
    const out = [...list];
    out[index] = next;
    return out;
  });

/** Change the animation source; an old reference of a different kind is dropped in the same entry. */
export const setAnimationSourceOps = (targets: readonly DesignTarget[], index: number, source: AnimationSource): DocOp[] =>
  patchAnimationOps(targets, index, source.kind === 'preset' ? { presetId: source.id, keyframesRef: undefined } : { keyframesRef: source.name, presetId: undefined });

// ---------------------------------------------------------------------------
// Keyframes typed
// ---------------------------------------------------------------------------

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

export const keyframesOf = (doc: LakarDocument): KeyframesTable => (doc.keyframes ?? {}) as KeyframesTable;

export const DEFAULT_KEYFRAMES: KeyframesDefType = {
  steps: [
    { offset: 0, props: { opacity: 0 } },
    { offset: 1, props: { opacity: 1 } },
  ],
};

/** Valid base slug name; fallback `custom`. */
export function keyframeBase(input: string): string {
  const slug = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return slug || 'custom';
}

/** Unique name of at most 64 characters: `base`, `base-2`, … */
export function uniqueKeyframeName(table: KeyframesTable, baseInput = 'custom'): string {
  const base = keyframeBase(baseInput).slice(0, 58).replace(/-+$/g, '') || 'custom';
  if (!Object.hasOwn(table, base)) return base;
  for (let n = 2; ; n++) {
    const suffix = `-${n}`;
    const name = `${base.slice(0, 64 - suffix.length).replace(/-+$/g, '')}${suffix}`;
    if (!Object.hasOwn(table, name)) return name;
  }
}

export const validKeyframeName = (name: string): boolean => KEYFRAME_NAME_PATTERN.test(name);

/** Copy of immutable preset steps as a starting point for custom keyframes. */
export function presetKeyframes(presetId: AnimationPresetId): KeyframesDefType {
  return { steps: ANIMATION_PRESETS[presetId].steps.map((s) => ({ offset: s.offset, props: clone(s.props), ...(s.easing !== undefined ? { easing: clone(s.easing) } : {}) })) };
}

/** Validate a definition with English UI messages; zod remains the final check. */
export function validateKeyframes(def: unknown): string | undefined {
  if (typeof def !== 'object' || def === null || !Array.isArray((def as { steps?: unknown }).steps)) return 'Keyframes need a steps list.';
  const steps = (def as { steps: unknown[] }).steps;
  if (!steps.length) return 'Keyframes need at least one step.';
  if (steps.length > KEYFRAME_STEPS_MAX) return `Keyframes can have at most ${KEYFRAME_STEPS_MAX} steps.`;
  let previous = -1;
  for (const [i, raw] of steps.entries()) {
    const step = raw as KeyframeStep;
    if (typeof step?.offset !== 'number' || !Number.isFinite(step.offset) || step.offset < 0 || step.offset > 1) return `Step ${i + 1}: offset must be between 0% and 100%.`;
    if (step.offset <= previous) return `Step ${i + 1}: offsets must increase.`;
    previous = step.offset;
    const props = step.props as KeyframeProps | undefined;
    if (!props || Object.keys(props).length === 0) return `Step ${i + 1}: add at least one animated property.`;
    if (props.opacity !== undefined && (typeof props.opacity !== 'number' || props.opacity < 0 || props.opacity > 1)) return `Step ${i + 1}: opacity must be between 0% and 100%.`;
    if (props.translate !== undefined && (!Array.isArray(props.translate) || props.translate.length !== 2 || props.translate.some((n) => typeof n !== 'number' || !Number.isFinite(n)))) return `Step ${i + 1}: translate X and Y must be numbers.`;
    if (props.scale !== undefined) {
      const values = Array.isArray(props.scale) ? props.scale : [props.scale];
      if (values.some((n) => typeof n !== 'number' || !Number.isFinite(n))) return `Step ${i + 1}: scale values must be numbers.`;
    }
    if (typeof props.rotate === 'object' && props.rotate !== null) {
      const r = props.rotate;
      if (![r.x, r.y, r.z, r.angle].every((n) => typeof n === 'number' && Number.isFinite(n))) return `Step ${i + 1}: rotate axis and angle must be numbers.`;
      if (r.x === 0 && r.y === 0 && r.z === 0) return `Step ${i + 1}: rotate axis cannot be zero.`;
    } else if (props.rotate !== undefined && (typeof props.rotate !== 'number' || !Number.isFinite(props.rotate))) return `Step ${i + 1}: rotate angle must be a number.`;
  }
  return KeyframesDef.safeParse(def).success ? undefined : 'Invalid keyframes definition.';
}

/** Add a step in the largest offset gap; properties are copied from the previous step so motion stays continuous. */
export function addKeyframeStep(def: KeyframesDefType): KeyframesDefType {
  if (def.steps.length >= KEYFRAME_STEPS_MAX) return clone(def);
  const steps = clone(def.steps);
  const offsets = steps.map((s) => s.offset);
  let gap = -1;
  let at = 1;
  let insert = steps.length;
  const consider = (a: number, b: number, index: number) => {
    if (b - a > gap) {
      gap = b - a;
      at = (a + b) / 2;
      insert = index;
    }
  };
  if (!offsets.includes(0)) consider(0, offsets[0] ?? 1, 0);
  for (let i = 0; i < offsets.length - 1; i++) consider(offsets[i]!, offsets[i + 1]!, i + 1);
  if (!offsets.includes(1)) consider(offsets[offsets.length - 1] ?? 0, 1, steps.length);
  if (gap <= 0) return clone(def);
  const near = steps[Math.max(0, insert - 1)] ?? steps[0];
  steps.splice(insert, 0, { offset: at, props: clone(near?.props ?? { opacity: 1 }) });
  return { steps };
}

export const removeKeyframeStep = (def: KeyframesDefType, index: number): KeyframesDefType => ({ steps: def.steps.filter((_, i) => i !== index).map((s) => clone(s)) });
export const setKeyframeStep = (def: KeyframesDefType, index: number, step: KeyframeStep): KeyframesDefType => {
  const steps = clone(def.steps);
  steps[index] = clone(step);
  return { steps };
};

export type KeyframeUsage = { nodeId: string; nodeName: string; count: number };

/** Keyframes usage per node (unique per node) for the delete preflight in the UI. */
export function keyframeUsages(doc: LakarDocument, name: string): KeyframeUsage[] {
  const names = new Map<string, string>();
  const walk = (node: unknown) => {
    if (typeof node !== 'object' || node === null) return;
    const n = node as { id?: unknown; name?: unknown; children?: unknown };
    if (typeof n.id === 'string' && typeof n.name === 'string') names.set(n.id, n.name);
    if (Array.isArray(n.children)) for (const child of n.children) walk(child);
  };
  for (const page of doc.pages) for (const board of page.children) walk(board);
  const counts = new Map<string, number>();
  for (const use of findKeyframeUses(doc).filter((u) => u.name === name && u.nodeId)) {
    const id = use.nodeId!;
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return [...counts].map(([nodeId, count]) => ({ nodeId, nodeName: names.get(nodeId) ?? nodeId, count }));
}

// ---------------------------------------------------------------------------
// Easing and small text values
// ---------------------------------------------------------------------------

export const NAMED_EASINGS = ['linear', 'easeIn', 'easeOut', 'easeInOut', 'easeInBack', 'easeOutBack', 'easeInOutBack'] as const;
export type NamedEasing = (typeof NAMED_EASINGS)[number];

export const isNamedEasing = (easing: AnimationEasing | undefined): easing is NamedEasing => typeof easing === 'string' && (NAMED_EASINGS as readonly string[]).includes(easing);

/** `cubic-bezier(0.4, 0, 0.2, 1)` or `0.4, 0, 0.2, 1` → typed easing; x1/x3 must be 0..1. */
export function parseCubicBezier(text: string): { cubicBezier: [number, number, number, number] } | undefined {
  const inner = text.trim().replace(/^cubic-bezier\((.*)\)$/i, '$1').trim();
  const parts = inner.split(/[\s,]+/).filter(Boolean);
  if (parts.length !== 4) return undefined;
  const nums = parts.map(Number);
  if (nums.some((n) => !Number.isFinite(n))) return undefined;
  const [x1, , x2] = nums as [number, number, number, number];
  if (x1 < 0 || x1 > 1 || x2 < 0 || x2 > 1) return undefined;
  return { cubicBezier: nums as [number, number, number, number] };
}

export const formatCubicBezier = (easing: AnimationEasing | undefined): string => (typeof easing === 'object' && easing !== null && 'cubicBezier' in easing ? easing.cubicBezier.join(', ') : '');

/** Iterations text: empty = absent/default (null), `infinite`, or a number 0.01..1000. Invalid = undefined. */
export function parseIterations(text: string): number | 'infinite' | null | undefined {
  const t = text.trim().toLowerCase();
  if (!t) return null;
  if (t === 'infinite' || t === '∞') return 'infinite';
  if (!/^(\d+\.?\d*|\.\d+)$/.test(t)) return undefined;
  const n = Number(t);
  return Number.isFinite(n) && n >= 0.01 && n <= 1000 ? n : undefined;
}
