// Small helpers written into the export file (spec-prototype-tsx-export). Only the parts the script uses are included.
// All of them stop through `signal`, so the component can be unmounted and mounted again.

/** Helper names in the export file; may get a suffix when the prototype script uses the same name. */
export type HelperNames = { scope: string; loadScript: string; importModule: string; on: string };

/** Global names that have their own version inside the component. */
export const SHADOWED = ['window', 'document', 'self', 'globalThis', 'addEventListener', 'setTimeout', 'setInterval', 'requestAnimationFrame', 'IntersectionObserver', 'ResizeObserver', 'MutationObserver'] as const;
export type Shadowed = (typeof SHADOWED)[number];

export type ScopeNeeds = {
  /** The script reads scroll position or size through `documentElement`/`body`. */
  metrics: boolean;
  gsap: boolean;
  handlers: boolean;
};

const OBSERVERS = ['IntersectionObserver', 'ResizeObserver', 'MutationObserver'];

/** Scope factory: `window`, `document`, timers, and observers owned by one component. */
export function scopeSource(n: HelperNames, used: ReadonlySet<Shadowed>, needs: ScopeNeeds): string {
  const has = (k: Shadowed) => used.has(k);
  const win = has('window') || has('self') || has('globalThis');
  const own = SHADOWED.filter((k) => !['window', 'self', 'globalThis'].includes(k) && (win || has(k)));
  const timers = own.includes('setTimeout') || own.includes('setInterval') || own.includes('requestAnimationFrame');
  const observers = OBSERVERS.filter((o) => own.includes(o as Shadowed));
  const listens = win || has('document') || has('addEventListener');
  const out: string[] = [];
  out.push(`// The prototype's own \`window\` and \`document\`: lookups stay inside \`root\`, and listeners, timers and observers stop with \`signal\`.`);
  out.push(`function ${n.scope}(root: HTMLElement, signal: AbortSignal) {`);
  if (listens) {
    out.push(`  const boot = new EventTarget();`);
    out.push(`  const listen = (target) => (type, handler, options) =>`);
    out.push(`    (type === 'DOMContentLoaded' || type === 'load' ? boot : target).addEventListener(type, handler, { ...(typeof options === 'object' ? options : { capture: options === true }), signal });`);
  }
  if (win || has('document')) {
    out.push(`  const facade = (target, own) =>`);
    out.push(`    new Proxy({}, {`);
    out.push(`      has: (_, key) => key in own || key in target,`);
    out.push(`      get: (_, key) => {`);
    out.push(`        if (key in own) return own[key];`);
    out.push(`        const value = target[key];`);
    out.push(`        return typeof value === 'function' && !value.prototype ? value.bind(target) : value;`);
    out.push(`      },`);
    out.push(`      set: (_, key, value) => {`);
    out.push(`        if (typeof value === 'function' && /^on[a-z]+$/.test(String(key))) listen(target)(key.slice(2), value);`);
    out.push(`        else target[key] = value;`);
    out.push(`        return true;`);
    out.push(`      },`);
    out.push(`    });`);
  }
  if (own.includes('document')) {
    out.push(`  const isPage = (selector) => /^\\s*(html|body|:root)\\s*$/.test(selector);`);
    out.push(`  const inside = (selector) => selector.replace(/(^|[\\s,>+~(])(?:html\\s*>?\\s*body|html|body|:root)(?![\\w-])/g, '$1:scope');`);
    out.push(`  const doc = facade(document, {`);
    out.push(`    body: root,`);
    out.push(`    documentElement: root,`);
    out.push(`    querySelector: (selector) => (isPage(selector) ? root : root.querySelector(inside(selector))),`);
    out.push(`    querySelectorAll: (selector) => (isPage(selector) ? [root] : root.querySelectorAll(inside(selector))),`);
    out.push(`    getElementById: (id) => root.querySelector('#' + CSS.escape(id)),`);
    out.push(`    getElementsByClassName: (name) => root.getElementsByClassName(name),`);
    out.push(`    getElementsByTagName: (name) => (isPage(name) ? [root] : root.getElementsByTagName(name)),`);
    out.push(`    addEventListener: listen(document),`);
    out.push(`  });`);
  }
  if (needs.metrics) {
    out.push(`  // The page scrolls, not \`root\`: scroll position and size come from the page.`);
    out.push(`  for (const key of ['scrollTop', 'scrollLeft', 'scrollWidth', 'scrollHeight', 'clientWidth', 'clientHeight']) {`);
    out.push(`    Object.defineProperty(root, key, { configurable: true, get: () => document.documentElement[key], set: (value) => void (document.documentElement[key] = value) });`);
    out.push(`  }`);
  }
  if (timers) out.push(`  const alive = (run) => (...args) => void (signal.aborted || run(...args));`);
  if (observers.length) {
    out.push(`  const observer = (Base) =>`);
    out.push(`    class extends Base {`);
    out.push(`      constructor(...args) {`);
    out.push(`        super(...args);`);
    out.push(`        signal.addEventListener('abort', () => this.disconnect());`);
    out.push(`      }`);
    out.push(`    };`);
  }
  if (needs.gsap) {
    out.push(`  signal.addEventListener('abort', () => {`);
    out.push(`    window.ScrollTrigger?.getAll().forEach((trigger) => root.contains(trigger.trigger) && trigger.kill(true));`);
    out.push(`    window.gsap?.killTweensOf(root.querySelectorAll('*'));`);
    out.push(`  });`);
  }
  const value: Record<string, string> = {
    document: 'document: doc',
    addEventListener: 'addEventListener: listen(window)',
    setTimeout: 'setTimeout: (run, ms, ...args) => window.setTimeout(alive(run), ms, ...args)',
    requestAnimationFrame: 'requestAnimationFrame: (run) => window.requestAnimationFrame(alive(run))',
    IntersectionObserver: 'IntersectionObserver: observer(IntersectionObserver)',
    ResizeObserver: 'ResizeObserver: observer(ResizeObserver)',
    MutationObserver: 'MutationObserver: observer(MutationObserver)',
  };
  out.push(`  const own = {`);
  for (const k of own) {
    if (k === 'setInterval') {
      out.push(`    setInterval: (run, ms, ...args) => {`, `      const id = window.setInterval(run, ms, ...args);`, `      signal.addEventListener('abort', () => window.clearInterval(id));`, `      return id;`, `    },`);
    } else out.push(`    ${value[k]},`);
  }
  if (needs.handlers) {
    out.push(`    on: (id, type, run) =>`);
    out.push(`      root.querySelectorAll(\`[data-on~="\${id}"]\`).forEach((el) =>`);
    out.push(`        el.addEventListener(type, (event) => void (run.call(el, event) === false && event.preventDefault()), { signal }),`);
    out.push(`      ),`);
  }
  if (listens) out.push(`    ready: () => ['DOMContentLoaded', 'load'].forEach((type) => boot.dispatchEvent(new Event(type))),`);
  out.push(`  };`);
  if (win) {
    out.push(`  const win = facade(window, own);`);
    out.push(`  Object.assign(own, { window: win, self: win, globalThis: win });`);
  }
  out.push(`  return own;`, `}`);
  return out.join('\n');
}

export const loadScriptSource = (n: HelperNames): string => `const loading = new Map<string, Promise<void>>();

/** Loads a library from its CDN once per page. */
function ${n.loadScript}(src: string) {
  if (!loading.has(src)) {
    loading.set(
      src,
      new Promise((resolve) => {
        const tag = Object.assign(document.createElement('script'), { src, onload: () => resolve() });
        tag.onerror = () => {
          console.error('Failed to load ' + src);
          resolve();
        };
        document.head.append(tag);
      }),
    );
  }
  return loading.get(src);
}`;

export const importModuleSource = (n: HelperNames, importMap: string | undefined): string =>
  importMap === undefined
    ? `/** Imports a library from its CDN; the comments keep bundlers from resolving the URL. */
const ${n.importModule} = (url: string) => import(/* @vite-ignore */ /* webpackIgnore: true */ /* turbopackIgnore: true */ url);`
    : `const importMap = ${importMap};

/** Imports a library from its CDN; the comments keep bundlers from resolving the URL. */
function ${n.importModule}(url: string) {
  // Libraries on the CDN import each other by name, which needs the prototype's import map on the page.
  if (!document.querySelector('script[type="importmap"][data-prototype]')) {
    const tag = Object.assign(document.createElement('script'), { type: 'importmap', textContent: JSON.stringify(importMap) });
    tag.dataset.prototype = '';
    document.head.append(tag);
  }
  return import(/* @vite-ignore */ /* webpackIgnore: true */ /* turbopackIgnore: true */ url);
}`;
