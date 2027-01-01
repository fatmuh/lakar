// `lakar --file` mode (spec-collab-cloud story 2): FileClient = LakarTransport over the daemon FileTransport —
// the same MCP server runs on one `.lakar.json` file without lakard.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SCHEMA_VERSION } from '@lakar/schema';
import { FileClient } from './file-client.js';
import { createLakarMcpServer } from './index.js';

/** Fake icon catalog (canonical passes; no lucide data file). */
const fakeIcons = {
  versions: { lucide: '0.test' },
  canonical: (_lib: string, icon: string) => ({ icon, version: '0.test' }),
  search: () => [] as { lib: string; icon: string }[],
  glyph: () => undefined,
};

/** A valid empty document (same as `createDocument()` in @lakar/core): one page, rev 0. */
const emptyDoc = () => ({
  schemaVersion: SCHEMA_VERSION,
  id: 'Ddocdocd',
  rev: 0,
  tokens: {},
  pages: [{ id: 'Ppagepag', name: 'Page 1', children: [] }],
});

let root: string;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'lakar-fileclient-test-'));
});
afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

async function fixture(slug = 'desain'): Promise<string> {
  const dir = await mkdtemp(join(root, 'fc-'));
  const file = join(dir, `${slug}.lakar.json`);
  await writeFile(file, JSON.stringify(emptyDoc()), 'utf8');
  return file;
}

const client = (file: string) => new FileClient(file, { icons: fakeIcons });

/** MCP server over FileClient + in-memory client (the index.test.ts pattern). */
async function mcpClient(file: string) {
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await createLakarMcpServer(client(file)).connect(st);
  const c = new Client({ name: 'test', version: '0' });
  await c.connect(ct);
  return c;
}

const textOf = (r: { content?: unknown }) => ((r.content as { type: string; text?: string }[] | undefined)?.map((c) => c.text ?? '').join('\n') ?? '');

describe('create_board in file mode (spec-fast-first-paint)', () => {
  it('without open_doc and without selection support: skeletons are still created', async () => {
    const c = await mcpClient(await fixture());
    const r = await c.callTool({ name: 'create_board', arguments: { kind: 'mobile', name: 'Uji / Beranda', sections: ['Status bar', 'Header', 'Daftar'] } });
    expect(r.isError, textOf(r)).toBeFalsy();
    expect(JSON.parse(textOf(r).split('\n')[0]!)).toMatchObject({ reused: false, sections: [{ key: 'statusBar' }, { key: 'header' }, { key: 'daftar' }] });
    await c.close();
  });
});

describe('FileClient: constructor', () => {
  it('missing file → a clear start error', () => {
    expect(() => client(join(root, 'tidakada.lakar.json'))).toThrow(/cannot read/);
  });
  it('a file that is not .lakar.json → start error', async () => {
    const dir = await mkdtemp(join(root, 'fc-suffix-'));
    const f = join(dir, 'doc.json');
    await writeFile(f, '{}');
    expect(() => client(f)).toThrow(/\.lakar\.json/);
  });
  it('broken JSON → start error', async () => {
    const dir = await mkdtemp(join(root, 'fc-bad-'));
    const f = join(dir, 'rusak.lakar.json');
    await writeFile(f, '{not json');
    expect(() => client(f)).toThrow(/is not valid JSON/);
  });
});

describe('FileClient: LakarTransport', () => {
  it('status() marks the file transport', async () => {
    const file = await fixture('status');
    const r = await client(file).status<{ transport: string; slug: string; file: string }>();
    expect(r.ok && r.data.transport).toBe('file');
    expect(r.ok && r.data.slug).toBe('status');
    expect(r.ok && r.data.file).toBe(file);
  });

  it('call(): open_doc + execute writes the file; list_boards reads it', async () => {
    const file = await fixture('eksek');
    const c = client(file);
    const open = await c.call<{ slug: string; rev: number }>('/docs/open', {});
    expect(open.ok && open.data).toMatchObject({ slug: 'eksek', rev: 0 });
    const ex = await c.call<{ rev: number; created: { id: string }[] }>('/execute', {
      code: `add(null,{type:'board',name:'Hero',x:0,y:0,width:390,height:844,screen:'mobile'})`,
      description: 'add a test hero board',
    });
    expect(ex.ok && ex.data.rev).toBe(1);
    const onDisk = JSON.parse(await readFile(file, 'utf8')) as { rev: number; pages: { children: { name: string }[] }[] };
    expect(onDisk.rev).toBe(1);
    expect(onDisk.pages[0]!.children[0]!.name).toBe('Hero');
    const boards = await c.call<{ boards: { name: string }[] }>('/boards', {});
    expect(boards.ok && boards.data.boards.map((b) => b.name)).toEqual(['Hero']);
  });

  it('setAgent passes the agent name to the comment author', async () => {
    const file = await fixture('agen');
    const c = client(file);
    c.setAgent(() => ({ name: 'Claude Code', version: '2.1.0' }));
    const r = await c.call<{ thread: { messages: { author: { name: string; kind: string } }[] } }>('/comments/create', { text: 'move the button', x: 1, y: 2 });
    expect(r.ok && r.data.thread.messages[0]!.author).toEqual({ kind: 'agent', name: 'Claude Code' });
  });
});

describe('lakar --file: MCP server over FileClient', () => {
  it('set_interactions/get_interactions/list_flows end to end write and read the same file', async () => {
    const file = await fixture('proto-flow');
    const c = await mcpClient(file);
    try {
      const setup = await c.callTool({
        name: 'execute',
        arguments: {
          code: "const a=add(null,{type:'board',name:'Home',x:0,y:0,width:390,height:844,screen:'mobile'}); const b=add(null,{type:'board',name:'Detail',x:480,y:0,width:390,height:844,screen:'mobile'}); const hot=add(a,{type:'frame',name:'Card',width:300,height:120}); keep.proto={a,b,hot};",
          description: 'build two prototype screens',
        },
      });
      expect(setup.isError).not.toBe(true);
      const created = (JSON.parse(textOf(setup).split('\n')[0]!).created as { id: string; type: string }[]).map((x) => x.id);
      const [a, b, hot] = created;
      expect(a).toMatch(/^.{8}$/);
      const interaction = { id: 'Intr0001', trigger: 'click', action: { kind: 'navigate', boardId: b }, transition: { kind: 'smartAnimate', durationMs: 300, easing: 'easeInOut' } };
      const set = await c.callTool({ name: 'set_interactions', arguments: { id: hot, interactions: [interaction] } });
      expect(set.isError).not.toBe(true);
      const get = await c.callTool({ name: 'get_interactions', arguments: { id: hot } });
      expect(get.isError).not.toBe(true);
      const got = JSON.parse(textOf(get).split('\n')[0]!).value;
      expect(got).toEqual({ id: hot, interactions: [interaction] });
      const flows = await c.callTool({ name: 'list_flows', arguments: {} });
      expect(flows.isError).not.toBe(true);
      const graph = JSON.parse(textOf(flows).split('\n')[0]!).value;
      expect(graph.edges).toEqual([{ id: 'Intr0001', fromBoardId: a, toBoardId: b, trigger: 'click', nodeId: hot, nodeName: 'Card' }]);
      expect(graph.startingPoints[0]).toMatchObject({ boardId: a, source: 'inferred' });
      expect(graph.reachable).toEqual([a, b]);
      expect(graph.deadEnds).toEqual([b]);
      const onDisk = JSON.parse(await readFile(file, 'utf8')) as { pages: { children: { children?: { interactions?: unknown[] }[] }[] }[] };
      expect(onDisk.pages[0]!.children[0]!.children?.[0]?.interactions).toEqual([interaction]);
    } finally {
      await c.close();
    }
  });

  it('execute + list_boards + undo through MCP tools; screenshot → NOT_SUPPORTED', async () => {
    const file = await fixture('mcp-doc');
    const c = await mcpClient(file);
    try {
      const tools = (await c.listTools()).tools.map((t) => t.name);
      expect(tools).toContain('execute');
      const ex = await c.callTool({ name: 'execute', arguments: { code: `add(null,{type:'board',name:'B',x:0,y:0,width:10,height:10,screen:'app'})`, description: 'board through a test mcp' } });
      expect(ex.isError).not.toBe(true);
      const boards = await c.callTool({ name: 'list_boards', arguments: {} });
      expect(boards.isError).not.toBe(true);
      expect(textOf(boards)).toContain('B');
      const undo = await c.callTool({ name: 'undo', arguments: {} });
      expect(undo.isError).not.toBe(true);
      const shot = await c.callTool({ name: 'screenshot', arguments: {} });
      expect(shot.isError).toBe(true);
      expect(textOf(shot)).toMatch(/NOT_SUPPORTED/);
    } finally {
      await c.close();
    }
  });
});
