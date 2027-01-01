// Tool create_board (spec-fast-first-paint): rencana seksi, lalu tool lewat MCP di mode file dan terhadap daemon nyata.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { loadConfig, startDaemon, type RunningDaemon } from '../../daemon/src/index.ts';
import { chromiumInstalled } from '../../../tests/support/browser.ts';
import { CreateBoardInput, planSections } from './create-board.js';
import { createLakarMcpServer } from './index.js';

const baseConfig = loadConfig({});
const browsersPath = process.env.LAKAR_BROWSERS_PATH || baseConfig.browsersPath;

describe('planSections', () => {
  const plan = (kind: 'landing' | 'app' | 'mobile', sections: unknown[]) => planSections(CreateBoardInput.parse({ kind, name: 'Uji / Layar', sections }));

  it('unique ASCII key from the part after "/"; a name without letters → s<n>', () => {
    expect(plan('landing', ['Kartu', 'Kartu', 'Seksi / Café favorit', '…', '3 langkah', '注文']).map((s) => s.key)).toEqual(['kartu', 'kartu2', 'cafeFavorit', 's4', 's3Langkah', 's6']);
  });

  it('zones: Sidebar only for app, bottom bar only for mobile; an explicit height wins', () => {
    expect(plan('app', ['Sidebar', 'Header', 'KPI', { name: 'Tabel', height: 400 }]).map((s) => [s.zone, s.height])).toEqual([['sidebar', 280], ['flow', 56], ['flow', 140], ['flow', 400]]);
    // A mobile status bar is added automatically when not named.
    expect(plan('mobile', ['Sidebar', 'Overlay / Tab bar']).map((s) => [s.key, s.zone])).toEqual([['statusBar', 'flow'], ['sidebar', 'flow'], ['tabBar', 'bottom']]);
    expect(plan('mobile', ['Status bar', 'Daftar']).map((s) => s.key)).toEqual(['statusBar', 'daftar']);
    expect(plan('landing', ['Tab bar']).map((s) => s.zone)).toEqual(['flow']);
  });

  it('invalid input is rejected', () => {
    for (const bad of [{ sections: [] }, { sections: [' '] }, { kind: 'tv' }, { background: 'red' }, { extra: 1 }]) {
      expect(CreateBoardInput.safeParse({ kind: 'app', name: 'A / B', sections: ['Isi'], ...bad }).success, JSON.stringify(bad)).toBe(false);
    }
  });
});

describe.skipIf(!chromiumInstalled(browsersPath))('create_board against a real daemon', () => {
  let d: RunningDaemon;
  let dataDir: string;
  const clients: Client[] = [];

  beforeAll(async () => {
    dataDir = await mkdtemp(join(tmpdir(), 'lakar-create-board-'));
    d = await startDaemon({ ...baseConfig, port: 0, dataDir, browsersPath });
    await d.warmed;
  }, 60_000);
  afterAll(async () => {
    await Promise.all(clients.map((c) => c.close()));
    await d?.close();
    await rm(dataDir, { recursive: true, force: true });
  });

  async function connect(): Promise<Client> {
    const [a, b] = InMemoryTransport.createLinkedPair();
    const c = new Client({ name: 'uji-create-board', version: '1' });
    await Promise.all([createLakarMcpServer(d.url).connect(a), c.connect(b)]);
    clients.push(c);
    return c;
  }
  const text = (r: any): string => r.content.map((x: any) => x.text).join('\n');
  const tool = async (c: Client, name: string, args: Record<string, unknown>) => {
    const r = await c.callTool({ name, arguments: args });
    expect(r.isError, text(r)).toBeFalsy();
    return text(r);
  };
  const board = async (c: Client, args: Record<string, unknown>) => JSON.parse((await tool(c, 'create_board', args)).split('\n')[0]!);
  const run = (c: Client, code: string) => tool(c, 'execute', { code, description: 'uji create board lakar' });
  const boards = async (c: Client) => JSON.parse(await tool(c, 'list_boards', {})).boards as any[];

  it('first call without open_doc: document created, skeleton + keep.s ready to fill, check clean', async () => {
    const c = await connect();
    const made = await board(c, { kind: 'landing', name: 'Biji / Beranda', sections: ['Navbar', 'Seksi / Hero', 'Footer'] });
    expect(made).toMatchObject({ reused: false, sections: [{ key: 'navbar' }, { key: 'hero' }, { key: 'footer' }] });
    expect((await boards(c)).find((b) => b.id === made.board)).toMatchObject({ name: '[WIP] Biji / Beranda · landing', width: 1440, heightMode: 'hug', height: 72 + 720 + 320, wip: true });
    const out = await run(c, `const n=Build(keep.s.hero,{padding:[96,80]}); T(n,'Judul','Halo dunia','h1'); n`);
    expect(out).toContain('0 error');
    expect(out).toContain(made.sections[1].id);
  }, 60_000);

  it('an empty board is reused; a board with content is untouched; a second board does not collide', async () => {
    const c = await connect();
    await tool(c, 'open_doc', { slug: 'pakai-ulang' });
    await run(c, `add(null,{type:'board',name:'Frame 1',x:0,y:0,width:800,height:600,screen:'app'})`);
    const a = (await boards(c))[0].id;
    const first = await board(c, { kind: 'app', name: 'Kasir / Ringkasan', sections: ['Sidebar', 'Header', 'KPI', 'Tabel'], background: '#0b0c0f' });
    expect(first).toMatchObject({ board: a, reused: true });
    const second = await board(c, { kind: 'mobile', name: 'Kasir / Beranda', sections: ['Status bar', 'Header', 'Daftar', 'Tab bar'] });
    expect(second.reused).toBe(false);
    const list = await boards(c);
    expect(list).toHaveLength(2);
    const [x, y] = [list.find((b) => b.id === a), list.find((b) => b.id === second.board)];
    expect(x).toMatchObject({ name: '[WIP] Kasir / Ringkasan · app', width: 1440, height: 900, screen: 'app' });
    // The mobile skeleton stretches until the first screen is full.
    expect(y.height).toBeGreaterThanOrEqual(844);
    expect(y.height).toBeLessThanOrEqual(848);
    expect(y.x >= x.x + x.width || x.x >= y.x + y.width || y.y >= x.y + x.height).toBe(true);
    expect(await tool(c, 'layout_check', {})).toContain('0 error');
  }, 60_000);

  it('mobile: content shorter than the estimate does not trigger LC-12 while skeletons remain', async () => {
    const c = await connect();
    await tool(c, 'open_doc', { slug: 'mobile-tumbuh' });
    await board(c, { kind: 'mobile', name: 'Uji / Beranda', sections: ['Daftar', 'Kartu'] });
    expect(await run(c, `const n=Build(keep.s.daftar,{gap:12}); T(n,'Judul','Daftar belanja','h4'); n`)).not.toContain('LC-12');
    expect(await run(c, `remove(keep.s.kartu); remove(keep.s.statusBar); 1`)).toContain('LC-12');
  }, 60_000);

  it.each([
    ['dashboard 1280', { kind: 'app', width: 1280, height: 800, sections: ['Sidebar', 'Header', 'KPI', 'Grafik', 'Tabel'] }, 1280, 800],
    ['long dashboard', { kind: 'app', height: 'hug', sections: ['Sidebar', 'Header', 'KPI', 'Grafik', 'Tabel', 'Aktivitas'] }, 1440, 'hug'],
    ['TV', { kind: 'app', width: 1920, height: 1080, sections: ['Header', 'KPI', 'Peta'] }, 1920, 1080],
    ['tablet tegak', { kind: 'app', width: 768, height: 1024, sections: ['Sidebar', 'Header', 'Pesanan', 'Pembayaran'] }, 768, 1024],
    ['tablet rebah', { kind: 'app', width: 1024, height: 768, sections: ['Header', 'Produk'] }, 1024, 768],
    ['jam', { kind: 'app', width: 198, height: 242, sections: ['Header', 'Ring', 'Aksi'] }, 198, 242],
    ['landing tablet', { kind: 'landing', width: 768, sections: ['Navbar', 'Hero', 'Footer'] }, 768, 'hug'],
    ['slide', { kind: 'landing', width: 1920, height: 1080, sections: ['Judul', 'Isi'] }, 1920, 1080],
    ['post', { kind: 'landing', width: 1080, height: 1350, sections: ['Hero', 'Fitur', 'Harga', 'CTA'] }, 1080, 1350],
    ['phone 412', { kind: 'mobile', width: 412, height: 915, sections: ['Header', 'Daftar', 'Tab bar'] }, 412, 915],
    ['phone 360', { kind: 'mobile', width: 360, height: 640, sections: ['Header', 'Daftar'] }, 360, 640],
  ] as const)('size: %s without check findings, skeletons inside the board', async (label, args, width, height) => {
    const c = await connect();
    await tool(c, 'open_doc', { slug: `ukuran-${label.toLowerCase().replaceAll(' ', '-')}` });
    const made = await board(c, { name: 'Uji / Layar', ...args });
    const b = (await boards(c)).find((x) => x.id === made.board);
    expect(b.width).toBe(width);
    if (args.kind === 'mobile') {
      expect(b.heightMode).toBe('hug');
      expect(b.height).toBeGreaterThanOrEqual(height as number);
    } else if (height === 'hug') expect(b.heightMode).toBe('hug');
    else expect(b.height).toBe(height);
    expect(await tool(c, 'layout_check', {})).toContain('0 error (0 gate), 0 warning');
    // Every skeleton is visible in full: measured bounds stay inside the board.
    for (const s of made.sections) {
      const info = JSON.parse(await tool(c, 'inspect', { id: s.id }));
      const [x, y, w, h] = (info.node ?? info).bounds as number[];
      expect(w! > 0 && h! > 0 && x! >= 0 && y! >= 0 && x! + w! <= b.width + 1 && y! + h! <= b.height + 1, `${label} ${s.key} ${[x, y, w, h]}`).toBe(true);
    }
  }, 60_000);

  it('invalid slug → the daemon error as is', async () => {
    const r = await (await connect()).callTool({ name: 'create_board', arguments: { kind: 'app', name: 'A / B', sections: ['Isi'], slug: 'Tidak Sah' } });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain('SCHEMA_INVALID');
  });
});
