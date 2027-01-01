# @lakar/schema

The single source of truth for the shape of Lakar data: document schema v9 (zod, TS types are derived from it),
tokens, the error contract, check findings, and constants used by more than one package. No IO.

- **Related AD:** AD-2 (schema + JSON Schema generated from zod), AD-11 (`{ok, data|error}` shape, `ErrorCode` enum),
  AD-15/AD-16 (tokens, `resolveTokens`), model-dokumen spine AD-10 (`resolveDocument`), AD-17 (`SESSION_HEADER`), AD-9 (icon types, search limits).
- **Dependency direction:** depends on no other `@lakar/*` package; every other package may use it.

## Main exports

- Document: `LakarDocument`, `NodeInput`, `BoardNode`, `SCHEMA_VERSION`, `ID_PATTERN`, `SLUG_PATTERN`,
  `ASSET_ID_PATTERN`, `findBoard`, `zodToLakarError`, `jsonSchemas()`.
- Errors: `ErrorCode`, `LakarError`, `ApiResult`, `errorMessage`.
- Resolution (AD-10): `resolveDocument` is the only door from a stored document to a resolved one; render, check, daemon
  and core must use it (guarded by `tests/resolve-document.test.ts`).
- Vectors (AD-14): path properties `fillRule`, `strokeLinecap`, `strokeLinejoin`, `strokeDasharray` (px), `strokeMiterlimit`, and `svg` (`SvgAttrs`,
  allowlist `SVG_PRESENTATION_ATTRS` with value patterns `SVG_ATTR_PATTERNS`). The mapping to SVG and the export serializer `vectorToSvg` are in `@lakar/render`.
- Semantic tags (AD-1, v7): an optional `tag` on frames and text from the `HTML_TAGS` allowlist, only for code export (codegen writes it as the element name); the canvas render ignores it.
- Hug board height (v8, spec-board-hug-height): `BoardHeight` (number | `'hug'`), `isHugBoard`. A hug board's height = its flow content, measured at render time; not stored in the document.
- Flex wrap (v9, epic adopsi-open-pencil): `wrap?:boolean` on a frame — `true` = flex row/column children wrap to the next line (CSS `flex-wrap: wrap`); spacing between lines comes from `rowGap`/`columnGap`.
- Components (AD-12): `ComponentDef`, `InstanceNode`, `OVERRIDABLE_PROPS`, `componentIssues` (cycles, missing master, nested master,
  duplicate IDs), `expandInstances` (expansion stage; composite address `<instanceId>/<masterNodeId>…`), `instanceIssues` (stale references,
  read by check as LC-32), types `Expanded*`.
- Tokens: `resolveTokens` (token resolution stage, still exported for codegen), types `Resolved*` (from the expanded document).
- Findings: `Finding`, `summarizeFindings`, `findingLine`, `G0_RULES`.
- Glyph/emoji (LC-01a/LC-01b): `isEmojiGrapheme`, `graphemes`, `codePoints`, `cpLabel`, `LC01B_GLYPHS`.
- Version and connection: `LAKAR_VERSION`, `VERSION_HINT`, `SESSION_HEADER`, `DEFAULT_LAKARD_PORT`, `DEFAULT_LAKARD_URL`.
- Icons: `ICON_LIBS`, `ICON_NAME_PATTERN`, `ICON_SEARCH_DEFAULT_LIMIT`, `ICON_SEARCH_MAX_LIMIT`.

## Limits

- An IO_FORBIDDEN package (`tests/dependency-direction.ts`): no Node APIs or IO libraries.
- The `ErrorCode` enum and the AD-11 response shape are frozen; changing the enum is an architecture decision, not a refactor.
- `render` imports no values from here (only `import type`), so `findBoard` and the code point label (`codePointLabel`) have
  copies in render.

## Tests

```bash
/opt/node-26/bin/pnpm build
/opt/node-26/bin/pnpm exec vitest run packages/schema
```

All repo tests: `/opt/node-26/bin/pnpm test` (from the root).
