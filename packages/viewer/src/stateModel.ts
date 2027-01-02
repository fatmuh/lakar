// Pure model of the States section (plan-states-editor): the switches of a board, how a layer looks per state, and the ops for
// every edit. Everything on screen is named by people, so a renamed or removed state is followed through the whole board: its
// layers, the overrides of its instances and breakpoints, and the components it shows.
import {
  resolveDocument,
  STATE_STYLES_MAX,
  SWITCH_NAME_MAX,
  SWITCH_STATES_MAX,
  SWITCH_STATES_MIN,
  SWITCHES_MAX,
  type DocOp,
  type Interaction,
  type KeyframeProps,
  type LakarDocument,
  type StateStyle,
  type Switch,
} from '@lakar/schema';
import { effectiveNode, isComposite } from './componentModel.js';

export type Raw = Record<string, unknown> & { id: string; name: string; type: string };
/** The ops of one commit, and its name in the history. */
export type Built = { ops: DocOp[]; label: string };
/** An edit that cannot be made, with the reason for the person. */
export type Refused = { error: string };
export type Result = Built | Refused;
export const refused = (r: object): r is Refused => 'error' in r;

/** States shown on a board's canvas while editing, by switch id; a switch that is not listed shows its first state. */
export type StatePreview = { boardId: string; states: Readonly<Record<string, string>> };

type Looks = readonly StateStyle[];
type Actions = readonly Interaction[];
type Overrides = Record<string, Record<string, unknown>>;

// ---- reading ----

const rootsOf = (doc: LakarDocument): Raw[] => doc.pages.flatMap((p) => p.children as unknown as Raw[]);
export const kidsOf = (n: Raw): Raw[] => (Array.isArray(n.children) ? (n.children as Raw[]) : []);
const slotsOf = (n: Raw): Raw[] => (n.type === 'instance' ? Object.values((n.slots ?? {}) as Record<string, Raw[]>).flat() : []);
/** `n` and every stored layer inside it, slot content included. */
export function* walkStored(n: Raw): Generator<Raw> {
  yield n;
  for (const c of [...kidsOf(n), ...slotsOf(n)]) yield* walkStored(c);
}
const breakpointOf = (b: Raw | undefined) => b?.breakpoint as { baseId: string; overrides?: Overrides } | undefined;
const switchesOf = (b: Raw | undefined): Switch[] => (b?.switches as Switch[] | undefined) ?? [];

/** A stored layer or board by id. */
export function storedNode(doc: LakarDocument, id: string): Raw | undefined {
  for (const root of rootsOf(doc)) for (const n of walkStored(root)) if (n.id === id) return n;
  return undefined;
}

/** The board an address is on (the board itself included); undefined for free layers. */
export function boardOf(doc: LakarDocument, address: string): Raw | undefined {
  const id = address.split('/')[0]!;
  for (const root of rootsOf(doc)) {
    if (root.type !== 'board') continue;
    for (const n of walkStored(root)) if (n.id === id) return root;
  }
  return undefined;
}

/** The board that stores the switches `board` shows: itself, or its base for a breakpoint without switches of its own. */
export function switchOwner(doc: LakarDocument, board: Raw): Raw {
  const bp = breakpointOf(board);
  return bp && board.switches === undefined ? (rootsOf(doc).find((b) => b.id === bp.baseId) ?? board) : board;
}
export const boardSwitches = (doc: LakarDocument, board: Raw | undefined): Switch[] => (board ? switchesOf(switchOwner(doc, board)) : []);
export const firstState = (s: Switch): string => s.initial ?? s.states[0]!;
/** The states a preview shows that are not the ones a board starts in. */
export function otherStates(doc: LakarDocument, preview: StatePreview | undefined): string[] {
  const board = preview && boardOf(doc, preview.boardId);
  return boardSwitches(doc, board).flatMap((s) => {
    const shown = Object.hasOwn(preview!.states, s.id) ? preview!.states[s.id]! : undefined;
    return shown !== undefined && s.states.includes(shown) && shown !== firstState(s) ? [shown] : [];
  });
}

/** The state looks of a layer as they apply: with the overrides of an instance or a breakpoint copy. */
export function looksAt(doc: LakarDocument, address: string, stored: Raw | undefined): StateStyle[] {
  const n = isComposite(address) || stored?.type === 'instance' ? effectiveNode(doc, address) : stored;
  return (n?.stateStyles as StateStyle[] | undefined) ?? [];
}

/** Every layer with the values people see (tokens, overrides and masters applied), by address; worked out when first asked. */
export function shownLayers(doc: LakarDocument): (address: string) => Raw | undefined {
  let all: Map<string, Raw> | undefined;
  return (address) => {
    if (!all) {
      all = new Map();
      try {
        for (const root of rootsOf(resolveDocument(doc) as unknown as LakarDocument)) for (const n of walkStored(root)) all.set(n.id, n);
      } catch {
        // A document that cannot be resolved has no values to show.
      }
    }
    return all.get(address);
  };
}

/** No color at all, as a color: a look can move to and from it. */
const CLEAR = '#FFFFFF00';
/** What a layer of `shownLayers` has now for a value of a look; undefined when a look cannot say it (a gradient). `box` is its measured size. */
export function valueNow(n: Raw, prop: keyof KeyframeProps, box?: { w: number; h: number }): KeyframeProps[keyof KeyframeProps] {
  const px = (v: number) => Math.round(v * 100) / 100;
  switch (prop) {
    case 'fill': {
      if (n.type === 'text' || n.type === 'icon') return undefined;
      const fills = (n.fills as { type: string; color?: string }[] | undefined) ?? [];
      return fills.length ? (fills.length === 1 && fills[0]!.type === 'solid' ? fills[0]!.color : undefined) : CLEAR;
    }
    case 'color':
      return n.color as string | undefined;
    case 'strokeColor':
      return (n.stroke as { color?: string } | undefined)?.color;
    case 'shadows':
      return ((n.shadows as KeyframeProps['shadows']) ?? []).slice(0, 8);
    case 'radius':
    case 'blur':
    case 'letterSpacing':
      return (n[prop] as number | undefined) ?? 0;
    case 'width':
    case 'height': {
      const v = n[prop];
      const measured = box && (prop === 'width' ? box.w : box.h);
      return typeof v === 'number' ? v : measured ? px(measured) : undefined;
    }
    case 'brightness':
    case 'contrast':
    case 'saturate':
    case 'grayscale':
    case 'hueRotate':
      return (n.filters as { type: string; value?: number }[] | undefined)?.find((f) => f.type === prop)?.value;
    default:
      return undefined;
  }
}

// ---- names ----

const unique = (base: string, taken: readonly string[], join = ' '): string => {
  if (!taken.includes(base)) return base;
  let n = 2;
  while (taken.includes(`${base}${join}${n}`)) n++;
  return `${base}${join}${n}`;
};
/** Id for a new switch, from its name. People never see it. */
function switchId(name: string, list: readonly Switch[]): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24) || 'states';
  return unique(slug, list.map((s) => s.id), '-');
}
/** Names for a list of states: trimmed, never empty, never twice. */
export function stateNames(names: readonly string[]): string[] {
  const out: string[] = [];
  names.forEach((raw, i) => out.push(unique(raw.replace(/\s+/g, ' ').trim().slice(0, SWITCH_NAME_MAX - 8) || String(i + 1), out)));
  return out;
}
/** Why `name` cannot be the new name of `state`; undefined when it can. */
export function stateNameProblem(sw: Switch, state: string, name: string): string | undefined {
  const t = name.trim();
  if (!t) return 'A state needs a name.';
  if (t.length > SWITCH_NAME_MAX) return `A state name can have up to ${SWITCH_NAME_MAX} characters.`;
  return t !== state && sw.states.includes(t) ? `There is already a state named “${t}”.` : undefined;
}

// ---- switches of a board ----

const writeSwitches = (owner: Raw, next: readonly Switch[]): DocOp => ({ op: 'update', id: owner.id, patch: { switches: next.length ? next : null } });
const replaceSwitch = (owner: Raw, id: string, change: (s: Switch) => Switch): DocOp => writeSwitches(owner, switchesOf(owner).map((s) => (s.id === id ? change(s) : s)));
/** A copy without the keys that are undefined (or only say what is so anyway). */
const tidy = (s: { [K in keyof Switch]: Switch[K] | undefined }): Switch => {
  const out: Record<string, unknown> = { id: s.id, name: s.name, states: s.states };
  if (s.initial !== undefined && s.initial !== s.states![0]) out.initial = s.initial;
  if (s.loop) out.loop = true;
  if (s.autoMs !== undefined) out.autoMs = s.autoMs;
  return out as Switch;
};

/** Why `board` cannot get one more set of states; undefined when it can. */
export const addSwitchProblem = (doc: LakarDocument, board: Raw): string | undefined =>
  boardSwitches(doc, board).length >= SWITCHES_MAX ? `A board can have up to ${SWITCHES_MAX} sets of states.` : undefined;

/** A new switch for `board` with a name and id nobody has yet, and the op that stores it. */
export function newSwitch(doc: LakarDocument, board: Raw, name: string, states: readonly string[], more: Partial<Switch> = {}): { sw: Switch; op: DocOp } | Refused {
  const problem = addSwitchProblem(doc, board);
  if (problem) return { error: problem };
  const owner = switchOwner(doc, board);
  const list = switchesOf(owner);
  const title = unique(name.slice(0, SWITCH_NAME_MAX - 8), list.map((s) => s.name));
  const sw = tidy({ ...more, id: switchId(title, list), name: title, states: [...states] } as Switch);
  return { sw, op: writeSwitches(owner, [...list, sw]) };
}

export function addSwitch(doc: LakarDocument, board: Raw): (Built & { sw: Switch }) | Refused {
  const made = newSwitch(doc, board, 'States', ['1', '2']);
  return 'error' in made ? made : { ops: [made.op], label: 'Add states', sw: made.sw };
}

export function renameSwitch(doc: LakarDocument, board: Raw, id: string, name: string): Result {
  const t = name.trim();
  if (!t) return { error: 'The states need a name.' };
  if (t.length > SWITCH_NAME_MAX) return { error: `A name can have up to ${SWITCH_NAME_MAX} characters.` };
  return { ops: [replaceSwitch(switchOwner(doc, board), id, (s) => ({ ...s, name: t }))], label: `Rename states to ${t}` };
}

/** Change what a switch does by itself; undefined takes a setting away. */
export const patchSwitch = (doc: LakarDocument, board: Raw, id: string, patch: { initial?: string | undefined; loop?: boolean | undefined; autoMs?: number | undefined }, label: string): Built => ({
  ops: [replaceSwitch(switchOwner(doc, board), id, (s) => tidy({ ...s, ...patch } as Switch))],
  label,
});

export function addState(doc: LakarDocument, board: Raw, id: string): (Built & { state: string }) | Refused {
  const s = boardSwitches(doc, board).find((x) => x.id === id);
  if (!s) return { error: 'These states are gone.' };
  if (s.states.length >= SWITCH_STATES_MAX) return { error: `There can be up to ${SWITCH_STATES_MAX} states.` };
  let n = s.states.length + 1;
  while (s.states.includes(String(n))) n++;
  const state = String(n);
  return { ops: [replaceSwitch(switchOwner(doc, board), id, (x) => ({ ...x, states: [...x.states, state] }))], label: 'Add state', state };
}

/** Move a state one place earlier or later. What is shown first does not change with it. */
export function moveState(doc: LakarDocument, board: Raw, id: string, state: string, by: -1 | 1): Built | undefined {
  const s = boardSwitches(doc, board).find((x) => x.id === id);
  const at = s ? s.states.indexOf(state) : -1;
  if (!s || at < 0 || at + by < 0 || at + by >= s.states.length) return undefined;
  const states = s.states.filter((x) => x !== state);
  states.splice(at + by, 0, state);
  return { ops: [replaceSwitch(switchOwner(doc, board), id, (x) => tidy({ ...x, states, initial: firstState(x) }))], label: `Move state ${state}` };
}

// ---- following a change through the board ----

type Follow = { looks: (list: Looks) => Looks; actions: (list: Actions) => Actions };
/** Keeps the list itself when nothing in it changes, so untouched layers get no op. */
const mapList = <T>(list: readonly T[], f: (x: T) => T | undefined): readonly T[] => {
  const next = list.map(f);
  return next.every((x, i) => x === list[i]) ? list : next.filter((x): x is T => x !== undefined);
};

/** Every master a stored tree shows, directly or through other instances, by id. */
function mastersShown(roots: readonly Raw[], all: ReadonlyMap<string, Raw>, sets: ReadonlyMap<string, Raw[]>): Set<string> {
  const seen = new Set<string>();
  const look = (root: Raw) => {
    for (const n of walkStored(root)) {
      if (n.type !== 'instance') continue;
      const anchor = all.get(n.componentId as string);
      const set = (anchor?.variantOf as { set: string } | undefined)?.set;
      for (const m of set ? (sets.get(set) ?? []) : anchor ? [anchor] : []) {
        if (seen.has(m.id)) continue;
        seen.add(m.id);
        look(m);
      }
    }
  };
  roots.forEach(look);
  return seen;
}

/**
 * Ops that apply `f` to every look and click that follows switch `id` of `owner`. A component stored elsewhere is changed in
 * its master, unless another board with a switch of that id shows it too: then this board gets overrides.
 */
function followOps(doc: LakarDocument, owner: Raw, id: string, f: Follow): DocOp[] {
  const copy = structuredClone(doc) as LakarDocument;
  const roots = rootsOf(copy);
  const boards = roots.filter((b) => b.type === 'board');
  const masters = new Map<string, Raw>();
  const sets = new Map<string, Raw[]>();
  for (const root of roots) {
    for (const n of walkStored(root)) {
      if (n.type === 'board' || n.type === 'instance' || (n.component === undefined && n.variantOf === undefined)) continue;
      masters.set(n.id, n);
      const set = (n.variantOf as { set: string } | undefined)?.set;
      if (set) sets.set(set, [...(sets.get(set) ?? []), n]);
    }
  }
  const follows = (b: Raw) => switchOwner(copy, b).id === owner.id;
  const mine = boards.filter(follows);
  const shownBy = (list: readonly Raw[]) => mastersShown(list.map((b) => boards.find((x) => x.id === breakpointOf(b)?.baseId) ?? b), masters, sets);
  const others = boards.filter((b) => !follows(b) && boardSwitches(copy, b).some((s) => s.id === id));
  const elsewhere = shownBy(others);
  for (const b of others) for (const n of walkStored(b)) elsewhere.add(n.id);

  const ops: DocOp[] = [];
  /** Both lists of one layer or override entry, changed in place; what changed, as a patch. */
  const change = (bag: Record<string, unknown>): Record<string, unknown> | undefined => {
    const patch: Record<string, unknown> = {};
    for (const [key, run] of [['stateStyles', f.looks], ['interactions', f.actions]] as const) {
      const before = bag[key];
      if (!Array.isArray(before)) continue;
      const after = run(before as never) as readonly unknown[];
      if (after === before) continue;
      patch[key] = after.length ? after : null;
      bag[key] = patch[key];
    }
    return Object.keys(patch).length ? patch : undefined;
  };
  const changeMap = (map: Overrides | undefined): boolean => Object.values(map ?? {}).map((entry) => change(entry) !== undefined).some(Boolean);
  const visit = (n: Raw) => {
    if (n.type !== 'instance') {
      const patch = change(n);
      if (patch) ops.push({ op: 'update', id: n.id, patch });
      return;
    }
    const cid = n.componentId as string;
    const overrides = (n.overrides ?? {}) as Overrides;
    // Looks stored on the instance itself can only be changed through the override of its root.
    if (Array.isArray(n.stateStyles) && overrides[cid]?.stateStyles === undefined && f.looks(n.stateStyles as Looks) !== n.stateStyles) {
      n.overrides = overrides;
      overrides[cid] = { ...overrides[cid], stateStyles: n.stateStyles };
    }
    const own = change({ interactions: n.interactions });
    const patch: Record<string, unknown> = { ...own, ...(changeMap(overrides) ? { overrides } : {}) };
    if (own) n.interactions = own.interactions ?? undefined;
    if (Object.keys(patch).length) ops.push({ op: 'update', id: n.id, patch });
  };

  const done = new Set<string>();
  const visitAll = (root: Raw) => {
    for (const n of walkStored(root)) {
      if (done.has(n.id)) continue;
      done.add(n.id);
      visit(n);
    }
  };
  for (const b of mine) {
    visitAll(b);
    const bp = breakpointOf(b);
    if (bp && changeMap(bp.overrides)) ops.push({ op: 'update', id: b.id, patch: { breakpoint: bp } });
  }
  for (const m of shownBy(mine)) if (!elsewhere.has(m)) visitAll(masters.get(m)!);

  // What is left comes from a layer that is not ours to change: an override on this board says it.
  const instances = new Map(mine.flatMap((b) => [...walkStored(b)].filter((n) => n.type === 'instance').map((n) => [n.id, n] as const)));
  try {
    const expanded = rootsOf(resolveDocument(copy) as unknown as LakarDocument);
    for (const b of expanded) {
      if (!mine.some((m) => m.id === b.id)) continue;
      for (const n of walkStored(b)) {
        const patch = change(n);
        if (!patch) continue;
        const inst = instances.get(n.id);
        if (!inst) ops.push({ op: 'update', id: n.id, patch });
        else {
          // `interactions` on an instance are its own, next to those of the component; the root override replaces the latter.
          const cid = inst.componentId as string;
          const overrides = { ...((inst.overrides ?? {}) as Overrides) };
          overrides[cid] = { ...overrides[cid], ...patch };
          ops.push({ op: 'update', id: n.id, patch: { overrides } });
        }
      }
    }
  } catch {
    // A document with broken instances still gets every stored change.
  }
  return ops;
}

const renameIn = (states: readonly string[], from: string, to: string): string[] => states.map((s) => (s === from ? to : s));

/** Rename a state; looks, clicks and the first state follow in the same commit. */
export function renameState(doc: LakarDocument, board: Raw, id: string, from: string, name: string): Result {
  const s = boardSwitches(doc, board).find((x) => x.id === id);
  if (!s || !s.states.includes(from)) return { error: 'This state is gone.' };
  const problem = stateNameProblem(s, from, name);
  if (problem) return { error: problem };
  const to = name.trim();
  const owner = switchOwner(doc, board);
  return {
    ops: [
      replaceSwitch(owner, id, (x) => ({ ...x, states: renameIn(x.states, from, to), ...(x.initial === from ? { initial: to } : {}) })),
      ...followOps(doc, owner, id, {
        looks: (list) => mapList(list, (l) => (l.switch === id && l.states.includes(from) ? { ...l, states: [...new Set(renameIn(l.states, from, to))] } : l)),
        actions: (list) => mapList(list, (i) => (i.action.kind === 'setSwitch' && i.action.switchId === id && i.action.to === from ? { ...i, action: { ...i.action, to } } : i)),
      }),
    ],
    label: `Rename state ${from} to ${to}`,
  };
}

/** Remove a state, with the looks and clicks that only named it. */
export function removeState(doc: LakarDocument, board: Raw, id: string, state: string): Result {
  const s = boardSwitches(doc, board).find((x) => x.id === id);
  if (!s || !s.states.includes(state)) return { error: 'This state is gone.' };
  if (s.states.length <= SWITCH_STATES_MIN) return { error: `There are always at least ${SWITCH_STATES_MIN} states.` };
  const owner = switchOwner(doc, board);
  return {
    ops: [
      replaceSwitch(owner, id, (x) => tidy({ ...x, states: x.states.filter((n) => n !== state), initial: x.initial === state ? undefined : x.initial })),
      ...followOps(doc, owner, id, {
        looks: (list) =>
          mapList(list, (l) => {
            if (l.switch !== id || !l.states.includes(state)) return l;
            const states = l.states.filter((n) => n !== state);
            return states.length ? { ...l, states } : undefined;
          }),
        actions: (list) => mapList(list, (i) => (i.action.kind === 'setSwitch' && i.action.switchId === id && i.action.to === state ? undefined : i)),
      }),
    ],
    label: `Delete state ${state}`,
  };
}

/** Remove a switch, with every look and click that follows it. */
export function removeSwitch(doc: LakarDocument, board: Raw, id: string): Result {
  const owner = switchOwner(doc, board);
  const s = switchesOf(owner).find((x) => x.id === id);
  if (!s) return { error: 'These states are gone.' };
  return {
    ops: [
      writeSwitches(owner, switchesOf(owner).filter((x) => x.id !== id)),
      ...followOps(doc, owner, id, {
        looks: (list) => mapList(list, (l) => (l.switch === id ? undefined : l)),
        actions: (list) => mapList(list, (i) => (i.action.kind === 'setSwitch' && i.action.switchId === id ? undefined : i)),
      }),
    ],
    label: `Delete ${s.name}`,
  };
}

// ---- the look of one layer in one state ----

export type Look = Pick<StateStyle, 'props' | 'hidden' | 'durationMs' | 'delayMs' | 'easing'>;
const names = (l: StateStyle, id: string, state: string) => l.switch === id && l.states.includes(state);

/** What the layer's entries say together for one state (a later entry wins per value); undefined when none names it. */
export function lookIn(list: Looks, id: string, state: string): Look | undefined {
  const hits = list.filter((l) => names(l, id, state));
  if (!hits.length) return undefined;
  const props = Object.assign({}, ...hits.map((l) => l.props ?? {})) as KeyframeProps;
  const last = hits[hits.length - 1]!;
  return {
    ...(Object.keys(props).length ? { props } : {}),
    ...(hits.some((l) => l.hidden) ? { hidden: true as const } : {}),
    ...(last.durationMs !== undefined ? { durationMs: last.durationMs } : {}),
    ...(last.delayMs !== undefined ? { delayMs: last.delayMs } : {}),
    ...(last.easing !== undefined ? { easing: last.easing } : {}),
  };
}

/** `list` with the look of exactly one state replaced: entries that name other states too keep those. */
export function withLook(list: Looks, id: string, state: string, next: Look | undefined): StateStyle[] | Refused {
  let at = -1;
  const out: StateStyle[] = [];
  for (const l of list) {
    if (!names(l, id, state)) {
      out.push(l);
      continue;
    }
    const states = l.states.filter((s) => s !== state);
    if (states.length) out.push({ ...l, states });
    at = out.length;
  }
  if (!next || (!next.hidden && !Object.keys(next.props ?? {}).length)) return out;
  const { props, ...rest } = next;
  const entry: StateStyle = { switch: id, states: [state], ...(props && Object.keys(props).length ? { props } : {}), ...rest };
  out.splice(at < 0 ? out.length : at, 0, entry);
  return out.length > STATE_STYLES_MAX ? { error: `A layer can look different in up to ${STATE_STYLES_MAX} places.` } : out;
}

/** Write a layer's looks. On an instance or a breakpoint copy this becomes an override (core decides, like other edits). */
export const looksOp = (address: string, list: Looks): DocOp => ({ op: 'update', id: address, patch: { stateStyles: list.length ? list : null } });

/** Change how the layer at `address` looks in `state` of switch `id`; both must still be there in `doc`. */
export function setLook(doc: LakarDocument, board: Raw, address: string, id: string, state: string, change: (look: Look) => Look | undefined, label: string): Result {
  if (!boardSwitches(doc, board).find((s) => s.id === id)?.states.includes(state)) return { error: `“${state}” was renamed or removed, so the change was not saved.` };
  const list = looksAt(doc, address, storedNode(doc, address));
  const next = withLook(list, id, state, change(lookIn(list, id, state) ?? {}));
  return refused(next) ? next : { ops: [looksOp(address, next)], label };
}
