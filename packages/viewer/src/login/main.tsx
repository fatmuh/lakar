// Web login bundle entry (AD-C10, `login.html`, base `/oauth/ui/`). No inline script (CSP `script-src
// 'self'`): the theme from `prefers-color-scheme` is set in this module before render. CSS = the whole `tokens.css` + `app.css`
// so it looks identical to the desktop gate.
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

// Coming back with the provider's Back button (bfcache) → reload: rid/csrf and button state must be fresh.
window.addEventListener('pageshow', (e) => {
  if (e.persisted) window.location.reload();
});

const boot = readBootstrap(document);
if (!boot.ok) console.warn('invalid login bootstrap:', boot.reason);
const bootstrap = boot.ok ? boot.value : { v: 1 as const, view: 'error' as const, errorPage: BOOTSTRAP_ERROR_PAGE };
const callbackToken = bootstrap.view === 'callback' ? takeHashToken(window) : undefined;

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <LoginApp bootstrap={bootstrap} {...(callbackToken !== undefined ? { callbackToken } : {})} />
  </StrictMode>,
);
