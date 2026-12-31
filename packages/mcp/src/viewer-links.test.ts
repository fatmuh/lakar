// Link viewer di hasil tool tulis (AD-C6, spec-tool-viewer-links): origin publik datang dari respons POST /sessions,
// baris "Open in Lakar: <url>" hanya ditambahkan bila origin ada; tanpa origin output tidak berubah.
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

/** Daemon palsu: `/sessions` membawa `publicOrigin` bila diberikan; route tulis menjawab bentuk respons lakard. */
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
            ? { docId: 'Dddddddd', slug: 'landing-kopi', rev: 0, created: true, source: 'slug', target: target('landing-kopi'), viewerOpen: true }
            : req.url === '/execute'
              ? { docId: 'Dddddddd', rev: 1, created: ['Bbbbbbbb'], target: target('landing-kopi'), ...(dry ? { slug: 'landing-kopi', dryRun: true } : {}) }
              : req.url === '/viewer/write-html' || req.url === '/viewer/paste' || req.url === '/viewer/import-url'
                ? { docId: 'Dddddddd', slug: 'landing-kopi', rev: 2, created: ['Nnnnnnnn'], target: target('landing-kopi') }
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
  ['open_doc', { slug: 'landing-kopi' }],
  ['execute', { code: 'add(null,{})', description: 'board landing kopi baru' }],
  ['write_html', { html: '<div>Hi</div>' }],
  ['paste', { content: '<svg/>', parentId: 'Bbbbbbbb' }],
  ['import_url', { url: 'https://example.com' }],
];

describe('openInLakarLine', () => {
  it('target.slug didahulukan, lalu slug; tanpa origin/slug → undefined', () => {
    expect(openInLakarLine('https://ws.example', { slug: 'a', target: { slug: 'b' } })).toBe(`${OPEN_IN_LAKAR_PREFIX}https://ws.example/app/#/d/b`);
    expect(openInLakarLine('https://ws.example', { slug: 'a' })).toBe('Open in Lakar: https://ws.example/app/#/d/a');
    expect(openInLakarLine(undefined, { slug: 'a' })).toBeUndefined();
    expect(openInLakarLine('https://ws.example', { rev: 1 })).toBeUndefined();
    expect(openInLakarLine('https://ws.example', null)).toBeUndefined();
    expect(openInLakarLine('https://ws.example', { slug: 'a', dryRun: true, target: { slug: 'a' } })).toBeUndefined();
  });

  it('SERVER_INSTRUCTIONS meminta link dibagikan ke pengguna', () => {
    expect(SERVER_INSTRUCTIONS).toContain('Open in Lakar: <url>');
  });
});

describe('tool tulis + origin publik (AD-C6)', () => {
  it('open_doc/execute/write_html/paste/import_url → baris Open in Lakar; tanpa GET /status tambahan', async () => {
    const d = await fakeDaemon('https://ws.example');
    const c = await connect(d.url);
    for (const [name, args] of CALLS) {
      const r = await c.callTool({ name, arguments: args });
      expect(r.isError, name).toBeFalsy();
      const lines = texts(r).at(-1)!.split('\n');
      // execute: baris jumlah execute tetap paling akhir, link tepat sebelumnya.
      const link = name === 'execute' ? lines.at(-2) : lines.at(-1);
      expect(link, name).toBe('Open in Lakar: https://ws.example/app/#/d/landing-kopi');
    }
    // dryRun: pratinjau tanpa perubahan → tanpa link.
    const dry = await c.callTool({ name: 'execute', arguments: { code: '1', description: 'pratinjau board landing kopi', dryRun: true } });
    expect(texts(dry).join('\n')).not.toContain(OPEN_IN_LAKAR_PREFIX);
    expect(d.seen).not.toContain('/status');
    expect(d.seen.filter((p) => p === '/sessions')).toHaveLength(1);
  });

  it('tanpa publicOrigin → tidak ada baris link (output lokal tidak berubah)', async () => {
    const d = await fakeDaemon();
    const c = await connect(d.url);
    for (const [name, args] of CALLS) {
      const r = await c.callTool({ name, arguments: args });
      expect(texts(r).join('\n'), name).not.toContain(OPEN_IN_LAKAR_PREFIX);
    }
    const o = await c.callTool({ name: 'open_doc', arguments: { slug: 'landing-kopi' } });
    expect(JSON.parse(texts(o)[0]!)).toMatchObject({ slug: 'landing-kopi' });
  });

  it('publicOrigin bukan http(s) diabaikan', async () => {
    const d = await fakeDaemon('javascript:alert(1)');
    const c = await connect(d.url);
    const r = await c.callTool({ name: 'open_doc', arguments: { slug: 'landing-kopi' } });
    expect(texts(r).join('\n')).not.toContain(OPEN_IN_LAKAR_PREFIX);
  });
});
