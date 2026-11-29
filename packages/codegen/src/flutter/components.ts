// Master → widget Flutter, instance → pemakaian widget (spec-flutter-codegen story 2b; AD-12, AD-16). Isi widget
// diturunkan dari ekspansi instance sintetis master lewat `expandInstances` (AD-10) — satu per kombinasi nilai prop
// boolean/enum — sehingga aturan props/override/slot tidak ditulis ulang di sini (sama dengan target React). Prop text
// menjadi parameter `String` lewat penanda di `content`; slot menjadi `List<Widget>?`. Setiap instance dicek: badan
// widget hasil ekspansinya harus sama persis (teks Dart) dengan badan komponen untuk props itu, selain itu di-inline
// dengan warning `instance-inlined`. Master varian (v16) menjadi widget sendiri dengan sumbu varian tetap. Murni.
import { expandInstances, LakarError, type ComponentDef, type ExpandedChildNode, type LakarDocument } from '@lakar/schema';
import { COMBOS_MAX } from '../components.js';
import { camelName, NameAllocator, pascalName } from '../names.js';
import { storedIndex, unpositioned, type StoredIndex } from '../tree.js';
import { call, DART_RESERVED, print, str, usesTokens, widgetClassName, type DExpr } from './dart.js';
import { nodeBody, nodeWidget, placeNode, type FlutterCtx, type ParentCtx, type SlotHook } from './widgets.js';

type Value = string | boolean;
type StoredMaster = Readonly<Record<string, unknown>> & { id: string; name: string; component: ComponentDef; variantOf?: { set: string; props: Record<string, string> } };

type Param =
  | { kind: 'text'; prop: string; ident: string; def: string }
  | { kind: 'bool'; prop: string; ident: string; def: boolean }
  | { kind: 'enum'; prop: string; ident: string; def: string; type: string; values: Map<string, string> }
  | { kind: 'slot'; prop: string; ident: string; nodeId: string };
type Driver = Extract<Param, { kind: 'bool' | 'enum' }>;

/** Satu widget komponen yang sudah dibangun. */
export type FlutterComponent = {
  id: string;
  source: string;
  className: string;
  /** Path relatif akar ekspor (`components/<snake>.dart`). */
  file: string;
  params: Param[];
  drivers: Driver[];
  enums: string[];
  /** Pohon widget per kelompok kombinasi yang menghasilkan pohon sama (pola `switch`). */
  groups: { patterns: string[]; tree: DExpr }[];
  /** Badan pembanding per kombinasi (penanda text, placeholder slot) dan anak default slot per kombinasi. */
  bodies: Map<string, { body: string; slots: Map<string, string> }>;
  used: FlutterCtx['used'];
  deps: Set<string>;
};

/** Identifier yang tidak boleh menjadi nama parameter widget (selain kata cadangan Dart). */
const PARAM_RESERVED = new Set([...DART_RESERVED, 'key', 'context', 'build', 'createElement', 'debugFillProperties']);

const sentinel = (prop: string) => `${prop}`;
const comboKey = (c: readonly Value[]) => JSON.stringify(c);
const snake = (cls: string) => cls.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();

function combos(ds: readonly Driver[]): Value[][] {
  let out: Value[][] = [[]];
  for (const d of ds) {
    const vals: Value[] = d.kind === 'bool' ? [true, false] : [...d.values.keys()];
    out = out.flatMap((c) => vals.map((v) => [...c, v]));
  }
  return out;
}

/** Salin node ter-ekspansi dengan id relatif master: akar sintetis → id master, `sid/x` → `x`. */
function relabel(n: ExpandedChildNode, sid: string, masterId: string): ExpandedChildNode {
  const id = n.id === sid ? masterId : n.id.startsWith(`${sid}/`) ? n.id.slice(sid.length + 1) : n.id;
  const out = { ...n, id } as ExpandedChildNode;
  if (n.type === 'frame') (out as { children: ExpandedChildNode[] }).children = n.children.map((c) => relabel(c, sid, masterId));
  return out;
}

export class FlutterComponents {
  private readonly masters = new Map<string, StoredMaster>();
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
      if (n.component !== undefined) this.masters.set(id, n as StoredMaster);
    }
    for (const p of doc.pages) {
      this.usedIds.add(p.id);
      for (const b of p.children) this.usedIds.add(b.id);
    }
  }

  /** Komponen yang sudah dibangun (termasuk yang belum tentu dipakai). */
  get(id: string): FlutterComponent | undefined {
    return this.models.get(id) ?? undefined;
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

  /** Ekspansi instance sintetis master dengan `props` (null = akar disembunyikan bind `visible`). */
  private expandMaster(master: StoredMaster, props: Record<string, Value>): ExpandedChildNode | null {
    const id = this.synthId();
    const inst = { type: 'instance', id, name: master.name, componentId: master.id, props };
    const board = { type: 'board', id: this.synthId(), name: 'codegen', x: 0, y: 0, width: 0, height: 0, screen: 'app', children: [...this.masters.values(), inst] };
    const doc = { ...this.doc, pages: [{ id: this.synthId(), name: 'codegen', children: [board] }] } as unknown as LakarDocument;
    const n = expandInstances(doc).pages[0]!.children[0]!.children.find((c) => c.id === id);
    return n ? relabel(n, id, master.id) : null;
  }

  /** Master yang dipilih instance (varian v16: master set yang nilai sumbunya cocok; selain itu `componentId`). */
  private masterOf(inst: Readonly<Record<string, unknown>>): string | undefined {
    const anchor = this.masters.get(String(inst.componentId));
    if (!anchor) return undefined;
    const variant = inst.variant as Record<string, string> | undefined;
    if (!variant || !anchor.variantOf) return anchor.id;
    for (const m of this.masters.values()) {
      if (m.variantOf?.set !== anchor.variantOf.set) continue;
      if (Object.entries(variant).every(([k, v]) => m.variantOf!.props[k] === v)) return m.id;
    }
    return undefined;
  }

  /** Komponen untuk master `id` (dibangun sekali); null bila tidak bisa diekspor. */
  component(id: string): FlutterComponent | null {
    if (this.models.has(id)) return this.models.get(id)!;
    this.models.set(id, null);
    const master = this.masters.get(id);
    if (!master) return null;
    let c: FlutterComponent | null = null;
    try {
      c = this.build(master);
    } catch (e) {
      if (!(e instanceof LakarError)) throw e;
    }
    if (!c) this.warn('component-too-complex', id, `Component "${master.name}" could not be exported as a Flutter widget; its instances are exported inline.`);
    this.models.set(id, c);
    return c;
  }

  private warn(code: 'component-too-complex' | 'instance-inlined' | 'prop-unsupported', nodeId: string, message: string): void {
    if (!this.base.warnings.some((w) => w.code === code && w.nodeId === nodeId)) this.base.warnings.push({ code, nodeId, message });
  }

  private build(master: StoredMaster): FlutterComponent | null {
    const def = master.component;
    const fixed = master.variantOf?.props ?? {};
    const className = this.names.take(widgetClassName(pascalName(master.name)));
    const local = new NameAllocator();
    const ident = (name: string) => local.take(PARAM_RESERVED.has(name) ? `${name}Value` : name);
    const params: Param[] = [];
    const enums: string[] = [];
    for (const p of def.props) {
      if (p.name in fixed) continue;
      if (p.type === 'text') {
        if (p.binds.some((b) => b.prop !== 'content')) {
          this.warn('prop-unsupported', master.id, `Prop "${p.name}" of component "${master.name}" binds a property other than content; it is not a widget parameter.`);
          continue;
        }
        params.push({ kind: 'text', prop: p.name, ident: ident(p.name), def: p.default });
      } else if (p.type === 'boolean') {
        params.push({ kind: 'bool', prop: p.name, ident: ident(p.name), def: p.default });
      } else {
        const type = this.names.take(`${className}${pascalName(p.name)}`);
        const vals = new NameAllocator();
        const values = new Map(p.options.map((o) => [o, vals.take(((v) => (DART_RESERVED.has(v) ? `${v}Value` : v))(camelName(o, 'value')))]));
        enums.push(`enum ${type} { ${[...values.values()].join(', ')} }`);
        params.push({ kind: 'enum', prop: p.name, ident: ident(p.name), def: p.default, type, values });
      }
    }
    for (const s of def.slots) params.push({ kind: 'slot', prop: s.name, ident: ident(s.name), nodeId: s.nodeId });
    const drivers = params.filter((p): p is Driver => p.kind === 'bool' || p.kind === 'enum');
    const all = combos(drivers);
    if (all.length > COMBOS_MAX) return null;
    const slots = params.filter((p): p is Extract<Param, { kind: 'slot' }> => p.kind === 'slot');
    const comp: FlutterComponent = {
      id: master.id,
      source: master.name,
      className,
      file: `components/${snake(className)}.dart`,
      params,
      drivers,
      enums,
      groups: [],
      bodies: new Map(),
      used: { tokens: false, svg: false, support: new Set(), ui: false },
      deps: new Set(),
    };
    // Komponen sudah terdaftar selama pembangunan (instance bersarang dirinya sendiri → inline).
    const byTree = new Map<string, { patterns: string[]; tree: DExpr }>();
    for (const combo of all) {
      const props: Record<string, Value> = { ...fixed };
      for (const p of params) if (p.kind === 'text') props[p.prop] = sentinel(p.prop);
      drivers.forEach((d, i) => (props[d.prop] = combo[i]!));
      const root = this.expandMaster(master, props);
      const fileCtx: FlutterCtx = {
        ...this.base,
        used: comp.used,
        deps: comp.deps,
        components: this,
        slots: new Map(slots.map((s): [string, SlotHook] => [s.nodeId, { name: s.ident, mode: 'param' }])),
      };
      const tree: DExpr = root ? nodeWidget(fileCtx, unpositioned(root), { layout: 'root', stretch: false }) : 'const SizedBox.shrink()';
      const hooks = new Map(slots.map((s): [string, SlotHook] => [s.nodeId, { name: s.ident, mode: 'placeholder' }]));
      const cmpCtx: FlutterCtx = { ...this.base, used: { tokens: false, svg: false, support: new Set(), ui: false }, deps: new Set(), components: this, slots: hooks };
      const body = root ? print(nodeBody(cmpCtx, unpositioned(root))) : 'const SizedBox.shrink()';
      comp.bodies.set(comboKey(combo), { body, slots: new Map([...hooks.values()].map((h) => [h.name, h.printed ?? ''])) });
      const key = print(tree);
      const pattern = this.pattern(drivers, combo);
      const g = byTree.get(key);
      if (g) g.patterns.push(pattern);
      else byTree.set(key, { patterns: [pattern], tree });
    }
    comp.groups = [...byTree.values()];
    return comp;
  }

  private literal(d: Driver, v: Value): string {
    return d.kind === 'bool' ? String(v) : `${d.type}.${d.values.get(String(v))}`;
  }

  private pattern(ds: readonly Driver[], combo: readonly Value[]): string {
    const parts = ds.map((d, i) => this.literal(d, combo[i]!));
    return parts.length === 1 ? parts[0]! : `(${parts.join(', ')})`;
  }

  /**
   * Pemakaian komponen untuk node ter-ekspansi `n` bila `n` akar instance yang setara komponennya; undefined → inline.
   */
  usage(ctx: FlutterCtx, n: ExpandedChildNode, parent: ParentCtx): DExpr | undefined {
    const sid = n.id.slice(n.id.lastIndexOf('/') + 1);
    const inst = this.stored.get(sid);
    if (!inst || inst.type !== 'instance') return undefined;
    const masterId = this.masterOf(inst);
    const comp = masterId ? this.component(masterId) : null;
    if (!comp) return undefined;
    const props = (inst.props ?? {}) as Record<string, Value>;
    const value = (p: Exclude<Param, { kind: 'slot' }>): Value => {
      const v = props[p.prop];
      if (p.kind === 'text') return typeof v === 'string' ? v : p.def;
      if (p.kind === 'bool') return typeof v === 'boolean' ? v : p.def;
      return typeof v === 'string' && p.values.has(v) ? v : p.def;
    };
    const combo = comp.drivers.map(value);
    const expected = comp.bodies.get(comboKey(combo));
    if (!expected) return undefined;
    const hooks = new Map<string, SlotHook>();
    for (const p of comp.params) if (p.kind === 'slot') hooks.set(`${n.id}/${p.nodeId}`, { name: p.ident, mode: 'placeholder' });
    const ictx: FlutterCtx = { ...ctx, slots: new Map([...(ctx.slots ?? []), ...hooks]) };
    const body = print(nodeBody(ictx, n));
    let want = expected.body;
    for (const p of comp.params) if (p.kind === 'text') want = want.split(str(sentinel(p.prop))).join(str(value(p) as string));
    if (body !== want) {
      this.warn('instance-inlined', n.id, `Instance of "${comp.source}" differs from its component (overrides or bound values the widget cannot express); it is exported inline.`);
      return undefined;
    }
    const args: [string, DExpr | undefined][] = [];
    for (const p of comp.params) {
      if (p.kind === 'slot') {
        const h = [...hooks.values()].find((x) => x.name === p.ident);
        if (h?.list && h.printed !== expected.slots.get(p.ident)) args.push([p.ident, h.list]);
        continue;
      }
      const v = value(p);
      if (v === p.def) continue;
      args.push([p.ident, p.kind === 'text' ? str(v as string) : this.literal(p, v)]);
    }
    ctx.deps.add(comp.id);
    return placeNode(ctx, n, call(comp.className, args), parent);
  }

  /** Semua komponen yang berhasil dibangun (pemakaiannya dicari di teks berkas oleh index.ts). */
  built(): FlutterComponent[] {
    return [...this.models.values()].filter((c): c is FlutterComponent => c !== null);
  }

  /** Teks Dart enum + kelas satu komponen (tanpa header/impor; impor diturunkan dari teks ini oleh index.ts). */
  classText(c: FlutterComponent): string {
    const L: string[] = [];
    for (const e of c.enums) L.push(e, '');
    const fields = c.params.map((p) => {
      const type = p.kind === 'text' ? 'String' : p.kind === 'bool' ? 'bool' : p.kind === 'enum' ? p.type : 'List<Widget>?';
      return { p, type };
    });
    const ctorArgs = ['super.key', ...c.params.map((p) => (p.kind === 'slot' ? `this.${p.ident}` : `this.${p.ident} = ${p.kind === 'text' ? str(p.def) : p.kind === 'bool' ? String(p.def) : this.literal(p, p.def)}`))];
    L.push(`class ${c.className} extends StatelessWidget {`);
    const one = `  const ${c.className}({${ctorArgs.join(', ')}});`;
    if (one.length <= 80) L.push(one);
    else L.push(`  const ${c.className}({`, ...ctorArgs.map((a) => `    ${a},`), '  });');
    if (fields.length) L.push('');
    for (const { p, type } of fields) L.push(`  final ${type} ${p.ident};`);
    const sub = (s: string) => {
      let out = s;
      for (const p of c.params) if (p.kind === 'text') out = out.split(str(sentinel(p.prop))).join(p.ident);
      return out;
    };
    const body: string[] = [];
    if (c.groups.length === 1) body.push(`    return ${sub(print(c.groups[0]!.tree, 2, 7))};`);
    else {
      const subject = c.drivers.length === 1 ? c.drivers[0]!.ident : `(${c.drivers.map((d) => d.ident).join(', ')})`;
      body.push(`    return switch (${subject}) {`);
      for (const g of c.groups) {
        const pat = g.patterns.join(' || ');
        body.push(`      ${pat} => ${sub(print(g.tree, 3, pat.length + 4))},`);
      }
      body.push('    };');
    }
    L.push('', '  @override', '  Widget build(BuildContext context) {');
    if (usesTokens(body.join('\n'))) L.push('    final t = LakarTokens.of(context);');
    L.push(...body, '  }', '}');
    return `${L.join('\n')}\n`;
  }
}
