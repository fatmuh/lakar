// Logic of the collapsible Viewer sidebars: shortcuts and toggle rules (spec-viewer-collapsible-panels).
import { describe, expect, it } from 'vitest';
import { shortcutAction } from './editActions.ts';
import { sidebarShortcut, toggleBoth, toggleSide } from './sidebars.ts';

const key = (code: string, mods: Partial<{ ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean }> = {}) => ({
  key: '',
  code,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  shiftKey: false,
  ...mods,
});

describe('sidebarShortcut', () => {
  it('Ctrl/⌘+\\ = both; Ctrl/⌘+Alt+[ / ] = left / right', () => {
    expect(sidebarShortcut(key('Backslash', { ctrlKey: true }))).toBe('both');
    expect(sidebarShortcut(key('Backslash', { metaKey: true }))).toBe('both');
    expect(sidebarShortcut(key('BracketLeft', { ctrlKey: true, altKey: true }))).toBe('left');
    expect(sidebarShortcut(key('BracketRight', { metaKey: true, altKey: true }))).toBe('right');
  });

  it('without a modifier, with Shift, or Ctrl+[ without Alt is not a sidebar shortcut', () => {
    expect(sidebarShortcut(key('Backslash'))).toBeUndefined();
    expect(sidebarShortcut(key('Backslash', { ctrlKey: true, shiftKey: true }))).toBeUndefined();
    expect(sidebarShortcut(key('BracketLeft', { ctrlKey: true }))).toBeUndefined();
    expect(sidebarShortcut(key('Backslash', { ctrlKey: true, altKey: true }))).toBeUndefined();
  });

  it('Ctrl/⌘+\\ does not clash with edit action shortcuts', () => {
    expect (shortcutAction(key('Backslash', { ctrlKey: true }))).toBeUndefined();
  });

  // ⌥⌘[ / ⌥⌘] are also Figma aliases for send to back / bring to front: the Viewer uses z-order when there is a selection,
  // sidebar toggle when the selection is empty (Viewer.sidebars/shortcuts DOM test).
  it('⌥⌘[ / ⌥⌘] = Figma z-order aliases; sidebar only without a selection', () => {
    expect(shortcutAction(key('BracketLeft', { ctrlKey: true, altKey: true }))).toEqual({ action: 'back' });
    expect(shortcutAction(key('BracketRight', { ctrlKey: true, altKey: true }))).toEqual({ action: 'front' });
    expect(sidebarShortcut(key('BracketLeft', { ctrlKey: true, altKey: true }))).toBe('left');
  });
});

describe('toggle', () => {
  it('toggleSide flips one side', () => {
    expect(toggleSide({ left: false, right: false }, 'left')).toEqual({ left: true, right: false });
    expect(toggleSide({ left: true, right: true }, 'right')).toEqual({ left: true, right: false });
  });

  it('toggleBoth: any open → collapse both; both collapsed → open both', () => {
    expect(toggleBoth({ left: false, right: false })).toEqual({ left: true, right: true });
    expect(toggleBoth({ left: true, right: false })).toEqual({ left: true, right: true });
    expect(toggleBoth({ left: true, right: true })).toEqual({ left: false, right: false });
  });
});
