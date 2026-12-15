import type { AdvanceOutstandingDto } from '@bos/contracts';
import Link from 'next/link';

import {
  ADVANCE_AGING_BUCKETS,
  ADVANCE_AGING_LABELS,
} from '@/components/people/labels/expenses-advances';
import { nprText } from '@/components/people/labels/expenses';
import { EmptyState } from '@/components/ui/empty-state';
import { Table, Td, Th } from '@/components/ui/table';

import styles from './expenses.module.css';

export function AdvanceAging({ report }: { report: AdvanceOutstandingDto }): React.JSX.Element {
  const amounts = new Map(report.buckets.map(({ bucket, amountNpr }) => [bucket, amountNpr]));
  return (
    <div className={styles.desk}>
      <dl className={styles.deskFilters}>
        {ADVANCE_AGING_BUCKETS.map((bucket) => (
          <div key={bucket} className={styles.total}>
            <dt>{ADVANCE_AGING_LABELS[bucket]}</dt>
            <dd>{nprText(amounts.get(bucket) ?? '0.00')}</dd>
          </div>
        ))}
      </dl>
      <p className={styles.total}>
        <strong>Total outstanding</strong>
        <span>{nprText(report.totalNpr)}</span>
      </p>
      {report.rows.length === 0 ? (
        <EmptyState title="No advances are outstanding" />
      ) : (
        <Table caption="Outstanding advances" minWidth={850}>
          <thead>
            <tr>
              <Th>Number</Th>
              <Th>Employee</Th>
              <Th align="end">Outstanding</Th>
              <Th>Settle by</Th>
              <Th align="end">Days overdue</Th>
              <Th>Age</Th>
            </tr>
          </thead>
          <tbody>
            {report.rows.map((row) => (
              <tr key={row.advanceId}>
                <Td>
                  <Link href={`/expenses/advances/${row.advanceId}`}>{row.number}</Link>
                </Td>
                <Td>{row.employee.displayName}</Td>
                <Td align="end">{nprText(row.outstandingNpr)}</Td>
                <Td>{row.settlementDueDate ?? '-'}</Td>
                <Td align="end">{row.daysOverdue}</Td>
                <Td>
                  {ADVANCE_AGING_LABELS[row.bucket as keyof typeof ADVANCE_AGING_LABELS] ??
                    row.bucket}
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </div>
  );
}
