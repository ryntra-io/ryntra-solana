'use client';

import { useId, type ReactNode } from 'react';
import { cx } from './cx';
import { Kick } from './Type';
import s from './ui.module.css';

/**
 * A field of words in the amount field's form: its label, an optional mark on the right (a count, an «i»), and the
 * words — one line, or a few (`lines`) for a sentence that wraps; a line break typed there is a space. `type` —
 * `datetime-local` draws the browser's own date-and-time control for a dark page; unset, it reads as a sample.
 * `bad` warms the edge while what is typed cannot go on; the screen says why beside it.
 */
export function TextField({
  label,
  aside,
  value,
  onChange,
  placeholder,
  max,
  lines = 1,
  type = 'text',
  min,
  bad = false,
}: {
  label: string;
  aside?: ReactNode;
  value: string;
  onChange: (text: string) => void;
  placeholder?: string;
  max?: number;
  lines?: number;
  type?: 'text' | 'datetime-local';
  /** The earliest moment a date-and-time field offers. */
  min?: string;
  bad?: boolean;
}) {
  const id = useId();
  return (
    <div className={s.field} data-bad={bad ? '' : undefined}>
      <div className={s.fieldHead}>
        <label htmlFor={id}>
          <Kick>{label}</Kick>
        </label>
        {aside}
      </div>
      {lines > 1 ? (
        <textarea id={id} className={s.fieldWords} rows={lines} maxLength={max} value={value} placeholder={placeholder} onChange={(event) => onChange(event.target.value.replace(/\s*\n\s*/g, ' '))} />
      ) : (
        <input
          id={id}
          className={cx(s.fieldWords, type === 'datetime-local' && s.fieldWhen)}
          type={type}
          autoComplete="off"
          spellCheck={type === 'text' ? false : undefined}
          maxLength={max}
          min={min}
          value={value}
          placeholder={placeholder}
          data-empty={type === 'datetime-local' && !value ? '' : undefined}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
    </div>
  );
}
