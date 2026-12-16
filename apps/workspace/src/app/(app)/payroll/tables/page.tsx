import { redirect } from 'next/navigation';

import { Alert } from '@/components/ui/alert';
import { EmptyState } from '@/components/ui/empty-state';
import { HubLayout } from '@/components/ui/hub-layout';
import { listPayrollTables } from '@/lib/api-payroll';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';

import { SetupTabs } from '../_components/setup-tabs';
import { PayrollTableEditor } from './_components/payroll-table-editor';
import { PayrollTableList } from './_components/payroll-table-list';

export const dynamic = 'force-dynamic';

export default async function PayrollTablesPage() {
  const session = await requireStaffSession('/payroll/tables');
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
  const tables = await listPayrollTables(session);
  const writer = can('payroll.config.write');
  return (
    <HubLayout
      entryId="people.payroll"
      title="Payroll setup"
      activeHref="/payroll/components"
      can={can}
      actions={writer ? <PayrollTableEditor /> : undefined}
    >
      <SetupTabs active="tables" can={can} />
      {tables.length === 0 ? (
        <EmptyState title="No band tables yet.">
          Income tax bands live here, for example under the key income_tax.
        </EmptyState>
      ) : (
        <PayrollTableList tables={tables} writer={writer} can={can} />
      )}
    </HubLayout>
  );
}
