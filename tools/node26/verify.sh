#!/usr/bin/env bash
# Verify story 1.1 + C9: Node 26 for Lakar exists and other apps on the VPS are not affected.
#   verify.sh                    check, then compare with the C9 baseline when there is one
#   verify.sh --snapshot         write a new C9 baseline (run BEFORE changing the machine)
set -uo pipefail
BASELINE="${HOME}/.local/share/lakar/c9-baseline.txt"

snapshot(){
  echo "node=$(/usr/bin/node -v)"
  echo "PATH=$PATH"
  /usr/bin/npm ls -g --depth=0 2>&1
  md5sum /etc/environment /etc/profile /etc/profile.d/* /etc/bash.bashrc ~/.bashrc ~/.profile ~/.bash_profile ~/.zshrc 2>/dev/null
  ls -la /usr/bin/node /usr/local/bin 2>&1
  systemctl list-units --type=service --state=running --no-legend | awk '{print $1,$3,$4}'
  # lakard* units (the Lakar service, story 12) are left out of the snapshot; checked explicitly below.
  systemctl --user list-units --type=service --state=running --no-legend | awk '{print $1,$3,$4}' | grep -v '^lakard'
  docker ps --format '{{.Names}} {{.Status}}' 2>/dev/null | sed 's/Up .*/Up/'
  for name in n8n-mcp hostinger-dns-mcp; do pgrep -f "node .*${name}" >/dev/null && echo "proc $name hidup"; done
}

if [[ "${1:-}" == "--snapshot" ]]; then
  mkdir -p "$(dirname "$BASELINE")"; snapshot > "$BASELINE"; echo "C9 baseline written: $BASELINE"; exit 0
fi

fail=0
ok(){ echo "OK   $*"; }
bad(){ echo "FAIL $*"; fail=1; }
check(){ local label="$1" got="$2" want="$3"; [[ "$got" == $want ]] && ok "$label: $got" || bad "$label: '$got' (must be $want)"; }

check "/opt/node-26/bin/node -v" "$(/opt/node-26/bin/node -v 2>&1)" "v26.*"
check "/opt/node-26/bin/pnpm -v" "$(/opt/node-26/bin/pnpm -v 2>&1)" "12.21.0"
tmp="$(mktemp -d)"; printf '{"name":"t","private":true,"scripts":{"v":"node -v"}}' > "$tmp/package.json"
check "node in a pnpm run script" "$(cd "$tmp" && /opt/node-26/bin/pnpm -s run v 2>&1 | tail -1)" "v26.*"; rm -rf "$tmp"
check "/usr/bin/node -v" "$(/usr/bin/node -v 2>&1)" "v22.23.5"
check "node in PATH" "$(command -v node)" "/usr/bin/node"
check "system global npm" "$(/usr/bin/npm config get prefix 2>&1)" "/usr"
npm_g="$(/usr/bin/npm ls -g --depth=0 2>/dev/null || true)"
grep -qE '[ ─]pnpm@' <<<"$npm_g" && bad "pnpm appears in the system global npm" || ok "pnpm is not in the system global npm"
check "claude --version" "$(claude --version 2>&1 | head -1)" "*Claude Code*"
pen --help 2>&1 | grep -q 'pen.dev CLI' && ok "pen CLI runs" || bad "pen CLI does not respond"
for u in pen-desktop pen-mcp-http pen-web pen-vnc pen-novnc; do check "service $u" "$(systemctl is-active $u)" "active"; done
check "service --user t3code" "$(systemctl --user is-active t3code)" "active"
# Other MCP processes must stay alive and must not use Lakar's Node.
# (As of 2026-11-17 hermes runs both with its own Node, not /usr/bin/node.)
for name in n8n-mcp hostinger-dns-mcp; do
  pid="$(pgrep -f "node .*${name}" | head -1)"
  if [[ -z "$pid" ]]; then
    grep -qx "proc $name hidup" "$BASELINE" 2>/dev/null && bad "$name is dead (alive in the baseline)" || echo "SKIP $name: not running, and not in the baseline either"
    continue
  fi
  exe="$(readlink /proc/$pid/exe)"
  [[ "$exe" != /opt/node-26/* ]] && ok "$name (pid $pid) alive, runtime $exe" || bad "$name uses Lakar's Node: $exe"
done
# lakard service (story 12): active, only 127.0.0.1:7466 owned by MainPID (or its descendants), Lakar's Node, Restart=on-failure.
check "service --user lakard" "$(systemctl --user is-active lakard 2>&1)" "active"
lakard_pid="$(systemctl --user show -p MainPID --value lakard 2>/dev/null || echo 0)"
lakard_tree(){ local p="$1"; echo "$p"; for k in $(cat /proc/"$p"/task/*/children 2>/dev/null); do lakard_tree "$k"; done; }
listeners="$(ss -ltnpH 'sport = :7466' 2>/dev/null)"
if [[ -z "$listeners" ]]; then bad "no listener on :7466"
else
  addrs="$(awk '{print $4}' <<<"$listeners" | sort -u | tr '\n' ' ')"
  [[ "$addrs" == "127.0.0.1:7466 " ]] && ok "listener :7466 on 127.0.0.1 only" || bad "listener :7466: $addrs (must be only 127.0.0.1:7466)"
  owned="$( [[ "$lakard_pid" != 0 ]] && lakard_tree "$lakard_pid")"
  foreign=""
  for pid in $(grep -oE 'pid=[0-9]+' <<<"$listeners" | cut -d= -f2 | sort -u); do grep -qx "$pid" <<<"$owned" || foreign+="$pid "; done
  [[ -z "$foreign" ]] && ok "listener :7466 belongs to lakard (MainPID $lakard_pid)" || bad "listener :7466 belongs to another process: $foreign"
fi
lakard_exec="$(systemctl --user show -p ExecStart --value lakard 2>/dev/null)"
[[ "$lakard_exec" == *"/opt/node-26/bin/node "*"/packages/daemon/dist/main.js"* ]] && ok "lakard ExecStart uses /opt/node-26/bin/node" || bad "lakard ExecStart: $lakard_exec"
check "lakard Restart" "$(systemctl --user show -p Restart --value lakard 2>/dev/null)" "on-failure"
[[ -x /opt/pen/squashfs-root/resources/app.asar.unpacked/out/mcp-server-linux-arm64 ]] && ok "pencil MCP binary exists" || bad "pencil MCP binary is missing"

if [[ -f "$BASELINE" ]]; then
  if d="$(diff "$BASELINE" <(snapshot))"; then ok "C9 snapshot is identical to baseline $BASELINE"
  else bad "C9 snapshot differs from the baseline:"; echo "$d"; fi
else
  echo "SKIP there is no C9 baseline yet (create one with --snapshot before a change)"
fi
exit $fail
