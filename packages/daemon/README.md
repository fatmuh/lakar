# @lakar/daemon (lakard)

Daemon HTTP Lakar (default di 127.0.0.1): pemilik tunggal dokumen, sesi, eksekusi snippet, render + check, export.
Dijalankan sebagai systemd user service `lakard` (`tools/lakard/install-service.sh`).

- **AD terkait:** AD-1 (daemon pemilik state), AD-8 (check sebelum commit), AD-10 (font lokal), AD-11 (route +
  bentuk respons), AD-14 (loopback default; diubah AD-C3: non-loopback hanya bersama token workspace), AD-17 (sesi), AD-18 (pool render hangat).
- **Arah dependensi:** `daemon → core, exec, render, check, icons, skills` (+ schema, ports).

## Ekspor utama

- `startDaemon`, `buildServer`, `loadConfig` (`~/.config/lakar/config.toml` + env `LAKAR_*`).
- `RenderPool`, `ChromiumRenderer`, `FontRegistry`, `DocStore`, `inspectFit`, `locateNode`.

## Import from URL: site scripts

`import_scripts` in `config.toml`, or `LAKAR_IMPORT_SCRIPTS`: `auto` (default), `on` or `off`. Site scripts run in a
Chromium of their own that has no network; every file goes through `fetchPublic`. `auto` runs them only when Chromium's
process sandbox works on this machine; otherwise the page is read without its scripts. `on` runs them even without that
sandbox.

`node scripts/import-fidelity.mjs <url…>` (after `pnpm build`) imports pages and measures how many pixels differ from the
original. It writes the original, the import and the difference as pictures, to `import-fidelity/` unless `--out` is given.

## Cloud mode (AD-C3)

Semua env di bawah opsional dan hanya dibaca dari environment (bukan `config.toml`). Tanpa env ini perilaku identik
dengan desktop; satu-satunya tambahan default adalah `GET /healthz` (`{ok:true,data:{status:'ok'}}`).

| Env | Arti |
| --- | --- |
| `LAKAR_HOST` | Alamat bind: IP literal atau `localhost` saja (default `127.0.0.1`; nama host lain ditolak karena pool render tidak bisa me-resolve-nya). Alamat non-loopback (selain `127.0.0.0/8`, `::1`, `localhost`) ditolak saat start kecuali `LAKAR_WORKSPACE_TOKEN` diset. |
| `LAKAR_WORKSPACE_TOKEN` | Minimal 16 karakter ASCII terlihat. Bila diset, setiap route kecuali `GET`/`HEAD /healthz` mewajibkan `Authorization: Bearer <token>` (constant-time); tanpa/beda → 401 `UNAUTHORIZED`. Pool render ikut mengirim token ke daemon sendiri. |
| `LAKAR_PUBLIC_ORIGIN` | Origin publik (mis. `https://app.lakar.dev`, http/https tanpa path) yang diterima guard Origin tulis `/viewer/*`, di samping origin loopback. Dilaporkan `/status` dan respons `POST /sessions` sebagai `publicOrigin`; MCP memakainya untuk baris `Open in Lakar: <origin>/#/d/<slug>` di hasil tool tulis (AD-C6). Nilainya dimaksudkan sebagai origin gateway web cloud (yang menyajikan viewer di root `/`), jadi link itu hanya hidup di balik gateway tersebut — lakard sendiri menyajikan viewer di `/app/`. |
| `LAKAR_CLOUD_WORKSPACE` | `1`/`true`: `/status` menambah `cloud:true`, dan route khusus desktop (pasang MCP ke harness lokal, sign-in lewat browser lokal, `export-file` ke folder lokal) menjawab 501 `NOT_SUPPORTED`. Daftarnya di `src/cloud.ts` (`DESKTOP_ONLY_ROUTES`). Viewer menyembunyikan kontrolnya. |
| `LAKAR_MCP_PUBLIC_URL` | URL http(s) server MCP remote; dilaporkan `/status` sebagai `mcpUrl`. |
| `LAKAR_BUILD_VERSION` | Opsional; diisi image cloud (mis. `0.1.9-nightly.202612310100`). Dilaporkan `/status` sebagai `build.version`; About viewer cloud menampilkannya sebagai Version. Maks 64 karakter ASCII terlihat; kosong = tidak diset. |
| `LAKAR_BUILD_COMMIT` | Opsional; SHA git build (diisi image cloud). Dilaporkan `/status` sebagai `build.commit`; About viewer cloud menampilkannya dipotong 7 karakter. Aturan nilai sama dengan `LAKAR_BUILD_VERSION`. `build` hanya ada bila minimal satu dari keduanya diset. |

Bind wildcard (`0.0.0.0`, `::`) memakai `127.0.0.1` untuk URL internal pool render. Nilai env yang salah → gagal start
(exit 1) dengan pesan jelas; token tidak pernah dicetak.

## Batasan

- Status HTTP, bentuk `{ok, data|error}`, pesan dan hint error dilihat agen lewat mcp: ubah hanya dengan sengaja.
- Data di `~/.local/share/lakar` (docs, history, exports, assets). Setelah build: `systemctl --user restart lakard`.
- Tes Chromium butuh `bash scripts/install-browser.sh`; tes memakai port acak dan dataDir sementara.

## Tes

```bash
/opt/node-26/bin/pnpm build
/opt/node-26/bin/pnpm exec vitest run packages/daemon
```

Semua tes repo: `/opt/node-26/bin/pnpm test` (dari root).
