import { randomUUID } from 'node:crypto';
import { pageWindow } from '@bos/contracts';

import { Alert } from '@/components/ui/alert';
import { LinkButton } from '@/components/ui/button';
import { Page, PageHeader, Breadcrumb } from '@/components/ui/page';
import { listFiscalYears } from '@/lib/api-gl-periods';
import { listDepreciationRuns } from '@/lib/api-asset-depreciation';
import { requireStaffSession } from '@/lib/bff';
import { getNumberSystems } from '@/lib/display-settings';
import { getPermissionCheck } from '@/lib/live-permissions';

import { ListPager } from '../../invoices/_components/list-pager';
import { DepreciationRunList } from './depreciation-run-list';
import { RunForm } from './run-form';

export const dynamic = 'force-dynamic';

export default async function DepreciationPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await requireStaffSession('/assets/depreciation');
  const can = await getPermissionCheck(session);
  if (!can('asset.read')) {
    return (
      <Page>
        <PageHeader title="Depreciation" />
        <Alert tone="info">Your roles do not include fixed assets.</Alert>
      </Page>
    );
  }
  const params = await searchParams;
  const rawPage = Array.isArray(params.page) ? params.page[0] : params.page;
  const parsedPage = Number(rawPage ?? 1);
  const page = Number.isInteger(parsedPage) && parsedPage > 0 ? parsedPage : 1;
  const window = pageWindow(page, 25);
  const [result, years] = await Promise.all([
    listDepreciationRuns(session, { limit: 25, offset: window.offset }),
    can('asset.depreciate') ? listFiscalYears(session) : Promise.resolve([]),
  ]);
  const periods = years
    .flatMap((year) => year.periods)
    .filter((period) => period.status !== 'hard_closed')
    .sort((a, b) => b.startDate.localeCompare(a.startDate))
    .map(({ id, name }) => ({ id, name }));
  const actualWindow = pageWindow(page, 25, result.total);
  return (
    <Page>
      <Breadcrumb items={[{ label: 'Assets', href: '/assets' }, { label: 'Depreciation' }]} />
      <PageHeader
        title="Depreciation"
        actions={
          can('asset.depreciate') ? (
            <RunForm periods={periods} idempotencyKey={randomUUID()} />
          ) : (
            <LinkButton href="/assets" variant="secondary">
              Assets
            </LinkButton>
          )
        }
      />
      <DepreciationRunList
        runs={result.items}
        total={result.total}
        page={actualWindow.page}
        numberSystems={await getNumberSystems()}
      />
      {result.total > 25 ? (
        <ListPager
          pathname="/assets/depreciation"
          current={params}
          window={actualWindow}
          total={result.total}
          label="Depreciation runs"
        />
      ) : null}
    </Page>
  );
}
