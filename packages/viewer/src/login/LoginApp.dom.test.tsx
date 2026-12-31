// Bundle login web (AD-C10): tiap view bootstrap v1 dirender dengan shell gate yang sama — login/otp lewat
// `SignInFlow` varian web (navigasi tab yang sama, tanpa pop-up/waiting, copy cloud), consent sebagai form POST
// `/oauth/decision`, callback sebagai form POST `/oauth/login/session` yang di-submit sekali, error view.
import { screen, waitFor } from '@testing-library/react';
import { StrictMode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { GATE_ERRORS } from '../cloudAuth';
import { dom, fail, renderUi } from '../test/dom';
import type { LoginBootstrap } from './bootstrap';
import { LoginApp, takeHashToken } from './LoginApp';
import { createWebSignInBackend } from './webBackend';

const GOOGLE = 'https://api.lakar.dev/api/auth/google?return_to=%2Foauth%2Fui%2Fcallback';
const LOGIN: LoginBootstrap = { v: 1, view: 'login', rid: 'r1', csrf: 'c1', clientName: 'Lakar', firstParty: true, providers: ['google', 'email'], oauthStart: { google: GOOGLE } };

function renderLogin(bootstrap: Partial<LoginBootstrap> = {}) {
  const b = { ...LOGIN, ...bootstrap } as LoginBootstrap;
  const navigate = vi.fn();
  const backend = createWebSignInBackend({ rid: b.rid ?? '', csrf: b.csrf ?? '', ...(b.oauthStart ? { oauthStart: b.oauthStart } : {}), fetch: dom().daemon.fetch, navigate });
  const ui = renderUi(<LoginApp bootstrap={b} backend={backend} />);
  return { ...ui, navigate };
}

const title = () => document.querySelector('#onboarding-title')?.textContent;
const otpError = (code: string, status: number, extra: Record<string, unknown> = {}) =>
  new Response(JSON.stringify({ ok: false, error: { code, message: code, hint: '', ...extra } }), { status, headers: { 'content-type': 'application/json' } });

const sendCode = async (user: ReturnType<typeof renderLogin>['user'], email = 'ana@studio.id') => {
  await user.type(screen.getByPlaceholderText('you@example.com'), email);
  await user.click(screen.getByRole('button', { name: 'Send code' }));
};

describe('LoginApp — login', () => {
  it('shell dua panel di dalam .app, Google + form email, copy cloud (tanpa "Your files stay on this device")', () => {
    renderLogin();
    expect(document.querySelector('.app > main.onboarding .onboarding-panel .onboarding-column .onboarding-brand')).not.toBeNull();
    expect(document.querySelector('.onboarding-pane .onboarding-vignette')).not.toBeNull();
    expect(title()).toBe('Welcome to Lakar');
    expect(document.body.textContent).toContain('The design canvas your coding agents drive. Sign in to continue.');
    expect(screen.getByRole('button', { name: 'Continue with Google' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Continue with GitHub' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send code' })).toBeInTheDocument();
    const items = screen.getAllByRole('listitem').map((li) => li.textContent);
    expect(items).toEqual(['Agents connect over MCP — nothing to install.', 'Your files live in your Lakar workspace, in any browser.', 'Share designs by link — viewers never need an account.']);
    expect(document.body.textContent).not.toContain('Your files stay on this device');
  });

  it('klien pihak ketiga → tagline "Sign in to connect {clientName}…"', () => {
    renderLogin({ clientName: 'Claude', firstParty: false });
    expect(document.body.textContent).toContain('Sign in to connect Claude to your Lakar account.');
  });

  it('provider OAuth tanpa oauthStart tidak dirender; providers hilang → semua yang punya URL', () => {
    renderLogin({ providers: undefined, oauthStart: { github: 'https://api.lakar.dev/api/auth/github' } });
    expect(screen.queryByRole('button', { name: 'Continue with Google' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Continue with GitHub' })).toBeInTheDocument();
    expect(screen.getByPlaceholderText('you@example.com')).toBeInTheDocument();
  });

  it('Continue with Google → navigate(oauthStart.google) di tab yang sama, tanpa window.open/layar waiting', async () => {
    const open = vi.spyOn(window, 'open');
    const { user, navigate } = renderLogin();
    await user.click(screen.getByRole('button', { name: 'Continue with Google' }));
    expect(navigate).toHaveBeenCalledWith(GOOGLE);
    expect(open).not.toHaveBeenCalled();
    expect(title()).toBe('Welcome to Lakar');
    // Tombol tetap "Opening…" (semua metode nonaktif) sampai halaman berpindah.
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Opening…' }).disabled).toBe(true);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Send code' }).disabled).toBe(true);
  });

  it('Send code → POST /oauth/login/email JSON → layar kode; berpindah ke link tidak mengirim ulang', async () => {
    dom().daemon.on('POST', '/oauth/login/email', () => ({ sent: true }));
    const { user } = renderLogin();
    await sendCode(user);
    await waitFor(() => expect(title()).toBe('Enter your code'));
    const [req] = dom().daemon.find('POST', '/oauth/login/email');
    expect(req!.body).toEqual({ rid: 'r1', csrf: 'c1', email: 'ana@studio.id', method: 'otp' });
    expect(req!.headers['content-type']).toBe('application/json');
    expect(document.body.textContent).toContain('Either one signs you in — using one retires the other.');
    await user.click(screen.getByRole('button', { name: 'Use the link instead' }));
    expect(title()).toBe('Check your email');
    expect(document.body.textContent).toContain('Open it on this device to finish signing in. The link expires in 15 minutes.');
    expect(dom().daemon.find('POST', '/oauth/login/email')).toHaveLength(1);
  });

  it('Email me a link instead → method link → layar link', async () => {
    dom().daemon.on('POST', '/oauth/login/email', () => ({ sent: true }));
    const { user } = renderLogin();
    await user.type(screen.getByPlaceholderText('you@example.com'), 'ana@studio.id');
    await user.click(screen.getByRole('button', { name: 'Email me a link instead' }));
    await waitFor(() => expect(title()).toBe('Check your email'));
    expect(dom().daemon.find('POST', '/oauth/login/email')[0]!.body).toMatchObject({ method: 'link' });
  });

  it('400 SCHEMA_INVALID email / 429 RATE_LIMITED / jaringan putus → copy gate', async () => {
    dom().daemon.on('POST', '/oauth/login/email', () => {
      throw fail('SCHEMA_INVALID', 400, 'email must be a valid address');
    });
    const { user } = renderLogin();
    await sendCode(user);
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(GATE_ERRORS.email));

    dom().daemon.on('POST', '/oauth/login/email', () => {
      throw fail('RATE_LIMITED', 429, 'too many');
    });
    await user.click(screen.getByRole('button', { name: 'Send code' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(GATE_ERRORS.ratelimit));

    dom().daemon.on('POST', '/oauth/login/email', () => Promise.reject(new TypeError('Failed to fetch')));
    await user.click(screen.getByRole('button', { name: 'Send code' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(GATE_ERRORS.network));
  });

  it('403 FORBIDDEN / 410 REQUEST_EXPIRED di form email → "This sign-in request is no longer valid…"', async () => {
    for (const [code, status] of [
      ['FORBIDDEN', 403],
      ['REQUEST_EXPIRED', 410],
    ] as const) {
      dom().daemon.on('POST', '/oauth/login/email', () => {
        throw fail(code, status);
      });
      const { user, unmount } = renderLogin();
      await sendCode(user);
      await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('This sign-in request is no longer valid. Go back to the app and start again.'));
      unmount();
    }
  });

  it('banner bootstrap `error` tampil di baris hint form email (role alert), email di-prefill', () => {
    renderLogin({ error: 'That sign-in link expired. Send a new one.', email: 'ana@studio.id' });
    expect(screen.getByRole('alert').textContent).toBe('That sign-in link expired. Send a new one.');
    expect(screen.getByPlaceholderText<HTMLInputElement>('you@example.com').value).toBe('ana@studio.id');
  });
});

describe('LoginApp — OTP', () => {
  it('kode benar → POST /oauth/login/otp → navigate(redirect); input tetap nonaktif + "Signing you in…"', async () => {
    dom().daemon.on('POST', '/oauth/login/email', () => ({ sent: true }));
    dom().daemon.on('POST', '/oauth/login/otp', () => ({ redirect: '/oauth/resume?rid=r1' }));
    const { user, navigate } = renderLogin();
    await sendCode(user);
    await waitFor(() => expect(title()).toBe('Enter your code'));
    await user.type(screen.getByLabelText('Sign-in code'), '482913');
    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/oauth/resume?rid=r1'));
    expect(dom().daemon.find('POST', '/oauth/login/otp')[0]!.body).toEqual({ rid: 'r1', csrf: 'c1', email: 'ana@studio.id', code: '482913' });
    expect(screen.getByLabelText<HTMLInputElement>('Sign-in code').disabled).toBe(true);
    expect(document.body.textContent).toContain('Signing you in…');
    expect(title()).toBe('Enter your code');
    expect(document.body.textContent).not.toContain('You’re signed in');
  });

  it('redirect bukan path same-origin → error generik, tanpa navigasi', async () => {
    dom().daemon.on('POST', '/oauth/login/otp', () => ({ redirect: 'https://evil.dev/' }));
    const { user, navigate } = renderLogin({ view: 'otp', email: 'ana@studio.id' });
    await user.type(screen.getByLabelText('Sign-in code'), '482913');
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('That code couldn’t be verified. Try again.'));
    expect(navigate).not.toHaveBeenCalled();
  });

  it('OTP_INVALID membawa tries left; OTP_EXPIRED / OTP_LOCKED terminal dengan "Email me a new code"', async () => {
    dom().daemon.on('POST', '/oauth/login/otp', () => otpError('OTP_INVALID', 401, { triesLeft: 2 }));
    const { user } = renderLogin({ view: 'otp', email: 'ana@studio.id' });
    await user.type(screen.getByLabelText('Sign-in code'), '000000');
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('That code didn’t work. Check the email and try again — 2 tries left'));

    dom().daemon.on('POST', '/oauth/login/otp', () => otpError('OTP_LOCKED', 401));
    await user.clear(screen.getByLabelText('Sign-in code'));
    await user.type(screen.getByLabelText('Sign-in code'), '111111');
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Too many wrong tries'));
    expect(screen.getByRole('button', { name: 'Email me a new code' })).toBeInTheDocument();
  });

  it('403/410 saat verify → copy request-invalid, terminal tanpa "Email me a new code"', async () => {
    dom().daemon.on('POST', '/oauth/login/otp', () => otpError('REQUEST_EXPIRED', 410));
    const { user } = renderLogin({ view: 'otp', email: 'ana@studio.id' });
    await user.type(screen.getByLabelText('Sign-in code'), '482913');
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('This sign-in request is no longer valid. Go back to the app and start again.'));
    expect(screen.getByLabelText<HTMLInputElement>('Sign-in code').disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'Email me a new code' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Resend code' })).not.toBeInTheDocument();
  });

  it('bootstrap view otp + email → langsung layar kode untuk email itu; banner `error` = hint danger', () => {
    renderLogin({ view: 'otp', email: 'ana@studio.id', error: 'Enter the code we just sent.' });
    expect(title()).toBe('Enter your code');
    expect(document.querySelector('.onboarding-address')?.textContent).toBe('ana@studio.id');
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toBe('Enter the code we just sent.');
    expect(alert.className).toBe('onboarding-hint danger');
    // Waktu kirim tak diketahui → tanpa hitung mundur palsu.
    expect(document.body.textContent).not.toContain('Code expired');
    expect(screen.getByRole('button', { name: 'Resend code' })).toBeInTheDocument();
  });

  it('kirim ulang gagal (410 REQUEST_EXPIRED) di layar kode → issue terminal request-invalid', async () => {
    const msg = 'This sign-in request is no longer valid. Go back to the app and start again.';
    dom().daemon.on('POST', '/oauth/login/email', () => {
      throw fail('REQUEST_EXPIRED', 410);
    });
    const { user } = renderLogin({ view: 'otp', email: 'ana@studio.id' });
    await user.click(screen.getByRole('button', { name: 'Resend code' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(msg));
    expect(dom().daemon.find('POST', '/oauth/login/email')[0]!.body).toEqual({ rid: 'r1', csrf: 'c1', email: 'ana@studio.id', method: 'otp' });
    expect(screen.getByLabelText<HTMLInputElement>('Sign-in code').disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'Email me a new code' })).not.toBeInTheDocument();
  });

  it('kode expired lalu "Email me a new code" dijawab 410 → copy request-invalid menggantikan pesan expired', async () => {
    const msg = 'This sign-in request is no longer valid. Go back to the app and start again.';
    dom().daemon.on('POST', '/oauth/login/otp', () => otpError('OTP_EXPIRED', 401));
    dom().daemon.on('POST', '/oauth/login/email', () => {
      throw fail('REQUEST_EXPIRED', 410);
    });
    const { user } = renderLogin({ view: 'otp', email: 'ana@studio.id' });
    await user.type(screen.getByLabelText('Sign-in code'), '482913');
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('That code expired'));
    await user.click(screen.getByRole('button', { name: 'Email me a new code' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(msg));
    expect(screen.queryByRole('button', { name: 'Email me a new code' })).not.toBeInTheDocument();
  });

  it('kirim ulang gagal (410) di layar link → copy request-invalid terlihat', async () => {
    const msg = 'This sign-in request is no longer valid. Go back to the app and start again.';
    dom().daemon.on('POST', '/oauth/login/email', () => {
      throw fail('REQUEST_EXPIRED', 410);
    });
    const { user } = renderLogin({ view: 'otp', email: 'ana@studio.id' });
    await user.click(screen.getByRole('button', { name: 'Use the link instead' }));
    expect(title()).toBe('Check your email');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Resend' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(msg));
  });

  it('bootstrap view otp tanpa email → layar login', () => {
    renderLogin({ view: 'otp' });
    expect(title()).toBe('Welcome to Lakar');
  });
});

describe('LoginApp — consent', () => {
  const consentBoot = (consent: LoginBootstrap['consent']): Partial<LoginBootstrap> => ({ view: 'consent', clientName: 'Claude', firstParty: false, consent });

  it('cimd: judul, App ID, akun, host redirect, satu form POST /oauth/decision dengan Cancel sebelum Allow', () => {
    renderLogin(consentBoot({ kind: 'cimd', clientId: 'https://claude.ai/oauth/mcp-client.json', redirectHost: 'claude.ai', userEmail: 'ana@studio.id', userName: 'Ana Putri' }));
    expect(title()).toBe('Allow Claude to use your Lakar account?');
    expect(document.body.textContent).toContain('App ID: https://claude.ai/oauth/mcp-client.json');
    expect(document.body.textContent).toContain('It will be able to read and edit your Lakar files on your behalf.');
    expect(document.querySelector('.onboarding-avatar')?.textContent).toBe('AP');
    expect(document.querySelector('.onboarding-identity-name')?.textContent).toBe('Ana Putri');
    expect(document.querySelector('.onboarding-identity-email')?.textContent).toBe('ana@studio.id');
    expect(document.body.textContent).toContain('After you allow, you’ll be sent to claude.ai');
    expect(document.body.textContent).toContain('Only allow apps you trust — they act as you in your Lakar workspace.');
    expect(document.body.textContent).not.toContain('has not been verified');

    const form = document.querySelector<HTMLFormElement>('form[action="/oauth/decision"]')!;
    expect(form.getAttribute('method')).toBe('post');
    expect(form.querySelector<HTMLInputElement>('input[type=hidden][name=rid]')!.value).toBe('r1');
    expect(form.querySelector<HTMLInputElement>('input[type=hidden][name=csrf]')!.value).toBe('c1');
    const submits = [...form.querySelectorAll<HTMLButtonElement>('button[type=submit]')].map((b) => [b.textContent, b.name, b.value]);
    expect(submits).toEqual([
      ['Cancel', 'decision', 'deny'],
      ['Allow', 'decision', 'allow'],
      ['Use a different account', 'decision', 'switch'],
    ]);
    expect(document.querySelectorAll('form')).toHaveLength(1);
  });

  it('dcr: catatan belum diverifikasi, tanpa App ID', () => {
    renderLogin(consentBoot({ kind: 'dcr', clientId: 'dcr_123', redirectHost: 'grok.com', userEmail: 'ana@studio.id' }));
    expect(document.body.textContent).toContain('This app registered itself and has not been verified by Lakar.');
    expect(document.body.textContent).not.toContain('App ID');
    expect(document.querySelector('.onboarding-identity-name')?.textContent).toBe('ana@studio.id');
  });
});

describe('LoginApp — error & callback', () => {
  it('error view: judul, detail, tombol link opsional', () => {
    renderUi(<LoginApp bootstrap={{ v: 1, view: 'error', errorPage: { title: 'Sign-in failed', detail: 'Try again.', action: { label: 'Back to Lakar', href: 'https://app.lakar.dev/' } } }} />);
    expect(title()).toBe('Sign-in failed');
    expect(document.body.textContent).toContain('Try again.');
    expect(screen.getByRole('link', { name: 'Back to Lakar' })).toHaveAttribute('href', 'https://app.lakar.dev/');
  });

  it('bootstrap rusak (login tanpa rid/csrf, consent tanpa consent) → "This page didn’t load"', () => {
    const { unmount } = renderUi(<LoginApp bootstrap={{ v: 1, view: 'login' }} />);
    expect(title()).toBe('This page didn’t load');
    expect(document.body.textContent).toContain('Go back to the app and start again.');
    unmount();
    renderUi(<LoginApp bootstrap={{ v: 1, view: 'consent', rid: 'r1', csrf: 'c1' }} />);
    expect(title()).toBe('This page didn’t load');
  });

  it('error view tanpa aksi → tanpa tombol', () => {
    renderUi(<LoginApp bootstrap={{ v: 1, view: 'error', errorPage: { title: 'T', detail: 'D' } }} />);
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  it('callback: form tersembunyi POST /oauth/login/session di-submit sekali (StrictMode)', () => {
    const submit = vi.spyOn(HTMLFormElement.prototype, 'submit').mockImplementation(() => {});
    renderUi(
      <StrictMode>
        <LoginApp bootstrap={{ ...LOGIN, view: 'callback' }} callbackToken="abc" />
      </StrictMode>,
    );
    expect(title()).toBe('Finishing sign-in…');
    expect(submit).toHaveBeenCalledTimes(1);
    const form = submit.mock.contexts[0] as HTMLFormElement;
    expect(form.getAttribute('action')).toBe('/oauth/login/session');
    expect(form.getAttribute('method')).toBe('post');
    expect(Object.fromEntries(new FormData(form))).toEqual({ rid: 'r1', csrf: 'c1', token: 'abc' });
  });

  it('callback tanpa token → error "Sign-in didn’t finish", tanpa submit', () => {
    const submit = vi.spyOn(HTMLFormElement.prototype, 'submit').mockImplementation(() => {});
    renderUi(<LoginApp bootstrap={{ ...LOGIN, view: 'callback' }} />);
    expect(title()).toBe('Sign-in didn’t finish');
    expect(submit).not.toHaveBeenCalled();
  });

  it('takeHashToken: baca #token= lalu hapus hash (history.replaceState)', () => {
    history.replaceState(null, '', '/oauth/ui/callback?rid=r1#token=abc&x=1');
    expect(takeHashToken(window)).toBe('abc');
    expect(location.hash).toBe('');
    expect(location.pathname + location.search).toBe('/oauth/ui/callback?rid=r1');
    history.replaceState(null, '', '/oauth/ui/callback#nothing=1');
    expect(takeHashToken(window)).toBeUndefined();
    expect(location.hash).toBe('');
    history.replaceState(null, '', '/oauth/ui/callback');
    expect(takeHashToken(window)).toBeUndefined();
  });
});
