// Interactive states (v27): a board holds named switches with a list of states, and any layer can look different while a
// switch is in one of them. The pure helpers here say what shows first (`switchStart`: code and SVG export;
// `activeStateStyles`: code export), and which layer a `scrollTo` means (`scrollTarget`: the players, detach and the flow
// analysis). `switchNext` is the reference for the players: they run the switch driver of render, which keeps its own copy
// because its dist runs in a browser page without a bundler (`render/src/switch-driver.ts`; a test compares the two).
import { z } from 'zod';
import { ANIMATION_TIME_MAX, AnimationEasing, KeyframeProps } from './animation.js';

export const SWITCH_ID_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;
export const SWITCHES_MAX = 64;
export const SWITCH_STATES_MIN = 2;
export const SWITCH_STATES_MAX = 50;
export const SWITCH_NAME_MAX = 120;
export const SWITCH_AUTO_MIN = 500;
export const SWITCH_AUTO_MAX = 600_000;
/** State looks on one layer. */
export const STATE_STYLES_MAX = 64;
/** Time to move to a state look that sets no `durationMs`. */
export const STATE_DURATION_DEFAULT = 300;

export const SwitchId = z.string().regex(SWITCH_ID_PATTERN, 'switch id: 1 to 32 letters, digits, "-" or "_", e.g. "tabs"');
export const SwitchState = z.string().min(1).max(SWITCH_NAME_MAX);

/** One switch of a board: always in exactly one of its `states`. */
export const Switch = z
  .object({
    id: SwitchId,
    name: z.string().min(1).max(SWITCH_NAME_MAX),
    states: z.array(SwitchState).min(SWITCH_STATES_MIN, `a switch needs at least ${SWITCH_STATES_MIN} states`).max(SWITCH_STATES_MAX),
    /** State shown first, and in every still image; the first one by default. */
    initial: SwitchState.optional(),
    /** `next` after the last state goes back to the first one (and `previous` the other way). */
    loop: z.boolean().optional(),
    /** Goes to the next state by itself after this long, while the board plays. */
    autoMs: z.number().int().min(SWITCH_AUTO_MIN).max(SWITCH_AUTO_MAX).optional(),
  })
  .strict()
  .superRefine((s, ctx) => {
    const seen = new Set<string>();
    s.states.forEach((name, i) => {
      if (seen.has(name)) ctx.addIssue({ code: 'custom', path: ['states', i], message: `switch ${s.id}: state ${JSON.stringify(name)} is listed more than once` });
      seen.add(name);
    });
    if (s.initial !== undefined && !seen.has(s.initial)) {
      ctx.addIssue({ code: 'custom', path: ['initial'], message: `switch ${s.id}: initial ${JSON.stringify(s.initial)} is not one of its states (${s.states.join(', ')})` });
    }
  });
export type Switch = z.infer<typeof Switch>;

export const Switches = z
  .array(Switch)
  .max(SWITCHES_MAX)
  .superRefine((list, ctx) => {
    const seen = new Set<string>();
    list.forEach((s, i) => {
      if (seen.has(s.id)) ctx.addIssue({ code: 'custom', path: [i, 'id'], message: `switch id ${JSON.stringify(s.id)} is used more than once on this board` });
      seen.add(s.id);
    });
  });
export type Switches = z.infer<typeof Switches>;

/**
 * How a layer looks while `switch` is in one of `states`. Where no entry matches, the layer keeps its own look. A switch
 * the board does not have is ignored, so a layer can be moved or reused anywhere.
 */
export const StateStyle = z
  .object({
    switch: SwitchId,
    states: z.array(SwitchState).min(1, 'stateStyles: name at least one state').max(SWITCH_STATES_MAX),
    props: KeyframeProps.optional(),
    /** Not shown in these states: takes no space and no clicks. */
    hidden: z.literal(true).optional(),
    /** Default 300; 0 = at once. */
    durationMs: z.number().int().min(0).max(ANIMATION_TIME_MAX).optional(),
    delayMs: z.number().int().min(0).max(ANIMATION_TIME_MAX).optional(),
    easing: AnimationEasing.optional(),
  })
  .strict()
  .refine((s) => s.props !== undefined || s.hidden !== undefined, 'stateStyles: an entry needs props or hidden:true');
export type StateStyle = z.infer<typeof StateStyle>;
export const StateStyles = z.array(StateStyle).max(STATE_STYLES_MAX);
export type StateStyles = z.infer<typeof StateStyles>;

/** The state each switch is in, by switch id. */
export type SwitchStates = Readonly<Record<string, string>>;
/** The part of a `setSwitch` action that says where to go. */
export type SwitchMove = { to?: string | undefined; step?: 'next' | 'previous' | undefined };

type SwitchLike = { readonly id: string; readonly states: readonly string[]; readonly initial?: string | undefined; readonly loop?: boolean | undefined };
type WithSwitches = { readonly id?: string | undefined; readonly switches?: readonly SwitchLike[] | undefined };

/** The state every switch of a board starts in. */
export const switchStart = (board: WithSwitches): SwitchStates => Object.fromEntries((board.switches ?? []).map((s) => [s.id, s.initial ?? s.states[0]!]));

/** The state after `move`. An unknown state, or a step past the end without `loop`, changes nothing. */
export function switchNext(sw: SwitchLike, state: string, move: SwitchMove): string {
  if (move.to !== undefined) return sw.states.includes(move.to) ? move.to : state;
  if (move.step === undefined) return state;
  const n = sw.states.length;
  const at = sw.states.indexOf(state) + (move.step === 'next' ? 1 : -1);
  return sw.states[sw.loop ? (at + n) % n : Math.min(n - 1, Math.max(0, at))] ?? state;
}

/** The entries of a layer that apply while the switches are in `shown`, in order (a later one wins). */
export const activeStateStyles = <S extends Pick<StateStyle, 'switch' | 'states'>>(list: readonly S[] | undefined, shown: SwitchStates): S[] =>
  (list ?? []).filter((s) => Object.hasOwn(shown, s.switch) && s.states.includes(shown[s.switch]!));

/**
 * Address of the layer a `scrollTo` action means. The document names a stored layer; on an instance or a breakpoint board
 * that layer is a copy, so the closest copy around the clicked layer (`from`) is tried first. The root of a copy has the
 * address of the instance or board itself; `isRoot(owner, nodeId)` tells when `nodeId` is that root (`copyRoots`).
 */
export function scrollTarget(from: string, nodeId: string, exists: (address: string) => boolean, isRoot: (owner: string, nodeId: string) => boolean): string | undefined {
  const owners = from.split('/');
  for (let n = owners.length; n >= 0; n--) {
    const owner = owners.slice(0, n).join('/');
    if (n && isRoot(owners[n - 1]!, nodeId) && exists(owner)) return owner;
    const address = [...owners.slice(0, n), nodeId].join('/');
    if (exists(address)) return address;
  }
  return undefined;
}
