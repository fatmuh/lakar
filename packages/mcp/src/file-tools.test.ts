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
  const c = new Client({ name: 'uji-file', version: '1' });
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
    await c.json('open_doc', { slug: 'satu' });
    await c.json('open_doc', { slug: 'dua' });
    expect(await c.json('create_folder', { name: 'Klien' })).toMatchObject({ folder: { name: 'Klien' }, created: true });
    expect(await c.json('move_documents', { slugs: ['satu', 'dua'], folder: 'Klien' })).toMatchObject({ slugs: ['satu', 'dua'] });
    expect(await c.json('rename_document', { name: 'Landing Kopi' })).toEqual({ slug: 'landing-kopi', from: 'dua', name: 'Landing Kopi' });
    expect(await c.json('rename_folder', { folder: 'klien', name: 'Kopi' })).toMatchObject({ folder: { name: 'Kopi' }, from: 'Klien' });
    const list = await c.json('list_documents');
    expect(list).toMatchObject({ active: 'landing-kopi', folders: [{ name: 'Kopi', documents: 2 }] });
    expect(list.documents.find((d: { slug: string }) => d.slug === 'landing-kopi')).toMatchObject({ title: 'Landing Kopi', folder: 'Kopi' });
    const bad = await c.tool('move_documents', { slugs: ['satu'], folder: 'Lain' });
    expect(bad.error).toBe(true);
    expect(bad.text).toMatch(/NOT_FOUND[\s\S]*"Kopi"[\s\S]*create_folder/);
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
