// Update banner on Recents (design Section 11 `vQY8e` ready / `mOkHY` updated), Offline Banner pattern:
// - "ready" (accent-soft): an auto-downloaded update waits for a restart — What's new + Restart now.
// - "updated" (success tone): the app was just updated — See what's new + Dismiss (permanent).
// In the browser the component renders nothing (the updater exists only in the desktop app).
import { UPDATES_HASH } from './files';
import { Icon } from './icons';
import { dismissUpdated, displayVersion, installAndRelaunch, isDesktop, useUpdateState } from './updates';

export function UpdateBanner() {
  const s = useUpdateState();
  if (!isDesktop()) return null;
  if (s.status === 'ready' && s.update) {
    return (
      <div className="update-banner accent" role="status">
        <Icon name="download" size={16} className="update-icon" />
        <div className="update-text">
          <strong>Lakar {displayVersion(s.update.version)} is ready to install</strong>
          <span>Restart to finish updating.</span>
        </div>
        <a className="btn" href={UPDATES_HASH}>
          What’s new
        </a>
        <button type="button" className="btn primary" onClick={() => void installAndRelaunch()}>
          <Icon name="refresh" size={14} />
          Restart now
        </button>
      </div>
    );
  }
  if (s.justUpdated) {
    return (
      <div className="update-banner success" role="status">
        <Icon name="circleCheck" size={16} className="update-icon" />
        <div className="update-text">
          <strong>Updated to Lakar {displayVersion(s.justUpdated.version)}</strong>
        </div>
        <a className="btn" href={UPDATES_HASH}>
          See what’s new
        </a>
        <button type="button" className="btn" onClick={dismissUpdated}>
          Dismiss
        </button>
      </div>
    );
  }
  return null;
}
