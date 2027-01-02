// File management tools (spec-mcp-file-tools) through MCP against a real lakard (no browser), and in --file mode.
import { afterAll, beforeAll, expect, it } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { createDocument } from '../../core/src/index.ts';
import { buildServer, loadConfig } from '../../daemon/src/index.ts';
import { FileClient } from './file-client.js';
import { createLakarMcpServer, type LakarTransport } from './index.js';

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'lakar-file-tools-'));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function connect(backend: string | LakarTransport) {
  const [a, b] = InMemoryTransport.createLinkedPair();
  const c = new Client({ name: 'test-file', version: '1' });
  await Promise.all([createLakarMcpServer(backend).connect(a), c.connect(b)]);
  const tool = async (name: string, args: Record<string, unknown> = {}): Promise<{ error: boolean; text: string }> => {
    const r = (await c.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] };
    return { error: r.isError === true, text: r.content[0]!.text };
  };
  const json = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await tool(name, args);
    expect(r.error, r.text).toBe(false);
    return JSON.parse(r.text);
  };
  return { tool, json, close: () => c.close() };
}

it('tidy up files: a folder is created, files are moved and renamed, then show in list_documents', async () => {
  const config = { ...loadConfig({}), port: 0, dataDir: join(dir, 'data') };
  const { app } = buildServer({ config, render: {} as never });
  const url = await app.listen({ host: '127.0.0.1', port: 0 });
  const c = await connect(url);
  try {
    await c.json('open_doc', { slug: 'one' });
    await c.json('open_doc', { slug: 'two' });
    expect(await c.json('create_folder', { name: 'Clients' })).toMatchObject({ folder: { name: 'Clients' }, created: true });
    expect(await c.json('move_documents', { slugs: ['one', 'two'], folder: 'Clients' })).toMatchObject({ slugs: ['one', 'two'] });
    expect(await c.json('rename_document', { name: 'Landing Coffee' })).toEqual({ slug: 'landing-coffee', from: 'two', name: 'Landing Coffee' });
    expect(await c.json('rename_folder', { folder: 'clients', name: 'Coffee' })).toMatchObject({ folder: { name: 'Coffee' }, from: 'Clients' });
    const list = await c.json('list_documents');
    expect(list).toMatchObject({ active: 'landing-coffee', folders: [{ name: 'Coffee', documents: 2 }] });
    expect(list.documents.find((d: { slug: string }) => d.slug === 'landing-coffee')).toMatchObject({ title: 'Landing Coffee', folder: 'Coffee' });
    const bad = await c.tool('move_documents', { slugs: ['one'], folder: 'Other' });
    expect(bad.error).toBe(true);
    expect(bad.text).toMatch(/NOT_FOUND[\s\S]*"Coffee"[\s\S]*create_folder/);
  } finally {
    await c.close();
    await app.close();
  }
});

it('--file mode: a single document without folders → NOT_SUPPORTED', async () => {
  const file = join(dir, 'sendiri.lakar.json');
  await writeFile(file, JSON.stringify(createDocument()));
  const c = await connect(new FileClient(file));
  for (const [name, args] of [['rename_document', { name: 'X' }], ['create_folder', { name: 'X' }], ['move_documents', { slugs: ['sendiri'], folder: null }], ['rename_folder', { folder: 'X', name: 'Y' }]] as const) {
    expect((await c.tool(name, args)).text, name).toMatch(/NOT_SUPPORTED/);
  }
  await c.close();
});
