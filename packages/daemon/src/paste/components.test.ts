// Components from repeated parts of an imported page. Every conversion is inserted the way the import routes do it and
// resolved by the real resolver, then compared with the same page without components.
import { applyOps, createDocument, transact } from '@lakar/core';
import { LakarDocument, componentIssues, instanceIssues, resolveDocument, seededRandom, type DocOp } from '@lakar/schema';
import { describe, expect, it } from 'vitest';
import { boardInsertOp, countNodes } from '../paste.js';
import { extractComponents } from './components.js';
import type { ImportedNode } from './html.js';

type Props = Record<string, unknown>;
const text = (content: string, p: Props = {}): ImportedNode => ({ type: 'text', name: content.slice(0, 40), content, size: 16, color: '#111111', ...p });
const frame = (name: string, children: ImportedNode[], p: Props = {}): ImportedNode => ({ type: 'frame', name, layout: 'column', ...p, children });
const rect = (p: Props = {}): ImportedNode => ({ type: 'rect', name: 'Image', width: 40, height: 40, ...p });
const path = (p: Props = {}): ImportedNode => ({ type: 'path', name: 'Path', d: 'M0 0L10 10', viewBox: [0, 0, 10, 10], width: 10, height: 10, ...p });
const solid = (color: string) => [{ type: 'solid', color }];
const image = (c: string) => [{ type: 'image', assetId: c.repeat(64), fit: 'cover' }];
const card = (title: string, body: string, p: Props = {}) => frame('Card', [rect({ fills: image('a') }), text(title, { tag: 'h3', size: 20 }), text(body, { tag: 'p' })], { fills: solid('#FFFFFF'), padding: 16, ...p });
const page = (...children: ImportedNode[]): ImportedNode => frame('Page', children, { width: 1200 });

/** Ids as `capture.ts` gives them. */
function withIds(root: ImportedNode): ImportedNode {
  let n = 0;
  const walk = (x: ImportedNode): ImportedNode => ({ ...x, id: `c${(n++).toString(36).padStart(7, '0')}`, ...(x.children ? { children: x.children.map(walk) } : {}) });
  return walk(root);
}
const all = (n: ImportedNode): ImportedNode[] => [n, ...(n.children ?? []).flatMap(all)];
const masters = (n: ImportedNode) => all(n).filter((x) => x.component);
const instances = (n: ImportedNode) => all(n).filter((x) => x.type === 'instance');
const named = (n: ImportedNode, name: string) => all(n).find((x) => x.name === name)!;
const propNames = (n: ImportedNode) => (n.component as { props: { name: string }[] }).props.map((p) => p.name);

const BOARD = { type: 'board', name: 'Import', x: 0, y: 0, width: 1200, height: 800, screen: 'landing' };
const KEYFRAMES: DocOp = { op: 'setKeyframes', keyframes: { rise: { steps: [{ offset: 0, props: { opacity: 0 } }, { offset: 1, props: { opacity: 1 } }] } } } as unknown as DocOp;

async function insert(node: ImportedNode) {
  const empty = createDocument();
  const { op, contentId } = boardInsertOp(BOARD, node, empty.pages[0]!.id, empty);
  const { doc } = await transact(empty, { sessionId: 't', description: 't' }, (tx) => applyOps(tx, [KEYFRAMES, op]));
  return { doc, contentId };
}
const contentOf = (doc: LakarDocument) => (resolveDocument(doc).pages[0]!.children[0] as unknown as ImportedNode).children![0]!;

/** Both trees without ids; a master may have a new name. */
function plain(n: ImportedNode, before?: ImportedNode): Props {
  const { id: _i, component, children, ...rest } = n;
  return { ...rest, ...(component && before ? { name: before.name } : {}), ...(children ? { children: children.map((c, i) => plain(c, before?.children?.[i])) } : {}) };
}

/** Converts, inserts both versions, and checks that the document is valid and looks the same. */
async function convert(root: ImportedNode, ids = true) {
  const input = ids ? withIds(root) : root;
  const copy = structuredClone(input);
  const r = extractComponents(input);
  expect(input, 'the input is not changed').toEqual(copy);
  const before = contentOf((await insert(input)).doc);
  const { doc, contentId } = await insert(r.node);
  expect(LakarDocument.safeParse(doc).success).toBe(true);
  expect(componentIssues(doc)).toEqual([]);
  expect(instanceIssues(resolveDocument(doc))).toEqual([]);
  expect(plain(contentOf(doc), before)).toEqual(plain(before));
  expect(masters(r.node)).toHaveLength(r.components);
  expect(instances(r.node)).toHaveLength(r.instances);
  return { ...r, input, doc, contentId };
}
async function untouched(root: ImportedNode) {
  const input = withIds(root);
  const r = extractComponents(input);
  expect(r).toEqual({ node: input, components: 0, instances: 0 });
  expect(r.node).toBe(input);
}

describe('extractComponents: repeated cards', () => {
  it('the first card becomes the master and the others keep only what differs', async () => {
    const r = await convert(
      page(
        card('Fast', 'Ships in a day'),
        card('Safe', 'Ships in a day', { fills: solid('#EEEEEE') }),
        { ...card('Open', 'Read the code'), position: 'absolute', x: 10, y: 20, width: 300 },
      ),
    );
    expect([r.components, r.instances]).toEqual([1, 2]);
    const [master, second, third] = r.node.children!;
    expect(master).toMatchObject({ type: 'frame', name: 'Card', component: { slots: [], props: [{ name: 'title', type: 'text', default: 'Fast' }, { name: 'text', type: 'text', default: 'Ships in a day' }] } });
    const title = master!.children![1]!.id as string;
    const body = master!.children![2]!.id as string;
    expect(second).toEqual({
      type: 'instance',
      id: r.input.children![1]!.id,
      name: 'Card',
      componentId: master!.id,
      props: { title: 'Safe' },
      overrides: { [master!.id as string]: { fills: solid('#EEEEEE') }, [title]: { name: 'Safe' } },
    });
    expect(third).toMatchObject({ position: 'absolute', x: 10, y: 20, props: { title: 'Open', text: 'Read the code' } });
    expect(third!.overrides).toEqual({ [master!.id as string]: { width: 300 }, [title]: { name: 'Open' }, [body]: { name: 'Read the code' } });
  });

  it('a different image and a property that only the master has become overrides', async () => {
    const other = card('C', 'c');
    other.children![0] = rect({ fills: image('b') });
    delete other.fills;
    const r = await convert(page(card('A', 'a'), card('B', 'b'), other));
    const [master, , third] = r.node.children!;
    expect(third!.overrides).toMatchObject({ [master!.id as string]: { fills: null }, [master!.children![0]!.id as string]: { fills: image('b') } });
  });

  it('a featured card with its own border and shadow is still the same component', async () => {
    const r = await convert(page(card('A', 'a'), card('B', 'b', { stroke: { color: '#3B82F6', width: 1, align: 'inside' }, radius: 12 }), card('C', 'c')));
    expect([r.components, r.instances]).toEqual([1, 2]);
  });

  it('text with styled ranges stays an override together with its ranges', async () => {
    const rich = (s: string, runs?: unknown) => frame('Note', [text(s, runs ? { runs } : {}), text('same')]);
    const r = await convert(page(rich('Long first text', [{ start: 5, length: 10, style: { weight: 700 } }]), rich('Hi'), rich('Yes', [{ start: 0, length: 2, style: { color: '#FF0000' } }])));
    expect(r.components).toBe(1);
    expect(propNames(masters(r.node)[0]!)).toEqual([]);
    const key = masters(r.node)[0]!.children![0]!.id as string;
    expect(instances(r.node)[0]!.overrides).toMatchObject({ [key]: { content: 'Hi', runs: null } });
  });

  it('works on trees without ids', async () => {
    const r = await convert(page(card('A', 'a'), card('B', 'b'), card('C', 'c')), false);
    expect(r.components).toBe(1);
  });

  it('works when the root is a board', () => {
    const input = withIds({ ...BOARD, children: [page(card('A', 'a'), card('B', 'b'), card('C', 'c'))] });
    expect(extractComponents(input)).toMatchObject({ node: { type: 'board' }, components: 1, instances: 2 });
  });

  it('instances without their own fill follow the master', async () => {
    const r = await convert(page(card('A', 'a'), card('B', 'b'), card('C', 'c', { fills: solid('#EEEEEE') })));
    const content = (r.doc.pages[0]!.children[0] as unknown as ImportedNode).children![0]!;
    const masterId = masters(content)[0]!.id as string;
    const { doc } = await transact(r.doc, { sessionId: 't', description: 't' }, (tx) => applyOps(tx, [{ op: 'update', id: masterId, patch: { fills: solid('#2563EB') } }]));
    expect(contentOf(doc).children!.map((c) => c.fills)).toEqual([solid('#2563EB'), solid('#2563EB'), solid('#EEEEEE')]);
  });
});

describe('extractComponents: what is left alone', () => {
  it('two parts become a component only with four layers and nothing but other content', async () => {
    const r = await convert(page(card('A', 'a', { x: 0, y: 0, position: 'absolute' }), card('B', 'b', { x: 400, y: 0, position: 'absolute' })));
    expect([r.components, r.instances]).toEqual([1, 1]);
    await untouched(page(card('A', 'a'), card('B', 'b', { fills: solid('#000000') })));
    await untouched(page(frame('Stat', [text('1'), text('a')]), frame('Stat', [text('2'), text('b')])));
  });

  it('single layers, empty frames, two-layer wrappers and icons are never converted', async () => {
    const icon = () => frame('Icon', [path(), path({ d: 'M5 5L0 0' }), path()], { layout: 'none' });
    const four = <T>(f: () => T) => [f(), f(), f(), f()];
    await untouched(page(...four(() => text('x')), ...four(() => rect()), ...four(() => path()), ...four(() => frame('Empty', [])), ...four(() => frame('Button', [text('Go')])), ...four(icon)));
  });

  it('one child more or another layout mode is another group', async () => {
    const more = card('D', 'd');
    more.children!.push(text('extra'));
    const r = await convert(page(card('A', 'a'), card('B', 'b'), card('C', 'c'), more, card('E', 'e', { layout: 'row' })));
    expect([r.components, r.instances]).toEqual([1, 2]);
    expect(r.node.children!.slice(3)).toEqual(r.input.children!.slice(3));
  });

  it('the same boxes with an unrelated style stay apart', async () => {
    await untouched(
      page(
        frame('Hero', [text('Big', { size: 64, weight: 700, lineHeight: 1, letterSpacing: -2 }), text('sub')], { gap: 24 }),
        frame('Stat', [text('10'), text('users')]),
        frame('Legal', [text('a', { align: 'center' }), text('b', { align: 'center' })], { padding: 8, align: 'center' }),
      ),
    );
  });

  it('a different type is not grouped', async () => {
    const odd = (l: ImportedNode) => frame('Card', [l, text('a'), text('b')]);
    await untouched(page(odd(rect()), odd(path()), odd({ type: 'ellipse', name: 'Dot', width: 4, height: 4 })));
  });

  it('parts that already hold a component or an instance keep their links', async () => {
    const own = { ...card('A', 'a'), name: 'Own', component: { props: [], slots: [] } };
    const input = withIds(page(own, { type: 'instance', name: 'Own', componentId: 'c0000001' }, frame('Box', [card('B', 'b'), card('C', 'c'), card('D', 'd')])));
    const r = extractComponents(input);
    expect([r.components, r.instances]).toEqual([1, 2]);
    expect(r.node.children!.slice(0, 2)).toEqual(input.children!.slice(0, 2));
  });
});

describe('extractComponents: nesting and the whole page', () => {
  const row = (a: string, b: string, p: Props = {}) => frame('Row', [text(a), text(b, { weight: 600 })], { layout: 'row', ...p });
  const list = (s: string) => frame('List card', [text(s, { tag: 'h3' }), row(`${s}1`, 'x'), row(`${s}2`, 'y', { gap: 4 }), row(`${s}3`, 'z')]);

  it('rows inside the master become instances when a row also exists outside it', async () => {
    const r = await convert(page(list('a'), list('b'), list('c'), row('total', '9')));
    expect(r.components).toBe(2);
    const cards = masters(r.node).find((m) => m.name === 'List card')!;
    expect(cards.children!.map((c) => c.type)).toEqual(['text', 'instance', 'instance', 'instance']);
    expect(masters(r.node).find((m) => m.name === 'Row')).toBe(r.node.children![3]!.component ? r.node.children![3] : undefined);
    // A layer inside the nested row is addressed through that row.
    expect(Object.keys(instances(r.node).find((i) => i.name === 'List card')!.overrides as object).some((k) => k.includes('/'))).toBe(true);
  });

  it('rows stay plain layers when every row is inside the master', async () => {
    const r = await convert(page(list('a'), list('b'), list('c')));
    expect([r.components, r.instances]).toEqual([1, 2]);
    expect(masters(r.node)[0]!.name).toBe('List card');
  });

  it('finds the same button in the header and the footer', async () => {
    const button = (label: string) => frame('Button', [rect(), text(label), rect()], { tag: 'button', layout: 'row' });
    const r = await convert(page(frame('Header', [text('Logo'), button('Sign in')], { tag: 'header' }), frame('Main', [text('Hello')]), frame('Footer', [text('Legal'), text('2027'), button('Sign up')], { tag: 'footer' })));
    expect([r.components, r.instances]).toEqual([1, 1]);
    expect(masters(r.node)[0]!.name).toBe('Button');
    expect(propNames(masters(r.node)[0]!)).toEqual(['label']);
  });
});

describe('extractComponents: animations', () => {
  const rise = (delayMs?: number) => ({ animations: [{ keyframesRef: 'rise', durationMs: 400, ...(delayMs === undefined ? {} : { delayMs }) }] });
  const moving = (s: string, delay: number | undefined, p: Props = rise(delay)) => {
    const c = card(s, s, p);
    c.children![1] = { ...c.children![1]!, ...rise(delay) };
    return c;
  };

  it('a different delay is kept on the instance and its layers', async () => {
    const r = await convert(page(moving('A', undefined), moving('B', 100), moving('C', 200)));
    expect([r.components, r.instances]).toEqual([1, 2]);
    const key = masters(r.node)[0]!.children![1]!.id as string;
    expect(instances(r.node)[1]).toMatchObject({ ...rise(200), overrides: { [key]: rise(200) } });
  });

  it('another animation, or none, is another group', async () => {
    await untouched(page(moving('A', 0), moving('B', 0, {}), moving('C', 0, { animations: [{ presetId: 'fade' }] })));
  });
});

describe('extractComponents: names', () => {
  const box = (name: string, extra: ImportedNode[], p: Props = {}) => frame(name, [text('a'), text('b'), ...extra], p);
  const three = (f: () => ImportedNode) => [f(), f(), f()];

  it('master names are readable and unique on the page', async () => {
    const r = await convert(
      page(
        ...three(() => box('Plan', [])),
        ...three(() => box('Plan', [rect()])),
        ...three(() => box('C 12ab', [rect(), rect()], { tag: 'li' })),
        ...three(() => box('Card root a1 b2c', [rect(), rect(), rect()])),
        ...three(() => box('Frame', [rect(), rect(), rect(), rect()])),
      ),
    );
    expect(masters(r.node).map((m) => m.name).sort()).toEqual(['Block', 'Card root', 'List item', 'Plan', 'Plan 2']);
    // Instances keep the name of their layer.
    expect(instances(r.node).filter((i) => i.name === 'C 12ab')).toHaveLength(2);
  });

  it('text props are named after the role of the text, without reserved or repeated names', async () => {
    const offer = (s: string) =>
      frame('Offer', [text(`${s} big`, { size: 32 }), text(`${s} one`), text(`${s} two`), frame('Price', [text(`${s} 9`)]), frame('Cta', [text(`${s} buy`)], { tag: 'a' }), { ...text(`${s} cls`), name: 'Class' }]);
    const r = await convert(page(offer('A'), offer('B'), offer('C')));
    expect(propNames(named(r.node, 'Offer'))).toEqual(['title', 'text', 'text2', 'price', 'label', 'classText']);
  });
});

describe('extractComponents: safety and speed', () => {
  it('undoes only the group that does not resolve to the same layers', () => {
    const row = (a: string) => frame('Row', [text(a), text('x')], { layout: 'row' });
    // The resolver ignores an override with a value the schema refuses, so card B would change.
    const input = withIds(page(card('A', 'a'), card('B', 'b', { opacity: 5 }), card('C', 'c'), row('1'), row('2'), row('3')));
    const r = extractComponents(input);
    expect([r.components, r.instances]).toEqual([1, 2]);
    expect(r.node.children!.slice(0, 3)).toEqual(input.children!.slice(0, 3));
    expect(masters(r.node)[0]!.name).toBe('Row');
  });

  it('returns the input for a tree it cannot read', () => {
    const twice = withIds(page(card('A', 'a'), card('B', 'b'), card('C', 'c')));
    twice.children![1]!.id = twice.children![0]!.id;
    expect(extractComponents(twice)).toEqual({ node: twice, components: 0, instances: 0 });
    const broken = { type: 'frame', name: 'x', id: 'c0000000', children: [null, 1] } as unknown as ImportedNode;
    expect(extractComponents(broken).node).toBe(broken);
  });

  it.each([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])('random page %i looks the same', async (seed) => {
    const rnd = seededRandom(`components-${seed}`);
    const int = (n: number) => Math.floor(rnd() * n);
    const pick = <T>(a: readonly T[]): T => a[int(a.length)]!;
    const leaf = () => pick([() => text(`t${int(50)}`), () => rect({ fills: image(pick(['a', 'b'])) }), () => path(), () => text('rich text', { runs: [{ start: int(4), length: 1 + int(4), style: { weight: 700 } }] })])();
    const part = (depth: number): ImportedNode => frame(pick(['Card', 'Row', 'Css 1x2', 'Item']), Array.from({ length: 1 + int(4) }, () => (depth && rnd() < 0.5 ? part(depth - 1) : leaf())), { layout: pick(['row', 'column', 'none']) });
    const parts = Array.from({ length: 4 }, () => part(2));
    /** A copy with a few random changes. */
    const vary = (n: ImportedNode): ImportedNode => {
      const out: ImportedNode = { ...n, ...(n.children ? { children: n.children.map(vary) } : {}) };
      if (n.type === 'text' && rnd() < 0.5) Object.assign(out, { content: `other ${int(99)}`, name: `other ${int(99)}` });
      if (out.runs && rnd() < 0.5) delete out.runs;
      if (rnd() < 0.15) out.opacity = pick([0.5, 0.8]);
      if (rnd() < 0.15) Object.assign(out, { position: 'absolute', x: int(99), y: int(99) });
      if (n.type !== 'text' && rnd() < 0.15) out.fills = pick([solid('#3B82F6'), undefined]);
      if (rnd() < 0.1) out.animations = [{ presetId: 'fade', delayMs: int(900) }];
      if (n.type === 'frame' && rnd() < 0.1) out.children = [...out.children!, leaf()];
      if (n.type === 'frame' && rnd() < 0.1) delete out.layout;
      return out;
    };
    const r = await convert(page(...Array.from({ length: 30 }, () => (rnd() < 0.3 ? frame('Section', [vary(pick(parts)), vary(pick(parts))]) : vary(pick(parts))))));
    expect(r.components).toBeGreaterThan(0);
  });

  it.each([
    ['one long list of cards', (i: number) => card(`t${i}`, `b${i}`, { opacity: 1 - (i % 5) / 10 })],
    ['parts that are all styled differently', (i: number) => frame('Box', [text(`t${i}`, { lineHeight: 1 + i / 1e4, letterSpacing: i / 1e4, weight: 600 }), text(`b${i}`, { lineHeight: 2 + i / 1e4 }), rect({ radius: i, opacity: 1 - i / 1e4 })], { gap: i })],
    ['many kinds of parts', (i: number) => frame('Card', [...Array.from({ length: i % 40 }, () => text('x')), card(`t${i}`, `b${i}`)])],
  ])('handles 10,000 layers in under a second: %s', (_name, part) => {
    const parts: ImportedNode[] = [];
    for (let i = 0, n = 1; n < 9_950; i++) n += countNodes(parts[parts.push(part(i)) - 1]!);
    const root = withIds(page(...parts));
    // CPU time as well as wall time: other work on the machine must not fail this test.
    const times = [0, 0, 0].map(() => {
      const cpu = process.cpuUsage();
      const t = performance.now();
      extractComponents(root);
      const used = process.cpuUsage(cpu);
      return Math.min(performance.now() - t, (used.user + used.system) / 1000);
    });
    expect(Math.min(...times)).toBeLessThan(1_000);
  }, 60_000);
});
