// One card per leave balance (P7 unit H11): the balance, then what was earned and taken. Server-safe.
import type { LeaveBalanceDto } from '@bos/contracts';

import { EmptyState } from '@/components/ui/empty-state';

import { daysText } from '../labels/leave';
import styles from './leave.module.css';

export interface LeaveBalanceCardsProps {
  balances: readonly LeaveBalanceDto[];
}

export function LeaveBalanceCards({ balances }: LeaveBalanceCardsProps): React.JSX.Element {
  if (balances.length === 0) {
    return (
      <EmptyState title="No leave balance yet" headingLevel={3}>
        Balances appear after the first accrual or adjustment.
      </EmptyState>
    );
  }
  return (
    <div className={styles.cards}>
      {balances.map((b) => (
        <section key={b.leaveTypeId} aria-label={b.leaveTypeName} className={styles.card}>
          <h3>{b.leaveTypeName}</h3>
          <span className={styles.big}>{daysText(b.balanceDays)}</span>
          <span className={styles.muted}>{`Earned ${daysText(b.accruedDays)}`}</span>
          <span className={styles.muted}>{`Taken ${daysText(b.takenDays)}`}</span>
        </section>
      ))}
    </div>
  );
}
