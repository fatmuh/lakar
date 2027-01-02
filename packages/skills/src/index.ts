// Lakar skills (AD-11 `read_skill`): Markdown files `<name>.md` in `packages/skills/skills/` (outside dist).
// This package only reads them; the skill text is written separately. No other @lakar dependencies.
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PACKAGE = '@lakar/skills';

/** Known skill names (closed list): core, process once per session, screen types, eight design domains, references, selection flow, then optional skills. */
export const SKILL_NAMES = [
  'core',
  'design-process',
  'landing',
  'mobile',
  'webapp',
  'layout',
  'typography',
  'color',
  'accessibility',
  'ui',
  'interface',
  'writing',
  'review',
  'icons',
  'api',
  'selection',
  'break-ui',
  'variants',
  'export-code',
  'motion',
  'states',
] as const;
export type SkillName = (typeof SKILL_NAMES)[number];

/** Process skills, read once per session before the first design work (not part of the per-screen load). */
export const PROCESS_SKILLS = ['design-process'] as const satisfies readonly SkillName[];

/** Domain skills, read together with `core` and one screen type skill (story 2.16). */
export const DOMAIN_SKILLS = ['layout', 'typography', 'color', 'accessibility', 'ui', 'interface', 'writing', 'review'] as const satisfies readonly SkillName[];

/** Screen type skills. */
export const SCREEN_SKILLS = ['landing', 'mobile', 'webapp'] as const satisfies readonly SkillName[];

/** Optional skills outside the per-screen load: worst-case data, N variations in different directions (spec-design-skills-emil), design → code, motion, states that change on a click. */
export const OPTIONAL_SKILLS = ['break-ui', 'variants', 'export-code', 'motion', 'states'] as const satisfies readonly SkillName[];

/** Old skill names that no longer exist → replacement message (not an alias; `read_skill` still returns NOT_FOUND). */
export const RETIRED_SKILLS: Readonly<Record<string, string>> = {
  polish: `the polish skill was split into ${DOMAIN_SKILLS.join(', ')}`,
};

/** Skill file directory: `packages/skills/skills/` (the same from `src/` and `dist/`). */
export const SKILLS_DIR = fileURLToPath(new URL('../skills/', import.meta.url));

export const isSkillName = (name: string): name is SkillName => (SKILL_NAMES as readonly string[]).includes(name);

const skillPath = (name: SkillName, dir: string) => join(dir, `${name}.md`);

/** All skill names + whether their file exists. */
export function listSkills(dir: string = SKILLS_DIR): { name: SkillName; available: boolean }[] {
  return SKILL_NAMES.map((name) => ({ name, available: existsSync(skillPath(name, dir)) }));
}

/** Text of skill `name`, or undefined when the name is unknown or the file is missing. */
export async function readSkill(name: string, dir: string = SKILLS_DIR): Promise<string | undefined> {
  if (!isSkillName(name)) return undefined;
  return readFile(skillPath(name, dir), 'utf8').catch(() => undefined);
}

/**
 * Conservative token estimate for the skill size limits: `ceil(characters / 3.2)` (characters = UTF-16 units, ≥ code points).
 * Text + code tends to be 3.5–4 characters per token; 3.2 overestimates on purpose.
 */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 3.2);
}

/** One fenced code block in a skill's Markdown. */
export type FencedBlock = { lang: string; code: string };

/** Split a skill's Markdown into fenced blocks (```lang … ```) and prose (the rest, without fences). */
export function splitCode(md: string): { blocks: FencedBlock[]; prose: string } {
  const blocks: FencedBlock[] = [];
  const prose = md.replace(/^```([^\n]*)\n([\s\S]*?)^```[ \t]*$/gm, (_m, lang: string, code: string) => {
    blocks.push({ lang: lang.trim(), code: code.replace(/\n$/, '') });
    return '';
  });
  return { blocks, prose };
}
