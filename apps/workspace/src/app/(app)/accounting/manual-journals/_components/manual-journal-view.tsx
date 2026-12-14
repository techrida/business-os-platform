import Link from 'next/link';

import type { ManualJournalDetailDto } from '@bos/contracts';
import { bsLongOfDay, type NumberSystems } from '@bos/locale';
import { Dec } from '@bos/money-rules';

import { Badge } from '@/components/ui/badge';
import { FactList, Panel } from '@/components/ui/panel';
import { Table, Td, Th } from '@/components/ui/table';
import { ViewDocument } from '@/components/ui/view-document';
import { money, when } from '@/lib/kernel-format';
import { downloadHref, previewHref } from '@/components/p2/crm/verification-file';

import { ManualJournalReverseDialog } from './manual-journal-form';
import { MANUAL_JOURNAL_KIND_LABEL, MANUAL_JOURNAL_STATUS_LABEL } from './manual-journal-table';

export interface ManualJournalAttachment {
  documentId: string;
  versionId: string;
  filename: string;
  mimeType: string;
  status: string;
}

export function ManualJournalView({
  journal,
  canPrepare,
  numberSystems,
  attachments,
  reverseKey,
}: {
  journal: ManualJournalDetailDto;
  canPrepare: boolean;
  numberSystems: NumberSystems;
  attachments: readonly ManualJournalAttachment[];
  reverseKey: string;
}) {
  const status = MANUAL_JOURNAL_STATUS_LABEL[journal.status];
  const difference = new Dec(journal.totalDebitNpr).minus(journal.totalCreditNpr).toFixed(2);
  const facts = [
    { key: 'number', label: 'Number', value: journal.number ?? 'Draft' },
    {
      key: 'date',
      label: 'Date',
      value: (
        <>
          {when(journal.accountingDate, 'date')} · {bsLongOfDay(journal.accountingDate)}
        </>
      ),
    },
    { key: 'kind', label: 'Kind', value: MANUAL_JOURNAL_KIND_LABEL[journal.kind] },
    { key: 'status', label: 'Status', value: <Badge tone={status.tone}>{status.text}</Badge> },
    { key: 'prepared', label: 'Prepared by', value: journal.preparedByName },
    { key: 'memo', label: 'Memo', value: journal.memo, wide: true },
    ...(journal.autoReverseOn !== null
      ? [
          {
            key: 'auto-reverse',
            label: 'Reverse automatically on',
            value: when(journal.autoReverseOn, 'date'),
            wide: true,
          },
        ]
      : []),
  ];

  return (
    <div style={{ display: 'grid', gap: 20 }}>
      <Panel
        title={journal.number ?? 'Draft'}
        actions={
          journal.status === 'posted' &&
          canPrepare &&
          journal.reversedByManualJournalId === null ? (
            <ManualJournalReverseDialog journal={journal} idempotencyKey={reverseKey} />
          ) : null
        }
      >
        <FactList facts={facts} />
        {journal.reversesManualJournalId !== null ? (
          <p>
            <Link
              href={`/accounting/manual-journals/${encodeURIComponent(journal.reversesManualJournalId)}`}
            >
              Reverses a journal
            </Link>
          </p>
        ) : null}
        {journal.reversedByManualJournalId !== null ? (
          <p>
            <Link
              href={`/accounting/manual-journals/${encodeURIComponent(journal.reversedByManualJournalId)}`}
            >
              Reversed by
            </Link>
          </p>
        ) : null}
        {journal.status === 'posted' || journal.status === 'reversed' ? (
          journal.journalId !== null ? (
            <p>
              <Link href={`/accounting/journals/${encodeURIComponent(journal.journalId)}`}>
                Open in the ledger
              </Link>
            </p>
          ) : (
            <p role="status">
              Posting to the ledger. This page shows the journal once it is posted.
            </p>
          )
        ) : null}
      </Panel>

      <Panel title="Lines">
        <Table caption="Manual journal lines" minWidth={980}>
          <thead>
            <tr>
              <Th>Account</Th>
              <Th align="end">Debit</Th>
              <Th align="end">Credit</Th>
              <Th>Currency</Th>
              <Th align="end">Amount</Th>
              <Th>Customer or vendor</Th>
              <Th>Memo</Th>
            </tr>
          </thead>
          <tbody>
            {journal.lines.map((line) => (
              <tr key={line.id}>
                <Td nowrap>
                  {line.account.code} {line.account.name}
                </Td>
                <Td align="end" nowrap>
                  {line.side === 'debit' ? money(line.amountNpr, 'NPR', numberSystems) : '–'}
                </Td>
                <Td align="end" nowrap>
                  {line.side === 'credit' ? money(line.amountNpr, 'NPR', numberSystems) : '–'}
                </Td>
                <Td nowrap>{line.currency}</Td>
                <Td align="end" nowrap>
                  {money(line.amount, line.currency, numberSystems)}
                </Td>
                <Td>{line.partyName ?? '–'}</Td>
                <Td>{line.memo ?? '–'}</Td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <Th scope="row">Totals</Th>
              <Td align="end" nowrap>
                {money(journal.totalDebitNpr, 'NPR', numberSystems)}
              </Td>
              <Td align="end" nowrap>
                {money(journal.totalCreditNpr, 'NPR', numberSystems)}
              </Td>
              <Td colSpan={2}>Difference</Td>
              <Td colSpan={2} align="end" nowrap>
                {money(difference, 'NPR', numberSystems)}
              </Td>
            </tr>
          </tfoot>
        </Table>
      </Panel>

      {attachments.length > 0 ? (
        <Panel title="Attachments">
          <ul>
            {attachments.map((file, index) => (
              <li key={file.documentId}>
                {file.status === 'clean' ? (
                  <ViewDocument
                    name={file.filename}
                    mimeType={file.mimeType}
                    label={`Attachment ${index + 1}`}
                    previewUrl={previewHref(file)}
                    downloadUrl={downloadHref(file)}
                    withDownload
                  />
                ) : (
                  <span>Attachment {index + 1} is not ready to view.</span>
                )}
              </li>
            ))}
          </ul>
        </Panel>
      ) : null}
    </div>
  );
}
