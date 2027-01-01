// Settings → Changelog (spec-changelog-screen; design/changelog.pen boards nb2h4 stable, hwguQ nightly, rvDva
// update available, PSwbJ states, G94iy long list, ay0Rc specification). Release history from lakard
// `GET /viewer/changelog?channel=…` (lakard calls GitHub, the viewer does not). Stable | Nightly segmented control in a
// toolbar that pins on scroll + "Installed <version>" chip + GitHub button; initial tab = the installed build's channel.
// Each tab loads and keeps its own data: an error in Nightly does not touch the Stable list already shown.
// This page never installs updates — the status card hands off to Settings → Updates.
import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { api, type ChangelogChannel, type ChangelogData, type ChangelogRelease } from './api';
import { BADGE_LABEL, changeCount, dotState, formatReleaseDate, formatTime, isoTooltip, MAX_CHANGES, nightlyOpenByDefault, PAGE_SIZE, relativeDay, sameVersion, stableMarkers } from './changelogFormat';
import { isDesktop, openExternal } from './desktop';
import { UPDATES_HASH } from './files';
import { relativeTime } from './format';
import { useNow } from './hooks';
import { Icon } from './icons';
import { checkForUpdate, displayVersion, isNightlyVersion, updateErrorText, useUpdateState, type UpdateState } from './updates';

const CHANNELS: { id: ChangelogChannel; label: string }[] = [
  { id: 'stable', label: 'Stable' },
  { id: 'nightly', label: 'Nightly' },
];

/** Per-tab state: `data` = lakard's last response; `failed` = the request to lakard itself failed (offline / old daemon). */
type TabState = { data?: ChangelogData; failed?: boolean; loading: boolean };

/** External link: on desktop opened in the system browser (window.open is a no-op in the webview). */
function ExternalLink({ href, className, children, label }: { href: string; className?: string; children: ReactNode; label?: string }) {
  return (
    <a
      href={href}
      className={className}
      target="_blank"
      rel="noreferrer"
      {...(label ? { 'aria-label': label } : {})}
      onClick={(e: MouseEvent) => {
        if (isDesktop()) {
          e.preventDefault();
          void openExternal(href);
        }
      }}
    >
      {children}
    </a>
  );
}

/** Status card (board nb2h4 / rvDva): uses the updater state; only Updates downloads/installs. */
function StatusCard({ s, channel }: { s: UpdateState; channel: ChangelogChannel }) {
  useNow(30_000);
  const checked = s.checkedAt ? ` Checked ${relativeTime(s.checkedAt)}.` : '';
  const ver = (v: string) => (isNightlyVersion(v) ? displayVersion(v) : `v${v}`);
  const goUpdates = (
    <a className="btn primary" href={UPDATES_HASH}>
      <Icon name="arrowRight" size={14} />
      Go to Updates
    </a>
  );
  let tone = '';
  let icon: 'circleCheck' | 'circleArrowUp' | 'alert' | 'refresh' = 'circleCheck';
  let title: string;
  let sub: string;
  let action: ReactNode = null;
  switch (s.status) {
    case 'available':
    case 'downloading':
      tone = 'info';
      icon = 'circleArrowUp';
      title = `Lakar ${ver(s.update?.version ?? '')} is available`;
      sub = `You have ${s.appVersion ? ver(s.appVersion) : 'an older version'}. See what changed below, then install it from Updates.`;
      action = goUpdates;
      break;
    case 'ready':
    case 'installing':
      tone = 'info';
      icon = 'circleArrowUp';
      title = `Lakar ${ver(s.update?.version ?? '')} is ready to install`;
      sub = 'Restart Lakar from Updates to finish installing.';
      action = goUpdates;
      break;
    case 'failed':
      tone = 'warn';
      icon = 'alert';
      title = 'Couldn’t check for updates';
      sub = updateErrorText(s.error, s.channel) ?? 'Try again from Updates.';
      action = (
        <a className="btn" href={UPDATES_HASH}>
          <Icon name="arrowRight" size={14} />
          Go to Updates
        </a>
      );
      break;
    case 'idle':
    case 'checking':
      icon = 'refresh';
      title = 'Checking for updates…';
      sub = channel === 'nightly' ? 'Looking for a newer nightly build.' : 'Looking for a newer stable release.';
      break;
    default:
      title = 'You’re up to date';
      sub = channel === 'nightly' ? `This is the newest nightly build.${checked}` : `Lakar ${s.appVersion ? ver(s.appVersion) : ''} is the latest stable release.${checked}`;
      action = (
        <button type="button" className="btn" onClick={() => void checkForUpdate()}>
          <Icon name="refresh" size={14} />
          Check for updates
        </button>
      );
  }
  return (
    <div className={`cl-status${tone ? ` ${tone}` : ''}`} role="status">
      <Icon name={icon} size={16} className="cl-status-icon" />
      <div className="cl-status-text">
        <strong>{title}</strong>
        <span>{sub}</span>
      </div>
      {action}
    </div>
  );
}

/** Info line when the tab ≠ the user's update channel (board PSwbJ e: "Browse ≠ subscribe"). */
function ChannelInfo({ subscribed }: { subscribed: ChangelogChannel }) {
  return (
    <div className="cl-info" role="note">
      <Icon name="info" size={14} />
      <span>
        {subscribed === 'stable' ? 'You get Stable updates. Switch the channel in Updates to install nightly builds.' : 'You get Nightly updates. Switch the channel in Updates to install stable releases.'}
      </span>
      <a href={UPDATES_HASH}>Updates</a>
    </div>
  );
}

function Skeleton() {
  return (
    <div className="cl-skeleton" aria-busy="true" aria-label="Loading changelog">
      {[0, 1].map((g) => (
        <div key={g} className="cl-skel-group">
          <div className="cl-skel-head">
            <span className="skeleton cl-skel-dot" />
            <span className="skeleton cl-skel-version" />
            <span className="spacer" />
            <span className="skeleton cl-skel-date" />
          </div>
          <div className="cl-skel-card">
            {[0, 1, 2].slice(0, g === 0 ? 3 : 2).map((r) => (
              <div key={r} className="cl-skel-row">
                <span className="skeleton cl-skel-badge" />
                <span className="skeleton cl-skel-text" />
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

function EmptyState({ icon, title, body, children }: { icon: 'wifiOff' | 'tag' | 'moon'; title: string; body: string; children?: ReactNode }) {
  return (
    <div className="cl-empty">
      <span className="cl-empty-icon">
        <Icon name={icon} size={18} />
      </span>
      <strong>{title}</strong>
      <p>{body}</p>
      {children}
    </div>
  );
}

/** One release group: rail dot + header (version, pill, date) + meta line + entry cards. */
function ReleaseGroup({
  r,
  channel,
  latest,
  installed,
  open,
  onToggle,
  now,
}: {
  r: ChangelogRelease;
  channel: ChangelogChannel;
  latest: boolean;
  installed: string | undefined;
  open: boolean;
  onToggle: () => void;
  now: number;
}) {
  const [all, setAll] = useState(false);
  const dot = dotState(r.version, installed, channel);
  const isInstalled = installed !== undefined && sameVersion(r.version, installed);
  const rel = relativeDay(r.publishedAt, now);
  const n = r.changes.length;
  const shown = all ? r.changes : r.changes.slice(0, MAX_CHANGES);
  const nightly = channel === 'nightly';
  const listId = `cl-${r.tag}`;
  const version = <span className={`cl-version mono${nightly ? ' nightly' : ''}`}>{r.version}</span>;
  return (
    <section className={`cl-release dot-${dot}${open ? '' : ' collapsed'}`} aria-label={r.version}>
      <span className="cl-dot" aria-hidden="true" />
      <div className="cl-head">
        {nightly ? (
          <button type="button" className="cl-toggle" aria-expanded={open} aria-controls={listId} onClick={onToggle}>
            <Icon name={open ? 'chevronDown' : 'chevronRight'} size={14} />
            {version}
          </button>
        ) : (
          <h3 className="cl-title">{version}</h3>
        )}
        {latest && <span className="cl-pill latest">Latest</span>}
        {isInstalled && <span className="cl-pill installed">Installed</span>}
        <span className="spacer" />
        <time className="cl-date" dateTime={r.publishedAt} title={isoTooltip(r.publishedAt)}>
          <Icon name="calendar" size={13} />
          <span>{formatReleaseDate(r.publishedAt)}</span>
          {rel && <span className="cl-rel">{rel}</span>}
        </time>
      </div>
      <div className="cl-meta">
        {nightly ? (
          <span>
            {r.commit ? `dev @ ${r.commit}` : 'dev'}
            {n > 0 ? ` · ${changeCount(n)} since the previous nightly` : ''}
          </span>
        ) : (
          <>
            <span>{changeCount(n)} · </span>
            <ExternalLink href={r.url} className="cl-notes-link">
              Release notes on GitHub <Icon name="arrowUpRight" size={11} />
            </ExternalLink>
          </>
        )}
      </div>
      {open &&
        (n === 0 ? (
          <div className="cl-no-notes" id={listId}>
            No change notes for this build.
          </div>
        ) : (
          <div className="cl-card" id={listId}>
            <ul className="cl-entries">
              {shown.map((c, i) => (
                <li key={i} className="cl-entry">
                  <span className={`cl-badge ${c.badge}`}>{BADGE_LABEL[c.badge]}</span>
                  <span className="cl-text">{c.text}</span>
                  {c.pr !== undefined && c.url && (
                    <ExternalLink href={c.url} className="cl-pr mono" label={`Pull request ${c.pr}`}>
                      #{c.pr}
                    </ExternalLink>
                  )}
                </li>
              ))}
            </ul>
            {n > MAX_CHANGES && !all && (
              <button type="button" className="cl-more" onClick={() => setAll(true)}>
                Show all {n} changes
                <Icon name="chevronDown" size={13} />
              </button>
            )}
          </div>
        ))}
    </section>
  );
}

/** Thin "vX stable released · date" marker between nightlies (context only, notes stay on the Stable tab). */
function StableMarker({ r }: { r: ChangelogRelease }) {
  return (
    <div className="cl-marker">
      <Icon name="tag" size={12} />
      <span>
        {r.version} stable released · {formatReleaseDate(r.publishedAt)}
      </span>
    </div>
  );
}

function ReleaseList({ channel, data, installed, stables, onShowNightly }: { channel: ChangelogChannel; data: ChangelogData; installed: string | undefined; stables: ChangelogRelease[]; onShowNightly: () => void }) {
  const now = useNow(60_000);
  const [pages, setPages] = useState(1);
  const [toggled, setToggled] = useState<Record<string, boolean>>({});
  const releases = data.releases;
  if (releases.length === 0) {
    return channel === 'stable' ? (
      <EmptyState icon="tag" title="No stable releases yet" body="Tagged releases show up here. Nightly builds are in the Nightly tab.">
        <button type="button" className="btn" onClick={onShowNightly}>
          Show nightly builds
        </button>
      </EmptyState>
    ) : (
      <EmptyState icon="moon" title="No nightly builds right now" body={`Nightly builds publish around ${formatTime(new Date(Date.UTC(2026, 0, 1, 18, 0)))} your time. Check back tomorrow.`} />
    );
  }
  const visible = releases.slice(0, pages * PAGE_SIZE);
  const markers = channel === 'nightly' ? stableMarkers(visible, stables) : new Map<number, ChangelogRelease[]>();
  return (
    <div className="cl-list">
      {visible.map((r, i) => {
        const open = channel === 'stable' ? true : (toggled[r.tag] ?? nightlyOpenByDefault(r.publishedAt, now));
        return (
          <div key={r.tag} className="cl-item">
            <ReleaseGroup r={r} channel={channel} latest={i === 0} installed={installed} open={open} now={now} onToggle={() => setToggled((t) => ({ ...t, [r.tag]: !open }))} />
            {markers.get(i)?.map((s) => <StableMarker key={s.tag} r={s} />)}
          </div>
        );
      })}
      {releases.length > visible.length && (
        <div className="cl-older">
          <button type="button" className="btn" onClick={() => setPages((p) => p + 1)}>
            <Icon name="chevronDown" size={14} />
            Show older releases
          </button>
          <span>
            Showing {visible.length} of {releases.length} releases
          </span>
        </div>
      )}
    </div>
  );
}

export function Changelog({ initialChannel }: { initialChannel?: ChangelogChannel }) {
  const s = useUpdateState();
  const desktop = isDesktop();
  const installed = desktop ? s.appVersion : undefined;
  const installedChannel: ChangelogChannel | undefined = installed ? (isNightlyVersion(installed) ? 'nightly' : 'stable') : undefined;
  const [channel, setChannel] = useState<ChangelogChannel>(initialChannel ?? installedChannel ?? 'stable');
  /** The user has picked a tab (or deep link) → an app version loaded later does not move the tab. */
  const chosen = useRef(initialChannel !== undefined);
  const [tabs, setTabs] = useState<Record<ChangelogChannel, TabState>>({ stable: { loading: false }, nightly: { loading: false } });
  const [pinned, setPinned] = useState(false);
  const sentinel = useRef<HTMLDivElement>(null);
  const toolbar = useRef<HTMLDivElement>(null);

  // The app version loads asynchronously (initUpdates): the initial tab follows the installed build channel once known.
  useEffect(() => {
    if (!chosen.current && installedChannel) setChannel(installedChannel);
  }, [installedChannel]);

  const load = useCallback((ch: ChangelogChannel, refresh = false) => {
    setTabs((t) => ({ ...t, [ch]: { ...t[ch], loading: true } }));
    api.changelog(ch, refresh).then(
      (data) => setTabs((t) => ({ ...t, [ch]: { data, loading: false } })),
      // Request to lakard failed: the list already shown is kept.
      () => setTabs((t) => ({ ...t, [ch]: { ...t[ch], failed: true, loading: false } })),
    );
  }, []);

  const tab = tabs[channel];
  useEffect(() => {
    if (!tab.data && !tab.loading && !tab.failed) load(channel);
  }, [channel, tab.data, tab.loading, tab.failed, load]);
  // The stable marker on the Nightly tab needs the stable list (loaded once, silent on failure).
  useEffect(() => {
    if (channel === 'nightly' && !tabs.stable.data && !tabs.stable.loading && !tabs.stable.failed) load('stable');
  }, [channel, tabs.stable, load]);

  // Pinned toolbar: the sentinel above it leaves the screen → shadow + bottom line.
  useEffect(() => {
    const el = sentinel.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(([e]) => setPinned(e !== undefined && !e.isIntersecting));
    io.observe(el);
    return () => io.disconnect();
  }, []);

  const switchTo = (ch: ChangelogChannel) => {
    chosen.current = true;
    setChannel(ch);
    // Switching tabs scrolls back to the top of the list when the toolbar is pinned.
    if (pinned) sentinel.current?.scrollIntoView?.({ block: 'start' });
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const next: ChangelogChannel = channel === 'stable' ? 'nightly' : 'stable';
    switchTo(next);
    toolbar.current?.querySelector<HTMLButtonElement>(`[data-channel="${next}"]`)?.focus();
  };

  const data = tab.data;
  const releasesUrl = data?.releasesUrl ?? 'https://github.com/fatmuh/lakar/releases';
  const subscribed: ChangelogChannel | undefined = desktop ? (s.channel ?? installedChannel) : undefined;
  const retry = () => load(channel, true);

  let body: ReactNode;
  if (data && (data.savedAt || data.releases.length > 0)) {
    body = (
      <>
        {(data.error || tab.failed) && (
          <div className="cl-offline" role="alert">
            <Icon name="wifiOff" size={14} />
            <span>
              {data.error?.kind === 'rate-limited' ? 'GitHub is limiting requests. ' : 'Couldn’t reach GitHub. '}
              {data.savedAt ? `Showing the changelog saved ${formatReleaseDate(data.savedAt)}.` : 'Showing the last saved changelog.'}
            </span>
            <button type="button" className="link-btn" onClick={retry} disabled={tab.loading}>
              Retry
            </button>
          </div>
        )}
        <ReleaseList key={channel} channel={channel} data={data} installed={installed} stables={tabs.stable.data?.releases ?? []} onShowNightly={() => switchTo('nightly')} />
      </>
    );
  } else if ((data?.error || tab.failed) && !tab.loading) {
    const limited = data?.error?.kind === 'rate-limited';
    body = (
      <EmptyState icon="wifiOff" title="Couldn’t load the changelog" body={limited ? 'GitHub is limiting requests. Try again in a few minutes.' : 'Release notes come from GitHub. Check your connection and try again.'}>
        <button type="button" className="btn" onClick={retry}>
          <Icon name="refresh" size={14} />
          Try again
        </button>
      </EmptyState>
    );
  } else {
    body = <Skeleton />;
  }

  return (
    <div className="changelog">
      <div ref={sentinel} className="cl-sentinel" aria-hidden="true" />
      <div ref={toolbar} className={`cl-toolbar${pinned ? ' pinned' : ''}`}>
        <div className="cl-toolbar-row">
          <div className="segmented cl-segmented" role="tablist" aria-label="Release channel" onKeyDown={onKey}>
            {CHANNELS.map((c) => (
              <button
                key={c.id}
                type="button"
                role="tab"
                data-channel={c.id}
                aria-selected={channel === c.id}
                tabIndex={channel === c.id ? 0 : -1}
                className={`segment${channel === c.id ? ' active' : ''}`}
                onClick={() => switchTo(c.id)}
              >
                {c.label}
              </button>
            ))}
          </div>
          <span className="spacer" />
          {installed && (
            <span className="cl-installed">
              <span className="cl-installed-dot" aria-hidden="true" />
              Installed <span className="mono">{installedChannel === 'stable' ? `v${installed}` : installed}</span>
            </span>
          )}
          <ExternalLink href={releasesUrl} className="btn cl-github">
            <Icon name="externalLink" size={14} />
            GitHub
          </ExternalLink>
        </div>
        <p className="cl-caption">
          {channel === 'nightly' ? (
            <>
              <Icon name="alert" size={13} className="cl-caption-warn" />
              A new build every night from the latest development changes. May be unstable.
            </>
          ) : (
            'Tagged releases, newest first.'
          )}
        </p>
      </div>
      {subscribed && (subscribed === channel ? <StatusCard s={s} channel={channel} /> : <ChannelInfo subscribed={subscribed} />)}
      <div role="tabpanel" aria-label={channel === 'stable' ? 'Stable releases' : 'Nightly builds'}>
        {body}
      </div>
    </div>
  );
}
