// Halaman MCP bundle login (amandemen AD-C10 2026-12-31): `https://mcp.<domain>/` dan `GET /mcp` dari browser.
// URL MCP + Copy, cara pasang per klien bertab (sumber sama dengan "Connect to AI" viewer: `connectClients()`),
// catatan personal access token di tab Other, tombol Open Lakar ke `appUrl`. Tab (bukan daftar) supaya enam klien
// muat di kolom kiri tanpa scroll. Tanpa fetch/EventSource; semua link dari builder `connectLinks.ts`.
import { useRef, useState, type KeyboardEvent, type ReactElement } from 'react';
import { Command, HarnessLogoTile, InstallLink } from '../ConnectClients';
import { connectClients, type ConnectClient } from '../connectLinks';
import { Icon } from '../icons';
import { SignInShell } from '../signin/SignInShell';
import type { LoginBootstrap } from './bootstrap';

type Tab = { id: ConnectClient['id'] | 'other'; logo: string; title: string; client?: ConnectClient };

const tabId = (id: string) => `mcp-tab-${id}`;
const panelId = (id: string) => `mcp-panel-${id}`;

/** Isi panel satu klien: keterangan, link install (tab baru), perintah + Copy. */
function ClientPanel({ client }: { client: ConnectClient }) {
  return (
    <>
      <p className="onboarding-hint mcp-sub">{client.sub}</p>
      {client.action && <InstallLink className="btn onboarding-btn" href={client.action.href} label={client.action.label} />}
      {client.commands.map((c) => (
        <Command key={c} text={c} />
      ))}
      {client.more && (
        <>
          <p className="onboarding-hint mcp-sub">{client.more.lead}</p>
          {client.more.commands.map((c) => (
            <Command key={c} text={c} />
          ))}
        </>
      )}
    </>
  );
}

/** Panel "Other": klien MCP lain + catatan personal access token. */
function OtherPanel() {
  return (
    <>
      <p className="onboarding-hint mcp-sub">Add the URL above as a remote MCP server in any client that supports it, then sign in from the browser.</p>
      <div className="onboarding-note mcp-note" role="note">
        <Icon name="info" size={16} className="onboarding-note-icon mcp-note-icon" />
        <p className="onboarding-note-text">
          Client can’t sign in from a browser? Create a personal access token in Lakar under Settings → Connections and send it as an Authorization: Bearer header.
        </p>
      </div>
    </>
  );
}

export function McpView({ mcp }: { mcp: NonNullable<LoginBootstrap['mcp']> }): ReactElement {
  const tabs: Tab[] = [...connectClients(mcp.url).map((c): Tab => ({ id: c.id, logo: c.logo, title: c.title, client: c })), { id: 'other', logo: 'other', title: 'Other' }];
  const [selected, setSelected] = useState<Tab['id']>('claude');
  const refs = useRef(new Map<string, HTMLButtonElement>());

  // Roving tabindex: panah kiri/kanan (berputar), Home/End memilih dan memfokus tab (aktivasi otomatis).
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    // Alt/Meta/Ctrl + panah = pintasan browser (Back/Forward) — jangan ditelan.
    if (e.altKey || e.metaKey || e.ctrlKey) return;
    const last = tabs.length - 1;
    const next = e.key === 'ArrowRight' ? (index === last ? 0 : index + 1) : e.key === 'ArrowLeft' ? (index === 0 ? last : index - 1) : e.key === 'Home' ? 0 : e.key === 'End' ? last : undefined;
    if (next === undefined) return;
    e.preventDefault();
    const id = tabs[next]!.id;
    setSelected(id);
    refs.current.get(id)?.focus();
  };

  return (
    <SignInShell className="onboarding-mcp" pane="Your agent drives the canvas; you watch it live in Lakar.">
      <div className="onboarding-heading">
        <h1 id="onboarding-title" tabIndex={-1} className="onboarding-title">
          Connect Lakar to your AI
        </h1>
        <p className="onboarding-tagline">Your agent designs in Lakar over MCP. Sign in with your Lakar account when your client asks.</p>
      </div>
      <div className="onboarding-stack">
        <div className="mcp-url">
          <span className="connect-url-label">MCP server URL</span>
          <Command text={mcp.url} />
        </div>
        <div className="mcp-tabs" role="tablist" aria-label="AI client">
          {tabs.map((t, i) => {
            const on = t.id === selected;
            return (
              <button
                key={t.id}
                ref={(el) => {
                  if (el) refs.current.set(t.id, el);
                  else refs.current.delete(t.id);
                }}
                type="button"
                role="tab"
                id={tabId(t.id)}
                className={`mcp-tab${on ? ' active' : ''}`}
                aria-selected={on}
                aria-controls={panelId(t.id)}
                tabIndex={on ? 0 : -1}
                onClick={() => setSelected(t.id)}
                onKeyDown={(e) => onKeyDown(e, i)}
              >
                <HarnessLogoTile id={t.logo} className="mcp-tab-logo" />
                <span className="mcp-tab-label">{t.title}</span>
              </button>
            );
          })}
        </div>
        {/* Panel tanpa konten yang bisa difokus (Other) diberi tabIndex 0 supaya punya titik fokus (pola tabs WAI-ARIA). */}
        {tabs.map((t) => (
          <div key={t.id} role="tabpanel" id={panelId(t.id)} aria-labelledby={tabId(t.id)} className="mcp-panel" data-client={t.id} hidden={t.id !== selected} {...(t.client ? {} : { tabIndex: 0 })}>
            {t.client ? <ClientPanel client={t.client} /> : <OtherPanel />}
          </div>
        ))}
        <a className="btn primary onboarding-btn" href={mcp.appUrl}>
          Open Lakar
        </a>
      </div>
    </SignInShell>
  );
}
