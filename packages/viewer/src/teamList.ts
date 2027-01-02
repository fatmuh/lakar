// This account's team list (spec-teams), shared by the sidebar, file menu, and team pages. Loaded on first use, then
// reloaded by callers (`refreshTeams`) and whenever the sign-in status changes (`/viewer/events` stream).
import { useEffect, useSyncExternalStore } from 'react';
import { activityHub } from './activity';
import { api, ApiError, OfflineError, type TeamList, type TeamRole } from './api';
import { errorText } from './api';

let state: TeamList | undefined;
let seq = 0;
const listeners = new Set<() => void>();

/** Reload the team list. Transient failure (sync server unreachable) → the last list is kept. */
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

/** The sync server has the team feature (list reloaded first); no answer → assumed to have it. */
export const teamsAvailable = (): Promise<boolean> => refreshTeams().then(() => state?.available !== false);

/** Tests only: forget the list. */
export function resetTeams(): void {
  seq++;
  state = undefined;
}

function subscribe(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

/** Team list; undefined while never answered. */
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

/** Roles that may add and change team files. */
export const canEditTeam = (role: TeamRole): boolean => role !== 'viewer';

export const ROLE_TEXT: Record<TeamRole, string> = { owner: 'Owner', editor: 'Can edit', viewer: 'Can view' };

/** Team action for picking the error text. */
export type TeamOp = 'create' | 'join' | 'addFile' | 'openFile' | 'file' | 'manage' | 'member' | 'load';

/** Team error messages in English (raw server/lakard messages must not show in the UI). */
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
      // Retryable = the file kept being edited while moving; the rest are files that are not local.
      if (op === 'addFile') return e.extra.retryable === true ? 'This file kept changing while it was being moved. Wait for the edits to finish, then try again.' : 'Only your own files can be moved to a team.';
      return 'This changed in another window. Reload and try again.';
    case 'VERSION_MISMATCH':
      return 'This file was made with a newer version of Lakar. Update Lakar to open it.';
    case 'SCHEMA_INVALID':
      // The name is always valid when moving, so a rejection here means the document and cloud versions differ.
      if (op === 'addFile') return 'Lakar Cloud runs a different version than this app, so it can’t take this file yet. Update Lakar, or try again later.';
      if (op === 'file') return 'That name isn’t valid. Use 1 to 200 characters.';
      return op === 'create' || op === 'manage' ? 'That name isn’t valid. Use 1 to 80 characters.' : 'Lakar rejected this request. Reload and try again.';
    default:
      return 'Can’t reach the Lakar sync server. Check your connection and try again.';
  }
}
