import Link from 'next/link';

import { Table, Td, Th } from '@/components/ui/table';
import type { BankReconciliationDto } from '@bos/contracts';
import { money, when } from '@/lib/kernel-format';

const statusText: Record<BankReconciliationDto['status'], string> = {
  in_progress: 'In progress',
  pending_approval: 'Waiting for approval',
  approved: 'Approved',
};

export function ReconciliationList({
  rows,
  total,
}: {
  rows: BankReconciliationDto[];
  total: number;
}) {
  return (
    <Table caption={`Bank reconciliations, ${total} total`} minWidth={920}>
      <thead>
        <tr>
          <Th>Account</Th>
          <Th>As of</Th>
          <Th align="end">Statement balance</Th>
          <Th align="end">Book balance</Th>
          <Th align="end">Difference</Th>
          <Th>Status</Th>
          <Th>Prepared by</Th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.id}>
            <Td>
              <Link
                href={`/accounting/bank/${encodeURIComponent(row.bankAccountId)}/reconcile/${encodeURIComponent(row.id)}`}
              >
                {row.bankAccountName}
              </Link>
            </Td>
            <Td nowrap>{when(row.asOfDate, 'date')}</Td>
            <Td align="end" nowrap>
              {money(row.statementBalance)}
            </Td>
            <Td align="end" nowrap>
              {money(row.bookBalance)}
            </Td>
            <Td align="end" nowrap>
              {money(row.difference)}
            </Td>
            <Td nowrap>{statusText[row.status]}</Td>
            <Td>{row.preparedByName}</Td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
}
