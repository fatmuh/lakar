// Theme before module CSS/JS load (no light flash); same rules as viewer src/theme.ts.
// A separate file (not inline) so the app.lakar.dev CSP can forbid inline scripts.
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
