<p align="center">
  <a href="https://lakar.dev">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset=".github/assets/banner-dark.png">
      <img src=".github/assets/banner-light.png" alt="Lakar, an open-source design tool driven by AI agents" width="100%">
    </picture>
  </a>
</p>

<p align="center">
  Your coding agent draws on a real design canvas. You watch, edit by hand and export the code.
</p>

<p align="center">
  <a href="https://github.com/fatmuh/lakar/releases/latest"><img src="https://img.shields.io/github/v/release/fatmuh/lakar?label=release&color=2563EB" alt="Latest release"></a>
  <a href="https://github.com/fatmuh/lakar/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/fatmuh/lakar/ci.yml?branch=main&label=CI" alt="CI status"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-2563EB" alt="MIT license"></a>
  <img src="https://img.shields.io/badge/platforms-macOS%20%7C%20Windows%20%7C%20Linux%20%7C%20web-2563EB" alt="Runs on macOS, Windows, Linux and the web">
</p>

<p align="center">
  <a href="https://github.com/fatmuh/lakar/releases/latest"><b>Download</b></a> ·
  <a href="https://app.lakar.dev"><b>Open in the browser</b></a> ·
  <a href="#connect-an-agent"><b>Connect an agent</b></a> ·
  <a href="https://lakar.dev"><b>Website</b></a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/editor-dark.png">
    <img src=".github/assets/editor-light.png" alt="The Lakar editor with a landing page and a mobile ticket screen on the canvas" width="100%">
  </picture>
</p>

Lakar has no prompt box. You keep using the agent you already have, such as Claude Code or Codex, and it designs through Lakar's [MCP](https://modelcontextprotocol.io) server. Files are typed JSON (`.lakar.json`), and a file stays on your computer unless you share it.

## Features

- **Design with your own agent.** Connect one of 16 coding agents and see what it reads and builds while it works.
- **Edit by hand.** Layers, auto layout, vector editing and shortcuts work much like they do in Figma.
- **Build a design system.** Use components with variants, design tokens, and breakpoint boards for other screen widths.
- **Prototype and animate.** Link boards with triggers and smart animate, add keyframes, and export motion as MP4 or WebM.
- **Put code on the canvas.** Play a live HTML prototype or your running app next to the design, and pin comments to it.
- **Work together.** Share a file by link, edit it with live cursors, and ask an agent to fix something from a comment.
- **Bring work in.** Paste layers from Figma, OpenPencil and pen.dev. Nightly builds can also import a web page from its URL.
- **Take work out.** Export React with Tailwind, CSS, Flutter, PNG and SVG.

## Get started

### Desktop app

Download the file for your system from the [latest release](https://github.com/fatmuh/lakar/releases/latest):

| System | File |
|---|---|
| macOS 13.5 or later, Apple silicon | `aarch64.dmg` |
| macOS 13.5 or later, Intel | `x64.dmg` |
| Windows | `x64-setup.exe` or `.msi` |
| Linux | `.AppImage` or `.deb` |

Lakar draws with Google Chrome or Microsoft Edge, so one of them must be installed. You sign in once, and after that your local files work offline.

<details>
<summary>macOS or Windows blocks the app</summary>

The installers are not signed with an Apple or Microsoft certificate yet.

- **macOS:** move Lakar to Applications, then run `xattr -cr /Applications/Lakar.app`.
- **Windows:** in the SmartScreen window, choose **More info**, then **Run anyway**.

Each release has a `SHA256SUMS.txt` file, so you can check your download first.

</details>

To try new features early, use a [nightly build](https://github.com/fatmuh/lakar/releases?q=nightly). It is built every day and can be unstable.

### Browser

Open [app.lakar.dev](https://app.lakar.dev) and sign in. There is nothing to install.

### Connect an agent

**Desktop app:** open **Settings → Connections** and pick your agent.

**Browser:** connect your agent to the hosted MCP server. It asks you to sign in the first time.

```sh
# Claude Code
claude mcp add --transport http lakar https://mcp.lakar.dev/mcp

# Codex
codex mcp add lakar --url https://mcp.lakar.dev/mcp
codex mcp login lakar
```

For Claude, VS Code and Grok Build there are one-click links in **Settings → Connections → Connect to AI**. There is also a [plugin](plugins/lakar) for Claude Code, Codex, Cursor and Grok Build.

Then ask for a design:

> Design a landing page for a small ferry company in Lakar, with a mobile version next to it.

## Run from source

You need Node 26 or later, pnpm 12.21.0, and Chrome or Edge.

```sh
git clone https://github.com/fatmuh/lakar.git
cd lakar
pnpm install
pnpm build
LAKAR_BROWSER_CHANNEL=auto pnpm lakard
```

Then open http://127.0.0.1:7466/app/. To build the desktop app, see [apps/desktop](apps/desktop/README.md).

### How it works

```mermaid
flowchart LR
  agent["Your agent"] -- MCP --> mcp["lakar MCP server"]
  mcp -- HTTP --> lakard["lakard<br>local daemon"]
  editor["Editor<br>desktop or browser"] <--> lakard
  lakard --> files[".lakar.json files"]
  lakard --> chrome["Chrome or Edge<br>rendering"]
```

| Path | Contents |
|---|---|
| [`packages/schema`](packages/schema) | Document schema and migrations |
| [`packages/core`](packages/core) | Document store and edit operations |
| [`packages/daemon`](packages/daemon) | `lakard`, the local HTTP daemon that stores and renders files |
| [`packages/mcp`](packages/mcp) | MCP server for agents |
| [`packages/viewer`](packages/viewer) | The editor (Vite and React) |
| [`packages/render`](packages/render), [`packages/codegen`](packages/codegen) | Document rendering and code export |
| [`apps/desktop`](apps/desktop) | Desktop app (Tauri) |
| [`plugins/lakar`](plugins/lakar) | Plugin for coding agents |

Accounts, share links and multiplayer run on a separate cloud service, which is not part of this repository.

## Contributing

Bug reports and ideas are welcome in [Issues](https://github.com/fatmuh/lakar/issues). For code:

1. Branch from `dev`. `main` only holds stable releases.
2. Read [AGENTS.md](AGENTS.md) for the rules of the codebase. They apply to people and agents.
3. Run `pnpm build` and `pnpm test`.
4. Open a pull request to `dev`, in English.

## License

[MIT](LICENSE). The cloud service has its own license.
