# @lakar/exec

`execute` snippet sandbox: synchronous QuickJS release build, without fs/network/import, with time and
memory limits, plus the snippet API surface (`add`, `update`, `find`, `place`, `iconSearch`, `keep`, …).

- **Related AD:** AD-7 (snippet, limits, `editId`), AD-12 (`api.md` is generated from the `API` table), AD-4
  (ops run in a core transaction).
- **Dependency direction:** `exec → core, ports` (schema imported directly; allowed through the transitive closure in `tests/dependency-direction.ts`).

## Main exports

- `runSnippet`, `DEFAULT_TIMEOUT_MS`, `DEFAULT_MEMORY_BYTES`, `MAX_OPS`.
- `API`, `API_GLOBALS`, `API_REFERENCE`, `SNIPPET_GLOBALS`, `renderApiMarkdown`.
- `HELPERS_JS`, `HELPER_GLOBALS`, `DEFAULT_C`, `DEFAULT_FONT`: the built-in skill core prelude helpers in every snippet (spec-skeleton-live-build), including `Skel`/`Build` for `[Skeleton] ` placeholders. The `Palette(c, font)` palette is written whole from the defaults and restored from `keep.C`/`keep.FONT` (the daemon removes it when `open_doc` switches documents); helpers call each other through internal names; redeclaring them in a snippet stays valid (AD-4).

## Constraints

- `packages/skills/skills/api.md` is generated from here: after changing the API table run
  `/opt/node-26/bin/pnpm build && /opt/node-26/bin/node scripts/gen-skill-api.mjs`; the test `tests/skills.test.ts`
  fails when api.md is stale.
- The MCP `execute` tool description must mention every API function (`tests/execute-description.test.ts`).

## Tests

```bash
/opt/node-26/bin/pnpm build
/opt/node-26/bin/pnpm exec vitest run packages/exec
```

All repo tests: `/opt/node-26/bin/pnpm test` (from the root).
