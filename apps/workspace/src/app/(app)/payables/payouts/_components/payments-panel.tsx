import type { NumberSystems } from '@bos/locale';
import Link from 'next/link';
import type { ReactNode } from 'react';

import { Badge } from '@/components/ui/badge';
import { Panel } from '@/components/ui/panel';
import { Table, Td, Th } from '@/components/ui/table';
import type { PaymentRequestDetail } from '@/lib/api-payables';
import type { Payout } from '@/lib/api-payouts';

import { poMoney } from '../../../procurement/orders/_lib/model';
import { confirmedTotal, dayText, PAYOUT_STATUS } from '../_lib/model';

/** The payments recorded against one payment request. `payouts` is null when they did not load. */
export function PaymentsPanel(props: {
  request: PaymentRequestDetail;
  payouts: readonly Payout[] | null;
  numberSystems: NumberSystems;
}): ReactNode {
  const { request, payouts, numberSystems } = props;
  const money = (amount: string) => poMoney(amount, request.currency, numberSystems);
  if (payouts === null)
    return (
      <Panel title="Payments">
        <p>Could not load payments.</p>
      </Panel>
    );
  return (
    <Panel title="Payments">
      <p>
        {`Paid ${money(confirmedTotal(payouts))} of ${money(request.totalAmount)}`}
      </p>
      {request.closedShortAmount != null ? (
        <p>
          {`Closed short: ${money(request.closedShortAmount)}. ${request.closedShortReason ?? ''}`.trim()}
        </p>
      ) : null}
      {payouts.length === 0 ? (
        <p>No payments recorded yet.</p>
      ) : (
        <Table caption="Payments" minWidth={480}>
          <thead>
            <tr>
              <Th>Date</Th>
              <Th>Reference</Th>
              <Th align="end">Amount</Th>
              <Th>Status</Th>
            </tr>
          </thead>
          <tbody>
            {payouts.map((payout) => {
              const status = PAYOUT_STATUS[payout.status];
              return (
                <tr key={payout.id}>
                  <Td nowrap>{dayText(payout.paidOn)}</Td>
                  <Td>
                    <Link href={`/payables/payouts/${encodeURIComponent(payout.id)}`}>
                      {payout.bankReference ?? '-'}
                    </Link>
                  </Td>
                  <Td align="end" nowrap>
                    {money(payout.amount)}
                  </Td>
                  <Td nowrap>
                    <Badge tone={status.tone}>{status.text}</Badge>
                  </Td>
                </tr>
              );
            })}
          </tbody>
        </Table>
      )}
    </Panel>
  );
}
