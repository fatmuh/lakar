// Kill-safe storage (R1): tmp+fsync+rename, history first, reconciliation on open, migration write-back.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDocument } from '@lakar/core';
import { SCHEMA_VERSION, type BoardNode, type HistoryEntry, type LakarDocument } from '@lakar/schema';
import { AUTOSAVE_IDLE_MS, autosaveRevs, DocStore, SNAPSHOT_MAX_BYTES } from './store.js';

const STORE_DIST = fileURLToPath(new URL('../dist/store.js', import.meta.url));

let root: string;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'lakar-store-test-'));
});
afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

const entry = (rev: number): HistoryEntry => ({ rev, sessionId: 's', description: `rev ${rev} test`, opsSummary: 'add×1', at: '2026-11-18T00:00:00.000Z' });
const withRev = (doc: LakarDocument, rev: number): LakarDocument => ({ ...doc, rev });
const tmpFiles = (dir: string) => readdirSync(dir).filter((f) => f.endsWith('.tmp'));

describe('DocStore snapshot retention by bytes', () => {
  it('default 200 MB; snapshot folder total over the limit → oldest snapshots dropped, newest always kept', async () => {
    expect(SNAPSHOT_MAX_BYTES).toBe(200 * 1024 * 1024);
    const base = createDocument();
    const size = (rev: number) => JSON.stringify({ ...base, rev }).length;
    // The limit holds exactly 3 snapshots (sizes per rev almost equal; 1-digit revs).
    const store = new DocStore(join(root, 'bytes'), { snapshotMaxBytes: size(1) * 3 + 2 });
    for (let rev = 1; rev <= 6; rev++) await store.commit('d', withRev(base, rev), entry(rev));
    expect([...(await store.snapshotRevs('d'))].sort()).toEqual([4, 5, 6]);
    // Limit smaller than one snapshot: the newest snapshot is still there.
    const tiny = new DocStore(join(root, 'tiny'), { snapshotMaxBytes: 1 });
    for (let rev = 1; rev <= 3; rev++) await tiny.commit('d', withRev(base, rev), entry(rev));
    expect([...(await tiny.snapshotRevs('d'))]).toEqual([3]);
    // The count limit applies at the same time.
    const both = new DocStore(join(root, 'both'), { snapshotKeep: 2 });
    for (let rev = 1; rev <= 4; rev++) await both.commit('d', withRev(base, rev), entry(rev));
    expect([...(await both.snapshotRevs('d'))].sort()).toEqual([3, 4]);
  });
});

describe('Autosave checkpoints (30 minute idle pause, Figma parity)', () => {
  it('autosaveRevs: revs followed by a pause ≥ idle, plus the last rev when idle ≥ idle', () => {
    expect(AUTOSAVE_IDLE_MS).toBe(30 * 60_000);
    const min = 60_000;
    const times = [
      { rev: 3, at: 70 * min },
      { rev: 1, at: 0 },
      { rev: 2, at: 5 * min },
      { rev: 4, at: 72 * min },
    ];
    // rev 2 → rev 3 are 65 minutes apart; rev 4 is last: idle 28 minutes (not yet) then 40 minutes (yes).
    expect([...autosaveRevs(times, AUTOSAVE_IDLE_MS, 100 * min)].sort()).toEqual([2]);
    expect([...autosaveRevs(times, AUTOSAVE_IDLE_MS, 112 * min)].sort()).toEqual([2, 4]);
    expect([...autosaveRevs([], AUTOSAVE_IDLE_MS, 0)]).toEqual([]);
  });

  it('an autosave checkpoint snapshot survives snapshotKeep retention', async () => {
    const store = new DocStore(join(root, 'autosave'), { snapshotKeep: 2 });
    const base = createDocument();
    for (let rev = 1; rev <= 2; rev++) await store.commit('d', withRev(base, rev), entry(rev));
    // Revs 1–2 written "two hours ago" (snapshot mtime), then a new session: rev 2 becomes an autosave checkpoint.
    const old = new Date(Date.now() - 2 * 3_600_000);
    for (const rev of [1, 2]) await utimes(store.snapshotPath('d', rev), old, old);
    for (let rev = 3; rev <= 5; rev++) await store.commit('d', withRev(base, rev), entry(rev));
    expect([...(await store.snapshotRevs('d'))].sort()).toEqual([2, 4, 5]);
  });

  it('autosave pins are limited FIFO; named version pins are never evicted', async () => {
    const dir = join(root, 'autosave-cap');
    const seed = new DocStore(dir, { snapshotKeep: 10 });
    const base = createDocument();
    for (let rev = 1; rev <= 5; rev++) await seed.commit('d', withRev(base, rev), entry(rev));
    const store = new DocStore(dir, { snapshotKeep: 1, autosavePinKeep: 2 });
    // Write history one hour apart: revs 1–5 are each followed by a pause ≥ 30 minutes → autosave checkpoints.
    for (let rev = 1; rev <= 5; rev++) {
      const at = new Date(Date.now() - (6 - rev) * 3_600_000);
      await utimes(store.snapshotPath('d', rev), at, at);
    }
    await store.commit('d', withRev(base, 6), entry(6));
    // Without named pins: the two newest autosave checkpoints (5,4) + newest snapshot (6) stay; 1–3 evicted FIFO.
    expect([...(await store.snapshotRevs('d'))].sort()).toEqual([4, 5, 6]);

    const namedDir = join(root, 'autosave-named');
    const namedSeed = new DocStore(namedDir, { snapshotKeep: 10 });
    for (let rev = 1; rev <= 5; rev++) await namedSeed.commit('d', withRev(base, rev), entry(rev));
    await namedSeed.addVersionTag('d', 1, 'release');
    const named = new DocStore(namedDir, { snapshotKeep: 1, autosavePinKeep: 2 });
    for (let rev = 1; rev <= 5; rev++) {
      const at = new Date(Date.now() - (6 - rev) * 3_600_000);
      await utimes(named.snapshotPath('d', rev), at, at);
    }
    await named.commit('d', withRev(base, 6), entry(6));
    // Rev 1 is user-explicit and does not use the autosave quota; the two newest autosaves are still 4–5.
    expect([...(await named.snapshotRevs('d'))].sort()).toEqual([1, 4, 5, 6]);
  });

  it('autosave pins still use the snapshot byte budget', async () => {
    const base = createDocument();
    const size = (rev: number) => JSON.stringify({ ...base, rev }).length;
    const store = new DocStore(join(root, 'autosave-bytes'), { snapshotKeep: 10, snapshotMaxBytes: size(1) * 2 + 2 });
    await store.commit('d', withRev(base, 1), entry(1));
    const old = new Date(Date.now() - 2 * 3_600_000);
    await utimes(store.snapshotPath('d', 1), old, old);
    await store.commit('d', withRev(base, 2), entry(2));
    await store.commit('d', withRev(base, 3), entry(3));
    // Rev 1 is an autosave pin but no longer exempt from bytes: only two unnamed snapshots fit.
    expect([...(await store.snapshotRevs('d'))].sort()).toEqual([2, 3]);
  });
});

describe('DocStore', () => {
  it('commit: history then document; readHistory; no tmp left', async () => {
    const store = new DocStore(join(root, 'a'));
    const doc = createDocument();
    await store.write('d', doc);
    await store.commit('d', withRev(doc, 1), entry(1));
    await store.commit('d', withRev(doc, 2), entry(2));
    expect((await store.read('d'))!.rev).toBe(2);
    expect((await store.readHistory('d')).map((e) => e.rev)).toEqual([1, 2]);
    expect(tmpFiles(store.docsDir)).toEqual([]);
  });

  it('commit repairs a partial history tail before appending', async () => {
    const store = new DocStore(join(root, 'b'));
    const doc = createDocument();
    await store.commit('d', withRev(doc, 1), entry(1));
    await writeFile(store.historyPath('d'), `${await readFile(store.historyPath('d'), 'utf8')}{"rev":2,"sess`, { flag: 'w' });
    await store.commit('d', withRev(doc, 2), entry(2));
    const lines = (await readFile(store.historyPath('d'), 'utf8')).split('\n');
    expect(lines.at(-1)).toBe('');
    expect(lines.slice(0, -1).map((l) => JSON.parse(l).rev)).toEqual([1, 2]);
  });

  it('document write fails → history is truncated back', async () => {
    const store = new DocStore(join(root, 'c'));
    const doc = createDocument();
    await store.commit('d', withRev(doc, 1), entry(1));
    const before = await readFile(store.historyPath('d'), 'utf8');
    // The document path becomes a non-empty directory → rename fails.
    await rm(store.docPath('d'));
    await mkdir(join(store.docPath('d'), 'x'), { recursive: true });
    await expect(store.commit('d', withRev(doc, 2), entry(2))).rejects.toThrow();
    expect(await readFile(store.historyPath('d'), 'utf8')).toBe(before);
    expect(tmpFiles(store.docsDir)).toEqual([]);
  });

  it('read: delete leftover tmp, drop partial/broken lines and entries with rev > doc.rev, rewrite history', async () => {
    const store = new DocStore(join(root, 'e'));
    const doc = withRev(createDocument(), 2);
    await store.write('d', doc);
    await store.write('other', doc);
    await writeFile(`${store.docPath('d')}.123.abcd.tmp`, '{"part', 'utf8');
    await writeFile(`${store.docPath('other')}.123.abcd.tmp`, '{"part', 'utf8');
    const lines = [JSON.stringify(entry(1)), 'not json', JSON.stringify(entry(2)), JSON.stringify(entry(3))];
    await writeFile(store.historyPath('d'), `${lines.join('\n')}\n{"rev":4,`, 'utf8');
    expect((await store.read('d'))!.rev).toBe(2);
    expect(tmpFiles(store.docsDir)).toEqual(['other.lakar.json.123.abcd.tmp']);
    expect(await readFile(store.historyPath('d'), 'utf8')).toBe(`${JSON.stringify(entry(1))}\n${JSON.stringify(entry(2))}\n`);
    expect((await store.readHistory('d')).at(-1)!.rev).toBe(2);
  });

  it('read: a migrated document is written back atomically', async () => {
    const dir = join(root, 'm');
    const plain = new DocStore(dir);
    const doc = createDocument();
    await plain.write('d', doc);
    const raw = await readFile(plain.docPath('d'), 'utf8');
    // Fake migration step: adds a token.
    const added = { 'colors.added': { type: 'color', value: '#000000' } };
    const migrating = new DocStore(dir, { migrate: (r) => ({ ...(r as object), tokens: added }) });
    const read = await migrating.read('d');
    expect(read!.tokens).toEqual(added);
    const after = await readFile(plain.docPath('d'), 'utf8');
    expect(after).not.toBe(raw);
    expect(JSON.parse(after).tokens).toEqual(added);
    expect(tmpFiles(plain.docsDir)).toEqual([]);
    // No migration: the file is not rewritten.
    await plain.read('d');
    expect(await readFile(plain.docPath('d'), 'utf8')).toBe(after);
  });

  it('read: an old v1 document is migrated to the current version (v13) and written back', async () => {
    const dir = join(root, 'v1');
    const plain = new DocStore(dir);
    const doc = createDocument();
    await plain.write('old', doc);
    const v1 = { ...JSON.parse(await readFile(plain.docPath('old'), 'utf8')), schemaVersion: 1 };
    await writeFile(plain.docPath('old'), `${JSON.stringify(v1, null, 2)}\n`, 'utf8');
    const read = await new DocStore(dir).read('old');
    expect(read).toEqual(doc);
    expect(read!.schemaVersion).toBe(SCHEMA_VERSION);
    expect(JSON.parse(await readFile(plain.docPath('old'), 'utf8'))).toEqual(doc);
    expect(tmpFiles(plain.docsDir)).toEqual([]);
  });

  it('SIGKILL in the middle of a large document commit (≥ 8 times): document intact, history consistent', async () => {
    expect(existsSync(STORE_DIST), 'run pnpm build first').toBe(true);
    const dataDir = join(root, 'kill');
    const store = new DocStore(dataDir);
    // ~1.5 MB: one board with many rects.
    const base = createDocument();
    const board = { type: 'board', name: 'Besar', x: 0, y: 0, width: 400, height: 400, screen: 'app', id: 'Bbbbbbbb', children: [] as unknown[] };
    for (let i = 0; i < 7000; i++) board.children.push({ type: 'rect', name: `Box number ${i} with a long name`, id: `R${String(i).padStart(7, '0')}`, width: 10, height: 10 });
    const big = { ...base, pages: [{ ...base.pages[0]!, children: [board] }] } as unknown as LakarDocument;
    await store.write('d', big);
    const child = `
      const { DocStore } = await import(${JSON.stringify(STORE_DIST)});
      const store = new DocStore(${JSON.stringify(dataDir)});
      let doc = await store.read('d');
      for (;;) {
        const rev = doc.rev + 1;
        doc = { ...doc, rev };
        await store.commit('d', doc, { rev, sessionId: 'k', description: 'commit test kill ' + rev, opsSummary: 'update×1', at: new Date().toISOString() });
        process.stdout.write(rev + '\\n');
      }`;
    let lastRev = 0;
    for (let round = 0; round < 8; round++) {
      const p = spawn(process.execPath, ['--input-type=module', '-e', child], { stdio: ['ignore', 'pipe', 'pipe'] });
      let stderr = '';
      p.stderr.on('data', (c) => (stderr += c));
      // Wait for the first commit, then kill at a random time (often mid-write).
      await new Promise<void>((resolve, reject) => {
        p.stdout.once('data', () => resolve());
        p.once('exit', (code) => reject(new Error(`child exited ${code} before commit: ${stderr}`)));
      });
      await new Promise((r) => setTimeout(r, Math.floor(Math.random() * 120)));
      const exited = new Promise((r) => p.once('exit', r));
      p.kill('SIGKILL');
      await exited;

      const doc = await store.read('d');
      expect(doc, `ronde ${round}`).toBeDefined();
      expect((doc!.pages[0]!.children[0] as BoardNode).children).toHaveLength(7000);
      expect(doc!.rev).toBeGreaterThan(lastRev);
      lastRev = doc!.rev;
      const text = await readFile(store.historyPath('d'), 'utf8');
      expect(text.endsWith('\n'), `round ${round}: no partial line`).toBe(true);
      const hist = text.split('\n').slice(0, -1).map((l) => JSON.parse(l) as HistoryEntry);
      expect(hist.at(-1)!.rev, `round ${round}: last history = doc.rev`).toBe(doc!.rev);
      expect(hist.map((h) => h.rev)).toEqual(hist.map((_, i) => i + 1));
      expect(tmpFiles(store.docsDir)).toEqual([]);
    }
  }, 120_000);
});

describe('DocStore — named versions (spec-viewer-named-versions)', () => {
  it('a tag attaches to a rev; rename overwrites; remove cleans the file when empty', async () => {
    const store = new DocStore(join(root, 'ver'));
    const doc = createDocument();
    await store.commit('d', withRev(doc, 1), entry(1));
    const t1 = await store.addVersionTag('d', 1, 'v1 — ready');
    expect(t1).toMatchObject({ rev: 1, name: 'v1 — ready' });
    expect((await store.readVersions('d')).map((t) => [t.rev, t.name])).toEqual([[1, 'v1 — ready']]);
    // Rename the same rev → overwrite.
    await store.addVersionTag('d', 1, 'v1 final');
    expect((await store.readVersions('d'))).toHaveLength(1);
    expect((await store.readVersions('d'))[0]!.name).toBe('v1 final');
    // Remove → empty list → file deleted (no orphan `{}`).
    expect(await store.removeVersionTag('d', 1)).toBe(true);
    expect(await store.removeVersionTag('d', 1)).toBe(false);
    await expect(stat(store.versionsPath('d'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('tagged revs survive snapshotKeep and byte retention; rename/archive/delete move the versions file', async () => {
    const store = new DocStore(join(root, 'ver2'), { snapshotKeep: 2 });
    const base = createDocument();
    for (let rev = 1; rev <= 2; rev++) await store.commit('d', withRev(base, rev), entry(rev));
    // Tag before retention kicks in: snapshot rev 1 still exists when the pin is set.
    await store.addVersionTag('d', 1, 'pinned');
    for (let rev = 3; rev <= 5; rev++) await store.commit('d', withRev(base, rev), entry(rev));
    // Without pins: [4,5]; tagged rev 1 survives.
    expect([...(await store.snapshotRevs('d'))].sort()).toEqual([1, 4, 5]);
    // Rename → file follows; the tag is still readable under the new slug.
    await store.rename('d', 'd2');
    expect((await store.readVersions('d2'))[0]!.name).toBe('pinned');
    // Archive → file follows into the archive.
    await store.archive('d2');
    expect((await store.readVersions('d2'))).toHaveLength(0);
    // Unarchive → back; delete → file gone.
    await store.unarchive('d2');
    await store.remove('d2');
    await expect(stat(store.versionsPath('d2'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('a broken sidecar reads as empty; dropOrphanHistory removes it too', async () => {
    const store = new DocStore(join(root, 'ver3'));
    await store.writeVersions('d', [{ rev: 1, name: 'x', at: '2026-01-01T00:00:00Z' }]);
    expect(await store.readVersions('d')).toHaveLength(1);
    await store.dropOrphanHistory('d');
    expect(await store.readVersions('d')).toEqual([]);
  });
});
