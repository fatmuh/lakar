// Motion recorded with a captured page → typed Lakar animations on the imported layers. The recording is untrusted page
// data: every keyframe and every field is rebuilt from known values with limits, and nothing else gets through.
import { ANIMATION_TIME_MAX, HOVER_UP_MAX, KEYFRAMES_MAX, KeyframeProps, LAYER_ANIMATIONS_MAX, LayerAnimation, type AnyNode, type KeyframeStep, type KeyframesDef } from '@lakar/schema';
import { MOTION_MODES, type MotionMode } from '@lakar/codegen/capture';
import { z } from 'zod';
import type { SnapBox } from './html-page.js';
import type { ImportedNode } from './html.js';

export { MOTION_MODES, type MotionMode };
/** Steps of one animation; the recorder sends at most 12, a copied `@keyframes` may have more. */
const STEPS_MAX = 60;
const LIST_MAX = 4000;
const SKIPPED_MAX = 40;

export type MotionReport = { exact: number; approximated: number; skipped: { name: string; reason: string; count: number }[] };
export type LiveReport = { nodeId: string; kind: 'canvas' | 'webgl' | 'video'; x: number; y: number; width: number; height: number };

const Fin = z.number().finite().min(-1e7).max(1e7);
export const Ms = z.number().finite().min(0).max(ANIMATION_TIME_MAX);
const Ref = z.string().regex(/^m\d{1,7}[ab]?$/);
export const Ease = z.union([
  z.literal('linear'),
  z.enum(['easeIn', 'easeOut', 'easeInOut']),
  z.object({ cubicBezier: z.tuple([Fin.min(0).max(1), Fin, Fin.min(0).max(1), Fin]) }).strict(),
  z.object({ steps: z.number().int().min(1).max(1000), position: z.enum(['start', 'end']).optional() }).strict(),
]);
const Recorded = z.object({
  ref: Ref,
  how: z.enum(['exact', 'near', 'rough']),
  trigger: z.enum(['load', 'hover', 'inView', 'scroll', 'pointer']),
  steps: z.array(z.object({ offset: z.number().min(0).max(1), props: z.record(z.string(), z.unknown()), easing: Ease.optional().catch(undefined) })).min(1).max(STEPS_MAX),
  durationMs: Ms.optional(),
  delayMs: Ms.optional(),
  easing: Ease.optional().catch(undefined),
  iterations: z.union([z.literal('infinite'), z.number().min(0.01).max(1000)]).optional(),
  direction: z.enum(['normal', 'reverse', 'alternate', 'alternate-reverse']).optional(),
  fillMode: z.enum(['none', 'forwards', 'backwards', 'both']).optional(),
  posterTimeMs: Ms.optional(),
  revert: z.boolean().optional(),
  from: z.array(Ref).max(12).optional(),
  scroll: z.object({ source: z.enum(['view', 'page']), range: z.tuple([Fin, Fin]), smoothMs: z.number().min(0).max(5000).optional() }).optional(),
  pointer: z.object({ axis: z.enum(['x', 'y']), area: z.enum(['self', 'board']), smoothMs: z.number().min(0).max(5000).optional() }).optional(),
  composition: z.literal('add').optional(),
  origin: z.tuple([Fin, Fin]).optional(),
});
/** Words from a page that are shown to people: letters, numbers and plain punctuation. */
export const Words = z.string().max(200).transform((s) => s.replace(/[^\p{L}\p{N} .,:;()'’#_/-]/gu, '').trim().slice(0, 100));
const Recording = z.object({
  animations: z.array(z.unknown()).max(LIST_MAX).catch([]),
  skipped: z.array(z.object({ name: Words, reason: Words, count: z.number().int().min(1).max(100_000) })).max(200).catch([]),
  live: z.array(z.object({ ref: Ref, kind: z.enum(['canvas', 'webgl', 'video']) })).max(200).catch([]),
});
type Recorded = z.infer<typeof Recorded>;
export type Recording = z.infer<typeof Recording>;

export const parseRecording = (v: unknown): Recording | undefined => {
  const r = Recording.safeParse(v);
  return r.success ? r.data : undefined;
};

/** Layers made from each recorded element. A group inside a drawing is several paths; `box` = a path's place in the drawing. */
export type Layers = Map<string, { node: ImportedNode; box?: { x: number; y: number; w: number; h: number; W: number; H: number } }[]>;

const MOVES = ['opacity', 'translate', 'rotate', 'scale', 'matrix', 'blur', 'brightness', 'contrast', 'saturate', 'grayscale', 'hueRotate', 'clip'];
const ALLOWED: Record<string, ReadonlySet<string>> = {
  text: new Set([...MOVES, 'color', 'letterSpacing', 'width', 'height']),
  path: new Set([...MOVES, 'fill', 'strokeColor', 'trim']),
  frame: new Set([...MOVES, 'fill', 'strokeColor', 'shadows', 'radius', 'width', 'height', 'fillPosition']),
};
const TURNS = new Set(['rotate', 'scale', 'matrix']);

/** Only the known properties with sane values. */
export function propsFor(type: string, raw: Record<string, unknown>): KeyframeStep['props'] | undefined {
  const allowed = ALLOWED[type === 'rect' ? 'frame' : type];
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!allowed?.has(k)) continue;
    const one = KeyframeProps.safeParse({ [k]: v });
    if (one.success) Object.assign(out, one.data);
  }
  return Object.keys(out).length ? (out as KeyframeStep['props']) : undefined;
}

function stepsFor(type: string, a: Recorded): KeyframeStep[] | undefined {
  const out: KeyframeStep[] = [];
  let last = -1;
  for (const s of a.steps) {
    const props = propsFor(type, s.props);
    if (!props || s.offset <= last) continue;
    last = s.offset;
    out.push({ offset: s.offset, props, ...(s.easing && s.easing !== 'linear' ? { easing: s.easing } : {}) } as KeyframeStep);
  }
  return out.length > 1 ? out : undefined;
}

const TRIGGER_NAMES = { load: '', hover: 'hover', inView: 'reveal', scroll: 'scroll', pointer: 'pointer' } as const;
/** Name by what it does: `fade-up`, `hover-color`, `spin`. */
function nameFor(a: Recorded, steps: readonly KeyframeStep[]): string {
  const first = steps[0]!.props as Record<string, unknown>, last = steps.at(-1)!.props as Record<string, unknown>;
  const has = (k: string) => steps.some((s) => (s.props as Record<string, unknown>)[k] !== undefined);
  const words: string[] = [];
  const prefix = TRIGGER_NAMES[a.trigger];
  if (prefix) words.push(prefix);
  if (has('opacity')) words.push(Number(first.opacity ?? 1) > Number(last.opacity ?? 1) && a.trigger !== 'hover' ? 'fade-out' : 'fade');
  if (has('translate')) {
    const [x, y] = (first.translate ?? [0, 0]) as [number, number], [x1, y1] = (last.translate ?? [0, 0]) as [number, number];
    const [dx, dy] = [x1 - x, y1 - y];
    words.push(Math.abs(dx) + Math.abs(dy) < 0.5 ? 'move' : Math.abs(dy) >= Math.abs(dx) ? (dy < 0 ? 'up' : 'down') : dx < 0 ? 'left' : 'right');
  }
  if (has('rotate')) words.push(a.iterations === 'infinite' ? 'spin' : 'rotate');
  if (has('scale')) words.push('scale');
  if (has('matrix')) words.push('transform');
  if (has('trim')) words.push('draw');
  if (has('clip')) words.push('wipe');
  if (['blur', 'brightness', 'contrast', 'saturate', 'grayscale', 'hueRotate'].some(has)) words.push('filter');
  if (['fill', 'color', 'strokeColor'].some(has)) words.push('color');
  if (has('shadows')) words.push('shadow');
  if (['width', 'height', 'radius', 'letterSpacing', 'fillPosition'].some(has)) words.push('shape');
  return words.slice(0, 4).join('-').slice(0, 50) || 'move';
}

export type AppliedMotion = { keyframes: Record<string, KeyframesDef>; report: MotionReport };

/** Put the recorded animations on the layers of `root` (changed in place). Most visible ones come first and win the limits. */
export function applyMotion(root: ImportedNode, layers: Layers, recording: Recording): AppliedMotion {
  const parents = new Map<ImportedNode, ImportedNode>();
  const inTree = new Set<ImportedNode>([root]);
  const walk = (n: ImportedNode) => {
    for (const c of n.children ?? []) {
      parents.set(c, n);
      inTree.add(c);
      walk(c);
    }
  };
  walk(root);
  const report: MotionReport = { exact: 0, approximated: 0, skipped: recording.skipped.map((s) => ({ ...s, name: s.name || 'motion' })) };
  const skip = (name: string, reason: string) => {
    const hit = report.skipped.find((s) => s.name === name && s.reason === reason);
    if (hit) hit.count++;
    else report.skipped.push({ name, reason, count: 1 });
  };
  const keyframes: Record<string, KeyframesDef> = {};
  const byContent = new Map<string, string>();
  /** In the recorder's order per layer; sorted by importance across layers already. */
  const nodesOf = (ref: string) => (layers.get(ref) ?? []).filter((l) => inTree.has(l.node));
  /** Steps from `node` up to the layer of the first known trigger that contains it. */
  const hoverUp = (node: ImportedNode, from: readonly string[]): { up: number; near: boolean } | undefined => {
    for (const [i, ref] of from.entries()) {
      const triggers = new Set(nodesOf(ref).map((l) => l.node));
      let up = 0;
      for (let n: ImportedNode | undefined = node; n && up <= HOVER_UP_MAX; n = parents.get(n), up++) if (triggers.has(n)) return { up, near: i === 0 };
    }
    return undefined;
  };

  for (const raw of recording.animations) {
    const parsed = Recorded.safeParse(raw);
    if (!parsed.success) {
      skip('motion', 'it was recorded in a form Lakar does not know');
      continue;
    }
    const a = parsed.data;
    const targets = nodesOf(a.ref);
    if (!targets.length) {
      skip(a.trigger, 'its element did not become a layer of its own');
      continue;
    }
    let placed = false;
    const put = (node: ImportedNode, source: Recorded, box?: NonNullable<Layers extends Map<string, (infer L)[]> ? L : never>['box']) => {
      const steps = stepsFor(String(node.type), source);
      if (!steps) return;
      const list = (node.animations as unknown[] | undefined) ?? [];
      if (list.length >= LAYER_ANIMATIONS_MAX) return skip(nameFor(source, steps), `a layer holds at most ${LAYER_ANIMATIONS_MAX} animations`);
      const hover = source.trigger === 'hover' ? hoverUp(node, source.from ?? []) : undefined;
      if (source.trigger === 'hover' && !hover) return skip(nameFor(source, steps), 'the part to hover is not around this layer');
      const def: KeyframesDef = { steps };
      const content = JSON.stringify(def);
      let name = byContent.get(content);
      if (!name) {
        if (byContent.size >= KEYFRAMES_MAX) return skip(nameFor(source, steps), `a file holds at most ${KEYFRAMES_MAX} keyframes`);
        const base = nameFor(source, steps);
        name = base;
        for (let n = 2; keyframes[name] !== undefined; n++) name = `${base}-${n}`;
      }
      const turns = steps.some((s) => Object.keys(s.props).some((k) => TURNS.has(k)));
      const at = source.origin && box ? [(source.origin[0] * box.W - box.x) / (box.w || 1), (source.origin[1] * box.H - box.y) / (box.h || 1)] : source.origin;
      const timed = source.trigger === 'load' || source.trigger === 'hover' || source.trigger === 'inView';
      const animation = LayerAnimation.safeParse({
        keyframesRef: name,
        trigger: source.trigger,
        ...(timed ? { durationMs: Math.max(1, Math.round(source.durationMs ?? 1)), ...(source.delayMs ? { delayMs: Math.round(source.delayMs) } : {}) } : {}),
        easing: source.easing ?? 'linear',
        ...(timed && source.iterations !== undefined && source.iterations !== 1 ? { iterations: source.iterations } : {}),
        ...(source.direction && source.direction !== 'normal' ? { direction: source.direction } : {}),
        ...(timed && !source.revert && source.fillMode ? { fillMode: source.fillMode } : {}),
        ...(source.posterTimeMs !== undefined && timed ? { posterTimeMs: source.posterTimeMs } : {}),
        ...(source.trigger === 'hover' && source.revert ? { revert: true } : {}),
        ...(hover && hover.up > 0 ? { hoverUp: hover.up } : {}),
        ...(source.scroll ? { scroll: source.scroll } : {}),
        ...(source.pointer ? { pointer: source.pointer } : {}),
        ...(source.composition ? { composition: source.composition } : {}),
        ...(turns && at ? { origin: at.map((n) => ({ pct: Math.round(n * 1e4) / 1e4 })) } : {}),
      });
      if (!animation.success) return skip(nameFor(source, steps), 'it was recorded in a form Lakar does not know');
      if (!byContent.has(content)) {
        byContent.set(content, name);
        keyframes[name] = def;
      }
      node.animations = [...list, animation.data];
      placed = true;
      if (hover && !hover.near) a.how = 'rough';
    };
    for (const { node, box } of targets) {
      put(node, a, box);
      // A layer with a box of its own holds the text it colours.
      if (node.type !== 'text' && a.steps.some((s) => s.props.color !== undefined || s.props.letterSpacing !== undefined)) {
        const own = (s: Recorded['steps'][number]) => Object.fromEntries(Object.entries(s.props).filter(([k]) => k === 'color' || k === 'letterSpacing'));
        const words: Recorded = { ...a, steps: a.steps.map((s) => ({ ...s, props: own(s) })), origin: undefined };
        const owned = new Set([...layers.values()].flat().map((l) => l.node));
        for (const c of node.children ?? []) if (c.type === 'text' && !owned.has(c)) put(c, words);
      }
    }
    if (!placed) {
      if (!report.skipped.length || targets.every((t) => stepsFor(String(t.node.type), a) === undefined)) skip(a.trigger, 'its layer cannot show this change');
      continue;
    }
    if (a.how === 'rough') report.approximated++;
    else report.exact++;
  }
  report.skipped = report.skipped.sort((x, y) => y.count - x.count).slice(0, SKIPPED_MAX);
  return { keyframes, report };
}

/** Where the drawings are that keep moving on the page, relative to the board. */
export function liveOf(recording: Recording, layers: Layers, boxOf: (n: ImportedNode) => SnapBox | undefined, at: { x: number; y: number }): { node: ImportedNode; live: Omit<LiveReport, 'nodeId'> }[] {
  return recording.live.flatMap(({ ref, kind }) => {
    const node = layers.get(ref)?.[0]?.node;
    const b = node && boxOf(node);
    return node && b ? [{ node, live: { kind, x: Math.round(b[0] - at.x), y: Math.round(b[1] - at.y), width: Math.round(b[2]), height: Math.round(b[3]) } }] : [];
  });
}

/** The same tree without any motion. */
export function withoutMotion(node: ImportedNode): ImportedNode {
  const { animations: _animations, children, ...rest } = node;
  return { ...rest, ...(children ? { children: children.map(withoutMotion) } : {}) } as ImportedNode;
}

/** `report.live` names layers of the imported tree; the same layers after they got the ids of the document. */
export function renameLive(live: readonly LiveReport[], from: ImportedNode, to: AnyNode): LiveReport[] {
  const ids = new Map<string, string>();
  const walk = (a: ImportedNode, b: { id: string; children?: unknown[] }) => {
    if (typeof a.id === 'string') ids.set(a.id, b.id);
    (a.children ?? []).forEach((c, i) => b.children?.[i] && walk(c, b.children[i] as { id: string }));
  };
  walk(from, to as unknown as { id: string });
  return live.flatMap((l) => (ids.has(l.nodeId) ? [{ ...l, nodeId: ids.get(l.nodeId)! }] : []));
}

export const PLAYABLE_SUFFIX = ' – Playable';
/** Space between the still and the playable board. */
export const PAIR_GAP = 80;
