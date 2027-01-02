// Viewer API error classes (AD-11) without dependencies — split from `api.ts` (a large module with top-level side
// effects) so the web login bundle (`src/login/`) can use the same error classification without pulling in
// the daemon client. `api.ts` re-exports both, so class identity stays single.

/** lakard (or the sign-in service) cannot be reached (network). */
export class OfflineError extends Error {}

/** AD-11 error from lakard (or the same `{ok:false,error}` envelope from the cloud api). */
export class ApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly hint: string,
    readonly status: number,
    /** Extra error fields from daemon/cloud (e.g. OTP `triesLeft`) — never required to be present. */
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}
