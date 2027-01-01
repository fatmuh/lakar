// URL import route (open-pencil adoption epic story 8): `POST /viewer/docs/:slug/import-url` (viewer, Origin guard)
// and `POST /viewer/import-url` (session, MCP tool `import_url`). A new board with the HTML paste pipeline result; one
// rev + one history entry; anti-SSRF URL validation in the route (real fetch, no `page`); network errors mapped;
// undo via `inverse`. The page fetch is injected through `pageFetch` (BuildOptions) for success path tests.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { SESSION_HEADER, type BoardNode, type LakarDocument } from '@lakar/schema';
import { buildServer, loadConfig, TOOL_ROUTES } from './index.js';
import { NetError } from './photos/net.js';
import { agentCreated } from './paste.js';
import type { HtmlSnapshot } from './paste/html-page.js';
import type { FetchedPage, ResourceFetch } from './url-fetch.js';

const baseConfig = { ...loadConfig({}), unsplashKeyFile: '/nonexistent/lakar-test/unsplash-access-key', pexelsKeyFile: '/nonexistent/lakar-test/pexels-api-key' };
const fakeRender = {
  screenshot: async () => new Uint8Array(),
  measure: async () => ({ width: 1, height: 1, nodes: [], texts: [] }),
} as never;

const style = (s: Record<string, string>) => ({ display: 'block', 'background-color': 'rgba(0, 0, 0, 0)', 'background-image': 'none', 'box-shadow': 'none', color: 'rgb(0, 0, 0)', 'font-size': '16px', 'font-family': 'Inter', 'font-weight': '400', ...s });
const snapshot = (width: number): HtmlSnapshot => ({
  width,
  scripts: 1,
  requests: [],
  truncated: false,
  body: {
    k: 'el',
    tag: 'body',
    box: [0, 0, width, 60],
    style: style({}),
    spec: {},
    children: [{ k: 'el', tag: 'h1', box: [0, 10, 200, 40], style: style({}), spec: {}, children: [], text: { content: 'Hello', lines: 1, mixed: [] } }],
  },
});
const htmlRender = {
  ...(fakeRender as object),
  snapshotHtml: async (_html: string, o: { width: number }) => snapshot(o.width),
};

const PAGE: FetchedPage = { html: '<html><title>T</title><body><h1>Hello</h1></body></html>', finalUrl: 'https://example.com/', status: 200, contentType: 'text/html', title: 'Cool Site', bytes: 60 };
const pageFetch = (p: FetchedPage = PAGE) => (async () => p) as (raw: string) => Promise<FetchedPage>;

let root: string;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'lakar-urlimport-test-'));
});
afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

async function setup(opts: { render?: unknown; pageFetch?: (raw: string) => Promise<FetchedPage>; resourceFetch?: ResourceFetch; viewerDir?: string } = {}) {
  const dataDir = await mkdtemp(join(root, 'data-'));
  const daemon = buildServer({
    config: { ...baseConfig, port: 7466, dataDir, ...(opts.viewerDir ? { viewerDir: opts.viewerDir } : {}) },
    render: (opts.render ?? htmlRender) as never,
    ...(opts.pageFetch ? { pageFetch: opts.pageFetch } : {}),
    ...(opts.resourceFetch ? { resourceFetch: opts.resourceFetch } : {}),
  });
  const { app } = daemon;
  const docsDir = join(dataDir, 'docs');
  const post = (url: string, payload?: unknown, headers: Record<string, string> = {}) =>
    app.inject({ method: 'POST', url, ...(payload !== undefined ? { payload: payload as object } : {}), headers });
  const doc = async (slug: string) => JSON.parse(await readFile(join(docsDir, `${slug}.lakar.json`), 'utf8')) as LakarDocument;
  const history = async (slug: string) =>
    (await readFile(join(docsDir, `${slug}.history.jsonl`), 'utf8'))
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l));
  const create = async (name: string) => {
    const r = await post('/viewer/docs', { name, board: { preset: 'mobile' } });
    expect(r.statusCode, r.body).toBe(200);
    return r.json().data.slug as string;
  };
  return { ...daemon, post, doc, history, create };
}

const node = (d: LakarDocument, id: string): any => {
  const walk = (n: any): any => (n.id === id ? n : (n.children ?? []).map(walk).find(Boolean));
  for (const p of d.pages) for (const b of p.children) {
    const hit = walk(b);
    if (hit) return hit;
  }
  return undefined;
};
const content = (d: LakarDocument) => ({ pages: d.pages, tokens: d.tokens ?? {}, tokenModes: d.tokenModes });

describe('POST /viewer/docs/:slug/import-url', () => {
  it('valid URL → new board with the imported layers; one rev + history; undo via inverse', async () => {
    const seen: string[] = [];
    const t = await setup({ pageFetch: async (raw) => (seen.push(raw), { ...PAGE, finalUrl: raw }) });
    try {
      const slug = await t.create('Import One');
      const before = await t.doc(slug);
      const firstBoard = before.pages[0]!.children[0]! as BoardNode;
      const r = await t.post(`/viewer/docs/${slug}/import-url`, { url: 'https://example.com/', width: 768 });
      expect(r.statusCode, r.body).toBe(200);
      const data = r.json().data;
      expect(seen).toEqual(['https://example.com/']);
      expect(data).toMatchObject({ slug, rev: before.rev + 1, nodeId: data.refs.paste, boardId: data.refs.import, page: { url: 'https://example.com/', finalUrl: 'https://example.com/', title: 'Cool Site' } });
      expect(data.report.kind).toBe('html');
      const after = await t.doc(slug);
      const board = node(after, data.boardId);
      // Board: preset width 768 (screen app), name from <title>, position right of the first board +80 (375+80=455), height = imported content height.
      expect(board).toMatchObject({ type: 'board', name: 'Cool Site', x: (firstBoard.width as number) + 80, y: 0, width: 768, screen: 'app' });
      expect(board.height).toBeGreaterThan(0);
      expect(board.children).toHaveLength(1);
      expect(board.children[0].id).toBe(data.nodeId);
      expect((await t.history(slug)).at(-1)).toMatchObject({ rev: after.rev, description: 'Import page Cool Site', client: 'lakar-viewer' });
      // Undo via inverse restores the document (board and contents gone).
      const undo = await t.post(`/viewer/docs/${slug}/ops`, { ops: data.inverse });
      expect(undo.statusCode, undo.body).toBe(200);
      expect(content(await t.doc(slug))).toEqual(content(before));
    } finally {
      await t.app.close();
    }
  });

  it('page with more than 1000 layers → one rev, order intact, one-step undo; list for the agent truncated', async () => {
    const many = (width: number): HtmlSnapshot => {
      const s = snapshot(width);
      const one = s.body!.children[0]!;
      s.body!.children = Array.from({ length: 1500 }, (_, i) => ({ ...one, box: [0, i * 40, 200, 40], text: { content: `Row ${i}`, lines: 1, mixed: [] } })) as typeof s.body.children;
      s.body!.box = [0, 0, width, 60_000];
      return s;
    };
    const t = await setup({ render: { ...(fakeRender as object), snapshotHtml: async (_h: string, o: { width: number }) => many(o.width) }, pageFetch: pageFetch() });
    try {
      const slug = await t.create('Big Page');
      const before = await t.doc(slug);
      const r = await t.post(`/viewer/docs/${slug}/import-url`, { url: 'https://example.com/' });
      expect(r.statusCode, r.body.slice(0, 300)).toBe(200);
      const data = r.json().data;
      const after = await t.doc(slug);
      expect(after.rev).toBe(before.rev + 1);
      const board = node(after, data.nodeId);
      expect(board.children).toHaveLength(1500);
      expect([board.children[0].content, board.children[1499].content]).toEqual(['Row 0', 'Row 1499']);
      const undo = await t.post(`/viewer/docs/${slug}/ops`, { ops: data.inverse });
      expect(undo.statusCode, undo.body.slice(0, 300)).toBe(200);
      expect(content(await t.doc(slug))).toEqual(content(before));
      expect(data.created.length).toBeGreaterThan(1500);
      expect(agentCreated(data.created)).toMatchObject({ created: { length: 200 }, createdTotal: data.created.length });
      expect(agentCreated([1, 2])).toEqual({ created: [1, 2] });
      // Paste the same HTML into a board and into a page.
      for (const parentId of [before.pages[0]!.children[0]!.id, before.pages[0]!.id]) {
        const p = await t.post(`/viewer/docs/${slug}/paste`, { kind: 'html', content: '<p>x</p>', parentId });
        expect(p.statusCode, p.body.slice(0, 300)).toBe(200);
        expect(p.json().data.created.length).toBeGreaterThan(1500);
      }
    } finally {
      await t.app.close();
    }
  });

  it('page is read with its site files; failure or no reader → HTML only; empty → URL_EMPTY', async () => {
    const viewerDir = await mkdtemp(join(root, 'viewer-'));
    const el = (o: object) => ({ k: 'el', tag: 'div', style: {}, spec: {}, children: [], ...o });
    const capture = (children: object[]) => gzipSync(JSON.stringify({ v: 1, mode: 'page', url: 'https://example.com/', title: 'From Page', width: 768, height: 900, background: 'rgb(10, 20, 30)', base: {}, body: el({ tag: 'body', box: [0, 0, 768, 900], children }), scripts: 0, truncated: false, images: [], missing: 0 })).toString('base64');
    const text = el({ tag: 'p', box: [0, 0, 768, 20], text: { content: 'From capture', lines: 1, mixed: [] } });
    const seen: unknown[] = [];
    let give: () => string = () => capture([text, { ...text, box: [0, 20, 768, 20] }]);
    const resource = async () => ({ body: Buffer.from(''), finalUrl: '', status: 200, contentType: '' });
    const t = await setup({ viewerDir, resourceFetch: resource, pageFetch: pageFetch(), render: { ...htmlRender, capturePage: async (p: { url: string }, o: { width: number; reader: string; fetch: unknown }) => (seen.push([p.url, o.width, o.reader, o.fetch === resource]), give()) } });
    try {
      const slug = await t.create('Impor Capture');
      const run = async () => {
        const r = await t.post(`/viewer/docs/${slug}/import-url`, { url: 'https://example.com/', width: 768 });
        return { r, board: r.statusCode === 200 ? node(await t.doc(slug), r.json().data.boardId) : undefined };
      };
      // The reader is not built yet.
      expect(JSON.stringify((await run()).board)).toContain('Hello');
      expect(seen).toEqual([]);
      await writeFile(join(viewerDir, 'page-capture.js'), 'READER');
      const full = await run();
      expect(full.r.statusCode, full.r.body).toBe(200);
      expect(seen).toEqual([['https://example.com/', 768, 'READER', true]]);
      expect(full.board).toMatchObject({ name: 'Cool Site', width: 768, height: 900, fills: [{ color: '#0A141E' }] });
      expect(JSON.stringify(full.board)).toContain('From capture');
      expect(full.r.json().data.nodeId).toBe(full.board.children[0].id);
      expect(full.r.json().data.report).not.toHaveProperty('source');
      give = () => {
        throw new Error('browser died');
      };
      expect(JSON.stringify((await run()).board)).toContain('Hello');
      give = () => capture([]);
      const empty = await run();
      expect(empty.r.json().error).toMatchObject({ code: 'SCHEMA_INVALID', detailCode: 'URL_EMPTY' });
    } finally {
      await t.app.close();
    }
  });

  it('repeated parts become one component with instances, counted in the report; `components: false` keeps plain layers', async () => {
    const viewerDir = await mkdtemp(join(root, 'viewer-'));
    await writeFile(join(viewerDir, 'page-capture.js'), 'READER');
    const el = (o: object) => ({ k: 'el', tag: 'div', style: {}, spec: {}, children: [], ...o });
    const line = (content: string, y: number) => el({ tag: 'p', box: [20, y, 300, 20], text: { content, lines: 1, mixed: [] } });
    const card = (i: number) => el({ tag: 'article', cls: 'card', box: [0, i * 120, 400, 100], style: { 'background-color': 'rgb(240, 240, 240)', 'padding-left': '20px', 'padding-top': '20px' }, children: [line(`Title ${i}`, i * 120 + 20), line(`About ${i}`, i * 120 + 40), line('More', i * 120 + 60)] });
    const content = gzipSync(JSON.stringify({ v: 1, mode: 'page', url: 'https://example.com/', title: 'Cards', width: 768, height: 900, background: 'rgb(255, 255, 255)', base: {}, body: el({ tag: 'body', box: [0, 0, 768, 900], children: [0, 1, 2].map(card) }), scripts: 0, truncated: false, images: [], missing: 0 })).toString('base64');
    const t = await setup({ viewerDir, pageFetch: pageFetch(), render: { ...htmlRender, capturePage: async () => content } });
    try {
      const slug = await t.create('Cards');
      const r = await t.post(`/viewer/docs/${slug}/import-url`, { url: 'https://example.com/', width: 768 });
      expect(r.statusCode, r.body).toBe(200);
      expect(r.json().data.report.components).toEqual({ masters: 1, instances: 2 });
      expect(JSON.stringify(node(await t.doc(slug), r.json().data.boardId)).match(/"type":"instance"/g)).toHaveLength(2);
      const flat = await t.post(`/viewer/docs/${slug}/import-url`, { url: 'https://example.com/', width: 768, components: false });
      expect(flat.json().data.report).not.toHaveProperty('components');
      const at = (await t.doc(slug)).pages[0]!.id;
      const pasted = await t.post(`/viewer/docs/${slug}/paste`, { kind: 'capture', content, parentId: at });
      expect(pasted.json().data.report.components).toEqual({ masters: 1, instances: 2 });
    } finally {
      await t.app.close();
    }
  });

  it('reads the page at the given window height and color scheme', async () => {
    const viewerDir = await mkdtemp(join(root, 'viewer-'));
    await writeFile(join(viewerDir, 'page-capture.js'), 'READER');
    const seen: unknown[] = [];
    const capturePage = async (_p: unknown, o: { width: number; height?: number; colorScheme?: string }) => {
      seen.push([o.width, o.height, o.colorScheme]);
      throw new Error('enough');
    };
    const t = await setup({ viewerDir, pageFetch: pageFetch(), render: { ...htmlRender, capturePage } });
    try {
      const slug = await t.create('Sized Import');
      for (const more of [{}, { height: 1080, colorScheme: 'dark' }]) expect((await t.post(`/viewer/docs/${slug}/import-url`, { url: 'https://example.com/', width: 1900, ...more })).statusCode).toBe(200);
      expect(seen).toEqual([[1900, undefined, undefined], [1900, 1080, 'dark']]);
    } finally {
      await t.app.close();
    }
  });

  it('non-public URL → 400 even with pageFetch injected (checkPageUrl in the route, not only the fetcher)', async () => {
    let called = 0;
    const t = await setup({ pageFetch: async (raw) => (called++, { ...PAGE, finalUrl: raw }) });
    try {
      const slug = await t.create('Import Rejected');
      for (const url of ['http://127.0.0.1/', 'file:///etc/passwd', 'http://user:pass@example.com/']) {
        const r = await t.post(`/viewer/docs/${slug}/import-url`, { url });
        expect(r.statusCode, `${url} → ${r.body}`).toBe(400);
        expect(r.json().error).toMatchObject({ code: 'SCHEMA_INVALID', detailCode: 'URL_BLOCKED' });
      }
      expect(called).toBe(0);
    } finally {
      await t.app.close();
    }
  });

  it('non-http(s) scheme, credentials, and non-public IP → 400 SCHEMA_INVALID (real fetch, no network)', async () => {
    // Without pageFetch: the real `fetchPageHtml` runs `checkPageUrl` before any transport.
    const t = await setup();
    try {
      const slug = await t.create('Import Rejected');
      const rev = (await t.doc(slug)).rev;
      for (const url of [
        'ftp://example.com/x',
        'file:///etc/passwd',
        'javascript:alert(1)',
        'data:text/html,<p>x</p>',
        'http://127.0.0.1/',
        'http://127.0.0.1:7466/status',
        'http://10.0.0.5/',
        'http://172.16.0.1/',
        'http://192.168.1.1/',
        'http://169.254.169.254/latest/meta-data',
        'http://[::1]/',
        'http://[fe80::1]/',
        'http://[::ffff:127.0.0.1]/',
        'http://user:pass@example.com/',
        'http://localhost:7466/status',
        'http://printer.local/',
        'http://metadata.google.internal/',
        'http://intranet/',
        'not-a-url',
      ]) {
        const r = await t.post(`/viewer/docs/${slug}/import-url`, { url });
        expect(r.statusCode, `${url} → ${r.body}`).toBe(400);
        expect(r.json().error).toMatchObject({ code: 'SCHEMA_INVALID', detailCode: 'URL_BLOCKED' });
      }
      expect((await t.doc(slug)).rev).toBe(rev);
    } finally {
      await t.app.close();
    }
  });

  it('network errors mapped: timeout/network/HTTP 5xx retryable EXEC_ERROR; too-large/not-HTML SCHEMA_INVALID', async () => {
    const cases: [NetError, number, string, boolean][] = [
      [new NetError('timeout', 'time limit'), 422, 'EXEC_ERROR', true],
      [new NetError('network', 'connection failed'), 422, 'EXEC_ERROR', true],
      [new NetError('http', 'HTTP 503', { status: 503 }), 422, 'EXEC_ERROR', true],
      [new NetError('http', 'HTTP 404', { status: 404 }), 400, 'SCHEMA_INVALID', false],
      [new NetError('too-large', 'over the limit'), 400, 'SCHEMA_INVALID', false],
      [new NetError('bad-response', 'not HTML'), 400, 'SCHEMA_INVALID', false],
    ];
    let impl: NetError = cases[0]![0];
    const t = await setup({
      pageFetch: async () => {
        throw impl;
      },
    });
    try {
      const slug = await t.create('Impor Error');
      for (const [net, status, code, retryable] of cases) {
        impl = net;
        const r = await t.post(`/viewer/docs/${slug}/import-url`, { url: 'https://example.com/' });
        expect(r.statusCode, `${net.kind} → ${r.body}`).toBe(status);
        expect(r.json().error).toMatchObject({ code, retryable, detailCode: `URL_${net.kind.toUpperCase().replace('-', '_')}` });
      }
    } finally {
      await t.app.close();
    }
  });

  it('wrong body/page/document → clear error; no snapshotter → RENDER_FAILED', async () => {
    const t = await setup({ pageFetch: pageFetch() });
    try {
      const slug = await t.create('Impor Body');
      for (const [body, status, code] of [
        [{}, 400, 'SCHEMA_INVALID'],
        [{ url: '' }, 400, 'SCHEMA_INVALID'],
        [{ url: 'x'.repeat(2100) }, 400, 'SCHEMA_INVALID'],
        [{ url: 'https://example.com/', width: 0 }, 400, 'SCHEMA_INVALID'],
        [{ url: 'https://example.com/', screen: 'watch' }, 400, 'SCHEMA_INVALID'],
        [{ url: 'https://example.com/', height: 10 }, 400, 'SCHEMA_INVALID'],
        [{ url: 'https://example.com/', colorScheme: 'sepia' }, 400, 'SCHEMA_INVALID'],
        [{ url: 'https://example.com/', extra: 1 }, 400, 'SCHEMA_INVALID'],
        [{ url: 'https://example.com/', pageId: 'Page9999' }, 404, 'NOT_FOUND'],
      ] as const) {
        const r = await t.post(`/viewer/docs/${slug}/import-url`, body);
        expect(r.statusCode, `${JSON.stringify(body)} → ${r.body}`).toBe(status);
        expect(r.json().error.code).toBe(code);
      }
      expect((await t.post('/viewer/docs/Bad_Slug/import-url', { url: 'https://example.com/' })).statusCode).toBe(400);
      expect((await t.post('/viewer/docs/missing/import-url', { url: 'https://example.com/' })).statusCode).toBe(404);
      // A foreign Origin is rejected by the /viewer/* guard.
      expect((await t.post(`/viewer/docs/${slug}/import-url`, { url: 'https://example.com/' }, { origin: 'https://evil.example' })).statusCode).toBe(403);
    } finally {
      await t.app.close();
    }
    const noRender = await setup({ render: fakeRender, pageFetch: pageFetch() });
    try {
      const slug = await noRender.create('Impor NoRender');
      const r = await noRender.post(`/viewer/docs/${slug}/import-url`, { url: 'https://example.com/' });
      expect(r.statusCode, r.body).toBe(503);
      expect(r.json().error.code).toBe('RENDER_FAILED');
    } finally {
      await noRender.app.close();
    }
  });
});

describe('POST /viewer/import-url (tool MCP import_url)', () => {
  it('TOOL_ROUTES maps the route; session without document → NO_ACTIVE_DOC; success → board+layer, session history, Activity import_url', async () => {
    expect(TOOL_ROUTES['/viewer/import-url']).toBe('import_url');
    const calls: string[] = [];
    const t = await setup({
      pageFetch: async (raw) => (calls.push(raw), { ...PAGE, finalUrl: raw }),
    });
    try {
      const slug = await t.create('Impor Agen');
      const s = await t.post('/sessions', { client: 'claude-code' });
      const session = s.json().data.sessionId as string;
      const h = { [SESSION_HEADER]: session };
      const none = await t.post('/viewer/import-url', { url: 'https://example.com/' }, h);
      expect(none.statusCode).toBe(409);
      expect(none.json().error.code).toBe('NO_ACTIVE_DOC');
      expect((await t.post('/docs/open', { slug }, h)).statusCode).toBe(200);
      const r = await t.post('/viewer/import-url', { url: 'https://example.com/x?q=1', screen: 'landing' }, h);
      expect(r.statusCode, r.body).toBe(200);
      const data = r.json().data;
      const after = await t.doc(slug);
      const board = node(after, data.boardId);
      expect(board).toMatchObject({ type: 'board', screen: 'landing' });
      expect(data).toMatchObject({ slug, nodeId: board.children[0].id, report: { kind: 'html' } });
      expect(data.target.boardIds).toContain(data.boardId);
      expect(calls).toEqual(['https://example.com/x?q=1']);
      expect((await t.history(slug)).find((e: any) => e.rev === data.rev)).toMatchObject({ client: 'claude-code' });
      const done = t.activity.recent().filter((e) => e.type === 'call' && e.call.tool === 'import_url' && e.call.status === 'done');
      expect(done.at(-1)).toMatchObject({ call: { tool: 'import_url', slug, rev: data.rev, target: 'example.com/x' } });
    } finally {
      await t.app.close();
    }
  });
});
