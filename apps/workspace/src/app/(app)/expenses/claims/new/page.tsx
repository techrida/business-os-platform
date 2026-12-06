import { kathmanduDateString } from '@bos/locale';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';

import { ClaimForm } from '@/components/people/expenses/claim-form';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { PhoneTaskLayout } from '@/components/ui/phone-task-layout';
import { listExpenseCategories } from '@/lib/api-expenses';
import { listCostCenters } from '@/lib/api-procurement';
import { listProjects } from '@/lib/api-projects';
import { requireStaffSession } from '@/lib/bff';
import { getGrants, hasGrant } from '@/lib/grants';

export const metadata: Metadata = { title: 'New expense · Business OS' };

export default async function NewExpenseClaimPage() {
  const session = await requireStaffSession('/expenses/claims/new');
  const grants = await getGrants(session);
  if (!hasGrant(grants, 'expense.claim')) redirect('/expenses');
  const [categories, costCenters, projects] = await Promise.all([
    listExpenseCategories(session).then((all) => all.filter((c) => c.status === 'active')),
    listCostCenters(session).then((all) => all.filter((c) => c.active)),
    listProjects(session)
      .then((page) => page.items.map((p) => ({ id: p.id, name: p.name })))
      .catch(() => []),
  ]);
  if (categories.length === 0) {
    return (
      <PhoneTaskLayout
        title="New expense"
        backHref="/expenses"
        primaryAction={<Button disabled>Submit claim</Button>}
      >
        <EmptyState title="No expense categories yet">
          Ask Finance to set up the expense categories.
        </EmptyState>
      </PhoneTaskLayout>
    );
  }
  return (
    <ClaimForm
      claim={null}
      categories={categories}
      costCenters={costCenters}
      projects={projects}
      today={kathmanduDateString(new Date())}
      layout={{ title: 'New expense', backHref: '/expenses', primaryLabel: 'Submit claim' }}
    />
  );
}
