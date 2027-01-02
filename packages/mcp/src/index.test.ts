import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, request, type IncomingMessage, type Server } from 'node:http';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { LAKAR_VERSION, SCHEMA_VERSION } from '@lakar/schema';
import { CREATE_BOARD_DESCRIPTION } from './create-board.js';
import { EXECUTE_LANDING_REMINDER_FROM, EXECUTE_REMINDER_FROM, EXPORT_CODE_DESCRIPTION, EXPORT_SVG_DESCRIPTION, GET_SELECTION_DESCRIPTION, IMPORT_URL_DESCRIPTION, LIST_DOCUMENTS_DESCRIPTION, OPEN_DOC_DESCRIPTION, PACKAGE, PASTE_DESCRIPTION, PHOTO_SEARCH_DESCRIPTION, READ_SKILL_DESCRIPTION, SERVER_INSTRUCTIONS, SET_SELECTION_DESCRIPTION, SERVER_VERSION, createLakarMcpServer, formatFonts, formatStatus } from './index.js';
import { readFile } from 'node:fs/promises';
import { chromiumInstalled, DEFAULT_BROWSERS_PATH } from '../../../tests/support/browser.ts';
import { testLog } from '../../../tests/support/log.ts';

/** Skill v1 (packages/skills; mcp does not depend on that package, it only reads the file for comparison). */
const SKILL_NAMES = ['core', 'design-process', 'landing', 'mobile', 'webapp', 'layout', 'typography', 'color', 'accessibility', 'ui', 'interface', 'writing', 'review', 'icons', 'api', 'selection', 'break-ui', 'variants', 'export-code', 'motion', 'states'] as const;
const readSkill = (name: string) => readFile(fileURLToPath(new URL(`../../skills/skills/${name}.md`, import.meta.url)), 'utf8');

const PNG_B64 = Buffer.from('fake-png').toString('base64');

type Seen = { path: string; session?: string; body: any };

const manyFindings = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ level: 'error', rule: 'LC-05', nodeId: `Tttt${String(i).padStart(4, '0')}`, nodeName: `Caption ${i}`, detail: 'size 11px', expected: '≥ 12' }));

/** Fake daemon: mimics the lakard AD-11 response shape. */
function fakeDaemon() {
  const seen: Seen[] = [];
  let sessions = 0;
  let restartOnce = false;
  /** 'reject' = 409 VERSION_MISMATCH; 'old' = response without version (old lakard); undefined = matches. */
  let versionMode: 'reject' | 'old' | undefined;
  const server: Server = createServer(async (req: IncomingMessage, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    const body = raw ? JSON.parse(raw) : {};
    const session = req.headers['x-lakar-session'] as string | undefined;
    seen.push({ path: req.url!, session, body });
    const send = (status: number, payload: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(payload));
    };
    if (req.url === '/status') {
      return send(200, {
        ok: true,
        data: {
          version: versionMode ? '0.0.9' : LAKAR_VERSION,
          schemaVersion: SCHEMA_VERSION,
          node: 'v26.1.0',
          pid: 1234,
          startedAt: '2026-11-18T00:00:00.000Z',
          uptimeSec: 185,
          host: '127.0.0.1',
          port: 7466,
          dataDir: '/data',
          pool: { size: 2, ready: 2, idle: 2, busy: 0, waiting: 0, recreated: 0, peakBusy: 1, browserVersion: '140.0' },
          fonts: {
            families: ['Inter', 'Manrope'],
            entries: [
              { family: 'Inter', weights: [100, 200, 300, 400, 500, 600, 700, 800, 900], styles: ['normal', 'italic'] },
              { family: 'Manrope', weights: [400, 500, 600, 700, 800], styles: ['normal'] },
            ],
            missing: [],
          },
          icons: { lucide: '1.74.0', 'simple-icons': '16.38.0' },
          photos: { provider: 'openverse', keyFile: 'absent', imported: 2 },
          sessions: { count: 1, active: [{ id: 'a1b2c3d4', activeSlug: 'landing-coffee', createdAt: 'x', executes: 3 }] },
        },
      });
    }
    if (req.url === '/sessions') {
      if (versionMode === 'reject') {
        return send(409, { ok: false, error: { code: 'VERSION_MISMATCH', message: `version mismatch: lakard 0.0.9, lakar-mcp ${body.version}`, hint: 'systemctl --user restart lakard', retryable: false } });
      }
      if (versionMode === 'old') return send(200, { ok: true, data: { sessionId: `s${++sessions}` } });
      return send(200, { ok: true, data: { sessionId: `s${++sessions}`, version: LAKAR_VERSION, schemaVersion: SCHEMA_VERSION } });
    }
    if (restartOnce) {
      restartOnce = false;
      return send(401, { ok: false, error: { code: 'NOT_FOUND', message: 'unknown session', hint: '', retryable: false } });
    }
    if (req.url === '/docs/open') {
      if (body.slug === undefined) {
        return send(200, { ok: true, data: { docId: 'Dddddddd', slug: 'untitled', rev: 3, created: false, source: 'viewer', target: { slug: 'untitled', name: 'untitled', boardIds: ['Bbbbbbbb'] }, viewerOpen: true } });
      }
      return send(200, { ok: true, data: { docId: 'Dddddddd', slug: body.slug, rev: 0, created: true } });
    }
    if (req.url === '/pages') {
      return send(200, {
        ok: true,
        data: {
          docId: 'Dddddddd',
          rev: 3,
          pages: [
            { id: 'Pppppppp', name: 'Page 1', index: 0, boards: 2 },
            { id: 'Ppppppp2', name: 'Detail', index: 1, boards: 0 },
          ],
          active: { id: 'Pppppppp', name: 'Page 1', index: 0, boards: 2 },
        },
      });
    }
    if (req.url === '/pages/switch') {
      if (body.page === 'Nope') return send(404, { ok: false, error: { code: 'NOT_FOUND', message: 'page "Nope" is not in document a', hint: 'see the list with list_pages', retryable: false } });
      return send(200, { ok: true, data: { docId: 'Dddddddd', rev: 3, page: { id: 'Ppppppp2', name: 'Detail', index: 1, boards: 0 }, previous: { id: 'Pppppppp' } } });
    }
    if (req.url === '/pages/create') {
      return send(200, { ok: true, data: { slug: 'a', rev: 4, page: { id: 'Ppppppp3', name: body.name ?? 'Page 3', index: 2, boards: 0 } } });
    }
    if (req.url === '/pages/tree') {
      return send(200, {
        ok: true,
        data: {
          docId: 'Dddddddd',
          rev: 3,
          page: { id: 'Pppppppp', name: 'Page 1', index: 0, boards: 2 },
          children: [{ id: 'Bbbbbbbb', type: 'board', name: 'Home', x: 0, y: 0, width: 390, height: 844, childCount: 4 }],
          truncated: true,
          depth: body.depth ?? 2,
        },
      });
    }
    if (req.url === '/comments') {
      return send(200, {
        ok: true,
        data: {
          docId: 'Dddddddd',
          slug: 'a',
          rev: 5,
          total: 1,
          open: 1,
          threads: [{ id: 'Ttttttt1', pageId: 'Pppppppp', nodeId: 'Bbbbbbbb', x: 10, y: 20, status: 'open', messages: [{ author: { kind: 'agent', name: 'claude-code' }, text: 'check padding', at: '2026-11-24T00:00:00Z' }] }],
        },
      });
    }
    if (req.url === '/comments/create') {
      if (body.nodeId === 'ZZzzzz99') return send(404, { ok: false, error: { code: 'NOT_FOUND', message: 'node ZZzzzz99 is not in document a', hint: 'use an id from inspect/get_page_tree', retryable: false } });
      return send(200, { ok: true, data: { slug: 'a', rev: 6, thread: { id: 'Ttttttt2', pageId: 'Pppppppp', ...(body.nodeId ? { nodeId: body.nodeId } : {}), x: body.x ?? 0, y: body.y ?? 0, status: 'open', messages: [{ author: { kind: 'agent', name: 'claude-code' }, text: body.text, at: '2026-11-24T00:01:00Z' }] } } });
    }
    if (req.url === '/comments/reply') {
      return send(200, { ok: true, data: { slug: 'a', rev: 7, threadId: body.threadId, message: { author: { kind: 'agent', name: 'claude-code' }, text: body.text, at: '2026-11-24T00:02:00Z' }, thread: { id: body.threadId, status: 'open' } } });
    }
    if (req.url === '/comments/resolve') {
      return send(200, { ok: true, data: { slug: 'a', rev: 8, threadId: body.threadId, status: body.resolved === false ? 'open' : 'resolved', ...(body.resolved === false ? {} : { resolvedAt: '2026-11-24T00:03:00Z' }) } });
    }
    if (req.url === '/comments/delete') {
      return send(200, { ok: true, data: { slug: 'a', rev: 9, threadId: body.threadId } });
    }
    if (req.url === '/comments/fix') {
      return send(200, { ok: true, data: { slug: body.slug ?? 'a', rev: 10, threadId: body.threadId, fixRequest: { status: body.outcome, agent: 'claude-code', at: '2026-11-24T00:04:00Z', ...(body.note ? { note: body.note } : {}) }, thread: { id: body.threadId, status: 'open' } } });
    }
    if (req.url === '/analyze/colors') {
      if (body.boardId === 'ZZzzzz99') return send(404, { ok: false, error: { code: 'NOT_FOUND', message: 'board ZZzzzz99 is not in document a', hint: 'use a boardId from list_boards', retryable: false } });
      return send(200, { ok: true, data: { colors: [{ value: '#FF6B6B', count: 3, bound: false, candidates: [{ token: 'colors.brand', distance: 4.2 }], uses: [{ nodeId: 'Nnnnnnn1', prop: 'fills.0.color' }], totalUses: 3 }] } });
    }
    if (req.url === '/analyze/typography') {
      return send(200, { ok: true, data: { styles: [{ size: 16, count: 3, nodeIds: ['Nnnnnnn1'], totalNodes: 3 }, { size: 15, count: 1, nodeIds: ['Nnnnnnn2'], totalNodes: 1, offScale: true, suggestedSize: 16 }] } });
    }
    if (req.url === '/analyze/clusters') {
      return send(200, { ok: true, data: { clusters: [{ shape: 'frame<>[text<>|rect<>]', count: 3, example: { nodeId: 'Fffffff1', boardId: 'Bbbbbbbb', name: 'Card' }, nodeIds: ['Fffffff1', 'Fffffff2', 'Fffffff3'], totalNodes: 3 }] } });
    }
    if (req.url === '/viewer/documents') {
      return send(200, { ok: true, data: { documents: [{ slug: 'untitled', name: 'untitled', rev: 3, updatedAt: 'x', open: true, focused: true }], focused: 'untitled' } });
    }
    if (req.url === '/execute') {
      if (body.code === 'boom') {
        return send(422, { ok: false, error: { code: 'EXEC_ERROR', message: 'line 1:1: uncaught error', hint: 'fix it', retryable: false, editId: 'Eeeeeeee' } });
      }
      if (body.code === 'check') {
        return send(200, {
          ok: true,
          data: {
            docId: 'Dddddddd',
            rev: 4,
            created: [],
            check: { boards: ['Bbbbbbbb'], summary: { error: 25, warning: 0, gate: 25, info: 0 }, findings: manyFindings(25) },
            bounds: { Bbbbbbbb: [0, 0, 390, 844] },
          },
        });
      }
      if (body.editId === 'Eeeeeeee') return send(200, { ok: true, data: { docId: 'Dddddddd', rev: 2, created: [], value: 1, logs: 'hello' } });
      return send(200, { ok: true, data: { docId: 'Dddddddd', rev: 1, created: [{ id: 'Bbbbbbbb', name: 'Tracer', path: ['Tracer'] }] } });
    }
    if (req.url === '/layout-check') {
      if (body.boardId === 'Zzzzzzzz') return send(404, { ok: false, error: { code: 'NOT_FOUND', message: 'board Zzzzzzzz does not exist', hint: 'use a board ID', retryable: false } });
      return send(200, { ok: true, data: { docId: 'Dddddddd', rev: 3, boards: [{ id: 'Bbbbbbbb', name: 'Home', summary: { error: 70, warning: 0, gate: 70, info: 0 } }], summary: { error: 70, warning: 0, gate: 70, info: 0 }, findings: manyFindings(70) } });
    }
    if (req.url === '/icons/search') {
      if (!body.query) return send(400, { ok: false, error: { code: 'SCHEMA_INVALID', message: 'query: required', hint: 'send {query}', retryable: false } });
      const results = body.query === 'dumbbell' ? [{ lib: 'lucide', icon: 'dumbbell', tags: ['gym'] }] : [];
      return send(200, { ok: true, data: { query: body.query, results } });
    }
    if (req.url === '/photos/search') {
      if (body.query === 'empty') return send(404, { ok: false, error: { code: 'NOT_FOUND', message: 'no photos', hint: 'try other keywords', retryable: false } });
      const results = Array.from({ length: 8 }, (_, i) => ({ ref: `openverse:${i}`, width: 40, height: 30, alt: 'kamar', creator: 'Budi', license: 'CC BY 2.0', sourcePageUrl: 'https://x', credit: 'kredit' }));
      return send(200, { ok: true, data: { provider: 'openverse', fallbackReason: 'no-key', query: body.query, results, thumbnails: results.map((r) => ({ ref: r.ref, mimeType: 'image/png', data: PNG_B64 })) } });
    }
    if (req.url === '/photos/import') {
      return send(200, { ok: true, data: { assetId: 'a'.repeat(64), mime: 'image/png', bytes: 2048, width: 32, height: 16 } });
    }
    if (req.url === '/viewer/selection') {
      if (body.slug === 'missing') return send(404, { ok: false, error: { code: 'NOT_FOUND', message: 'document missing does not exist', hint: 'use a slug from GET /viewer/docs', retryable: false } });
      return send(200, {
        ok: true,
        data: { slug: body.slug ?? 'landing-coffee', rev: 4, addresses: ['Ffffffff'], nodes: [{ address: 'Ffffffff', id: 'Ffffffff', type: 'frame', name: 'Hero', boardId: 'Bbbbbbbb', bounds: [0, 0, 390, 200] }] },
      });
    }
    if (req.url === '/viewer/selection/set') {
      if (body.slug === 'missing' || (body.addresses ?? []).includes('Xxxxxxxx')) {
        return send(404, { ok: false, error: { code: 'NOT_FOUND', message: 'address is not in the document', hint: 'use an id from execute created[]', retryable: false } });
      }
      return send(200, { ok: true, data: { slug: body.slug ?? 'landing-coffee', rev: 4, addresses: body.addresses ?? [], changed: true } });
    }
    if (req.url === '/viewer/export-code') {
      if (body.id === 'Zzzzzzzz') return send(404, { ok: false, error: { code: 'NOT_FOUND', message: 'node Zzzzzzzz is not in document a', hint: 'use an ID', retryable: false } });
      if (body.target === 'dtcg') {
        const files = [{ path: 'tokens.json', contents: '{\n  "colors": {}\n}\n', bytes: 18 }];
        return send(200, { ok: true, data: { docId: 'Dddddddd', slug: 'a', rev: 3, id: null, name: null, target: 'dtcg', files, warnings: [] } });
      }
      const files = [
        { path: 'Home.tsx', contents: 'export function Home() {}\n', bytes: 26 },
        { path: 'tokens.css', contents: ':root {\n}\n', bytes: 10 },
      ];
      return send(200, { ok: true, data: { docId: 'Dddddddd', slug: 'a', rev: 3, id: body.id ?? 'Bbbbbbbb', name: 'Home', target: body.target ?? 'react-tailwind', files, warnings: [] } });
    }
    if (req.url === '/viewer/export-svg') {
      if (body.id === 'Zzzzzzzz') return send(404, { ok: false, error: { code: 'NOT_FOUND', message: 'node Zzzzzzzz is not in document a', hint: 'use an ID', retryable: false } });
      if (body.id === 'Tttttttt') return send(500, { ok: false, error: { code: 'EXPORT_FAILED', message: 'text nodes cannot be exported as SVG', hint: 'use export/screenshot', retryable: false } });
      const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path d="M0 0h24v24z" fill="#000"/></svg>';
      return send(200, { ok: true, data: { docId: 'Dddddddd', slug: 'a', rev: 3, id: body.id ?? 'Bbbbbbbb', name: 'Home', type: 'frame', bytes: svg.length, dropped: ['Nnnnnnnn.fills[0]'], svg } });
    }
    if (req.url === '/viewer/paste') {
      if (body.parentId === 'Zzzzzzzz') return send(404, { ok: false, error: { code: 'NOT_FOUND', message: 'paste: node Zzzzzzzz is not in document a', hint: 'use an ID', retryable: false } });
      return send(200, { ok: true, data: { docId: 'Dddddddd', slug: 'a', rev: 5, created: [{ id: 'Pppppppp', name: 'SVG', path: ['Home', 'SVG'] }], nodeId: 'Pppppppp', boards: ['Bbbbbbbb'], report: { kind: 'svg', paths: 1, kept: [], dropped: [] } } });
    }
    if (req.url === '/viewer/write-html') {
      if (body.targetId === 'Zzzzzzzz') return send(404, { ok: false, error: { code: 'NOT_FOUND', message: 'target Zzzzzzzz does not exist', hint: 'use an ID from list_boards', retryable: false } });
      return send(200, { ok: true, data: { docId: 'Dddddddd', slug: 'a', rev: 7, created: [{ id: 'Wwwwwwww', name: 'Frame', path: ['Home', 'Frame'] }], rootIds: ['Wwwwwwww'], createdNodes: [{ id: 'Wwwwwwww', type: 'frame', name: 'Frame' }], boards: ['Bbbbbbbb'], report: { kind: 'write-html', layers: 1, autoLayout: 1, texts: 0, images: 0, vectors: 0, clones: 0, dropped: [{ kind: 'property', name: 'margin', value: '0 auto', path: '/div[1]', reason: 'individual margins are not represented' }] }, target: { slug: 'a', name: 'a', boardIds: ['Bbbbbbbb'] } } });
    }
    if (req.url === '/viewer/code-prototypes/write') return send(200, { ok: true, data: { docId: 'Dddddddd', slug: 'a', rev: 8, created: true, prototype: { id: 'Pppppppp', name: 'Hero' } } });
    if (req.url === '/viewer/code-prototypes/screenshot') return send(200, { ok: true, data: { id: 'Pppppppp', name: 'Hero', width: 390, height: 844, scrollHeight: 2000, console: ['error: boom'], mimeType: 'image/png', png: 'cG5n' } });
    if (req.url === '/viewer/import-url') {
      if (body.url === 'http://127.0.0.1/') return send(400, { ok: false, error: { code: 'SCHEMA_INVALID', message: 'non-public address refused (127.0.0.1)', hint: 'use a public http(s) URL', retryable: false } });
      return send(200, { ok: true, data: { docId: 'Dddddddd', slug: 'a', rev: 6, created: [{ id: 'Iiiiiiii', name: 'Cool Site', path: ['Cool Site'] }], nodeId: 'Pppppppp', boardId: 'Iiiiiiii', boards: ['Iiiiiiii'], report: { kind: 'html', layers: 3, scripts: 0, dropped: [] }, page: { url: body.url, finalUrl: body.url, title: 'Cool Site' }, target: { slug: 'a', name: 'a', boardIds: ['Iiiiiiii'] } } });
    }
    if (req.url === '/boards') return send(200, { ok: true, data: { docId: 'Dddddddd', slug: 'a', rev: 1, boards: [
      { id: 'Bbbbbbbb', name: '[WIP] Home', page: 'Pppppppp', width: 1440, height: 900, wip: true },
      { id: 'Bp768001', name: 'Home · 768px', page: 'Pppppppp', width: 768, height: 900, breakpoint: { baseId: 'Bbbbbbbb', overrides: { Hero00001: { padding: 24, gap: 8 } } } },
      { id: 'Bp390001', name: 'Home · 390px', page: 'Pppppppp', width: 390, height: 900, breakpoint: { baseId: 'Bbbbbbbb', overrides: { Hero00001: { gap: 8 }, Text00001: { size: 14 } } } },
    ] } });
    if (req.url === '/inspect') {
      if (body.id === 'Zzzzzzzz') return send(404, { ok: false, error: { code: 'NOT_FOUND', message: 'node Zzzzzzzz does not exist', hint: 'use an ID', retryable: false } });
      return send(200, { ok: true, data: { docId: 'Dddddddd', rev: 1, boardId: 'Bbbbbbbb', node: { id: body.id, bounds: [0, 0, 10, 10] } } });
    }
    if (req.url === '/export') {
      if (body.scale === 3) return send(400, { ok: false, error: { code: 'SCHEMA_INVALID', message: 'scale: 1 or 2', hint: 'send scale 1|2', retryable: false } });
      return send(200, { ok: true, data: { path: '/data/exports/a/Bbbbbbbb-r1@2x.png', id: 'Bbbbbbbb', name: 'Home', rev: 1, scale: body.scale ?? 1, width: 780, height: 1688, bytes: 10 } });
    }
    if (req.url === '/skills/read') {
      if (body.name === undefined) return send(200, { ok: true, data: { skills: [{ name: 'core', available: true }] } });
      if (body.name === 'core') return send(200, { ok: true, data: { name: 'core', content: '# core\nisi' } });
      return send(404, { ok: false, error: { code: 'NOT_FOUND', message: `skill "${body.name}" does not exist`, hint: 'known skills: core, design-process, landing, mobile, webapp, layout, typography, color, accessibility, ui, interface, writing, review, icons, api; tersedia: core', retryable: false } });
    }
    if (req.url === '/screenshot') {
      if (body.boardId === 'ZZZZZZZZ') return send(404, { ok: false, error: { code: 'NOT_FOUND', message: 'board does not exist', hint: 'use an id', retryable: false } });
      return send(200, { ok: true, data: { boardId: 'Bbbbbbbb', width: 390, height: 844, mimeType: 'image/png', png: PNG_B64 } });
    }
    send(404, {});
  });
  return {
    seen,
    server,
    restartOnce: () => (restartOnce = true),
    setVersionMode: (m: 'reject' | 'old' | undefined) => (versionMode = m),
    async listen() {
      await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
      return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    },
  };
}

async function connect(url: string, opts?: Parameters<typeof createLakarMcpServer>[1]) {
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await createLakarMcpServer(url, opts).connect(st);
  const client = new Client({ name: 'test', version: '0' });
  await client.connect(ct);
  return client;
}

describe('@lakar/mcp', () => {
  const fake = fakeDaemon();
  let url: string;
  beforeAll(async () => {
    url = await fake.listen();
  });
  afterAll(() => new Promise<void>((r) => fake.server.close(() => r())));

  it('set_animation passes scroll, cursor, and hover settings on, and rejects a wrong one', async () => {
    const c = await connect(url);
    const timing = { trigger: 'scroll', scroll: { range: [0, 0.5], smoothMs: 200 }, composition: 'add', origin: [0, { pct: 1 }] };
    await c.callTool({ name: 'set_animation', arguments: { nodeIds: ['Ffffffff'], presetId: 'fade', timing } });
    const sent = fake.seen.filter((r) => r.path === '/execute').at(-1)!;
    expect((sent.body as { code: string }).code).toBe(`update("Ffffffff", {animations:${JSON.stringify([{ presetId: 'fade', ...timing }])}});`);
    const count = fake.seen.length;
    const bad = await c.callTool({ name: 'set_animation', arguments: { nodeIds: ['Ffffffff'], presetId: 'fade', timing: { trigger: 'pointer', pointer: { axis: 'z' } } } }).catch((e: unknown) => ({ isError: true, e }));
    expect(bad).toMatchObject({ isError: true });
    expect(fake.seen.length).toBe(count);
    const tool = (await c.listTools()).tools.find((t) => t.name === 'set_keyframes')!;
    expect(tool.description).toContain('trim');
  });

  it('set_interactions passes switch and scroll actions on, and rejects an action that says both or neither', async () => {
    const c = await connect(url);
    const call = (action: unknown) => c.callTool({ name: 'set_interactions', arguments: { id: 'Ffffffff', interactions: [{ id: 'Inter001', trigger: 'click', action }] } }).catch((e: unknown) => ({ isError: true, e }));
    for (const action of [{ kind: 'setSwitch', switchId: 'tabs', to: 'Pricing' }, { kind: 'setSwitch', switchId: 'tabs', step: 'next' }, { kind: 'scrollTo', nodeId: 'Gggggggg' }, { kind: 'back' }]) {
      await call(action);
      expect((fake.seen.filter((r) => r.path === '/execute').at(-1)!.body as { code: string }).code).toBe(`setInteractions("Ffffffff", ${JSON.stringify([{ id: 'Inter001', trigger: 'click', action }])});`);
    }
    const count = fake.seen.length;
    for (const action of [{ kind: 'setSwitch', switchId: 'tabs' }, { kind: 'setSwitch', switchId: 'tabs', to: 'A', step: 'next' }, { kind: 'scrollTo' }]) expect(await call(action)).toMatchObject({ isError: true });
    expect(fake.seen.length).toBe(count);
  });

  it('exports the package name', () => {
    expect(PACKAGE).toBe('@lakar/mcp');
  });

  it('full tool list (10 AD-11 + photo_search + get_selection + export_code + paste + import_url + list_documents); SERVER_VERSION = LAKAR_VERSION', async () => {
    const c = await connect(url);
    const { tools } = await c.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(
      ['create_board', 'create_breakpoint', 'execute', 'export', 'export_code', 'export_svg', 'get_selection', 'icon_search', 'add_icons', 'import_url', 'inspect', 'layout_check', 'list_animation_presets', 'list_boards', 'list_breakpoints', 'list_documents', 'rename_document', 'move_documents', 'create_folder', 'rename_folder', 'list_fonts', 'import_image', 'set_selection', 'open_doc', 'paste', 'write_html', 'write_prototype', 'read_prototype', 'delete_prototype', 'screenshot_prototype', 'photo_search', 'read_skill', 'redo', 'screenshot', 'status', 'undo', 'visual_diff', 'fix_check', 'list_pages', 'get_current_page', 'switch_page', 'create_page', 'get_page_tree', 'list_comments', 'add_comment', 'reply_to_comment', 'resolve_comment', 'delete_comment', 'fix_comment', 'analyze_colors', 'analyze_typography', 'analyze_clusters', 'set_breakpoint_overrides', 'set_keyframes', 'set_animation', 'set_interactions', 'get_interactions', 'list_flows', 'get_computed_styles', 'find_nodes', 'list_tokens'].sort(),
    );
    expect(SERVER_VERSION).toBe(LAKAR_VERSION);
    expect(c.getServerVersion()?.version).toBe(LAKAR_VERSION);
  });

  it('tools:readonly → only read tools registered in tools/list; calling a write tool → "not found" error; read tools still work', async () => {
    const c = await connect(url, { tools: 'readonly' });
    const { tools } = await c.listTools();
    const names = tools.map((t) => t.name).sort();
    const { TOOL_EFFECTS } = await import('./annotations.js');
    const expected = Object.keys(TOOL_EFFECTS).filter((n) => TOOL_EFFECTS[n as keyof typeof TOOL_EFFECTS] === 'read').sort();
    expect(names).toEqual(expected);
    expect(names).not.toContain('execute');
    expect(names).not.toContain('set_selection');
    const r = await c.callTool({ name: 'status', arguments: {} });
    expect(r.isError).toBeFalsy();
    const bad = await c.callTool({ name: 'execute', arguments: { code: '1', description: 'must not run' } }).catch((e) => e);
    expect(bad instanceof Error || bad.isError).toBe(true);
    await c.close();
  });

  it('capabilities.experimental.lakar: schemaVersion + tool mode announced to the client at initialize', async () => {
    const c = await connect(url);
    expect(c.getServerCapabilities()?.experimental?.['lakar']).toMatchObject({ schemaVersion: SCHEMA_VERSION, tools: 'all' });
    await c.close();
    const ro = await connect(url, { tools: 'readonly' });
    expect(ro.getServerCapabilities()?.experimental?.['lakar']).toMatchObject({ schemaVersion: SCHEMA_VERSION, tools: 'readonly' });
    await ro.close();
  });

  it('open_doc {slug?, name?}: without arguments → body {} (viewer document); name/slug forwarded; list_documents → POST /viewer/documents', async () => {
    fake.seen.length = 0;
    const c = await connect(url);
    const { tools } = await c.listTools();
    const open = tools.find((t) => t.name === 'open_doc')!;
    expect(Object.keys((open.inputSchema as any).properties).sort()).toEqual(['name', 'slug']);
    expect((open.inputSchema as any).required ?? []).toEqual([]);
    expect(open.description).toBe(OPEN_DOC_DESCRIPTION);
    expect(OPEN_DOC_DESCRIPTION).toMatch(/Without arguments → the document currently open in the Lakar app/);
    expect(OPEN_DOC_DESCRIPTION).toContain('viewerOpen');
    const r = await c.callTool({ name: 'open_doc', arguments: {} });
    expect(JSON.parse((r.content as any[])[0].text)).toMatchObject({ slug: 'untitled', source: 'viewer', target: { boardIds: ['Bbbbbbbb'] } });
    await c.callTool({ name: 'open_doc', arguments: { name: 'Landing Coffee' } });
    await c.callTool({ name: 'open_doc', arguments: { slug: 'x' } });
    expect(fake.seen.filter((x) => x.path === '/docs/open').map((x) => x.body)).toEqual([{}, { name: 'Landing Coffee' }, { slug: 'x' }]);
    const list = await c.callTool({ name: 'list_documents', arguments: {} });
    expect(JSON.parse((list.content as any[])[0].text)).toMatchObject({ focused: 'untitled', documents: [{ slug: 'untitled', open: true, focused: true }] });
    expect(fake.seen.find((x) => x.path === '/viewer/documents')!.body).toEqual({});
    expect(LIST_DOCUMENTS_DESCRIPTION).toContain('focused');
  });

  it('page tools (story 9.2): list_pages/get_current_page/switch_page/create_page/get_page_tree → /pages* routes within the session; arguments forwarded; formatted errors', async () => {
    fake.seen.length = 0;
    const c = await connect(url);
    await c.callTool({ name: 'open_doc', arguments: {} });

    const list = await c.callTool({ name: 'list_pages', arguments: {} });
    const listData = JSON.parse((list.content as any)[0].text);
    expect(listData.pages).toHaveLength(2);
    expect(listData.active.name).toBe('Page 1');

    const current = await c.callTool({ name: 'get_current_page', arguments: {} });
    expect(JSON.parse((current.content as any)[0].text)).toMatchObject({ name: 'Page 1', index: 0 });

    const sw = await c.callTool({ name: 'switch_page', arguments: { page: 'Detail' } });
    expect(JSON.parse((sw.content as any)[0].text).page.name).toBe('Detail');
    const bad = await c.callTool({ name: 'switch_page', arguments: { page: 'Nope' } });
    expect(bad.isError).toBe(true);
    expect((bad.content as any)[0].text).toContain('NOT_FOUND');

    const created = await c.callTool({ name: 'create_page', arguments: { name: 'Checkout' } });
    expect(JSON.parse((created.content as any)[0].text).page).toMatchObject({ name: 'Checkout', index: 2 });
    await c.callTool({ name: 'create_page', arguments: {} });
    const bodies = fake.seen.filter((s) => s.path === '/pages/create').map((s) => s.body);
    expect(bodies).toEqual([{ name: 'Checkout' }, {}]);

    const tree = await c.callTool({ name: 'get_page_tree', arguments: { page: 'Detail', depth: 0 } });
    const td = JSON.parse((tree.content as any)[0].text);
    expect(td.truncated).toBe(true);
    const treeBody = fake.seen.findLast((s) => s.path === '/pages/tree')!.body;
    expect(treeBody).toEqual({ page: 'Detail', depth: 0 });
    // Without arguments → {} (daemon default).
    await c.callTool({ name: 'get_page_tree', arguments: {} });
    expect(fake.seen.findLast((s) => s.path === '/pages/tree')!.body).toEqual({});
    // All calls carry the session.
    expect(fake.seen.filter((s) => s.path?.startsWith('/pages')).every((s) => s.session)).toBe(true);
  });

  it('comment tools (story 9.3): list_comments/add_comment/reply_to_comment/resolve_comment → /comments* routes within the session; arguments forwarded; formatted errors', async () => {
    const c = await connect(url);

    const list = await c.callTool({ name: 'list_comments', arguments: {} });
    const listData = JSON.parse((list.content as any)[0].text);
    expect(listData.total).toBe(1);
    expect(listData.threads[0].nodeId).toBe('Bbbbbbbb');
    await c.callTool({ name: 'list_comments', arguments: { status: 'open', pageId: 'Pppppppp', kind: 'agent' } });
    expect(fake.seen.findLast((s) => s.path === '/comments')!.body).toEqual({ status: 'open', pageId: 'Pppppppp', kind: 'agent' });

    const pinned = await c.callTool({ name: 'add_comment', arguments: { text: 'check padding', nodeId: 'Bbbbbbbb' } });
    expect(JSON.parse((pinned.content as any)[0].text).thread.nodeId).toBe('Bbbbbbbb');
    expect(fake.seen.findLast((s) => s.path === '/comments/create')!.body).toEqual({ text: 'check padding', nodeId: 'Bbbbbbbb' });
    // Free point: x,y (+pageId) are forwarded.
    await c.callTool({ name: 'add_comment', arguments: { text: 'this area', x: 10, y: 20, pageId: 'Pppppppp' } });
    expect(fake.seen.findLast((s) => s.path === '/comments/create')!.body).toEqual({ text: 'this area', x: 10, y: 20, pageId: 'Pppppppp' });
    // A pin on an element inside a prototype (v22) is forwarded as it is.
    await c.callTool({ name: 'add_comment', arguments: { text: 'button', prototype: { id: 'Proto001', selector: '#cta' } } });
    expect(fake.seen.findLast((s) => s.path === '/comments/create')!.body).toEqual({ text: 'button', prototype: { id: 'Proto001', selector: '#cta' } });
    // Formatted daemon error.
    const bad = await c.callTool({ name: 'add_comment', arguments: { text: 'x', nodeId: 'ZZzzzz99' } });
    expect(bad.isError).toBe(true);
    expect((bad.content as any)[0].text).toContain('NOT_FOUND');

    const rep = await c.callTool({ name: 'reply_to_comment', arguments: { threadId: 'Ttttttt1', text: 'I fixed it' } });
    expect(JSON.parse((rep.content as any)[0].text).message.text).toBe('I fixed it');
    expect(fake.seen.findLast((s) => s.path === '/comments/reply')!.body).toEqual({ threadId: 'Ttttttt1', text: 'I fixed it' });

    const res = await c.callTool({ name: 'resolve_comment', arguments: { threadId: 'Ttttttt1' } });
    expect(JSON.parse((res.content as any)[0].text).status).toBe('resolved');
    await c.callTool({ name: 'resolve_comment', arguments: { threadId: 'Ttttttt1', resolved: false } });
    const bodies = fake.seen.filter((s) => s.path === '/comments/resolve').map((s) => s.body);
    expect(bodies).toEqual([{ threadId: 'Ttttttt1' }, { threadId: 'Ttttttt1', resolved: false }]);

    const del = await c.callTool({ name: 'delete_comment', arguments: { threadId: 'Ttttttt1' } });
    expect(JSON.parse((del.content as any)[0].text).threadId).toBe('Ttttttt1');
    expect(fake.seen.findLast((s) => s.path === '/comments/delete')!.body).toEqual({ threadId: 'Ttttttt1' });

    // Mailbox fix (spec-comment-to-fix): fix_comment → /comments/fix; an explicit slug is forwarded (close without open_doc).
    const fix = await c.callTool({ name: 'fix_comment', arguments: { threadId: 'Ttttttt1', outcome: 'done', note: 'padding fixed' } });
    expect(JSON.parse((fix.content as any)[0].text).fixRequest).toMatchObject({ status: 'done', agent: 'claude-code', note: 'padding fixed' });
    expect(fake.seen.findLast((s) => s.path === '/comments/fix')!.body).toEqual({ threadId: 'Ttttttt1', outcome: 'done', note: 'padding fixed' });
    await c.callTool({ name: 'fix_comment', arguments: { threadId: 'Ttttttt1', outcome: 'failed', slug: 'b' } });
    expect(fake.seen.findLast((s) => s.path === '/comments/fix')!.body).toEqual({ threadId: 'Ttttttt1', outcome: 'failed', slug: 'b' });

    // All comment calls carry the session.
    expect(fake.seen.filter((s) => s.path?.startsWith('/comments')).every((s) => s.session)).toBe(true);
  });

  it('audit tools (story 9.6): analyze_colors/typography/clusters → /analyze/* routes within the session; arguments forwarded; formatted errors; readOnly', async () => {
    const c = await connect(url);
    const { tools } = await c.listTools();
    for (const n of ['analyze_colors', 'analyze_typography', 'analyze_clusters']) {
      expect(tools.find((t) => t.name === n)!.annotations?.readOnlyHint).toBe(true);
    }

    const colors = await c.callTool({ name: 'analyze_colors', arguments: {} });
    const cd = JSON.parse((colors.content as any)[0].text);
    expect(cd.colors[0].candidates[0].token).toBe('colors.brand');
    await c.callTool({ name: 'analyze_colors', arguments: { boardId: 'Bbbbbbbb' } });
    expect(fake.seen.findLast((s) => s.path === '/analyze/colors')!.body).toEqual({ boardId: 'Bbbbbbbb' });
    const bad = await c.callTool({ name: 'analyze_colors', arguments: { boardId: 'ZZzzzz99' } });
    expect(bad.isError).toBe(true);
    expect((bad.content as any)[0].text).toContain('NOT_FOUND');

    const typo = await c.callTool({ name: 'analyze_typography', arguments: { boardId: 'Bbbbbbbb' } });
    const td = JSON.parse((typo.content as any)[0].text);
    expect(td.styles[1].offScale).toBe(true);
    expect(fake.seen.findLast((s) => s.path === '/analyze/typography')!.body).toEqual({ boardId: 'Bbbbbbbb' });

    const clu = await c.callTool({ name: 'analyze_clusters', arguments: { min: 4, boardId: 'Bbbbbbbb' } });
    const kd = JSON.parse((clu.content as any)[0].text);
    expect(kd.clusters[0].count).toBe(3);
    expect(fake.seen.findLast((s) => s.path === '/analyze/clusters')!.body).toEqual({ boardId: 'Bbbbbbbb', min: 4 });

    expect(fake.seen.filter((s) => s.path?.startsWith('/analyze')).every((s) => s.session)).toBe(true);
  });

  it('get_selection → POST /viewer/selection within the session; optional slug forwarded; JSON text; formatted errors', async () => {
    fake.seen.length = 0;
    const c = await connect(url);
    const r = await c.callTool({ name: 'get_selection', arguments: {} });
    expect(r.isError).toBeFalsy();
    const data = JSON.parse((r.content as any[])[0].text);
    expect(data).toMatchObject({ slug: 'landing-coffee', rev: 4, addresses: ['Ffffffff'], nodes: [{ id: 'Ffffffff', type: 'frame', name: 'Hero', bounds: [0, 0, 390, 200] }] });
    const call = fake.seen.find((s) => s.path === '/viewer/selection')!;
    expect(call.body).toEqual({});
    expect(call.session).toMatch(/^s\d+$/);
    const other = await c.callTool({ name: 'get_selection', arguments: { slug: 'other' } });
    expect(JSON.parse((other.content as any[])[0].text).slug).toBe('other');
    const gone = await c.callTool({ name: 'get_selection', arguments: { slug: 'missing' } });
    expect(gone.isError).toBe(true);
    expect((gone.content as any[])[0].text).toContain('NOT_FOUND: document missing does not exist');
    expect(GET_SELECTION_DESCRIPTION).toContain('NO_ACTIVE_DOC');
    expect(GET_SELECTION_DESCRIPTION).toContain('read_skill selection');
    expect(READ_SKILL_DESCRIPTION).toMatch(/selection when the request refers to nodes the user selected/);
  });

  it('set_selection → POST /viewer/selection/set within the session; addresses required, optional slug forwarded; formatted errors', async () => {
    fake.seen.length = 0;
    const c = await connect(url);
    const r = await c.callTool({ name: 'set_selection', arguments: { addresses: ['Ffffffff', 'Bbbbbbbb'] } });
    expect(r.isError).toBeFalsy();
    const data = JSON.parse((r.content as any[])[0].text);
    expect(data).toMatchObject({ slug: 'landing-coffee', rev: 4, addresses: ['Ffffffff', 'Bbbbbbbb'], changed: true });
    const call = fake.seen.find((s) => s.path === '/viewer/selection/set')!;
    expect(call.body).toEqual({ addresses: ['Ffffffff', 'Bbbbbbbb'] });
    expect(call.session).toMatch(/^s\d+$/);
    const r2 = await c.callTool({ name: 'set_selection', arguments: { addresses: [], slug: 'other' } });
    expect(JSON.parse((r2.content as any[])[0].text).slug).toBe('other');
    const gone = await c.callTool({ name: 'set_selection', arguments: { addresses: ['Xxxxxxxx'] } });
    expect(gone.isError).toBe(true);
    expect((gone.content as any[])[0].text).toContain('NOT_FOUND');
    expect(SET_SELECTION_DESCRIPTION).toContain('instanceId');
  });

  it('export_code → POST /viewer/export-code within the session; arguments forwarded; JSON summary + one block per file; formatted errors', async () => {
    fake.seen.length = 0;
    const c = await connect(url);
    const r = await c.callTool({ name: 'export_code', arguments: { target: 'react-css', components: false, typescript: false } });
    expect(r.isError).toBeFalsy();
    const content = r.content as { type: string; text: string }[];
    expect(content).toHaveLength(3);
    expect(JSON.parse(content[0]!.text)).toEqual({ docId: 'Dddddddd', slug: 'a', rev: 3, id: 'Bbbbbbbb', name: 'Home', target: 'react-css', files: [{ path: 'Home.tsx', bytes: 26 }, { path: 'tokens.css', bytes: 10 }], warnings: [] });
    expect(content[1]!.text).toBe('----- Home.tsx -----\nexport function Home() {}\n');
    expect(content[2]!.text).toBe('----- tokens.css -----\n:root {\n}\n');
    const call = fake.seen.find((s) => s.path === '/viewer/export-code')!;
    expect(call.body).toEqual({ target: 'react-css', components: false, typescript: false });
    expect(call.session).toMatch(/^s\d+$/);
    const bad = await c.callTool({ name: 'export_code', arguments: { id: 'Zzzzzzzz' } });
    expect(bad.isError).toBe(true);
    expect((bad.content as any[])[0].text).toContain('NOT_FOUND: node Zzzzzzzz is not in document a');
    const wrong = await c.callTool({ name: 'export_code', arguments: { target: 'vue' } });
    expect(wrong.isError).toBe(true);
    expect(EXPORT_CODE_DESCRIPTION).toContain('react-tailwind');
    // Target dtcg (story 9): forwarded as it is; one tokens.json block.
    const dtcg = await c.callTool({ name: 'export_code', arguments: { target: 'dtcg' } });
    expect(dtcg.isError).toBeFalsy();
    const dc = dtcg.content as { type: string; text: string }[];
    expect(dc).toHaveLength(2);
    expect(JSON.parse(dc[0]!.text)).toEqual({ docId: 'Dddddddd', slug: 'a', rev: 3, id: null, name: null, target: 'dtcg', files: [{ path: 'tokens.json', bytes: 18 }], warnings: [] });
    expect(dc[1]!.text).toContain('----- tokens.json -----');
    expect(fake.seen.filter((s) => s.path === '/viewer/export-code').at(-1)!.body).toEqual({ target: 'dtcg' });
    // Target flutter (spec-flutter-codegen): accepted by the tool schema and forwarded as it is.
    const fl = await c.callTool({ name: 'export_code', arguments: { target: 'flutter' } });
    expect(fl.isError).toBeFalsy();
    expect(fake.seen.filter((s) => s.path === '/viewer/export-code').at(-1)!.body).toEqual({ target: 'flutter' });
    expect(EXPORT_CODE_DESCRIPTION).toContain("'flutter'");
  });

  it('export_svg → POST /viewer/export-svg within the session; id forwarded; JSON summary + one SVG block; formatted errors', async () => {
    fake.seen.length = 0;
    const c = await connect(url);
    const r = await c.callTool({ name: 'export_svg', arguments: { id: 'Ffffffff' } });
    expect(r.isError).toBeFalsy();
    const content = r.content as { type: string; text: string }[];
    expect(content).toHaveLength(2);
    expect(JSON.parse(content[0]!.text)).toEqual({ docId: 'Dddddddd', slug: 'a', rev: 3, id: 'Ffffffff', name: 'Home', type: 'frame', bytes: expect.any(Number), dropped: ['Nnnnnnnn.fills[0]'] });
    expect(content[1]!.text).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
    const call = fake.seen.find((s) => s.path === '/viewer/export-svg')!;
    expect(call.body).toEqual({ id: 'Ffffffff' });
    expect(call.session).toMatch(/^s\d+$/);
    const bad = await c.callTool({ name: 'export_svg', arguments: { id: 'Zzzzzzzz' } });
    expect(bad.isError).toBe(true);
    expect((bad.content as any[])[0].text).toContain('NOT_FOUND: node Zzzzzzzz is not in document a');
    const raster = await c.callTool({ name: 'export_svg', arguments: { id: 'Tttttttt' } });
    expect(raster.isError).toBe(true);
    expect((raster.content as any[])[0].text).toContain('EXPORT_FAILED');
    expect(EXPORT_SVG_DESCRIPTION).toContain('dropped');
  });

  it('paste → POST /viewer/paste within the session; arguments forwarded; JSON text; formatted errors', async () => {
    fake.seen.length = 0;
    const c = await connect(url);
    const svg = '<svg viewBox="0 0 24 24"><path d="M0 0h24v24z"/></svg>';
    const r = await c.callTool({ name: 'paste', arguments: { content: svg, parentId: 'Bbbbbbbb', x: 10 } });
    expect(r.isError).toBeFalsy();
    expect(JSON.parse((r.content as any[])[0].text)).toMatchObject({ rev: 5, nodeId: 'Pppppppp', report: { kind: 'svg', paths: 1 } });
    const call = fake.seen.find((s) => s.path === '/viewer/paste')!;
    expect(call.body).toEqual({ content: svg, parentId: 'Bbbbbbbb', x: 10 });
    expect(call.session).toMatch(/^s\d+$/);
    const bad = await c.callTool({ name: 'paste', arguments: { content: svg, parentId: 'Zzzzzzzz' } });
    expect(bad.isError).toBe(true);
    expect((bad.content as any[])[0].text).toContain('NOT_FOUND: paste: node Zzzzzzzz is not in document a');
    expect(PASTE_DESCRIPTION).toContain('NO_ACTIVE_DOC');
    // kind html + width forwarded as is (story 4).
    fake.seen.length = 0;
    await c.callTool({ name: 'paste', arguments: { content: '<nav>x</nav>', parentId: 'Bbbbbbbb', kind: 'html', width: 640 } });
    expect(fake.seen.find((s) => s.path === '/viewer/paste')!.body).toEqual({ content: '<nav>x</nav>', parentId: 'Bbbbbbbb', kind: 'html', width: 640 });
    expect(PASTE_DESCRIPTION).toContain('kind "html"');
  });

  it('write_html → POST /viewer/write-html within the session; arguments forwarded and the agent reads the dropped report', async () => {
    const c = await connect(url);
    const html = '<div style="margin:0 auto"><p>Hello</p></div>';
    const r = await c.callTool({ name: 'write_html', arguments: { html, targetId: 'Bbbbbbbb', mode: 'children', description: 'Build hero' } });
    expect(r.isError).toBeFalsy();
    const call = fake.seen.find((s) => s.path === '/viewer/write-html')!;
    expect(call.body).toEqual({ html, targetId: 'Bbbbbbbb', mode: 'children', description: 'Build hero' });
    const out = JSON.parse((r.content as any)[0].text);
    expect(out).toMatchObject({ rootIds: ['Wwwwwwww'], createdNodes: [{ id: 'Wwwwwwww', type: 'frame' }], report: { kind: 'write-html', dropped: [{ kind: 'property', name: 'margin' }] } });
    const bad = await c.callTool({ name: 'write_html', arguments: { html, targetId: 'Zzzzzzzz' } });
    expect(bad.isError).toBe(true);
    expect((bad.content as any)[0].text).toContain('target Zzzzzzzz does not exist');
  });

  it('write_prototype / screenshot_prototype → code-prototypes routes; the agent reads the image + console', async () => {
    const c = await connect(url);
    fake.seen.length = 0;
    const w = await c.callTool({ name: 'write_prototype', arguments: { html: '<h1>Hi</h1>', sourceId: 'Bbbbbbbb' } });
    expect(JSON.parse((w.content as any)[0].text)).toMatchObject({ rev: 8, prototype: { id: 'Pppppppp' } });
    await c.callTool({ name: 'write_prototype', arguments: { url: 'http://localhost:3000/' } });
    const s = await c.callTool({ name: 'screenshot_prototype', arguments: { id: 'Pppppppp', width: 390, click: ['#faq'] } });
    expect((s.content as any)[0]).toEqual({ type: 'image', data: 'cG5n', mimeType: 'image/png' });
    expect(JSON.parse((s.content as any)[1].text)).toMatchObject({ console: ['error: boom'], scrollHeight: 2000 });
    expect((s.content as any)[1].text).not.toContain('cG5n');
    expect(fake.seen.filter((x) => x.path.startsWith('/viewer/code-prototypes/')).map((x) => [x.path, x.body])).toEqual([
      ['/viewer/code-prototypes/write', { html: '<h1>Hi</h1>', sourceId: 'Bbbbbbbb' }],
      ['/viewer/code-prototypes/write', { url: 'http://localhost:3000/' }],
      ['/viewer/code-prototypes/screenshot', { id: 'Pppppppp', width: 390, click: ['#faq'] }],
    ]);
  });

  it('import_url → POST /viewer/import-url within the session; arguments forwarded without undefined; JSON text; formatted errors (epic adopsi open-pencil story 8)', async () => {
    fake.seen.length = 0;
    const c = await connect(url);
    const r = await c.callTool({ name: 'import_url', arguments: { url: 'https://example.com/', width: 768, screen: 'app' } });
    expect(r.isError).toBeFalsy();
    expect(JSON.parse((r.content as any[])[0].text)).toMatchObject({ rev: 6, boardId: 'Iiiiiiii', nodeId: 'Pppppppp', report: { kind: 'html' }, page: { finalUrl: 'https://example.com/', title: 'Cool Site' } });
    const call = fake.seen.find((s) => s.path === '/viewer/import-url')!;
    expect(call.body).toEqual({ url: 'https://example.com/', width: 768, screen: 'app' });
    expect(call.session).toMatch(/^s\d+$/);
    fake.seen.length = 0;
    await c.callTool({ name: 'import_url', arguments: { url: 'https://example.com/', width: 1680, height: 1050, colorScheme: 'dark' } });
    expect(fake.seen.find((s) => s.path === '/viewer/import-url')!.body).toEqual({ url: 'https://example.com/', width: 1680, height: 1050, colorScheme: 'dark' });
    const bad = await c.callTool({ name: 'import_url', arguments: { url: 'http://127.0.0.1/' } });
    expect(bad.isError).toBe(true);
    expect((bad.content as any[])[0].text).toContain('SCHEMA_INVALID: non-public address refused');
    expect(IMPORT_URL_DESCRIPTION).toContain('http(s)');
    expect(IMPORT_URL_DESCRIPTION).toContain('NO_ACTIVE_DOC');
    const tool = (await c.listTools()).tools.find((t) => t.name === 'import_url')!;
    expect(Object.keys((tool.inputSchema as any).properties).sort()).toEqual(['colorScheme', 'components', 'description', 'height', 'motion', 'name', 'pageId', 'screen', 'url', 'width', 'x', 'y']);
    expect((tool.inputSchema as any).required).toEqual(['url']);
  });

  it('photo_search → JSON text (without thumbnail data) + max 6 image content; arguments forwarded; formatted errors', async () => {
    fake.seen.length = 0;
    const c = await connect(url);
    const r = await c.callTool({ name: 'photo_search', arguments: { query: 'kamar hotel', orientation: 'landscape', limit: 8 } });
    expect(r.isError).toBeFalsy();
    const content = r.content as any[];
    expect(content[0].type).toBe('text');
    const data = JSON.parse(content[0].text);
    expect(data).toMatchObject({ provider: 'openverse', fallbackReason: 'no-key', query: 'kamar hotel' });
    expect(data.results).toHaveLength(8);
    expect(data.thumbnails).toBeUndefined();
    expect(data.previews).toEqual(['openverse:0', 'openverse:1', 'openverse:2', 'openverse:3', 'openverse:4', 'openverse:5']);
    expect(content.slice(1)).toHaveLength(6);
    expect(content[1]).toEqual({ type: 'image', data: PNG_B64, mimeType: 'image/png' });
    expect(fake.seen.find((x) => x.path === '/photos/search')!.body).toEqual({ query: 'kamar hotel', orientation: 'landscape', limit: 8 });
    const none = await c.callTool({ name: 'photo_search', arguments: { query: 'empty' } });
    expect(none.isError).toBe(true);
    expect((none.content as any)[0].text).toMatch(/^NOT_FOUND: no photos/);
    expect(PHOTO_SEARCH_DESCRIPTION).toContain('Photos provided by Unsplash');
    expect(PHOTO_SEARCH_DESCRIPTION).toMatch(/chef portrait/);
    expect(PHOTO_SEARCH_DESCRIPTION).toMatch(/do not repeat the search/);
    expect(PHOTO_SEARCH_DESCRIPTION).toContain("photo('<ref>')");
  });

  it('import_image → forwards {path|dataBase64} as it is; the response holds assetId + fills examples', async () => {
    fake.seen.length = 0;
    const c = await connect(url);
    const r = await c.callTool({ name: 'import_image', arguments: { path: '/tmp/logo.png' } });
    expect(r.isError).toBeFalsy();
    expect(fake.seen.find((x) => x.path === '/photos/import')!.body).toEqual({ path: '/tmp/logo.png' });
    const text = (r.content as any)[0].text as string;
    expect(text).toContain(`assetId ${'a'.repeat(64)}`);
    expect(text).toContain("fills: {type:'image', assetId:");
    const r2 = await c.callTool({ name: 'import_image', arguments: { dataBase64: 'aGk=' } });
    expect(fake.seen.filter((x) => x.path === '/photos/import')[1]!.body).toEqual({ dataBase64: 'aGk=' });
    expect(r2.isError).toBeFalsy();
  });

  it('server instructions: create_board first, read_skill design-process + core + 8 domains + screen type skill, short brief then build section by section, zoom review; read_skill description without polish', async () => {
    const c = await connect(url);
    const ins = c.getInstructions() ?? '';
    expect(ins).toBe(SERVER_INSTRUCTIONS);
    // spec-fast-first-paint: skeleton first (create_board), then skills; one small block per execute for mobile too.
    expect(ins).toContain('the FIRST tool call = create_board {kind, name, sections}');
    expect(ins.indexOf('create_board')).toBeLessThan(ins.indexOf('read_skill'));
    expect(ins).toContain('read_skill design-process (once per session) + core + layout + typography + color + accessibility + ui + interface + writing + review + landing/mobile/webapp');
    expect(ins).toMatch(/desktop app\/dashboard → webapp/);
    expect(ins).toContain('short design brief and directly execute the first block in the same turn');
    expect(ins).toContain('One small block per execute');
    expect(ins).toContain('for every screen type and size');
    expect(ins).not.toMatch(/one whole board for mobile/);
    expect(ins).toContain('do not rewrite them');
    expect(ins).not.toMatch(/every execute starts with the prelude/);
    // spec-board-hug-height: landing boards hug, height is not guessed or raised.
    expect(ins).toContain("landing and mobile boards with height:'hug' follow content, do not set or raise their height");
    expect(ins).not.toMatch(/made taller for each section/);
    expect(ins).toContain('[WIP] until the closing execute');
    expect(ins).not.toMatch(/2–4 for landing|big execute/);
    expect(ins).toContain('zoom screenshot (nodeId, scale 2)');
    // spec-agent-open-doc: a short prompt is enough; open_doc without slug then get_selection; selected/empty board; slug only when asked.
    expect(ins).toContain('build a landing page with lakar');
    expect(ins).toContain('open_doc {} without slug');
    expect(ins).toContain('get_selection');
    expect(ins).toContain('Changing an existing design: no create_board');
    expect(ins).toMatch(/open_doc \{slug\} .*only when the user asks for a specific or a new file/);
    // create_board itself reuses a selected empty board.
    expect(CREATE_BOARD_DESCRIPTION).toMatch(/An empty board that is selected or on the page is reused; a board with content is never touched/);
    expect(ins).not.toMatch(/\bpolish\b/);
    // spec-design-skills-emil: optional skills are mentioned briefly, outside the required load.
    expect(ins).toContain('Optional: read_skill break-ui when asked to test worst-case data');
    expect(ins).toContain('variants when asked for several variations');
    expect(ins).toContain('motion when the user wants animation, hover, scroll or pointer effects, or a playable copy of a site');
    expect(READ_SKILL_DESCRIPTION).toContain('motion when the user wants animation, hover, scroll or pointer effects, or a playable copy of a site');
    expect(READ_SKILL_DESCRIPTION).toMatch(/optional: break-ui .*variants/);
    expect(READ_SKILL_DESCRIPTION).toMatch(/design-process once per session before the first design work/);
    expect(READ_SKILL_DESCRIPTION).toMatch(/core .*\+ the eight domain skills \(layout, typography, color, accessibility, ui, interface, writing, review\) \+ the screen type skill \(landing, mobile, or webapp.*same turn/);
    expect(READ_SKILL_DESCRIPTION).toMatch(/desktop app\/dashboard → webapp/);
    expect(READ_SKILL_DESCRIPTION).toContain(`Names: ${SKILL_NAMES.join(', ')}.`);
  });

  it('the session is created with the mcp version: POST /sessions {client, version, schemaVersion}', async () => {
    fake.seen.length = 0;
    const c = await connect(url);
    await c.callTool({ name: 'open_doc', arguments: { slug: 'v' } });
    expect(fake.seen[0]).toMatchObject({ path: '/sessions', body: { client: 'lakar-mcp', version: LAKAR_VERSION, schemaVersion: SCHEMA_VERSION } });
  });

  it('status → compact text (version match, pool, fonts, icons, sessions) without a session', async () => {
    fake.seen.length = 0;
    const c = await connect(url);
    const r = await c.callTool({ name: 'status', arguments: {} });
    expect(r.isError).toBeFalsy();
    const text = (r.content as any)[0].text as string;
    expect(text.split('\n')).toEqual([
      `lakard ${LAKAR_VERSION} (schema ${SCHEMA_VERSION}, node v26.1.0, pid 1234, uptime 3m) · mcp ${LAKAR_VERSION}: matches`,
      'pool: 2 pages · 2 ready · 0 busy · 0 queued · recreated 0× · chromium 140.0',
      'font: 2 families, missing: -',
      'icons: lucide 1.74.0, simple-icons 16.38.0',
      'photos: openverse (file key absent), imported 2',
      'sessions: 1 (a1b2c3d4 landing-coffee, 3 execute)',
    ]);
    expect(fake.seen.map((x) => x.path)).toEqual(['/status']);
  });

  it('list_fonts → one line per family with weight/style from the /status fonts.entries', async () => {
    const c = await connect(url);
    const r = await c.callTool({ name: 'list_fonts', arguments: {} });
    expect(r.isError).toBeFalsy();
    expect((r.content as any)[0].text).toEqual(
      [
        'Inter — weight 100/200/300/400/500/600/700/800/900 · style normal/italic',
        'Manrope — weight 400/500/600/700/800 · style normal',
        'missing packages: -',
      ].join('\n'),
    );
    // Without entries (old lakard) → family names only.
    expect(formatFonts({ fonts: { families: ['Inter'], missing: ['manrope'] } })).toEqual(['Inter', 'missing packages: manrope'].join('\n'));
  });

  it.each(['reject', 'old'] as const)('different version (%s) → every tool VERSION_MISMATCH + restart hint; status still works; recovers once the daemon matches', async (mode) => {
    fake.setVersionMode(mode);
    try {
      const c = await connect(url);
      for (const [name, args] of [['open_doc', { slug: 'x' }], ['list_boards', {}], ['execute', { code: '1', description: 'test mcp version mismatch' }]] as const) {
        const r = await c.callTool({ name, arguments: args });
        expect(r.isError, name).toBe(true);
        expect((r.content as any)[0].text).toMatch(/^VERSION_MISMATCH: version mismatch/);
        expect((r.content as any)[0].text).toContain('systemctl --user restart lakard');
      }
      const st = await c.callTool({ name: 'status', arguments: {} });
      expect(st.isError).toBeFalsy();
      expect((st.content as any)[0].text).toMatch(/mcp \S+: does NOT match/);
      fake.setVersionMode(undefined);
      expect((await c.callTool({ name: 'open_doc', arguments: { slug: 'x' } })).isError).toBeFalsy();
    } finally {
      fake.setVersionMode(undefined);
    }
  });

  it('old lakard without the route (fastify default 404, not the AD-11 shape) → status and other tools get a formatted VERSION_MISMATCH, not a TypeError', async () => {
    // The exact fastify default 404 shape: {message, error, statusCode}.
    const old = createServer((req, res) => {
      req.resume();
      req.on('end', () => {
        if (req.url === '/sessions') {
          res.writeHead(200, { 'content-type': 'application/json' });
          return res.end(JSON.stringify({ ok: true, data: { sessionId: 'old-one' } }));
        }
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ message: `Route ${req.method}:${req.url} not found`, error: 'Not Found', statusCode: 404 }));
      });
    });
    await new Promise<void>((r) => old.listen(0, '127.0.0.1', r));
    try {
      const addr = old.address() as { port: number };
      const c = await connect(`http://127.0.0.1:${addr.port}`);
      const st = await c.callTool({ name: 'status', arguments: {} });
      expect(st.isError).toBe(true);
      const text = (st.content as any)[0].text as string;
      expect(text).toMatch(/^VERSION_MISMATCH: lakard at http:\/\/127\.0\.0\.1:\d+ does not know GET \/status \(HTTP 404/);
      expect(text).toContain('systemctl --user restart lakard');
      expect(text).not.toMatch(/Cannot read|undefined/);
    } finally {
      await new Promise<void>((r) => old.close(() => r()));
    }
  });

  it('formatStatus: pool lastError and missing fonts are shown', () => {
    const text = formatStatus({
      version: LAKAR_VERSION,
      schemaVersion: SCHEMA_VERSION,
      uptimeSec: 30,
      pool: { size: 2, ready: 0, busy: 0, waiting: 0, recreated: 0, lastError: 'the browser failed to start' },
      fonts: { families: [], missing: ['inter'] },
      sessions: { count: 0, active: [] },
    });
    expect(text).toContain('uptime 30s');
    expect(text).toContain('last pool error: the browser failed to start');
    expect(text).toContain('missing: inter');
    expect(text).toContain('sessions: 0');
  });

  it('read_skill / list_boards / inspect / export / screenshot nodeId are forwarded to the daemon endpoints', async () => {
    fake.seen.length = 0;
    const c = await connect(url);
    const list = await c.callTool({ name: 'read_skill', arguments: {} });
    expect(JSON.parse((list.content as any)[0].text)).toEqual({ skills: [{ name: 'core', available: true }] });
    const core = await c.callTool({ name: 'read_skill', arguments: { name: 'core' } });
    expect((core.content as any)[0].text).toBe('# core\nisi');
    const none = await c.callTool({ name: 'read_skill', arguments: { name: 'landing' } });
    expect(none.isError).toBe(true);
    expect((none.content as any)[0].text).toMatch(/^NOT_FOUND: .*\nhint: known skills: core, design-process, landing, mobile, webapp, layout, typography, color, accessibility, ui, interface, writing, review, icons, api/);
    const boards = await c.callTool({ name: 'list_boards', arguments: {} });
    expect(JSON.parse((boards.content as any)[0].text).boards[0]).toMatchObject({ wip: true });
    const ins = await c.callTool({ name: 'inspect', arguments: { id: 'Tttttttt', depth: 1 } });
    expect(JSON.parse((ins.content as any)[0].text).node).toEqual({ id: 'Tttttttt', bounds: [0, 0, 10, 10] });
    expect((await c.callTool({ name: 'inspect', arguments: { id: 'Zzzzzzzz' } })).isError).toBe(true);
    const ex = await c.callTool({ name: 'export', arguments: { id: 'Bbbbbbbb', scale: 2 } });
    expect(JSON.parse((ex.content as any)[0].text)).toMatchObject({ scale: 2, width: 780, height: 1688 });
    expect((await c.callTool({ name: 'export', arguments: { scale: 3 } })).isError).toBe(true);
    await c.callTool({ name: 'screenshot', arguments: { nodeId: 'Tttttttt' } });
    await c.callTool({ name: 'screenshot', arguments: { nodeId: 'Tttttttt', scale: 2 } });
    const bodies = fake.seen.filter((x) => x.path !== '/sessions').map((x) => [x.path, x.body]);
    expect(bodies).toEqual([
      ['/skills/read', {}],
      ['/skills/read', { name: 'core' }],
      ['/skills/read', { name: 'landing' }],
      ['/boards', {}],
      ['/inspect', { id: 'Tttttttt', depth: 1 }],
      ['/inspect', { id: 'Zzzzzzzz' }],
      ['/export', { id: 'Bbbbbbbb', scale: 2 }],
      ['/export', { scale: 3 }],
      ['/screenshot', { nodeId: 'Tttttttt' }],
      ['/screenshot', { nodeId: 'Tttttttt', scale: 2 }],
    ]);
    const { tools } = await c.listTools();
    const shot = tools.find((t) => t.name === 'screenshot')!;
    expect(Object.keys((shot.inputSchema as any).properties).sort()).toEqual(['boardId', 'nodeId', 'scale', 'time']);
  });

  it('breakpoint tools: create builds an execute via add board; set merges overrides; list summarizes the cascade', async () => {
    fake.seen.length = 0;
    const c = await connect(url);
    const made = await c.callTool({ name: 'create_breakpoint', arguments: { baseId: 'Bbbbbbbb', width: 390, height: 844 } });
    expect(made.isError).toBeFalsy();
    const createBody = fake.seen.find((x) => x.path === '/execute')!.body;
    expect(createBody.description).toBe('Create breakpoint 390px');
    expect(createBody.code).toContain("const baseId=\"Bbbbbbbb\"");
    expect(createBody.code).toContain("breakpoint:{baseId}");
    expect(createBody.code).toContain('const width=390');

    fake.seen.length = 0;
    await c.callTool({ name: 'set_breakpoint_overrides', arguments: { boardId: 'Bp390001', overrides: { Hero00001: { gap: 8, fills: null } }, merge: false } });
    const setBody = fake.seen.find((x) => x.path === '/execute')!.body;
    expect(setBody.code).toContain('const incoming={"Hero00001":{"gap":8,"fills":null}}');
    expect(setBody.code).toContain('const merge=false');
    expect(setBody.code).toContain('update(boardId,{breakpoint:meta})');

    const list = await c.callTool({ name: 'list_breakpoints', arguments: {} });
    const data = JSON.parse((list.content as any)[0].text);
    expect(data.breakpoints).toHaveLength(2);
    expect(data.breakpoints.find((x: any) => x.id === 'Bp390001')).toMatchObject({ baseId: 'Bbbbbbbb', baseName: '[WIP] Home', overrideCount: 2, inheritedOverrideCount: 1 });
    expect(data.breakpoints.find((x: any) => x.id === 'Bp768001').cascade).toEqual([{ id: 'Bp768001', width: 768 }]);
    await c.close();
  });

  it('execute with check → JSON of the other fields + summary + at most 20 finding lines + a remainder line', async () => {
    const c = await connect(url);
    const r = await c.callTool({ name: 'execute', arguments: { code: 'check', description: 'test the check finding lines' } });
    expect(r.isError).toBeFalsy();
    const lines = ((r.content as any)[0].text as string).split('\n');
    expect(JSON.parse(lines[0]!)).toEqual({ docId: 'Dddddddd', rev: 4, created: [], bounds: { Bbbbbbbb: [0, 0, 390, 844] } });
    expect(lines[1]).toBe('check board Bbbbbbbb: 25 error (25 gate), 0 warning');
    expect(lines[2]).toBe('error·gate · LC-05 · Caption 0 (Tttt0000) · size 11px · ≥ 12');
    expect(lines).toHaveLength(2 + 20 + 1 + 1);
    expect(lines.at(-2)).toBe('… 5 more findings (layout_check for the full list)');
    expect(lines.at(-1)).toBe('execute #1 in this session');
  });

  it('execute count per session: #1..10 without advice, ≥ 11 reminder for mobile/app, ≥ 26 landing too (success and error), never blocked', async () => {
    fake.seen.length = 0;
    const c = await connect(url);
    const last = (r: any) => ((r.content as any).at(-1).text as string).split('\n').at(-1);
    const e1 = await c.callTool({ name: 'execute', arguments: { code: 'add(null,{})', description: 'board one' } });
    expect(last(e1)).toBe('execute #1 in this session');
    const e2 = await c.callTool({ name: 'execute', arguments: { code: 'boom' } });
    expect(e2.isError).toBe(true);
    expect((e2.content as any)[0].text).toMatch(/\neditId: Eeeeeeee$/);
    // spec-fast-first-paint: every screen type uses one block per execute → reminders start at #11 (mobile/app) and #26 (landing).
    expect([EXECUTE_REMINDER_FROM, EXECUTE_LANDING_REMINDER_FROM]).toEqual([11, 26]);
    const reminder = (n: number) =>
      n < EXECUTE_REMINDER_FROM
        ? /^execute #\d+ in this session$/
        : n < EXECUTE_LANDING_REMINDER_FROM
          ? /^execute #\d+ in this session · one mobile\/app screen is usually done in ≤ 10 executes .*continue one block per execute$/
          : /^execute #\d+ in this session · past the reasonable count for one screen \(mobile\/app 10, landing 25\)/;
    for (let n = 3; n <= 10; n++) expect(last(await c.callTool({ name: 'execute', arguments: { code: 'add(null,{})', description: 'section' } }))).toMatch(reminder(n));
    const e11 = await c.callTool({ name: 'execute', arguments: { code: 'boom' } });
    expect(e11.isError).toBe(true);
    expect(last(e11)).toMatch(reminder(11));
    for (let n = 12; n <= 27; n++) {
      const e = await c.callTool({ name: 'execute', arguments: { code: 'add(null,{})', description: 'another board' } });
      expect(e.isError).toBeFalsy();
      expect(last(e)).toMatch(reminder(n));
    }
    expect(fake.seen.filter((x) => x.path === '/execute')).toHaveLength(27);
    expect(`${reminder(4)} ${reminder(26)}`).not.toMatch(/rubrik|juri|skor|golden/i);
    // Another session (new server instance) starts at 1 again.
    expect(last(await (await connect(url)).callTool({ name: 'execute', arguments: { code: 'add(null,{})', description: 'new board' } }))).toBe('execute #1 in this session');
  });

  it('layout_check → POST /layout-check {boardId?}; one summary + max 60 lines; unknown board → NOT_FOUND', async () => {
    fake.seen.length = 0;
    const c = await connect(url);
    const r = await c.callTool({ name: 'layout_check', arguments: {} });
    expect(r.isError).toBeFalsy();
    expect(fake.seen.at(-1)).toMatchObject({ path: '/layout-check', body: {} });
    const lines = ((r.content as any)[0].text as string).split('\n');
    expect(lines[0]).toBe('layout_check rev 3, 1 board (Bbbbbbbb): 70 error (70 gate), 0 warning');
    expect(lines).toHaveLength(1 + 60 + 1);
    expect(lines.at(-1)).toBe('… 10 more findings (layout_check for the full list)');
    const bad = await c.callTool({ name: 'layout_check', arguments: { boardId: 'Zzzzzzzz' } });
    expect(fake.seen.at(-1)!.body).toEqual({ boardId: 'Zzzzzzzz' });
    expect(bad.isError).toBe(true);
    expect((bad.content as any)[0].text).toMatch(/^NOT_FOUND: .*\nhint: use a board ID/);
    const tool = (await c.listTools()).tools.find((t) => t.name === 'layout_check')!;
    for (const id of ['LC-01a', 'LC-01b', 'LC-02a', 'LC-05', 'LC-12', 'LC-20']) expect(tool.description).toContain(id);
  });

  it('icon_search → POST /icons/search {query, lib?, limit?}; first result dumbbell; the description mentions canonical/alias/brand', async () => {
    fake.seen.length = 0;
    const c = await connect(url);
    const r = await c.callTool({ name: 'icon_search', arguments: { query: 'dumbbell', lib: 'lucide', limit: 3 } });
    expect(r.isError).toBeFalsy();
    const data = JSON.parse((r.content as any)[0].text);
    expect(data.results[0]).toMatchObject({ lib: 'lucide', icon: 'dumbbell' });
    expect(fake.seen.at(-1)).toMatchObject({ path: '/icons/search', body: { query: 'dumbbell', lib: 'lucide', limit: 3 } });
    expect(fake.seen.at(-1)!.session).toMatch(/^s\d+$/);
    await c.callTool({ name: 'icon_search', arguments: { query: 'gym' } });
    expect(fake.seen.at(-1)!.body).toEqual({ query: 'gym' });
    const bad = await c.callTool({ name: 'icon_search', arguments: { query: '' } });
    expect(bad.isError).toBe(true);
    expect((bad.content as any)[0].text).toMatch(/^SCHEMA_INVALID/);
    const tool = (await c.listTools()).tools.find((t) => t.name === 'icon_search')!;
    expect(Object.keys((tool.inputSchema as any).properties).sort()).toEqual(['lib', 'limit', 'query']);
    for (const s of ['canonical', 'alias', 'brand logos',  'simple-icons', 'lucide', 'iconSearch(']) expect(tool.description).toContain(s);
  });

  it('open_doc → execute → screenshot flow, the session is lazy and reused', async () => {
    fake.seen.length = 0;
    const c = await connect(url);
    expect(fake.seen).toHaveLength(0); // no session before the first tool
    const o = await c.callTool({ name: 'open_doc', arguments: { slug: 'tracer-a' } });
    expect(o.isError).toBeFalsy();
    expect(JSON.parse((o.content as any)[0].text)).toMatchObject({ slug: 'tracer-a', created: true });
    const e = await c.callTool({ name: 'execute', arguments: { code: 'add(null,{})', description: 'board tracer' } });
    expect(JSON.parse(((e.content as any)[0].text as string).split('\n')[0]!).created).toHaveLength(1);
    const s = await c.callTool({ name: 'screenshot', arguments: {} });
    expect((s.content as any)[0]).toEqual({ type: 'image', data: PNG_B64, mimeType: 'image/png' });
    expect(JSON.parse((s.content as any)[1].text)).toEqual({ boardId: 'Bbbbbbbb', width: 390, height: 844, mimeType: 'image/png' });
    const paths = fake.seen.map((x) => x.path);
    expect(paths).toEqual(['/sessions', '/docs/open', '/execute', '/screenshot']);
    const sessionsUsed = new Set(fake.seen.slice(1).map((x) => x.session));
    expect(sessionsUsed.size).toBe(1);
    expect(fake.seen[2]!.body).toEqual({ code: 'add(null,{})', description: 'board tracer' });
  });

  it('two parallel calls before a session exists → one /sessions', async () => {
    fake.seen.length = 0;
    const c = await connect(url);
    await Promise.all([
      c.callTool({ name: 'open_doc', arguments: { slug: 'p1' } }),
      c.callTool({ name: 'open_doc', arguments: { slug: 'p2' } }),
    ]);
    expect(fake.seen.filter((x) => x.path === '/sessions')).toHaveLength(1);
    expect(new Set(fake.seen.filter((x) => x.path === '/docs/open').map((x) => x.session)).size).toBe(1);
  });

  it('daemon error → isError with code + hint', async () => {
    const c = await connect(url);
    const e = await c.callTool({ name: 'execute', arguments: { code: 'boom' } });
    expect(e.isError).toBe(true);
    expect((e.content as any)[0].text).toMatch(/^EXEC_ERROR: .*\nhint: fix it\neditId: Eeeeeeee$/);
    const s = await c.callTool({ name: 'screenshot', arguments: { boardId: 'ZZZZZZZZ' } });
    expect(s.isError).toBe(true);
    expect((s.content as any)[0].text).toMatch(/^NOT_FOUND/);
  });

  it('fix execute: editId + edits forwarded as they are, without code; value/logs returned', async () => {
    fake.seen.length = 0;
    const c = await connect(url);
    const edits = [{ find: 'boom', replace: '1' }];
    const r = await c.callTool({ name: 'execute', arguments: { editId: 'Eeeeeeee', edits } });
    expect(r.isError).toBeFalsy();
    expect(JSON.parse(((r.content as any)[0].text as string).split('\n')[0]!)).toMatchObject({ rev: 2, value: 1, logs: 'hello' });
    expect(fake.seen.find((x) => x.path === '/execute')!.body).toEqual({ editId: 'Eeeeeeee', edits });
    const { tools } = await c.listTools();
    const exec = tools.find((t) => t.name === 'execute')!;
    expect(Object.keys((exec.inputSchema as any).properties).sort()).toEqual(['code', 'description', 'dryRun', 'editId', 'edits']);
    expect(exec.description).toMatch(/dryRun/);
    expect(exec.description).toMatch(/3–8 words/);
  });

  it('execute dryRun:true is forwarded as it is to the daemon /execute body', async () => {
    fake.seen.length = 0;
    const c = await connect(url);
    const r = await c.callTool({ name: 'execute', arguments: { code: '1', description: 'one two three', dryRun: true } });
    expect(r.isError).toBeFalsy();
    expect(fake.seen.find((x) => x.path === '/execute')!.body).toMatchObject({ code: '1', dryRun: true });
  });

  it('lost session (401) → new session, the request is retried once', async () => {
    const c = await connect(url);
    await c.callTool({ name: 'open_doc', arguments: { slug: 'a' } });
    fake.seen.length = 0;
    fake.restartOnce();
    const o = await c.callTool({ name: 'open_doc', arguments: { slug: 'b' } });
    expect(o.isError).toBeFalsy();
    expect(fake.seen.map((x) => x.path)).toEqual(['/docs/open', '/sessions', '/docs/open']);
  });

  it('dead daemon → isError naming the URL and how to run lakard; the process stays alive', async () => {
    const dead = createServer();
    await new Promise<void>((r) => dead.listen(0, '127.0.0.1', r));
    const deadUrl = `http://127.0.0.1:${(dead.address() as { port: number }).port}`;
    await new Promise<void>((r) => dead.close(() => r()));
    const c = await connect(deadUrl);
    const r = await c.callTool({ name: 'open_doc', arguments: { slug: 'x' } });
    expect(r.isError).toBe(true);
    const text = (r.content as any)[0].text as string;
    expect(text).toContain(deadUrl);
    expect(text).toContain('systemctl --user start lakard');
    const st = await c.callTool({ name: 'status', arguments: {} });
    expect(st.isError).toBe(true);
    expect((st.content as any)[0].text).toContain('systemctl --user start lakard');
    // the next call is still served
    expect((await c.callTool({ name: 'screenshot', arguments: {} })).isError).toBe(true);
  });

  it('stdio: dist/main.js uses LAKAR_URL and survives a dead daemon', async () => {
    const mainJs = fileURLToPath(new URL('../dist/main.js', import.meta.url));
    const transport = new StdioClientTransport({ command: process.execPath, args: [mainJs], env: { LAKAR_URL: url } });
    const client = new Client({ name: 'stdio-test', version: '0' });
    try {
      await client.connect(transport);
      const o = await client.callTool({ name: 'open_doc', arguments: { slug: 'stdio-a' } });
      expect(JSON.parse((o.content as any)[0].text).slug).toBe('stdio-a');
    } finally {
      // even if connect fails: the stdio child process must not be left behind.
      await client.close();
      await transport.close();
    }
    const deadTransport = new StdioClientTransport({ command: process.execPath, args: [mainJs], env: { LAKAR_URL: 'http://127.0.0.1:1' } });
    const c2 = new Client({ name: 'stdio-test', version: '0' });
    try {
      await c2.connect(deadTransport);
      const r = await c2.callTool({ name: 'execute', arguments: { code: '1' } });
      expect(r.isError).toBe(true);
      expect((r.content as any)[0].text).toContain('http://127.0.0.1:1');
      expect((await c2.listTools()).tools).toHaveLength(61);
    } finally {
      await c2.close();
      await deadTransport.close();
    }
  });
});

// ---------------------------------------------------------------------------
// Integration: a real lakard (separate process, Lakar Chromium) behind a fake daemon that passes responses on as they are.
// ---------------------------------------------------------------------------

const browsersPath = DEFAULT_BROWSERS_PATH;
const browserInstalled = chromiumInstalled(browsersPath);

const FIXTURE = `
  const b = add(null, {type:'board', name:'Home · mobile', x:0, y:0, width:390, height:800, screen:'mobile'});
  add(b, {type:'text', name:'Greeting', content:'Hello 👋', size:16, lineHeight:24});
  add(b, {type:'text', name:'Rating', content:'★★★★★', size:16, lineHeight:24});
  add(b, {type:'text', name:'Caption', content:'Small note', size:11});
  add(b, {type:'text', name:'Copyright', content:'© 2026 Coffee', size:12, lineHeight:16});
  const k = add(b, {type:'frame', name:'Card', width:200, height:40, clip:true});
  add(k, {type:'rect', name:'Wide', width:260, height:20, fills:[{type:'solid', color:'#DDDDDD'}]});
  const c = add(b, {type:'frame', name:'Konten', layout:'column', width:390});
  add(c, {type:'rect', name:'Fill', width:390, height:640, fills:[{type:'solid', color:'#F0F0F0'}]});
  add(b, {type:'frame', name:'Overlay / Tab bar', position:'absolute', x:0, y:736, width:390, height:64});`;

describe.skipIf(!browserInstalled)('layout_check with real lakard responses', () => {
  let child: ChildProcess;
  let tmp: string;
  let proxy: Server;
  let proxyUrl: string;
  const forwarded: { path: string; status: number; body: string }[] = [];

  beforeAll(async () => {
    tmp = await mkdtemp(join(tmpdir(), 'lakar-mcp-check-'));
    const mainJs = fileURLToPath(new URL('../../daemon/dist/main.js', import.meta.url));
    child = spawn(process.execPath, [mainJs], { env: { ...process.env, LAKAR_PORT: '0', LAKAR_DATA_DIR: tmp, LAKAR_BROWSERS_PATH: browsersPath } });
    const realUrl = await new Promise<string>((resolve, reject) => {
      let out = '';
      child.stdout!.on('data', (c: Buffer) => {
        out += c.toString();
        const m = /listening on (http:\/\/127\.0\.0\.1:\d+)/.exec(out);
        if (m) resolve(m[1]!);
      });
      child.on('exit', () => reject(new Error(`lakard exited before listening: ${out}`)));
    });
    const real = new URL(realUrl);
    // Fake daemon: forwards every request to the real lakard and returns the response as it is.
    proxy = createServer((req, res) => {
      const up = request({ host: real.hostname, port: real.port, path: req.url, method: req.method, headers: req.headers }, (r) => {
        let body = '';
        r.on('data', (c) => (body += c));
        r.on('end', () => {
          forwarded.push({ path: req.url!, status: r.statusCode!, body });
          res.writeHead(r.statusCode!, r.headers);
          res.end(body);
        });
      });
      req.pipe(up);
    });
    await new Promise<void>((r) => proxy.listen(0, '127.0.0.1', r));
    proxyUrl = `http://127.0.0.1:${(proxy.address() as { port: number }).port}`;
  }, 60_000);

  afterAll(async () => {
    await new Promise<void>((r) => (proxy ? proxy.close(() => r()) : r()));
    if (child && child.exitCode === null) {
      const exited = new Promise((r) => child.on('exit', r));
      child.kill('SIGTERM');
      await exited;
    }
    await rm(tmp, { recursive: true, force: true });
  });

  it('execute fixture → summary + 6 lines without info; layout_check → 1 summary + 6 lines with the same IDs + 1 info line, product rule language', async () => {
    const c = await connect(proxyUrl);
    expect((await c.callTool({ name: 'open_doc', arguments: { slug: 'mcp-check' } })).isError).toBeFalsy();
    const e = await c.callTool({ name: 'execute', arguments: { code: FIXTURE, description: 'fixture for six check rules' } });
    expect(e.isError, (e.content as any)[0].text).toBeFalsy();
    const eLines = ((e.content as any)[0].text as string).split('\n');
    expect(JSON.parse(eLines[0]!)).toMatchObject({ rev: 1, bounds: expect.any(Object) });
    expect(eLines[1]).toMatch(/^check board [A-Za-z0-9]{8}: 5 error \(5 gate\), 1 warning$/);
    expect(eLines.slice(2, -1)).toHaveLength(6);
    expect(eLines.at(-1)).toBe('execute #1 in this session');

    const r = await c.callTool({ name: 'layout_check', arguments: {} });
    expect(r.isError).toBeFalsy();
    const text = (r.content as any)[0].text as string;
    const lines = text.split('\n');
    const real = JSON.parse(forwarded.filter((f) => f.path === '/layout-check').at(-1)!.body);
    // layout_check = the 6 execute findings + info LC-22 (the board holds `Overlay /`); execute has no info.
    expect(real.data.findings).toHaveLength(7);
    expect(lines[0]).toBe(`layout_check rev 1, 1 board (${real.data.boards[0].id}): 5 error (5 gate), 1 warning, 1 info`);
    expect(lines.slice(1)).toHaveLength(7);
    expect(lines.slice(1).map((l) => l.split(' · ')[1])).toEqual(['LC-01a', 'LC-01b', 'LC-05', 'LC-02a', 'LC-20', 'LC-12', 'LC-22']);
    expect(lines.slice(1, 7)).toEqual(eLines.slice(2, -1));
    expect(eLines.some((l) => l.startsWith('info · '))).toBe(false);
    expect(lines[7]).toMatch(/^info · LC-22 · Home · mobile \([A-Za-z0-9]{8}\) · Crop 0, Overlay 1, Scroll 0, Ekstra 0 · mention in the artifact conventions:/);
    expect(lines[1]).toMatch(/^error·gate · LC-01a · Greeting \([A-Za-z0-9]{8}\) · emoji "👋" U\+1F44B in "Hello 👋" · remove the emoji; use an icon node for icons \(icon_search\)$/);
    expect(lines[6]).toMatch(/^warning · LC-12 · Home · mobile \([A-Za-z0-9]{8}\) · size 390×800 · width 390, height ≥ 844 \(longer content: one long board\)$/);
    expect(text).not.toMatch(/golden|juri|rubrik|Lampiran B|skor|pen\.dev|benchmark/i);
    testLog(`[mcp] layout_check:\n${text}`);
  }, 60_000);

  it('read_skill against the real lakard: 20 skills available, text equals the skill files; polish NOT_FOUND', async () => {
    const c = await connect(proxyUrl);
    const list = await c.callTool({ name: 'read_skill', arguments: {} });
    expect(list.isError).toBeFalsy();
    expect(JSON.parse((list.content as any)[0].text)).toEqual({ skills: SKILL_NAMES.map((name) => ({ name, available: true })) });
    for (const name of SKILL_NAMES) {
      const r = await c.callTool({ name: 'read_skill', arguments: { name } });
      expect(r.isError, name).toBeFalsy();
      const text = (r.content as any)[0].text as string;
      expect(text.startsWith('# '), name).toBe(true);
      expect(text, name).toBe(await readSkill(name));
    }
    const none = await c.callTool({ name: 'read_skill', arguments: { name: 'dashboard' } });
    expect(none.isError).toBe(true);
    expect((none.content as any)[0].text).toContain('NOT_FOUND');
    expect((none.content as any)[0].text).toContain('selection');
    const old = await c.callTool({ name: 'read_skill', arguments: { name: 'polish' } });
    expect(old.isError).toBe(true);
    expect((old.content as any)[0].text).toContain('NOT_FOUND: skill "polish" does not exist: the polish skill was split into layout, typography, color, accessibility, ui, interface, writing, review');
  }, 60_000);

  it('analyze_* against a real lakard: MCP → the real /analyze/* routes, contract shape', async () => {
    const c = await connect(proxyUrl);
    expect((await c.callTool({ name: 'open_doc', arguments: { slug: 'mcp-check' } })).isError).toBeFalsy();
    const colors = await c.callTool({ name: 'analyze_colors', arguments: {} });
    expect(colors.isError, (colors.content as any)[0].text).toBeFalsy();
    const cd = JSON.parse((colors.content as any)[0].text);
    expect(cd).toMatchObject({ slug: expect.any(String), rev: expect.any(Number), colors: expect.any(Array) });
    const typo = await c.callTool({ name: 'analyze_typography', arguments: {} });
    expect(typo.isError).toBeFalsy();
    expect(JSON.parse((typo.content as any)[0].text).styles).toBeInstanceOf(Array);
    const clu = await c.callTool({ name: 'analyze_clusters', arguments: {} });
    expect(clu.isError).toBeFalsy();
    expect(JSON.parse((clu.content as any)[0].text).clusters).toBeInstanceOf(Array);
  }, 60_000);

  it('status against a real lakard: version matches, pool of 2 pages', async () => {
    const c = await connect(proxyUrl);
    const r = await c.callTool({ name: 'status', arguments: {} });
    expect(r.isError).toBeFalsy();
    const text = (r.content as any)[0].text as string;
    expect(text).toMatch(new RegExp(`^lakard ${LAKAR_VERSION.replaceAll('.', '\\.')} \\(schema ${SCHEMA_VERSION}, .*\\) · mcp ${LAKAR_VERSION.replaceAll('.', '\\.')}: matches`));
    expect(text).toMatch(/\npool: 2 pages · \d ready/);
    expect(text).toMatch(/\nfont: 8 families, missing: -/);
    testLog(`[mcp] status:\n${text}`);
  }, 60_000);
});

