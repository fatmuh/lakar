// Dialog Share kolaborasi live (tombol Share ala Figma): file lokal → room `@lakar/sync` lewat `POST /viewer/rooms/create`,
// lalu link undangan dengan akses "can edit" (token edit) atau "can view" (viewToken). Room yang sudah digabung → link
// dari `GET /viewer/rooms/:slug/share`. Tab "Snapshot link" berpindah ke dialog share snapshot read-only (ShareDialog).
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { api, ApiError, errorText, type RoomShare } from './api';
import { useDocName, useDocTeam } from './docNames';
import { CONNECTIONS_HASH, docHash, joinLink, teamHash } from './files';
import { Icon } from './icons';
import { Modal } from './NewFileDialog';
import { Select } from './Select';

export type ShareTab = 'collab' | 'snapshot';
export type LinkAccess = 'edit' | 'view';
/** Satu orang di room untuk daftar "People with access" (diri sendiri + peer). */
export type SharePerson = { key: string; name: string; access: LinkAccess; kind: 'human' | 'agent'; color?: string; self?: boolean };

/** Key sessionStorage: slug room yang dialog Share-nya dibuka lagi sesudah file dipindah ke room (Viewer baru). */
export const REOPEN_SHARE_KEY = 'lakar.viewer.reopenShare';

/** Tab atas dialog Share: kolaborasi live atau snapshot read-only. */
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

/** Teks pilihan akses link. */
const ACCESS_TEXT: Record<LinkAccess, { label: string; desc: string }> = {
  edit: { label: 'can edit', desc: 'Edit layers, comment, and see everyone live.' },
  view: { label: 'can view', desc: 'See the file and everyone live, without editing.' },
};

/** Error kredensial (pola share snapshot): 401/UNAUTHORIZED, atau EXPORT_FAILED dengan hint "sign in". */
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
  /** Akses link yang dipilih saat dialog dibuka (dipertahankan sesudah file dipindah ke room). */
  initialAccess?: LinkAccess;
  slug: string;
  /** Dokumen ini room yang sedang digabung (link sudah ada); false = file lokal yang bisa dipindah ke room. */
  isRoom: boolean;
  /** Orang di room (diri sendiri dulu); kosong untuk file lokal. */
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
        // Peserta view-only hanya bisa membagikan link view.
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
      // Room tampil sebagai dokumen baru: buka di sana dan tampilkan dialog ini lagi dengan link-nya.
      try {
        sessionStorage.setItem(REOPEN_SHARE_KEY, `${s.slug}\n${access}`);
      } catch {
        // penyimpanan sesi tidak tersedia: dialog tidak dibuka ulang otomatis
      }
      location.hash = docHash(s.slug);
    } catch (e) {
      fail(e);
      setPhase('ready');
    }
  };

  const token = share ? (access === 'edit' ? share.editToken : share.viewToken) : undefined;
  // Nama tampilan file room → segmen path kosmetik link web (`/r/My-Landing-Page#t=…`).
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
      {/* File tim hanya untuk anggota: tidak ada link snapshot publik. */}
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
            // File tim: akses dari keanggotaan, jadi tidak ada link yang bisa diteruskan ke orang luar.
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
