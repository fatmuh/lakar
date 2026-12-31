// Halaman MCP bundle login (amandemen AD-C10): bootstrap `view:'mcp'` → shell dua panel dengan URL MCP + Copy,
// tab klien (sumber `connectClients()`), catatan PAT di tab Other, Open Lakar ke `appUrl`; seleksi teks bila Copy gagal.
import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderUi } from '../test/dom';
import { LoginApp } from './LoginApp';

const URL_TEST = 'https://mcp.example.test/mcp';
const URL_PROD = 'https://mcp.lakar.dev/mcp';
const APP = 'https://app.lakar.dev';

const renderMcp = (url = URL_TEST) => renderUi(<LoginApp bootstrap={{ v: 1, view: 'mcp', mcp: { url, appUrl: APP } }} />);

const title = () => document.querySelector('#onboarding-title')?.textContent;
const tabNames = () => screen.getAllByRole('tab').map((t) => t.textContent);
const activePanel = () => screen.getByRole('tabpanel');
const commandsIn = (el: Element) => [...el.querySelectorAll('.connect-cmd code')].map((c) => c.textContent);
const linkIn = (el: Element) => within(el as HTMLElement).getByRole('link');

afterEach(() => {
  delete (document as { execCommand?: unknown }).execCommand;
});

describe('McpView', () => {
  it('shell dua panel: judul, URL + Copy, enam tab dengan logo, default Claude, Open Lakar ke appUrl', () => {
    renderMcp();
    expect(document.querySelector('.app > main.onboarding.onboarding-mcp .onboarding-column .onboarding-brand')).not.toBeNull();
    expect(title()).toBe('Connect Lakar to your AI');
    expect(document.body.textContent).toContain('Your agent drives the canvas; you watch it live in Lakar.');
    expect(commandsIn(document.querySelector('.mcp-url')!)).toEqual([URL_TEST]);
    expect(within(document.querySelector<HTMLElement>('.mcp-url')!).getByRole('button', { name: 'Copy' })).toBeInTheDocument();
    expect(screen.getByRole('tablist', { name: 'AI client' })).toBeInTheDocument();
    expect(tabNames()).toEqual(['Claude', 'VS Code', 'Grok Build', 'Claude Code', 'Codex', 'Other']);
    // Logo merek (img) untuk lima klien, ikon plug untuk Other.
    const tabs = screen.getAllByRole('tab');
    for (const t of tabs.slice(0, 5)) expect(t.querySelector('.conn-install-icon img')).not.toBeNull();
    expect(tabs[5]!.querySelector('.conn-install-icon img')).toBeNull();
    expect(tabs[5]!.querySelector('.conn-install-icon svg')).not.toBeNull();

    expect(screen.getByRole('tab', { name: 'Claude' })).toHaveAttribute('aria-selected', 'true');
    expect(activePanel()).toHaveAttribute('data-client', 'claude');
    expect(screen.getByRole('link', { name: 'Open Lakar' })).toHaveAttribute('href', APP);
    expect(screen.getByRole('link', { name: 'Open Lakar' })).not.toHaveAttribute('target');
  });

  it('tab ber-ARIA: roving tabindex, aria-controls menunjuk panel, panel aria-labelledby tab', () => {
    renderMcp();
    for (const t of screen.getAllByRole('tab')) {
      const selected = t.getAttribute('aria-selected') === 'true';
      expect(t.tabIndex).toBe(selected ? 0 : -1);
      const panel = document.getElementById(t.getAttribute('aria-controls')!)!;
      expect(panel).toHaveAttribute('role', 'tabpanel');
      expect(panel).toHaveAttribute('aria-labelledby', t.id);
      expect(panel.hidden).toBe(!selected);
      // Hanya panel Other (tanpa konten yang bisa difokus) yang punya titik fokus sendiri.
      expect(panel.getAttribute('tabindex')).toBe(panel.dataset.client === 'other' ? '0' : null);
    }
  });

  it('link Claude / VS Code / Grok Build ter-decode ke URL MCP, tab baru', async () => {
    const { user } = renderMcp();
    const claude = new URL(linkIn(activePanel()).getAttribute('href')!);
    expect(linkIn(activePanel()).textContent).toBe('Add to Claude');
    expect(claude.searchParams.get('connectorUrl')).toBe(URL_TEST);
    expect(claude.searchParams.get('connectorName')).toBe('Lakar');

    await user.click(screen.getByRole('tab', { name: 'VS Code' }));
    expect(activePanel()).toHaveAttribute('data-client', 'vscode');
    const inner = new URL(linkIn(activePanel()).getAttribute('href')!).searchParams.get('url')!;
    expect(JSON.parse(decodeURIComponent(inner.replace(/^vscode:mcp\/install\?/, '')))).toEqual({ name: 'lakar', type: 'http', url: URL_TEST });

    await user.click(screen.getByRole('tab', { name: 'Grok Build' }));
    const grok = new URL(linkIn(activePanel()).getAttribute('href')!);
    expect(grok.searchParams.get('name')).toBe('lakar');
    expect(JSON.parse(atob(grok.searchParams.get('config')!))).toEqual({ url: URL_TEST });

    for (const a of document.querySelectorAll('.mcp-panel a')) {
      expect(a.getAttribute('target')).toBe('_blank');
      expect(a.getAttribute('rel')).toBe('noopener noreferrer');
    }
  });

  it('Claude Code / Codex: perintah + Copy; plugin hanya untuk URL produksi; Other menyebut Settings → Connections', async () => {
    const { user, unmount } = renderMcp();
    await user.click(screen.getByRole('tab', { name: 'Claude Code' }));
    expect(commandsIn(activePanel())).toEqual([`claude mcp add --transport http lakar ${URL_TEST}`]);
    expect(activePanel().textContent).not.toContain('Lakar plugin');

    await user.click(screen.getByRole('tab', { name: 'Codex' }));
    expect(commandsIn(activePanel())).toEqual([`codex mcp add lakar --url ${URL_TEST}`, 'codex mcp login lakar']);
    expect(within(activePanel()).getAllByRole('button', { name: 'Copy' })).toHaveLength(2);

    await user.click(screen.getByRole('tab', { name: 'Other' }));
    expect(activePanel()).toHaveAttribute('data-client', 'other');
    expect(activePanel().textContent).toContain('personal access token');
    expect(activePanel().textContent).toContain('Settings → Connections');
    unmount();

    const prod = renderMcp(URL_PROD);
    await prod.user.click(screen.getByRole('tab', { name: 'Claude Code' }));
    expect(commandsIn(activePanel())).toEqual([`claude mcp add --transport http lakar ${URL_PROD}`, 'claude plugin marketplace add fatmuh/lakar', 'claude plugin install lakar@lakar']);
    expect(activePanel().textContent).toContain('Or install the Lakar plugin');
  });

  it('keyboard: panah kanan/kiri berputar, Home/End; fokus mengikuti tab terpilih', async () => {
    const { user } = renderMcp();
    await user.click(screen.getByRole('tab', { name: 'Claude' }));
    // Alt+panah (Back browser) tidak ditelan dan tidak mengganti tab.
    await user.keyboard('{Alt>}{ArrowLeft}{/Alt}');
    expect(screen.getByRole('tab', { name: 'Claude' })).toHaveAttribute('aria-selected', 'true');
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Claude' }));
    await user.keyboard('{ArrowLeft}');
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Other' }));
    expect(screen.getByRole('tab', { name: 'Other' })).toHaveAttribute('aria-selected', 'true');
    await user.keyboard('{ArrowRight}');
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Claude' }));
    await user.keyboard('{End}');
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Other' }));
    await user.keyboard('{Home}{ArrowRight}{ArrowRight}{ArrowRight}{ArrowRight}');
    const codex = screen.getByRole('tab', { name: 'Codex' });
    expect(document.activeElement).toBe(codex);
    expect(codex).toHaveAttribute('aria-selected', 'true');
    expect(codex.tabIndex).toBe(0);
    expect(screen.getByRole('tab', { name: 'Claude' }).tabIndex).toBe(-1);
    expect(commandsIn(activePanel())).toEqual([`codex mcp add lakar --url ${URL_TEST}`, 'codex mcp login lakar']);
    // Tab berpindah fokus ke luar tablist (hanya satu tab di urutan Tab).
    await user.tab();
    expect(document.activeElement?.getAttribute('role')).not.toBe('tab');
  });

  it('Copy URL → clipboard berisi URL persis, tombol "Copied"', async () => {
    const { user } = renderMcp();
    const url = document.querySelector('.mcp-url')!;
    await user.click(within(url as HTMLElement).getByRole('button', { name: 'Copy' }));
    expect(await navigator.clipboard.readText()).toBe(URL_TEST);
    await waitFor(() => expect(url.querySelector('button')!.textContent).toBe('Copied'));
  });

  it('Copy gagal (clipboard + execCommand) → teks <code> terseleksi, tombol tetap "Copy", tanpa throw', async () => {
    const { user } = renderMcp();
    await user.click(screen.getByRole('tab', { name: 'Codex' }));
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('blocked'));
    (document as unknown as { execCommand: unknown }).execCommand = vi.fn(() => false);
    const login = [...activePanel().querySelectorAll('.connect-cmd')][1]!;
    await user.click(login.querySelector('button')!);
    await waitFor(() => expect(window.getSelection()?.toString()).toBe('codex mcp login lakar'));
    expect(login.querySelector('button')!.textContent).toBe('Copy');
    write.mockRestore();
  });

  it('view mcp tanpa mcp → "This page didn’t load"', () => {
    renderUi(<LoginApp bootstrap={{ v: 1, view: 'mcp' }} />);
    expect(title()).toBe('This page didn’t load');
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
  });
});
