// Shared file images that arrive late are repainted without remounting the board (spec-room-assets).
import { expect, it } from 'vitest';
import { repaintAssets } from './liveBoard';
import { unsharedText } from './rooms';

const A = 'a'.repeat(64);
const B = 'b'.repeat(64);

it('only image URLs that arrived change, and later calls do not stack up queries', () => {
  const host = document.createElement('div');
  host.dataset.lakarLive = '';
  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = `<p style='background: url("/assets/${A}") center'></p><i style='background: url("/assets/${B}")'></i><b style="color: red"></b>`;
  document.body.append(host);
  const style = (tag: string) => root.querySelector(tag)!.getAttribute('style')!;
  repaintAssets(document, [A]);
  expect(style('p')).toMatch(new RegExp(`/assets/${A}\\?\\d+"`));
  expect(style('i')).toContain(`/assets/${B}"`);
  repaintAssets(document, [A]);
  expect(style('p').match(/\?\d+/g)).toHaveLength(1);
  expect(style('b')).toBe('color: red');
});

it('the notice states the count and the reason', () => {
  expect(unsharedText({ count: 1, reason: 'quota' })).toMatch(/1 image in this file\. Its shared image storage is full/);
  expect(unsharedText({ count: 2, reason: 'rejected' })).toMatch(/2 images in this file\. The sync server didn’t accept them/);
  expect(unsharedText({ count: 3, reason: 'size' })).toMatch(/3 images in this file\. Use images smaller than 20 MB/);
});
