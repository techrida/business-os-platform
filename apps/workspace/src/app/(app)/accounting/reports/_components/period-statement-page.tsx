import type { StatementDto } from '@bos/contracts';
import { kathmanduDateString } from '@bos/locale';
import Link from 'next/link';
import type { ReactNode } from 'react';

import { Alert } from '@/components/ui/alert';
import { Button, LinkButton } from '@/components/ui/button';
import { HubLayout } from '@/components/ui/hub-layout';
import { PeriodPicker } from '@/components/ui/period-picker';
import { periodParamOf } from '@/components/ui/period-picker-param';
import { apiCodeOf } from '@/lib/api-code';
import { listFiscalYears } from '@/lib/api-gl-periods';
import { requireStaffSession } from '@/lib/bff';
import { getNumberSystems } from '@/lib/display-settings';
import { getPermissionCheck } from '@/lib/live-permissions';
import type { Session } from '@/lib/session';

import { firstParam, resolvePeriod } from '../_lib/statement-links';
import { StatementNotices } from './statement-notices';
import { StatementTable } from './statement-table';

export function StatementForbidden({
  title,
  can,
}: {
  title: string;
  can: Awaited<ReturnType<typeof getPermissionCheck>>;
}) {
  return (
    <HubLayout entryId="finance.ledger" title={title} activeHref="/accounting/reports" can={can}>
      <Alert tone="info" role="alert">
        Your roles do not include the statements.
      </Alert>
    </HubLayout>
  );
}

export interface PeriodStatementPageProps {
  title: string;
  path: string;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
  useUiButtons?: boolean;
  loadExtra?: (
    session: Session,
    params: Record<string, string | string[] | undefined>,
  ) => Promise<{
    queryExtra?: Record<string, string>;
    exportExtra?: Record<string, string>;
    filterNode?: ReactNode;
  }>;
  fetchStatement: (
    session: Session,
    query: {
      from: string;
      to: string;
      compareFrom?: string;
      compareTo?: string;
      [key: string]: string | undefined;
    },
  ) => Promise<StatementDto>;
}

export async function PeriodStatementPage({
  title,
  path,
  searchParams,
  useUiButtons = false,
  loadExtra,
  fetchStatement,
}: PeriodStatementPageProps) {
  const session = await requireStaffSession(path);
  const can = await getPermissionCheck(session);
  if (!can('gl.report.read')) {
    return <StatementForbidden title={title} can={can} />;
  }

  const params = await searchParams;
  const today = kathmanduDateString(new Date());
  const years = await listFiscalYears(session);
  const period = resolvePeriod(firstParam(params.period), years, today);
  const compareRaw = firstParam(params.compare);
  const comparison = compareRaw ? resolvePeriod(compareRaw, years, today) : null;
  const extra = loadExtra ? await loadExtra(session, params) : undefined;

  let dto: StatementDto | null = null;
  try {
    dto = await fetchStatement(session, {
      from: period.from,
      to: period.to,
      ...(comparison ? { compareFrom: comparison.from, compareTo: comparison.to } : {}),
      ...(extra?.queryExtra ?? {}),
    });
  } catch (error) {
    if (apiCodeOf(error) !== 'report_layout_missing') throw error;
  }

  const exportParams = new URLSearchParams({ period: periodParamOf(period.value) });
  if (comparison) exportParams.set('compare', periodParamOf(comparison.value));
  if (extra?.exportExtra) {
    for (const [key, value] of Object.entries(extra.exportExtra)) {
      exportParams.set(key, value);
    }
  }
  const exportHref = `${path}/export?${exportParams.toString()}`;

  return (
    <HubLayout
      entryId="finance.ledger"
      title={title}
      activeHref="/accounting/reports"
      can={can}
      actions={
        useUiButtons ? (
          <LinkButton href={exportHref}>Export CSV</LinkButton>
        ) : (
          <Link href={exportHref}>Export CSV</Link>
        )
      }
    >
      <form method="get" action={path} noValidate style={{ display: 'grid', gap: 16 }}>
        <input type="hidden" name="period" value={periodParamOf(period.value)} />
        <input
          type="hidden"
          name="compare"
          value={comparison ? periodParamOf(comparison.value) : ''}
        />
        <PeriodPicker
          fiscalYears={years}
          value={period.value}
          param="period"
          allowRange
          label="Period"
        />
        <PeriodPicker
          fiscalYears={years}
          value={comparison?.value ?? null}
          allowEmpty
          param="compare"
          allowRange
          label="Compare with"
        />
        {extra?.filterNode ?? null}
        {useUiButtons ? <Button type="submit">Show</Button> : <button type="submit">Show</button>}
      </form>
      <StatementNotices dto={dto} canEditLayouts={can('settings.finance.write')} />
      {dto ? <StatementTable statement={dto} numberSystems={await getNumberSystems()} /> : null}
    </HubLayout>
  );
}
