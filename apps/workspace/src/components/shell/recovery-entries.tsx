'use client';

import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { Disclosure } from '@/components/ui/disclosure';
import type { RecoveryEntry } from '@/lib/form-recovery';

import styles from './recovery-entries.module.css';

export function recoveryEntriesText(entries: readonly RecoveryEntry[]): string {
  return entries.map((entry) => `${entry.label}: ${entry.value}`).join('\n');
}

/** The safe entries typed before the update, shown for manual copying; they are never filled back in. */
export function RecoveryEntries({
  entries,
  title = 'Unsaved entries from this tab',
}: {
  entries: readonly RecoveryEntry[];
  title?: string;
}) {
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);

  async function copy(): Promise<void> {
    try {
      if (typeof navigator === 'undefined' || navigator.clipboard === undefined) {
        throw new Error('Clipboard unavailable');
      }
      await navigator.clipboard.writeText(recoveryEntriesText(entries));
      setFailed(false);
      setCopied(true);
    } catch {
      setCopied(false);
      setFailed(true);
    }
  }

  return (
    <Disclosure title={title}>
      <div className={styles.entries}>
        <dl className={styles.list}>
          {entries.map((entry) => (
            <div key={entry.key} className={styles.row}>
              <dt className={styles.term}>{entry.label}</dt>
              <dd className={styles.value}>{entry.value}</dd>
            </div>
          ))}
        </dl>
        <div className={styles.footer}>
          <Button variant="secondary" size="small" onClick={() => void copy()}>
            {copied ? 'Copied' : 'Copy entries'}
          </Button>
        </div>
        {failed ? (
          <p role="alert" className={styles.failure}>
            Could not copy. Select the entries to copy them manually.
          </p>
        ) : null}
      </div>
    </Disclosure>
  );
}
