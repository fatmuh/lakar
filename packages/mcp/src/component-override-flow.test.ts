// End-to-end MCP integration (spec-override-engine phase 1): execute builds a variant set, writes overrides,
// swaps variants (carry by name path), then resetOverride scope owner through the new optional argument.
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

describe.skipIf(!browserInstalled)('MCP execute: variant carry and override reset scopes', () => {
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

  it('overrides carry over to the target variant master and scope owner clears the whole map', async () => {
    const agent = new Client({ name: 'override-agent', version: '0' });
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
  update(m, {variantOf:{set:'button-e2e', props:{tone:toneValue}}});
  return {m, title};
};
const solid = make('Button solid', 'solid');
const ghost = make('Button ghost', 'ghost');
const i = add(b, {type:'instance', name:'Button', componentId:solid.m});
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
      const r = await agent.callTool({ name: 'execute', arguments: { code, description: 'variant carry and owner reset' } });
      expect(r.isError, text(r)).toBeFalsy();
      const out = JSON.parse(text(r).split('\n')[0]!);
      expect(out.value.afterReset).toBeNull();
      expect(out.value.carried).toEqual(out.value.expected);
    } finally {
      await agent.close();
    }
  }, 90_000);
});


describe.skipIf(!browserInstalled)('MCP breakpoint tools end-to-end', () => {
  let d: RunningDaemon;
  let dataDir: string;

  beforeAll(async () => {
    dataDir = await mkdtemp(join(tmpdir(), 'lakar-breakpoint-flow-'));
    d = await startDaemon({ ...baseConfig, port: 0, dataDir, browsersPath });
    await d.warmed;
  }, 60_000);

  afterAll(async () => {
    await d?.close();
    if (dataDir) await rm(dataDir, { recursive: true, force: true });
  });

  it('create_breakpoint, set_breakpoint_overrides, and list_breakpoints work on a real document', async () => {
    const agent = new Client({ name: 'breakpoint-agent', version: '0' });
    try {
      const [ct, st] = InMemoryTransport.createLinkedPair();
      await createLakarMcpServer(d.url).connect(st);
      await agent.connect(ct);
      expect((await agent.callTool({ name: 'open_doc', arguments: { slug: 'breakpoint-flow' } })).isError).toBeFalsy();
      const setup = await agent.callTool({
        name: 'execute',
        arguments: {
          description: 'base for the breakpoint flow',
          code: `const b=add(null,{type:'board',name:'Home',x:0,y:0,width:1440,height:800,screen:'landing'});
const h=add(b,{type:'frame',name:'Hero',width:'fill',layout:'column',gap:24,padding:32});
const t=add(h,{type:'text',name:'Title',content:'Responsive',size:48});
({board:b,title:t});`,
        },
      });
      expect(setup.isError, text(setup)).toBeFalsy();
      const first = JSON.parse(text(setup).split('\n')[0]!);
      const baseId = first.created.find((x: any) => x.name === 'Home').id;
      const titleId = first.created.find((x: any) => x.name === 'Title').id;

      const made = await agent.callTool({ name: 'create_breakpoint', arguments: { baseId, width: 390, height: 844 } });
      expect(made.isError, text(made)).toBeFalsy();
      const madeOut = JSON.parse(text(made).split('\n')[0]!);
      const bp = madeOut.created.find((x: any) => x.name === 'Home · 390px').id;

      const patched = await agent.callTool({ name: 'set_breakpoint_overrides', arguments: { boardId: bp, overrides: { [titleId]: { size: 28 } } } });
      expect(patched.isError, text(patched)).toBeFalsy();
      const verify = await agent.callTool({
        name: 'execute',
        arguments: { description: 'verifikasi override breakpoint', code: `({mobile:get('${bp}/${titleId}').size, base:get('${titleId}').size})` },
      });
      expect(verify.isError, text(verify)).toBeFalsy();
      expect(JSON.parse(text(verify).split('\n')[0]!).value).toEqual({ mobile: 28, base: 48 });

      const listed = await agent.callTool({ name: 'list_breakpoints', arguments: {} });
      expect(listed.isError, text(listed)).toBeFalsy();
      const data = JSON.parse(text(listed));
      expect(data.breakpoints).toEqual([expect.objectContaining({ id: bp, baseId, baseName: 'Home', width: 390, overrideCount: 1, inheritedOverrideCount: 0 })]);
    } finally {
      await agent.close();
    }
  }, 90_000);
});
