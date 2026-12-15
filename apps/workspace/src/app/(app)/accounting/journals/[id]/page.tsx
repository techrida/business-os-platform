import Link from 'next/link';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { Alert } from '@/components/ui/alert';
import { HubLayout } from '@/components/ui/hub-layout';
import { getJournal } from '@/lib/api-gl-journals';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';
import { RepostButton } from './repost-button';

export const metadata: Metadata = { title: 'Journal · Business OS' };
export const dynamic = 'force-dynamic';

export default async function JournalPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const path = `/accounting/journals/${id}`;
  const session = await requireStaffSession(path);
  const can = await getPermissionCheck(session);
  if (!can('gl.journal.read'))
    return (
      <HubLayout
        entryId="finance.ledger.journals"
        title="Journal"
        activeHref="/accounting/journals"
        can={can}
      >
        <Alert tone="info" role="alert">
          Your roles do not include journal access.
        </Alert>
      </HubLayout>
    );
  const journal = await getJournal(session, id).catch(() => null);
  if (!journal) notFound();
  return (
    <HubLayout
      entryId="finance.ledger.journals"
      title={`Journal ${journal.number ?? journal.id}`}
      activeHref="/accounting/journals"
      can={can}
    >
      <dl>
        <dt>Date</dt>
        <dd>{journal.accountingDate}</dd>
        <dt>Period</dt>
        <dd>{journal.periodName ?? '—'}</dd>
        <dt>Type</dt>
        <dd>{journal.journalType}</dd>
        <dt>Source</dt>
        <dd>{journal.sourceNumber ?? journal.sourceType}</dd>
        <dt>Memo</dt>
        <dd>{journal.memo ?? '—'}</dd>
        <dt>Total NPR</dt>
        <dd>{journal.totalNpr}</dd>
      </dl>
      {journal.sourceHref ? (
        <p>
          <Link href={journal.sourceHref}>Open source</Link>
        </p>
      ) : null}
      {journal.reversedByJournalId ? (
        <p>
          Reversed by{' '}
          <Link href={`/accounting/journals/${journal.reversedByJournalId}`}>
            the reversal journal
          </Link>
        </p>
      ) : null}
      {journal.lines.some((line) => line.employeeId !== null) ? (
        <Alert tone="info">Employee details are hidden in this view.</Alert>
      ) : null}
      <div style={{ overflowX: 'auto' }}>
        <table>
          <thead>
            <tr>
              <th scope="col">Account</th>
              <th scope="col">Memo</th>
              <th scope="col">Debit NPR</th>
              <th scope="col">Credit NPR</th>
              <th scope="col">Party</th>
              <th scope="col">Project</th>
              <th scope="col">Cost centre</th>
            </tr>
          </thead>
          <tbody>
            {journal.lines.map((line) => (
              <tr key={line.id}>
                <th scope="row">
                  {line.account.code} · {line.account.name}
                </th>
                <td>{line.memo ?? '—'}</td>
                <td>{line.debitNpr}</td>
                <td>{line.creditNpr}</td>
                <td>{line.partyName ?? '—'}</td>
                <td>{line.projectName ?? '—'}</td>
                <td>{line.costCenterName ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {can('gl.books.manage') &&
      journal.journalType !== 'reversal' &&
      journal.journalType !== 'closing' &&
      !journal.superseded ? (
        <RepostButton id={journal.id} revision={journal.revision} />
      ) : null}
    </HubLayout>
  );
}
