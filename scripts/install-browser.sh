#!/usr/bin/env bash
# Install chromium-headless-shell for Lakar into a cache used ONLY by Lakar (C9 a).
# Does not use --with-deps and does not call apt. Idempotent.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PNPM=/opt/node-26/bin/pnpm
export PLAYWRIGHT_BROWSERS_PATH="${LAKAR_BROWSERS_PATH:-$HOME/.cache/lakar/ms-playwright}"
if [[ "$(realpath -m -- "$PLAYWRIGHT_BROWSERS_PATH")" == "$(realpath -m -- "$HOME/.cache/ms-playwright")" ]]; then
  echo "install-browser: refusing to use ~/.cache/ms-playwright (it belongs to other apps)." >&2; exit 2
fi
mkdir -p "$PLAYWRIGHT_BROWSERS_PATH"
echo "install-browser: PLAYWRIGHT_BROWSERS_PATH=$PLAYWRIGHT_BROWSERS_PATH"
cd "$ROOT"
"$PNPM" --filter @lakar/daemon exec playwright-core install chromium-headless-shell

echo "install-browser: trying a launch..."
if "$PNPM" --filter @lakar/daemon exec node --input-type=module -e "
import { chromium } from 'playwright-core';
const b = await chromium.launch();
const p = await b.newPage();
await p.setContent('<p>ok</p>');
console.log('launch OK:', b.version());
await b.close();
"; then
  exit 0
fi

echo "install-browser: launch FAILED. Missing system libraries (ldd):" >&2
for bin in "$PLAYWRIGHT_BROWSERS_PATH"/chromium_headless_shell-*/chrome-headless-shell-*/chrome-headless-shell; do
  [[ -x "$bin" ]] || continue
  ldd "$bin" 2>&1 | grep 'not found' >&2 || echo "  (ldd $bin found no missing libraries)" >&2
done
echo "apt packages are NOT installed automatically. Ask Adam to install the right packages, then try again." >&2
exit 1
