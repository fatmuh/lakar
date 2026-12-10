import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@lakar/viewer/src/tokens.css';
import '@lakar/viewer/src/app.css';
import './web.css';
import { initTheme } from '@lakar/viewer/src/theme';
import { WebApp } from './WebApp';

// Tema sebelum render pertama supaya tidak berkedip terang → gelap.
initTheme();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <WebApp />
  </StrictMode>,
);
