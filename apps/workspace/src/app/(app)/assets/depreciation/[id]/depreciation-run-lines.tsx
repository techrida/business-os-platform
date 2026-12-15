import Link from 'next/link';
import type { AssetDepreciationLineDto } from '@bos/contracts';
import type { NumberSystems } from '@bos/locale';

import { EmptyState } from '@/components/ui/empty-state';
import { Table, Td, Th } from '@/components/ui/table';
import { money } from '@/lib/kernel-format';

export function DepreciationRunLines({
  lines,
  numberSystems,
}: {
  lines: readonly AssetDepreciationLineDto[];
  numberSystems: NumberSystems;
}) {
  if (!lines.length) return <EmptyState title="No asset needs depreciation in this period." />;
  return (
    <Table caption="Depreciation run asset lines">
      <thead>
        <tr>
          <Th>Asset</Th>
          <Th align="end">Opening value</Th>
          <Th align="end">Depreciation</Th>
          <Th align="end">Closing value</Th>
        </tr>
      </thead>
      <tbody>
        {lines.map((line) => (
          <tr key={line.id}>
            <Td>
              <Link href={`/assets/${encodeURIComponent(line.assetId)}`}>
                {line.assetNumber} {line.assetName}
              </Link>
            </Td>
            <Td align="end" nowrap>
              {money(line.openingNbv, 'NPR', numberSystems)}
            </Td>
            <Td align="end" nowrap>
              {money(line.amount, 'NPR', numberSystems)}
            </Td>
            <Td align="end" nowrap>
              {money(line.closingNbv, 'NPR', numberSystems)}
            </Td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
}
