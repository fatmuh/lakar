// The picker on the page: highlights the element under the cursor, click or Enter copies it, or the full page is copied.
// Its UI lives in a closed shadow root, so the page's CSS and Lakar Capture don't affect each other.
import { capture, CaptureError } from './capture';
import type { MotionMode } from '@lakar/codegen/capture';
import { begun, captureMotion, HOST } from './motion/capture';
import { CSS_TEXT, ICONS, loadFont, nameOf } from './look';
import type { ImageAnswer, Request } from './messages';

/** What the copy becomes in Lakar. Same words as Import from URL. */
const MOTIONS = [
  ['static', 'Static', 'Editable layers, no motion'],
  ['playable', 'Playable', 'Editable layers that move when you press Play'],
  ['both', 'Both', 'Two boards side by side: one static, one playable'],
] as const;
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
  // A constructed stylesheet: the page's CSP `style-src` doesn't apply to it.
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
  /** Elements left with the up arrow, so the down arrow can go back. */
  let trail: Element[] = [];
  let busy = false;
  let motion: MotionMode = 'static';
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
  /** A hint with keyboard keys: the parts inside `[…]` become keys. */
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
  // Screen readers announce the status; its container stays the same for as long as the bar lives.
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
    // Below the element, like the size label in Lakar; kept inside the window for large elements.
    const middle = (Math.max(r.left, 0) + Math.min(r.right, innerWidth)) / 2;
    tag.style.left = `${Math.min(Math.max(middle, 64), innerWidth - 64)}px`;
    tag.style.top = `${r.bottom + 28 < innerHeight ? Math.max(r.bottom + 8, 8) : Math.max(Math.min(r.top - 26, innerHeight - 26), 8)}px`;
  };
  const under = (x: number, y: number): Element | undefined => {
    let at: Element | undefined = document.elementsFromPoint(x, y).find((e) => e !== host);
    // Go into web components (open shadow root).
    for (let inner = at?.shadowRoot?.elementFromPoint(x, y); inner && inner !== at; inner = inner.shadowRoot?.elementFromPoint(x, y)) at = inner;
    // The inside of an icon is rarely useful alone: take its <svg>.
    return at?.closest('svg') ?? (at === document.documentElement ? document.body : at);
  };
  const parentOf = (e: Element) => e.parentElement ?? ((e.getRootNode() as ShadowRoot).host as Element | undefined);

  /** `mode` other than `static` also records motion; a whole page is loaded again for it, and this runs once more there. */
  const run = async (target: Element | 'page', mode: MotionMode = motion, resumed = false) => {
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
      const opts = { skip: (el: Element) => el === host, ask: (url: string, plain?: boolean) => ask<ImageAnswer>({ type: 'image', url, ...(plain ? { plain } : {}) }), onStep, signal: stop.signal };
      const done = mode === 'static' ? await capture(target, opts) : await captureMotion(target, mode, opts);
      const paste = /Mac/.test(navigator.platform) ? '[⌘] [V]' : '[Ctrl] [V]';
      live.replaceChildren(row(svg('badge', ICONS.check), say(target === 'page' ? 'Page copied' : `${nameOf(target)} copied`), make('div', 'rule'), keys('', `Paste in Lakar with ${paste}`), closeButton()));
      bar.replaceChildren(live);
      if (done.truncated) bar.append(note('This page is very long, so the end was left out.', false));
      const left = `${done.missing} ${done.missing === 1 ? 'image was' : 'images were'} left out`;
      if (done.missing) bar.append(access ? note(`${left}. The browser couldn’t read ${done.missing === 1 ? 'it' : 'them'}.`, false) : note(`${left}. Allow images from other sites to include them.`, true));
      else if (!done.truncated) setTimeout(close, 6000);
    } catch (e) {
      if (stop.signal.aborted) return;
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
  const choices = make('div', 'choices');
  choices.setAttribute('role', 'radiogroup');
  choices.setAttribute('aria-label', 'Motion');
  for (const [value, name, about] of MOTIONS) {
    const label = make('label', '');
    const input = make('input', '');
    input.type = 'radio';
    input.name = 'motion';
    input.checked = value === motion;
    input.onchange = () => (motion = value);
    label.title = about;
    label.append(input, make('span', '', name));
    choices.append(label);
  }
  live.append(
    row(
      svg('mark', ICONS.mark),
      make('div', 'rule'),
      say('Click what you want to copy'),
      size,
      keys('keys', '[↑] [↓] to resize'),
      choices,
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
  // For tests. Only scripts of the extension can see it.
  Object.assign(globalThis, { lakarRun: run });

  const on = <K extends keyof WindowEventMap>(type: K, f: (e: WindowEventMap[K]) => void) => window.addEventListener(type, f, { capture: true, signal: stop.signal });
  shield.addEventListener('pointermove', (e) => {
    trail = [];
    // Back on the page: Enter and the arrows belong to the picker again.
    (root.activeElement as HTMLElement | null)?.blur();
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
  /** Keys that belong to the focused control of the bar. Enter does nothing on a choice, so there it copies. */
  const ownKey = (key: string) => !!root.activeElement && (root.activeElement.localName === 'input' ? key === ' ' || key.startsWith('Arrow') : key === 'Enter' || key === ' ');
  on('keydown', (e) => {
    const take = () => {
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    if (e.key === 'Escape') {
      take();
      close();
    } else if (busy || ownKey(e.key)) return;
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

// A click on the icon while the picker is open closes it.
const open = document.querySelector(HOST);
if (open) open.dispatchEvent(new Event('lakar-close'));
else start();
