// Plain JSON object guard shared by core and exec. No IO.

/** Non-null object that is not an array (JSON value `{...}`). */
export const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
