// Body and op builders of the v17 animation routes. Pure: input shape is validated here, document validation stays in core.
import { LakarError, AnimationDirection, AnimationEasing, AnimationFillMode, AnimationPointer, AnimationPresetId, AnimationScroll, AnimationTrigger, KeyframesDef, LayerAnimation, LAYER_ANIMATIONS_MAX } from '@lakar/schema';
import { z } from 'zod';
import type { DocOp } from '@lakar/schema';

const Description = z.string().trim().min(1).max(200).optional();
const Timing = z
  .object({
    durationMs: z.number().int().min(1).max(600000).optional(),
    delayMs: z.number().int().min(0).max(600000).optional(),
    easing: AnimationEasing.optional(),
    iterations: z.union([z.number().finite().min(0.01).max(1000), z.literal('infinite')]).optional(),
    direction: AnimationDirection.optional(),
    fillMode: AnimationFillMode.optional(),
    trigger: AnimationTrigger.optional(),
    posterTimeMs: z.number().finite().min(0).max(600000).optional(),
    // v26. `LayerAnimation` checks which trigger each of them belongs to.
    perspective: LayerAnimation.shape.perspective,
    revert: LayerAnimation.shape.revert,
    hoverUp: LayerAnimation.shape.hoverUp,
    scroll: AnimationScroll.optional(),
    pointer: AnimationPointer.optional(),
    composition: LayerAnimation.shape.composition,
    origin: LayerAnimation.shape.origin,
  })
  .strict();

export const AnimationPresetsBody = z.object({}).strict();
export const KeyframesBody = z
  .object({
    set: z.record(z.string(), z.union([KeyframesDef, z.null()])).optional(),
    rename: z.object({ from: z.string(), to: z.string() }).strict().optional(),
    description: Description,
  })
  .strict()
  .refine((b) => b.set !== undefined || b.rename !== undefined, { message: 'at least one action: set and/or rename' });
export const AnimationBody = z
  .object({
    nodeIds: z.array(z.string().min(1)).min(1).max(100),
    animations: z.array(LayerAnimation).max(LAYER_ANIMATIONS_MAX).nullable().optional(),
    presetId: AnimationPresetId.optional(),
    timing: Timing.optional(),
    description: Description,
  })
  .strict();

export type KeyframesBody = z.infer<typeof KeyframesBody>;
export type AnimationBody = z.infer<typeof AnimationBody>;

export const KEYFRAMES_HINT = 'send {set:{name:KeyframesDef|null}, rename:{from,to}, description?} (at least one action; rename runs before set)';
export const ANIMATION_HINT = 'send {nodeIds:[id…], animations:[…]|null} OR {nodeIds:[id…], presetId, timing?}; description optional';
export const ANIMATION_DESCRIPTION = 'Set layer animations';
export const KEYFRAMES_DESCRIPTION = 'Update animation keyframes';

/** rename first then patch — deterministic order from the spec. */
export function keyframesOps(body: KeyframesBody): { ops: DocOp[]; changed: { set: string[]; deleted: string[]; renamed?: { from: string; to: string } } } {
  const ops: DocOp[] = [];
  const changed: { set: string[]; deleted: string[]; renamed?: { from: string; to: string } } = { set: [], deleted: [] };
  if (body.rename) {
    ops.push({ op: 'renameKeyframe', from: body.rename.from, to: body.rename.to });
    changed.renamed = body.rename;
  }
  if (body.set) {
    ops.push({ op: 'setKeyframes', keyframes: body.set });
    for (const [k, v] of Object.entries(body.set)) (v === null ? changed.deleted : changed.set).push(k);
  }
  return { ops, changed };
}

/** Exactly one replacement mode; `animations` and `presetId` both present or both absent is invalid. */
export function animationOps(body: AnimationBody): { ops: DocOp[]; updated: string[] } {
  const hasList = body.animations !== undefined;
  const hasPreset = body.presetId !== undefined;
  if (hasList === hasPreset) {
    throw new LakarError('SCHEMA_INVALID', 'send exactly one mode: animations OR presetId', { hint: ANIMATION_HINT });
  }
  const value = hasList ? body.animations : [{ presetId: body.presetId, ...(body.timing ?? {}) }];
  return { ops: body.nodeIds.map((id) => ({ op: 'update', id, patch: { animations: value } })), updated: [...body.nodeIds] };
}
