import { kathmanduDateString } from '@bos/locale';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';

import { AdvanceForm } from '@/components/people/expenses/advance-form';
import { Breadcrumb, Page, PageHeader } from '@/components/ui/page';
import { requireStaffSession } from '@/lib/bff';
import { getGrants, hasGrant } from '@/lib/grants';

import { SectionError } from '../../../settings/ui';
import { loadAdvanceFormData } from '../advance-form-data';

export const metadata: Metadata = { title: 'Request advance · Business OS' };

export default async function NewAdvancePage(): Promise<React.JSX.Element> {
  const session = await requireStaffSession('/expenses/advances/new');
  if (!hasGrant(await getGrants(session), 'expense.claim')) redirect('/expenses/advances');
  const { costCenters, projects, settlementDays } = await loadAdvanceFormData(session);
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
