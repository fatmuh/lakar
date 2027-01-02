// Looks per switch state (v27) → CSS for one layer. The board element carries the current states in one attribute
// (`data-lakar-sw="tabs:1 menu:0"`), and each look is a rule that matches one or more of its words. After a change the
// driver adds a word for the state that was left (`<tabs:0`), which times the way back to the layer's own look and lets a
// panel that was hidden fade in. Nothing here runs for a board without switches.
import type { AnimationEasing, AnyNode, KeyframeProps, StateStyle } from '@lakar/schema';
import type { CssDecl } from './css.js';
import { MOTION_PARTS, type MotionPart, type NodeMotion } from './animation-css.js';

/** Board attribute with the state of every switch. */
export const SWITCH_ATTR = 'data-lakar-sw';
/** Same defaults as `STATE_DURATION_DEFAULT` in @lakar/schema and the easing of animations. */
const DURATION_MS = 300;
const EASING: AnimationEasing = 'easeOut';
/** Rules for values that share a CSS property, per layer. */
const COMBINATIONS_MAX = 256;

/** The states of every switch of a board, by id. */
export type SwitchTable = ReadonlyMap<string, readonly string[]>;
export const switchTable = (board: unknown): SwitchTable =>
  new Map(((board as { switches?: readonly { id: string; states: readonly string[] }[] }).switches ?? []).map((s) => [s.id, s.states]));

/** One look of a layer with its states as indexes; `steps` so `NodeMotion` can read it like an animation. */
export type StateLook = { entry: StateStyle; states: number[]; steps: { offset: number; props: KeyframeProps }[] };
/** The looks of a layer that can show on this board: entries for a switch or states it does not have are left out. */
export function looksOf(node: AnyNode, switches: SwitchTable): StateLook[] {
  return ((node as { stateStyles?: readonly StateStyle[] }).stateStyles ?? []).flatMap((entry) => {
    const names = switches.get(entry.switch) ?? [];
    const states = [...new Set(entry.states.map((s) => names.indexOf(s)))].filter((i) => i >= 0);
    return states.length ? [{ entry, states, steps: entry.props ? [{ offset: 1, props: entry.props }] : [] }] : [];
  });
}

/** A hover look (`revert`) of the same layer: its values, and its selector with the board condition `on` in front. */
export type HoverLook = { props: KeyframeProps; selector: (part: MotionPart, on: string) => string };

const oneOf = (words: readonly string[]): string => {
  const list = words.map((w) => `[${SWITCH_ATTR}~="${w}"]`);
  return list.length === 1 ? list[0]! : `:is(${list.join(',')})`;
};
const important = (decls: readonly CssDecl[]) => decls.map(([p, v]) => `${p}:${v}!important`);

/** Every value any of the looks sets, for lining up CSS lists; of two lists the longer one. */
export function allProps(list: readonly KeyframeProps[]): KeyframeProps {
  const out: Record<string, unknown> = {};
  for (const props of list) for (const [k, v] of Object.entries(props)) if (!Array.isArray(out[k]) || !Array.isArray(v) || v.length > (out[k] as unknown[]).length) out[k] = v;
  return out as KeyframeProps;
}

export type StateCss = {
  /** Rules before the hover rules, and after them. */
  rules: string[];
  after: string[];
  /** Per part: the timing of each property that moves, as the value to put in `transition` (empty without `animate`). */
  timings: Partial<Record<MotionPart, Map<string, string>>>;
  /** Extra declarations for the layer's own rule. */
  base: CssDecl[];
  /** Custom property that carries the timing of a CSS property, for hover rules that want their own. */
  variable: (prop: string) => string | undefined;
  overflow: boolean;
};

/**
 * Compile the looks of one layer. `animate`: with transitions, fades and click-through, as while playing; without it only
 * the values. `also`: every value the states and hovers of the layer use (`allProps`).
 */
export function stateCss(o: {
  node: AnyNode;
  looks: readonly StateLook[];
  hovers: readonly HoverLook[];
  motion: NodeMotion;
  also: KeyframeProps;
  name: string;
  select: (part: MotionPart) => string;
  easing: (e: AnimationEasing) => string;
  animate: boolean;
}): StateCss {
  const { looks, motion, also, select, animate } = o;
  const words = (l: StateLook, left = false) => l.states.map((i) => `${left ? '<' : ''}${l.entry.switch}:${i}`);
  const timing = (e: StateStyle) => `${e.durationMs ?? DURATION_MS}ms ${o.easing(e.easing ?? EASING)} ${e.delayMs ?? 0}ms`;
  const styles = looks.map((l) => (l.entry.props ? motion.state(l.entry.props, also) : {}));
  const fades = (l: StateLook) => l.entry.hidden === true && (l.entry.durationMs ?? DURATION_MS) > 0;

  // --- timing: one custom property per moving CSS property, set by the look that is arrived at or left -----------------
  const names = new Map<string, string>();
  const timings: StateCss['timings'] = {};
  const moving = (l: StateLook, i: number): string[] => [...new Set([...MOTION_PARTS.flatMap((p) => (styles[i]![p] ?? []).map(([q]) => q)), ...(fades(l) ? ['opacity'] : [])])];
  const time = (l: StateLook, i: number): string[] => moving(l, i).map((p) => `${names.get(p)}:${timing(l.entry)}`);
  if (animate) {
    looks.forEach((l, i) => {
      for (const p of moving(l, i)) if (!names.has(p)) names.set(p, `--${o.name}-t${names.size}`);
      for (const part of MOTION_PARTS) for (const [p] of styles[i]![part] ?? []) (timings[part] ??= new Map()).set(p, `var(${names.get(p)},${timing(l.entry)})`);
      if (fades(l)) (timings.self ??= new Map()).set('opacity', `var(${names.get('opacity')},${timing(l.entry)})`);
    });
  }

  // --- a layer faded out completely lets clicks through; `inherit`, not `auto`, because its parent may be faded out too --
  const own = (o.node as { opacity?: unknown }).opacity === 0;
  const clickThrough = animate && looks.some((l) => l.entry.props?.opacity !== undefined) && (own || looks.some((l) => l.entry.props?.opacity === 0));
  const pointer = (props: KeyframeProps | undefined): string[] => (clickThrough && props?.opacity !== undefined ? [`pointer-events:${props.opacity === 0 ? 'none' : 'inherit'}`] : []);

  const rules: string[] = [];
  const rule = (on: string, part: MotionPart, decls: readonly string[]) => {
    if (decls.length) rules.push(`${on} ${select(part)}{${decls.join(';')}}`);
  };
  if (animate) looks.forEach((l, i) => rule(oneOf(words(l, true)), 'self', time(l, i)));
  looks.forEach((l, i) => {
    for (const part of MOTION_PARTS) {
      rule(oneOf(words(l)), part, [
        ...important(styles[i]![part] ?? []),
        ...(part === 'self' ? [...pointer(l.entry.props), ...(l.entry.hidden ? ['display:none!important'] : []), ...(animate ? time(l, i) : [])] : []),
      ]);
    }
  });
  if (animate) for (const l of looks) if (fades(l)) rules.push(`@starting-style{${oneOf(words(l, true))} ${select('self')}{opacity:0!important}}`);

  // --- several looks at once that share a CSS property (blur and brightness are both `filter`): spell out the sum --------
  const after: string[] = [];
  const found: { size: number; hover: boolean; css: string }[] = [];
  let overflow = false;
  type Member = { props: KeyframeProps; look?: StateLook; hover?: HoverLook };
  const members: Member[] = [...looks.flatMap((look) => (look.entry.props ? [{ props: look.entry.props, look }] : [])), ...o.hovers.map((hover) => ({ props: hover.props, hover }))];
  for (const family of motion.families()) {
    const pick = (p: KeyframeProps) => Object.fromEntries(family.flatMap((k) => (p[k] === undefined ? [] : [[k, p[k]]]))) as KeyframeProps;
    const touching = members.map((m) => ({ ...m, props: pick(m.props) })).filter((m) => Object.keys(m.props).length);
    if (new Set(touching.flatMap((m) => Object.keys(m.props))).size < 2) continue;
    const grow = (from: number, sum: KeyframeProps, size: number, on: ReadonlyMap<string, readonly number[]>, hover: HoverLook | undefined) => {
      for (let i = from; i < touching.length; i++) {
        const m = touching[i]!;
        if (m.hover && (hover || !size)) continue;
        const next = new Map(on);
        if (m.look) {
          const before = on.get(m.look.entry.switch);
          const both = before ? m.look.states.filter((s) => before.includes(s)) : m.look.states;
          if (!both.length) continue;
          next.set(m.look.entry.switch, both);
        }
        const all = { ...sum, ...m.props };
        if (size) {
          if (found.length >= COMBINATIONS_MAX) {
            overflow = true;
            return;
          }
          // `:where` keeps the weight of a plain state rule, so order alone decides.
          const board = `[${SWITCH_ATTR}]:where(${[...next].map(([id, states]) => oneOf(states.map((s) => `${id}:${s}`))).join('')})`;
          const decls = motion.state(all, also);
          for (const part of MOTION_PARTS) {
            if (!decls[part]?.length) continue;
            const over = m.hover ?? hover;
            found.push({ size, hover: over !== undefined, css: `${over ? over.selector(part, board) : `${board} ${select(part)}`}{${important(decls[part]).join(';')}}` });
          }
        }
        grow(i + 1, all, size + 1, next, m.hover ?? hover);
      }
    };
    grow(0, {}, 0, new Map(), undefined);
  }
  for (const f of found.sort((a, b) => a.size - b.size)) (f.hover ? after : rules).push(f.css);

  return { rules, after, timings, base: clickThrough && own ? [['pointer-events', 'none']] : [], variable: (p) => names.get(p), overflow };
}
