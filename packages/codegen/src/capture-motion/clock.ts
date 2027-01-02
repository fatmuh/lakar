// The clock a page runs on while its motion is recorded (plan-import-exact-playable). Installed in the page's own world
// before its scripts, it replaces `requestAnimationFrame`, timers, `performance.now` and `Date`, so the recorder decides
// when a frame passes: every step is exactly as long as it says, however busy the computer is. Until the recorder takes
// over, and after it lets go, time runs as usual.
//
// The recorder lives in another JavaScript world and shares only the DOM, so both talk through events on `document`.
// Written as text, like the snapshot script: it runs in pages, not in this package.

/** Event from the recorder; `detail` is a command: `hold`, `free`, `tick <ms>`, `mark`, `wake` (the pointer moved: nothing may wait), `paint` (canvases are about to be read) or `calm <0|1>` (controls are tried out: what would happen by itself after a while waits, and nothing may ask, print or open a window). */
export const CLOCK_EVENT = 'lakar-clock';
/** Event from the clock to one element after `mark`; `detail` says what it listens to (`hover`, `move`, `click`) or is (`webgl`). On the root element: `page-move`; on `document`: `ready`, while `calm` also `asked` (a dialog or window was held back), `failed` (a script of the page threw) and what `QUIET_NETWORK` says. */
export const CLOCK_MARK = 'lakar-clock-mark';

export const MOTION_CLOCK = String.raw`(() => {
  const KEY = Symbol.for('lakar-clock');
  if (globalThis[KEY]) return;
  Object.defineProperty(globalThis, KEY, { value: true });
  const perf = performance, RealDate = Date;
  const real = { now: perf.now.bind(perf), raf: requestAnimationFrame.bind(globalThis), caf: cancelAnimationFrame.bind(globalThis), set: setTimeout.bind(globalThis), clear: clearTimeout.bind(globalThis) };
  const epoch = RealDate.now() - real.now();
  let held = false, now = real.now(), since = now, seq = 0, frame = 0, timer = 0;
  let frames = new Map(), due = frames;
  const timers = new Map();
  const time = () => (held ? now : now + real.now() - since);
  // Scripts that work until some time has passed would never finish on a clock that stands still: after a while it goes on.
  const PATIENCE = 40, ASKS = 400;
  let begun = 0, told = 0, asks = 0;
  const ask = () => {
    if (!held) return time();
    if (!asks++) begun = real.now();
    const over = asks > ASKS ? real.now() - begun - PATIENCE : 0;
    return (told = Math.max(told, over > 0 ? now + over : now));
  };
  const call = (f, args) => { asks = 0; try { typeof f === 'function' ? f.apply(globalThis, args) : (0, eval)(String(f)); } catch (e) { real.set(() => { throw e; }, 0); } };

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
  // Loops that only paint canvases can take all the time there is, while Lakar keeps one picture of them: they get a share.
  // What they cost is counted by their source, as many pages make a new function for every frame.
  const PAINT_MS = 3, PAINT_SHARE = 0.1;
  const costs = new Map(), sources = new WeakMap(), outside = { takeRecords: () => [] };
  let painted = 0, paintMs = 0, turn = 0, muted = false, fresh = 0, show = 0, at = 0, writes = outside;
  const costOf = (f) => {
    let k = sources.get(f);
    if (k === undefined) sources.set(f, (k = Function.prototype.toString.call(f)));
    let c = costs.get(k);
    if (!c) costs.set(k, (c = { ms: 0, runs: 0, painted: 0, wrote: false }));
    return c;
  };
  const waits = (c) => c.painted > 1 && !c.wrote && c.ms / c.runs > PAINT_MS && c.ms > (real.now() - since) * PAINT_SHARE;
  const draw = () => {
    due = frames;
    frames = new Map();
    if (held && at !== scrollY) { at = scrollY; fresh = 2; }
    turn++;
    muted = held && !show && paintMs > 200 && paintMs > (real.now() - since) * PAINT_SHARE;
    for (const [id, f] of due) {
      if (!held || typeof f !== 'function') { call(f, [now]); continue; }
      const c = costOf(f);
      if (!fresh && waits(c)) { frames.set(id, f); continue; }
      const before = painted, start = real.now();
      writes.takeRecords();
      call(f, [now]);
      c.runs++;
      c.ms += real.now() - start;
      if (painted !== before) c.painted++;
      if (!c.wrote && writes.takeRecords().some((r) => r.target.localName !== 'canvas' && r.target.isConnected)) c.wrote = true;
    }
    finish();
    if (fresh) fresh--;
    if (show) show--;
  };
  const loops = new WeakMap(), synced = new Set(), pixel = new Uint8Array(4);
  const spend = (c, start) => { const ms = real.now() - start; paintMs += ms; c.ms += ms; };
  /** May this canvas be painted in this frame? A picture that is drawn once has to be there; a loop can miss frames. */
  const allowed = (c) => {
    const each = c.ms / Math.max(1, c.painted);
    if (show) return each < 200 || turn - c.last > 3;
    if (each > 200 && c.painted > 1) return false;
    return !muted || c.seen <= (each > 200 ? 1 : 8);
  };
  /** Graphics cards work later than they are told to: wait for the picture, or its cost would never show. */
  const finish = () => {
    for (const gl of synced) {
      const start = real.now();
      try { gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel); } catch (e) {}
      const c = loops.get(gl.canvas);
      if (c) spend(c, start);
    }
    synced.clear();
  };
  const count = (type, names) => {
    const gl = type.startsWith('WebGL');
    const p = globalThis[type] && globalThis[type].prototype;
    for (const n of names) if (p && typeof p[n] === 'function') { const own = p[n]; define(p, n, function (...args) {
      painted++;
      if (!held) return own.apply(this, args);
      let c = loops.get(this.canvas);
      if (!c) loops.set(this.canvas, (c = { turn: -1, seen: 0, painted: 0, ms: 0, last: 0, ok: true }));
      if (c.turn !== turn) { c.turn = turn; c.seen++; c.ok = allowed(c); if (c.ok) { c.painted++; c.last = turn; if (gl) synced.add(this); } }
      if (!c.ok) return;
      const start = real.now();
      try { return own.apply(this, args); } finally { spend(c, start); }
    }); }
  };
  // While controls are tried out, what comes by itself (the next slide after five seconds) must not mix with what a click does.
  const LONG = 1500;
  let calm = false;
  const wrap = (on, name, make) => { const own = on && on[name]; if (typeof own === 'function') define(on, name, make(own)); };
  const expire = (end) => {
    if (calm) for (const t of timers.values()) if (t.wait >= LONG) t.at += end - now;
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
    timers.set(id, { f, args, at: time() + wait, wait, n: seq, ...(repeat ? { every: wait } : {}) });
    schedule();
    return id;
  };
  const define = (on, name, value) => { try { Object.defineProperty(on, name, { value, configurable: true, writable: true }); } catch (e) {} };
  count('CanvasRenderingContext2D', ['clearRect', 'fillRect', 'drawImage', 'putImageData', 'fill', 'stroke', 'fillText']);
  for (const t of ['WebGLRenderingContext', 'WebGL2RenderingContext']) count(t, ['clear', 'drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced']);
  define(globalThis, 'requestAnimationFrame', function requestAnimationFrame(f) { const id = ++seq; frames.set(id, f); schedule(); return id; });
  define(globalThis, 'cancelAnimationFrame', function cancelAnimationFrame(id) { frames.delete(id); due.delete(id); });
  define(globalThis, 'setTimeout', function setTimeout(f, ms, ...args) { return add(f, ms, args, false); });
  define(globalThis, 'setInterval', function setInterval(f, ms, ...args) { return add(f, ms, args, true); });
  define(globalThis, 'clearTimeout', function clearTimeout(id) { timers.delete(id); });
  define(globalThis, 'clearInterval', function clearInterval(id) { timers.delete(id); });
  define(perf, 'now', function now() { return ask(); });
  globalThis.Date = new Proxy(RealDate, {
    construct: (T, args, self) => Reflect.construct(T, args.length ? args : [epoch + ask()], self),
    apply: () => new RealDate(epoch + ask()).toString(),
    get: (T, k) => (k === 'now' ? () => Math.floor(epoch + ask()) : Reflect.get(T, k)),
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
  const HOVER = /^(mouse|pointer)(enter|over)$/, MOVE = /^(mouse|pointer)move$/, CLICK = /^(click|mousedown|pointerdown|mouseup|pointerup)$/;
  const hover = new Set(), move = new Set(), click = new Set();
  let wide = false;
  const listen = EventTarget.prototype.addEventListener;
  EventTarget.prototype.addEventListener = function addEventListener(type, ...rest) {
    if (typeof type === 'string' && (HOVER.test(type) || MOVE.test(type))) {
      const page = !(this instanceof Element) || this === document.body || this === document.documentElement;
      if (MOVE.test(type) && page) wide = true;
      else if (!page) (MOVE.test(type) ? move : hover).add(this);
    }
    if (typeof type === 'string' && CLICK.test(type) && this instanceof Element && this !== document.body && this !== document.documentElement) click.add(this);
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
      if (p.onClick || p.onMouseDown || p.onPointerDown) click.add(el);
    }
    for (const el of hover) tell(el, 'hover');
    for (const el of move) tell(el, 'move');
    for (const el of click) tell(el, 'click');
    if (wide) tell(document.documentElement, 'page-move');
  };
  const say = (what) => document.dispatchEvent(new CustomEvent('${CLOCK_MARK}', { detail: what }));
  // Only once controls are tried out: until then the page keeps the browser's own functions.
  let guarded = false;
  const guard = () => {
    guarded = true;
    for (const type of ['error', 'unhandledrejection']) listen.call(globalThis, type, () => { if (calm) say('failed'); });
    for (const [name, answer] of [['alert', undefined], ['confirm', false], ['prompt', null], ['print', undefined], ['open', null]]) {
      wrap(globalThis, name, (own) => function (...args) { if (!calm) return own.apply(this, args); say('asked'); return answer; });
    }
  };
  listen.call(document, '${CLOCK_EVENT}', (e) => {
    const [op, ms] = String(e.detail).split(' ');
    if (op === 'hold' && !held) { sync(); held = true; if (writes === outside) { writes = new MutationObserver(() => {}); writes.observe(document, { attributes: true, childList: true, characterData: true, subtree: true }); } real.clear(timer); if (frame) real.caf(frame); frame = 0; }
    else if (op === 'free' && held) { held = false; since = real.now(); schedule(); }
    else if (op === 'tick' && held) { asks = 0; const end = now + Number(ms); expire(end); now = end; draw(); }
    else if (op === 'calm') { calm = ms === '1'; if (calm && !guarded) guard(); }
    else if (op === 'mark') mark();
    else if (op === 'wake') fresh = 2;
    else if (op === 'paint') fresh = show = 3;
    if (op === 'hold') document.dispatchEvent(new CustomEvent('${CLOCK_MARK}', { detail: 'ready' }));
  }, true);
})()`;

/**
 * Only for the browser of Import from URL, before the page's own scripts: while controls are tried out (`calm`) nothing a
 * click asks for gets to the site (the daemon refuses it), and this tells the explorer what was asked. Events on
 * `document`, as `CLOCK_MARK`: `asks <address without query>` for a GET to the same site, `asks` for anything else, and
 * after every tick `loading` while an answer is still on its way.
 */
export const QUIET_NETWORK = String.raw`(() => {
  let calm = false, loading = 0;
  const say = (what) => document.dispatchEvent(new CustomEvent('${CLOCK_MARK}', { detail: what }));
  const site = (host) => { const p = host.split('.'); return p.slice(p.length > 2 && p[p.length - 1].length === 2 && p[p.length - 2].length <= 3 ? -3 : -2).join('.'); };
  const asks = (address, method) => {
    let own = '';
    try { const url = new URL(address, document.baseURI); if (/^get$/i.test(method || 'GET') && /^http/.test(url.protocol) && site(url.hostname) === site(location.hostname)) own = ' ' + url.origin + url.pathname; } catch {}
    say('asks' + own);
  };
  const begin = () => { loading++; let open = true; return () => { if (open) { open = false; loading--; } }; };
  const real = globalThis.fetch;
  if (typeof real === 'function') globalThis.fetch = function fetch(what, how) {
    const got = real.apply(this, arguments);
    if (calm) {
      const done = begin();
      // Whatever stands in for it may answer with anything.
      if (got && typeof got.then === 'function') got.then(done, done); else done();
      asks(what instanceof Request ? what.url : what, (how && how.method) || (what instanceof Request ? what.method : 'GET'));
    }
    return got;
  };
  const ways = new WeakMap(), { open, send } = XMLHttpRequest.prototype;
  XMLHttpRequest.prototype.open = function (method, address) { ways.set(this, [address, method]); return open.apply(this, arguments); };
  XMLHttpRequest.prototype.send = function () {
    if (calm) { const done = begin(); this.addEventListener('loadend', done, { once: true }); asks(...(ways.get(this) || ['', ''])); }
    return send.apply(this, arguments);
  };
  document.addEventListener('${CLOCK_EVENT}', (e) => {
    const [op, on] = String(e.detail).split(' ');
    if (op === 'calm') calm = on === '1';
    else if (op === 'tick' && calm && loading > 0) say('loading');
  });
})()`;
