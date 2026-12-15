import type { AssetDepreciationScheduleDto } from '@bos/contracts';
import type { NumberSystems } from '@bos/locale';

import { EmptyState } from '@/components/ui/empty-state';
import { Panel } from '@/components/ui/panel';
import { Table, Td, Th } from '@/components/ui/table';
import { money } from '@/lib/kernel-format';

const STATUS = {
  draft: 'Draft',
  pending_approval: 'Waiting for approval',
  posted: 'Posted',
  reversed: 'Reversed',
} as const;

export function DepreciationSchedule({
  schedule,
  numberSystems,
}: {
  schedule: AssetDepreciationScheduleDto;
  numberSystems: NumberSystems;
}) {
  const empty = schedule.posted.length === 0 && schedule.projected.length === 0;
  return (
    <Panel title="Depreciation schedule">
      {empty ? <EmptyState title="No depreciation for this asset." /> : null}
      {schedule.posted.length ? (
        <Table caption="Posted depreciation by period">
          <thead>
            <tr>
              <Th>Period</Th>
              <Th align="end">Depreciation</Th>
              <Th align="end">Value after</Th>
              <Th>Status</Th>
            </tr>
          </thead>
          <tbody>
            {schedule.posted.map((row) => (
              <tr key={row.runId}>
                <Td>{row.periodName}</Td>
                <Td align="end" nowrap>
                  {money(row.amountNpr, 'NPR', numberSystems)}
                </Td>
                <Td align="end" nowrap>
                  {money(row.closingNbvNpr, 'NPR', numberSystems)}
                </Td>
                <Td>{STATUS[row.status]}</Td>
              </tr>
            ))}
          </tbody>
        </Table>
      ) : null}
      {schedule.projected.length ? (
        <>
          <h3>Next 12 months</h3>
          <Table caption="Projected depreciation for the next 12 months">
            <thead>
              <tr>
                <Th>Month</Th>
                <Th align="end">Depreciation</Th>
                <Th align="end">Value after</Th>
              </tr>
            </thead>
            <tbody>
              {schedule.projected.map((row) => (
                <tr key={row.monthNo}>
                  <Td>{row.monthNo}</Td>
                  <Td align="end" nowrap>
                    {money(row.amountNpr, 'NPR', numberSystems)}
                  </Td>
                  <Td align="end" nowrap>
                    {money(row.closingNbvNpr, 'NPR', numberSystems)}
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </>
      ) : null}
      <p>Residual value: {money(schedule.residualNpr, 'NPR', numberSystems)}</p>
    </Panel>
  );
}
