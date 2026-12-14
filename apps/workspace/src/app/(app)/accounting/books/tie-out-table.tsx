import Link from 'next/link';
import type { PostingRunDetailDto } from '@bos/contracts';

import { Badge } from '@/components/ui/badge';
import { Panel } from '@/components/ui/panel';
import { Table, Td, Th } from '@/components/ui/table';
import { formatKathmandu } from '@bos/locale';

const STATUS: Record<
  PostingRunDetailDto['status'],
  { label: string; tone: 'info' | 'success' | 'error' }
> = {
  running: { label: 'Running', tone: 'info' },
  clean: { label: 'Clean', tone: 'success' },
  not_clean: { label: 'Not clean', tone: 'error' },
  failed: { label: 'Failed', tone: 'error' },
};

export function TieOutTable({ run }: { run: PostingRunDetailDto }) {
  const status = STATUS[run.status];
  return (
    <Panel
      title={`Last run: generation ${run.generation}`}
      actions={<Badge tone={status.tone}>{status.label}</Badge>}
    >
      {run.finishedAt ? (
        <p>Finished {formatKathmandu(new Date(run.finishedAt), 'datetime')}</p>
      ) : null}
      <p>
        {run.eventCount} documents, {run.journalCount} journals, {run.exceptionCount} exceptions
      </p>
      {run.error ? <p>{run.error}</p> : null}
      <Table caption="Tie-outs" minWidth={560}>
        <thead>
          <tr>
            <Th>Check</Th>
            <Th>Ledger</Th>
            <Th>Records</Th>
            <Th align="end">Difference</Th>
          </tr>
        </thead>
        <tbody>
          {run.report.tieOuts.map((row) => (
            <tr key={row.key}>
              <Td>
                {row.key} {row.label}
              </Td>
              <Td>{row.left}</Td>
              <Td>{row.right}</Td>
              <Td align="end">
                <strong>{row.difference}</strong>
                {row.explainedBy ? <small> {row.explainedBy}</small> : null}
              </Td>
            </tr>
          ))}
        </tbody>
      </Table>
      <p>
        <Link href={`/accounting/books/export?run=${encodeURIComponent(run.id)}`}>
          Download CSV
        </Link>
      </p>
    </Panel>
  );
}
