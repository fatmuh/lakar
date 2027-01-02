# @lakar/skills

Reads Lakar's skills: Markdown files `skills/<name>.md` for the `read_skill` tool. The skill text is written separately, in
English; `api.md` is generated from `@lakar/exec`.

- **Core:** `core` (fast workflow, prelude, principles, summary + `process:` block, archetypes, tokens in brief, structure).
- **Process:** `design-process` (cheap orientation, brief before changes, small steps, exact values, six-lens review, fix in
  place); read once per session before the first design work, outside the per-screen load.
- **Screen types:** `landing`, `mobile`, `webapp` (each with a tested example).
- **Domains (story 2.16):** `layout`, `typography`, `color`, `accessibility`, `ui` (with a tested example), `interface`,
  `writing`, `review`. They replace `polish` (removed; `read_skill('polish')` → NOT_FOUND with a message naming the new skills).
- **References:** `icons`, `api`.
- **Selection flow:** `selection` (work from the nodes the user selected in the viewer: responsive variants, consistency
  check); read only when the request refers to a selection, outside the per-screen load.
- **Optional** (`OPTIONAL_SKILLS`, outside the per-screen load): `break-ui` (fill a board copy with worst-case data, report what
  breaks), `variants` (N variations in different directions), `export-code` (design → code/tokens), all rules only, and
  `motion` (animation, hover, scroll and pointer effects, copying motion from a site; with tested recipes).

Loading rules (MCP instructions + `read_skill` description): `design-process` once per session + core + 8 domains + 1 screen
type, read in parallel in one turn; the total per screen type (without `design-process`) ≤ 9,600 tokens (iteration 6; 11,500
before; over the limit → tighten the text, don't raise it). Each rule is taught in exactly one skill; numbers that `check`
reports with their fix are not repeated in the skills.

Layer names in the skills are English (`Section /`, `Extra /`, `KPI / Value`). Boards made with the older Indonesian names
(`Seksi /`, `Ekstra /`, `KPI / Nilai`) are still recognized by `check`.

- **Related decisions:** AD-11 (`read_skill`), AD-12 (api.md from code).
- **Dependency direction:** depends on no other `@lakar/*` package.

## Main exports

- `SKILL_NAMES`, `PROCESS_SKILLS`, `DOMAIN_SKILLS`, `SCREEN_SKILLS`, `OPTIONAL_SKILLS`, `RETIRED_SKILLS`, `SKILLS_DIR`, `listSkills`, `readSkill`, `splitCode`,
  `estimateTokens`.

## Constraints

- `skills/*.md` is frozen during a bench round (hashes are recorded in the round's `frozen.json`); every ```js block is tested
  against a real daemon (`packages/daemon/src/skills-examples.test.ts`).
- Token limits per skill and the total load per screen type are guarded by `tests/skills.test.ts`.

## Attribution

The skills are written in our own words from Lakar's DESIGN.md and public principles; attribution lives only in this README, not
in the text agents read.

- `design-process.md`: written from scratch for Lakar's tools and tool names, from common process patterns found in research; not
  a paraphrase or copy of another product's guide.
- `layout.md`, `typography.md`, `color.md`, `ui.md`, `interface.md`, `review.md` (spacing discipline, components, typography,
  color, self-critique; formerly `polish.md`): paraphrased (no copied text) from the principles of these public UI skills:
  - [pbakaus/impeccable](https://github.com/pbakaus/impeccable) (layout, polish, typeset, colorize, bolder, quieter,
    distill, craft-floor, detector): Apache License 2.0; see LICENSE and NOTICE.md in the source repository.
  - [Leonxlnx/taste-skill](https://github.com/Leonxlnx/taste-skill): MIT License, © 2026 Leonxlnx.
  - [raphaelsalaja/skills](https://github.com/raphaelsalaja/skills) (alignment, color, defaults): MIT License, © 2026 Raphael Salaja.
  - [zeke/swiss-design](https://github.com/zeke/swiss-design): MIT License.
- `accessibility.md`: [WCAG 2.2](https://www.w3.org/TR/WCAG22/) (W3C) thresholds (text contrast 1.4.3 as a reference, `check`
  reports the numbers; non-text contrast 1.4.11, target size 2.5.5 for 44 px, use of color 1.4.1), restated in our own words
  together with the contrast thresholds in DESIGN.md.
- `writing.md`: slop copy signs and punctuation from the ui-skills principles above; banned phrases = DESIGN.md.
- `break-ui.md`, `variants.md`, the cohesion lines of `ui.md`, the table format and the "Whole" question of `review.md`: adapted
  from [emilkowalski/skills](https://github.com/emilkowalski/skills) (MIT License, © 2026 Emil Kowalski), commit `64eb3de`; license
  text and details in [NOTICE.md](NOTICE.md). Those two optional skills carry one attribution line because all of their content
  is derived; the required skills do not (token budget).

From other sources in the ui-skills registry without a stated license, only general principles were used, no text.

## Tests

```bash
/opt/node-26/bin/pnpm build
/opt/node-26/bin/pnpm exec vitest run packages/skills
```

All repo tests: `/opt/node-26/bin/pnpm test` (from the root).
