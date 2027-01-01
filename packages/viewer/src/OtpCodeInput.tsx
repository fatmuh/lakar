// Input OTP 6 digit bersama (spec-signin-otp-choice): SATU input asli (`autocomplete="one-time-code"`,
// inputmode numeric) yang digambar sebagai enam kotak 3·3. Kotak hanya presentasi (aria-hidden) —
// screen reader tetap membaca satu field "Sign-in code". Native input menjaga paste, SMS autofill,
// arrow keys, selection, dan IME tetap benar; paste/keyboard non-digit dibuang, digit ke-6 auto-submit.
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
  /** Ubah untuk mengosongkan kotak dari luar (locked/expired/resend). */
  resetKey?: string | number;
  /** Digit berubah — dipakai pemanggil untuk membersihkan error inline. */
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

  // Wrong-code: digit dibiarkan terlihat dan seluruhnya terseleksi, jadi mengetik satu digit baru
  // menggantikan semuanya tanpa menghapus manual; fokus kembali ke input.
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
