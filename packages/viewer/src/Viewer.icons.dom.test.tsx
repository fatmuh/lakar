// Own icons (spec-custom-icons) in the viewer: add by paste, insert, manage, and change icons from the Design panel.
import type { LakarDocument } from '@lakar/schema';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { dom, renderUi } from './test/dom';
import { makeDoc, SLUG } from './test/fixtures';
import { Viewer } from './Viewer';

const OPS = `/viewer/docs/${SLUG}/ops`;
const row = (id: string) => document.querySelector<HTMLElement>(`[data-layer="${id}"]`)!;
const MONO = { viewBox: [0, 0, 24, 24], paths: [{ d: 'M5 12h14', stroke: 'currentColor', strokeWidth: 2 }] };
const MULTI = { viewBox: [0, 0, 24, 24], paths: [{ d: 'M0 0h4v4z', fill: '#FF0000' }, { d: 'M8 0h4v4z', fill: '#0000FF' }] };

function iconDoc(icons: object | undefined): LakarDocument {
  const doc = makeDoc(1) as unknown as { icons?: object; pages: { children: Record<string, unknown>[] }[] };
  doc.pages[0]!.children[0]!.children = [
    { id: 'IconLuc1', type: 'icon', name: 'Icon / lucide / star', lib: 'lucide', icon: 'star', version: '1.0.0', size: 24 },
    ...(icons ? [{ id: 'IconOwn1', type: 'icon', name: 'Brand', lib: 'custom', icon: 'ribbon', size: 24 }] : []),
  ];
  if (icons) doc.icons = icons;
  return doc as unknown as LakarDocument;
}

async function open(icons?: object) {
  const d = dom().daemon;
  d.on('GET', `/viewer/docs/${SLUG}`, () => ({ doc: iconDoc(icons) }));
  d.on('POST', '/sessions', () => ({ sessionId: 'sess-1' }));
  d.on('POST', '/docs/open', () => ({ rev: 1 }));
  d.on('POST', '/icons/search', () => ({ results: [{ lib: 'lucide', icon: 'house' }] }));
  d.on('POST', OPS, () => ({ rev: 2, inverse: [], created: [], refs: {} }));
  renderUi(<Viewer slug={SLUG} />);
  await waitFor(() => expect(row('IconLuc1')).not.toBeNull());
  return d;
}
const ops = (d: Awaited<ReturnType<typeof open>>, i = 0) => (d.find('POST', OPS)[i]!.body as { ops: unknown[] }).ops;
const changeIcon = async (current: string) => fireEvent.click(await screen.findByRole('button', { name: `Change icon, currently ${current}` }));
const paste = (text: string) => fireEvent.paste(screen.getByRole('textbox', { name: 'Search icons' }), { clipboardData: { files: [], getData: (t: string) => (t === 'text/plain' ? text : '') } });

describe('Viewer — own icons', () => {
  it('pasting SVG in the dialog → one setIcons op with a summary; plain text is not intercepted', async () => {
    const d = await open();
    fireEvent.click(row('IconLuc1'));
    await changeIcon('star');
    expect(await screen.findByText('Paste or drop an SVG here to use your own icon.')).toBeInTheDocument();
    paste('arrow');
    paste('<svg viewBox="0 0 24 24"><title>Logo Coffee</title><path fill="#111" d="M0 0h4v4z"/><defs><linearGradient id="g"/></defs></svg>');
    expect(await screen.findByText('Added logo-coffee. Left out of logo-coffee: gradients.')).toBeInTheDocument();
    expect(d.find('POST', OPS)).toHaveLength(1);
    expect(ops(d)).toEqual([{ op: 'setIcons', icons: { 'logo-coffee': { viewBox: [0, 0, 24, 24], color: '#111111', paths: [{ d: 'M0 0h4v4z', fill: 'currentColor' }] } } }]);
    paste('<svg><text>x</text></svg>');
    expect(await screen.findByRole('alert')).toHaveTextContent('The pasted SVG has no shapes Lakar can read.');
  });

  it('replacing a lucide icon with an own icon: the version is dropped, the default layer name follows', async () => {
    const d = await open({ ribbon: MULTI, coffee: MONO });
    fireEvent.click(row('IconLuc1'));
    await changeIcon('star');
    const own = await screen.findByRole('listbox', { name: 'Icons in this file' });
    fireEvent.click(within(own).getByRole('option', { name: 'coffee' }));
    await waitFor(() => expect(d.find('POST', OPS)).toHaveLength(1));
    expect(ops(d)).toEqual([{ op: 'update', id: 'IconLuc1', patch: { lib: 'custom', icon: 'coffee', version: null, name: 'Icon / custom / coffee' } }]);
    expect(screen.queryByRole('dialog', { name: 'Change icon' })).toBeNull();
  });

  it('manage: used icons cannot be deleted/renamed; others can', async () => {
    const d = await open({ ribbon: MULTI, coffee: MONO });
    fireEvent.click(row('IconOwn1'));
    expect(await screen.findByText('This icon keeps the colors of its SVG.')).toBeInTheDocument();
    await changeIcon('ribbon');
    fireEvent.click(await screen.findByRole('button', { name: 'Manage' }));
    expect(screen.getByRole('button', { name: 'Delete ribbon' })).toBeDisabled();
    expect(screen.getByText('Used by 1 layer')).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Name of ribbon' })).toBeNull();
    const name = screen.getByRole('textbox', { name: 'Name of coffee' });
    fireEvent.change(name, { target: { value: 'Milk Coffee' } });
    fireEvent.blur(name);
    await waitFor(() => expect(d.find('POST', OPS)).toHaveLength(1));
    expect(ops(d)).toEqual([{ op: 'setIcons', icons: { coffee: null, 'milk-coffee': MONO } }]);
    fireEvent.click(screen.getByRole('button', { name: 'Delete coffee' }));
    await waitFor(() => expect(d.find('POST', OPS)).toHaveLength(2));
    expect(ops(d, 1)).toEqual([{ op: 'setIcons', icons: { coffee: null } }]);
  });
});
