// Shared AD-11 error builder for daemon routes. Message and hint are chosen by the caller (text the agent sees).
import { LakarError, type ErrorCode } from '@lakar/schema';

/** NOT_FOUND without retry. */
export const notFound = (message: string, hint: string): LakarError => new LakarError('NOT_FOUND', message, { hint });

/**
 * AD-11 error code → daemon route HTTP status. Used by the global error handler (server.ts) and the
 * `ApiResult` forwarder of the room transport (rooms.ts `roomCall`).
 */
export const STATUS: Record<ErrorCode, number> = {
  SCHEMA_INVALID: 400,
  NOT_FOUND: 404,
  CONFLICT: 409,
  NO_ACTIVE_DOC: 409,
  EXEC_TIMEOUT: 422,
  EXEC_ERROR: 422,
  ICON_UNKNOWN: 422,
  TOKEN_UNKNOWN: 422,
  KEYFRAME_UNKNOWN: 422,
  FONT_MISSING: 422,
  RENDER_FAILED: 503,
  EXPORT_FAILED: 500,
  VERSION_MISMATCH: 409,
  // Used by the file transport (`lakar --file`) and routes over room documents: features that need render/network/history. 501 = not implemented.
  NOT_SUPPORTED: 501,
  // Used by the server transport (`lakar --server`) and rooms: the room token capability rejects the action (e.g. a view token writing).
  FORBIDDEN: 403,
  // Revision without a snapshot on GET /viewer/docs/:slug/screenshot?rev=n (spec-design-batch item 3).
  E_NO_SNAPSHOT: 404,
};
