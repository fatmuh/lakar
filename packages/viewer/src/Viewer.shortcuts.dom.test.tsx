// Figma-parity canvas shortcuts (spec-canvas-shortcuts): Ctrl/⌘+Shift+? shortcuts panel, panel tabs Alt+1..4,
// Design↔Prototype tabs Shift+E, region focus cycling F6, toggling comments/cursors does not break the viewer.
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { dom, renderUi } from './test/dom';
import { BOARD, makeDoc, SLUG } from './test/fixtures';
import { Viewer } from './Viewer';

function routes() {
  const d = dom().daemon;
  d.on('GET', `/viewer/docs/${SLUG}`, () => ({ doc: makeDoc(1) }));
  d.on('POST', '/sessions', () => ({ sessionId: 'sess-1' }));
  d.on('POST', '/docs/open', () => ({ rev: 1 }));
  d.on('GET', `/viewer/docs/${SLUG}/history`, () => ({ entries: [] }));
}

async function openRoomViewer(access: 'edit' | 'view' = 'view') {
  const slug = 'room-abc123';
  const d = dom().daemon;
  d.on('GET', `/viewer/docs/${slug}`, () => ({ doc: makeDoc(1) }));
  d.on('GET', `/viewer/docs/${slug}/history`, () => ({ entries: [] }));
  d.on('POST', '/sessions', () => ({ sessionId: 'sess-1' }));
  d.on('POST', '/docs/open', () => ({ rev: 1 }));
  d.on('GET', `/viewer/rooms/${slug}/peers`, () => ({
    slug,
    connected: true,
    self: 'me',
    peers: [
      { peerId: 'me', name: 'Me', kind: 'human', access },
      { peerId: 'other', name: 'Rina', kind: 'human', access: 'edit' },
    ],
  }));
  const view = renderUi(<Viewer slug={slug} />);
  await waitFor(() => expect(document.querySelector(`[data-layer="${BOARD}"]`)).not.toBeNull());
  await waitFor(() => expect(document.querySelector('.viewer-peer-chips')).not.toBeNull());
  return view;
}

async function openViewer() {
  routes();
  const view = renderUi(<Viewer slug={SLUG} />);
  await waitFor(() => expect(document.querySelector(`[data-layer="${BOARD}"]`)).not.toBeNull());
  return view;
}

const key = (k: string, o: Partial<KeyboardEventInit> = {}) => fireEvent.keyDown(window, { key: k, ...o });
const selectedLeftTab = () => [...document.querySelectorAll<HTMLElement>('.layers-panel [role="tab"]')].find((t) => t.getAttribute('aria-selected') === 'true')?.textContent;

describe('Viewer — Figma parity shortcuts (view)', () => {
  it('Ctrl/⌘+Shift+? opens the shortcuts panel; Esc closes it', async () => {
    await openViewer();
    expect(document.querySelector('.modal.shortcuts')).toBeNull();
    key('?', { code: 'Slash', ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(document.querySelector('.modal.shortcuts')).not.toBeNull());
    expect(document.querySelector('.modal.shortcuts')!.textContent).toContain('Select inverse');
    key('Escape');
    await waitFor(() => expect(document.querySelector('.modal.shortcuts')).toBeNull());
  });

  it('Alt+1..2 picks left sidebar tabs Page/Assets (Figma parity); no Comments tab on the left', async () => {
    await openViewer();
    expect(selectedLeftTab()).toBe('Page');
    key('2', { code: 'Digit2', altKey: true });
    await waitFor(() => expect(selectedLeftTab()).toBe('Assets'));
    key('3', { code: 'Digit3', altKey: true });
    expect(selectedLeftTab()).toBe('Assets');
    key('1', { code: 'Digit1', altKey: true });
    await waitFor(() => expect(selectedLeftTab()).toBe('Page'));
  });

  it('Shift+E toggles right tabs Design↔Prototype', async () => {
    await openViewer();
    key('E', { code: 'KeyE', shiftKey: true });
    await waitFor(() => expect(document.querySelector('.panel-tab.tab-prototype')?.getAttribute('aria-selected')).toBe('true'));
    key('E', { code: 'KeyE', shiftKey: true });
    await waitFor(() => expect(document.querySelector('.panel-tab.tab-design')?.getAttribute('aria-selected')).toBe('true'));
  });

  it('F6 cycles focus between regions (sidebar → canvas → panel)', async () => {
    await openViewer();
    key('F6', { code: 'F6' });
    const first = document.activeElement as HTMLElement;
    expect(first).not.toBeNull();
    key('F6', { code: 'F6' });
    const second = document.activeElement as HTMLElement;
    expect(second).not.toBe(first);
  });

  it('Shift+C and Ctrl/⌘+Alt+\\\\ toggle without breaking the render', async () => {
    await openViewer();
    key('C', { code: 'KeyC', shiftKey: true });
    key('\\', { code: 'Backslash', ctrlKey: true, altKey: true });
    key('O', { code: 'KeyO', ctrlKey: true, shiftKey: true });
    key('C', { code: 'KeyC', shiftKey: true });
    expect(document.querySelector(`[data-layer="${BOARD}"]`)).not.toBeNull();
  });

  it('Ctrl/⌘+Alt+S opens Save version for a local file, but not while typing or in a room', async () => {
    await openViewer();
    const input = document.createElement('input');
    document.body.appendChild(input);
    input.focus();
    fireEvent.keyDown(input, { key: 's', code: 'KeyS', ctrlKey: true, altKey: true });
    await new Promise((r) => setTimeout(r, 80));
    expect(screen.queryByRole('dialog', { name: 'Save version' })).toBeNull();
    input.remove();

    key('s', { code: 'KeyS', ctrlKey: true, altKey: true });
    // The History panel is open; the saveRequest behaviour → Save version dialog is covered by HistoryPanel.dom.test.tsx.
    await waitFor(() => expect(document.querySelector('[aria-label="Version history"]')?.className).toContain('active'));
    key('Escape');
  });

  it('Ctrl/⌘+Alt+S does not swallow the shortcut in a room; the Spotlight button is hidden for view-only participants', async () => {
    await openRoomViewer('view');
    expect(document.querySelector('.peer-spotlight')).toBeNull();
    key('s', { code: 'KeyS', ctrlKey: true, altKey: true });
    expect(screen.queryByRole('dialog', { name: 'Save version' })).toBeNull();
  });

});
