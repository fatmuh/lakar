// Daftar tim akun ini (spec-teams), dibagi sidebar, menu file, dan halaman tim. Dimuat saat pertama dipakai, lalu
// dimuat ulang oleh pemanggil (`refreshTeams`) dan setiap kali status sign-in berubah (stream `/viewer/events`).
import { useEffect, useSyncExternalStore } from 'react';
import { activityHub } from './activity';
import { api, ApiError, OfflineError, type TeamList, type TeamRole } from './api';
import { errorText } from './api';

let state: TeamList | undefined;
let seq = 0;
const listeners = new Set<() => void>();

/** Muat ulang daftar tim. Gagal sementara (sync server tak terjangkau) → daftar terakhir dipertahankan. */
export function refreshTeams(): Promise<void> {
  const mine = ++seq;
  return api.listTeams().then(
    (next) => {
      if (mine !== seq) return;
      state = next;
      for (const l of listeners) l();
    },
    () => {},
  );
}

/** Sync server punya fitur tim (daftar dimuat ulang dulu); tidak terjawab → dianggap ada. */
export const teamsAvailable = (): Promise<boolean> => refreshTeams().then(() => state?.available !== false);

/** Khusus tes: lupakan daftar. */
export function resetTeams(): void {
  seq++;
  state = undefined;
}

function subscribe(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

/** Daftar tim; undefined selama belum pernah terjawab. */
export function useTeams(): TeamList | undefined {
  const value = useSyncExternalStore(subscribe, () => state);
  useEffect(() => {
    void refreshTeams();
    return activityHub.listen({
      onEvent: (e) => {
        if (e.type === 'auth') void refreshTeams();
      },
    });
  }, []);
  return value;
}

/** Peran yang boleh menambah dan mengubah file tim. */
export const canEditTeam = (role: TeamRole): boolean => role !== 'viewer';

export const ROLE_TEXT: Record<TeamRole, string> = { owner: 'Owner', editor: 'Can edit', viewer: 'Can view' };

/** Aksi tim untuk memilih teks error. */
export type TeamOp = 'create' | 'join' | 'addFile' | 'openFile' | 'file' | 'manage' | 'member' | 'load';

/** Pesan error tim dalam bahasa Inggris (pesan server/lakard berbahasa Indonesia tidak boleh tampil di UI). */
export function teamErrorText(e: unknown, op: TeamOp): string {
  if (e instanceof OfflineError || !(e instanceof ApiError)) return errorText(e);
  switch (e.code) {
    case 'UNAUTHORIZED':
      return 'Sign in to Lakar to use teams.';
    case 'QUOTA_EXCEEDED':
      if (op === 'create') return 'You’ve reached the team limit: 3 at a time, and 30 in total counting deleted ones.';
      if (op === 'join') return 'This team is full. Ask the owner to make room, then try again.';
      return 'This team has reached its file limit: 25 at a time, and 100 in total counting deleted ones.';
    case 'NOT_FOUND':
      if (op === 'join') return 'This invite link has expired or was turned off. Ask for a new one.';
      if (op === 'openFile' || op === 'file') return 'This file is no longer in the team.';
      if (op === 'addFile') return 'This file or team no longer exists.';
      if (op === 'member') return 'This person is no longer in the team.';
      return 'This team no longer exists, or you’re no longer a member.';
    case 'FORBIDDEN':
      if (op === 'openFile') return 'You no longer have access to this file.';
      return op === 'manage' || op === 'member' ? 'Only the team owner can do this.' : 'You don’t have permission to do this in this team.';
    case 'CONFLICT':
      if (op === 'join') return 'This invite is for a different Lakar server than the one you’re signed in to.';
      // Retryable = file terus disunting selama dipindah; sisanya file yang memang bukan milik lokal.
      if (op === 'addFile') return e.extra.retryable === true ? 'This file kept changing while it was being moved. Wait for the edits to finish, then try again.' : 'Only your own files can be moved to a team.';
      return 'This changed in another window. Reload and try again.';
    case 'VERSION_MISMATCH':
      return 'This file was made with a newer version of Lakar. Update Lakar to open it.';
    case 'SCHEMA_INVALID':
      // Nama file selalu sah saat dipindah, jadi penolakan di sini berarti versi dokumen dan cloud berbeda.
      if (op === 'addFile') return 'Lakar Cloud runs a different version than this app, so it can’t take this file yet. Update Lakar, or try again later.';
      if (op === 'file') return 'That name isn’t valid. Use 1 to 200 characters.';
      return op === 'create' || op === 'manage' ? 'That name isn’t valid. Use 1 to 80 characters.' : 'Lakar rejected this request. Reload and try again.';
    default:
      return 'Can’t reach the Lakar sync server. Check your connection and try again.';
  }
}
