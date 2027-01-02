// Teams (spec-teams): "Teams" section in the sidebar, team page (`#/team/<id>`) with shared files, members dialog + invite
// links, and move file dialogs. Team file contents are always opened through lakard (`openTeamFile`), after which the file shows
// like any other document. The list refreshes periodically because other members' changes do not come through the local stream.
import { useCallback, useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { api, ApiError, OfflineError, type DocSummary, type Team, type TeamDetail, type TeamFile, type TeamInvite, type TeamInviteRole, type TeamMember } from './api';
import { copyText } from './Connections';
import { displayName } from './docNames';
import { Menu, type Item } from './FileMenu';
import { CONNECTIONS_HASH, docHash, joinLink, teamHash } from './files';
import { relativeTime } from './format';
import { useRetry } from './hooks';
import { Icon } from './icons';
import { teamInviteToken } from './inviteLink';
import { Modal } from './NewFileDialog';
import { Select } from './Select';
import { canEditTeam, refreshTeams, ROLE_TEXT, teamErrorText, teamsAvailable, useTeams, type TeamOp } from './teamList';
import { Thumb } from './Thumb';

const NAME_MAX = 80;
const TITLE_MAX = 200;
/** Team page refresh interval while visible. */
const POLL_MS = 15_000;

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const initialOf = (name: string) => name.trim().slice(0, 1).toUpperCase() || '?';

// ---- Sidebar ----

/** "Teams" section in the Dashboard sidebar; hidden when the sync server has no team feature. */
export function TeamsNav({ active }: { active: string | undefined }) {
  const list = useTeams();
  const [creating, setCreating] = useState(false);
  if (!list?.available) return null;
  return (
    <nav className="sidebar-section teams-nav" aria-label="Teams">
      <div className="nav-item static">
        <Icon name="users" size={16} />
        <span className="nav-strong">Teams</span>
        {list.teams.length > 0 && (
          <button type="button" className="icon-btn" aria-label="New team" title="New team" onClick={() => setCreating(true)}>
            <Icon name="plus" size={14} />
          </button>
        )}
      </div>
      {list.teams.map((t) => (
        <a key={t.id} className={`nav-item team-link${active === t.id ? ' active' : ''}`} href={teamHash(t.id)} aria-current={active === t.id ? 'page' : undefined} title={t.name}>
          <span className="team-mark" aria-hidden="true">
            {initialOf(t.name)}
          </span>
          <span className="team-link-name">{t.name}</span>
        </a>
      ))}
      {list.teams.length === 0 && (
        <button type="button" className="nav-item team-new" onClick={() => setCreating(true)}>
          <Icon name="plus" size={16} />
          <span>New team</span>
        </button>
      )}
      {creating && <NewTeamDialog signedIn={list.signedIn} onClose={() => setCreating(false)} />}
    </nav>
  );
}

/** Single name field dialog (new team, rename team, rename team file). */
function NameDialog({ title, text, label = 'Name', initial, max, action, busyAction, op, onSubmit, onClose }: { title: string; text?: string; label?: string; initial: string; max: number; action: string; busyAction: string; op: TeamOp; onSubmit: (name: string) => Promise<void>; onClose: () => void }) {
  const [name, setName] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const trimmed = name.trim();
  const submit = async () => {
    if (!trimmed || busy) return;
    if (trimmed === initial) return onClose();
    setBusy(true);
    setError(undefined);
    try {
      await onSubmit(trimmed);
      onClose();
    } catch (e) {
      setError(teamErrorText(e, op));
      setBusy(false);
    }
  };
  return (
    <Modal label={title} onClose={onClose} className="small">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div className="modal-text">
          <h2>{title}</h2>
          {text && <p>{text}</p>}
        </div>
        <label className="field">
          <span className="field-label">{label}</span>
          <input data-autofocus className="input" value={name} maxLength={max} autoComplete="off" onChange={(e) => setName(e.target.value)} />
        </label>
        {error && (
          <div className="modal-error" role="alert">
            {error}
          </div>
        )}
        <div className="modal-buttons">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={!trimmed || busy}>
            {busy ? busyAction : action}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function NewTeamDialog({ signedIn, onClose }: { signedIn: boolean; onClose: () => void }) {
  if (!signedIn)
    return (
      <Modal label="New team" onClose={onClose} className="small">
        <div className="modal-stack">
          <div className="modal-text">
            <h2>Sign in to create a team</h2>
            <p>Team files live in Lakar Cloud, so everyone on the team can open them from their own computer.</p>
          </div>
          <div className="modal-buttons">
            <button type="button" className="btn" onClick={onClose}>
              Cancel
            </button>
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
          </div>
        </div>
      </Modal>
    );
  return (
    <NameDialog
      title="New team"
      text="Everyone you invite sees the team’s files and works on them live."
      label="Team name"
      initial=""
      max={NAME_MAX}
      action="Create team"
      busyAction="Creating…"
      op="create"
      onSubmit={async (name) => {
        const { team } = await api.createTeam(name);
        await refreshTeams();
        location.hash = teamHash(team.id);
      }}
      onClose={onClose}
    />
  );
}

/** Confirmation of destructive actions (delete file/team, remove member, leave team). Initial focus on Cancel. */
function ConfirmDialog({ title, text, action, busyAction, op, onConfirm, onClose }: { title: string; text: string; action: string; busyAction: string; op: TeamOp; onConfirm: () => Promise<void>; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const confirm = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await onConfirm();
      onClose();
    } catch (e) {
      setError(teamErrorText(e, op));
      setBusy(false);
    }
  };
  return (
    <Modal label={title} onClose={onClose} className="small confirm" role="alertdialog">
      <div className="modal-text">
        <h2>{title}</h2>
        <p>{text}</p>
      </div>
      {error && (
        <div className="modal-error" role="alert">
          {error}
        </div>
      )}
      <div className="modal-buttons">
        <button type="button" data-autofocus className="btn" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="btn danger" disabled={busy} onClick={() => void confirm()}>
          {busy ? busyAction : action}
        </button>
      </div>
    </Modal>
  );
}

// ---- Team page ----

type PageDialog = { type: 'people' } | { type: 'add' } | { type: 'renameTeam' } | { type: 'deleteTeam' } | { type: 'leave' } | { type: 'renameFile'; file: TeamFile } | { type: 'deleteFile'; file: TeamFile };

/** Team page: shared files, members, and invites. `docs` = lakard document list (thumbnails of opened files). */
export function TeamPage({ id, docs }: { id: string; docs: readonly DocSummary[] | undefined }) {
  const [detail, setDetail] = useState<TeamDetail | undefined>(undefined);
  const [failed, setFailed] = useState<{ text: string; gone: boolean; signIn: boolean } | undefined>(undefined);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const [dialog, setDialog] = useState<PageDialog | undefined>(undefined);
  const [menu, setMenu] = useState<{ x: number; y: number; file?: TeamFile } | undefined>(undefined);
  const [opening, setOpening] = useState<string | undefined>(undefined);
  const seq = useRef(0);
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, [id]);
  const server = useTeams()?.server;

  const load = useCallback((): Promise<void> => {
    const mine = ++seq.current;
    return api.getTeam(id).then(
      (d) => {
        if (mine !== seq.current) return;
        setDetail(d);
        setFailed(undefined);
      },
      (e: unknown) => {
        if (mine !== seq.current) return;
        const gone = e instanceof ApiError && e.code === 'NOT_FOUND';
        // A transient failure does not blank a page already shown; loss of access shows right away.
        setFailed({ text: teamErrorText(e, 'load'), gone, signIn: e instanceof ApiError && e.code === 'UNAUTHORIZED' });
        if (gone) {
          setDetail(undefined);
          setDialog(undefined);
          setMenu(undefined);
          void refreshTeams();
        }
      },
    );
  }, [id]);
  useEffect(() => {
    void load();
    const timer = setInterval(() => document.visibilityState === 'visible' && void load(), POLL_MS);
    const onVisible = () => document.visibilityState === 'visible' && void load();
    document.addEventListener('visibilitychange', onVisible);
    const stop = api.onDocsChanged(() => void load());
    return () => {
      seq.current++;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      stop();
    };
  }, [load]);
  useRetry(load);

  const teamName = detail?.team.name;
  useEffect(() => {
    if (!teamName) return;
    // After the title effect in App.tsx (folder page pattern).
    const t = setTimeout(() => {
      document.title = `${teamName} · Lakar`;
    }, 0);
    return () => clearTimeout(t);
  }, [teamName]);

  const open = (file: TeamFile) => {
    if (opening) return;
    setOpening(file.id);
    setNotice(undefined);
    api.openTeamFile(id, file.id).then(
      ({ slug }) => {
        setOpening(undefined);
        // The user already moved to another page while the file was opening: do not pull them back.
        if (here.current) location.hash = docHash(slug);
      },
      (e: unknown) => {
        setOpening(undefined);
        setNotice(teamErrorText(e, 'openFile'));
        void load();
      },
    );
  };

  if (!detail)
    return (
      <section className="main team-page">
        {failed ? (
          <div className="empty-state centered">
            <span className="empty-icon">
              <Icon name={failed.gone || failed.signIn ? 'users' : 'wifiOff'} size={22} />
            </span>
            <strong>{failed.gone ? 'Team not found' : failed.signIn ? 'Sign in to open this team' : 'Can’t load this team'}</strong>
            <span className="empty-desc">{failed.text}</span>
            <div className="empty-action">
              {failed.gone ? (
                <a className="btn" href="#/">
                  Go to Recents
                </a>
              ) : failed.signIn ? (
                <a className="btn primary" href={CONNECTIONS_HASH}>
                  Sign in
                </a>
              ) : (
                <button type="button" className="btn" onClick={() => void load()}>
                  <Icon name="refresh" size={15} /> Try again
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="team-files" aria-busy="true" aria-label="Loading team">
            {[0, 1, 2].map((i) => (
              <div key={i} className="skeleton line" />
            ))}
          </div>
        )}
      </section>
    );

  const { team, members, files } = detail;
  const owner = team.role === 'owner';
  const editable = canEditTeam(team.role);
  const nameOf = new Map(members.map((m) => [m.id, m.you ? 'you' : m.name]));
  const docOf = (f: TeamFile) => (f.slug ? docs?.find((d) => d.slug === f.slug) : undefined);

  const menuItems = (): Item[] => {
    const close = (then: PageDialog) => () => {
      setMenu(undefined);
      setDialog(then);
    };
    const file = menu?.file;
    if (file)
      return [
        {
          label: 'Open',
          icon: 'arrowUpRight',
          run: () => {
            setMenu(undefined);
            open(file);
          },
        },
        ...(editable ? [{ label: 'Rename', icon: 'pencil' as const, separator: true, run: close({ type: 'renameFile', file }) }] : []),
        ...(file.canDelete ? [{ label: 'Delete', icon: 'trash' as const, danger: true, separator: !editable, run: close({ type: 'deleteFile', file }) }] : []),
      ];
    return owner
      ? [
          { label: 'Rename team', icon: 'pencil', run: close({ type: 'renameTeam' }) },
          { label: 'Delete team', icon: 'trash', danger: true, separator: true, run: close({ type: 'deleteTeam' }) },
        ]
      : [{ label: 'Leave team', icon: 'logOut', danger: true, run: close({ type: 'leave' }) }];
  };
  const menuBelow = (file?: TeamFile) => (e: MouseEvent<HTMLElement>) => {
    e.stopPropagation();
    const r = e.currentTarget.getBoundingClientRect();
    setMenu({ x: r.left, y: r.bottom + 4, ...(file ? { file } : {}) });
  };
  const addButton = (
    <button type="button" className="btn primary team-action" aria-label="Add file" onClick={() => setDialog({ type: 'add' })}>
      <Icon name="plus" size={15} />
      <span className="btn-label">Add file</span>
    </button>
  );

  return (
    <section className="main team-page">
      <div className="main-header">
        <h1 title={team.name}>{team.name}</h1>
        <button type="button" className="icon-btn" aria-label="Team actions" aria-haspopup="menu" onClick={menuBelow()}>
          <Icon name="ellipsis" size={16} />
        </button>
        <div className="spacer" />
        <button type="button" className="team-people-btn" aria-label={`${count(members.length, 'member')}. Show members`} title="Members" onClick={() => setDialog({ type: 'people' })}>
          {members.slice(0, 4).map((m) => (
            <span key={m.id} className="team-avatar" aria-hidden="true">
              {initialOf(m.name)}
            </span>
          ))}
          {members.length > 4 && (
            <span className="team-avatar more" aria-hidden="true">
              +{members.length - 4}
            </span>
          )}
        </button>
        {owner && (
          <button type="button" className="btn team-action" aria-label="Invite people" onClick={() => setDialog({ type: 'people' })}>
            <Icon name="userPlus" size={15} />
            <span className="btn-label">Invite</span>
          </button>
        )}
        {editable && addButton}
      </div>

      {(notice ?? failed?.text) && (
        <div className="notice" role="alert">
          <Icon name="alert" size={14} />
          <span>{notice ?? failed?.text}</span>
          <button
            type="button"
            className="icon-btn"
            aria-label="Dismiss"
            onClick={() => {
              setNotice(undefined);
              setFailed(undefined);
            }}
          >
            <Icon name="x" size={12} />
          </button>
        </div>
      )}

      {files.length === 0 ? (
        <div className="empty-state">
          <span className="empty-icon">
            <Icon name="users" size={22} />
          </span>
          <strong>No files in this team yet</strong>
          <span className="empty-desc">{editable ? 'Move one of your files here. Everyone on the team can open it and work on it live.' : 'Files that teammates add show up here.'}</span>
          {editable && <div className="empty-action">{addButton}</div>}
        </div>
      ) : (
        <div className="team-files" role="list" aria-label={`Files in ${team.name}`}>
          {files.map((f) => {
            const doc = docOf(f);
            const busy = opening === f.id;
            return (
              <div
                key={f.id}
                role="listitem"
                className={`team-file${menu?.file?.id === f.id ? ' menu-open' : ''}`}
                aria-busy={busy || undefined}
                onClick={() => open(f)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setMenu({ x: e.clientX, y: e.clientY, file: f });
                }}
              >
                {doc ? (
                  <Thumb doc={doc} size="mini" />
                ) : (
                  <div className="thumb mini">
                    <Icon name="board" size={14} className="thumb-icon" />
                  </div>
                )}
                <span className="team-file-text">
                  <button
                    type="button"
                    className="file-link team-file-title"
                    onClick={(e) => {
                      e.stopPropagation();
                      open(f);
                    }}
                  >
                    {f.title}
                  </button>
                  <span className="team-file-meta">
                    {busy ? 'Opening…' : `Edited ${relativeTime(f.updatedAt)}`}
                    {!busy && f.createdBy && nameOf.has(f.createdBy) && ` · Added by ${nameOf.get(f.createdBy)}`}
                  </span>
                </span>
                <button type="button" className="icon-btn more-btn" aria-label={`Actions for ${f.title}`} aria-haspopup="menu" onClick={menuBelow(f)}>
                  <Icon name="ellipsis" size={16} />
                </button>
              </div>
            );
          })}
        </div>
      )}

      {menu && <Menu key={`${menu.file?.id ?? 'team'}:${menu.x}:${menu.y}`} x={menu.x} y={menu.y} items={menuItems()} onClose={() => setMenu(undefined)} />}
      {dialog?.type === 'people' && <PeopleDialog team={team} members={members} server={server} onChanged={load} onClose={() => setDialog(undefined)} />}
      {dialog?.type === 'add' && <AddFileDialog team={team} docs={docs ?? []} onMoved={load} onClose={() => setDialog(undefined)} />}
      {dialog?.type === 'renameTeam' && (
        <NameDialog
          title="Rename team"
          label="Team name"
          initial={team.name}
          max={NAME_MAX}
          action="Rename"
          busyAction="Renaming…"
          op="manage"
          onSubmit={async (name) => {
            await api.renameTeam(id, name);
            await Promise.all([load(), refreshTeams()]);
          }}
          onClose={() => setDialog(undefined)}
        />
      )}
      {dialog?.type === 'renameFile' && (
        <NameDialog
          title="Rename file"
          initial={dialog.file.title}
          max={TITLE_MAX}
          action="Rename"
          busyAction="Renaming…"
          op="file"
          onSubmit={async (title) => {
            await api.renameTeamFile(id, dialog.file.id, title);
            await load();
          }}
          onClose={() => setDialog(undefined)}
        />
      )}
      {dialog?.type === 'deleteFile' && (
        <ConfirmDialog
          title={`Delete “${dialog.file.title}”?`}
          text="It closes for everyone on the team, and no one can open it again."
          action="Delete file"
          busyAction="Deleting…"
          op="file"
          onConfirm={async () => {
            await api.deleteTeamFile(id, dialog.file.id);
            await load();
          }}
          onClose={() => setDialog(undefined)}
        />
      )}
      {dialog?.type === 'deleteTeam' && (
        <ConfirmDialog
          title={`Delete “${team.name}”?`}
          text={`${files.length > 0 ? `Its ${count(files.length, 'file')} ${files.length === 1 ? 'is' : 'are'} deleted too, and everyone loses access.` : 'Everyone loses access to it.'} This can’t be undone.`}
          action="Delete team"
          busyAction="Deleting…"
          op="manage"
          onConfirm={async () => {
            await api.deleteTeam(id);
            await refreshTeams();
            location.hash = '#/';
          }}
          onClose={() => setDialog(undefined)}
        />
      )}
      {dialog?.type === 'leave' && (
        <ConfirmDialog
          title={`Leave “${team.name}”?`}
          text="Its files close on this computer. To come back, you need an invite link. Files you added stay with the team."
          action="Leave team"
          busyAction="Leaving…"
          op="manage"
          onConfirm={async () => {
            await api.leaveTeam(id);
            await refreshTeams();
            location.hash = '#/';
          }}
          onClose={() => setDialog(undefined)}
        />
      )}
    </section>
  );
}

// ---- Members + invitations ----

const INVITE_TEXT: Record<TeamInviteRole, { label: string; desc: string }> = {
  editor: { label: 'can edit', desc: 'Edit, add and rename team files.' },
  viewer: { label: 'can view', desc: 'Open team files and see changes live, without editing.' },
};

const expiryText = (iso: string): string => {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? `Works until ${new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}.` : '';
};

/** Invite link per role (owner only): created on request, can be replaced or turned off. */
function InviteLink({ team, server, version }: { team: Team; server: string | undefined; /** Up = the server's invite list may have changed. */ version: number }) {
  const [invites, setInvites] = useState<TeamInvite[] | undefined>(undefined);
  const [role, setRole] = useState<TeamInviteRole>('editor');
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => {
    let live = true;
    api.teamInvites(team.id).then(
      (r) => live && setInvites(r.invites),
      (e: unknown) => {
        if (!live) return;
        setInvites([]);
        setError(teamErrorText(e, 'manage'));
      },
    );
    return () => {
      live = false;
    };
  }, [team.id, version]);

  const invite = invites?.find((i) => i.role === role);
  const link = invite && server ? joinLink(server, teamInviteToken(invite.token), team.name) : undefined;
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setCopied(false);
    setError(undefined);
    try {
      await fn();
    } catch (e) {
      setError(teamErrorText(e, 'manage'));
    }
    setBusy(false);
  };
  const create = (reset: boolean) =>
    run(async () => {
      const { invite: next } = await api.createTeamInvite(team.id, role, reset);
      setInvites((l) => [...(l ?? []).filter((i) => i.role !== role), next]);
    });
  const copy = async () => {
    if (!link) return;
    try {
      await copyText(link);
      setCopied(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 1600);
    } catch {
      setError('Couldn’t copy the link. Select it and copy it manually.');
    }
  };

  return (
    <div className="team-invite">
      <div className="share-access">
        <span>Anyone with the invite link</span>
        <Select<TeamInviteRole>
          value={role}
          aria-label="Invite link access"
          align="end"
          menuWidth={264}
          onChange={(r) => {
            setRole(r);
            setCopied(false);
            setError(undefined);
          }}
          options={(['editor', 'viewer'] as const).map((r) => ({ value: r, label: INVITE_TEXT[r].label, description: INVITE_TEXT[r].desc }))}
        />
      </div>
      {link ? (
        <>
          <div className="share-url">
            <Icon name="link" size={14} />
            <input className="input share-url-input" readOnly value={link} aria-label="Invite link" onFocus={(e) => e.currentTarget.select()} />
            <button type="button" className="btn primary" onClick={() => void copy()}>
              <Icon name={copied ? 'check' : 'copy'} size={14} />
              {copied ? 'Copied' : 'Copy link'}
            </button>
          </div>
          <div className="team-invite-foot">
            <span>{expiryText(invite!.expiresAt)}</span>
            <button type="button" className="link-btn" disabled={busy} onClick={() => void create(true)}>
              Replace link
            </button>
            <button
              type="button"
              className="link-btn"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  await api.disableTeamInvite(team.id, role);
                  setInvites((l) => (l ?? []).filter((i) => i.role !== role));
                })
              }
            >
              Turn off
            </button>
          </div>
        </>
      ) : (
        <button type="button" className="btn primary" disabled={busy || invites === undefined || !server} onClick={() => void create(false)}>
          <Icon name="link" size={14} />
          {busy ? 'Creating link…' : 'Create invite link'}
        </button>
      )}
      {error && (
        <div className="modal-error" role="alert">
          {error}
        </div>
      )}
    </div>
  );
}

function PeopleDialog({ team, members, server, onChanged, onClose }: { team: Team; members: readonly TeamMember[]; server: string | undefined; onChanged: () => Promise<void>; onClose: () => void }) {
  const owner = team.role === 'owner';
  const [removing, setRemoving] = useState<TeamMember | undefined>(undefined);
  const [inviteVersion, setInviteVersion] = useState(0);
  const [error, setError] = useState<string | undefined>(undefined);
  const setRole = (m: TeamMember, role: TeamInviteRole) => {
    setError(undefined);
    api
      .setTeamRole(team.id, m.id, role)
      .then(() => {
        // Demoting to viewer turns off the editor link on the server; the shown link must disappear too.
        setInviteVersion((n) => n + 1);
        return onChanged();
      })
      .catch((e: unknown) => {
        setError(teamErrorText(e, 'member'));
        void onChanged();
      });
  };
  if (removing)
    return (
      <ConfirmDialog
        title={`Remove ${removing.name}?`}
        text="They lose access to every file in this team right away, even the ones they have open. Current invite links stop working too."
        action="Remove"
        busyAction="Removing…"
        op="member"
        onConfirm={async () => {
          await api.removeTeamMember(team.id, removing.id);
          await onChanged();
        }}
        onClose={() => setRemoving(undefined)}
      />
    );
  return (
    <Modal label="Team members" onClose={onClose} className="share-dialog team-people">
      <div className="share-head">
        <div className="modal-text">
          <h2>{owner ? `Invite people to “${team.name}”` : `People in “${team.name}”`}</h2>
        </div>
        <button type="button" className="icon-btn share-close" aria-label="Close" data-autofocus onClick={onClose}>
          <Icon name="x" size={16} />
        </button>
      </div>
      {owner && <InviteLink team={team} server={server} version={inviteVersion} />}
      <div className="collab-people">
        <span className="field-label">{count(members.length, 'member')}</span>
        <ul>
          {members.map((m) => (
            <li key={m.id}>
              <span className="team-avatar" aria-hidden="true">
                {initialOf(m.name)}
              </span>
              <span className="collab-people-name" title={m.email ?? m.name}>
                {m.name}
                {m.you && <span className="collab-people-you"> (you)</span>}
                {m.email && <span className="team-email">{m.email}</span>}
              </span>
              {owner && m.role !== 'owner' ? (
                <>
                  <Select<TeamInviteRole> value={m.role} aria-label={`Role of ${m.name}`} align="end" menuWidth={264} onChange={(r) => setRole(m, r)} options={(['editor', 'viewer'] as const).map((r) => ({ value: r, label: INVITE_TEXT[r].label, description: INVITE_TEXT[r].desc }))} />
                  <button type="button" className="icon-btn" aria-label={`Remove ${m.name}`} title="Remove from team" onClick={() => setRemoving(m)}>
                    <Icon name="x" size={14} />
                  </button>
                </>
              ) : (
                <span className="collab-people-access">{ROLE_TEXT[m.role]}</span>
              )}
            </li>
          ))}
        </ul>
      </div>
      {error && (
        <div className="modal-error" role="alert">
          {error}
        </div>
      )}
    </Modal>
  );
}

// ---- Move a file to a team ----

/** One-click choice list with a pending state, used by both move file dialogs. */
function PickList({ label, items, busy, empty, onPick }: { label: string; items: readonly { id: string; name: string; icon: ReactNode }[]; busy: string | undefined; empty: string; onPick: (id: string) => void }) {
  return (
    <div className="move-list" role="group" aria-label={label}>
      {items.map((o, i) => (
        <button key={o.id} type="button" className="move-option" disabled={busy !== undefined} aria-busy={busy === o.id || undefined} {...(i === 0 ? { 'data-autofocus': true } : {})} onClick={() => onPick(o.id)}>
          {o.icon}
          <span className="move-name">{o.name}</span>
          {busy === o.id && <span className="move-current">Moving…</span>}
        </button>
      ))}
      {items.length === 0 && <span className="move-empty">{empty}</span>}
    </div>
  );
}

const MOVE_TEXT = 'Everyone on the team can open and edit it, depending on their role. Your own copy goes to Archive.';

function MoveDialog({ title, children, error, busy, onClose }: { title: string; children: ReactNode; error: string | undefined; busy: boolean; onClose: () => void }) {
  return (
    <Modal label={title} onClose={() => !busy && onClose()} className="small move-to">
      <div className="modal-stack">
        <div className="modal-text">
          <h2>{title}</h2>
          <p>{MOVE_TEXT}</p>
        </div>
        {children}
        {error && (
          <div className="modal-error" role="alert">
            {error}
          </div>
        )}
        <div className="modal-buttons">
          <button type="button" className="btn" disabled={busy} onClick={onClose}>
            Cancel
          </button>
        </div>
      </div>
    </Modal>
  );
}

/** Team page → "Add file": pick a local file. */
function AddFileDialog({ team, docs, onMoved, onClose }: { team: Team; docs: readonly DocSummary[]; onMoved: () => Promise<void>; onClose: () => void }) {
  const [busy, setBusy] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const pick = (slug: string) => {
    setBusy(slug);
    setError(undefined);
    api.moveToTeam(team.id, slug).then(
      async () => {
        await onMoved();
        onClose();
      },
      (e: unknown) => {
        setError(teamErrorText(e, 'addFile'));
        setBusy(undefined);
      },
    );
  };
  return (
    <MoveDialog title={`Move a file to “${team.name}”`} error={error} busy={busy !== undefined} onClose={onClose}>
      <PickList label="Your files" items={docs.filter((d) => !d.remote).map((d) => ({ id: d.slug, name: displayName(d), icon: <Icon name="file" size={15} /> }))} busy={busy} empty="You don’t have any files of your own yet." onPick={pick} />
    </MoveDialog>
  );
}

/** Local file menu → "Move to team…": pick a team, then the team file opens right away on its team page. */
export function MoveToTeamDialog({ slug, name, onClose }: { slug: string; name: string; onClose: () => void }) {
  const teams = (useTeams()?.teams ?? []).filter((t) => canEditTeam(t.role));
  const [busy, setBusy] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const pick = (id: string) => {
    setBusy(id);
    setError(undefined);
    api.moveToTeam(id, slug).then(
      () => {
        onClose();
        location.hash = teamHash(id);
      },
      (e: unknown) => {
        setError(teamErrorText(e, 'addFile'));
        setBusy(undefined);
      },
    );
  };
  return (
    <MoveDialog title={`Move “${name}” to a team`} error={error} busy={busy !== undefined} onClose={onClose}>
      <PickList
        label="Your teams"
        items={teams.map((t) => ({
          id: t.id,
          name: t.name,
          icon: (
            <span className="team-mark" aria-hidden="true">
              {initialOf(t.name)}
            </span>
          ),
        }))}
        busy={busy}
        empty="You don’t have a team you can add files to."
        onPick={pick}
      />
    </MoveDialog>
  );
}

// ---- Accept an invitation (Join dialog) ----

export type TeamInviteState = { phase: 'loading' } | { phase: 'ready'; name: string; role: TeamInviteRole; members: number; joined: boolean; id: string } | { phase: 'error'; text: string; signIn: boolean };

/** Team invite contents for the Join dialog; `token` undefined → not a team invite. */
export function useTeamInvite(server: string | undefined, token: string | undefined): TeamInviteState | undefined {
  const [state, setState] = useState<TeamInviteState | undefined>(undefined);
  useEffect(() => {
    if (!server || !token) return setState(undefined);
    let live = true;
    setState({ phase: 'loading' });
    api.previewTeamInvite(server, token).then(
      (p) => live && setState({ phase: 'ready', id: p.team.id, name: p.team.name, role: p.role, members: p.members, joined: p.joined }),
      async (e: unknown) => {
        // A server without the team feature also answers 404; that is not an expired invite.
        const unsupported = e instanceof ApiError && e.code === 'NOT_FOUND' && !(await teamsAvailable());
        if (!live) return;
        setState({ phase: 'error', text: unsupported ? 'This Lakar server doesn’t support teams yet. Try again later.' : teamErrorText(e, 'join'), signIn: !(e instanceof OfflineError) && e instanceof ApiError && e.code === 'UNAUTHORIZED' });
      },
    );
    return () => {
      live = false;
    };
  }, [server, token]);
  return state;
}

export const inviteRoleText = (role: TeamInviteRole) => INVITE_TEXT[role].label;
