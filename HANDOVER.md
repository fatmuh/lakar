# HANDOVER — where the Lakar work stands (lakar-paper build done)

Handover notes for continuing in another ADE or IDE. The repo rules and pitfalls are in [AGENTS.md](AGENTS.md).

## Update 2027-01-02 — imports that react to clicks

- **Import from URL as Playable or Both** tries the safe controls of the page in the isolated browser (at most 40, about 20 seconds of the existing budget) and keeps what they do as v27 switches, `stateStyles` and interactions. In-page links become `scrollTo`, other web links `openLink`. The picture of the board is still the one taken before any click. Static imports read none of this.
- **Never clicked:** anything that could buy, send, sign in or out, delete, share, answer a consent question, or that belongs to a form or does not say what it does. The rules and word lists are in `packages/viewer/extension/src/clicks/safety.ts`; when unsure, the control is left alone and listed in `report.controls.skipped`.
- **Nothing a click asks for reaches the site.** From the first click on, `page-capture.ts` (`calmly`) answers every fetch/XHR, beacon and POST with an empty 204 and only lets pictures, styles, fonts and scripts through that the page had named before, or that are plain static files. A control that needs an answer of the site is skipped ("it loads its content from the site").
- Reasons are keys shared by both sides (`CLICK_REASONS` in `packages/codegen/src/capture.ts`); the daemon writes the text. One bad entry of a capture costs only itself. Links lose what looks like a secret, and links that sign out or delete are left out (`clicks/links.ts`).
- How it works: `clicks/explore.ts` clicks and compares, groups controls by what they change (not by markup) and puts the page back; `clicks/build.ts` writes `CaptureData.clicks` (optional, `CAPTURE_VERSION` stays 1); `packages/daemon/src/paste/clicks.ts` treats that as untrusted, lays out each state in the daemon's Chromium and only sets a shift or a size where the layout does not explain it.
- **Lakar Capture clicks nothing.** `clicks/declared.ts` reads links, `<details>`, tabs and buttons with `aria-controls`, shows each part for a moment through a style sheet and measures it.
- Limits: a menu closes through its button or its own "Close" surface, not through a click anywhere else; independent parts that shift the same pinned layer do not add up; one copied element (not a whole page) keeps only its links. Plan: `lakar-meta`, `plan-import-clicks.md`.

## Update 2027-01-02 — boards that change on a click

- **Schema v27:** a board holds `switches` (named states, optional `loop` and `autoMs`), a layer has `stateStyles` (its look, or `hidden`, per state), and interactions know `setSwitch` and `scrollTo`. Carousels, tabs, accordions and menus play in place, on the canvas and in Present; the board is never mounted again. An older app cannot open a v27 file.
- How it works: the board element carries its states in one attribute (`data-lakar-sw="tabs:1"`), `render/src/state-css.ts` compiles the looks to rules on it, and `render/src/switch-driver.ts` moves it. Helpers that other readers share are in `schema/src/switches.ts`. PNG, SVG, video, checks and the editing canvas show the initial states.
- Agents set it up through `execute` (new skill `states`); `listFlows()` reports names that do not exist as `missingTargets`.
- **States section** in the Prototype tab (`viewer/src/StatesSection.tsx`): switches of the board, looks of the selected layer, a preview on the canvas (`statePreview`; never saved, Esc or Play ends it), and the starters Make tabs, Make carousel and Open and close. The edits are plain functions that return one list of ops per step: `stateModel.ts` and `stateStarters.ts`.
- **React export** of a board keeps its switches: `codegen/src/states.ts` plus `lakar-states.ts` in the output, generated from `render/src/switch-driver.ts` and `switch-page.ts` by `scripts/gen-motion-runtime.mjs`. Flutter, SVG and a layer without its board still show the initial states (`still.ts`, warning `switch-not-exported`). Only clicks are exported, not keys, delays or going to another board (`interaction-not-exported`). The rules are tied to their board (`codegen/src/scope.ts`), and components are marked for the switches of every board in the document, so two boards can be exported into one folder; only Tailwind's `animations.css` is per board.
- Not there yet: switches in Flutter code, and own looks per breakpoint in exported code. Plans and limits: `lakar-meta`, `plan-interactive-states.md`, `plan-states-editor.md` and `plan-import-clicks.md`.

## Update 2027-01-01 — imports that look like the page, still or playing

- **Import from URL and Lakar Capture** copy the site's fonts into the file (`doc.fonts`; license unknown → "check license"), text backgrounds per line, masks, clips, filters, transforms and drawings inside SVG. Site scripts run in a separate Chromium that has no network of its own; every request goes through `fetchPublic`. They stay off where Chromium's process sandbox is missing, unless `LAKAR_IMPORT_SCRIPTS=on`. Measure with `scripts/import-fidelity.mjs <url…>` (share of pixels that differ).
- **Static / Playable / Both** in the import dialog, the capture bar, `motion` on both import routes and the MCP tool `import_url`. The site's motion is rebuilt as editable keyframes: declared animations are read, hover rules compared, script motion sampled and reduced (`packages/viewer/extension/src/motion/`, `packages/daemon/src/paste/motion.ts`). `report.motion` says what is exact, approximated or skipped; `report.live` lists canvas, WebGL and video layers that are still pictures. Measure with `scripts/import-motion-check.mjs <url…>`.
- **Repeated parts become components** (`paste/components.ts`, option `components`, default on).
- **Schema v26:** richer keyframes (colour, shadow, blur, size, radius, clip, trim, matrix), triggers `hover` with `revert`, `scroll`, `pointer`, a Play button on boards, document fonts, and the paint properties above. An older app cannot open a v26 file. Layers copied to another file bring their fonts.
- New skill `motion` for agents; all skills, messages, comments and documents are in English now.
- Plans and limits: `lakar-meta`, `plan-import-exact-{paint,motion,components,reader,playable}.md`, `plan-skills-english-and-motion.md`.

## Update 2027-01-01 — Import from URL fetches the whole page

- The page is opened with its CSS, images and site fonts (fetched by the daemon through the anti-SSRF guard; the page's scripts stay off), then read with the Lakar Capture code. The limit is 10,000 layers. Spec: `spec-import-url-full-page.md`.
- The **Import** button next to Export holds Import page from URL and Capture from your browser. Both also stay in the "+" menu; the web client without lakard does not show them.
- The reader is `packages/viewer/dist/page-capture.js`, built together with the viewer. Without that file the import falls back to the old path (HTML only).

## Update 2027-01-01 — Lakar Capture browser extension

- Copies the page you are looking at (also behind a login) to the clipboard; Ctrl/⌘+V in Lakar turns it into layers. Spec: `spec-browser-capture.md`.
- The extension is built together with the viewer: `packages/viewer/dist/capture-extension/` and `/viewer/lakar-capture.zip`. The install dialog is in the "+" menu → "Capture from your browser…".
- The pasted result is measured in the daemon's Chromium and matched against the original page (`packages/daemon/src/paste/settle.ts`).

## Update 2027-01-01 — your own icons from SVG

- The icon dialog (Insert icon, and **Change icon** in the Design panel) accepts your own SVG: the **Add SVG** button, paste, or drag. **Manage** renames, replaces the SVG and deletes. Agents use the new MCP tool `add_icons`; `icon_search` knows `lib: 'custom'`.
- The schema moves to **v25**: icon drawings are stored in the document (`doc.icons`), so they go along with share links, team files, exports, history and undo. A v25 file cannot be opened by an older app version. One core op: `setIcons`.
- The SVG reader moved from `packages/daemon/src/paste/` to `packages/codegen/src/svg-import/` so the viewer can use it. Details and limits are in `lakar-meta`, `spec-custom-icons.md`.

## Update 2027-01-01 — agents can tidy up files

- Four new MCP tools: `rename_document`, `move_documents`, `create_folder`, `rename_folder`. `list_documents` now also has `title`, `folder` and a `folders` list. There is no tool to delete or archive; that stays in the app.
- The routes are `/viewer/documents/*` in `packages/daemon/src/files.ts`. Details and limits are in `lakar-meta`, `spec-mcp-file-tools.md`.

## Update 2027-01-01 — swap a component and select all instances

- The component name in the instance panel is now a button: click it to swap the component, for one or many instances at once (one undo step). Text, props, overrides and slot content that match move over; the rest is dropped. **Select all instances** is in the context menu, the panel and Quick actions.
- The logic is pure, in `packages/viewer/src/componentSwap.ts`; core and schema did not change. The carry-over rules and limits are in `lakar-meta`, `spec-swap-instance.md`.

## Update 2027-01-01 — prototype to React component (`.tsx`)

- The prototype menu on the canvas has **Export React component…**, and `export_code` accepts a prototype id. The result is one `.tsx` file: JSX markup, CSS scoped to the component, and a script that stops when the component unmounts. The converter is in `packages/codegen/src/prototype/` (subpath `@lakar/codegen/prototype`, lazy-loaded by the viewer).
- `tests/prototype-export.test.ts` runs the result in a browser and compares its image with the original prototype. Details and limits are in `lakar-meta`, `spec-prototype-tsx-export.md`.

## Update 2027-01-01 — the canvas fills sooner (`create_board`)

- New MCP tool `create_board`: the agent calls it before reading skills, so the skeleton appears about 6–8 seconds after the prompt (before, the canvas stayed empty for 51–57 seconds). Mobile now does one block per execute, like landing. Details and measurements are in `lakar-meta`, `spec-fast-first-paint.md`.

## Update 2027-01-01 — stable release `v0.2.0`

- The first stable release since `v0.1.8`: 152 commits, schema v10 → v24. What is new for users is in [v0.2.0.md](apps/desktop/release-notes/v0.2.0.md).
- Data upgrade test from lakard `v0.1.8`: 13 files open and 23 boards are identical. Details in `lakar-meta`, `spec-release-v0.2.0.md`. Installing the update in the `v0.1.8` desktop app has not been tested on this server.
- The `claude-review` check on the PR to `main` still fails on the service side (`api.moccilabs.com`). Fatmuh needs to check the key or quota.

## Update 2026-11-24 — Figma-parity + cloud collab wave MERGED into `dev` + nightly flow

**All PRs #64–#78 are merged into the `dev` branch** (not `main` — features go into nightly first, `main` is for stable releases).
Schema renumbering done at merge time: section-groups stays v11, comment-to-fix was renumbered to v12
(`MIGRATIONS[11]`), prototype mode was renumbered to v13 (`MIGRATIONS[12]`, fixture `tests/fixtures/docs/v13/prototype`,
goldens `v13-prototype.*`). The cloud stack (#70–#78, branched from v10) was merged through `feat/cloud-signin` — it does not
touch `SCHEMA_VERSION`; the conflicts were unions in the `services/*` wiring, `comments.ts` (fix mailbox + room commit),
`Canvas.tsx` (ConnectionLayer + PeerLayer side by side), `Viewer.tsx` (prototype tab; the checks tab stays removed —
dev had deleted UI Checks), and the `recordOps` facade gained `setFlows`.

Latent bugs caught and fixed during the merge:
- `files.test.ts`: conflict markers committed by the `feat/named-versions` merge (a correct re-union).
- Fixture `v11-section-groups`: a board without children → `walkBoard` yields 0 (fixed while merging #67).
- The export-file test `nodeId on another board`: the title promised `EXPORT_FAILED` but the assertion was never written.

**Cloud repo split**: `services/api` + `services/sync` + `deploy/` moved to the private repo
`fatmuh/lakar-cloud` (this public repo is MIT). The private repo mounts `fatmuh/lakar` as the submodule `lakar/`
(branch `dev`) — `@lakar/schema`/`@lakar/core` are resolved through the pnpm workspace there; cloud PRs → private repo,
public code PRs → this repo. The e2e tests against a real sync server (`tests/rooms.test.ts`, `packages/mcp/src/
sync-client.test.ts`) moved with it. The cloud clients (viewer rooms, daemon `room-client.ts`, mcp `sync-client.ts`)
stay public — their contract is the WS/HTTP protocol, not code imports.

**dev → main flow**: feature PRs target `dev`. Nightly build: `.github/workflows/nightly.yml` (01:00 WIB +
manual dispatch) calls `release.yml` (`workflow_call`, input `nightly`) → installers for 4 OSes → a
`nightly` pre-release whose tag moves to the latest dev tip. Stable releases remain `v*` tags on `main` (merge `dev` → `main`
when ready to release).

## Branches and PRs

All PRs are in the GitHub repo `fatmuh/lakar` (formerly `adamramadhn/lakar`; the old address redirects).

All PRs below are merged into `main`.

| Branch | Contents | PR |
|---|---|---|
| `claude/desktop-tauri-f5e05a` | Tauri desktop app + release workflow + Connections page (MCP) | #5 |
| `claude/app-design-parity` | All editing features in the app + design audit (#7 to #14 went into this) | #6 |
| `g1` | G1 work from the VPS: the remaining `layout_check` rules, per-domain skills, rubric v2.3, golden A–E | #15 |
| `docs/new-initiative` | Initiative `initiative-lakar-paper`, old initiative closed, document model architecture spine | #16, #17 |
| `feat/model-dokumen` | Build of the seven epics of `initiative-lakar-paper`, schema v7 | #18 |

**Release.** Tag `v0.1.0` is on `20b913c` (merge #18). `release.yml` published the GitHub Release with installers for Windows (exe, msi), macOS (arm64, x64), Linux (AppImage, deb) and `SHA256SUMS.txt`: https://github.com/fatmuh/lakar/releases/tag/v0.1.0. The `macos-x64` job failed once at the Smoke-test sidecar step and passed on re-run. The log was not read in time, so the cause is unknown. Watch for it if it happens again.

## What is in `claude/app-design-parity`

The per-feature specs are in `_bmad-output/implementation-artifacts/` — since the meta split (PR #48/#52) they live in the `lakar-meta` repo, not in this one.

| Feature | Spec |
|---|---|
| File management: New file + board presets, rename, duplicate, archive, delete, Files/Archive pages | `spec-app-1-file-management.md` |
| PNG 1x/2x export, Copy as CSS/Tailwind/JSON, desktop downloads to Downloads | `spec-app-2-export-copy.md` |
| Snapshot per rev, History Restore/Compare/preview | `spec-app-3-history-restore.md` |
| Manual layer insert/delete (Frame, Rectangle, Ellipse, Text, Image, Icon), Undo | `spec-app-4-manual-layers.md` |
| Agent presence (cursor, outline, "Just changed") | `spec-app-5-agent-presence.md` |
| Search dropdown, Settings General | `spec-app-6-dashboard-search-settings.md` |
| Multi-document tabs, desktop window chrome | `spec-app-7-titlebar-tabs.md` |
| Pages management | `spec-app-8-pages.md` |
| Tablet/mobile layout | `spec-app-9-viewer-responsive.md` |
| Folders + Move to… | `spec-app-10-folders.md` |

Changes after the feature wave above:
- **Writing fixed on Windows** (`1b6b60c`). Before, New file and every commit failed with `EPERM fsync`. The release smoke test now also creates and duplicates a file.
- **Sync between windows.** The `change` event is sent for writes from the app. The blob cache and snapshot sizes are bounded.
- **Dashboard and Viewer design audit.** Visual and state gaps closed, daemon errors translated into English messages, and card accessibility fixed.

**Last test installer:** artifact of GitHub Actions run `44963466533` in the "Release desktop" workflow.

## Direction of work (since 2026-11-22)

- **Active initiative: `_bmad-output/initiative-lakar-paper/`** — now in the `lakar-meta` repo (meta split #48/#52; `_bmad` and `_bmad-output` are no longer in the code repo). The goal is Lakar on par with paper.design: canvas editor, agents on the same canvas, tokens and themes, components, code export, HTML/SVG paste and vectors. There is no benchmark gate.
- **`initiative-lakar` is closed and not binding.** G0 is done, B (viewer + desktop) is built, G1 vs pen.dev is not continued. Its files are kept as history.
- **Design first, then code (C6 of the new initiative).** UI/UX/motion follow `design/lakar-ui.pen`. New screens are designed in Pencil first, then coded through the pencil MCP.
- **The installer has been tested by Fatmuh** from a GitHub Actions build and installs safely.

### open-pencil adoption epic (2026-11-24)

The 8th epic (`epic-adopsi-open-pencil`, 12 stories: MCP tool annotations, LC-34/35 overlap/overflow, skill rules, snapping + smart guides + distance measure + zoom, flex wrap schema v9, Copy as PNG, URL import, DTCG tokens, desktop updater, MCP install into harnesses) is merged through PRs #36–#51.

- **Retrospective: `accepted`** — `lakar-meta/_bmad-output/initiative-lakar-paper/tickets/epic-adopsi-open-pencil/epic-adopsi-open-pencil-retrospective.md` + 3 ADRs in the same folder. All 12 tickets are `done`.
- **Retro verification (Linux, Node 26):** build + 3028 tests green; SSRF/Origin guard, a real URL import, PNG `nodeId` + old compatibility, DTCG export/import, 20 MCP tool annotations, and `flex-wrap`/`row-gap` exercised live against the daemon.
- **Fix-now findings from the retro** (Codex TOML regex, lakar inline table, `.bak` revert, SSRF IPv6 translation prefixes, `checkPageUrl` for injected fetchers, DTCG prototype `??=`, `release.yml` version, import `undoLabel`) are fixed on branch `fix/retro-adopsi-open-pencil`.
- **Left over:** 23 deferred items recorded in `deferred-work.md` (config race/symlink, content-encoding, updater bytes/origin, Rust serde contract tests, viewer test gaps, and so on).
- **Release `v0.1.6` was cut on 2026-11-24** — it has all the adoption epics + retro fixes. Check for the macOS updater artifact named `Lakar_0.1.6_*` (a real test of the `release.yml` version-from-tag fix).

### Agent collaboration epic (2026-11-24, done — all stories merged into main)

The 9th epic (`epic-kolaborasi-agen`, 6 stories, split from the results of the refreshed open-pencil research): collaboration UI design in `lakar-ui.pen` (9.1), page tools over MCP (9.2), canvas comment model + tools (9.3), comment UI in the viewer (9.4), execute dry-run preview (9.5), design audit `analyze_*` (9.6). **All merged: PRs #55, #56, #60 (replaces #57, which was closed when its base was deleted), #58, #59.** The MCP server = 32 tools. Tag `v0.1.7` was cut on top of it (release running).

- **9.1 done.** Section 12 · Agent collaboration is committed into `design/lakar-ui.pen` (lakar-meta `48206e9`): 16 screens (8 dark + 8 light) + 7 new components (Comment Pin, Comment Message, Thread Row, Page Row·Agent, Change Op Row, Audit Color Row, Cluster Card); 19 preview PNGs in `design/previews/`; notes in `design/README.md`.
- **9.2 done on branch `feat/agent-page-tools` (merged via PR #55).** Five new tools: `list_pages`, `get_current_page`, `switch_page` (name/id), `create_page`, `get_page_tree`. `session.activePage` becomes the target of `add(null)`/`children(null)`/`place()`; it defaults to the first page, so old sessions behave identically. The MCP server has 25 tools.
- **9.3 on branch `feat/canvas-comments` (merged via PR #56).** Schema v10: optional `comments` in the document — threads pinned to a `nodeId` (follows the layer) or a free point `x,y` (page coordinates), messages authored by `user|agent`, status `open|resolved` + `resolvedAt`. Agent routes `/comments*` (list/create/reply/resolve; resolve is idempotent without a rev), 4 new MCP tools → 29 tools. `collectIds` also scans thread ids. Viewer route + UI = story 9.4.
- **9.5 on branch `feat/execute-dry-run` (merged via PR #60).** `execute({dryRun:true})` runs ops + check on a copy: the response `{dryRun, rev, changes, check, bounds, value, logs}` without a commit — `changes` = a structural diff `{added, updated, deleted, moved, other, counts}` (reorder/re-parenting/token·comment·page changes show too; comparison ignores key order). Preview IDs are single-use.
- **9.6 on branch `feat/analyze-audit` (merged via PR #58).** Three read routes `/analyze/colors|typography|clusters` on the session's active document + 3 MCP tools → 32 tools: frequency of literal colours vs `{$token}` (mesh `colors[]` and instance `props` included; nearest token candidates by RGB distance), off-scale text styles vs `TYPE_SCALE`/`DISPLAY_SIZES` with `suggestedSize`, and repeated container structures (signature of type + props + primitive values + children/slots; instances/masters skipped). Envelope `{docId, slug, rev}`; the `uses`/`nodeIds` lists are limited to 20 with `truncated`.
- **9.4 on branch `feat/viewer-comments` (merged via PR #59).** The full comment UI per Section 12: viewer routes `/viewer/docs/:slug/comments*` (mutations shared with the agent routes; author `{user,You}`, history `lakar-viewer`, `change` event with an origin), the Comment tool (toolbar + `C`), avatar pins that follow the layer, a thread/draft popover (clamped to the viewport), and a Comments tab in the sidebar (Open/Resolved/All filter, "This page", a collapsible Resolved group, a persistent "Show resolved on canvas"). Threads travel with the document → agent comments show live through the existing `change`/`loadDoc`.

## Next steps

0. **Agents on the canvas: done and already on `main` (2026-11-23).** The supporting research is in `research-agent-canvas-references.md`. For `bmad-build` to render correctly, the `_bmad` script must be version 6.13.0-next (commit `138d7f1`).
   1. **Agents work in the open document** (#20, `spec-agent-open-doc.md`). `open_doc {}` uses the document currently focused in the app, or creates a new one and opens its tab. There is also a `list_documents` tool, and write responses carry `target`.
   2. **Design skills from Emil Kowalski** (#22, `spec-design-skills-emil.md`). Optional skills `break-ui` and `variants`; the non-animation content went into `ui`/`review`. Five animation skills are installed in `.claude/skills/`. The MIT attribution is in `packages/skills/NOTICE.md`.
   3. **Canvas effects while an agent works** (#21, `spec-canvas-agent-effects.md`). The design is in `lakar-ui.pen` section 04, row `GRlb7`. It covers: agent identity through the `x-lakar-agent` header, a colour per session, the "✦ Generating" label, node fade-in, a 180 ms cursor, and the `terminal-chunk-in` Activity row.
   4. **Landing board height** (#22, `spec-board-height-fit.md`). LC-12 warns when there is empty space below the content of a finished landing board, and the `landing` skill takes the height from `bounds`.

   5. **Agent identity in History/Dashboard and consistent session colours** (#24, `spec-agent-identity-history.md`).
   6. **Viewer DOM test harness** (#25, `spec-viewer-dom-harness.md`). Tests are written as `*.dom.test.tsx` (jsdom + Testing Library) and run by `pnpm test` as the vitest project `viewer-dom`.
   7. **Live build section by section** (#26, `spec-progressive-live-build.md`) and **`height:'hug'` boards** (#28, `spec-board-hug-height.md`, schema v8).
   8. **Left/right sidebars can collapse, the `layout_check` pill is removed** (#27, `spec-viewer-collapsible-panels.md`).
   9. **Skeleton first, then one block per execute, plus a built-in prelude** (#29, `spec-skeleton-live-build.md`). The `[Skeleton] ` marker, the `Skel`/`Build`/`Palette` helpers, and LC-33.
   10. **The installer closes a running `lakar-node.exe`** (#30, `spec-installer-locked-node.md`). The MCP config on Windows points at a stable copy of Node.
   11. **Agent verification loop epic** (research `research-open-pencil-features-for-lakar/`):
       - agent `undo`/`redo` (#31, `spec-agent-undo.md`);
       - `visual_diff` (#32, `spec-agent-visual-diff.md`);
       - `fix_check` (#33, `spec-check-autofix.md`).

       All three share the `AgentSteps.onAgentWrite` hook. The MCP server now has 19 tools.

   **Releases:** `v0.1.1` to `v0.1.5` were published on 2026-11-23. The `claude-review` check in CI fails on the service side (`api.moccilabs.com` refuses within about 1 second). Instead, large PRs are reviewed locally by a subagent before merging. Fatmuh needs to check that secret's key or quota.

   **Needs manual testing by Fatmuh** with the latest installer:
   - From a new Claude session, the prompt "build a landing page with lakar". The section skeleton appears with a shimmer, then fills block by block, live.
   - Two agents (Claude Code and Codex) show with their own colour and name.
   - Upgrading the installer while the app and an MCP session are running succeeds without an error dialog.
1. **Manual test of `v0.1.0` by Fatmuh.** Install the release installer, then check the remaining Done-when items (see "Left over" below).
2. **The `initiative-lakar-paper` build is done and already on `main` (#18).** All 34 tickets are done. Every story ran through `bmad-build-auto`. The specs are in `_bmad-output/implementation-artifacts/spec-{model-dokumen,editor,agen,token,komponen,kode,vektor}-*.md`. The architecture spine is in `_bmad-output/initiative-lakar-paper/tickets/epic-model-dokumen/architecture-model-dokumen/architecture-model-dokumen.md`. The schema is now v7.
   - **Document model.** v1/v2 corpus, typed tokens with theme modes (v3), `resolveDocument` as the single resolution entry point, and `css.ts` as the single CSS mapping.
   - **Canvas editor.** The `/viewer/docs/:slug/ops` route with inverse ops for undo/redo, boards as live DOM, select/move/resize, the Design panel, editing actions, and grid (v4).
   - **Agents on the canvas.** Shared selection through `get_selection`, agent changes shown live without overwriting manual edits, and the `selection` skill.
   - **Tokens and themes.** A token read API for agents, the Theme panel, and the Token Picker in the Design panel.
   - **Components.** Masters and instances (v5), component ops, component UI in the viewer, and props and slots.
   - **Code.** The `@lakar/codegen` package (React + Tailwind or CSS), components as React files, pixel parity tests, the Export code dialog, the `export_code` tool, and CSS variables import.
   - **Paste and vectors.** Typed SVG attributes on paths (v6), SVG and HTML importers with the `paste` tool (v7 tag), the Pen tool, and point editing.
   - **Left over (needs Fatmuh).** The Done-when items that need the desktop release installer and Fatmuh's manual demo: building a landing page from scratch and the variant flow through an agent.
   - **Main deferred theme.** The viewer has no DOM/component test harness yet, so the UI wiring is only tested through pure logic. Real v1/v2 documents of users and the bench (including on the VPS) are not in the corpus yet; how to add them is in `tests/fixtures/docs/README.md`. Other items are in `deferred-work.md`.
3. **Deferred items.** See `_bmad-output/implementation-artifacts/deferred-work.md`.

## Tidying the local environment

- Old worktrees are in `.claude/worktrees/`. Delete them with `git worktree remove <path>` when no longer used.
- The main checkout `D:\Work\Personal\lakar` may still show `design/lakar-ui.pen` as modified. A copy of it is already committed on `claude/app-design-parity`.

## Moving to a new environment / server (step by step)

Two repos are involved: `fatmuh/lakar` (code, public) and `fatmuh/lakar-meta` (private: `_bmad-output/`, `_bmad/`, `.claude/skills/`, `design/` including `lakar-ui.pen`). The meta checkout is mounted back at its original paths through junctions (Windows) or symlinks (Linux) by `scripts/link-meta`.

### 1. Requirements

| Tool | Notes |
|---|---|
| Git + GitHub access | `lakar-meta` is private → log in with `gh auth login` or an SSH key/PAT with scope `repo` on an invited account |
| Node ≥ 26 | Windows: nvm; Linux: `bash tools/node26/install.sh` (installs into `/opt/node-26`, does not touch the system Node) |
| pnpm 12.21.0 | `npx -y pnpm@12.21.0` always works without a global install |
| Render browser | Windows: system Edge/Chrome (`LAKAR_BROWSER_CHANNEL=msedge`); Linux: `bash scripts/install-browser.sh` (chromium-headless-shell into `~/.cache/lakar/ms-playwright`) |
| Rust + Tauri prerequisites | Only to build the desktop app; CI builds the official installers |
| Pencil | To open/edit `design/lakar-ui.pen` — see step 6 |

### 2. Clone and link the meta repo

```sh
git clone https://github.com/fatmuh/lakar
git clone https://github.com/fatmuh/lakar-meta
cd lakar
scripts\link-meta.cmd D:\path\to\lakar-meta      # Windows (junction)
bash scripts/link-meta.sh /path/to/lakar-meta   # Linux/macOS (symlink)
```

Without an argument, the script tries the env `LAKAR_META`, then the file `%USERPROFILE%\.lakar-meta`/`~/.lakar-meta` containing the meta path. The restored paths work exactly as before the split: `_bmad-output/`, `_bmad/`, `.claude/skills/`, `design/` — Pencil, BMAD and the bench need not know the difference. Commit changes under those paths always in the `lakar-meta` repo, not in `lakar`.

### 3. Build and test

```sh
pnpm install
pnpm build        # required before the daemon or tests that use dist
pnpm test         # optional but worth running once
```

### 4. Run

```sh
pnpm lakard       # daemon + viewer at http://127.0.0.1:7466/app/
```

- **Windows**: `set LAKAR_BROWSER_CHANNEL=msedge` (or `auto`) so rendering uses the system browser.
- **Linux server as a service**: `bash tools/lakard/install-service.sh` (systemd `--user`). To keep it running after logout: `sudo loginctl enable-linger <user>` — an admin decision; the script only reports it.
- **Reaching the viewer from a laptop** when the daemon is on a server: `ssh -L 7466:127.0.0.1:7466 user@server`, then open `http://127.0.0.1:7466/app/`. The daemon is loopback-only on purpose.
- **The desktop app** need not be built locally; install it from GitHub Releases. On a headless server the daemon + viewer through a tunnel is enough.

### 5. Connect an agent (MCP)

Open the viewer → Settings → Connections → "Install in an agent". Lakar detects 16 harnesses (Amp, Claude Code, Claude Desktop, Cline, Codex, Continue, Cursor, Gemini CLI, Goose, JetBrains Junie, Kiro, OpenCode, Pi, VS Code, Windsurf, Zed) and writes their MCP config (with a `.bak` backup and Undo); other clients use "Other MCP client". It is one click — no manual JSON editing.

### 6. Pencil / pen.dev (`.pen` files and design rules)

`design/lakar-ui.pen` is the visual source of truth and is **encrypted** — never read or change it as text. Two ways to use it:

- **A machine with a GUI (laptop/designer PC):** install the Pencil app from https://pen.dev (Windows/macOS; AppImage for Linux). Open `design/lakar-ui.pen` from the app. For agents, the Pencil MCP config points at the `mcp-server-*` binary inside the app installation (see the example in `.mcp.json` or the harness config).
- **A headless server:** the desktop app cannot run (it needs a display). Use the official CLI:

  ```sh
  npm install -g @pen.dev/cli      # needs Node ≥ 22.19; Node 26 is fine
  pen login                         # once; or PEN_CLI_KEY=pencil_cli_... for non-interactive/CI
  pen interactive --in design/lakar-ui.pen --out design/lakar-ui.pen
  pen --prompt "..." --out design/lakar-ui.pen
  ```

  The CLI runs the same editor engine as the app — the resulting file is identical, only without a live canvas (ask for `--enable-preview`/`--preview-output` to get PNGs). `PEN_CLI_KEY` is created under Developer Keys in the pen.dev org settings.

- **Design-first rule.** New UI screens/features are designed in `lakar-ui.pen` through Pencil (app or CLI) first, then implemented in the viewer/desktop. Do not invent the look directly in code.

### 7. Data and keys that do NOT travel with git (carry them by hand if needed)

| What | Location on this machine |
|---|---|
| Design documents (CLI daemon) | `%USERPROFILE%\.local\share\Lakar` |
| Desktop app data (documents, config, logs) | `%LOCALAPPDATA%\id.lakar.desktop\data` |
| Tauri updater private key | `C:\Users\Fatmuh\.lakar-updater-key\` — NEVER put it in the repo; it already exists as the `TAURI_SIGNING_PRIVATE_KEY` secret on GitHub, which is enough for release builds |
| Photo API keys (pexels/unsplash) | the files named by `LAKAR_PEXELS_KEY_FILE`/`LAKAR_UNSPLASH_KEY_FILE` in the daemon config |
| Pointer to the meta location | `%USERPROFILE%\.lakar-meta` or env `LAKAR_META` (or always pass the script argument) |

On Linux the equivalent paths are: `~/.local/share/lakar` (daemon) and `~/.local/share/id.lakar.desktop` (desktop). Just copy the data folder as a whole — all documents come along.

### 8. Moving checklist

1. `gh auth login` on the new machine (access to `lakar-meta`).
2. Clone `lakar` + `lakar-meta`, run `link-meta`.
3. `pnpm install && pnpm build`.
4. Browser: `scripts/install-browser.sh` (Linux) or make sure Edge/Chrome is there (Windows).
5. Copy the document data folder if you want to continue old files.
6. `pnpm lakard` → open the viewer → install MCP into the harness → verify the agent can `open_doc`.
7. Install Pencil (GUI) or `@pen.dev/cli` + `pen login` (headless) if you will touch `lakar-ui.pen`.
8. Not needed: the updater key (CI), Rust/Tauri (unless building the desktop app), old installers.
