import type { CompanyBankAccount } from '@bos/contracts';
import type { ReactNode } from 'react';
import { randomUUID } from 'node:crypto';
import Link from 'next/link';

import { Badge } from '@/components/ui/badge';
import { Table, Td, Th } from '@/components/ui/table';

import styles from '../../payables.module.css';
import type { PayableGroup } from '../_lib/group';
import { RecordEmployeePaymentDialog } from './record-employee-payment-dialog';

const KIND_LABEL: Record<string, string> = {
  expense_reimbursement: 'Expense claim',
  advance_disbursement: 'Advance',
  advance_refund_due: 'Refund due',
};

export function EmployeePayableTable(props: {
  groups: readonly PayableGroup[];
  accounts: readonly CompanyBankAccount[];
}): ReactNode {
  return (
    <Table caption="Employee payables" minWidth={640}>
      <thead>
        <tr>
          <Th>Employee</Th>
          <Th>Item</Th>
          <Th>Kind</Th>
          <Th align="end">Amount (NPR)</Th>
          <Th>Status</Th>
          <Th>Bank account</Th>
        </tr>
      </thead>
      {props.groups.map((group) => {
        const open = group.items.filter((item) => item.status === 'open');
        return (
          <tbody key={group.key}>
            <tr>
              <Th scope="rowgroup" colSpan={6}>
                <div className={styles.headActions}>
                  <strong>{group.employeeName}</strong>
                  <span>Open total: NPR {group.openTotal}</span>
                  {open.length > 0 ? (
                    <RecordEmployeePaymentDialog
                      group={group}
                      accounts={props.accounts}
                      idempotencyKey={randomUUID()}
                    />
                  ) : null}
                </div>
              </Th>
            </tr>
            {group.items.map((item) => (
              <tr key={item.handoffId}>
                <Td>{group.employeeName}</Td>
                <Td>
                  {item.status === 'picked' && item.payoutId !== null ? (
                    <Link href={`/payables/payouts/${encodeURIComponent(item.payoutId)}`}>
                      {item.sourceNumber}
                    </Link>
                  ) : (
                    item.sourceNumber
                  )}
                </Td>
                <Td>{KIND_LABEL[item.kind] ?? item.kind}</Td>
                <Td align="end" nowrap>
                  {item.amountNpr}
                </Td>
                <Td nowrap>
                  <Badge tone={item.status === 'open' ? 'warning' : 'neutral'}>
                    {item.status === 'open' ? 'Waiting' : 'Payment recorded'}
                  </Badge>
                </Td>
                <Td nowrap>{group.bankLast4 === null ? '-' : `•••• ${group.bankLast4}`}</Td>
              </tr>
            ))}
          </tbody>
        );
      })}
    </Table>
  );
}
