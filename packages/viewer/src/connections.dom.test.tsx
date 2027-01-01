// Halaman Connections → "Install in an agent" (story 8.11 + spec-agent-install-acp): katalog harness dengan logo,
// urutan terinstal → terdeteksi → tidak terdeteksi + header grup sticky, footer "Other MCP client" tersemat,
// state baris A–K board pe7T3 (Installed, just-now, Not installed, will be created, Installing, Failed, Not found
// + "Get <app>", Other, header grup, skeleton), state kosong/gagal muat, dialog Confirm → POST install → toast
// Undo, menu More, dan dialog Manual setup. Daemon diganti `dom().daemon` (FakeDaemon) per route.
import { fireEvent, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { Connections } from './Connections';
import { dom, fail, pickOption, renderUi, selectValue, stream } from './test/dom';

const MCP = { command: '/fake/node', args: ['/mcp/main.js'], env: { LAKAR_URL: 'http://127.0.0.1:7466' } };

type Row = {
  id: string;
  label: string;
  state: string;
  configPath: string | null;
  detected: boolean;
  installed: boolean;
  matches: boolean;
  format: string;
  preview: string | null;
  linesAdded: number;
  configExists?: boolean;
};

const row = (id: string, label: string, p: Partial<Row> = {}): Row => ({
  id,
  label,
  state: 'not-installed',
  configPath: `/home/u/.config/${id}.json`,
  detected: true,
  installed: false,
  matches: false,
  format: 'json',
  preview: `{ "mcpServers": { "lakar": { "command": "node" } } }`,
  linesAdded: 7,
  configExists: true,
  ...p,
});

const notFound = (id: string, label: string) => row(id, label, { state: 'not-found', detected: false, preview: null, linesAdded: 0, configExists: false });
const OTHER = row('other', 'Other MCP client', { state: 'manual', configPath: null, detected: false, format: 'manual', preview: null, linesAdded: 0, configExists: false });

/** Urutan respons daemon (empat lama dulu) sengaja tidak terurut — viewer yang mengurutkan. */
const ROWS: Row[] = [
  row('claude-code', 'Claude Code'),
  row('codex', 'Codex', { state: 'installed', installed: true, matches: true, configPath: '/home/u/.codex/config.toml', format: 'toml', preview: '[mcp_servers.lakar]' }),
  notFound('pi', 'Pi'),
  notFound('opencode', 'OpenCode'),
  row('vscode', 'VS Code', { configPath: '/home/u/.config/Code/User/mcp.json', configExists: false, format: 'jsonc' }),
  notFound('amp', 'Amp'),
  OTHER,
];

/** Daemon tiruan untuk halaman Connections; `rows`/`installResult` bisa diganti per tes. */
function daemon(opts: { rows?: () => Row[]; installResult?: () => unknown; revertResult?: unknown; uninstallResult?: unknown; revealResult?: unknown } = {}) {
  const d = dom().daemon;
  d.on('GET', '/viewer/connections', () => ({ url: 'http://127.0.0.1:7466', mcp: MCP }));
  d.on('GET', '/status', () => ({ version: '0.0.0-test', host: '127.0.0.1', port: 7466, dataDir: '/data', node: 'v26.5.0', pool: { size: 1, ready: 1 } }));
  d.on('GET', '/viewer/connections/harnesses', () => ({ harnesses: opts.rows?.() ?? ROWS }));
  d.on('POST', /^\/viewer\/connections\/harnesses\/([^/]+)\/install$/, (_req, m) => opts.installResult?.() ?? { id: m[1], state: 'installed', backup: '/home/u/.config/claude-code.json.bak' });
  d.on('POST', /^\/viewer\/connections\/harnesses\/([^/]+)\/uninstall$/, (_req, m) => opts.uninstallResult ?? { id: m[1], state: 'not-installed' });
  d.on('POST', /^\/viewer\/connections\/harnesses\/([^/]+)\/revert$/, (_req, m) => opts.revertResult ?? { id: m[1], restored: true });
  d.on('POST', /^\/viewer\/connections\/harnesses\/([^/]+)\/reveal$/, (_req, m) => opts.revealResult ?? { id: m[1], opened: true });
  return d;
}

const posts = (action: string) => dom().daemon.find('POST', new RegExp(`^/viewer/connections/harnesses/[^/]+/${action}$`));
const scans = () => dom().daemon.find('GET', '/viewer/connections/harnesses');

/** Semua baris (daftar ter-scroll lalu footer), urut DOM. */
const rowEls = () => [...document.querySelectorAll<HTMLElement>('.conn-installs .conn-install[data-harness]')];
const labels = () => rowEls().map((r) => r.querySelector('.conn-install-title strong')!.textContent);
const rowOf = (id: string) => document.querySelector<HTMLElement>(`.conn-install[data-harness="${id}"]`)!;
const pillOf = (id: string) => rowOf(id).querySelector('.status-pill')?.textContent ?? '';
const buttonIn = (el: Element, text: string) => [...el.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.includes(text))!;

async function loaded() {
  await waitFor(() => expect(document.querySelector('.conn-install-scroll .conn-install')).not.toBeNull());
}

describe('Install in an agent — urutan + baris state', () => {
  it('terinstal → terdeteksi → tidak terdeteksi (alfabetis per grup); header "Detected n"/"Not detected n"; Other di footer', async () => {
    daemon();
    renderUi(<Connections />);
    await loaded();
    expect(labels()).toEqual(['Codex', 'Claude Code', 'VS Code', 'Amp', 'OpenCode', 'Pi', 'Other MCP client']);
    expect([...document.querySelectorAll('.conn-group-head')].map((h) => h.textContent)).toEqual(['Detected 3', 'Not detected 3']);
    // Other tidak ikut viewport scroll: footer tersemat di luarnya.
    expect(document.querySelector('.conn-install-scroll [data-harness="other"]')).toBeNull();
    expect(document.querySelector('.conn-install-footer [data-harness="other"]')).not.toBeNull();
  });

  it('state baris: pill, path, "will be created", Get <app> ↗ untuk Not found, logo per harness', async () => {
    daemon();
    renderUi(<Connections />);
    await loaded();
    expect(pillOf('codex')).toBe('Installed');
    expect(pillOf('claude-code')).toBe('Not installed');
    expect(pillOf('pi')).toBe('Not found');
    expect(pillOf('other')).toBe('');
    // A: Installed → Reinstall + More; path dengan tooltip penuh, nama file utuh.
    expect(buttonIn(rowOf('codex'), 'Reinstall')).toBeTruthy();
    expect(rowOf('codex').querySelector('button.icon-btn')!.getAttribute('aria-label')).toBe('Codex actions');
    const path = rowOf('codex').querySelector('.conn-path')!;
    expect(path.getAttribute('title')).toBe('/home/u/.codex/config.toml');
    expect(path.querySelector('.conn-path-file')!.textContent).toBe('config.toml');
    // D: terdeteksi tanpa file config → Install membuatnya.
    expect(rowOf('vscode').querySelector('.conn-install-sub')!.textContent).toBe('/home/u/.config/Code/User/mcp.json · will be created');
    expect(rowOf('claude-code').querySelector('.conn-install-sub')!.textContent).not.toContain('will be created');
    // G: Not found → tile redup, path yang dicek, tautan produk (bukan tombol Install nonaktif).
    expect(rowOf('pi').querySelector('.conn-install-icon.dim')).not.toBeNull();
    const get = rowOf('pi').querySelector<HTMLAnchorElement>('a.conn-get')!;
    expect(get.textContent).toBe('Get Pi');
    expect(get.href).toBe('https://pi.dev/');
    expect(get.target).toBe('_blank');
    expect(get.rel).toContain('noopener');
    expect(rowOf('pi').querySelector('button')).toBeNull();
    // Logo: mark warna satu <img>, mark monokrom dua varian tema; Other = ikon plug.
    expect(rowOf('claude-code').querySelectorAll('img.conn-logo')).toHaveLength(1);
    expect([...rowOf('codex').querySelectorAll('img.conn-logo')].map((i) => i.className)).toEqual(['conn-logo on-dark', 'conn-logo on-light']);
    expect(rowOf('other').querySelector('img')).toBeNull();
    expect(rowOf('other').querySelector('.conn-install-icon svg')).not.toBeNull();
    // I: Other → Set up manually, detail tetap.
    expect(rowOf('other').querySelector('.conn-install-sub')!.textContent).toBe('Any MCP-compatible client');
    expect(rowOf('other').querySelector('button')!.textContent).toBe('Set up manually');
  });

  it('header grup disembunyikan bila hanya satu grup berisi', async () => {
    daemon({ rows: () => [row('cursor', 'Cursor'), row('amp', 'Amp'), OTHER] });
    renderUi(<Connections />);
    await loaded();
    expect(document.querySelector('.conn-group-head')).toBeNull();
    expect(labels()).toEqual(['Amp', 'Cursor', 'Other MCP client']);
  });

  it('K: muat pertama → baris skeleton + footer Other sudah bisa dipakai', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const d = daemon();
    d.on('GET', '/viewer/connections/harnesses', async () => {
      await gate;
      return { harnesses: ROWS };
    });
    renderUi(<Connections />);
    await waitFor(() => expect(document.querySelectorAll('.conn-install-skeletons .skeleton-row')).toHaveLength(4));
    expect(document.querySelector('.conn-install-footer [data-harness="other"] button')!.textContent).toBe('Set up manually');
    release();
    await loaded();
    expect(document.querySelector('.conn-install-skeletons')).toBeNull();
  });

  it('gagal muat → pesan + Try again; footer Other tetap ada', async () => {
    const d = daemon();
    d.on('GET', '/viewer/connections/harnesses', () => {
      throw fail('INTERNAL', 500, 'lakard did not respond');
    });
    renderUi(<Connections />);
    const alert = await waitFor(() => {
      const a = [...document.querySelectorAll('[role="alert"]')].find((e) => e.textContent?.includes("Couldn't load harnesses"));
      expect(a).toBeTruthy();
      return a!;
    });
    expect(buttonIn(alert, 'Try again')).toBeTruthy();
    expect(document.querySelector('.conn-install-skeletons')).toBeNull();
    expect(document.querySelector('.conn-install-footer [data-harness="other"]')).not.toBeNull();
  });

  it('kosong (tak ada yang terdeteksi) → ajakan + "Show supported harnesses" membuka daftar', async () => {
    daemon({ rows: () => [notFound('zed', 'Zed'), notFound('amp', 'Amp'), OTHER] });
    const { user } = renderUi(<Connections />);
    await waitFor(() => expect(document.querySelector('.conn-install-empty')).not.toBeNull());
    const empty = document.querySelector('.conn-install-empty')!;
    expect(empty.textContent).toContain('No agents found on this computer');
    expect(empty.textContent).toContain('Lakar looks for 2 supported harnesses');
    expect(document.querySelector('.conn-install-scroll')).toBeNull();
    const toggle = buttonIn(empty, 'Show supported harnesses');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    await user.click(toggle);
    await loaded();
    expect(labels()).toEqual(['Amp', 'Zed', 'Other MCP client']);
  });
});

describe('Install in an agent — alur', () => {
  it('Install → dialog Confirm (path, "Adds N lines", pratinjau) → POST → pill Installed + toast Undo → revert + Rescan', async () => {
    daemon();
    const { user } = renderUi(<Connections />);
    await loaded();
    await user.click(buttonIn(rowOf('claude-code'), 'Install'));
    // Dialog Confirm: label dialog, path file, badge baris, pratinjau, catatan backup.
    const dialog = await waitFor(() => document.querySelector('[role="dialog"]'));
    expect(dialog!.getAttribute('aria-label')).toBe('Install in Claude Code');
    expect(dialog!.querySelector('.conn-confirm-path')!.textContent).toBe('/home/u/.config/claude-code.json');
    expect(dialog!.querySelector('.conn-lines')!.textContent).toBe('Adds 7 lines');
    expect(dialog!.querySelector('code')!.textContent).toContain('mcpServers');
    expect(dialog!.textContent).toContain('.bak');
    await user.click([...dialog!.querySelectorAll('button')].find((b) => b.textContent === 'Install')!);
    await waitFor(() => expect(posts('install')).toHaveLength(1));
    expect(posts('install')[0]!.path).toBe('/viewer/connections/harnesses/claude-code/install');
    // B: Installed + detail "Added just now"; baris tidak pindah posisi sebelum Rescan.
    await waitFor(() => expect(pillOf('claude-code')).toBe('Installed'));
    expect(rowOf('claude-code').querySelector('.conn-install-sub')!.textContent).toBe('Added just now · restart Claude Code to connect');
    expect(labels()).toEqual(['Codex', 'Claude Code', 'VS Code', 'Amp', 'OpenCode', 'Pi', 'Other MCP client']);
    const toast = document.querySelector('.toast')!;
    expect(toast.textContent).toContain('Installed in Claude Code');
    await user.click(buttonIn(toast, 'Undo'));
    await waitFor(() => expect(posts('revert')).toHaveLength(1));
    await waitFor(() => expect(scans().length).toBeGreaterThanOrEqual(2)); // Rescan sesudah revert
    await waitFor(() => expect(pillOf('claude-code')).toBe('Not installed'));
  });

  it('dialog Confirm untuk file yang belum ada: teks "creates", tanpa catatan .bak', async () => {
    daemon();
    const { user } = renderUi(<Connections />);
    await loaded();
    await user.click(buttonIn(rowOf('vscode'), 'Install'));
    const dialog = await waitFor(() => document.querySelector('[role="dialog"]'));
    expect(dialog!.textContent).toContain('Lakar creates this config file');
    expect(dialog!.textContent).not.toContain('.bak');
  });

  it('E: selama POST install tombol baris "Installing…"; Rescan sesudahnya mengurutkan ulang', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    let installed = false;
    daemon({
      rows: () => ROWS.map((r) => (installed && r.id === 'vscode' ? { ...r, state: 'installed', installed: true, matches: true, configExists: true } : r)),
      installResult: () => gate.then(() => ((installed = true), { id: 'vscode', state: 'installed' })),
    });
    const { user } = renderUi(<Connections />);
    await loaded();
    await user.click(buttonIn(rowOf('vscode'), 'Install'));
    const dialog = await waitFor(() => document.querySelector('[role="dialog"]'));
    await user.click([...dialog!.querySelectorAll('button')].find((b) => b.textContent === 'Install')!);
    await waitFor(() => expect(rowOf('vscode').querySelector('.conn-install-actions button')!.textContent).toBe('Installing…'));
    expect(rowOf('vscode').querySelector('.conn-install-actions button')).toBeDisabled();
    release();
    await waitFor(() => expect(pillOf('vscode')).toBe('Installed'));
    expect(labels().slice(0, 3)).toEqual(['Codex', 'Claude Code', 'VS Code']); // di tempat
    await user.click(buttonIn(document.querySelector('.conn-section-head')!, 'Rescan'));
    await waitFor(() => expect(labels().slice(0, 3)).toEqual(['Codex', 'VS Code', 'Claude Code']));
  });

  it('F: install gagal → baris Failed: pesan + "Nothing was changed." + Set up manually (harness terpilih) / Try again', async () => {
    daemon({ installResult: () => ({ id: 'claude-code', state: 'failed', message: 'file config bukan JSON valid' }) });
    const { user } = renderUi(<Connections />);
    await loaded();
    await user.click(buttonIn(rowOf('claude-code'), 'Install'));
    const dialog = await waitFor(() => document.querySelector('[role="dialog"]'));
    await user.click([...dialog!.querySelectorAll('button')].find((b) => b.textContent === 'Install')!);
    await waitFor(() => expect(pillOf('claude-code')).toBe('Failed'));
    const r = rowOf('claude-code');
    expect(r.classList.contains('failed')).toBe(true);
    expect(r.querySelector('.conn-install-sub')!.textContent).toBe('file config bukan JSON valid. Nothing was changed.');
    expect([...r.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Set up manually', 'Try again']);
    await user.click(buttonIn(r, 'Set up manually'));
    const manual = await waitFor(() => document.querySelector('[role="dialog"][aria-label="Manual setup"]'));
    expect(selectValue(manual!.querySelector<HTMLElement>('[role="combobox"]')!)).toBe('claude-code');
    expect(manual!.querySelector('.conn-code-file')!.textContent).toBe('/home/u/.config/claude-code.json');
  });

  it('menu More pada baris Installed: Open config file → POST reveal; Remove → POST uninstall (baris tetap di tempat)', async () => {
    daemon();
    const { user } = renderUi(<Connections />);
    await loaded();
    await user.click(rowOf('codex').querySelector('button.icon-btn')!);
    const menu = await waitFor(() => document.querySelector('[role="menu"]'));
    await user.click(buttonIn(menu!, 'Open config file'));
    await waitFor(() => expect(posts('reveal')).toHaveLength(1));
    await user.click(rowOf('codex').querySelector('button.icon-btn')!);
    const menu2 = await waitFor(() => document.querySelector('[role="menu"]'));
    await user.click(buttonIn(menu2!, 'Remove'));
    await waitFor(() => expect(posts('uninstall')).toHaveLength(1));
    await waitFor(() => expect(pillOf('codex')).toBe('Not installed'));
    expect(labels()[0]).toBe('Codex');
  });

  it('Set up manually (Other) → dialog Manual setup: pemilih 17 harness + snippet', async () => {
    daemon();
    const { user } = renderUi(<Connections />);
    await loaded();
    await user.click(rowOf('other').querySelector('button')!);
    const dialog = await waitFor(() => document.querySelector('[role="dialog"]'));
    expect(dialog!.getAttribute('aria-label')).toBe('Manual setup');
    const select = dialog!.querySelector<HTMLElement>('[role="combobox"][aria-label="Harness"]')!;
    fireEvent.click(select);
    const options = [...document.querySelectorAll('[role="option"]')].map((o) => o.textContent);
    fireEvent.click(select);
    expect(options).toHaveLength(17);
    expect(options[options.length - 1]).toBe('Other MCP client');
    expect(dialog!.querySelector('code')!.textContent).toContain('amp.mcpServers');
    pickOption(select, 'goose');
    expect(dialog!.querySelector('code')!.textContent).toContain('extensions:');
    expect(dialog!.querySelector('code')!.textContent).toContain('LAKAR_URL');
  });

  it('Rescan memanggil ulang GET /viewer/connections/harnesses', async () => {
    daemon();
    const { user } = renderUi(<Connections />);
    await loaded();
    const before = scans().length;
    await user.click(buttonIn(document.querySelector('.conn-section-head')!, 'Rescan'));
    await waitFor(() => expect(scans().length).toBeGreaterThan(before));
  });
});

// ---- Lakar Cloud (story D): kartu sign-in di Connections — status + alur OAuth/magic/SSE/logout. ----

const CLOUD_USER = { id: 'u-1', email: 'adi@example.com', name: 'Adi Nugraha', avatarUrl: 'https://cdn.example/a.png' };

const cloudStatus = (status: () => unknown) => dom().daemon.on('GET', '/viewer/auth/status', status);
const cloudCard = () => document.querySelector('.conn-cloud')!;
const cloudButtons = () => [...cloudCard().querySelectorAll('button')];

async function cloudLoaded() {
  await waitFor(() => expect(cloudCard().querySelector('.cloud-body, .cloud-empty, .cloud-user')).not.toBeNull());
}

describe('Lakar Cloud — status', () => {
  it('configured:false → pesan env LAKAR_CLOUD_URL (bukan CTA sign-in)', async () => {
    daemon();
    cloudStatus(() => ({ signedIn: false, configured: false }));
    renderUi(<Connections />);
    await cloudLoaded();
    expect(cloudCard().querySelector('.cloud-empty')!.textContent).toContain('LAKAR_CLOUD_URL');
    expect(cloudCard().querySelector('.status-pill')!.textContent).toBe('Not configured');
    expect(cloudCard().querySelector('.cloud-providers')).toBeNull();
    expect(cloudCard().querySelector('.cloud-email')).toBeNull();
  });

  it('signed out + providers → tombol provider yang diiklankan + form magic link; host tampil', async () => {
    daemon();
    cloudStatus(() => ({ signedIn: false, configured: true, host: 'cloud.example', providers: ['google', 'github', 'email'] }));
    renderUi(<Connections />);
    await cloudLoaded();
    expect([...cloudCard().querySelectorAll('.cloud-btn')].map((b) => b.textContent)).toEqual(['Continue with Google', 'Continue with GitHub']);
    expect(cloudCard().querySelector('.cloud-email')).not.toBeNull();
    expect(cloudCard().querySelector('.conn-daemon-sub')!.textContent).toBe('cloud.example');
  });

  it('providers subset (hanya github) → hanya tombol GitHub, tanpa form email', async () => {
    daemon();
    cloudStatus(() => ({ signedIn: false, configured: true, providers: ['github'] }));
    renderUi(<Connections />);
    await cloudLoaded();
    expect([...cloudCard().querySelectorAll('.cloud-btn')].map((b) => b.textContent)).toEqual(['Continue with GitHub']);
    expect(cloudCard().querySelector('.cloud-email')).toBeNull();
  });

  it('signed in → kartu akun tanpa head "Lakar Cloud"/host: avatar inisial + nama + email + Sign out', async () => {
    daemon();
    cloudStatus(() => ({ signedIn: true, configured: true, host: 'cloud.example', user: CLOUD_USER }));
    renderUi(<Connections />);
    await waitFor(() => expect(cloudCard().querySelector('.cloud-user')).not.toBeNull());
    expect(cloudCard().querySelector('.cloud-head')).toBeNull();
    expect(cloudCard().querySelector('.status-pill')).toBeNull();
    expect(cloudCard().querySelector('.cloud-avatar')!.textContent).toBe('AN');
    expect(cloudCard().querySelector('.cloud-user-title')!.textContent).toBe('Adi Nugraha');
    expect(cloudCard().querySelector('.cloud-user-sub')!.textContent).toContain('adi@example.com');
    expect(cloudCard().textContent).not.toContain('cloud.example');
    expect(cloudButtons().map((b) => b.textContent)).toContain('Sign out');
  });
});

describe('Lakar Cloud — alur', () => {
  /** Jendela kosong palsu untuk `window.open('about:blank')` — URL OAuth diisi sesudah fetch. */
  const popup = () => {
    const w = { location: { href: '' }, close: vi.fn() };
    vi.spyOn(window, 'open').mockReturnValue(w as unknown as Window);
    return w;
  };

  it('klik provider → POST start → jendela kosong diisi URL → "Waiting for sign-in" → Cancel kembali ke tombol', async () => {
    daemon();
    cloudStatus(() => ({ signedIn: false, configured: true, providers: ['google'] }));
    const w = popup();
    dom().daemon.on('POST', '/viewer/auth/start', () => ({ url: 'https://cloud.example/oauth/google/start?return_to=x' }));
    const { user } = renderUi(<Connections />);
    await cloudLoaded();
    await user.click(cloudButtons().find((b) => b.textContent === 'Continue with Google')!);
    await waitFor(() => expect(window.open).toHaveBeenCalledWith('about:blank', '_blank'));
    await waitFor(() => expect(w.location.href).toBe('https://cloud.example/oauth/google/start?return_to=x'));
    expect(dom().daemon.find('POST', '/viewer/auth/start')[0]!.body).toEqual({ provider: 'google' });
    expect(cloudCard().textContent).toContain('Waiting for sign-in in your browser…');
    await user.click(cloudButtons().find((b) => b.textContent === 'Cancel')!);
    expect([...cloudCard().querySelectorAll('.cloud-btn')].map((b) => b.textContent)).toEqual(['Continue with Google']);
  });

  it('POST start pending → "Opening…" hanya di tombol yang diklik', async () => {
    daemon();
    cloudStatus(() => ({ signedIn: false, configured: true, providers: ['google', 'github'] }));
    popup();
    let release!: () => void;
    dom().daemon.on('POST', '/viewer/auth/start', () => new Promise<unknown>((res) => (release = () => res({ url: 'https://cloud.example/start' }))));
    const { user } = renderUi(<Connections />);
    await cloudLoaded();
    await user.click(cloudButtons().find((b) => b.textContent === 'Continue with Google')!);
    await waitFor(() => expect(cloudButtons().map((b) => b.textContent)).toContain('Opening…'));
    expect(cloudButtons().map((b) => b.textContent)).toContain('Continue with GitHub');
    release();
    await waitFor(() => expect(cloudCard().textContent).toContain('Waiting for sign-in'));
  });

  it('POST start gagal → error tampil + jendela kosong ditutup (tidak nyangkut di waiting)', async () => {
    daemon();
    cloudStatus(() => ({ signedIn: false, configured: true, providers: ['google'] }));
    const w = popup();
    dom().daemon.on('POST', '/viewer/auth/start', () => {
      throw fail('EXPORT_FAILED', 502, 'service auth tidak bisa dihubungi');
    });
    const { user } = renderUi(<Connections />);
    await cloudLoaded();
    await user.click(cloudButtons().find((b) => b.textContent === 'Continue with Google')!);
    await waitFor(() => expect(cloudCard().querySelector('[role="alert"]')?.textContent).toContain('service auth tidak bisa dihubungi'));
    expect(w.close).toHaveBeenCalled();
    expect(cloudCard().textContent).not.toContain('Waiting for sign-in');
    expect(cloudButtons().map((b) => b.textContent)).toContain('Continue with Google');
  });

  it('window.open diblokir (null) → error "Allow pop-ups", tombol provider tetap (tanpa fetch start)', async () => {
    daemon();
    cloudStatus(() => ({ signedIn: false, configured: true, providers: ['google'] }));
    vi.spyOn(window, 'open').mockReturnValue(null);
    const { user } = renderUi(<Connections />);
    await cloudLoaded();
    await user.click(cloudButtons().find((b) => b.textContent === 'Continue with Google')!);
    await waitFor(() => expect(cloudCard().querySelector('[role="alert"]')?.textContent).toContain('Allow pop-ups to sign in'));
    expect(cloudCard().textContent).not.toContain('Waiting for sign-in');
    expect(cloudButtons().map((b) => b.textContent)).toContain('Continue with Google');
    expect(dom().daemon.find('POST', '/viewer/auth/start')).toHaveLength(0);
  });

  it('menunggu → SSE auth{signedIn:true} → status di-fetch ulang → tampilan signed-in', async () => {
    daemon();
    let signedIn = false;
    cloudStatus(() => (signedIn ? { signedIn: true, configured: true, host: 'cloud.example', user: CLOUD_USER } : { signedIn: false, configured: true, providers: ['google'] }));
    popup();
    dom().daemon.on('POST', '/viewer/auth/start', () => ({ url: 'https://cloud.example/start' }));
    const { user } = renderUi(<Connections />);
    await cloudLoaded();
    await user.click(cloudButtons().find((b) => b.textContent === 'Continue with Google')!);
    await waitFor(() => expect(cloudCard().textContent).toContain('Waiting for sign-in'));
    signedIn = true;
    stream.event('auth', { auth: { signedIn: true, user: CLOUD_USER } });
    await waitFor(() => expect(cloudCard().querySelector('.cloud-user')).not.toBeNull());
    expect(cloudCard().querySelector('.cloud-head')).toBeNull();
  });

  it('signed in → SSE auth{signedIn:false} → status di-fetch ulang → tombol provider lagi', async () => {
    daemon();
    let signedIn = true;
    cloudStatus(() => (signedIn ? { signedIn: true, configured: true, host: 'cloud.example', user: CLOUD_USER } : { signedIn: false, configured: true, providers: ['google'] }));
    renderUi(<Connections />);
    await waitFor(() => expect(cloudCard().querySelector('.cloud-user')).not.toBeNull());
    signedIn = false;
    stream.event('auth', { auth: { signedIn: false } });
    await waitFor(() => expect(cloudCard().querySelectorAll('.cloud-btn')).toHaveLength(1));
    expect(cloudCard().querySelector('.cloud-user')).toBeNull();
  });

  it('magic link: email → POST start {provider:email} → "Check your email" + Resend → POST ulang', async () => {
    daemon();
    cloudStatus(() => ({ signedIn: false, configured: true, providers: ['email'] }));
    dom().daemon.on('POST', '/viewer/auth/start', () => ({ sent: true }));
    const { user } = renderUi(<Connections />);
    await cloudLoaded();
    // Hanya email yang diiklankan → tanpa tombol OAuth.
    expect(cloudCard().querySelectorAll('.cloud-btn')).toHaveLength(0);
    const input = cloudCard().querySelector<HTMLInputElement>('.cloud-email input')!;
    await user.type(input, 'adi@example.com');
    await user.click(cloudButtons().find((b) => b.textContent === 'Prefer a link? Email me a link instead')!);
    await waitFor(() => expect(cloudCard().textContent).toContain('Check your email — link sent to adi@example.com'));
    expect(dom().daemon.find('POST', '/viewer/auth/start')[0]!.body).toEqual({ provider: 'email', email: 'adi@example.com', method: 'link' });
    expect(cloudButtons().find((b) => b.textContent?.startsWith('Resend in '))?.disabled).toBe(true);
  });

  it('sent → "Use a different email" kembali ke tombol dengan email terisi', async () => {
    daemon();
    cloudStatus(() => ({ signedIn: false, configured: true, providers: ['email'] }));
    dom().daemon.on('POST', '/viewer/auth/start', () => ({ sent: true }));
    const { user } = renderUi(<Connections />);
    await cloudLoaded();
    const input = cloudCard().querySelector<HTMLInputElement>('.cloud-email input')!;
    await user.type(input, 'salah@example.com');
    await user.click(cloudButtons().find((b) => b.textContent === 'Prefer a link? Email me a link instead')!);
    await waitFor(() => expect(cloudCard().textContent).toContain('Check your email'));
    await user.click(cloudButtons().find((b) => b.textContent === 'Use a different email')!);
    // Kembali ke fase `out`: form + tombol provider lagi, email lama tetap terisi.
    await waitFor(() => expect(cloudCard().querySelector('.cloud-email')).not.toBeNull());
    expect(cloudCard().querySelector<HTMLInputElement>('.cloud-email input')!.value).toBe('salah@example.com');
  });

  it('Sign out → POST logout → status di-fetch ulang → tombol provider lagi', async () => {
    daemon();
    let signedIn = true;
    cloudStatus(() => (signedIn ? { signedIn: true, configured: true, host: 'cloud.example', user: CLOUD_USER } : { signedIn: false, configured: true, providers: ['google'] }));
    dom().daemon.on('POST', '/viewer/auth/logout', () => {
      signedIn = false;
      return { signedIn: false };
    });
    const { user } = renderUi(<Connections />);
    await waitFor(() => expect(cloudCard().querySelector('.cloud-user')).not.toBeNull());
    await user.click(cloudButtons().find((b) => b.textContent === 'Sign out')!);
    await waitFor(() => expect(dom().daemon.find('POST', '/viewer/auth/logout')).toHaveLength(1));
    await waitFor(() => expect(cloudCard().querySelector('.cloud-providers')).not.toBeNull());
  });
});

describe('Lakar Cloud — OTP compact', () => {
  const typeEmailAndSendCode = async (user: ReturnType<typeof renderUi>['user'], email = 'adi@example.com') => {
    const input = cloudCard().querySelector<HTMLInputElement>('.cloud-email input')!;
    await user.type(input, email);
    await user.click(cloudButtons().find((b) => b.textContent === 'Email me a code')!);
    await waitFor(() => expect(cloudCard().textContent).toContain(`Enter the 6-digit code sent to ${email}`));
  };

  it('Send code → method otp, pill Code sent, kotak compact 36×40; digit ke-6 memanggil verify in-place', async () => {
    daemon();
    cloudStatus(() => ({ signedIn: false, configured: true, providers: ['email'] }));
    dom().daemon.on('POST', '/viewer/auth/start', () => ({ sent: true }));
    dom().daemon.on('POST', '/viewer/auth/otp/verify', () => ({ signedIn: true, user: CLOUD_USER }));
    const { user } = renderUi(<Connections />);
    await cloudLoaded();
    expect(cloudCard().querySelector('.status-pill')!.textContent).toBe('Signed out');
    await typeEmailAndSendCode(user);
    expect(dom().daemon.find('POST', '/viewer/auth/start')[0]!.body).toEqual({ provider: 'email', email: 'adi@example.com', method: 'otp' });
    expect(cloudCard().querySelector('.status-pill')!.textContent).toBe('Code sent');
    expect(cloudCard().querySelector('.otp-input.compact')).not.toBeNull();
    await user.type(cloudCard().querySelector<HTMLInputElement>('input[aria-label="Sign-in code"]')!, '482913');
    await waitFor(() => expect(dom().daemon.find('POST', '/viewer/auth/otp/verify')).toHaveLength(1));
    expect(dom().daemon.find('POST', '/viewer/auth/otp/verify')[0]!.body).toEqual({ email: 'adi@example.com', code: '482913' });
  });

  it('wrong-code compact → strip error kartu berisi copy tries-left dan kotak danger; edit membersihkan state', async () => {
    daemon();
    cloudStatus(() => ({ signedIn: false, configured: true, providers: ['email'] }));
    dom().daemon.on('POST', '/viewer/auth/start', () => ({ sent: true }));
    dom().daemon.on(
      'POST',
      '/viewer/auth/otp/verify',
      () =>
        new Response(JSON.stringify({ ok: false, error: { code: 'OTP_INVALID', message: 'wrong', hint: '', retryable: false, triesLeft: 4 } }), {
          status: 401,
          headers: { 'content-type': 'application/json' },
        }),
    );
    const { user } = renderUi(<Connections />);
    await cloudLoaded();
    await typeEmailAndSendCode(user);
    await user.type(cloudCard().querySelector<HTMLInputElement>('input[aria-label="Sign-in code"]')!, '000000');
    await waitFor(() => expect(cloudCard().querySelector('[role="alert"]')!.textContent).toContain('That code didn’t work. Check the email and try again — 4 tries left'));
    expect(cloudCard().querySelector('.otp-input')!.className).toContain('error');
  });

  it('Use the link instead berpindah ke state Link sent tanpa POST ulang; Enter a code instead kembali', async () => {
    daemon();
    cloudStatus(() => ({ signedIn: false, configured: true, providers: ['email'] }));
    dom().daemon.on('POST', '/viewer/auth/start', () => ({ sent: true }));
    const { user } = renderUi(<Connections />);
    await cloudLoaded();
    await typeEmailAndSendCode(user);
    await user.click(cloudButtons().find((b) => b.textContent === 'Use the link instead')!);
    await waitFor(() => expect(cloudCard().querySelector('.status-pill')!.textContent).toBe('Link sent'));
    expect(dom().daemon.find('POST', '/viewer/auth/start')).toHaveLength(1);
    await user.click(cloudButtons().find((b) => b.textContent === 'Enter a code instead')!);
    await waitFor(() => expect(cloudCard().querySelector('.status-pill')!.textContent).toBe('Code sent'));
    expect(dom().daemon.find('POST', '/viewer/auth/start')).toHaveLength(1);
  });
});

// ---- Workspace cloud (AD-C3, spec-lakard-cloud-mode): `/status` `cloud:true` menyembunyikan kontrol khusus desktop. ----

/** Daemon tiruan workspace cloud: `/status` `cloud:true` (route harness tetap terdaftar untuk membuktikan tidak dipanggil). */
function cloudDaemon() {
  const d = daemon();
  d.on('GET', '/status', () => ({ version: '0.0.0-test', host: '0.0.0.0', port: 7466, dataDir: '/data', cloud: true, mcpUrl: 'https://mcp.lakar.dev/mcp' }));
  return d;
}
const statusCalls = () => dom().daemon.find('GET', '/status');
const connectionCalls = () => dom().daemon.requests.filter((r) => r.path.startsWith('/viewer/connections'));

describe('Workspace cloud — Connections', () => {
  it('cloud:true → tanpa "Install in an agent" dan tanpa request /viewer/connections*', async () => {
    cloudDaemon();
    cloudStatus(() => ({ signedIn: true, configured: true, host: 'api.lakar.dev', user: CLOUD_USER }));
    renderUi(<Connections />);
    await waitFor(() => expect(statusCalls()).toHaveLength(1));
    await waitFor(() => expect(cloudCard().querySelector('.cloud-user')).not.toBeNull());
    // Beri kesempatan effect/promise lain berjalan sebelum memastikan tidak ada yang dimuat.
    await new Promise((r) => setTimeout(r, 20));
    expect([...document.querySelectorAll('.conn-section h2')].map((h) => h.textContent)).not.toContain('Install in an agent');
    expect(document.querySelector('.conn-installs')).toBeNull();
    expect(connectionCalls()).toEqual([]);
  });

  it('signed in → Sign out = form POST /auth/signout (navigasi gateway), tanpa request /viewer/auth/logout', async () => {
    cloudDaemon();
    cloudStatus(() => ({ signedIn: true, configured: true, host: 'api.lakar.dev', user: CLOUD_USER }));
    const { user } = renderUi(<Connections />);
    await waitFor(() => expect(cloudCard().querySelector('.cloud-user')).not.toBeNull());
    await waitFor(() => expect(statusCalls()).toHaveLength(1));
    await waitFor(() => expect(cloudCard().querySelector('form.cloud-signout')).not.toBeNull());
    expect(cloudCard().querySelector('.cloud-user-title')!.textContent).toBe('Adi Nugraha');
    const form = cloudCard().querySelector<HTMLFormElement>('form.cloud-signout')!;
    expect(form.getAttribute('method')).toBe('post');
    expect(form.getAttribute('action')).toBe('/auth/signout');
    const submit = cloudButtons().find((b) => b.textContent === 'Sign out')!;
    expect(submit.type).toBe('submit');
    // jsdom tidak bernavigasi: tahan submit dan pastikan form yang benar yang dikirim.
    const submitted = vi.fn((e: Event) => e.preventDefault());
    form.addEventListener('submit', submitted);
    await user.click(submit);
    expect(submitted).toHaveBeenCalledTimes(1);
    await new Promise((r) => setTimeout(r, 20));
    expect(dom().daemon.find('POST', '/viewer/auth/logout')).toEqual([]);
  });

  it('desktop signed in → Sign out lokal (tombol biasa), tanpa form gateway', async () => {
    daemon();
    cloudStatus(() => ({ signedIn: true, configured: true, host: 'cloud.example', user: CLOUD_USER }));
    renderUi(<Connections />);
    await waitFor(() => expect(cloudButtons().map((b) => b.textContent)).toContain('Sign out'));
    expect(cloudCard().querySelector('form')).toBeNull();
    expect(cloudButtons().find((b) => b.textContent === 'Sign out')!.type).toBe('button');
  });

  it('signed out → catatan web app, tanpa tombol provider dan form email', async () => {
    cloudDaemon();
    cloudStatus(() => ({ signedIn: false, configured: true, host: 'api.lakar.dev', providers: ['google', 'github', 'email'] }));
    renderUi(<Connections />);
    await waitFor(() => expect(cloudCard().querySelector('.cloud-workspace-note')).not.toBeNull());
    expect(cloudCard().querySelector('.cloud-workspace-note')!.textContent).toContain('signed in with on the web');
    expect(cloudCard().querySelector('.cloud-providers')).toBeNull();
    expect(cloudCard().querySelector('.cloud-email')).toBeNull();
    expect(cloudButtons()).toEqual([]);
    const signIn = cloudCard().querySelector<HTMLAnchorElement>('a.btn')!;
    expect(signIn.textContent).toBe('Sign in');
    expect(signIn.getAttribute('href')).toBe('/auth/signin');
  });

  it('Connected agents kosong → copy tanpa rujukan install', async () => {
    cloudDaemon();
    renderUi(<Connections />);
    stream.hello();
    await waitFor(() => expect(document.querySelector('.conn-agent.empty .conn-agent-sub')!.textContent).toBe('Connect an AI agent to this workspace to see it here.'));
  });

  it('Connected agents: client dikenal → mark merek (svg[data-harness]); tidak dikenal → ikon terminal', async () => {
    cloudDaemon();
    renderUi(<Connections />);
    const at = new Date().toISOString();
    stream.hello({
      sessions: [
        { id: 's-claude', client: 'claude-code', createdAt: at, lastAt: at, executes: 1 },
        { id: 's-desktop', client: 'claude-ai', createdAt: at, lastAt: at, executes: 0 },
        { id: 's-codex', client: 'codex-mcp-client', createdAt: at, lastAt: at, executes: 0 },
        { id: 's-other', client: 'lakar-mcp', createdAt: at, lastAt: at, executes: 0 },
      ],
    });
    await waitFor(() => expect(document.querySelectorAll('.conn-agent:not(.empty)')).toHaveLength(4));
    const tile = (label: string) =>
      [...document.querySelectorAll<HTMLElement>('.conn-agent')].find((r) => r.querySelector('.conn-agent-title strong')!.textContent === label)!.querySelector('.conn-agent-icon')!;
    expect(tile('Claude Code').querySelector('svg')!.getAttribute('data-harness')).toBe('claude-code');
    expect(tile('Claude').querySelector('svg')!.getAttribute('data-harness')).toBe('claude');
    expect(tile('Codex').querySelector('svg')!.getAttribute('data-harness')).toBe('codex');
    const unknown = tile('MCP agent').querySelector('svg')!;
    expect(unknown.hasAttribute('data-harness')).toBe(false);
    expect(unknown.getAttribute('aria-hidden')).toBe('true');
  });

  it('desktop juga: Connected agents memakai mark merek (Claude Code)', async () => {
    daemon();
    renderUi(<Connections />);
    const at = new Date().toISOString();
    stream.hello({ sessions: [{ id: 's-claude', client: 'claude-code', createdAt: at, lastAt: at, executes: 1 }] });
    await waitFor(() => expect(document.querySelector('.conn-agent-icon svg[data-harness="claude-code"]')).not.toBeNull());
  });

  it('/status gagal → dianggap bukan cloud: Install in an agent tetap dimuat', async () => {
    const d = daemon();
    d.on('GET', '/status', () => {
      throw fail('INTERNAL', 500, 'boom');
    });
    renderUi(<Connections />);
    await loaded();
    expect(dom().daemon.find('GET', '/viewer/connections')).toHaveLength(1);
  });
});

// ---- Connect to AI + Personal access tokens (AD-C8, spec-connect-to-ai): hanya di workspace cloud. ----

const MCP_URL = 'https://mcp.example.test/mcp';

/** Daemon workspace cloud dengan `mcpUrl` tertentu (`null` = field tidak ada). */
function connectDaemon(mcpUrl: string | null = MCP_URL) {
  const d = daemon();
  d.on('GET', '/status', () => ({ version: '0.0.0-test', host: '0.0.0.0', port: 7466, dataDir: '/data', cloud: true, ...(mcpUrl !== null ? { mcpUrl } : {}) }));
  return d;
}

const TOKENS = [
  { id: 'tok-1', name: 'CI agent', createdAt: '2026-12-01T00:00:00.000Z', expiresAt: '2027-03-01T00:00:00.000Z', lastUsedAt: '2026-12-20T00:00:00.000Z' },
  { id: 'tok-2', name: 'Laptop', createdAt: '2026-12-10T00:00:00.000Z', expiresAt: '2027-12-10T00:00:00.000Z' },
];

const connectSection = () => document.querySelector<HTMLElement>('.connect-ai');
const clientRow = (id: string) => document.querySelector<HTMLElement>(`.connect-client[data-client="${id}"]`)!;
const commandsIn = (el: Element) => [...el.querySelectorAll('.connect-cmd code')].map((c) => c.textContent);
const linkIn = (el: Element) => el.querySelector<HTMLAnchorElement>('a.btn')!;
const patSection = () => document.querySelector<HTMLElement>('.pat');
const tokenCalls = () => dom().daemon.find('GET', '/gateway/tokens');
const sectionTitles = () => [...document.querySelectorAll('.conn-section h2')].map((h) => h.textContent);

describe('Connect to AI', () => {
  it('desktop (/status tanpa cloud) → tanpa Connect to AI/PAT dan tanpa request /gateway/tokens', async () => {
    daemon();
    renderUi(<Connections />);
    await loaded();
    await new Promise((r) => setTimeout(r, 20));
    expect(sectionTitles()).not.toContain('Connect to AI');
    expect(sectionTitles()).not.toContain('Personal access tokens');
    expect(dom().daemon.requests.filter((r) => r.path.startsWith('/gateway/'))).toEqual([]);
  });

  it('cloud + mcpUrl → lima klien; perintah memuat URL; link Claude/VS Code/Grok Build ter-decode kembali', async () => {
    connectDaemon();
    renderUi(<Connections />);
    await waitFor(() => expect(connectSection()).not.toBeNull());
    expect(statusCalls()).toHaveLength(1);
    expect([...document.querySelectorAll('.connect-client')].map((r) => r.getAttribute('data-client'))).toEqual(['claude', 'vscode', 'grok-build', 'claude-code', 'codex']);
    expect(connectSection()!.querySelectorAll('.conn-install-icon')).toHaveLength(5);

    // URL bukan produksi: perintah plugin (URL produksi tetap) tidak ditawarkan.
    expect(commandsIn(clientRow('claude-code'))).toEqual([`claude mcp add --transport http lakar ${MCP_URL}`]);
    expect(clientRow('claude-code').querySelector('.connect-or')).toBeNull();
    expect(commandsIn(clientRow('codex'))).toEqual([`codex mcp add lakar --url ${MCP_URL}`, 'codex mcp login lakar']);
    expect(commandsIn(connectSection()!.querySelector('.connect-url')!)).toEqual([MCP_URL]);

    const claude = linkIn(clientRow('claude'));
    expect(new URL(claude.href).searchParams.get('connectorUrl')).toBe(MCP_URL);
    expect(new URL(claude.href).searchParams.get('connectorName')).toBe('Lakar');

    const vscode = new URL(linkIn(clientRow('vscode')).href).searchParams.get('url')!;
    expect(JSON.parse(decodeURIComponent(vscode.replace(/^vscode:mcp\/install\?/, '')))).toEqual({ name: 'lakar', type: 'http', url: MCP_URL });

    const grok = new URL(linkIn(clientRow('grok-build')).href);
    expect(grok.searchParams.get('name')).toBe('lakar');
    expect(JSON.parse(atob(grok.searchParams.get('config')!))).toEqual({ url: MCP_URL });

    for (const a of connectSection()!.querySelectorAll('a')) {
      expect(a.getAttribute('target')).toBe('_blank');
      expect(a.getAttribute('rel')).toBe('noopener noreferrer');
    }
    // Pengganti "Install in an agent": bagian install lokal tetap tidak ada.
    expect(sectionTitles()).not.toContain('Install in an agent');
  });

  it('mcpUrl produksi → perintah plugin Claude Code ikut ditawarkan', async () => {
    connectDaemon('https://mcp.lakar.dev/mcp');
    renderUi(<Connections />);
    await waitFor(() => expect(connectSection()).not.toBeNull());
    expect(commandsIn(clientRow('claude-code'))).toEqual([
      'claude mcp add --transport http lakar https://mcp.lakar.dev/mcp',
      'claude plugin marketplace add fatmuh/lakar',
      'claude plugin install lakar@lakar',
    ]);
    expect(clientRow('claude-code').querySelector('.connect-or')).not.toBeNull();
  });

  it('cloud tanpa mcpUrl → catatan "no public MCP URL", tanpa link/perintah', async () => {
    connectDaemon(null);
    renderUi(<Connections />);
    await waitFor(() => expect(connectSection()).not.toBeNull());
    expect(connectSection()!.textContent).toContain('no public MCP URL');
    expect(connectSection()!.querySelectorAll('a, .connect-cmd')).toHaveLength(0);
  });

  it('Copy → clipboard berisi perintah persis dan tombol menjadi "Copied"', async () => {
    connectDaemon();
    const { user } = renderUi(<Connections />);
    await waitFor(() => expect(connectSection()).not.toBeNull());
    const cmd = clientRow('claude-code').querySelector('.connect-cmd')!;
    await user.click(cmd.querySelector('button')!);
    expect(await navigator.clipboard.readText()).toBe(`claude mcp add --transport http lakar ${MCP_URL}`);
    await waitFor(() => expect(cmd.querySelector('button')!.textContent).toBe('Copied'));
    const codexLogin = [...clientRow('codex').querySelectorAll('.connect-cmd')][1]!;
    await user.click(codexLogin.querySelector('button')!);
    expect(await navigator.clipboard.readText()).toBe('codex mcp login lakar');
  });
});

describe('Personal access tokens', () => {
  it('gateway tidak ada (404) → bagian tidak dirender, satu GET saja', async () => {
    connectDaemon();
    renderUi(<Connections />);
    await waitFor(() => expect(connectSection()).not.toBeNull());
    await waitFor(() => expect(tokenCalls()).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 20));
    expect(patSection()).toBeNull();
    expect(tokenCalls()).toHaveLength(1);
  });

  it('daftar token: nama, created/expires, last used atau "Never used", tombol Revoke', async () => {
    connectDaemon().on('GET', '/gateway/tokens', () => ({ tokens: TOKENS }));
    renderUi(<Connections />);
    await waitFor(() => expect(patSection()).not.toBeNull());
    const rows = [...patSection()!.querySelectorAll('.pat-row')];
    expect(rows.map((r) => r.querySelector('strong')!.textContent)).toEqual(['CI agent', 'Laptop']);
    expect(rows[0]!.querySelector('.pat-meta')!.textContent).toMatch(/^Created .+ · Expires .+ · Last used .+$/);
    expect(rows[1]!.querySelector('.pat-meta')!.textContent).toMatch(/· Never used$/);
    expect(rows.map((r) => r.querySelector('button')!.textContent)).toEqual(['Revoke', 'Revoke']);
  });

  it('buat token: nama kosong menonaktifkan Create; POST {name, expiresInDays}; token tampil sekali + Copy; daftar dimuat ulang', async () => {
    const created = { id: 'tok-3', token: 'lkr_pat_secret_value', expiresAt: '2027-01-30T00:00:00.000Z' };
    let list = [TOKENS[0]!];
    const d = connectDaemon();
    d.on('GET', '/gateway/tokens', () => ({ tokens: list }));
    d.on('POST', '/gateway/tokens', () => {
      list = [...list, { id: 'tok-3', name: 'Build bot', createdAt: '2026-12-31T00:00:00.000Z', expiresAt: created.expiresAt }];
      return created;
    });
    const { user } = renderUi(<Connections />);
    await waitFor(() => expect(patSection()).not.toBeNull());
    const createBtn = () => [...patSection()!.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'Create token')!;
    const nameInput = patSection()!.querySelector<HTMLInputElement>('input[aria-label="Token name"]')!;
    expect(createBtn().disabled).toBe(true);
    await user.type(nameInput, '   ');
    expect(createBtn().disabled).toBe(true);
    await user.clear(nameInput);
    await user.type(nameInput, ' Build bot ');
    expect(createBtn().disabled).toBe(false);
    const expiry = patSection()!.querySelector<HTMLElement>('[role="combobox"][aria-label="Expires in"]')!;
    expect(selectValue(expiry)).toBe('90');
    pickOption(expiry, '30');
    await user.click(createBtn());

    await waitFor(() => expect(patSection()!.querySelector('.pat-created')).not.toBeNull());
    expect(dom().daemon.find('POST', '/gateway/tokens').map((r) => r.body)).toEqual([{ name: 'Build bot', expiresInDays: 30 }]);
    expect(patSection()!.querySelector('.pat-created code')!.textContent).toBe(created.token);
    await user.click(patSection()!.querySelector('.pat-created .connect-cmd button')!);
    expect(await navigator.clipboard.readText()).toBe(created.token);
    await waitFor(() => expect(patSection()!.querySelectorAll('.pat-row')).toHaveLength(2));
    expect(tokenCalls()).toHaveLength(2);
    expect(nameInput.value).toBe('');

    await user.click([...patSection()!.querySelectorAll('button')].find((b) => b.textContent === 'Done')!);
    expect(patSection()!.querySelector('.pat-created')).toBeNull();
    expect(patSection()!.textContent).not.toContain(created.token);
  });

  it('buat token gagal → alert errorText, tanpa token', async () => {
    const d = connectDaemon();
    d.on('GET', '/gateway/tokens', () => ({ tokens: [] }));
    d.on('POST', '/gateway/tokens', () => {
      throw fail('INVALID_INPUT', 400, 'name is too long');
    });
    const { user } = renderUi(<Connections />);
    await waitFor(() => expect(patSection()).not.toBeNull());
    expect(patSection()!.textContent).toContain('No tokens yet.');
    await user.type(patSection()!.querySelector('input[aria-label="Token name"]')!, 'x{Enter}');
    await waitFor(() => expect(patSection()!.querySelector('[role="alert"]')!.textContent).toContain('name is too long'));
    expect(patSection()!.querySelector('.pat-created')).toBeNull();
  });

  it('Revoke → DELETE /gateway/tokens/:id dan baris hilang; gagal → alert, baris tetap', async () => {
    const d = connectDaemon();
    d.on('GET', '/gateway/tokens', () => ({ tokens: TOKENS }));
    d.on('DELETE', /^\/gateway\/tokens\/([^/]+)$/, (_req, m) => {
      if (m[1] === 'tok-2') throw fail('INTERNAL', 500, 'revoke failed');
      return {};
    });
    const { user } = renderUi(<Connections />);
    await waitFor(() => expect(patSection()).not.toBeNull());
    await user.click(patSection()!.querySelector('button[aria-label="Revoke CI agent"]')!);
    await waitFor(() => expect(patSection()!.querySelector('[data-token="tok-1"]')).toBeNull());
    expect(dom().daemon.find('DELETE', /^\/gateway\/tokens\//).map((r) => r.path)).toEqual(['/gateway/tokens/tok-1']);

    await user.click(patSection()!.querySelector('button[aria-label="Revoke Laptop"]')!);
    await waitFor(() => expect(patSection()!.querySelector('[role="alert"]')!.textContent).toContain('revoke failed'));
    expect(patSection()!.querySelector('[data-token="tok-2"]')).not.toBeNull();
  });
});
