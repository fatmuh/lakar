#!/usr/bin/env node
// Entry of lakar-mcp (stdio). Registered through the project .mcp.json; LAKAR_URL points to lakard.
// File mode (spec-collab-cloud story 2): `lakar --file <doc>.lakar.json` or LAKAR_FILE=<path>
// runs the same tools directly on one `.lakar.json` file without lakard.
// Server mode (story 4): `lakar --server <url> --token <capabilityToken>` (or env
// LAKAR_SERVER/LAKAR_TOKEN) connects the agent to a `@lakar/sync` room over WebSocket — a local replica
// keeps the file mode semantics, changes are forwarded as ops to all room peers.
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { DEFAULT_LAKARD_URL, errorMessage } from '@lakar/schema';
import { createLakarMcpServer } from './server.js';

/** Value of `--<flag> <v>` / `--<flag>=<v>` from argv (undefined when absent). */
function argOf(flag: string, hint: string): string | undefined {
  const i = process.argv.indexOf(`--${flag}`);
  if (i !== -1) {
    const v = process.argv[i + 1];
    if (!v || v.startsWith('-')) throw new Error(`--${flag} needs a value — ${hint}`);
    return v;
  }
  const inline = process.argv.find((a) => a.startsWith(`--${flag}=`));
  if (inline) return inline.slice(`--${flag}=`.length);
  return undefined;
}

/** `--server <url>` (CLI argument) wins over `LAKAR_SERVER`; `--token`/`LAKAR_TOKEN` for the capability token. */
function serverArgs(): { url: string; token: string } | undefined {
  const url = argOf('server', 'e.g. lakar --server wss://sync.lakar.dev --token <capabilityToken>') ?? process.env.LAKAR_SERVER;
  if (url === undefined) return undefined;
  const token = argOf('token', 'e.g. lakar --token <capabilityToken> (from the create response)') ?? process.env.LAKAR_TOKEN;
  if (token === undefined) throw new Error(`--server ${url} needs the room capability token: --token <token> or env LAKAR_TOKEN`);
  return { url, token };
}

/** `--file <path>` (CLI argument) wins over `LAKAR_FILE`; both win over `LAKAR_URL`. */
function fileArg(): string | undefined {
  return argOf('file', 'e.g. lakar --file ./design.lakar.json') ?? process.env.LAKAR_FILE;
}

/** `LAKAR_MCP_TOOLS=readonly` limits the server to tools with a read effect (for review/bench harnesses). */
function toolsOpts(): { tools?: 'readonly' } {
  const v = process.env.LAKAR_MCP_TOOLS;
  if (v === undefined || v === 'all') return {};
  if (v !== 'readonly') throw new Error(`LAKAR_MCP_TOOLS must be 'readonly' or 'all', not ${JSON.stringify(v)}`);
  return { tools: 'readonly' };
}

async function buildServer(): Promise<ReturnType<typeof createLakarMcpServer>> {
  try {
    const opts = toolsOpts();
    // Mode priority: --server (live collab) > --file (one file) > lakard (default).
    const server = serverArgs();
    if (server !== undefined) {
      // Lazy import: SyncClient pulls ws + @lakar/daemon — daemon/file mode must not load it.
      const { SyncClient, maskToken } = await import('./sync-client.js');
      const s = createLakarMcpServer(new SyncClient(server.url, server.token), opts);
      console.error(`lakar: server mode ${server.url} room ${maskToken(server.token)} (render/network tools → NOT_SUPPORTED)`);
      return s;
    }
    const file = fileArg();
    if (file === undefined) return createLakarMcpServer(process.env.LAKAR_URL || DEFAULT_LAKARD_URL, opts);
    // Lazy import: FileClient pulls @lakar/daemon (DocStore/core/exec) — daemon mode must not load it.
    const { FileClient } = await import('./file-client.js');
    const s = createLakarMcpServer(new FileClient(file), opts);
    console.error(`lakar: file mode ${file} (without lakard; render tools → NOT_SUPPORTED)`);
    return s;
  } catch (e) {
    // Wrong arguments / missing or broken file → a clear startup failure (stderr; stdio stays clean for the MCP protocol).
    console.error(`lakar: ${errorMessage(e)}`);
    process.exit(1);
  }
}

await (await buildServer()).connect(new StdioServerTransport());
