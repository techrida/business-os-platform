import type { Metadata } from 'next';
import { Button, LinkButton } from '@/components/ui/button';
import type { StatementDto } from '@bos/contracts';

import { Alert } from '@/components/ui/alert';
import { HubLayout } from '@/components/ui/hub-layout';
import { PeriodPicker } from '@/components/ui/period-picker';
import { periodParamOf } from '@/components/ui/period-picker-param';
import { getNumberSystems } from '@/lib/display-settings';
import { listFiscalYears } from '@/lib/api-gl-periods';
import { getCashFlow } from '@/lib/api-gl-reports';
import { apiCodeOf } from '@/lib/api-code';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';
import { kathmanduDateString } from '@bos/locale';

import { StatementNotices } from '../_components/statement-notices';
import { StatementTable } from '../_components/statement-table';
import { resolvePeriod } from '../_lib/statement-links';

export const metadata: Metadata = { title: 'Cash flow · Business OS' };
export const dynamic = 'force-dynamic';

const PATH = '/accounting/reports/cash-flow';

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export default async function CashFlowPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await requireStaffSession(PATH);
  const can = await getPermissionCheck(session);
  if (!can('gl.report.read')) {
    return (
      <HubLayout
        entryId="finance.ledger"
        title="Cash flow"
        activeHref="/accounting/reports"
        can={can}
      >
        <Alert tone="info" role="alert">
          Your roles do not include the statements.
        </Alert>
      </HubLayout>
    );
  }

  const params = await searchParams;
  const today = kathmanduDateString(new Date());
  const years = await listFiscalYears(session);
  const period = resolvePeriod(first(params.period), years, today);
  const compareRaw = first(params.compare);
  const comparison = compareRaw ? resolvePeriod(compareRaw, years, today) : null;
  let dto: StatementDto | null = null;
  try {
    dto = await getCashFlow(session, {
      from: period.from,
      to: period.to,
      ...(comparison ? { compareFrom: comparison.from, compareTo: comparison.to } : {}),
    });
  } catch (error) {
    if (apiCodeOf(error) !== 'report_layout_missing') throw error;
  }

  const exportParams = new URLSearchParams({ period: periodParamOf(period.value) });
  if (comparison) exportParams.set('compare', periodParamOf(comparison.value));
  const exportHref = `${PATH}/export?${exportParams.toString()}`;

  return (
    <HubLayout
      entryId="finance.ledger"
      title="Cash flow"
      activeHref="/accounting/reports"
      can={can}
      actions={<LinkButton href={exportHref}>Export CSV</LinkButton>}
    >
      <form method="get" action={PATH} noValidate style={{ display: 'grid', gap: 16 }}>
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
        <Button type="submit">Show</Button>
      </form>
      <StatementNotices dto={dto} canEditLayouts={can('settings.finance.write')} />
      {dto ? <StatementTable statement={dto} numberSystems={await getNumberSystems()} /> : null}
    </HubLayout>
  );
}
