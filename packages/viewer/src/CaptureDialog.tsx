// Dialog "Capture from your browser" (spec-browser-capture): unduh dan pasang ekstensi Lakar Capture, lalu cara
// memakainya. Ekstensi dibundel bersama viewer (`scripts/build-extension.mjs` → `lakar-capture.zip`), jadi versinya
// selalu cocok dengan aplikasi ini. Chromium melarang halaman membuka `chrome://`, maka alamatnya hanya bisa disalin.
import art from '../extension/art.svg?raw';
import { CopyButton } from './copy';
import { isDesktop, openExternal } from './desktop';
import { Icon } from './icons';
import { Modal } from './NewFileDialog';

const EXTENSIONS_PAGE = 'chrome://extensions';
const MAC = /Mac/.test(navigator.platform);
const SHORTCUT = MAC ? ['⌥', '⇧', 'L'] : ['Alt', 'Shift', 'L'];
const PASTE = MAC ? ['⌘', 'V'] : ['Ctrl', 'V'];

const Keys = ({ keys }: { keys: string[] }) => (
  <span className="capture-keys">
    {keys.map((k) => (
      <kbd key={k}>{k}</kbd>
    ))}
  </span>
);
/** Di luar `/app/*`: di web client alamatnya menjadi app.<domain>/app/…, berulang. */
export const captureZipUrl = (): string => new URL('/viewer/lakar-capture.zip', location.origin).href;

export function CaptureDialog({ onClose }: { onClose: () => void }) {
  return (
    <Modal label="Capture from your browser" onClose={onClose} className="capture-dialog">
      {/* Gambar statis dari repo ini, sama dengan halaman ekstensi. */}
      <div className="capture-art" dangerouslySetInnerHTML={{ __html: art }} />
      <div className="modal-text">
        <h2>Capture from your browser</h2>
        <p>Copy any web page into Lakar as editable layers, including pages behind a sign-in. Nothing is uploaded.</p>
      </div>
      <section aria-labelledby="capture-install">
        <h3 id="capture-install">Install once in Chrome, Edge, Brave or Arc</h3>
        <ol className="capture-steps">
          <li>
            <span>Download the extension and unzip it</span>
            <a
              className="btn small primary"
              href={captureZipUrl()}
              download="lakar-capture.zip"
              data-autofocus
              onClick={(e) => {
                // Jendela desktop tidak bisa menyimpan unduhan: browser sistem yang mengunduh.
                if (!isDesktop()) return;
                e.preventDefault();
                void openExternal(captureZipUrl());
              }}
            >
              <Icon name="download" size={14} />
              Download
            </a>
          </li>
          <li>
            <span>
              Open <code>{EXTENSIONS_PAGE}</code> and turn on Developer mode
            </span>
            <CopyButton text={EXTENSIONS_PAGE} label="Copy address" />
          </li>
          <li>
            <span>Choose “Load unpacked” and select the unzipped folder</span>
          </li>
        </ol>
      </section>
      <section aria-labelledby="capture-use">
        <h3 id="capture-use">Then, on any page</h3>
        <ol className="capture-use">
          <li>
            <Keys keys={SHORTCUT} />
            <span>or click the Lakar icon</span>
          </li>
          <li>
            <b>Click a part</b>
            <span>or choose Full page</span>
          </li>
          <li>
            <Keys keys={PASTE} />
            <span>in your Lakar file</span>
          </li>
        </ol>
      </section>
      <div className="modal-buttons">
        <button type="button" className="btn" onClick={onClose}>
          Done
        </button>
      </div>
    </Modal>
  );
}
