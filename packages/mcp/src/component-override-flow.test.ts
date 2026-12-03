// Integrasi MCP end-to-end (spec-override-engine fase 1): execute membuat variant set, menulis override,
// menukar variant (carry by name-path), lalu resetOverride scope owner lewat argumen opsional baru.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { createLakarMcpServer } from './index.js';
import { loadConfig, startDaemon, type RunningDaemon } from '../../daemon/src/index.ts';
import { chromiumInstalled } from '../../../tests/support/browser.ts';

const baseConfig = { ...loadConfig({}), unsplashKeyFile: '/nonexistent/lakar-test/unsplash-access-key', pexelsKeyFile: '/nonexistent/lakar-test/pexels-api-key' };
const browsersPath = process.env.LAKAR_BROWSERS_PATH || baseConfig.browsersPath;
const browserInstalled = chromiumInstalled(browsersPath);
const text = (r: any) => (r.content as { type: string; text: string }[]).find((c) => c.type === 'text')!.text;

describe.skipIf(!browserInstalled)('MCP execute: variant carry dan reset override scopes', () => {
  let d: RunningDaemon;
  let dataDir: string;

  beforeAll(async () => {
    dataDir = await mkdtemp(join(tmpdir(), 'lakar-override-flow-'));
    d = await startDaemon({ ...baseConfig, port: 0, dataDir, browsersPath });
    await d.warmed;
  }, 60_000);

  afterAll(async () => {
    await d?.close();
    if (dataDir) await rm(dataDir, { recursive: true, force: true });
  });

  it('override ikut ke master variant target dan scope owner membersihkan seluruh peta', async () => {
    const agent = new Client({ name: 'agen-override', version: '0' });
    try {
      const [ct, st] = InMemoryTransport.createLinkedPair();
      await createLakarMcpServer(d.url).connect(st);
      await agent.connect(ct);
      expect((await agent.callTool({ name: 'open_doc', arguments: { slug: 'override-carry' } })).isError).toBeFalsy();
      const code = `
const b = add(null, {type:'board', name:'Overrides', x:0, y:0, width:390, height:844, screen:'mobile'});
const tone = {name:'tone', type:'enum', options:['solid','ghost'], default:'solid', binds:[]};
const make = (name, toneValue) => {
  const m = add(b, {type:'frame', name, layout:'column', fills:[{type:'solid', color:'#FFFFFF'}]});
  const title = add(m, {type:'text', name:'Label', content:name, size:14});
  setComponent(m, {props:[tone], slots:[]});
  update(m, {variantOf:{set:'tombol-e2e', props:{tone:toneValue}}});
  return {m, title};
};
const solid = make('Tombol solid', 'solid');
const ghost = make('Tombol ghost', 'ghost');
const i = add(b, {type:'instance', name:'Tombol', componentId:solid.m});
const fills = [{type:'solid', color:'#FEF3C7'}];
update(i, {fills});
update(i + '/' + solid.title, {content:'Carry'});
update(i, {variant:{tone:'ghost'}});
const carried = get(i).overrides;
const expected = {};
expected[solid.m] = {fills};
expected[ghost.title] = {content:'Carry'};
resetOverride(i, undefined, 'owner');
({carried, expected, afterReset:get(i).overrides ?? null});`;
      const r = await agent.callTool({ name: 'execute', arguments: { code, description: 'variant carry dan reset owner' } });
      expect(r.isError, text(r)).toBeFalsy();
      const out = JSON.parse(text(r).split('\n')[0]!);
      expect(out.value.afterReset).toBeNull();
      expect(out.value.carried).toEqual(out.value.expected);
    } finally {
      await agent.close();
    }
  }, 90_000);
});
