// Application frame: tabbed title bar (TitleBar.tsx), hash routing (`#/` Recents, `#/files`, `#/files/<id>` folder, `#/archive`, `#/settings`
// General, `#/settings/connections` Connections, `#/settings/updates` Updates (desktop only), `#/settings/changelog` Changelog, `#/d/<slug>` Viewer; see `parseRoute`
// in files.ts), offline banner.
// Document tabs (app 7): slug list in localStorage (`TABS_KEY`); opening a document adds/activates its tab,
// close by x / middle click / Ctrl/Cmd+W. Rename/archive/delete from the app (`api.onFileEvent`) also applies to tabs.
// Only the active tab's Viewer is mounted; per-document view state is kept in viewState.ts.
// Sync between windows: App subscribes to `activityHub` (one stream per window) and applies changes from
// other windows (`remoteEffect` → `api.applyRemote`): lists reload, tabs follow renames. Archive/delete of the document
// on screen leaves its tab; Viewer shows a message and closes the tab through `requestCloseTab`.
// Agents on the open document (spec-agent-open-doc): the document on screen is reported to the daemon (focusSync.ts) so
// `open_doc` without a slug uses it; a new document from an agent (`openTab` event for this window) opens as a tab.
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { activityHub, openTabRequest, remoteDocCall, remoteEffect } from './activity';
import { Toast, type ToastState } from './AddLayer';
import { api, connection, type AuthStatus } from './api';
import { onLocalSignOut, sessionExpired, shouldShowGate } from './cloudAuth';
import { useCloudWorkspace } from './cloudWorkspace';
import { Dashboard } from './Dashboard';
import { CONNECTIONS_HASH, docHash, parseRoute, type Route } from './files';
import { useDocName } from './docNames';
import { JoinRoomDialog } from './JoinRoomDialog';
import { attachFocusReporter, windowActivate } from './focusSync';
import { NewFileDialog } from './NewFileDialog';
import { OfflineBanner } from './OfflineBanner';
import { OnboardingGate, type GateDoneReason } from './OnboardingGate';
import { takePendingInvite } from './pendingInvite';
import { applyFileEvent, closeTab, onOpenInNewTab, onRequestCloseTab, openTab, pruneTabs, readTabs, serializeTabs, TABS_KEY } from './tabs';
import { TitleBar } from './TitleBar';
import { initUpdates } from './updates';
import { dropViewState, moveViewState } from './viewState';
import { Viewer } from './Viewer';
import { PresentView } from './PresentView';

export { CONNECTIONS_HASH } from './files';

/** Session expired toast action: recognised at render time so it is hidden in a cloud workspace. */
const SIGN_IN_ACTION: NonNullable<ToastState['action']> = { label: 'Sign in', run: () => (location.hash = CONNECTIONS_HASH) };

export const openDoc = (slug: string) => {
  location.hash = docHash(slug);
};
export const openDashboard = () => {
  location.hash = '#/';
};

function loadTabs(): string[] {
  try {
    return readTabs(localStorage.getItem(TABS_KEY));
  } catch {
    return [];
  }
}

/** Replace the hash without a new history entry; `hashchange` does not fire, so the caller updates the route. */
function replaceHash(hash: string) {
  history.replaceState(history.state, '', hash);
}

export function App() {
  const [route, setRoute] = useState<Route>(() => {
    // A team invite opened before sign-in (web `/r/…` page) continues once the app loads.
    const pending = takePendingInvite();
    if (pending) replaceHash(pending);
    return parseRoute(location.hash);
  });
  const [tabs, setTabs] = useState<string[]>(() => (route.name === 'viewer' ? openTab(loadTabs(), route.slug) : loadTabs()));
  const [menuOpen, setMenuOpen] = useState(false);
  const [creating, setCreating] = useState<ReadonlySet<string> | undefined>(undefined);
  const [toast, setToast] = useState<ToastState | undefined>(undefined);
  const offline = useSyncExternalStore(connection.subscribe, connection.isOffline);
  // ---- First-run sign-in gate (spec-first-run-signin + spec-auth-hardening): evaluated per
  // ACTIVE route, not once per boot — deep links (`viewer`/`present`/`join`) stay gate-free
  // for guests, but navigating to a gated route without a session shows the gate (a deep link no longer
  // suppresses the gate for the whole load). ----
  const [authStatus, setAuthStatus] = useState<AuthStatus | undefined>(undefined);
  const [gateDone, setGateDone] = useState<GateDoneReason | undefined>(undefined);
  /** Explicit sign-out (`auth` event signedIn:false without reason 'expired') — the gate is forced to show even when
   * `onboarding.signin` is permanently 'completed' (spec: signout goes back to onboarding, not stays in the app). */
  const [signedOut, setSignedOut] = useState(false);
  const loadAuth = useCallback(() => {
    api.authStatus().then(
      (s) => {
        sessionExpired.noteStatus(s);
        setAuthStatus(s);
        const pending = s.signedIn ? takePendingInvite() : undefined;
        if (pending) location.hash = pending;
      },
      () => {},
    );
  }, []);
  useEffect(loadAuth, [loadAuth]);
  // The gate only closes through sign-in (`gateDone` set by OnboardingGate) — no skip/offline path.
  // An in-session expiry (E4) stays a toast+chip, without the gate — the gate only appears on the next boot.
  const expiredThisLoad = useSyncExternalStore(sessionExpired.subscribe, sessionExpired.getSnapshot).expired;
  // Cloud workspace (AD-C3): sign-in belongs to the web app, so the onboarding gate only shows when `/status` is certainly not cloud.
  const cloud = useCloudWorkspace();
  const gate = cloud === false && gateDone === undefined && (shouldShowGate(authStatus, route.name, expiredThisLoad) || signedOut);
  const gateRef = useRef(gate);
  gateRef.current = gate;
  // The `present` route reports its slug too: agent focus (`open_doc` without a slug) keeps pointing at the presented document.
  const active = route.name === 'viewer' || route.name === 'present' ? route.slug : undefined;
  // Ref for event listeners (no re-subscribe on every render).
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  const activeRef = useRef(active);
  activeRef.current = active;

  useEffect(() => {
    const onHash = () => {
      setRoute(parseRoute(location.hash));
      setMenuOpen(false);
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  // Opening a document (card, Open, hash) → its tab becomes active if it exists, otherwise it is added at the end.
  useEffect(() => {
    if (route.name === 'viewer') setTabs((t) => openTab(t, route.slug));
  }, [route]);

  useEffect(() => {
    try {
      localStorage.setItem(TABS_KEY, serializeTabs(tabs));
    } catch {
      // storage unavailable: tabs last for this session only
    }
  }, [tabs]);

  // On start: drop tabs whose documents no longer exist (the one on screen stays, Viewer shows its error).
  useEffect(() => {
    api.listDocs().then(
      (docs) => setTabs((t) => pruneTabs(t, new Set(docs.map((d) => d.slug)), activeRef.current)),
      () => {},
    );
  }, []);

  // Desktop app updater: once per mount (check + background download when the policy is auto). No-op in a browser.
  useEffect(() => initUpdates(), []);

  // `#/join?server=…&token=…`: a room token is a capability — after the route is read (dialog prefill),
  // clear the query from the history entry so the token is not kept in navigation history.
  useEffect(() => {
    if (route.name === 'join' && (route.server !== undefined || route.token !== undefined)) replaceHash('#/join');
  }, [route]);

  // The window title uses the file display name (case-sensitive), not the slug.
  const routeDocName = useDocName(route.name === 'viewer' || route.name === 'present' ? route.slug : '');
  useEffect(() => {
    const titles: Record<Route['name'], string> = { recents: 'Lakar', files: 'Projects · Lakar', archive: 'Archive · Lakar', team: 'Team · Lakar', settings: 'Settings · Lakar', connections: 'Connections · Lakar', updates: 'Updates · Lakar', changelog: 'Changelog · Lakar', join: 'Join room · Lakar', viewer: 'Lakar', present: 'Lakar' };
    // Folder page (`#/files/<id>`): Dashboard replaces the title with the folder name once the folder has loaded.
    document.title = route.name === 'viewer' || route.name === 'present' ? `${routeDocName} · Lakar` : titles[route.name];
  }, [route, routeDocName]);

  /** Apply a new tab list; `navigate` → show `next` (Dashboard when undefined) without a new history entry. */
  const apply = useCallback((next: string[], navigate: boolean, slug: string | undefined) => {
    tabsRef.current = next;
    setTabs(next);
    if (navigate) {
      const hash = slug !== undefined ? docHash(slug) : '#/';
      replaceHash(hash);
      setRoute(parseRoute(hash));
    }
  }, []);

  const close = useCallback(
    (slug: string) => {
      const r = closeTab(tabsRef.current, slug, activeRef.current);
      dropViewState(slug);
      // The neighbouring tab or Dashboard replaces the history entry of the closed tab.
      apply(r.tabs, activeRef.current === slug, r.next);
    },
    [apply],
  );

  useEffect(() => onOpenInNewTab((slug) => setTabs((t) => openTab(t, slug))), []);

  // The Viewer's "archived/deleted in another window" message: close its tab, then open Dashboard/Archive.
  useEffect(
    () =>
      onRequestCloseTab((slug, hash) => {
        const r = closeTab(tabsRef.current, slug, activeRef.current);
        dropViewState(slug);
        apply(r.tabs, false, undefined);
        location.hash = hash;
      }),
    [apply],
  );

  /** "Session expired" toast once per load (E4 — dedupe; the event can repeat across paths). */
  const expiredToastShown = useRef(false);

  // Changes from other viewer windows/tabs (stream): this window's echo is ignored in `remoteEffect`.
  useEffect(
    () =>
      activityHub.listen({
        onEvent: (e) => {
          if (e.type === 'change') {
            const effect = remoteEffect(e.change, api.origin);
            if (effect) api.applyRemote(effect);
          } else if (e.type === 'openTab') {
            // An agent created a new document: show it in this window (the route adds its tab).
            const slug = openTabRequest(e, api.origin);
            if (slug !== undefined) location.hash = docHash(slug);
          } else if (e.type === 'auth') {
            // Sign-in status changed outside this window (OAuth callback, skip in another window,
            // session revoked by the service) — reload; `reason:'expired'` → toast + chip (E4).
            if (e.auth.reason === 'expired') {
              sessionExpired.markExpired();
              if (!expiredToastShown.current) {
                expiredToastShown.current = true;
                setToast({ message: 'Your Lakar Cloud session expired.', kind: 'info', action: SIGN_IN_ACTION });
              }
            }
            if (e.auth.signedIn) sessionExpired.clear();
            // Explicit sign-out (other reason: 'expired' stays a toast only, E4) → open the onboarding gate again.
            if (e.auth.signedIn === false && e.auth.reason !== 'expired') {
              setGateDone(undefined);
              setSignedOut(true);
            }
            loadAuth();
          } else if (remoteDocCall(e, api.origin)) api.notifyDocsChanged();
        },
        // Events while disconnected are not replayed: reload the lists.
        onReconnect: () => api.notifyDocsChanged(),
      }),
    [loadAuth],
  );

  // Local sign-out bus (Connections): same reaction as the SSE `auth` signedIn:false event —
  // works even when SSE is held up by proxy buffering.
  useEffect(
    () =>
      onLocalSignOut(() => {
        setGateDone(undefined);
        setSignedOut(true);
        loadAuth();
      }),
    [loadAuth],
  );

  // The document on screen in this window → daemon (`open_doc` without a slug). Dashboard = null.
  const focusReporter = useRef<ReturnType<typeof attachFocusReporter> | undefined>(undefined);
  useEffect(() => {
    const r = attachFocusReporter(activeRef.current ?? null, (slug, opts) => api.putFocus(slug, opts), (l) => activityHub.listen(l), windowActivate);
    focusReporter.current = r;
    // Window closed/moved to bfcache: release its document; back from bfcache → report again.
    const onHide = () => r.hide();
    const onShow = (e: PageTransitionEvent) => e.persisted && r.update(activeRef.current ?? null);
    window.addEventListener('pagehide', onHide);
    window.addEventListener('pageshow', onShow);
    return () => {
      window.removeEventListener('pagehide', onHide);
      window.removeEventListener('pageshow', onShow);
      r.dispose();
      if (focusReporter.current === r) focusReporter.current = undefined;
    };
  }, []);
  useEffect(() => {
    focusReporter.current?.update(active ?? null);
  }, [active]);

  // Rename/archive/delete from the app, this window or another (decided in `applyFileEvent`). Changes by agents through MCP are deliberately not synced.
  useEffect(
    () =>
      api.onFileEvent((e) => {
        const r = applyFileEvent(tabsRef.current, activeRef.current, e);
        if (r.view.type === 'move') moveViewState(r.view.from, r.view.to);
        else if (r.view.type === 'drop') dropViewState(r.view.slug);
        apply(r.tabs, r.navigate, r.next);
      }),
    [apply],
  );

  // Ctrl/Cmd+W closes the active document tab. Ignore auto-repeat, typing fields, and open dialogs/menus.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'w') return;
      const slug = activeRef.current;
      const t = e.target;
      const editable = t instanceof HTMLElement && (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement || t.isContentEditable);
      if (slug === undefined || e.repeat || editable || gateRef.current || document.querySelector('.modal-scrim, .menu-layer')) return;
      e.preventDefault();
      close(slug);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [close]);

  // "+": New file dialog. Used slugs (active + archived) are loaded once; failure → the preview relies on the server.
  const startNew = () => {
    setCreating(new Set());
    Promise.all([api.listDocs(), api.listArchive()]).then(
      ([docs, archive]) => setCreating((c) => (c ? new Set([...docs, ...archive].map((d) => d.slug)) : c)),
      () => {},
    );
  };

  // Present mode (spec-prototype-mode): full screen without app chrome; Esc/✕ goes back to the document.
  if (route.name === 'present') return <PresentView slug={route.slug} flowId={route.flow} startId={route.board} onExit={() => (location.hash = docHash(route.slug))} />;

  return (
    <div className="app">
      <TitleBar tabs={tabs} active={active} onMenu={() => setMenuOpen((v) => !v)} onClose={close} onNew={startNew} minimal={gate} />
      {offline && <OfflineBanner />}
      {gate && authStatus ? (
        <OnboardingGate status={authStatus} onDone={setGateDone} onRetry={loadAuth} />
      ) : (
        <main className="body">
          {route.name === 'viewer' ? (
            <Viewer key={route.slug} slug={route.slug} />
          ) : (
            <Dashboard
              page={route.name === 'join' ? 'recents' : route.name}
              {...(route.name === 'files' && route.folder ? { folder: route.folder } : {})}
              {...(route.name === 'changelog' && route.channel ? { channel: route.channel } : {})}
              {...(route.name === 'team' ? { team: route.id } : {})}
              menuOpen={menuOpen}
              onCloseMenu={() => setMenuOpen(false)}
              onOpenMenu={() => setMenuOpen((v) => !v)}
            />
          )}
        </main>
      )}
      {!gate && route.name === 'join' && <JoinRoomDialog initialServer={route.server} initialToken={route.token} initialTitle={route.title} onClose={() => (location.hash = '#/')} />}
      {!gate && creating && <NewFileDialog taken={creating} onClose={() => setCreating(undefined)} />}
      {toast && (
        // The "Sign in" action only shows when `/status` is certainly not cloud (cloud workspace: sign in again through the web app).
        <Toast toast={toast.action === SIGN_IN_ACTION && cloud !== false ? { message: toast.message, kind: toast.kind } : toast} onClose={() => setToast(undefined)} />
      )}
    </div>
  );
}
