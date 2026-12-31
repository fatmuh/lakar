// Banner saat lakard tidak bisa dihubungi (desain "Viewer — Desktop — Offline"): merah, perintah restart, Retry.
// Workspace cloud (spec-viewer-cloud-parity): tanpa perintah systemctl — workspace dikelola Lakar Cloud; status cloud
// diambil dari `/status` terakhir yang berhasil (`knownCloudStatus`), karena `/status` gagal saat offline.
import { useState } from 'react';
import { connection } from './api';
import { knownCloudStatus, useCloudWorkspace } from './cloudWorkspace';
import { Icon } from './icons';

const RESTART = 'systemctl --user restart lakard';

export function OfflineBanner() {
  const live = useCloudWorkspace();
  const cloud = live === true || knownCloudStatus()?.cloud === true;
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(RESTART);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // clipboard tidak tersedia (konteks tidak aman): abaikan
    }
  };
  if (cloud) {
    return (
      <div className="offline-banner" role="alert">
        <Icon name="wifiOff" size={16} className="offline-icon" />
        <div className="offline-text">
          <strong>Can't reach your Lakar workspace</strong>
          <span>Changes from agents will show here once it's back. Your files are safe in your workspace.</span>
        </div>
        <button type="button" className="btn primary" onClick={() => connection.retry()}>
          <Icon name="refresh" size={14} />
          Retry
        </button>
      </div>
    );
  }
  return (
    <div className="offline-banner" role="alert">
      <Icon name="wifiOff" size={16} className="offline-icon" />
      <div className="offline-text">
        <strong>Can't reach lakard at {location.origin}</strong>
        <span>Agent changes won't show here until it's back. Your file is safe on disk.</span>
      </div>
      <div className="offline-command">
        <code>{RESTART}</code>
        <button type="button" className="icon-btn" aria-label="Copy command" onClick={copy}>
          <Icon name={copied ? 'circleCheck' : 'copy'} size={13} />
        </button>
      </div>
      <button type="button" className="btn primary" onClick={() => connection.retry()}>
        <Icon name="refresh" size={14} />
        Retry
      </button>
    </div>
  );
}
