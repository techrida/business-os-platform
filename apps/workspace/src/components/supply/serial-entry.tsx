'use client';

import { useState, type ReactNode } from 'react';

import { Field } from '@/components/ui/field';

import styles from './serial-entry.module.css';

export interface SerialEntryProps {
  name: string;
  count: number;
  value: readonly string[];
  onChange: (serialNos: string[]) => void;
  label?: ReactNode;
  disabled?: boolean;
}

/** The trimmed number entered a second time (ignoring case), or null. */
function repeated(serialNos: readonly string[]): string | null {
  const seen = new Set<string>();
  for (const serialNo of serialNos) {
    const key = serialNo.trim().toLowerCase();
    if (seen.has(key)) return serialNo.trim();
    seen.add(key);
  }
  return null;
}

/** Serial numbers typed or scanned one per line (receipts, opening stock). Sends the cleaned list up. */
export function SerialEntry({
  name,
  count,
  value,
  onChange,
  label = 'Serial numbers',
  disabled,
}: SerialEntryProps) {
  // The raw text stays here so a trailing new line can be typed; the parent gets the cleaned list.
  const [text, setText] = useState(() => value.join('\n'));
  const twice = repeated(value);
  return (
    <div>
      <Field label={label} hint="One serial number per line.">
        {(control) => (
          <textarea
            {...control}
            className={styles.box}
            name={name}
            rows={Math.min(Math.max(count, 3), 12)}
            value={text}
            disabled={disabled}
            spellCheck={false}
            autoCapitalize="off"
            onChange={(event) => {
              setText(event.target.value);
              onChange(
                event.target.value
                  .split('\n')
                  .map((line) => line.trim())
                  .filter((line) => line !== ''),
              );
            }}
          />
        )}
      </Field>
      <p aria-live="polite">
        {value.length} of {count}
      </p>
      {twice !== null ? <p role="alert">Serial {twice} is entered twice.</p> : null}
    </div>
  );
}
