# AGENTS.md — working rules for AI agents in the Lakar repo

This file is read automatically by agents in various ADEs (Codex, Cursor, Windsurf, Zed, Copilot, Claude Code). The current state of the work and the next steps are in [HANDOVER.md](HANDOVER.md).

## What Lakar is

Lakar is an AI-based design tool.

- **Agents.** Agents in a separate harness (Claude Code, Codex, ACP clients) design through the `lakar` stdio MCP server (`packages/mcp`). This server forwards requests to the `lakard` HTTP daemon (`packages/daemon`, fastify, `127.0.0.1:7466`, loopback only).
- **Render.** `lakard` renders with playwright-core. The default is chromium-headless-shell, which the bench uses on the VPS. The desktop app uses the system Chrome/Edge through `LAKAR_BROWSER_CHANNEL=auto`.
- **Viewer.** `packages/viewer` (Vite + React) is served by `lakard` at `/app/`. Since 2026-11-21 the viewer can also edit directly: files, folders, pages, layers, export and restore. The app deliberately has no prompt box.
- **Desktop.** `apps/desktop` is Tauri v2. `lakard` runs as a sidecar (bundled Node 26 + the result of `pnpm deploy`). It has a tray, single-instance and its own window chrome.
- **Design.** `design/lakar-ui.pen` is the visual source of truth. The file is encrypted, so open it only with the Pencil app (pen.dev) or the Pencil MCP tools. Do not read or change it as text.
- **Cloud (private).** `services/api` + `services/sync` + `deploy/` were moved to the private repo `fatmuh/lakar-cloud` (separate license; this repo is MIT). That repo mounts this repo as the git submodule `lakar/`; `@lakar/schema`/`@lakar/core` are still resolved through the workspace there. The cloud clients stay here: viewer rooms/bridge, daemon `room-client.ts`, mcp `sync-client.ts`. The e2e tests that run a real sync server moved with it to `tests/` in the private repo.

## Commands

```sh
pnpm install
pnpm build          # tsc -b + viewer build (required before running the daemon or tests that use dist)
pnpm test           # test typecheck + vitest
pnpm lakard         # run the daemon (viewer: http://127.0.0.1:7466/app/)
```

- Requirements: Node ≥ 26 and pnpm 12.21.0 (`packageManager` in `package.json`).
- The desktop app needs the Rust toolchain and the Tauri prerequisites. See [apps/desktop/README.md](apps/desktop/README.md), including `scripts/prepare-sidecar.mjs` and `scripts/smoke-sidecar.mjs`.
- Running a local daemon with rendering on Windows: `LAKAR_BROWSER_CHANNEL=msedge LAKAR_PORT=<port> LAKAR_DATA_DIR=<temporary dir> node packages/daemon/dist/main.js`.

## Rules that must not be broken

- **Old routes and tools stay backward compatible** (since 2026-11-22, AD-4 in `_bmad-output/initiative-lakar-paper/tickets/epic-model-dokumen/architecture-model-dokumen/architecture-model-dokumen.md`). The freeze for the G1 bench is lifted.
  - Still protected: old MCP tool and route names, input that used to be valid (including v2 nodes and flat tokens in `setTokens`), error codes, HTTP status codes, and the default config that keeps old configs working.
  - Responses may only gain fields. Error messages and hints may be improved, and their tests are updated in the same PR.
  - New routes go under `/viewer/*` (see `packages/daemon/src/files.ts`). A change that breaks compatibility needs Fatmuh's approval.
- **Document model.** The `architecture-model-dokumen` spine (AD-1 to AD-17) binds every epic of `initiative-lakar-paper`:
  - typed JSON with CSS semantics, no raw HTML/CSS. One exception (approved 2026-12-31): `codePrototypes[].html`, which may only run in an isolated iframe (`packages/schema/src/code-prototype.ts`). `codePrototypes[].url` (a running app) is loaded through lakard's container page (`packages/daemon/src/app-preview.ts`); do not frame it directly. Messages from that app (the bridge script `/viewer/app-bridge.js`, `buildAppBridge`) are untrusted and must go through `parsePrototypeMessage`;
  - every write goes through `core` ops;
  - every schema change bumps `schemaVersion` and comes with a migration.
- **Dependency direction.** `tests/dependency-direction.test.ts` forbids the viewer from depending on `@lakar/core`, `@lakar/exec` or `@lakar/icons`. AD-17 allows the viewer to depend on `render` and `codegen`; `EDGES` is extended when those packages are used. Tests that need a real sandbox go in `tests/` and import through relative paths to `packages/*/src`.
- **`/viewer/*` write routes** are protected by the Origin guard (localhost CSRF). Cross-origin requests are refused with 403.
- **Language.** Everything is in English: specs, documents, code comments, tests, commit messages, PR titles and descriptions, and UI text.
- **TypeScript strict.** The app runs locally for one user, without accounts.

## Known pitfalls

- **Windows.**
  - Directory `fsync` and `ftruncate` on an append handle are refused with `EPERM`. `store.ts` already handles this (commit `1b6b60c`).
  - The remaining Windows-only test failures: SIGTERM/SIGKILL, photo key file permissions, skill size because of CRLF, and `d:` ESM URLs. **Linux CI is the reference.**
  - Node 26 may not be in PATH. nvm installs it in `C:\Users\Fatmuh\AppData\Local\nvm\v26.5.0`. pnpm can be run with `npx -y pnpm@12.21.0`.
  - `design/lakar-ui.pen` is JSON text, so git normalizes its CRLF on Windows. This change is harmless.
- **C7 and judge sources.** They are not in the repo. CI uses `LAKAR_C7_ALLOW_MISSING_SOURCES=1`.
- **Release.**
  - `.github/workflows/release.yml`: a `v*` tag builds the installers and publishes them. `workflow_dispatch` only builds, but it can be triggered only once the workflow file is on `main`.
  - `.github/workflows/nightly.yml`: every night (01:00 WIB) + `workflow_dispatch` it calls `release.yml` with `nightly: true`: it builds the tip of `dev` and publishes a new pre-release `nightly-<ts>` (a unique tag; the repo has *immutable releases* on, so a rolling tag is impossible — tags cannot be moved, deleted or reused). The nightly `latest.json` feed is pushed to the `nightly-feed` branch after the release is published, then old `nightly-*` releases are deleted. The stable updater's `latest` pointer is not affected. New features go into `dev` first; `main` is only for stable releases tagged `v*`.
  - Stable release: create the PR into `main` from a `release/v<version>` branch (a branch off `dev`), NEVER directly from `dev` — the repo deletes the head branch after a merge, so `dev` would be deleted too (happened in v0.2.0, PR #190). Merge with a merge commit, not squash. User-facing notes are written in `apps/desktop/release-notes/v<version>.md`.
  - To test a release on another branch, add a temporary `push` trigger for that branch, then remove it in the next commit.
- **Desktop.** `desktop-check.yml` runs `cargo clippy -D warnings` and `cargo test` for PRs that touch `apps/desktop`.
- **Viewer.** The viewer uses one `/viewer/events` stream per window through `activityHub` (`packages/viewer/src/activity.ts`). Do not open your own `EventSource`, because the number of HTTP/1.1 connections per host is limited.

## Work process

- Every meaningful change is written as a BMAD spec in `_bmad-output/implementation-artifacts/spec-*.md`: intent, constraints, case matrix, Code Map, tasks and review triage. Deferred items are recorded in `deferred-work.md`.
- The BMAD v6 skills are in `.claude/skills/` and can be read as guidance by other agents.
- Branches and PRs: work on a feature branch, open a PR with an English title and description, and make sure CI is green before merging.
