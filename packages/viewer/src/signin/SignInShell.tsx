// Two-panel shell of the sign-in screens (desktop gate + web login page AD-C10): left column brand + content,
// right panel canvas vignette + caption/benefit. Markup and CSS classes identical to the old desktop gate.
import type { ReactElement, ReactNode } from 'react';
import { Icon, LakarMark } from '../icons';

/** Optional `className` added to `<main class="onboarding">` (e.g. the MCP page with a wider column). */
export function SignInShell({ children, pane, className }: { children: ReactNode; pane: ReactElement | string; className?: string }): ReactElement {
  return (
    <main className={className ? `onboarding ${className}` : 'onboarding'} aria-labelledby="onboarding-title">
      <div className="onboarding-panel">
        <div className="onboarding-column">
          <div className="onboarding-brand">
            <span className="onboarding-logo" aria-hidden="true">
              <LakarMark size={16} />
            </span>
            <span className="onboarding-wordmark">Lakar</span>
          </div>
          <div className="onboarding-content">{children}</div>
        </div>
        <div className="onboarding-pane">
          {/* Decorative canvas vignette: a selected frame + agent cursor (not content). */}
          <div className="onboarding-vignette" aria-hidden="true">
            <div className="onboarding-vignette-art">
              <div className="onboarding-mock">
                <span className="onboarding-mock-bar" />
                <span className="onboarding-mock-hero" />
                <span className="onboarding-mock-line" />
                <span className="onboarding-mock-line short" />
              </div>
              <div className="onboarding-mock-back" />
              <div className="onboarding-selection">
                <span />
                <span />
                <span />
                <span />
              </div>
              <Icon name="pointer" size={16} className="onboarding-cursor" />
              <span className="onboarding-agent-tag">agent</span>
            </div>
          </div>
          {typeof pane === 'string' ? <p className="onboarding-caption">{pane}</p> : pane}
        </div>
      </div>
    </main>
  );
}
