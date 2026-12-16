import type { BankReconciliationDetailDto } from '@bos/contracts';

import { money } from '@/lib/kernel-format';

import styles from './reconciliation-totals.module.css';

export function ReconciliationTotals({ rec }: { rec: BankReconciliationDetailDto }) {
  const figures = [
    { label: 'Statement balance', value: money(rec.statementBalance) },
    { label: 'Book balance', value: money(rec.bookBalance) },
    { label: 'Difference', value: money(rec.difference), danger: rec.difference !== '0.00' },
  ];

  return (
    <dl className={styles.totals} aria-label="Reconciliation totals">
      {figures.map((figure) => (
        <div className={styles.figure} key={figure.label}>
          <dt>{figure.label}</dt>
          <dd className={figure.danger ? styles.danger : undefined}>{figure.value}</dd>
        </div>
      ))}
    </dl>
  );
}
