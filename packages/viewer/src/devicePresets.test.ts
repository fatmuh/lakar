// Ukuran kustom strip Frame (spec-design-batch item 5, desain ui-polish-batch.pen c5NBC): model murni.
import { describe, expect, it } from 'vitest';
import {
  addCustomPreset,
  CUSTOM_PRESETS_KEY,
  CUSTOM_PRESETS_MAX,
  customDevicePreset,
  customHint,
  customName,
  loadCustomPresets,
  parseCustomSize,
  restoreCustomPreset,
  saveCustomPresets,
  type CustomPreset,
} from './devicePresets.ts';

const mem = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
};

describe('ukuran kustom', () => {
  it('lebar < 600 → mobile, selain itu app', () => {
    expect(customDevicePreset({ name: 'Watch 45', width: 198, height: 242 })).toEqual({ name: 'Watch 45', width: 198, height: 242, screen: 'mobile' });
    expect(customDevicePreset({ name: 'Edge', width: 599, height: 900 }).screen).toBe('mobile');
    expect(customDevicePreset({ name: 'Kiosk', width: 1080, height: 1920 }).screen).toBe('app');
    expect(customDevicePreset({ name: 'At 600', width: 600, height: 900 }).screen).toBe('app');
  });

  it('parseCustomSize: bilangan bulat 1–10000 (px opsional); selain itu pesan error', () => {
    expect(parseCustomSize('390', 'Width')).toEqual({ value: 390 });
    expect(parseCustomSize(' 844px ', 'Height')).toEqual({ value: 844 });
    expect(parseCustomSize('0', 'Width')).toEqual({ error: 'Width must be 1–10000 px.' });
    expect(parseCustomSize('10001', 'Height')).toEqual({ error: 'Height must be 1–10000 px.' });
    expect(parseCustomSize('12.5', 'Width')).toHaveProperty('error');
    expect(parseCustomSize('', 'Width')).toHaveProperty('error');
  });

  it('nama opsional (default "Custom", maks 32) dan keterangan bantu', () => {
    expect(customName('  ')).toBe('Custom');
    expect(customName('x'.repeat(40))).toHaveLength(32);
    expect(customHint({ width: 1080, height: 1920 }, true)).toBe('saved as app · portrait');
    expect(customHint({ width: 390, height: 844 }, false)).toBe('inserted as mobile · not saved');
    expect(customHint({ width: 1920, height: 1080 }, true)).toBe('saved as app · landscape');
  });

  it('terbaru dulu, maks 8 (yang ke-9 membuang yang terlama), nama + ukuran sama tidak diduplikasi', () => {
    let list: CustomPreset[] = [];
    for (let i = 1; i <= CUSTOM_PRESETS_MAX + 1; i++) list = addCustomPreset(list, { name: `S${i}`, width: i, height: i });
    expect(list).toHaveLength(CUSTOM_PRESETS_MAX);
    expect(list[0]!.name).toBe('S9');
    expect(list.at(-1)!.name).toBe('S2');
    list = addCustomPreset(list, { name: 'S5', width: 5, height: 5 });
    expect(list.filter((p) => p.name === 'S5')).toHaveLength(1);
    expect(list[0]!.name).toBe('S5');
  });

  it('Undo hapus mengembalikan ke posisi semula', () => {
    const a = { name: 'A', width: 1, height: 1 };
    const b = { name: 'B', width: 2, height: 2 };
    const c = { name: 'C', width: 3, height: 3 };
    expect(restoreCustomPreset([a, c], b, 1)).toEqual([a, b, c]);
  });

  it('localStorage lakar.devicePresets.custom: simpan/baca; JSON rusak atau entri tak sah dibuang', () => {
    const s = mem();
    saveCustomPresets([{ name: 'Kiosk', width: 1080, height: 1920 }], s);
    expect(JSON.parse(s.m.get(CUSTOM_PRESETS_KEY)!)).toEqual([{ name: 'Kiosk', width: 1080, height: 1920 }]);
    expect(loadCustomPresets(s)).toEqual([{ name: 'Kiosk', width: 1080, height: 1920 }]);
    s.setItem(CUSTOM_PRESETS_KEY, '{nope');
    expect(loadCustomPresets(s)).toEqual([]);
    s.setItem(CUSTOM_PRESETS_KEY, JSON.stringify([{ name: 'Ok', width: 10, height: 10 }, { name: 'Bad', width: 0, height: 1 }, 'x']));
    expect(loadCustomPresets(s)).toEqual([{ name: 'Ok', width: 10, height: 10 }]);
    const throwing = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } };
    expect(loadCustomPresets(throwing)).toEqual([]);
    expect(() => saveCustomPresets([], throwing)).not.toThrow();
  });
});
