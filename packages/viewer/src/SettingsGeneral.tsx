// Settings (design 02 "Settings — Dark/Light", tablet/mobile): title (tab name) + General / Connections /
// Updates / Changelog sub-nav (desktop: 200px column on the left; ≤768px: horizontal tabs on top). General holds Appearance (Light / Dark /
// System, theme.ts) and "About" from `GET /status` (version, channel, daemon, data folder + Copy build info + open
// source licenses — About revision from design "Settings · About" section 11). The Updates tab exists only in the desktop app
// (updates.ts `isDesktop`). Language and Notifications are intentionally absent (the UI is English only, Notifications content
// is not designed yet).
// Variants (spec-viewer-cloud-parity):
// - Cloud workspace (`/status` `cloud:true`): "Account" section above Appearance (gateway account + Sign out POST form,
//   `CloudAccount.tsx`); About uses the cloud description and Version from `/status.build` (fallback lakard version), without
//   Channel/Daemon/Data folder (Daemon stays in Copy build info).
// - Desktop app (Tauri): Version = app version (updater `app_version`), Channel from updater state (fallback
//   nightly/stable from the version); Daemon + Data folder stay.
// - Local browser: as before (lakard version, stable channel).
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { api, type DaemonStatus } from './api';
import { CloudAccountSection } from './CloudAccount';
import { knownCloudStatus, useCloudWorkspace } from './cloudWorkspace';
import { CopyButton, copyText } from './Connections';
import { CHANGELOG_HASH, CONNECTIONS_HASH, SETTINGS_HASH, UPDATES_HASH } from './files';
import { useRetry } from './hooks';
import { Icon, type IconName } from './icons';
import { Modal } from './NewFileDialog';
import { THEME_PREFS, useTheme, type ThemePref } from './theme';
import { isDesktop, isNightlyVersion, useUpdateState } from './updates';

export type SettingsTab = 'general' | 'connections' | 'updates' | 'changelog';

const TABS: { id: SettingsTab; label: string; icon: IconName; href: string }[] = [
  { id: 'general', label: 'General', icon: 'settings', href: SETTINGS_HASH },
  { id: 'connections', label: 'Connections', icon: 'plug', href: CONNECTIONS_HASH },
  { id: 'updates', label: 'Updates', icon: 'download', href: UPDATES_HASH },
  // The Changelog (spec-changelog-screen) also shows in the browser: its data comes from lakard, not the app updater.
  { id: 'changelog', label: 'Changelog', icon: 'scrollText', href: CHANGELOG_HASH },
];

/** Settings page frame: title, sub-nav/tabs, content. */
export function SettingsLayout({ tab, children }: { tab: SettingsTab; children: ReactNode }) {
  return (
    <section className="main settings-main">
      <div className="main-header">
        {/* Design: the page title follows the tab ("Settings" / "Connections" / "Updates"). */}
        <h1>{tab === 'general' ? 'Settings' : TABS.find((t) => t.id === tab)?.label}</h1>
      </div>
      <div className="settings-body">
        <nav className="settings-nav" aria-label="Settings">
          {/* The Updates tab is desktop app only (a browser has no updater). */}
          {TABS.filter((t) => t.id !== 'updates' || isDesktop()).map((t) => (
            <a key={t.id} href={t.href} className={`settings-nav-item${t.id === tab ? ' active' : ''}`} aria-current={t.id === tab ? 'page' : undefined}>
              <Icon name={t.icon} size={16} />
              <span>{t.label}</span>
            </a>
          ))}
        </nav>
        <div className="settings-content">{children}</div>
      </div>
    </section>
  );
}

/** Settings section (design "Section Intro" 220px + "Section Fields", bottom border). Exported for other pages (Updates). */
export function SettingsSection({ title, description, children }: { title: string; description: string; children: ReactNode }) {
  return (
    <section className="settings-section">
      <div className="settings-intro">
        <h2>{title}</h2>
        <p>{description}</p>
      </div>
      <div className="settings-fields">{children}</div>
    </section>
  );
}

const THEME_LABEL: Record<ThemePref, string> = { light: 'Light', dark: 'Dark', system: 'System' };

/** Mini theme preview (sidebar + two content blocks); System = half light, half dark. */
function ThemePreview({ pref }: { pref: ThemePref }) {
  return (
    <span className={`theme-preview ${pref}`} aria-hidden="true">
      <span className="tp-side" />
      <span className="tp-content">
        <span className="tp-block" />
        <span className="tp-block" />
      </span>
    </span>
  );
}

function Appearance() {
  const [pref, setPref] = useTheme();
  return (
    <div className="theme-options" role="radiogroup" aria-label="Theme">
      {THEME_PREFS.map((p) => (
        <button key={p} type="button" role="radio" aria-checked={pref === p} className={`theme-option${pref === p ? ' active' : ''}`} onClick={() => setPref(p)}>
          <ThemePreview pref={p} />
          <span className="theme-label">
            <span className="radio" />
            {THEME_LABEL[p]}
          </span>
        </button>
      ))}
    </div>
  );
}

/** `undefined` = loading, `null` = failed / offline. */
type StatusState = DaemonStatus | null | undefined;

/** About row: muted key on the left + value on the right (mono for version/path). */
function AboutRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="about-row">
      <span className="about-key">{label}</span>
      <span className="about-val">{children}</span>
    </div>
  );
}

/** Main bundled third-party licenses ("Open-source licenses" dialog). */
const LICENSES: [string, string][] = [
  ['React & ReactDOM', 'MIT'],
  ['Vite', 'MIT'],
  ['Fastify', 'MIT'],
  ['zod', 'MIT'],
  ['Playwright (playwright-core)', 'Apache-2.0'],
  ['@modelcontextprotocol/sdk', 'MIT'],
  ['Lucide icons', 'ISC'],
];

function LicensesDialog({ onClose }: { onClose: () => void }) {
  return (
    <Modal label="Open-source licenses" onClose={onClose} className="small">
      <div className="modal-text">
        <h2>Open-source licenses</h2>
        <p>Lakar is built on these open-source packages.</p>
      </div>
      <ul className="lic-list">
        {LICENSES.map(([name, lic]) => (
          <li key={name}>
            <span className="lic-name">{name}</span>
            <span className="lic-lic">{lic}</span>
          </li>
        ))}
      </ul>
      <div className="modal-buttons">
        <button type="button" data-autofocus className="btn" onClick={onClose}>
          Close
        </button>
      </div>
    </Modal>
  );
}

/** Build commit cut to 7 characters (`git --short` style). */
const shortCommit = (c: string) => c.slice(0, 7);

/** Version shown in cloud About: `build.version` (fallback lakard version) + ` · <commit 7>` when the commit is known. */
export function cloudVersionText(status: DaemonStatus): string {
  const version = status.build?.version ?? status.version;
  const commit = status.build?.commit;
  return commit ? `${version} · ${shortCommit(commit)}` : version;
}

/**
 * "About" (design "Settings · About"): version/channel/daemon/data folder + Copy build info + licenses. A cloud workspace
 * is derived from `status.cloud === true` (About's own status); the desktop app uses the updater's version + channel
 * (`useUpdateState`), a local browser keeps the lakard version + stable channel.
 */
function About() {
  const [status, setStatus] = useState<StatusState>(undefined);
  const [licenses, setLicenses] = useState(false);
  const [copied, setCopied] = useState(false);
  const updates = useUpdateState();
  const desktop = isDesktop();
  const load = useCallback(() => {
    api.status().then(setStatus, () => setStatus(null));
  }, []);
  useEffect(load, [load]);
  useRetry(load);

  // `/status` failed (null) → last known cloud status, so a cloud workspace does not fall back to the desktop rows.
  const cloud = status ? status.cloud === true : knownCloudStatus()?.cloud === true;
  // Desktop app: the app release version (not the lakard version from @lakar/schema); not loaded yet → lakard version.
  const appVersion = desktop ? updates.appVersion : undefined;
  const version = appVersion ?? status?.version;
  const channel = desktop ? (updates.channel ?? (isNightlyVersion(appVersion) ? 'nightly' : 'stable')) : 'stable';

  const buildInfo = !status
    ? ''
    : cloud
      ? [
          `Lakar Cloud ${status.build?.version ?? status.version}`,
          ...(status.build?.commit ? [`Commit: ${status.build.commit}`] : []),
          `Daemon: lakard ${status.version}`,
          `Node: ${status.node ?? 'unknown'}`,
        ].join('\n')
      : [`Lakar ${version}`, `Channel: ${channel}`, `Daemon: lakard ${status.version}`, `Node: ${status.node ?? 'unknown'}`, `Data folder: ${status.dataDir}`].join('\n');
  const copyBuild = async () => {
    try {
      await copyText(buildInfo);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // clipboard unavailable: leave the button without feedback
    }
  };

  const value = (v: ReactNode) => (status === undefined ? <span className="skeleton line" /> : status === null ? <span className="settings-unavailable">Unavailable</span> : v);
  return (
    <>
      <div className="settings-about" aria-busy={status === undefined}>
        {cloud ? (
          <AboutRow label="Version">{value(<span className="mono">{status ? cloudVersionText(status) : ''}</span>)}</AboutRow>
        ) : (
          <>
            <AboutRow label="Version">{value(<span className="mono">{version}</span>)}</AboutRow>
            <AboutRow label="Channel">{value(channel)}</AboutRow>
            <AboutRow label="Daemon">{value(<span className="mono">lakard {status?.version}</span>)}</AboutRow>
            <AboutRow label="Data folder">
              {value(
                <>
                  <span className="mono settings-path" title={status?.dataDir}>
                    {status?.dataDir}
                  </span>
                  {status && <CopyButton text={status.dataDir} />}
                </>,
              )}
            </AboutRow>
          </>
        )}
      </div>
      <div className="about-actions">
        <button type="button" className="btn" disabled={!status} onClick={() => void copyBuild()}>
          <Icon name={copied ? 'circleCheck' : 'copy'} size={15} />
          {copied ? 'Copied' : 'Copy build info'}
        </button>
        <button type="button" className="btn" onClick={() => setLicenses(true)}>
          Open-source licenses
        </button>
      </div>
      {licenses && <LicensesDialog onClose={() => setLicenses(false)} />}
    </>
  );
}

const ABOUT_LOCAL = 'Lakar runs locally. Your files stay on this computer, served by lakard.';
const ABOUT_CLOUD = 'Lakar Cloud workspace. Your files are stored in your Lakar workspace and sync live across browsers and connected agents.';

/**
 * Settings → General. Account section only when `cloud === true`. About description: the desktop app is always local;
 * in the browser it waits for `/status` (empty until answered, so a cloud workspace never shows the local copy).
 */
export function SettingsGeneral() {
  const cloud = useCloudWorkspace();
  const aboutDescription = isDesktop() || cloud === false ? ABOUT_LOCAL : cloud === true ? ABOUT_CLOUD : '';
  return (
    <div className="settings-sections">
      {cloud === true && (
        <SettingsSection title="Account" description="The Lakar account signed in to this workspace.">
          <CloudAccountSection />
        </SettingsSection>
      )}
      <SettingsSection title="Appearance" description="Choose how the app looks. System follows your OS setting.">
        <Appearance />
      </SettingsSection>
      <SettingsSection title="About" description={aboutDescription}>
        <About />
      </SettingsSection>
    </div>
  );
}
