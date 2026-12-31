// Shell dua panel layar sign-in (gate desktop + halaman login web AD-C10): kolom kiri brand + konten,
// panel kanan vinyet kanvas + caption/benefit. Markup & kelas CSS identik dengan gate desktop lama.
import type { ReactElement, ReactNode } from 'react';
import { Icon, LakarMark } from '../icons';

/** `className` opsional ditambahkan ke `<main class="onboarding">` (mis. halaman MCP dengan kolom lebih lebar). */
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
          {/* Vinyet kanvas dekoratif: frame terpilih + kursor agen (bukan konten). */}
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
