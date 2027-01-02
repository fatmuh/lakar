// Every ```js block in the skills runs against a real daemon (render + Chromium check): it must succeed with
// check 0 errors / 0 gates / 0 warnings. One document + session per file (sequential blocks, `keep` carries over);
// built-in sandbox prelude helpers (spec-skeleton-live-build), so blocks run as is; each api.md block in a new empty document.
// selection.md: a document with the selection fixture (tests/support/selection-fixture.ts) and the line `const SEL = [...]`
// replaced with fixture board ids; `// baca saja` (read-only) blocks must succeed without mutating ops (no check, rev unchanged).
// LAKAR_SKILL_PNG_DIR=<dir> → a PNG of every example board is written there for visual inspection.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SKILL_NAMES, SKILLS_DIR, splitCode, type SkillName } from '@lakar/skills';
import { CreateBoardInput, createBoardCode } from '../../mcp/src/create-board.ts';
import { PhotoService, SafeNet, loadConfig, startDaemon, type RunningDaemon } from './index.js';
import { chromiumInstalled } from '../../../tests/support/browser.ts';
import { postJson } from '../../../tests/support/http.ts';
import { startFakeProviders, type FakeProviders } from '../../../tests/support/photos.ts';
import { READ_ONLY_MARK, SELECTION_FIXTURE, withSelection } from '../../../tests/support/selection-fixture.ts';

// The test never uses a real Unsplash key: the default key file is redirected to a path that does not exist.
const baseConfig = { ...loadConfig({}), unsplashKeyFile: '/nonexistent/lakar-test/unsplash-access-key' };
const browsersPath = process.env.LAKAR_BROWSERS_PATH || baseConfig.browsersPath;
const browserInstalled = chromiumInstalled(browsersPath);
if (!browserInstalled) {
  console.warn(`[@lakar/daemon] SKIP Chromium tests: chromium-headless-shell is not installed in ${browsersPath}. Run: bash scripts/install-browser.sh`);
}

const PNG_DIR = process.env.LAKAR_SKILL_PNG_DIR;
const PRELUDE_MARK = '// prelude';

type Body = { ok: boolean; data?: any; error?: { code: string; message: string; hint: string; editId?: string } };

let d: RunningDaemon;
let dataDir: string;
/** `photo('<ref>')` examples in skills are imported from a local fake provider (test without network). */
let fake: FakeProviders;

const call = async (path: string, body: unknown, session?: string): Promise<Body> => (await postJson(d.url, path, body, session)).body;

/** New session with empty document `slug` active. */
async function freshDoc(slug: string): Promise<string> {
  const sid = (await call('/sessions', {})).data.sessionId as string;
  const o = await call('/docs/open', { slug }, sid);
  if (!o.ok || !o.data.created) throw new Error(`open_doc ${slug}: ${JSON.stringify(o)}`);
  return sid;
}

/** Tested example block; a `create_board({json})` tool call (text fence) runs as the snippet that tool builds. */
const CREATE_BOARD = /^create_board\((\{[^]*\})\)$/;
const jsBlocks = async (name: SkillName) =>
  splitCode(await readFile(join(SKILLS_DIR, `${name}.md`), 'utf8')).blocks.flatMap((b) => {
    if (b.lang === 'js') return [b.code];
    const call = CREATE_BOARD.exec(b.code);
    return call ? [createBoardCode(CreateBoardInput.parse(JSON.parse(call[1]!)))] : [];
  });

/** Run one block; return a list of problems (empty = pass). */
async function runBlock(label: string, code: string, sid: string): Promise<string[]> {
  const isPrelude = code.startsWith(PRELUDE_MARK);
  const r = await call('/execute', { code, description: 'test a lakar skill example' }, sid);
  if (!r.ok) return [`${label}: ${r.error!.code} ${r.error!.message} (${r.error!.hint})`];
  const check = r.data.check as { summary: { error: number; warning: number; gate: number }; findings: { level: string; rule: string; nodeName: string; detail: string }[] } | undefined;
  // Prelude blocks only set the palette: success without mutating ops (no check). Other blocks must be checked.
  if (isPrelude) return check ? [`${label}: a prelude block must not mutate the document`] : [];
  if (code.startsWith(READ_ONLY_MARK)) return check ? [`${label}: a read-only block must not mutate the document`] : [];
  if (!check) return [`${label}: no check (block without mutating ops)`];
  const file = label.split(' ')[0]!;
  const pending = PENDING_2_10[file] ?? FIXTURE_FINDINGS[file] ?? [];
  const findings = check.findings.filter((f) => !pending.some((p) => f.rule === p.rule && p.node.test(f.nodeName) && f.detail.startsWith(p.detail)));
  if (findings.length === check.findings.length) {
    const { error, warning, gate } = check.summary;
    if (error || warning || gate) return [`${label}: check ${error} error / ${gate} gate / ${warning} warning: ${findings.map((f) => `${f.rule} ${f.nodeName}: ${f.detail}`).join('; ')}`];
    return [];
  }
  return findings.length ? [`${label}: check: ${findings.map((f) => `${f.level} ${f.rule} ${f.nodeName}: ${f.detail}`).join('; ')}`] : [];
}

/**
 * G1 rule warnings triggered by skill examples that wait for story 2.10: rule + known node name + start of detail per
 * skill file. Other findings (including similar patterns on other nodes) still fail. Story 2.16 cleaned up the landing, mobile,
 * webapp, and icons entries; api.md remains (generated from `@lakar/exec`): LC-08 `Title` without lineHeight and the text scrim over a mesh.
 */
const PENDING_2_10: Record<string, { rule: string; node: RegExp; detail: string }[]> = {
  'api.md': [
    { rule: 'LC-08', node: /^Title$/, detail: '32/39 (token 32/40)' },
    { rule: 'LC-08', node: /^Title$/, detail: '40/49 (token 40/48)' },
    { rule: 'LC-08', node: /^Title$/, detail: '16/20 (token 16/24)' },
    { rule: 'LC-04', node: /^Title$/, detail: 'scrim: text over an effect without a scrim (solid fill ≥ 0.5) "A quiet night' },
  ],
};

/**
 * Findings the fixture carries on purpose (not from skill examples): the second card of the selection fixture has `gap` 10 (off scale,
 * material for the consistency check) → LC-07 is copied into the variant. Other findings still fail.
 */
const FIXTURE_FINDINGS: Record<string, { rule: string; node: RegExp; detail: string }[]> = {
  'selection.md': [{ rule: 'LC-07', node: /^Kartu \/ Profil rasa$/, detail: 'gap 10' }],
};

/** Skills without tested examples (process, domain, and optional skills that only hold rules); other skills except api need ≥ 1 js block. */
const NO_EXAMPLES: readonly SkillName[] = ['design-process', 'layout', 'typography', 'color', 'accessibility', 'interface', 'writing', 'review', 'break-ui', 'variants', 'export-code'];

describe('PENDING_2_10', () => {
  it('only api.md entries (other skill examples have no exceptions)', () => {
    expect(Object.keys(PENDING_2_10)).toEqual(['api.md']);
  });
});

async function savePngs(slug: string, sid: string): Promise<void> {
  if (!PNG_DIR) return;
  await mkdir(PNG_DIR, { recursive: true });
  const boards = (await call('/boards', {}, sid)).data.boards as { id: string }[];
  for (const b of boards) {
    const s = await call('/screenshot', { boardId: b.id }, sid);
    if (s.ok) await writeFile(join(PNG_DIR, `${slug}-${b.id}.png`), Buffer.from(s.data.png as string, 'base64'));
  }
}

describe.skipIf(!browserInstalled)('skill examples run against a real daemon', () => {

  beforeAll(async () => {
    dataDir = await mkdtemp(join(tmpdir(), 'lakar-skills-examples-'));
    fake = await startFakeProviders();
    const keyFile = join(dataDir, 'pexels-api-key');
    await writeFile(keyFile, 'TESTKEYskillexamples000\n');
    await chmod(keyFile, 0o600);
    // Fake Unsplash key (`photo('unsplash:…')` examples in api.md/skills use the local fake provider, no network).
    const unsplashKeyFile = join(dataDir, 'unsplash-access-key');
    await writeFile(unsplashKeyFile, 'TESTKEYunsplash000000000\n');
    await chmod(unsplashKeyFile, 0o600);
    const photos = new PhotoService({ dataDir, keyFile, unsplashKeyFile, net: new SafeNet(fake.netOptions()) });
    d = await startDaemon({ ...baseConfig, port: 0, dataDir, browsersPath, pexelsKeyFile: keyFile, unsplashKeyFile }, { photos });
    await d.warmed;
    const preludes = (await jsBlocks('core')).filter((c) => c.startsWith(PRELUDE_MARK));
    expect(preludes).toHaveLength(1);
  }, 60_000);

  afterAll(async () => {
    await d?.close();
    await fake?.close();
    if (dataDir) await rm(dataDir, { recursive: true, force: true });
  });

  it.each(SKILL_NAMES)(
    '%s.md: every js block succeeds with 0 errors / 0 gates / 0 warnings (PENDING only api.md)',
    async (name) => {
      const blocks = await jsBlocks(name);
      if (NO_EXAMPLES.includes(name)) {
        expect(blocks, `${name}.md: domain skill without tested examples`).toEqual([]);
        return;
      }
      if (name !== 'api') expect(blocks.length, `${name}.md without js blocks`).toBeGreaterThan(0);
      if (name === 'api') expect(blocks.length).toBeGreaterThanOrEqual(12);
      const problems: string[] = [];
      let sid = name === 'api' ? '' : await freshDoc(`skill-${name}`);
      // selection.md works on the user's selection: fixture boards are selected (ids replace the `const SEL` line).
      let sel: string[] | undefined;
      if (name === 'selection') {
        const f = await call('/execute', { code: SELECTION_FIXTURE, description: 'user selection fixture' }, sid);
        expect(f.ok, JSON.stringify(f.error)).toBe(true);
        // The only fixture finding: the deliberate gap 10 (FIXTURE_FINDINGS).
        expect(f.data.check.summary, JSON.stringify(f.data.check.findings)).toMatchObject({ error: 0, warning: 1, gate: 0 });
        expect(f.data.check.findings.map((x: { rule: string; nodeName: string; detail: string }) => `${x.rule} ${x.nodeName}: ${x.detail}`)).toEqual(['LC-07 Kartu / Profil rasa: gap 10']);
        sel = [f.data.value.board as string];
      }
      for (const [i, code] of blocks.entries()) {
        const label = `${name}.md blok ${i + 1}`;
        if (name === 'api') {
          sid = await freshDoc(`skill-api-${i + 1}`);
          problems.push(...(await runBlock(label, code, sid)));
          await savePngs(`skill-api-${i + 1}`, sid);
        } else problems.push(...(await runBlock(label, sel ? withSelection(code, sel) : code, sid)));
      }
      if (name !== 'api') await savePngs(`skill-${name}`, sid);
      expect(problems).toEqual([]);
    },
    120_000,
  );
});
