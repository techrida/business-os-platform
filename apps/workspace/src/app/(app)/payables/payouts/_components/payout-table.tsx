import type { NumberSystems } from '@bos/locale';
import Link from 'next/link';
import type { ReactNode } from 'react';

import { Badge } from '@/components/ui/badge';
import { Table, Td, Th } from '@/components/ui/table';
import type { Payout } from '@/lib/api-payouts';

import { poMoney } from '../../../procurement/orders/_lib/model';
import { dayText, PAYOUT_STATUS } from '../_lib/model';

/** One page of payments made. The pager sits under it on the page. */
export function PayoutTable(props: {
  items: readonly Payout[];
  total: number;
  page: number;
  numberSystems: NumberSystems;
}): ReactNode {
  if (props.total === 0) return <p>No payments recorded yet.</p>;
  return (
    <Table caption="Payments made" minWidth={640}>
      <thead>
        <tr>
          <Th>Number</Th>
          <Th>Vendor</Th>
          <Th>Paid on</Th>
          <Th>Reference</Th>
          <Th align="end">Amount</Th>
          <Th>Status</Th>
        </tr>
      </thead>
      <tbody>
        {props.items.map((payout) => {
          const status = PAYOUT_STATUS[payout.status];
          return (
            <tr key={payout.id}>
              <Td>
                <Link href={`/payables/payouts/${encodeURIComponent(payout.id)}`}>
                  {payout.number ?? 'Recorded payment'}
                </Link>
              </Td>
              <Td>{payout.payeeName ?? '-'}</Td>
              <Td nowrap>{dayText(payout.paidOn)}</Td>
              <Td>{payout.bankReference ?? '-'}</Td>
              <Td align="end" nowrap>
                {poMoney(payout.amount, payout.currency, props.numberSystems)}
              </Td>
              <Td nowrap>
                <Badge tone={status.tone}>{status.text}</Badge>
              </Td>
            </tr>
          );
        })}
      </tbody>
    </Table>
  );
}
