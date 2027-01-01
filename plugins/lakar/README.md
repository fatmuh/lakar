# Lakar plugin

Connects your AI agent to the hosted Lakar workspace at `https://mcp.lakar.dev/mcp` and adds a short skill that keeps the agent on the Lakar tools. The design procedure itself comes from the server through the `read_skill` tool, so the plugin stays small and never goes stale.

You sign in with your Lakar account in the browser the first time the agent calls a Lakar tool.

## Install

**Claude Code**

```sh
claude plugin marketplace add fatmuh/lakar
claude plugin install lakar@lakar
```

**Codex**

Add this repository as a plugin marketplace (`.agents/plugins/marketplace.json`), or connect the server directly:

```sh
codex mcp add lakar --url https://mcp.lakar.dev/mcp
codex mcp login lakar
```

**Grok Build and Cursor**

Add this repository as a plugin marketplace (`.cursor-plugin/marketplace.json`).

Other clients, and one-click links for Claude, VS Code, and Grok Build, are in Settings → Connections → Connect to AI at [app.lakar.dev](https://app.lakar.dev).

## What's inside

| Path | Purpose |
|---|---|
| `.claude-plugin/plugin.json`, `.codex-plugin/plugin.json`, `.cursor-plugin/plugin.json` | Plugin manifest per host |
| `.mcp.json` (`mcp.json` for Cursor) | Remote MCP server `lakar` over HTTP |
| `skills/lakar/SKILL.md` | When to use Lakar and how to behave with it |
| `assets/icon.png` | Plugin icon |

## Links

- Website: https://lakar.dev
- Source and support: https://github.com/fatmuh/lakar
- Privacy: https://lakar.dev/privacy
- License: MIT
