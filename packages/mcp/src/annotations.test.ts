// MCP tool annotations (epic adopsi open-pencil story 2): `tools/list` carries readOnlyHint/destructiveHint for every
// tool according to the `TOOL_EFFECTS` table; a tool without a table row or without annotations fails the test.
import { describe, expect, it } from 'vitest';
import { isDeepStrictEqual } from 'node:util';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { TOOL_EFFECTS, createLakarMcpServer, toolAnnotations } from './index.js';

// The daemon is not contacted: tools/list does not call lakard (the session is created lazily on the first tool).
const DEAD_URL = 'http://127.0.0.1:9';

async function listTools(server: McpServer = createLakarMcpServer(DEAD_URL)) {
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await server.connect(st);
  const client = new Client({ name: 'test', version: '0' });
  await client.connect(ct);
  const { tools } = await client.listTools();
  await client.close();
  await server.close();
  return tools;
}

type ListedTool = Awaited<ReturnType<typeof listTools>>[number];

/** Annotation rule violations in the tool list (empty = passes). */
function annotationProblems(tools: readonly ListedTool[]): string[] {
  const effects: Record<string, string> = TOOL_EFFECTS;
  const problems: string[] = [];
  for (const t of tools) {
    const effect = effects[t.name];
    if (!effect) problems.push(`${t.name}: is not in TOOL_EFFECTS`);
    else if (!t.annotations) problems.push(`${t.name}: has no annotations`);
    else if (!isDeepStrictEqual(t.annotations, toolAnnotations(t.name as keyof typeof TOOL_EFFECTS))) {
      problems.push(`${t.name}: annotations ${JSON.stringify(t.annotations)} does not match the effect ${effect}`);
    }
  }
  const listed = new Set(tools.map((t) => t.name));
  for (const name of Object.keys(effects)) if (!listed.has(name)) problems.push(`${name}: is in TOOL_EFFECTS but not registered`);
  return problems;
}

describe('MCP tool annotations', () => {
  it('every tool in tools/list carries annotations matching TOOL_EFFECTS, and the table = the tool list', async () => {
    expect(annotationProblems(await listTools())).toEqual([]);
  });

  it('the effect mapping is locked: read → readOnlyHint true; write → destructiveHint only when user content is removed/overwritten', async () => {
    const byName = Object.fromEntries((await listTools()).map((t) => [t.name, t.annotations]));
    const read = ['status', 'read_skill', 'list_fonts', 'list_boards', 'list_breakpoints', 'list_documents', 'inspect', 'screenshot', 'read_prototype', 'screenshot_prototype', 'list_animation_presets', 'layout_check', 'get_interactions', 'list_flows', 'get_selection', 'icon_search', 'photo_search', 'export_code', 'export_svg', 'visual_diff', 'list_pages', 'get_current_page', 'get_page_tree', 'get_computed_styles', 'find_nodes', 'list_tokens', 'list_comments', 'analyze_colors', 'analyze_typography', 'analyze_clusters'];
    const write = ['open_doc', 'rename_document', 'move_documents', 'create_folder', 'rename_folder', 'create_board', 'create_breakpoint', 'paste', 'import_url', 'import_image', 'export', 'undo', 'switch_page', 'create_page', 'add_comment', 'reply_to_comment', 'resolve_comment', 'fix_comment', 'set_selection'];
    const destructive = ['execute', 'set_breakpoint_overrides', 'redo', 'fix_check', 'delete_comment', 'write_html', 'write_prototype', 'add_icons', 'delete_prototype', 'set_keyframes', 'set_animation', 'set_interactions'];
    expect([...read, ...write, ...destructive].sort()).toEqual(Object.keys(byName).sort());
    for (const n of read) expect(byName[n], n).toEqual({ readOnlyHint: true });
    for (const n of write) expect(byName[n], n).toEqual({ readOnlyHint: false, destructiveHint: false });
    for (const n of destructive) expect(byName[n], n).toEqual({ readOnlyHint: false, destructiveHint: true });
  });

  it('a new tool without an effect (no annotations and not in the table) is detected as a violation', async () => {
    const server = createLakarMcpServer(DEAD_URL);
    server.registerTool('new_tool', { description: 'test', inputSchema: z.object({}) }, () => ({ content: [] }));
    expect(annotationProblems(await listTools(server))).toEqual(['new_tool: is not in TOOL_EFFECTS']);
  });

  it('a registration without annotations is detected; annotations only add fields, old tool name/description/input/output stay the same', async () => {
    // Comparison server: a registerTool that drops annotations (as before this story).
    const original = McpServer.prototype.registerTool;
    const strip = function (this: McpServer, name: string, config: { annotations?: unknown }, cb: unknown) {
      return (original as (...args: unknown[]) => unknown).call(this, name, { ...config, annotations: undefined }, cb);
    };
    McpServer.prototype.registerTool = strip as unknown as typeof original;
    let bare: ListedTool[];
    try {
      bare = await listTools();
    } finally {
      McpServer.prototype.registerTool = original;
    }
    expect(annotationProblems(bare)).toEqual(bare.map((t) => `${t.name}: has no annotations`));
    const annotated = await listTools();
    expect(annotated.map((t) => ({ ...t, annotations: undefined }))).toEqual(bare);
  });

  it('toolAnnotations returns a fresh copy (the shared table cannot be changed through the result)', () => {
    const a = toolAnnotations('status');
    a.readOnlyHint = false;
    expect(toolAnnotations('status')).toEqual({ readOnlyHint: true });
  });
});
