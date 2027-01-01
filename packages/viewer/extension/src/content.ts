// Pemilih di halaman: sorot elemen di bawah kursor, klik atau Enter untuk mengambilnya, atau ambil satu halaman penuh.
// UI-nya di shadow root tertutup supaya CSS halaman dan Lakar Capture tidak saling mengganggu.
import { capture, CaptureError } from './capture';
import type { MotionMode } from '@lakar/codegen/capture';
import { begun, captureMotion, HOST } from './motion/capture';
import { CSS_TEXT, ICONS, loadFont, nameOf } from './look';
import type { ImageAnswer, Request } from './messages';

const ask = <T>(m: Request) => chrome.runtime.sendMessage(m) as Promise<T>;

const make = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text = ''): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
};

function start(): void {
  const host = document.createElement(HOST);
  host.style.cssText = 'all: initial; position: fixed; inset: 0; z-index: 2147483647; pointer-events: none;';
  const root = host.attachShadow({ mode: 'closed' });
  // Stylesheet terkonstruksi: tidak kena CSP `style-src` halaman.
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(CSS_TEXT);
  root.adoptedStyleSheets = [sheet];
  const ui = make('div', 'ui');
  const shield = make('div', 'shield');
  shield.style.pointerEvents = 'auto';
  const box = make('div', 'box');
  const tag = make('div', 'tag');
  box.append(make('i', ''), make('i', ''), make('i', ''), make('i', ''), tag);
  const bar = make('div', 'bar');
  bar.style.pointerEvents = 'auto';
  bar.setAttribute('role', 'dialog');
  bar.setAttribute('aria-label', 'Lakar Capture');
  ui.append(shield, box, bar);
  root.append(ui);
  document.documentElement.append(host);
  const font = loadFont();

  let current: Element | undefined;
  /** Elemen yang ditinggalkan dengan panah atas, supaya panah bawah bisa kembali. */
  let trail: Element[] = [];
  let busy = false;
  const stop = new AbortController();
  const close = () => {
    stop.abort();
    document.fonts.delete(font);
    host.remove();
  };

  host.addEventListener('lakar-close', close);

  const svg = (cls: string, icon: string) => {
    const e = make('span', cls);
    e.innerHTML = icon;
    return e;
  };
  const button = (cls: string, text: string, click: () => void, icon = '') => {
    const b = make('button', cls);
    b.type = 'button';
    b.innerHTML = icon;
    b.append(text);
    b.onclick = click;
    return b;
  };
  const closeButton = () => {
    const b = button('icon', '', close, ICONS.close);
    b.setAttribute('aria-label', 'Close');
    return b;
  };
  const say = (text: string) => make('div', 'say', text);
  /** Petunjuk dengan tombol papan ketik: bagian dalam `[…]` menjadi tombol. */
  const keys = (cls: string, text: string) => {
    const e = make('div', `soft ${cls}`);
    for (const part of text.split(/(\[[^\]]+\])/)) if (part.trim()) e.append(part.startsWith('[') ? make('kbd', '', part.slice(1, -1)) : make('span', '', part.trim()));
    return e;
  };
  const row = (...kids: Node[]) => {
    const r = make('div', 'row');
    r.append(...kids);
    return r;
  };
  const note = (text: string, allow: boolean) => {
    const r = row(say(text));
    r.classList.add('note');
    r.insertAdjacentHTML('afterbegin', ICONS.image);
    if (allow) {
      r.append(
        button('link', 'Allow images', () => {
          void ask({ type: 'options' });
          close();
        }),
      );
    }
    return r;
  };
  // Status dibacakan pembaca layar; wadahnya tetap sama sepanjang hidup bilah.
  const live = make('div', '');
  live.setAttribute('role', 'status');
  bar.append(live);

  const highlight = (el: Element | undefined) => {
    current = el;
    if (!el) {
      box.style.display = 'none';
      return;
    }
    const r = el.getBoundingClientRect();
    box.style.cssText = `display: block; left: ${r.left}px; top: ${r.top}px; width: ${r.width}px; height: ${r.height}px;`;
    tag.replaceChildren(nameOf(el), make('span', '', `${Math.round(r.width)} × ${Math.round(r.height)}`));
    // Di bawah elemen seperti label ukuran di Lakar; tetap di dalam layar untuk elemen yang besar.
    const middle = (Math.max(r.left, 0) + Math.min(r.right, innerWidth)) / 2;
    tag.style.left = `${Math.min(Math.max(middle, 64), innerWidth - 64)}px`;
    tag.style.top = `${r.bottom + 28 < innerHeight ? Math.max(r.bottom + 8, 8) : Math.max(Math.min(r.top - 26, innerHeight - 26), 8)}px`;
  };
  const under = (x: number, y: number): Element | undefined => {
    let at: Element | undefined = document.elementsFromPoint(x, y).find((e) => e !== host);
    // Masuk ke komponen web (shadow root terbuka).
    for (let inner = at?.shadowRoot?.elementFromPoint(x, y); inner && inner !== at; inner = inner.shadowRoot?.elementFromPoint(x, y)) at = inner;
    // Bagian dalam ikon jarang berguna sendirian: ambil <svg>-nya.
    return at?.closest('svg') ?? (at === document.documentElement ? document.body : at);
  };
  const parentOf = (e: Element) => e.parentElement ?? ((e.getRootNode() as ShadowRoot).host as Element | undefined);

  /** `mode` other than `static` also records motion; a whole page is loaded again for it, and this runs once more there. */
  const run = async (target: Element | 'page', mode: MotionMode = 'static', resumed = false) => {
    if (busy) return;
    busy = true;
    shield.remove();
    if (target === 'page') highlight(undefined);
    else {
      highlight(target);
      box.classList.add('working');
    }
    const status = say('Starting…');
    const track = make('div', 'track');
    const working = row(make('div', 'spin'), status);
    working.classList.add('busy');
    live.replaceChildren(working);
    bar.replaceChildren(live, track);
    const access = await ask<boolean>({ type: 'access' }).catch(() => false);
    const onStep = (text: string, part = 0) => {
      status.textContent = text;
      track.style.transform = `scaleX(${part})`;
    };
    try {
      if (mode !== 'static' && !begun()) {
        // On success this page is gone before an answer comes.
        if (target === 'page' && !resumed) {
          // The opening belongs at the top of the page, not where the browser would scroll back to.
          const before = history.scrollRestoration;
          history.scrollRestoration = 'manual';
          await ask<boolean>({ type: 'reload', mode }).catch(() => false);
          history.scrollRestoration = before;
        }
        await ask<boolean>({ type: 'clock' }).catch(() => false);
      }
      const opts = { skip: (el: Element) => el === host, ask: (url: string) => ask<ImageAnswer>({ type: 'image', url }), onStep };
      const done = mode === 'static' ? await capture(target, opts) : await captureMotion(target, mode, opts);
      const paste = /Mac/.test(navigator.platform) ? '[⌘] [V]' : '[Ctrl] [V]';
      live.replaceChildren(row(svg('badge', ICONS.check), say(target === 'page' ? 'Page copied' : `${nameOf(target)} copied`), make('div', 'rule'), keys('', `Paste in Lakar with ${paste}`), closeButton()));
      bar.replaceChildren(live);
      if (done.truncated) bar.append(note('This page is very long, so the end was left out.', false));
      const left = `${done.missing} ${done.missing === 1 ? 'image was' : 'images were'} left out`;
      if (done.missing) bar.append(access ? note(`${left}. The browser couldn’t read ${done.missing === 1 ? 'it' : 'them'}.`, false) : note(`${left}. Allow images from other sites to include them.`, true));
      else if (!done.truncated) setTimeout(close, 6000);
    } catch (e) {
      if (!(e instanceof CaptureError)) console.error('Lakar Capture:', e);
      const again = button('plain', 'Try again', () => {
        close();
        start();
      });
      const why = e instanceof CaptureError ? e.message : 'This page couldn’t be captured. Try a smaller part of it.';
      live.replaceChildren(row(svg('badge bad', ICONS.alert), say(why), again, closeButton()));
      bar.replaceChildren(live);
    } finally {
      highlight(undefined);
    }
  };

  // The page is copied at the size it has now, so the bar says which size that is.
  const size = make('div', 'soft size');
  const showSize = () => (size.textContent = `${document.documentElement.clientWidth} × ${innerHeight}`);
  size.title = 'Page size';
  showSize();
  live.append(
    row(
      svg('mark', ICONS.mark),
      make('div', 'rule'),
      say('Click what you want to copy'),
      size,
      keys('keys', '[↑] [↓] to resize'),
      button('primary', 'Full page', () => void run('page'), ICONS.page),
      closeButton(),
    ),
  );
  void ask<boolean>({ type: 'access' }).then(
    (ok) => {
      if (!ok && !busy) bar.append(note('Images from other sites will be left out.', true));
    },
    () => undefined,
  );

  // The page was loaded again for a recording: carry on with it.
  void ask<MotionMode | undefined>({ type: 'resume' }).then(
    (mode) => {
      if (begun() || mode) void run('page', mode === 'both' ? 'both' : 'playable', true);
    },
    () => undefined,
  );
  // For controls that offer a mode, and tests. Only scripts of the extension can see it.
  Object.assign(globalThis, { lakarRun: run });

  const on = <K extends keyof WindowEventMap>(type: K, f: (e: WindowEventMap[K]) => void) => window.addEventListener(type, f, { capture: true, signal: stop.signal });
  shield.addEventListener('pointermove', (e) => {
    trail = [];
    highlight(under(e.clientX, e.clientY));
  });
  shield.addEventListener('click', (e) => {
    const el = under(e.clientX, e.clientY);
    if (el) void run(el);
  });
  on('scroll', () => highlight(current));
  on('resize', () => {
    highlight(current);
    showSize();
  });
  on('keydown', (e) => {
    const take = () => {
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    if (e.key === 'Escape') {
      take();
      close();
    } else if (busy || (root.activeElement && /^(Enter| )$/.test(e.key))) return;
    else if (e.key === 'ArrowUp' && current) {
      take();
      const up = parentOf(current);
      if (up && up !== document.documentElement) {
        trail.push(current);
        highlight(up);
      }
    } else if (e.key === 'ArrowDown' && current) {
      take();
      highlight(trail.pop() ?? current.firstElementChild ?? current);
    } else if (e.key === 'Enter' && (current || e.ctrlKey || e.metaKey)) {
      take();
      void run(e.ctrlKey || e.metaKey ? 'page' : current!);
    }
  });
}

// Klik ikon lagi saat pemilih terbuka = tutup.
const open = document.querySelector(HOST);
if (open) open.dispatchEvent(new Event('lakar-close'));
else start();
