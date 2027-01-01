# Lakar

An AI-based design tool: a design canvas driven by AI agents over MCP, with typed JSON
documents (`.lakar.json`) that can be rendered, edited and shared.

- **Agents** design through the `lakar` MCP server → the `lakard` daemon (loopback `127.0.0.1:7466`).
- A web **viewer** (`/app/`) to look at and edit the results directly.
- **Lakar Capture** (`packages/viewer/extension`): a Chromium extension that copies web pages into Lakar as layers.
- A Tauri **desktop** app with `lakard` as a sidecar.
- **Cloud** (share links, accounts, multiplayer rooms) lives in the private repo
  [`lakar-cloud`](https://github.com/fatmuh/lakar-cloud). You can still self-host it
  with `docker compose`, free forever.

## Getting started

```sh
pnpm install
pnpm build      # required before tests or the daemon
pnpm lakard     # daemon + viewer at http://127.0.0.1:7466/app/
pnpm test       # typecheck + vitest
```

Requirements: Node ≥ 26, pnpm 12.21.0. Stable releases are tagged `v*`; daily builds are in the
`nightly` releases (from the `dev` branch).

Without installing anything: the cloud workspace at [app.lakar.dev](https://app.lakar.dev) has a
**Settings → Connections → Connect to AI** panel with one-click install links (Claude,
VS Code, Grok Build) and commands for Claude Code and Codex to the remote MCP server
`https://mcp.lakar.dev/mcp`, plus a personal access token for clients that can only
send a header. This repo is also a thin plugin marketplace ([`plugins/lakar`](plugins/lakar)) for
Claude Code (`claude plugin marketplace add fatmuh/lakar`, then
`claude plugin install lakar@lakar`), Codex and Grok Build/Cursor: it only holds
that MCP entry and one guiding skill, while the design procedure is served by the server through
the `read_skill` tool.

## Layout

| Path | Contents |
|---|---|
| `packages/schema` | Document schema + migrations (`schemaVersion`) |
| `packages/core` | Document store, ops, render ops |
| `packages/daemon` | `lakard` — HTTP daemon + playwright rendering |
| `packages/mcp` | Stdio MCP server for agents |
| `packages/viewer` | Web viewer/editor (Vite + React) |
| `apps/desktop` | Tauri desktop app |

The working rules and constraints are in [AGENTS.md](AGENTS.md); the current state of the work is in
[HANDOVER.md](HANDOVER.md).

## License

[MIT](LICENSE). The cloud service (`lakar-cloud`) is a separate repo with a different
license — the core code here is free to use for anything, including full self-hosting.
