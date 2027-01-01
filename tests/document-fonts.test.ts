// Document fonts (v26, spec-import-exact): core ops + undo and the font asset store.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type { DocOp, LakarDocument } from '../packages/schema/src/index.ts';
import { applyOps, createDocument, transact } from '../packages/core/src/index.ts';
import { readAsset, writeAsset, writeFontAsset } from '../packages/daemon/src/assets.ts';

const run = (doc: LakarDocument, ops: DocOp[]) => transact(doc, { sessionId: 's', description: 'ops' }, (tx) => applyOps(tx, ops));
const font = (sha: string) => ({ license: 'check' as const, source: 'example.com', faces: [{ assetId: sha.repeat(64), format: 'woff2' as const, weight: [200, 800] as [number, number], style: 'normal' as const }] });

it('setFonts: add, replace, remove, undo restores exactly; an invalid entry rejects the whole op', async () => {
  const one = (await run(createDocument(), [{ op: 'setFonts', fonts: { 'Site Sans': font('a'), Mono: font('b') } }])).doc;
  const two = await run(one, [{ op: 'setFonts', fonts: { 'Site Sans': font('c'), Mono: null } }]);
  expect(two.doc.fonts).toEqual({ 'Site Sans': font('c') });
  expect((await run(two.doc, two.inverse)).doc.fonts).toEqual(one.fonts);
  expect('fonts' in (await run(two.doc, [{ op: 'setFonts', fonts: { 'Site Sans': null } }])).doc).toBe(false);
  await expect(run(one, [{ op: 'setFonts', fonts: { New: font('d'), 'a"}': font('e') } }])).rejects.toMatchObject({ code: 'SCHEMA_INVALID' });
});

it('asset store: fonts are stored and read with their MIME type; images and fonts are not mixed up', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'lakar-font-'));
  try {
    const woff2 = Buffer.concat([Buffer.from('wOF2'), Buffer.alloc(40)]);
    const { sha, mime } = await writeFontAsset(dir, woff2);
    expect(mime).toBe('font/woff2');
    expect(await readAsset(dir, sha)).toEqual({ type: 'font/woff2', body: woff2 });
    await expect(writeAsset(dir, woff2)).rejects.toThrow();
    await expect(writeFontAsset(dir, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).rejects.toThrow();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
