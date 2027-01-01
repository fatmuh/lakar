// Harness catalog contract (spec-agent-install-acp): the daemon table (`packages/daemon/src/harnesses.ts`) and the viewer
// catalog (`packages/viewer/src/harnesses.ts`) have the same ids, the viewer's Manual setup snippet is exactly the
// preview the daemon writes, and every harness has a logo + product page in the viewer bundle.
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Fastify from 'fastify';
import { afterAll, describe, expect, it } from 'vitest';
import { HARNESS_IDS, registerHarnessRoutes } from './harnesses.js';
// Pure viewer module without imports (safe to load from Node); only used by tests, not daemon code.
import { HARNESSES } from '../../viewer/src/harnesses.ts';

const LOGOS = fileURLToPath(new URL('../../viewer/src/assets/harness-logos/', import.meta.url));
const home = mkdtempSync(join(tmpdir(), 'lakar-harness-contract-'));
afterAll(() => rmSync(home, { recursive: true, force: true }));

describe('katalog harness daemon ↔ viewer', () => {
  it('same ids (viewer + other last)', () => {
    const viewerIds = HARNESSES.map((h) => h.id);
    expect(viewerIds[viewerIds.length - 1]).toBe('other');
    expect(new Set(viewerIds.slice(0, -1))).toEqual(new Set(HARNESS_IDS));
  });

  it('viewer Manual setup snippet = daemon preview for every harness', async () => {
    const entry = join(home, 'main.js');
    const app = Fastify();
    registerHarnessRoutes(app, {
      host: '127.0.0.1',
      port: 7466,
      mcpEntry: entry,
      nodePath: 'C:\\Program Files\\nodejs\\node.exe',
      // darwin: all 16 harnesses available (Claude Desktop is hidden on Linux).
      deps: { home: () => home, env: {}, platform: 'darwin', exists: (p) => p === entry, isDir: () => false, reveal: () => {} },
      log: () => {},
    });
    const rows = (await app.inject({ method: 'GET', url: '/viewer/connections/harnesses' })).json().data.harnesses as { id: string; preview: string | null }[];
    const mcp = { command: 'C:\\Program Files\\nodejs\\node.exe', args: [entry], env: { LAKAR_URL: 'http://127.0.0.1:7466' } };
    expect(rows.filter((r) => r.id !== 'other')).toHaveLength(16);
    for (const r of rows.filter((x) => x.id !== 'other')) {
      expect(HARNESSES.find((h) => h.id === r.id)!.snippet(mcp), r.id).toBe(r.preview);
    }
    await app.close();
  });

  it('every harness has a local logo (colour or dark+light variants) and an https product page', () => {
    const files = new Set(readdirSync(LOGOS));
    for (const id of HARNESS_IDS) {
      const single = files.has(`${id}.svg`) || files.has(`${id}.png`);
      const pair = files.has(`${id}-dark.svg`) && files.has(`${id}-light.svg`);
      expect(single || pair, id).toBe(true);
      expect(HARNESSES.find((h) => h.id === id)!.homepage, id).toMatch(/^https:\/\//);
    }
    expect(existsSync(join(LOGOS, 'other.svg'))).toBe(false); // other = the app's plug icon
  });
});
