# Lakar document corpus

This corpus is the safety net for schema migrations (spine `architecture-model-dokumen`, AD-3). Every fixture here must:

1. migrate to the latest `SCHEMA_VERSION` through `parseDocument` (`packages/core/src/migrate.ts`);
2. pass schema validation and `resolveDocument` (instance expansion + tokens, `tests/doc-corpus.test.ts`); v1/v2 fixtures must also look the same after the token 2 → 3 migration (resolved ref = substitution of the old flat value);
3. render `ok: true` in Chromium for every board (`packages/render/test/corpus.test.ts`, skipped when Lakar Chromium is not installed).

The shared loader is in `tests/support/doc-corpus.ts`.

## Conventions

- File: `v<n>/<slug>.lakar.json`, holding a Lakar document JSON as it is (like `<data>/docs/<slug>.lakar.json`).
- The `v<n>` folder must equal `schemaVersion` inside the file. When they differ, the loader fails and names the file path.
- A fixture in `v<n>` may only use features valid in version `n` (e.g. `v1` without `conic`, `noise`, `mesh` fills).
- Every version `1..SCHEMA_VERSION` must have at least one fixture. When the schema moves to a new version, add a `v<n+1>` folder in the same PR. Old version fixtures are **not** changed; they are what proves the migration.
- Image assets are in `assets/<sha256>.png`. File name = sha256 of the content, and `image` fills reference it through `assetId`. Render tests register every PNG in this folder.
- Text uses the Inter family (or the default) with weight 400/500/600/700, normal, or 400 italic. Only characters covered by the Inter latin/latin-ext subsets.
- Icons only from the render glyph fixture (`packages/render/test/fixtures/icon-glyphs.json`): `lucide` house, star, check, search, chart-scatter; `simple-icons` github, whatsapp.

## Current coverage

| Fixture | Main content |
|---------|-----------|
| `v1/landing-dua-halaman` | two pages, color/length/text size tokens, `row`/`column`/`none` frames, `hug`/`fill`, text 400–700, `linear` + `radial` rect, `sides` stroke, 4-corner radius, `drop` + `inner` shadow, arc ellipse, path, all icons, `absolute` nodes |
| `v1/tanpa-token` | document without `tokens`, a plain `app` board |
| `v2/fill-efek` | `conic`, `noise`, `mesh` fills (one token color), `image` (`cover` + `tile`) |
| `v2/mobile-gulir` | `mobile` board with a `scrollY` frame, `opacity`/`blend`/`blur`/`backdropBlur`/`rotation` effects, italic text, typography tokens (`family`, `weight`, `size`, `lineHeight`, `letterSpacing`) |
| `v3/tema-mode` | typed tokens of every type (`color` … `letterSpacing`), `tokenModes: [light, dark]`, tokens with `modes` (color, spacing, fontWeight), a `themeMode: dark` board and a board without `themeMode`, tokens in gap/padding/maxWidth/radius/icon size |
| `v4/grid-galeri` | `layout:'grid'` frames with px/`fr`/`auto`/`minmax` tracks, `gridTemplateRows`, `columnGap`/`rowGap` tokens and `gap`, `align`/`justify`, `gridColumn`/`gridRow` children (`span`, `start`+`span`, negative `start`/`end`), `hug`/`fill`/fixed/unsized children, absolute children in a grid |
| `v5/komponen-kartu` | `component` master with `text`/`boolean` (`visible`)/`enum` props and slots, tokens in the master, overridden instances (root, child, and nested path `InsBadg0/TxtBadg1`), an instance with props and slot content, a nested instance inside a master (three-segment address), a second instance of another master |
| `v6/ikon-vektor` | four 96×96 icon boards: multi-path stroke frame (`strokeLinecap`/`strokeLinejoin` round) + fill path, `fillRule:'evenodd'` with `svg` `stroke-opacity`/`paint-order`/`fill-opacity`, `strokeLinecap` square/butt + `strokeMiterlimit` + `strokeDasharray` + `svg` `stroke-dashoffset`/`shape-rendering`, `inside`/`outside` strokes on non-uniformly scaled absolute paths |
| `v7/html-paste` | pasted HTML of three samples `tests/fixtures/html/*.html` (card, navbar, pricing grid): semantic `tag` on frames (`article`, `nav`, `section`, `button`, `a`, `ul`) and text (`h3`, `p`, `li`), `row`/`column`/`grid` `repeat(3, 1fr)` frames, `hug`/`fill`, border → `inside` stroke, gradient, image, paths from inline SVG |
| `v8/landing-hug` | `height:'hug'` landing board (height = flow content: navbar 72, hug hero, feature section; the absolute overlay adds no height) next to a numeric-height mobile board |
| `v9/flex-wrap` | `row` + `wrap:true` frame (chips wrap over 3 lines, `columnGap`/`rowGap`) and `column` + `wrap:true` frame (children wrap into a second column, `rowGap`/`columnGap`) |
| `v10/comments` | canvas comment threads: a layer pin with replies, a resolved free pin (`resolvedAt`), user/agent authors |
| `v12/comments-fix` | `fixRequest` on comment threads: open (with the target `agent`), done (closing message + `note`), cancelled |
| `v13/prototype` | two mobile boards with `interactions` (`navigate` + `back`, `slide`/`instant` transitions) on a rect, a frame, and a board, plus `flows` (two flows with different `startBoardId`) |
| `v14/constraints` | `position:'absolute'` children in a `layout:'none'` frame with per-axis `constraints`: `start`, `end`, `center`, `stretch`, `scale` |
| `v15/rich-text` | text with `runs` (weight+color, italic+color, per-range decoration) and node-level `decoration` |
| `v16/variant-set` | two `variantOf` masters of one `tombol` set (`tone` enum axis: solid/ghost, bound `label` prop) and two instances: default + `variant:{tone:'ghost'}` |
| `v17/animation` | custom keyframes, presets, every trigger, multiple animations on one layer, board/master/instance override animations, infinite loop, 3D rotate + perspective |
| `v25/ikon-sendiri` | document `icons`: a single-color line icon (`currentColor`, original `color`) and a two-color icon, `lib:'custom'` in a component master (node `strokeWidth`), in instance `overrides`, and as a loose layer |
| `v26/web-page-styles` | every v26 style of a web page on one board: `filters`/`backdropFilters`, `mask`, `clipPath`, `transform` (2D and 3D), fill `placement`/`repeating`/`space`, `stroke.style`, gradient text, `textStroke`, run highlight and `baselineShift`, `maxLines`, `wrapStyle`, `features`/`variations`, odd weights, plus a file font (`fonts`, variable, `license:'check'`) |
| `v27/interactive-states` | board `switches` (`initial`, `loop`, `autoMs`), `stateStyles` on a carousel track, tabs, panels and a menu (`props`, `hidden`, `durationMs`, `delayMs`, `easing`), `setSwitch` (`to` and `step`) and `scrollTo` interactions, state looks on an instance and in its `overrides`, and a breakpoint board that follows the switches |

The source SVGs of the first three icon boards are in `tests/fixtures/svg/ikon-vektor/*.svg`; `packages/render/test/corpus.test.ts` compares the board render with the render of that source SVG, and the render of the `vectorToSvg` export with the Lakar render (pixel difference ≤ 1%).

The combined corpus must keep covering all node types, all fill types, and the properties above. When the schema gains a property, add its use to a fixture of the new version.

## Adding real documents

Real user documents must **not** be copied as they are. Steps:

1. Copy the file from `<data>/docs/<slug>.lakar.json`.
2. Anonymize: replace all text `content`, layer names, page/board names, and token names that could identify a person, brand, or project. Structure, sizes, and styles may stay.
3. Replace every `image` fill `assetId` with a corpus asset (`e14414c7fc0f20c2a299aed9471ccf3f5056d94248f7a5948d8a067917faa153`), or add a small non-personal PNG to `assets/` named by its sha256.
4. Make sure font family, weight, and icons follow the conventions above (replace other families with Inter, other icons with one of the fixture glyphs).
5. Save it in the version folder matching the file `schemaVersion` (`v<n>/<slug>.lakar.json`). Do not raise `schemaVersion` by hand.
6. Run `pnpm exec vitest run tests/doc-corpus.test.ts packages/render/test/corpus.test.ts`.

Old bench documents stored on the VPS come later: they will be anonymized with the same steps, then added to their version folders.
