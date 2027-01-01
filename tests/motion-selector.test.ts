// `:hover` rules of a page → what to point at and what changes (Lakar Capture's `motion/hover.ts`). The recorder puts a
// mark in place of `:hover` before it reads a selector.
import { describe, expect, it } from 'vitest';

// The extension's sources need browser types, which these tests leave out.
const file: string = '../packages/viewer/extension/src/motion/hover.ts';
const { readSelector } = (await import(file)) as { readSelector(s: string): { trigger: string; subject: string; which: string } | undefined };
const read = (s: string) => readSelector(s.replaceAll(':hover', '[data-lakar-h]'));

describe('hover selectors', () => {
  it.each([
    ['.card:hover', '.card', '.card', ''],
    ['.card:hover .icon', '.card', '.card .icon', ''],
    ['.card:hover > .icon::after', '.card', '.card > .icon', '::after'],
    ['.a:hover + .b', '.a', '.a + .b', ''],
    ['.a > :hover > .b', '.a > *', '.a > * > .b', ''],
    ['.a :hover', '.a *', '.a *', ''],
    ['.a:hover > ::before', '.a', '.a > *', '::before'],
    [':is(.a, .b):hover .c', ':is(.a, .b)', ':is(.a, .b) .c', ''],
    ['.x .group:hover .group-hover\\:y', '.x .group', '.x .group .group-hover\\:y', ''],
  ])('%s', (selector, trigger, subject, which) => {
    expect(read(selector)).toMatchObject({ trigger, which });
    expect(read(selector)!.subject).toBe(subject);
  });
  it('leaves rules without hover, and pseudo-elements that are not layers, alone', () => {
    expect(read('.card .icon')).toBeUndefined();
    expect(read('.card:hover::selection')).toBeUndefined();
  });
});
