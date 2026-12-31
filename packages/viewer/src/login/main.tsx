// Entry bundle login web (AD-C10, `login.html`, base `/oauth/ui/`). Tanpa script inline (CSP `script-src
// 'self'`): tema dari `prefers-color-scheme` diset di modul ini sebelum render. CSS = `tokens.css` + `app.css`
// utuh agar tampilan identik dengan gate desktop.
import '../tokens.css';
import '../app.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BOOTSTRAP_ERROR_PAGE, readBootstrap } from './bootstrap';
import { LoginApp, takeHashToken } from './LoginApp';

const media = window.matchMedia?.('(prefers-color-scheme: dark)');
const applyTheme = () => {
  document.documentElement.dataset.theme = media?.matches ? 'dark' : 'light';
};
applyTheme();
media?.addEventListener('change', applyTheme);

// Kembali lewat tombol Back dari provider (bfcache) → muat ulang: rid/csrf & state tombol harus segar.
window.addEventListener('pageshow', (e) => {
  if (e.persisted) window.location.reload();
});

const boot = readBootstrap(document);
if (!boot.ok) console.warn('bootstrap login tidak valid:', boot.reason);
const bootstrap = boot.ok ? boot.value : { v: 1 as const, view: 'error' as const, errorPage: BOOTSTRAP_ERROR_PAGE };
const callbackToken = bootstrap.view === 'callback' ? takeHashToken(window) : undefined;

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <LoginApp bootstrap={bootstrap} {...(callbackToken !== undefined ? { callbackToken } : {})} />
  </StrictMode>,
);
