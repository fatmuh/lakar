# @lakar/ports

Interface contracts (hexagonal) between the core and its adapters: types only, no implementation.

- **Related ADs:** AD-6 (`RenderPort`: measure + screenshot a resolved board), AD-8 (`BoardMeasure` for check),
  AD-9 (`IconCatalogPort`), AD-18 (`RenderStatus` of the render pool).
- **Dependency direction:** does not depend on any other `@lakar/*` package. The document type is passed as a
  generic parameter by the caller.

## Main exports

- `RenderPort<Doc>`, `MeasureOptions` (`allowGlyphs`), `ScreenshotOptions`, `RenderStatus`.
- `BoardMeasure`, `NodeBounds`, `TextMeasure`.
- `IconCatalogPort<Lib, Glyph>`, `IconCatalogMatch`.

## Limits

- IO_FORBIDDEN package: no Node APIs.
- Contracts only; a change here touches every adapter (daemon, render, icons).

## Tests

```bash
/opt/node-26/bin/pnpm build
/opt/node-26/bin/pnpm exec vitest run packages/ports
```

All tests in the repo: `/opt/node-26/bin/pnpm test` (from the root).
