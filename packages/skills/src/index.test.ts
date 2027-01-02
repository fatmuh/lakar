import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { DOMAIN_SKILLS, OPTIONAL_SKILLS, PACKAGE, PROCESS_SKILLS, RETIRED_SKILLS, SKILL_NAMES, SKILLS_DIR, estimateTokens, isSkillName, listSkills, readSkill, splitCode } from './index.js';

describe('@lakar/skills', () => {
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'lakar-skills-'));
    await writeFile(join(dir, 'core.md'), '# core\ntext', 'utf8');
    await writeFile(join(dir, 'other.md'), 'not a skill', 'utf8');
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  it('exports the package name and the closed list of names', () => {
    expect(PACKAGE).toBe('@lakar/skills');
    expect(SKILL_NAMES).toEqual(['core', 'design-process', 'landing', 'mobile', 'webapp', 'layout', 'typography', 'color', 'accessibility', 'ui', 'interface', 'writing', 'review', 'icons', 'api', 'selection', 'break-ui', 'variants', 'export-code', 'motion', 'states']);
    expect(OPTIONAL_SKILLS).toEqual(['break-ui', 'variants', 'export-code', 'motion', 'states']);
    expect(PROCESS_SKILLS).toEqual(['design-process']);
    expect(DOMAIN_SKILLS).toEqual(['layout', 'typography', 'color', 'accessibility', 'ui', 'interface', 'writing', 'review']);
    expect(isSkillName('core')).toBe(true);
    expect(isSkillName('other')).toBe(false);
    // Story 2.16: polish was split (not an alias).
    expect(isSkillName('polish')).toBe(false);
    expect(RETIRED_SKILLS.polish).toBe('the polish skill was split into layout, typography, color, accessibility, ui, interface, writing, review');
  });

  it('SKILLS_DIR = packages/skills/skills/ (outside dist)', () => {
    expect(SKILLS_DIR.endsWith(`${sep}packages${sep}skills${sep}skills${sep}`)).toBe(true);
  });

  it('listSkills: available only for files that exist', () => {
    expect(listSkills(dir)).toEqual(SKILL_NAMES.map((name) => ({ name, available: name === 'core' })));
    expect(listSkills(join(dir, 'missing')).every((s) => !s.available)).toBe(true);
  });

  it('readSkill: file text; unknown name / missing file / traversal → undefined', async () => {
    expect(await readSkill('core', dir)).toBe('# core\ntext');
    expect(await readSkill('landing', dir)).toBeUndefined();
    expect(await readSkill('other', dir)).toBeUndefined();
    expect(await readSkill('../core', dir)).toBeUndefined();
  });

  it('estimateTokens: ceil(string length / 3.2)', () => {
    expect(estimateTokens('')).toBe(0);
    expect(estimateTokens('abcd')).toBe(2);
    expect(estimateTokens('a'.repeat(32))).toBe(10);
    expect(estimateTokens('😀'.repeat(16))).toBe(10); // 32 UTF-16 units
  });

  it('splitCode: fenced blocks are separated from prose', () => {
    const md = '# Title\n\nprose\n\n```js\nadd(null, {})\n```\n\nagain\n\n```text\nnote\n```\n';
    const { blocks, prose } = splitCode(md);
    expect(blocks).toEqual([
      { lang: 'js', code: 'add(null, {})' },
      { lang: 'text', code: 'note' },
    ]);
    expect(prose).not.toContain('```');
    expect(prose).toContain('prose');
    expect(prose).toContain('again');
  });
});
