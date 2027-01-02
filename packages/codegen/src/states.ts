// Switches (v27) in exported React code: which layers look different per state, what a click on a layer does, and the
// lines that start the script. Only boards get here, in a document where some board has switches; everything else shows the
// initial states (still.ts).
import { switchWords, type ClickAction } from '@lakar/render';
import { copyRoots, scrollTarget, type AnyNode, type Interaction, type LakarDocument, type StateStyle, type Switch } from '@lakar/schema';
import { layerName } from './names.js';
import type { CodegenWarning, StoredIndex } from './tree.js';

/** Names the layer a `scrollTo` click looks for. */
const ANCHOR_ATTR = 'data-lakar-anchor';
export const STATES_FILE = 'lakar-states';

export type StatesContext = {
  /** Switches of the exported board; empty when only other boards have them. */
  switches: readonly Switch[];
  /** Switches of every board in the document. */
  every: readonly Switch[];
  /**
   * Layers that belong to a component. Its file is the same whichever board is exported, so what these layers need is
   * decided over the switches of every board.
   */
  shared: (id: string) => boolean;
  /** What a click does, by layer id. */
  clicks: ReadonlyMap<string, ClickAction>;
  /** Layers that clicks scroll to, by id, with the names the clicks use. */
  anchors: ReadonlyMap<string, readonly string[]>;
};

const childrenOf = (n: AnyNode): readonly AnyNode[] => ('children' in n ? ((n as { children?: readonly AnyNode[] }).children ?? []) : []);

/** Switches of the exported layer: only a board has them. */
export const switchesOf = (root: AnyNode): readonly Switch[] | undefined => (root.type === 'board' && root.switches?.length ? root.switches : undefined);

/** Switches of every board in the document. */
export const everySwitch = (doc: LakarDocument): Switch[] => doc.pages.flatMap((p) => p.children).flatMap((b) => (b.type === 'board' ? (b.switches ?? []) : []));

/** The looks of a layer that its markup has to be ready for. */
export const looksFor = (n: AnyNode, s: StatesContext | undefined): StateStyle[] => looksHere(n, s && (s.shared(n.id) ? s.every : s.switches));

/** The looks of a layer that can show on this board. */
export const looksHere = (n: AnyNode, switches: readonly Switch[] | undefined): StateStyle[] =>
  switches ? ((n as { stateStyles?: StateStyle[] }).stateStyles ?? []).filter((l) => switches.some((s) => s.id === l.switch && l.states.some((name) => s.states.includes(name)))) : [];

/** Web, mail and phone links, and addresses without a scheme. Browsers skip control characters and spaces in a scheme. */
const isLink = (url: string): boolean => {
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(url.replace(/[\u0000-\u0020]/g, ''))?.[1];
  return scheme === undefined || /^(https?|mailto|tel)$/i.test(scheme);
};

/** The action as exported code runs it; undefined when it cannot, or when its switch or state is not on the board. */
function exported(i: Interaction, switches: readonly Switch[]): ClickAction | undefined {
  const a = i.action;
  if (a.kind === 'scrollTo') return { kind: a.kind, nodeId: a.nodeId };
  if (a.kind === 'openLink') return isLink(a.url) ? { kind: a.kind, url: a.url } : undefined;
  if (a.kind !== 'setSwitch') return undefined;
  const s = switches.find((x) => x.id === a.switchId);
  if (!s) return undefined;
  if (a.step !== undefined) return { kind: a.kind, switchId: s.id, step: a.step };
  return a.to !== undefined && s.states.includes(a.to) ? { kind: a.kind, switchId: s.id, to: a.to } : undefined;
}

const isClick = (i: Interaction) => i.trigger === 'click' || i.trigger === 'tap';

/** Interactions an instance has itself; they are not part of its expanded root. */
function instanceInteractions(id: string, stored: StoredIndex | undefined): readonly Interaction[] {
  const inst = stored?.get(id);
  return inst?.type === 'instance' ? ((inst.interactions as Interaction[] | undefined) ?? []) : [];
}

/**
 * Interactions of a layer, in the order Play asks them: those of an instance before those of its component. `stored` is
 * left out for the tree of a component, where every layer belongs to the component.
 */
function interactionsOf(n: AnyNode, stored: StoredIndex | undefined): readonly Interaction[] {
  const mine = instanceInteractions(n.id, stored);
  return [...mine, ...(n.interactions ?? []).filter((i) => !mine.some((o) => o.id === i.id))];
}

/** Ids of the layers that are part of an instance or a component under `root`. */
function sharedIds(root: AnyNode, stored: StoredIndex | undefined): ReadonlySet<string> {
  const out = new Set<string>();
  const walk = (n: AnyNode, inside: boolean) => {
    const here = inside || stored?.get(n.id)?.type === 'instance' || (n as { component?: unknown }).component !== undefined;
    if (here) out.add(n.id);
    childrenOf(n).forEach((c) => walk(c, here));
  };
  walk(root, false);
  return out;
}

/** `copyRoots` per document: components ask for it once per combination of their props. */
const rootsOf = new WeakMap<LakarDocument, ReturnType<typeof copyRoots>>();

/**
 * What the layers under `root` do on a board with `switches`. `stored`: the document's layers, for a whole board; without
 * it `root` is the tree of a component.
 */
export function statesContext(doc: LakarDocument, root: AnyNode, switches: readonly Switch[], every: readonly Switch[], stored: StoredIndex | undefined): StatesContext {
  const ids = new Set<string>();
  const inComponents = stored && sharedIds(root, stored);
  const shared = (id: string) => !inComponents || inComponents.has(id);
  const clicks = new Map<string, ClickAction>();
  /** `over`: the closest layer around with a click does something. */
  const walk = (n: AnyNode, over: boolean) => {
    ids.add(n.id);
    // As in Play, only the first click of a layer runs, and the layers around it do not get that click.
    const first = interactionsOf(n, stored).find(isClick);
    const action = first && exported(first, switches);
    const mine = first !== undefined && instanceInteractions(n.id, stored).includes(first);
    if (action) {
      if (switches.length || (shared(n.id) && !mine)) clicks.set(n.id, action);
    } else if (first) {
      // Only where something else would run: an action around it, or the one of the component an instance stands for.
      // Inside components that is not known here.
      const stops = mine ? over || (n.interactions ?? []).some(isClick) : over;
      if ((shared(n.id) && !mine) || (switches.length > 0 && stops)) clicks.set(n.id, { kind: 'none' });
    }
    for (const c of childrenOf(n)) walk(c, first ? action !== undefined : over);
  };
  walk(root, false);
  const anchors = new Map<string, string[]>();
  const isRoot = (owner: string, nodeId: string) => (rootsOf.get(doc) ?? rootsOf.set(doc, copyRoots(doc)).get(doc)!)(owner, nodeId);
  for (const [id, action] of clicks) {
    if (action.kind !== 'scrollTo') continue;
    const at = scrollTarget(id, action.nodeId, (x) => ids.has(x), isRoot);
    if (at === undefined || (!switches.length && !shared(at))) continue;
    const names = anchors.get(at) ?? anchors.set(at, []).get(at)!;
    if (!names.includes(action.nodeId)) names.push(action.nodeId);
  }
  return { switches, every, shared, clicks, anchors };
}

/** Attribute that names a scroll target, if `id` is one. Sorted, so copies of a layer agree. */
export const anchorAttr = (s: StatesContext, id: string): [string, string] | undefined => {
  const names = s.anchors.get(id);
  return names && [ANCHOR_ATTR, [...names].sort().join(' ')];
};

/** Value of the board's state attribute: the initial states. */
export const initialStates = (switches: readonly Switch[]): string => switchWords(switches);

/** One warning for everything on the board that Play does and the exported code does not. */
export function leftOutWarning(root: AnyNode, switches: readonly Switch[], stored: StoredIndex): CodegenWarning | undefined {
  const left = new Set<string>();
  const walk = (n: AnyNode) => {
    const list = interactionsOf(n, stored);
    const first = list.find(isClick);
    for (const i of list) {
      // A switch, state or layer that is not there does nothing in Play either.
      const known = i.action.kind !== 'setSwitch' || exported(i, switches) !== undefined;
      if (isClick(i) ? i === first && !exported(i, switches) && known : known) left.add(`${n.id.split('/')[0]} ${i.id}`);
    }
    childrenOf(n).forEach(walk);
  };
  walk(root);
  if (!left.size) return undefined;
  const many = left.size > 1;
  return {
    code: 'interaction-not-exported',
    nodeId: root.id,
    message: `${left.size} interaction${many ? 's' : ''} of ${JSON.stringify(layerName(root.name))} ${many ? 'are' : 'is'} not in the exported code: only clicks that change a state, scroll to a layer or open a web link are.`,
  };
}

/** The switches as the script needs them. */
const specOf = ({ id, states, initial, loop, autoMs }: Switch) => ({ id, states, ...(initial !== undefined ? { initial } : {}), ...(loop ? { loop } : {}), ...(autoMs !== undefined ? { autoMs } : {}) });

/** Call that starts the script: the switches, and each click of a layer that was written (`ids`). */
export function statesCall(switches: readonly Switch[], clicks: ReadonlyMap<string, ClickAction>, ids: ReadonlySet<string>): string {
  const entries = [...clicks].filter(([id]) => ids.has(id)).map(([id, a]) => `    ${JSON.stringify(id)}: ${JSON.stringify(a)},\n`);
  return (
    `  useEffect(() => startStates(board.current, [\n${switches.map((s) => `    ${JSON.stringify(specOf(s))},\n`).join('')}  ], {` +
    `${entries.length ? `\n${entries.join('')}  ` : ''}}), []);\n`
  );
}
