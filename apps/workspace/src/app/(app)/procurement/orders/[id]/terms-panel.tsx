import { Panel } from '@/components/ui/panel';

import styles from '../orders.module.css';

/** The order's terms and conditions, as printed on its PDF. */
export function TermsPanel({ termsText, draft }: { termsText: string | null; draft: boolean }) {
  return (
    <Panel title="Terms and conditions">
      {termsText === null ? (
        <p className={styles.quiet}>
          {draft
            ? 'No default terms are set. Add terms when you issue the order.'
            : 'This order has no terms and conditions.'}
        </p>
      ) : (
        <>
          <p className={styles.terms}>{termsText}</p>
          {draft ? (
            <p className={styles.note}>
              These are the default terms. You can change them when you issue the order.
            </p>
          ) : null}
        </>
      )}
    </Panel>
  );
}
