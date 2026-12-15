import type { ManualJournalKind, ManualJournalStatus } from '@bos/contracts';
import {
  DEFAULT_ROWS,
  MANUAL_JOURNAL_KINDS,
  MANUAL_JOURNAL_STATUSES,
  ManualJournalKindSchema,
  ManualJournalStatusSchema,
  pageWindow,
} from '@bos/contracts';
import type { Metadata } from 'next';

import { Alert } from '@/components/ui/alert';
import { EmptyState } from '@/components/ui/empty-state';
import { LinkButton } from '@/components/ui/button';
import { HubLayout } from '@/components/ui/hub-layout';
import { ResultCount } from '@/components/ui/filter-bar';
import { listManualJournals } from '@/lib/api-gl-manual-journals';
import { requireStaffSession } from '@/lib/bff';
import { getNumberSystems } from '@/lib/display-settings';
import { getPermissionCheck } from '@/lib/live-permissions';
import { hrefWith, readList } from '@/lib/list-params';

import { ListPager } from '../../invoices/_components/list-pager';
import { ManualJournalFilters } from './_components/manual-journal-form';
import { ManualJournalTable } from './_components/manual-journal-table';
import { manualJournalFailure } from './_lib/failure';

export const metadata: Metadata = { title: 'Manual journals · Business OS' };
export const dynamic = 'force-dynamic';

const PATH = '/accounting/manual-journals';
const LIST = {
  single: { status: MANUAL_JOURNAL_STATUSES, kind: MANUAL_JOURNAL_KINDS },
  rows: { allowed: [25, 50, 100], default: DEFAULT_ROWS },
} as const;

export default async function ManualJournalsPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; kind?: string; page?: string; rows?: string }>;
}) {
  const session = await requireStaffSession(PATH);
  const can = await getPermissionCheck(session);
  const canPrepare = can('gl.journal.prepare');
  const canRead = canPrepare || can('gl.journal.read');
  const params = await searchParams;
  const list = readList(params, LIST);
  const statusResult = ManualJournalStatusSchema.safeParse(list.single.status);
  const kindResult = ManualJournalKindSchema.safeParse(list.single.kind);
  const status: ManualJournalStatus | undefined = statusResult.success
    ? statusResult.data
    : undefined;
  const kind: ManualJournalKind | undefined = kindResult.success ? kindResult.data : undefined;
  const numberSystemsPromise = getNumberSystems();

  let items: Awaited<ReturnType<typeof listManualJournals>>['items'] | null = null;
  let total = 0;
  let window = pageWindow(list.page, list.rows);
  let problem: ReturnType<typeof manualJournalFailure> | null = null;
  if (canRead) {
    try {
      const fetch = () =>
        listManualJournals(session, { status, kind, limit: window.limit, offset: window.offset });
      let result = await fetch();
      const clamped = pageWindow(list.page, list.rows, result.total);
      if (result.items.length === 0 && result.total > 0 && clamped.page !== window.page) {
        window = clamped;
        result = await fetch();
      } else {
        window = clamped;
      }
      items = result.items;
      total = result.total;
    } catch (err) {
      problem = manualJournalFailure(err, 'load');
    }
  }

  const numberSystems = await numberSystemsPromise;
  const actions = canPrepare ? (
    <LinkButton href={`${PATH}/new`}>New manual journal</LinkButton>
  ) : null;

  return (
    <HubLayout
      entryId="finance.ledger"
      title="Manual journals"
      activeHref={PATH}
      can={can}
      actions={actions}
    >
      {!canRead ? (
        <Alert tone="info" role="alert" title="Your roles do not include manual journals." />
      ) : problem !== null ? (
        <Alert
          tone={problem.status === 403 ? 'info' : 'error'}
          role="alert"
          title="Manual journals did not load."
          actions={
            problem.reload ? (
              <LinkButton href={hrefWith(PATH, params, {})} variant="secondary">
                Reload
              </LinkButton>
            ) : null
          }
        >
          {problem.message}
        </Alert>
      ) : (
        <>
          <ManualJournalFilters status={status ?? ''} kind={kind ?? ''} rows={list.rows} />
          <ResultCount shown={items?.length ?? 0} total={total} noun="manual journal" />
          {items?.length === 0 ? (
            status !== undefined || kind !== undefined ? (
              <EmptyState
                title="No manual journals match these filters."
                icon="search"
                action={
                  <LinkButton href={PATH} variant="secondary">
                    Clear filters
                  </LinkButton>
                }
              />
            ) : (
              <EmptyState title="No manual journals yet." action={actions} />
            )
          ) : items !== null ? (
            <>
              <ManualJournalTable journals={items} numberSystems={numberSystems} />
              {total > window.limit ? (
                <ListPager
                  pathname={PATH}
                  current={params}
                  window={window}
                  total={total}
                  label="Manual journal pages"
                />
              ) : null}
            </>
          ) : null}
        </>
      )}
    </HubLayout>
  );
}
