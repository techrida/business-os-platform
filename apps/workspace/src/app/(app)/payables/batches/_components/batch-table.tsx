import type { NumberSystems } from '@bos/locale';
import Link from 'next/link';
import type { ReactNode } from 'react';

import { Badge } from '@/components/ui/badge';
import { Table, Td, Th } from '@/components/ui/table';
import type { PayoutBatch } from '@/lib/api-payout-batches';

import { poMoney } from '../../../procurement/orders/_lib/model';
import { BATCH_STATUS } from '../_lib/model';
import { FormatNotConfirmed } from './format-not-confirmed';

export function BatchTable({
  items,
  total,
  numberSystems,
}: {
  items: readonly PayoutBatch[];
  total: number;
  numberSystems: NumberSystems;
}): ReactNode {
  if (total === 0) return <p>No payment batches yet.</p>;

  return (
    <Table caption="Payment batches" minWidth={760}>
      <thead>
        <tr>
          <Th>Batch</Th>
          <Th>From account</Th>
          <Th align="end">Payments</Th>
          <Th align="end">Total</Th>
          <Th>Exported</Th>
          <Th>Status</Th>
        </tr>
      </thead>
      <tbody>
        {items.map((batch) => {
          const status = BATCH_STATUS[batch.status];
          return (
            <tr key={batch.id}>
              <Td>
                <Link href={`/payables/batches/${encodeURIComponent(batch.id)}`}>
                  {batch.number}
                </Link>
                {!batch.formatConfirmed ? (
                  <span className="sr-only">Format not confirmed by the bank</span>
                ) : null}
              </Td>
              <Td>{batch.fromAccountName}</Td>
              <Td align="end" nowrap>
                {batch.payoutCount}
              </Td>
              <Td align="end" nowrap>
                {poMoney(batch.totalAmount, batch.currency, numberSystems)}
              </Td>
              <Td nowrap>
                {batch.exportedAt === null
                  ? '—'
                  : new Intl.DateTimeFormat('en-GB', {
                      dateStyle: 'medium',
                      timeStyle: 'short',
                      timeZone: 'Asia/Kathmandu',
                    }).format(new Date(batch.exportedAt))}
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

export function BatchFormatWarnings({ items }: { items: readonly PayoutBatch[] }): ReactNode {
  return items.some((batch) => !batch.formatConfirmed) ? <FormatNotConfirmed /> : null;
}
