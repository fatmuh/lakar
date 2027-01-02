// Prototype panel: clicks that change a state or scroll (v27) have their own fields; a kind from a newer version is one line,
// deleted on request, never rewritten.
import { fireEvent, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { LakarDocument } from '@lakar/schema';
import { PrototypePanel } from './PrototypePanel';
import { renderUi } from './test/dom';
import { BOARD, CARD, makeDoc, SLUG } from './test/fixtures';

type Loose = Record<string, any>;
const LIST = [
  { id: 'Inter001', trigger: 'click', action: { kind: 'setSwitch', switchId: 'tabs', to: 'Pricing' } },
  { id: 'Inter002', trigger: 'key', key: 'n', action: { kind: 'setSwitch', switchId: 'tabs', step: 'next' } },
  { id: 'Inter003', trigger: 'click', action: { kind: 'scrollTo', nodeId: BOARD } },
  { id: 'Inter004', trigger: 'click', action: { kind: 'scrollTo', nodeId: 'Missing1' } },
  { id: 'Inter005', trigger: 'click', action: { kind: 'fromTheFuture' } },
  { id: 'Inter006', trigger: 'click', action: { kind: 'back' } },
];
const panel = () => {
  const doc = makeDoc(1) as unknown as { pages: { children: Loose[] }[] };
  const board = doc.pages[0]!.children[0]!;
  board.switches = [{ id: 'tabs', name: 'Product tabs', states: ['Overview', 'Pricing'] }];
  board.children[0].interactions = LIST;
  const onCommit = vi.fn().mockResolvedValue(true);
  renderUi(<PrototypePanel slug={SLUG} doc={doc as unknown as LakarDocument} selection={[CARD]} editable onCommit={onCommit} />);
  return { onCommit };
};

describe('PrototypePanel: switch and scroll actions', () => {
  it('shows what each of them does, and a newer kind in one line', () => {
    panel();
    expect([...document.querySelectorAll('.proto-fixed')].map((n) => n.textContent)).toEqual(['Click: Made in a newer version of Lakar']);
    expect(screen.getAllByLabelText('Show').map((n) => n.textContent)).toEqual(['Pricing', 'Next']);
    expect(screen.getAllByLabelText('Target layer').map((n) => n.textContent)).toEqual(['Hero (top)', 'Layer (missing)']);
  });

  it('deletes one and leaves the others exactly as they are', () => {
    const { onCommit } = panel();
    fireEvent.click(screen.getAllByLabelText('Delete interaction')[1]!);
    expect(onCommit.mock.calls[0]!.slice(0, 2)).toEqual([[{ op: 'update', id: CARD, patch: { interactions: LIST.filter((_, i) => i !== 1) } }], 'Edit interactions']);
  });
});

describe('PrototypePanel: Present', () => {
  it('opens Present at the board of the selected layer', () => {
    panel();
    fireEvent.click(screen.getByTitle('Present from “Hero”'));
    expect(location.hash).toBe(`#/p/${SLUG}?b=${BOARD}`);
    location.hash = '';
  });
});
