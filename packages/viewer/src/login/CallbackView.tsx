// Web login OAuth callback (AD-C10): the token from `#token=` (already removed from the URL by `takeHashToken`)
// is sent through a hidden POST form to `/oauth/login/session` — replacing an inline nonce script.
import { useEffect, useRef, type ReactElement } from 'react';
import { Icon } from '../icons';
import { SignInShell } from '../signin/SignInShell';

export function CallbackView({ rid, csrf, token, submit }: { rid: string; csrf: string; token: string; submit?: (form: HTMLFormElement) => void }): ReactElement {
  const formRef = useRef<HTMLFormElement>(null);
  /** Submit-once guard — StrictMode runs the mount effect twice in dev. */
  const sent = useRef(false);
  useEffect(() => {
    const form = formRef.current;
    if (!form || sent.current) return;
    sent.current = true;
    (submit ?? ((f: HTMLFormElement) => f.submit()))(form);
  }, [submit]);
  return (
    <SignInShell pane="The design canvas your coding agents drive.">
      <div className="onboarding-heading">
        <h1 id="onboarding-title" tabIndex={-1} className="onboarding-title">
          Finishing sign-in…
        </h1>
      </div>
      <p className="onboarding-status" aria-live="polite">
        <Icon name="loaderCircle" size={16} className="spin" />
        Signing you in…
      </p>
      <form ref={formRef} method="post" action="/oauth/login/session" hidden>
        <input type="hidden" name="rid" value={rid} />
        <input type="hidden" name="csrf" value={csrf} />
        <input type="hidden" name="token" value={token} />
      </form>
    </SignInShell>
  );
}
