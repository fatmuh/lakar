// Sanitasi teks tampil yang dikontrol peer jaringan: bukan validasi keamanan HTML (React sudah
// meng-escape), tetapi pertahanan terhadap spoofing/kebingungan visual — karakter kontrol/format
// (termasuk bidi override) dibuang, whitespace dirapikan, dan panjang dibatasi konsisten.

/** Panjang nama peer untuk chip/tag/pill; sama dengan batas nama outbound (64 karakter). */
export const PEER_DISPLAY_NAME_MAX = 64;

/** Teks tampil satu baris: buang Cc/Cf, rapatkan whitespace menjadi spasi, pangkas per code point. */
export function sanitizeDisplayText(raw: string, max: number): string {
  const clean = raw
    .replace(/[\p{Cc}\p{Cf}]/gu, '')
    .replace(/\p{White_Space}+/gu, ' ')
    .trim();
  return [...clean].slice(0, max).join('').trimEnd();
}

/** Nama peer untuk tampilan; undefined bila tidak ada karakter tampak yang tersisa. */
export function sanitizePeerDisplayName(raw: string): string | undefined {
  const clean = sanitizeDisplayText(raw, PEER_DISPLAY_NAME_MAX);
  return clean || undefined;
}
