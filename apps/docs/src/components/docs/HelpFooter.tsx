'use client';

import { useState } from 'react';
import styles from './docs-components.module.css';

export interface HelpFooterProps {
  docSlug: string;
  supportEmail?: string;
}

export function HelpFooter({ docSlug, supportEmail = 'support@techrida.com' }: HelpFooterProps) {
  const [choice, setChoice] = useState<'yes' | 'no' | null>(null);

  return (
    <footer className={styles.helpFooter} data-doc-slug={docSlug}>
      <div className={styles.helpFeedbackRow}>
        <span className={styles.helpFeedbackLabel}>Was this page helpful?</span>
        <div className={styles.helpFeedbackBtns} role="group" aria-label="Page feedback">
          <button
            type="button"
            className={`${styles.helpBtn} ${choice === 'yes' ? styles.helpBtnSelected : ''}`}
            aria-pressed={choice === 'yes'}
            onClick={() => setChoice('yes')}
          >
            Yes
          </button>
          <button
            type="button"
            className={`${styles.helpBtn} ${choice === 'no' ? styles.helpBtnSelected : ''}`}
            aria-pressed={choice === 'no'}
            onClick={() => setChoice('no')}
          >
            No
          </button>
          {choice ? (
            <span className={styles.helpThanks} role="status">
              {choice === 'yes'
                ? 'Thanks for the feedback.'
                : 'Thanks — please reach out below if something is unclear.'}
            </span>
          ) : null}
        </div>
      </div>

      <div className={styles.helpSupportCard}>
        <div>
          <strong>Need access or permission changes?</strong> Ask your workspace admin first — they
          manage roles, approval limits, and department access.
        </div>
        <a href={`mailto:${supportEmail}`} className={styles.helpSupportLink}>
          {supportEmail}
        </a>
      </div>
    </footer>
  );
}
