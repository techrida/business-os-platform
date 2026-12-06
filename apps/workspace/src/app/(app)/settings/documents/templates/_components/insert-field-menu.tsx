'use client';

import type { MergeField } from '@bos/contracts';
import { useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { SearchInput } from '@/components/ui/search-input';

import styles from './templates.module.css';

/** "Insert field": a searchable list of the merge fields; picking one hands back its `{{key}}` token. */
export function InsertFieldMenu({
  fields,
  onInsert,
  disabled,
}: {
  fields: readonly MergeField[];
  onInsert: (token: string) => void;
  disabled: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  // After a pick the caller focuses its textarea, so the dialog must not hand focus back to its trigger.
  const picked = useRef(false);
  const needle = query.trim().toLowerCase();
  const shown = needle
    ? fields.filter(
        (f) => f.label.toLowerCase().includes(needle) || f.key.toLowerCase().includes(needle),
      )
    : fields;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          picked.current = false;
          setQuery('');
        }
      }}
      onCloseAutoFocus={(event) => {
        if (picked.current) event.preventDefault();
      }}
      size="medium"
      title="Insert field"
      trigger={
        <Button variant="tertiary" size="small" disabled={disabled}>
          Insert field
        </Button>
      }
    >
      <SearchInput
        aria-label="Search fields"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      {shown.length === 0 ? (
        <p className={styles.muted}>No field matches.</p>
      ) : (
        <ul className={styles.fieldList}>
          {shown.map((field) => (
            <li key={field.key}>
              <button
                type="button"
                className={styles.fieldOption}
                onClick={() => {
                  picked.current = true;
                  onInsert(`{{${field.key}}}`);
                  setOpen(false);
                }}
              >
                {field.label}
                <span className={styles.muted}>{`{{${field.key}}} · ${field.sample}`}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}
