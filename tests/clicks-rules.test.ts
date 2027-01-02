// Rules of plan-import-clicks that need no page: which controls are never clicked, and what a control does judging by
// where its clicks led.
import { describe, expect, it } from 'vitest';

// The extension's sources need browser types, which these tests leave out.
const at = (name: string): string => `../packages/viewer/extension/src/clicks/${name}.ts`;
type Facts = { tag: string; name: string } & Record<string, unknown>;
const { judge, kindOf } = (await import(at('safety'))) as { judge(f: Facts): { ok: boolean; reason?: string; link?: true }; kindOf(f: Facts): string };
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
    // A question is what opens, when the page says that it opens something.
    expect(ok(button('How do I cancel my order?', { declares: true }))).toBe(true);
    expect(ok(button('How do I cancel my order?'))).toBe(false);
  });

  it('tells what a control is', () => {
    expect(['Next', '‹', 'Close', 'Vorherige'].map((n) => kindOf(button(n)))).toEqual(['next', 'previous', 'close', 'previous']);
    expect(kindOf(button('Year', { role: 'tab' }))).toBe('tab');
    expect(kindOf(button('', { dots: true }))).toBe('dot');
    expect(kindOf(button('Details', { declares: true }))).toBe('toggle');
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
