// The clock a page runs on while its motion is recorded (plan-import-exact-playable). Installed in the page's own world
// before its scripts, it replaces `requestAnimationFrame`, timers, `performance.now` and `Date`, so the recorder decides
// when a frame passes: every step is exactly as long as it says, however busy the computer is. Until the recorder takes
// over, and after it lets go, time runs as usual.
//
// The recorder lives in another JavaScript world and shares only the DOM, so both talk through events on `document`.
// Written as text, like the snapshot script: it runs in pages, not in this package.

/** Event from the recorder; `detail` is a command: `hold`, `free`, `tick <ms>` or `mark`. */
export const CLOCK_EVENT = 'lakar-clock';
/** Event from the clock to one element after `mark`; `detail` says what it listens to (`hover`, `move`) or is (`webgl`). On the root element: `page-move`; on `document`: `ready`. */
export const CLOCK_MARK = 'lakar-clock-mark';

export const MOTION_CLOCK = String.raw`(() => {
  const KEY = Symbol.for('lakar-clock');
  if (globalThis[KEY]) return;
  Object.defineProperty(globalThis, KEY, { value: true });
  const perf = performance, RealDate = Date;
  const real = { now: perf.now.bind(perf), raf: requestAnimationFrame.bind(globalThis), caf: cancelAnimationFrame.bind(globalThis), set: setTimeout.bind(globalThis), clear: clearTimeout.bind(globalThis) };
  const epoch = RealDate.now() - real.now();
  let held = false, now = real.now(), since = now, seq = 0, frame = 0, timer = 0;
  let frames = new Map();
  const timers = new Map();
  const time = () => (held ? now : now + real.now() - since);
  const call = (f, args) => { try { typeof f === 'function' ? f.apply(globalThis, args) : (0, eval)(String(f)); } catch (e) { real.set(() => { throw e; }, 0); } };

  // Without a recorder the browser's own frames and timers drive this.
  const schedule = () => {
    if (held) return;
    if (frames.size && !frame) frame = real.raf(() => { frame = 0; sync(); draw(); schedule(); });
    real.clear(timer);
    if (!timers.size) return;
    let next = Infinity;
    for (const t of timers.values()) next = Math.min(next, t.at);
    timer = real.set(() => { sync(); expire(now); schedule(); }, Math.max(0, next - time()));
  };
  const sync = () => { const t = real.now(); if (!held) now += t - since; since = t; };
  const draw = () => {
    const due = frames;
    frames = new Map();
    for (const f of due.values()) call(f, [now]);
  };
  const expire = (end) => {
    for (let guard = 0; guard < 5000; guard++) {
      let id, hit;
      for (const [i, t] of timers) if (t.at <= end && (!hit || t.at < hit.at || (t.at === hit.at && t.n < hit.n))) { id = i; hit = t; }
      if (!hit) return;
      if (held) now = Math.max(now, hit.at);
      if (hit.every === undefined) timers.delete(id);
      else { hit.at = Math.max(hit.at, now) + Math.max(1, hit.every); hit.n = ++seq; }
      call(hit.f, hit.args);
    }
  };
  const add = (f, ms, args, repeat) => {
    const id = ++seq + 1e6, wait = Math.max(0, Number(ms) || 0);
    timers.set(id, { f, args, at: time() + wait, n: seq, ...(repeat ? { every: wait } : {}) });
    schedule();
    return id;
  };
  const define = (on, name, value) => { try { Object.defineProperty(on, name, { value, configurable: true, writable: true }); } catch (e) {} };
  define(globalThis, 'requestAnimationFrame', function requestAnimationFrame(f) { const id = ++seq; frames.set(id, f); schedule(); return id; });
  define(globalThis, 'cancelAnimationFrame', function cancelAnimationFrame(id) { frames.delete(id); });
  define(globalThis, 'setTimeout', function setTimeout(f, ms, ...args) { return add(f, ms, args, false); });
  define(globalThis, 'setInterval', function setInterval(f, ms, ...args) { return add(f, ms, args, true); });
  define(globalThis, 'clearTimeout', function clearTimeout(id) { timers.delete(id); });
  define(globalThis, 'clearInterval', function clearInterval(id) { timers.delete(id); });
  define(perf, 'now', function now() { return time(); });
  globalThis.Date = new Proxy(RealDate, {
    construct: (T, args, self) => Reflect.construct(T, args.length ? args : [epoch + time()], self),
    apply: () => new RealDate(epoch + time()).toString(),
    get: (T, k) => (k === 'now' ? () => Math.floor(epoch + time()) : Reflect.get(T, k)),
  });
  define(RealDate.prototype, 'constructor', globalThis.Date);
  // Animations made by scripts are synchronised with the same clock.
  const own = Object.getOwnPropertyDescriptor(AnimationTimeline.prototype, 'currentTime');
  const start = Object.getOwnPropertyDescriptor(Animation.prototype, 'startTime');
  const line = () => Number(own.get.call(document.timeline));
  Object.defineProperty(AnimationTimeline.prototype, 'currentTime', { ...own, get() { return this === document.timeline && held ? now : own.get.call(this); } });
  Object.defineProperty(Animation.prototype, 'startTime', {
    ...start,
    get() { const v = start.get.call(this); return held && typeof v === 'number' && this.timeline === document.timeline ? v - line() + now : v; },
    set(v) { start.set.call(this, held && typeof v === 'number' && this.timeline === document.timeline ? v - now + line() : v); },
  });

  // Who listens to the pointer. Listeners cannot be listed afterwards.
  const HOVER = /^(mouse|pointer)(enter|over)$/, MOVE = /^(mouse|pointer)move$/;
  const hover = new Set(), move = new Set();
  let wide = false;
  const listen = EventTarget.prototype.addEventListener;
  EventTarget.prototype.addEventListener = function addEventListener(type, ...rest) {
    if (typeof type === 'string' && (HOVER.test(type) || MOVE.test(type))) {
      const page = !(this instanceof Element) || this === document.body || this === document.documentElement;
      if (MOVE.test(type) && page) wide = true;
      else if (!page) (MOVE.test(type) ? move : hover).add(this);
    }
    return listen.call(this, type, ...rest);
  };
  const tell = (el, what) => el.isConnected && el.dispatchEvent(new CustomEvent('${CLOCK_MARK}', { detail: what, bubbles: true, composed: true }));
  const drawn = new Set();
  const context = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function getContext(type, ...rest) { if (/webg/.test(String(type))) drawn.add(this); return context.call(this, type, ...rest); };
  const mark = () => {
    for (const el of drawn) tell(el, 'webgl');
    // React listens at its root and keeps the handlers of each element on the element.
    let n = 0;
    for (const el of document.querySelectorAll('body *')) {
      if (++n > 20000) break;
      const k = Object.keys(el).find((x) => x.startsWith('__reactProps$'));
      const p = k && el[k];
      if (!p) continue;
      if (p.onMouseEnter || p.onPointerEnter || p.onMouseOver || p.onPointerOver) hover.add(el);
      if (p.onMouseMove || p.onPointerMove) move.add(el);
    }
    for (const el of hover) tell(el, 'hover');
    for (const el of move) tell(el, 'move');
    if (wide) tell(document.documentElement, 'page-move');
  };
  listen.call(document, '${CLOCK_EVENT}', (e) => {
    const [op, ms] = String(e.detail).split(' ');
    if (op === 'hold' && !held) { sync(); held = true; real.clear(timer); if (frame) real.caf(frame); frame = 0; }
    else if (op === 'free' && held) { held = false; since = real.now(); schedule(); }
    else if (op === 'tick' && held) { const end = now + Number(ms); expire(end); now = end; draw(); }
    else if (op === 'mark') mark();
    if (op === 'hold') document.dispatchEvent(new CustomEvent('${CLOCK_MARK}', { detail: 'ready' }));
  }, true);
})()`;
