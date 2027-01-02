// Viewer links in write tool results (AD-C6, spec-tool-viewer-links): the public origin comes from the POST /sessions response,
// the "Open in Lakar: <url>" line is only added when there is an origin; without one the output is unchanged.
import { afterEach, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { LAKAR_VERSION, SCHEMA_VERSION } from '@lakar/schema';
import { OPEN_IN_LAKAR_PREFIX, SERVER_INSTRUCTIONS, createLakarMcpServer, openInLakarLine } from './index.js';

let server: Server | undefined;
afterEach(async () => {
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
  server = undefined;
});

const target = (slug: string) => ({ slug, name: slug, boardIds: ['Bbbbbbbb'] });

/** Fake daemon: `/sessions` carries `publicOrigin` when given; write routes answer with the lakard response shape. */
async function fakeDaemon(publicOrigin?: string): Promise<{ url: string; seen: string[] }> {
  const seen: string[] = [];
  server = createServer((req, res) => {
    seen.push(req.url ?? '');
    let raw = '';
    req.on('data', (c: Buffer) => (raw += c));
    req.on('end', () => {
      const dry = raw.includes('"dryRun":true');
      res.setHeader('content-type', 'application/json');
      const data: Record<string, unknown> =
        req.url === '/sessions'
          ? { sessionId: 'S'.repeat(36), version: LAKAR_VERSION, schemaVersion: SCHEMA_VERSION, ...(publicOrigin ? { publicOrigin } : {}) }
          : req.url === '/docs/open'
            ? { docId: 'Dddddddd', slug: 'landing-coffee', rev: 0, created: true, source: 'slug', target: target('landing-coffee'), viewerOpen: true }
            : req.url === '/execute'
              ? { docId: 'Dddddddd', rev: 1, created: ['Bbbbbbbb'], target: target('landing-coffee'), ...(dry ? { slug: 'landing-coffee', dryRun: true } : {}) }
              : req.url === '/viewer/write-html' || req.url === '/viewer/paste' || req.url === '/viewer/import-url'
                ? { docId: 'Dddddddd', slug: 'landing-coffee', rev: 2, created: ['Nnnnnnnn'], target: target('landing-coffee') }
                : { boards: [] };
      res.end(JSON.stringify({ ok: true, data }));
    });
  });
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', () => r()));
  return { url: `http://127.0.0.1:${(server!.address() as AddressInfo).port}`, seen };
}

async function connect(url: string) {
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await createLakarMcpServer(url).connect(st);
  const client = new Client({ name: 'test', version: '0' });
  await client.connect(ct);
  return client;
}

const texts = (r: Awaited<ReturnType<Client['callTool']>>) => (r.content as { type: string; text?: string }[]).filter((c) => c.type === 'text').map((c) => c.text!);

const CALLS: [string, Record<string, unknown>][] = [
  ['open_doc', { slug: 'landing-coffee' }],
  ['execute', { code: 'add(null,{})', description: 'new coffee landing board' }],
  ['write_html', { html: '<div>Hi</div>' }],
  ['paste', { content: '<svg/>', parentId: 'Bbbbbbbb' }],
  ['import_url', { url: 'https://example.com' }],
];

describe('openInLakarLine', () => {
  it('target.slug comes first, then slug; without origin/slug → undefined', () => {
    expect(openInLakarLine('https://ws.example', { slug: 'a', target: { slug: 'b' } })).toBe(`${OPEN_IN_LAKAR_PREFIX}https://ws.example/#/d/b`);
    expect(openInLakarLine('https://ws.example', { slug: 'a' })).toBe('Open in Lakar: https://ws.example/#/d/a');
    expect(openInLakarLine(undefined, { slug: 'a' })).toBeUndefined();
    expect(openInLakarLine('https://ws.example', { rev: 1 })).toBeUndefined();
    expect(openInLakarLine('https://ws.example', null)).toBeUndefined();
    expect(openInLakarLine('https://ws.example', { slug: 'a', dryRun: true, target: { slug: 'a' } })).toBeUndefined();
  });

  it('SERVER_INSTRUCTIONS asks for the link to be shared with the user', () => {
    expect(SERVER_INSTRUCTIONS).toContain('Open in Lakar: <url>');
  });
});

describe('write tools + public origin (AD-C6)', () => {
  it('open_doc/execute/write_html/paste/import_url → an Open in Lakar line; no extra GET /status', async () => {
    const d = await fakeDaemon('https://ws.example');
    const c = await connect(d.url);
    for (const [name, args] of CALLS) {
      const r = await c.callTool({ name, arguments: args });
      expect(r.isError, name).toBeFalsy();
      const lines = texts(r).at(-1)!.split('\n');
      // execute: the execute count line stays last, the link right before it.
      const link = name === 'execute' ? lines.at(-2) : lines.at(-1);
      expect(link, name).toBe('Open in Lakar: https://ws.example/#/d/landing-coffee');
    }
    // dryRun: preview without changes → no link.
    const dry = await c.callTool({ name: 'execute', arguments: { code: '1', description: 'preview the coffee landing board', dryRun: true } });
    expect(texts(dry).join('\n')).not.toContain(OPEN_IN_LAKAR_PREFIX);
    expect(d.seen).not.toContain('/status');
    expect(d.seen.filter((p) => p === '/sessions')).toHaveLength(1);
  });

  it('without publicOrigin → no link line (local output unchanged)', async () => {
    const d = await fakeDaemon();
    const c = await connect(d.url);
    for (const [name, args] of CALLS) {
      const r = await c.callTool({ name, arguments: args });
      expect(texts(r).join('\n'), name).not.toContain(OPEN_IN_LAKAR_PREFIX);
    }
    const o = await c.callTool({ name: 'open_doc', arguments: { slug: 'landing-coffee' } });
    expect(JSON.parse(texts(o)[0]!)).toMatchObject({ slug: 'landing-coffee' });
  });

  it('a publicOrigin that is not http(s) is ignored', async () => {
    const d = await fakeDaemon('javascript:alert(1)');
    const c = await connect(d.url);
    const r = await c.callTool({ name: 'open_doc', arguments: { slug: 'landing-coffee' } });
    expect(texts(r).join('\n')).not.toContain(OPEN_IN_LAKAR_PREFIX);
  });
});
