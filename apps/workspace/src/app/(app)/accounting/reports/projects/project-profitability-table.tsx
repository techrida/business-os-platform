import type { Currency, NumberSystems } from '@bos/locale';
import type { ProjectProfitabilityDto } from '@bos/contracts';

import { Td, Table, Th } from '@/components/ui/table';
import { money } from '@/lib/kernel-format';

export function ProjectProfitabilityTable({
  report,
  numberSystems,
}: {
  report: ProjectProfitabilityDto;
  numberSystems?: NumberSystems;
}) {
  const hasMemo = report.timesheetCostVisible;
  const columns = hasMemo ? 6 : 5;
  return (
    <>
      <Table caption="Project profitability" minWidth={720}>
        <thead>
          <tr>
            <Th>Project</Th>
            <Th align="end">Revenue</Th>
            <Th align="end">Direct cost</Th>
            <Th align="end">Margin</Th>
            <Th align="end">Margin %</Th>
            {hasMemo ? <Th align="end">Timesheet cost (memo)</Th> : null}
          </tr>
        </thead>
        <tbody>
          {report.rows.map((row) => (
            <tr key={row.projectId}>
              <Td>{row.projectName}</Td>
              <Td align="end">{money(row.revenueNpr, 'NPR', numberSystems)}</Td>
              <Td align="end">{money(row.directCostNpr, 'NPR', numberSystems)}</Td>
              <Td align="end">{money(row.marginNpr, 'NPR', numberSystems)}</Td>
              <Td align="end">{row.marginPct ?? '-'}</Td>
              {hasMemo ? (
                <Td align="end">
                  {row.timesheetCost?.length ? (
                    <div>
                      {row.timesheetCost.map((cost) => (
                        <div key={cost.currency}>
                          {money(cost.amount, cost.currency as Currency, numberSystems)}
                        </div>
                      ))}
                    </div>
                  ) : (
                    '-'
                  )}
                </Td>
              ) : null}
            </tr>
          ))}
          {report.rows.length === 0 ? (
            <tr>
              <Td colSpan={columns}>No project has income or cost in this period.</Td>
            </tr>
          ) : null}
        </tbody>
        <tfoot>
          <tr>
            <Td>
              <strong>Total</strong>
            </Td>
            <Td align="end">
              <strong>{money(report.totalRevenueNpr, 'NPR', numberSystems)}</strong>
            </Td>
            <Td align="end">
              <strong>{money(report.totalDirectCostNpr, 'NPR', numberSystems)}</strong>
            </Td>
            <Td align="end">
              <strong>{money(report.totalMarginNpr, 'NPR', numberSystems)}</strong>
            </Td>
            <Td />
            {hasMemo ? <Td /> : null}
          </tr>
        </tfoot>
      </Table>
      {hasMemo ? (
        <p>Timesheet cost is shown for comparison and is not part of the margin.</p>
      ) : null}
    </>
  );
}
