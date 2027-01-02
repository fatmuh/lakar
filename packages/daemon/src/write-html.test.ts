// `write_html` tests: pure translator, explicit dropped report, clone/replace ops, session route, and atomic validation.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SESSION_HEADER, type LakarDocument } from '@lakar/schema';
import { buildServer, loadConfig } from './index.js';
import { importWriteHtml } from './write-html/translate.js';

const baseConfig = { ...loadConfig({}), unsplashKeyFile: '/nonexistent/lakar-test/unsplash-access-key', pexelsKeyFile: '/nonexistent/lakar-test/pexels-api-key' };
const fakeRender = { screenshot: async () => new Uint8Array(), measure: async () => ({ width: 1, height: 1, nodes: [], texts: [] }) } as never;

let root: string;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'lakar-write-html-test-'));
});
afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

async function setup() {
  const dataDir = await mkdtemp(join(root, 'data-'));
  const daemon = buildServer({ config: { ...baseConfig, port: 7466, dataDir }, render: fakeRender });
  const post = (url: string, payload?: unknown, headers: Record<string, string> = {}) =>
    daemon.app.inject({ method: 'POST', url, ...(payload !== undefined ? { payload: payload as object } : {}), headers });
  const doc = async (slug: string) => JSON.parse(await readFile(join(dataDir, 'docs', `${slug}.lakar.json`), 'utf8')) as LakarDocument;
  const create = async (name: string) => {
    const r = await post('/viewer/docs', { name, board: { preset: 'mobile' } });
    expect(r.statusCode, r.body).toBe(200);
    const slug = r.json().data.slug as string;
    return { slug, board: (await doc(slug)).pages[0]!.children[0]!.id };
  };
  const session = async (slug: string) => {
    const s = await post('/sessions', { client: 'claude-code' });
    const h = { [SESSION_HEADER]: s.json().data.sessionId as string };
    expect((await post('/docs/open', { slug }, h)).statusCode).toBe(200);
    return h;
  };
  return { ...daemon, dataDir, post, doc, create, session };
}

const findNode = (doc: LakarDocument, id: string): any => {
  const walk = (n: any): any => (n.id === id ? n : (n.children ?? []).map(walk).find(Boolean));
  for (const p of doc.pages) for (const b of p.children) {
    const hit = walk(b);
    if (hit) return hit;
  }
  return undefined;
};
const nodesOf = (n: any, out: any[] = []): any[] => {
  out.push(n);
  for (const c of n.children ?? []) nodesOf(c, out);
  return out;
};

describe('write_html translator', () => {
  it('flex, padding, colour, heading, and rich text map to typed nodes', () => {
    const r = importWriteHtml('<section style="display:flex;flex-direction:column;gap:16px;padding:12px 24px;background:rgba(255,0,0,.5)"><h1>Hello <strong>world</strong><br>again</h1></section>');
    const root = r.roots[0]!;
    expect(root.kind).toBe('node');
    if (root.kind !== 'node') return;
    expect(root.node).toMatchObject({ type: 'frame', tag: 'section', layout: 'column', gap: 16, padding: [12, 24], fills: [{ type: 'solid', color: '#FF000080' }] });
    const text = root.children[0]!;
    expect(text.kind).toBe('node');
    if (text.kind !== 'node') return;
    expect(text.node).toMatchObject({ type: 'text', tag: 'h1', size: 32, weight: 700, content: 'Hello world\nagain' });
    expect(r.report.dropped).toEqual([]);
  });

  it('safe sibling margins become the parent gap; other margins are reported', () => {
    const good = importWriteHtml('<div style="display:flex;flex-direction:column"><p style="margin-bottom:16px">a</p><p style="margin-bottom:16px">b</p><p>c</p></div>');
    expect(good.roots[0]?.kind === 'node' && good.roots[0].node.rowGap).toBe(16);
    expect(good.report.dropped).toEqual([]);
    const bad = importWriteHtml('<div><p style="margin:0 auto">a</p></div>');
    expect(bad.report.dropped).toEqual([
      expect.objectContaining({ kind: 'property', name: 'margin', value: '0 auto', reason: expect.stringContaining('gap') }),
    ]);
  });

  it('rotate and absolute translate transforms combine; scale stays dropped', () => {
    const r = importWriteHtml('<div style="position:absolute;left:12px;top:8px;transform:translate(4px,6px) rotate(10deg)">x</div>');
    const root = r.roots[0]!;
    expect(root.kind === 'node' && root.node).toMatchObject({ position: 'absolute', x: 16, y: 14, rotation: 10 });
    expect(r.report.dropped).toEqual([]);
    const scaled = importWriteHtml('<div style="transform:scale(2) rotate(10deg)">x</div>');
    expect(scaled.roots[0]?.kind === 'node' && scaled.roots[0].node.rotation).toBeUndefined();
    expect(scaled.report.dropped).toEqual([expect.objectContaining({ kind: 'transform', name: 'transform', value: 'scale(2) rotate(10deg)' })]);
  });

  it('grid, sizing, absolute, radius, border, and shadow are mapped', () => {
    const r = importWriteHtml('<div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px 12px;width:320px;height:fit-content;position:absolute;left:10px;top:20px;border:1px solid #000;border-radius:8px 8px 0 0;box-shadow:0 4px 12px rgba(0,0,0,.25)"><div style="grid-column:span 2;width:100%;height:40px"></div></div>');
    const root = r.roots[0]!;
    if (root.kind !== 'node') throw new Error('root is not a node');
    expect(root.node).toMatchObject({
      layout: 'grid',
      gridTemplateColumns: [{ minmax: [0, { fr: 1 }] }, { minmax: [0, { fr: 1 }] }],
      rowGap: 8,
      columnGap: 12,
      width: 320,
      height: 'hug',
      position: 'absolute',
      x: 10,
      y: 20,
      radius: [8, 8, 0, 0],
      stroke: { color: '#000000', width: 1, align: 'inside' },
    });
    const child = root.children[0]!;
    expect(child.kind === 'node' && child.node.gridColumn).toEqual({ span: 2 });
    expect(child.kind === 'node' && child.node.width).toBe('fill');
  });

  it('var(--token) becomes a token ref when the type fits; wrong type is reported', () => {
    const tokens = {
      'colors.primary': { type: 'color' as const, value: '#112233' },
      'spacing.large': { type: 'spacing' as const, value: 24 },
      'fontSize.title': { type: 'fontSize' as const, value: 32 },
    };
    const r = importWriteHtml('<div style="padding:var(--spacing-large);background:var(--colors-primary)"><p style="font-size:var(--fontSize-title);color:var(--spacing-large)">x</p></div>', { tokens });
    const root = r.roots[0]!;
    if (root.kind !== 'node') throw new Error('root is not a node');
    expect(root.node.padding).toEqual({ $token: 'spacing.large' });
    expect(root.node.fills).toEqual([{ type: 'solid', color: { $token: 'colors.primary' } }]);
    expect(r.report.dropped.some((d) => d.name === 'color' && d.reason.includes('type spacing'))).toBe(true);
  });

  it('an unsupported tag/declaration gives a structured dropped entry per occurrence', () => {
    const r = importWriteHtml('<script>x</script><div style="float:left;transform:scale(2);position:fixed"><table><tr><td>x</td></tr></table></div>');
    expect(r.report.dropped).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'element', name: 'script', reason: expect.stringContaining('security') }),
        expect.objectContaining({ kind: 'property', name: 'float' }),
        expect.objectContaining({ kind: 'transform', name: 'transform', value: 'scale(2)' }),
        expect.objectContaining({ kind: 'value', name: 'position', value: 'fixed' }),
        expect.objectContaining({ kind: 'element', name: 'table', reason: expect.stringContaining('grid or flex') }),
      ]),
    );
    expect(r.report.dropped.every((d) => typeof d.reason === 'string' && d.reason.length > 0)).toBe(true);
  });
});

describe('POST /viewer/write-html', () => {
  it('children into a board create real layers, one rev, rootIds/createdNodes, and the response target', async () => {
    const t = await setup();
    try {
      const { slug, board } = await t.create('Write Html');
      const h = await t.session(slug);
      const before = await t.doc(slug);
      const html = '<div style="display:flex;flex-direction:column;gap:12px;padding:16px;background:#ffffff"><h2>Title</h2><p style="color:#667085">Body copy</p></div>';
      const r = await t.post('/viewer/write-html', { html, targetId: board, description: 'Build card' }, h);
      expect(r.statusCode, r.body).toBe(200);
      const data = r.json().data;
      expect(data).toMatchObject({ slug, rev: before.rev + 1, boards: [board], report: { kind: 'write-html', layers: 3, texts: 2, dropped: [] } });
      expect(data.rootIds).toHaveLength(1);
      expect(data.createdNodes[0]).toMatchObject({ id: data.rootIds[0], type: 'frame', children: [{ type: 'text' }, { type: 'text' }] });
      const rootNode = findNode(await t.doc(slug), data.rootIds[0]);
      expect(rootNode).toMatchObject({ type: 'frame', layout: 'column', gap: 12, padding: 16, fills: [{ type: 'solid', color: '#FFFFFF' }] });
      expect(rootNode.children.map((c: any) => c.type)).toEqual(['text', 'text']);
      expect(data.target).toEqual({ slug, name: slug, boardIds: [board] });
    } finally {
      await t.app.close();
    }
  });

  it('page target creates a new board; colour tokens become token references', async () => {
    const t = await setup();
    try {
      const { slug, board } = await t.create('Write Board');
      const pageId = (await t.doc(slug)).pages[0]!.id;
      const tokenized = await t.post(`/viewer/docs/${slug}/ops`, { ops: [{ op: 'setTokens', tokens: { 'colors.primary': { type: 'color', value: '#112233' } } }] });
      expect(tokenized.statusCode, tokenized.body).toBe(200);
      const h = await t.session(slug);
      const r = await t.post('/viewer/write-html', {
        html: '<main style="width:400px;padding:24px;background:var(--colors-primary)"><h1>Landing</h1></main>',
        targetId: pageId,
        name: 'Landing',
      }, h);
      expect(r.statusCode, r.body).toBe(200);
      const data = r.json().data;
      expect(data.boardId).toMatch(/^[A-Za-z0-9]{8}$/);
      const b = findNode(await t.doc(slug), data.boardId);
      expect(b).toMatchObject({ type: 'board', name: 'Landing', width: 400, height: 'hug' });
      const rootNode = findNode(await t.doc(slug), data.rootIds[0]);
      expect(rootNode.fills).toEqual([{ type: 'solid', color: { $token: 'colors.primary' } }]);
      expect(data.target.boardIds).toEqual(expect.arrayContaining([board, data.boardId]));
    } finally {
      await t.app.close();
    }
  });

  it('clone maps to a duplicate op and root patch; atomic replace puts the root at the old index', async () => {
    const t = await setup();
    try {
      const { slug, board } = await t.create('Write Clone');
      const setupOps = await t.post(`/viewer/docs/${slug}/ops`, {
        ops: [
          { op: 'add', parentId: board, node: { type: 'frame', name: 'Source', width: 100, height: 40, fills: [{ type: 'solid', color: '#FF0000' }] }, ref: 'src' },
          { op: 'add', parentId: board, node: { type: 'frame', name: 'Target', width: 10, height: 10 }, ref: 'target' },
        ],
      });
      expect(setupOps.statusCode, setupOps.body).toBe(200);
      const refs = setupOps.json().data.refs;
      const h = await t.session(slug);
      const html = `<div style="padding:8px"><x-lakar-clone node-id="${refs.src}" layer-name="Source copy" style="width:120px"/></div>`;
      const r = await t.post('/viewer/write-html', { html, targetId: refs.target, mode: 'replace' }, h);
      expect(r.statusCode, r.body).toBe(200);
      const data = r.json().data;
      const after = await t.doc(slug);
      expect(findNode(after, refs.target)).toBeUndefined();
      expect(findNode(after, refs.src)).toMatchObject({ width: 100 });
      const replacement = findNode(after, data.rootIds[0]);
      const boardNode = findNode(after, board);
      expect(boardNode.children.findIndex((c: any) => c.id === data.rootIds[0])).toBe(1);
      expect(replacement.children).toHaveLength(1);
      expect(replacement.children[0]).toMatchObject({ name: 'Source copy', width: 120, fills: [{ type: 'solid', color: '#FF0000' }] });
      expect(replacement.children[0].id).not.toBe(refs.src);
      expect(data.report.clones).toBe(1);
      expect(nodesOf(replacement).length).toBeGreaterThanOrEqual(2);
    } finally {
      await t.app.close();
    }
  });

  it('replace survives when the clone source is inside the target', async () => {
    const t = await setup();
    try {
      const { slug, board } = await t.create('Write Clone Replace');
      const ops = await t.post(`/viewer/docs/${slug}/ops`, {
        ops: [
          { op: 'add', parentId: board, node: { type: 'frame', name: 'Target', width: 100, height: 100 }, ref: 'target' },
          { op: 'add', parentId: '@target', node: { type: 'rect', name: 'Inside', width: 20, height: 20, fills: [{ type: 'solid', color: '#0000FF' }] }, ref: 'inside' },
        ],
      });
      const refs = ops.json().data.refs;
      const h = await t.session(slug);
      const r = await t.post('/viewer/write-html', { html: `<x-lakar-clone node-id="${refs.inside}"/>`, targetId: refs.target, mode: 'replace' }, h);
      expect(r.statusCode, r.body).toBe(200);
      const data = r.json().data;
      const after = await t.doc(slug);
      expect(findNode(after, refs.target)).toBeUndefined();
      const clone = findNode(after, data.rootIds[0]);
      expect(clone).toMatchObject({ type: 'rect', name: 'Inside', width: 20 });
      expect(findNode(after, board).children.map((c: any) => c.id)).toEqual([data.rootIds[0]]);
    } finally {
      await t.app.close();
    }
  });

  it('validation and missing clone fail atomically without a new rev; script/margin/scale go to dropped', async () => {
    const t = await setup();
    try {
      const { slug, board } = await t.create('Write Errors');
      const h = await t.session(slug);
      const before = (await t.doc(slug)).rev;
      const missing = await t.post('/viewer/write-html', { html: '<x-lakar-clone node-id="Zzzzzzzz"/>', targetId: board }, h);
      expect(missing.statusCode).toBe(404);
      const badBody = await t.post('/viewer/write-html', { html: '<p>x</p>', targetId: board, bogus: true }, h);
      expect(badBody.statusCode).toBe(400);
      expect((await t.doc(slug)).rev).toBe(before);
      const ok = await t.post('/viewer/write-html', { html: '<script>x</script><div style="margin:0 auto;transform:scale(2)">copy</div>', targetId: board }, h);
      expect(ok.statusCode, ok.body).toBe(200);
      const dropped = ok.json().data.report.dropped;
      expect(dropped).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ kind: 'element', name: 'script' }),
          expect.objectContaining({ kind: 'property', name: 'margin' }),
          expect.objectContaining({ kind: 'transform', name: 'transform', value: 'scale(2)' }),
        ]),
      );
    } finally {
      await t.app.close();
    }
  });
});
