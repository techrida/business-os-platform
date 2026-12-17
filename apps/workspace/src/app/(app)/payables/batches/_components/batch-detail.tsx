import type { NumberSystems } from '@bos/locale';
import Link from 'next/link';
import type { ReactNode } from 'react';

import { Badge } from '@/components/ui/badge';
import { Alert } from '@/components/ui/alert';
import { FactList, Panel, type Fact } from '@/components/ui/panel';
import { Table, Td, Th } from '@/components/ui/table';
import type { PayoutBatchDetail } from '@/lib/api-payout-batches';
import { downloadHref, type FileView } from '@/components/p2/crm/verification-file';

import { poMoney } from '../../../procurement/orders/_lib/model';
import styles from '../../payables.module.css';
import { BATCH_STATUS } from '../_lib/model';
import { FormatNotConfirmed } from './format-not-confirmed';

export function BatchDetail({
  batch,
  numberSystems,
  exportFile,
}: {
  batch: PayoutBatchDetail;
  numberSystems: NumberSystems;
  exportFile: FileView | null;
}): ReactNode {
  const status = BATCH_STATUS[batch.status];
  const facts: Fact[] = [
    { key: 'account', label: 'From account', value: batch.fromAccountName },
    { key: 'currency', label: 'Currency', value: batch.currency },
    { key: 'payments', label: 'Payments', value: batch.payoutCount },
    {
      key: 'total',
      label: 'Total',
      value: poMoney(batch.totalAmount, batch.currency, numberSystems),
    },
    {
      key: 'exported',
      label: 'Exported',
      value:
        batch.exportedAt === null
          ? '—'
          : new Intl.DateTimeFormat('en-GB', {
              dateStyle: 'medium',
              timeStyle: 'short',
              timeZone: 'Asia/Kathmandu',
            }).format(new Date(batch.exportedAt)),
    },
  ];
  if (batch.confirmedAt !== null) {
    facts.push({
      key: 'confirmed',
      label: 'Confirmed',
      value: new Intl.DateTimeFormat('en-GB', {
        dateStyle: 'medium',
        timeStyle: 'short',
        timeZone: 'Asia/Kathmandu',
      }).format(new Date(batch.confirmedAt)),
    });
  }

  return (
    <div className={styles.stack}>
      {!batch.formatConfirmed ? <FormatNotConfirmed /> : null}
      <Panel title="Batch details" actions={<Badge tone={status.tone}>{status.text}</Badge>}>
        <FactList facts={facts} />
      </Panel>
      {batch.exportDocumentId !== null ? (
        <Panel title="Bank file">
          {exportFile?.status === 'clean' ? (
            <a href={downloadHref(exportFile)} download>
              Download bank file{exportFile.filename ? ` (${exportFile.filename})` : ''}
            </a>
          ) : (
            <p>The bank file is not available to download.</p>
          )}
        </Panel>
      ) : null}
      {batch.payoutIdsWithoutProof.length > 0 ? (
        <Alert tone="warning" role="status">
          Every payment needs proof that passed the virus scan before the bank file can be exported.
        </Alert>
      ) : null}
      <Panel title="Payments in this batch">
        <Table caption="Payments in this batch" minWidth={700}>
          <thead>
            <tr>
              <Th>Payment</Th>
              <Th>Payee</Th>
              <Th>Bank account</Th>
              <Th>Reference</Th>
              <Th align="end">Amount</Th>
              <Th>Status</Th>
            </tr>
          </thead>
          <tbody>
            {batch.payouts.map((payout) => (
              <tr key={payout.id}>
                <Td>
                  <Link href={`/payables/payouts/${encodeURIComponent(payout.id)}`}>
                    {payout.number ?? payout.paymentRequestNumber ?? 'Recorded payment'}
                  </Link>
                </Td>
                <Td>{payout.payeeName ?? '—'}</Td>
                <Td>{payout.payeeBankLast4 === null ? '—' : `Ending ${payout.payeeBankLast4}`}</Td>
                <Td>{payout.bankReference ?? '—'}</Td>
                <Td align="end" nowrap>
                  {poMoney(payout.amount, payout.currency, numberSystems)}
                </Td>
                <Td nowrap>
                  <Badge
                    tone={
                      payout.status === 'confirmed'
                        ? 'success'
                        : payout.status === 'recorded'
                          ? 'info'
                          : 'neutral'
                    }
                  >
                    {payout.status}
                  </Badge>
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      </Panel>
    </div>
  );
}
