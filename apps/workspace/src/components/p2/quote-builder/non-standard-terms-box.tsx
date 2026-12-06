'use client';
// C09 (US-126): the "Non-standard terms" tick and its note under the quotation's terms, with a warning when the server
// found the saved terms different from the customer's agreed terms.
import type { TermsDeviation } from '@bos/contracts';
import type { JSX } from 'react';

import { Alert } from '@/components/ui/alert';
import { Checkbox } from '@/components/ui/checkbox';
import { Field, Textarea } from '@/components/ui/field';

import styles from './non-standard-terms-box.module.css';

export function NonStandardTermsBox(props: {
  checked: boolean;
  note: string;
  onCheckedChange: (checked: boolean) => void;
  onNoteChange: (note: string) => void;
  /** What the server detected on the saved draft; null when nothing. */
  deviation: TermsDeviation | null;
  noteError?: string | undefined;
  disabled?: boolean | undefined;
}): JSX.Element {
  const { checked, note, onCheckedChange, onNoteChange, deviation, noteError, disabled } = props;
  return (
    <div className={styles.box}>
      {deviation !== null ? (
        <Alert tone="warning" title="Non-standard terms">
          These terms differ from the customer&apos;s agreed terms. This quotation will need
          Management approval.
        </Alert>
      ) : null}
      <label className={styles.tick}>
        <Checkbox checked={checked} onCheckedChange={onCheckedChange} disabled={disabled} />
        Non-standard terms
      </label>
      {checked ? (
        <Field label="What is different" error={noteError}>
          {(control) => (
            <Textarea
              {...control}
              className={styles.note}
              maxLength={1000}
              rows={3}
              value={note}
              onChange={(e) => onNoteChange(e.target.value)}
              disabled={disabled}
            />
          )}
        </Field>
      ) : null}
    </div>
  );
}
