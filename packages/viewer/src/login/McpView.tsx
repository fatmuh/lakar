// MCP page of the login bundle (amendment AD-C10 2026-12-31): `https://mcp.<domain>/` and `GET /mcp` from a browser.
// MCP URL + Copy, tabbed install instructions per client (same source as the viewer's "Connect to AI": `connectClients()`),
// a personal access token note in the Other tab, and an Open Lakar button to `appUrl`. Tabs (not a list) so six clients
// fit in the left column without scrolling. No fetch/EventSource; all links come from the `connectLinks.ts` builders.
import { useRef, useState, type KeyboardEvent, type ReactElement } from 'react';
import { Command, HarnessLogoTile, InstallLink } from '../ConnectClients';
import { connectClients, type ConnectClient } from '../connectLinks';
import { Icon } from '../icons';
import { SignInShell } from '../signin/SignInShell';
import type { LoginBootstrap } from './bootstrap';

type Tab = { id: ConnectClient['id'] | 'other'; logo: string; title: string; client?: ConnectClient };

const tabId = (id: string) => `mcp-tab-${id}`;
const panelId = (id: string) => `mcp-panel-${id}`;

/** Panel content for one client: description, install link (new tab), command + Copy. */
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

/** "Other" panel: other MCP clients + personal access token note. */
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

  // Roving tabindex: left/right arrows (wrapping), Home/End select and focus a tab (automatic activation).
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    // Alt/Meta/Ctrl + arrow = browser shortcuts (Back/Forward) — do not swallow them.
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
        {/* A panel with no focusable content (Other) gets tabIndex 0 so it has a focus point (WAI-ARIA tabs pattern). */}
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
