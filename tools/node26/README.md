# Node 26 for Lakar (side by side, C9)

Lakar uses Node 26 LTS + pnpm 12.21.0 installed in `/opt/node-26`.
The system Node (`/usr/bin/node`, v22) stays untouched because other apps on the VPS use it.

- Install/reinstall: `bash tools/node26/install.sh` (idempotent; official nodejs.org tarball, sha256 checked against `SHASUMS256.txt`).
- Check: `bash tools/node26/verify.sh` (exit 0 = Node 26 is ready and other apps are not affected).
  Before the next machine change, save a C9 baseline with `verify.sh --snapshot`
  (`~/.local/share/lakar/c9-baseline.txt`). After that, verify compares the machine against that baseline.
- Always call it by absolute path: `/opt/node-26/bin/node`, `/opt/node-26/bin/pnpm`.
  The `pnpm` wrapper puts `/opt/node-26/bin` first in PATH **only for its own process**,
  so `pnpm run`/`pnpm exec` use Node 26. The system PATH, shell profiles and system global npm (`/usr`) are unchanged.
- Never use `/usr/bin/npm` or the system `npm i -g` for Lakar.
- Uninstall: `rm -rf /opt/node-26`. Only caches remain outside that directory: `~/.npm/_cacache` and, once Lakar has used pnpm, the pnpm store/cache (`~/.local/share/pnpm`, `~/.cache/pnpm`). Delete them if needed.
