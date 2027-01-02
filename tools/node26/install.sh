#!/usr/bin/env bash
# Install Node 26 LTS + pnpm for Lakar in /opt/node-26, side by side with the system Node (C9).
# Idempotent. Does not touch /usr/bin/node, global system npm packages, PATH, or shell profiles.
set -euo pipefail

NODE_VERSION="v26.13.1"   # pinned; change it here only to another v26 release
PNPM_VERSION="12.21.0"
PREFIX="/opt/node-26"
ARCH="linux-arm64"
DIST="https://nodejs.org/dist/${NODE_VERSION}"
TARBALL="node-${NODE_VERSION}-${ARCH}.tar.xz"

[[ "$(uname -m)" == "aarch64" ]] || { echo "This machine is not aarch64" >&2; exit 1; }
[[ "$NODE_VERSION" == v26.* ]] || { echo "C9: /opt/node-26 is only for Node v26" >&2; exit 1; }

if [[ -x "$PREFIX/bin/node" && "$("$PREFIX/bin/node" -v)" == "$NODE_VERSION" ]]; then
  echo "Node $NODE_VERSION is already in $PREFIX"
else
  work="$(mktemp -d)"; trap 'rm -rf "$work"' EXIT
  curl -fsSL -o "$work/$TARBALL" "$DIST/$TARBALL"
  curl -fsSL -o "$work/SHASUMS256.txt" "$DIST/SHASUMS256.txt"
  (cd "$work" && grep " ${TARBALL}\$" SHASUMS256.txt | sha256sum -c -)
  rm -rf "$PREFIX.new"; mkdir -p "$PREFIX.new"
  tar -xJf "$work/$TARBALL" -C "$PREFIX.new" --strip-components=1 --no-same-owner
  rm -rf "$PREFIX"; mv "$PREFIX.new" "$PREFIX"
fi

# Every npm step uses Node 26 and the /opt/node-26 prefix explicitly
# (the system npm has prefix /usr; never use it here).
export PATH="$PREFIX/bin:/usr/bin:/bin"
PNPM_PKG="$PREFIX/lib/node_modules/pnpm"
if [[ "$("$PNPM_PKG/pnpm" -v 2>/dev/null || true)" != "$PNPM_VERSION" ]]; then
  rm -f "$PREFIX"/bin/{pnpm,pn,pnpx,pnx}   # an old wrapper would make npm fail (EEXIST)
  "$PREFIX/bin/node" "$PREFIX/bin/npm" install -g --prefix "$PREFIX" --no-fund --no-audit "pnpm@${PNPM_VERSION}"
fi

# pnpm 12 is a native binary, but it runs package scripts with the `node` from PATH,
# which on this machine is the system Node 22. The wrapper below puts
# /opt/node-26/bin first in PATH only for the pnpm process itself (the system PATH is unchanged).
for b in pnpm pn pnpx pnx; do
  rm -f "$PREFIX/bin/$b"
  printf '#!/bin/sh\nPATH="%s/bin:$PATH" exec %s/%s "$@"\n' "$PREFIX" "$PNPM_PKG" "$b" > "$PREFIX/bin/$b"
  chmod 755 "$PREFIX/bin/$b"
done

echo "node $("$PREFIX/bin/node" -v), pnpm $("$PREFIX/bin/pnpm" -v) in $PREFIX"
