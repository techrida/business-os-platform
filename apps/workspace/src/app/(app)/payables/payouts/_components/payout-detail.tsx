import type { NumberSystems } from '@bos/locale';
import Link from 'next/link';
import type { ReactNode } from 'react';

import { FactList, Panel, type Fact } from '@/components/ui/panel';
import { Table, Td, Th } from '@/components/ui/table';
import type { PayoutDetail as PayoutDetailDto } from '@/lib/api-payouts';

import { methodLabel } from '../../../payments/_lib/status';
import { poMoney } from '../../../procurement/orders/_lib/model';
import { dayText } from '../_lib/model';

/** The facts of one payout and the bills it pays. */
export function PayoutDetail(props: {
  payout: PayoutDetailDto;
  numberSystems: NumberSystems;
}): ReactNode {
  const { payout, numberSystems } = props;
  const money = (amount: string, currency: string = payout.currency) =>
    poMoney(amount, currency, numberSystems);
  const employee = payout.payeeKind === 'employee';
  const taxAuthority = payout.payeeKind === 'tax_authority';
  const facts: Fact[] = [
    {
      key: 'payee',
      label: taxAuthority ? 'Payee' : employee ? 'Employee' : 'Vendor',
      value: payout.payeeName ?? '-',
    },
    ...(employee
      ? [
          {
            key: 'direction',
            label: 'Direction',
            value:
              payout.direction === 'collect'
                ? 'Received from the employee'
                : 'Paid to the employee',
          },
        ]
      : taxAuthority
        ? []
        : [
            {
              key: 'request',
              label: 'Payment request',
              value:
                payout.paymentRequestId === null ? (
                  '-'
                ) : (
                  <Link
                    href={`/payables/payment-requests/${encodeURIComponent(payout.paymentRequestId)}`}
                  >
                    {payout.paymentRequestNumber ?? 'Payment request'}
                  </Link>
                ),
            },
          ]),
    { key: 'paidOn', label: 'Paid on', value: dayText(payout.paidOn) },
    { key: 'from', label: 'From account', value: payout.fromAccountName },
    { key: 'method', label: 'Method', value: methodLabel(payout.method) },
    { key: 'reference', label: 'Reference', value: payout.bankReference ?? '-' },
    { key: 'amount', label: 'Amount', value: money(payout.amount) },
  ];
  if (payout.batchId !== null && payout.batchNumber !== null) {
    facts.splice(6, 0, {
      key: 'batch',
      label: 'Batch',
      value: (
        <Link href={`/payables/batches/${encodeURIComponent(payout.batchId)}`}>
          {payout.batchNumber}
        </Link>
      ),
    });
  }
  if (payout.amountNpr !== null && payout.currency !== 'NPR')
    facts.push({ key: 'npr', label: 'Amount in NPR', value: money(payout.amountNpr, 'NPR') });
  facts.push({ key: 'recordedBy', label: 'Recorded by', value: payout.recordedByName });
  if (payout.confirmedByName !== null)
    facts.push({
      key: 'confirmedBy',
      label: 'Confirmed by',
      value:
        payout.soleEligibleReason !== null
          ? `${payout.confirmedByName} (sole eligible: ${payout.soleEligibleReason})`
          : payout.confirmedByName,
    });
  if (payout.rejectionReason !== null)
    facts.push({ key: 'rejection', label: 'Rejection reason', value: payout.rejectionReason });
  if (payout.reversalReason !== null)
    facts.push({ key: 'reversal', label: 'Reversal reason', value: payout.reversalReason });
  if (!employee && !taxAuthority && payout.requestOutstanding !== null)
    facts.push({
      key: 'outstanding',
      label: 'Left to pay on the request',
      value: money(payout.requestOutstanding),
    });
  return (
    <>
      <Panel title="Payment">
        <FactList facts={facts} />
      </Panel>
      <Panel title={taxAuthority ? 'Taxes paid' : employee ? 'Items paid' : 'Bills paid'}>
        <Table
          caption={taxAuthority ? 'Taxes paid' : employee ? 'Items paid' : 'Bills paid'}
          minWidth={360}
        >
          <thead>
            <tr>
              <Th>{taxAuthority ? 'Tax' : employee ? 'Item' : 'Bill'}</Th>
              <Th align="end">Amount</Th>
            </tr>
          </thead>
          <tbody>
            {payout.lines.map((line) => (
              <tr key={line.id}>
                <Td>{line.label}</Td>
                <Td align="end" nowrap>
                  {money(line.amount)}
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      </Panel>
    </>
  );
}
