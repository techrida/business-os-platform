import type { Metadata } from 'next';
import type { ReactNode } from 'react';

import { Alert } from '@/components/ui/alert';
import { EmptyState } from '@/components/ui/empty-state';
import { HubLayout } from '@/components/ui/hub-layout';
import { listCompanyBankAccounts } from '@/lib/api-company-accounts';
import { listEmployeePayables } from '@/lib/api-employee-payouts';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';

import { EmployeePayableTable } from './_components/employee-payable-table';
import { employeePayoutFailure } from './_lib/failure';
import { groupPayables } from './_lib/group';

export const metadata: Metadata = { title: 'Employee payables · Business OS' };
export const dynamic = 'force-dynamic';

export default async function EmployeePayablesPage() {
  const session = await requireStaffSession('/payables/employees');
  const can = await getPermissionCheck(session);
  const hub = (children: ReactNode) => (
    <HubLayout
      entryId="core.payments"
      title="Employee payables"
      activeHref="/payables/employees"
      can={can}
    >
      {children}
    </HubLayout>
  );
  if (!can('payables.payout.record') || !can('expense.read')) {
    return hub(
      <Alert tone="info" role="alert" title="Your roles do not include employee payments." />,
    );
  }

  try {
    const [payables, allAccounts] = await Promise.all([
      listEmployeePayables(session, { limit: 200 }),
      listCompanyBankAccounts(session),
    ]);
    const accounts = allAccounts.filter(
      (account) => account.currency === 'NPR' && account.status === 'active',
    );
    return hub(
      payables.items.length === 0 ? (
        <EmptyState title="Nothing waiting for payment." />
      ) : (
        <EmployeePayableTable groups={groupPayables(payables.items)} accounts={accounts} />
      ),
    );
  } catch (err) {
    const failure = employeePayoutFailure(err);
    return hub(
      <Alert tone={failure.status === 403 ? 'info' : 'error'} role="alert">
        {failure.status === 403 ? 'Your roles do not include employee payments.' : failure.message}
      </Alert>,
    );
  }
}
