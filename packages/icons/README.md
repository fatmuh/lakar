# @lakar/icons

The canonical icon catalog: lucide-static (UI icons) and simple-icons (brand logos), pinned to exact versions.
Canonical names + aliases, deterministic search, suggestions for ICON_UNKNOWN, and glyph data for rendering.

- **Related AD:** AD-9.
- **Dependency direction:** `icons → schema`. Implements `IconCatalogPort` structurally.

## Main exports

- `IconCatalog` (`load`, `search`, `canonical`, `glyph`, `versions`).
- `SEARCH_DEFAULT_LIMIT`/`SEARCH_MAX_LIMIT` (aliases of `ICON_SEARCH_*` from schema), `SUGGESTION_COUNT`, `editDistance`.

## Limits

- Reads the icon package data from `node_modules` (read-only IO).
- The search limit is the same in three places (the `icon_search` tool, the `iconSearch` snippet function, the catalog):
  one value in schema.

## Tests

```bash
/opt/node-26/bin/pnpm build
/opt/node-26/bin/pnpm exec vitest run packages/icons
```

All tests in the repo: `/opt/node-26/bin/pnpm test` (from the root).
