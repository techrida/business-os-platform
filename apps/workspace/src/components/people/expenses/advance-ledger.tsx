import type { AdvanceLedgerEntryDto } from '@bos/contracts';

import { ADVANCE_ENTRY_KIND_LABELS } from '@/components/people/labels/expenses-advances';
import { nprText } from '@/components/people/labels/expenses';
import { Table, Td, Th } from '@/components/ui/table';

export function AdvanceLedger({
  entries,
  outstandingNpr,
}: {
  entries: readonly AdvanceLedgerEntryDto[];
  outstandingNpr: string;
}): React.JSX.Element {
  if (entries.length === 0) return <p>Nothing has been paid out yet.</p>;
  return (
    <Table caption="Movements" minWidth={680}>
      <thead>
        <tr>
          <Th>Date</Th>
          <Th>Movement</Th>
          <Th align="end">Amount (NPR)</Th>
          <Th>Note</Th>
        </tr>
      </thead>
      <tbody>
        {entries.map((entry) => (
          <tr key={entry.id}>
            <Td>{entry.entryDate}</Td>
            <Td>{ADVANCE_ENTRY_KIND_LABELS[entry.entryKind]}</Td>
            <Td align="end">{nprText(entry.amountNpr)}</Td>
            <Td>{entry.note ?? ''}</Td>
          </tr>
        ))}
      </tbody>
      <tfoot>
        <tr>
          <Th scope="row">Outstanding</Th>
          <Td />
          <Th align="end">{nprText(outstandingNpr)}</Th>
          <Td />
        </tr>
      </tfoot>
    </Table>
  );
}
