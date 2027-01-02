// Prototype panel and the actions it cannot edit yet (v27): shown as one line, deleted on request, never rewritten.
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
  return { onCommit, name: board.name as string };
};

describe('PrototypePanel: switch and scroll actions', () => {
  it('says what they do in one line without controls', () => {
    const { name } = panel();
    expect([...document.querySelectorAll('.proto-fixed')].map((n) => n.textContent)).toEqual([
      'Click: Set Product tabs to Pricing',
      'Key: Next state of Product tabs',
      `Click: Scroll to ${name}`,
      'Click: Scroll to a missing layer',
      'Click: Made in a newer version of Lakar',
    ]);
    expect(screen.getAllByLabelText('Action')).toHaveLength(1);
  });

  it('deletes one and leaves the others exactly as they are', () => {
    const { onCommit } = panel();
    fireEvent.click(screen.getAllByLabelText('Delete interaction')[1]!);
    expect(onCommit).toHaveBeenCalledWith([{ op: 'update', id: CARD, patch: { interactions: LIST.filter((_, i) => i !== 1) } }], 'Edit interactions');
  });
});

describe('PrototypePanel: Present', () => {
  it('opens Present at the board of the selected layer', () => {
    const { name } = panel();
    fireEvent.click(screen.getByTitle(`Present from “${name}”`));
    expect(location.hash).toBe(`#/p/${SLUG}?b=${BOARD}`);
    location.hash = '';
  });
});
