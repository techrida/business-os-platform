import Link from 'next/link';

import type { ManualJournalDto } from '@bos/contracts';
import type { NumberSystems } from '@bos/locale';

import { Badge } from '@/components/ui/badge';
import { CellTitle, Table, Td, Th } from '@/components/ui/table';
import { money, when } from '@/lib/kernel-format';

export const MANUAL_JOURNAL_STATUS_LABEL = {
  draft: { text: 'Draft', tone: 'neutral' },
  pending_approval: { text: 'Waiting for approval', tone: 'warning' },
  posted: { text: 'Posted', tone: 'success' },
  rejected: { text: 'Rejected', tone: 'error' },
  discarded: { text: 'Discarded', tone: 'neutral' },
  reversed: { text: 'Reversed', tone: 'info' },
} as const;

export const MANUAL_JOURNAL_KIND_LABEL = {
  adjustment: 'Adjustment',
  accrual: 'Accrual',
  reclass: 'Reclassification',
  opening: 'Opening balances',
} as const;

export function ManualJournalTable({
  journals,
  numberSystems,
}: {
  journals: readonly ManualJournalDto[];
  numberSystems: NumberSystems;
}) {
  return (
    <Table caption="Manual journals" minWidth={1020}>
      <thead>
        <tr>
          <Th>Number</Th>
          <Th>Date</Th>
          <Th>Kind</Th>
          <Th>Memo</Th>
          <Th align="end">Amount (NPR)</Th>
          <Th pinned>Status</Th>
          <Th>Prepared by</Th>
        </tr>
      </thead>
      <tbody>
        {journals.map((journal) => {
          const status = MANUAL_JOURNAL_STATUS_LABEL[journal.status];
          return (
            <tr key={journal.id}>
              <Td nowrap>
                <Link href={`/accounting/manual-journals/${encodeURIComponent(journal.id)}`}>
                  {journal.number ?? 'Draft'}
                </Link>
              </Td>
              <Td nowrap>{when(journal.accountingDate, 'date')}</Td>
              <Td nowrap>{MANUAL_JOURNAL_KIND_LABEL[journal.kind]}</Td>
              <Td>
                <CellTitle
                  title={
                    <span
                      style={{
                        display: 'block',
                        maxWidth: 360,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {journal.memo}
                    </span>
                  }
                />
              </Td>
              <Td align="end" nowrap>
                {journal.totalNpr === null ? '–' : money(journal.totalNpr, 'NPR', numberSystems)}
              </Td>
              <Td pinned nowrap>
                <Badge tone={status.tone}>{status.text}</Badge>
              </Td>
              <Td nowrap>{journal.preparedByName}</Td>
            </tr>
          );
        })}
      </tbody>
    </Table>
  );
}
