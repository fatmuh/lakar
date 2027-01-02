// "Import from URL" dialog (epic adopsi open-pencil story 8, design section 11): page address + board width preset,
// then the daemon explicitly fetches the page (anti-SSRF, 15 s/10 MB, no scripts) and runs it through the
// same HTML pipeline as paste. Follows the NewFileDialog pattern: Modal (Escape/scrim click, locked while busy).
import { useState } from 'react';
import type { FormEvent, KeyboardEvent as ReactKeyboardEvent } from 'react';
import { ApiError, type ImportMotion, type ImportUrlBody } from './api';
import { IMPORT_PRESETS, IMPORT_STEPS, MOTION_CHOICES, importView, presetWidth, validPageUrl, type ImportPresetId } from './importUrl';
import { Modal } from './NewFileDialog';

/** Cause from the daemon's `detailCode` (the daemon's own message is meant for agents). */
const IMPORT_ERRORS: Record<string, string> = {
  URL_BLOCKED: 'This address can’t be imported. Use the public address of the page.',
  URL_TIMEOUT: 'The site took too long to answer. Try again in a moment.',
  URL_NETWORK: 'The site couldn’t be reached. Check the address and try again.',
  URL_TOO_LARGE: 'This page is larger than 10 MB, so it can’t be imported.',
  URL_BAD_RESPONSE: 'This address doesn’t open a web page. Check that it isn’t a file or an API.',
  URL_EMPTY: 'This page is empty until its scripts run. Capture it from your browser instead.',
  TOO_MANY_LAYERS: 'This page is too big to import at once. Capture one part of it from your browser instead.',
};
export function importErrorText(err: unknown): string {
  if (!(err instanceof ApiError)) return err instanceof Error ? err.message : String(err);
  const detail = String(err.extra.detailCode ?? '');
  if (detail === 'URL_HTTP') {
    const status = /HTTP (\d{3})/.exec(err.message)?.[1];
    return `The site refused the request${status ? ` (error ${status})` : ''}. Open the page in your browser and capture it from there.`;
  }
  return IMPORT_ERRORS[detail] ?? 'This page couldn’t be imported. Try again, or capture it from your browser.';
}

/** One choice out of a few cards: a single Tab stop, arrows move choice and focus, Enter submits. */
function Choice<T extends string>({ label, hint, options, value, disabled, onChange, onEnter }: { label: string; hint: string; options: readonly { id: T; label: string; note: string }[]; value: T; disabled: boolean; onChange: (id: T) => void; onEnter: () => void }) {
  const key = (e: ReactKeyboardEvent<HTMLButtonElement>, i: number) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      onEnter();
      return;
    }
    const d = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    const next = (i + d + options.length) % options.length;
    onChange(options[next]!.id);
    (e.currentTarget.parentElement?.children[next] as HTMLElement | undefined)?.focus();
  };
  return (
    <div className="field">
      <span className="field-label">{label}</span>
      <div className="presets" style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }} role="radiogroup" aria-label={label}>
        {options.map((o, i) => (
          <button key={o.id} type="button" role="radio" aria-checked={value === o.id} tabIndex={value === o.id ? 0 : -1} className={`preset${value === o.id ? ' active' : ''}`} disabled={disabled} onClick={() => onChange(o.id)} onKeyDown={(e) => key(e, i)}>
            <span className="preset-name">{o.label}</span>
            <span className="preset-size">{o.note}</span>
          </button>
        ))}
      </div>
      <p className="field-hint">{hint}</p>
    </div>
  );
}

/** URL import dialog: rendered when opened; `onSubmit` is called with the body of the `…/import-url` route (pageId = active page). */
export function ImportUrlDialog({
  busy,
  onSubmit,
  onClose,
  onCapture,
}: {
  /** While the import request runs: fields locked, progress steps shown, Escape/scrim do not close. */
  busy: boolean;
  /** Called with the body of `POST /viewer/docs/:slug/import-url`; resolve → dialog closes, reject → error shown. */
  onSubmit: (body: Omit<ImportUrlBody, 'pageId'>) => Promise<void>;
  /** Close the dialog (unmount). */
  onClose: () => void;
  /** Open the Lakar Capture dialog (spec-browser-capture) instead. */
  onCapture?: () => void;
}) {
  const [url, setUrl] = useState('');
  const [preset, setPreset] = useState<ImportPresetId>('auto');
  const [motion, setMotion] = useState<ImportMotion>('static');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const locked = busy || submitting;
  const tryClose = () => {
    if (!locked) onClose();
  };
  const canSubmit = !locked && validPageUrl(url);

  const doSubmit = () => {
    if (!canSubmit) return;
    setError(null);
    setSubmitting(true);
    void onSubmit({ url: url.trim(), ...importView(preset, window.screen, !!window.matchMedia?.('(prefers-color-scheme: dark)').matches), ...(motion === 'static' ? {} : { motion }) })
      .then(() => onClose())
      .catch((err) => {
        setSubmitting(false);
        setError(importErrorText(err));
      });
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    doSubmit();
  };
  return (
    <Modal label="Import from URL" onClose={tryClose}>
      <form onSubmit={submit}>
        <div className="modal-text">
          <h2>Import from URL</h2>
          <p>Fetch a public web page and turn it into a new board of editable layers.</p>
        </div>
        <div className="field">
          <label className="field-label" htmlFor="import-url-input">
            Page address
          </label>
          <input
            id="import-url-input"
            className="input"
            type="url"
            placeholder="https://example.com"
            value={url}
            disabled={locked}
            data-autofocus
            onChange={(e) => {
              setUrl(e.target.value);
              setError(null);
            }}
          />
          {!error && url.trim() !== '' && !validPageUrl(url) && <p className="field-hint danger">Enter an http(s) page address.</p>}
          {error && <p className="field-hint danger">{error}</p>}
        </div>
        <Choice label="Motion" hint={MOTION_CHOICES.find((m) => m.id === motion)!.hint} options={MOTION_CHOICES} value={motion} disabled={locked} onChange={setMotion} onEnter={doSubmit} />
        <Choice
          label="Board width"
          hint={preset === 'auto' ? 'Loads the page as on your screen, up to 1440 px wide, with its images and fonts.' : 'Loads the page at this width, with its images and fonts.'}
          options={IMPORT_PRESETS.map((p) => ({ id: p.id, label: p.label, note: `${presetWidth(p.id, window.screen)} px` }))}
          value={preset}
          disabled={locked}
          onChange={setPreset}
          onEnter={doSubmit}
        />
        {onCapture && !locked && (
          <p className="field-hint">
            Page needs a sign-in or looks wrong?{' '}
            <button type="button" className="link-btn" onClick={onCapture}>
              Capture it from your browser
            </button>
          </p>
        )}
        {locked && (
          <ol className="import-steps muted-note" aria-label="Import progress">
            <li aria-hidden="true">
              <span className="spinner small" />
            </li>
            {IMPORT_STEPS.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ol>
        )}
        <div className="modal-buttons">
          <button type="button" className="btn" onClick={onClose} disabled={locked}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={!canSubmit}>
            {error ? 'Try again' : 'Import page'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
