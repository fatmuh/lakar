// Components and instance expansion (component epic story 2, AD-10/AD-12): the I/O matrix of spec komponen-2-schema.
import { describe, expect, it } from 'vitest';
import {
  EXPANSION_NODES_MAX,
  LakarDocument,
  LakarError,
  NodeInput,
  OVERRIDABLE_PROPS,
  SCHEMA_VERSION,
  componentIssues,
  expandInstanceAt,
  expandInstances,
  expandedNodeAt,
  instanceIssues,
  jsonSchemas,
  resolveDocument,
  resolveTokens,
  zodToLakarError,
  type LakarDocument as Doc,
} from './index.js';

type Raw = Record<string, unknown>;

const docOf = (children: unknown[], extra: Raw = {}): Raw => ({
  schemaVersion: SCHEMA_VERSION,
  id: 'Dddddddd',
  rev: 0,
  ...extra,
  pages: [{ id: 'Pppppppp', name: 'P', children: [{ type: 'board', id: 'Bbbbbbbb', name: 'B', x: 0, y: 0, width: 400, height: 400, screen: 'app', children }] }],
});

const parse = (raw: unknown): Doc => {
  const r = LakarDocument.safeParse(raw);
  if (!r.success) throw zodToLakarError(r.error, 'invalid document');
  return r.data;
};

const text = (id: string, content = 'Hello', extra: Raw = {}): Raw => ({ type: 'text', id, name: `Text ${id}`, content, size: 14, ...extra });
const master = (extra: Raw = {}, children: unknown[] = [text('Tttttt01')], component: Raw = { props: [], slots: [] }): Raw => ({
  type: 'frame',
  id: 'Mmmmmmm1',
  name: 'Master',
  layout: 'column',
  fills: [{ type: 'solid', color: '#FFFFFF' }],
  component,
  children,
  ...extra,
});
const inst = (extra: Raw = {}, id = 'Iiiiiii1', componentId = 'Mmmmmmm1'): Raw => ({ type: 'instance', id, name: `Instance ${id}`, componentId, ...extra });

function thrown(fn: () => unknown): LakarError {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(LakarError);
    return e as LakarError;
  }
  return expect.unreachable('seharusnya melempar') as never;
}

/** Every expanded node by address. */
function nodes(doc: { pages: { children: unknown[] }[] }): Map<string, Raw> {
  const out = new Map<string, Raw>();
  const walk = (n: Raw) => {
    out.set(String(n.id), n);
    if (Array.isArray(n.children)) (n.children as Raw[]).forEach(walk);
  };
  for (const p of doc.pages) for (const b of p.children as Raw[]) walk(b);
  return out;
}

describe('schema v5: components and instances', () => {
  it('master and instance are valid; NodeInput accepts an instance; jsonSchemas includes instance', () => {
    expect(() => parse(docOf([master(), inst()]))).not.toThrow();
    expect(NodeInput.safeParse({ type: 'instance', name: 'I', componentId: 'Mmmmmmm1', props: { title: 'x', on: true }, overrides: { Tttttt01: { content: 'y' } } }).success).toBe(true);
    expect(JSON.stringify(jsonSchemas().node)).toContain('"const":"instance"');
  });

  it('OVERRIDABLE_PROPS: node properties without type/id/children/component', () => {
    expect(OVERRIDABLE_PROPS).toEqual(expect.arrayContaining(['content', 'fills', 'name', 'icon', 'width', 'gridColumn']));
    for (const k of ['type', 'id', 'children', 'component']) expect(OVERRIDABLE_PROPS).not.toContain(k);
  });

  it.each([
    ['forbidden override key children', inst({ overrides: { Tttttt01: { children: [] } } })],
    ['forbidden override key type', inst({ overrides: { Tttttt01: { type: 'rect' } } })],
    ['override key is not an id', inst({ overrides: { 'not-an-id': { content: 'x' } } })],
    ['props value is not a string/boolean', inst({ props: { title: 3 } })],
    ['invalid props name', inst({ props: { Title: 'x' } })],
    ['instance x without absolute', inst({ x: 4 })],
    ['instance without componentId', { type: 'instance', id: 'Iiiiiii1', name: 'I' }],
  ])('instance refused: %s', (_l, i) => {
    expect(thrown(() => parse(docOf([master(), i]))).code).toBe('SCHEMA_INVALID');
  });

  it.each([
    ['enum default outside options', { props: [{ name: 'tone', type: 'enum', options: ['a', 'b'], default: 'c', binds: [] }], slots: [] }],
    ['enum options berulang', { props: [{ name: 'tone', type: 'enum', options: ['a', 'a'], default: 'a', binds: [] }], slots: [] }],
    ['duplicate prop/slot name', { props: [{ name: 'body', type: 'text', default: '', binds: [] }], slots: [{ name: 'body', nodeId: 'Tttttt01' }] }],
    ['default of the wrong type', { props: [{ name: 'on', type: 'boolean', default: 'yes', binds: [] }], slots: [] }],
    ['bind to a forbidden property', { props: [{ name: 'title', type: 'text', default: '', binds: [{ nodeId: 'Tttttt01', prop: 'children' }] }], slots: [] }],
    ['without slots', { props: [] }],
  ])('master definition refused: %s', (_l, component) => {
    expect(thrown(() => parse(docOf([master({}, undefined, component as Raw)]))).code).toBe('SCHEMA_INVALID');
  });
});

describe('structural validation (componentIssues)', () => {
  it('document without components: empty', () => {
    expect(componentIssues(docOf([text('Tttttt01')]))).toEqual([]);
  });

  it('direct cycle: a master holds an instance of itself', () => {
    const raw = docOf([master({}, [text('Tttttt01'), inst({}, 'Iiiiiii9')])]);
    const e = thrown(() => parse(raw));
    expect(e.code).toBe('SCHEMA_INVALID');
    expect(e.message).toContain('component cycle: Mmmmmmm1 → Mmmmmmm1');
    // Commit path (no re-parse): expandInstances refuses too.
    expect(thrown(() => expandInstances(raw as unknown as Doc)).message).toContain('component cycle');
  });

  it('indirect cycle M → N → M, also through slot content', () => {
    const n = master({ id: 'Nnnnnnn1', name: 'N' }, [inst({}, 'Iiiiiii8', 'Mmmmmmm1')]);
    const m = master({}, [inst({}, 'Iiiiiii7', 'Nnnnnnn1')]);
    expect(thrown(() => parse(docOf([m, n]))).message).toMatch(/component cycle: (Mmmmmmm1 → Nnnnnnn1 → Mmmmmmm1|Nnnnnnn1 → Mmmmmmm1 → Nnnnnnn1)/);
    const ns = master({ id: 'Nnnnnnn1', name: 'N' }, [{ type: 'frame', id: 'Ffffffs1', name: 'Slot', children: [] }], { props: [], slots: [{ name: 'body', nodeId: 'Ffffffs1' }] });
    const ms = master({}, [inst({ slots: { body: [inst({}, 'Iiiiiii6', 'Mmmmmmm1')] } }, 'Iiiiiii7', 'Nnnnnnn1')]);
    expect(thrown(() => parse(docOf([ms, ns]))).message).toContain('component cycle');
  });

  it('an instance in the slot of another instance of the same master is not a cycle', () => {
    const m = master({}, [{ type: 'frame', id: 'Ffffffs1', name: 'Slot', children: [] }], { props: [], slots: [{ name: 'body', nodeId: 'Ffffffs1' }] });
    expect(() => parse(docOf([m, inst({ slots: { body: [inst({}, 'Iiiiiii2')] } })]))).not.toThrow();
  });

  it.each([
    ['missing master', [inst({}, 'Iiiiiii1', 'Gone1234')], 'component Gone1234 does not exist'],
    ['nested master', [master({}, [master({ id: 'Mmmmmmm2', name: 'M2' })])], 'must not be nested'],
    ['master in slot content', [master({}, [{ type: 'frame', id: 'Ffffffs1', name: 'S', children: [] }], { props: [], slots: [{ name: 'body', nodeId: 'Ffffffs1' }] }), inst({ slots: { body: [master({ id: 'Mmmmmmm3' })] } })], 'slot content'],
    ['duplicate ID in slot content', [master({}, [{ type: 'frame', id: 'Ffffffs1', name: 'S', children: [] }], { props: [], slots: [{ name: 'body', nodeId: 'Ffffffs1' }] }), inst({ slots: { body: [text('Ffffffs1')] } })], 'more than once'],
  ])('%s → SCHEMA_INVALID', (_l, children, msg) => {
    const e = thrown(() => parse(docOf(children)));
    expect(e.code).toBe('SCHEMA_INVALID');
    expect(e.message).toContain(msg);
  });
});

describe('expandInstances', () => {
  it('without components: the document is returned as is', () => {
    const d = parse(docOf([text('Tttttt01')]));
    expect(expandInstances(d)).toBe(d);
  });

  it('basic expansion: root at the instance address, composite descendants, position from the instance, no component; input not mutated', () => {
    const d = parse(docOf([master({ position: 'absolute', x: 10, y: 20 }), inst({ name: 'Card A' })]));
    const before = structuredClone(d);
    const out = expandInstances(d);
    const at = nodes(out);
    expect(at.get('Iiiiiii1')).toMatchObject({ type: 'frame', name: 'Card A', layout: 'column' });
    const root = at.get('Iiiiiii1')!;
    expect([root.component, root.position, root.x, root.y]).toEqual([undefined, undefined, undefined, undefined]);
    expect(at.get('Iiiiiii1/Tttttt01')).toMatchObject({ type: 'text', content: 'Hello' });
    expect(at.get('Mmmmmmm1')!.component).toEqual({ props: [], slots: [] });
    expect(d).toEqual(before);
    expect(expandInstances(d)).toEqual(out);
  });

  it('changing the master updates the instance; overrides stay', () => {
    const raw = (fill: string) => docOf([master({ fills: [{ type: 'solid', color: fill }] }), inst({ overrides: { Tttttt01: { content: 'X' } } }), inst({}, 'Iiiiiii2')]);
    const at = nodes(expandInstances(parse(raw('#E0F2FE'))));
    expect(at.get('Iiiiiii1')!.fills).toEqual([{ type: 'solid', color: '#E0F2FE' }]);
    expect(at.get('Iiiiiii2')!.fills).toEqual([{ type: 'solid', color: '#E0F2FE' }]);
    expect(at.get('Iiiiiii1/Tttttt01')!.content).toBe('X');
    expect(at.get('Iiiiiii2/Tttttt01')!.content).toBe('Hello');
  });

  it('a root override with null removes the master property', () => {
    const at = nodes(expandInstances(parse(docOf([master(), inst({ overrides: { Mmmmmmm1: { fills: null, padding: 8 } } })]))));
    expect(at.get('Iiiiiii1')!.fills).toBeUndefined();
    expect(at.get('Iiiiiii1')!.padding).toBe(8);
  });

  it('nested instances: three-segment address and the outermost instance override wins', () => {
    const k = master({ id: 'Kkkkkkk1', name: 'K' }, [text('Uuuuuuu1', 'inner')]);
    const m = master({}, [inst({ overrides: { Uuuuuuu1: { content: 'from M' } } }, 'Jjjjjjj1', 'Kkkkkkk1')]);
    const at = nodes(expandInstances(parse(docOf([k, m, inst({ overrides: { 'Jjjjjjj1/Uuuuuuu1': { content: 'Y' } } })]))));
    expect(at.get('Iiiiiii1/Jjjjjjj1')).toMatchObject({ type: 'frame', name: 'Instance Jjjjjjj1' });
    expect(at.get('Iiiiiii1/Jjjjjjj1/Uuuuuuu1')!.content).toBe('Y');
    // At its stored location (inside master M), J uses its own override.
    expect(at.get('Jjjjjjj1/Uuuuuuu1')!.content).toBe('from M');
  });

  it('props: text → content, boolean → visible, enum → icon; instance value or default', () => {
    const component = {
      props: [
        { name: 'title', type: 'text', default: 'Title', binds: [{ nodeId: 'Tttttt01', prop: 'content' }] },
        { name: 'showIcon', type: 'boolean', default: true, binds: [{ nodeId: 'Cccccc01', prop: 'visible' }] },
        { name: 'tone', type: 'enum', options: ['star', 'check'], default: 'star', binds: [{ nodeId: 'Cccccc01', prop: 'icon' }] },
      ],
      slots: [],
    };
    const icon = { type: 'icon', id: 'Cccccc01', name: 'Icon', lib: 'lucide', icon: 'house', size: 16 };
    const m = master({}, [text('Tttttt01'), icon], component);
    const d = parse(docOf([m, inst(), inst({ props: { title: 'New', tone: 'check' } }, 'Iiiiiii2'), inst({ props: { showIcon: false } }, 'Iiiiiii3')]));
    const at = nodes(expandInstances(d));
    expect(at.get('Iiiiiii1/Tttttt01')!.content).toBe('Title');
    expect(at.get('Iiiiiii1/Cccccc01')!.icon).toBe('star');
    expect(at.get('Iiiiiii2/Tttttt01')!.content).toBe('New');
    expect(at.get('Iiiiiii2/Cccccc01')!.icon).toBe('check');
    expect(at.has('Iiiiiii3/Cccccc01')).toBe(false);
    expect(at.has('Iiiiiii3/Tttttt01')).toBe(true);
    // The master itself does not apply default props (only instances).
    expect(at.get('Tttttt01')!.content).toBe('Hello');
  });

  it('a boolean visible on the root removes the whole instance', () => {
    const component = { props: [{ name: 'on', type: 'boolean', default: true, binds: [{ nodeId: 'Mmmmmmm1', prop: 'visible' }] }], slots: [] };
    const at = nodes(expandInstances(parse(docOf([master({}, undefined, component), inst({ props: { on: false } })]))));
    expect(at.has('Iiiiiii1')).toBe(false);
  });

  it('slot: instance content replaces the slot frame children with its stored IDs; no content → master children', () => {
    const slotFrame = { type: 'frame', id: 'Ffffffs1', name: 'Slot', layout: 'column', children: [text('Tttttt02', 'default')] };
    const m = master({}, [text('Tttttt01'), slotFrame], { props: [], slots: [{ name: 'body', nodeId: 'Ffffffs1' }] });
    const at = nodes(expandInstances(parse(docOf([m, inst({ slots: { body: [text('Sssssss1', 'filled')] } }), inst({}, 'Iiiiiii2')]))));
    expect((at.get('Iiiiiii1/Ffffffs1')!.children as Raw[]).map((c) => c.id)).toEqual(['Sssssss1']);
    expect(at.get('Sssssss1')!.content).toBe('filled');
    expect((at.get('Iiiiiii2/Ffffffs1')!.children as Raw[]).map((c) => c.id)).toEqual(['Iiiiiii2/Tttttt02']);
  });

  it('an inherited empty override entry is still reported as orphaned when its key does not exist (diagnostic compatibility)', () => {
    const out = expandInstances(parse(docOf([master(), inst({ overrides: { Gone1234: {} } })])));
    expect(instanceIssues(out).map((i) => [i.kind, i.key])).toEqual([['override', 'Gone1234']]);
  });

  it('orphan overrides and stale references: ignored and reported once per stored instance', () => {
    const component = {
      props: [
        { name: 'title', type: 'text', default: 'Title', binds: [{ nodeId: 'Gone0001', prop: 'content' }] },
        { name: 'tone', type: 'enum', options: ['a', 'b'], default: 'a', binds: [] },
      ],
      slots: [{ name: 'body', nodeId: 'Tttttt01' }],
    };
    const d = parse(docOf([master({}, undefined, component), inst({ props: { tone: 'z', extra: 'x' }, overrides: { Gone1234: { content: 'x' }, Tttttt01: { content: 'ok' } }, slots: { other: [] } })]));
    const out = expandInstances(d);
    expect(nodes(out).get('Iiiiiii1/Tttttt01')!.content).toBe('ok');
    const issues = instanceIssues(out).map((i) => `${i.kind}:${i.key}`);
    expect(issues.sort()).toEqual(['bind:title.Gone0001', 'override:Gone1234', 'prop:extra', 'prop:tone', 'slot:body', 'slot:other']);
    expect(instanceIssues(out).every((i) => i.boardId === 'Bbbbbbbb' && i.instanceId === 'Iiiiiii1' && i.instanceName === 'Instance Iiiiiii1')).toBe(true);
    // resolveDocument passes the report on to its result.
    expect(instanceIssues(resolveDocument(d))).toHaveLength(6);
  });

  it('an instance inside a master reports once (stored location), its copies do not', () => {
    const k = master({ id: 'Kkkkkkk1', name: 'K' });
    const m = master({}, [inst({ overrides: { Gone1234: { content: 'x' } } }, 'Jjjjjjj1', 'Kkkkkkk1')]);
    const out = expandInstances(parse(docOf([k, m, inst(), inst({}, 'Iiiiiii2')])));
    expect(instanceIssues(out).map((i) => i.instanceId)).toEqual(['Jjjjjjj1']);
  });

  it('override with an invalid value: that property is ignored and reported, valid properties in the same patch stay (story 3)', () => {
    const out = expandInstances(parse(docOf([master(), inst({ overrides: { Tttttt01: { size: -1, content: 'Ok' } } })])));
    expect(nodes(out).get('Iiiiiii1/Tttttt01')).toMatchObject({ size: 14, content: 'Ok' });
    expect(instanceIssues(out)).toEqual([expect.objectContaining({ instanceId: 'Iiiiiii1', kind: 'override', key: 'Tttttt01', detail: expect.stringContaining('size') })]);
  });

  it('master changes type: override keys that do not apply to the new type are ignored and reported', () => {
    const m = master({}, [{ type: 'rect', id: 'Tttttt01', name: 'Line', width: 10, height: 2 }]);
    const out = expandInstances(parse(docOf([m, inst({ overrides: { Tttttt01: { content: 'X', name: 'Promo line' } } })])));
    const t = nodes(out).get('Iiiiiii1/Tttttt01')!;
    expect(t).toMatchObject({ type: 'rect', name: 'Promo line' });
    expect(t.content).toBeUndefined();
    expect(instanceIssues(out).map((i) => [i.kind, i.key])).toEqual([['override', 'Tttttt01']]);
  });

  it('x override without position on a flow node: ignored (xy refine attribution); together with position absolute: applies', () => {
    const bad = expandInstances(parse(docOf([master(), inst({ overrides: { Tttttt01: { x: 10 } } })])));
    expect(nodes(bad).get('Iiiiiii1/Tttttt01')!.x).toBeUndefined();
    expect(instanceIssues(bad)).toHaveLength(1);
    const ok = expandInstances(parse(docOf([master(), inst({ overrides: { Tttttt01: { x: 10, position: 'absolute' } } })])));
    expect(nodes(ok).get('Iiiiiii1/Tttttt01')).toMatchObject({ x: 10, position: 'absolute' });
    expect(instanceIssues(ok)).toEqual([]);
  });

  it('bind of a mismatched type (text prop to size): the bind is ignored and reported, without refusing the document', () => {
    const def = { props: [{ name: 'title', type: 'text', default: 'Big', binds: [{ nodeId: 'Tttttt01', prop: 'size' }] }], slots: [] };
    const out = expandInstances(parse(docOf([master({}, [text('Tttttt01')], def), inst()])));
    expect(nodes(out).get('Iiiiiii1/Tttttt01')!.size).toBe(14);
    expect(instanceIssues(out)).toEqual([expect.objectContaining({ kind: 'bind', key: 'title.Tttttt01' })]);
  });

  it('expandInstanceAt / expandedNodeAt: one instance at its stored location; parent and name', () => {
    const d = parse(docOf([master(), inst({ overrides: { Tttttt01: { content: 'X' } } })]));
    expect(expandInstanceAt(d, 'Zzzzzzzz')).toBeUndefined();
    expect(expandInstanceAt(d, 'Iiiiiii1')).toEqual(nodes(expandInstances(d)).get('Iiiiiii1'));
    const hit = expandedNodeAt(d, 'Iiiiiii1/Tttttt01')!;
    expect(hit.node).toMatchObject({ content: 'X' });
    expect(hit.parentId).toBe('Iiiiiii1');
    expect(hit.names).toEqual(['Instance Iiiiiii1', 'Text Tttttt01']);
    expect(expandedNodeAt(d, 'Iiiiiii1')!.parent).toBeNull();
    expect(expandedNodeAt(d, 'Iiiiiii1/Zzzzzzzz')).toBeUndefined();
    expect(expandedNodeAt(d, 'Mmmmmmm1/Tttttt01')).toBeUndefined();
  });

  it('a token of the wrong slot through an override → SCHEMA_INVALID wrong token type (resolveDocument)', () => {
    const tokens = { 'space.4': { type: 'spacing', value: 16 } };
    const e = thrown(() => resolveDocument(parse(docOf([master(), inst({ overrides: { Tttttt01: { color: { $token: 'space.4' } } } })], { tokens }))));
    expect(e.code).toBe('SCHEMA_INVALID');
    expect(e.message).toContain('wrong token type');
  });

  it('unknown token in an orphan override → TOKEN_UNKNOWN', () => {
    const e = thrown(() => resolveDocument(parse(docOf([master(), inst({ overrides: { Gone1234: { color: { $token: 'colors.nope' } } } })]))));
    expect(e.code).toBe('TOKEN_UNKNOWN');
  });

  it('tokens in a master are resolved per instance; the resolveDocument result has composite addresses', () => {
    const tokens = { 'colors.a': { type: 'color', value: '#111111' } };
    const r = resolveDocument(parse(docOf([master({}, [text('Tttttt01', 'x', { color: { $token: 'colors.a' } })]), inst()], { tokens })));
    expect(nodes(r).get('Iiiiiii1/Tttttt01')!.color).toBe('#111111');
  });

  it('expansion limit: an explosion of nested instances is refused', () => {
    // A chain of 6 masters, each holding 8 instances of the next master: 8^6 nodes.
    const ids = ['Aaaaaaa1', 'Aaaaaaa2', 'Aaaaaaa3', 'Aaaaaaa4', 'Aaaaaaa5', 'Aaaaaaa6'];
    let n = 0;
    const id = () => `Xx${String(n++).padStart(6, '0')}`;
    const masters = ids.map((mid, i) =>
      master({ id: mid, name: mid }, i === ids.length - 1 ? [text(id())] : Array.from({ length: 8 }, () => inst({}, id(), ids[i + 1]))),
    );
    expect(8 ** 5).toBeGreaterThan(EXPANSION_NODES_MAX / 2);
    const e = thrown(() => expandInstances(parse(docOf([...masters, inst({}, id(), ids[0])]))));
    expect(e.message).toContain(`instance expansion exceeds ${EXPANSION_NODES_MAX} nodes`);
  });
});

describe('expandInstances: review results', () => {
  const slotMaster = (id: string, kids: unknown[] = [text(`${id.slice(0, 6)}t1`, 'default')]) =>
    master({ id, name: id }, [{ type: 'frame', id: `${id.slice(0, 6)}s1`, name: 'Slot', layout: 'column', children: kids }], {
      props: [{ name: 'on', type: 'boolean', default: true, binds: [{ nodeId: `${id.slice(0, 6)}s1`, prop: 'visible' }] }],
      slots: [{ name: 'body', nodeId: `${id.slice(0, 6)}s1` }],
    });

  it('an override of a nested node that is hidden or replaced by a slot of an inner instance: not orphaned', () => {
    const k = slotMaster('Kkkkkkk1');
    const hide = master({}, [inst({ props: { on: false } }, 'Jjjjjjj1', 'Kkkkkkk1')]);
    const out1 = expandInstances(parse(docOf([k, hide, inst({ overrides: { 'Jjjjjjj1/Kkkkkkt1': { content: 'x' }, 'Jjjjjjj1/Kkkkkks1': { padding: 4 } } })])));
    expect(instanceIssues(out1)).toEqual([]);
    const fill = master({}, [inst({ slots: { body: [text('Sssssss1', 'filled')] } }, 'Jjjjjjj1', 'Kkkkkkk1')]);
    const out2 = expandInstances(parse(docOf([k, fill, inst({ overrides: { 'Jjjjjjj1/Kkkkkkt1': { content: 'x' }, Sssssss1: { content: 'y' } } })])));
    expect(instanceIssues(out2)).toEqual([]);
    expect(nodes(out2).get('Iiiiiii1/Sssssss1')!.content).toBe('y');
  });

  it('instance in slot content: the address uses the owner prefix (top level and inside a master copy)', () => {
    const k = master({ id: 'Kkkkkkk1', name: 'K' }, [text('Uuuuuuu1', 'inner')]);
    const n = slotMaster('Nnnnnnn1');
    const m = master({}, [inst({ slots: { body: [inst({}, 'Lllllll1', 'Kkkkkkk1')] } }, 'Jjjjjjj1', 'Nnnnnnn1')]);
    const at = nodes(expandInstances(parse(docOf([k, n, m, inst(), inst({ slots: { body: [inst({}, 'Lllllll2', 'Kkkkkkk1')] } }, 'Iiiiiii2', 'Nnnnnnn1')]))));
    expect(at.get('Lllllll1/Uuuuuuu1')!.content).toBe('inner');
    expect(at.get('Iiiiiii1/Lllllll1/Uuuuuuu1')!.content).toBe('inner');
    expect((at.get('Iiiiiii1/Jjjjjjj1/Nnnnnns1')!.children as Raw[]).map((c) => c.id)).toEqual(['Iiiiiii1/Lllllll1']);
    expect(at.get('Lllllll2/Uuuuuuu1')!.content).toBe('inner');
  });

  it('a stale report carries the board where the instance is stored (two boards)', () => {
    const raw = docOf([master(), inst({ overrides: { Gone0001: { content: 'x' } } })]) as { pages: { children: Raw[] }[] };
    raw.pages[0]!.children.push({ type: 'board', id: 'Bbbbbbb2', name: 'B2', x: 500, y: 0, width: 400, height: 400, screen: 'app', children: [inst({ overrides: { Gone0002: { content: 'y' } } }, 'Iiiiiii2')] });
    const issues = instanceIssues(expandInstances(parse(raw)));
    expect(issues.map((i) => [i.boardId, i.instanceId, i.key])).toEqual([
      ['Bbbbbbbb', 'Iiiiiii1', 'Gone0001'],
      ['Bbbbbbb2', 'Iiiiiii2', 'Gone0002'],
    ]);
  });

  it('an instance whose root is hidden by its own prop: does not report (there is no node to point at)', () => {
    const component = { props: [{ name: 'on', type: 'boolean', default: true, binds: [{ nodeId: 'Mmmmmmm1', prop: 'visible' }] }], slots: [] };
    const out = expandInstances(parse(docOf([master({}, undefined, component), inst({ props: { on: false }, overrides: { Gone1234: { content: 'x' } } })])));
    expect(instanceIssues(out)).toEqual([]);
  });

  it('resolveTokens on a stored document with instances (codegen path): instances intact, token refs replaced', () => {
    const tokens = { 'colors.a': { type: 'color', value: '#111111' } };
    const d = parse(docOf([master({}, [text('Tttttt01', 'x', { color: { $token: 'colors.a' } })]), inst({ overrides: { Tttttt01: { color: { $token: 'colors.a' } } } })], { tokens }));
    const r = resolveTokens(d);
    const at = nodes(r);
    expect(at.get('Tttttt01')!.color).toBe('#111111');
    expect(at.get('Iiiiiii1')).toMatchObject({ type: 'instance', componentId: 'Mmmmmmm1', overrides: { Tttttt01: { color: '#111111' } } });
  });
});

// v16 (spec-variant-set): masters marked with variantOf form a set; an instance picks through `variant`.
describe('variant set (v16)', () => {
  const toneEnum = { name: 'tone', type: 'enum', options: ['solid', 'ghost'], default: 'solid', binds: [] };
  /** Variant master of one 'button' set; the child id is a parameter because IDs are unique per document. */
  const vMaster = (id: string, tone: string, content: string, extra: Raw = {}, childId = 'Tttttt01') =>
    master({ id, name: `Button ${tone}`, variantOf: { set: 'button', props: { tone } }, ...extra }, [text(childId, content)], { props: [toneEnum], slots: [] });
  const issuesOf = (children: unknown[]) => componentIssues(docOf(children) as never);

  it('schema: variantOf on a master and variant on an instance are accepted; a non-set master without variantOf stays valid', () => {
    const d = parse(docOf([vMaster('Mmmmmmm1', 'solid', 'Solid'), vMaster('Mmmmmmm2', 'ghost', 'Ghost', {}, 'Tttttt02'), inst({ variant: { tone: 'ghost' } }), master({ id: 'Mmmmmmm3' }, [text('Tttttt09')])]));
    expect(componentIssues(d as never)).toEqual([]);
  });

  it('variantOf on a non-master node is refused structurally', () => {
    const i = issuesOf([text('Tttttt01', 'x', { variantOf: { set: 's', props: {} } })]);
    expect(i.some((m) => m.message.includes('variantOf is only for master nodes'))).toBe(true);
  });

  it('axis is not an enum prop of the master / value outside options → issue', () => {
    const bad = vMaster('Mmmmmmm1', 'solid', 'x');
    (bad.variantOf as Raw).props = { nope: 'solid' };
    const i1 = issuesOf([bad]);
    expect(i1.some((m) => m.message.includes('is not an enum prop'))).toBe(true);
    const bad2 = vMaster('Mmmmmmm2', 'neon', 'x');
    const i2 = issuesOf([bad2]);
    expect(i2.some((m) => m.message.includes('must be one of options'))).toBe(true);
  });

  it('different axes between masters of one set → issue; duplicate combination → issue', () => {
    const a = vMaster('Mmmmmmm1', 'solid', 'x');
    const b = vMaster('Mmmmmmm2', 'ghost', 'y', {}, 'Tttttt02');
    (b.variantOf as Raw).props = { tone: 'ghost', size: 'm' };
    expect(issuesOf([a, b]).some((m) => m.message.includes('axis'))).toBe(true);
    const c = vMaster('Mmmmmmm3', 'solid', 'z', {}, 'Tttttt03');
    expect(issuesOf([a, c]).some((m) => m.message.includes('combination'))).toBe(true);
  });

  it('an instance variant picks another master in the set; without variant → anchor (backward compatible)', () => {
    const d = parse(docOf([vMaster('Mmmmmmm1', 'solid', 'Solid'), vMaster('Mmmmmmm2', 'ghost', 'Ghost', {}, 'Tttttt02'), inst({ variant: { tone: 'ghost' } }, 'Iiiiiii1'), inst({}, 'Iiiiiii2')]));
    const at = nodes(expandInstances(d));
    // The address root stays the instance id; the children come from the ghost master (its child ids differ).
    expect(at.get('Iiiiiii1/Tttttt01')).toBeUndefined();
    const kids1 = (at.get('Iiiiiii1')!.children as Raw[]).map((c) => c.id);
    expect(kids1).toEqual(['Iiiiiii1/Tttttt02']);
    expect(at.get('Iiiiiii1/Tttttt02')!.content).toBe('Ghost');
    const kids2 = (at.get('Iiiiiii2')!.children as Raw[]).map((c) => c.id);
    expect(kids2).toEqual(['Iiiiiii2/Tttttt01']);
  });

  it('variant on an instance whose anchor is not a variant → issue; missing/extra axis → issue; unknown combination → issue', () => {
    const plain = master({ id: 'Mmmmmmm3' });
    const i1 = issuesOf([plain, inst({ componentId: 'Mmmmmmm3', variant: { tone: 'ghost' } })]);
    expect(i1.some((m) => m.message.includes('variant master'))).toBe(true);
    const a = vMaster('Mmmmmmm1', 'solid', 'x');
    const b = vMaster('Mmmmmmm2', 'ghost', 'y', {}, 'Tttttt02');
    const i2 = issuesOf([a, b, inst({ variant: {} })]);
    expect(i2.some((m) => m.message.includes('are required'))).toBe(true);
    const i3 = issuesOf([a, b, inst({ variant: { tone: 'ghost', xtra: 'z' } })]);
    expect(i3.some((m) => m.message.includes('are required'))).toBe(true);
    const c = vMaster('Mmmmmmm4', 'solid', 'z', {}, 'Tttttt04');
    (c.variantOf as Raw).set = 'other';
    const i4 = issuesOf([a, b, c, inst({ variant: { tone: 'neon' } })]);
    expect(i4.some((m) => m.message.includes('there is no variant'))).toBe(true);
  });

  it('override/bind on the resolved master uses its own ids or the anchor ids', () => {
    // An override keyed by a ghost master child id applies; the prop bind of the resolved (ghost) master is used.
    const bindComp = { props: [toneEnum, { name: 'label', type: 'text', default: 'd', binds: [{ nodeId: 'Tttttt02', prop: 'content' }] }], slots: [] };
    const g = master({ id: 'Mmmmmmm2', variantOf: { set: 'button', props: { tone: 'ghost' } } }, [text('Tttttt02', 'Ghost')], bindComp);
    const s = vMaster('Mmmmmmm1', 'solid', 'Solid');
    const d = parse(docOf([s, g, inst({ variant: { tone: 'ghost' }, props: { label: 'Search' } })]));
    const at = nodes(expandInstances(d));
    expect(at.get('Iiiiiii1/Tttttt02')!.content).toBe('Search');
  });
});

// ---------------------------------------------------------------------------
// masterForInstance (spec-perceptual-parity): variant-aware master selection, used by read-only introspection.
// ---------------------------------------------------------------------------
describe('masterForInstance', () => {
  it('returns the anchor master without variant; undefined when the component does not exist', async () => {
    const { masterForInstance } = await import('./index.js');
    const doc = parse(docOf([master()]));
    const hit = masterForInstance(doc, { componentId: 'Mmmmmmm1' });
    expect(hit?.id).toBe('Mmmmmmm1');
    expect(masterForInstance(doc, { componentId: 'Xxxxxxx1' })).toBeUndefined();
  });

  it('picks the matching variant-set master; falls back to the anchor without a match', async () => {
    const { masterForInstance } = await import('./index.js');
    const variants = [
      { type: 'frame', id: 'Mmmmmmm1', name: 'Button/primary', layout: 'row', component: { props: [{ name: 'kind', type: 'enum', options: ['primary', 'ghost'], default: 'primary', binds: [] }], slots: [] }, variantOf: { set: 'Button', props: { kind: 'primary' } }, children: [] },
      { type: 'frame', id: 'Mmmmmmm2', name: 'Button/ghost', layout: 'row', component: { props: [{ name: 'kind', type: 'enum', options: ['primary', 'ghost'], default: 'primary', binds: [] }], slots: [] }, variantOf: { set: 'Button', props: { kind: 'ghost' } }, children: [] },
    ];
    const doc = parse(docOf(variants));
    // Full match → the ghost variant master.
    const ghost = masterForInstance(doc, { componentId: 'Mmmmmmm1', variant: { kind: 'ghost' } });
    expect(ghost?.id).toBe('Mmmmmmm2');
    // No variant / no match → anchor Mmmmmmm1.
    expect(masterForInstance(doc, { componentId: 'Mmmmmmm1' })?.id).toBe('Mmmmmmm1');
    expect(masterForInstance(doc, { componentId: 'Mmmmmmm1', variant: { kind: 'nope' } })?.id).toBe('Mmmmmmm1');
  });
});
