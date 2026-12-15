import { kathmanduDateString } from '@bos/locale';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';

import { AdvanceForm } from '@/components/people/expenses/advance-form';
import { Breadcrumb, Page, PageHeader } from '@/components/ui/page';
import { getSetting } from '@/lib/api-admin';
import { listCostCenters } from '@/lib/api-procurement';
import { listProjects } from '@/lib/api-projects';
import { requireStaffSession } from '@/lib/bff';
import { getGrants, hasGrant } from '@/lib/grants';

import { section } from '../../../settings/section';
import { SectionError } from '../../../settings/ui';

export const metadata: Metadata = { title: 'Request advance · Business OS' };

function settingDays(value: unknown): number | null {
  const numeric =
    typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  return Number.isInteger(numeric) && numeric >= 1 && numeric <= 365 ? numeric : null;
}

export default async function NewAdvancePage(): Promise<React.JSX.Element> {
  const session = await requireStaffSession('/expenses/advances/new');
  if (!hasGrant(await getGrants(session), 'expense.claim')) redirect('/expenses/advances');
  const [costCenters, projects, settlement] = await Promise.all([
    section('view cost centres', () =>
      listCostCenters(session).then((all) =>
        all.filter((center) => center.active).map(({ id, name }) => ({ id, name })),
      ),
    ),
    section('view projects', () =>
      listProjects(session).then((page) => page.items.map(({ id, name }) => ({ id, name }))),
    ),
    section('view the advance settlement period', () =>
      getSetting(session, 'expense.advance.settlement_days'),
    ),
  ]);
  const settlementDays = settlement.ok ? settingDays(settlement.data.value) : undefined;
  return (
    <Page width="narrow">
      <Breadcrumb
        items={[{ href: '/expenses/advances', label: 'Advances' }, { label: 'Request advance' }]}
      />
      <PageHeader title="Request advance" />
      {!costCenters.ok ? <SectionError message={costCenters.message} /> : null}
      {!projects.ok ? <SectionError message={projects.message} /> : null}
      {costCenters.ok ? (
        <AdvanceForm
          advance={null}
          costCenters={costCenters.data}
          projects={projects.ok ? projects.data : []}
          today={kathmanduDateString(new Date())}
          settlementDays={settlementDays}
        />
      ) : null}
    </Page>
  );
}
