// OAuth consent screen (AD-C10): a plain HTML POST form to `/oauth/decision` (`rid`, `csrf`, `decision`).
// Cancel is deliberately before Allow in the DOM so implicit submit (Enter) picks `deny`.
import type { ReactElement } from 'react';
import { initialsOf } from '../cloudAuth';
import { Icon } from '../icons';
import { SignInShell } from '../signin/SignInShell';
import type { LoginBootstrap } from './bootstrap';

export function ConsentView({
  rid,
  csrf,
  clientName,
  consent,
}: {
  rid: string;
  csrf: string;
  clientName: string | undefined;
  consent: NonNullable<LoginBootstrap['consent']>;
}): ReactElement {
  const app = clientName ?? 'this app';
  const name = consent.userName?.trim();
  return (
    <SignInShell pane="Only allow apps you trust — they act as you in your Lakar workspace.">
      <div className="onboarding-heading onboarding-heading-badge">
        <span className="onboarding-badge" aria-hidden="true">
          <Icon name="shieldCheck" size={20} />
        </span>
        <h1 id="onboarding-title" tabIndex={-1} className="onboarding-title">
          Allow {app} to use your Lakar account?
        </h1>
        <p className="onboarding-tagline">It will be able to read and edit your Lakar files on your behalf.</p>
        {consent.kind === 'cimd' && consent.clientId !== undefined && (
          <p className="onboarding-hint onboarding-consent-id">
            App ID: <span className="mono">{consent.clientId}</span>
          </p>
        )}
      </div>
      <form className="onboarding-stack" method="post" action="/oauth/decision">
        <input type="hidden" name="rid" value={rid} />
        <input type="hidden" name="csrf" value={csrf} />
        {consent.kind === 'dcr' && (
          <div className="onboarding-note" role="note">
            <Icon name="alert" size={16} className="onboarding-note-icon" />
            <div className="onboarding-note-copy">
              <p className="onboarding-note-text">This app registered itself and has not been verified by Lakar.</p>
            </div>
          </div>
        )}
        <div className="onboarding-account">
          <span className="onboarding-avatar" aria-hidden="true">
            {initialsOf({ id: '', email: consent.userEmail, ...(name ? { name } : {}) })}
          </span>
          <span className="onboarding-identity">
            <span className="onboarding-identity-name">{name || consent.userEmail}</span>
            {name && <span className="onboarding-identity-email">{consent.userEmail}</span>}
          </span>
        </div>
        <p className="onboarding-hint">After you allow, you’ll be sent to {consent.redirectHost}</p>
        <div className="onboarding-consent-actions">
          <button type="submit" name="decision" value="deny" className="btn onboarding-btn">
            Cancel
          </button>
          <button type="submit" name="decision" value="allow" className="btn primary onboarding-btn">
            Allow
          </button>
        </div>
        <button type="submit" name="decision" value="switch" className="text-btn onboarding-text-link">
          Use a different account
        </button>
      </form>
    </SignInShell>
  );
}
