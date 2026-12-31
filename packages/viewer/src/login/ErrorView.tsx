// Halaman error login web (AD-C10): bootstrap `view:'error'` dari api/gateway, atau bootstrap rusak/hilang.
import type { ReactElement } from 'react';
import { Icon } from '../icons';
import { SignInShell } from '../signin/SignInShell';
import type { LoginBootstrap } from './bootstrap';

export function ErrorView({ page }: { page: NonNullable<LoginBootstrap['errorPage']> }): ReactElement {
  return (
    <SignInShell pane="The design canvas your coding agents drive.">
      <div className="onboarding-heading">
        <h1 id="onboarding-title" tabIndex={-1} className="onboarding-title">
          {page.title}
        </h1>
      </div>
      <div className="onboarding-stack">
        <div className="onboarding-note" role="note">
          <Icon name="alert" size={16} className="onboarding-note-icon" />
          <div className="onboarding-note-copy">
            <p className="onboarding-note-text">{page.detail}</p>
          </div>
        </div>
        {page.action && (
          <a className="btn primary onboarding-btn" href={page.action.href}>
            {page.action.label}
          </a>
        )}
      </div>
    </SignInShell>
  );
}
