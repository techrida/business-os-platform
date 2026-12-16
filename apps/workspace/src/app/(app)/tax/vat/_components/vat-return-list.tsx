import type { NumberSystems } from '@bos/locale';
import type { FiscalPeriodDto } from '@bos/contracts';
import type { TaxReturnDto } from '@bos/contracts';
import Link from 'next/link';
import type { ReactNode } from 'react';

import { Table, Td, Th } from '@/components/ui/table';

import { poMoney } from '../../../procurement/orders/_lib/model';
import { RETURN_STATUS } from '../_lib/forms';

export function VatReturnList(props: {
  periods: readonly FiscalPeriodDto[];
  returns: readonly TaxReturnDto[];
  numberSystems: NumberSystems;
}): ReactNode {
  const { periods, returns, numberSystems } = props;
  const latestOf = (periodId: string) =>
    returns.filter((r) => r.fiscalPeriodId === periodId).sort((a, b) => b.revision - a.revision)[0];
  return (
    <Table caption="VAT returns" minWidth={720}>
      <thead>
        <tr>
          <Th>Month</Th>
          <Th>Status</Th>
          <Th align="end">Amount payable</Th>
          <Th align="end">Paid</Th>
        </tr>
      </thead>
      <tbody>
        {[...periods]
          .sort((a, b) => a.periodNo - b.periodNo)
          .map((period) => {
            const latest = latestOf(period.id);
            const shown = latest && (latest.status === 'prepared' || latest.status === 'filed');
            return (
              <tr key={period.id}>
                <Td>
                  <Link href={`/tax/vat/${period.id}`}>{period.name}</Link>
                </Td>
                <Td>
                  {latest
                    ? `${RETURN_STATUS[latest.status].text}${latest.revision > 1 ? ` (revision ${latest.revision})` : ''}`
                    : 'Not started'}
                </Td>
                <Td align="end" nowrap>
                  {shown ? poMoney(latest.figures.netPayableNpr, 'NPR', numberSystems) : '-'}
                </Td>
                <Td align="end" nowrap>
                  {latest ? poMoney(latest.paidNpr, 'NPR', numberSystems) : '-'}
                </Td>
              </tr>
            );
          })}
      </tbody>
    </Table>
  );
}
