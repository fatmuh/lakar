// Lakar Capture background: click the icon → install the picker in that tab; fetch cross-site images when allowed.
// No network requests other than images that belong to the page being captured.
import { ALL_SITES, IMAGE_BYTES_MAX, IMAGE_TIMEOUT_MS, toBase64, type ImageAnswer, type Request } from './messages';

chrome.runtime.onInstalled.addListener(({ reason }) => {
  if (reason === 'install') void chrome.runtime.openOptionsPage();
});

chrome.action.onClicked.addListener((tab) => {
  const tabId = tab.id;
  if (tabId === undefined) return;
  chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] }).catch(async () => {
    // The browser's own pages (chrome://, Web Store) cannot be read by any extension.
    await chrome.action.setBadgeBackgroundColor({ tabId, color: '#6B7280' });
    await chrome.action.setBadgeText({ tabId, text: '!' });
    await chrome.action.setTitle({ tabId, title: 'Lakar Capture can’t read this page. Browser pages and the extension store are off limits.' });
  });
});

async function image(url: string): Promise<ImageAnswer> {
  if (!/^https?:/i.test(url) || !(await chrome.permissions.contains(ALL_SITES))) return undefined;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(IMAGE_TIMEOUT_MS), credentials: 'include' });
    if (!res.ok) return undefined;
    const blob = await res.blob();
    return blob.size > IMAGE_BYTES_MAX ? undefined : { type: blob.type, base64: await toBase64(blob) };
  } catch {
    return undefined;
  }
}

chrome.runtime.onMessage.addListener((message, _sender, answer) => {
  const m = message as Request;
  if (m.type === 'options') void chrome.runtime.openOptionsPage();
  else if (m.type === 'access') void chrome.permissions.contains(ALL_SITES).then(answer);
  else if (m.type === 'image') void image(m.url).then(answer);
  return m.type !== 'options';
});
