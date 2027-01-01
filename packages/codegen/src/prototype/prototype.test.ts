// Prototype → `.tsx` converter (spec-prototype-tsx-export): case matrix on the output text. Behavior in a real browser
// is in tests/prototype-export.test.ts.
import { describe, expect, it } from 'vitest';
import { parseCss, scopeCss } from './css.js';
import { exportPrototype, prototypeComponentName } from './index.js';
import { emitScript, readScript } from './script.js';

const run = (html: string, name = 'Hero prototype', assets?: Map<string, string>) => exportPrototype({ name, html }, { assets });
const tsx = (html: string) => run(html).file.contents;
const codes = (html: string) => run(html).warnings.map((w) => w.code);
const ctx = (over: Partial<Parameters<typeof scopeCss>[1]> = {}) => ({ root: 'x-root', pageState: () => false, keyframes: new Map<string, string>(), ...over });
const css = (text: string, over = {}) => scopeCss(text, ctx(over)).css;

it('component name', () => {
  expect(['Hero prototype', 'Prototype', '', '3D scene', 'kopi-senja / beranda'].map(prototypeComponentName)).toEqual(['Hero', 'Prototype', 'Prototype', 'Prototype3DScene', 'KopiSenjaBeranda']);
});

describe('CSS scoped to the root', () => {
  it.each([
    ['.a, .b > c{color:red}', '.x-root .a, .x-root .b > c {color: red;}'],
    ['body{color:red}', 'div.x-root {color: red;}'],
    [':root{--a:1}', '.x-root {--a: 1;}'],
    ['html body > main .y{color:red}', '.x-root > main .y {color: red;}'],
    ['*{margin:0}', '.x-root, .x-root * {margin: 0;}'],
    ['*::before{top:0}', '.x-root::before, .x-root *::before {top: 0;}'],
    ['a[href="a,b{"]:not(.x, .y){top:0}', '.x-root a[href="a,b{"]:not(.x, .y) {top: 0;}'],
    ['@media print{p{top:0}}', '@media print {.x-root p {top: 0;}}'],
    ['@font-face{font-family:A}', '@font-face {font-family:A}'],
    ['.c{& .d{top:0} html.dark &{top:1px}}', '.x-root .c {& .d {top: 0;} .x-root.dark & {top: 1px;}}'],
  ])('%s', (from, to) => expect(css(from)).toBe(to));

  it('viewport properties move to html, the rest stay on the root', () => {
    expect(css('body{overflow-x:hidden;color:red}')).toBe('div.x-root {color: red;}\nhtml:has(div.x-root) { overflow-x: hidden; }');
    expect(css('html{scroll-behavior:smooth}')).toBe('html:has(.x-root) { scroll-behavior: smooth; }');
    expect(css('body,.p{overflow:hidden}')).toBe('.x-root .p {overflow: hidden;}\nhtml:has(div.x-root) { overflow: hidden; }');
  });

  it('page state classes apply on the root and inside it', () => {
    expect(css('.dark .a{top:0}', { pageState: (n: string) => n === 'dark' })).toBe('.x-root.dark .a, .x-root .dark .a {top: 0;}');
  });

  it('keyframes are renamed in definitions, uses, and custom properties', () => {
    const names = new Map([['rise', 'x-rise']]);
    expect(css('@keyframes rise{to{top:0}}.a{animation:rise 1s;--m:rise 2s;transition:rise 1s}', { keyframes: names })).toBe(
      '@keyframes x-rise {to{top:0}}.x-root .a {animation: x-rise 1s;--m: x-rise 2s;transition: rise 1s;}',
    );
  });

  it('@import becomes a link; broken CSS does not throw', () => {
    expect(scopeCss('@charset "utf-8";@import url("https://x.test/a;b.css");p{top:0}', ctx())).toEqual({ css: '.x-root p {top: 0;}', imports: ['https://x.test/a;b.css'] });
    for (const bad of ['a{', '}', 'a{b:"', '/* ', '@media{', '{}', 'a{b:c}}d{e:f}']) expect(() => parseCss(bad) && css(bad)).not.toThrow();
  });
});

describe('JSX', () => {
  it('attributes, styles, and initial form values use React names', () => {
    const out = tsx('<label for="a" class="x" tabindex="0">A</label><input value="1" checked maxlength="3"><svg viewBox="0 0 1 1" stroke-width="2"><use xlink:href="#a"/></svg><p style="--i: 1; background-image: url(a;b.png); -webkit-line-clamp: 2">x</p><select><option>a<option selected>b</select>');
    for (const part of ['<label htmlFor="a" className="x" tabIndex={0}>A</label>', 'defaultValue="1" defaultChecked maxLength={3}', 'strokeWidth="2"', 'xlinkHref="#a"', `style={{ '--i': '1', backgroundImage: 'url(a;b.png)', WebkitLineClamp: '2' } as CSSProperties}`, '<select defaultValue="b">']) expect(out).toContain(part);
    expect(out).toContain("import { type CSSProperties } from 'react';");
  });

  it('text: special characters and visible spaces are kept', () => {
    expect(tsx('<p>a {b} &lt; &amp;</p>')).toContain("<p>a {'{'}b{'}'} &lt; &amp;</p>");
    expect(tsx('<pre>a\n  b</pre>')).toContain("<pre>{'a\\n  b'}</pre>");
    expect(tsx('<a>1</a>\n<a>2</a><a>3</a>')).toContain('<a>1</a> <a>2</a><a>3</a>');
    expect(tsx('<style>.t{display:inline-block}</style><div class="t">1</div>\n<div class="t">2</div>\n<div>3</div>')).toContain("<div className=\"t\">1</div>{' '}\n        <div className=\"t\">2</div>\n        <div>3</div>");
  });

  it('attributes invalid in JSX go through spread; template stays inert', () => {
    expect(tsx('<a @click="x()" :class="y">a</a>')).toContain("{...{ 'x-on:click': 'x()', 'x-bind:class': 'y' }}");
    expect(tsx('<template id="t"><b>1</b></template>')).toContain(`<template id="t" dangerouslySetInnerHTML={{ __html: '<b>1</b>' }} />`);
  });

  it('quotes and newlines in attributes stay in place', () => {
    const out = tsx(`<link rel="stylesheet" href='https://x.test/"a'><body class='a"b{c'><script src='https://x.test/a
b.js'></script><p title='"}'>x</p>`);
    expect(out).toContain(`href={'https://x.test/"a'}`);
    expect(out).toContain(`className={'hero-root a"b{c'}`);
    expect(out).toContain(`title={'"}'}`);
    expect(out).toContain('//   https://x.test/a b.js\n');
  });

  it('the root class does not clash with prototype classes', () => {
    expect(tsx('<div class="hero-root">a</div>')).toContain('className="hero-root-2"');
  });
});

describe('script', () => {
  it('without scripts: no effect and no ts-nocheck', () => {
    const out = tsx('<p>a</p>');
    expect(out).not.toMatch(/useEffect|ts-nocheck|use client|createScope/);
  });

  it('import → await import, importmap resolved, this → window, template literals intact', () => {
    const info = readScript("import A, { b as c, default as d } from 'lib';\nimport * as N from 'pkg/x.js';\nimport 'side';\n    const t = `\n  tetap`;\nthis.q = 1;\nfunction f() { return this; }\nexport const z = 1;");
    if ('error' in info) throw new Error(info.error);
    const out = emitScript(info, { indent: '', importer: 'load', resolve: (s) => `u:${s}` });
    expect(out).toContain("const { default: A, b: c, default: d } = await load('u:lib');");
    expect(out).toContain("const N = await load('u:pkg/x.js');");
    expect(out).toContain("await load('u:side');");
    expect(out).toContain('`\n  tetap`');
    expect(out).toContain('window.q = 1');
    expect(out).toContain('return this;');
    expect(out).toContain('\nconst z = 1;');
  });

  it('importmap: prefixed names, and the map is installed too', () => {
    const out = tsx('<script type="importmap">{"imports":{"three":"https://x.test/three.js","three/":"https://x.test/jsm/"}}</script><script type="module">import * as T from "three"; import { O } from "three/o.js";</script>');
    expect(out).toContain("const T = await importModule('https://x.test/three.js');");
    expect(out).toContain("const { O } = await importModule('https://x.test/jsm/o.js');");
    expect(out).toContain('const importMap = {"imports"');
  });

  it('the same handler uses one registration; handlers from script-built HTML become globals', () => {
    const out = tsx('<b onclick="f(this)">1</b><i onclick="f(this)">2</i><script>function f(){} function g(){} x.innerHTML = `<b onclick="g(1)">`;</script>');
    expect(out.match(/data-on="1"/g)).toHaveLength(2);
    expect(out.match(/on\(1, 'click', function \(event\) \{ f\(this\) \}\);/g)).toHaveLength(1);
    expect(out).toContain('Object.assign(globalThis.window, { g });');
  });

  it('script names do not clash with helper names; undeclared variables are declared', () => {
    const out = tsx('<script src="https://x.test/a.js"></script><script>const loadScript = 1, signal = 2, host = 3; n = 0; n++;</script>');
    expect(out).toContain("await loadScript2('https://x.test/a.js');");
    expect(out).toMatch(/async function runPrototype\(host2: HTMLElement, signal2: AbortSignal\)/);
    expect(out).toContain('  let n;');
  });

  it('order: defer and module after plain scripts; data and JSON stay elements', () => {
    const out = tsx('<script defer src="https://x.test/d.js"></script><script type="application/json" id="j">{"a":1}</script><script>one()</script>');
    expect(out.indexOf('one()')).toBeLessThan(out.indexOf("loadScript('https://x.test/d.js')"));
    expect(out).toContain(`<script type="application/json" id="j" dangerouslySetInnerHTML={{ __html: '{"a":1}' }} />`);
  });

  it('what cannot be carried over is always reported', () => {
    expect(codes('<script>let = ;</script>')).toEqual(['script-invalid']);
    expect(codes('<b onclick="if(">x</b>')).toEqual(['handler-invalid']);
    expect(codes('<script type="text/babel">const a = <b/>;</script>')).toEqual(['babel']);
    expect(codes('<style>html{font-size:20px} p{margin:1rem}</style>')).toEqual(['root-font-size']);
    expect(codes('<p style="color: red !important">x</p>')).toEqual(['style-important']);
    expect(codes('<script type="importmap">{</script>')).toEqual(['importmap-invalid']);
  });
});

it('document images: new addresses and a file list; without a list they are left alone', () => {
  const sha = 'a'.repeat(64);
  const html = `<img src="/assets/${sha}"><style>.b{background:url(/assets/${sha})}</style>`;
  const r = run(html, 'Hero', new Map([[sha, 'png']]));
  expect(r.assets).toEqual([{ id: sha, path: 'public/hero/aaaaaaaaaaaaaaaa.png' }]);
  expect(r.file.contents).toContain('<img src="/hero/aaaaaaaaaaaaaaaa.png" />');
  expect(r.file.contents).not.toContain('/assets/');
  expect(run(html).file.contents).toContain(`/assets/${sha}`);
  expect(run(html, 'Hero', new Map()).warnings.map((w) => w.code)).toEqual(['asset-missing']);
});
