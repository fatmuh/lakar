# @lakar/mcp

The `lakar` stdio MCP server (10 v1 tools: status, read_skill, open_doc, list_boards, execute, inspect,
layout_check, screenshot, export, icon_search) that forwards to lakard over HTTP. Stateless: all state is in the
daemon, behind a sessionId.

- **Related AD:** AD-1, AD-11 (tools and error mapping), AD-17 (lazy session, retry once on 401).
- **Dependency direction:** `mcp → schema` only (does not import the daemon).

## Main exports

- `createLakarMcpServer`, `DaemonClient`, tool descriptions (`EXECUTE_DESCRIPTION`, …), `SERVER_INSTRUCTIONS`.
- Entry `dist/main.js` (`LAKAR_URL`, default `DEFAULT_LAKARD_URL`), registered in the root `.mcp.json`.

## Constraints

- Tool names, descriptions, inputSchema, and instructions are frozen for a bench round; compare with a
  `listTools` dump before/after a change.
- Description texts only use product rule language (C7).

## Tests

```bash
/opt/node-26/bin/pnpm build
/opt/node-26/bin/pnpm exec vitest run packages/mcp
```

All repo tests: `/opt/node-26/bin/pnpm test` (from the root).
