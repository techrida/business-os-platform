import type { FxRevaluationLineDto } from '@bos/contracts';
import type { NumberSystems } from '@bos/locale';

import { EmptyState } from '@/components/ui/empty-state';
import { Table, Td, Th } from '@/components/ui/table';
import { money } from '@/lib/kernel-format';

const SIDE = { receivable: 'Receivable', payable: 'Payable', bank: 'Bank' } as const;

export function RevaluationLines({
  lines,
  numberSystems,
}: {
  lines: FxRevaluationLineDto[];
  numberSystems: NumberSystems;
}) {
  if (lines.length === 0) return <EmptyState title="No foreign-currency balance in this period." />;
  return (
    <Table caption="Revaluation lines" minWidth={900}>
      <thead>
        <tr>
          <Th>Item</Th>
          <Th>Side</Th>
          <Th>Currency</Th>
          <Th align="end">Open amount</Th>
          <Th align="end">Carrying NPR</Th>
          <Th align="end">At period-end rate</Th>
          <Th align="end">Difference</Th>
        </tr>
      </thead>
      <tbody>
        {lines.map((line) => (
          <tr key={line.id}>
            <Th scope="row">{line.label}</Th>
            <Td>{SIDE[line.side]}</Td>
            <Td>{line.currency}</Td>
            <Td align="end">{money(line.openAmount, line.currency, numberSystems)}</Td>
            <Td align="end">{money(line.carryingNpr, 'NPR', numberSystems)}</Td>
            <Td align="end">{money(line.revaluedNpr, 'NPR', numberSystems)}</Td>
            <Td align="end">{money(line.differenceNpr, 'NPR', numberSystems)}</Td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
}
