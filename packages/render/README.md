# @lakar/render

Pure render: resolved document → board DOM, then measurement (node bounds, text lines) in a Chromium page.

- **Related AD:** AD-5 (flow/absolute layout), AD-6 (render without Node APIs; render limits), AD-10 (local fonts).
- **Dependency direction:** `render → schema, ports`, but **only `import type`** from outside the package:
  `dist/*.js` is loaded as is as a module in a Chromium page (and later browser B), without a bundler.
  That is why `findBoard` and the code point label are kept as copies here instead of imported from schema.

## Main exports

- `renderBoard`, `mountBoard`, `findBoard`, `measureBoard`, `NODE_ATTR`, `CHROMIUM_ARGS`.
- Fonts: `fontRequests`, `uncoveredGlyphs`, `parseUnicodeRange`, `DEFAULT_FONT`.
- Icons/assets: `iconRefs`, `iconKey`, `assetIds`, `DEFAULT_ASSET_BASE`.

## Constraints

- IO_FORBIDDEN package: no Node APIs; DOM lib.
- Visual goldens in `test/golden/` (update with `LAKAR_UPDATE_GOLDEN=1`, check visually, commit).
- Chromium tests need `bash scripts/install-browser.sh` (cache `~/.cache/lakar/ms-playwright`, C9).

## Tests

```bash
/opt/node-26/bin/pnpm build
/opt/node-26/bin/pnpm exec vitest run packages/render
```

All repo tests: `/opt/node-26/bin/pnpm test` (from the root).
