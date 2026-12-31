// Salin ke clipboard + tombol Copy. Modul ringan (hanya `icons`) supaya bundle login web (AD-C10, halaman MCP)
// bisa memakainya tanpa menarik `Connections.tsx`/`api.ts`/`activity.ts`. `Connections.tsx` me-re-export keduanya.
import { useState } from 'react';
import { Icon } from './icons';

/**
 * Salin teks: Clipboard API bila ada, selain itu textarea + `execCommand('copy')` (webview tanpa Clipboard API).
 * Gagal → melempar.
 */
export async function copyText(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      // jatuh ke cara lama di bawah
    }
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  const ok = document.execCommand('copy');
  ta.remove();
  if (!ok) throw new Error('clipboard tidak tersedia');
}

/** Tombol Copy kecil; `onFail` dipanggil bila clipboard tidak tersedia (mis. untuk menyeleksi teks agar disalin manual). */
export function CopyButton({ text, label = 'Copy', className = '', onFail }: { text: string; label?: string; className?: string; onFail?: () => void }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await copyText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // clipboard tidak tersedia: teks tetap terlihat dan bisa diseleksi manual
      onFail?.();
    }
  };
  return (
    <button type="button" className={`btn small ${className}`} onClick={copy}>
      <Icon name={copied ? 'circleCheck' : 'copy'} size={13} />
      {copied ? 'Copied' : label}
    </button>
  );
}
