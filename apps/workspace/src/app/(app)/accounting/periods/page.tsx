import { randomUUID } from 'node:crypto';

import type { FiscalYearDto } from '@bos/contracts';
import { fiscalYearOf } from '@bos/locale';
import type { Metadata } from 'next';

import { isGuid } from '@/components/p2/customers/format';
import { Alert } from '@/components/ui/alert';
import { EmptyState } from '@/components/ui/empty-state';
import { HubLayout } from '@/components/ui/hub-layout';
import { listFiscalYears } from '@/lib/api-gl-periods';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';
import { loadRecordApproval, type RecordApproval } from '@/lib/record-approval.server';

import { CreateFiscalYearDialog } from './_components/create-fiscal-year-dialog';
import { FiscalYearList } from './_components/fiscal-year-list';
import { periodsFailure } from './_lib/failure';

export const metadata: Metadata = { title: 'Periods · Business OS' };
export const dynamic = 'force-dynamic';

const PATH = '/accounting/periods';

function nextFiscalYearLabel(years: readonly FiscalYearDto[]): string {
  if (years.length === 0) return fiscalYearOf(new Date());
  const newest = [...years].sort((a, b) => b.startDate.localeCompare(a.startDate))[0]!;
  const start = Number(newest.label.slice(0, 4));
  return `${start + 1}/${String((start + 2) % 100).padStart(2, '0')}`;
}

export default async function PeriodsPage({
  searchParams,
}: {
  searchParams: Promise<{ period?: string }>;
}) {
  const session = await requireStaffSession(PATH);
  const can = await getPermissionCheck(session);
  const canRead = can('gl.period.close') || can('gl.account.read');
  const canClose = can('gl.period.close');
  const params = await searchParams;
  const selectedPeriodId = params.period && isGuid(params.period) ? params.period : null;

  let years: FiscalYearDto[] = [];
  let approval: RecordApproval | null = null;
  let problem: ReturnType<typeof periodsFailure> | null = null;

  if (canRead) {
    try {
      years = await listFiscalYears(session);
      if (selectedPeriodId !== null) {
        const selected = years
          .flatMap((year) => year.periods)
          .find((period) => period.id === selectedPeriodId);
        if (selected?.reopenRequestId) {
          approval = await loadRecordApproval(session, selected.reopenRequestId);
        }
      }
    } catch (err) {
      problem = periodsFailure(err, 'load');
    }
  }

  const actions =
    canRead && !problem && canClose ? (
      <CreateFiscalYearDialog nextLabel={nextFiscalYearLabel(years)} keySeed={randomUUID()} />
    ) : null;

  return (
    <HubLayout
      entryId="finance.period-close"
      title="Periods"
      activeHref={PATH}
      can={can}
      actions={actions}
    >
      {!canRead ? (
        <Alert tone="info" role="alert" title="Your roles do not include accounting periods." />
      ) : problem ? (
        <Alert
          tone={problem.status === 403 ? 'info' : 'error'}
          role="alert"
          actions={problem.status === 403 ? null : <a href={PATH}>Reload this page</a>}
        >
          {problem.message}
        </Alert>
      ) : years.length === 0 ? (
        <EmptyState title="No fiscal year yet. Create the first one to date documents into periods." />
      ) : (
        <FiscalYearList
          years={years}
          canClose={canClose}
          selectedPeriodId={selectedPeriodId}
          approval={approval}
        />
      )}
    </HubLayout>
  );
}
