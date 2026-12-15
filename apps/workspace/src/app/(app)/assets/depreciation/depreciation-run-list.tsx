import Link from 'next/link';
import type { AssetDepreciationRunDto } from '@bos/contracts';

import { EmptyState } from '@/components/ui/empty-state';
import { Table, Td, Th } from '@/components/ui/table';
import { money, when } from '@/lib/kernel-format';
import type { NumberSystems } from '@bos/locale';

const STATUS = {
  draft: 'Draft',
  pending_approval: 'Waiting for approval',
  posted: 'Posted',
  reversed: 'Reversed',
} as const;

export function DepreciationRunList({
  runs,
  numberSystems,
}: {
  runs: readonly AssetDepreciationRunDto[];
  total: number;
  page: number;
  numberSystems: NumberSystems;
}) {
  if (!runs.length) return <EmptyState title="No depreciation runs yet." />;
  return (
    <Table caption="Depreciation runs">
      <thead>
        <tr>
          <Th>Period</Th>
          <Th>Status</Th>
          <Th>Trial</Th>
          <Th align="end">Assets</Th>
          <Th align="end">Total</Th>
          <Th>Prepared on</Th>
        </tr>
      </thead>
      <tbody>
        {runs.map((run) => (
          <tr key={run.id}>
            <Td>
              <Link href={`/assets/depreciation/${encodeURIComponent(run.id)}`}>
                {run.periodName}
              </Link>
            </Td>
            <Td>{STATUS[run.status]}</Td>
            <Td>{run.isTrial ? 'Yes' : 'No'}</Td>
            <Td align="end" nowrap>
              {run.lineCount}
            </Td>
            <Td align="end" nowrap>
              {money(run.totalNpr, 'NPR', numberSystems)}
            </Td>
            <Td nowrap>{when(run.createdAt, 'date')}</Td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
}
