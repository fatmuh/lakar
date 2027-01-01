// Undangan tim yang menunggu sign-in (spec-teams). Halaman undangan web (`/r/…`) dan dialog Join menyimpannya di
// sessionStorage tab ini; App membukanya lagi begitu akun siap. Fragment URL tidak bisa dipakai untuk ini: alur sign-in
// melewati origin lain dan membuangnya.
const KEY = 'lakar.viewer.pendingInvite';

/** Hash dialog Join untuk sebuah undangan. */
export const joinHash = (invite: { server: string; token: string; name?: string }): string =>
  `#/join?server=${encodeURIComponent(invite.server)}&token=${encodeURIComponent(invite.token)}${invite.name ? `&name=${encodeURIComponent(invite.name)}` : ''}`;

export function keepPendingInvite(invite: { server: string; token: string; name?: string }): void {
  try {
    sessionStorage.setItem(KEY, joinHash(invite));
  } catch {
    // penyimpanan tidak tersedia: pengguna membuka link undangan lagi sesudah sign-in
  }
}

/** Ambil (sekali) hash Join yang tersimpan. */
export function takePendingInvite(): string | undefined {
  try {
    const hash = sessionStorage.getItem(KEY);
    sessionStorage.removeItem(KEY);
    return hash?.startsWith('#/join?') ? hash : undefined;
  } catch {
    return undefined;
  }
}
