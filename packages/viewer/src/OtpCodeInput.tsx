// Shared 6-digit OTP input (spec-signin-otp-choice): ONE real input (`autocomplete="one-time-code"`,
// inputmode numeric) drawn as six 3·3 boxes. The boxes are presentation only (aria-hidden) —
// screen readers still read one "Sign-in code" field. The native input keeps paste, SMS autofill,
// arrow keys, selection, and IME correct; non-digit paste/keyboard input is dropped, the 6th digit auto-submits.
import { useEffect, useRef, useState, type ReactElement } from 'react';

export function OtpCodeInput({
  compact = false,
  disabled = false,
  error = false,
  success = false,
  verifying = false,
  resetKey,
  onEdit,
  onSubmit,
}: {
  compact?: boolean;
  disabled?: boolean;
  error?: boolean;
  success?: boolean;
  verifying?: boolean;
  /** Change to clear the boxes from outside (locked/expired/resend). */
  resetKey?: string | number;
  /** Digits changed — used by the caller to clear the inline error. */
  onEdit?: (digits: string) => void;
  onSubmit: (code: string) => void;
}): ReactElement {
  const [digits, setDigits] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const lastSubmitted = useRef('');

  useEffect(() => {
    setDigits('');
    lastSubmitted.current = '';
  }, [resetKey]);

  // Wrong code: the digits stay visible and fully selected, so typing one new digit
  // replaces them all without deleting by hand; focus returns to the input.
  useEffect(() => {
    if (!error) return;
    const input = inputRef.current;
    if (input && digits.length > 0) {
      input.focus();
      input.select();
    }
  }, [error, digits.length]);

  const submit = (value: string) => {
    if (value.length !== 6 || disabled || verifying) return;
    if (lastSubmitted.current === value) return;
    lastSubmitted.current = value;
    onSubmit(value);
  };
  const change = (raw: string) => {
    const value = raw.replace(/\D/g, '').slice(0, 6);
    setDigits(value);
    onEdit?.(value);
    if (value.length < 6) lastSubmitted.current = '';
    else submit(value);
  };

  return (
    <div
      className={`otp-input${compact ? ' compact' : ''}${error ? ' error' : ''}${success ? ' success' : ''}${verifying ? ' verifying' : ''}${disabled ? ' disabled' : ''}`}
      onClick={() => inputRef.current?.focus()}
    >
      <input
        ref={inputRef}
        aria-label="Sign-in code"
        autoComplete="one-time-code"
        inputMode="numeric"
        maxLength={6}
        value={digits}
        disabled={disabled || verifying}
        onChange={(e) => change(e.target.value)}
        onPaste={(e) => {
          e.preventDefault();
          change(e.clipboardData.getData('text'));
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            submit(digits);
          }
        }}
      />
      <div className="otp-boxes" aria-hidden="true">
        {Array.from({ length: 6 }, (_, i) => (
          <span key={i} className={`otp-box${i === 2 ? ' split' : ''}${digits[i] ? ' filled' : ''}`}>
            {digits[i] ?? ''}
          </span>
        ))}
      </div>
    </div>
  );
}
