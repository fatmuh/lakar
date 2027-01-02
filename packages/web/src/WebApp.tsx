// `app.lakar.dev` web client (spec-web-client): page `/r/<name>#t=<token>[&s=<server>]` opens a Lakar Cloud
// room right in the browser. Flow: valid invite → "Open in Lakar app" / "Continue in browser" modal
// (the choice can be remembered) → guest name (once, remembered) → join the room over WebSocket → the same viewer
// editor as the desktop app, with the in-browser backend (backend.ts) on the viewer host seam.
// The `#t=…` hash stays in the address bar (the link can be copied like Figma). The viewer writes its own route hash
// (`#/p/…` Present, `#/d/…`, `#/`): read as navigation, then the invite hash is restored.
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactElement } from 'react';
import { installViewerHost } from '@lakar/viewer/src/host';
import { appDeepLink, parseInvite, teamTokenOf, type Invite } from '@lakar/viewer/src/inviteLink';
import { keepPendingInvite } from '@lakar/viewer/src/pendingInvite';
import { parseRoute } from '@lakar/viewer/src/files';
import { Modal } from '@lakar/viewer/src/NewFileDialog';
import { Viewer } from '@lakar/viewer/src/Viewer';
import { PresentView } from '@lakar/viewer/src/PresentView';
import { WebAssets, webIconPreviewUrl } from './assets';
import { WebBackend, roomSlug } from './backend';
import { WebEventBus } from './events';
import { RoomSession, roomAssetBase, type RoomFatal } from './roomSession';

/** Desktop app download page. */
export const DOWNLOAD_URL = 'https://lakar.dev/#download';
/** Stored choice: open the invite in the app or in the browser. */
export const OPEN_PREF_KEY = 'lakar.web.openWith';
/** Last guest name (shown to room peers). */
export const NAME_KEY = 'lakar.web.name';
const NAME_MAX = 40;
/** Time limit for the sync server's first welcome. */
const JOIN_TIMEOUT_MS = 20_000;

export type OpenPref = 'app' | 'browser';

const read = (key: string): string | undefined => {
  try {
    return localStorage.getItem(key) ?? undefined;
  } catch {
    return undefined;
  }
};
const write = (key: string, value: string | undefined) => {
  try {
    if (value === undefined) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // storage blocked (private mode) — the choice only applies to this session
  }
};

export const readOpenPref = (): OpenPref | undefined => {
  const v = read(OPEN_PREF_KEY);
  return v === 'app' || v === 'browser' ? v : undefined;
};

type Stage =
  | { name: 'invalid' }
  | { name: 'choose' }
  | { name: 'opening' }
  | { name: 'guest' }
  | { name: 'joining' }
  | { name: 'ready' }
  | { name: 'error'; fatal: RoomFatal };

type View = { name: 'viewer' } | { name: 'present'; flow?: string; board?: string };

function Logo({ size = 20 }: { size?: number }): ReactElement {
  return <img className="web-logo" src="/favicon.svg" width={size} height={size} alt="" aria-hidden="true" />;
}

/** Invite modal: open in the desktop app (deep link) or continue in the browser. */
function OpenChoice({ title, onApp, onBrowser }: { title: string; onApp: (remember: boolean) => void; onBrowser: (remember: boolean) => void }) {
  const [remember, setRemember] = useState(false);
  return (
    <Modal label="Open shared file" onClose={() => onBrowser(false)} className="web-choice">
      <div className="modal-text">
        <Logo size={28} />
        <h2>Open “{title}”</h2>
        <p>Use the Lakar desktop app if you have it, or keep working right here in your browser.</p>
      </div>
      <div className="web-choice-buttons">
        <button type="button" className="btn btn-primary" data-autofocus onClick={() => onApp(remember)}>
          Open in Lakar app
        </button>
        <button type="button" className="btn" onClick={() => onBrowser(remember)}>
          Continue in browser
        </button>
      </div>
      <label className="web-remember">
        <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
        Remember my choice
      </label>
      <p className="web-choice-foot">
        Don’t have the app?{' '}
        <a href={DOWNLOAD_URL} target="_blank" rel="noreferrer">
          Download Lakar
        </a>
      </p>
    </Modal>
  );
}

/** Screen after the deep link fired: the app may not be installed. */
function Opening({ title, onRetry, onBrowser }: { title: string; onRetry: () => void; onBrowser: () => void }) {
  return (
    <div className="web-center">
      <div className="web-card" role="status">
        <Logo size={32} />
        <h1>Opening “{title}” in Lakar…</h1>
        <p>Nothing happened? You may not have the desktop app yet.</p>
        <div className="web-choice-buttons">
          <a className="btn btn-primary" href={DOWNLOAD_URL} target="_blank" rel="noreferrer">
            Download Lakar
          </a>
          <button type="button" className="btn" onClick={onBrowser}>
            Continue in browser
          </button>
        </div>
        <button type="button" className="web-link-btn" onClick={onRetry}>
          Try opening the app again
        </button>
      </div>
    </div>
  );
}

/** Guest name before joining (shown to peers). */
function GuestName({ title, onJoin }: { title: string; onJoin: (name: string) => void }) {
  const [name, setName] = useState('');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const n = name.trim();
    if (n) onJoin(n.slice(0, NAME_MAX));
  };
  return (
    <Modal label="Your name" onClose={() => {}} className="web-choice">
      <form onSubmit={submit}>
        <div className="modal-text">
          <h2>Join “{title}”</h2>
          <p>Pick a name so others in the file know who you are.</p>
        </div>
        <div className="field">
          <label className="field-label" htmlFor="web-name">
            Your name
          </label>
          <input id="web-name" className="input" type="text" maxLength={NAME_MAX} autoComplete="nickname" placeholder="e.g. Alex" value={name} onChange={(e) => setName(e.target.value)} data-autofocus />
        </div>
        <div className="modal-buttons">
          <button type="submit" className="btn btn-primary" disabled={!name.trim()}>
            Join
          </button>
        </div>
      </form>
    </Modal>
  );
}

function ErrorScreen({ fatal }: { fatal: RoomFatal | 'invalid' }) {
  const title = fatal === 'invalid' ? 'This link doesn’t look right' : fatal.message;
  const hint = fatal === 'invalid' ? 'Ask the person who shared it to copy the invite link again from Share in Lakar.' : fatal.hint;
  return (
    <div className="web-center">
      <div className="web-card" role="alert">
        <Logo size={32} />
        <h1>{title}</h1>
        {hint && <p>{hint.charAt(0).toUpperCase() + hint.slice(1)}.</p>}
        <div className="web-choice-buttons">
          {fatal !== 'invalid' && fatal.code === 'VERSION_MISMATCH' ? (
            <button type="button" className="btn btn-primary" onClick={() => location.reload()}>
              Reload
            </button>
          ) : (
            <a className="btn" href="https://lakar.dev">
              Go to lakar.dev
            </a>
          )}
        </div>
      </div>
    </div>
  );
}

/** Web title bar: logo + file name + open in the app. */
function WebTitleBar({ title, invite }: { title: string; invite: Invite }) {
  return (
    <header className="titlebar web-titlebar">
      <a className="web-home" href="https://lakar.dev" aria-label="Lakar home">
        <Logo />
      </a>
      <span className="web-title" title={title}>
        {title}
      </span>
      <div className="titlebar-spacer" />
      <a className="btn web-open-app" href={appDeepLink(invite.server, invite.token, invite.name)}>
        Open in app
      </a>
    </header>
  );
}

/** Install the in-browser backend + connect the room. Called once per page. */
function connect(invite: Invite, name: string, slug: string, title: string, onFatal: (f: RoomFatal) => void): RoomSession {
  const events = new WebEventBus();
  const assets = new WebAssets();
  let backend: WebBackend | undefined;
  const room = new RoomSession(invite.server, invite.token, {
    name,
    hooks: {
      onDoc: (doc) => events.emit('change', { change: { kind: 'edit', slug, rev: doc.rev } }),
      onPeers: (peers, connected) => backend?.emitPeers(peers, connected),
      onPresence: (peerId, presence) => events.emit('presence', { presence: { slug, peerId, presence } }),
      onFatal,
    },
  });
  backend = new WebBackend({ room, slug, name: () => title, assets, events });
  installViewerHost({ kind: 'web', fetch: backend.fetch, assetBase: roomAssetBase(room.server, invite.token), EventSource: events.eventSource(), iconPreviewUrl: webIconPreviewUrl, ...(import.meta.env.DEV ? {} : { prototypeFrameUrl: '/r/_prototype' }) });
  return room;
}

/**
 * Team invite (spec-teams): needs an account, so this page only hands it to the desktop app or to the full web app
 * at `/`. There the invite opens as the Join dialog, also after signing in.
 */
function TeamInvitePage({ invite }: { invite: Invite }) {
  const title = invite.name ?? 'a team';
  const [opening, setOpening] = useState(false);
  useEffect(() => {
    document.title = `Join ${title} · Lakar`;
  }, [title]);
  const openApp = () => {
    setOpening(true);
    location.href = appDeepLink(invite.server, invite.token, invite.name);
  };
  return (
    <div className="web-center">
      <div className="web-card">
        <Logo size={32} />
        <h1>{invite.name ? `Join “${invite.name}” on Lakar` : 'Join a team on Lakar'}</h1>
        <p>{opening ? 'Opening the Lakar app… Nothing happened? Continue in your browser instead.' : 'Sign in with your Lakar account to see the team’s files and work on them together, live.'}</p>
        <div className="web-choice-buttons">
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              keepPendingInvite(invite);
              location.assign('/');
            }}
          >
            Continue in browser
          </button>
          <button type="button" className="btn" onClick={openApp}>
            Open in Lakar app
          </button>
        </div>
      </div>
    </div>
  );
}

export function WebApp({ href = location.href }: { href?: string }) {
  const team = useRef(parseInvite(href)).current;
  return team && teamTokenOf(team) !== undefined ? <TeamInvitePage invite={team} /> : <RoomApp href={href} />;
}

function RoomApp({ href }: { href: string }) {
  const invite = useRef<Invite | undefined>(parseInvite(href)).current;
  const title = invite?.name ?? 'Shared file';
  const slug = invite ? roomSlug(invite.token) : '';
  const [stage, setStage] = useState<Stage>(() => (!invite ? { name: 'invalid' } : readOpenPref() === 'browser' ? (read(NAME_KEY) ? { name: 'joining' } : { name: 'guest' }) : readOpenPref() === 'app' ? { name: 'opening' } : { name: 'choose' }));
  const [view, setView] = useState<View>({ name: 'viewer' });
  const room = useRef<RoomSession | undefined>(undefined);
  const inviteHash = useRef(typeof location !== 'undefined' ? location.hash : '');

  const openApp = useCallback(() => {
    if (invite) location.href = appDeepLink(invite.server, invite.token, invite.name);
  }, [invite]);

  // Stored "app" choice: the deep link is tried right when the page opens.
  useEffect(() => {
    if (stage.name === 'opening') openApp();
    // only when entering the opening stage
  }, [stage.name, openApp]);

  // Join once the name is known.
  useEffect(() => {
    if (stage.name !== 'joining' || !invite) return;
    // One connection per page (StrictMode runs effects twice in dev: the connection is reused).
    room.current ??= connect(invite, read(NAME_KEY) ?? 'Guest', slug, title, (fatal) => setStage({ name: 'error', fatal }));
    const r = room.current;
    let live = true;
    const timer = setTimeout(() => {
      if (live && !r.connected) setStage({ name: 'error', fatal: { code: 'EXEC_ERROR', message: 'Can’t reach the Lakar sync server', hint: 'check your connection and reload the page' } });
    }, JOIN_TIMEOUT_MS);
    r.waitReady().then(
      () => live && setStage((s) => (s.name === 'joining' ? { name: 'ready' } : s)),
      () => {},
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [stage.name, invite, slug, title]);

  // Close the connection when leaving the page (other peers see us leave right away).
  useEffect(() => {
    const onHide = () => room.current?.close();
    window.addEventListener('pagehide', onHide);
    return () => window.removeEventListener('pagehide', onHide);
  }, []);

  // Hash navigation from the viewer (Present, back to document) → local view; the invite hash is restored.
  useEffect(() => {
    const onHash = () => {
      const h = location.hash;
      if (!h.startsWith('#/')) {
        inviteHash.current = h;
        return;
      }
      const route = parseRoute(h);
      setView(route.name === 'present' ? { name: 'present', ...(route.flow ? { flow: route.flow } : {}), ...(route.board ? { board: route.board } : {}) } : { name: 'viewer' });
      history.replaceState(history.state, '', `${location.pathname}${location.search}${inviteHash.current}`);
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  useEffect(() => {
    document.title = `${title} · Lakar`;
  }, [title]);

  if (!invite || stage.name === 'invalid') return <ErrorScreen fatal="invalid" />;
  if (stage.name === 'error') return <ErrorScreen fatal={stage.fatal} />;

  const toBrowser = (remember: boolean) => {
    if (remember) write(OPEN_PREF_KEY, 'browser');
    setStage(read(NAME_KEY) ? { name: 'joining' } : { name: 'guest' });
  };

  if (stage.name === 'choose') {
    return (
      <div className="web-backdrop">
        <OpenChoice
          title={title}
          onApp={(remember) => {
            if (remember) write(OPEN_PREF_KEY, 'app');
            setStage({ name: 'opening' });
          }}
          onBrowser={toBrowser}
        />
      </div>
    );
  }
  if (stage.name === 'opening') {
    // The remembered "app" choice did not work (app not installed?) → forget it so it does not repeat.
    const fallback = () => {
      if (readOpenPref() === 'app') write(OPEN_PREF_KEY, undefined);
      toBrowser(false);
    };
    return <Opening title={title} onRetry={openApp} onBrowser={fallback} />;
  }
  if (stage.name === 'guest') {
    return (
      <div className="web-backdrop">
        <GuestName
          title={title}
          onJoin={(name) => {
            write(NAME_KEY, name);
            setStage({ name: 'joining' });
          }}
        />
      </div>
    );
  }
  if (stage.name === 'joining') {
    return (
      <div className="web-center">
        <div className="web-card" role="status">
          <Logo size={32} />
          <h1>Joining “{title}”…</h1>
          <div className="web-spinner" aria-hidden="true" />
        </div>
      </div>
    );
  }
  if (view.name === 'present') return <PresentView slug={slug} flowId={view.flow} startId={view.board} onExit={() => setView({ name: 'viewer' })} />;
  return (
    <div className="app web-app">
      <WebTitleBar title={title} invite={invite} />
      <main className="body">
        <Viewer key={slug} slug={slug} />
      </main>
    </div>
  );
}
