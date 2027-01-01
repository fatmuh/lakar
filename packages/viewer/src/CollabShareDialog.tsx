// Live collaboration Share dialog (Figma-style Share button): local file → `@lakar/sync` room through `POST /viewer/rooms/create`,
// then an invite link with "can edit" (edit token) or "can view" (viewToken) access. A room already joined → link
// from `GET /viewer/rooms/:slug/share`. The "Snapshot link" tab switches to the read-only snapshot share dialog (ShareDialog).
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { api, ApiError, errorText, type RoomShare } from './api';
import { useDocName, useDocTeam } from './docNames';
import { CONNECTIONS_HASH, docHash, joinLink, teamHash } from './files';
import { Icon } from './icons';
import { Modal } from './NewFileDialog';
import { Select } from './Select';

export type ShareTab = 'collab' | 'snapshot';
export type LinkAccess = 'edit' | 'view';
/** One person in the room for the "People with access" list (self + peers). */
export type SharePerson = { key: string; name: string; access: LinkAccess; kind: 'human' | 'agent'; color?: string; self?: boolean };

/** sessionStorage key: room slug whose Share dialog is reopened after the file moved into a room (new Viewer). */
export const REOPEN_SHARE_KEY = 'lakar.viewer.reopenShare';

/** Top tabs of the Share dialog: live collaboration or read-only snapshot. */
export function ShareTabs({ tab, onChange }: { tab: ShareTab; onChange: (t: ShareTab) => void }): ReactElement {
  return (
    <div className="share-tabs" role="tablist" aria-label="Share options">
      <button type="button" role="tab" aria-selected={tab === 'collab'} className={tab === 'collab' ? 'on' : ''} onClick={() => onChange('collab')}>
        Collaborate
      </button>
      <button type="button" role="tab" aria-selected={tab === 'snapshot'} className={tab === 'snapshot' ? 'on' : ''} onClick={() => onChange('snapshot')}>
        Snapshot link
      </button>
    </div>
  );
}

/** Link access option texts. */
const ACCESS_TEXT: Record<LinkAccess, { label: string; desc: string }> = {
  edit: { label: 'can edit', desc: 'Edit layers, comment, and see everyone live.' },
  view: { label: 'can view', desc: 'See the file and everyone live, without editing.' },
};

/** Credential error (snapshot share pattern): 401/UNAUTHORIZED, or EXPORT_FAILED with a "sign in" hint. */
function needsSignIn(e: unknown): boolean {
  if (!(e instanceof ApiError)) return false;
  if (e.status === 401 || e.code === 'UNAUTHORIZED') return true;
  return e.code === 'EXPORT_FAILED' && /auth|cloud_key|sign.?in/i.test(`${e.message} ${e.hint}`);
}

export function CollabShareDialog({
  slug,
  isRoom,
  people,
  initialAccess = 'edit',
  onTab,
  onClose,
}: {
  /** Link access chosen when the dialog opened (kept after the file moves into a room). */
  initialAccess?: LinkAccess;
  slug: string;
  /** This document is a joined room (the link exists); false = a local file that can be moved into a room. */
  isRoom: boolean;
  /** People in the room (self first); empty for a local file. */
  people: readonly SharePerson[];
  onTab: (t: ShareTab) => void;
  onClose: () => void;
}): ReactElement {
  const [share, setShare] = useState<RoomShare | undefined>(undefined);
  const [phase, setPhase] = useState<'loading' | 'ready' | 'creating'>(isRoom ? 'loading' : 'ready');
  const [error, setError] = useState<{ text: string; signIn: boolean; unsupported: boolean } | undefined>(undefined);
  const [access, setAccess] = useState<LinkAccess>(initialAccess);
  const [copied, setCopied] = useState(false);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(copyTimer.current), []);

  const fail = (e: unknown) =>
    setError({ text: errorText(e), signIn: needsSignIn(e), unsupported: e instanceof ApiError && e.code === 'NOT_SUPPORTED' });

  useEffect(() => {
    if (!isRoom) return;
    let alive = true;
    api.roomShare(slug).then(
      (s) => {
        if (!alive) return;
        setShare(s);
        // View-only participants can only share view links.
        setAccess((a) => (a === 'view' ? (s.viewToken ? 'view' : 'edit') : s.editToken ? 'edit' : 'view'));
        setPhase('ready');
      },
      (e: unknown) => {
        if (!alive) return;
        fail(e);
        setPhase('ready');
      },
    );
    return () => {
      alive = false;
    };
  }, [slug, isRoom]);

  const create = async () => {
    setPhase('creating');
    setError(undefined);
    try {
      const s = await api.createRoom(slug);
      // The room appears as a new document: open it there and show this dialog again with its link.
      try {
        sessionStorage.setItem(REOPEN_SHARE_KEY, `${s.slug}\n${access}`);
      } catch {
        // session storage unavailable: the dialog is not reopened automatically
      }
      location.hash = docHash(s.slug);
    } catch (e) {
      fail(e);
      setPhase('ready');
    }
  };

  const token = share ? (access === 'edit' ? share.editToken : share.viewToken) : undefined;
  // Room file display name → cosmetic path segment of the web link (`/r/My-Landing-Page#t=…`).
  const docName = useDocName(share?.slug ?? slug);
  const link = share && token ? joinLink(share.server, token, docName) : undefined;
  const docTeam = useDocTeam(slug);
  const team = share?.team ?? (isRoom ? docTeam : undefined);
  const canEditLink = share?.editToken !== undefined;
  const canViewLink = share?.viewToken !== undefined;

  const copy = async () => {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => setCopied(false), 1600);
    } catch {
      setError({ text: 'Could not copy. Select the link and copy it manually.', signIn: false, unsupported: false });
    }
  };

  const accessPicker = (
    <div className="share-access">
      <span>Anyone with the link</span>
      <Select<LinkAccess>
        value={access}
        aria-label="Link access"
        align="end"
        menuWidth={264}
        onChange={(v) => {
          setAccess(v);
          setCopied(false);
        }}
        options={(['edit', 'view'] as const).map((v) => ({
          value: v,
          label: ACCESS_TEXT[v].label,
          description: ACCESS_TEXT[v].desc,
          disabled: share !== undefined && !(v === 'edit' ? canEditLink : canViewLink),
        }))}
      />
    </div>
  );

  return (
    <Modal label="Share" onClose={onClose} className="share-dialog collab-share">
      <div className="share-head">
        <div className="modal-text">
          <h2>Share “{docName}”</h2>
        </div>
        <button type="button" className="icon-btn share-close" aria-label="Close" onClick={onClose}>
          <Icon name="x" size={16} />
        </button>
      </div>
      {/* Team files are for members only: no public snapshot link. */}
      {!team && <ShareTabs tab="collab" onChange={onTab} />}
      {error && (
        <div className="modal-error" role="alert">
          {error.unsupported ? 'Live collaboration is not set up on this machine. Set LAKAR_SYNC_URL on lakard to your sync server, then try again.' : error.signIn ? 'Sign in to Lakar Cloud to invite people to this file.' : error.text}
        </div>
      )}
      {phase === 'loading' ? (
        <div className="share-loading">
          <Icon name="loaderCircle" size={18} className="spin" />
          Loading the invite link…
        </div>
      ) : !isRoom ? (
        <>
          <div className="collab-intro">
            <span className="collab-intro-icon">
              <Icon name="radio" size={18} />
            </span>
            <div className="collab-intro-text">
              <strong>Work on this file together, live</strong>
              <span>Lakar copies this file to a shared room. Everyone with the link sees changes, cursors and selections as they happen. Your local file stays as it is. Rooms don’t keep version history yet — save important versions before sharing.</span>
            </div>
          </div>
          {accessPicker}
          <p className="share-access-desc">{ACCESS_TEXT[access].desc}</p>
          <div className="share-foot">
            <span className="share-foot-note">
              <Icon name="lock" size={12} />
              Only people with the link can join
            </span>
            {error?.signIn ? (
              <button
                type="button"
                className="btn primary"
                data-autofocus
                onClick={() => {
                  onClose();
                  location.hash = CONNECTIONS_HASH;
                }}
              >
                Sign in
              </button>
            ) : (
              <button type="button" className="btn primary" data-autofocus disabled={phase === 'creating'} onClick={() => void create()}>
                {phase === 'creating' ? 'Creating link…' : 'Create link'}
              </button>
            )}
          </div>
        </>
      ) : share ? (
        <>
          {team ? (
            // Team file: access comes from membership, so there is no link to pass to outsiders.
            <div className="collab-intro">
              <span className="collab-intro-icon">
                <Icon name="users" size={18} />
              </span>
              <div className="collab-intro-text">
                <strong>Everyone in {team.name} can open this file</strong>
                <span>
                  To share it with someone else, <a href={teamHash(team.id)}>invite them to the team</a>.
                </span>
              </div>
            </div>
          ) : (
            <>
              <div className="share-url">
                <Icon name="link" size={14} />
                <input className="input share-url-input" readOnly value={link ?? ''} aria-label="Invite link" onFocus={(e) => e.currentTarget.select()} />
                <button type="button" className="btn primary" data-autofocus disabled={!link} onClick={() => void copy()}>
                  <Icon name={copied ? 'check' : 'copy'} size={14} />
                  {copied ? 'Copied' : 'Copy link'}
                </button>
              </div>
              {accessPicker}
              <p className="share-access-desc">
                {ACCESS_TEXT[access].desc}
                {share.access === 'view' && ' You joined with view access, so you can only share a view link.'}
                {share.access === 'edit' && !canViewLink && ' Only the person who created this room can share a view-only link.'}
              </p>
            </>
          )}
          {people.length > 0 && (
            <div className="collab-people">
              <span className="field-label">People in this file</span>
              <ul>
                {people.map((p) => (
                  <li key={p.key}>
                    <span className={`peer-chip ${p.kind} ${p.color ?? 'self'}`} aria-hidden="true">
                      {p.name.trim().slice(0, 1).toUpperCase() || '?'}
                    </span>
                    <span className="collab-people-name">
                      {p.name}
                      {p.self && p.name !== 'You' && <span className="collab-people-you"> (you)</span>}
                    </span>
                    <span className="collab-people-access">{p.access === 'edit' ? 'can edit' : 'can view'}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className="share-foot">
            <span className="share-foot-note">
              <Icon name="lock" size={12} />
              {team ? 'Only team members can open it' : 'Only people with the link can join'}
            </span>
            <button type="button" className="btn" onClick={onClose}>
              Done
            </button>
          </div>
        </>
      ) : (
        <div className="share-foot">
          <span className="share-foot-note" />
          <button type="button" className="btn" data-autofocus onClick={onClose}>
            Done
          </button>
        </div>
      )}
    </Modal>
  );
}
