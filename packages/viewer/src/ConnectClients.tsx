// Components shared by "Connect to AI" (AD-C8) and the MCP page of the login bundle (AD-C10 amendment): harness logo tile,
// command + Copy, install link. Deliberately light — only `icons`, `harnessLogos`, and `copy` — so the login bundle
// does not pull in `Connections.tsx`/`api.ts`/`activity.ts` (guarded by `login/loginHtml.test.ts`).
import { useRef } from 'react';
import { CopyButton } from './copy';
import { HARNESS_LOGOS } from './harnessLogos';
import { Icon } from './icons';

/** 36×36 logo tile (board pe7T3): 20px product logo, monochrome mark with two theme variants; `other` = plug icon. */
export function HarnessLogoTile({ id, dim, className = '' }: { id: string; dim?: boolean; className?: string }) {
  const logo = HARNESS_LOGOS[id];
  return (
    <span className={`conn-install-icon${dim ? ' dim' : ''}${className ? ` ${className}` : ''}`} aria-hidden="true">
      {!logo ? (
        <Icon name={id === 'other' ? 'plug' : 'squareTerminal'} size={16} />
      ) : 'src' in logo ? (
        <img className="conn-logo" src={logo.src} alt="" width={20} height={20} draggable={false} />
      ) : (
        <>
          <img className="conn-logo on-dark" src={logo.dark} alt="" width={20} height={20} draggable={false} />
          <img className="conn-logo on-light" src={logo.light} alt="" width={20} height={20} draggable={false} />
        </>
      )}
    </span>
  );
}

/** Select the whole element content (Range) so it can be copied manually when the clipboard is unavailable. */
function selectContents(el: HTMLElement | null): void {
  const sel = el ? window.getSelection() : null;
  if (!el || !sel) return;
  const range = document.createRange();
  range.selectNodeContents(el);
  sel.removeAllRanges();
  sel.addRange(range);
}

/** One shell command/URL + its own Copy button; Copy fails → the text is selected. */
export function Command({ text }: { text: string }) {
  const code = useRef<HTMLElement>(null);
  return (
    <div className="connect-cmd">
      <code ref={code} className="mono">
        {text}
      </code>
      <CopyButton text={text} onFail={() => selectContents(code.current)} />
    </div>
  );
}

/** Button-styled external link (new tab). */
export function InstallLink({ href, label, className = 'btn small' }: { href: string; label: string; className?: string }) {
  return (
    <a className={className} href={href} target="_blank" rel="noopener noreferrer">
      {label}
      <Icon name="externalLink" size={13} />
    </a>
  );
}
