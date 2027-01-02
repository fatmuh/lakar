// Switches (v27) in exported React code: which layers look different per state, what a click on a layer does, and the
// lines that start the script. Only the export of a board with switches gets here; everything else shows the initial
// states (still.ts).
import { switchWords, type ClickAction } from '@lakar/render';
import { copyRoots, scrollTarget, type AnyNode, type Interaction, type LakarDocument, type StateStyle, type Switch } from '@lakar/schema';
import { layerName } from './names.js';
import type { CodegenWarning, StoredIndex } from './tree.js';

/** Names the layer a `scrollTo` click looks for. */
const ANCHOR_ATTR = 'data-lakar-anchor';
export const STATES_FILE = 'lakar-states';

export type StatesContext = {
  switches: readonly Switch[];
  /** What a click does, by layer id. */
  clicks: ReadonlyMap<string, ClickAction>;
  /** Layers that clicks scroll to, by id, with the names the clicks use. */
  anchors: ReadonlyMap<string, readonly string[]>;
};

const childrenOf = (n: AnyNode): readonly AnyNode[] => ('children' in n ? ((n as { children?: readonly AnyNode[] }).children ?? []) : []);

/** Switches of the exported layer: only a board has them. */
export const switchesOf = (root: AnyNode): readonly Switch[] | undefined => (root.type === 'board' && root.switches?.length ? root.switches : undefined);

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

/**
 * Interactions of a layer. An instance's own ones are not part of its expanded root; `stored` is left out for the tree of
 * a component, where every layer belongs to the component.
 */
function interactionsOf(n: AnyNode, stored: StoredIndex | undefined): readonly Interaction[] {
  const own = n.interactions ?? [];
  const inst = stored?.get(n.id);
  const extra = inst?.type === 'instance' ? ((inst.interactions as Interaction[] | undefined) ?? []) : [];
  return [...own, ...extra.filter((i) => !own.some((o) => o.id === i.id))];
}

/** `copyRoots` per document: components ask for it once per combination of their props. */
const rootsOf = new WeakMap<LakarDocument, ReturnType<typeof copyRoots>>();

/** What the layers under `root` do on a board with `switches`. `stored`: the document's layers, for a whole board. */
export function statesContext(doc: LakarDocument, root: AnyNode, switches: readonly Switch[], stored: StoredIndex | undefined): StatesContext {
  const nodes: AnyNode[] = [];
  const walk = (n: AnyNode) => {
    nodes.push(n);
    childrenOf(n).forEach(walk);
  };
  walk(root);
  const clicks = new Map<string, ClickAction>();
  const anchors = new Map<string, string[]>();
  const ids = new Set(nodes.map((n) => n.id));
  const isRoot = (owner: string, nodeId: string) => (rootsOf.get(doc) ?? rootsOf.set(doc, copyRoots(doc)).get(doc)!)(owner, nodeId);
  for (const n of nodes) {
    // As in Play, only the first click of a layer runs.
    const first = interactionsOf(n, stored).find(isClick);
    const action = first && exported(first, switches);
    if (!action) continue;
    clicks.set(n.id, action);
    const at = action.kind === 'scrollTo' ? scrollTarget(n.id, action.nodeId, (id) => ids.has(id), isRoot) : undefined;
    if (at === undefined || action.kind !== 'scrollTo') continue;
    const names = anchors.get(at) ?? anchors.set(at, []).get(at)!;
    if (!names.includes(action.nodeId)) names.push(action.nodeId);
  }
  return { switches, clicks, anchors };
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
