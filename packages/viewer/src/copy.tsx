// Copy to clipboard + Copy button. A light module (only `icons`) so the web login bundle (AD-C10, MCP page)
// can use it without pulling in `Connections.tsx`/`api.ts`/`activity.ts`. `Connections.tsx` re-exports both.
import { useState } from 'react';
import { Icon } from './icons';

/**
 * Copy text: Clipboard API if present, otherwise textarea + `execCommand('copy')` (webviews without the Clipboard API).
 * Failure → throws.
 */
export async function copyText(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      // fall back to the old way below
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
  if (!ok) throw new Error('clipboard not available');
}

/** Small Copy button; `onFail` is called when the clipboard is unavailable (e.g. to select the text for manual copying). */
export function CopyButton({ text, label = 'Copy', className = '', onFail }: { text: string; label?: string; className?: string; onFail?: () => void }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await copyText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // clipboard unavailable: the text stays visible and can be selected by hand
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
