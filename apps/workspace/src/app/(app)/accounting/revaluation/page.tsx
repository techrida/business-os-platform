import { randomUUID } from 'node:crypto';

import { DEFAULT_ROWS } from '@bos/contracts';
import type { FiscalYearDto } from '@bos/contracts';
import type { ReactNode } from 'react';
import type { Metadata } from 'next';

import { Alert } from '@/components/ui/alert';
import { HubDescription, HubLayout } from '@/components/ui/hub-layout';
import { listFxRevaluations } from '@/lib/api-fx';
import { listFiscalYears } from '@/lib/api-gl-periods';
import { requireStaffSession } from '@/lib/bff';
import { getNumberSystems } from '@/lib/display-settings';
import { getPermissionCheck } from '@/lib/live-permissions';

import { todayInKathmandu } from '../../settings/format';
import { RevaluationRunList } from './revaluation-run-list';
import { RunForm } from './run-form';

export const metadata: Metadata = { title: 'Revaluation · Business OS' };

const PATH = '/accounting/revaluation';
const PAGE_SIZE = DEFAULT_ROWS;

function pageOf(value: string | string[] | undefined): number {
  const raw = Array.isArray(value) ? value[0] : value;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : 1;
}

function endedPeriods(years: FiscalYearDto[]): { id: string; name: string; endDate: string }[] {
  const today = todayInKathmandu();
  return years
    .flatMap((year) => year.periods)
    .filter((period) => period.status !== 'hard_closed' && period.endDate <= today)
    .sort((a, b) => b.endDate.localeCompare(a.endDate))
    .map((period) => ({ id: period.id, name: period.name, endDate: period.endDate }));
}

export default async function RevaluationPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string | string[] }>;
}) {
  const session = await requireStaffSession(PATH);
  const can = await getPermissionCheck(session);
  const [params, numberSystems] = await Promise.all([searchParams, getNumberSystems()]);
  const page = pageOf(params.page);
  const canRun = can('fx.revalue');
  const canRead = canRun || can('gl.report.read');
  const hub = (children: ReactNode) => (
    <HubLayout entryId="finance.period-close" title="Revaluation" activeHref={PATH} can={can}>
      <HubDescription>
        Open foreign-currency receivables, payables and bank balances restated at the rate of the
        month’s last day. The difference posts on that day and reverses on the first day of the next
        month.
      </HubDescription>
      {children}
    </HubLayout>
  );

  if (!canRead)
    return hub(
      <Alert tone="info" role="alert">
        Your roles do not include currency revaluation.
      </Alert>,
    );

  const [result, years] = await Promise.all([
    listFxRevaluations(session, { limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE }),
    canRun ? listFiscalYears(session) : Promise.resolve([]),
  ]);
  const periods = endedPeriods(years);

  return hub(
    <>
      {canRun ? <RunForm periods={periods} idempotencyKey={randomUUID()} /> : null}
      <RevaluationRunList
        runs={result.items}
        total={result.total}
        page={page}
        numberSystems={numberSystems}
      />
    </>,
  );
}
