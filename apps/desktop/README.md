# Lakar desktop (`apps/desktop`)

Tauri v2 desktop app for Windows, macOS, and Linux. It runs `lakard` on the user's computer and shows the viewer served by that daemon. `lakard` on the VPS stays the bench/G1 target; this app is an addition.

## How it works

- **Sidecar.** The official Node 26 runtime is bundled as the `externalBin` `lakar-node`. The daemon and the MCP server ship as resources, taken from `pnpm deploy --prod` (node-linker hoisted, no symlinks) in `resources/sidecar/{daemon,mcp,viewer}`.
  - Node SEA is not used. The daemon reads many files at runtime: `@fontsource` fonts, the render dist served to the browser, the viewer dist, skills, icon data, and the quickjs wasm. SEA would need a bundler and an asset VFS, while the size would still be mostly the Node binary.
- **Render.** The app uses the Chrome or Edge already installed (`LAKAR_BROWSER_CHANNEL=auto`), without chromium-headless-shell. When neither exists, the start screen and the Connections page show a message.
- **Data.** Data is stored in the OS app-data directory (`<app-local-data>/data`). The config is at `<app-config>/config.toml` and the daemon log at `<app-log>/lakard.log`. The daemon only listens on `127.0.0.1`, on port 7466. When that port is taken, the app uses the fallback port from last time (saved in `<app-local-data>/port`), or a new free port.
- **Tray.** Closing the window only hides it, and the daemon keeps running. The tray menu has Open Lakar, Restart lakard, and Quit Lakar. Quit closes the daemon's stdin (`LAKAR_EXIT_ON_STDIN_CLOSE=1`) so it stops cleanly; the daemon also stops on its own when the app dies.
- **MCP.** The *Settings → Connections* page in the viewer shows the MCP config for harnesses. It points at the bundled `lakar-node` and MCP server, with the local daemon's `LAKAR_URL`. On AppImage (a new mount on every launch) and macOS App Translocation, the runtime + MCP server are first copied to `<app-local-data>/runtime/<version>` so the paths in the config stay valid.
- **MCP on Windows.** Windows locks a running executable, so an agent session running `lakar-node.exe` from the install directory makes the installer fail to overwrite it. For that reason the `command` of the MCP config on Windows points at a Node copy in `%LOCALAPPDATA%\id.lakar.desktop\mcp\lakar-node.exe` (env `LAKAR_MCP_NODE` to the daemon), while `args` still points at the MCP server in the install directory. The path of the copy is stable across versions. The app refreshes it when the version changes; when an agent session is still running the old copy, that file is renamed to `*.old` and deleted on the next launch. An old config that points at `%LOCALAPPDATA%\Lakar\lakar-node.exe` stays valid, but the installer stops its process during an upgrade.
- **Windows installer (NSIS).** The hook `src-tauri/windows/installer-hooks.nsh` (`bundle.windows.nsis.installerHooks`) runs `stop-lakar.ps1` before files are copied or removed. The script stops `lakar.exe` and every `lakar-node.exe` whose `ExecutablePath` is inside `$INSTDIR`, then waits up to 15 seconds until the executables are unlocked. Other Node processes and Lakar copies in other directories are not touched. The daemon gets 2 seconds to exit cleanly. When the app is running and the installer is interactive, the user is asked once with Tauri's template text. Uninstall also stops the MCP Node copy in app-data, but only when *Delete app data* is checked. The MSI does not use this hook yet; Windows Installer handles locked files through the Restart Manager dialog or by replacing them after a reboot.
- **Supervision.** When lakard stops unexpectedly, the window goes back to the start screen with a message and a Restart button.
- **Lakar Cloud / first run.** Account sign-in (Google/GitHub/magic link) is in *Settings → Connections* or the Share dialog. When `LAKAR_CLOUD_URL` is not set it defaults to `https://api.lakar.dev`; the values `off`/`none`/`false`/empty turn the cloud off completely. The first launch shows the sign-in screen once. Skip it for good with *Continue without an account* (recorded in `<app-local-data>/data/onboarding.json`); delete that file to see the welcome screen again. *Continue offline* on that screen only closes it for the current session.
- **Deep link `lakar://join`.** A web page (e.g. https://app.lakar.dev) hands over a room invite through `lakar://join?server=<ws/wss/http/https origin>&token=<room token>`. The app brings up the main window and opens `<daemon>/app/#/join?server=…&token=…`: the viewer's Join dialog is filled in, and the user still presses Join (it never connects automatically). Strict validation is in `src-tauri/src/deeplink.rs`: `server` must be an origin without path, query, or userinfo; `token` only allows `[A-Za-z0-9_-]{1,200}`. Other links are ignored (only logged to stderr, without the URL) and the window is still brought up. When the viewer is not showing yet (cold start, lakard still starting/failed/restarting), the invite is queued and opened as soon as the viewer has loaded.
  - The installer registers the scheme through `plugins.deep-link.desktop.schemes` in `tauri.conf.json` (`tauri-plugin-deep-link`). Debug builds on Windows/Linux and AppImage register at runtime (`register_all`). The `deep-link` feature of `tauri-plugin-single-instance` passes links from a second instance (Windows/Linux) to the one already running.
  - Manual test: Linux `xdg-open 'lakar://join?server=wss://sync.example.dev&token=abc'`, macOS `open '…'`, Windows `start "" "…"`.

## Local build

Prerequisites: Node 26, pnpm 12, the stable Rust toolchain, and the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for your OS.

```sh
pnpm install
pnpm build                                          # dist of daemon, mcp, render, viewer
node apps/desktop/scripts/prepare-sidecar.mjs       # deploy the sidecar + download Node (SHA256 checked)
pnpm --filter @lakar/desktop tauri build            # installers in src-tauri/target/release/bundle
pnpm --filter @lakar/desktop tauri dev              # development mode
```

`prepare-sidecar.mjs --target <triple>` prepares Node for another target, for example `x86_64-apple-darwin` on an arm64 Mac.

## Release (`.github/workflows/release.yml`)

- **Push a `v*` tag.** The workflow builds the `.msi`/`-setup.exe` (Windows x64), `.dmg` (macOS arm64 and x64, macOS 13.5 or later), and `.AppImage`/`.deb` (Linux x64) installers, then uploads them to a GitHub Release together with `SHA256SUMS.txt`. A tag that contains `-` becomes a pre-release. The app version comes from the tag when it has the form `x.y.z`.
- **Smoke test.** Every target runs `scripts/smoke-sidecar.mjs`: the bundled daemon + MCP are run as in the app (status, connections, `/app/`, `read_skill`, `icon_search`, stopping when stdin is closed).
- **Installer smoke test (Windows).** `scripts/smoke-installer.mjs` silently (`/S`) installs the last released installer (when there is one) and this build's installer. The script then starts `lakar.exe`, an MCP server from an old config, an MCP server from the stable copy, and decoy processes, and reinstalls over them. The upgrade must succeed, and only processes from the install directory may stop. Finally the script tests a silent uninstall while an MCP server is running.
- **`workflow_dispatch`.** The workflow only builds; the installers are available as run artifacts.
- **PR check.** `desktop-check.yml` runs `cargo clippy` and `cargo test` only when `apps/desktop/**` or the desktop workflows change. The main CI (`ci.yml`) does not touch Rust.

### Release notes

A stable release uses `release-notes/v<version>.md` when that file exists at the time the tag is created: for the GitHub Release body and for "What's new" in the app (`latest.json`). Without that file, and for every nightly, the notes are the automatic PR list. Write them in English for users, one change per bullet. The headings `Before you update`, `New`, `Improved`, and `Fixed` become badges on the Changelog screen (`packages/daemon/src/changelog.ts`).

### Signing (optional)

Without the secrets the build still works, unsigned. macOS uses an ad-hoc signature. Users may need to run `xattr -cr /Applications/Lakar.app` or get past SmartScreen on Windows.

| Secret | Purpose |
|---|---|
| `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD` | Developer ID certificate (.p12, base64) |
| `APPLE_SIGNING_IDENTITY` | E.g. `Developer ID Application: Name (TEAMID)` |
| `APPLE_ID`, `APPLE_PASSWORD`, `APPLE_TEAM_ID` | Notarization (app-specific password) |
| `WINDOWS_CERTIFICATE`, `WINDOWS_CERTIFICATE_PASSWORD` | Code signing certificate (.pfx, base64) |
| `TAURI_SIGNING_PRIVATE_KEY` | Updater private key (content of the minisign file). Turns on `bundle.createUpdaterArtifacts` → `*.sig` artifacts + `latest.json` |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | Updater key password (leave empty when there is none) |

## Automatic updater

The app uses `tauri-plugin-updater` with a static `latest.json` endpoint on the GitHub Release (`releases/latest/download/latest.json`, configured in `src-tauri/tauri.conf.json` `plugins.updater`). Users check for and install updates from *Settings → Updates*; a banner in Recents offers a restart once an update has been downloaded. Installing always asks for consent: there are no automatic updates without interaction.

- **Key.** The private key is created once outside the repo: `pnpm tauri signer generate -w C:\Users\Fatmuh\.lakar-updater-key\lakar-updater.key` (no password), then stored as a repo secret: `gh secret set TAURI_SIGNING_PRIVATE_KEY < lakar-updater.key` (through stdin; never echo or commit it). Back up the `.key` file somewhere safe; losing it means updates to new versions must be signed with a new key and every user has to reinstall by hand. Only the pubkey (`.key.pub`) goes into `tauri.conf.json`.
- **Release flow.** When `TAURI_SIGNING_PRIVATE_KEY` exists, the *Compose Tauri CI config* step adds `bundle.createUpdaterArtifacts` in the `ci-config.json` overlay (not in `tauri.conf.json`, so local builds without the key still work). The macOS updater artifacts (`Lakar.app.tar.gz{,.sig}`) have no version/arch in their name, so the *Collect installers* step renames them to `Lakar_<version>_<aarch64|x64>.app.tar.gz{,.sig}` (the dmg naming pattern) to keep the two darwin legs from overwriting each other when artifacts are merged. The `latest-json` job merges the `*.sig` files of the four matrix builds into `latest.json` with `scripts/make-latest-json.mjs` (mapping: `-setup.exe` → windows-x86_64, `_x64/_aarch64.app.tar.gz` → darwin-x86_64/aarch64, `.AppImage` → linux-x86_64; `.msi.sig`/`.deb.sig` are left out) and embeds `notes` from `releases/generate-notes` (best effort). The *publish* job uploads it to the Release with the installers and `*.sig`. Without the secret, this step is skipped with a warning and the release is still published; when the secret exists but no sig was produced, the `latest-json` job fails explicitly.
- **UI.** The viewer is a remote origin, so it calls the app's own commands (`app_version`, `check_update`, `download_update`, `install_update`, `relaunch_app`, `update_channel`, `set_update_channel`) through `__TAURI__.core.invoke`, not the updater's JS plugin. The app keeps the downloaded bytes so "Restart now" does not download again. On Windows, `installMode: passive` installs and restarts the app on its own.

### Update channel (Stable / Nightly)

*Settings → Updates* has a channel choice per installation (spec-update-channel):

- **Stable** (the default for release installers) uses the `releases/latest/download/latest.json` endpoint from `tauri.conf.json`.
- **Nightly** uses `raw.githubusercontent.com/fatmuh/lakar/nightly-feed/latest.json`, a file that `release.yml` pushes to the `nightly-feed` branch every night. It points at the newest `nightly-<ts>` pre-release, built by `nightly.yml` from the tip of `dev`. The repo has *immutable releases* on, so `nightly-*` releases use a unique tag per build (a rolling tag is impossible: a tag cannot be moved, deleted, or reused) and `latest.json` cannot be a release asset. A nightly build carries a unique version `<highest stable +1 patch>-nightly.<UTC YYYYMMDDHHmm>` (e.g. `0.1.9-nightly.202611251800`, computed by the `meta` job in `release.yml` with `scripts/nightly-version.mjs`), so each nightly is always newer than the one before it and than the last stable. The nightly Windows leg only builds NSIS: MSI rejects non-numeric pre-releases, and the Windows updater uses `-setup.exe` anyway.
- **Storage.** The app writes the choice to `<app_config_dir>/update-channel` (plain text `stable`/`nightly`, same pattern as the `theme` file). Without the file, the channel is derived from the running version: a version with a `-nightly.` suffix → Nightly, anything else → Stable. To reset it, delete the file.
- **No downgrades.** Going back to Stable from a nightly build installs nothing until there is a stable release newer than the nightly version. Documents only migrate forward (`schemaVersion`), so an older stable daemon may not be able to read them.
- **Changing the channel** checks again right away, without a restart; a pending update is dropped (the download can be repeated). The control is disabled while a download/install is running.
