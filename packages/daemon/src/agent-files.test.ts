// File management tools for agents (spec-mcp-file-tools): /viewer/documents/{rename,move,folders,folders/rename} in an MCP
// session, plus folders and display names in list_documents. Fake render; data in a temporary folder.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildServer, loadConfig } from './index.js';

let root: string;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'lakar-agent-files-'));
});
afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

async function setup() {
  const dataDir = await mkdtemp(join(root, 'data-'));
  const config = { ...loadConfig({}), unsplashKeyFile: '/nonexistent/lakar-test/u', pexelsKeyFile: '/nonexistent/lakar-test/p', port: 0, dataDir };
  const daemon = buildServer({ config, render: {} as never });
  const raw = (url: string, payload: object, headers: Record<string, string> = {}) => daemon.app.inject({ method: 'POST', url, payload, headers });
  const sid = (await raw('/sessions', { client: 'lakar-mcp' })).json().data.sessionId as string;
  /** Call a route as the agent; returns `[status, data | error]`. */
  const call = async (path: string, body: object = {}): Promise<[number, any]> => {
    const r = await raw(path, body, { 'x-lakar-session': sid });
    const j = r.json();
    return [r.statusCode, j.data ?? j.error];
  };
  const create = async (name: string) => (await raw('/viewer/docs', { name })).json().data.slug as string;
  const list = async () => (await call('/viewer/documents'))[1] as { documents: any[]; folders: any[]; active?: string };
  const doc = async (slug: string) => (await list()).documents.find((d) => d.slug === slug);
  const calls = (tool: string) => daemon.activity.recent().flatMap((e) => (e.type === 'call' && e.call.tool === tool ? [e.call] : []));
  return { ...daemon, raw, call, create, list, doc, calls };
}

describe('file management by the agent', () => {
  it('folder: create (repeat → same folder), rename, and show in list_documents', async () => {
    const t = await setup();
    const [status, made] = await t.call('/viewer/documents/folders', { name: ' Client work ' });
    expect([status, made]).toEqual([200, { folder: { id: expect.any(String), name: 'Client work' }, created: true }]);
    expect((await t.call('/viewer/documents/folders', { name: 'client WORK' }))[1]).toEqual({ folder: made.folder, created: false });
    expect((await t.call('/viewer/documents/folders', { name: '  ' }))[0]).toBe(400);
    expect((await t.call('/viewer/documents/folders/rename', { folder: 'CLIENT work', name: 'Clients' }))[1]).toEqual({ folder: { id: made.folder.id, name: 'Clients' }, from: 'Client work' });
    await t.call('/viewer/documents/folders', { name: 'Archive' });
    expect((await t.call('/viewer/documents/folders/rename', { folder: 'Archive', name: 'clients' }))[1]).toMatchObject({ code: 'CONFLICT' });
    expect((await t.list()).folders).toEqual([{ id: expect.any(String), name: 'Archive', documents: 0 }, { id: made.folder.id, name: 'Clients', documents: 0 }]);
    await t.app.close();
  });

  it('move several files at once by folder name or id; null → out', async () => {
    const t = await setup();
    const [a, b] = [await t.create('Landing Coffee'), await t.create('Dashboard')];
    const { folder } = (await t.call('/viewer/documents/folders', { name: 'Clients' }))[1];
    expect((await t.call('/viewer/documents/move', { slugs: [a, b, a], folder: 'clients' }))[1]).toEqual({ slugs: [a, b], folder });
    expect(await t.doc(a)).toMatchObject({ name: a, title: 'Landing Coffee', folder: 'Clients' });
    expect((await t.list()).folders).toEqual([{ ...folder, documents: 2 }]);
    expect(t.calls('move_documents').at(-1)).toMatchObject({ status: 'done', description: 'Move 2 files to Clients' });
    expect((await t.call('/viewer/documents/move', { slugs: [a], folder: null }))[1]).toEqual({ slugs: [a], folder: null });
    expect(await t.doc(a)).not.toHaveProperty('folder');
    expect((await t.call('/viewer/documents/move', { slugs: [a], folder: folder.id }))[0]).toBe(200);
    await t.app.close();
  });

  it('one slug missing → nothing moves; folder missing → hint names the existing folders', async () => {
    const t = await setup();
    const a = await t.create('One');
    await t.call('/viewer/documents/folders', { name: 'Clients' });
    expect(await t.call('/viewer/documents/move', { slugs: [a, 'missing'], folder: 'Clients' })).toEqual([404, expect.objectContaining({ code: 'NOT_FOUND', message: expect.stringContaining('missing') })]);
    expect(await t.doc(a)).not.toHaveProperty('folder');
    expect(await t.call('/viewer/documents/move', { slugs: [a], folder: 'Other' })).toEqual([404, expect.objectContaining({ hint: 'existing folders: "Clients"; create one with create_folder' })]);
    expect((await t.call('/viewer/documents/move', { slugs: [], folder: null }))[0]).toBe(400);
    expect((await t.call('/viewer/documents/move', { slugs: ['../x'], folder: null }))[0]).toBe(400);
    await t.app.close();
  });

  it('rename: defaults to the active document, session follows, folder stays; name in use → CONFLICT', async () => {
    const t = await setup();
    const [a, b] = [await t.create('Older'), await t.create('Taken')];
    expect(await t.call('/viewer/documents/rename', { name: 'X' })).toEqual([409, expect.objectContaining({ code: 'NO_ACTIVE_DOC' })]);
    await t.call('/docs/open', { slug: a });
    await t.call('/viewer/documents/folders', { name: 'Clients' });
    await t.call('/viewer/documents/move', { slugs: [a], folder: 'Clients' });
    expect((await t.call('/viewer/documents/rename', { name: 'Taken' }))[1]).toMatchObject({ code: 'CONFLICT' });
    expect((await t.call('/viewer/documents/rename', { name: 'Landing Coffee' }))[1]).toEqual({ slug: 'landing-coffee', from: a, name: 'Landing Coffee' });
    expect(t.calls('rename_document').at(-1)).toMatchObject({ status: 'done', slug: 'landing-coffee', target: 'Landing Coffee' });
    expect(await t.list()).toMatchObject({ active: 'landing-coffee' });
    expect(await t.doc('landing-coffee')).toMatchObject({ title: 'Landing Coffee', folder: 'Clients', active: true });
    // The session can still write after the rename.
    expect((await t.call('/boards'))[0]).toBe(200);
    expect((await t.call('/viewer/documents/rename', { slug: b, name: 'Dashboard' }))[1]).toMatchObject({ slug: 'dashboard', from: b });
    expect((await t.call('/viewer/documents/rename', { slug: 'missing', name: 'Any' }))[0]).toBe(404);
    await t.app.close();
  });

  it('other windows are told; no session → 401; foreign origin → 403', async () => {
    const t = await setup();
    const a = await t.create('One');
    const seen: string[] = [];
    t.activity.subscribeAll((e) => e.type === 'change' && seen.push(e.change.kind));
    await t.call('/viewer/documents/folders', { name: 'Clients' });
    await t.call('/viewer/documents/folders', { name: 'Clients' });
    await t.call('/viewer/documents/move', { slugs: [a], folder: 'Clients' });
    await t.call('/viewer/documents/rename', { slug: a, name: 'Two' });
    expect(seen).toEqual(['folders', 'folders', 'rename']);
    for (const [path, body] of [['rename', { slug: 'two', name: 'Z' }], ['move', { slugs: ['two'], folder: null }], ['folders', { name: 'Z' }], ['folders/rename', { folder: 'Clients', name: 'Z' }]] as const) {
      expect((await t.raw(`/viewer/documents/${path}`, body)).statusCode, path).toBe(401);
      expect((await t.raw(`/viewer/documents/${path}`, body, { origin: 'https://evil.example' })).statusCode, path).toBe(403);
    }
    await t.app.close();
  });
});
