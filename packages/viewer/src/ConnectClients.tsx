// Komponen bersama "Connect to AI" (AD-C8) dan halaman MCP bundle login (amandemen AD-C10): tile logo harness,
// perintah + Copy, link install. Sengaja ringan — hanya `icons`, `harnessLogos`, dan `copy` — supaya bundle login
// tidak menarik `Connections.tsx`/`api.ts`/`activity.ts` (dijaga `login/loginHtml.test.ts`).
import { useRef } from 'react';
import { CopyButton } from './copy';
import { HARNESS_LOGOS } from './harnessLogos';
import { Icon } from './icons';

/** Tile logo 36×36 (board pe7T3): logo produk 20px, mark monokrom dua varian tema; `other` = ikon plug. */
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

/** Seleksi seluruh isi elemen (Range) supaya bisa disalin manual saat clipboard tidak tersedia. */
function selectContents(el: HTMLElement | null): void {
  const sel = el ? window.getSelection() : null;
  if (!el || !sel) return;
  const range = document.createRange();
  range.selectNodeContents(el);
  sel.removeAllRanges();
  sel.addRange(range);
}

/** Satu perintah shell/URL + tombol Copy sendiri; Copy gagal → teks diseleksi. */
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

/** Link eksternal bergaya tombol (tab baru). */
export function InstallLink({ href, label, className = 'btn small' }: { href: string; label: string; className?: string }) {
  return (
    <a className={className} href={href} target="_blank" rel="noopener noreferrer">
      {label}
      <Icon name="externalLink" size={13} />
    </a>
  );
}
