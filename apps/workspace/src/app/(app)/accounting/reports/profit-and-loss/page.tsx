import { kathmanduDateString } from '@bos/locale';
import type { StatementDto } from '@bos/contracts';
import type { Metadata } from 'next';
import Link from 'next/link';
import { z } from 'zod';

import { Alert } from '@/components/ui/alert';
import { Field, Select } from '@/components/ui/field';
import { HubLayout } from '@/components/ui/hub-layout';
import { PeriodPicker } from '@/components/ui/period-picker';
import { periodParamOf } from '@/components/ui/period-picker-param';
import { getNumberSystems } from '@/lib/display-settings';
import { listFiscalYears } from '@/lib/api-gl-periods';
import { listProjects } from '@/lib/api-projects';
import { getProfitAndLoss } from '@/lib/api-gl-reports';
import { apiCodeOf } from '@/lib/api-code';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';

import { StatementNotices } from '../_components/statement-notices';
import { StatementTable } from '../_components/statement-table';
import { resolvePeriod } from '../_lib/statement-links';

export const metadata: Metadata = { title: 'Profit and loss · Business OS' };
export const dynamic = 'force-dynamic';

const PATH = '/accounting/reports/profit-and-loss';
const GUID = z.guid();

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export default async function ProfitAndLossPage({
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
        title="Profit and loss"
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
  const rawProjectId = first(params.projectId);
  const projectId = rawProjectId && GUID.safeParse(rawProjectId).success ? rawProjectId : undefined;
  const projectPage = await listProjects(session, { limit: 100 }).catch(() => ({
    items: [],
    total: 0,
  }));
  let dto: StatementDto | null = null;
  try {
    dto = await getProfitAndLoss(session, {
      from: period.from,
      to: period.to,
      ...(comparison ? { compareFrom: comparison.from, compareTo: comparison.to } : {}),
      ...(projectId ? { projectId } : {}),
    });
  } catch (error) {
    if (apiCodeOf(error) !== 'report_layout_missing') throw error;
  }

  const exportParams = new URLSearchParams({ period: periodParamOf(period.value) });
  if (comparison) exportParams.set('compare', periodParamOf(comparison.value));
  if (projectId) exportParams.set('projectId', projectId);
  const exportHref = `${PATH}/export?${exportParams.toString()}`;

  return (
    <HubLayout
      entryId="finance.ledger"
      title="Profit and loss"
      activeHref="/accounting/reports"
      can={can}
      actions={<Link href={exportHref}>Export CSV</Link>}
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
        <Field label="Project">
          {(control) => (
            <Select
              {...control}
              name="projectId"
              value={projectId ?? ''}
              options={[
                { value: '', label: 'All projects' },
                ...projectPage.items.map((project) => ({
                  value: project.id,
                  label: `${project.code} ${project.name}`,
                })),
              ]}
            />
          )}
        </Field>
        <button type="submit">Show</button>
      </form>
      <StatementNotices dto={dto} canEditLayouts={can('settings.finance.write')} />
      {dto ? <StatementTable statement={dto} numberSystems={await getNumberSystems()} /> : null}
    </HubLayout>
  );
}
