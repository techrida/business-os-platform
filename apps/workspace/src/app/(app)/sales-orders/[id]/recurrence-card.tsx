// A recurring order's billing periods (P7 C21): what repeats, each period's billing day in BS, its amount and status,
// and the Renew and End actions for a caller who may change the order.
import type { Currency, RecurrenceDto } from '@bos/contracts';
import { bsLongOfDay, type NumberSystems } from '@bos/locale';

import { Panel } from '@/components/ui/panel';
import { Table, Td, Th } from '@/components/ui/table';
import { money } from '@/lib/kernel-format';

import { scheduleLineStatusMeta } from '../_lib/status';
import { EndRecurrenceDialog } from './end-recurrence-dialog';
import { RenewDialog } from './renew-dialog';

const EVERY = {
  monthly: 'month',
  quarterly: 'quarter',
  half_yearly: 'half year',
  yearly: 'year',
} as const;

export function RecurrenceCard({
  recurrence,
  salesOrderId,
  currency,
  numberSystems,
  canRenew,
  canEnd,
  idempotencyKeys,
  reloadHref,
}: {
  recurrence: RecurrenceDto;
  salesOrderId: string;
  currency: Currency;
  numberSystems: NumberSystems;
  canRenew: boolean;
  canEnd: boolean;
  /** Two UUIDs the server generated for this render, one per action. */
  idempotencyKeys: { renew: string; end: string };
  reloadHref: string;
}) {
  const ended = recurrence.status === 'ended';
  return (
    <Panel
      title="Recurring billing"
      actions={
        !ended ? (
          <>
            {canRenew && (
              <RenewDialog
                salesOrderId={salesOrderId}
                expectedVersion={recurrence.version}
                idempotencyKey={idempotencyKeys.renew}
                reloadHref={reloadHref}
              />
            )}
            {canEnd && (
              <EndRecurrenceDialog
                salesOrderId={salesOrderId}
                expectedVersion={recurrence.version}
                idempotencyKey={idempotencyKeys.end}
                reloadHref={reloadHref}
              />
            )}
          </>
        ) : null
      }
    >
      <p>
        Every {EVERY[recurrence.frequency]}, billed{' '}
        {recurrence.billTiming === 'advance' ? 'in advance' : 'in arrears'},{' '}
        {money(recurrence.periodAmount, currency, numberSystems)} before VAT.
        {ended ? ` Ended${recurrence.endReason === null ? '' : `: ${recurrence.endReason}`}` : ''}
      </p>
      <Table caption="Billing periods" minWidth={560}>
        <thead>
          <tr>
            <Th>Period</Th>
            <Th>Bills on</Th>
            <Th align="end">Amount</Th>
            <Th>Status</Th>
          </tr>
        </thead>
        <tbody>
          {recurrence.periods.map((p) => (
            <tr key={p.scheduleLineId}>
              <Td>{p.seq}</Td>
              <Td>{bsLongOfDay(p.plannedDate) ?? p.plannedDate}</Td>
              <Td align="end">{money(p.amount, currency, numberSystems)}</Td>
              <Td>{scheduleLineStatusMeta(p.status).label}</Td>
            </tr>
          ))}
        </tbody>
      </Table>
    </Panel>
  );
}
