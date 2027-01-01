# @lakar/daemon (lakard)

The Lakar HTTP daemon (on 127.0.0.1 by default): the only owner of documents, sessions, snippet execution, render + check and export.
It runs as the `lakard` systemd user service (`tools/lakard/install-service.sh`).

- **Related ADs:** AD-1 (the daemon owns state), AD-8 (check before commit), AD-10 (local fonts), AD-11 (routes +
  response shapes), AD-14 (loopback by default; changed by AD-C3: non-loopback only with a workspace token), AD-17 (sessions), AD-18 (warm render pool).
- **Dependency direction:** `daemon → core, exec, render, check, icons, skills` (+ schema, ports).

## Main exports

- `startDaemon`, `buildServer`, `loadConfig` (`~/.config/lakar/config.toml` + `LAKAR_*` env).
- `RenderPool`, `ChromiumRenderer`, `FontRegistry`, `DocStore`, `inspectFit`, `locateNode`.

## Import from URL: site scripts

`import_scripts` in `config.toml`, or `LAKAR_IMPORT_SCRIPTS`: `auto` (default), `on` or `off`. Site scripts run in a
Chromium of their own that has no network; every file goes through `fetchPublic`. `auto` runs them only when Chromium's
process sandbox works on this machine; otherwise the page is read without its scripts. `on` runs them even without that
sandbox.

`node scripts/import-fidelity.mjs <url…>` (after `pnpm build`) imports pages and measures how many pixels differ from the
original. It writes the original, the import and the difference as pictures, to `import-fidelity/` unless `--out` is given.

## Cloud mode (AD-C3)

Every env variable below is optional and read only from the environment (not `config.toml`). Without them the behaviour is
the same as desktop; the only default addition is `GET /healthz` (`{ok:true,data:{status:'ok'}}`).

| Env | Meaning |
| --- | --- |
| `LAKAR_HOST` | Bind address: an IP literal or `localhost` only (default `127.0.0.1`; other host names are rejected because the render pool cannot resolve them). A non-loopback address (other than `127.0.0.0/8`, `::1`, `localhost`) is rejected at start unless `LAKAR_WORKSPACE_TOKEN` is set. |
| `LAKAR_WORKSPACE_TOKEN` | At least 16 visible ASCII characters. When set, every route except `GET`/`HEAD /healthz` requires `Authorization: Bearer <token>` (constant-time); missing or different → 401 `UNAUTHORIZED`. The render pool sends the token to its own daemon too. |
| `LAKAR_PUBLIC_ORIGIN` | Public origin (e.g. `https://app.lakar.dev`, http/https without a path) accepted by the Origin guard for `/viewer/*` writes, besides loopback origins. Reported by `/status` and the `POST /sessions` response as `publicOrigin`; MCP uses it for the `Open in Lakar: <origin>/#/d/<slug>` line in write tool results (AD-C6). It is meant to be the origin of the cloud web gateway (which serves the viewer at the root `/`), so that link only works behind that gateway — lakard itself serves the viewer at `/app/`. |
| `LAKAR_CLOUD_WORKSPACE` | `1`/`true`: `/status` adds `cloud:true`, and desktop-only routes (install MCP into a local harness, sign in through the local browser, `export-file` to a local folder) answer 501 `NOT_SUPPORTED`. The list is in `src/cloud.ts` (`DESKTOP_ONLY_ROUTES`). The viewer hides their controls. |
| `LAKAR_MCP_PUBLIC_URL` | http(s) URL of the remote MCP server; reported by `/status` as `mcpUrl`. |
| `LAKAR_BUILD_VERSION` | Optional; filled in by the cloud image (e.g. `0.1.9-nightly.202612310100`). Reported by `/status` as `build.version`; the cloud viewer's About shows it as Version. At most 64 visible ASCII characters; empty = not set. |
| `LAKAR_BUILD_COMMIT` | Optional; the build's git SHA (filled in by the cloud image). Reported by `/status` as `build.commit`; the cloud viewer's About shows it cut to 7 characters. Same value rules as `LAKAR_BUILD_VERSION`. `build` is present only when at least one of the two is set. |

A wildcard bind (`0.0.0.0`, `::`) uses `127.0.0.1` for the render pool's internal URL. A bad env value → start fails
(exit 1) with a clear message; the token is never printed.

## Constraints

- Agents see HTTP statuses, the `{ok, data|error}` shape, and error messages and hints through mcp: change them only on purpose.
- Data lives in `~/.local/share/lakar` (docs, history, exports, assets). After a build: `systemctl --user restart lakard`.
- Chromium tests need `bash scripts/install-browser.sh`; tests use a random port and a temporary dataDir.

## Tests

```bash
/opt/node-26/bin/pnpm build
/opt/node-26/bin/pnpm exec vitest run packages/daemon
```

All repo tests: `/opt/node-26/bin/pnpm test` (from the root).
