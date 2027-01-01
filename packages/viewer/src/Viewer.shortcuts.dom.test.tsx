// Shortcut kanvas paritas Figma (spec-canvas-shortcuts): panel shortcut Ctrl/⌘+Shift+?, tab panel Alt+1..4,
// tab Design↔Prototype Shift+E, siklus fokus region F6, toggle komentar/kursor tidak merusak viewer.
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

describe('Viewer — shortcut paritas Figma (tampilan)', () => {
  it('Ctrl/⌘+Shift+? membuka panel shortcut; Esc menutup', async () => {
    await openViewer();
    expect(document.querySelector('.modal.shortcuts')).toBeNull();
    key('?', { code: 'Slash', ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(document.querySelector('.modal.shortcuts')).not.toBeNull());
    expect(document.querySelector('.modal.shortcuts')!.textContent).toContain('Select inverse');
    key('Escape');
    await waitFor(() => expect(document.querySelector('.modal.shortcuts')).toBeNull());
  });

  it('Alt+1..2 memilih tab sidebar kiri Page/Assets (paritas Figma); tidak ada tab Comments di kiri', async () => {
    await openViewer();
    expect(selectedLeftTab()).toBe('Page');
    key('2', { code: 'Digit2', altKey: true });
    await waitFor(() => expect(selectedLeftTab()).toBe('Assets'));
    key('3', { code: 'Digit3', altKey: true });
    expect(selectedLeftTab()).toBe('Assets');
    key('1', { code: 'Digit1', altKey: true });
    await waitFor(() => expect(selectedLeftTab()).toBe('Page'));
  });

  it('Shift+E bolak-balik tab kanan Design↔Prototype', async () => {
    await openViewer();
    key('E', { code: 'KeyE', shiftKey: true });
    await waitFor(() => expect(document.querySelector('.panel-tab.tab-prototype')?.getAttribute('aria-selected')).toBe('true'));
    key('E', { code: 'KeyE', shiftKey: true });
    await waitFor(() => expect(document.querySelector('.panel-tab.tab-design')?.getAttribute('aria-selected')).toBe('true'));
  });

  it('F6 menyikluskan fokus antar region (sidebar → canvas → panel)', async () => {
    await openViewer();
    key('F6', { code: 'F6' });
    const first = document.activeElement as HTMLElement;
    expect(first).not.toBeNull();
    key('F6', { code: 'F6' });
    const second = document.activeElement as HTMLElement;
    expect(second).not.toBe(first);
  });

  it('Shift+C dan Ctrl/⌘+Alt+\\ toggle tanpa merusak render', async () => {
    await openViewer();
    key('C', { code: 'KeyC', shiftKey: true });
    key('\\', { code: 'Backslash', ctrlKey: true, altKey: true });
    key('O', { code: 'KeyO', ctrlKey: true, shiftKey: true });
    key('C', { code: 'KeyC', shiftKey: true });
    expect(document.querySelector(`[data-layer="${BOARD}"]`)).not.toBeNull();
  });

  it('Ctrl/⌘+Alt+S membuka Save version untuk file lokal, tetapi tidak saat mengetik atau di room', async () => {
    await openViewer();
    const input = document.createElement('input');
    document.body.appendChild(input);
    input.focus();
    fireEvent.keyDown(input, { key: 's', code: 'KeyS', ctrlKey: true, altKey: true });
    await new Promise((r) => setTimeout(r, 80));
    expect(screen.queryByRole('dialog', { name: 'Save version' })).toBeNull();
    input.remove();

    key('s', { code: 'KeyS', ctrlKey: true, altKey: true });
    // Panel History terbuka; perilaku saveRequest → dialog Save version dicakup HistoryPanel.dom.test.tsx.
    await waitFor(() => expect(document.querySelector('[aria-label="Version history"]')?.className).toContain('active'));
    key('Escape');
  });

  it('Ctrl/⌘+Alt+S tidak menelan shortcut di room; tombol Spotlight disembunyikan untuk peserta view-only', async () => {
    await openRoomViewer('view');
    expect(document.querySelector('.peer-spotlight')).toBeNull();
    key('s', { code: 'KeyS', ctrlKey: true, altKey: true });
    expect(screen.queryByRole('dialog', { name: 'Save version' })).toBeNull();
  });

});
