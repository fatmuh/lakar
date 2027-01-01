// Dialog exporting a code prototype as a React component (spec-prototype-tsx-export): one `.tsx` file, highlighted
// preview, copy, and download (.zip when it uses document images). The converter is the same as the MCP `export_code` tool;
// its parser is loaded only when this dialog is opened.
import { useEffect, useMemo, useState } from 'react';
import type { PrototypeExport } from '@lakar/codegen/prototype';
import { prototypeAssets, type CodePrototype } from '@lakar/schema';
import { errorText } from './api';
import { CodeLines } from './CodeExportDialog';
import { byteLength, formatBytes, highlight } from './codeExport';
import { prototypeAssetData } from './CodePrototypeLayer';
import { copyText } from './Connections';
import { download } from './ExportPopover';
import { Icon } from './icons';
import { Modal } from './NewFileDialog';
import { zipFiles } from './zip';

const EXTENSIONS: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif', 'image/svg+xml': 'svg', 'image/avif': 'avif' };

type Image = { ext: string; bytes: Uint8Array };
/** Document images used by the prototype; unreadable ones are skipped (the converter writes a warning). */
async function loadImages(html: string): Promise<Map<string, Image>> {
  const all = await Promise.all(
    prototypeAssets(html).map(async (id) => {
      const [, mime, data] = /^data:([^;,]+);base64,(.*)$/s.exec((await prototypeAssetData(id)) ?? '') ?? [];
      const ext = EXTENSIONS[mime ?? ''];
      return data && ext ? ([id, { ext, bytes: Uint8Array.from(atob(data), (c) => c.charCodeAt(0)) }] as const) : undefined;
    }),
  );
  return new Map(all.filter((x) => x !== undefined));
}

type State = { state: 'loading' } | { state: 'ok'; result: PrototypeExport; images: ReadonlyMap<string, Image> } | { state: 'error'; message: string };

export function PrototypeExportDialog({ prototype, onClose }: { prototype: CodePrototype; onClose: () => void }) {
  const { name, html = '' } = prototype;
  const [view, setView] = useState<State>({ state: 'loading' });
  const [copied, setCopied] = useState(false);
  const [note, setNote] = useState<string | undefined>(undefined);

  // Updated when the agent changes the prototype while the dialog is open.
  useEffect(() => {
    let live = true;
    void Promise.all([import('@lakar/codegen/prototype'), loadImages(html)]).then(
      ([{ exportPrototype }, images]) => live && setView({ state: 'ok', images, result: exportPrototype({ name, html }, { assets: new Map([...images].map(([id, i]) => [id, i.ext])) }) }),
    ).catch((e: unknown) => live && setView({ state: 'error', message: errorText(e) }));
    return () => {
      live = false;
    };
  }, [name, html]);

  const result = view.state === 'ok' ? view.result : undefined;
  const lines = useMemo(() => (result ? highlight(result.file.path, result.file.contents) : []), [result]);
  const zip = (result?.assets.length ?? 0) > 0;

  const copy = async () => {
    if (!result) return;
    try {
      await copyText(result.file.contents);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setNote('Clipboard is not available.');
    }
  };
  const save = () => {
    if (view.state !== 'ok' || !result) return;
    const file = zip ? `${result.name}.zip` : result.file.path;
    const images = result.assets.map((a) => ({ path: a.path, contents: view.images.get(a.id)!.bytes }));
    download(zip ? new Blob([zipFiles([result.file, ...images])], { type: 'application/zip' }) : new Blob([result.file.contents], { type: 'text/plain' }), file);
    setNote(`Download started: ${file}`);
  };

  return (
    <Modal label="Export React component" onClose={onClose} className="code-dialog prototype-export">
      <header className="code-header">
        <Icon name="codeXml" size={16} />
        <div className="code-titles">
          <h2>Export React component</h2>
          <span>{name}</span>
        </div>
        <span className="code-spacer" />
        <button type="button" className="dp-icon-btn boxed" aria-label="Close" title="Close" onClick={onClose}>
          <Icon name="x" size={14} />
        </button>
      </header>
      {result && result.warnings.length > 0 && (
        <ul className="prototype-export-warnings" aria-label="Before you use it">
          {result.warnings.map((w, i) => (
            <li key={i}>
              <Icon name="alert" size={13} />
              <span>{w.message}</span>
            </li>
          ))}
        </ul>
      )}
      <div className="code-preview">
        <div className="code-tabbar">
          {result && (
            <>
              <span className="code-tab">
                <Icon name="fileCode" size={13} />
                <span className="mono">{result.file.path}</span>
              </span>
              <span className="code-spacer" />
              <small>{formatBytes(byteLength(result.file.contents))}</small>
            </>
          )}
        </div>
        <div className="code-lines" tabIndex={0} aria-label={result ? `Code of ${result.file.path}` : 'Code'}>
          {view.state === 'loading' && <div className="spinner small" />}
          {view.state === 'error' && (
            <div className="code-error" role="alert">
              <Icon name="alert" size={13} />
              {view.message}
            </div>
          )}
          <CodeLines lines={lines} />
        </div>
      </div>
      <footer className="code-footer">
        <Icon name="info" size={13} />
        <span className="code-note" role="status">
          {note ?? (result ? `Add the file to your React project and render <${result.name} />.${zip ? ` Its ${result.assets.length === 1 ? 'image is' : `${result.assets.length} images are`} in the .zip.` : ''}` : '')}
        </span>
        <span className="code-spacer" />
        <button type="button" className="btn" disabled={!result} onClick={() => void copy()} data-autofocus="">
          <Icon name={copied ? 'check' : 'copy'} size={14} />
          {copied ? 'Copied' : 'Copy code'}
        </button>
        <button type="button" className="btn primary" disabled={!result} onClick={save}>
          <Icon name="download" size={14} />
          {zip ? 'Download .zip' : 'Download .tsx'}
        </button>
      </footer>
    </Modal>
  );
}
