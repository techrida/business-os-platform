import type { TdsRegister, TdsRegisterDto } from '@bos/contracts';
import type { NumberSystems } from '@bos/locale';
import Link from 'next/link';

import { EmptyState } from '@/components/ui/empty-state';
import { Table, Td, Th } from '@/components/ui/table';

import { poMoney } from '../../../procurement/orders/_lib/model';

const COLUMNS: Record<TdsRegister, { caption: string; party: string; document: string }> = {
  deducted: { caption: 'Deducted from vendors', party: 'Vendor', document: 'Bill' },
  withheld: { caption: 'Withheld by customers', party: 'Customer', document: 'Receipt' },
};

/** One TDS register's rows and the API's totals (F20). Amounts are NPR strings from the server. */
export function TdsRegisterTable({
  register,
  dto,
  numberSystems,
}: {
  register: TdsRegister;
  dto: TdsRegisterDto;
  numberSystems: NumberSystems;
}) {
  if (dto.rows.length === 0)
    return (
      <EmptyState title="No TDS in this period." icon="receipt" headingLevel={3}>
        Choose another period.
      </EmptyState>
    );
  const columns = COLUMNS[register];
  const npr = (amount: string) => poMoney(amount, 'NPR', numberSystems);
  return (
    <Table caption={columns.caption} minWidth={850}>
      <thead>
        <tr>
          <Th>{columns.party}</Th>
          <Th>PAN</Th>
          <Th>{columns.document}</Th>
          <Th>Code</Th>
          <Th align="end">Base</Th>
          <Th align="end">TDS</Th>
          <Th align="end">Deposited</Th>
        </tr>
      </thead>
      <tbody>
        {dto.rows.map((row) => (
          <tr key={`${row.sourceId}:${row.withholdingCode}`}>
            <Td>{row.party.name}</Td>
            <Td>{row.pan ?? '-'}</Td>
            <Td>
              <Link
                href={
                  register === 'deducted'
                    ? `/payables/bills/${row.sourceId}`
                    : `/payments/${row.sourceId}`
                }
              >
                {row.documentNumber}
              </Link>
            </Td>
            <Td>
              {row.withholdingCode || '-'}
              {row.ratePercent !== '' ? ` (${row.ratePercent}%)` : null}
            </Td>
            <Td align="end">{npr(row.baseNpr)}</Td>
            <Td align="end">{npr(row.tdsNpr)}</Td>
            <Td align="end">{npr(row.paidNpr)}</Td>
          </tr>
        ))}
      </tbody>
      <tfoot>
        <tr>
          <Td>Total</Td>
          <Td />
          <Td />
          <Td />
          <Td align="end">{npr(dto.totalBaseNpr)}</Td>
          <Td align="end">{npr(dto.totalTdsNpr)}</Td>
          <Td />
        </tr>
      </tfoot>
    </Table>
  );
}
