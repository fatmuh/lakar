// Pemilih ikon (Insert icon / Change icon): ikon milik file ini di atas, lalu hasil cari katalog lewat /icons/search.
// SVG sendiri ditambahkan dengan tombol, tempel, atau seret ke dialog (spec-custom-icons); "Manage" membuka daftar
// untuk mengganti nama, mengganti SVG, dan menghapus.
import { useEffect, useRef, useState, type ClipboardEvent, type DragEvent } from 'react';
import type { CustomIcon, DocOp, LakarDocument } from '@lakar/schema';
import { searchCustomIcons } from '@lakar/schema';
import { iconNameFrom } from '@lakar/codegen/svg-import';
import { api, errorText, iconPreviewUrl, type IconResult } from './api';
import { addIconBatches, iconUsage, importIcons, importSummary, isSvgText, type IconSource, type IconTable } from './customIcons';
import { Icon } from './icons';
import { Modal } from './NewFileDialog';

export type PickedIcon = { lib: string; icon: string };

/** Gambar ikon milik file; ikon satu warna mengikuti warna teks. */
export function CustomIconImage({ icon, size }: { icon: CustomIcon; size: number }) {
  return (
    <svg viewBox={icon.viewBox.join(' ')} width={size} height={size} fill="none" overflow="visible" aria-hidden="true" focusable="false">
      {icon.paths.map((p, i) => (
        <path
          key={i}
          d={p.d}
          fill={p.fill ?? 'none'}
          fillRule={p.fillRule}
          fillOpacity={p.fillOpacity}
          stroke={p.stroke}
          strokeWidth={p.strokeWidth}
          strokeLinecap={p.strokeLinecap}
          strokeLinejoin={p.strokeLinejoin}
          strokeMiterlimit={p.strokeMiterlimit}
          strokeDasharray={p.strokeDasharray?.join(' ')}
          strokeDashoffset={p.strokeDashoffset}
          strokeOpacity={p.strokeOpacity}
          opacity={p.opacity}
        />
      ))}
    </svg>
  );
}

const svgFiles = (files: FileList | null | undefined) => [...(files ?? [])].filter((f) => /\.svg$/i.test(f.name) || f.type === 'image/svg+xml');
const readFiles = (files: readonly File[]): Promise<IconSource[]> => Promise.all(files.map(async (f) => ({ name: f.name, svg: await f.text() })));

type Note = { text: string; error: boolean };

export function IconPicker({
  title,
  doc,
  editable,
  onPick,
  onCommit,
  onClose,
}: {
  title: string;
  doc: LakarDocument;
  /** false = file hanya bisa dibaca: tanpa tambah dan kelola. */
  editable: boolean;
  onPick: (icon: PickedIcon) => void;
  onCommit: (ops: DocOp[], description: string) => Promise<boolean>;
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const [state, setState] = useState<{ loading: boolean; results: IconResult[]; error?: string }>({ loading: true, results: [] });
  const [note, setNote] = useState<Note | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [managing, setManaging] = useState(false);
  const [over, setOver] = useState(false);
  const seq = useRef(0);
  const fileInput = useRef<HTMLInputElement>(null);
  const icons: IconTable = doc.icons ?? {};
  const own = searchCustomIcons(doc, query);
  const count = Object.keys(icons).length;

  useEffect(() => {
    const q = query.trim() || 'star';
    const n = ++seq.current;
    setState((s) => ({ ...s, loading: true }));
    const t = setTimeout(() => {
      api.iconSearch(q).then(
        (results) => n === seq.current && setState({ loading: false, results }),
        (e) => n === seq.current && setState({ loading: false, results: [], error: errorText(e) }),
      );
    }, 150);
    return () => clearTimeout(t);
  }, [query]);

  const add = async (sources: readonly IconSource[]) => {
    if (!sources.length || busy || !editable) return;
    const r = importIcons(sources, icons);
    const names = Object.keys(r.icons);
    if (names.length) {
      setBusy(true);
      for (const ops of addIconBatches(r.icons)) {
        if (!(await onCommit(ops, names.length === 1 ? `Add icon ${names[0]}` : `Add ${names.length} icons`))) {
          setBusy(false);
          setNote({ text: 'The icons weren’t saved. Try again.', error: true });
          return;
        }
      }
      setBusy(false);
      // Ikon baru harus terlihat, bukan tersaring pencarian lama.
      setQuery('');
    }
    setNote(importSummary(r));
  };

  const onPaste = (e: ClipboardEvent) => {
    const files = svgFiles(e.clipboardData.files);
    const text = e.clipboardData.getData('text/plain');
    if (!files.length && !isSvgText(text)) return;
    e.preventDefault();
    e.stopPropagation();
    void (files.length ? readFiles(files) : Promise.resolve([{ name: undefined, svg: text }])).then(add);
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setOver(false);
    const files = svgFiles(e.dataTransfer.files);
    if (files.length) void readFiles(files).then(add);
    else if (e.dataTransfer.files.length) setNote({ text: 'Only SVG files can be added as icons.', error: true });
  };
  const pickFirst = () => {
    const first = own[0] ?? state.results[0];
    if (first) onPick({ lib: first.lib, icon: first.aliasOf ?? first.icon });
  };

  return (
    <Modal label={title} onClose={onClose} className="icon-picker">
      <div
        className={`icon-picker-body${over ? ' over' : ''}`}
        onPaste={editable ? onPaste : undefined}
        onDragOver={(e) => {
          if (!editable || !e.dataTransfer.types.includes('Files')) return;
          e.preventDefault();
          e.stopPropagation();
          setOver(true);
        }}
        onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setOver(false)}
        onDrop={editable ? onDrop : undefined}
      >
        <div className="icon-picker-head">
          <h2>{title}</h2>
          {editable && (
            <button type="button" className="btn" disabled={busy} onClick={() => fileInput.current?.click()}>
              <Icon name="upload" size={14} />
              Add SVG
            </button>
          )}
          <input
            ref={fileInput}
            type="file"
            accept=".svg,image/svg+xml"
            multiple
            hidden
            aria-label="SVG files"
            onChange={(e) => {
              const files = svgFiles(e.currentTarget.files);
              e.currentTarget.value = '';
              void readFiles(files).then(add);
            }}
          />
        </div>
        <label className="icon-search">
          <Icon name="search" size={14} />
          <input
            data-autofocus
            value={query}
            placeholder="Search icons and brand logos"
            aria-label="Search icons"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && pickFirst()}
          />
        </label>
        {note && (
          <p className={`icon-note${note.error ? ' error' : ''}`} role={note.error ? 'alert' : 'status'}>
            {note.text}
          </p>
        )}
        <div className="icon-results">
          {own.length > 0 && (
            <>
              <div className="icon-section">
                <h3>In this file</h3>
                {editable && (
                  <button type="button" className="link-btn" onClick={() => setManaging(!managing)}>
                    {managing ? 'Done' : 'Manage'}
                  </button>
                )}
              </div>
              {managing ? (
                <ManageIcons names={own.map((m) => m.icon)} icons={icons} usage={iconUsage(doc)} onCommit={onCommit} onNote={setNote} />
              ) : (
                <div className="icon-grid" role="listbox" aria-label="Icons in this file">
                  {own.map(({ icon }) => (
                    <button key={icon} type="button" role="option" aria-selected={false} className="icon-cell own" title={icon} onClick={() => onPick({ lib: 'custom', icon })}>
                      <CustomIconImage icon={icons[icon]!} size={22} />
                      <span>{icon}</span>
                    </button>
                  ))}
                </div>
              )}
            </>
          )}
          {!managing && (
            <>
              {own.length > 0 && (
                <div className="icon-section">
                  <h3>Library</h3>
                </div>
              )}
              <div className="icon-grid" role="listbox" aria-label="Icons" aria-busy={state.loading}>
                {state.error ? (
                  <div className="muted-note">{state.error}</div>
                ) : !state.loading && state.results.length === 0 ? (
                  <div className="muted-note">{own.length ? 'No library icons match.' : `No icons match “${query.trim()}”.`}</div>
                ) : (
                  state.results.map((r) => {
                    const icon = r.aliasOf ?? r.icon;
                    return (
                      <button key={`${r.lib}:${r.icon}`} type="button" role="option" aria-selected={false} className="icon-cell" title={`${r.lib} / ${icon}`} onClick={() => onPick({ lib: r.lib, icon })}>
                        <img src={iconPreviewUrl(r.lib, icon)} alt="" width={22} height={22} draggable={false} />
                        <span>{icon}</span>
                      </button>
                    );
                  })
                )}
              </div>
            </>
          )}
        </div>
        <div className="icon-picker-foot">
          <span className="muted-note">{editable && (count === 0 ? 'Paste or drop an SVG here to use your own icon.' : '')}</span>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
        </div>
      </div>
    </Modal>
  );
}

/** Daftar kelola: nama (hanya selama belum dipakai), jumlah pemakaian, ganti SVG, hapus. */
function ManageIcons({ names, icons, usage, onCommit, onNote }: { names: readonly string[]; icons: IconTable; usage: ReadonlyMap<string, number>; onCommit: (ops: DocOp[], description: string) => Promise<boolean>; onNote: (note: Note | undefined) => void }) {
  const fileInput = useRef<HTMLInputElement>(null);
  const replacing = useRef<string | undefined>(undefined);
  const rename = (from: string, raw: string): string => {
    const text = raw.trim();
    if (!text || text === from) return from;
    const to = iconNameFrom(text, (n) => n !== from && Object.hasOwn(icons, n));
    if (to !== from) void onCommit([{ op: 'setIcons', icons: { [from]: null, [to]: icons[from]! } }], `Rename icon to ${to}`);
    return to;
  };
  const replace = async (file: File | undefined) => {
    const name = replacing.current;
    if (!file || !name) return;
    const r = importIcons([{ name: file.name, svg: await file.text() }], {});
    const next = Object.values(r.icons)[0];
    if (!next) onNote(importSummary(r));
    else if (await onCommit([{ op: 'setIcons', icons: { [name]: next } }], `Replace icon ${name}`)) onNote({ text: `Replaced ${name}.`, error: false });
  };
  return (
    <>
      <ul className="icon-manage">
        {names.map((name) => {
          const used = usage.get(name) ?? 0;
          const usedText = `Used by ${used} ${used === 1 ? 'layer' : 'layers'}`;
          return (
            <li key={name}>
              <CustomIconImage icon={icons[name]!} size={20} />
              {used ? (
                <span className="icon-manage-name" title="Icons in use keep their name">
                  {name}
                </span>
              ) : (
                <input
                  className="icon-manage-name"
                  defaultValue={name}
                  aria-label={`Name of ${name}`}
                  spellCheck={false}
                  onBlur={(e) => (e.currentTarget.value = rename(name, e.currentTarget.value))}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') e.currentTarget.blur();
                    else if (e.key === 'Escape') {
                      e.stopPropagation();
                      e.nativeEvent.stopPropagation();
                      e.currentTarget.value = name;
                      e.currentTarget.blur();
                    }
                  }}
                />
              )}
              <span className="icon-manage-use">{used ? usedText : 'Not used'}</span>
              <button
                type="button"
                className="dp-icon-btn"
                title="Replace SVG"
                aria-label={`Replace the SVG of ${name}`}
                onClick={() => {
                  replacing.current = name;
                  fileInput.current?.click();
                }}
              >
                <Icon name="upload" size={14} />
              </button>
              <button
                type="button"
                className="dp-icon-btn"
                title={used ? `${usedText}, so it can’t be deleted` : 'Delete icon'}
                aria-label={`Delete ${name}`}
                disabled={used > 0}
                onClick={() => void onCommit([{ op: 'setIcons', icons: { [name]: null } }], `Delete icon ${name}`)}
              >
                <Icon name="trash" size={14} />
              </button>
            </li>
          );
        })}
      </ul>
      <input
        ref={fileInput}
        type="file"
        accept=".svg,image/svg+xml"
        hidden
        aria-label="Replacement SVG"
        onChange={(e) => {
          const file = e.currentTarget.files?.[0];
          e.currentTarget.value = '';
          void replace(file);
        }}
      />
    </>
  );
}
