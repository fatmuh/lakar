#!/usr/bin/env bash
# End-to-end tracer proof (story 3): Claude Code → lakar-mcp (stdio) → lakard (HTTP) → QuickJS → core → Chromium → PNG.
# When the lakard service (systemd --user) is active on 127.0.0.1:7466, that service is used (no second daemon is
# started). Otherwise lakard is started in the background (Node 26, 127.0.0.1:7466) and stopped at the end.
# Runs one paid `claude -p` with --strict-mcp-config (the global MCP config is not touched),
# then checks the result with tracer-check.mjs.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
NODE=/opt/node-26/bin/node
PORT=7466
DATA_DIR="${LAKAR_DATA_DIR:-$HOME/.local/share/lakar}"
OUT="$(mktemp -d -t lakar-tracer-XXXXXX)"
SLUG="tracer-$(date +%s)"

[[ -f "$ROOT/packages/daemon/dist/main.js" && -f "$ROOT/packages/mcp/dist/main.js" ]] || {
  echo "tracer-e2e: no build yet. Run: /opt/node-26/bin/pnpm build" >&2; exit 1; }
LAKARD_PID=""
cleanup() {
  if [[ -n "$LAKARD_PID" ]] && kill -0 "$LAKARD_PID" 2>/dev/null; then
    kill -TERM "$LAKARD_PID" 2>/dev/null || true
    wait "$LAKARD_PID" 2>/dev/null || true
  fi
}
trap cleanup EXIT

if systemctl --user is-active -q lakard 2>/dev/null && status="$(curl -fsS --max-time 3 "http://127.0.0.1:${PORT}/status" 2>/dev/null)"; then
  # lakard service: the data dir comes from /status (not LAKAR_DATA_DIR) so the checker reads the right file.
  DATA_DIR="$("$NODE" -e 'const s=JSON.parse(process.argv[1]); process.stdout.write(s.data.dataDir)' "$status")"
  echo "tracer-e2e: using the lakard service at 127.0.0.1:${PORT} (data: $DATA_DIR); output in $OUT, slug $SLUG"
else
  if ss -ltn | awk '{print $4}' | grep -qE "[:.]${PORT}\$"; then
    echo "tracer-e2e: port ${PORT} is already used by a process other than the lakard service. Stop it first." >&2; exit 1
  fi
  echo "tracer-e2e: output in $OUT, slug $SLUG"
  LAKAR_PORT=$PORT LAKAR_DATA_DIR="$DATA_DIR" "$NODE" "$ROOT/packages/daemon/dist/main.js" >"$OUT/lakard.log" 2>&1 &
  LAKARD_PID=$!
  for _ in $(seq 1 50); do
    grep -q 'listening on' "$OUT/lakard.log" 2>/dev/null && break
    kill -0 "$LAKARD_PID" 2>/dev/null || { echo "tracer-e2e: lakard died while starting:" >&2; cat "$OUT/lakard.log" >&2; exit 1; }
    sleep 0.2
  done
  grep -q 'listening on' "$OUT/lakard.log" || { echo "tracer-e2e: lakard is not ready" >&2; cat "$OUT/lakard.log" >&2; exit 1; }
  cat "$OUT/lakard.log"
fi

CODE="const b=add(null,{type:'board',name:'Tracer',x:0,y:0,width:390,height:844,screen:'mobile'}); add(b,{type:'text',name:'Title',content:'Hello from Lakar',size:32})"
PROMPT="You are testing the lakar MCP server. Do EXACTLY these steps, in order, with no other tools:
1. Call the open_doc tool with slug \"${SLUG}\".
2. Call the execute tool ONCE with description \"tracer board hello lakar\" and code exactly like this:
${CODE}
3. Call the screenshot tool with no arguments.
Then answer with one word: done."

echo "tracer-e2e: running claude -p ..."
claude_rc=0
(cd "$OUT" && timeout 600 claude -p "$PROMPT" \
  --strict-mcp-config --mcp-config "$ROOT/.mcp.json" \
  --allowedTools mcp__lakar__open_doc mcp__lakar__execute mcp__lakar__screenshot \
  --output-format stream-json --verbose) >"$OUT/stream.jsonl" 2>"$OUT/claude.stderr" || claude_rc=$?
if [[ $claude_rc -ne 0 ]]; then
  echo "tracer-e2e: claude -p exited with code $claude_rc. stderr:" >&2
  cat "$OUT/claude.stderr" >&2
fi

"$NODE" "$ROOT/scripts/tracer-check.mjs" "$OUT/stream.jsonl" "$SLUG" "$DATA_DIR" "$OUT"
