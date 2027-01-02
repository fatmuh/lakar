// Lakar Capture background: click the icon → install the picker in that tab; fetch cross-site images when allowed; load a
// tab again to record its motion. No network requests other than images that belong to the page being captured.
import type { MotionMode } from '@lakar/codegen/capture';
import { ALL_SITES, IMAGE_BYTES_MAX, IMAGE_TIMEOUT_MS, RELOAD_TIMEOUT_MS, toBase64, type ImageAnswer, type Request } from './messages';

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

async function image(url: string, plain = false): Promise<ImageAnswer> {
  if (!/^https?:/i.test(url) || !(await chrome.permissions.contains(ALL_SITES))) return undefined;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(IMAGE_TIMEOUT_MS), credentials: plain ? 'omit' : 'include' });
    if (!res.ok) return undefined;
    const blob = await res.blob();
    return blob.size > IMAGE_BYTES_MAX ? undefined : { type: blob.type, base64: await toBase64(blob) };
  } catch {
    return undefined;
  }
}

/** Tabs that were loaded again to be recorded, and what for. */
const again = new Map<number, MotionMode>();
/** Load a tab again and start recording before its scripts get far. The bar comes back by itself. */
async function reload(tabId: number, mode: MotionMode): Promise<boolean> {
  let seen: (tabId: number, info: { status?: string }) => void = () => undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let loaded = false;
  try {
    again.set(tabId, mode);
    const loading = new Promise<void>((done, fail) => {
      seen = (id, info) => id === tabId && info.status === 'loading' && done();
      timer = setTimeout(() => fail(new Error('the page did not load again')), RELOAD_TIMEOUT_MS);
    });
    chrome.tabs.onUpdated.addListener(seen);
    await chrome.tabs.reload(tabId);
    await loading;
    loaded = true;
    // Both at once: each waits only for the document to exist. Without them the bar still opens, and records from there on.
    await Promise.allSettled([
      chrome.scripting.executeScript({ target: { tabId }, files: ['clock.js'], world: 'MAIN', injectImmediately: true }),
      chrome.scripting.executeScript({ target: { tabId }, files: ['record.js'], injectImmediately: true }),
    ]);
    await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] });
    return true;
  } catch {
    again.delete(tabId);
    return loaded;
  } finally {
    clearTimeout(timer);
    chrome.tabs.onUpdated.removeListener(seen);
  }
}

chrome.runtime.onMessage.addListener((message, sender, answer) => {
  const m = message as Request;
  if (m.type === 'options') void chrome.runtime.openOptionsPage();
  else if (m.type === 'access') void chrome.permissions.contains(ALL_SITES).then(answer);
  else if (m.type === 'image') void image(m.url, m.plain).then(answer);
  else if (m.type === 'reload' || m.type === 'clock' || m.type === 'resume') {
    const tabId = sender.tab?.id;
    if (tabId === undefined) answer(undefined);
    else if (m.type === 'reload') void reload(tabId, m.mode).then(answer);
    else if (m.type === 'clock') void chrome.scripting.executeScript({ target: { tabId }, files: ['clock.js'], world: 'MAIN' }).then(() => answer(true), () => answer(false));
    else {
      answer(again.get(tabId));
      again.delete(tabId);
    }
  }
  return m.type !== 'options';
});
