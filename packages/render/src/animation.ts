/// <reference lib="dom" />
// Compiles the typed animation model (v17) into pure CSS. Keyframe values are never raw CSS;
// the individual translate/rotate/scale properties are used so Lakar's static transform stays intact.
import type { AnyNode, KeyframeProps, KeyframeStep, KeyframesDef, LayerAnimation } from '@lakar/schema';
import { frameLayout, type CssDecl, type ParentLayout } from './css.js';
import { contextFree, freeDecls, motionNeeds, MOTION_PARTS, NodeMotion, originCss, PART_ATTR, type CssStep, type MotionNeeds, type MotionPart } from './animation-css.js';
import { matrix16, sampleProp } from './animation-values.js';
import type { MotionSpec } from './motion-driver.js';
import { allProps, looksOf, stateCss, switchTable, type HoverLook } from './state-css.js';

export type AnimationCompileMode = 'canvas' | 'present' | 'static' | 'measure';
export type PresetDef = { steps: readonly KeyframeStep[]; durationMs?: number; perspective?: number };
export type PresetTable = Readonly<Record<string, PresetDef>>;
export type ResolvedAnimation = {
  keyframesName: string;
  steps: readonly KeyframeStep[];
  durationMs: number;
  delayMs: number;
  easing: NonNullable<LayerAnimation['easing']>;
  iterations: number | 'infinite';
  direction: NonNullable<LayerAnimation['direction']>;
  fillMode: NonNullable<LayerAnimation['fillMode']>;
  trigger: NonNullable<LayerAnimation['trigger']>;
  posterTimeMs?: number;
  perspective?: number;
  // --- v26 ---
  composition: 'replace' | 'add';
  /** Hover with a CSS transition to the last step and back; never an entry in `animation-name`. */
  revert: boolean;
  /** Hover source: the n-th ancestor (0 = the layer itself). */
  hoverUp: number;
  scroll?: { source: 'view' | 'page'; range: readonly [number, number]; smoothMs: number };
  pointer?: { axis: 'x' | 'y'; area: 'self' | 'board'; smoothMs: number };
  origin?: NonNullable<LayerAnimation['origin']>;
};

/** Scroll and pointer animations have no clock: they are paused animations of this length, positioned by progress. */
export const PROGRESS_DURATION_MS = 1000;
/** Progress shown when nothing drives the animation (editing, PNG, no script). */
const REST_PROGRESS = { scroll: 1, pointer: 0.5 } as const;
const isProgress = (a: Pick<ResolvedAnimation, 'trigger'>): a is { trigger: 'scroll' | 'pointer' } => a.trigger === 'scroll' || a.trigger === 'pointer';

const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
const hash = (s: string) => {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  return h.toString(36);
};
const ident = (s: string) => `lk-${s.replace(/[^A-Za-z0-9_-]/g, '-')}-${hash(s)}`;
const cssName = (keyframesName: string) => {
  const raw = keyframesName.startsWith('preset-') ? `lakar-${keyframesName}` : `lakar-kf-${keyframesName}`;
  return raw.replace(/[^A-Za-z0-9_-]/g, '-');
};
const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);

/** Merge custom/preset definitions with the v17 defaults. Custom keyframes win over the same name. */
export function resolveAnimation(a: LayerAnimation, keyframes: Readonly<Record<string, KeyframesDef>> | undefined, presets: PresetTable): ResolvedAnimation | undefined {
  const preset = a.presetId ? presets[a.presetId] : undefined;
  const custom = a.keyframesRef ? keyframes?.[a.keyframesRef] : undefined;
  const def = custom ?? preset;
  if (!def || !def.steps.length) return undefined;
  const trigger = a.trigger ?? 'load';
  const progress = trigger === 'scroll' || trigger === 'pointer';
  const scroll = a.scroll ?? {};
  const source = scroll.source ?? 'view';
  return {
    keyframesName: a.keyframesRef ?? `preset-${a.presetId}`,
    steps: def.steps,
    durationMs: progress ? PROGRESS_DURATION_MS : (a.durationMs ?? preset?.durationMs ?? 600),
    delayMs: progress ? 0 : (a.delayMs ?? 0),
    // Progress follows the hand that drives it, so it stays even unless an easing is asked for.
    easing: a.easing ?? (progress ? 'linear' : 'easeOut'),
    iterations: progress ? 1 : (a.iterations ?? 1),
    direction: a.direction ?? 'normal',
    fillMode: progress ? 'both' : (a.fillMode ?? 'both'),
    trigger,
    ...(a.posterTimeMs !== undefined ? { posterTimeMs: a.posterTimeMs } : {}),
    ...(a.perspective !== undefined ? { perspective: a.perspective } : finite(preset?.perspective) ? { perspective: preset.perspective } : {}),
    composition: a.composition ?? 'replace',
    revert: trigger === 'hover' && a.revert === true,
    hoverUp: trigger === 'hover' ? (a.hoverUp ?? 0) : 0,
    ...(trigger === 'scroll' ? { scroll: { source, range: scroll.range ?? (source === 'page' ? DEFAULT_PAGE_RANGE : DEFAULT_VIEW_RANGE), smoothMs: scroll.smoothMs ?? 0 } } : {}),
    ...(trigger === 'pointer' && a.pointer ? { pointer: { axis: a.pointer.axis, area: a.pointer.area ?? 'self', smoothMs: a.pointer.smoothMs ?? 0 } } : {}),
    ...(a.origin ? { origin: a.origin } : {}),
  };
}

/** Whole trip across the screen / the first screenful of a page. */
export const DEFAULT_VIEW_RANGE: readonly [number, number] = [0, 1];
export const DEFAULT_PAGE_RANGE: readonly [number, number] = [0, 800];

/** Poster time: explicit > end of the finite animations > end of the first infinite loop. */
export function animationPosterTime(a: Pick<ResolvedAnimation, 'delayMs' | 'durationMs' | 'iterations' | 'posterTimeMs'>): number {
  if (finite(a.posterTimeMs)) return a.posterTimeMs;
  const n = a.iterations === 'infinite' ? 1 : Math.max(1, a.iterations);
  return a.delayMs + a.durationMs * n;
}

function easingCss(e: ResolvedAnimation['easing']): string {
  if (typeof e === 'string') {
    const named: Record<string, string> = {
      linear: 'linear',
      easeIn: 'cubic-bezier(0.42,0,1,1)',
      easeOut: 'cubic-bezier(0,0,0.58,1)',
      easeInOut: 'cubic-bezier(0.42,0,0.58,1)',
      easeInBack: 'cubic-bezier(0.36,0,0.66,-0.56)',
      easeOutBack: 'cubic-bezier(0.34,1.56,0.64,1)',
      easeInOutBack: 'cubic-bezier(0.68,-0.6,0.32,1.6)',
    };
    return named[e] ?? 'cubic-bezier(0,0,0.58,1)';
  }
  if ('cubicBezier' in e) return `cubic-bezier(${e.cubicBezier.join(',')})`;
  return `steps(${e.steps}${e.position ? `,jump-${e.position}` : ''})`;
}

export type AnimationCompileOptions = {
  keyframes?: Readonly<Record<string, KeyframesDef>> | undefined;
  presets: PresetTable;
  mode: AnimationCompileMode;
  /** Global seek for static mode; without it every animation uses its own posterTime. */
  timeMs?: number;
  /** The editor pauses prototype triggers; Present runs them. */
  prototype?: boolean;
  /** Code export: the inner part of a box stroke is `::after`, not an element. */
  strokeAfter?: boolean;
  /** Code export: also write native scroll timelines for scroll animations that do not need smoothing. */
  scrollTimelines?: boolean;
  /**
   * With `prefers-reduced-motion`, hold every timed animation on its poster pose instead of its first frame. Always on
   * for boards that use v26 motion; released documents keep their exact CSS unless the caller asks.
   */
  posterWhenReduced?: boolean;
};

export type AnimationIndexEntry = { nodeId: string; animation: ResolvedAnimation; hash: string; order: number };
export type AnimationWarning = { nodeId: string; message: string };
export type CompiledAnimations = {
  css: string;
  entries: AnimationIndexEntry[];
  nodes: Readonly<Record<string, readonly ResolvedAnimation[]>>;
  /** Animations that were dropped or changed because the layer cannot show them. */
  warnings: AnimationWarning[];
};

type Visit = { node: AnyNode; layout: ParentLayout; scrollY: number; ancestors: readonly string[] };
function* visit(n: AnyNode, layout: ParentLayout = 'none', scrollY = 0, ancestors: readonly string[] = []): Generator<Visit> {
  yield { node: n, layout, scrollY, ancestors };
  const children = ('children' in n ? n.children : []) ?? [];
  if (!children.length) return;
  const own: ParentLayout = n.type === 'board' ? 'column' : frameLayout(n as never);
  const y = (n as { scrollY?: unknown }).scrollY;
  for (const c of children) yield* visit(c as AnyNode, own, finite(y) ? y : 0, [n.id, ...ancestors]);
}

/** Whether an animation list needs anything released documents could not express. */
const isV26 = (list: readonly ResolvedAnimation[]): boolean =>
  list.some((a) => a.revert || a.hoverUp > 0 || isProgress(a) || a.composition === 'add' || a.origin !== undefined || !contextFree(a.steps) || a.steps.some((s) => s.easing !== undefined));

const sameId = (id: string) => `[data-lakar-id="${esc(id)}"]`;
const important = (decls: readonly CssDecl[]) => decls.map(([p, v]) => `${p}:${v}!important`).join(';');
const plainDecls = (decls: readonly CssDecl[]) => decls.map(([p, v]) => `${p}:${v}`).join(';');

/** What the renderer and the code export must prepare on `node` (see `MotionNeeds`), for its animations and state looks. */
export function animationNeeds(node: AnyNode, keyframes: Readonly<Record<string, KeyframesDef>> | undefined, presets: PresetTable): MotionNeeds | undefined {
  const looks = ((node as { stateStyles?: readonly { props?: KeyframeProps }[] }).stateStyles ?? []).flatMap((s) => (s.props ? [{ steps: [{ offset: 1, props: s.props }] }] : []));
  const list = [...(node.animations ?? []).flatMap((a) => resolveAnimation(a, keyframes, presets) ?? []), ...looks];
  return list.length ? motionNeeds(node, list) : undefined;
}

/** Keyframes offset in percent. Released keyframes keep their exact digits (`0.07 * 100`). */
const keyframesCss = (name: string, steps: readonly CssStep[]) =>
  `@keyframes ${name}{${steps.map((s) => `${s.offset * 100}%{${[plainDecls(s.decls), ...(s.easing !== undefined ? [`animation-timing-function:${easingCss(s.easing)}`] : [])].filter(Boolean).join(';')}}`).join('')}}`;

/** Props the animation ends on, when it ends on a keyframe. */
function finalProps(a: ResolvedAnimation): KeyframeProps | undefined {
  if (a.iterations === 'infinite' || !Number.isInteger(a.iterations)) return undefined;
  const last = a.iterations - 1;
  const back = a.direction === 'reverse' || (a.direction === 'alternate' && last % 2 === 1) || (a.direction === 'alternate-reverse' && last % 2 === 0);
  return a.steps.find((s) => s.offset === (back ? 0 : 1))?.props;
}

/**
 * Compile one board. `measure` mode leaves the animations out on purpose so check/layout geometry stays the base geometry;
 * the looks of the shown switch states (v27) are part of that geometry and apply in every mode.
 */
export function compileAnimationCss(board: AnyNode, opts: AnimationCompileOptions): CompiledAnimations {
  const switches = switchTable(board);
  if (opts.mode === 'measure' && !switches.size) return { css: '', entries: [], nodes: {}, warnings: [] };
  const nodes: Record<string, ResolvedAnimation[]> = {};
  const entries: AnimationIndexEntry[] = [];
  const warnings: AnimationWarning[] = [];
  /** Keyframes rule per CSS name, with the document name it came from (rules are sorted by that). */
  const rules = new Map<string, { from: string; css: string }>();
  const chunks: string[] = [];
  const reduced: string[] = [];
  const timelines: string[] = [];
  const live = opts.mode === 'canvas' || opts.mode === 'present';
  let v26 = false;
  let stateful = false;

  for (const { node, layout, scrollY, ancestors } of visit(board)) {
    const list: ResolvedAnimation[] = [];
    const own: AnimationIndexEntry[] = [];
    for (const a of opts.mode === 'measure' ? [] : (node.animations ?? [])) {
      const r = resolveAnimation(a, opts.keyframes, opts.presets);
      if (!r) continue;
      const e = { nodeId: node.id, animation: r, hash: `${ident(node.id)}-${list.length}`, order: list.length };
      list.push(r);
      own.push(e);
      entries.push(e);
    }
    const looks = switches.size ? looksOf(node, switches) : [];
    if (!list.length && !looks.length) continue;
    if (list.length) nodes[node.id] = list;
    const fresh = looks.length > 0 || isV26(list);
    v26 ||= fresh;
    stateful ||= looks.length > 0;
    const motion = fresh ? new NodeMotion({ node, layout, scrollY, perspective: list.find((a) => a.perspective !== undefined)?.perspective }, [...list, ...looks]) : undefined;
    if (motion) for (const message of motion.warnings) warnings.push({ nodeId: node.id, message });
    const sel = sameId(node.id);
    const partSel = (part: MotionPart, base = sel): string => {
      if (part === 'self') return base;
      if (part === 'stroke' && motion?.kind === 'box') return opts.strokeAfter ? `${base}::after` : `${base}>[${PART_ATTR}="stroke"]`;
      return part === 'stroke' ? `${base}>svg>[${PART_ATTR}="stroke"]` : `${base}>[${PART_ATTR}="fill"]`;
    };
    /** Hover source of an entry: its own element, or `<ancestor>:hover <element>`. Past the tree → the topmost one. */
    const hovered = (a: ResolvedAnimation, on = ''): string => {
      const up = a.hoverUp > 0 ? ancestors[Math.min(a.hoverUp, ancestors.length) - 1] : undefined;
      // `on`: a condition on the board element, which may be the hover source itself.
      if (on && up === board.id) return `${sameId(up)}${on}:hover ${sel}`;
      return `${on && `${on} `}${up === undefined || up === node.id ? `${sel}:hover` : `${sameId(up)}:hover ${sel}`}`;
    };

    const timed = own.filter((e) => !e.animation.revert);
    const reverts = own.filter((e) => e.animation.revert);

    // Hover states that come back: a rest rule with the transition, and the last step as the hover rule.
    const setup: CssDecl[] = [...(motion?.setup ?? [])];
    const origin = list.find((a) => a.origin)?.origin;
    const transitions: Partial<Record<MotionPart, Map<string, string>>> = {};
    const rest: Partial<Record<MotionPart, CssDecl[]>> = {};
    const hover: string[] = [];
    const playing = opts.mode === 'present';
    /** Values of all looks of the layer together, so the CSS lists they share line up and can blend. */
    const also = motion && looks.length ? allProps([...looks.flatMap((l) => l.entry.props ?? []), ...reverts.map((e) => e.animation.steps.at(-1)!.props)]) : undefined;
    const states =
      motion && also
        ? stateCss({
            node,
            looks,
            hovers: opts.mode === 'static' ? [] : reverts.map((e): HoverLook => ({ props: e.animation.steps.at(-1)!.props, selector: (part, on) => partSel(part, hovered(e.animation, on)) })),
            motion,
            also,
            name: ident(node.id),
            select: (part) => partSel(part),
            easing: easingCss,
            animate: playing,
          })
        : undefined;
    if (states?.overflow) warnings.push({ nodeId: node.id, message: `Too many state looks of ${String((node as { name?: unknown }).name ?? 'layer')} share a property; some combinations show only the last one.` });
    if (motion) {
      // The renderer writes a static filter inline, which beats a plain rule. `!important` would also beat a running
      // animation, so a layer that animates its filter as well keeps the inline value.
      const inline = (part: MotionPart, p: string) => p === 'filter' && !timed.some((t) => motion.keyframes(t.animation)[part]?.some((s) => s.decls.some(([q]) => q === p)));
      const settle = (base: Partial<Record<MotionPart, CssDecl[]>>, part: MotionPart) => {
        for (const [p, v] of base[part] ?? []) if (motion.needsRest(p, v)) (rest[part] ??= []).push([p, inline(part, p) ? `${v}!important` : v]);
      };
      for (const e of reverts) {
        const a = e.animation;
        const last = a.steps.at(-1)!;
        const first = a.steps[0]!;
        const state = motion.state(last.props, also);
        const base = motion.rest(last.props, last.props.trim && first.offset === 0 && first !== last ? first.props.trim : undefined);
        for (const part of MOTION_PARTS) {
          const decls = state[part];
          if (!decls?.length) continue;
          const t = (transitions[part] ??= new Map());
          const timing = `${a.durationMs}ms ${easingCss(a.easing)} ${a.delayMs}ms`;
          for (const [p] of decls) t.set(p, `${p} ${timing}`);
          const own = decls.flatMap(([p]) => (states?.variable(p) ? [`${states.variable(p)}:${timing}`] : []));
          hover.push(`${partSel(part, hovered(a))}{${[important(decls), ...own].join(';')}}`);
          settle(base, part);
        }
      }
      if (states && also && playing) {
        const base = motion.rest(also);
        for (const part of MOTION_PARTS) {
          const t = states.timings[part];
          if (!t) continue;
          const all = (transitions[part] ??= new Map());
          // A property that a hover moves as well keeps the hover's timing until a switch has moved it.
          for (const [p, v] of t) all.set(p, `${p} ${all.has(p) ? `var(${states.variable(p)},${all.get(p)!.slice(p.length + 1)})` : v}`);
          settle(base, part);
        }
        setup.push(...states.base);
      }
    }

    /** Names of the CSS animations of each timed entry, per part. */
    const taken = new Set<string>();
    /** Two animations of one layer never share a name, so the script can tell them apart. Released CSS keeps its names. */
    const unique = (part: MotionPart, name: string): string => {
      let out = name;
      if (motion) for (let i = 2; taken.has(`${part} ${out}`); i++) out = `${name}-n${i}`;
      taken.add(`${part} ${out}`);
      return out;
    };
    const names = timed.map((e): Partial<Record<MotionPart, string>> => {
      const a = e.animation;
      const shared = cssName(a.keyframesName);
      if (!motion || contextFree(a.steps)) {
        const name = unique('self', shared);
        rules.set(name, { from: a.keyframesName, css: keyframesCss(name, a.steps.map((s) => ({ offset: s.offset, easing: s.easing, decls: freeDecls(s.props) }))) });
        return { self: name };
      }
      const out: Partial<Record<MotionPart, string>> = {};
      for (const [part, steps] of Object.entries(motion.keyframes(a)) as [MotionPart, CssStep[]][]) {
        // The steps carry values of this node, so nodes share a rule only when the result is the same.
        const name = unique(part, `${shared}-${hash(JSON.stringify(steps))}`);
        rules.set(name, { from: a.keyframesName, css: keyframesCss(name, steps) });
        out[part] = name;
      }
      return out;
    });

    if (timed.length) {
      const prop = (f: (a: ResolvedAnimation, e: AnimationIndexEntry, i: number) => string) => timed.map((e, i) => f(e.animation, e, i)).join(',');
      const seek = (a: ResolvedAnimation) => a.delayMs - (opts.timeMs ?? animationPosterTime(a));
      const delay = (a: ResolvedAnimation) => `${isProgress(a) ? -REST_PROGRESS[a.trigger] * PROGRESS_DURATION_MS : opts.mode === 'static' ? seek(a) : a.delayMs}ms`;
      const revertProps = new Set(Object.values(transitions).flatMap((m) => [...m.keys()]));
      // A finished animation that keeps filling holds its property, and a property held by an animation never
      // transitions. Letting go is invisible when the animation ends on the layer's own values.
      const fillMode = (a: ResolvedAnimation, i: number) => {
        if (!revertProps.size || (a.fillMode !== 'both' && a.fillMode !== 'forwards') || opts.mode === 'static' || isProgress(a) || a.trigger === 'hover') return a.fillMode;
        const end = finalProps(a);
        if (!end || !motion!.isRest(end) || !names[i]) return a.fillMode;
        return a.fillMode === 'both' ? 'backwards' : 'none';
      };
      const shared: string[] = [];
      shared.push(`animation-duration:${prop((a) => `${a.durationMs}ms`)}`);
      shared.push(`animation-delay:${prop(delay)}`);
      shared.push(`animation-timing-function:${prop((a) => easingCss(a.easing))}`);
      shared.push(`animation-iteration-count:${prop((a) => (a.iterations === 'infinite' ? 'infinite' : String(a.iterations)))}`);
      shared.push(`animation-direction:${prop((a) => a.direction)}`);
      shared.push(`animation-fill-mode:${prop((a, _e, i) => fillMode(a, i))}`);
      shared.push(`animation-play-state:${timed.map((e) => `var(--${e.hash})`).join(',')}`);
      if (timed.some((e) => e.animation.composition === 'add')) shared.push(`animation-composition:${prop((a) => a.composition)}`);
      const parts = MOTION_PARTS.filter((p) => p === 'self' || names.some((n) => n[p]));
      for (const part of parts) {
        const head = part === 'self' ? timed.map((e) => `--${e.hash}:${playState(e.animation, opts)}`) : [];
        // Every part lists every animation (`none` where it has no keyframes), so an index means the same everywhere.
        chunks.push(`${partSel(part)}{${[...head, `animation-name:${names.map((n) => n[part] ?? 'none').join(',')}`, ...shared].join(';')}}`);
      }
      for (const e of timed) {
        if (e.animation.trigger === 'hover') chunks.push(`${hovered(e.animation)}{--${e.hash}:running}`);
        if (e.animation.trigger === 'inView') chunks.push(`${sel}[data-lakar-inview]{--${e.hash}:running}`);
      }
      if (opts.mode === 'static') for (const part of parts) chunks.push(`${partSel(part)}{animation-play-state:paused}`);
      if (live) {
        const poster = (a: ResolvedAnimation) => `${a.delayMs - animationPosterTime(a)}ms`;
        // A hover animation waits on its first frame and jumps to its poster pose while hovered.
        const held = prop((a, e) => (isProgress(a) ? delay(a) : a.trigger === 'hover' ? `var(--${e.hash}-at,${delay(a)})` : poster(a)));
        reduced.push(`${parts.map((p) => partSel(p)).join(',')}{animation-delay:${held}!important}`);
        for (const e of timed) if (e.animation.trigger === 'hover') reduced.push(`${hovered(e.animation)}{--${e.hash}-at:${poster(e.animation)}}`);
      }
      const scrolled = opts.scrollTimelines ? timed.filter((e) => e.animation.scroll && !e.animation.scroll.smoothMs) : [];
      if (scrolled.length) timelines.push(...scrollTimelineCss(timed, parts.map((p) => partSel(p)), sel));
    }

    if (motion) {
      if (origin) setup.push(['transform-origin', `${originCss(origin)}!important`]);
      for (const part of MOTION_PARTS) {
        const t = opts.mode === 'static' ? undefined : transitions[part];
        const decls: CssDecl[] = [...(part === 'self' ? setup : []), ...(rest[part] ?? []), ...(t ? [['transition', [...t.values()].join(',')] as CssDecl] : [])];
        if (decls.length) chunks.push(`${partSel(part)}{${plainDecls(decls)}}`);
      }
      if (states) chunks.push(...states.rules);
      if (opts.mode !== 'static') chunks.push(...hover);
      if (states) chunks.push(...states.after);
    }
  }
  if (!entries.length && !stateful) return { css: '', entries: [], nodes, warnings };
  const keyframes = [...rules.values()].sort((a, b) => a.from.localeCompare(b.from)).map((r) => r.css);
  if (timelines.length) chunks.push(`@supports (animation-timeline:view()){@media (prefers-reduced-motion:no-preference){${timelines.join('')}}}`);
  if (live && (entries.length || opts.mode === 'present')) {
    const paused = v26 ? `[data-lakar-id],[${PART_ATTR}],[data-lakar-id]::after` : '[data-lakar-id]';
    const still = v26 ? `${paused}{transition:none!important}` : '';
    const poster = v26 || opts.posterWhenReduced ? reduced.join('') : '';
    chunks.push(`@media (prefers-reduced-motion:reduce){${paused}{animation-play-state:paused!important}${still}${poster}}`);
  }
  return { css: [...keyframes, ...chunks].join('\n'), entries, nodes, warnings };
}

/** Native scroll timelines: the same animations, driven by the browser instead of sitting at their rest progress. */
function scrollTimelineCss(timed: readonly AnimationIndexEntry[], selectors: readonly string[], sel: string): string[] {
  const view = `--${timed[0]!.hash}-view`;
  const native = (e: AnimationIndexEntry) => (e.animation.scroll && !e.animation.scroll.smoothMs ? e.animation.scroll : undefined);
  const each = (f: (s: NonNullable<ResolvedAnimation['scroll']>, a: ResolvedAnimation) => string, other: (a: ResolvedAnimation, e: AnimationIndexEntry) => string) =>
    timed.map((e) => (native(e) ? f(native(e)!, e.animation) : other(e.animation, e))).join(',');
  const pos = (s: NonNullable<ResolvedAnimation['scroll']>, v: number) => (s.source === 'page' ? `${v}px` : `cover ${+(v * 100).toFixed(3)}%`);
  const flip: Record<ResolvedAnimation['direction'], ResolvedAnimation['direction']> = { normal: 'reverse', reverse: 'normal', alternate: 'reverse', 'alternate-reverse': 'normal' };
  const decls = [
    `animation-duration:${each(() => 'auto', (a) => `${a.durationMs}ms`)}`,
    `animation-delay:${each(() => '0ms', (a) => `${isProgress(a) ? -REST_PROGRESS[a.trigger] * PROGRESS_DURATION_MS : a.delayMs}ms`)}`,
    `animation-direction:${each((s, a) => (s.range[0] > s.range[1] ? flip[a.direction] : a.direction), (a) => a.direction)}`,
    `animation-play-state:${each(() => 'running', (_a, e) => `var(--${e.hash})`)}`,
    `animation-timeline:${each((s) => (s.source === 'page' ? 'scroll(root block)' : view), () => 'auto')}`,
    `animation-range:${each((s) => `${pos(s, Math.min(...s.range))} ${pos(s, Math.max(...s.range))}`, () => 'normal')}`,
  ];
  const named = timed.some((e) => native(e)?.source === 'view') ? [`${sel}{view-timeline:${view} block}`] : [];
  return [...named, `${selectors.join(',')}{${decls.join(';')}}`];
}

/**
 * The animations a script has to drive (scroll, pointer, and `inView`), for `startMotion`. `i` is the position in the
 * compiled `animation-name` list. `native` leaves out scroll animations the exported CSS already runs by itself.
 */
export function motionSpecs(board: AnyNode, keyframes: Readonly<Record<string, KeyframesDef>> | undefined, presets: PresetTable, opts: { inView?: boolean; native?: boolean } = {}): MotionSpec[] {
  const out: MotionSpec[] = [];
  for (const { node } of visit(board)) {
    let i = -1;
    let seen = false;
    for (const a of node.animations ?? []) {
      const r = resolveAnimation(a, keyframes, presets);
      if (!r || r.revert) continue;
      i++;
      if (r.scroll) {
        if (!opts.native || r.scroll.smoothMs) out.push({ id: node.id, i, type: 'scroll', source: r.scroll.source, range: [r.scroll.range[0], r.scroll.range[1]], smooth: r.scroll.smoothMs });
        else if (r.scroll) out.push({ id: node.id, i, type: 'scroll', source: r.scroll.source, range: [r.scroll.range[0], r.scroll.range[1]], smooth: 0, fallback: true });
      } else if (r.pointer) out.push({ id: node.id, i, type: 'pointer', axis: r.pointer.axis, area: r.pointer.area, smooth: r.pointer.smoothMs });
      else if (r.trigger === 'inView' && opts.inView && !seen) {
        seen = true;
        out.push({ id: node.id, i, type: 'inView' });
      }
    }
  }
  return out;
}

/** Whether a board uses anything that released exports could not express (see `isV26`). */
export const usesRichMotion = (board: AnyNode, keyframes: Readonly<Record<string, KeyframesDef>> | undefined, presets: PresetTable): boolean => {
  for (const { node } of visit(board)) if (isV26((node.animations ?? []).flatMap((a) => resolveAnimation(a, keyframes, presets) ?? []))) return true;
  return false;
};

function playState(a: ResolvedAnimation, opts: AnimationCompileOptions): string {
  if (opts.mode === 'static') return 'running';
  if (a.trigger === 'hover' || a.trigger === 'inView' || isProgress(a)) return 'paused';
  if (a.trigger === 'prototype') return opts.mode === 'present' || opts.prototype ? 'running' : 'paused';
  return 'running';
}

// ---------------------------------------------------------------------------
// Poster evaluation for SVG and limited export (not a full CSS interpreter, but it models timing/fill/direction).
// ---------------------------------------------------------------------------

/** Values of every keyframed property at one moment; a missing one keeps the layer's own value. */
export type AnimationPose = { -readonly [K in keyof KeyframeProps]?: KeyframeProps[K] };

function activeTime(a: ResolvedAnimation, timeMs: number): { phase: 'before' | 'active' | 'after'; local: number; iteration: number; total: number } {
  const dur = a.durationMs;
  const count = a.iterations === 'infinite' ? Infinity : Math.max(1, a.iterations);
  const total = dur * count;
  const elapsed = timeMs - a.delayMs;
  if (elapsed < 0) return { phase: 'before', local: 0, iteration: 0, total };
  if (elapsed >= total && Number.isFinite(total)) return { phase: 'after', local: total, iteration: Math.max(0, count - 1), total };
  const iteration = Math.floor(elapsed / dur);
  return { phase: 'active', local: elapsed, iteration, total };
}

function directedProgress(a: ResolvedAnimation, at: { local: number; iteration: number }, exactEnd = false): number {
  let p = exactEnd ? 1 : (at.local % a.durationMs) / a.durationMs;
  if (exactEnd && p === 1) {
    // The CSS end boundary follows the last iteration; alternate reverses its direction.
  }
  const rev = a.direction === 'reverse' || (a.direction === 'alternate' && at.iteration % 2 === 1) || (a.direction === 'alternate-reverse' && at.iteration % 2 === 0);
  return rev ? 1 - p : p;
}

/** Evaluate one animation at the poster time. Undefined means the base pose stays for that property. */
export function evaluateAnimation(a: ResolvedAnimation, timeMs?: number): AnimationPose {
  // A hover that comes back is at rest in a still image; a line it draws starts where its first step says.
  if (a.revert) {
    const first = a.steps[0]!;
    return a.steps.length > 1 && first.offset === 0 && first.props.trim ? { trim: first.props.trim } : {};
  }
  let p: number;
  if (isProgress(a)) {
    p = REST_PROGRESS[a.trigger];
    if (a.direction === 'reverse' || a.direction === 'alternate-reverse') p = 1 - p;
  } else {
    const at = activeTime(a, timeMs ?? animationPosterTime(a));
    const useBefore = at.phase === 'before' && (a.fillMode === 'backwards' || a.fillMode === 'both');
    const useAfter = at.phase === 'after' && (a.fillMode === 'forwards' || a.fillMode === 'both');
    if ((at.phase === 'before' && !useBefore) || (at.phase === 'after' && !useAfter)) return {};
    p = at.phase === 'before' ? 0 : directedProgress(a, at, at.phase === 'after');
  }
  const out: AnimationPose = {};
  for (const prop of new Set(a.steps.flatMap((s) => Object.keys(s.props)))) {
    const v = sampleProp(a.steps, prop, p, a.easing);
    if (v !== undefined) (out as Record<string, unknown>)[prop] = v;
  }
  return out;
}

type Turn = { x: number; y: number; z: number; angle: number };
const turn = (r: number | Turn): Turn => (typeof r === 'number' ? { x: 0, y: 0, z: 1, angle: r } : r);
/** Two rotations in a row, as one axis and angle (quaternion product). */
function addTurns(a: number | Turn, b: number | Turn): number | Turn {
  if (typeof a === 'number' && typeof b === 'number') return a + b;
  const quat = (r: Turn) => {
    const l = Math.hypot(r.x, r.y, r.z) || 1, h = (r.angle * Math.PI) / 360;
    return [Math.cos(h), (r.x / l) * Math.sin(h), (r.y / l) * Math.sin(h), (r.z / l) * Math.sin(h)] as const;
  };
  const [w1, x1, y1, z1] = quat(turn(a)), [w2, x2, y2, z2] = quat(turn(b));
  const w = w1 * w2 - x1 * x2 - y1 * y2 - z1 * z2;
  const v = [w1 * x2 + x1 * w2 + y1 * z2 - z1 * y2, w1 * y2 - x1 * z2 + y1 * w2 + z1 * x2, w1 * z2 + x1 * y2 - y1 * x2 + z1 * w2] as const;
  const l = Math.hypot(...v);
  return l < 1e-9 ? 0 : { x: v[0] / l, y: v[1] / l, z: v[2] / l, angle: (2 * Math.atan2(l, w) * 180) / Math.PI };
}
const pair = (v: number | readonly [number, number]): [number, number] => (typeof v === 'number' ? [v, v] : [v[0], v[1]]);


/** `a` then `b` as one 4x4 matrix (column-major, as in CSS). */
function multiply(a: readonly number[], b: readonly number[]): number[] {
  const [m, n] = [matrix16(a), matrix16(b)];
  return Array.from({ length: 16 }, (_, i) => [0, 1, 2, 3].reduce((sum, k) => sum + m[k * 4 + (i % 4)]! * n[Math.floor(i / 4) * 4 + k]!, 0));
}
/** What the browser shows when a filter function follows the same function: blurs widen, gains multiply. */
const addFilter: Record<string, (a: number, b: number) => number> = {
  blur: Math.hypot,
  brightness: (a, b) => a * b,
  contrast: (a, b) => a * b,
  saturate: (a, b) => a * b,
  grayscale: (a, b) => 1 - (1 - a) * (1 - b),
  hueRotate: (a, b) => a + b,
};
const corners = (r: number | readonly number[]): readonly number[] => (typeof r === 'number' ? [r, r, r, r] : r);

/** The layer's own values that an added animation starts from when nothing below it sets them. */
export function restPose(n: AnyNode): AnimationPose {
  const b = n as unknown as Record<string, unknown>;
  const out: AnimationPose = { opacity: finite(b.opacity) ? b.opacity : 1 };
  for (const k of ['width', 'height', 'letterSpacing'] as const) if (finite(b[k])) out[k] = b[k];
  if (finite(b.radius) || (Array.isArray(b.radius) && b.radius.every(finite))) out.radius = b.radius as never;
  if (Array.isArray(b.shadows)) out.shadows = b.shadows as never;
  return out;
}

/** Combined pose of several animations: array order wins (CSS cascade). `composition: 'add'` adds to what is below it. */
export function evaluateAnimations(list: readonly ResolvedAnimation[], timeMs?: number, rest: AnimationPose = {}): AnimationPose {
  const out: AnimationPose = {};
  for (const a of list) {
    const pose = evaluateAnimation(a, timeMs);
    if (a.composition === 'add') {
      if (pose.translate && out.translate) pose.translate = [out.translate[0] + pose.translate[0], out.translate[1] + pose.translate[1]];
      if (pose.rotate !== undefined && out.rotate !== undefined) pose.rotate = addTurns(out.rotate, pose.rotate);
      if (pose.scale !== undefined && out.scale !== undefined) pose.scale = [pair(out.scale)[0] * pair(pose.scale)[0], pair(out.scale)[1] * pair(pose.scale)[1]];
      if (pose.skew && out.skew) pose.skew = [out.skew[0] + pose.skew[0], out.skew[1] + pose.skew[1]];
      if (pose.matrix && out.matrix) {
        const m = multiply(out.matrix, pose.matrix);
        pose.matrix = (out.matrix.length === 16 || pose.matrix.length === 16 ? m : [m[0]!, m[1]!, m[4]!, m[5]!, m[12]!, m[13]!]) as never;
      }
      const under = { ...rest, ...out };
      if (pose.opacity !== undefined && under.opacity !== undefined) pose.opacity = Math.min(1, Math.max(0, under.opacity + pose.opacity));
      for (const k of ['width', 'height', 'letterSpacing'] as const) if (pose[k] !== undefined && under[k] !== undefined) pose[k] = under[k]! + pose[k]!;
      if (pose.radius !== undefined && under.radius !== undefined) pose.radius = corners(under.radius).map((v, i) => v + corners(pose.radius!)[i]!) as never;
      if (pose.shadows && under.shadows) pose.shadows = [...under.shadows, ...pose.shadows] as never;
      for (const [k, join] of Object.entries(addFilter)) {
        const key = k as 'blur';
        if (pose[key] !== undefined && out[key] !== undefined) pose[key] = join(out[key]!, pose[key]!);
      }
    }
    Object.assign(out, pose);
  }
  return out;
}

/** For the live browser: whether a node has an inView trigger that needs an observer. */
export function hasInViewAnimations(nodes: Readonly<Record<string, readonly ResolvedAnimation[]>>): boolean {
  return Object.values(nodes).some((list) => list.some((a) => a.trigger === 'inView'));
}
