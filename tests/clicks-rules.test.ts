// Rules of plan-import-clicks that need no page: which controls are never clicked, and what a control does judging by
// where its clicks led.
import { describe, expect, it } from 'vitest';

// The extension's sources need browser types, which these tests leave out.
const at = (name: string): string => `../packages/viewer/extension/src/clicks/${name}.ts`;
type Facts = { tag: string; name: string } & Record<string, unknown>;
const { judge, kindOf, endsThings, withoutSecrets, hintWords } = (await import(at('safety'))) as {
  judge(f: Facts): { ok: boolean; reason?: string; link?: true };
  kindOf(f: Facts): string;
  endsThings(names: readonly string[], address: string): boolean;
  withoutSecrets(address: string): string | undefined;
  hintWords(s: string): string;
};
const { actOf, comesRound, unique, everyMs } = (await import(at('model'))) as {
  actOf(moves: ReadonlyMap<number, number>, states: number): unknown;
  comesRound(moves: ReadonlyMap<number, number>, states: number): boolean;
  unique(names: readonly string[], max?: number): string[];
  everyMs(at: readonly number[]): number | undefined;
};
const button = (name: string, more: object = {}): Facts => ({ tag: 'button', name, ...more });
const ok = (f: Facts) => judge(f).ok;
const moves = (...to: number[]) => new Map(to.map((t, from) => [from, t]));

describe('which controls may be clicked', () => {
  it.each([
    'Buy now', 'Add to cart', 'Pay', 'Checkout', 'Place order', 'Sign in', 'Log out', 'Register', 'Delete account', 'Remove', 'Unsubscribe', 'Subscribe', 'Send', 'Post', 'Download', 'Share', 'Follow', 'Like', 'Accept all', 'Reject',
    'Beli sekarang', 'Masuk', 'Hapus', 'Comprar', 'Iniciar sesión', 'Eliminar', 'Acheter', 'Se connecter', 'Supprimer', 'Kaufen', 'In den Warenkorb', 'Anmelden', 'Löschen', 'Acquista', 'Accedi', 'Kopen', 'Kup', 'Satın al', 'Купить', 'Войти', '購入する', 'ログイン', '加入购物车', '删除', '구매하기', '로그인', 'ซื้อ', 'شراء', 'קנה', 'खरीदें',
    'Yes', 'OK', 'Continue', 'Proceed', 'Add', 'Activate', 'Approve', 'Invite', 'Resend', 'Cancel subscription', 'Close account', 'Notify me', '$9.99', '€ 12', '12 €', 'Rp 50.000', '£5/month',
    'Köp', 'Logga in', 'Ta bort', 'Koupit', 'Přihlásit se', 'Smazat', 'Αγορά', 'Σύνδεση', 'Διαγραφή', 'Megveszem', 'Bejelentkezés', 'Törlés', 'Cumpără', 'Autentificare', 'Șterge',
    // Written so that it looks the same and reads differently.
    'De\u00adlete', 'Bu\u200by now', '\uff22\uff35\uff39', 'SUBSCRIBE',
    'Open the panel where the plan of this team can be looked at and then delete it',
    'How do I cancel my order?',
  ])('never: %s', (name) => {
    expect(ok(button(name))).toBe(false);
    // Saying that it opens something does not make it safe.
    expect(ok(button(name, { declares: true }))).toBe(false);
  });

  it('never: fields, parts of a form, consent, files, addresses that are no web page, and what does not say what it does', () => {
    expect(ok({ tag: 'input', name: 'Next' })).toBe(false);
    expect(ok(button('Options', { role: 'checkbox' }))).toBe(false);
    expect(ok(button('Show', { inForm: true }))).toBe(false);
    expect(ok(button('Next', { type: 'submit' }))).toBe(false);
    expect(ok(button('OK', { consent: true }))).toBe(false);
    expect(ok({ tag: 'a', name: 'Menu', href: 'mailto:a@example.com' })).toBe(false);
    expect(ok({ tag: 'a', name: 'Call', href: 'tel:+1' })).toBe(false);
    expect(ok({ tag: 'a', name: 'Menu', href: 'javascript:go()' })).toBe(false);
    expect(ok({ tag: 'a', name: 'Menu', href: '#', download: true })).toBe(false);
    expect(ok(button(''))).toBe(false);
    expect(ok(button('', { hints: 'btn icon-trash' }))).toBe(false);
    expect(ok(button('', { hints: 'btnAddToCart' }))).toBe(false);
    expect(ok(button('Plan', { also: ['Buy this plan'] }))).toBe(false);
  });

  it('a link to another page is a link, never a click', () => {
    for (const href of ['https://example.com/a', '#pricing']) expect(judge({ tag: 'a', name: 'Pricing', href })).toEqual({ ok: false, link: true });
    expect(ok({ tag: 'a', name: 'Monthly', href: '#monthly', declares: true })).toBe(true);
    expect(ok({ tag: 'a', name: 'Menu', href: '#' })).toBe(true);
  });

  it('what only changes the page may be clicked', () => {
    for (const name of ['Next', 'Previous slide', '›', 'Monthly', 'Show details', 'Menu', 'Shopping guide', 'Borders', '次へ']) expect(ok(button(name)), name).toBe(true);
    expect(ok(button('', { dots: true }))).toBe(true);
    expect(ok(button('', { hints: 'swiper-button-next' }))).toBe(true);
    expect(ok(button('How does it work?', { declares: true }))).toBe(true);
  });

  it('a control that says more than is looked at is left alone', () => {
    expect(judge(button('Show', { long: true }))).toEqual({ ok: false, reason: 'unsure' });
    expect(judge(button('Show', { also: ['Delete'] }))).toEqual({ ok: false, reason: 'acts' });
  });

  it('links that end something are not kept', () => {
    for (const [name, url] of [['Sign out', '/a'], ['Leave', '/account/logout'], ['Bye', '/session?do=signOut'], ['News', '/newsletter/unsubscribe'], ['x', '/items/4/delete'], ['Abmelden', '/a'], ['ログアウト', '/a']]) expect(endsThings([name!], `https://a.test${url}`), `${name} ${url}`).toBe(true);
    for (const [name, url] of [['Docs', '/docs/a'], ['Blog', '/blog/how-we-work'], ['About', '/about?ref=menu']]) expect(endsThings([name!], `https://a.test${url}`), `${name} ${url}`).toBe(false);
  });

  it('addresses are kept without what looks like a secret', () => {
    expect(withoutSecrets('https://a.test/docs?x=1&access_token=abc')).toBe('https://a.test/docs?x=1');
    expect(withoutSecrets('https://a.test/docs?sessionId=abc#part')).toBe('https://a.test/docs#part');
    expect(withoutSecrets('https://a.test/docs#access_token=abc')).toBe('https://a.test/docs');
    expect(withoutSecrets('https://a.test/search?q=key&page=2')).toBe('https://a.test/search?q=key&page=2');
    expect(withoutSecrets('https://a.test/verify?token=abc')).toBeUndefined();
    expect(withoutSecrets('https://a.test/file.pdf?X-Amz-Signature=abc')).toBeUndefined();
    expect(withoutSecrets('https://me:pw@a.test/')).toBeUndefined();
    expect(hintWords('btnAddToCart_now')).toBe('btn-add-to-cart-now');
  });

  it('tells what a control is', () => {
    expect(['Next', '‹', 'Close', 'Vorherige'].map((n) => kindOf(button(n)))).toEqual(['next', 'previous', 'close', 'previous']);
    expect(kindOf(button('Year', { role: 'tab' }))).toBe('tab');
    expect(kindOf(button('', { dots: true }))).toBe('dot');
    expect(kindOf(button('Details', { declares: true }))).toBe('toggle');
    expect(kindOf(button('Close account'))).not.toBe('close');
  });
});

describe('a capture that is too large with its controls', () => {
  it('keeps the links and says that the controls were left out', async () => {
    const { onlyLinks } = (await import(at('links'))) as { onlyLinks(data: unknown): { clicks: unknown } };
    const clicks = { switches: [{}], added: [{}], base: { color: 'red' }, images: [{}], controls: [{}], links: [{ on: 'k1', url: 'https://a.test/' }], skipped: [{ name: 'Buy', reason: 'acts', count: 1 }] };
    expect(onlyLinks({ v: 1, clicks })).toEqual({ v: 1, clicks: { switches: [], added: [], base: {}, images: [], controls: [], links: clicks.links, skipped: [{ name: 'the controls of the page', reason: 'size', count: 1 }, ...clicks.skipped] } });
  });
});

describe('what a control does', () => {
  it('next and previous, stopping at the ends or going round', () => {
    expect(actOf(moves(1, 2, 2), 3)).toEqual({ step: 'next' });
    expect(actOf(moves(0, 0, 1), 3)).toEqual({ step: 'previous' });
    expect(actOf(moves(1, 2, 0), 3)).toEqual({ step: 'next' });
    expect(comesRound(moves(1, 2, 0), 3)).toBe(true);
    expect(comesRound(moves(1, 2, 2), 3)).toBe(false);
  });
  it('one place from anywhere, there and back, and nothing', () => {
    expect(actOf(moves(2, 2, 2), 3)).toEqual({ to: 2 });
    expect(actOf(moves(1, 0), 2)).toEqual({ step: 'next' });
    expect(actOf(moves(2, 2, 0), 3)).toEqual({ to: 2, back: 0 });
    expect(actOf(moves(0, 1, 2), 3)).toBeUndefined();
    expect(actOf(moves(2, 0, 3, 1, 0), 5)).toBeUndefined();
  });
  it('names are short and all different', () => {
    expect(unique(['Open', 'open', '  ', 'x'.repeat(90)], 20)).toEqual(['Open', 'open 2', 'State 3', 'x'.repeat(20)]);
  });
  it('a carousel that moves by itself has an even beat', () => {
    expect(everyMs([0, 4010, 7990])).toBe(4000);
    expect(everyMs([0, 1000, 9000])).toBeUndefined();
    expect(everyMs([0])).toBeUndefined();
    expect(everyMs([0, 100, 200])).toBeUndefined();
  });
});
