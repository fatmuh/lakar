// Write packages/skills/skills/api.md from @lakar/exec (AD-12). Run after `pnpm build`.
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { renderApiMarkdown } from '../packages/exec/dist/index.js';

const out = fileURLToPath(new URL('../packages/skills/skills/api.md', import.meta.url));
writeFileSync(out, renderApiMarkdown(), 'utf8');
console.log(`api.md written: ${out}`);
