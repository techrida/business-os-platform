import type { Metadata } from 'next';
import { Button, LinkButton } from '@/components/ui/button';
import { z } from 'zod';

import { Alert } from '@/components/ui/alert';
import { BooksBanner } from '@/components/ui/books-banner';
import { Field } from '@/components/ui/field';
import { HubLayout } from '@/components/ui/hub-layout';
import { PeriodPicker } from '@/components/ui/period-picker';
import { periodParamOf } from '@/components/ui/period-picker-param';
import { Select } from '@/components/ui/select';
import { listFiscalYears } from '@/lib/api-gl-periods';
import { getProjectProfitability } from '@/lib/api-gl-reports';
import { listProjects } from '@/lib/api-projects';
import { requireStaffSession } from '@/lib/bff';
import { getNumberSystems } from '@/lib/display-settings';
import { getPermissionCheck } from '@/lib/live-permissions';
import { kathmanduDateString } from '@bos/locale';

import { ProjectProfitabilityTable } from './project-profitability-table';
import { resolvePeriod } from '../_lib/statement-links';

export const metadata: Metadata = { title: 'Project profitability · Business OS' };
export const dynamic = 'force-dynamic';

const PATH = '/accounting/reports/projects';
const GUID = z.guid();

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export default async function ProjectProfitabilityPage({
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
        title="Project profitability"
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
  const rawProjectId = first(params.projectId);
  const projectId = rawProjectId && GUID.safeParse(rawProjectId).success ? rawProjectId : undefined;
  const projectPage = await listProjects(session, { limit: 100 }).catch(() => ({
    items: [],
    total: 0,
  }));
  const report = await getProjectProfitability(session, {
    from: period.from,
    to: period.to,
    ...(projectId ? { projectId } : {}),
  });

  const exportParams = new URLSearchParams({ period: periodParamOf(period.value) });
  if (projectId) exportParams.set('projectId', projectId);

  return (
    <HubLayout
      entryId="finance.ledger"
      title="Project profitability"
      activeHref="/accounting/reports"
      can={can}
      actions={
        <LinkButton href={`${PATH}/export?${exportParams.toString()}`}>Export CSV</LinkButton>
      }
    >
      <form
        method="get"
        action={PATH}
        noValidate
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: 16,
          alignItems: 'end',
          justifyContent: 'flex-end',
          marginBlockEnd: 16,
        }}
      >
        <input type="hidden" name="period" value={periodParamOf(period.value)} />
        <PeriodPicker
          fiscalYears={years}
          value={period.value}
          param="period"
          allowRange
          label="Period"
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
        <Button type="submit">Show</Button>
      </form>
      <BooksBanner
        state={report.booksState}
        unpostedEvents={report.unpostedEvents}
        reviewed={report.reviewed}
      />
      <ProjectProfitabilityTable report={report} numberSystems={await getNumberSystems()} />
    </HubLayout>
  );
}
