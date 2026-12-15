import Link from 'next/link';
import { JournalListQuerySchema } from '@bos/contracts';
import type { Metadata } from 'next';

import { Alert } from '@/components/ui/alert';
import { DatePicker } from '@/components/ui/date-picker';
import { EmptyState } from '@/components/ui/empty-state';
import { Field } from '@/components/ui/field';
import { HubLayout } from '@/components/ui/hub-layout';
import { listJournals } from '@/lib/api-gl-journals';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';
import { journalsFailure } from '../_lib/journals-failure';

export const metadata: Metadata = { title: 'Journals · Business OS' };
export const dynamic = 'force-dynamic';
const PATH = '/accounting/journals';

export default async function JournalsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await requireStaffSession(PATH);
  const can = await getPermissionCheck(session);
  const params = await searchParams;
  const parsed = JournalListQuerySchema.safeParse(
    Object.fromEntries(Object.entries(params).filter(([, v]) => typeof v === 'string' && v !== '')),
  );
  let result: Awaited<ReturnType<typeof listJournals>> | null = null;
  let problem: ReturnType<typeof journalsFailure> | null = null;
  if (can('gl.journal.read') && parsed.success) {
    try {
      result = await listJournals(session, parsed.data);
    } catch (error) {
      problem = journalsFailure(error);
    }
  }
  return (
    <HubLayout entryId="finance.ledger.journals" title="Journals" activeHref={PATH} can={can}>
      {!can('gl.journal.read') ? (
        <Alert tone="info" role="alert">
          Your roles do not include journal access.
        </Alert>
      ) : problem || !parsed.success ? (
        <Alert tone="error" role="alert">
          {problem?.message ?? 'Choose valid journal filters.'}
        </Alert>
      ) : result?.items.length ? (
        <>
          <form
            noValidate
            method="get"
            style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'end' }}
          >
            <Field label="From" optional>
              {(control) => (
                <DatePicker
                  {...control}
                  name="from"
                  defaultValue={parsed.data.from}
                  showBs={false}
                />
              )}
            </Field>
            <Field label="To" optional>
              {(control) => (
                <DatePicker {...control} name="to" defaultValue={parsed.data.to} showBs={false} />
              )}
            </Field>
            <label>
              Number starts with <input name="number" defaultValue={parsed.data.number} />
            </label>
            <button type="submit">Filter</button>
          </form>
          <form noValidate method="post" action={`${PATH}/export`}>
            <input type="hidden" name="from" value={parsed.data.from ?? ''} />
            <input type="hidden" name="to" value={parsed.data.to ?? ''} />
            <button type="submit">Export CSV</button>
          </form>
          <div style={{ overflowX: 'auto' }}>
            <table>
              <thead>
                <tr>
                  <th scope="col">Date</th>
                  <th scope="col">Journal</th>
                  <th scope="col">Type</th>
                  <th scope="col">Source</th>
                  <th scope="col">Memo</th>
                  <th scope="col">NPR</th>
                </tr>
              </thead>
              <tbody>
                {result.items.map((row) => (
                  <tr key={row.id}>
                    <td>{row.accountingDate}</td>
                    <th scope="row">
                      <Link href={`${PATH}/${row.id}`}>
                        {row.number ?? 'Journal'}
                        {row.superseded ? ' · superseded' : ''}
                      </Link>
                    </th>
                    <td>{row.journalType}</td>
                    <td>{row.sourceNumber ?? row.sourceType}</td>
                    <td>{row.memo ?? '—'}</td>
                    <td>{row.totalNpr}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p>{result.total} journals</p>
        </>
      ) : (
        <EmptyState title="No journals match these filters." />
      )}
    </HubLayout>
  );
}
