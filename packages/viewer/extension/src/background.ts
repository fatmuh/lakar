// Latar belakang Lakar Capture: klik ikon → pasang pemilih di tab itu; mengambil gambar lintas situs bila diizinkan.
// Tidak ada permintaan jaringan selain gambar milik halaman yang sedang diambil.
import { ALL_SITES, IMAGE_BYTES_MAX, IMAGE_TIMEOUT_MS, toBase64, type ImageAnswer, type Request } from './messages';

chrome.runtime.onInstalled.addListener(({ reason }) => {
  if (reason === 'install') void chrome.runtime.openOptionsPage();
});

chrome.action.onClicked.addListener((tab) => {
  const tabId = tab.id;
  if (tabId === undefined) return;
  chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] }).catch(async () => {
    // Halaman browser sendiri (chrome://, Web Store) tidak bisa dibaca ekstensi mana pun.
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
