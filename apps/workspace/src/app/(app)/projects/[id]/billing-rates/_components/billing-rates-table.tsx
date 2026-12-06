// A project's billing rates (P7 C22): who or which role, the currency, the hourly rate and the dates it applies.
import type { BillingRateDto } from '@bos/contracts';
import { Dec, type NumberSystems } from '@bos/locale';

import { Table, Td, Th } from '@/components/ui/table';
import { money } from '@/lib/kernel-format';

import { EndRateDialog } from './end-rate-dialog';

/** A rate is stored to six places; show it as money when it has no more than two. */
function rateText(rate: BillingRateDto, numberSystems: NumberSystems): string {
  const value = new Dec(rate.hourlyRate);
  return value.decimalPlaces() <= 2
    ? money(value.toFixed(2), rate.currency, numberSystems)
    : rate.hourlyRate;
}

export function BillingRatesTable({
  projectId,
  rates,
  numberSystems,
}: {
  projectId: string;
  rates: readonly BillingRateDto[];
  numberSystems: NumberSystems;
}) {
  if (rates.length === 0) return <p>No billing rates yet. Time is billed at the rate card.</p>;
  return (
    <Table caption="Billing rates" minWidth={720}>
      <thead>
        <tr>
          <Th>Person or role</Th>
          <Th>Currency</Th>
          <Th align="end">Hourly rate</Th>
          <Th>From</Th>
          <Th>To</Th>
          <Th>
            <span className="sr-only">Action</span>
          </Th>
        </tr>
      </thead>
      <tbody>
        {rates.map((r) => (
          <tr key={r.id}>
            <Td>
              {r.personName ?? 'Anyone on the project'}
              {r.roleLabel ? ` · ${r.roleLabel}` : null}
            </Td>
            <Td>{r.currency}</Td>
            <Td align="end" nowrap>
              {rateText(r, numberSystems)}
            </Td>
            <Td nowrap>{r.effectiveFrom}</Td>
            <Td nowrap>{r.effectiveTo ?? '—'}</Td>
            <Td>
              {r.effectiveTo === null ? <EndRateDialog projectId={projectId} rate={r} /> : null}
            </Td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
}
