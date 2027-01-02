// AD-11 error contract: code enum, response shape, LakarError. No IO.
import { z } from 'zod';

export const ErrorCode = z.enum([
  'SCHEMA_INVALID',
  'NOT_FOUND',
  'CONFLICT',
  'NO_ACTIVE_DOC',
  'EXEC_TIMEOUT',
  'EXEC_ERROR',
  'ICON_UNKNOWN',
  'TOKEN_UNKNOWN',
  'KEYFRAME_UNKNOWN',
  'FONT_MISSING',
  'RENDER_FAILED',
  'EXPORT_FAILED',
  'VERSION_MISMATCH',
  'NOT_SUPPORTED',
  'FORBIDDEN',
  // GET /viewer/docs/:slug/screenshot?rev=n (spec-design-batch item 3): a revision without a snapshot (pruned/old), 404.
  // New code only for this case; the old route stays NOT_FOUND.
  'E_NO_SNAPSHOT',
]);
export type ErrorCode = z.infer<typeof ErrorCode>;

/** `editId` (AD-7): present only when a snippet failed and can be fixed with `execute({editId, edits})`. */
export type ApiErrorBody = {
  code: ErrorCode;
  message: string;
  hint: string;
  retryable: boolean;
  editId?: string;
  /** Additive distinction inside one old `code` (e.g. URL_BLOCKED for SSRF input); does not replace `code`. */
  detailCode?: string;
};
export type ApiResult<T> = { ok: true; data: T } | { ok: false; error: ApiErrorBody };

/** AD-11 coded error. Thrown across packages, mapped to `{ok:false,error}` at the HTTP edge. */
export class LakarError extends Error {
  readonly code: ErrorCode;
  readonly hint: string;
  readonly retryable: boolean;
  readonly editId: string | undefined;
  readonly detailCode: string | undefined;
  constructor(code: ErrorCode, message: string, opts: { hint?: string; retryable?: boolean; editId?: string; detailCode?: string } = {}) {
    super(message);
    this.name = 'LakarError';
    this.code = code;
    this.hint = opts.hint ?? '';
    this.retryable = opts.retryable ?? false;
    this.editId = opts.editId;
    this.detailCode = opts.detailCode;
  }
  toBody(): ApiErrorBody {
    const body: ApiErrorBody = { code: this.code, message: this.message, hint: this.hint, retryable: this.retryable };
    if (this.editId !== undefined) body.editId = this.editId;
    if (this.detailCode !== undefined) body.detailCode = this.detailCode;
    return body;
  }
}

/**
   * Message of a thrown value: `message` when it is a string (Error, or an Error-like object), otherwise
   * `String(e)`. For a normal `Error` it is exactly `e.message`.
 */
export function errorMessage(e: unknown): string {
  const m = (e as { message?: unknown } | null | undefined)?.message;
  return typeof m === 'string' ? m : String(e);
}
