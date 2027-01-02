// Welcome and settings page: how to use it, and the permission for images from other sites (can be revoked again).
import { ALL_SITES } from './messages';

const $ = (id: string) => document.getElementById(id)!;
const toggle = $('toggle');

const show = (ok: boolean) => toggle.setAttribute('aria-checked', String(ok));
const keys = (names: string[]) => {
  const span = document.createElement('span');
  span.className = 'keys';
  for (const name of names) span.append(Object.assign(document.createElement('kbd'), { textContent: name }));
  return span;
};

toggle.addEventListener('click', () => {
  const on = toggle.getAttribute('aria-checked') === 'true';
  const change = on ? chrome.permissions.remove(ALL_SITES).then((gone) => !gone) : chrome.permissions.request(ALL_SITES);
  void change.then(show, () => undefined);
});
void chrome.permissions.contains(ALL_SITES).then(show);
void chrome.commands.getAll().then((all) => {
  // "Alt+Shift+L" on Windows/Linux, "⌥⇧L" on Mac.
  const key = all.find((c) => c.name === '_execute_action')?.shortcut;
  if (key) $('shortcut').append(' or press ', keys(key.includes('+') ? key.split('+') : [...key]));
});
if (/Mac/.test(navigator.platform)) $('paste').replaceWith(keys(['⌘', 'V']));
