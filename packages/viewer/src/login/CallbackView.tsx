// Callback OAuth login web (AD-C10): token dari `#token=` (sudah dihapus dari URL oleh `takeHashToken`)
// dikirim lewat form POST tersembunyi ke `/oauth/login/session` — pengganti script inline ber-nonce.
import { useEffect, useRef, type ReactElement } from 'react';
import { Icon } from '../icons';
import { SignInShell } from '../signin/SignInShell';

export function CallbackView({ rid, csrf, token, submit }: { rid: string; csrf: string; token: string; submit?: (form: HTMLFormElement) => void }): ReactElement {
  const formRef = useRef<HTMLFormElement>(null);
  /** Guard submit sekali — StrictMode menjalankan efek mount dua kali di dev. */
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
