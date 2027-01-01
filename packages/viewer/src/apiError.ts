// Kelas error API viewer (AD-11) tanpa dependensi — dipisah dari `api.ts` (modul besar dengan efek samping
// top-level) agar bundle login web (`src/login/`) bisa memakai klasifikasi error yang sama tanpa menarik
// klien daemon. `api.ts` me-re-export keduanya, jadi identitas kelas tetap satu.

/** lakard (atau service sign-in) tidak bisa dihubungi (jaringan). */
export class OfflineError extends Error {}

/** Error AD-11 dari lakard (atau envelope `{ok:false,error}` yang sama dari api cloud). */
export class ApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly hint: string,
    readonly status: number,
    /** Field error tambahan dari daemon/cloud (mis. `triesLeft` OTP) — tidak pernah diperlukan ada. */
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}
