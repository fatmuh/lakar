// Custom color picker (Figma parity): hex↔HSVA conversion, commit through hex/drag without closing the picker,
// Escape/outside click closes.
import { fireEvent, screen } from '@testing-library/react';
import { useRef, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { ColorPicker, hexToHsva, hsvaToHex } from './ColorPicker';
import { renderUi } from './test/dom';

function Host({ onChange }: { onChange: (h: string) => void }) {
  const ref = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <button ref={ref} type="button" onClick={() => setOpen(true)}>
        swatch
      </button>
      {open && ref.current && <ColorPicker anchor={ref.current} value="#3B82F6" onChange={onChange} onClose={() => setOpen(false)} />}
    </>
  );
}

describe('ColorPicker', () => {
  it('hex ↔ HSVA bolak-balik (termasuk alpha)', () => {
    for (const h of ['#3B82F6', '#000000', '#FFFFFF', '#EF4444', '#22C55E80']) expect(hsvaToHex(hexToHsva(h))).toBe(h);
  });

  it('typed hex + Enter commits right away (picker stays open); dragging hue commits on release; Escape closes', async () => {
    const onChange = vi.fn();
    const t = renderUi(<Host onChange={onChange} />);
    await t.user.click(screen.getByRole('button', { name: 'swatch' }));
    const hex = screen.getByRole('textbox', {
      name: 'Hex',
    }) as HTMLInputElement;
    expect(hex.value).toBe('3B82F6');
    fireEvent.change(hex, { target: { value: '111827' } });
    fireEvent.keyDown(hex, { key: 'Enter' });
    expect(onChange).toHaveBeenLastCalledWith('#111827');
    expect(screen.getByRole('dialog', { name: 'Color picker' })).toBeTruthy();
    const hue = screen.getByRole('slider', { name: 'Hue' });
    fireEvent.pointerDown(hue, {
      button: 0,
      clientX: 0,
      clientY: 0,
      pointerId: 1,
    });
    fireEvent.pointerUp(hue, { pointerId: 1 });
    expect(onChange).toHaveBeenCalledTimes(2);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Color picker' })).toBeNull();
  });
});
