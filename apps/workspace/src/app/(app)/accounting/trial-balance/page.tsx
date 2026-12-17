import { TrialBalanceQuerySchema } from '@bos/contracts';
import { kathmanduDateString } from '@bos/locale';
import type { Metadata } from 'next';

import { Alert } from '@/components/ui/alert';
import { BooksBanner } from '@/components/ui/books-banner';
import { EmptyState } from '@/components/ui/empty-state';
import { HubLayout } from '@/components/ui/hub-layout';
import { PeriodPicker } from '@/components/ui/period-picker';
import { listFiscalYears } from '@/lib/api-gl-periods';
import { getTrialBalance } from '@/lib/api-gl-journals';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';

import { TrialBalanceTable } from './trial-balance-table';

export const metadata: Metadata = { title: 'Trial balance · Business OS' };
export const dynamic = 'force-dynamic';
const PATH = '/accounting/trial-balance';

export default async function TrialBalancePage({
  searchParams,
}: {
  searchParams: Promise<{ period?: string }>;
}) {
  const session = await requireStaffSession(PATH);
  const can = await getPermissionCheck(session);
  const params = await searchParams;
  const years = can('gl.report.read') ? await listFiscalYears(session).catch(() => []) : [];
  const allPeriods = years.flatMap((year) => year.periods);
  const today = kathmanduDateString(new Date());
  const selected =
    allPeriods.find((period) => period.id === params.period) ??
    allPeriods.find((period) => period.startDate <= today && today <= period.endDate) ??
    [...allPeriods].sort((a, b) => b.endDate.localeCompare(a.endDate))[0];
  const query = TrialBalanceQuerySchema.safeParse(
    params.period ? { periodId: params.period } : selected ? { periodId: selected.id } : {},
  );
  const report =
    can('gl.report.read') && query.success
      ? await getTrialBalance(session, query.data).catch(() => null)
      : null;
  return (
    <HubLayout
      entryId="finance.ledger.trial-balance"
      title="Trial balance"
      activeHref={PATH}
      can={can}
    >
      {!can('gl.report.read') ? (
        <Alert tone="info" role="alert">
          Your roles do not include trial balance access.
        </Alert>
      ) : !selected ? (
        <EmptyState title="Create a fiscal year before viewing the trial balance." />
      ) : !report ? (
        <Alert tone="error" role="alert">
          The trial balance could not be loaded. Reload this page to try again.
        </Alert>
      ) : (
        <>
          <PeriodPicker
            fiscalYears={years}
            value={{ kind: 'period', periodId: selected.id }}
            param="period"
          />
          <BooksBanner
            state={report.state}
            unpostedEvents={report.unpostedEvents}
            reviewed={report.reviewed}
          />
          <form noValidate method="post" action={`${PATH}/export`}>
            <input type="hidden" name="periodId" value={selected.id} />
            <button type="submit">Export CSV</button>
          </form>
          <TrialBalanceTable
            rows={report.rows}
            totalDebitNpr={report.totalDebitNpr}
            totalCreditNpr={report.totalCreditNpr}
            from={report.from}
            asOf={report.asOf}
          />
        </>
      )}
    </HubLayout>
  );
}
