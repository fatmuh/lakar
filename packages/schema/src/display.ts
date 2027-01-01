// Sanitizes display text controlled by a network peer: not an HTML security check (React already
// escapes), but a defense against spoofing and visual confusion: control/format characters
// (bidi overrides included) are dropped, whitespace is tidied, and length is limited consistently.

/** Peer name length for chips/tags/pills; same as the outbound name limit (64 characters). */
export const PEER_DISPLAY_NAME_MAX = 64;

/** One-line display text: drop Cc/Cf, collapse whitespace into a space, cut by code point. */
export function sanitizeDisplayText(raw: string, max: number): string {
  const clean = raw
    .replace(/[\p{Cc}\p{Cf}]/gu, '')
    .replace(/\p{White_Space}+/gu, ' ')
    .trim();
  return [...clean].slice(0, max).join('').trimEnd();
}

/** Peer name for display; undefined when no visible character is left. */
export function sanitizePeerDisplayName(raw: string): string | undefined {
  const clean = sanitizeDisplayText(raw, PEER_DISPLAY_NAME_MAX);
  return clean || undefined;
}
