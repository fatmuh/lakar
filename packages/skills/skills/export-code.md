# Lakar: export-code

Implement a design as code (design → code). Read this when the user wants a website/app/project built from a Lakar design ("build a Next.js page from this board", "implement this in a Flutter app", "convert design to code") or only wants tokens exported. Don't transcribe by hand from `inspect` — `export_code` is a deterministic generator whose files match the design 1:1 (layout, tokens, components), identical to the viewer's Export code dialog.

## Pipeline

1. **Survey** — `open_doc {slug?}` (empty = the document open in the app), then `get_page_tree` + `list_boards` for a map of pages and boards. `inspect {id}` only to choose what to export. Need a tokenization report first (unbound colors, type off the scale, repeated structures) → `analyze_colors` / `analyze_typography` / `analyze_clusters`.
2. **Map targets** — choose an `id` per board (or a component subtree for just one component). The generator decomposes by itself: master → `components/<Name>.tsx` with typed props, instance → its usage, node `tag` → semantic element (`button`, `nav`, `h1`…).
3. **Tokens** — included in every React export: `tokens.css` (variables + `[data-theme="dark"]` modes) and `theme.css` (Tailwind v4 `@theme inline`). Tokens only, no UI → `export_code {target:'dtcg'}` → W3C `tokens.json`.
4. **Generate** — `export_code {id, target:'react-tailwind'}` per target. Options: `components:false` (all inline), `tokens:false`, `typescript:false` (`.jsx`), `target:'react-css'` (CSS Modules, no Tailwind). Always read `warnings` in the response.
5. **Verify & iterate** — `screenshot {boardId}` and compare with the rendered page. Design changed (rev went up, see `list_documents`) → `visual_diff` to confirm which area changed, then export the same `id` again and overwrite its files. Exported files are regenerated: never edit them by hand.

## Scaffold: Next.js + Tailwind v4

```text
npx create-next-app@latest my-app --ts --tailwind --app --eslint
# put the exported files: <Board>.tsx + components/*.tsx → src/components/
#                         tokens.css + theme.css         → src/app/
```

```text
/* src/app/globals.css */
@import "tailwindcss";
@import "./theme.css"; /* imports tokens.css + declares @theme */
```

```text
// src/app/page.tsx
import { PricingCard } from '@/components/PricingCard';
export default function Page() { return <PricingCard />; }
```

## Other targets

- **Vite + Tailwind v4**: `npm create vite@latest my-app -- --template react-ts`, `npm i -D tailwindcss @tailwindcss/vite`, add the `tailwindcss()` plugin in `vite.config.ts`; `src/index.css` holds the same two `@import` lines.
- **Without Tailwind**: `target:'react-css'` → components + `*.module.css` + `tokens.css` (import `tokens.css` at the root). Switch dark mode with the `data-theme="dark"` attribute on `<html>`.

## Scaffold: Flutter

`export_code {id, target:'flutter'}` → `<name>.dart` (a StatelessWidget 1:1 with the board), `lakar_tokens.dart` (`LakarTokens` per mode + `LakarTheme`; only `flutter/widgets.dart`, so it fits both `material_ui` and `flutter/material` projects), and `lakar_support.dart` when used (CSS gradients, `LakarPinned` constraints, `LakarScroll` scroll frames, `LakarGrid` grid layout). Target: Flutter stable 3.50+.

```text
flutter pub add flutter_svg            # paths & icons (SvgPicture.string)
# put all exported files together → lib/lakar/
# copy <bundle.dir>/fonts and <bundle.dir>/assets → project root (next to pubspec.yaml)
# merge bundle.pubspec (flutter: fonts/assets) into pubspec.yaml
```

The Flutter `export_code` response includes a `bundle`: the registry fonts the text uses (TTF, all token modes) and the referenced images, written by the daemon to a folder on disk. Without those fonts Flutter uses system fonts and text metrics are no longer 1:1. Read the warnings `font-not-bundled` (family outside the registry), `font-subset-glyphs` (characters outside the latin subset) and `asset-missing`.

```text
// lib/main.dart
MaterialApp(
  builder: (context, child) => LakarTheme(
    tokens: MediaQuery.platformBrightnessOf(context) == Brightness.dark ? LakarTokens.dark : LakarTokens.light,
    child: child!,
  ),
  home: const Scaffold(body: Home()),
);
```

- A board in a non-default mode sets that mode itself (`LakarTheme`); other widgets read `LakarTokens.of(context)` (no `LakarTheme` → default mode).
- Exported text cuts off ancestor text styles (a neutral `DefaultTextStyle` at the root), so the app's Material theme doesn't change text metrics.
- Text with a lineHeight and a registry font is wrapped in a small `Transform.translate` (paint only) so its baseline matches the Chromium render, which rounds font metrics; don't remove it.
- Master → `components/<name>.dart` (`String`/`bool`/enum parameters, `List<Widget>?` slots); instances with overrides that parameters can't express are inlined (`instance-inlined`). Read `flutter-approximated` before claiming 1:1.
- Board size is fixed: for full screen, wrap it in a `FittedBox` or make the board's width `fill` in the design.

## Rules

- Set `tag` on frames/text in the design for semantic markup; bind instance content that varies through the master's `props`, not manual overrides.
- A board with switches (skill `states`) exports its tabs, menus and carousels working in React: keep `lakar-states.ts` next to the main file, and for Tailwind import `animations.css` once (each board writes its own; join them when boards share a folder). Flutter shows the first states. Warning `interaction-not-exported`: actions you have to write yourself, like going to another page.
- Everything else is static and 1:1 at board size; disabled states and responsiveness beyond the board width are work around the exported code.
