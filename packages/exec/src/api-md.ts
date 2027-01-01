// The `api.md` skill (AD-12) is generated from the `API`, `API_GLOBALS`, and `API_REFERENCE` tables in api.ts. Pure, no IO.
// Regenerate the file: `node scripts/gen-skill-api.mjs` after `pnpm build`.
import { API, API_GLOBALS, API_REFERENCE } from './api.js';

/** Content of `packages/skills/skills/api.md`. Every example is a standalone ```js block for an empty document. */
export function renderApiMarkdown(): string {
  const out: string[] = [
    '# execute snippet API',
    '',
    'Full reference of the global functions in the `execute` snippet (synchronous QuickJS sandbox). Generated from the Lakar source; every example runs on its own on an empty document. Read it only when the `execute` tool description and the `core` skill are not enough.',
    '',
    '## Functions',
  ];
  for (const [name, f] of Object.entries(API)) {
    out.push('', `### ${name}`, '', `\`${f.signature}\``, '', f.doc, '', `- Returns: ${f.returns}`, `- Errors: ${f.errors.join(', ')}`, '', '```js', f.example, '```');
  }
  out.push('', '## Other globals', '');
  for (const g of Object.values(API_GLOBALS)) out.push(`- \`${g.signature}\`: ${g.doc}`);
  for (const s of API_REFERENCE) {
    out.push('', `## ${s.title}`, '', ...s.items.map((i) => `- ${i}`));
    if (s.example !== undefined) out.push('', '```js', s.example, '```');
  }
  return `${out.join('\n')}\n`;
}
