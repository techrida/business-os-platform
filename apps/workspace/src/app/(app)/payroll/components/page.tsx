import { redirect } from 'next/navigation';

import { Alert } from '@/components/ui/alert';
import { EmptyState } from '@/components/ui/empty-state';
import { HubLayout } from '@/components/ui/hub-layout';
import { listPayrollComponents } from '@/lib/api-payroll';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';

import { SetupTabs } from '../_components/setup-tabs';
import { ComponentDialog } from './_components/component-dialog';
import { ComponentTable } from './_components/component-table';
import { TestCalculation } from './_components/test-calculation';

export const dynamic = 'force-dynamic';

export default async function PayrollComponentsPage() {
  const session = await requireStaffSession('/payroll/components');
  const can = await getPermissionCheck(session);
  const reader = can('payroll.config.write') || can('payroll.run.read');
  if (!reader) {
    if (can('payroll.salary.read')) redirect('/payroll/structures');
    return (
      <HubLayout
        entryId="people.payroll"
        title="Payroll setup"
        activeHref="/payroll/components"
        can={can}
      >
        <Alert tone="info">Your roles do not include payroll setup.</Alert>
      </HubLayout>
    );
  }
  const components = await listPayrollComponents(session);
  const writer = can('payroll.config.write');
  return (
    <HubLayout
      entryId="people.payroll"
      title="Payroll setup"
      activeHref="/payroll/components"
      can={can}
      actions={
        writer ? (
          <>
            <ComponentDialog />
            <TestCalculation components={components} />
          </>
        ) : undefined
      }
    >
      <SetupTabs active="components" can={can} />
      {components.length === 0 ? (
        <EmptyState title="No payroll components yet.">
          {writer ? 'Add the first one with New component.' : undefined}
        </EmptyState>
      ) : (
        <ComponentTable components={components} writer={writer} can={can} />
      )}
    </HubLayout>
  );
}
