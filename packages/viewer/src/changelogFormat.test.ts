// Logika murni Settings → Changelog (spec-changelog-screen): tanggal lokal, label relatif, versi, dot rail,
// penanda stable di antara nightly. Zona waktu proses diset ke Asia/Jakarta (WIB, UTC+7) agar deterministik.
import { beforeAll, describe, expect, it } from 'vitest';

let f: typeof import('./changelogFormat.ts');
beforeAll(async () => {
  process.env.TZ = 'Asia/Jakarta';
  f = await import('./changelogFormat.ts');
});

describe('tanggal', () => {
  it('format lokal 24 jam: 18:39 UTC → Dec 1, 2026 · 01:39 WIB', () => {
    expect(f.formatReleaseDate('2026-11-30T18:39:00Z')).toBe('Dec 1, 2026 · 01:39');
    expect(f.formatReleaseDate('2026-11-28T08:12:00Z')).toBe('Nov 28, 2026 · 15:12');
    expect(f.formatReleaseDate('bukan tanggal')).toBe('');
  });

  it('tooltip ISO dengan offset', () => {
    expect(f.isoTooltip('2026-11-30T18:39:00Z')).toBe('2026-12-01 01:39 (UTC+07:00)');
  });

  it('relatif per hari kalender lokal: Today / Yesterday / N days ago (≤ 6) / tanpa label', () => {
    const now = Date.parse('2026-12-01T05:00:00Z'); // 12:00 WIB
    expect(f.relativeDay('2026-11-30T18:39:00Z', now)).toBe('Today'); // 01:39 WIB hari ini
    expect(f.relativeDay('2026-11-30T16:00:00Z', now)).toBe('Yesterday'); // 23:00 WIB kemarin
    expect(f.relativeDay('2026-11-28T08:12:00Z', now)).toBe('3 days ago');
    expect(f.relativeDay('2026-11-25T03:00:00Z', now)).toBe('6 days ago');
    expect(f.relativeDay('2026-11-24T03:00:00Z', now)).toBeUndefined();
    expect(f.nightlyOpenByDefault('2026-11-30T16:00:00Z', now)).toBe(true);
    expect(f.nightlyOpenByDefault('2026-11-29T16:00:00Z', now)).toBe(false);
  });
});

describe('versi', () => {
  it('compareVersions: semver, prefix v, pra-rilis < rilis, stamp nightly numerik', () => {
    expect(f.compareVersions('v0.2.0', '0.1.8')).toBeGreaterThan(0);
    expect(f.compareVersions('v0.2.0', '0.2.0')).toBe(0);
    expect(f.compareVersions('0.2.1-nightly.202612010139', '0.2.1')).toBeLessThan(0);
    expect(f.compareVersions('0.2.1-nightly.202612010139', '0.2.0')).toBeGreaterThan(0);
    expect(f.compareVersions('0.2.1-nightly.202612010139', '0.2.1-nightly.202611301839')).toBeGreaterThan(0);
    expect(f.compareVersions('0.10.0', '0.9.9')).toBeGreaterThan(0);
  });

  it('dotState: terpasang hijau, lebih baru (kanal sama) accent, lainnya abu', () => {
    expect(f.dotState('v0.2.0', '0.2.0', 'stable')).toBe('installed');
    expect(f.dotState('v0.2.0', '0.1.8', 'stable')).toBe('newer');
    expect(f.dotState('v0.1.7', '0.1.8', 'stable')).toBe('older');
    expect(f.dotState('0.2.1-nightly.202612010139', '0.2.1-nightly.202612010139', 'nightly')).toBe('installed');
    expect(f.dotState('0.2.1-nightly.202612020139', '0.2.1-nightly.202612010139', 'nightly')).toBe('newer');
    // Pengguna stable membaca tab Nightly: tidak ada dot "lebih baru".
    expect(f.dotState('0.2.1-nightly.202612010139', '0.2.0', 'nightly')).toBe('older');
    // Versi terpasang tidak diketahui (browser): semua abu.
    expect(f.dotState('v0.2.0', undefined, 'stable')).toBe('older');
  });
});

describe('stableMarkers', () => {
  it('stable yang terbit di antara dua nightly ditandai di bawah nightly yang lebih baru', () => {
    const nightlies = [{ publishedAt: '2026-11-30T18:39:00Z' }, { publishedAt: '2026-11-29T18:38:00Z' }, { publishedAt: '2026-11-27T18:40:00Z' }, { publishedAt: '2026-11-26T18:37:00Z' }];
    const stables = [{ tag: 'v0.2.0', publishedAt: '2026-11-28T08:12:00Z' }, { tag: 'v0.1.0', publishedAt: '2026-10-01T00:00:00Z' }];
    const m = f.stableMarkers(nightlies, stables);
    expect([...m.keys()]).toEqual([1]);
    expect(m.get(1)!.map((s) => s.tag)).toEqual(['v0.2.0']);
  });

  it('changeCount', () => {
    expect(f.changeCount(1)).toBe('1 change');
    expect(f.changeCount(3)).toBe('3 changes');
  });
});
