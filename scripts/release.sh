#!/usr/bin/env bash
# Local Lakar release: clean tree → tag v<LAKAR_VERSION> → build → install-browser → restart the lakard service
# → wait for /status to report that version.
#   scripts/release.sh            run it
#   scripts/release.sh --dry-run  only print the steps + check results, no effects (a dirty tree is reported, not an error)
# Does not push and does not touch any unit other than lakard.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PNPM=/opt/node-26/bin/pnpm
PORT=7466
DRY=0
case "${1:-}" in
  --dry-run) DRY=1 ;;
  "") ;;
  *) echo "usage: scripts/release.sh [--dry-run]" >&2; exit 2 ;;
esac

say(){ echo "release: $*"; }
die(){ echo "release: FAILED: $*" >&2; exit 1; }
step(){ # step <n> <label> <command...>
  local n="$1" label="$2"; shift 2
  if [[ $DRY == 1 ]]; then say "[$n] $label (dry-run: $*)"; else say "[$n] $label"; "$@"; fi
}

cd "$ROOT"
VERSION="$(sed -nE "s/^export const LAKAR_VERSION = '([^']+)';.*/\1/p" packages/schema/src/version.ts)"
[[ -n "$VERSION" ]] || die "LAKAR_VERSION not found in packages/schema/src/version.ts"
TAG="v$VERSION"
HEAD="$(git rev-parse HEAD)"
say "version $VERSION (tag $TAG), HEAD ${HEAD:0:12}$([[ $DRY == 1 ]] && echo ', DRY-RUN: no effects')"

# Check 1: clean tree.
dirty="$(git status --porcelain)"
if [[ -n "$dirty" ]]; then
  n="$(wc -l <<<"$dirty" | tr -d " ")"  # BSD wc (macOS) puts spaces before the number
  if [[ $DRY == 1 ]]; then say "check tree: DIRTY ($n paths) — a real release would be refused"; else die "the tree is dirty ($n paths); commit or stash first"; fi
else
  say "check tree: clean"
fi

# Check 2: tag.
tag_commit="$(git rev-parse -q --verify "refs/tags/$TAG^{commit}" 2>/dev/null || true)"
make_tag=1
if [[ -n "$tag_commit" && "$tag_commit" != "$HEAD" ]]; then
  if [[ $DRY == 1 ]]; then say "check tag: $TAG already exists on another commit (${tag_commit:0:12}) — a real release would be refused; bump LAKAR_VERSION"
  else die "tag $TAG already exists on another commit (${tag_commit:0:12}); bump LAKAR_VERSION"; fi
  make_tag=0
elif [[ -n "$tag_commit" ]]; then
  say "check tag: $TAG already points at HEAD (not created again)"; make_tag=0
else
  say "check tag: $TAG does not exist yet"
fi

# Check 3: service.
if systemctl --user cat lakard >/dev/null 2>&1; then
  say "check service: lakard is installed, $(systemctl --user is-active lakard 2>/dev/null || true)"
elif [[ $DRY == 1 ]]; then
  say "check service: lakard is NOT installed — a real release would be refused (bash tools/lakard/install-service.sh)"
else
  die "the lakard service is not installed (bash tools/lakard/install-service.sh)"
fi

if [[ $make_tag == 1 ]]; then step 1 "tag $TAG" git tag -a "$TAG" -m "Lakar $VERSION"; else say "[1] tag $TAG (skipped)"; fi
step 2 "build" "$PNPM" build
step 3 "install-browser" bash "$ROOT/scripts/install-browser.sh"
step 4 "restart service" systemctl --user restart lakard

if [[ $DRY == 1 ]]; then
  say "[5] wait for http://127.0.0.1:$PORT/status to report version $VERSION (dry-run)"
  say "dry-run done: no tag, build, or restart was run"
  exit 0
fi
say "[5] wait for /status version $VERSION"
for _ in $(seq 1 150); do
  if out="$(curl -fsS --max-time 2 "http://127.0.0.1:$PORT/status" 2>/dev/null)" && grep -q "\"version\":\"$VERSION\"" <<<"$out"; then
    say "lakard $VERSION is active: $out"; exit 0
  fi
  sleep 0.2
done
die "/status did not report version $VERSION within 30 s (systemctl --user status lakard)"
