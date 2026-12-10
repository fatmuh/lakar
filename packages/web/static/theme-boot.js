// Tema sebelum CSS/JS modul dimuat (tanpa kedip terang); aturan sama dengan viewer src/theme.ts.
// File terpisah (bukan inline) supaya CSP app.lakar.dev bisa melarang script inline.
(function () {
  var pref = 'system';
  try {
    var v = localStorage.getItem('lakar.viewer.theme');
    if (v === 'light' || v === 'dark' || v === 'system') pref = v;
  } catch (e) {}
  var dark = false;
  try {
    dark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  } catch (e) {}
  document.documentElement.dataset.theme = pref === 'system' ? (dark ? 'dark' : 'light') : pref;
})();
