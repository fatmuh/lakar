// "Join room" dialog (spec-collab-cloud story 5, simplified in spec-cloud-share-polish): one column — paste an
// invite link (web `app.lakar.dev/r/…#t=…`, old link `…/app/#/join?…`, `lakar://join?…`) or a bare token (server
// default `sync.lakar.dev`). Server and token are taken from the link automatically; participant name = the signed-in cloud account
// (filled by lakard), room title = file name from the link. `POST /viewer/rooms/join` → the `room-*` document opens at once.
// Opened through the `#/join` hash (query `?server=&token=&name=` from a deep link prefills) or the Join button on the Dashboard.
import { useState, type FormEvent } from 'react';
import { ApiError, api } from './api';
import { CONNECTIONS_HASH, docHash, teamHash } from './files';
import { Icon } from './icons';
import { DEFAULT_SYNC_SERVER, appDeepLink, parseJoinInput, teamTokenOf, webJoinLink } from './inviteLink';
import { Modal } from './NewFileDialog';
import { keepPendingInvite } from './pendingInvite';
import { inviteRoleText, useTeamInvite } from './Teams';
import { refreshTeams, teamErrorText } from './teamList';

/** Initial field value from the deep link/hash prefill: web link when the server is hosted, otherwise a deep link. */
function initialLink(server: string, token: string, title?: string): string {
  if (!server || !token) return token;
  return webJoinLink(server, token, title) ?? appDeepLink(server, token, title);
}

const hostOf = (server: string): string => {
  try {
    return new URL(server).host;
  } catch {
    return server;
  }
};

export function JoinRoomDialog({
  initialServer = '',
  initialToken = '',
  initialTitle,
  onClose,
}: {
  initialServer?: string;
  initialToken?: string;
  /** File name from the deep link (`&name=`). */
  initialTitle?: string;
  onClose: () => void;
}) {
  const [link, setLink] = useState(() => initialLink(initialServer, initialToken, initialTitle));
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const invite = parseJoinInput(link);
  const title = invite?.name ?? initialTitle;
  const invalid = link.trim().length > 0 && !invite;
  // Team invite (spec-teams): team name and role are shown first, then it can be accepted.
  const teamToken = invite ? teamTokenOf(invite) : undefined;
  const team = useTeamInvite(invite?.server, teamToken);
  const canSubmit = !submitting && invite !== undefined && (teamToken === undefined || team?.phase === 'ready');

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!invite || !canSubmit) return;
    setSubmitting(true);
    setError(null);
    if (teamToken !== undefined) {
      void api
        .acceptTeamInvite(invite.server, teamToken)
        .then(async (r) => {
          await refreshTeams();
          onClose();
          location.hash = teamHash(r.team.id);
        })
        .catch((err) => {
          setSubmitting(false);
          setError(teamErrorText(err, 'join'));
        });
      return;
    }
    void api
      .joinRoom(invite.server, invite.token, title ? { title } : {})
      .then((r) => {
        onClose();
        location.hash = docHash(r.slug);
      })
      .catch((err) => {
        setSubmitting(false);
        setError(err instanceof ApiError ? `${err.message}${err.hint ? ` ${err.hint}` : ''}` : err instanceof Error ? err.message : String(err));
      });
  };

  return (
    <Modal label="Join room" onClose={() => !submitting && onClose()}>
      <form onSubmit={submit}>
        <div className="modal-text">
          <h2>{teamToken !== undefined ? 'Join a team' : 'Join a shared file'}</h2>
          <p>{teamToken !== undefined ? 'You’ll see the team’s files here and work on them together, live.' : 'Paste the invite link someone shared with you. The file opens here and stays in sync live.'}</p>
        </div>
        <div className="field">
          <label className="field-label" htmlFor="join-link">
            Invite link
          </label>
          <input
            id="join-link"
            className="input"
            type="text"
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
            placeholder="https://app.lakar.dev/r/…"
            value={link}
            onChange={(e) => {
              setLink(e.target.value);
              setError(null);
            }}
            autoFocus
            disabled={submitting}
            aria-invalid={invalid || undefined}
            aria-describedby="join-link-hint"
          />
          <p id="join-link-hint" className={`field-hint join-link-hint${invalid ? ' danger' : ''}`} aria-live="polite">
            {invalid ? (
              'This doesn’t look like a Lakar invite link.'
            ) : teamToken !== undefined ? (
              team?.phase === 'ready' ? (
                <>
                  <Icon name="users" size={12} />
                  {`${team.name} · ${team.members} ${team.members === 1 ? 'member' : 'members'} · ${team.joined ? 'you’re already a member' : `you’ll join with “${inviteRoleText(team.role)}” access`}`}
                </>
              ) : team?.phase === 'error' ? (
                <span className="join-team-error">{team.text}</span>
              ) : (
                'Checking the invite…'
              )
            ) : invite ? (
              <>
                <Icon name="check" size={12} />
                {title ? `“${title}”` : 'Shared file'}
                {invite.server.replace(/\/+$/, '') !== DEFAULT_SYNC_SERVER && ` · ${hostOf(invite.server)}`}
              </>
            ) : (
              'You’ll join with your Lakar account name.'
            )}
          </p>
        </div>
        {error && (
          <p className="modal-error" role="alert">
            {error}
          </p>
        )}
        <div className="modal-buttons">
          <button type="button" className="btn" onClick={onClose} disabled={submitting}>
            Cancel
          </button>
          {team?.phase === 'error' && team.signIn && invite ? (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                // The invite reopens automatically after sign-in.
                keepPendingInvite({ ...invite, ...(title ? { name: title } : {}) });
                location.hash = CONNECTIONS_HASH;
              }}
            >
              Sign in
            </button>
          ) : (
            <button type="submit" className="btn btn-primary" disabled={!canSubmit}>
              {submitting ? 'Joining…' : teamToken === undefined ? 'Join' : team?.phase === 'ready' && team.joined ? 'Open team' : 'Join team'}
            </button>
          )}
        </div>
      </form>
    </Modal>
  );
}
