import { useState } from 'react';
import { TextField, type TextFieldProps } from '@mui/material';

/** Shows a number while editing as text; commits a number (or null when empty and allowed). */
export function NumField({
  value,
  onChange,
  allowEmpty = false,
  integer = false,
  ...rest
}: Omit<TextFieldProps, 'value' | 'onChange'> & {
  value: number | null | undefined;
  onChange: (v: number | null) => void;
  allowEmpty?: boolean;
  integer?: boolean;
}) {
  const [text, setText] = useState(value === null || value === undefined ? '' : String(value));
  const [shown, setShown] = useState(value);
  if (value !== shown) {
    // the value changed from outside: show it, unless the text already means it
    setShown(value);
    const current = text.trim() === '' ? null : Number(text);
    if (current !== (value ?? null)) setText(value === null || value === undefined ? '' : String(value));
  }
  const parsed = text.trim() === '' ? null : Number(text);
  const invalid =
    (parsed === null && !allowEmpty) ||
    (parsed !== null && (!Number.isFinite(parsed) || (integer && !Number.isInteger(parsed))));
  return (
    <TextField
      size="small"
      {...rest}
      value={text}
      error={invalid || rest.error}
      onChange={(e) => {
        setText(e.target.value);
        const t = e.target.value.trim();
        if (t === '' && allowEmpty) onChange(null);
        else {
          const n = Number(t);
          if (t !== '' && Number.isFinite(n) && (!integer || Number.isInteger(n))) onChange(n);
        }
      }}
    />
  );
}
