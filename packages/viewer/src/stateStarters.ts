// One-click starters of the States section (plan-states-editor): tabs, a carousel, and open and close. Each one reads what is
// selected, and returns the switch, the looks, the clicks and any layers it has to add as one commit. Pure: measured boxes
// come in through `box`, new ids through `id`.
import { SWITCH_STATES_MAX, type DocOp, type Interaction, type LakarDocument, type StateStyle, type Switch } from '@lakar/schema';
import { effectiveNode, isComposite } from './componentModel.js';
import type { Box } from './gesture.js';
import { boardOf, kidsOf, looksAt, newSwitch, refused, stateNames, type Raw, type Refused } from './stateModel.js';

export type StarterKind = 'tabs' | 'carousel' | 'openClose';
/** A starter that can run on the selection; `plan` needs the layers to be on screen. */
export type Starter = { board: Raw; plan: (ctx: { box: (id: string) => Box | undefined; id: () => string }) => StarterPlan | Refused };
export type StarterPlan = { ops: DocOp[]; label: string; select: string[]; switchId: string };

type Place = { node: Raw; parent: Raw; siblings: Raw[]; index: number };

const COPY = 'Use this on the original layers, not inside a component copy or a breakpoint.';
const FREE = 'Put the layers on a board first.';
const UNSEEN = 'Show the layers on the canvas first, then try again.';
const TABS_HINT = 'Select the panels, or a row of buttons and the group with its panels.';
const CAROUSEL_HINT = 'Select a frame with 2 or more slides in it.';
const OPEN_HINT = 'Select the layer that opens, or a button and the layer it opens.';

const round = (n: number) => Math.round(n * 100) / 100 || 0;
const isFrame = (n: Raw) => n.type === 'frame';
/** A frame that places its children itself; otherwise they have x and y. */
const flows = (n: Raw) => n.type === 'board' || n.layout === 'row' || n.layout === 'column' || n.layout === 'grid';
const isAbsolute = (p: Place) => p.node.position === 'absolute' || !flows(p.parent);

/** Where each selected layer is stored, in document order, or why they cannot be used together. */
function places(doc: LakarDocument, selection: readonly string[], hint: string): { board: Raw; list: Place[] } | Refused {
  if (!selection.length) return { error: hint };
  if (selection.some(isComposite)) return { error: COPY };
  const wanted = new Set(selection);
  const board = boardOf(doc, selection[0]!);
  if (!board) return { error: FREE };
  if (wanted.has(board.id)) return { error: hint };
  const list: Place[] = [];
  const walk = (parent: Raw) => {
    const siblings = kidsOf(parent);
    siblings.forEach((node, index) => {
      // A layer inside another selected one is part of it.
      if (wanted.has(node.id)) list.push({ node, parent, siblings, index });
      else walk(node);
    });
  };
  walk(board);
  if (!list.length) return { error: COPY };
  return { board, list };
}

// ---- reading the design ----

type Styled = Raw & { content?: string; fills?: { type: string; color?: unknown }[]; color?: unknown; family?: unknown };
/** A layer with what an instance shows in it. */
const drawn = (doc: LakarDocument, n: Raw): Raw => (n.type === 'instance' ? (effectiveNode(doc, n.id) ?? n) : n);
function textsIn(doc: LakarDocument, n: Raw): Styled[] {
  const d = drawn(doc, n);
  return d.type === 'text' ? [d as Styled] : kidsOf(d).flatMap((c) => textsIn(doc, c));
}
const AUTO_NAME = /^(frame|group|rectangle|ellipse|section|line|polygon|star|vector|image|path|component|auto layout|text|slide|panel|tab)?\s*\d*$/i;
/** What a person would call the layer: `Panel / Pricing` is "Pricing". Undefined for default names. */
const spoken = (n: Raw): string | undefined => {
  const t = n.name.split('/').pop()!.trim();
  return AUTO_NAME.test(t) ? undefined : t;
};
const BUTTON_MAX = 96;
const small = (v: unknown) => typeof v !== 'number' || v <= BUTTON_MAX;
/** Something with one label on it that is not tall: a button, a tab, a menu item. */
function labelOf(doc: LakarDocument, n: Raw): string | undefined {
  const texts = textsIn(doc, n);
  const content = texts.length === 1 ? texts[0]!.content?.trim() : undefined;
  return content && content.length <= 60 && small(drawn(doc, n).height) ? content : undefined;
}
/** The labels of a row of buttons; undefined when `n` is not one. */
function buttonLabels(doc: LakarDocument, n: Raw): string[] | undefined {
  const kids = kidsOf(n);
  if (!isFrame(n) || kids.length < 2 || n.layout === 'column') return undefined;
  if (!flows(n) && kids.some((k) => Math.abs(Number(k.y ?? 0) - Number(kids[0]!.y ?? 0)) > 8)) return undefined;
  const labels = kids.map((k) => labelOf(doc, k));
  return labels.every((l) => l !== undefined) ? (labels as string[]) : undefined;
}

// ---- writing ----

const click = (id: () => string, action: Interaction['action']): Interaction => ({ id: id(), trigger: 'click', action });
/** In front: a layer answers a click with its first one. */
const addClick = (n: Raw, i: Interaction): Interaction[] => [i, ...((n.interactions as Interaction[] | undefined) ?? [])];
const addLook = (doc: LakarDocument, n: Raw, ...looks: StateStyle[]): StateStyle[] => [...looksAt(doc, n.id, n), ...looks];

const INK = '#101828';
const SOFT = '#F2F4F7';
const solid = (color: string) => [{ type: 'solid', color }];
/** A button in the style of the page: its font, a soft box, and (for a tab) a dark box while it is the one shown. */
function buttonNode(o: { id: () => string; name: string; label: string; family: unknown; interaction: Interaction; active?: { switch: string; state: string } }): Raw {
  const on = (props: StateStyle['props']): { stateStyles?: StateStyle[] } => (o.active ? { stateStyles: [{ switch: o.active.switch, states: [o.active.state], props, durationMs: 150 }] } : {});
  return {
    type: 'frame',
    id: o.id(),
    name: o.name,
    tag: 'button',
    layout: 'row',
    align: 'center',
    justify: 'center',
    height: 36,
    padding: [0, 14],
    radius: 8,
    fills: solid(SOFT),
    interactions: [o.interaction],
    ...on({ fill: INK }),
    children: [{ type: 'text', id: o.id(), name: o.label.slice(0, 80), content: o.label, family: o.family ?? 'Inter', weight: 500, size: 14, lineHeight: 20, color: INK, ...on({ color: '#FFFFFF' }) }],
  } as Raw;
}
const rowNode = (id: string, name: string, children: Raw[]): Raw => ({ type: 'frame', id, name, layout: 'row', gap: 8, children }) as Raw;
const fontOf = (doc: LakarDocument, list: readonly Raw[]): unknown => list.flatMap((n) => textsIn(doc, n))[0]?.family;

/** Where a wrapper goes that takes the place of `members` (siblings, in order). */
function wrapperPlace(members: readonly Place[]): Record<string, unknown> {
  const first = members[0]!;
  const n = first.node;
  const at = isAbsolute(first) ? { position: 'absolute', x: round(Math.min(...members.map((m) => Number(m.node.x ?? 0)))), y: round(Math.min(...members.map((m) => Number(m.node.y ?? 0)))) } : {};
  return { ...at, ...(n.gridColumn !== undefined ? { gridColumn: n.gridColumn } : {}), ...(n.gridRow !== undefined ? { gridRow: n.gridRow } : {}) };
}
/** What a layer loses when it moves into a column: its place in the old parent. */
const settle = (p: Place): Record<string, unknown> => Object.fromEntries(['position', 'x', 'y', 'constraints', 'gridColumn', 'gridRow'].flatMap((k) => (p.node[k] !== undefined ? [[k, null]] : [])));
/** Sizes that only make sense in the old parent become numbers. */
function freeze(p: Place, box: (id: string) => Box | undefined, keepWidth: boolean): Record<string, unknown> | Refused {
  const out: Record<string, unknown> = {};
  const b = box(p.node.id);
  if (p.node.width === 'fill' && !keepWidth) {
    if (!b) return { error: UNSEEN };
    out.width = round(b.w);
  }
  if (p.node.height === 'fill') {
    if (!b) return { error: UNSEEN };
    out.height = round(b.h);
  }
  return out;
}
const sameParent = (list: readonly Place[]) => list.every((p) => p.parent === list[0]!.parent);

/** `top` above `members` in a new column that takes their place. */
function wrapUnder(o: { members: readonly Place[]; name: string; id: () => string; box: (id: string) => Box | undefined; top: Raw; bottom?: string; patch: (p: Place) => Record<string, unknown> }): { ops: DocOp[]; wrapper: string } | Refused {
  const { members, id } = o;
  const fills = !isAbsolute(members[0]!) && members.every((m) => m.node.width === 'fill');
  const width = fills ? { width: 'fill' } : {};
  const wrapper = id();
  const inner = o.bottom ? id() : undefined;
  const ops: DocOp[] = [
    {
      op: 'insert',
      parentId: members[0]!.parent.id,
      index: members[0]!.index,
      node: { type: 'frame', id: wrapper, name: o.name, ...wrapperPlace(members), layout: 'column', gap: 16, ...width, children: [o.top, ...(inner ? [{ type: 'frame', id: inner, name: o.bottom, layout: 'column', ...width, children: [] }] : [])] },
    },
  ];
  for (const m of members) {
    const size = freeze(m, o.box, fills);
    if ('error' in size) return size as Refused;
    ops.push({ op: 'move', id: m.node.id, parentId: inner ?? wrapper }, { op: 'update', id: m.node.id, patch: { ...settle(m), ...size, ...o.patch(m) } });
  }
  return { ops, wrapper };
}

/** Hidden in every state but its own. A layer hidden for good could never show, so that goes. */
const onlyIn = (doc: LakarDocument, n: Raw, sw: Switch, state: string): Record<string, unknown> => ({
  stateStyles: addLook(doc, n, { switch: sw.id, states: sw.states.filter((s) => s !== state), hidden: true }),
  ...(n.hidden === true ? { hidden: null } : {}),
});

// ---- tabs ----

const fillOf = (n: Raw): unknown => {
  const f = (n as Styled).fills;
  return f?.length === 1 && f[0]!.type === 'solid' && typeof f[0]!.color === 'string' ? f[0]!.color : undefined;
};
/**
 * How existing buttons show which one is on. Often the design already says it: the first button looks different from the rest.
 * Then that look moves along; otherwise the others are dimmed.
 */
function activeOps(doc: LakarDocument, buttons: readonly Raw[], sw: Switch): Map<string, StateStyle[]> {
  const out = new Map<string, StateStyle[]>();
  const add = (n: Raw, l: StateStyle) => out.set(n.id, [...(out.get(n.id) ?? looksAt(doc, n.id, n)), l]);
  const label = (b: Raw) => (b.type === 'instance' ? undefined : textsIn(doc, b)[0]);
  const [first, second] = [buttons[0]!, buttons[1]!];
  const plain = (b: Raw | undefined, key: 'fill' | 'color') => (b ? (key === 'fill' ? fillOf(drawn(doc, b)) : typeof b.color === 'string' ? b.color : undefined) : undefined);
  const fill = { on: plain(first, 'fill'), off: plain(second, 'fill') };
  const color = { on: plain(label(first), 'color'), off: plain(label(second), 'color') };
  // A button without a fill is transparent: that can be animated to and from as well.
  const fills = first.type !== 'text' && fill.on !== fill.off && (fill.on ?? fill.off) !== undefined && [first, second].every((b) => !(drawn(doc, b) as Styled).fills?.length || fillOf(drawn(doc, b)));
  const colors = color.on !== undefined && color.off !== undefined && color.on !== color.off;
  buttons.forEach((b, i) => {
    const own = sw.states[i]!;
    const rest = sw.states.filter((s) => s !== own);
    // The first button wears the look of being on, so it changes when it is not; the others change when they are.
    const entry = (on: unknown, off: unknown, key: 'fill' | 'color'): StateStyle => ({ switch: sw.id, states: i ? [own] : rest, props: { [key]: ((i ? on : off) as string | undefined) ?? '#FFFFFF00' }, durationMs: 150 });
    const text = label(b);
    if (fills) add(b, entry(fill.on, fill.off, 'fill'));
    if (colors && text) add(text, entry(color.on, color.off, 'color'));
    if (!fills && !colors) add(b, { switch: sw.id, states: rest, props: { opacity: 0.6 }, durationMs: 150 });
  });
  return out;
}

function tabsStarter(doc: LakarDocument, selection: readonly string[]): Starter | Refused {
  const at = places(doc, selection, TABS_HINT);
  if ('error' in at) return at;
  const { board, list } = at;
  // One frame that holds the row and the group counts as selecting both.
  const pair = list.length === 2 ? list.map((p) => p.node) : list.length === 1 && isFrame(list[0]!.node) && kidsOf(list[0]!.node).length === 2 ? kidsOf(list[0]!.node) : undefined;
  if (pair) {
    const rows = pair.map((n) => buttonLabels(doc, n));
    const row = rows[0] ? 0 : rows[1] ? 1 : -1;
    const group = pair[1 - row];
    if (row >= 0 && group) {
      const panels = isFrame(group) ? kidsOf(group) : [];
      const labels = rows[row]!;
      if (panels.length !== labels.length) return { error: panels.length ? `There are ${labels.length} buttons but ${panels.length} panels. Make them the same number.` : TABS_HINT };
      if (labels.length > SWITCH_STATES_MAX) return { error: `There can be up to ${SWITCH_STATES_MAX} tabs.` };
      return { board, plan: ({ id }) => wireTabs(doc, board, kidsOf(pair[row]!), labels, group, panels, id, list.length === 1 ? [list[0]!.node.id] : [pair[row]!.id, group.id]) };
    }
  }
  if (list.length < 2) return { error: TABS_HINT };
  if (!sameParent(list)) return { error: 'The panels must be in the same frame.' };
  if (list.length > SWITCH_STATES_MAX) return { error: `There can be up to ${SWITCH_STATES_MAX} tabs.` };
  return {
    board,
    plan: ({ box, id }) => {
      const made = newSwitch(doc, board, 'Tabs', stateNames(list.map((p, i) => spoken(p.node) ?? `Tab ${i + 1}`)));
      if ('error' in made) return made;
      const { sw } = made;
      const family = fontOf(doc, list.map((p) => p.node));
      const buttons = sw.states.map((s) => buttonNode({ id, name: `Tab / ${s}`.slice(0, 100), label: s, family, interaction: click(id, { kind: 'setSwitch', switchId: sw.id, to: s }), active: { switch: sw.id, state: s } }));
      const wrapped = wrapUnder({ members: list, name: 'Tabs', id, box, top: rowNode(id(), 'Tab buttons', buttons), bottom: 'Panels', patch: (p) => onlyIn(doc, p.node, sw, sw.states[list.indexOf(p)]!) });
      if ('error' in wrapped) return wrapped;
      return { ops: [made.op, ...wrapped.ops], label: 'Make tabs', select: [wrapped.wrapper], switchId: sw.id };
    },
  };
}

function wireTabs(doc: LakarDocument, board: Raw, buttons: Raw[], labels: string[], group: Raw, panels: Raw[], id: () => string, select: string[]): StarterPlan | Refused {
  const made = newSwitch(doc, board, 'Tabs', stateNames(labels));
  if ('error' in made) return made;
  const { sw } = made;
  const looks = activeOps(doc, buttons, sw);
  const ops: DocOp[] = [made.op];
  buttons.forEach((b, i) => {
    const own = looks.get(b.id);
    looks.delete(b.id);
    ops.push({ op: 'update', id: b.id, patch: { interactions: addClick(b, click(id, { kind: 'setSwitch', switchId: sw.id, to: sw.states[i]! })), ...(own ? { stateStyles: own } : {}) } });
  });
  for (const [node, stateStyles] of looks) ops.push({ op: 'update', id: node, patch: { stateStyles } });
  const first = panels[0]!;
  panels.forEach((p, i) => {
    // Panels drawn next to each other on a free frame all show in the place of the first one.
    const moved = !flows(group) && (p.x !== first.x || p.y !== first.y) ? { position: 'absolute', x: first.x ?? 0, y: first.y ?? 0 } : {};
    ops.push({ op: 'update', id: p.id, patch: { ...onlyIn(doc, p, sw, sw.states[i]!), ...moved } });
  });
  return { ops, label: 'Make tabs', select, switchId: sw.id };
}

// ---- carousel ----

const PREVIOUS = /^(previous|prev|back|‹|←|<|«)$/i;
const NEXT = /^(next|forward|›|→|>|»)$/i;
const words = (doc: LakarDocument, n: Raw): string[] => [n.name.split('/').pop()!.trim(), labelOf(doc, n) ?? ''].map((s) => s.replace(/\b(button|arrow|slide|icon)\b/gi, '').trim());
/** The layers people would click to move on and back, near the slides. */
function findArrows(doc: LakarDocument, near: readonly Raw[]): { previous?: Raw; next?: Raw } {
  const out: { previous?: Raw; next?: Raw } = {};
  const look = (n: Raw) => {
    const w = words(doc, n);
    if (!out.previous && w.some((s) => PREVIOUS.test(s))) out.previous = n;
    else if (!out.next && w.some((s) => NEXT.test(s))) out.next = n;
    else kidsOf(n).forEach(look);
  };
  near.forEach(look);
  return out;
}
const MOVED_TO_TRACK = ['gap', 'columnGap', 'rowGap', 'wrap', 'gridTemplateColumns', 'gridTemplateRows', 'align'] as const;

function carouselStarter(doc: LakarDocument, selection: readonly string[]): Starter | Refused {
  const at = places(doc, selection, CAROUSEL_HINT);
  if ('error' in at) return at;
  const { board, list } = at;
  const place = list[0]!;
  const frame = place.node;
  if (list.length !== 1 || !isFrame(frame)) return { error: CAROUSEL_HINT };
  const inFlow = flows(frame);
  const inside = findArrows(doc, kidsOf(frame));
  const arrows = new Set([inside.previous?.id, inside.next?.id]);
  const slides = kidsOf(frame).filter((k) => !arrows.has(k.id) && k.hidden !== true && !(inFlow && k.position === 'absolute'));
  if (slides.length < 2) return { error: CAROUSEL_HINT };
  if (slides.length > SWITCH_STATES_MAX) return { error: `There can be up to ${SWITCH_STATES_MAX} slides.` };
  return { board, plan: ({ box, id }) => planCarousel(doc, board, place, slides, box, id) };
}

function planCarousel(doc: LakarDocument, board: Raw, place: Place, slides: Raw[], box: (id: string) => Box | undefined, id: () => string): StarterPlan | Refused {
  const frame = place.node;
  const measured = box(frame.id);
  const boxes = slides.map((s) => box(s.id));
  if (!measured || boxes.some((b) => !b)) return { error: UNSEEN };
  const all = boxes as Box[];
  const spokenNames = slides.map(spoken);
  const named = spokenNames.every((n) => n !== undefined) && new Set(spokenNames).size === slides.length;
  const made = newSwitch(doc, board, 'Carousel', stateNames(named ? (spokenNames as string[]) : slides.map((_s, i) => String(i + 1))), { loop: true });
  if ('error' in made) return made;
  const { sw } = made;
  const ops: DocOp[] = [made.op];

  const layout = flows(frame) ? (frame.layout as 'row' | 'column' | 'grid') : 'none';
  const line = (layout === 'row' || layout === 'column') && frame.wrap !== true ? layout : undefined;
  // --- where each slide is, seen from the first one ---
  let left = all.map((b) => round(b.x - all[0]!.x));
  let top = all.map((b) => round(b.y - all[0]!.y));
  const patches = slides.map((): Record<string, unknown> => ({}));
  if (layout === 'none') {
    // Slides stacked on one place have nowhere to go: they are laid out in a row first.
    if (left.some((x, i) => i > 0 && Math.abs(x - left[i - 1]!) < 1 && Math.abs(top[i]! - top[i - 1]!) < 1)) {
      let x = 0;
      left = all.map((b) => round((x += b.w) - b.w));
      top = all.map(() => 0);
    }
    slides.forEach((s, i) => {
      const at = { x: left[i]!, y: top[i]! };
      if (s.x !== at.x || s.y !== at.y || s.position !== 'absolute') patches[i] = { position: 'absolute', ...at };
      if (s.width === 'fill') patches[i]!.width = round(all[i]!.w);
      if (s.height === 'fill') patches[i]!.height = round(all[i]!.h);
      if (s.constraints !== undefined) patches[i]!.constraints = null;
    });
  } else if (line) {
    const [size, pos] = line === 'row' ? (['width', 'w'] as const) : (['height', 'h'] as const);
    slides.forEach((s, i) => void (s[size] === 'fill' && (patches[i]![size] = round(all[i]![pos]))));
    // Spread out to fill the frame: on the track they stand next to each other again.
    if (frame.justify === 'space-between') {
      const gap = typeof frame.gap === 'number' ? frame.gap : 0;
      let sum = 0;
      const at = all.map((b) => round((sum += b[pos] + gap) - b[pos] - gap));
      if (line === 'row') left = at;
      else top = at;
    }
    if (line === 'row') top = all.map(() => 0);
    else left = all.map(() => 0);
  }
  const right = Math.max(...all.map((b, i) => left[i]! + b.w)) - Math.min(...left);
  const bottom = Math.max(...all.map((b, i) => top[i]! + b.h)) - Math.min(...top);
  const widest = Math.max(...all.map((b) => b.w));
  const tallest = Math.max(...all.map((b) => b.h));

  // --- the window: the frame itself, or a new one inside its padding ---
  const padded = layout !== 'none' && frame.padding !== undefined && [frame.padding].flat().some((p) => p !== 0);
  const offset = layout === 'none' && (Number(slides[0]!.x ?? 0) !== 0 || Number(slides[0]!.y ?? 0) !== 0);
  const inner = padded || offset;
  const inset = { x: padded ? Math.max(0, Math.min(...all.map((b) => b.x)) - measured.x) : 0, y: padded ? Math.max(0, Math.min(...all.map((b) => b.y)) - measured.y) : 0 };
  const seen = { w: layout === 'none' && offset ? measured.w - 2 * Number(slides[0]!.x ?? 0) : measured.w - 2 * inset.x, h: measured.h - 2 * inset.y };
  // A frame that already cuts its slides off keeps its size; one that shows them all gets the size of one slide.
  const cutsX = right > seen.w + 1 && seen.w >= widest / 2;
  const cutsY = bottom > seen.h + 1 && seen.h >= tallest / 2;
  const alongX = line !== 'column';
  const alongY = line !== 'row';
  const w = round(cutsX ? seen.w : Math.min(widest, right));
  const h = round(cutsY ? seen.h : Math.min(tallest, bottom));
  /** Hug in the direction the slides do not move: the track decides. */
  const hugs = (v: unknown) => v === undefined || v === 'hug';

  const track = id();
  const windowId = inner ? id() : frame.id;
  const trackNode: Record<string, unknown> = { type: 'frame', id: track, name: 'Track', layout };
  if (layout === 'none') Object.assign(trackNode, { position: 'absolute', x: 0, y: 0, width: round(right), height: round(bottom) });
  else {
    for (const k of MOVED_TO_TRACK) if (frame[k] !== undefined) trackNode[k] = frame[k];
    if (!line) trackNode.width = round(seen.w);
    if (line === 'row' && !hugs(frame.height)) trackNode.height = 'fill';
    if (line === 'column' && !hugs(frame.width)) trackNode.width = 'fill';
  }
  trackNode.stateStyles = sw.states.slice(1).map((s, i): StateStyle => ({ switch: sw.id, states: [s], props: { translate: [round(-left[i + 1]!), round(-top[i + 1]!)] }, durationMs: 450, easing: 'easeInOut' }));
  trackNode.children = [];

  const windowLayout = layout === 'none' ? 'none' : layout === 'column' ? 'column' : 'row';
  const firstAt = kidsOf(frame).indexOf(slides[0]!);
  if (inner) {
    const size: Record<string, unknown> = {};
    if (alongX) size.width = cutsX && !hugs(frame.width) && layout !== 'none' ? 'fill' : w;
    else if (!hugs(frame.width)) size.width = 'fill';
    if (alongY) size.height = cutsY && !hugs(frame.height) && layout !== 'none' ? 'fill' : h;
    else if (!hugs(frame.height)) size.height = 'fill';
    const from = layout === 'none' ? { position: 'absolute', x: Number(slides[0]!.x ?? 0), y: Number(slides[0]!.y ?? 0) } : {};
    ops.push({ op: 'insert', parentId: frame.id, index: firstAt, node: { type: 'frame', id: windowId, name: 'Window', ...from, layout: windowLayout, clip: true, ...size, children: [trackNode] } });
    const patch: Record<string, unknown> = {};
    if (layout === 'grid') Object.assign(patch, { layout: 'column', gridTemplateColumns: null, gridTemplateRows: null });
    // A frame that showed every slide shrinks around the window.
    if (alongX && !cutsX && typeof frame.width === 'number' && layout !== 'none') patch.width = null;
    if (Object.keys(patch).length) ops.push({ op: 'update', id: frame.id, patch });
  } else {
    const patch: Record<string, unknown> = { clip: true };
    if (layout !== 'none') {
      patch.layout = windowLayout;
      for (const k of [...MOVED_TO_TRACK, 'justify'] as const) if (frame[k] !== undefined) patch[k] = null;
    }
    if (alongX && !cutsX && round(measured.w) !== w) patch.width = w;
    else if (alongX && hugs(frame.width)) patch.width = w;
    if (alongY && !cutsY && round(measured.h) !== h) patch.height = h;
    else if (alongY && hugs(frame.height)) patch.height = h;
    ops.push({ op: 'update', id: frame.id, patch }, { op: 'insert', parentId: frame.id, index: firstAt, node: trackNode });
  }
  slides.forEach((s, i) => {
    ops.push({ op: 'move', id: s.id, parentId: track });
    if (Object.keys(patches[i]!).length) ops.push({ op: 'update', id: s.id, patch: patches[i]! });
  });

  // --- buttons: the ones already there, or new ones under the window ---
  const near = findArrows(doc, [...kidsOf(frame).filter((k) => !slides.includes(k)), ...place.siblings.filter((k) => k !== frame)]);
  const step = (dir: 'next' | 'previous') => click(id, { kind: 'setSwitch', switchId: sw.id, step: dir });
  if (near.previous && near.next) {
    for (const [n, dir] of [[near.previous, 'previous'], [near.next, 'next']] as const) ops.push({ op: 'update', id: n.id, patch: { interactions: addClick(n, step(dir)) } });
    return { ops, label: 'Make carousel', select: [frame.id], switchId: sw.id };
  }
  const family = fontOf(doc, slides);
  const buttons = (['previous', 'next'] as const).map((dir) => {
    const label = dir === 'next' ? 'Next' : 'Previous';
    return buttonNode({ id, name: `Button / ${label}`, label, family, interaction: step(dir) });
  });
  const wrapper = id();
  const fills = !isAbsolute(place) && frame.width === 'fill' && !(alongX && !cutsX && !inner);
  ops.push(
    { op: 'insert', parentId: place.parent.id, index: place.index, node: { type: 'frame', id: wrapper, name: 'Carousel', ...wrapperPlace([place]), layout: 'column', gap: 16, ...(fills ? { width: 'fill' } : {}), children: [rowNode(id(), 'Carousel buttons', buttons)] } },
    { op: 'move', id: frame.id, parentId: wrapper, index: 0 },
  );
  const settled: Record<string, unknown> = settle(place);
  if (frame.width === 'fill' && !fills && !(alongX && !cutsX && !inner)) settled.width = round(measured.w);
  if (frame.height === 'fill') settled.height = alongY && !cutsY && !inner ? h : round(measured.h);
  if (Object.keys(settled).length) ops.push({ op: 'update', id: frame.id, patch: settled });
  return { ops, label: 'Make carousel', select: [wrapper], switchId: sw.id };
}

// ---- open and close ----

function openStarter(doc: LakarDocument, selection: readonly string[]): Starter | Refused {
  const at = places(doc, selection, OPEN_HINT);
  if ('error' in at) return at;
  const { board, list } = at;
  if (list.length > 2) return { error: OPEN_HINT };
  const states = ['Closed', 'Open'];
  const nameFor = (n: Raw) => (spoken(n) ?? 'Panel').slice(0, 60);
  if (list.length === 2) {
    const [a, b] = list.map((p) => p.node) as [Raw, Raw];
    const second = labelOf(doc, b) !== undefined && labelOf(doc, a) === undefined;
    const [trigger, panel] = second ? [b, a] : [a, b];
    return {
      board,
      plan: ({ id }) => {
        const made = newSwitch(doc, board, nameFor(panel), states, { loop: true });
        if ('error' in made) return made;
        return {
          ops: [
            made.op,
            { op: 'update', id: trigger.id, patch: { interactions: addClick(trigger, click(id, { kind: 'setSwitch', switchId: made.sw.id, step: 'next' })) } },
            { op: 'update', id: panel.id, patch: onlyIn(doc, panel, made.sw, 'Open') },
          ],
          label: 'Make open and close',
          select: [panel.id],
          switchId: made.sw.id,
        };
      },
    };
  }
  return {
    board,
    plan: ({ box, id }) => {
      const panel = list[0]!;
      const name = nameFor(panel.node);
      const made = newSwitch(doc, board, name, states, { loop: true });
      if ('error' in made) return made;
      const label = spoken(panel.node)?.slice(0, 60) ?? 'Show more';
      const button = buttonNode({ id, name: `Button / ${label}`, label, family: fontOf(doc, [panel.node]), interaction: click(id, { kind: 'setSwitch', switchId: made.sw.id, step: 'next' }) });
      const wrapped = wrapUnder({ members: list, name, id, box, top: button, patch: (p) => onlyIn(doc, p.node, made.sw, 'Open') });
      if ('error' in wrapped) return wrapped;
      return { ops: [made.op, ...wrapped.ops], label: 'Make open and close', select: [wrapped.wrapper], switchId: made.sw.id };
    },
  };
}

/** What `kind` would do with the selection, or why it cannot. */
export function starter(kind: StarterKind, doc: LakarDocument, selection: readonly string[]): Starter | Refused {
  const found = (kind === 'tabs' ? tabsStarter : kind === 'carousel' ? carouselStarter : openStarter)(doc, selection);
  if (refused(found)) return found;
  const full = newSwitch(doc, found.board, 'x', ['1', '2']);
  return 'error' in full ? full : found;
}
