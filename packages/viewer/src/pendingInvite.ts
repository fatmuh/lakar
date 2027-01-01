// Team invite waiting for sign-in (spec-teams). The web invite page (`/r/…`) and the Join dialog keep it in this tab's
// sessionStorage; App opens it again once the account is ready. The URL fragment cannot be used for this: the sign-in flow
// goes through another origin and drops it.
const KEY = 'lakar.viewer.pendingInvite';

/** Join dialog hash for an invite. */
export const joinHash = (invite: { server: string; token: string; name?: string }): string =>
  `#/join?server=${encodeURIComponent(invite.server)}&token=${encodeURIComponent(invite.token)}${invite.name ? `&name=${encodeURIComponent(invite.name)}` : ''}`;

export function keepPendingInvite(invite: { server: string; token: string; name?: string }): void {
  try {
    sessionStorage.setItem(KEY, joinHash(invite));
  } catch {
    // storage unavailable: the user opens the invite link again after signing in
  }
}

/** Take (once) the stored Join hash. */
export function takePendingInvite(): string | undefined {
  try {
    const hash = sessionStorage.getItem(KEY);
    sessionStorage.removeItem(KEY);
    return hash?.startsWith('#/join?') ? hash : undefined;
  } catch {
    return undefined;
  }
}
