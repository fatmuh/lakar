// Frame preset panel in the right sidebar (Figma parity; formerly a canvas popover, spec-viewer-device-presets +
// spec-design-batch item 5): click preset → onPick; groups fold; Custom… opens an inline dialog.
import { act, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { FramePresetsPanel } from './FramePresetsPanel';
import { renderUi } from './test/dom';

describe('FramePresetsPanel', () => {
  it('clicking a preset calls onPick with name+size+screen; groups fold', async () => {
    const onPick = vi.fn();
    const t = renderUi(<FramePresetsPanel onPick={onPick} />);
    const group = screen.getByRole('group', { name: 'Frame presets' });
    await t.user.click(within(group).getByRole('button', { name: /^iPhone 18 Pro(?! Max)/ }));
    expect(onPick).toHaveBeenCalledWith({
      name: 'iPhone 18 Pro',
      width: 402,
      height: 874,
      screen: 'mobile',
    });
    const phone = within(group).getAllByRole('button', { expanded: true })[0]!;
    await t.user.click(phone);
    expect(phone).toHaveAttribute('aria-expanded', 'false');
    expect(within(group).queryByRole('button', { name: /^iPhone 18 Pro/ })).toBeNull();
  });

  it('Custom…: W/H dialog; Add frame calls onPick + saves (W < 600 = mobile); × removes with an Undo toast', async () => {
    localStorage.removeItem('lakar.devicePresets.custom');
    const onToast = vi.fn();
    const onPick = vi.fn();
    const t = renderUi(<FramePresetsPanel onPick={onPick} onToast={onToast} />);
    const group = screen.getByRole('group', { name: 'Frame presets' });
    await t.user.click(within(group).getByRole('button', { name: 'Custom…' }));
    const dlg = screen.getByRole('dialog', { name: 'Custom size' });
    const w = within(dlg).getByLabelText('Width');
    await t.user.clear(w);
    await t.user.type(w, '0');
    expect(within(dlg).getByRole('alert').textContent).toBe('Width must be 1–10000 px.');
    await t.user.clear(w);
    await t.user.type(w, '198');
    const h = within(dlg).getByLabelText('Height');
    await t.user.clear(h);
    await t.user.type(h, '242');
    await t.user.type(within(dlg).getByLabelText('Name'), 'Watch 45');
    await t.user.click(within(dlg).getByRole('button', { name: 'Add frame' }));
    expect(onPick).toHaveBeenCalledWith({
      name: 'Watch 45',
      width: 198,
      height: 242,
      screen: 'mobile',
    });
    expect(screen.queryByRole('dialog', { name: 'Custom size' })).toBeNull();
    expect(JSON.parse(localStorage.getItem('lakar.devicePresets.custom')!)).toEqual([{ name: 'Watch 45', width: 198, height: 242 }]);
    await t.user.click(within(group).getByRole('button', { name: 'Remove Watch 45' }));
    expect(localStorage.getItem('lakar.devicePresets.custom')).toBe('[]');
    const toast = onToast.mock.calls[0]![0] as {
      message: string;
      action: { run: () => void };
    };
    expect(toast.message).toBe('Removed Watch 45');
    act(() => toast.action.run());
    expect(within(group).getByRole('button', { name: /^Watch 45/ })).toBeTruthy();
  });
});
