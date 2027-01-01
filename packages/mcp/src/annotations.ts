// MCP tool annotations (open-pencil adoption epic story 2): one effect table per tool → `ToolAnnotations` in `tools/list`.
// Without annotations, the MCP specification assumes a tool writes and destroys (readOnlyHint false, destructiveHint true), so
// a harness cannot grant read permission automatically. A new tool must have a row here: the `toolAnnotations` argument is typed
// `ToolName` (a name outside the table fails typecheck), and the `tools/list` test (annotations.test.ts) rejects a tool that is
// not in the table or registered without `annotations: toolAnnotations(...)`.
import type { ToolAnnotations } from '@modelcontextprotocol/server';

/**
 * Effect of a tool on the environment:
 * - `read`: does not change documents, files, or session state visible to the user.
 * - `write`: changes something but does not delete or overwrite user content (only adds, export files, session).
 * - `destructive`: can delete or overwrite user content (nodes already in the document).
 */
export type ToolEffect = 'read' | 'write' | 'destructive';

export const TOOL_EFFECTS = {
  status: 'read',
  // List of installed fonts (family + weight + style) for choosing typography before writing.
  list_fonts: 'read',
  read_skill: 'read',
  list_boards: 'read',
  list_breakpoints: 'read',
  // Adds a skeleton board; only an empty board is reused, user content is not overwritten.
  create_board: 'write',
  // Adds one new breakpoint board; user content is not overwritten.
  create_breakpoint: 'write',
  // Overwrites/removes overrides on an existing breakpoint.
  set_breakpoint_overrides: 'destructive',
  list_documents: 'read',
  // File management: names and folders only, design content is untouched and nothing is deleted.
  rename_document: 'write',
  move_documents: 'write',
  create_folder: 'write',
  rename_folder: 'write',
  inspect: 'read',
  screenshot: 'read',
  list_animation_presets: 'read',
  get_interactions: 'read',
  list_flows: 'read',
  layout_check: 'read',
  get_selection: 'read',
  // Only changes the canvas selection (in memory state; the document is untouched). The user can override it.
  set_selection: 'write',
  icon_search: 'read',
  // `replace:true` overwrites icon drawings already in use.
  add_icons: 'destructive',
  // Only searches the photo providers; the import happens when the photo is used through execute.
  photo_search: 'read',
  // Writes a new asset file in <dataDir>/assets/ (by content hash); design content is untouched.
  import_image: 'write',
  // File content is returned in the response; nothing is written to disk.
  export_code: 'read',
  export_svg: 'read',
  visual_diff: 'read',
  // Switches the session's active document or creates a new document.
  open_doc: 'write',
  // Only adds new nodes.
  paste: 'write',
  // Writes HTML as new layers; replace mode can delete the selected node.
  write_html: 'destructive',
  // Code prototype on the canvas: rewrites the HTML/JS of an existing prototype; removes it.
  write_prototype: 'destructive',
  read_prototype: 'read',
  delete_prototype: 'destructive',
  screenshot_prototype: 'read',
  // Adds one board with the import result; http(s) fetch only on explicit request (anti SSRF in the daemon).
  import_url: 'write',
  // Writes a PNG in <dataDir>/exports/, not design content.
  export: 'write',
  // Only reverts this session's steps; another rev after them → CONFLICT, so user edits are untouched. What is
  // removed are only nodes added by this session, and content changed by the step returns to the previous version.
  undo: 'write',
  // Free JS: can delete or change any node.
  set_keyframes: 'destructive',
  set_animation: 'destructive',
  set_interactions: 'destructive',
  execute: 'destructive',
  // Repeats an execute/paste step; an execute step can delete or overwrite user nodes (unlike undo).
  redo: 'destructive',
  // Overwrites properties of existing nodes (static annotation: dryRun does not change it).
  fix_check: 'destructive',
  list_pages: 'read',
  get_current_page: 'read',
  get_page_tree: 'read',
  // Read only perception (spec-perceptual-parity): effective node values, cross document queries, token introspection.
  get_computed_styles: 'read',
  find_nodes: 'read',
  list_tokens: 'read',
  // Only changes session state (active page), not the document.
  switch_page: 'write',
  // Adds a new page; user content is not deleted/overwritten.
  create_page: 'write',
  list_comments: 'read',
  // Read only design audit (story 9.6): color frequency, text styles, repeated structures.
  analyze_colors: 'read',
  analyze_typography: 'read',
  analyze_clusters: 'read',
  // Adds a new comment thread/message; user nodes are not deleted/overwritten.
  add_comment: 'write',
  reply_to_comment: 'write',
  // Changes the thread status (resolved/open), idempotent.
  resolve_comment: 'write',
  // Closes a fix request (mailbox) on a thread: status + one result message; user nodes are not deleted/overwritten.
  fix_comment: 'write',
  // Permanently removes a comment thread from the document.
  delete_comment: 'destructive',
} as const satisfies Record<string, ToolEffect>;

export type ToolName = keyof typeof TOOL_EFFECTS;

const ANNOTATIONS: Record<ToolEffect, ToolAnnotations> = {
  read: { readOnlyHint: true },
  write: { readOnlyHint: false, destructiveHint: false },
  destructive: { readOnlyHint: false, destructiveHint: true },
};

/** MCP annotations for tool `name`, derived from `TOOL_EFFECTS` (a fresh copy per call). */
export function toolAnnotations(name: ToolName): ToolAnnotations {
  return { ...ANNOTATIONS[TOOL_EFFECTS[name]] };
}
