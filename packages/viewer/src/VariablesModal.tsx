// Variables manager (Figma "Local variables" parity): Collections + Groups on the left, variable table per group with
// one column per mode on the right, "Create variable" at the bottom, Import JSON (DTCG / Tokens Studio / plain JSON) at the top.
// Collections/groups are derived from dotted token names (variablesModel.ts); each edit = one commit through the same
// queue as the Theme section (per window undo/History).
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { TOKEN_TYPES, type DocOp, type LakarDocument, type TokenType } from '@lakar/schema';
import type { ToastState } from './AddLayer';
import { dtcgImportPlan } from './dtcgImport';
import { Icon } from './icons';
import { CellInput, TokenSwatch, useCommitQueue } from './ThemeSection';
import { addModeOps, addTokenOps, cellOf, deleteTokenOps, modeLabel, renameModeOps, renameTokenOps, setCellOps, TYPE_META, type ThemeDoc } from './themeModel';
import { tokenSegment } from './tokenJson';
import { collections, groupLabel, groups, joinName, leafOf, newVariableName, renamePrefixOps, sections, segLabel } from './variablesModel';

type Commit = (ops: DocOp[], description: string) => Promise<boolean>;

type Editing =
  | { kind: 'cell'; name: string; mode: string | undefined }
  | { kind: 'name'; name: string }
  | { kind: 'collection'; key: string }
  | { kind: 'group'; key: string }
  | { kind: 'mode'; mode: string | undefined }
  | { kind: 'new-collection' }
  | undefined;

export function VariablesModal({
  doc,
  rev,
  editable,
  onCommit,
  onClose,
  onToast,
}: {
  doc: LakarDocument;
  rev: number;
  editable: boolean;
  onCommit: Commit;
  onClose: () => void;
  onToast?: ((t: ToastState) => void) | undefined;
}) {
  const theme = doc as unknown as ThemeDoc;
  const tokens = theme.tokens ?? {};
  const modes = theme.tokenModes ?? [];
  const run = useCommitQueue(theme, rev, editable, onCommit);
  /** Empty collections made by the user (no variables yet; gone if the modal closes without filling them). */
  const [extra, setExtra] = useState<string[]>([]);
  const cols = useMemo(() => collections(tokens, extra), [tokens, extra]);
  const [collection, setCollection] = useState<string>(() => cols[0]?.key ?? '');
  const current = cols.some((c) => c.key === collection) ? collection : (cols[0]?.key ?? '');
  const [group, setGroup] = useState<string | undefined>(undefined);
  const groupRows = useMemo(() => groups(tokens, current), [tokens, current]);
  const activeGroup = group && groupRows.some((g) => g.key === group) ? group : undefined;
  const [search, setSearch] = useState('');
  const list = useMemo(() => sections(tokens, current, activeGroup, search), [tokens, current, activeGroup, search]);
  const [editing, setEditing] = useState<Editing>(undefined);
  const [typeMenu, setTypeMenu] = useState(false);
  const [importMenu, setImportMenu] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  // Initial focus on the dialog (once) so Escape works right away.
  useEffect(() => dialog.current?.focus(), []);
  const importInto = useRef<'collection' | 'keep'>('keep');
  const columns: readonly (string | undefined)[] = modes.length ? modes : [undefined];
  const total = cols.find((c) => c.key === current)?.count ?? 0;

  const submit = (build: (d: ThemeDoc) => ReturnType<typeof setCellOps>) => {
    const b = build(theme);
    if ('error' in b) return b.error;
    run(build);
    return undefined;
  };

  const createVariable = (type: TokenType) => {
    setTypeMenu(false);
    const name = newVariableName(tokens, current, activeGroup ?? '');
    if (submit((d) => addTokenOps(d.tokens, name, type))) return;
    setExtra((e) => e.filter((x) => x !== current));
    setEditing({ kind: 'name', name });
  };

  const onFile = (f: File | undefined) => {
    if (!f) return;
    void f.text().then((text) => {
      const into = importInto.current === 'collection' ? current || tokenSegment(f.name.replace(/\.(tokens\.)?json$/i, '')) : undefined;
      const plan = dtcgImportPlan(doc, text, into ? { collection: into } : {});
      if (plan.error || !plan.ops.length) {
        onToast?.({
          message: plan.error ?? 'No variables to import.',
          kind: 'error',
        });
        return;
      }
      void onCommit(plan.ops, plan.label).then((ok) => {
        if (!ok) return;
        const n = plan.counts.new + plan.counts.update;
        onToast?.({
          message: `Imported ${n} ${n === 1 ? 'variable' : 'variables'}${plan.counts.skipped ? ` · ${plan.counts.skipped} skipped` : ''}`,
          kind: 'info',
        });
        if (into) setCollection(into);
      });
    });
  };

  const valueCell = (name: string, mode: string | undefined) => {
    const def = tokens[name]!;
    const cell = cellOf(def, mode, modes);
    const text = TYPE_META[def.type].format(cell.value);
    const isEditing = editing?.kind === 'cell' && editing.name === name && editing.mode === mode;
    return (
      <td key={mode ?? '-'} className={`vars-cell${cell.inherited ? ' inherited' : ''}`}>
        <div className="vars-cell-inner">
          {def.type === 'color' && (
            <TokenSwatch
              color={String(cell.value)}
              disabled={!editable}
              label={`${leafOf(name)} color`}
              onPick={(hex) => run((d) => setCellOps(d.tokens, name, mode, hex, modes))}
            />
          )}
          {isEditing ? (
            <CellInput
              initial={text}
              label={`${name} value`}
              onSubmit={(t) => submit((d) => setCellOps(d.tokens, name, mode, t, modes))}
              onClose={() => setEditing(undefined)}
            />
          ) : (
            <button
              type="button"
              className="vars-value"
              disabled={!editable}
              aria-label={`Edit ${name}${mode ? ` (${modeLabel(mode)})` : ''}`}
              onClick={() => setEditing({ kind: 'cell', name, mode })}
            >
              {text}
            </button>
          )}
        </div>
      </td>
    );
  };

  return createPortal(
    <div className="vars-backdrop" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        className="vars-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Variables"
        tabIndex={-1}
        ref={dialog}
        onKeyDown={(e) => {
          // Escape from the color picker (a portal, still bubbles through the React tree) only closes the picker.
          if ((e.target as HTMLElement).closest?.('.color-picker')) return;
          if (e.key === 'Escape' && !editing && !typeMenu && !importMenu) {
            e.stopPropagation();
            onClose();
          } else if (e.key === 'Escape') {
            e.stopPropagation();
            setTypeMenu(false);
            setImportMenu(false);
          }
        }}
      >
        <aside className="vars-side">
          <div className="vars-side-head">
            <span>Collections</span>
            <button
              type="button"
              className="vars-icon-btn"
              aria-label="New collection"
              title="New collection"
              disabled={!editable}
              onClick={() => setEditing({ kind: 'new-collection' })}
            >
              <Icon name="plus" size={13} />
            </button>
          </div>
          <ul className="vars-list" aria-label="Collections">
            {cols.map((c) => (
              <li key={c.key || '-'}>
                {editing?.kind === 'collection' && editing.key === c.key ? (
                  <CellInput
                    initial={c.key}
                    label="Collection name"
                    onSubmit={(t) => {
                      const to = tokenSegment(t);
                      if (!to) return 'Enter a collection name.';
                      if (!c.count) {
                        setExtra((e) => e.map((x) => (x === c.key ? to : x)));
                        setCollection(to);
                        return undefined;
                      }
                      const err = submit((d) => renamePrefixOps(d.tokens, c.key, to, 'collection'));
                      if (!err) setCollection(to);
                      return err;
                    }}
                    onClose={() => setEditing(undefined)}
                  />
                ) : (
                  <button
                    type="button"
                    className={`vars-item${c.key === current ? ' active' : ''}`}
                    aria-current={c.key === current ? 'true' : undefined}
                    onClick={() => {
                      setCollection(c.key);
                      setGroup(undefined);
                    }}
                    onDoubleClick={() => editable && c.key && setEditing({ kind: 'collection', key: c.key })}
                    title={c.key ? 'Double-click to rename' : undefined}
                  >
                    <span>{c.label}</span>
                    <span className="vars-count">{c.count}</span>
                  </button>
                )}
              </li>
            ))}
            {editing?.kind === 'new-collection' && (
              <li>
                <CellInput
                  initial=""
                  placeholder="Collection name"
                  label="New collection name"
                  submitUnchanged
                  onSubmit={(t) => {
                    const key = tokenSegment(t);
                    if (!key) return 'Enter a collection name.';
                    if (cols.some((c) => c.key === key)) return `${segLabel(key)} already exists.`;
                    setExtra((e) => [...e, key]);
                    setCollection(key);
                    setGroup(undefined);
                    return undefined;
                  }}
                  onClose={() => setEditing(undefined)}
                />
              </li>
            )}
            {!cols.length && editing?.kind !== 'new-collection' && <li className="vars-empty-side">No collections yet</li>}
          </ul>
          <div className="vars-side-head">
            <span>Groups</span>
          </div>
          <ul className="vars-list" aria-label="Groups">
            <li>
              <button type="button" className={`vars-item${activeGroup === undefined ? ' active' : ''}`} onClick={() => setGroup(undefined)}>
                <span>All</span>
                <span className="vars-count">{total}</span>
              </button>
            </li>
            {groupRows.map((g) => (
              <li key={g.key}>
                {editing?.kind === 'group' && editing.key === g.key ? (
                  <CellInput
                    initial={g.key.slice(g.key.lastIndexOf('.') + 1)}
                    label="Group name"
                    onSubmit={(t) => {
                      const seg = tokenSegment(t);
                      if (!seg) return 'Enter a group name.';
                      const parent = g.key.includes('.') ? g.key.slice(0, g.key.lastIndexOf('.')) : '';
                      const from = joinName(current, '', g.key);
                      const to = joinName(current, parent, seg);
                      const err = submit((d) => renamePrefixOps(d.tokens, from, to, 'group'));
                      if (!err) setGroup(parent ? `${parent}.${seg}` : seg);
                      return err;
                    }}
                    onClose={() => setEditing(undefined)}
                  />
                ) : (
                  <button
                    type="button"
                    className={`vars-item${activeGroup === g.key ? ' active' : ''}`}
                    style={{ paddingLeft: 16 + g.depth * 12 }}
                    onClick={() => setGroup(g.key)}
                    onDoubleClick={() => editable && setEditing({ kind: 'group', key: g.key })}
                    title="Double-click to rename"
                  >
                    <span>{g.label}</span>
                    <span className="vars-count">{g.count}</span>
                  </button>
                )}
              </li>
            ))}
          </ul>
        </aside>

        <section className="vars-main">
          <header className="vars-head">
            <h2>
              {segLabel(current)}
              {activeGroup ? ` / ${groupLabel(activeGroup)}` : ''}
            </h2>
            <label className="vars-search">
              <Icon name="search" size={13} />
              <input value={search} placeholder="Search" aria-label="Search variables" onChange={(e) => setSearch(e.target.value)} />
            </label>
            <div className="vars-menu-anchor">
              <button
                type="button"
                className="vars-btn"
                disabled={!editable}
                aria-haspopup="menu"
                aria-expanded={importMenu}
                onClick={() => setImportMenu((o) => !o)}
              >
                <Icon name="upload" size={13} />
                Import JSON
              </button>
              {importMenu && (
                <div className="vars-menu" role="menu">
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      importInto.current = 'keep';
                      setImportMenu(false);
                      file.current?.click();
                    }}
                  >
                    Keep file structure
                    <small>Top-level groups become collections</small>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      importInto.current = 'collection';
                      setImportMenu(false);
                      file.current?.click();
                    }}
                  >
                    {current ? `Into ${segLabel(current)}` : 'Into a new collection'}
                    <small>{current ? 'Groups from the file go inside this collection' : 'Named after the file'}</small>
                  </button>
                </div>
              )}
              <input
                ref={file}
                type="file"
                accept=".json,application/json"
                hidden
                aria-label="Variables JSON file"
                onChange={(e) => {
                  onFile(e.target.files?.[0]);
                  e.target.value = '';
                }}
              />
            </div>
            <button type="button" className="vars-icon-btn" aria-label="Close variables" title="Close" onClick={onClose}>
              <Icon name="x" size={14} />
            </button>
          </header>

          <div className="vars-table-wrap">
            <table className="vars-table">
              <thead>
                <tr>
                  <th className="vars-name-col">Name</th>
                  {columns.map((m) => (
                    <th key={m ?? '-'}>
                      {editing?.kind === 'mode' && editing.mode === m && m ? (
                        <CellInput
                          initial={m}
                          label="Mode name"
                          onSubmit={(t) => submit((d) => renameModeOps(d, m, t))}
                          onClose={() => setEditing(undefined)}
                        />
                      ) : (
                        <button
                          type="button"
                          className="vars-mode"
                          disabled={!editable || !m}
                          onDoubleClick={() => m && setEditing({ kind: 'mode', mode: m })}
                          title={m ? 'Double-click to rename' : undefined}
                        >
                          {m ? modeLabel(m) : 'Default'}
                        </button>
                      )}
                    </th>
                  ))}
                  <th className="vars-add-col">
                    {editing?.kind === 'mode' && editing.mode === undefined ? (
                      <CellInput
                        initial=""
                        placeholder="Mode name"
                        label="New mode name"
                        submitUnchanged
                        onSubmit={(t) => submit((d) => addModeOps(d, t))}
                        onClose={() => setEditing(undefined)}
                      />
                    ) : (
                      <button
                        type="button"
                        className="vars-icon-btn"
                        aria-label="Add mode"
                        title="Add mode"
                        disabled={!editable}
                        onClick={() => setEditing({ kind: 'mode', mode: undefined })}
                      >
                        <Icon name="plus" size={13} />
                      </button>
                    )}
                  </th>
                </tr>
              </thead>
              <tbody>
                {list.map((s) => (
                  <GroupRows key={s.group || '-'} label={s.group ? groupLabel(s.group) : undefined} span={columns.length + 2}>
                    {s.rows.map(({ name, def }) => (
                      <tr key={name} className="vars-row">
                        <td className="vars-name-col">
                          <div className="vars-cell-inner">
                            <span className="vars-type" title={TYPE_META[def.type].label}>
                              <Icon name={TYPE_META[def.type].icon} size={12} />
                            </span>
                            {editing?.kind === 'name' && editing.name === name ? (
                              <CellInput
                                initial={leafOf(name)}
                                label="Variable name"
                                onSubmit={(t) => {
                                  const leaf = tokenSegment(t);
                                  if (!leaf) return 'Enter a name.';
                                  return submit((d) => renameTokenOps(d.tokens, name, joinName(current, s.group, leaf)));
                                }}
                                onClose={() => setEditing(undefined)}
                              />
                            ) : (
                              <button
                                type="button"
                                className="vars-name"
                                disabled={!editable}
                                onDoubleClick={() => setEditing({ kind: 'name', name })}
                                title={`${name} · double-click to rename`}
                              >
                                {leafOf(name)}
                              </button>
                            )}
                          </div>
                        </td>
                        {columns.map((m) => valueCell(name, m))}
                        <td className="vars-add-col">
                          <button
                            type="button"
                            className="vars-icon-btn vars-delete"
                            aria-label={`Delete ${name}`}
                            title="Delete variable"
                            disabled={!editable}
                            onClick={() => run((d) => deleteTokenOps(d, name))}
                          >
                            <Icon name="trash" size={12} />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </GroupRows>
                ))}
              </tbody>
            </table>
            {!list.length && (
              <div className="vars-empty">
                {search
                  ? 'No variables match your search.'
                  : current || cols.length
                    ? 'This collection has no variables yet. Create one or import a JSON file.'
                    : 'No variables yet. Create a collection, or import a JSON file.'}
              </div>
            )}
          </div>

          <footer className="vars-foot">
            <div className="vars-menu-anchor up">
              <button
                type="button"
                className="vars-create"
                disabled={!editable}
                aria-haspopup="menu"
                aria-expanded={typeMenu}
                onClick={() => setTypeMenu((o) => !o)}
              >
                <Icon name="plus" size={13} />
                Create variable
              </button>
              {typeMenu && (
                <div className="vars-menu" role="menu">
                  {TOKEN_TYPES.map((t) => (
                    <button key={t} type="button" role="menuitem" onClick={() => createVariable(t)}>
                      <Icon name={TYPE_META[t].icon} size={12} />
                      {TYPE_META[t].label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </footer>
        </section>
      </div>
    </div>,
    document.body,
  );
}

/** Group title row (no title for variables directly in the collection) + its variable rows. */
function GroupRows({ label, span, children }: { label: string | undefined; span: number; children: ReactNode }) {
  return (
    <>
      {label && (
        <tr className="vars-group-row">
          <th colSpan={span}>{label}</th>
        </tr>
      )}
      {children}
    </>
  );
}
