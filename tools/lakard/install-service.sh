#!/usr/bin/env bash
# Install lakard as a systemd --user service (idempotent).
#   - writes ~/.config/systemd/user/lakard.service from the template tools/lakard/lakard.service;
#   - daemon-reload, enable --now lakard (restart when the unit changed), then waits for GET /status;
#   - refuses when 127.0.0.1:7466 is used by a process other than the lakard service;
#   - does NOT touch other units and does NOT call `loginctl enable-linger` (it only reports).
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
PORT=7466
UNIT=lakard.service
UNIT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
UNIT_FILE="$UNIT_DIR/$UNIT"
TEMPLATE="$ROOT/tools/lakard/lakard.service"
NODE=/opt/node-26/bin/node

say(){ echo "install-service: $*"; }
die(){ echo "install-service: $*" >&2; exit 1; }

[[ -x "$NODE" ]] || die "$NODE does not exist (see tools/node26/install.sh)"
[[ -f "$ROOT/packages/daemon/dist/main.js" ]] || die "there is no build yet. Run: /opt/node-26/bin/pnpm -C $ROOT build"
[[ -d "$HOME/.cache/lakar/ms-playwright" ]] || say "WARNING: the Lakar browser is not installed (bash $ROOT/scripts/install-browser.sh); the pool status will show ready 0"

main_pid(){ systemctl --user show -p MainPID --value "$UNIT" 2>/dev/null || echo 0; }

# Descendant PIDs (recursive) of $1, including $1.
descendants(){
  local pid="$1"; echo "$pid"
  local kids; kids="$(cat /proc/"$pid"/task/*/children 2>/dev/null || true)"
  for k in $kids; do descendants "$k"; done
}

# Is the port used by another process? (ss -ltnp: pid=<n>)
listeners="$(ss -ltnpH "sport = :$PORT" 2>/dev/null || true)"
if [[ -n "$listeners" ]]; then
  mp="$(main_pid)"
  owned="$( [[ "$mp" != 0 ]] && descendants "$mp" || true )"
  while read -r pid; do
    [[ -z "$pid" ]] && continue
    grep -qx "$pid" <<<"$owned" || die "port $PORT is used by a non-lakard process (pid $pid: $(tr '\0' ' ' </proc/"$pid"/cmdline 2>/dev/null)). Stop that process first; the script changes nothing."
  done < <(grep -oE 'pid=[0-9]+' <<<"$listeners" | cut -d= -f2 | sort -u)
fi

mkdir -p "$UNIT_DIR"
tmp="$(mktemp)"
trap 'rm -f "$tmp"' EXIT
sed "s|@ROOT@|$ROOT|g" "$TEMPLATE" >"$tmp"
changed=0
if [[ -f "$UNIT_FILE" ]] && cmp -s "$tmp" "$UNIT_FILE"; then
  say "unit unchanged: $UNIT_FILE"
else
  install -m 0644 "$tmp" "$UNIT_FILE"
  changed=1
  say "unit written: $UNIT_FILE"
fi

systemctl --user daemon-reload
systemctl --user enable "$UNIT" >/dev/null 2>&1 || systemctl --user enable "$UNIT"
if systemctl --user is-active -q "$UNIT"; then
  if [[ $changed == 1 ]]; then say "unit changed → restart"; systemctl --user restart "$UNIT"; else say "service is already active"; fi
else
  systemctl --user start "$UNIT"
fi

say "waiting for GET http://127.0.0.1:$PORT/status ..."
ok=0
for _ in $(seq 1 100); do
  if out="$(curl -fsS --max-time 2 "http://127.0.0.1:$PORT/status" 2>/dev/null)" && grep -q '"ok":true' <<<"$out"; then
    if grep -qE '"ready":[1-9]' <<<"$out" || grep -q '"lastError"' <<<"$out"; then ok=1; break; fi
  fi
  sleep 0.2
done
[[ $ok == 1 ]] || { systemctl --user status "$UNIT" --no-pager >&2 || true; die "lakard does not answer /status"; }
say "status: $out"
say "linger user $(id -un): $(loginctl show-user "$(id -un)" -p Linger --value 2>/dev/null || echo '?') (the script does not change it; without linger the service stops when the last login session ends)"
say "done: systemctl --user status lakard"
