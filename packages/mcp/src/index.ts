export const PACKAGE = '@lakar/mcp';
export {
  createLakarMcpServer,
  EXECUTE_DESCRIPTION,
  EXECUTE_FINDING_LINES,
  EXECUTE_LANDING_REMINDER_FROM,
  EXECUTE_REMINDER_FROM,
  EXPORT_CODE_DESCRIPTION,
  EXPORT_SVG_DESCRIPTION,
  EXPORT_DESCRIPTION,
  formatExportCode,
  formatExportSvg,
  findingLines,
  formatExecute,
  formatLayoutCheck,
  formatFonts,
  formatStatus,
  GET_SELECTION_DESCRIPTION,
  IMPORT_IMAGE_DESCRIPTION,
  IMPORT_URL_DESCRIPTION,
  formatImportImage,
  INSPECT_DESCRIPTION,
  LAYOUT_CHECK_DESCRIPTION,
  LAYOUT_CHECK_FINDING_LINES,
  LIST_BOARDS_DESCRIPTION,
  LIST_DOCUMENTS_DESCRIPTION,
  OPEN_DOC_DESCRIPTION,
  OPEN_IN_LAKAR_PREFIX,
  openInLakarLine,
  PASTE_DESCRIPTION,
  PHOTO_SEARCH_DESCRIPTION,
  PHOTO_THUMBNAILS_MAX,
  READ_SKILL_DESCRIPTION,
  SERVER_INSTRUCTIONS,
  SET_SELECTION_DESCRIPTION,
  SERVER_NAME,
  SERVER_VERSION,
  STATUS_DESCRIPTION,
  type StatusData,
  type LakarMcpOptions,
  type ToolPolicy,
} from './server.js';
export { TOOL_EFFECTS, toolAnnotations, type ToolEffect, type ToolName } from './annotations.js';
export { FIX_CHECK_DESCRIPTION, FIX_CHECK_FINDING_LINES, formatFixCheck, type FixCheckData } from './fix-check.js';
export { CLIENT_NAME, DaemonClient, DaemonUnavailableError, START_HINT, VERSION_HINT, VersionMismatchError, type AgentInfo, type LakarTransport } from './client.js';
// FileClient sengaja TIDAK diekspor di sini: file-client.ts memuat @lakar/daemon (DocStore/core/exec), dan
// impor index di mode daemon tidak boleh menariknya. Dimuat malas lewat `await import('./file-client.js')`
// hanya di cabang `--file`/`LAKAR_FILE` pada main.ts; tes mengimpor './file-client.js' langsung.
// SyncClient idem (sync-client.ts memuat ws + @lakar/daemon): dimuat malas di cabang `--server`/`LAKAR_SERVER`.
