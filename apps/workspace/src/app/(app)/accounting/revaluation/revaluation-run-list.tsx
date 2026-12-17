import type { FxRevaluationRunDto } from '@bos/contracts';
import { DEFAULT_ROWS, pageWindow } from '@bos/contracts';
import type { NumberSystems } from '@bos/locale';
import Link from 'next/link';

import { EmptyState } from '@/components/ui/empty-state';
import { Panel } from '@/components/ui/panel';
import { Table, Td, Th } from '@/components/ui/table';
import { money } from '@/lib/kernel-format';
import type { RawParams } from '@/lib/list-params';

import { ListPager } from '../../invoices/_components/list-pager';

const STATUS: Record<FxRevaluationRunDto['status'], string> = {
  draft: 'Draft',
  pending_approval: 'Waiting for approval',
  posted: 'Posted',
  reversed: 'Posted and reversed',
};

export function RevaluationRunList({
  runs,
  total,
  page,
  numberSystems,
}: {
  runs: FxRevaluationRunDto[];
  total: number;
  page: number;
  numberSystems: NumberSystems;
}) {
  const window = pageWindow(page, DEFAULT_ROWS, total);
  const current: RawParams = page === 1 ? {} : { page: String(page) };
  return (
    <Panel title="Revaluation runs">
      {runs.length === 0 ? (
        <EmptyState title="No revaluation yet." />
      ) : (
        <>
          <Table caption="FX revaluation runs">
            <thead>
              <tr>
                <Th>Period</Th>
                <Th>As of</Th>
                <Th>Status</Th>
                <Th align="end">Gains</Th>
                <Th align="end">Losses</Th>
                <Th>Prepared on</Th>
              </tr>
            </thead>
            <tbody>
              {runs.map((run) => (
                <tr key={run.id}>
                  <Th scope="row">
                    <Link href={`/accounting/revaluation/${encodeURIComponent(run.id)}`}>
                      {run.periodName}
                    </Link>
                  </Th>
                  <Td>{run.asOfDate}</Td>
                  <Td>{STATUS[run.status]}</Td>
                  <Td align="end">{money(run.totalGainNpr, 'NPR', numberSystems)}</Td>
                  <Td align="end">{money(run.totalLossNpr, 'NPR', numberSystems)}</Td>
                  <Td>{run.createdAt.slice(0, 10)}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
          <ListPager
            pathname="/accounting/revaluation"
            current={current}
            window={window}
            total={total}
            label="Revaluation pages"
          />
        </>
      )}
    </Panel>
  );
}
