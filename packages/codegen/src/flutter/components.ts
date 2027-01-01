// Master → Flutter widget, instance → widget use (spec-flutter-codegen story 2b/2c; AD-12, AD-16). Widget content is
// derived from a synthetic instance expansion of the master with `expandInstances` (AD-10), one per combination of
// boolean/enum prop values, so the props/override/slot rules are not rewritten here (same as the React target).
//
// - Text prop → `String` parameter through a marker in `content`; slot → `List<Widget>?`.
// - Variant set (v16) → ONE widget: variant axes become enum parameters, the content is a `switch` over the masters of each combination.
//   Non-axis props are merged by name (type/options/bool-enum default must match; text defaults may differ → `String?`).
//   When they cannot be merged, each variant master becomes its own widget.
// - Color overrides used by instances in the document (single solid fill, stroke color, text/icon `color`; nodes owned by
//   the master itself, not nested instances) → `Color?` parameter defaulting to the master value (`p ?? <default>`).
// - Combinations > COMBOS_MAX → prop domains are narrowed to the values used by instances in the document (props that only
//   use the default become fixed); still more → the component is not exported.
//
// Every instance is checked: the widget body of its expansion must match the component body for that combination, with
// holes only at text/color parameter positions (hole values become arguments); otherwise it is inlined with warning
// `instance-inlined`. Pure.
import { expandInstances, LakarError, type ComponentDef, type ExpandedBoardNode, type ExpandedChildNode, type LakarDocument } from '@lakar/schema';
import { COMBOS_MAX } from '../components.js';
import { camelName, NameAllocator, pascalName } from '../names.js';
import { storedIndex, unpositioned, type StoredIndex } from '../tree.js';
import { call, colorLit, DART_RESERVED, flat, mapLeaves, orElse, print, str, textReset, hasText, usesTokens, widgetClassName, type DExpr } from './dart.js';
import { nodeBody, nodeWidget, placeNode, type FlutterCtx, type ParentCtx, type SlotHook } from './widgets.js';

type Value = string | boolean;
/** Combination cell: the driver value, or null when that variant master does not have the prop. */
type Cell = Value | null;
type StoredNode = Readonly<Record<string, unknown>>;
type StoredMaster = StoredNode & { id: string; name: string; component: ComponentDef; variantOf?: { set: string; props: Record<string, string> } };

type TextParam = { kind: 'text'; prop: string; ident: string; defs: Map<string, string>; nullable: boolean };
type BoolParam = { kind: 'bool'; prop: string; ident: string; def: boolean; axis?: false };
type EnumParam = { kind: 'enum'; prop: string; ident: string; def: string; type: string; values: Map<string, string>; axis: boolean };
type SlotParam = { kind: 'slot'; prop: string; ident: string; nodeIds: Map<string, string> };
type ColorParam = { kind: 'color'; prop: string; ident: string };
type Param = TextParam | BoolParam | EnumParam | SlotParam | ColorParam;
type Driver = BoolParam | EnumParam;

/** Color override point: `prop` of node `key` ('' = root) of master `master`, replaced by sentinel `hex` (literal `lit`). */
type Point = { master: string; key: string; prop: 'fills' | 'stroke' | 'color'; name: string; param?: ColorParam; lit: string; value: unknown };

/** One built component widget (one master, or one variant set). */
export type FlutterComponent = {
  id: string;
  source: string;
  className: string;
  /** Path relative to the export root (`components/<snake>.dart`). */
  file: string;
  params: Param[];
  drivers: Driver[];
  enums: string[];
  /** Member master → fixed props (variant axis values, props narrowed to one value). */
  members: Map<string, Record<string, Value>>;
  /** Color override points per member master (literal sentinel → parameter). */
  points: Point[];
  /** Widget tree per group of combinations that give the same tree (`switch` pattern). */
  groups: { patterns: string[]; tree: DExpr }[];
  /** Driver that is the subject of the main `switch` (the rest are leaf props: `switch` in the argument they affect). */
  subject: Driver[];
  /** There is an axis combination without a master → empty `_` branch so the `switch` is exhaustive. */
  holes: boolean;
  /** Comparison body per combination (text/color markers, slot placeholders), default slot children, default colors. */
  bodies: Map<string, { body: string; slots: Map<string, string>; defaults: Map<string, string> }>;
  used: FlutterCtx['used'];
  deps: Set<string>;
};

/** Identifiers that must not be widget parameter names (besides Dart reserved words). */
const PARAM_RESERVED = new Set([...DART_RESERVED, 'key', 'context', 'build', 'createElement', 'debugFillProperties']);
/** Comparison holes: color expressions written by `color()` and Dart string literals. */
const COLOR_RE = String.raw`(?:Color\(0x[0-9A-F]{8}\)|t\.[A-Za-z_$][\w$]*)`;
const STR_RE = String.raw`'(?:[^'\\]|\\.)*'`;
const POINTS_MAX = 256;
/** Limit of combinations computed for factoring (the tree of each combination is built once). */
const FACTOR_MAX = 1024;

const sentinel = (prop: string) => `${prop}`;
const comboKey = (c: readonly Cell[]) => JSON.stringify(c);
const snake = (cls: string) => cls.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
const reEscape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Regex of `text` with every token in `holes` as a named group (later occurrences → backreference). */
function holesRegex(text: string, holes: ReadonlyMap<string, string>): { re: RegExp; names: Map<string, string> } {
  const names = new Map<string, string>();
  if (!holes.size) return { re: new RegExp(`^${reEscape(text)}$`, 's'), names };
  const parts = text.split(new RegExp(`(${[...holes.keys()].map(reEscape).join('|')})`));
  let src = '^';
  parts.forEach((part, i) => {
    if (i % 2 === 0) src += reEscape(part);
    else {
      const seen = names.get(part);
      if (seen) src += `\\k<${seen}>`;
      else {
        const g = `h${names.size}`;
        names.set(part, g);
        src += `(?<${g}>${holes.get(part)!})`;
      }
    }
  });
  return { re: new RegExp(`${src}$`, 's'), names };
}

/** Stored node ids under the master slot nodes (default slot content), computed once per master. */
const SLOTTED = new WeakMap<object, Set<string>>();
function slotted(master: StoredMaster): Set<string> {
  let out = SLOTTED.get(master);
  if (out) return out;
  out = new Set<string>();
  const slots = new Set(master.component.slots.map((s) => s.nodeId));
  const walk = (n: StoredNode, inside: boolean) => {
    const ins = inside || slots.has(String(n.id));
    for (const c of (n.children as StoredNode[] | undefined) ?? []) {
      if (ins) out!.add(String(c.id));
      walk(c, ins);
    }
  };
  walk(master, false);
  SLOTTED.set(master, out);
  return out;
}

/** Copies an expanded node with ids relative to the master: synthetic root → master id, `sid/x` → `x`. */
function relabel(n: ExpandedChildNode, sid: string, masterId: string): ExpandedChildNode {
  const id = n.id === sid ? masterId : n.id.startsWith(`${sid}/`) ? n.id.slice(sid.length + 1) : n.id;
  const out = { ...n, id } as ExpandedChildNode;
  if (n.type === 'frame') (out as { children: ExpandedChildNode[] }).children = n.children.map((c) => relabel(c, sid, masterId));
  return out;
}

export class FlutterComponents {
  private readonly masters = new Map<string, StoredMaster>();
  private readonly sets = new Map<string, StoredMaster[]>();
  private readonly stored: StoredIndex;
  private readonly models = new Map<string, FlutterComponent | null>();
  private readonly usedIds = new Set<string>();
  private synthN = 0;

  constructor(
    private readonly doc: LakarDocument,
    private readonly base: FlutterCtx,
    private readonly names: NameAllocator,
  ) {
    this.stored = storedIndex(doc);
    for (const [id, n] of this.stored) {
      this.usedIds.add(id);
      if (n.component === undefined) continue;
      const m = n as StoredMaster;
      this.masters.set(id, m);
      if (m.variantOf) {
        const s = this.sets.get(m.variantOf.set) ?? [];
        s.push(m);
        this.sets.set(m.variantOf.set, s);
      }
    }
    for (const p of doc.pages) {
      this.usedIds.add(p.id);
      for (const b of p.children) this.usedIds.add(b.id);
    }
  }

  private synthId(): string {
    for (;;) {
      const id = `Cf${(this.synthN++).toString(36).padStart(6, '0')}`;
      if (!this.usedIds.has(id)) {
        this.usedIds.add(id);
        return id;
      }
    }
  }

  /** Synthetic instance expansion of the master with `props`/`overrides` (null = root hidden by a `visible` bind). */
  private expandMaster(master: StoredMaster, props: Record<string, Value>, overrides?: Record<string, Record<string, unknown>>): ExpandedChildNode | null {
    const id = this.synthId();
    const inst = { type: 'instance', id, name: master.name, componentId: master.id, props, ...(overrides && Object.keys(overrides).length ? { overrides } : {}) };
    const board = { type: 'board', id: this.synthId(), name: 'codegen', x: 0, y: 0, width: 0, height: 0, screen: 'app', children: [...this.masters.values(), inst] };
    const doc = { ...this.doc, pages: [{ id: this.synthId(), name: 'codegen', children: [board] }] } as unknown as LakarDocument;
    const n = (expandInstances(doc).pages[0]!.children[0] as ExpandedBoardNode).children.find((c) => c.id === id);
    return n ? relabel(n, id, master.id) : null;
  }

  /** Master picked by the instance (v16 variant: the set master whose axis values match; otherwise `componentId`). */
  private masterOf(inst: StoredNode): string | undefined {
    const anchor = this.masters.get(String(inst.componentId));
    if (!anchor) return undefined;
    const variant = inst.variant as Record<string, string> | undefined;
    if (!variant || !anchor.variantOf) return anchor.id;
    for (const m of this.sets.get(anchor.variantOf.set) ?? []) {
      if (Object.entries(variant).every(([k, v]) => m.variantOf!.props[k] === v)) return m.id;
    }
    return undefined;
  }

  /** Stored instances in the document that pick one of the masters `ids`, with the picked master. */
  private instancesOf(ids: ReadonlySet<string>): [StoredNode, string][] {
    const out: [StoredNode, string][] = [];
    for (const n of this.stored.values()) {
      if (n.type !== 'instance') continue;
      const mid = this.masterOf(n);
      if (mid !== undefined && ids.has(mid)) out.push([n, mid]);
    }
    return out;
  }

  /** Component for master `id` (built once; variant set members share one widget); null when it cannot be exported. */
  component(id: string): FlutterComponent | null {
    if (this.models.has(id)) return this.models.get(id)!;
    const master = this.masters.get(id);
    if (!master) {
      this.models.set(id, null);
      return null;
    }
    const set = master.variantOf ? this.sets.get(master.variantOf.set) : undefined;
    if (set && set.length > 1) {
      // Registered as null while building: a nested instance of a member of the same set → inline.
      for (const m of set) this.models.set(m.id, null);
      const c = this.tryBuild(set, master.variantOf!.set);
      if (c !== 'split') {
        for (const m of set) this.models.set(m.id, c);
        if (!c) this.warn('component-too-complex', set[0]!.id, `Variant set "${master.variantOf!.set}" could not be exported as a Flutter widget; its instances are exported inline.`);
        return c;
      }
      for (const m of set) this.models.delete(m.id);
      this.warn('prop-unsupported', set[0]!.id, `Variant set "${master.variantOf!.set}" has props that differ between variants; each variant is exported as its own widget.`);
    }
    this.models.set(id, null);
    const one = this.tryBuild([master], undefined);
    const c = one === 'split' ? null : one;
    if (!c) this.warn('component-too-complex', id, `Component "${master.name}" could not be exported as a Flutter widget; its instances are exported inline.`);
    this.models.set(id, c);
    return c;
  }

  private tryBuild(group: StoredMaster[], setName: string | undefined): FlutterComponent | null | 'split' {
    try {
      return this.build(group, setName);
    } catch (e) {
      if (!(e instanceof LakarError)) throw e;
      return null;
    }
  }

  private warn(code: 'component-too-complex' | 'instance-inlined' | 'prop-unsupported', nodeId: string, message: string): void {
    if (!this.base.warnings.some((w) => w.code === code && w.nodeId === nodeId)) this.base.warnings.push({ code, nodeId, message });
  }

  private build(group: StoredMaster[], setName: string | undefined): FlutterComponent | null | 'split' {
    const axes = setName ? Object.keys(group[0]!.variantOf!.props) : [];
    const skip = (m: StoredMaster, name: string) => (setName ? axes.includes(name) : name in (m.variantOf?.props ?? {}));
    // Merge non-axis props by name.
    type PropDef = ComponentDef['props'][number];
    const specs = new Map<string, { def: PropDef; defs: Map<string, Value>; bad: boolean }>();
    const slotSpecs = new Map<string, Map<string, string>>();
    for (const m of group) {
      for (const p of m.component.props) {
        if (skip(m, p.name)) continue;
        const bad = p.type === 'text' && p.binds.some((b) => b.prop !== 'content');
        const s = specs.get(p.name);
        if (!s) {
          specs.set(p.name, { def: p, defs: new Map([[m.id, p.default]]), bad });
          continue;
        }
        const d = s.def;
        if (d.type !== p.type) return 'split';
        if (d.type === 'enum' && p.type === 'enum' && (d.options.length !== p.options.length || p.options.some((o) => !d.options.includes(o)))) return 'split';
        if (p.type !== 'text' && d.default !== p.default) return 'split';
        s.defs.set(m.id, p.default);
        s.bad ||= bad;
      }
      for (const sl of m.component.slots) {
        const ids = slotSpecs.get(sl.name) ?? new Map<string, string>();
        ids.set(m.id, sl.nodeId);
        slotSpecs.set(sl.name, ids);
      }
    }

    const className = this.names.take(widgetClassName(pascalName(setName ?? group[0]!.name)));
    const local = new NameAllocator();
    const ident = (name: string) => local.take(PARAM_RESERVED.has(name) ? `${name}Value` : name);
    const enumValues = (opts: readonly string[]) => {
      const vals = new NameAllocator();
      return new Map(opts.map((o) => [o, vals.take(((v) => (DART_RESERVED.has(v) ? `${v}Value` : v))(camelName(o, 'value')))]));
    };
    const members = new Map<string, Record<string, Value>>(group.map((m) => [m.id, { ...(m.variantOf?.props ?? {}) }]));
    let params: Param[] = [];
    for (const axis of axes) {
      const first = group[0]!.component.props.find((p) => p.name === axis);
      const live = new Set(group.map((m) => m.variantOf!.props[axis]!));
      const opts = [...(first?.type === 'enum' ? first.options : []), ...live].filter((o, i, a) => live.has(o) && a.indexOf(o) === i);
      params.push({ kind: 'enum', prop: axis, ident: ident(axis), def: group[0]!.variantOf!.props[axis]!, type: this.names.take(`${className}${pascalName(axis)}`), values: enumValues(opts), axis: true });
    }
    for (const [name, s] of specs) {
      const p = s.def;
      if (p.type === 'text') {
        if (s.bad) {
          this.warn('prop-unsupported', group[0]!.id, `Prop "${name}" of component "${setName ?? group[0]!.name}" binds a property other than content; it is not a widget parameter.`);
          continue;
        }
        const defs = s.defs as Map<string, string>;
        params.push({ kind: 'text', prop: name, ident: ident(name), defs, nullable: new Set(defs.values()).size > 1 });
      } else if (p.type === 'boolean') params.push({ kind: 'bool', prop: name, ident: ident(name), def: p.default });
      else params.push({ kind: 'enum', prop: name, ident: ident(name), def: p.default, type: this.names.take(`${className}${pascalName(name)}`), values: enumValues(p.options), axis: false });
    }
    for (const [name, nodeIds] of slotSpecs) params.push({ kind: 'slot', prop: name, ident: ident(name), nodeIds });

    const owns = (mid: string, prop: string) => this.masters.get(mid)!.component.props.some((p) => p.name === prop);
    const has = (mid: string, d: Driver) => d.axis || (owns(mid, d.prop) && !(d.prop in members.get(mid)!));
    const driversOf = () => params.filter((p): p is Driver => p.kind === 'bool' || p.kind === 'enum');
    const domain = (mid: string, d: Driver): Cell[] => (d.axis ? [members.get(mid)![d.prop]!] : !has(mid, d) ? [null] : d.kind === 'bool' ? [true, false] : [...d.values.keys()]);
    const count = () => [...members.keys()].reduce((sum, mid) => sum + driversOf().reduce((n, d) => n * domain(mid, d).length, 1), 0);

    // Narrow to the values used by instances in the document (the default is always included).
    const restrict = () => {
      const usedMembers = new Set<string>();
      const usedVals = new Map<string, Set<Value>>();
      for (const [inst, mid] of this.instancesOf(new Set(members.keys()))) {
        usedMembers.add(mid);
        const props = isObj(inst.props) ? inst.props : {};
        for (const d of driversOf()) {
          if (d.axis || !has(mid, d)) continue;
          const v = props[d.prop];
          const val = d.kind === 'bool' ? (typeof v === 'boolean' ? v : d.def) : typeof v === 'string' && d.values.has(v) ? v : d.def;
          const vals = usedVals.get(d.prop) ?? new Set<Value>([d.def]);
          vals.add(val);
          usedVals.set(d.prop, vals);
        }
      }
      if (setName) for (const mid of [...members.keys()]) if (!usedMembers.has(mid)) members.delete(mid);
      const drop = new Set<Param>();
      for (const d of driversOf()) {
        if (d.axis) {
          const live = new Set([...members.values()].map((f) => f[d.prop]));
          d.values = new Map([...d.values].filter(([v]) => live.has(v)));
          continue;
        }
        const vals = usedVals.get(d.prop) ?? new Set<Value>([d.def]);
        if (vals.size === 1) {
          drop.add(d);
          for (const [mid, f] of members) if (owns(mid, d.prop)) f[d.prop] = d.def;
        } else if (d.kind === 'enum') d.values = new Map([...d.values].filter(([v]) => vals.has(v)));
      }
      params = params.filter((p) => !drop.has(p));
    };
    // Combinations > COMBOS_MAX: factor (leaf props written as a `switch` in their argument) over the full domain when
    // the combinations are still reachable; otherwise narrow the domain first.
    let restricted = false;
    if (count() > COMBOS_MAX && count() > FACTOR_MAX) {
      restrict();
      restricted = true;
      if (!members.size || count() > FACTOR_MAX) return null;
    }
    let factor = count() > COMBOS_MAX;
    let drivers = driversOf();
    const textParams = params.filter((p): p is TextParam => p.kind === 'text');
    const slots = params.filter((p): p is SlotParam => p.kind === 'slot');

    const comp: FlutterComponent = {
      id: group[0]!.id,
      source: setName ?? group[0]!.name,
      className,
      file: `components/${snake(className)}.dart`,
      params,
      drivers,
      enums: drivers.filter((d): d is EnumParam => d.kind === 'enum').map((d) => `enum ${d.type} { ${[...d.values.values()].join(', ')} }`),
      members,
      points: [],
      groups: [],
      subject: drivers,
      holes: false,
      bodies: new Map(),
      used: { tokens: false, svg: false, support: new Set(), ui: false },
      deps: new Set(),
    };

    const propsOf = (mid: string, combo: readonly Cell[]): Record<string, Value> => {
      const props: Record<string, Value> = { ...members.get(mid)! };
      for (const p of textParams) if (p.defs.has(mid)) props[p.prop] = sentinel(p.prop);
      drivers.forEach((d, i) => {
        if (combo[i] !== null) props[d.prop] = combo[i]!;
      });
      return props;
    };
    const combosOf = (mid: string): Cell[][] => drivers.reduce<Cell[][]>((out, d) => out.flatMap((c) => domain(mid, d).map((v) => [...c, v])), [[]]);
    const scratch = (): FlutterCtx => ({ ...this.base, used: { tokens: false, svg: false, support: new Set(), ui: false }, deps: new Set(), components: this, slots: new Map() });
    const treeOf = (ctx: FlutterCtx, root: ExpandedChildNode | null): DExpr => (root ? nodeWidget(ctx, unpositioned(root), { layout: 'root', stretch: false }) : 'const SizedBox.shrink()');
    const overridesOf = (pts: readonly Point[]) => {
      const out: Record<string, Record<string, unknown>> = {};
      for (const p of pts) (out[p.key === '' ? p.master : p.key] ??= {})[p.prop] = p.value;
      return out;
    };

    // Color override points from instances in the document; kept when replacing their value only changes color
    // expressions in the widget tree (checked on the default combination of that master).
    const perInstance = this.pointsOf(members).filter((g) => g.complete && g.points.length);
    const candidates = [...new Set(perInstance.flatMap((g) => g.points))];
    const verified = new Set<Point>();
    for (const mid of members.keys()) {
      const mine = candidates.filter((p) => p.master === mid);
      if (!mine.length) continue;
      const m = this.masters.get(mid)!;
      const props = propsOf(mid, combosOf(mid)[0]!);
      const plain = flat(treeOf(scratch(), this.expandMaster(m, props)));
      for (const p of mine) {
        const tree = flat(treeOf(scratch(), this.expandMaster(m, props, overridesOf([p]))));
        if (!plain.includes(p.lit) && tree.includes(p.lit) && holesRegex(tree, new Map([[p.lit, COLOR_RE]])).re.test(plain)) verified.add(p);
      }
    }
    // Only points from instances whose points ALL pass: a parameter that does not make any instance a
    // use is not written.
    const kept = new Set(perInstance.filter((g) => g.points.every((p) => verified.has(p))).flatMap((g) => g.points));
    const colorParams = new Map<string, ColorParam>();
    let points: Point[] = candidates.filter((p) => kept.has(p)).map((p) => {
      const param = colorParams.get(p.name) ?? { kind: 'color', prop: p.name, ident: ident(p.name) };
      colorParams.set(p.name, param);
      return { ...p, param };
    });

    type Item = { mid: string; combo: Cell[]; tree: DExpr };
    const run = (pts: readonly Point[]): 'ok' | 'points' | 'big' => {
      comp.bodies.clear();
      const items: Item[] = [];
      for (const mid of members.keys()) {
        const m = this.masters.get(mid)!;
        const mine = pts.filter((p) => p.master === mid);
        const own = slots.filter((s) => s.nodeIds.has(mid));
        for (const combo of combosOf(mid)) {
          const props = propsOf(mid, combo);
          const root = this.expandMaster(m, props, overridesOf(mine));
          const fileCtx: FlutterCtx = {
            ...this.base,
            used: comp.used,
            deps: comp.deps,
            components: this,
            slots: new Map(own.map((s): [string, SlotHook] => [s.nodeIds.get(mid)!, { name: s.ident, mode: 'param' }])),
          };
          let tree = treeOf(fileCtx, root);
          const defaults = new Map<string, string>();
          if (mine.length && root) {
            const t = holesRegex(flat(tree), new Map(mine.map((p) => [p.lit, COLOR_RE])));
            const hit = t.re.exec(flat(treeOf({ ...scratch(), slots: new Map([...fileCtx.slots!].map(([k, h]) => [k, { ...h }])) }, this.expandMaster(m, props))));
            if (!hit) return 'points';
            for (const p of mine) {
              const g = t.names.get(p.lit);
              if (g) defaults.set(p.param!.ident, hit.groups![g]!);
            }
          }
          tree = mapLeaves(tree, (leaf) => this.substitute(leaf, mid, textParams, mine, defaults));
          const hooks = new Map(own.map((s): [string, SlotHook] => [s.nodeIds.get(mid)!, { name: s.ident, mode: 'placeholder' }]));
          const body = root ? flat(nodeBody({ ...scratch(), slots: hooks }, unpositioned(root))) : 'const SizedBox.shrink()';
          comp.bodies.set(comboKey(combo), { body, slots: new Map([...hooks.values()].map((h) => [h.name, h.printed ?? ''])), defaults });
          items.push({ mid, combo, tree });
        }
      }
      const leaf = factor ? this.partition(drivers, items) : new Set<Driver>();
      if (!leaf) return 'big';
      const isLeaf = (i: number) => leaf.has(drivers[i]!);
      comp.subject = drivers.filter((_, i) => !isLeaf(i));
      const buckets = new Map<string, Item[]>();
      for (const it of items) {
        const k = it.mid + comboKey(it.combo.map((c, i) => (isLeaf(i) ? null : c)));
        const b = buckets.get(k) ?? [];
        b.push(it);
        buckets.set(k, b);
      }
      const byTree = new Map<string, { patterns: string[]; tree: DExpr }>();
      for (const b of buckets.values()) {
        const tree = b.length === 1 ? b[0]!.tree : this.mergeLeaves(drivers, leaf, b);
        const key = print(tree);
        const pattern = this.pattern(comp.subject, b[0]!.combo.filter((_, i) => !isLeaf(i)));
        const g = byTree.get(key);
        if (g) g.patterns.push(pattern);
        else byTree.set(key, { patterns: [pattern], tree });
      }
      comp.groups = [...byTree.values()];
      return 'ok';
    };
    const attempt = (): boolean => {
      let r = run(points);
      if (r === 'points') {
        points = [];
        r = run(points);
      }
      return r === 'ok';
    };
    if (!attempt()) {
      // Factoring failed (too many structural props): narrow the domain and try again.
      if (restricted) return null;
      restrict();
      if (!members.size || count() > FACTOR_MAX) return null;
      drivers = driversOf();
      factor = count() > COMBOS_MAX;
      comp.drivers = drivers;
      comp.subject = drivers;
      comp.enums = drivers.filter((d): d is EnumParam => d.kind === 'enum').map((d) => `enum ${d.type} { ${[...d.values.values()].join(', ')} }`);
      if (!attempt()) return null;
    }
    comp.points = points;
    comp.params = [...params.filter((p) => p.kind !== 'bool' && p.kind !== 'enum' ? true : drivers.includes(p)), ...new Set(points.filter((p) => members.has(p.master)).map((p) => p.param!))];
    const axisCombos = drivers.filter((d): d is EnumParam => d.axis === true).reduce((n, d) => n * d.values.size, 1);
    comp.holes = setName !== undefined && axisCombos > members.size;
    return comp;
  }

  /**
   * Candidate color override points per instance in the document (stored order). `complete` = every override of that instance
   * is a supported point; only complete instances contribute parameters (the others stay inline).
   */
  private pointsOf(members: ReadonlyMap<string, unknown>): { points: Point[]; complete: boolean }[] {
    const out: { points: Point[]; complete: boolean }[] = [];
    const byId = new Map<string, Point>();
    for (const [inst, mid] of this.instancesOf(new Set(members.keys()))) {
      const master = this.masters.get(mid)!;
      const overrides = isObj(inst.overrides) ? inst.overrides : {};
      const mine: Point[] = [];
      let complete = true;
      for (const [rawKey, o] of Object.entries(overrides)) {
        const key = rawKey === inst.componentId || rawKey === mid ? '' : rawKey;
        // Nodes inside nested instances do not become parameters (their nested component stays a use).
        const node = key === '' ? master : this.stored.get(key);
        // Default slot content is replaced by users: nodes in it are not parameter points.
        if (!isObj(o) || key.includes('/') || !node || slotted(master).has(key)) {
          complete = false;
          continue;
        }
        for (const [prop, v] of Object.entries(o)) {
          const ok =
            prop === 'fills'
              ? Array.isArray(v) && v.length === 1 && isObj(v[0]) && v[0].type === 'solid' && Object.keys(v[0]).every((k) => k === 'type' || k === 'color')
              : prop === 'stroke'
                ? isObj(v) && isObj(node.stroke) && Object.keys({ ...v, ...node.stroke }).every((k) => k === 'color' || JSON.stringify(v[k]) === JSON.stringify(node.stroke![k as never]))
                : prop === 'color' && typeof v === 'string';
          if (!ok) {
            complete = false;
            continue;
          }
          const id = `${mid}\n${key}\n${prop}`;
          let pt = byId.get(id);
          if (!pt) {
            if (byId.size >= POINTS_MAX) {
              complete = false;
              continue;
            }
            const hex = `#E0F1${byId.size.toString(16).padStart(2, '0').toUpperCase()}`;
            const suffix = prop === 'fills' ? 'Background' : prop === 'stroke' ? 'BorderColor' : 'Color';
            const name = key === '' ? (prop === 'fills' ? 'background' : prop === 'stroke' ? 'borderColor' : 'color') : `${camelName(String(node.name ?? ''), 'node')}${suffix}`;
            const value = prop === 'fills' ? [{ type: 'solid', color: hex }] : prop === 'stroke' ? { ...(node.stroke as Record<string, unknown>), color: hex } : hex;
            pt = { master: mid, key, prop: prop as Point['prop'], name, lit: colorLit(hex)!, value };
            byId.set(id, pt);
          }
          mine.push(pt);
        }
      }
      out.push({ points: mine, complete });
    }
    return out;
  }

  /** Component tree leaf: text marker → parameter (`p ?? 'default'` when variant defaults differ), color sentinel → `p ?? default`. */
  private substitute(leaf: string, mid: string, texts: readonly TextParam[], pts: readonly Point[], defaults: ReadonlyMap<string, string>): DExpr {
    let out = leaf;
    for (const p of texts) {
      const lit = str(sentinel(p.prop));
      if (!out.includes(lit)) continue;
      const def = p.defs.get(mid);
      const nullable = p.nullable && def !== undefined;
      if (out === lit) return nullable ? orElse(p.ident, str(def)) : p.ident;
      out = out.split(lit).join(nullable ? `(${p.ident} ?? ${str(def)})` : p.ident);
    }
    for (const p of pts) {
      const def = defaults.get(p.param!.ident);
      if (!def || !out.includes(p.lit)) continue;
      if (out === p.lit) return orElse(p.param!.ident, def);
      out = out.split(p.lit).join(`(${p.param!.ident} ?? ${def})`);
    }
    return out;
  }

  private literal(d: Driver, v: Value): string {
    return d.kind === 'bool' ? String(v) : `${d.type}.${d.values.get(String(v))}`;
  }

  private pattern(ds: readonly Driver[], combo: readonly Cell[]): string {
    const parts = ds.map((d, i) => (combo[i] === null ? '_' : this.literal(d, combo[i]!)));
    return parts.length === 1 ? parts[0]! : `(${parts.join(', ')})`;
  }

  /**
   * Factoring: the set of "leaf" drivers (changing them only changes widget tree leaves, same shape) so the main
   * `switch` branches only need the remaining drivers. null when the branches are still > COMBOS_MAX.
   */
  private partition(drivers: readonly Driver[], items: readonly { mid: string; combo: Cell[]; tree: DExpr }[]): Set<Driver> | null {
    const shapes = new Map(items.map((it) => [it, flat(mapLeaves(it.tree, () => '#'))]));
    const leaf = new Set(drivers.filter((d) => !d.axis));
    // Drivers that alone change the shape (a pair of combinations that differ only in that driver) → structural.
    for (const d of [...leaf]) {
      const k = drivers.indexOf(d);
      const seen = new Map<string, string>();
      for (const it of items) {
        const key = it.mid + comboKey(it.combo.map((c, i) => (i === k ? null : c)));
        const sh = seen.get(key);
        if (sh === undefined) seen.set(key, shapes.get(it)!);
        else if (sh !== shapes.get(it)) {
          leaf.delete(d);
          break;
        }
      }
    }
    for (;;) {
      const buckets = new Map<string, (typeof items)[number][]>();
      for (const it of items) {
        const key = it.mid + comboKey(it.combo.map((c, i) => (leaf.has(drivers[i]!) ? null : c)));
        const b = buckets.get(key) ?? [];
        b.push(it);
        buckets.set(key, b);
      }
      if (buckets.size > COMBOS_MAX) return null;
      let bad: Driver | undefined;
      for (const b of buckets.values()) {
        const other = b.find((it) => shapes.get(it) !== shapes.get(b[0]!));
        if (other) {
          bad = drivers.find((d, i) => leaf.has(d) && other.combo[i] !== b[0]!.combo[i]);
          break;
        }
      }
      if (!bad) return leaf;
      leaf.delete(bad);
    }
  }

  /** Merges the trees of one branch (same shape): leaves that differ between combinations → `switch` over leaf drivers. */
  private mergeLeaves(drivers: readonly Driver[], leaf: ReadonlySet<Driver>, bucket: readonly { combo: Cell[]; tree: DExpr }[]): DExpr {
    const lists = bucket.map((it) => {
      const out: string[] = [];
      mapLeaves(it.tree, (s) => {
        out.push(s);
        return s;
      });
      return out;
    });
    let k = 0;
    return mapLeaves(bucket[0]!.tree, (s) => {
      const vals = lists.map((l) => l[k]!);
      k++;
      return vals.every((v) => v === vals[0]) ? s : this.leafSwitch(drivers, leaf, bucket.map((it) => it.combo), vals);
    });
  }

  /** `switch` expression for one leaf: subject = the smallest set of leaf drivers that determines its value. */
  private leafSwitch(drivers: readonly Driver[], leaf: ReadonlySet<Driver>, combos: readonly Cell[][], vals: readonly string[]): string {
    const varying = drivers.map((_, i) => i).filter((i) => leaf.has(drivers[i]!) && new Set(combos.map((c) => JSON.stringify(c[i]))).size > 1);
    const subsets: number[][] = [];
    for (let mask = 1; mask < 1 << varying.length; mask++) subsets.push(varying.filter((_, j) => mask & (1 << j)));
    subsets.sort((a, b) => a.length - b.length);
    let pick = varying;
    let table = new Map<string, { cells: Cell[]; val: string }>();
    for (const sub of subsets) {
      const t = new Map<string, { cells: Cell[]; val: string }>();
      const ok = combos.every((c, j) => {
        const cells = sub.map((i) => c[i]!);
        const key = JSON.stringify(cells);
        const prev = t.get(key);
        if (prev) return prev.val === vals[j];
        t.set(key, { cells, val: vals[j]! });
        return true;
      });
      if (ok) {
        pick = sub;
        table = t;
        break;
      }
    }
    const cases = new Map<string, string[]>();
    for (const { cells, val } of table.values()) {
      const pat = cells.length === 1 ? this.literal(drivers[pick[0]!]!, cells[0]!) : `(${cells.map((c, j) => this.literal(drivers[pick[j]!]!, c!)).join(', ')})`;
      cases.set(val, [...(cases.get(val) ?? []), pat]);
    }
    const subject = pick.length === 1 ? drivers[pick[0]!]!.ident : `(${pick.map((i) => drivers[i]!.ident).join(', ')})`;
    return `switch (${subject}) { ${[...cases].map(([val, pats]) => `${pats.join(' || ')} => ${val}`).join(', ')} }`;
  }

  /** Component use for expanded node `n` when `n` is an instance root equal to its component; undefined → inline. */
  usage(ctx: FlutterCtx, n: ExpandedChildNode, parent: ParentCtx): DExpr | undefined {
    const sid = n.id.slice(n.id.lastIndexOf('/') + 1);
    const inst = this.stored.get(sid);
    if (!inst || inst.type !== 'instance') return undefined;
    const masterId = this.masterOf(inst);
    const comp = masterId ? this.component(masterId) : null;
    if (!comp || !masterId) return undefined;
    const inlined = () => {
      this.warn('instance-inlined', n.id, `Instance of "${comp.source}" differs from its component (overrides or bound values the widget cannot express); it is exported inline.`);
      return undefined;
    };
    const fixed = comp.members.get(masterId);
    if (!fixed) return inlined();
    const master = this.masters.get(masterId)!;
    const own = (prop: string) => master.component.props.some((p) => p.name === prop) && !(prop in fixed);
    const props = isObj(inst.props) ? inst.props : {};
    const value = (d: Driver): Cell => {
      if (d.axis) return fixed[d.prop]!;
      if (!own(d.prop)) return null;
      const v = props[d.prop];
      if (d.kind === 'bool') return typeof v === 'boolean' ? v : d.def;
      return typeof v === 'string' && d.values.has(v) ? v : d.def;
    };
    const expected = comp.bodies.get(comboKey(comp.drivers.map(value)));
    if (!expected) return inlined();
    const hooks = new Map<string, SlotHook>();
    for (const p of comp.params) if (p.kind === 'slot' && p.nodeIds.has(masterId)) hooks.set(`${n.id}/${p.nodeIds.get(masterId)!}`, { name: p.ident, mode: 'placeholder' });
    const body = flat(nodeBody({ ...ctx, slots: new Map([...(ctx.slots ?? []), ...hooks]) }, n));
    const pts = comp.points.filter((p) => p.master === masterId);
    const holes = new Map<string, string>();
    for (const p of comp.params) if (p.kind === 'text' && p.defs.has(masterId)) holes.set(str(sentinel(p.prop)), STR_RE);
    for (const p of pts) holes.set(p.lit, COLOR_RE);
    const t = holesRegex(expected.body, holes);
    const hit = t.re.exec(body);
    if (!hit) return inlined();
    const captured = (token: string) => {
      const g = t.names.get(token);
      return g ? hit.groups![g] : undefined;
    };
    const args: [string, DExpr | undefined][] = [];
    for (const p of comp.params) {
      if (p.kind === 'slot') {
        const h = [...hooks.values()].find((x) => x.name === p.ident);
        if (h?.list && h.printed !== expected.slots.get(p.ident)) args.push([p.ident, h.list]);
      } else if (p.kind === 'text') {
        const def = p.defs.get(masterId);
        if (def === undefined) continue;
        const v = captured(str(sentinel(p.prop))) ?? (typeof props[p.prop] === 'string' ? str(props[p.prop] as string) : str(def));
        if (v !== str(def)) args.push([p.ident, v]);
      } else if (p.kind === 'color') {
        const pt = pts.find((x) => x.param === p);
        const v = pt ? captured(pt.lit) : undefined;
        if (v !== undefined && v !== expected.defaults.get(p.ident)) args.push([p.ident, v]);
      } else {
        const v = value(p);
        if (v !== null && v !== p.def) args.push([p.ident, this.literal(p, v)]);
      }
    }
    ctx.deps.add(comp.id);
    return placeNode(ctx, n, call(comp.className, args), parent);
  }

  /** All components that were built (index.ts looks for their uses in the file text). */
  built(): FlutterComponent[] {
    return [...new Set([...this.models.values()].filter((c): c is FlutterComponent => c !== null))];
  }

  /** Dart text of one component's enums + class (without header/imports; index.ts derives imports from this text). */
  classText(c: FlutterComponent): string {
    const L: string[] = [];
    for (const e of c.enums) L.push(e, '');
    const typeOf = (p: Param) => (p.kind === 'text' ? (p.nullable ? 'String?' : 'String') : p.kind === 'bool' ? 'bool' : p.kind === 'enum' ? p.type : p.kind === 'color' ? 'Color?' : 'List<Widget>?');
    const ctorArg = (p: Param) => {
      if (p.kind === 'slot' || p.kind === 'color' || (p.kind === 'text' && p.nullable)) return `this.${p.ident}`;
      if (p.kind === 'text') return `this.${p.ident} = ${str([...p.defs.values()][0]!)}`;
      return `this.${p.ident} = ${p.kind === 'bool' ? String(p.def) : this.literal(p, p.def)}`;
    };
    const ctorArgs = ['super.key', ...c.params.map(ctorArg)];
    L.push(`class ${c.className} extends StatelessWidget {`);
    const one = `  const ${c.className}({${ctorArgs.join(', ')}});`;
    if (one.length <= 80) L.push(one);
    else L.push(`  const ${c.className}({`, ...ctorArgs.map((a) => `    ${a},`), '  });');
    if (c.params.length) L.push('');
    for (const p of c.params) L.push(`  final ${typeOf(p)} ${p.ident};`);
    const body: string[] = [];
    if (c.groups.length === 1 && !c.holes) body.push(`    return ${print(textReset(c.groups[0]!.tree), 2, 7)};`);
    else {
      const subject = c.subject.length === 1 ? c.subject[0]!.ident : `(${c.subject.map((d) => d.ident).join(', ')})`;
      // The neutral text style (see textReset) wraps the switch once, not per branch.
      const reset = c.groups.some((g) => hasText(flat(g.tree)));
      const pad = reset ? '  ' : '';
      body.push(reset ? '    return DefaultTextStyle(' : `    return switch (${subject}) {`);
      if (reset) body.push('      style: const TextStyle(),', `      child: switch (${subject}) {`);
      for (const g of c.groups) {
        const pat = g.patterns.join(' || ');
        body.push(`${pad}      ${pat} => ${print(g.tree, reset ? 4 : 3, pat.length + 4)},`);
      }
      if (c.holes) body.push(`${pad}      _ => const SizedBox.shrink(),`);
      body.push(reset ? '      },' : '    };');
      if (reset) body.push('    );');
    }
    L.push('', '  @override', '  Widget build(BuildContext context) {');
    if (usesTokens(body.join('\n'))) L.push('    final t = LakarTokens.of(context);');
    L.push(...body, '  }', '}');
    return `${L.join('\n')}\n`;
  }
}
