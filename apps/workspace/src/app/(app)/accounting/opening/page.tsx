import { randomUUID } from 'node:crypto';
import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { z } from 'zod';

import { dayBefore } from '@bos/contracts';
import { bsLongOfDay } from '@bos/locale';
import { Alert } from '@/components/ui/alert';
import { HubLayout } from '@/components/ui/hub-layout';
import { Panel } from '@/components/ui/panel';
import { ApiError } from '@/lib/api';
import { listGlAccounts } from '@/lib/api-gl';
import { getOpeningImport, getOpeningStatus } from '@/lib/api-gl-opening';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';

import { OpeningItemsImport } from './_components/opening-items-import';
import { OpeningJournalForm } from './_components/opening-journal-form';
import { openingFailure } from './_lib/failure';

export const metadata: Metadata = { title: 'Opening balances · Business OS' };
export const dynamic = 'force-dynamic';

export default async function OpeningBalancesPage({
  searchParams,
}: {
  searchParams: Promise<{ import?: string; error?: string }>;
}) {
  const session = await requireStaffSession('/accounting/opening');
  const can = await getPermissionCheck(session);
  const canPrepare = can('gl.journal.prepare');
  const params = await searchParams;
  const shell = (children: ReactNode) => (
    <HubLayout
      entryId="finance.ledger"
      title="Opening balances"
      activeHref="/accounting/books"
      can={can}
    >
      {children}
    </HubLayout>
  );
  if (!canPrepare)
    return shell(
      <Alert tone="info" role="alert" title="Your roles do not include opening balances." />,
    );

  let status: Awaited<ReturnType<typeof getOpeningStatus>>;
  let accounts: Awaited<ReturnType<typeof listGlAccounts>>;
  let batch = null as Awaited<ReturnType<typeof getOpeningImport>> | null;
  try {
    [status, accounts] = await Promise.all([
      getOpeningStatus(session),
      listGlAccounts(session, { postable: 'true', status: 'active' }),
    ]);
    const parsedId = z.guid().safeParse(params.import ?? '');
    if (parsedId.success) {
      try {
        batch = await getOpeningImport(session, parsedId.data);
      } catch (err) {
        if (!(err instanceof ApiError) || err.status !== 404) throw err;
      }
    }
    batch ??= status.lastImport;
  } catch (err) {
    const failure = openingFailure(err, 'load');
    return shell(<Alert tone="error" role="alert" title={failure.message} />);
  }

  return shell(
    <div style={{ display: 'grid', gap: 20 }}>
      {params.error ? <Alert tone="error" role="alert" title={params.error.slice(0, 300)} /> : null}
      {status.booksStartDate === null ? (
        <Alert
          tone="warning"
          role="alert"
          title="Set the books start date on the Books page first."
          actions={<Link href="/accounting/books">Books</Link>}
        />
      ) : (
        <>
          <Panel title="Start">
            <dl
              style={{
                display: 'grid',
                gap: 8,
                gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 250px), 1fr))',
              }}
            >
              <Metric
                label="Books start date"
                value={`${status.booksStartDate}${bsLongOfDay(status.booksStartDate) ? ` (${bsLongOfDay(status.booksStartDate)})` : ''}`}
              />
              <Metric label="Opening date" value={dayBefore(status.booksStartDate)} />
              <Metric label="Receivables at the start (NPR)" value={status.receivablesNpr} />
              <Metric label="Payables at the start (NPR)" value={status.payablesNpr} />
              <Metric
                label="Customer advances at the start (NPR)"
                value={status.customerAdvancesNpr}
              />
              <Metric label="Vendor advances at the start (NPR)" value={status.vendorAdvancesNpr} />
              <Metric
                label="Receivables not yet in the books (NPR)"
                value={status.controlDifferenceArNpr}
              />
              <Metric
                label="Payables not yet in the books (NPR)"
                value={status.controlDifferenceApNpr}
              />
            </dl>
            {status.controlDifferenceArNpr !== '0.00' ||
            status.controlDifferenceApNpr !== '0.00' ? (
              <Alert tone="warning" title="Documents are not yet in the books.">
                Commit an import (a file with only the header row is enough) to bring these
                documents in.
              </Alert>
            ) : null}
          </Panel>
          <Panel title="Opening trial balance">
            <OpeningJournalForm
              journal={status.openingJournal}
              accounts={accounts.filter((account) => !account.isControl)}
              idempotencyKey={randomUUID()}
            />
          </Panel>
          <OpeningItemsImport batch={batch} now={new Date().toISOString()} />
        </>
      )}
    </div>,
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}
