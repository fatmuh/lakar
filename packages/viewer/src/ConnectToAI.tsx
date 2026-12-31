// Settings → Connections di workspace cloud (AD-C8, spec-connect-to-ai): "Connect to AI" menggantikan
// "Install in an agent" — link install satu klik (Claude, VS Code, Grok Build) dan perintah CLI (Claude Code + plugin,
// Codex) untuk URL MCP remote dari `/status` `mcpUrl`. "Personal access tokens" bicara ke gateway
// `/gateway/tokens` (AD-C5) dan tidak dirender bila route itu tidak ada atau gagal. Token mentah hanya hidup di
// state komponen sampai "Done"; tidak disimpan persisten dan tidak di-log.
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { api, errorText, type GatewayToken } from './api';
import { useRetry } from './hooks';
import { Command, HarnessLogoTile, InstallLink } from './ConnectClients';
import { CopyButton } from './copy';
import { connectClients, type ConnectClient } from './connectLinks';
import { Icon } from './icons';
import { Select } from './Select';

/** Baris klien: tile logo, nama + keterangan, aksi (link) di kanan, perintah di bawah. */
function ClientRow({ id, logo, title, sub, action, children }: { id: string; logo: string; title: string; sub: ReactNode; action?: ReactNode; children?: ReactNode }) {
  return (
    <div className="conn-install connect-client" data-client={id}>
      <HarnessLogoTile id={logo} />
      <span className="conn-install-info">
        <span className="conn-install-title">
          <strong>{title}</strong>
        </span>
        <span className="conn-install-sub">{sub}</span>
        {children && <span className="connect-cmds">{children}</span>}
      </span>
      {action && <span className="conn-install-actions">{action}</span>}
    </div>
  );
}

/** Perintah klien (+ blok plugin bila ada); `undefined` bila klien tidak punya perintah. */
function clientCommands(c: ConnectClient): ReactNode {
  if (c.commands.length === 0 && !c.more) return undefined;
  return (
    <>
      {c.commands.map((cmd) => (
        <Command key={cmd} text={cmd} />
      ))}
      {c.more && (
        <>
          <span className="connect-or">{c.more.lead}</span>
          {c.more.commands.map((cmd) => (
            <Command key={cmd} text={cmd} />
          ))}
        </>
      )}
    </>
  );
}

/** "Connect to AI": lima klien untuk `mcpUrl` (`connectClients()`); tanpa `mcpUrl` hanya catatan. */
export function ConnectToAI({ mcpUrl }: { mcpUrl: string | undefined }) {
  return (
    <section className="conn-section connect-ai">
      <h2>Connect to AI</h2>
      <p>Add Lakar to your AI client, then sign in with your Lakar account in the browser. Your agent designs in this workspace.</p>
      {!mcpUrl ? (
        <div className="conn-card">
          <p className="conn-note connect-empty">
            <Icon name="info" size={13} />
            This workspace has no public MCP URL, so AI clients can't connect to it yet.
          </p>
        </div>
      ) : (
        <div className="conn-card connect-clients">
          <div className="connect-url">
            <span className="connect-url-label">MCP server URL</span>
            <Command text={mcpUrl} />
          </div>
          {connectClients(mcpUrl).map((c) => (
            <ClientRow key={c.id} id={c.id} logo={c.logo} title={c.title} sub={c.sub} {...(c.action ? { action: <InstallLink href={c.action.href} label={c.action.label} /> } : {})}>
              {clientCommands(c)}
            </ClientRow>
          ))}
        </div>
      )}
    </section>
  );
}

/** Masa berlaku PAT (hari); maksimum 1 tahun (AD-C5). */
const EXPIRY_OPTIONS = [
  { value: '30', label: '30 days' },
  { value: '90', label: '90 days' },
  { value: '365', label: '1 year' },
] as const;
type Expiry = (typeof EXPIRY_OPTIONS)[number]['value'];

const shortDate = (iso: string): string => {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? iso : new Date(t).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
};

/**
 * "Personal access tokens": daftar, buat (token tampil sekali), cabut. Satu `GET /gateway/tokens` per mount;
 * gagal apa pun (404 sebelum gateway ada, offline) → bagian tidak dirender sama sekali.
 */
export function PersonalTokens() {
  // undefined = belum dimuat; null = gateway tidak ada/gagal → sembunyikan.
  const [tokens, setTokens] = useState<GatewayToken[] | null | undefined>(undefined);
  const [name, setName] = useState('');
  const [expiry, setExpiry] = useState<Expiry>('90');
  const [busy, setBusy] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const [created, setCreated] = useState<{ name: string; token: string; expiresAt: string } | undefined>(undefined);

  // Muat ulang sesudah create/Retry: gagal di sini tidak menyembunyikan bagian yang sudah tampil; Retry viewer
  // memulihkan bagian yang tersembunyi karena gagal sementara saat mount.
  const reload = useCallback(
    () =>
      api.gatewayTokens().then(
        (ts) => setTokens(ts),
        () => setTokens((cur) => (cur === undefined ? null : cur)),
      ),
    [],
  );
  useEffect(() => {
    void reload();
  }, [reload]);
  useRetry(reload);

  if (!tokens) return null;

  const create = async () => {
    const n = name.trim();
    if (!n || busy !== undefined) return;
    setBusy('create');
    setError(undefined);
    try {
      const res = await api.createGatewayToken(n, Number(expiry));
      setCreated({ name: n, token: res.token, expiresAt: res.expiresAt });
      setName('');
      // Ditunggu sebelum `busy` dilepas supaya tidak tumpang tindih dengan Revoke (daftar lama menimpa yang baru).
      await reload();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(undefined);
    }
  };

  const revoke = async (t: GatewayToken) => {
    if (busy !== undefined) return;
    setBusy(t.id);
    setError(undefined);
    try {
      await api.revokeGatewayToken(t.id);
      setTokens((cur) => (cur ? cur.filter((x) => x.id !== t.id) : cur));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(undefined);
    }
  };

  return (
    <section className="conn-section pat">
      <h2>Personal access tokens</h2>
      <p>For MCP clients that can't sign in through a browser. Send the token as an Authorization: Bearer header.</p>
      <div className="conn-card">
        <form
          className="pat-form"
          onSubmit={(e) => {
            e.preventDefault();
            void create();
          }}
        >
          <input className="input" placeholder="Token name, e.g. CI agent" aria-label="Token name" maxLength={100} value={name} onChange={(e) => setName(e.target.value)} disabled={busy !== undefined} />
          <Select<Expiry> value={expiry} aria-label="Expires in" options={EXPIRY_OPTIONS} onChange={setExpiry} disabled={busy !== undefined} />
          <button type="submit" className="btn primary" disabled={busy !== undefined || name.trim() === ''}>
            {busy === 'create' ? 'Creating…' : 'Create token'}
          </button>
        </form>
        {created && (
          <div className="pat-created" role="status">
            <p className="pat-created-title">
              <Icon name="circleCheck" size={14} />
              <span>
                <strong>{created.name}</strong> is ready. Copy it now. You won't be able to see it again.
              </span>
            </p>
            <div className="connect-cmd">
              <code className="mono">{created.token}</code>
              <CopyButton text={created.token} />
            </div>
            <div className="pat-created-foot">
              <span>Expires {shortDate(created.expiresAt)}</span>
              <button type="button" className="btn small" onClick={() => setCreated(undefined)}>
                Done
              </button>
            </div>
          </div>
        )}
        {error && (
          <div className="conn-render error" role="alert">
            <Icon name="alert" size={14} />
            <span>{error}</span>
          </div>
        )}
        <div className="pat-list">
          {tokens.length === 0 ? (
            <p className="pat-empty">No tokens yet.</p>
          ) : (
            tokens.map((t) => (
              <div key={t.id} className="pat-row" data-token={t.id}>
                <span className="pat-info">
                  <strong>{t.name}</strong>
                  <span className="pat-meta">
                    Created {shortDate(t.createdAt)} · Expires {shortDate(t.expiresAt)} · {t.lastUsedAt ? `Last used ${shortDate(t.lastUsedAt)}` : 'Never used'}
                  </span>
                </span>
                <button type="button" className="btn small" disabled={busy !== undefined} aria-label={`Revoke ${t.name}`} onClick={() => void revoke(t)}>
                  {busy === t.id ? 'Revoking…' : 'Revoke'}
                </button>
              </div>
            ))
          )}
        </div>
      </div>
    </section>
  );
}
