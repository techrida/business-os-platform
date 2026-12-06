import { kathmanduDateString } from '@bos/locale';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { AdjustBalanceDialog } from '@/components/people/leave/adjust-balance-dialog';
import { LeaveBalanceCards } from '@/components/people/leave/balance-cards';
import { BalanceLedger } from '@/components/people/leave/balance-ledger';
import { Breadcrumb, Page, PageHeader } from '@/components/ui/page';
import { Panel } from '@/components/ui/panel';
import { ApiError } from '@/lib/api';
import { getEmployee } from '@/lib/api-employees';
import {
  listLeaveBalanceEntries,
  listLeaveBalances,
  listLeaveTypes,
  listLeaveYears,
} from '@/lib/api-leave';
import { requireStaffSession } from '@/lib/bff';
import { getGrants, hasGrant } from '@/lib/grants';

import { section } from '../../../settings/section';
import { SectionError } from '../../../settings/ui';
import { defaultYearId, idParam } from '../year';

// One employee's leave balances and append-only ledger (P7 unit H11), with an adjustment for HR.

export const metadata: Metadata = { title: 'Leave balance · Business OS' };

export default async function LeaveBalancePage(props: {
  params: Promise<{ employeeId: string }>;
  searchParams: Promise<{ year?: string }>;
}): Promise<React.JSX.Element> {
  const { employeeId } = await props.params;
  const session = await requireStaffSession(`/leave/admin/${employeeId}`);
  // The API's ParseUUIDPipe answers 400 to anything else; that is a page that does not exist.
  if (idParam(employeeId) === undefined) notFound();
  const year = idParam((await props.searchParams).year);

  const [employee, grants, years, types] = await Promise.all([
    getEmployee(session, employeeId).catch((error: unknown) => {
      if (error instanceof ApiError && error.status === 404) notFound();
      throw error;
    }),
    getGrants(session),
    section('view leave years', () => listLeaveYears(session)),
    section('view leave types', () => listLeaveTypes(session)),
  ]);
  // One year for both reads: the ledger route returns every year's entries when it is not told one.
  const chosenYear = defaultYearId(
    years.ok ? years.data : [],
    year,
    kathmanduDateString(new Date()),
  );
  const leaveYear = chosenYear === '' ? {} : { leaveYearId: chosenYear };
  const [balances, entries] = await Promise.all([
    section('view leave balances', () => listLeaveBalances(session, { employeeId, ...leaveYear })),
    section('view the balance ledger', () =>
      listLeaveBalanceEntries(session, employeeId, leaveYear),
    ),
  ]);
  const yearList = years.ok ? years.data : [];
  const typeList = types.ok ? types.data : [];
  const active = typeList.filter((t) => t.status === 'active');
  const typeNames = Object.fromEntries(typeList.map((t) => [t.id, t.name]));

  return (
    <Page>
      <Breadcrumb
        items={[{ label: 'Leave', href: '/leave/admin' }, { label: employee.displayName }]}
      />
      <PageHeader
        title={`Leave balance: ${employee.displayName}`}
        actions={
          hasGrant(grants, 'leave.balance.adjust') && active.length > 0 && yearList.length > 0 ? (
            <AdjustBalanceDialog
              employees={[
                {
                  id: employee.id,
                  name: employee.displayName,
                  employeeNo: employee.employeeNo ?? '',
                },
              ]}
              types={active.map((t) => ({ id: t.id, name: t.name }))}
              years={yearList.map((y) => ({
                id: y.id,
                label: y.label,
                startDate: y.startDate,
                endDate: y.endDate,
              }))}
              defaultYearId={chosenYear}
            />
          ) : undefined
        }
      />
      {balances.ok ? (
        <LeaveBalanceCards balances={balances.data.items} />
      ) : (
        <SectionError message={balances.message} />
      )}
      <Panel title="Balance ledger">
        {entries.ok ? (
          <BalanceLedger entries={entries.data} typeNames={typeNames} />
        ) : (
          <SectionError message={entries.message} />
        )}
      </Panel>
    </Page>
  );
}
