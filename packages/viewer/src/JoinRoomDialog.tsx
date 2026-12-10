// Dialog "Join room" (spec-collab-cloud story 5, disederhanakan di spec-cloud-share-polish): satu kolom — tempel link
// undangan (web `app.lakar.dev/r/…#t=…`, link lama `…/app/#/join?…`, `lakar://join?…`) atau token polos (server
// default `sync.lakar.dev`). Server dan token diambil otomatis dari link; nama peserta = akun cloud yang sign-in
// (diisi lakard), judul room = nama file dari link. `POST /viewer/rooms/join` → dokumen `room-*` langsung dibuka.
// Dibuka lewat hash `#/join` (query `?server=&token=&name=` dari deep link mengisi awal) atau tombol Join di Dashboard.
import { useState, type FormEvent } from 'react';
import { ApiError, api } from './api';
import { docHash } from './files';
import { Icon } from './icons';
import { DEFAULT_SYNC_SERVER, appDeepLink, parseJoinInput, webJoinLink } from './inviteLink';
import { Modal } from './NewFileDialog';

/** Nilai awal kolom dari prefill deep link/hash: link web bila server-nya hosted, selain itu deep link. */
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
  /** Nama file dari deep link (`&name=`). */
  initialTitle?: string;
  onClose: () => void;
}) {
  const [link, setLink] = useState(() => initialLink(initialServer, initialToken, initialTitle));
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const invite = parseJoinInput(link);
  const title = invite?.name ?? initialTitle;
  const invalid = link.trim().length > 0 && !invite;
  const canSubmit = !submitting && invite !== undefined;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!invite || submitting) return;
    setSubmitting(true);
    setError(null);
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
          <h2>Join a shared file</h2>
          <p>Paste the invite link someone shared with you. The file opens here and stays in sync live.</p>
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
          <button type="submit" className="btn btn-primary" disabled={!canSubmit}>
            {submitting ? 'Joining…' : 'Join'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
