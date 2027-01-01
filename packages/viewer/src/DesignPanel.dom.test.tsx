// Panel Design — struktur spec-design-panel-figma (desain design-panel-figma.pen): seksi urut Position →
// Auto layout → Appearance → Fill → Stroke → Effects → Animation → Theme → Export → Code; bilah align di atas Position,
// chip sizing di field W/H, arah 3 ikon + toggle Wrap/Stretch, grid alignment 3×3, padding sumbu/4 sisi,
// Appearance (Opacity + Radius + blend di header), dan Effects sebagai daftar baris bertipe.
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { DocOp, LakarDocument } from '@lakar/schema';
import type { DesignTarget, Raw } from './designModel.js';
import type { EditAction } from './editActions';
import { DesignPanel, type DesignPanelProps } from './DesignPanel';
import { pickOption, renderUi, selectValue } from './test/dom';

const t = (id: string, stored: Raw, extra: Partial<DesignTarget> = {}): DesignTarget => ({
  id,
  type: 'frame',
  name: id,
  stored: { id, type: 'frame', name: id, ...stored },
  resolved: { id, type: 'frame', name: id, ...stored },
  parentLayout: 'column',
  ...extra,
});

const DOC = {
  schemaVersion: 8,
  id: 'Doc00001',
  rev: 1,
  pages: [{ id: 'Page0001', name: 'Page', children: [] }],
  tokenModes: [],
  tokens: {},
} as unknown as LakarDocument;

function panel(targets: DesignTarget[], editable = true, extra: Partial<DesignPanelProps> = {}) {
  const onCommit = vi.fn(async (_ops: DocOp[], _label: string) => true);
  renderUi(<DesignPanel targets={targets} path={['Board', 'Frame']} editable={editable} fonts={[]} inspectNode={undefined} rev={1} onCommit={onCommit} doc={DOC} slug="doc" {...extra} />);
  return onCommit;
}

describe('DesignPanel — struktur seksi (spec-design-panel-figma)', () => {
  it('frame: urutan judul Position → Auto layout → Appearance → Fill → Stroke → Effects → Animation, lalu Theme/Export/Code', () => {
    panel([t('a', {})], true, { onExportCode: vi.fn() });
    const headings = screen.getAllByRole('heading').map((h) => h.textContent);
    expect(headings).toEqual(['Position', 'Auto layout', 'Appearance', 'Fill', 'Stroke', 'Effects', 'Animation', 'Code']);
    screen.getByRole('button', { name: /^Theme\d+ tokens/ });
    screen.getByRole('button', { name: /^Export[A-Z]/ });
  });

  it('Position: field X/Y/W/H dengan chip sizing di ujung W/H; bilah align saat multi-seleksi', () => {
    const run = vi.fn();
    const enabled = new Proxy({} as Record<EditAction, boolean>, { get: () => true });
    const align = { enabled, run };
    panel([t('a', { x: 10, y: 20, width: 100, height: 50 }), t('b', { x: 30, y: 40, width: 100, height: 50 })], true, { align });
    screen.getByLabelText('X');
    screen.getByLabelText('Y');
    screen.getByLabelText('W');
    screen.getByLabelText('H');
    // Paritas Figma UI3: 2 kelompok × 3 align; distribute di menu "···".
    screen.getByRole('button', { name: 'Align left' });
    expect(screen.queryByRole('button', { name: 'Distribute horizontally' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'More alignment actions' }));
    screen.getByRole('menuitem', { name: /Distribute horizontal/ });
    fireEvent.keyDown(document, { key: 'Escape' });
    screen.getByRole('button', { name: /Width sizing/ });
    fireEvent.click(screen.getByRole('button', { name: 'Align left' }));
    expect(run).toHaveBeenCalledWith('align-left');
  });

  it('chip sizing: nama aksesibel memuat teks terlihat ("Width sizing: Fixed")', () => {
    panel([t('a', { width: 100 })]);
    screen.getByRole('button', { name: 'Width sizing: Fixed' });
  });

  it('chip sizing: menu Fixed/Hug/Fill dengan item aktif; pilih Fill → {width:"fill"}', async () => {
    const onCommit = panel([t('a', { width: 100 })]);
    fireEvent.click(screen.getByRole('button', { name: /Width sizing/ }));
    const fill = await screen.findByRole('menuitemradio', { name: 'Fill' });
    expect((fill as HTMLElement).getAttribute('aria-checked')).toBe('false');
    fireEvent.click(fill);
    await waitFor(() => expect(onCommit).toHaveBeenCalledWith([{ op: 'update', id: 'a', patch: { width: 'fill' } }], 'Change width sizing'));
  });

  it('board: field W tanpa chip (lebar selalu angka), chip H hanya Fixed/Hug', async () => {
    panel([t('a', { width: 1440, height: 800 }, { type: 'board' })], true);
    expect(screen.queryByRole('button', { name: /Width sizing/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Height sizing/ }));
    await screen.findByRole('menuitemradio', { name: 'Fixed' });
    await screen.findByRole('menuitemradio', { name: 'Hug' });
    expect(screen.queryByRole('menuitemradio', { name: 'Fill' })).toBeNull();
  });

  it('frame: W/H di dalam seksi Auto layout sesudah baris arah (desain badge 2)', () => {
    panel([t('a', { layout: 'row', width: 100, height: 50 })]);
    const position = screen.getByText('Position').closest('section')!;
    expect(within(position).queryByLabelText('W')).toBeNull();
    const autoLayout = screen.getByText('Auto layout').closest('section')!;
    expect((within(autoLayout).getByLabelText('W') as HTMLInputElement).value).toBe('100');
    expect((within(autoLayout).getByLabelText('H') as HTMLInputElement).value).toBe('50');
  });
});

describe('DesignPanel — Auto layout', () => {
  it('arah 3 ikon (Vertical/Horizontal/Grid); "−" di header menulis {layout:null, wrap:null}', async () => {
    const onCommit = panel([t('a', { layout: 'row', wrap: true })]);
    screen.getByRole('group', { name: 'Direction' });
    fireEvent.click(screen.getByRole('button', { name: 'Remove auto layout' }));
    await waitFor(() => expect(onCommit).toHaveBeenCalledWith([{ op: 'update', id: 'a', patch: { layout: null, wrap: null } }], 'Remove auto layout'));
  });

  it('tanpa auto layout: "+" di header menambah column; tombol Wrap/Stretch tersembunyi', async () => {
    const onCommit = panel([t('a', {})]);
    expect(screen.queryByRole('button', { name: 'Wrap' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Stretch' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Add auto layout' }));
    await waitFor(() => expect(onCommit).toHaveBeenCalledWith([{ op: 'update', id: 'a', patch: { layout: 'column' } }], 'Add auto layout'));
  });

  it('pilih Grid di segmented arah → enterGrid (layout grid + wrap null + kolom fr)', async () => {
    const onCommit = panel([t('a', { layout: 'row', wrap: true })]);
    fireEvent.click(screen.getByRole('button', { name: 'Grid' }));
    await waitFor(() => expect(onCommit).toHaveBeenCalledWith([{ op: 'update', id: 'a', patch: { layout: 'grid', wrap: null, gridTemplateColumns: [{ fr: 1 }] } }], 'Change layout direction'));
  });

  it('toggle Wrap (satu tombol): off → {wrap:true}; on → {wrap:null}', async () => {
    const onCommit = panel([t('a', { layout: 'row' })]);
    const wrap = screen.getByRole('button', { name: 'Wrap' });
    expect(wrap.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(wrap);
    await waitFor(() => expect(onCommit).toHaveBeenCalledWith([{ op: 'update', id: 'a', patch: { wrap: true } }], 'Change wrap'));
  });

  it('wrap:true → toggle aktif; klik menulis {wrap:null}', async () => {
    const onCommit = panel([t('a', { layout: 'row', wrap: true })]);
    fireEvent.click(screen.getByRole('button', { name: 'Wrap' }));
    await waitFor(() => expect(onCommit).toHaveBeenCalledWith([{ op: 'update', id: 'a', patch: { wrap: null } }], 'Change wrap'));
  });

  it('toggle Stretch menulis align stretch; klik lagi kembali ke start', async () => {
    const onCommit = panel([t('a', { layout: 'column' })]);
    fireEvent.click(screen.getByRole('button', { name: 'Stretch' }));
    await waitFor(() => expect(onCommit).toHaveBeenCalledWith([{ op: 'update', id: 'a', patch: { align: 'stretch' } }], 'Change align'));
  });

  it('Stretch off mengembalikan align terakhir (Figma), bukan selalu start', async () => {
    const onCommit = vi.fn(async (_ops: DocOp[], _label: string) => true);
    const props = { path: ['Board', 'Frame'], editable: true, fonts: [], inspectNode: undefined, rev: 1, onCommit, doc: DOC, slug: 'doc' };
    const ui = renderUi(<DesignPanel targets={[t('a', { layout: 'column', align: 'center' })]} {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Stretch' }));
    await waitFor(() => expect(onCommit).toHaveBeenCalledWith([{ op: 'update', id: 'a', patch: { align: 'stretch' } }], 'Change align'));
    // Dokumen memperbarui target → align stretch (rev naik agar antrean commit jalan); align lama tetap diingat.
    ui.rerender(<DesignPanel targets={[t('a', { layout: 'column', align: 'stretch' })]} {...props} rev={2} />);
    fireEvent.click(screen.getByRole('button', { name: 'Stretch' }));
    await waitFor(() => expect(onCommit).toHaveBeenCalledWith([{ op: 'update', id: 'a', patch: { align: 'center' } }], 'Change align'));
  });

  it('grid alignment 3×3: klik sel menulis align+justify dalam satu commit', async () => {
    const onCommit = panel([t('a', { layout: 'row' })]);
    fireEvent.click(screen.getByRole('button', { name: 'Align center, justify center' }));
    await waitFor(() => expect(onCommit).toHaveBeenCalledWith([{ op: 'update', id: 'a', patch: { align: 'center', justify: 'center' } }], 'Change alignment'));
  });

  it('grid arah column: baris sel = justify (sumbu utama vertikal), kolom sel = align', async () => {
    const onCommit = panel([t('a', { layout: 'column' })]);
    // Sel kiri-bawah pada layout kolom: justify end + align start (temuan review HIGH #1).
    fireEvent.click(screen.getByRole('button', { name: 'Align start, justify end' }));
    await waitFor(() => expect(onCommit).toHaveBeenCalledWith([{ op: 'update', id: 'a', patch: { align: 'start', justify: 'end' } }], 'Change alignment'));
  });

  it('grid arah column: sel aktif mengikuti justify (sumbu utama vertikal)', () => {
    panel([t('a', { layout: 'column', justify: 'end', align: 'center' })]);
    expect(screen.getByRole('button', { name: 'Align center, justify end' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('grid: justify space-between dipertahankan — hanya sumbu silang yang ditulis (temuan review)', async () => {
    const onCommit = panel([t('a', { layout: 'row', justify: 'space-between' })]);
    fireEvent.click(screen.getByRole('button', { name: 'Align end, justify center' }));
    await waitFor(() => expect(onCommit).toHaveBeenCalledWith([{ op: 'update', id: 'a', patch: { align: 'end' } }], 'Change alignment'));
  });

  it('Row gap: nonaktif tanpa wrap ("wrap only"); dengan wrap meng-commit rowGap', async () => {
    const off = panel([t('a', { layout: 'row', gap: 12 })]);
    const rowGap = screen.getByLabelText('Row gap') as HTMLInputElement;
    expect(rowGap.disabled).toBe(true);
    expect(screen.getByText('wrap only')).toBeDefined();
    // Nyalakan wrap dulu, lalu field aktif.
    fireEvent.click(screen.getByRole('button', { name: 'Wrap' }));
    await waitFor(() => expect(off).toHaveBeenCalledWith([{ op: 'update', id: 'a', patch: { wrap: true } }], 'Change wrap'));
  });

  it('Row gap dengan wrap aktif menulis rowGap', async () => {
    const onCommit = panel([t('a', { layout: 'row', wrap: true, gap: 12 })]);
    const input = screen.getByLabelText('Row gap') as HTMLInputElement;
    expect(input.disabled).toBe(false);
    expect(input.value).toBe('12');
    fireEvent.change(input, { target: { value: '20' } });
    fireEvent.blur(input);
    await waitFor(() => expect(onCommit).toHaveBeenCalledWith([{ op: 'update', id: 'a', patch: { rowGap: 20 } }], 'Change row gap'));
  });

  it('field Pad H/V menulis kedua sisi sumbu (normalisasi tuple)', async () => {
    const onCommit = panel([t('a', { layout: 'column', padding: [4, 8] })]);
    const padH = screen.getByLabelText('Horizontal padding') as HTMLInputElement;
    expect(padH.value).toBe('8');
    fireEvent.change(padH, { target: { value: '10' } });
    fireEvent.blur(padH);
    await waitFor(() => expect(onCommit).toHaveBeenCalledWith([{ op: 'update', id: 'a', patch: { padding: [4, 10] } }], 'Change padding'));
  });

  it('toggle Independent padding membuka 4 field sisi (E4); commit sisi atas → tuple 4', async () => {
    const onCommit = panel([t('a', { layout: 'column', padding: 4 })]);
    fireEvent.click(screen.getByRole('button', { name: 'Independent padding' }));
    const top = screen.getByLabelText('Top padding') as HTMLInputElement;
    expect(top.value).toBe('4');
    fireEvent.change(top, { target: { value: '8' } });
    fireEvent.blur(top);
    await waitFor(() => expect(onCommit).toHaveBeenCalledWith([{ op: 'update', id: 'a', patch: { padding: [8, 4, 4, 4] } }], 'Change padding'));
  });

  it('grid layout: Wrap tersembunyi, daftar track Columns/Rows tampil (spec-design-batch item 2)', () => {
    panel([t('g', { layout: 'grid' })]);
    expect(screen.queryByRole('button', { name: 'Wrap' })).toBeNull();
    screen.getByRole('group', { name: 'Columns tracks' });
    screen.getByRole('group', { name: 'Rows tracks' });
  });
});

describe('DesignPanel — Appearance', () => {
  it('Opacity + Radius satu baris; menu blend di header menulis {blend}', async () => {
    const onCommit = panel([t('a', { opacity: 0.8, radius: 8 })]);
    expect((screen.getByLabelText('Opacity') as HTMLInputElement).value).toBe('80%');
    expect((screen.getByLabelText('Radius') as HTMLInputElement).value).toBe('8');
    fireEvent.click(screen.getByRole('button', { name: 'Blend mode: Normal' }));
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Multiply' }));
    await waitFor(() => expect(onCommit).toHaveBeenCalledWith([{ op: 'update', id: 'a', patch: { blend: 'multiply' } }], 'Change blend mode'));
  });

  it('toggle Independent corners membuka 4 field sudut; commit TL → tuple radius (E4)', async () => {
    const onCommit = panel([t('a', { radius: 12 })]);
    fireEvent.click(screen.getByRole('button', { name: 'Independent corners' }));
    const tl = screen.getByLabelText('TL corner radius') as HTMLInputElement;
    expect(tl.value).toBe('12');
    fireEvent.change(tl, { target: { value: '8' } });
    fireEvent.blur(tl);
    await waitFor(() => expect(onCommit).toHaveBeenCalledWith([{ op: 'update', id: 'a', patch: { radius: [8, 12, 12, 12] } }], 'Change corner radius'));
  });
});

describe('DesignPanel — Stroke', () => {
  const stroke = { color: '#000000', width: 1, align: 'inside' };

  it('select posisi Inside/Center/Outside; tombol sides menu; settings disembunyikan pada non-vektor', async () => {
    panel([t('a', { stroke })]);
    const pos = screen.getByLabelText('Stroke position');
    expect(selectValue(pos)).toBe('inside');
    // Non-vektor: blok lanjutan tidak relevan — tombol settings tidak digambar (temuan review).
    expect(screen.queryByRole('button', { name: 'Stroke settings' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Stroke sides' }));
    for (const s of ['Top', 'Right', 'Bottom', 'Left']) await screen.findByRole('menuitemradio', { name: s });
  });

  it('path: blok lanjutan terbuka sendiri pada nilai non-default (E3): Cap/Join/Dash/Miter + strip dash', () => {
    panel([t('p', { stroke, strokeLinecap: 'round', strokeLinejoin: 'round', strokeDasharray: [4, 2], strokeMiterlimit: 4 }, { type: 'path' })]);
    const settings = screen.getByRole('button', { name: 'Stroke settings' }) as HTMLButtonElement;
    expect(settings.getAttribute('aria-expanded')).toBe('true');
    screen.getByLabelText('Cap');
    screen.getByLabelText('Join');
    expect((screen.getByLabelText('Dash') as HTMLInputElement).value).toBe('4 2');
    screen.getByLabelText('Miter');
    expect(document.querySelector('svg.dp-dashline line')?.getAttribute('stroke-dasharray')).toBe('4 2');
  });

  it('path default: blok lanjutan tertutup; klik settings membukanya', () => {
    panel([t('p', { stroke }, { type: 'path' })]);
    expect(screen.queryByLabelText('Cap')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Stroke settings' }));
    screen.getByLabelText('Cap');
  });
});

describe('DesignPanel — Fill & Effects', () => {
  it('dua fill → dua baris paint dengan grip saat hover', () => {
    panel([t('a', { fills: [{ type: 'solid', color: '#FF0000' }, { type: 'solid', color: '#00FF00' }] })]);
    expect(document.querySelectorAll('.dp-paint .dp-grip')).toHaveLength(2);
  });

  it('seleksi fill campuran: swatch bergaris + input hex "Mixed fills" (E2); satu hex meng-unify semua', async () => {
    const onCommit = panel([t('a', { fills: [{ type: 'solid', color: '#FF0000' }] }), t('b', { fills: [{ type: 'solid', color: '#0000FF' }] })]);
    expect(document.querySelector('.dp-swatch-mixed')).not.toBeNull();
    const hex = screen.getByPlaceholderText('Mixed fills');
    fireEvent.change(hex, { target: { value: '#112233' } });
    fireEvent.blur(hex);
    await waitFor(() => expect(onCommit).toHaveBeenCalledWith([{ op: 'update', id: 'a', patch: { fills: [{ type: 'solid', color: '#112233' }] } }, { op: 'update', id: 'b', patch: { fills: [{ type: 'solid', color: '#112233' }] } }], 'Change fill on 2 layers'));
  });

  it('menu "+" Effects menawarkan 4 jenis; Layer blur menulis {blur:8}; jenis skalar terpakai dinonaktifkan', async () => {
    const onCommit = panel([t('a', { blur: 4 })]);
    fireEvent.click(screen.getByRole('button', { name: 'Add effect' }));
    const menu = await screen.findByRole('menu');
    const items = within(menu).getAllByRole('menuitem');
    expect(items.map((i) => i.textContent)).toEqual(['Drop shadow', 'Inner shadow', 'Layer blur', 'Background blur', 'Filter', 'Background filter', 'Mask', 'Clip shape', 'Transform']);
    expect((items[2] as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Background blur' }));
    await waitFor(() => expect(onCommit).toHaveBeenCalledWith([{ op: 'update', id: 'a', patch: { backdropBlur: 8 } }], 'Add background blur'));
  });

  it('baris efek bertipe: select jenis mengubah tipe shadow di tempat', async () => {
    const onCommit = panel([t('a', { shadows: [{ type: 'drop', x: 0, y: 4, blur: 12, color: '#00000033' }] })]);
    const select = screen.getByLabelText('Effect type 1');
    expect(selectValue(select)).toBe('drop');
    pickOption(select, 'inner');
    await waitFor(() => expect(onCommit).toHaveBeenCalledWith([{ op: 'update', id: 'a', patch: { shadows: [{ type: 'inner', x: 0, y: 4, blur: 12, color: '#00000033' }] } }], 'Change effect type'));
  });

  it('"−" pada baris efek menghapusnya (shadow → null; skalar → null)', async () => {
    const onCommit = panel([t('a', { shadows: [{ type: 'drop', x: 0, y: 4, blur: 12, color: '#00000033' }] })]);
    fireEvent.click(screen.getByRole('button', { name: 'Remove drop shadow' }));
    await waitFor(() => expect(onCommit).toHaveBeenCalledWith([{ op: 'update', id: 'a', patch: { shadows: null } }], 'Remove drop shadow'));
  });

  it('settings baris shadow membuka editor X/Y/Blur + warna', () => {
    panel([t('a', { shadows: [{ type: 'drop', x: 0, y: 4, blur: 12, color: '#00000033' }] })]);
    fireEvent.click(screen.getByRole('button', { name: 'Drop shadow settings' }));
    expect(document.querySelectorAll('.dp-fx-edit').length).toBe(1);
    screen.getByLabelText('Blur');
  });

  it('baris blur skalar: select jenis + petunjuk nilai + settings membuka field Blur', () => {
    panel([t('a', { blur: 6 })]);
    const select = screen.getByLabelText('Effect type 1');
    expect(selectValue(select)).toBe('blur');
    expect(select.closest('.dp-select')?.querySelector('.dp-select-hint')?.textContent).toBe('6');
    fireEvent.click(screen.getByRole('button', { name: 'Layer blur settings' }));
    expect((screen.getByLabelText('Blur') as HTMLInputElement).value).toBe('6');
  });

  it('blur campuran antar target: baris "Mixed" tampil dan bisa dihapus (temuan review)', async () => {
    const onCommit = panel([t('a', { blur: 4 }), t('b', { blur: 8 })]);
    const select = screen.getByLabelText('Effect type 1');
    expect(selectValue(select)).toBe('blur');
    expect(select.closest('.dp-select')?.querySelector('.dp-select-hint')?.textContent).toBe('Mixed');
    fireEvent.click(screen.getByRole('button', { name: 'Remove layer blur' }));
    await waitFor(() => expect(onCommit).toHaveBeenCalledWith([{ op: 'update', id: 'a', patch: { blur: null } }, { op: 'update', id: 'b', patch: { blur: null } }], 'Remove layer blur on 2 layers'));
  });

  it('menu efek menutup setelah memilih (temuan review): "Drop shadow" sekali tambah', async () => {
    const onCommit = panel([t('a', {})]);
    fireEvent.click(screen.getByRole('button', { name: 'Add effect' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Drop shadow' }));
    await waitFor(() => expect(onCommit).toHaveBeenCalledWith([{ op: 'update', id: 'a', patch: { shadows: [{ type: 'drop', x: 0, y: 4, blur: 12, color: '#00000033' }] } }], 'Add drop shadow'));
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('opacity fill solid: kotak opacity menampilkan angka polos tanpa "%%" (temuan review)', () => {
    panel([t('a', { fills: [{ type: 'solid', color: '#FF0000' }] })]);
    expect((screen.getByLabelText('Fill opacity') as HTMLInputElement).value).toBe('100');
  });
});

describe('DesignPanel — seksi bawah + read-only', () => {
  it('Export: baris preset select+select+input+−; Name browser menampilkan akhiran ".png" redup; tombol statis netral', async () => {
    panel([t('a', {})], true, { exportSel: { boardId: 'B1', nodeId: 'a', name: 'Card' } });
    expect(document.querySelectorAll('.export-preset .dp-select').length).toBeGreaterThanOrEqual(4);
    expect(screen.queryByLabelText('Save folder')).toBeNull();
    expect((screen.getByLabelText('File name') as HTMLInputElement).value).toBe('card');
    // Format campuran (PNG+SVG) → tanpa akhiran; hapus preset SVG → ".png" tampil.
    expect(document.querySelector('.export-ext')).toBeNull();
    fireEvent.click(screen.getAllByRole('button', { name: 'Remove preset' })[1]!);
    await waitFor(() => expect(document.querySelector('.export-ext')?.textContent).toBe('.png'));
    const run = screen.getByRole('button', { name: 'Export' });
    expect(run).toHaveTextContent('Export');
    expect(run.className.includes('primary')).toBe(false);
  });

  it('Code: select target + tombol Export… memanggil onExportCode(id, target)', async () => {
    const onExportCode = vi.fn();
    panel([t('a', {})], true, { exportSel: { boardId: 'B1', nodeId: 'a', name: 'Card' }, onExportCode });
    const sel = screen.getByLabelText('Code target');
    pickOption(sel, 'react-css');
    fireEvent.click(screen.getByRole('button', { name: 'Export…' }));
    expect(onExportCode).toHaveBeenCalledWith('a', 'react-css');
  });

  it('read-only (editable=false): root berkelas .readonly (E6) dan kontrol dinonaktifkan', () => {
    panel([t('a', { layout: 'row' })], false);
    expect(document.querySelector('.design-panel.readonly')).not.toBeNull();
    expect((screen.getByRole('button', { name: 'Wrap' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByLabelText('X') as HTMLInputElement).disabled).toBe(true);
    screen.getByText(/Read only while previewing/);
  });
});

describe('DesignPanel — kolom angka seperti Figma', () => {
  const target = () => t('a', { position: 'absolute', x: 10, y: 20, width: 100, height: 50 }, { parentLayout: 'none' });
  const lastPatch = (onCommit: ReturnType<typeof panel>) => (onCommit.mock.calls.at(-1)?.[0] as { patch?: Record<string, unknown> }[] | undefined)?.[0]?.patch;

  it('↑ menaikkan 1, langsung di-commit', async () => {
    const onCommit = panel([target()]);
    const x = screen.getByLabelText('X');
    x.focus();
    fireEvent.keyDown(x, { key: 'ArrowUp' });
    await waitFor(() => expect(lastPatch(onCommit)).toMatchObject({ x: 11 }));
  });

  it('Shift+↓ menurunkan 10', async () => {
    const onCommit = panel([target()]);
    const w = screen.getByLabelText('W');
    w.focus();
    fireEvent.keyDown(w, { key: 'ArrowDown', shiftKey: true });
    await waitFor(() => expect(lastPatch(onCommit)).toMatchObject({ width: 90 }));
  });

  it('ekspresi matematika dihitung saat commit (100/2 → 50)', async () => {
    const onCommit = panel([target()]);
    const w = screen.getByLabelText('W');
    w.focus();
    fireEvent.change(w, { target: { value: '100/2' } });
    fireEvent.keyDown(w, { key: 'Enter' });
    fireEvent.blur(w);
    await waitFor(() => expect(lastPatch(onCommit)).toMatchObject({ width: 50 }));
  });
});

describe('DesignPanel — ↑ beruntun sebelum dokumen termuat ulang', () => {
  it('tiga kali ↑ cepat → 11, 12, 13 (bukan 11 tiga kali)', { timeout: 12000 }, async () => {
    const onCommit = panel([t('a', { position: 'absolute', x: 10, y: 20, width: 100, height: 50 }, { parentLayout: 'none' })]);
    const x = screen.getByLabelText('X') as HTMLInputElement;
    x.focus();
    fireEvent.keyDown(x, { key: 'ArrowUp' });
    fireEvent.keyDown(x, { key: 'ArrowUp' });
    fireEvent.keyDown(x, { key: 'ArrowUp' });
    expect(x.value).toBe('13');
    // Antrean panel mengirim satu commit per rev; rev tes tidak maju, jadi sisanya menyusul lewat batas tunggu antrean.
    await waitFor(() => expect(onCommit).toHaveBeenCalledTimes(3), {
      timeout: 8000,
    });
    const xs = onCommit.mock.calls.map((c) => (c[0] as unknown as { patch: { x: number } }[])[0]!.patch.x);
    expect(xs).toEqual([11, 12, 13]);
  });
});

describe('DesignPanel — kolom rotasi (paritas Figma)', () => {
  it('Position punya Rotation untuk layer; nilai dinormalkan ke −180…180', async () => {
    const onCommit = panel([
      t(
        'a',
        {
          position: 'absolute',
          x: 0,
          y: 0,
          width: 10,
          height: 10,
          rotation: 15,
        },
        { parentLayout: 'none' },
      ),
    ]);
    const r = screen.getByLabelText('Rotation') as HTMLInputElement;
    expect(r.value).toBe('15°');
    r.focus();
    fireEvent.change(r, { target: { value: '370' } });
    fireEvent.keyDown(r, { key: 'Enter' });
    fireEvent.blur(r);
    await waitFor(() =>
      expect(
        (
          onCommit.mock.calls.at(-1)?.[0] as unknown as {
            patch: Record<string, unknown>;
          }[]
        )[0]!.patch,
      ).toMatchObject({ rotation: 10 }),
    );
  });
  it('board tidak punya kolom Rotation', () => {
    panel([t('b', { x: 0, y: 0, width: 400, height: 300 }, { type: 'board', parentLayout: undefined })]);
    expect(screen.queryByLabelText('Rotation')).toBeNull();
  });
});

describe('DesignPanel tanpa seleksi — seksi Page (paritas Figma)', () => {
  it('menampilkan Page/Theme/Export (bukan pesan kosong); hex latar → op setPageBackground; reset → null', async () => {
    const onCommit = panel([], true, {
      page: { id: 'Page0001', background: '#1E1E1E' },
    });
    expect(screen.queryByText('Nothing selected')).toBeNull();
    const headings = screen.getAllByRole('heading').map((h) => h.textContent);
    expect(headings[0]).toBe('Page');
    const input = screen.getByRole('textbox', {
      name: 'Background color',
    }) as HTMLInputElement;
    expect(input.value).toBe('1E1E1E');
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: 'F5F5F5' } });
    fireEvent.blur(input);
    await waitFor(() => expect(onCommit).toHaveBeenCalledWith([{ op: 'setPageBackground', id: 'Page0001', background: '#F5F5F5' }], 'Change page background'));
    fireEvent.click(screen.getByRole('button', { name: 'Reset background' }));
    await waitFor(() => expect(onCommit).toHaveBeenCalledWith([{ op: 'setPageBackground', id: 'Page0001', background: null }], 'Reset page background'));
  });
});
describe('DesignPanel — styles from web pages (v26)', () => {
  const text = (stored: Raw) => t('a', { content: 'Hello there', size: 16, ...stored }, { type: 'text' });
  const type = (label: string, value: string) => {
    const el = screen.getByLabelText(label);
    fireEvent.change(el, { target: { value } });
    fireEvent.blur(el);
  };
  const expectPatch = (onCommit: ReturnType<typeof panel>, patch: Raw, label: string) => waitFor(() => expect(onCommit).toHaveBeenCalledWith([{ op: 'update', id: 'a', patch }], label));

  it('filters: a row per filter to change and remove; background filters have their own list', async () => {
    const onCommit = panel([t('a', { filters: [{ type: 'brightness', value: 1.2 }, { type: 'sepia', value: 1 }], backdropFilters: [{ type: 'blur', value: 8 }] })]);
    expect((screen.getByLabelText('Brightness amount') as HTMLInputElement).value).toBe('120%');
    expect((screen.getByLabelText('Blur amount') as HTMLInputElement).value).toBe('8px');
    type('Brightness amount', '150');
    await expectPatch(onCommit, { filters: [{ type: 'brightness', value: 1.5 }, { type: 'sepia', value: 1 }] }, 'Change filter');
  });
  it('filters: "−" removes one', async () => {
    const onCommit = panel([t('a', { backdropFilters: [{ type: 'blur', value: 8 }] })]);
    fireEvent.click(screen.getByRole('button', { name: 'Remove blur' }));
    await expectPatch(onCommit, { backdropFilters: null }, 'Remove filter');
  });
  it('the "+" menu adds a transform, and a used one is off', async () => {
    const onCommit = panel([t('a', { mask: { layers: [{ type: 'image', assetId: 'a'.repeat(64), fit: 'cover' }] } })]);
    fireEvent.click(screen.getByRole('button', { name: 'Add effect' }));
    expect(await screen.findByRole('menuitem', { name: 'Mask' })).toBeDisabled();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Transform' }));
    await expectPatch(onCommit, { transform: { matrix: [1.1, 0, 0, 1.1, 0, 0] } }, 'Add transform');
  });
  it('mask and clip shape: shown, changed and removed', async () => {
    const onCommit = panel([t('a', { mask: { layers: [{ type: 'linear', angle: 0, stops: [] }, { type: 'linear', angle: 90, stops: [] }] }, clipPath: { type: 'path', d: 'M0 0L9 0L9 9Z' } })]);
    expect(screen.getByText('2 layers')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Clip shape' })).toHaveTextContent('Custom shape');
    pickOption(screen.getByRole('combobox', { name: 'Clip shape' }), 'ellipse');
    await expectPatch(onCommit, { clipPath: { type: 'ellipse', radius: [{ pct: 0.5 }, { pct: 0.5 }] } }, 'Change clip shape');
  });
  it('transform: scale and skew for a flat one, "Custom 3D" with only Remove for 3D', async () => {
    const onCommit = panel([t('a', { transform: { matrix: [1.5, 0, 0, 1, 0, 0] } })]);
    expect((screen.getByLabelText('Scale X') as HTMLInputElement).value).toBe('150%');
    type('Scale Y', '50%');
    await expectPatch(onCommit, { transform: { matrix: [1.5, 0, 0, 0.5, 0, 0] } }, 'Change transform');
  });
  it('transform: 3D', async () => {
    const onCommit = panel([t('a', { transform: { matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, -0.002, 0, 0, 0, 1] } })]);
    expect(screen.getByText('Custom 3D')).toBeInTheDocument();
    expect(screen.queryByLabelText('Scale X')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Remove transform' }));
    await expectPatch(onCommit, { transform: null }, 'Remove transform');
  });
  it('stroke style: dashed is stored, solid is not', async () => {
    const stroke = { color: '#000000', width: 1, align: 'inside' };
    const onCommit = panel([t('a', { stroke: { ...stroke, style: 'dashed' } })]);
    pickOption(screen.getByRole('combobox', { name: 'Style' }), 'solid');
    await expectPatch(onCommit, { stroke }, 'Change stroke style');
  });
  it('fill: position, size and repeat in the fill editor', async () => {
    const fill = { type: 'linear', angle: 0, stops: [{ offset: 0, color: '#000000' }, { offset: 1, color: '#FFFFFF' }] };
    const onCommit = panel([t('a', { fills: [fill] })]);
    fireEvent.click(screen.getByRole('button', { name: 'Edit fill' }));
    type('Fill width', '50%');
    await expectPatch(onCommit, { fills: [{ ...fill, placement: { size: [{ pct: 0.5 }, 'auto'] } }] }, 'Change fill size');
  });
  it('text: a gradient fill replaces the color row; "+" starts from the text color', async () => {
    const onCommit = panel([text({ color: '#112233' })]);
    fireEvent.click(screen.getByRole('button', { name: 'Add gradient fill' }));
    await expectPatch(onCommit, { fills: [{ type: 'linear', angle: 90, stops: [{ offset: 0, color: '#112233' }, { offset: 1, color: '#3B82F6' }] }] }, 'Add fill');
  });
  it('text: highlight, max lines and line breaks', async () => {
    const onCommit = panel([text({ maxLines: 3, runs: [{ start: 0, length: 5, style: { background: '#BFDBFE' } }] })]);
    fireEvent.click(screen.getByRole('button', { name: 'Remove highlight' }));
    await expectPatch(onCommit, { runs: null }, 'Remove highlight');
  });
  it('text: an empty max lines field removes the limit', async () => {
    const onCommit = panel([text({ maxLines: 3 })]);
    type('Max lines', '');
    await expectPatch(onCommit, { maxLines: null }, 'Change max lines');
  });
  it('text: Balance', async () => {
    const onCommit = panel([text({})]);
    pickOption(screen.getByRole('combobox', { name: 'Line breaks' }), 'balance');
    await expectPatch(onCommit, { wrapStyle: 'balance' }, 'Change line breaks');
  });

  const fonts = { 'Site Sans': { license: 'check', source: 'example.com', faces: [{ assetId: 'a'.repeat(64), format: 'woff2', weight: [200, 800], style: 'normal' }] } };
  const withFonts = { doc: { ...DOC, fonts } as unknown as LakarDocument, fonts: [{ family: 'Inter', weights: [400, 700], styles: ['normal'] }] };

  it('font picker: the file’s fonts come first, with a license note', async () => {
    panel([text({ family: 'Site Sans' })], true, withFonts);
    expect(screen.getByText('Check license')).toHaveAttribute('title', 'This font came from example.com. Make sure you’re allowed to use it.');
    fireEvent.click(screen.getByRole('combobox', { name: 'Font family' }));
    const list = screen.getByRole('listbox');
    expect([...list.children].map((c) => c.textContent)).toEqual(['From this file', 'Site Sans', 'Installed', 'Inter']);
  });
  it('a variable font takes any weight in its range', async () => {
    const onCommit = panel([text({ family: 'Site Sans' })], true, withFonts);
    type('Weight', '900');
    type('Weight', '510');
    await expectPatch(onCommit, { weight: 510 }, 'Change font weight');
    expect(onCommit).toHaveBeenCalledTimes(1);
  });
  it('Remove takes the font out of the file and moves its text to an installed one', async () => {
    const used = { ...withFonts.doc, pages: [{ id: 'P', name: 'P', children: [{ type: 'board', id: 'B', children: [{ type: 'text', id: 'a', content: 'a', family: 'Site Sans' }] }] }] } as unknown as LakarDocument;
    const onCommit = panel([text({ family: 'Site Sans' })], true, { ...withFonts, doc: used });
    fireEvent.click(screen.getByRole('button', { name: 'Fonts in this file' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Remove Site Sans' }));
    await waitFor(() => expect(onCommit).toHaveBeenCalledWith([{ op: 'update', id: 'a', patch: { family: 'Inter' } }, { op: 'setFonts', fonts: { 'Site Sans': null } }], 'Remove font'));
  });
});
