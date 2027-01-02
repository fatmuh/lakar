// /execute response for ignoredStyles (spec-ignored-styles-feedback): commit and dryRun are both additive.
// Fake RenderPort; the focus is the HTTP surface, not visual check results.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildServer, loadConfig } from './index.js';

const PNG_1x1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const fakeRender = {
  screenshot: async () => new Uint8Array(PNG_1x1),
  measure: async (doc: any, boardId: string) => {
    const b = doc.pages.flatMap((p: any) => p.children).find((x: any) => x.id === boardId);
    return { width: b.width, height: b.height, nodes: [], texts: [] };
  },
} as never;

let root: string;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'lakar-exec-ignored-test-'));
});
afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('/execute ignoredStyles', () => {
  it('commit and dryRun return machine-readable entries + hint', async () => {
    const dataDir = await mkdtemp(join(root, 'data-'));
    const config = { ...loadConfig({}), port: 7466, dataDir, unsplashKeyFile: '/nonexistent/lakar-test/unsplash-access-key', pexelsKeyFile: '/nonexistent/lakar-test/pexels-api-key' };
    const { app } = buildServer({ config, render: fakeRender });
    try {
      const post = (url: string, payload: unknown, headers: Record<string, string> = {}) => app.inject({ method: 'POST', url, payload: payload as object, headers });
      const session = (await (await post('/sessions', {})).json().data).sessionId as string;
      const auth = { 'x-lakar-session': session };
      const opened = await post('/docs/open', { slug: 'exec-ignored' }, auth);
      expect(opened.statusCode, opened.body).toBe(200);

      const code = [
        "const b=add(null,{type:'board',name:'Home',x:0,y:0,width:390,height:844,screen:'mobile'})",
        "const f=add(b,{type:'frame',name:'Row',layout:'row',gap:8})",
        "const c=add(f,{type:'rect',name:'Box',width:20,height:20})",
        "update(c,{gridColumn:{span:2},width:30})",
      ].join(';');
      const committed = await post('/execute', { code, description: 'create a layout test card' }, auth);
      expect(committed.statusCode, committed.body).toBe(200);
      const data = committed.json().data;
      const child = data.created[2].id as string;
      expect(data.ignoredStyles).toEqual([
        expect.objectContaining({ nodeId: child, property: 'gridColumn', reason: 'parent-not-grid' }),
      ]);
      expect(data.ignoredStyles[0].hint).toContain('gridColumn ignored: parent layout is "row"');
      expect(data.ignoredStyles[0].hint).toContain('grid placement only applies');

      const dry = await post('/execute', { code: `update('${child}',{gridRow:{start:2}})`, description: 'pratinjau grid row', dryRun: true }, auth);
      expect(dry.statusCode, dry.body).toBe(200);
      expect(dry.json().data).toMatchObject({ dryRun: true, rev: data.rev });
      expect(dry.json().data.ignoredStyles).toEqual([expect.objectContaining({ nodeId: child, property: 'gridRow', reason: 'parent-not-grid' })]);

      const effective = await post('/execute', { code: `update('${child}',{width:40})`, description: 'change the effective width' }, auth);
      expect(effective.statusCode, effective.body).toBe(200);
      expect(effective.json().data.ignoredStyles).toBeUndefined();
    } finally {
      await app.close();
    }
  });
});
